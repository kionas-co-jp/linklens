<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the MAC address tables (template 7.0-9, linklens.fdb; Cisco IOS per VLAN by the external
 * check linklens_ciscofdb.sh) and the ARP tables (linklens.arp[N]): the devices without LLDP on the ports, and the
 * nodes and links of the map for them. Logic mirrors cli/linklens_cli.py (fdb_tables(),
 * LinkLensRepository._arp_table(), mac_candidates(), add_mac_devices()).
 */

namespace Modules\LinkLens\Lib;

use API;

class MacTables {

	/** MAC address table (template 7.0-9), ARP table parts: devices without LLDP / CDP on the map */
	public const FDB_KEY = 'linklens.fdb';

	/** Key prefix of the MAC address table read per VLAN (Cisco IOS: external check of template 7.0-11). */
	public const FDB_VLAN_KEY_PREFIX = 'linklens_ciscofdb.sh[';

	private const ARP_KEY_PREFIX = 'linklens.arp[';

	/**
	 * devices of a port the map shows one by one (more: only their number). linklens.fdb lists the addresses of a port
	 * up to LIST_MAX of template/src/fdb.js (64 since template 7.0-11, 8 before): the search reads them all
	 */
	public const MAC_EDGE_MAX = 8;

	/**
	 * The MAC addresses learned on each port of the hosts (linklens.fdb): $port['fdb'] = ['n' => count, 'macs' =>
	 * [address, ...]] (the addresses the template lists: ports with at most 64 of them), null without. Mirrors
	 * _attach_fdb() of cli/linklens_cli.py.
	 */
	public static function attach(array &$hosts): void {
		self::applyFdb($hosts, self::fdbTables(
			array_map('strval', array_keys(array_filter($hosts, static fn(array $h): bool => !empty($h['ports']))))
		));
	}

	/**
	 * The MAC address table item of each host: the table read per VLAN where the host has it with a value (Cisco IOS:
	 * linklens.fdb holds only VLAN 1 there), else linklens.fdb. $now: the current table, so not the one read per VLAN
	 * while it is not supported (the external check fails: its last value would stay forever); the history of its
	 * values is still good. Returns hostid => item with the fields of $output (and hostid, key_, lastclock, state).
	 * As fdb_items() of cli/linklens_cli.py.
	 */
	public static function fdbItems(array $hids, array $output, bool $now = false): array {
		if (!$hids) {
			return [];
		}
		$plain = [];
		$per_vlan = [];
		foreach (API::Item()->get([
			'output' => array_values(array_unique(array_merge($output, ['hostid', 'key_', 'lastclock', 'state']))),
			'hostids' => $hids,
			'search' => ['key_' => [self::FDB_KEY, self::FDB_VLAN_KEY_PREFIX]],
			'searchByAny' => true,
			'startSearch' => true,
			'monitored' => true
		]) as $item) {
			if ($item['key_'] === self::FDB_KEY) {
				$plain[$item['hostid']] = $item;
			}
			elseif (strncmp($item['key_'], self::FDB_VLAN_KEY_PREFIX, strlen(self::FDB_VLAN_KEY_PREFIX)) === 0
					&& $item['lastclock'] > 0 && (!$now || ($item['state'] ?? ITEM_STATE_NORMAL) == ITEM_STATE_NORMAL)) {
				$per_vlan[$item['hostid']] = $item;
			}
		}

		return $per_vlan + $plain;
	}

	/** The MAC address tables of the hosts (fdbItems()): hostid => ifIndex => entry (as stored). */
	public static function fdbTables(array $hids): array {
		$tables = [];
		foreach (self::fdbItems($hids, ['lastvalue'], true) as $hostid => $item) {
			$json = json_decode((string) $item['lastvalue'], true);
			if (is_array($json) && is_array($json['ports'] ?? null) && $item['lastclock'] > 0) {
				$tables[$hostid] = $json['ports'];
			}
		}

		return $tables;
	}

	/** $port['fdb'] of every port of the hosts from the tables of fdbTables(). */
	public static function applyFdb(array &$hosts, array $tables): void {
		foreach ($hosts as $hostid => &$host) {
			$ports = $tables[$hostid] ?? [];
			foreach ($host['ports'] as &$port) {
				$port['fdb'] = self::fdbEntry($ports[(string) $port['ifindex']] ?? null);
			}
			unset($port);
		}
		unset($host);
	}

