<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the per-port metric items of the template (linklens.if.<metric>[ifIndex]: state, speed,
 * traffic, utilization, errors) with their last values. item.get with lastvalue reads the last value of each item with
 * a query of its own, which takes seconds for thousands of ports, so the traffic of many ports is read from the
 * history instead (withLastValues()). Logic mirrors cli/linklens_cli.py (metric_last_values(), _metric_index()).
 */

namespace Modules\LinkLens\Lib;

use API;

class PortMetrics {

	/** Metric items of a port (linklens.if.<metric>[ifIndex]). */
	private const METRICS = ['oper', 'admin', 'speed', 'in.bps', 'out.bps', 'util.in', 'util.out', 'in.errors',
		'out.errors'
	];

	/**
	 * Metric items of the 'traffic' mode of LinkLensRepository::entries(). State and speed come from the port table,
	 * written from the same walk as linklens.if.oper / admin / speed (item.get reads the last value of each item with
	 * its own query).
	 */
	private const TRAFFIC = ['in.bps', 'out.bps', 'util.in', 'util.out'];
	/** Items read by one history.get. */
	private const HISTORY_CHUNK = 2000;
	/** Items read by one item.get by item ID. */
	private const ITEM_CHUNK = 5000;

	/**
	 * Metric items of the hosts for LinkLensRepository::entries() ($metrics: the mode, see there): hostid => ifindex =>
	 * metric => item.
	 */
	public static function forEntries(array $hids, string $metrics, array $tables, array $extra): array {
		$options = [
			'output' => ['itemid', 'hostid', 'key_', 'lastvalue', 'lastclock'],
			'hostids' => $hids,
			'monitored' => true
		];
		if ($metrics === 'all') {
			return self::index(API::Item()->get($options + [
				'search' => ['key_' => 'linklens.if.'],
				'startSearch' => true
			]));
		}
		if ($metrics === 'traffic') {
			return self::trafficItems($hids, ['search' => ['key_' => array_map(
				static fn(string $m): string => 'linklens.if.'.$m.'[', self::TRAFFIC
			)], 'startSearch' => true, 'searchByAny' => true]);
		}
		if ($metrics === 'nbr') {
			// one key list for all hosts: the hosts of a batch share most interface indexes
			$keys = self::keys(self::neighborPorts($tables, $extra), self::TRAFFIC);

			return $keys ? self::trafficItems($hids, ['filter' => ['key_' => array_keys($keys)]]) : [];
		}

		return [];	// 'none'
	}

	/**
	 * Traffic / utilization items of the hosts selected by $select (item.get filter or search), with their last
	 * values (withLastValues()): hostid => ifindex => metric => item.
	 */
	private static function trafficItems(array $hids, array $select): array {
		return self::index(self::withLastValues(API::Item()->get([
			'output' => ['itemid', 'hostid', 'key_', 'value_type', 'delay'],
			'hostids' => $hids,
			'monitored' => true
		] + $select)));
	}

	/**
	 * Traffic and utilization of some ports (the rows of a port list page): hostid => [ifindex, ...] -> hostid =>
	 * ifindex => ['in_bps', 'out_bps', 'util_in', 'util_out'] (null where no value).
	 */
	public static function traffic(array $want): array {
		$out = [];
		foreach (array_chunk($want, LinkLensRepository::BATCH, true) as $batch) {
			$keys = [];
			foreach ($batch as $indexes) {
				$keys += self::keys($indexes, self::TRAFFIC);
			}
			$mindex = self::trafficItems(array_map('strval', array_keys($batch)), ['filter' => ['key_' => array_keys($keys)]]);
			foreach ($batch as $hostid => $indexes) {
				foreach (array_unique($indexes) as $i) {
					$items = $mindex[$hostid][(int) $i] ?? [];
					$out[$hostid][(int) $i] = [
						'in_bps' => self::value($items, 'in.bps'), 'out_bps' => self::value($items, 'out.bps'),
						'util_in' => self::value($items, 'util.in'), 'util_out' => self::value($items, 'util.out')
					];
				}
			}
		}

		return $out;
	}

