<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - data access.
 * Reads the port table of each host (template "LinkLens LLDP by SNMP": the "linklens.ports.part[N]" JSON items,
 * or "linklens.ports" of templates before 7.0-4) and its link-down triggers, resolves LLDP neighbors to Zabbix hosts
 * and builds nodes / links for the map. Hosts are loaded in batches (only the hosts a view needs): see LinkLensViews.
 * The rest of what a host has is read by: PortMetrics (state, traffic and errors of the ports), PortDetails (LAG,
 * duplex, PoE, optical levels, the model), Vlans, MacTables (devices without LLDP) and L3Topology (the L3 view).
 * Logic mirrors cli/linklens_cli.py (LinkLensRepository).
 */

namespace Modules\LinkLens\Lib;

use API;

class LinkLensRepository {

	public const PORTS_KEY = 'linklens.ports';
	/** Parts of the port table (a Zabbix text value holds at most 65,535 bytes: about 200 ports). */
	public const PART_KEY_PREFIX = 'linklens.ports.part[';
	/** Counts of the port table and the chassis ID of the switch (template 7.0-5+). */
	public const STATS_KEY = 'linklens.ports.stats';
	/** Hosts loaded per API round trip when a view goes through many hosts. */
	public const BATCH = 50;
	/** Hosts whose item of one key (statistics, hub) one item.get reads. */
	private const ITEM_HOSTS_BATCH = 500;
	/**
	 * Port rows loaded at a time when a view goes through many hosts (batches()): about 11 KB of memory per row while
	 * a batch is loaded (lab), so a batch stays near 30 MB however large the switches are.
	 */
	public const ROW_BATCH = 2500;
	/**
	 * Port rows of the hosts on one map at most (mapScope()), besides the host limit: the map keeps the ports of
	 * every host it shows, and the browser draws every neighbor of them.
	 */
	public const MAP_PORT_LIMIT = 20000;
	/** Fields of a port that the map draws something for (graph()). */
	private const MAP_PORT_FIELDS = ['ifindex', 'name', 'descr', 'mac', 'show', 'nbrs', 'speed', 'oper', 'admin',
		'in_bps', 'out_bps', 'util_in', 'util_out', 'problem', 'fdb', 'pvid', 'tagged_vlans', 'lag', 'stp', 'duplex',
		'mtu'
	];
	/**
	 * Fields of the other ports of the map's hosts: what finds the remote port of a link (findRemotePort()), the
	 * VLANs, link aggregation, spanning tree state, speed, duplex and MTU of the remote end of a link (linkDetails()),
	 * and the name of an interface with an IP address (L3 view).
	 */
	private const MATCH_PORT_FIELDS = ['ifindex', 'name', 'descr', 'mac', 'show', 'nbrs', 'pvid', 'tagged_vlans', 'lag',
		'stp', 'speed', 'oper', 'duplex', 'mtu'
	];

	// ------------------------------------------------------------------ scope and per-host statistics

	/**
	 * Hosts in scope: monitored hosts with the template (item linklens.ports), sorted by visible name. A host group
	 * with its subgroups ("Network" with "Network/Tokyo"), as in the filters of Zabbix.
	 *
	 * @return array  hostid => ['hostid', 'host', 'name', 'ip', 'maintenance']
	 */
	public function scope(array $groupids = [], array $hostids = []): array {
		$options = [
			'output' => ['hostid'],
			'filter' => ['key_' => self::PORTS_KEY],
			'monitored' => true
		];
		if ($groupids) {
			$options['groupids'] = getSubGroups($groupids);
		}
		if ($hostids) {
			$options['hostids'] = $hostids;
		}
		$hids = array_values(array_unique(array_column(API::Item()->get($options), 'hostid')));
		if (!$hids) {
			return [];
		}

		$scope = [];
		foreach (API::Host()->get([
			'output' => ['hostid', 'host', 'name', 'maintenance_status'],
			'hostids' => $hids,
			'selectInterfaces' => ['ip', 'dns', 'useip', 'main', 'type']
		]) as $host) {
			$scope[$host['hostid']] = [
				'hostid' => $host['hostid'],
				'host' => $host['host'],
				'name' => $host['name'],
				'ip' => self::mainAddress($host['interfaces']),
				'maintenance' => $host['maintenance_status'] == 1
			];
		}
		uasort($scope, static fn(array $a, array $b): int => strnatcasecmp($a['name'], $b['name']));

		return $scope;
	}

	/**
	 * Statistics per host (linklens.ports.stats): ports, up, down, admin_down, nbr_ports, nbrs, rows, rows_all,
	 * chassis_id, sysname. Computed from the port table for hosts with an older template. Hosts without data are
	 * missing.
	 */
	public function stats(array $scope): array {
		$stats = [];
		foreach (array_chunk(array_keys($scope), self::ITEM_HOSTS_BATCH) as $chunk) {
			foreach (API::Item()->get([
				'output' => ['hostid', 'lastvalue'],
				'hostids' => $chunk,
				'filter' => ['key_' => self::STATS_KEY],
				'monitored' => true
			]) as $item) {
				$json = json_decode((string) $item['lastvalue'], true);
				if (is_array($json) && array_key_exists('rows', $json)) {
					$stats[$item['hostid']] = self::cleanStats($json);
				}
			}
		}
		$missing = array_values(array_diff(array_map('strval', array_keys($scope)), array_map('strval', array_keys($stats))));
		foreach (array_chunk($missing, self::BATCH) as $chunk) {
			foreach (self::portTables($chunk) as $hostid => $table) {
				$stats[$hostid] = self::tableStats($table);
			}
		}

		return $stats;
	}

	/**
	 * The statistics for the summary: a host with a built-in switching hub (Yamaha RTX, linklens.hub: template 7.0-13)
	 * has the ports of the hub counted one by one, as its front panel draws them (ports, up, down, admin_down:
	 * PortDetails::hubCounts()); the rest (the rows of the port list, the ports with neighbors) stays per interface.
	 * Only the hosts with a hub have their port table read.
	 */
	public function hubStats(array $stats): array {
		$hubs = [];
		foreach (array_chunk(array_keys($stats), self::ITEM_HOSTS_BATCH) as $chunk) {
			foreach (API::Item()->get([
				'output' => ['hostid', 'lastvalue', 'lastclock'],
				'hostids' => $chunk,
				'filter' => ['key_' => PortDetails::HUB_KEY],
				'monitored' => true
			]) as $item) {
				$json = strpos((string) $item['lastvalue'], '"hub"') !== false && $item['lastclock'] > 0
					? json_decode((string) $item['lastvalue'], true)
					: null;
				foreach (is_array($json['ports'] ?? null) ? $json['ports'] : [] as $ifindex => $raw) {
					$hub = is_array($raw) && ctype_digit((string) $ifindex) ? PortDetails::fields($raw)['hub'] ?? null : null;
					if ($hub !== null) {
						$hubs[$item['hostid']][(int) $ifindex] = $hub;
					}
				}
			}
		}
		foreach (array_chunk(array_map('strval', array_keys($hubs)), self::BATCH) as $chunk) {
			foreach (self::portTables($chunk) as $hostid => $table) {
				if (isset($stats[$hostid])) {
					$stats[$hostid] = PortDetails::hubCounts($table['ports'], $hubs[$hostid]) + $stats[$hostid];
				}
			}
		}

		return $stats;
	}