	/** A MAC address (any separators) as 12 lowercase hex digits, '' when it is not one (192.168.100.200 is none). */
	public static function macHex($s): string {
		if (preg_match('/^\d+(\.\d+){3}$/D', (string) $s)) {
			return '';
		}
		$h = preg_replace('/[^0-9a-f]/', '', strtolower((string) $s));

		return strlen($h) === 12 ? $h : '';
	}

	/** An entry of linklens.fdb (one address, [n, [addresses]] or n) as ['n' => count, 'macs' => [...]], null without. */
	public static function fdbEntry($e): ?array {
		if (is_string($e) && self::macHex($e) !== '') {
			return ['n' => 1, 'macs' => [self::macHex($e)]];
		}
		// [n, [addresses]]: a list of two (not an object with other keys), addresses as strings
		if (is_array($e) && array_keys($e) === [0, 1] && is_array($e[1])) {
			$macs = array_values(array_filter(array_map([self::class, 'macHex'], array_filter($e[1], 'is_string')),
				'strlen'
			));

			return ['n' => max(count($macs), is_int($e[0]) ? $e[0] : 0), 'macs' => $macs];
		}
		if (is_int($e) && $e > 0) {
			return ['n' => $e, 'macs' => []];
		}

		return null;
	}

	/** IPv4 address per MAC address from the ARP tables of the hosts (linklens.arp[N]): address => ip. */
	public static function arpTable(array $hids): array {
		if (!$hids) {
			return [];
		}
		$items = API::Item()->get([
			'output' => ['hostid', 'key_', 'lastvalue'],
			'hostids' => $hids,
			'search' => ['key_' => self::ARP_KEY_PREFIX],
			'startSearch' => true,
			'monitored' => true
		]);
		usort($items, static fn(array $a, array $b): int => [(int) $a['hostid'], $a['key_']] <=> [(int) $b['hostid'], $b['key_']]);
		$out = [];
		foreach ($items as $item) {
			if (!preg_match('/^linklens\.arp\[\d+\]$/', $item['key_'])) {
				continue;
			}
			$json = json_decode((string) $item['lastvalue'], true);
			foreach (is_array($json) && is_array($json['m'] ?? null) ? $json['m'] : [] as $mac => $ip) {
				// an IPv4 address in its usual form: no other text (an empty one) is an address to find a host by
				if (is_string($ip) && filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
					$out += [strtolower((string) $mac) => $ip];
				}
			}
		}

		return $out;
	}

	/**
	 * Where the devices of the MAC address tables are connected: ports without LLDP / CDP neighbor (shown, link not
	 * down), the addresses of the switches and of the LLDP / CDP neighbors left out; an address seen on several such
	 * ports belongs to the one with the fewest addresses (then the lowest hostid, ifIndex). Returns
	 * [[host, port, addresses placed there, count], ...]; count > MAC_EDGE_MAX: only the number is known. As
	 * mac_candidates() of cli/linklens_cli.py.
	 */
	private static function candidates(array $hosts): array {
		$own = [];
		foreach ($hosts as $host) {
			$own[self::macHex(is_array($host['local']) ? ($host['local']['chassis_id'] ?? '') : '')] = true;
			foreach ($host['ports'] as $port) {
				$own[self::macHex($port['mac'] ?? '')] = true;
				foreach ($port['nbrs'] as $nbr) {
					$own[self::macHex($nbr['chassis_id'] ?? '')] = true;
					$own[self::macHex($nbr['port_id'] ?? '')] = true;
				}
			}
		}
		unset($own['']);
		$cands = [];
		foreach ($hosts as $host) {
			foreach ($host['ports'] as $port) {
				$f = $port['fdb'] ?? null;
				if ($f === null || $port['nbrs'] || empty($port['show'])
						|| (($port['oper'] ?? null) !== null && (int) $port['oper'] !== 1)) {
					continue;
				}
				$macs = $f['n'] <= self::MAC_EDGE_MAX
					? array_values(array_filter($f['macs'], static fn(string $m): bool => !array_key_exists($m, $own)))
					: [];
				$n = $f['n'] > self::MAC_EDGE_MAX ? $f['n'] : count($macs);
				if ($n > 0) {
					$cands[] = [$host, $port, $macs, $n];
				}
			}
		}
		usort($cands, static fn(array $a, array $b): int =>
			[$a[3], (int) $a[0]['hostid'], (int) $a[1]['ifindex']] <=> [$b[3], (int) $b[0]['hostid'], (int) $b[1]['ifindex']]
		);
		$best = [];
		foreach ($cands as $i => $c) {
			foreach ($c[2] as $m) {
				$best += [$m => $i];
			}
		}
		$out = [];
		foreach ($cands as $i => [$host, $port, $macs, $n]) {
			$macs = array_values(array_filter($macs, static fn(string $m): bool => $best[$m] === $i));
			if ($macs || $n > self::MAC_EDGE_MAX) {
				$out[] = [$host, $port, $macs, $n];
			}
		}

		return $out;
	}

