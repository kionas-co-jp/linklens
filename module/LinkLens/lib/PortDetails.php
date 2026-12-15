<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - port details (template 7.0-11).
 *
 * Link aggregation, duplex, spanning tree state, PoE and optical levels per port, and the VLANs of Cisco IOS (no
 * Q-BRIDGE-MIB), from the JSON items the template fills with walks of their own: "linklens.portx", "linklens.hub"
 * (the ports of the switching hubs of Yamaha RTX, template 7.0-13), "linklens.dom" and "linklens.cisco.vlan" (each
 * {"ports": {"<ifIndex>": {...}}}). LinkLensRepository adds them to the ports of
 * the port table. Mirrors port_details() / apply_details() of cli/linklens_cli.py and the same fields of the demo
 * data.
 * The device itself (template 7.0-11): model, serial number, software version from "linklens.device" (device()); the
 * serial number from "linklens.device.serial" since template 7.0-13.
 */

namespace Modules\LinkLens\Lib;

use API;

final class PortDetails {

	/** The items, in the order they are applied (a later one wins field by field). */
	public const KEYS = ['linklens.portx', 'linklens.hub', 'linklens.dom', 'linklens.cisco.vlan'];

	/** The model, serial number and software version of the device. */
	public const DEVICE_KEY = 'linklens.device';

	/** The serial number of the device (template 7.0-13: the walk of the serial numbers may fail on its own). */
	public const SERIAL_KEY = 'linklens.device.serial';

	public const DUPLEX = [2 => 'half', 3 => 'full'];
	public const STP = [2 => 'blocking', 3 => 'listening', 4 => 'learning', 5 => 'forwarding', 6 => 'broken'];
	public const POE = [1 => 'disabled', 2 => 'searching', 3 => 'delivering', 4 => 'fault', 5 => 'test', 6 => 'fault'];
	public const HUB = [0 => 'unknown', 1 => 'up', 2 => 'down'];

	/** Ports of a built-in switching hub (template/src/portx.js HUB_MAX). */
	public const HUB_MAX = 64;

	/** The item of the switching hubs of Yamaha RTX (template 7.0-13). */
	public const HUB_KEY = 'linklens.hub';

	/**
	 * Length of the tagged VLANs ("10,20,30-40"): every other VLAN ID listed one by one is about 10,000 characters.
	 * Longer, or other characters: not VLANs the template wrote, left out.
	 */
	public const TAG_MAX = 16384;

	/**
	 * The details of the hosts' ports.
	 *
	 * @return array  hostid => ['ports' => [ifIndex => fields (see fields())], 'vlans' => [VLAN ID => name],
	 *                 'device' => device() (when the host has it)]
	 */
	public static function tables(array $hids): array {
		$out = [];
		if (!$hids) {
			return $out;
		}
		$order = array_flip(self::KEYS);
		$items = API::Item()->get([
			'output' => ['hostid', 'key_', 'lastvalue', 'lastclock'],
			'hostids' => $hids,
			'filter' => ['key_' => array_merge(self::KEYS, [self::DEVICE_KEY, self::SERIAL_KEY])],
			'monitored' => true
		]);
		usort($items, static fn(array $a, array $b): int => ($order[$a['key_']] ?? -1) <=> ($order[$b['key_']] ?? -1));
		$serials = [];
		foreach ($items as $item) {
			$json = json_decode((string) $item['lastvalue'], true);
			if ($item['key_'] === self::SERIAL_KEY) {
				$serial = is_array($json) && $item['lastclock'] > 0 && is_string($json['serial'] ?? null)
					? mb_substr(trim($json['serial']), 0, 200)
					: '';
				if ($serial !== '') {
					$serials[$item['hostid']] = $serial;
				}
				continue;
			}
			if ($item['key_'] === self::DEVICE_KEY) {
				$device = is_array($json) && $item['lastclock'] > 0 ? self::device($json) : null;
				if ($device !== null) {
					$out[$item['hostid']] = ($out[$item['hostid']] ?? ['ports' => [], 'vlans' => []])
						+ ['device' => $device];
				}
				continue;
			}
			if (!is_array($json) || !is_array($json['ports'] ?? null) || $item['lastclock'] <= 0) {
				continue;
			}
			$host = &$out[$item['hostid']];
			$host = $host ?? ['ports' => [], 'vlans' => []];
			foreach ($json['ports'] as $ifindex => $raw) {
				if (is_array($raw) && ctype_digit((string) $ifindex)) {
					$host['ports'][(int) $ifindex] = self::fields($raw) + ($host['ports'][(int) $ifindex] ?? []);
				}
			}
			foreach (is_array($json['vlans'] ?? null) ? $json['vlans'] : [] as $vid => $name) {
				if (ctype_digit((string) $vid) && is_string($name) && $name !== '') {
					$host['vlans'][(string) $vid] = mb_substr($name, 0, 32);
				}
			}
			unset($host);
		}

		// the serial number of its own item, else the one of linklens.device (a template before 7.0-13)
		foreach ($serials as $hostid => $serial) {
			if (isset($out[$hostid]['device'])) {
				$out[$hostid]['device']['serial'] = $serial;
			}
		}

		return $out;
	}

