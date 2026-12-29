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
 * between switches) last. A device that sends LLDP / CDP is also found on the ports that have it as a neighbor, by
 * its system name, management address or chassis / port ID (a MAC address): also when no MAC address table or ARP
 * table has it (a switch behind a link aggregation, a device whose address no router in scope has seen).
 * Mirrors find_endpoints() of cli/linklens_cli.py and find() of tests/demo_server.js.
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
	/** Hosts whose ARP tables are read at a time. */
	private const ARP_BATCH = 500;

	private LinkLensRepository $repo;
	/** hostid => scope row */
	private array $scope;
	/** hostid => statistics of the port table (LinkLensRepository::stats()): the hosts without neighbors are not read */
	private array $stats;

	public function __construct(LinkLensRepository $repo, array $scope, array $stats = []) {
		$this->repo = $repo;
		$this->scope = $scope;
		$this->stats = $stats;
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
	 * An LLDP / CDP neighbor matches a search ($kind, $value of classify()): its management address (or the start of
	 * it), its chassis ID or port ID as a MAC address (or a part of one), its system name (a part of it, case ignored)
	 * or the address of a Zabbix host with that name ($name_ips: address => true).
	 */
	public static function neighborMatches(array $nbr, string $kind, string $value, array $name_ips = []): bool {
		$ip = (string) ($nbr['mgmt_ip'] ?? '');
		if ($kind === 'ip' || $kind === 'ipprefix') {
			return $ip !== '' && ($kind === 'ip' ? $ip === $value : strncmp($ip, $value, strlen($value)) === 0);
		}
		if ($kind === 'mac') {
			foreach ([$nbr['chassis_id'] ?? '', $nbr['port_id'] ?? ''] as $id) {
				$hex = MacTables::macHex($id);
				if ($hex !== '' && (strlen($value) === 12 ? $hex === $value : self::macHasPart($hex, $value))) {
					return true;
				}
			}

			return false;
		}

		return mb_stripos((string) ($nbr['sysname'] ?? ''), $value) !== false
			|| ($ip !== '' && array_key_exists($ip, $name_ips));
	}

	/**
	 * The ports where the devices matching $q are connected, and the ports with a matching LLDP / CDP neighbor.
	 *
	 * @return array ['kind' => 'ip' | 'mac' | 'name', 'results' => [row, ...], 'truncated' => more than RESULT_MAX
	 *               addresses, 'tables' => hosts with a MAC address table, 'arp' => addresses in the ARP tables,
	 *               'neighbors' => [neighbor row, ...], 'nbr_truncated' => more than RESULT_MAX of them, 'nbrs' =>
	 *               LLDP / CDP neighbors gone through]
	 *   row: ['mac' => "aa:bb:cc:dd:ee:ff", 'vendor' => Oui::label(), 'ip' => ARP address | '', 'host' => ['hostid', 'name'] | null (the
	 *        Zabbix host with that address), 'hostid', 'switch', 'ifindex', 'port', 'alias', 'pvid', 'count'
	 *        (addresses on the port), 'uplink' (the port has an LLDP / CDP neighbor that is not the device with the
	 *        address itself: the address is seen through that neighbor),
	 *        'others' => [['hostid', 'switch', 'ifindex', 'port', 'count', 'uplink'], ...] (further ports that list
	 *        the address, at most OTHERS_MAX), 'others_more' => those left out]
	 *   neighbor row: ['hostid', 'switch', 'ifindex', 'port', 'alias' (the port where the neighbor is seen), 'name'
	 *        (system name), 'chassis_id', 'vendor' (Oui::label() of the chassis ID), 'port_id', 'port_desc', 'ip'
	 *        (management address), 'proto' (lldp | cdp),
	 *        'host' => ['hostid', 'name'] | null (the Zabbix host with that address)], in hostid and ifIndex order
	 */
	public function find(string $q): array {
		[$kind, $value] = self::classify($q);
		// the hosts in hostid order: which addresses are kept when there are too many does not depend on the scope
		$hids = array_map('strval', array_keys($this->scope));
		usort($hids, static fn(string $a, string $b): int => (int) $a <=> (int) $b);
		$arp = self::arpTable($hids);
		$out = ['kind' => $kind === 'ipprefix' ? 'ip' : $kind, 'results' => [], 'truncated' => false, 'tables' => 0,
			'arp' => count($arp), 'neighbors' => [], 'nbr_truncated' => false, 'nbrs' => 0
		];
		if ($value === '') {
			return $out;
		}

		$name_ips = $kind === 'name' ? self::hostAddresses($value) : [];
		$hits = $this->listingPorts($hids, self::wantedAddresses($kind, $value, $arp, $name_ips), $value, $out);
		if ($hits) {
			$this->addressRows($hits, $arp, $out);
		}
		$this->neighborRows($hids, $kind, $value, $name_ips, $out);

		return $out;
	}

	/** The rows of the addresses found ($hits of listingPorts()) in $out['results'], by IP address. */
	private function addressRows(array $hits, array $arp, array &$out): void {
		$ports = $this->portsOf($hits);
		$ip_hosts = self::hostsOfAddresses(array_values(array_intersect_key($arp, $hits)));
		foreach ($hits as $mac => $places) {
			$mac = (string) $mac;	// an address of decimal digits only is an integer key
			$ip = $arp[$mac] ?? '';
			$out['results'][] = ['mac' => implode(':', str_split($mac, 2)), 'vendor' => Oui::label($mac), 'ip' => $ip,
				'host' => $ip_hosts[$ip] ?? null
			] + $this->placesRow($mac, $places, $ports);
		}
		usort($out['results'], static fn(array $a, array $b): int =>
			[$a['ip'] === '', (int) sprintf('%u', ip2long($a['ip'] ?: '0.0.0.0')), $a['mac']]
				<=> [$b['ip'] === '', (int) sprintf('%u', ip2long($b['ip'] ?: '0.0.0.0')), $b['mac']]
		);
	}

	/**
	 * The ports of the hosts in scope ($hids, in hostid order) with an LLDP / CDP neighbor that matches the search, in
	 * $out['neighbors'] (at most RESULT_MAX; $out['nbr_truncated'] when more), the neighbors gone through in
	 * $out['nbrs']. The hosts whose statistics count no neighbor are not read.
	 */
	private function neighborRows(array $hids, string $kind, string $value, array $name_ips, array &$out): void {
		$rows = [];
		foreach ($this->neighbors($hids) as [$hostid, $port, $nbr]) {
			$out['nbrs']++;
			if (!self::neighborMatches($nbr, $kind, $value, $name_ips)) {
				continue;
			}
			if (count($rows) >= self::RESULT_MAX) {
				$out['nbr_truncated'] = true;
				continue;
			}
			$rows[] = ['hostid' => (string) $hostid, 'switch' => (string) $this->scope[$hostid]['name'],
				'ifindex' => (int) $port['ifindex'], 'port' => (string) $port['name'],
				'alias' => (string) ($port['alias'] ?? ''), 'name' => (string) ($nbr['sysname'] ?? ''),
				'chassis_id' => (string) ($nbr['chassis_id'] ?? ''),
				'vendor' => Oui::label((string) ($nbr['chassis_id'] ?? '')), 'port_id' => (string) ($nbr['port_id'] ?? ''),
				'port_desc' => (string) ($nbr['port_desc'] ?? ''), 'ip' => (string) ($nbr['mgmt_ip'] ?? ''),
				'proto' => (string) ($nbr['proto'] ?? '') ?: 'lldp'
			];
		}
		$ip_hosts = self::hostsOfAddresses(array_column($rows, 'ip'));
		foreach ($rows as &$row) {
			$row['host'] = $ip_hosts[$row['ip']] ?? null;
		}
		unset($row);
		$out['neighbors'] = $rows;
	}

	/**
	 * The LLDP / CDP neighbors the hosts ($hids, of the scope) see, one after another: [hostid, port, neighbor]. The
	 * hosts whose statistics count no neighbor (hasNeighbors()) are not read.
	 */
	private function neighbors(array $hids): iterable {
		$hosts = [];
		foreach ($hids as $hostid) {
			if (!array_key_exists($hostid, $this->stats) || self::hasNeighbors($this->stats[$hostid])) {
				$hosts[$hostid] = $this->scope[$hostid];
			}
		}
		foreach (LinkLensRepository::batches($hosts, $this->stats, false) as $batch) {
			$tables = LinkLensRepository::neighborPorts(array_map('strval', array_keys($batch)));
			foreach (array_keys($batch) as $hostid) {
				foreach ($tables[$hostid] ?? [] as $port) {
					foreach ($port['nbrs'] as $nbr) {
						yield [$hostid, $port, $nbr];
					}
				}
			}
		}
	}

	/**
	 * A host can have LLDP / CDP neighbors by its statistics ($stats: LinkLensRepository::stats()). They count the
	 * neighbors of the ports shown only: a host with other ports (more rows of all ports) is read too.
	 */
	public static function hasNeighbors(array $stats): bool {
		return (int) ($stats['nbrs'] ?? 0) > 0 || (int) ($stats['rows_all'] ?? 0) > (int) ($stats['rows'] ?? 0);
	}

	/** The ARP tables of the hosts: MAC address (12 hex digits) => IPv4 address. */
	private static function arpTable(array $hids): array {
		$arp = [];
		foreach (array_chunk($hids, self::ARP_BATCH) as $chunk) {
			$arp += MacTables::arpTable($chunk);
		}

		return $arp;
	}

	/** The interface addresses of the Zabbix hosts whose name contains $name: address => true. */
	private static function hostAddresses(string $name): array {
		$ips = [];
		foreach (API::Host()->get([
			'output' => ['hostid'],
			'selectInterfaces' => ['ip'],
			'search' => ['name' => $name, 'host' => $name],
			'searchByAny' => true,
			'limit' => self::RESULT_MAX
		]) as $host) {
			foreach ($host['interfaces'] as $interface) {
				if ($interface['ip'] !== '') {
					$ips[$interface['ip']] = true;
				}
			}
		}

		return $ips;
	}

	/**
	 * The addresses looked for (MAC address => true) of a search ($kind, $value of classify()): those the ARP tables
	 * give an IP address (or the start of one) or the address of a Zabbix host with that name ($name_ips of
	 * hostAddresses()), or the MAC address itself; null for a part of a MAC address (every address that contains it
	 * is looked for: macHasPart()).
	 */
	private static function wantedAddresses(string $kind, string $value, array $arp, array $name_ips): ?array {
		if ($kind === 'ip' || $kind === 'ipprefix') {
			return array_fill_keys(array_keys(array_filter($arp, static fn(string $ip): bool => $kind === 'ip'
				? $ip === $value
				: strncmp($ip, $value, strlen($value)) === 0
			)), true);
		}
		if ($kind === 'name') {
			return array_fill_keys(array_keys(array_filter($arp,
				static fn(string $ip): bool => array_key_exists($ip, $name_ips)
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
			foreach (self::listedAddresses($tables) as [$hostid, $ifindex, $mac, $n]) {
				if ($wanted !== null ? !array_key_exists($mac, $wanted) : !self::macHasPart((string) $mac, $part)) {
					continue;
				}
				if (!array_key_exists($mac, $hits) && count($hits) >= self::RESULT_MAX) {
					$out['truncated'] = true;
					continue;
				}
				$hits[$mac][] = [(string) $hostid, (int) $ifindex, $n];
			}
		}

		return $hits;
	}

	/**
	 * The addresses the MAC address tables ($tables of MacTables::fdbTables()) list, one after another, in hostid
	 * order: [hostid, ifIndex, address, addresses on the port].
	 */
	private static function listedAddresses(array $tables): iterable {
		ksort($tables);
		foreach ($tables as $hostid => $ports) {
			foreach ($ports as $ifindex => $entry) {
				$f = MacTables::fdbEntry($entry);
				foreach ($f['macs'] ?? [] as $mac) {
					yield [$hostid, $ifindex, $mac, $f['n']];
				}
			}
		}
	}

	/**
	 * The ports of the hits (name, description, VLAN, neighbors): hostid => ifIndex => port. Only these ports are
	 * kept of the hosts read, not every port of every switch that lists an address.
	 */
	private function portsOf(array $hits): array {
		$hosts = [];
		$wanted = [];	// hostid => ifIndex => true
		foreach ($hits as $places) {
			foreach ($places as [$hostid, $ifindex]) {
				$hosts[$hostid] = $this->scope[$hostid];
				$wanted[$hostid][$ifindex] = true;
			}
		}
		$ports = [];
		foreach (array_chunk($hosts, LinkLensRepository::BATCH, true) as $batch) {
			foreach ($this->repo->entries($batch, 'none') as $hostid => $entry) {
				foreach (self::withMemberNeighbors($entry['ports']) as $port) {
					if (isset($wanted[$hostid][(int) $port['ifindex']])) {
						$ports[$hostid][(int) $port['ifindex']] = $port;
					}
				}
			}
		}

		return $ports;
	}

	/**
	 * The ports, a link aggregation with the neighbors of its ports too: a switch learns the addresses on the link
	 * aggregation, LLDP / CDP runs on its ports.
	 */
	public static function withMemberNeighbors(array $ports): array {
		$members = [];	// name of a link aggregation => neighbors of its ports
		foreach ($ports as $port) {
			if (($port['lag'] ?? '') !== '' && ($port['nbrs'] ?? [])) {
				$members[$port['lag']] = array_merge($members[$port['lag']] ?? [], $port['nbrs']);
			}
		}

		return array_map(static fn(array $port): array => isset($members[$port['name'] ?? ''])
			? ['nbrs' => array_merge($port['nbrs'] ?? [], $members[$port['name']])] + $port
			: $port, $ports);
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
	public static function hostsOfAddresses(array $ips): array {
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