	/**
	 * Devices without LLDP / CDP from the MAC address tables, nodes / links marked "inferred": one address on a
	 * port: the device (a Zabbix host when its ARP address is one, else node "m:<address>"); more: a group
	 * "g:<hostid>:<ifindex>" of n devices, with the Zabbix hosts among them behind it. As _mac_devices() /
	 * add_mac_devices() of cli/linklens_cli.py.
	 */
	public static function devices(array $hosts, array &$nodes, array &$links, array $arp): void {
		$places = self::candidates($hosts);
		$owners = self::owners($places, $hosts, $arp);
		foreach ($places as [$host, $port, $macs, $n]) {
			// where the lines of the port start (addLink())
			$at_port = ['node' => 'h:'.$host['hostid'], 'end' => 'i'.$port['ifindex'], 'switch' => $host['hostid'],
				'port' => $port
			];
			if ($n === 1 && count($macs) === 1) {
				self::addDevice($nodes, $links, $at_port, $macs[0], $owners[$macs[0]]);
				continue;
			}
			$gid = 'g:'.$host['hostid'].':'.$port['ifindex'];
			$nodes[$gid] = ['id' => $gid, 'kind' => 'macgroup', 'label' => '', 'count' => $n,
				'members' => array_map(static fn(string $m): array => ['mac' => self::fmtMac($m),
					'vendor' => Oui::label($m), 'ip' => $owners[$m]['ip'], 'host' => $owners[$m]['host']['name'] ?? ''
				], $macs),
				'inferred' => true
			];
			self::addLink($links, $at_port, $gid, 'g', null);
			// the Zabbix hosts of the group, behind it: lines of no port
			$at_group = ['node' => $gid, 'end' => 'g', 'switch' => $host['hostid'], 'port' => null];
			foreach ($macs as $m) {
				if ($owners[$m]['host'] !== null) {
					self::addDevice($nodes, $links, $at_group, $m, $owners[$m]);
				}
			}
		}
	}

	/**
	 * Who has the addresses of the places (candidates()): address => ['ip' => its ARP address ('' when not known),
	 * 'host' => the Zabbix host with an interface at that address (hostid, host, name) or null]. An address without
	 * an ARP address is nobody's: the interfaces with a DNS name alone have the address '' too.
	 */
	private static function owners(array $places, array $hosts, array $arp): array {
		[$by_ip, $names] = self::addressHosts($places, $hosts, $arp);
		$owners = [];
		foreach ($places as [, , $macs]) {
			foreach ($macs as $m) {
				$ip = $arp[$m] ?? '';
				$hostid = $ip !== '' ? ($by_ip[$ip] ?? null) : null;
				$owners[$m] = ['ip' => $ip, 'host' => $hostid !== null ? ($names[(string) $hostid] ?? null) : null];
			}
		}

		return $owners;
	}

	/**
	 * The node of the device with the address $m ($owner of owners()) and its line from $from (addLink()); no line
	 * for the switch itself (its own address on one of its ports).
	 */
	private static function addDevice(array &$nodes, array &$links, array $from, string $m, array $owner): void {
		$device = self::deviceNode($m, $owner);
		$nodes[$device['id']] ??= $device;
		$hostid = $device['hostid'] ?? null;
		if ($hostid !== (string) $from['switch']) {
			self::addLink($links, $from, $device['id'], 'm'.$m, $hostid);
		}
	}

