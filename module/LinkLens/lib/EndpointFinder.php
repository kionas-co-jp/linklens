<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - where a device is connected: the switch port of a MAC address, an IP address or a Zabbix host.
 *
 * From the MAC address tables (linklens.fdb, or the table read per VLAN on Cisco IOS) and the ARP tables
 * (linklens.arp[N]) of the hosts in scope. The template keeps the addresses of the ports with at most 64 of them
 * (LIST_MAX of template/src/fdb.js; the ports with more lead to further switches): a device is found on the
 * ports that list its address, the port with the fewest addresses first, ports with an LLDP / CDP neighbor (links
 * between switches) last. Mirrors find_endpoints() of cli/linklens_cli.py and LOCAL.find of linklens.js.
 */

namespace Modules\LinkLens\Lib;

use API;

final class EndpointFinder {

	/** Addresses listed at most. */
	public const RESULT_MAX = 100;
	/** Other ports listed per address at most. */
	public const OTHERS_MAX = 5;
	/** Hosts whose MAC address tables are read at a time. */
	private const TABLE_BATCH = 200;

	private LinkLensRepository $repo;
	/** hostid => scope row */
	private array $scope;

	public function __construct(LinkLensRepository $repo, array $scope) {
		$this->repo = $repo;
		$this->scope = $scope;
	}

