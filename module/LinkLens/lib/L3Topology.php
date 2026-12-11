<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the L3 view: the IPv4 addresses of the interfaces (template 7.0-10, linklens.ipaddr) as
 * subnets, the routing neighbors (OSPF / BGP) and the routing tables (template 7.0-11, linklens.l3 /
 * linklens.routes[...]). Logic mirrors cli/linklens_cli.py (l3_graph(), routing_neighbors(), route_tables()).
 */

namespace Modules\LinkLens\Lib;

use API;

class L3Topology {

	/** IPv4 addresses of the interfaces (template 7.0-10): the L3 view of the map */
	public const IPADDR_KEY = 'linklens.ipaddr';

	/** Routing neighbors (OSPF / BGP) and routing table of a router / L3 switch (template 7.0-11). */
	public const L3_KEY = 'linklens.l3';

	public const ROUTES_KEY_PREFIX = 'linklens.routes[';

	public const OSPF_STATES = [1 => 'down', 2 => 'attempt', 3 => 'init', 4 => 'two-way', 5 => 'exchange start',
		6 => 'exchange', 7 => 'loading', 8 => 'full'
	];

	public const BGP_STATES = [1 => 'idle', 2 => 'connect', 3 => 'active', 4 => 'open sent', 5 => 'open confirm',
		6 => 'established'
	];

	/** Routing neighbors not in Zabbix listed per device in the L3 view. */
	public const PEERS_MAX = 20;

	/** IPv4 addresses of the hosts' interfaces (linklens.ipaddr): hostid => [[ifIndex, address, prefix length], ...]. */
	public static function ipAddresses(array $hids): array {
		$out = [];
		if (!$hids) {
			return $out;
		}
		foreach (API::Item()->get([
			'output' => ['hostid', 'lastvalue', 'lastclock'],
			'hostids' => $hids,
			'filter' => ['key_' => self::IPADDR_KEY],
			'monitored' => true
		]) as $item) {
			$json = json_decode((string) $item['lastvalue'], true);
			if (!is_array($json) || !is_array($json['a'] ?? null) || $item['lastclock'] <= 0) {
				continue;
			}
			foreach ($json['a'] as $row) {
				if (is_array($row) && count($row) === 3 && is_int($row[0]) && is_string($row[1]) && is_int($row[2])
						&& ip2long($row[1]) !== false && $row[2] >= 0 && $row[2] <= 32) {
					$out[$item['hostid']][] = $row;
				}
			}
		}

		return $out;
	}

	/**
	 * Subnet of an interface address in the L3 view: [network as a number, "<network>/<length>"], null for the prefix
	 * lengths the view leaves out (shorter than /8; /32: loopbacks).
	 */
	private static function subnet(string $ip, int $len): ?array {
		if ($len < 8 || $len > 31) {
			return null;
		}
		$net = ip2long($ip) & (0xffffffff << (32 - $len)) & 0xffffffff;

		return [$net, long2ip($net).'/'.$len];
	}

	/**
	 * Subnets ("<network>/<length>") of the L3 view of the hosts in $scope (graph(): those of their interface
	 * addresses): the subnets that can appear on the map of these hosts (layouts: LayoutStore::redact()).
	 *
	 * @return array  subnet => true
	 */
	public static function subnetIds(array $scope): array {
		$ids = [];
		foreach (self::ipAddresses(array_map('strval', array_keys($scope))) as $rows) {
			foreach ($rows as [, $ip, $len]) {
				$subnet = self::subnet($ip, $len);
				if ($subnet !== null) {
					$ids[$subnet[1]] = true;
				}
			}
		}

		return $ids;
	}

	/** VLAN ID in the name of a VLAN interface (Vlan10, Vl10, Vlanif10, Vlan-interface10, irb.10, ve 10, BVI10), else null. */
	public static function interfaceVlan(string $name): ?int {
		return preg_match('/^(?:vlan(?:if|-interface)?|vl|irb|ve|bvi)[\s.\-]*(\d{1,4})$/i', trim($name), $m)
				&& (int) $m[1] >= 1 && (int) $m[1] <= 4094
			? (int) $m[1]
			: null;
	}