	/** Same counts as template/src/ports_stats.js, from a port table. */
	public static function tableStats(array $table): array {
		$local = is_array($table['local'] ?? null) ? $table['local'] : [];
		$s = ['v' => 1, 'ports' => 0, 'up' => 0, 'down' => 0, 'admin_down' => 0, 'nbr_ports' => 0, 'nbrs' => 0,
			'rows' => 0, 'rows_all' => 0, 'chassis_id' => (string) ($local['chassis_id'] ?? ''),
			'sysname' => (string) ($local['sysname'] ?? '')
		];
		foreach ($table['ports'] as $port) {
			$n = count($port['nbrs'] ?? []);
			$s['rows_all'] += max(1, $n);
			if (empty($port['show'])) {
				continue;
			}
			$s['ports']++;
			$s['rows'] += max(1, $n);
			$s['nbrs'] += $n;
			if ($n) {
				$s['nbr_ports']++;
			}
			if (($port['admin'] ?? null) === 2) {
				$s['admin_down']++;
			}
			elseif (($port['oper'] ?? null) === 1) {
				$s['up']++;
			}
			elseif (in_array($port['oper'] ?? null, [2, 6, 7], true)) {
				$s['down']++;
			}
		}

		return $s;
	}

	/** Chassis ID (lower case) => [hostid, ...] of the hosts in scope, for neighbor matching of hosts not loaded. */
	public static function chassisIndex(array $stats): array {
		$index = [];
		foreach ($stats as $hostid => $s) {
			if (($s['chassis_id'] ?? '') !== '') {
				$index[strtolower($s['chassis_id'])][] = (string) $hostid;
			}
		}

		return $index;
	}

	// ------------------------------------------------------------------ host entries: port table, metrics, link-down triggers, details

	/**
	 * Host entries with their ports (port table + per-port metrics + link-down triggers); neighbors not resolved.
	 *
	 * @param array  $hosts    hostid => scope row, in the wanted order
	 * @param string $metrics        'all': metrics of every port; 'traffic': traffic and utilization of every port,
	 *                               state / speed from the port table (front panel); 'nbr': as 'traffic', only of
	 *                               the ports with an LLDP neighbor and those of $extra (the map); 'none': no metric
	 *                               items (state / speed from the port table)
	 * @param array  $extra          hostid => [ifindex, ...]: further ports whose metrics are needed ('nbr')
	 * @param bool   $problems_only  only link-down triggers in problem state (port 'problem')
	 *
	 * @return array  hostid => entry (entry['error'] = 'no data' without a port table)
	 */
	public function entries(array $hosts, string $metrics = 'all', array $extra = [], bool $problems_only = false): array {
		if (!$hosts) {
			return [];
		}
		$hids = array_map('strval', array_keys($hosts));
		$tables = self::portTables($hids);
		$mindex = PortMetrics::forEntries($hids, $metrics, $tables, $extra);
		$tindex = self::linkDownTriggers($hids, $problems_only);
		$details = PortDetails::tables(array_map('strval', array_keys($tables)));

		$out = [];
		foreach ($hosts as $hostid => $host) {
			$out[$hostid] = self::hostEntry($host, $tables[$hostid] ?? null, $mindex[$hostid] ?? [], $tindex[$hostid] ?? [],
				$details[$hostid] ?? null
			);
		}

		return $out;
	}

	/**
	 * Link-down triggers of the hosts (map link indicators and port highlight): hostid => ifindex => trigger.
	 * $problems_only: only triggers in problem state.
	 */
	public static function linkDownTriggers(array $hids, bool $problems_only): array {
		$options = [
			'output' => ['triggerid', 'value', 'priority'],
			'hostids' => $hids,
			'monitored' => true,
			'tags' => [['tag' => 'linklens', 'value' => 'linkdown', 'operator' => TAG_OPERATOR_EQUAL]],
			'selectTags' => ['tag', 'value'],
			'selectHosts' => ['hostid']
		];
		if ($problems_only) {
			$options['filter'] = ['value' => TRIGGER_VALUE_TRUE];
		}

		$index = [];
		foreach (API::Trigger()->get($options) as $trigger) {
			$tags = array_column($trigger['tags'], 'value', 'tag');
			if (array_key_exists('ifindex', $tags) && $trigger['hosts']) {
				$index[$trigger['hosts'][0]['hostid']][(int) $tags['ifindex']] = $trigger;
			}
		}

		return $index;
	}

	/**
	 * Entry of a host: its scope row with the ports of its port table ($table, null when it has none), their metrics
	 * ($metrics: ifindex => metric => item), link-down triggers ($triggers: ifindex => trigger) and details
	 * ($details: PortDetails::tables(), template 7.0-11; the VLAN names of Cisco IOS when the port table has none).
	 */
	private static function hostEntry(array $host, ?array $table, array $metrics, array $triggers,
			?array $details = null): array {
		$entry = $host + [
			'lastclock' => $table['lastclock'] ?? 0,
			'local' => (object) [],
			'lldp_unmapped' => 0,
			'device' => null,
			'poe' => null,
			'ports' => [],
			'error' => null
		];
		if ($table === null) {
			$entry['error'] = 'no data';

			return $entry;
		}

		$entry['local'] = $table['local'] ?? [];
		$entry['lldp_unmapped'] = $table['lldp_unmapped'] ?? 0;
		$entry['device'] = $details['device'] ?? null;
		$entry['poe'] = $details['poe'] ?? null;
		$mtu = $details['mtu'] ?? null;
		if ($details !== null && $details['vlans'] && is_array($entry['local']) && empty($entry['local']['vlans'])) {
			$entry['local']['vlans'] = $details['vlans'];
		}
		foreach ($table['ports'] as $port) {
			$idx = (int) $port['ifindex'];
			if (isset($details['ports'][$idx])) {
				$port = PortDetails::apply($port, $details['ports'][$idx]);
			}
			// the MTU of the device for its Ethernet ports and link aggregations without one of their own
			if ($mtu !== null && !isset($port['mtu']) && in_array($port['type'] ?? null, PortDetails::MTU_TYPES, true)) {
				$port['mtu'] = $mtu;
			}
			$entry['ports'][] = self::entryPort($port, $metrics[$idx] ?? [], $triggers[$idx] ?? null);
		}

		return $entry;
	}

	/**
	 * Port of the port table with its metrics ($items: metric => item, PortMetrics::fields()) and link-down trigger:
	 * state and speed from the metric items when they have a value, else from the port table (speed in Mbps there).
	 */
	private static function entryPort(array $port, array $items, ?array $trigger): array {
		$metrics = PortMetrics::fields($items);

		return array_merge($port, $metrics, [
			'speed' => $metrics['speed'] ?: (is_numeric($port['speed'] ?? null) ? $port['speed'] * 1000000 : 0),
			'oper' => $metrics['oper'] ?? ($port['oper'] ?? null),
			'admin' => $metrics['admin'] ?? ($port['admin'] ?? null),
			'itemids' => (object) $metrics['itemids'],
			'problem' => $trigger && $trigger['value'] == TRIGGER_VALUE_TRUE,
			'nbrs' => $port['nbrs'] ?? []
		]);
	}

