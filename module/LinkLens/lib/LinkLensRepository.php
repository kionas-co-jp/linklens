<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - data access.
 * Reads the port table of each host (template "LinkLens LLDP by SNMP": the "linklens.ports.part[N]" JSON items,
 * or "linklens.ports" of templates before 7.0-4), per-port metric items and link-down triggers, resolves LLDP
 * neighbors to Zabbix hosts and builds nodes / links for the map. Hosts are loaded in batches (only the hosts a
 * view needs): see LinkLensViews. Logic mirrors cli/linklens_cli.py (LinkLensRepository).
 */

namespace Modules\LinkLens\Lib;

use API;

class LinkLensRepository {

	public const PORTS_KEY = 'linklens.ports';
	/** Parts of the port table (a Zabbix text value holds at most 65,535 bytes: about 200 ports). */
	public const PART_KEY_PREFIX = 'linklens.ports.part[';
	/** Counts of the port table and the chassis ID of the switch (template 7.0-5+). */
	public const STATS_KEY = 'linklens.ports.stats';
	/** MAC address table (template 7.0-9), ARP table parts: devices without LLDP / CDP on the map */
	public const FDB_KEY = 'linklens.fdb';
	private const ARP_KEY_PREFIX = 'linklens.arp[';
	/** IPv4 addresses of the interfaces (template 7.0-10): the L3 view of the map */
	public const IPADDR_KEY = 'linklens.ipaddr';
	/** addresses listed per port in linklens.fdb (EDGE_MAX of template/src/fdb.js) */
	public const MAC_EDGE_MAX = 8;
	/** highest VLAN ID; also the ranges read of a list of VLANs (a port cannot list more) */
	public const VLAN_MAX = 4094;
	/** Hosts loaded per API round trip when a view goes through many hosts. */
	public const BATCH = 50;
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
	/** Metric items of a port (linklens.if.<metric>[ifIndex]). */
	private const METRICS = ['oper', 'admin', 'speed', 'in.bps', 'out.bps', 'util.in', 'util.out', 'in.errors',
		'out.errors'
	];
	/**
	 * Metric items of the 'traffic' mode of entries(). State and speed come from the port table, written from the
	 * same walk as linklens.if.oper / admin / speed (item.get reads the last value of each item with its own query).
	 */
	private const TRAFFIC_METRICS = ['in.bps', 'out.bps', 'util.in', 'util.out'];

	/**
	 * Hosts in scope: monitored hosts with the template (item linklens.ports), sorted by visible name.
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
			$options['groupids'] = $groupids;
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
		foreach (array_chunk(array_keys($scope), 500) as $chunk) {
			foreach (API::Item()->get([
				'output' => ['hostid', 'lastvalue'],
				'hostids' => $chunk,
				'filter' => ['key_' => self::STATS_KEY],
				'monitored' => true
			]) as $item) {
				$json = json_decode((string) $item['lastvalue'], true);
				if (is_array($json) && array_key_exists('rows', $json)) {
					$stats[$item['hostid']] = $json;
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

	/** Chassis ID (lower case) => hostid of the hosts in scope, for neighbor matching of hosts not loaded. */
	public static function chassisIndex(array $stats): array {
		$index = [];
		foreach ($stats as $hostid => $s) {
			if (($s['chassis_id'] ?? '') !== '') {
				$index[strtolower($s['chassis_id'])] = (string) $hostid;
			}
		}

		return $index;
	}

	/**
	 * Host entries with their ports (port table + per-port metrics + link-down triggers); neighbors not resolved.
	 *
	 * @param array  $hosts    hostid => scope row, in the wanted order
	 * @param string $metrics        'all': metrics of every port; 'nbr': only of ports with an LLDP neighbor (the
	 *                               map); 'traffic': traffic and utilization of every port, state / speed from the
	 *                               port table (front panel); 'none': no metric items (state / speed from the port
	 *                               table; see portMetrics())
	 * @param array  $extra          hostid => [ifindex, ...]: further ports whose metrics are needed ('nbr')
	 * @param bool   $problems_only  only link-down triggers in problem state (port 'problem'; 'triggerid' is then
	 *                               set only for ports with a problem)
	 *
	 * @return array  hostid => entry (entry['error'] = 'no data' without a port table)
	 */
	public function entries(array $hosts, string $metrics = 'all', array $extra = [], bool $problems_only = false): array {
		if (!$hosts) {
			return [];
		}
		$hids = array_map('strval', array_keys($hosts));
		$tables = self::portTables($hids);
		$mindex = $this->metricItems($hids, $metrics, $tables, $extra);
		$tindex = self::linkDownTriggers($hids, $problems_only);

		$out = [];
		foreach ($hosts as $hostid => $host) {
			$out[$hostid] = self::hostEntry($host, $tables[$hostid] ?? null, $mindex[$hostid] ?? [], $tindex[$hostid] ?? []);
		}

		return $out;
	}

	/** Metric items of the hosts for entries() ($metrics: see there): hostid => ifindex => metric => item. */
	private function metricItems(array $hids, string $metrics, array $tables, array $extra): array {
		$options = [
			'output' => ['itemid', 'hostid', 'key_', 'lastvalue', 'lastclock'],
			'hostids' => $hids,
			'monitored' => true
		];
		if ($metrics === 'all') {
			return self::metricIndex(API::Item()->get($options + [
				'search' => ['key_' => 'linklens.if.'],
				'startSearch' => true
			]));
		}
		if ($metrics === 'traffic') {
			return self::metricIndex($this->trafficLastValues(API::Item()->get([
				'output' => ['itemid', 'hostid', 'key_', 'value_type', 'delay'],
				'search' => ['key_' => array_map(static fn(string $m): string => 'linklens.if.'.$m.'[',
					self::TRAFFIC_METRICS
				)],
				'startSearch' => true,
				'searchByAny' => true
			] + $options)));
		}

		if ($metrics !== 'nbr') {
			return [];	// 'none'
		}

		// 'nbr': the ports with an LLDP neighbor and the further ports of $extra
		$keys = [];
		foreach ($tables as $hostid => $table) {
			$indexes = $extra[$hostid] ?? [];
			foreach ($table['ports'] as $port) {
				if (!empty($port['nbrs'])) {
					$indexes[] = $port['ifindex'];
				}
			}
			$keys += self::metricKeys($indexes);
		}

		return $keys ? self::metricIndex(API::Item()->get($options + ['filter' => ['key_' => array_keys($keys)]])) : [];
	}