	/**
	 * L3 view of the map: the subnets of the hosts' interface addresses ($addrs: ipAddresses()) and the devices in them.
	 * Subnets from /8 to /31 ("net:<network>/<length>" nodes, the VLAN of the VLAN interfaces in them); /32 (loopbacks)
	 * left out. A device is in a subnet by its interface addresses, or (devices without them: the other hosts and
	 * the LLDP / CDP neighbors of the map) by its address, in the longest matching subnet. A subnet of /30 or /31
	 * with two devices is drawn as a line between them. "routes": the device has addresses in two subnets or more.
	 * A subnet used in several places (the same address space at two sites: subnetGroups()) is one subnet per place
	 * ("net:<network>/<length>|<device>", "reused"), told apart by the LLDP / CDP links of the map ($links).
	 * Returns ['nodes' => [...], 'links' => [...]]; as l3_graph() of cli/linklens_cli.py.
	 */
	public static function graph(array $hosts, array $nodes, array $links, array $addrs, array $routing = []): array {
		$nets = self::hostSubnets($hosts, $addrs);
		self::addByAddress($nets, $nodes);

		// devices with addresses in two subnets or more route between them
		$count = [];
		foreach ($nets as $net) {
			foreach ($net['members'] as $id => $m) {
				$count[$id] = ($count[$id] ?? 0) + ($m['own'] ? 1 : 0);
			}
		}
		$out_nodes = [];
		$out_links = [];
		$islands = self::islands($links);
		foreach ($nets as $cidr => $net) {
			$groups = self::subnetGroups($net['members'], $islands);
			foreach ($groups as $place => $members) {
				foreach (array_keys($members) as $id) {
					$out_nodes[$id] ??= $nodes[$id] + ['routes' => ($count[$id] ?? 0) >= 2];
				}
				// the subnet of one place: "<network>/<length>", with "|<device>" when it is used in several places
				self::addSubnet($cidr.$place, $cidr, $net['len'], $members, count($groups) > 1, $nodes, $out_nodes,
					$out_links
				);
			}
		}
		if ($routing) {
			self::routingLinks($routing, $addrs, $nodes, $out_nodes, $out_links);
		}

		return ['nodes' => array_values($out_nodes), 'links' => $out_links];
	}

	/**
	 * The subnets of the hosts' interface addresses (/8 to /31), in address order: "<network>/<length>" => ['net',
	 * 'len', 'members' => [node id => ['ifindex', 'port', 'ips', 'own' => true]]].
	 */
	private static function hostSubnets(array $hosts, array $addrs): array {
		$nets = [];
		foreach ($hosts as $hostid => $host) {
			$names = array_column($host['ports'], 'name', 'ifindex');
			foreach ($addrs[(string) $hostid] ?? [] as [$ifindex, $ip, $len]) {
				$subnet = self::subnet($ip, $len);
				if ($subnet === null) {
					continue;
				}
				[$net, $cidr] = $subnet;
				$nets[$cidr] ??= ['net' => $net, 'len' => $len, 'members' => []];
				$nets[$cidr]['members']['h:'.$hostid] ??= ['ifindex' => $ifindex, 'port' => (string) ($names[$ifindex] ?? ''),
					'ips' => [], 'own' => true
				];
				$nets[$cidr]['members']['h:'.$hostid]['ips'][] = $ip;
			}
		}
		uasort($nets, static fn(array $a, array $b): int => [$a['net'], $a['len']] <=> [$b['net'], $b['len']]);

		return $nets;
	}

	/**
	 * Adds to the subnets the devices of the map without interface addresses (the other hosts, the LLDP / CDP
	 * neighbors): by their address, in the longest matching subnet ('own' => false).
	 */
	private static function addByAddress(array &$nets, array $nodes): void {
		$by_len = $nets;
		uasort($by_len, static fn(array $a, array $b): int => $b['len'] <=> $a['len']);
		$placed = [];
		foreach ($nets as $net) {
			$placed += $net['members'];
		}
		foreach ($nodes as $id => $node) {
			$ip = ip2long((string) ($node['ip'] ?? ''));
			if ($ip === false || !empty($node['inferred']) || !in_array($node['kind'], ['host', 'ext'], true)
					|| array_key_exists($id, $placed)) {
				continue;
			}
			foreach ($by_len as $cidr => $net) {
				if (($ip & ((0xffffffff << (32 - $net['len'])) & 0xffffffff)) === $net['net']) {
					$nets[$cidr]['members'][$id] = ['ifindex' => null, 'port' => '', 'ips' => [$node['ip']], 'own' => false];
					break;
				}
			}
		}
	}