	// ------------------------------------------------------------------ batches of hosts, the map

	/**
	 * $hosts in name order, in batches of at most BATCH hosts and about ROW_BATCH port rows (as counted by the per-host
	 * statistics $stats, physical ports or every interface): large switches no longer pile up in one batch. A host
	 * with more rows gets a batch of its own.
	 */
	public static function batches(array $hosts, array $stats, bool $physical): \Generator {
		$batch = [];
		$rows = 0;
		foreach ($hosts as $hostid => $host) {
			$n = (int) ($stats[$hostid][$physical ? 'rows' : 'rows_all'] ?? 0);
			if ($batch && (count($batch) >= self::BATCH || $rows + $n > self::ROW_BATCH)) {
				yield $batch;
				$batch = [];
				$rows = 0;
			}
			$batch[$hostid] = $host;
			$rows += $n;
		}
		if ($batch) {
			yield $batch;
		}
	}

	/**
	 * The hosts of $scope on the map: in name order, at most $limit hosts and MAP_PORT_LIMIT port rows of every
	 * interface (per-host statistics $stats). A host whose rows do not fit any more is left out without ending the
	 * list: the count of one host (its statistics are a value of an item) does not hide those after it. The first host
	 * alone when none fits.
	 */
	public static function mapScope(array $scope, array $stats, int $limit): array {
		$out = [];
		$rows = 0;
		foreach ($scope as $hostid => $host) {
			if (count($out) >= $limit) {
				break;
			}
			$n = (int) ($stats[$hostid]['rows_all'] ?? 0);
			if ($rows + $n > self::MAP_PORT_LIMIT) {
				continue;
			}
			$out[$hostid] = $host;
			$rows += $n;
		}

		return $out ?: array_slice($scope, 0, 1, true);
	}

	/**
	 * Map: nodes and links of the hosts in scope (mapScope(): at most $limit hosts and MAP_PORT_LIMIT ports), loaded in
	 * batches. Ports with a neighbor (or bound to a line drawn by hand) keep the fields the map needs, the others only
	 * what finds the remote port of a link. $bind: ["hostid:ifindex", ...] ports of lines drawn by hand: their metrics
	 * are returned in "bound". "limit": the hosts shown when some were left out ("truncated"). $options (as
	 * LinkLensViews::graph()): "mac" with the devices without LLDP / CDP from the MAC address tables (nodes / links
	 * "inferred": MacTables::devices()), "l3" with the L3 view ("l3": L3Topology::graph()). Links carry the VLANs of
	 * their ends (a_pvid / a_tagged, b_pvid / b_tagged) and what differs at their ends ("mismatch", linkDetails()),
	 * hosts the VLANs of their ports ("vlans"), the VLAN names ("vlan_names") and their PoE power sources ("poe":
	 * PortDetails::poe()).
	 */
	public function graph(array $scope, array $stats, int $limit, array $bind = [], array $options = []): array {
		$mac = !empty($options['mac']);
		$shown = self::mapScope($scope, $stats, $limit);
		$truncated = count($shown) < count($scope);
		$scope = $shown;
		$extra = self::bindIndex($bind, $scope);
		$hosts = $this->mapHosts($scope, $stats, $extra, $mac);
		$this->resolveNeighbors($hosts, self::chassisIndex($stats), $scope);
		[$nodes, $links] = $this->buildGraph($hosts);
		if ($mac) {
			MacTables::devices($hosts, $nodes, $links, MacTables::arpTable(array_map('strval', array_keys($hosts))));
		}
		$bound = self::boundPorts($hosts, $extra);

		$out = [
			'nodes' => array_values($nodes),
			'links' => array_values($links),
			'hosts' => array_values(array_map(static fn(array $h): array => [
				'hostid' => $h['hostid'], 'host' => $h['host'], 'name' => $h['name'], 'ip' => $h['ip'],
				'problem' => $h['problem'], 'error' => $h['error'], 'vlans' => $h['vlans'],
				'vlan_names' => (object) Vlans::names($h['local']), 'device' => $h['device'], 'poe' => $h['poe']
			], $hosts)),
			'bound' => (object) $bound,
			'truncated' => $truncated,
			'limit' => $truncated ? count($scope) : $limit
		];
		if (!empty($options['l3'])) {
			$hids = array_map('strval', array_keys($hosts));
			$out['l3'] = L3Topology::graph($hosts, $nodes, $links, L3Topology::ipAddresses($hids), L3Topology::routingNeighbors($hids));
		}

		return $out;
	}

	/** The ports of $bind (["hostid:ifindex", ...]) on the hosts of $scope: hostid => [ifindex, ...]. */
	private static function bindIndex(array $bind, array $scope): array {
		$extra = [];
		foreach ($bind as $b) {
			[$hostid, $ifindex] = array_pad(explode(':', (string) $b, 2), 2, '');
			if (array_key_exists($hostid, $scope) && ctype_digit($ifindex)) {
				$extra[$hostid][] = (int) $ifindex;
			}
		}

		return $extra;
	}

	/**
	 * The entries of the hosts of the map (hostid => entry with "problem" and "vlans"), loaded in batches. A port
	 * that the map draws something for (with a neighbor, bound to a line drawn by hand: $extra of bindIndex(), or with
	 * addresses in the MAC address table when $mac) keeps the fields of MAP_PORT_FIELDS, the others only those of
	 * MATCH_PORT_FIELDS.
	 */
	private function mapHosts(array $scope, array $stats, array $extra, bool $mac): array {
		$keep = array_flip(self::MAP_PORT_FIELDS);
		$match = array_flip(self::MATCH_PORT_FIELDS);
		$hosts = [];
		foreach (self::batches($scope, $stats, false) as $batch) {
			// $mac: the ports with addresses in the MAC address table get their metrics too (the inferred lines)
			$fdb = $mac ? MacTables::fdbTables(array_map('strval', array_keys($batch))) : [];
			$batch_extra = $extra;
			foreach ($fdb as $hostid => $fdb_ports) {
				foreach (array_keys($fdb_ports) as $ifindex) {
					$batch_extra[$hostid][] = (int) $ifindex;
				}
			}
			$entries = $this->entries($batch, 'nbr', $batch_extra);
			MacTables::applyFdb($entries, $fdb);
			foreach ($entries as $hostid => $entry) {
				$entry['problem'] = (bool) array_filter(array_column($entry['ports'], 'problem'));
				$entry['vlans'] = Vlans::ofPorts($entry['ports']);
				$bound = array_flip($extra[$hostid] ?? []);
				foreach ($entry['ports'] as &$port) {
					// ports with devices from the MAC address table keep what their inferred line shows
					$port = array_intersect_key($port, $port['nbrs'] || array_key_exists((int) $port['ifindex'], $bound)
							|| $port['fdb'] !== null
						? $keep
						: $match
					);
				}
				unset($port);
				$hosts[$hostid] = $entry;
			}
		}

		return $hosts;
	}

	/** Ports of lines drawn by hand ($extra: hostid => [ifindex, ...]): "hostid:ifindex" => port data of the map. */
	private static function boundPorts(array $hosts, array $extra): array {
		$bound = [];
		foreach ($extra as $hostid => $indexes) {
			foreach ($hosts[$hostid]['ports'] ?? [] as $port) {
				if (in_array((int) $port['ifindex'], $indexes, true)) {
					$bound[$hostid.':'.$port['ifindex']] = self::boundPort($hosts[$hostid], $port);
				}
			}
		}

		return $bound;
	}

