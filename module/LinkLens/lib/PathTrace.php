<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the path between two IPv4 addresses through the routers / L3 switches in Zabbix.
 *
 * From the interface addresses (linklens.ipaddr) and the routing tables (linklens.routes[*], template 7.0-11) of
 * the hosts in scope. Starts at the device with an interface in the network of the source and follows, device by
 * device, the longest matching route to the destination. The path stops at a device without a routing table item
 * (more routes than {$LINKLENS.ROUTE.MAX}, no IP-FORWARD-MIB, or an older template): status "no_table". Pure logic
 * on the tables: no API calls. Mirrors trace_path() of cli/linklens_cli.py and LOCAL.path of linklens.js.
 */

namespace Modules\LinkLens\Lib;

final class PathTrace {

	public const HOPS_MAX = 32;
	/** IANAipRouteProtocol of the routing table, as shown. */
	public const PROTOCOLS = [2 => 'connected', 3 => 'static', 8 => 'RIP', 9 => 'IS-IS', 13 => 'OSPF', 14 => 'BGP',
		16 => 'EIGRP'
	];

	/** hostid => ['r' => route groups, 'trunc' => routes left out] */
	private array $routes;
	/** address => [hostid, ifIndex] */
	private array $owner = [];
	/** hostid => [[network, prefix length, ifIndex, address], ...] (/1 to /31) */
	private array $subnets = [];
	/** hostid => routes sorted by prefix length (longest first): [[network, prefix length, group index], ...] */
	private array $sorted = [];

	/**
	 * @param array $addrs   hostid => [[ifIndex, address, prefix length], ...] (an address of several hosts: that of
	 *                       the lowest hostid)
	 * @param array $routes  hostid => ['r' => route groups, 'trunc' => routes left out]
	 */
	public function __construct(array $addrs, array $routes) {
		ksort($addrs);
		$this->routes = $routes;
		foreach ($addrs as $hostid => $rows) {
			foreach ($rows as [$ifindex, $ip, $len]) {
				$this->owner += [$ip => [(string) $hostid, $ifindex]];
				if ($len >= 1 && $len <= 31) {
					$this->subnets[(string) $hostid][] = [self::network(ip2long($ip), $len), $len, $ifindex, $ip];
				}
			}
		}
	}

	private static function network(int $ip, int $len): int {
		return $len === 0 ? 0 : $ip & (0xffffffff << (32 - $len)) & 0xffffffff;
	}

	/** The interface of a host in whose subnet $ip is: [network, prefix length, ifIndex, address] (the longest). */
	private function connected(string $hostid, int $ip): ?array {
		$best = null;
		foreach ($this->subnets[$hostid] ?? [] as $s) {
			if (self::network($ip, $s[1]) === $s[0] && ($best === null || $s[1] > $best[1])) {
				$best = $s;
			}
		}

		return $best;
	}

	/** The longest matching route of a host to $ip: [next hop, ifIndex, protocol, type, prefix, routes as long]. */
	private function route(string $hostid, int $ip): ?array {
		if (!array_key_exists($hostid, $this->sorted)) {
			$list = [];
			foreach ($this->routes[$hostid]['r'] as $g => $group) {
				foreach ($group[4] as $prefix) {
					[$net, $len] = array_pad(explode('/', $prefix, 2), 2, '');
					if (ip2long($net) !== false && ctype_digit($len) && (int) $len <= 32) {
						$list[] = [ip2long($net), (int) $len, $g];
					}
				}
			}
			usort($list, static fn(array $a, array $b): int => [$b[1], $a[2]] <=> [$a[1], $b[2]]);
			$this->sorted[$hostid] = $list;
		}
		$found = null;
		$same = 0;
		foreach ($this->sorted[$hostid] as [$net, $len, $g]) {
			if ($found !== null && $len < $found[1]) {
				break;
			}
			if (self::network($ip, $len) === $net) {
				$found ??= [$net, $len, $g];
				$same++;
			}
		}
		if ($found === null) {
			return null;
		}
		$group = $this->routes[$hostid]['r'][$found[2]];

		return [$group[0], $group[1], $group[2], $group[3], long2ip($found[0]).'/'.$found[1], $same];
	}