	/**
	 * A port of one of the items as port fields (only those it has):
	 *   lag       name of the link aggregation the port is a member of
	 *   duplex    'half' | 'full'
	 *   stp       'blocking' | 'listening' | 'learning' | 'forwarding' | 'broken'
	 *   poe       ['status' => 'disabled' | 'searching' | 'delivering' | 'fault' | 'test', 'class' => 0..4 | null,
	 *             'watts' => float | null]
	 *   rx_dbm, tx_dbm  optical receive / transmit power
	 *   xcvr      the transceiver ("1000BaseLX SFP") or fiber connector ("LC") the device reports (template 7.0-12),
	 *             at most 40 characters without control characters
	 *   hub       the link states of the ports of a built-in switching hub that is this one interface (Yamaha RTX,
	 *             template 7.0-13), in the order of their numbers: 'up' | 'down' | 'unknown'; 2 to HUB_MAX ports
	 *   pvid, tagged_vlans  as in the port table (Cisco); tagged_vlans: VLAN IDs and ranges only, at most TAG_MAX
 *             characters
	 */
	public static function fields(array $raw): array {
		$out = [];
		if (is_string($raw['lag'] ?? null) && $raw['lag'] !== '') {
			$out['lag'] = mb_substr($raw['lag'], 0, 64);
		}
		if (is_int($raw['dx'] ?? null) && array_key_exists($raw['dx'], self::DUPLEX)) {
			$out['duplex'] = self::DUPLEX[$raw['dx']];
		}
		if (is_int($raw['stp'] ?? null) && array_key_exists($raw['stp'], self::STP)) {
			$out['stp'] = self::STP[$raw['stp']];
		}
		$poe = $raw['poe'] ?? null;
		if (is_array($poe) && is_int($poe[0] ?? null) && array_key_exists($poe[0], self::POE)) {
			$class = $poe[1] ?? null;
			$watts = $poe[2] ?? null;
			$out['poe'] = [
				'status' => self::POE[$poe[0]],
				'class' => is_int($class) && $class >= 0 && $class <= 8 ? $class : null,
				'watts' => (is_int($watts) || is_float($watts)) && $watts > 0 && $watts < 1000 ? round($watts, 1) : null
			];
		}
		foreach (['rx' => 'rx_dbm', 'tx' => 'tx_dbm'] as $from => $to) {
			$v = $raw[$from] ?? null;
			if ((is_int($v) || is_float($v)) && $v >= -60 && $v <= 30) {
				$out[$to] = round($v, 1);
			}
		}
		if (is_string($raw['x'] ?? null)) {
			$x = trim(mb_substr(preg_replace('/[\x00-\x1f\x7f]+/u', ' ', $raw['x']) ?? '', 0, 40));
			if ($x !== '') {
				$out['xcvr'] = $x;
			}
		}
		$hub = $raw['hub'] ?? null;
		if (is_array($hub) && $hub === array_values($hub) && count($hub) >= 2 && count($hub) <= self::HUB_MAX) {
			$states = [];
			foreach ($hub as $state) {
				$states[] = self::HUB[is_int($state) && array_key_exists($state, self::HUB) ? $state : 0];
			}
			$out['hub'] = $states;
		}
		if (is_int($raw['pvid'] ?? null) && $raw['pvid'] >= 1 && $raw['pvid'] <= Vlans::MAX) {
			$out['pvid'] = $raw['pvid'];
		}
		if (is_string($raw['tag'] ?? null) && strlen($raw['tag']) <= self::TAG_MAX
				&& preg_match('/^[\d,\- ]*\z/', $raw['tag'])) {
			$out['tagged_vlans'] = $raw['tag'];
		}

		return $out;
	}