	private static function boundPort(array $host, array $port): array {
		$utils = array_filter([$port['util_in'], $port['util_out']], static fn($v) => $v !== null);

		return [
			'name' => $port['name'], 'in_bps' => $port['in_bps'], 'out_bps' => $port['out_bps'],
			'util' => $utils ? max($utils) : null, 'speed' => $port['speed'], 'oper' => $port['oper'],
			'problem' => $port['problem']
		];
	}

	// ------------------------------------------------------------------ one host; the port tables as read from the items

	/**
	 * One host of $scope with its ports (every metric) and resolved neighbors, null when it is not in $scope (the front
	 * panel map of the Zabbix map generation of LinkLens Pro).
	 */
	public function host(array $scope, array $stats, string $hostid): ?array {
		if (!array_key_exists($hostid, $scope)) {
			return null;
		}
		$entries = $this->entries([$hostid => $scope[$hostid]]);
		$this->resolveNeighbors($entries, self::chassisIndex($stats), $scope);

		return $entries[$hostid];
	}

	/**
	 * The ports with an LLDP / CDP neighbor of the hosts, from their port tables only (no metrics, triggers or
	 * details): hostid => [port, ...] in ifIndex order (EndpointFinder).
	 */
	public static function neighborPorts(array $hostids): array {
		$out = [];
		foreach (self::portTables($hostids) as $hostid => $table) {
			$ports = array_values(array_filter($table['ports'], static fn(array $port): bool => (bool) $port['nbrs']));
			usort($ports, static fn(array $a, array $b): int => $a['ifindex'] <=> $b['ifindex']);
			$out[$hostid] = $ports;
		}

		return $out;
	}

	/**
	 * Port table per host: the parts (linklens.ports.part[N]) put together, or linklens.ports for hosts with an
	 * older template. Part 0 carries the host data and the number of parts; parts beyond it are leftovers of a switch
	 * that got smaller (removed by the discovery later). Hosts without a complete table are missing.
	 *
	 * @return array  hostid => ['local' => .., 'lldp_unmapped' => .., 'ports' => [..], 'lastclock' => ..]
	 */
	private static function portTables(array $hostids): array {
		$parts = [];
		foreach (API::Item()->get([
			'output' => ['hostid', 'key_', 'lastvalue', 'lastclock'],
			'hostids' => $hostids,
			'search' => ['key_' => self::PART_KEY_PREFIX],
			'startSearch' => true,
			'monitored' => true
		]) as $item) {
			$json = json_decode((string) $item['lastvalue'], true);
			if (preg_match('/^linklens\.ports\.part\[(\d+)\]$/', $item['key_'], $m) && is_array($json)
					&& is_array($json['ports'] ?? null)) {
				$parts[$item['hostid']][(int) $m[1]] = ['lastclock' => (int) $item['lastclock']] + self::cleanTable($json);
			}
		}

		$tables = array_filter(array_map(static fn(array $host_parts): ?array => self::joinParts($host_parts), $parts),
			static fn(?array $table): bool => $table !== null
		);

		// hosts with a template before 7.0-4: the whole table in linklens.ports
		$older = array_values(array_diff($hostids, array_keys($parts)));
		if ($older) {
			foreach (API::Item()->get([
				'output' => ['hostid', 'lastvalue', 'lastclock'],
				'hostids' => $older,
				'filter' => ['key_' => self::PORTS_KEY],
				'monitored' => true
			]) as $item) {
				$json = json_decode((string) $item['lastvalue'], true);
				if (is_array($json) && is_array($json['ports'] ?? null)) {
					$tables[$item['hostid']] = ['lastclock' => (int) $item['lastclock']] + self::cleanTable($json);
				}
			}
		}

		return $tables;
	}

	/** Text fields of a port / neighbor of the port table; the others with a number or null. */
	private const PORT_TEXT = ['name', 'descr', 'alias', 'mac', 'tagged_vlans', 'nbr_label'];
	/** Characters of a text of a port or a neighbor at most (not of tagged_vlans: a list of VLANs). */
	private const PORT_TEXT_MAX = 255;
	/** Fields of a port that are numbers: an integer, null for anything else. */
	private const PORT_NUMBERS = ['speed', 'oper', 'admin', 'type', 'pvid', 'show', 'mtu', 'port_subtype'];
	/**
	 * Fields of a port that the module sets itself (its metric items, link-down trigger, MAC address table and details;
	 * "triggerid": LinkLens Pro): never taken from the item value.
	 */
	private const PORT_LOADED = ['itemids', 'problem', 'fdb', 'triggerid', 'in_bps', 'out_bps', 'util_in', 'util_out',
		'in_err', 'out_err', 'lag', 'duplex', 'stp', 'poe', 'rx_dbm', 'tx_dbm', 'xcvr', 'hub'
	];
	private const NBR_TEXT = ['sysname', 'chassis_id', 'port_id', 'port_desc', 'sys_desc', 'mgmt_ip'];
	/** Fields of a neighbor that the module sets itself (resolvedNeighbor()): never taken from the item value. */
	private const NBR_RESOLVED = ['hostid', 'host_name', 'host_tech', 'node', 'in_scope', 'self'];
	/** A count of the statistics item at most: sums over the hosts of a scope stay integers. */
	private const STAT_MAX = 1000000;

	/**
	 * A port table (or a part of it) as the template writes it, with the types the module expects: the item value
	 * can also be written by others (a trapper item, history.push, an older or changed template) and is never trusted
	 * as it is. Ports without an ifIndex are left out; texts are strings, numbers integers (or null), "nbrs" a list of
	 * neighbors, "caps" a list of strings; other fields are kept only as plain values. One host with a value of
	 * another shape must not break the views of everybody who has it in scope.
	 */
	public static function cleanTable(array $json): array {
		$out = [];
		foreach ($json as $key => $value) {
			if ($key === 'ports' || $key === 'local') {
				continue;
			}
			if (is_scalar($value) || $value === null) {
				$out[$key] = $value;
			}
		}
		$out['lldp_unmapped'] = self::intOrNull($json['lldp_unmapped'] ?? 0) ?? 0;
		$local = is_array($json['local'] ?? null) ? $json['local'] : [];
		$out['local'] = [
			'chassis_id' => self::text($local['chassis_id'] ?? ''),
			'sysname' => self::text($local['sysname'] ?? ''),
			'vlans' => array_map([self::class, 'text'], array_filter(is_array($local['vlans'] ?? null) ? $local['vlans'] : [],
				static fn($v): bool => is_scalar($v)
			))
		];
		$out['ports'] = [];
		foreach (is_array($json['ports'] ?? null) ? $json['ports'] : [] as $port) {
			$port = is_array($port) ? self::cleanPort($port) : null;
			if ($port !== null) {
				$out['ports'][] = $port;
			}
		}

		return $out;
	}