	/** Interface indexes of the ports with an LLDP neighbor and of the ports of $extra (hostid => [ifindex, ...]). */
	private static function neighborPorts(array $tables, array $extra): array {
		$ports = [];
		foreach ($tables as $hostid => $table) {
			foreach ($extra[$hostid] ?? [] as $ifindex) {
				$ports[] = (int) $ifindex;
			}
			foreach ($table['ports'] as $port) {
				if (!empty($port['nbrs'])) {
					$ports[] = (int) $port['ifindex'];
				}
			}
		}

		return $ports;
	}

	/** Item keys of metrics of some ports: key => true. */
	private static function keys(array $ifindexes, array $metrics = self::METRICS): array {
		$keys = [];
		foreach (array_unique($ifindexes) as $i) {
			foreach ($metrics as $m) {
				$keys['linklens.if.'.$m.'['.$i.']'] = true;
			}
		}

		return $keys;
	}

	/** Metric items by host and port: hostid => ifindex => metric => item. */
	private static function index(array $items): array {
		$index = [];
		foreach ($items as $item) {
			if (preg_match('/^linklens\.if\.([a-z.]+)\[(\d+)\]$/', $item['key_'], $m)) {
				$index[$item['hostid']][(int) $m[2]][$m[1]] = $item;
			}
		}

		return $index;
	}

	/** Value of a metric of a port ($items: metric => item), null without a numeric value. */
	public static function value(array $items, string $metric): ?float {
		$item = $items[$metric] ?? null;

		return ($item !== null && $item['lastclock'] > 0 && is_numeric($item['lastvalue']))
			? (float) $item['lastvalue']
			: null;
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
	private static function withLastValues(array $items): array {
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
			foreach (array_chunk($itemids, self::HISTORY_CHUNK) as $chunk) {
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
		foreach (array_chunk($itemids, self::ITEM_CHUNK) as $chunk) {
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
	 * Every metric item of some ports (the port detail: one port): hostid => [ifindex, ...] -> hostid => ifindex =>
	 * fields() (speed, oper, admin, in_bps, out_bps, util_in, util_out, in_err, out_err, itemids). One SQL query per
	 * item (item.get): not for many ports, see traffic().
	 */
	public static function ofPorts(array $want): array {
		$out = [];
		foreach (array_chunk($want, LinkLensRepository::BATCH, true) as $batch) {
			$keys = [];
			foreach ($batch as $indexes) {
				$keys += self::keys($indexes);
			}
			$mindex = self::index(API::Item()->get([
				'output' => ['itemid', 'hostid', 'key_', 'lastvalue', 'lastclock'],
				'hostids' => array_map('strval', array_keys($batch)),
				'filter' => ['key_' => array_keys($keys)],
				'monitored' => true
			]));
			foreach ($batch as $hostid => $indexes) {
				foreach (array_unique($indexes) as $i) {
					$out[$hostid][(int) $i] = self::fields($mindex[$hostid][(int) $i] ?? []);
				}
			}
		}

		return $out;
	}

	/** Port fields from the metric items of a port (metric => item): null where no value, itemids metric => itemid. */
	public static function fields(array $items): array {
		$oper = self::value($items, 'oper');
		$admin = self::value($items, 'admin');

		return [
			'speed' => self::value($items, 'speed'), 'oper' => $oper === null ? null : (int) $oper,
			'admin' => $admin === null ? null : (int) $admin, 'in_bps' => self::value($items, 'in.bps'),
			'out_bps' => self::value($items, 'out.bps'), 'util_in' => self::value($items, 'util.in'),
			'util_out' => self::value($items, 'util.out'), 'in_err' => self::value($items, 'in.errors'),
			'out_err' => self::value($items, 'out.errors'),
			'itemids' => array_map(static fn(array $it) => $it['itemid'], $items)
		];
	}
}