	/**
	 * The subnet $key ($cidr of one place) with its $members: a line between the two devices of a /30 or /31, else a
	 * subnet node ("net:<key>", with the VLAN most of its VLAN interfaces are in; "reused" when $reused) and a line
	 * from each member to it.
	 */
	private static function addSubnet(string $key, string $cidr, int $len, array $members, bool $reused, array $nodes,
			array &$out_nodes, array &$out_links): void {
		$end = static fn(string $id, array $m): array => [
			'hostid' => $nodes[$id]['hostid'] ?? null, 'ifindex' => $m['ifindex'], 'port' => $m['port'],
			'ip' => implode(', ', $m['ips'])
		];
		$ids = array_keys($members);
		if ($len >= 30 && count($members) === 2) {
			[$a, $b] = [$end($ids[0], $members[$ids[0]]), $end($ids[1], $members[$ids[1]])];
			$out_links[] = ['id' => 'l3:'.$key, 'a' => $ids[0], 'b' => $ids[1], 'cidr' => $cidr,
				'a_hostid' => $a['hostid'], 'a_ifindex' => $a['ifindex'], 'a_port' => $a['port'], 'a_ip' => $a['ip'],
				'b_hostid' => $b['hostid'], 'b_ifindex' => $b['ifindex'], 'b_port' => $b['port'], 'b_ip' => $b['ip'],
				'proto' => 'ip'
			];

			return;
		}
		$vlans = [];
		foreach ($members as $m) {
			$v = $m['own'] ? self::interfaceVlan($m['port']) : null;
			if ($v !== null) {
				$vlans[$v] = ($vlans[$v] ?? 0) + 1;
			}
		}
		arsort($vlans);
		$out_nodes['net:'.$key] = ['id' => 'net:'.$key, 'kind' => 'net', 'label' => $cidr, 'cidr' => $cidr,
			'vlan' => $vlans ? (int) array_key_first($vlans) : null, 'count' => count($members)
		] + ($reused ? ['reused' => true] : []);
		foreach ($members as $id => $m) {
			$a = $end((string) $id, $m);
			$out_links[] = ['id' => 'l3:'.$id.'|'.$cidr, 'a' => $id, 'b' => 'net:'.$key, 'cidr' => $cidr,
				'a_hostid' => $a['hostid'], 'a_ifindex' => $a['ifindex'], 'a_port' => $a['port'], 'a_ip' => $a['ip'],
				'b_hostid' => null, 'b_ifindex' => null, 'b_port' => '', 'b_ip' => '', 'proto' => 'ip'
			];
		}
	}

	/**
	 * Routing neighbors of the hosts (linklens.l3, template 7.0-11):
	 * hostid => ['rid' => OSPF router ID | null, 'as' => local AS | null,
	 *            'ospf' => [[neighbor address, neighbor router ID, state], ...],
	 *            'bgp' => [[peer address, peer AS | null, state, peer identifier], ...]]
	 * with the states as numbers (OSPF_STATES, BGP_STATES). As routing_neighbors() of cli/linklens_cli.py.
	 */
	public static function routingNeighbors(array $hids): array {
		$out = [];
		if (!$hids) {
			return $out;
		}
		foreach (API::Item()->get([
			'output' => ['hostid', 'lastvalue', 'lastclock'],
			'hostids' => $hids,
			'filter' => ['key_' => self::L3_KEY],
			'monitored' => true
		]) as $item) {
			$json = json_decode((string) $item['lastvalue'], true);
			if (!is_array($json) || $item['lastclock'] <= 0) {
				continue;
			}
			$rows = ['ospf' => [], 'bgp' => []];
			foreach (is_array($json['ospf'] ?? null) ? $json['ospf'] : [] as $r) {
				if (is_array($r) && count($r) === 3 && is_string($r[0]) && ip2long($r[0]) !== false && is_int($r[2])) {
					$rows['ospf'][] = [$r[0], is_string($r[1]) ? $r[1] : '', $r[2]];
				}
			}
			foreach (is_array($json['bgp'] ?? null) ? $json['bgp'] : [] as $r) {
				if (is_array($r) && count($r) === 4 && is_string($r[0]) && ip2long($r[0]) !== false && is_int($r[2])) {
					$rows['bgp'][] = [$r[0], is_int($r[1]) ? $r[1] : null, $r[2], is_string($r[3]) ? $r[3] : ''];
				}
			}
			if ($rows['ospf'] || $rows['bgp']) {
				$out[$item['hostid']] = [
					'rid' => is_string($json['rid'] ?? null) ? $json['rid'] : null,
					'as' => is_int($json['as'] ?? null) ? $json['as'] : null
				] + $rows;
			}
		}

		return $out;
	}