	private static function cleanPort(array $port): ?array {
		$ifindex = self::intOrNull($port['ifindex'] ?? null);
		if ($ifindex === null || $ifindex < 0) {
			return null;
		}
		$out = [];
		foreach ($port as $key => $value) {
			if ($key === 'nbrs' || in_array($key, self::PORT_LOADED, true)) {
				continue;
			}
			if ($key === 'tagged_vlans') {
				$out[$key] = $value === null ? null : self::text($value);
			}
			elseif (in_array($key, self::PORT_TEXT, true)) {
				$out[$key] = self::portText($value);
			}
			elseif (in_array($key, self::PORT_NUMBERS, true)) {
				$out[$key] = is_bool($value) ? (int) $value : self::intOrNull($value);
			}
			elseif (is_int($value) || is_float($value) || is_bool($value) || $value === null) {
				$out[$key] = is_bool($value) ? (int) $value : $value;
			}
			elseif (is_string($value)) {
				$out[$key] = is_numeric($value) ? self::intOrNull($value) : self::portText($value);
			}
		}
		$out['ifindex'] = $ifindex;
		$out['name'] = $out['name'] ?? '';
		$out['nbrs'] = [];
		foreach (is_array($port['nbrs'] ?? null) ? $port['nbrs'] : [] as $nbr) {
			if (is_array($nbr)) {
				$out['nbrs'][] = self::cleanNeighbor($nbr);
			}
		}

		return $out;
	}

	private static function cleanNeighbor(array $nbr): array {
		$out = [];
		foreach ($nbr as $key => $value) {
			if (in_array($key, self::NBR_RESOLVED, true)) {
				continue;
			}
			if (in_array($key, self::NBR_TEXT, true)) {
				if ($value !== null) {
					$out[$key] = self::portText($value);
				}
			}
			elseif ($key === 'proto') {
				// the protocol the neighbor was found by: the template names it for CDP only
				$out[$key] = $value === 'cdp' ? 'cdp' : 'lldp';
			}
			elseif ($key === 'caps') {
				$out['caps'] = array_values(array_map([self::class, 'portText'],
					array_filter(is_array($value) ? $value : [], static fn($v): bool => is_string($v))
				));
			}
			elseif (is_int($value) || is_float($value) || $value === null) {
				$out[$key] = $value;
			}
			elseif (is_string($value) && is_numeric($value)) {
				$out[$key] = self::intOrNull($value);
			}
		}
		$out['caps'] = $out['caps'] ?? [];

		return $out;
	}

	/** The statistics item (template/src/ports_stats.js) with numbers and texts as such. */
	private static function cleanStats(array $json): array {
		$out = ['v' => 1];
		foreach (['ports', 'up', 'down', 'admin_down', 'nbr_ports', 'nbrs', 'rows', 'rows_all'] as $key) {
			$out[$key] = min(self::STAT_MAX, max(0, self::intOrNull($json[$key] ?? 0) ?? 0));
		}
		$out['chassis_id'] = self::text($json['chassis_id'] ?? '');
		$out['sysname'] = self::text($json['sysname'] ?? '');

		return $out;
	}

	/**
	 * A scalar as text, without control characters (as _text() of the CLI): a CSV of the CLI cannot have a NUL, a
	 * front panel definition no port name with a tab or a line break (PanelDefinition).
	 */
	public static function text($value): string {
		return is_scalar($value) ? preg_replace('/[\x00-\x1f\x7f]/', '', (string) $value) : '';
	}

	/** A text of a port or a neighbor: PORT_TEXT_MAX characters at most. */
	private static function portText($value): string {
		return mb_substr(self::text($value), 0, self::PORT_TEXT_MAX, 'UTF-8');
	}

	private static function intOrNull($value): ?int {
		if (is_int($value)) {
			return $value;
		}
		if ((is_float($value) || (is_string($value) && is_numeric($value))) && abs((float) $value) < PHP_INT_MAX) {
			return (int) $value;
		}

		return null;
	}

	/**
	 * Port table of a host from its parts (part number => part): null when incomplete (a part not collected yet, or
	 * from a different split).
	 */
	private static function joinParts(array $host_parts): ?array {
		$count = (int) ($host_parts[0]['parts'] ?? 0);
		if ($count < 1) {
			return null;
		}
		$table = [
			'local' => $host_parts[0]['local'] ?? [],
			'lldp_unmapped' => $host_parts[0]['lldp_unmapped'] ?? 0,
			'ports' => [],
			'lastclock' => 0
		];
		for ($k = 0; $k < $count; $k++) {
			if (!array_key_exists($k, $host_parts) || (int) ($host_parts[$k]['parts'] ?? 0) !== $count) {
				return null;
			}
			array_push($table['ports'], ...$host_parts[$k]['ports']);
			$table['lastclock'] = max($table['lastclock'], $host_parts[$k]['lastclock']);
		}

		return $table;
	}

	// ------------------------------------------------------------------ LLDP / CDP neighbors -> Zabbix hosts

	public static function norm($s): string {
		return strtolower(preg_replace('/\s+/', '', (string) $s));
	}

	public static function shortName($s): string {
		$s = strtolower(trim((string) $s));

		if (preg_match('/^\d+\.\d+\.\d+\.\d+$/', $s)) {
			return $s;
		}

		return explode('.', $s)[0];
	}

	private static function mainAddress(array $interfaces): string {
		$main = null;
		foreach ($interfaces as $interface) {
			if ($interface['main'] == 1 && $interface['type'] == 2) {
				$main = $interface;
				break;
			}
		}
		if ($main === null && $interfaces) {
			$main = reset($interfaces);
		}
		if ($main === null) {
			return '';
		}

		return $main['useip'] == 1 ? $main['ip'] : $main['dns'];
	}

	/**
	 * Neighbor -> Zabbix host: chassis ID (of the hosts loaded and of $chassis: chassisIndex() of the whole scope),
	 * then host name / visible name, then management IP. Sets nbr hostid / host_name / host_tech / node and in_scope
	 * (the neighbor is a host in $scope: hostid => scope row).
	 */
	public function resolveNeighbors(array &$out_hosts, array $chassis = [], array $scope = []): void {
		$names = [];
		$ips = [];
		foreach ($out_hosts as $host) {
			$cid = is_array($host['local']) ? ($host['local']['chassis_id'] ?? '') : '';
			if ($cid !== '' && !in_array((string) $host['hostid'], $chassis[strtolower($cid)] ?? [], true)) {
				$chassis[strtolower($cid)][] = (string) $host['hostid'];
			}
		}
		foreach (self::neighbors($out_hosts) as [, , $nbr]) {
			if (($nbr['sysname'] ?? '') !== '') {
				$names += array_fill_keys(DeviceNames::searchNames($nbr['sysname']), true);
			}
			if (($nbr['mgmt_ip'] ?? '') !== '') {
				$ips[$nbr['mgmt_ip']] = true;
			}
		}

		[$by_name, $extra_hosts] = self::hostsByName(array_keys($names));
		$by_ip = self::hostsByIp(array_keys($ips));
		// hosts found by IP address only
		$missing = array_values(array_filter(array_unique(array_values($by_ip)),
			static fn($hid): bool => !array_key_exists($hid, $extra_hosts) && !array_key_exists($hid, $out_hosts)
				&& !array_key_exists($hid, $scope)
		));
		if ($missing) {
			foreach (API::Host()->get(['output' => ['hostid', 'host', 'name'], 'hostids' => $missing]) as $f) {
				$extra_hosts[$f['hostid']] = $f;
			}
		}

		// names of the hosts a neighbor can be: hosts loaded, then the scope, then the hosts found
		$known = array_map(static fn(array $h): array => ['name' => $h['name'], 'host' => $h['host']], $out_hosts)
			+ $scope + $extra_hosts;
		$in_scope = array_fill_keys(array_keys($out_hosts), true) + array_fill_keys(array_keys($scope), true);
		$match = [$chassis, $by_name, $by_ip];
		foreach ($out_hosts as $hostid => &$host) {
			foreach ($host['ports'] as &$port) {
				foreach ($port['nbrs'] as &$nbr) {
					$nbr = self::resolvedNeighbor($nbr, $hostid, $match, $known, $in_scope);
				}
				unset($nbr);
			}
			unset($port);
		}
		unset($host);
	}