	/**
	 * Counts of the shown ports of a port table as the front panel draws them (the summary): the ports of a built-in
	 * switching hub one by one, each with its link state ('unknown': neither up nor down; all of them when the
	 * interface is administratively down), the other ports as they are. The same states as
	 * LinkLensRepository::tableStats().
	 *
	 * @param array $ports  the ports of the port table
	 * @param array $hubs   ifIndex => the link states of the ports of its hub (the field "hub" of fields())
	 *
	 * @return array  ['ports' => .., 'up' => .., 'down' => .., 'admin_down' => ..]
	 */
	public static function hubCounts(array $ports, array $hubs): array {
		$s = ['ports' => 0, 'up' => 0, 'down' => 0, 'admin_down' => 0];
		foreach ($ports as $port) {
			if (empty($port['show'])) {
				continue;
			}
			$hub = $hubs[(int) ($port['ifindex'] ?? 0)] ?? null;
			foreach (is_array($hub) && count($hub) >= 2 ? $hub : [null] as $state) {
				$oper = $state === null ? ($port['oper'] ?? null) : (['up' => 1, 'down' => 2][$state] ?? 4);
				$s['ports']++;
				if (($port['admin'] ?? null) === 2) {
					$s['admin_down']++;
				}
				elseif ($oper === 1) {
					$s['up']++;
				}
				elseif (in_array($oper, [2, 6, 7], true)) {
					$s['down']++;
				}
			}
		}

		return $s;
	}

	/**
	 * The device of "linklens.device" (template/src/device.js), null when it says nothing:
	 *   model    the model (product number), '' when not found
	 *   name     the product name when it says more than the model, else ''
	 *   members  the chassis in a stack or virtual chassis (1 without)
	 *   serial, version  serial number and software version, '' when not found
	 *   descr    the first line of sysDescr
	 */
	public static function device(array $raw): ?array {
		$text = static fn(string $key, int $max): string => is_string($raw[$key] ?? null)
			? mb_substr(trim($raw[$key]), 0, $max)
			: '';
		$out = [
			'model' => $text('model', 64),
			'name' => $text('name', 80),
			'members' => is_int($raw['members'] ?? null) && $raw['members'] > 1 ? min($raw['members'], 999) : 1,
			'serial' => $text('serial', 200),
			'version' => $text('version', 64),
			'descr' => $text('descr', 200)
		];

		return $out['model'] === '' && $out['descr'] === '' ? null : $out;
	}

	/**
	 * A port of the port table with its details. The VLANs only where the port table has none (devices with
	 * Q-BRIDGE-MIB have them there).
	 */
	public static function apply(array $port, array $fields): array {
		foreach (['pvid', 'tagged_vlans'] as $vlan) {
			if (array_key_exists($vlan, $fields) && ($port[$vlan] ?? null) !== null) {
				unset($fields[$vlan]);
			}
		}

		return $fields + $port;
	}
}
