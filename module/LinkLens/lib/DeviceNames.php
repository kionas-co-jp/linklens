<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - which names are the same device: the name an LLDP / CDP neighbor announces and the names of
 * the Zabbix hosts. "sw01" is also "SW01.example.com" (the domain part is on one side only), "sw01.tokyo" is not
 * "sw01.osaka", "sw01.tokyo" is also "sw01.tokyo.lan". A name of one side is the same device as one of the other when
 * they have a key in common. Logic mirrors cli/linklens_cli.py (host_name_keys(), neighbor_name_keys(),
 * index_host_names(), host_by_name()).
 */

namespace Modules\LinkLens\Lib;

class DeviceNames {

	/** The serial number NX-OS writes after the name it announces with CDP: "sw01.example.com(FOC1234ABCD)". */
	private const SERIAL_SUFFIX = '/(?<=\S)\([0-9a-z]+\)$/';

	/**
	 * The keys of a host by its names: each name in lower case; "sw01.tokyo." and "sw01." (a neighbor that announces
	 * only the start of the name) of "sw01.tokyo.lan"; ".sw01" (a neighbor with any domain part) of a name without one,
	 * unless another name of the host tells its domain part.
	 */
	public static function hostKeys(array $names): array {
		$full = array_filter(array_map([self::class, 'fullName'], $names), 'strlen');
		$with_domain = [];
		foreach ($full as $name) {
			if (self::hasDomain($name)) {
				$with_domain[LinkLensRepository::shortName($name)] = true;
			}
		}
		$keys = [];
		foreach ($full as $name) {
			$keys[] = $name;
			foreach (self::nameStarts($name) as $start) {
				$keys[] = $start.'.';
			}
			if (!self::hasDomain($name) && !array_key_exists($name, $with_domain)) {
				$keys[] = '.'.$name;
			}
		}

		return array_values(array_unique($keys));
	}

	/** The keys a neighbor is searched by among those of the hosts (hostKeys()), the whole name first. */
	public static function neighborKeys($sysname): array {
		$names = self::announced($sysname);
		$keys = array_merge($names, array_map(static fn(string $name): string => $name.'.', $names));
		foreach (array_filter($names, [self::class, 'hasDomain']) as $name) {
			$keys = array_merge($keys, array_slice(self::nameStarts($name), 0, -1),
				['.'.LinkLensRepository::shortName($name)]
			);
		}

		return $keys;
	}

	/** The short names to search the host of a neighbor by. */
	public static function searchNames($sysname): array {
		return array_values(array_unique(array_map([LinkLensRepository::class, 'shortName'], self::announced($sysname))));
	}

	/**
	 * Key => hostid of the hosts (rows with hostid, host, name), the lowest hostid first; null for a key "sw01." of
	 * hosts with different names: a neighbor "sw01" can be any of them.
	 */
	public static function index(array $hosts): array {
		uksort($hosts, static fn($a, $b): int => (int) $a <=> (int) $b);
		$index = [];
		foreach ($hosts as $host) {
			$own = (string) $host['hostid'];
			foreach (self::hostKeys([$host['host'], $host['name']]) as $key) {
				if (!array_key_exists($key, $index)) {
					$index[$key] = $own;
				}
				elseif (substr($key, -1) === '.' && !self::isSameName($index, $host, $index[$key])) {
					$index[$key] = null;
				}
			}
		}

		return $index;
	}

	/** Hostid of the host of a neighbor by its name ($index: index()), null: none. */
	public static function hostOf($sysname, array $index): ?string {
		foreach (self::neighborKeys($sysname) as $key) {
			if (isset($index[$key])) {
				return (string) $index[$key];
			}
		}

		return null;
	}

	/** Whether a whole name of the host is one of the host $hostid too (a device that is in Zabbix twice). */
	private static function isSameName(array $index, array $host, ?string $hostid): bool {
		foreach ([$host['host'], $host['name']] as $name) {
			$name = self::fullName($name);
			if ($hostid !== null && self::hasDomain($name) && ($index[$name] ?? null) === $hostid) {
				return true;
			}
		}

		return false;
	}

	/** The name a neighbor announces, and without the serial number of NX-OS. */
	private static function announced($sysname): array {
		$name = self::fullName($sysname);

		return array_values(array_unique(array_filter([$name, preg_replace(self::SERIAL_SUFFIX, '', $name)], 'strlen')));
	}

	private static function fullName($name): string {
		return rtrim(strtolower(trim((string) $name)), '.');
	}

	/** The shorter forms of a name with a domain part, the longest first: "sw01.tokyo" and "sw01" of "sw01.tokyo.lan". */
	private static function nameStarts(string $name): array {
		$parts = self::hasDomain($name) ? explode('.', $name) : [];
		$starts = [];
		for ($n = count($parts) - 1; $n > 0; $n--) {
			$starts[] = implode('.', array_slice($parts, 0, $n));
		}

		return $starts;
	}

	private static function hasDomain(string $name): bool {
		return LinkLensRepository::shortName($name) !== $name;
	}
}