	/** Every LLDP neighbor of the hosts (hostid => entry): [host, port, neighbor], in host and port order. */
	private static function neighbors(array $hosts): \Generator {
		foreach ($hosts as $host) {
			foreach ($host['ports'] as $port) {
				foreach ($port['nbrs'] as $nbr) {
					yield [$host, $port, $nbr];
				}
			}
		}
	}

	/** Names (shortName()) per host.get of hostsByName(). */
	private const NAME_BATCH = 100;

	/**
	 * Hosts whose host name / visible name has one of the short names $names (shortName()):
	 * [DeviceNames::index(), hostid => host]. Searched by the start of the names, NAME_BATCH names at a time and without a
	 * limit (a short name can start the names of many hosts: a limit could leave out the host itself); only the hosts
	 * whose short name is one of $names are kept. An empty name (the short
	 * name of a sysName of blanks or dots only, such as "." sent by any device on a port) is left out: Zabbix ignores an
	 * empty search, so a host.get with only that one would return every host.
	 */
	private static function hostsByName(array $names): array {
		$hosts = [];
		$names = array_values(array_unique(array_filter(array_map('strval', $names), 'strlen')));
		foreach (array_chunk($names, self::NAME_BATCH) as $chunk) {
			$wanted = array_fill_keys($chunk, true);
			foreach (API::Host()->get([
				'output' => ['hostid', 'host', 'name'],
				'search' => ['host' => $chunk, 'name' => $chunk],
				'startSearch' => true,
				'searchByAny' => true,
				'sortfield' => 'hostid'
			]) as $f) {
				if (array_key_exists(self::shortName($f['host']), $wanted)
						|| array_key_exists(self::shortName($f['name']), $wanted)) {
					$hosts[$f['hostid']] = $f;
				}
			}
		}

		return [DeviceNames::index($hosts), $hosts];
	}

	/**
	 * Hosts with an interface with one of the IP addresses: ip => hostid (the first interface). An address that
	 * names no device (ipKey()) finds none: a neighbor that announces 127.0.0.1 is not the Zabbix server.
	 */
	public static function hostsByIp(array $ips): array {
		$keys = array_filter(array_combine($ips, array_map([self::class, 'ipKey'], $ips)), 'strlen');
		if (!$keys) {
			return [];
		}
		$hosts = [];
		foreach (API::HostInterface()->get(['output' => ['hostid', 'ip'], 'filter' => [
			'ip' => array_values(array_unique(array_merge(array_map('strval', array_keys($keys)), array_values($keys))))
		]]) as $interface) {
			$hosts += [self::ipKey($interface['ip']) => $interface['hostid']];
		}

		return array_filter(array_map(static fn(string $key) => $hosts[$key] ?? null, $keys));
	}