	/**
	 * Adds the routing neighbors to the L3 view: a link "rt|<protocol>|<a>|<b>" (proto 'ospf' / 'bgp', "state",
	 * "up": full or two-way / established on the sides that report it) between two devices of the map, the device
	 * found by the neighbor address among the interface addresses ($addrs) and the addresses of the nodes; neighbors
	 * that are not on the map in "peers" of the device (at most PEERS_MAX). Devices get "rid" / "as".
	 */
	private static function routingLinks(array $routing, array $addrs, array $nodes, array &$out_nodes,
			array &$out_links): void {
		$owner = [];
		foreach ($addrs as $hostid => $rows) {
			foreach ($rows as [, $ip]) {
				$owner += [$ip => 'h:'.$hostid];
			}
		}
		foreach ($nodes as $id => $node) {
			if (($node['ip'] ?? '') !== '' && empty($node['inferred'])) {
				$owner += [$node['ip'] => (string) $id];
			}
		}
		$adj = [];
		ksort($routing);
		foreach ($routing as $hostid => $r) {
			$a = 'h:'.$hostid;
			if (!array_key_exists($a, $nodes)) {
				continue;
			}
			$peers = [];
			foreach (['ospf' => self::OSPF_STATES, 'bgp' => self::BGP_STATES] as $proto => $states) {
				foreach ($r[$proto] as $row) {
					$state = $states[$row[2]] ?? 'unknown';
					$up = $proto === 'ospf' ? in_array($row[2], [4, 8], true) : $row[2] === 6;
					$b = $owner[$row[0]] ?? null;
					if ($b === null || $b === $a || !array_key_exists($b, $nodes)) {
						$peers[] = ['proto' => $proto, 'ip' => $row[0], 'state' => $state, 'up' => $up]
							+ ($proto === 'bgp' ? ['as' => $row[1]] : ['rid' => $row[1]]);
						continue;
					}
					$pair = [$a, $b];
					sort($pair, SORT_STRING);
					$key = 'rt|'.$proto.'|'.implode('|', $pair);
					$link = &$adj[$key];
					if ($link === null) {
						$link = ['id' => $key, 'a' => $pair[0], 'b' => $pair[1], 'cidr' => '', 'proto' => $proto,
							'state' => $state, 'up' => $up, 'a_ip' => '', 'b_ip' => '', 'a_port' => '', 'b_port' => '',
							'a_ifindex' => null, 'b_ifindex' => null,
							'a_hostid' => $nodes[$pair[0]]['hostid'] ?? null, 'b_hostid' => $nodes[$pair[1]]['hostid'] ?? null
						];
					}
					elseif (!$up && $link['up']) {
						[$link['up'], $link['state']] = [false, $state];
					}
					// the address of the neighbor is one of the other end
					$link[$b === $pair[0] ? 'a_ip' : 'b_ip'] = $row[0];
					unset($link);
				}
			}
			$out_nodes[$a] ??= $nodes[$a] + ['routes' => true];
			$out_nodes[$a] += array_filter(['rid' => $r['rid'], 'as' => $r['as']], static fn($v): bool => $v !== null);
			if ($peers) {
				$out_nodes[$a]['peers'] = array_slice($peers, 0, self::PEERS_MAX);
				$out_nodes[$a]['peers_more'] = max(0, count($peers) - self::PEERS_MAX);
			}
		}
		foreach ($adj as $link) {
			$out_nodes[$link['a']] ??= $nodes[$link['a']] + ['routes' => true];
			$out_nodes[$link['b']] ??= $nodes[$link['b']] + ['routes' => true];
			$out_links[] = $link;
		}
	}