	/** Item keys of the metrics of some ports: key => true. */
	private static function metricKeys(array $ifindexes): array {
		$keys = [];
		foreach (array_unique($ifindexes) as $i) {
			foreach (self::METRICS as $m) {
				$keys['linklens.if.'.$m.'['.$i.']'] = true;
			}
		}

		return $keys;
	}

	/** Metric items by host and port: hostid => ifindex => metric => item. */
	private static function metricIndex(array $items): array {
		$index = [];
		foreach ($items as $item) {
			if (preg_match('/^linklens\.if\.([a-z.]+)\[(\d+)\]$/', $item['key_'], $m)) {
				$index[$item['hostid']][(int) $m[2]][$m[1]] = $item;
			}
		}

		return $index;
	}

	/** Value of a metric of a port ($items: metric => item), null without a numeric value. */
	private static function metricValue(array $items, string $metric): ?float {
		$item = $items[$metric] ?? null;

		return ($item !== null && $item['lastclock'] > 0 && is_numeric($item['lastvalue']))
			? (float) $item['lastvalue']
			: null;
	}

	/**
	 * Link-down triggers of the hosts (map link indicators and port highlight): hostid => ifindex => trigger.
	 * $problems_only: only triggers in problem state.
	 */
	private static function linkDownTriggers(array $hids, bool $problems_only): array {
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
	 * ($metrics: ifindex => metric => item) and link-down triggers ($triggers: ifindex => trigger).
	 */
	private static function hostEntry(array $host, ?array $table, array $metrics, array $triggers): array {
		$entry = $host + [
			'lastclock' => $table['lastclock'] ?? 0,
			'local' => (object) [],
			'lldp_unmapped' => 0,
			'ports' => [],
			'error' => null
		];
		if ($table === null) {
			$entry['error'] = 'no data';

			return $entry;
		}

		$entry['local'] = $table['local'] ?? [];
		$entry['lldp_unmapped'] = $table['lldp_unmapped'] ?? 0;
		foreach ($table['ports'] as $port) {
			$idx = (int) $port['ifindex'];
			$entry['ports'][] = self::entryPort($port, $metrics[$idx] ?? [], $triggers[$idx] ?? null);
		}

		return $entry;
	}

	/**
	 * Port of the port table with its metrics: state and speed from the metric items when they have a value, else from
	 * the port table.
	 */
	private static function entryPort(array $port, array $items, ?array $trigger): array {
		$speed = self::metricValue($items, 'speed');
		$oper = self::metricValue($items, 'oper');
		$admin = self::metricValue($items, 'admin');

		$port['speed'] = $speed ?: (($port['speed'] ?? 0) * 1000000);
		$port['oper'] = $oper !== null ? (int) $oper : ($port['oper'] ?? null);
		$port['admin'] = $admin !== null ? (int) $admin : ($port['admin'] ?? null);
		$port['in_bps'] = self::metricValue($items, 'in.bps');
		$port['out_bps'] = self::metricValue($items, 'out.bps');
		$port['util_in'] = self::metricValue($items, 'util.in');
		$port['util_out'] = self::metricValue($items, 'util.out');
		$port['in_err'] = self::metricValue($items, 'in.errors');
		$port['out_err'] = self::metricValue($items, 'out.errors');
		$port['itemids'] = (object) array_map(static fn(array $i) => $i['itemid'], $items);
		$port['triggerid'] = $trigger ? $trigger['triggerid'] : null;
		$port['problem'] = $trigger && $trigger['value'] == TRIGGER_VALUE_TRUE;
		$port['nbrs'] = $port['nbrs'] ?? [];

		return $port;
	}

	/**
	 * Adds lastvalue / lastclock to traffic / utilization items (item.get output with itemid, hostid, key_,
	 * value_type, delay): the same values as item.get returns, read with one history.get per 2,000 items instead of
	 * one SQL query per item (item.get), which takes seconds for a page with thousands of ports.
	 *
	 * Each of these items gets a value once per update interval of its host ({$LINKLENS.INTERVAL}: the walk, whose
	 * dependent items are the bits per second, and the calculated utilization), so the last two intervals hold its
	 * last value. The interval is the delay of the host's utilization items (macros resolved); hosts with the same
	 * interval are read together. Items without a value there (walk stopped, flexible intervals) are read with
	 * item.get.
	 */
	private function trafficLastValues(array $items): array {
		$last = self::latestHistory($items, self::updateIntervals($items));
		$missing = array_values(array_diff(array_column($items, 'itemid'), array_keys($last)));
		$fallback = self::itemLastValues($missing);

		foreach ($items as &$item) {
			$value = array_key_exists($item['itemid'], $last)
				? ['lastvalue' => $last[$item['itemid']]['value'], 'lastclock' => $last[$item['itemid']]['clock']]
				: ($fallback[$item['itemid']] ?? []) + ['lastvalue' => '0', 'lastclock' => '0'];
			$item['lastvalue'] = $value['lastvalue'];
			$item['lastclock'] = $value['lastclock'];
		}
		unset($item);

		return $items;
	}

	/**
	 * Update interval (s) of the hosts of the items: delay of a utilization item (the bits per second are dependent
	 * items: delay 0), macros resolved. Hosts with flexible or scheduling intervals ("1m;50s/1-5,09:00-18:00") are
	 * left out (no fixed interval: read with item.get).
	 */
	private static function updateIntervals(array $items): array {
		$delays = [];
		foreach ($items as $item) {
			if ($item['delay'] !== '0' && !array_key_exists($item['hostid'], $delays)) {
				$delays[$item['hostid']] = ['hostid' => $item['hostid'], 'delay' => $item['delay']];
			}
		}
		$interval = [];
		foreach (\CMacrosResolverHelper::resolveTimeUnitMacros($delays, ['delay']) as $hostid => $d) {
			$sec = strpos($d['delay'], ';') === false ? timeUnitToSeconds($d['delay']) : null;
			if ($sec !== null && $sec > 0) {
				$interval[$hostid] = $sec;
			}
		}

		return $interval;
	}

	/**
	 * Latest history row (itemid, clock, ns, value) of the float items of hosts with an update interval: itemid =>
	 * row. Read from the last two intervals of each host, hosts with the same interval together.
	 */
	private static function latestHistory(array $items, array $interval): array {
		$now = time();
		// item.get: clock > now - period
		$since = $now - self::historyPeriod() + 1;
		$groups = [];	// interval => itemids
		foreach ($items as $item) {
			if ($item['value_type'] == ITEM_VALUE_TYPE_FLOAT && array_key_exists($item['hostid'], $interval)) {
				$groups[$interval[$item['hostid']]][] = $item['itemid'];
			}
		}

		$last = [];
		foreach ($groups as $sec => $itemids) {
			foreach (array_chunk($itemids, 2000) as $chunk) {
				$last = self::latestRows(API::History()->get([
					'output' => ['itemid', 'clock', 'ns', 'value'],
					'history' => ITEM_VALUE_TYPE_FLOAT,
					'itemids' => $chunk,
					'time_from' => max($now - 2 * $sec, $since)
				]), $last);
			}
		}

		return $last;
	}

	/** Seconds of history the frontend shows (item.get lastvalue): the history period, at most the housekeeping one. */
	private static function historyPeriod() {
		$period = timeUnitToSeconds(\CSettingsHelper::get(\CSettingsHelper::HISTORY_PERIOD));
		if (\CHousekeepingHelper::get(\CHousekeepingHelper::HK_HISTORY_GLOBAL) == 1) {
			$period = min($period, timeUnitToSeconds(\CHousekeepingHelper::get(\CHousekeepingHelper::HK_HISTORY)));
		}

		return $period;
	}

	/** $last (itemid => row) with the newer rows of $rows. */
	private static function latestRows(array $rows, array $last): array {
		foreach ($rows as $row) {
			$cur = $last[$row['itemid']] ?? null;
			if ($cur === null || [(int) $row['clock'], (int) $row['ns']] > [(int) $cur['clock'], (int) $cur['ns']]) {
				$last[$row['itemid']] = $row;
			}
		}

		return $last;
	}

	/** lastvalue / lastclock of items read with item.get: itemid => item. */
	private static function itemLastValues(array $itemids): array {
		$out = [];
		foreach (array_chunk($itemids, 5000) as $chunk) {
			foreach (API::Item()->get([
				'output' => ['itemid', 'lastvalue', 'lastclock'],
				'itemids' => $chunk
			]) as $item) {
				$out[$item['itemid']] = $item;
			}
		}

		return $out;
	}

	/**
	 * Metric items of some ports: hostid => [ifindex, ...] -> hostid => ifindex => port fields (speed, oper, admin,
	 * in_bps, out_bps, util_in, util_out, in_err, out_err, itemids) as entries() sets them; null where no value.
	 */
	public function portMetrics(array $want): array {
		$out = [];
		foreach (array_chunk($want, self::BATCH, true) as $batch) {
			$keys = [];
			foreach ($batch as $indexes) {
				$keys += self::metricKeys($indexes);
			}
			$mindex = self::metricIndex(API::Item()->get([
				'output' => ['itemid', 'hostid', 'key_', 'lastvalue', 'lastclock'],
				'hostids' => array_map('strval', array_keys($batch)),
				'filter' => ['key_' => array_keys($keys)],
				'monitored' => true
			]));
			foreach ($batch as $hostid => $indexes) {
				foreach (array_unique($indexes) as $i) {
					$out[$hostid][(int) $i] = self::portMetricFields($mindex[$hostid][(int) $i] ?? []);
				}
			}
		}

		return $out;
	}

	/** Port fields of portMetrics() from the metric items of a port (metric => item). */
	private static function portMetricFields(array $items): array {
		$oper = self::metricValue($items, 'oper');
		$admin = self::metricValue($items, 'admin');

		return [
			'speed' => self::metricValue($items, 'speed'), 'oper' => $oper === null ? null : (int) $oper,
			'admin' => $admin === null ? null : (int) $admin, 'in_bps' => self::metricValue($items, 'in.bps'),
			'out_bps' => self::metricValue($items, 'out.bps'), 'util_in' => self::metricValue($items, 'util.in'),
			'util_out' => self::metricValue($items, 'util.out'), 'in_err' => self::metricValue($items, 'in.errors'),
			'out_err' => self::metricValue($items, 'out.errors'),
			'itemids' => array_map(static fn(array $it) => $it['itemid'], $items)
		];
	}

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
	 * The hosts of $scope on the map: the first ones in name order, at most $limit hosts and MAP_PORT_LIMIT port rows
	 * of every interface (per-host statistics $stats); the first host always.
	 */
	public static function mapScope(array $scope, array $stats, int $limit): array {
		$out = [];
		$rows = 0;
		foreach ($scope as $hostid => $host) {
			$n = (int) ($stats[$hostid]['rows_all'] ?? 0);
			if (count($out) >= $limit || ($out && $rows + $n > self::MAP_PORT_LIMIT)) {
				break;
			}
			$out[$hostid] = $host;
			$rows += $n;
		}

		return $out;
	}

	/**
	 * Map: nodes and links of the hosts in scope (mapScope(): at most $limit hosts and MAP_PORT_LIMIT ports), loaded in
	 * batches. Ports with a neighbor (or bound to a line drawn by hand) keep the fields the map needs, the others only
	 * what finds the remote port of a link. $bind: ["hostid:ifindex", ...] ports of lines drawn by hand: their metrics
	 * are returned in "bound". "limit": the hosts shown when some were left out ("truncated"). $mac: with the
	 * devices without LLDP / CDP from the MAC address tables (nodes / links "inferred": macDevices()). $l3: with the
	 * L3 view ("l3": l3Graph()). Links carry the VLANs of their ends (a_pvid / a_tagged, b_pvid / b_tagged), hosts
	 * the VLANs of their ports ("vlans") and the VLAN names ("vlan_names").
	 */
	public function graph(array $scope, array $stats, int $limit = 1000, array $bind = [], bool $mac = false,
			bool $l3 = false): array {
		$shown = self::mapScope($scope, $stats, $limit);
		$truncated = count($shown) < count($scope);
		$scope = $shown;
		$extra = [];
		foreach ($bind as $b) {
			[$hostid, $ifindex] = array_pad(explode(':', (string) $b, 2), 2, '');
			if (array_key_exists($hostid, $scope) && ctype_digit($ifindex)) {
				$extra[$hostid][] = (int) $ifindex;
			}
		}

		$keep = array_flip(['ifindex', 'name', 'descr', 'mac', 'show', 'nbrs', 'speed', 'oper', 'admin', 'in_bps',
			'out_bps', 'util_in', 'util_out', 'itemids', 'triggerid', 'problem', 'fdb', 'pvid', 'tagged_vlans'
		]);
		// findRemotePort(); the VLANs of the remote end of a link; the name of an interface with an IP address (L3)
		$match = array_flip(['ifindex', 'name', 'descr', 'mac', 'nbrs', 'pvid', 'tagged_vlans']);
		$hosts = [];
		foreach (self::batches($scope, $stats, false) as $batch) {
			// $mac: the ports with addresses in the MAC address table get their metrics too (the inferred lines)
			$fdb = $mac ? self::fdbTables(array_map('strval', array_keys($batch))) : [];
			$batch_extra = $extra;
			foreach ($fdb as $hostid => $fdb_ports) {
				foreach (array_keys($fdb_ports) as $ifindex) {
					$batch_extra[$hostid][] = (int) $ifindex;
				}
			}
			$entries = $this->entries($batch, 'nbr', $batch_extra);
			self::applyFdb($entries, $fdb);
			foreach ($entries as $hostid => $entry) {
				$entry['problem'] = (bool) array_filter(array_column($entry['ports'], 'problem'));
				$entry['vlans'] = self::hostVlans($entry['ports']);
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
		$this->resolveNeighbors($hosts, self::chassisIndex($stats), $scope);
		[$nodes, $links] = $this->buildGraph($hosts);
		if ($mac) {
			$this->macDevices($hosts, $nodes, $links, self::arpTable(array_map('strval', array_keys($hosts))));
		}
		$bound = self::boundPorts($hosts, $extra);

		$out = [
			'nodes' => array_values($nodes),
			'links' => array_values($links),
			'hosts' => array_values(array_map(static fn(array $h): array => [
				'hostid' => $h['hostid'], 'host' => $h['host'], 'name' => $h['name'], 'ip' => $h['ip'],
				'problem' => $h['problem'], 'error' => $h['error'], 'vlans' => $h['vlans'],
				'vlan_names' => (object) self::vlanNames($h['local'])
			], $hosts)),
			'bound' => (object) $bound,
			'truncated' => $truncated,
			'limit' => $truncated ? count($scope) : $limit
		];
		if ($l3) {
			$out['l3'] = self::l3Graph($hosts, $nodes, $links, self::ipAddresses(array_map('strval', array_keys($hosts))));
		}

		return $out;
	}

	/**
	 * VLANs of the shown ports of a host (PVID and tagged VLANs) as ranges ("1,10-20,99"), null when the host has no
	 * VLAN data. VLAN IDs from 1 to VLAN_MAX; the ranges are merged, not listed ID by ID (the port table is data of the
	 * device: its size must not decide the memory used). As host_vlans() of cli/linklens_cli.py.
	 */
	public static function hostVlans(array $ports): ?string {
		$spans = [];
		$known = false;
		foreach ($ports as $port) {
			if (empty($port['show'])) {
				continue;
			}
			$pvid = $port['pvid'] ?? null;
			if ($pvid !== null) {
				$known = true;
				if (is_scalar($pvid) && (int) $pvid >= 1 && (int) $pvid <= self::VLAN_MAX) {
					$spans[] = [(int) $pvid, (int) $pvid];
				}
			}
			$tagged = $port['tagged_vlans'] ?? null;
			if ($tagged !== null) {
				$known = true;
				if (is_string($tagged) || is_int($tagged)) {
					$spans = array_merge($spans, self::vlanSpans((string) $tagged));
				}
			}
		}
		if (!$known) {
			return null;
		}

		return implode(',', array_map(static fn(array $span): string => $span[0] === $span[1]
			? (string) $span[0]
			: $span[0].'-'.$span[1],
			self::mergeSpans($spans)
		));
	}

	/**
	 * Ranges of VLAN IDs as the template writes them ("10,20,30-40") as spans [[from, to], ...] in ascending order
	 * that neither overlap nor touch, within 1 to VLAN_MAX. At most VLAN_MAX ranges are read.
	 */
	public static function vlanSpans(string $ranges): array {
		$spans = [];
		foreach (array_slice(explode(',', $ranges, self::VLAN_MAX + 1), 0, self::VLAN_MAX) as $r) {
			if (preg_match('/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/', $r, $m)) {
				$from = max(1, (int) $m[1]);
				$to = min(isset($m[2]) && $m[2] !== '' ? (int) $m[2] : (int) $m[1], self::VLAN_MAX);
				if ($from <= $to) {
					$spans[] = [$from, $to];
				}
			}
		}

		return self::mergeSpans($spans);
	}

	/** Spans [[from, to], ...] in ascending order, those that overlap or touch as one. */
	private static function mergeSpans(array $spans): array {
		sort($spans);
		$out = [];
		$last = -1;
		foreach ($spans as [$from, $to]) {
			if ($last >= 0 && $from <= $out[$last][1] + 1) {
				$out[$last][1] = max($out[$last][1], $to);
			}
			else {
				$out[++$last] = [$from, $to];
			}
		}

		return $out;
	}

	/** VLAN IDs of ranges as the template writes them ("10,20,30-40"): each once, ascending, from 1 to VLAN_MAX. */
	public static function vlanList(string $ranges): array {
		$out = [];
		foreach (self::vlanSpans($ranges) as [$from, $to]) {
			for ($v = $from; $v <= $to; $v++) {
				$out[] = $v;
			}
		}

		return $out;
	}

	/** VLAN names of a host (port table, template 7.0-10): VLAN ID => name, at most 32 characters each. */
	private static function vlanNames($local): array {
		$out = [];
		$names = is_array($local) ? ($local['vlans'] ?? null) : null;
		foreach (is_array($names) ? $names : [] as $vid => $name) {
			if (ctype_digit((string) $vid) && is_string($name) && $name !== '') {
				$out[(string) $vid] = mb_substr($name, 0, 32);
			}
		}

		return $out;
	}

	/** IPv4 addresses of the hosts' interfaces (linklens.ipaddr): hostid => [[ifIndex, address, prefix length], ...]. */
	private static function ipAddresses(array $hids): array {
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
	 * Subnets ("<network>/<length>") of the L3 view of the hosts in $scope (l3Graph(): those of their interface
	 * addresses): the subnets that can appear on the map of these hosts (layouts: LayoutStore::redact()).
	 *
	 * @return array  subnet => true
	 */
	public function subnetIds(array $scope): array {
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
	public static function l3Graph(array $hosts, array $nodes, array $links, array $addrs): array {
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
				$m = &$nets[$cidr]['members']['h:'.$hostid];
				$m ??= ['ifindex' => $ifindex, 'port' => (string) ($names[$ifindex] ?? ''), 'ips' => [], 'own' => true];
				$m['ips'][] = $ip;
				unset($m);
			}
		}
		uasort($nets, static fn(array $a, array $b): int => [$a['net'], $a['len']] <=> [$b['net'], $b['len']]);

		// devices without interface addresses: by their address, in the longest matching subnet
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

		$count = [];
		foreach ($nets as $net) {
			foreach ($net['members'] as $id => $m) {
				$count[$id] = ($count[$id] ?? 0) + ($m['own'] ? 1 : 0);
			}
		}
		$out_nodes = [];
		$out_links = [];
		$end = static fn(string $id, array $m): array => [
			'hostid' => $nodes[$id]['hostid'] ?? null, 'ifindex' => $m['ifindex'], 'port' => $m['port'],
			'ip' => implode(', ', $m['ips'])
		];
		$islands = self::islands($links);
		foreach ($nets as $cidr => $net) {
			$groups = self::subnetGroups($net['members'], $islands);
			foreach ($groups as $place => $members) {
				// the subnet of one place: "<network>/<length>", with "|<device>" when it is used in several places
				$key = $cidr.$place;
				$ids = array_keys($members);
				foreach ($ids as $id) {
					$out_nodes[$id] ??= $nodes[$id] + ['routes' => ($count[$id] ?? 0) >= 2];
				}
				if ($net['len'] >= 30 && count($members) === 2) {
					[$a, $b] = [$end($ids[0], $members[$ids[0]]), $end($ids[1], $members[$ids[1]])];
					$out_links[] = ['id' => 'l3:'.$key, 'a' => $ids[0], 'b' => $ids[1], 'cidr' => $cidr,
						'a_hostid' => $a['hostid'], 'a_ifindex' => $a['ifindex'], 'a_port' => $a['port'], 'a_ip' => $a['ip'],
						'b_hostid' => $b['hostid'], 'b_ifindex' => $b['ifindex'], 'b_port' => $b['port'], 'b_ip' => $b['ip'],
						'proto' => 'ip'
					];
					continue;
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
				] + (count($groups) > 1 ? ['reused' => true] : []);
				foreach ($members as $id => $m) {
					$a = $end($id, $m);
					$out_links[] = ['id' => 'l3:'.$id.'|'.$cidr, 'a' => $id, 'b' => 'net:'.$key, 'cidr' => $cidr,
						'a_hostid' => $a['hostid'], 'a_ifindex' => $a['ifindex'], 'a_port' => $a['port'], 'a_ip' => $a['ip'],
						'b_hostid' => null, 'b_ifindex' => null, 'b_port' => '', 'b_ip' => '', 'proto' => 'ip'
					];
				}
			}
		}

		return ['nodes' => array_values($out_nodes), 'links' => $out_links];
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
	 * The devices of a subnet ($members: node id => member of l3Graph()) by place: one group ('' => $members) unless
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
			'problem' => $port['problem'],
			// Zabbix map generation: traffic label and link down trigger of the line
			'host' => $host['host'], 'has_items' => array_key_exists('in.bps', (array) $port['itemids']),
			'triggerid' => $port['triggerid'],
			// traffic over a time period (dashboard widget; LinkLensViews::aggregateTraffic(), removed there)
			'itemids' => self::trafficItemids($port)
		];
	}

	/** Itemids of the traffic metrics of a port: metric (in.bps, out.bps, util.in, util.out) => itemid. */
	private static function trafficItemids(array $port): array {
		return array_intersect_key((array) $port['itemids'], array_flip(self::TRAFFIC_METRICS));
	}

	// ------------------------------------------------------------------ MAC address table / ARP table

	/**
	 * The MAC addresses learned on each port of the hosts (linklens.fdb): $port['fdb'] = ['n' => count, 'macs' =>
	 * [address, ...]] (the addresses on ports with at most MAC_EDGE_MAX of them), null without. Mirrors
	 * _attach_fdb() of cli/linklens_cli.py.
	 */
	public function attachFdb(array &$hosts): void {
		self::applyFdb($hosts, self::fdbTables(
			array_map('strval', array_keys(array_filter($hosts, static fn(array $h): bool => !empty($h['ports']))))
		));
	}

	/** linklens.fdb of the hosts: hostid => ifIndex => entry (as stored). */
	private static function fdbTables(array $hids): array {
		$tables = [];
		if ($hids) {
			foreach (API::Item()->get([
				'output' => ['hostid', 'lastvalue', 'lastclock'],
				'hostids' => $hids,
				'filter' => ['key_' => self::FDB_KEY],
				'monitored' => true
			]) as $item) {
				$json = json_decode((string) $item['lastvalue'], true);
				if (is_array($json) && is_array($json['ports'] ?? null) && $item['lastclock'] > 0) {
					$tables[$item['hostid']] = $json['ports'];
				}
			}
		}

		return $tables;
	}

	/** $port['fdb'] of every port of the hosts from the tables of fdbTables(). */
	private static function applyFdb(array &$hosts, array $tables): void {
		foreach ($hosts as $hostid => &$host) {
			$ports = $tables[$hostid] ?? [];
			foreach ($host['ports'] as &$port) {
				$port['fdb'] = self::fdbEntry($ports[(string) $port['ifindex']] ?? null);
			}
			unset($port);
		}
		unset($host);
	}

	/** A MAC address (any separators) as 12 lowercase hex digits, '' when it is not one. */
	public static function macHex($s): string {
		$h = preg_replace('/[^0-9a-f]/', '', strtolower((string) $s));

		return strlen($h) === 12 ? $h : '';
	}

	/** An entry of linklens.fdb (one address, [n, [addresses]] or n) as ['n' => count, 'macs' => [...]], null without. */
	private static function fdbEntry($e): ?array {
		if (is_string($e) && self::macHex($e) !== '') {
			return ['n' => 1, 'macs' => [self::macHex($e)]];
		}
		if (is_array($e) && count($e) === 2 && is_array($e[1] ?? null)) {
			$macs = array_values(array_filter(array_map([self::class, 'macHex'], $e[1]), 'strlen'));

			return ['n' => max(count($macs), is_int($e[0]) ? $e[0] : 0), 'macs' => $macs];
		}
		if (is_int($e) && $e > 0) {
			return ['n' => $e, 'macs' => []];
		}

		return null;
	}

	/** IPv4 address per MAC address from the ARP tables of the hosts (linklens.arp[N]): address => ip. */
	private static function arpTable(array $hids): array {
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
				if (is_string($ip)) {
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
	private static function macCandidates(array $hosts): array {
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
				$macs = array_values(array_filter($f['macs'], static fn(string $m): bool => !array_key_exists($m, $own)));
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
	private function macDevices(array $hosts, array &$nodes, array &$links, array $arp): void {
		$places = self::macCandidates($hosts);
		$ips = [];
		foreach ($places as [, , $macs]) {
			foreach ($macs as $m) {
				if (array_key_exists($m, $arp)) {
					$ips[$arp[$m]] = true;
				}
			}
		}
		$by_ip = self::hostsByIp(array_keys($ips));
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

		$device = static function (string $m) use ($arp, $by_ip, $names, &$nodes): array {
			$ip = $arp[$m] ?? '';
			$hid = $ip !== '' ? ($by_ip[$ip] ?? null) : null;
			if ($hid !== null && array_key_exists((string) $hid, $names)) {
				$nid = 'h:'.$hid;
				$nodes[$nid] ??= ['id' => $nid, 'kind' => 'host', 'hostid' => (string) $hid,
					'host' => $names[(string) $hid]['host'], 'label' => $names[(string) $hid]['name'], 'ip' => $ip,
					'in_scope' => false, 'inferred' => true
				];

				return [$nid, (string) $hid];
			}
			$nid = 'm:'.$m;
			$nodes[$nid] ??= ['id' => $nid, 'kind' => 'mac', 'label' => $ip !== '' ? $ip : self::fmtMac($m), 'ip' => $ip,
				'mac' => self::fmtMac($m), 'inferred' => true
			];

			return [$nid, null];
		};
		$link = static function (string $a, string $a_end, string $b, string $b_end, ?array $host, ?array $port,
				?string $b_hostid) use (&$links): void {
			$pair = [$a.'/'.$a_end, $b.'/'.$b_end];
			sort($pair, SORT_STRING);
			$key = implode('|', $pair);
			if (array_key_exists($key, $links)) {
				return;
			}
			$port ??= [];
			$utils = array_filter([$port['util_in'] ?? null, $port['util_out'] ?? null], static fn($v) => $v !== null);
			$links[$key] = [
				'id' => $key, 'a' => $a, 'a_hostid' => $host['hostid'] ?? null, 'a_host' => $host['host'] ?? null,
				'a_ifindex' => $port['ifindex'] ?? null, 'a_port' => $port['name'] ?? '', 'b' => $b,
				'b_hostid' => $b_hostid, 'b_ifindex' => null, 'b_port' => '', 'in_bps' => $port['in_bps'] ?? null,
				'out_bps' => $port['out_bps'] ?? null, 'util' => $utils ? max($utils) : null,
				'speed' => $port['speed'] ?? null, 'oper' => $port['oper'] ?? null, 'problem' => $port['problem'] ?? false,
				'triggerid' => $port['triggerid'] ?? null,
				'a_has_items' => array_key_exists('in.bps', (array) ($port['itemids'] ?? [])), 'proto' => 'mac',
				'inferred' => true, 'a_pvid' => $port['pvid'] ?? null, 'a_tagged' => $port['tagged_vlans'] ?? null,
				'b_pvid' => null, 'b_tagged' => null,
				'itemids' => $port ? self::trafficItemids($port + ['itemids' => []]) : []
			];
		};

		foreach ($places as [$host, $port, $macs, $n]) {
			$sw = 'h:'.$host['hostid'];
			$port_end = 'i'.$port['ifindex'];
			if ($n === 1 && count($macs) === 1) {
				[$nid, $hid] = $device($macs[0]);
				if ($hid !== (string) $host['hostid']) {
					$link($sw, $port_end, $nid, 'm'.$macs[0], $host, $port, $hid);
				}
				continue;
			}
			$gid = 'g:'.$host['hostid'].':'.$port['ifindex'];
			$members = [];
			foreach ($macs as $m) {
				$ip = $arp[$m] ?? '';
				$hid = $ip !== '' ? ($by_ip[$ip] ?? null) : null;
				$members[] = ['mac' => self::fmtMac($m), 'ip' => $ip,
					'host' => $hid !== null && array_key_exists((string) $hid, $names) ? $names[(string) $hid]['name'] : ''
				];
			}
			$nodes[$gid] = ['id' => $gid, 'kind' => 'macgroup', 'label' => '', 'count' => $n, 'members' => $members,
				'inferred' => true
			];
			$link($sw, $port_end, $gid, 'g', $host, $port, null);
			foreach ($macs as $m) {	// the Zabbix hosts of the group, behind it
				$hid = $by_ip[$arp[$m] ?? ''] ?? null;
				if ($hid !== null && array_key_exists((string) $hid, $names)) {
					[$nid, $hid] = $device($m);
					if ($hid !== (string) $host['hostid']) {
						$link($gid, 'g', $nid, 'm'.$m, null, null, $hid);
					}
				}
			}
		}
	}

	private static function fmtMac(string $m): string {
		return implode(':', str_split($m, 2));
	}

	/** One host with its ports and resolved neighbors, as the map generator needs it. */
	public function host(array $scope, array $stats, string $hostid): ?array {
		if (!array_key_exists($hostid, $scope)) {
			return null;
		}
		$entries = $this->entries([$hostid => $scope[$hostid]]);
		$this->resolveNeighbors($entries, self::chassisIndex($stats), $scope);

		return $entries[$hostid];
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
				$parts[$item['hostid']][(int) $m[1]] = $json + ['lastclock' => (int) $item['lastclock']];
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
					$tables[$item['hostid']] = $json + ['lastclock' => (int) $item['lastclock']];
				}
			}
		}

		return $tables;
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
	 * Neighbor -> Zabbix host: chassis ID (of the hosts loaded and of $chassis: chassis ID => hostid of the whole
	 * scope), then host name / visible name, then management IP. Sets nbr hostid / host_name / host_tech / node and
	 * in_scope (the neighbor is a host in $scope: hostid => scope row).
	 */
	public function resolveNeighbors(array &$out_hosts, array $chassis = [], array $scope = []): void {
		$names = [];
		$ips = [];
		foreach ($out_hosts as $host) {
			$cid = is_array($host['local']) ? ($host['local']['chassis_id'] ?? '') : '';
			if ($cid !== '') {
				$chassis[strtolower($cid)] = $host['hostid'];
			}
		}
		foreach (self::neighbors($out_hosts) as [, , $nbr]) {
			if (($nbr['sysname'] ?? '') !== '') {
				$names[self::shortName($nbr['sysname'])] = true;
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

	/** Hosts whose host name / visible name starts with one of $names: [name => hostid, hostid => host]. */
	private static function hostsByName(array $names): array {
		if (!$names) {
			return [[], []];
		}
		$by_name = [];
		$hosts = [];
		foreach (API::Host()->get([
			'output' => ['hostid', 'host', 'name'],
			'search' => ['host' => $names, 'name' => $names],
			'startSearch' => true,
			'searchByAny' => true,
			'limit' => 5000
		]) as $f) {
			$hosts[$f['hostid']] = $f;
			foreach ([$f['host'], $f['name']] as $key) {
				$by_name += [strtolower($key) => $f['hostid']];
				$by_name += [self::shortName($key) => $f['hostid']];
			}
		}

		return [$by_name, $hosts];
	}

	/** Hosts with an interface with one of the IP addresses: ip => hostid (the first interface). */
	private static function hostsByIp(array $ips): array {
		if (!$ips) {
			return [];
		}
		$by_ip = [];
		foreach (API::HostInterface()->get(['output' => ['hostid', 'ip'], 'filter' => ['ip' => $ips]]) as $interface) {
			$by_ip += [$interface['ip'] => $interface['hostid']];
		}

		return $by_ip;
	}

	/**
	 * Neighbor of host $hostid with its Zabbix host (hostid, host_name, host_tech, node "h:<hostid>", in_scope), or
	 * with the node id of a neighbor not in Zabbix. $match: [chassis ID => hostid, name => hostid, ip => hostid].
	 */
	private static function resolvedNeighbor(array $nbr, $hostid, array $match, array $known, array $in_scope): array {
		[$chassis, $by_name, $by_ip] = $match;
		$hid = $chassis[strtolower($nbr['chassis_id'] ?? '')] ?? null;
		if ($hid === null && ($nbr['sysname'] ?? '') !== '') {
			$hid = $by_name[strtolower($nbr['sysname'])] ?? ($by_name[self::shortName($nbr['sysname'])] ?? null);
		}
		if ($hid === null && ($nbr['mgmt_ip'] ?? '') !== '') {
			$hid = $by_ip[$nbr['mgmt_ip']] ?? null;
		}
		if ($hid === null || $hid == $hostid) {
			$nbr['node'] = self::extNodeId($nbr);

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

	/** Node id of a neighbor not resolved to a Zabbix host: "x:" + hash of its chassis ID (else of its name). */
	public static function extNodeId(array $nbr): string {
		$ident = strtolower(($nbr['chassis_id'] ?? '') !== '' ? (string) $nbr['chassis_id'] : (string) ($nbr['sysname'] ?? ''));

		return 'x:'.substr(md5($ident), 0, 12);
	}

	/**
	 * Node ids ("x:...", see extNodeId()) of every LLDP neighbor of the hosts in $scope, resolved to a Zabbix host or
	 * not: the neighbors not in Zabbix that can appear on the map of these hosts (layouts: LayoutStore::redact()).
	 * With $mac also those of the devices from their MAC address tables ("m:<address>", macDevices(): every address
	 * listed for a port).
	 *
	 * @return array  node id => true
	 */
	public function neighborNodeIds(array $scope, bool $mac = false): array {
		$ids = [];
		foreach (array_chunk(array_map('strval', array_keys($scope)), self::BATCH) as $chunk) {
			foreach (self::portTables($chunk) as $table) {
				$ids += self::tableNeighborIds($table);
			}
			foreach ($mac ? self::fdbTables($chunk) : [] as $ports) {
				foreach ($ports as $entry) {
					foreach (self::fdbEntry($entry)['macs'] ?? [] as $address) {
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

	private static function findRemotePort(array $out_hosts, array $local_host, array $local_port, array $nbr): ?array {
		if (!array_key_exists('hostid', $nbr) || !array_key_exists($nbr['hostid'], $out_hosts)) {
			return null;
		}
		$remote = $out_hosts[$nbr['hostid']];
		$keys = array_filter([self::norm($nbr['port_id'] ?? ''), self::norm($nbr['port_desc'] ?? '')], 'strlen');

		foreach ($remote['ports'] as $rp) {
			$cand = [self::norm($rp['name'] ?? ''), self::norm($rp['descr'] ?? ''), self::norm($rp['mac'] ?? '')];
			if (array_intersect($keys, array_filter($cand, 'strlen'))) {
				return $rp;
			}
		}

		// reverse lookup: the remote port that sees us on $local_port
		$lk = array_filter([self::norm($local_port['name'] ?? ''), self::norm($local_port['descr'] ?? ''),
			self::norm($local_port['mac'] ?? '')
		], 'strlen');
		foreach ($remote['ports'] as $rp) {
			foreach ($rp['nbrs'] as $rn) {
				if (($rn['hostid'] ?? null) == $local_host['hostid']
						&& array_intersect($lk, [self::norm($rn['port_id'] ?? ''), self::norm($rn['port_desc'] ?? '')])) {
					return $rp;
				}
			}
		}

		// last resort: a locally assigned port ID that is the remote ifIndex (Junos sends "515" by default)
		$pid = (string) ($nbr['port_id'] ?? '');
		if (($nbr['port_subtype'] ?? null) == 7 && preg_match('/^\d+$/', $pid)) {
			foreach ($remote['ports'] as $rp) {
				if ((string) ($rp['ifindex'] ?? '') === $pid) {
					return $rp;
				}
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
		foreach (self::neighbors($out_hosts) as [$host, $port, $nbr]) {
			if (!array_key_exists($nbr['node'], $nodes)) {
				$nodes[$nbr['node']] = self::neighborNode($nbr);
			}
			$rp = self::findRemotePort($out_hosts, $host, $port, $nbr);
			$key = self::linkKey($host, $port, $nbr, $rp);
			if (!array_key_exists($key, $links)) {
				$links[$key] = self::link($key, $host, $port, $nbr, $rp);
			}
		}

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
			'a_host' => $host['host'],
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
			'triggerid' => $port['triggerid'],
			'a_has_items' => array_key_exists('in.bps', (array) $port['itemids']),
			// neighbor protocol: lldp / cdp
			'proto' => $nbr['proto'] ?? 'lldp',
			// VLANs of the ends: PVID and tagged VLANs ("10,20-30"), null when not known
			'a_pvid' => $port['pvid'] ?? null,
			'a_tagged' => $port['tagged_vlans'] ?? null,
			'b_pvid' => $rp !== null ? ($rp['pvid'] ?? null) : null,
			'b_tagged' => $rp !== null ? ($rp['tagged_vlans'] ?? null) : null,
			'itemids' => self::trafficItemids($port)
		];
	}
}