	/**
	 * What an IP address is compared by: an IPv6 address in its short form ("2001:db8:0:0:0:0:0:1" is
	 * "2001:db8::1"); '' for one that names no device: not an address, loopback, link-local, multicast, ...
	 * (Discovery::hostAddress()). As ip_key() of the CLI.
	 */
	public static function ipKey(string $ip): string {
		if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) === false) {
			return Discovery::hostAddress($ip) ? $ip : '';
		}
		$short = inet_ntop(inet_pton($ip));

		return preg_match('/^(::1?$|fe[89ab]|ff)/', $short) ? '' : $short;
	}

	/**
	 * Neighbor of host $hostid with its Zabbix host (hostid, host_name, host_tech, node "h:<hostid>", in_scope), or
	 * with the node id of a neighbor not in Zabbix. $match: the arguments of hostOfNeighbor() after the neighbor.
	 */
	private static function resolvedNeighbor(array $nbr, $hostid, array $match, array $known, array $in_scope): array {
		$hid = self::hostOfNeighbor($nbr, ...$match);
		if ($hid === null || $hid == $hostid) {
			$nbr['node'] = self::extNodeId($nbr);
			if ($hid !== null) {
				// the switch hears its own frames (a loop): not a device missing in Zabbix
				$nbr['self'] = true;
			}

			return $nbr;
		}

		$src = $known[$hid] ?? ['name' => '', 'host' => ''];
		$nbr['hostid'] = (string) $hid;
		$nbr['host_name'] = $src['name'];
		$nbr['host_tech'] = $src['host'];
		$nbr['node'] = 'h:'.$hid;
		$nbr['in_scope'] = array_key_exists($hid, $in_scope);

		return $nbr;
	}

	/**
	 * Hostid of the Zabbix host of a neighbor, null: none. By chassis ID ($chassis: chassisIndex()), then host name /
	 * visible name ($by_name: DeviceNames::index()), then management IP ($by_ip: ip => hostid). A chassis ID that several
	 * hosts have (a device in Zabbix twice, cloned virtual switches) tells them apart only by the name or the address,
	 * else it is the host added last (the highest ID).
	 */
	public static function hostOfNeighbor(array $nbr, array $chassis, array $by_name, array $by_ip): ?string {
		$hids = $chassis[strtolower($nbr['chassis_id'] ?? '')] ?? [];
		if (count($hids) === 1) {
			return (string) $hids[0];
		}
		$found = array_filter([
			DeviceNames::hostOf($nbr['sysname'] ?? '', $by_name),
			$by_ip[$nbr['mgmt_ip'] ?? ''] ?? null
		]);
		$hid = ($hids ? array_intersect($found, $hids) : $found) ?: ($hids ? [max(array_map('intval', $hids))] : []);

		return $hid ? (string) reset($hid) : null;
	}

	/** Node id of a neighbor not resolved to a Zabbix host: "x:" + hash of its chassis ID (else of its name). */
	public static function extNodeId(array $nbr): string {
		$ident = strtolower(($nbr['chassis_id'] ?? '') !== '' ? (string) $nbr['chassis_id'] : (string) ($nbr['sysname'] ?? ''));

		return 'x:'.substr(md5($ident), 0, 12);
	}

	/**
	 * Node ids ("x:...", see extNodeId()) of every LLDP neighbor of the hosts in $scope, resolved to a Zabbix host or
	 * not: the neighbors not in Zabbix that can appear on the map of these hosts (layouts: LayoutAccess::redact()).
	 * With $mac also those of the devices from their MAC address tables ("m:<address>", MacTables::devices(): every
	 * address listed for a port).
	 *
	 * @return array  node id => true
	 */
	public function neighborNodeIds(array $scope, bool $mac = false): array {
		$ids = [];
		foreach (array_chunk(array_map('strval', array_keys($scope)), self::BATCH) as $chunk) {
			foreach (self::portTables($chunk) as $table) {
				$ids += self::tableNeighborIds($table);
			}
			foreach ($mac ? MacTables::fdbTables($chunk) : [] as $ports) {
				foreach ($ports as $entry) {
					foreach (MacTables::fdbEntry($entry)['macs'] ?? [] as $address) {
						$ids['m:'.$address] = true;
					}
				}
			}
		}

		return $ids;
	}

	/** Node ids of the LLDP neighbors in a port table (as read: entries that are not neighbors left out). */
	private static function tableNeighborIds(array $table): array {
		$ids = [];
		foreach ($table['ports'] as $port) {
			foreach (is_array($port['nbrs'] ?? null) ? $port['nbrs'] : [] as $nbr) {
				if (is_array($nbr)) {
					$ids[self::extNodeId($nbr)] = true;
				}
			}
		}

		return $ids;
	}

	// ------------------------------------------------------------------ nodes and links of the map

	/**
	 * The port of the neighbor's host (one of $out_hosts) at the other end of the link that $local_port of
	 * $local_host has with $nbr, null when it is not found. $indexes: the port indexes of the hosts looked at so far
	 * (portIndex()), kept by the caller for the next neighbor.
	 */
	private static function findRemotePort(array $out_hosts, array $local_host, array $local_port, array $nbr,
			array &$indexes): ?array {
		if (!array_key_exists('hostid', $nbr) || !array_key_exists($nbr['hostid'], $out_hosts)) {
			return null;
		}
		$hostid = $nbr['hostid'];
		if (!array_key_exists($hostid, $indexes)) {
			$indexes[$hostid] = self::portIndex($out_hosts[$hostid]);
		}
		$index = $indexes[$hostid];

		// the port the neighbor names
		$rp = self::firstPort($index, $index['named'], [self::norm($nbr['port_id'] ?? ''),
			self::norm($nbr['port_desc'] ?? '')
		]);
		// reverse lookup: the remote port that sees us on $local_port
		$rp = $rp ?? self::firstPort($index, $index['seen'][(string) $local_host['hostid']] ?? [], [
			self::norm($local_port['name'] ?? ''), self::norm($local_port['descr'] ?? ''),
			self::norm($local_port['mac'] ?? ''), '#'.($local_port['ifindex'] ?? '')
		]);
		if ($rp !== null) {
			return $rp;
		}

		// last resort: a locally assigned port ID that is the remote ifIndex (Junos sends "515" by default)
		return self::isIfindexId($nbr) ? self::firstPort($index, $index['ifindex'], [(string) $nbr['port_id']]) : null;
	}

	/**
	 * What finds a port of $host from what a neighbor says, read once per host instead of a search through its
	 * ports for every neighbor: 'ports' (the ports in order), and the place in them of the port by key: 'named' (its
	 * name, else its description, else its MAC address, normalized), 'seen' (hostid of a neighbor it sees => the port
	 * ID, else the port description of that neighbor, normalized, else "#" and a port ID that is an ifIndex),
	 * 'ifindex'. A key of several ports names none of them (uniquePlaces()).
	 */
	private static function portIndex(array $host): array {
		$index = ['ports' => array_values($host['ports']), 'named' => [], 'seen' => [], 'ifindex' => []];
		$named = [];	// 'name' | 'descr' | 'mac' => key => places
		$seen = [];		// hostid => 'id' | 'desc' | 'ifindex' => key => places
		foreach ($index['ports'] as $at => $rp) {
			foreach (['name', 'descr', 'mac'] as $field) {
				$named[$field][self::norm($rp[$field] ?? '')][] = $at;
			}
			foreach ($rp['nbrs'] as $rn) {
				if (isset($rn['hostid'])) {
					$id = (string) ($rn['port_id'] ?? '');
					$hostid = (string) $rn['hostid'];
					$seen[$hostid]['id'][self::norm($id)][] = $at;
					$seen[$hostid]['desc'][self::norm($rn['port_desc'] ?? '')][] = $at;
					if (self::isIfindexId($rn)) {
						$seen[$hostid]['ifindex']['#'.$id][] = $at;
					}
				}
			}
			$index['ifindex'] += [(string) ($rp['ifindex'] ?? '') => $at];
		}
		$index['named'] = self::uniquePlaces($index['ports'], $named, ['name', 'descr', 'mac']);
		foreach ($seen as $hostid => $places) {
			$index['seen'][$hostid] = self::uniquePlaces($index['ports'], $places, ['id', 'desc', 'ifindex']);
		}

		return $index;
	}

	/** The port ID of a neighbor is locally assigned and a number: the ifIndex of its port (Junos: "515"). */
	private static function isIfindexId(array $nbr): bool {
		return ($nbr['port_subtype'] ?? null) == 7 && preg_match('/^\d+$/D', (string) ($nbr['port_id'] ?? ''));
	}

	/**
	 * The place in $ports by key, of the places by kind of key ($found: kind => key => [place, ...]), a kind named
	 * earlier in $kinds before a later one. A key of several ports (the MAC address of a whole switch, one description
	 * on the ports of a link aggregation) is the port shown when only one of them is, else no port: null.
	 */
	private static function uniquePlaces(array $ports, array $found, array $kinds): array {
		$out = [];
		foreach ($kinds as $kind) {
			foreach ($found[$kind] ?? [] as $key => $places) {
				$places = array_values(array_unique($places));
				$shown = count($places) === 1
					? $places
					: array_values(array_filter($places, static fn(int $at): bool => (bool) ($ports[$at]['show'] ?? true)));
				$out += [$key => count($shown) === 1 ? $shown[0] : null];
			}
		}

		return $out;
	}

	/**
	 * The port that the first of $keys found in $places (key => place in $index['ports'], null: several ports) names,
	 * null: none. The keys in their order: a port ID or name before a description, which several ports can have (both
	 * members of a stack, a link aggregation and its ports).
	 */
	private static function firstPort(array $index, array $places, array $keys): ?array {
		foreach ($keys as $key) {
			if ($key !== '' && isset($places[$key])) {
				return $index['ports'][$places[$key]];
			}
		}

		return null;
	}

	/** Nodes (hosts and their neighbors) and links (one per pair of ports, either way round) of the map. */
	private function buildGraph(array $out_hosts): array {
		$nodes = [];
		foreach ($out_hosts as $host) {
			$nodes['h:'.$host['hostid']] = [
				'id' => 'h:'.$host['hostid'],
				'kind' => 'host',
				'hostid' => $host['hostid'],
				'host' => $host['host'],
				'label' => $host['name'],
				'ip' => $host['ip'],
				'in_scope' => true,
				'maintenance' => !empty($host['maintenance'])
			];
		}

		$links = [];
		$seen_caps = [];
		$indexes = [];
		foreach (self::neighbors($out_hosts) as [$host, $port, $nbr]) {
			if (!array_key_exists($nbr['node'], $nodes)) {
				$nodes[$nbr['node']] = self::neighborNode($nbr);
			}
			foreach (is_array($nbr['caps'] ?? null) ? $nbr['caps'] : [] as $cap) {
				$seen_caps[$nbr['node']][$cap] = true;
			}
			$rp = self::findRemotePort($out_hosts, $host, $port, $nbr, $indexes);
			$key = self::linkKey($host, $port, $nbr, $rp);
			if (!array_key_exists($key, $links)) {
				$links[$key] = self::link($key, $host, $port, $nbr, $rp);
			}
		}
		// a Zabbix host: the capabilities its neighbors see it advertise (a router gets the router icon on the map)
		foreach ($nodes as $nid => &$node) {
			if ($node['kind'] === 'host' && array_key_exists($nid, $seen_caps)) {
				$node['caps'] = array_keys($seen_caps[$nid]);
				sort($node['caps']);
			}
		}
		unset($node);

		return [$nodes, $links];
	}

	/** Node of a neighbor: a Zabbix host not in the map's hosts, or a device not in Zabbix ("ext"). */
	private static function neighborNode(array $nbr): array {
		$nid = $nbr['node'];
		if (array_key_exists('hostid', $nbr)) {
			return [
				'id' => $nid,
				'kind' => 'host',
				'hostid' => $nbr['hostid'],
				'host' => $nbr['host_tech'],
				'label' => $nbr['host_name'] !== '' ? $nbr['host_name'] : ($nbr['sysname'] ?? ''),
				'ip' => $nbr['mgmt_ip'] ?? '',
				'in_scope' => false
			];
		}

		return [
			'id' => $nid,
			'kind' => 'ext',
			'label' => ($nbr['sysname'] ?? '') !== '' ? $nbr['sysname'] : ($nbr['chassis_id'] ?? '?'),
			'ip' => $nbr['mgmt_ip'] ?? '',
			'desc' => $nbr['sys_desc'] ?? '',
			'caps' => $nbr['caps'] ?? [],
			'chassis_id' => $nbr['chassis_id'] ?? '',
			// the vendor of a chassis ID that is a MAC address
			'vendor' => Oui::label($nbr['chassis_id'] ?? ''),
			'proto' => $nbr['proto'] ?? 'lldp'
		];
	}

	/** Port name / description the neighbor advertises for its end of the link. */
	private static function neighborPort(array $nbr) {
		return ($nbr['port_id'] ?? '') !== '' ? $nbr['port_id'] : ($nbr['port_desc'] ?? '');
	}

	/** Id of a link: its two ends ("<node>/i<ifindex>", or "/n<port>" when the remote port is unknown), sorted. */
	private static function linkKey(array $host, array $port, array $nbr, ?array $rp): string {
		$a = 'h:'.$host['hostid'].'/i'.$port['ifindex'];
		$b = $nbr['node'].'/'.($rp !== null ? 'i'.$rp['ifindex'] : 'n'.self::norm(self::neighborPort($nbr)));
		$pair = [$a, $b];
		sort($pair, SORT_STRING);

		return implode('|', $pair);
	}

	private static function link(string $key, array $host, array $port, array $nbr, ?array $rp): array {
		$utils = array_filter([$port['util_in'], $port['util_out']], static fn($v) => $v !== null);

		return [
			'id' => $key,
			'a' => 'h:'.$host['hostid'],
			'a_hostid' => $host['hostid'],
			'a_ifindex' => $port['ifindex'],
			'a_port' => $port['name'],
			'b' => $nbr['node'],
			'b_hostid' => $nbr['hostid'] ?? null,
			'b_ifindex' => $rp !== null ? $rp['ifindex'] : null,
			'b_port' => $rp !== null ? $rp['name'] : self::neighborPort($nbr),
			'in_bps' => $port['in_bps'],
			'out_bps' => $port['out_bps'],
			'util' => $utils ? max($utils) : null,
			'speed' => $port['speed'],
			'oper' => $port['oper'],
			'problem' => $port['problem'],
			// neighbor protocol: lldp / cdp
			'proto' => $nbr['proto'] ?? 'lldp',
			// VLANs of the ends: PVID and tagged VLANs ("10,20-30"), null when not known
			'a_pvid' => $port['pvid'] ?? null,
			'a_tagged' => $port['tagged_vlans'] ?? null,
			'b_pvid' => $rp !== null ? ($rp['pvid'] ?? null) : null,
			'b_tagged' => $rp !== null ? ($rp['tagged_vlans'] ?? null) : null
		] + self::linkDetails($port, $rp);
	}

	/**
	 * Link aggregation and spanning tree state of the ends of a link (template 7.0-11), only what is known: "lag"
	 * ("Po1", or "Po1 / ae0" when the ends name it differently) and "stp" ('blocking' when an end does not forward:
	 * the link is a standby path of the spanning tree); "mismatch" (mismatch(), template 7.0-19) when the ends differ;
	 * "mtu" (template 7.0-19): [a, b], the MTU of both ends when both are known, for reference only (devices report the
	 * largest frame or packet they take, by vendor 1500 to 10000 by default: a difference is no fault).
	 */
	private static function linkDetails(array $port, ?array $rp): array {
		$out = self::linkLagStp($port, $rp);
		$mismatch = $rp !== null ? self::mismatch($port, $rp) : [];
		if ($mismatch) {
			$out['mismatch'] = $mismatch;
		}
		$mtus = [$port['mtu'] ?? null, $rp['mtu'] ?? null];
		if ($rp !== null && count(array_filter($mtus, static fn($m): bool => is_int($m) && $m >= PortDetails::MTU_MIN)) == 2) {
			$out['mtu'] = $mtus;
		}

		return $out;
	}

	/**
	 * What differs at the two ends of a link that is up at both (both ends are ports of hosts of the map):
	 * ['speed' => [a, b] (bps), 'duplex' => [a, b] ('half' | 'full')], only those that differ. A different speed: a
	 * device between them that does not send LLDP (a media converter, an unmanaged switch) or a port that reports a
	 * wrong speed; a different duplex: a duplex mismatch (auto-negotiation at one end only). As mismatch() of
	 * cli/linklens_cli.py.
	 */
	public static function mismatch(array $a, array $b): array {
		if (($a['oper'] ?? null) !== 1 || ($b['oper'] ?? null) !== 1) {
			return [];
		}
		$out = [];
		[$sa, $sb] = [$a['speed'] ?? null, $b['speed'] ?? null];
		if (is_numeric($sa) && is_numeric($sb) && $sa > 0 && $sb > 0 && (float) $sa != (float) $sb) {
			$out['speed'] = [$sa, $sb];
		}
		[$da, $db] = [$a['duplex'] ?? null, $b['duplex'] ?? null];
		if (is_string($da) && is_string($db) && $da !== $db) {
			$out['duplex'] = [$da, $db];
		}

		return $out;
	}

	/** "lag" and "stp" of linkDetails(). */
	private static function linkLagStp(array $port, ?array $rp): array {
		$out = [];
		$lags = array_values(array_unique(array_filter([$port['lag'] ?? null, $rp['lag'] ?? null], 'is_string')));
		if ($lags) {
			$out['lag'] = implode(' / ', $lags);
		}
		foreach ([$port['stp'] ?? null, $rp['stp'] ?? null] as $stp) {
			if ($stp !== null && $stp !== 'forwarding') {
				$out['stp'] = $stp;
				break;
			}
		}

		return $out;
	}
}