	/**
	 * Routing tables of the hosts (linklens.routes[*], template 7.0-11): hostid => ['r' => [[next hop ("" = directly
	 * connected), ifIndex, protocol, type, [prefix, ...]], ...], 'trunc' => routes left out]. Hosts without the item
	 * (no routing table, or more routes than {$LINKLENS.ROUTE.MAX}) are missing.
	 */
	public static function routeTables(array $hids): array {
		$out = [];
		if (!$hids) {
			return $out;
		}
		foreach (API::Item()->get([
			'output' => ['hostid', 'key_', 'lastvalue', 'lastclock'],
			'hostids' => $hids,
			'search' => ['key_' => self::ROUTES_KEY_PREFIX],
			'startSearch' => true,
			'monitored' => true
		]) as $item) {
			$json = json_decode((string) $item['lastvalue'], true);
			if (!is_array($json) || !is_array($json['r'] ?? null) || $item['lastclock'] <= 0) {
				continue;
			}
			$groups = [];
			foreach ($json['r'] as $g) {
				if (is_array($g) && count($g) === 5 && is_string($g[0]) && is_int($g[1]) && is_int($g[2]) && is_int($g[3])
						&& is_array($g[4])) {
					$groups[] = [$g[0], $g[1], $g[2], $g[3], array_values(array_filter($g[4], 'is_string'))];
				}
			}
			$out[$item['hostid']] = ['r' => $groups, 'trunc' => is_int($json['trunc'] ?? null) ? $json['trunc'] : 0];
		}

		return $out;
	}

	/**
	 * Islands of the physical map: the devices joined by LLDP / CDP links, directly or through other devices (links
	 * inferred from the MAC address tables left out: they come and go with a display setting). Node id => island (the
	 * id of one of its devices); devices without such a link are in no island (not in the result).
	 */
	private static function islands(array $links): array {
		$parent = [];
		$find = static function (string $id) use (&$parent): string {
			while ($parent[$id] !== $id) {
				$parent[$id] = $parent[$parent[$id]];
				$id = $parent[$id];
			}

			return $id;
		};
		foreach ($links as $link) {
			$a = (string) $link['a'];
			$b = (string) $link['b'];
			if (!empty($link['inferred']) || $a === $b) {
				continue;
			}
			$parent[$a] ??= $a;
			$parent[$b] ??= $b;
			$parent[$find($a)] = $find($b);
		}
		$out = [];
		foreach (array_keys($parent) as $id) {
			$out[$id] = $find((string) $id);
		}

		return $out;
	}

	/**
	 * The devices of a subnet ($members: node id => member of graph()) by place: one group ('' => $members) unless
	 * the subnet is used in several places. It is when the same address is on devices of two islands ($islands:
	 * islands()): two sites with the same address space, each with its own gateway at the same address. Then each
	 * island is a subnet of its own ("|<device>" => members: the Zabbix host of the group with the lowest hostid, else
	 * its first neighbor not in Zabbix), and the devices in no island stay together ('').
	 *
	 * Devices of different islands with different addresses are one subnet: islands are also what a line between two
	 * sites joins (LLDP / CDP does not cross a carrier's network), and a device without LLDP / CDP is in no island.
	 */
	private static function subnetGroups(array $members, array $islands): array {
		$seen = [];
		$reused = false;
		foreach ($members as $id => $m) {
			$island = $islands[$id] ?? null;
			foreach ($island !== null ? $m['ips'] : [] as $ip) {
				if (array_key_exists($ip, $seen) && $seen[$ip] !== $island) {
					$reused = true;
					break 2;
				}
				$seen[$ip] = $island;
			}
		}
		if (!$reused) {
			return ['' => $members];
		}

		$by_island = [];
		foreach ($members as $id => $m) {
			$by_island[$islands[$id] ?? ''][$id] = $m;
		}
		$groups = [];
		foreach ($by_island as $island => $group) {
			$groups[$island === '' ? '' : '|'.self::groupAnchor(array_keys($group))] = $group;
		}

		return $groups;
	}

	/** The device a subnet of one place is named after: the Zabbix host with the lowest hostid, else the first other id. */
	private static function groupAnchor(array $ids): string {
		$hostids = [];
		foreach ($ids as $id) {
			if (preg_match('/^h:(\d+)$/D', (string) $id, $m)) {
				$hostids[] = $m[1];
			}
		}
		if ($hostids) {
			usort($hostids, static fn(string $a, string $b): int => [strlen($a), $a] <=> [strlen($b), $b]);

			return 'h:'.$hostids[0];
		}
		$ids = array_map('strval', $ids);
		sort($ids, SORT_STRING);

		return $ids[0];
	}
}