	/**
	 * The path from $src to $dst (IPv4 addresses).
	 *
	 * @return array ['status' => 'ok' | 'no_source' | 'no_route' | 'no_table' (the last hop has no routing table) |
	 *                'unmonitored' | 'blackhole' | 'loop', 'hops' => [hop, ...], 'gateways' => devices the source could
	 *                start at (more than one: the first hop is a guess), 'next' => the next hop that is not a
	 *                monitored device (status unmonitored)]
	 *   hop: ['hostid', 'in_ifindex' (null on the first), 'in_ip', 'out_ifindex', 'next' (address of the next hop,
	 *        '' when the destination is in a connected network), 'prefix' (route or connected network), 'proto'
	 *        (PROTOCOLS, or the number), 'via' => 'connected' | 'route' | 'local' (the destination
	 *        is the device itself), 'ecmp' => routes as long as the one followed, 'partial' => the routing table
	 *        of the device is cut off]
	 */
	public function trace(string $src, string $dst): array {
		$out = ['status' => 'ok', 'hops' => [], 'gateways' => 1, 'next' => ''];
		// the device the path starts at: the one with the address, else one with an interface in its network
		$start = $this->owner[$src] ?? $this->gateway(ip2long($src), $out['gateways']);
		if ($start === null) {
			$out['status'] = 'no_source';

			return $out;
		}

		[$hostid, $in] = $start;
		$in_ip = '';
		$seen = [];
		while (true) {
			if (array_key_exists($hostid, $seen) || count($out['hops']) >= self::HOPS_MAX) {
				$out['status'] = 'loop';
				break;
			}
			$seen[$hostid] = true;
			[$hop, $status, $next] = $this->forward($hostid, $in, $in_ip, $dst);
			$out['hops'][] = $hop;
			if ($next === null) {
				$out['status'] = $status;
				$out['next'] = $status === 'unmonitored' ? $hop['next'] : '';
				break;
			}
			[$hostid, $in] = $next;
			$in_ip = $hop['next'];
		}

		return $out;
	}

	/**
	 * The device a path from $ip starts at when no device has that address: of those with an interface in its network,
	 * the one in the longest network, then one with a routing table, then the one with the lowest address:
	 * [hostid, ifIndex], null when there is none. $count: how many devices are in that longest network.
	 */
	private function gateway(int $ip, int &$count): ?array {
		$cands = [];
		foreach (array_keys($this->subnets) as $hid) {
			$c = $this->connected((string) $hid, $ip);
			if ($c !== null) {
				$cands[] = [-$c[1], !array_key_exists($hid, $this->routes), ip2long($c[3]), (string) $hid, $c[2]];
			}
		}
		if (!$cands) {
			return null;
		}
		sort($cands);
		$longest = $cands[0][0];
		$count = count(array_filter($cands, static fn(array $c): bool => $c[0] === $longest));

		return [$cands[0][3], $cands[0][4]];
	}

	/**
	 * One device of the path to $dst, reached on interface $in from $in_ip ('' on the first): [its hop (see trace()),
	 * status of the path when it ends there ('ok', 'no_table', 'no_route', 'blackhole', 'unmonitored'), the next
	 * device [hostid, ifIndex] or null when the path ends there].
	 */
	private function forward(string $hostid, $in, string $in_ip, string $dst): array {
		$d = ip2long($dst);
		$hop = ['hostid' => $hostid, 'in_ifindex' => $in, 'in_ip' => $in_ip, 'out_ifindex' => null, 'next' => '',
			'prefix' => '', 'proto' => '', 'via' => 'local', 'ecmp' => 1, 'partial' => false
		];
		if (($this->owner[$dst][0] ?? null) === $hostid) {
			return [$hop, 'ok', null];
		}
		$c = $this->connected($hostid, $d);
		if ($c !== null) {
			return [['out_ifindex' => $c[2], 'prefix' => long2ip($c[0]).'/'.$c[1], 'proto' => 'connected',
				'via' => 'connected'
			] + $hop, 'ok', null];
		}
		if (!array_key_exists($hostid, $this->routes)) {
			return [$hop, 'no_table', null];
		}
		$hop['partial'] = $this->routes[$hostid]['trunc'] > 0;
		$r = $this->route($hostid, $d);
		if ($r === null) {
			return [$hop, 'no_route', null];
		}
		$hop = ['out_ifindex' => $r[1] ?: null, 'next' => $r[0], 'prefix' => $r[4],
			'proto' => self::PROTOCOLS[$r[2]] ?? (string) $r[2], 'via' => $r[0] === '' ? 'connected' : 'route',
			'ecmp' => $r[5]
		] + $hop;
		if ($r[3] === 2 || $r[3] === 5) {
			return [$hop, 'blackhole', null];	// route type reject / blackhole
		}
		if ($r[0] === '') {
			return [$hop, 'ok', null];	// the destination is in a network of the interface of the route
		}
		$next = $this->owner[$r[0]] ?? null;
		if ($next === null) {
			return [$hop, 'unmonitored', null];
		}
		if ($hop['out_ifindex'] === null) {
			// a recursive route (ifIndex 0): the interface in the network of the next hop
			$hop['out_ifindex'] = $this->connected($hostid, ip2long($r[0]))[2] ?? null;
		}

		return [$hop, 'ok', $next];
	}
}