	/** The node of the device with the address $m: the Zabbix host that has its ARP address, else "m:<address>". */
	private static function deviceNode(string $m, array $owner): array {
		if ($owner['host'] !== null) {
			$hostid = (string) $owner['host']['hostid'];

			return ['id' => 'h:'.$hostid, 'kind' => 'host', 'hostid' => $hostid, 'host' => $owner['host']['host'],
				'label' => $owner['host']['name'], 'ip' => $owner['ip'], 'in_scope' => false, 'inferred' => true
			];
		}

		return ['id' => 'm:'.$m, 'kind' => 'mac', 'label' => $owner['ip'] !== '' ? $owner['ip'] : self::fmtMac($m),
			'ip' => $owner['ip'], 'mac' => self::fmtMac($m), 'vendor' => Oui::label($m), 'inferred' => true
		];
	}

	/**
	 * A line once (by its two ends, "<node>/<end>" sorted) from $from (['node', 'end', 'switch' => the hostid of the
	 * switch, 'port' => the port of the switch the line is of, null behind a group]) to the node $b.
	 */
	private static function addLink(array &$links, array $from, string $b, string $b_end, ?string $b_hostid): void {
		$pair = [$from['node'].'/'.$from['end'], $b.'/'.$b_end];
		sort($pair, SORT_STRING);
		$key = implode('|', $pair);
		$links[$key] ??= self::inferredLink($key, $from, $b, $b_hostid);
	}

	/**
	 * The Zabbix hosts with the ARP addresses of the addresses of the places: [address => hostid, hostid => host
	 * (hostid, host, name)], the hosts of the map ($hosts) and the others the user can read.
	 */
	private static function addressHosts(array $places, array $hosts, array $arp): array {
		$ips = [];
		foreach ($places as [, , $macs]) {
			foreach ($macs as $m) {
				if (array_key_exists($m, $arp)) {
					$ips[$arp[$m]] = true;
				}
			}
		}
		$by_ip = LinkLensRepository::hostsByIp(array_keys($ips));
		$names = [];
		$missing = array_values(array_diff(array_unique(array_values($by_ip)), array_map('strval', array_keys($hosts))));
		if ($missing) {
			foreach (API::Host()->get(['output' => ['hostid', 'host', 'name'], 'hostids' => $missing]) as $f) {
				$names[$f['hostid']] = $f;
			}
		}
		foreach ($hosts as $hostid => $host) {
			$names[(string) $hostid] = $host;
		}

		return [$by_ip, $names];
	}

	/**
	 * A line of the map data from $from (addLink(): a port of a switch, or a group) to a device or a group of the
	 * MAC address tables: the metrics of the port, marked "inferred".
	 */
	private static function inferredLink(string $id, array $from, string $b, ?string $b_hostid): array {
		$port = $from['port'] ?? [];
		$utils = array_filter([$port['util_in'] ?? null, $port['util_out'] ?? null], static fn($v) => $v !== null);

		return [
			'id' => $id, 'a' => $from['node'], 'a_hostid' => $from['port'] !== null ? $from['switch'] : null,
			'a_ifindex' => $port['ifindex'] ?? null, 'a_port' => $port['name'] ?? '', 'b' => $b,
			'b_hostid' => $b_hostid, 'b_ifindex' => null, 'b_port' => '', 'in_bps' => $port['in_bps'] ?? null,
			'out_bps' => $port['out_bps'] ?? null, 'util' => $utils ? max($utils) : null,
			'speed' => $port['speed'] ?? null, 'oper' => $port['oper'] ?? null, 'problem' => $port['problem'] ?? false,
			'proto' => 'mac', 'inferred' => true, 'a_pvid' => $port['pvid'] ?? null, 'a_tagged' => $port['tagged_vlans'] ?? null,
			'b_pvid' => null, 'b_tagged' => null
		];
	}

	private static function fmtMac(string $m): string {
		return implode(':', str_split($m, 2));
	}
}