	/**
	 * What a search text is: ['ip', address], ['ipprefix', "10.1."], ['mac', hex digits (4 to 12)] or ['name', text].
	 * A MAC address: hex digits with ":", "-" or "." between them, or at least 6 hex digits; the whole address or a
	 * part of it.
	 */
	public static function classify(string $q): array {
		$q = trim($q);
		if (filter_var($q, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
			return ['ip', $q];
		}
		if (preg_match('/^\d{1,3}(\.\d{1,3}){0,2}\.$/', $q) || preg_match('/^\d{1,3}(\.\d{1,3}){1,2}$/', $q)) {
			return ['ipprefix', rtrim($q, '.').'.'];
		}
		$hex = preg_replace('/[\s:.\-]/', '', strtolower($q));
		if ($hex !== '' && ctype_xdigit($hex) && strlen($hex) >= 4 && strlen($hex) <= 12
				&& (strlen($hex) >= 6 || preg_match('/[:.\-]/', $q))) {
			return ['mac', $hex];
		}

		return ['name', $q];
	}

	/**
	 * A part of a MAC address (hex digits) is in an address (12 hex digits), from the start of an octet: "00:11" is in
	 * 00:11:22:33:44:55, not in a0:01:1f:22:33:44.
	 */
	public static function macHasPart(string $mac, string $part): bool {
		for ($i = strpos($mac, $part); $i !== false; $i = strpos($mac, $part, $i + 1)) {
			if ($i % 2 === 0) {
				return true;
			}
		}

		return false;
	}

	/** The port has an LLDP / CDP neighbor other than the device with the address $mac (12 hex digits). */
	public static function throughNeighbor(array $port, string $mac): bool {
		foreach ($port['nbrs'] ?? [] as $nbr) {
			if (MacTables::macHex($nbr['chassis_id'] ?? '') !== $mac
					&& MacTables::macHex($nbr['port_id'] ?? '') !== $mac) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The ports where the devices matching $q are connected.
	 *
	 * @return array ['kind' => 'ip' | 'mac' | 'name', 'results' => [row, ...], 'truncated' => more than RESULT_MAX
	 *               addresses, 'tables' => hosts with a MAC address table, 'arp' => addresses in the ARP tables]
	 *   row: ['mac' => "aa:bb:cc:dd:ee:ff", 'ip' => ARP address | '', 'host' => ['hostid', 'name'] | null (the
	 *        Zabbix host with that address), 'hostid', 'switch', 'ifindex', 'port', 'alias', 'pvid', 'count'
	 *        (addresses on the port), 'uplink' (the port has an LLDP / CDP neighbor that is not the device with the
	 *        address itself: the address is seen through that neighbor),
	 *        'others' => [['hostid', 'switch', 'ifindex', 'port', 'count', 'uplink'], ...] (further ports that list
	 *        the address, at most OTHERS_MAX), 'others_more' => those left out]
	 */
	public function find(string $q): array {
		[$kind, $value] = self::classify($q);
		// the hosts in hostid order: which addresses are kept when there are too many does not depend on the scope
		$hids = array_map('strval', array_keys($this->scope));
		usort($hids, static fn(string $a, string $b): int => (int) $a <=> (int) $b);
		$arp = self::arpTable($hids);
		$out = ['kind' => $kind === 'ipprefix' ? 'ip' : $kind, 'results' => [], 'truncated' => false, 'tables' => 0,
			'arp' => count($arp)
		];
		if ($value === '') {
			return $out;
		}

		$hits = $this->listingPorts($hids, self::wantedAddresses($kind, $value, $arp), $value, $out);
		if (!$hits) {
			return $out;
		}
		$ports = $this->portsOf($hits);
		$ip_hosts = self::hostsOfAddresses(array_values(array_intersect_key($arp, $hits)));
		foreach ($hits as $mac => $places) {
			$mac = (string) $mac;	// an address of decimal digits only is an integer key
			$ip = $arp[$mac] ?? '';
			$out['results'][] = ['mac' => implode(':', str_split($mac, 2)), 'ip' => $ip, 'host' => $ip_hosts[$ip] ?? null]
				+ $this->placesRow($mac, $places, $ports);
		}
		usort($out['results'], static fn(array $a, array $b): int =>
			[$a['ip'] === '', (int) sprintf('%u', ip2long($a['ip'] ?: '0.0.0.0')), $a['mac']]
				<=> [$b['ip'] === '', (int) sprintf('%u', ip2long($b['ip'] ?: '0.0.0.0')), $b['mac']]
		);

		return $out;
	}

	/** The ARP tables of the hosts: MAC address (12 hex digits) => IPv4 address. */
	private static function arpTable(array $hids): array {
		$arp = [];
		foreach (array_chunk($hids, 500) as $chunk) {
			$arp += MacTables::arpTable($chunk);
		}

		return $arp;
	}

	/**
	 * The addresses looked for (MAC address => true) of a search ($kind, $value of classify()): those the ARP tables
	 * give an IP address (or the start of one) or the address of a Zabbix host with that name, or the MAC address
	 * itself; null for a part of a MAC address (every address that contains it is looked for: macHasPart()).
	 */
	private static function wantedAddresses(string $kind, string $value, array $arp): ?array {
		if ($kind === 'ip' || $kind === 'ipprefix') {
			return array_fill_keys(array_keys(array_filter($arp, static fn(string $ip): bool => $kind === 'ip'
				? $ip === $value
				: strncmp($ip, $value, strlen($value)) === 0
			)), true);
		}
		if ($kind === 'name') {
			$ips = [];
			foreach (API::Host()->get([
				'output' => ['hostid'],
				'selectInterfaces' => ['ip'],
				'search' => ['name' => $value, 'host' => $value],
				'searchByAny' => true,
				'limit' => self::RESULT_MAX
			]) as $host) {
				foreach ($host['interfaces'] as $interface) {
					$ips[$interface['ip']] = true;
				}
			}

			return array_fill_keys(array_keys(array_filter($arp,
				static fn(string $ip): bool => array_key_exists($ip, $ips)
			)), true);
		}

		return strlen($value) === 12 ? [$value => true] : null;
	}

	/**
	 * The ports whose MAC address table lists the addresses looked for ($wanted, or those containing $part when
	 * null): MAC address => [[hostid, ifIndex, addresses on the port], ...], at most RESULT_MAX addresses. Counts the
	 * tables read in $out['tables'] and sets $out['truncated'] when addresses were left out.
	 */
	private function listingPorts(array $hids, ?array $wanted, string $part, array &$out): array {
		$hits = [];
		foreach (array_chunk($hids, self::TABLE_BATCH) as $chunk) {
			$tables = MacTables::fdbTables($chunk);
			$out['tables'] += count($tables);
			if ($wanted !== null && !$wanted) {
				continue;	// nothing to look for: the tables are only counted
			}
			ksort($tables);
			foreach ($tables as $hostid => $ports) {
				foreach ($ports as $ifindex => $entry) {
					$f = MacTables::fdbEntry($entry);
					foreach ($f['macs'] ?? [] as $mac) {
						if ($wanted !== null ? !array_key_exists($mac, $wanted) : !self::macHasPart((string) $mac, $part)) {
							continue;
						}
						if (!array_key_exists($mac, $hits) && count($hits) >= self::RESULT_MAX) {
							$out['truncated'] = true;
							continue;
						}
						$hits[$mac][] = [(string) $hostid, (int) $ifindex, $f['n']];
					}
				}
			}
		}

		return $hits;
	}

	/** The ports of the hosts of the hits (name, description, VLAN, neighbors): hostid => ifIndex => port. */
	private function portsOf(array $hits): array {
		$hosts = [];
		foreach ($hits as $places) {
			foreach ($places as [$hostid]) {
				$hosts[$hostid] = $this->scope[$hostid];
			}
		}
		$ports = [];
		foreach (array_chunk($hosts, LinkLensRepository::BATCH, true) as $batch) {
			foreach ($this->repo->entries($batch, 'none') as $hostid => $entry) {
				foreach ($entry['ports'] as $port) {
					$ports[$hostid][(int) $port['ifindex']] = $port;
				}
			}
		}

		return $ports;
	}

	/**
	 * The port where the address $mac is connected (of the ports that list it, $places: the one with the fewest
	 * addresses, not leading to a neighbor), with the others ("others", at most OTHERS_MAX, "others_more").
	 */
	private function placesRow(string $mac, array $places, array $ports): array {
		$rows = [];
		foreach ($places as [$hostid, $ifindex, $n]) {
			$port = $ports[$hostid][$ifindex] ?? [];
			$rows[] = [
				'hostid' => $hostid, 'switch' => (string) $this->scope[$hostid]['name'], 'ifindex' => $ifindex,
				'port' => (string) ($port['name'] ?? $ifindex), 'alias' => (string) ($port['alias'] ?? ''),
				'pvid' => $port['pvid'] ?? null, 'count' => $n, 'uplink' => self::throughNeighbor($port, $mac)
			];
		}
		usort($rows, static fn(array $a, array $b): int =>
			[$a['uplink'], $a['count'], (int) $a['hostid'], $a['ifindex']]
				<=> [$b['uplink'], $b['count'], (int) $b['hostid'], $b['ifindex']]
		);
		$others = array_map(static fn(array $r): array => array_diff_key($r, ['alias' => 0, 'pvid' => 0]),
			array_slice($rows, 1)
		);

		return $rows[0] + [
			'others' => array_slice($others, 0, self::OTHERS_MAX),
			'others_more' => max(0, count($others) - self::OTHERS_MAX)
		];
	}

	/** The Zabbix hosts with an interface with one of the addresses: ip => ['hostid', 'name']. */
	private static function hostsOfAddresses(array $ips): array {
		$by_ip = LinkLensRepository::hostsByIp(array_values(array_unique(array_filter($ips, 'strlen'))));
		if (!$by_ip) {
			return [];
		}
		$names = API::Host()->get([
			'output' => ['hostid', 'name'],
			'hostids' => array_values(array_unique(array_values($by_ip))),
			'preservekeys' => true
		]);
		$out = [];
		foreach ($by_ip as $ip => $hostid) {
			if (array_key_exists($hostid, $names)) {
				$out[$ip] = ['hostid' => (string) $hostid, 'name' => $names[$hostid]['name']];
			}
		}

		return $out;
	}
}
