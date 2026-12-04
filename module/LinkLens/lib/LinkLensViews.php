<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - server side views of the module page: each request returns only what one view shows.
 *
 *  summary  counts of the scope (from the per-host statistics, no port tables)
 *  face     one page of the front panel: the hosts of that page with their ports (traffic / utilization items;
 *           state and speed from the port table)
 *  port     the metrics of one port (front panel: port detail, errors)
 *  list     one page of the port list; search / filters / sort run here over every host, in batches
 *  csv      the port list as CSV (streamed)
 *  compare  every port list row with the compared fields only (comparison with a CSV in the browser)
 *  graph    the map: nodes and links (LinkLensRepository::graph)
 *  ports    the ports of one host (map editor: bind a line to a port)
 *
 * Rows and CSV mirror module/LinkLens/assets/js/linklens.js (local demo) and cli/linklens_cli.py (CSV).
 */

namespace Modules\LinkLens\Lib;

use API;

class LinkLensViews {

	public const FACE_PAGE_SIZES = [10, 25, 50, 100];
	public const LIST_PAGE_SIZES = [100, 250, 500, 1000];
	/** Hosts on the map at most (the first ones in name order). */
	public const GRAPH_LIMIT = 1000;
	/** Sortable port list columns. */
	public const SORT_KEYS = ['host', 'port', 'alias', 'speed', 'oper', 'pvid', 'tagged_vlans', 'nbr_sysname',
		'nbr_port_id', 'nbr_mgmt_ip', 'nbr_zabbix_host', 'in_bps', 'out_bps', 'util'
	];
	/** Sort keys that need the metric items of every port. */
	private const METRIC_SORT_KEYS = ['speed', 'oper', 'in_bps', 'out_bps', 'util'];
	/** CSV lines sorted in memory at a time; a sorted CSV with more lines is merged from temporary files. */
	private const SORT_RUN = 20000;
	private const STATUS = [1 => 'up', 2 => 'down', 3 => 'testing', 4 => 'unknown', 5 => 'dormant', 6 => 'notPresent',
		7 => 'lowerLayerDown'
	];
	/** CSV columns: key => English header (translated), as CSV_COLUMNS in linklens.js / linklens_cli.py. */
	private const CSV_COLUMNS = ['host' => 'Host', 'port' => 'Port', 'ifindex' => 'ifIndex', 'descr' => 'ifDescr',
		'alias' => 'Description (ifAlias)', 'speed' => 'Speed', 'admin' => 'Admin', 'oper' => 'Oper', 'pvid' => 'PVID',
		'tagged_vlans' => 'Tagged VLANs', 'mac' => 'MAC', 'nbr_sysname' => 'Neighbor name',
		'nbr_port_id' => 'Neighbor port ID', 'nbr_port_desc' => 'Neighbor port description',
		'nbr_chassis_id' => 'Neighbor chassis ID', 'nbr_mgmt_ip' => 'Neighbor management IP',
		'nbr_caps' => 'Neighbor capabilities', 'nbr_zabbix_host' => 'Neighbor Zabbix host', 'in_bps' => 'In bps',
		'out_bps' => 'Out bps', 'util' => 'Utilization %'
	];
	/** Fields compared with a CSV (DIFF_FIELDS in linklens.js) and shown for added / removed rows. */
	private const COMPARE_FIELDS = ['host', 'port', 'alias', 'speed', 'admin', 'oper', 'pvid', 'tagged_vlans',
		'nbr_sysname', 'nbr_port_id', 'nbr_port_desc', 'nbr_chassis_id', 'nbr_mgmt_ip'
	];

	/**
	 * English headers (msgids) of the columns a port list CSV can have: those of csv(), and the Zabbix server column
	 * of a CSV of several servers (SERVER_COLUMN of cli/linklens_cli.py).
	 */
	public static function csvHeaders(): array {
		return array_merge(array_values(self::CSV_COLUMNS), ['Zabbix server']);
	}

	private LinkLensRepository $repo;
	private array $scope;
	private ?array $stats = null;

	public function __construct(array $groupids = [], array $hostids = []) {
		$this->repo = new LinkLensRepository();
		$this->scope = $this->repo->scope($groupids, $hostids);
	}

	private function stats(): array {
		if ($this->stats === null) {
			$this->stats = $this->repo->stats($this->scope);
		}

		return $this->stats;
	}

	// ------------------------------------------------------------------ summary / front panel / map

	public function summary(): array {
		$sum = ['devices' => count($this->scope), 'ports' => 0, 'up' => 0, 'down' => 0, 'nbr_ports' => 0,
			'no_data' => 0, 'problems' => 0
		];
		foreach ($this->scope as $hostid => $host) {
			$s = $this->stats()[$hostid] ?? null;
			if ($s === null) {
				$sum['no_data']++;
				continue;
			}
			foreach (['ports', 'up', 'down', 'nbr_ports'] as $key) {
				$sum[$key] += (int) ($s[$key] ?? 0);
			}
		}
		if ($this->scope) {
			$sum['problems'] = (int) API::Trigger()->get([
				'countOutput' => true,
				'hostids' => array_keys($this->scope),
				'monitored' => true,
				'filter' => ['value' => TRIGGER_VALUE_TRUE],
				'tags' => [['tag' => 'linklens', 'value' => 'linkdown', 'operator' => TAG_OPERATOR_EQUAL]]
			]);
		}

		return $sum;
	}

	/**
	 * One page of hosts. $q filters by name / technical name / address. $focus: a host to show (its page; the filter
	 * is cleared when it hides that host).
	 */
	public function face(string $q, int $page, int $size, ?string $focus): array {
		$size = Paging::size($size, self::FACE_PAGE_SIZES, 25);
		$hosts = $this->filterHosts($q);
		if ($focus !== null && array_key_exists($focus, $this->scope)) {
			if (!array_key_exists($focus, $hosts)) {
				$q = '';
				$hosts = $this->scope;
			}
			$page = intdiv(array_search($focus, array_map('strval', array_keys($hosts)), true), $size);
		}
		$total = count($hosts);
		$page = Paging::clamp($page, $total, $size);
		// traffic / utilization only (state and speed from the port table, errors on click: see port()); the panel
		// marks ports with a problem and links to the traffic graph
		$entries = $this->repo->entries(array_slice($hosts, $page * $size, $size, true), 'traffic', [], true);
		$this->repo->resolveNeighbors($entries, LinkLensRepository::chassisIndex($this->stats()), $this->scope);
		$this->repo->attachFdb($entries);	// port detail: the MAC addresses learned on the port
		foreach ($entries as &$entry) {
			foreach ($entry['ports'] as &$port) {
				$port['itemids'] = (object) array_intersect_key((array) $port['itemids'], ['in.bps' => 0, 'out.bps' => 0]);
				unset($port['in_err'], $port['out_err']);
			}
			unset($port);
		}
		unset($entry);

		return ['hosts' => array_values($entries), 'total' => $total, 'page' => $page, 'size' => $size, 'q' => $q];
	}

	/** Metrics of one port (front panel: port detail), as LinkLensRepository::portMetrics(); null when not in scope. */
	public function port(string $hostid, int $ifindex): array {
		if (!array_key_exists($hostid, $this->scope)) {
			return ['port' => null];
		}
		$m = $this->repo->portMetrics([$hostid => [$ifindex]])[$hostid][$ifindex] ?? null;
		if ($m !== null) {
			$m['itemids'] = (object) $m['itemids'];
		}

		return ['port' => $m];
	}

	private function filterHosts(string $q): array {
		$q = mb_strtolower(trim($q));
		if ($q === '') {
			return $this->scope;
		}

		return array_filter($this->scope, static function (array $h) use ($q): bool {
			foreach ([$h['name'], $h['host'], $h['ip']] as $v) {
				if (mb_strpos(mb_strtolower((string) $v), $q) !== false) {
					return true;
				}
			}

			return false;
		});
	}

	/** Problems shown on the map: acknowledged or not (all), unacknowledged only, acknowledged only. */
	public const ACK_ALL = 0;
	public const ACK_UNACK = 1;
	public const ACK_ACK = 2;
	/** Problems listed per host (tooltip of a device): the most severe, newest first. */
	private const PROBLEM_LIST = 5;
	/** Item values per host (dashboard widget, item patterns) and items read at most. */
	private const ITEM_VALUES = 3;
	private const ITEM_LIMIT = 10000;

	/**
	 * The map, with the Zabbix problems of its hosts ("problems": hostid => count per severity 0..5, hosts without
	 * problems left out; "problem_list": hostid => the most severe problems), the severity names / colors of the
	 * Zabbix settings ("severities") and the hosts in maintenance ("maintenance": hostids).
	 *
	 * $options (dashboard widget; the Map tab uses the defaults):
	 *   problems   ['severities' => [0..5] (empty: all), 'ack' => ACK_*, 'suppressed' => show suppressed problems]
	 *   aggregate  ['function' => AGGREGATE_MIN / MAX / AVG, 'from' => ts, 'to' => ts]: traffic of the lines over
	 *              the period instead of the last values
	 *   items      item name patterns: "item_values": hostid => [[name, formatted value], ...] (last values, or
	 *              aggregated as the traffic)
	 *   mac        devices without LLDP / CDP from the MAC address tables (display setting "mac")
	 *   l3         the L3 view ("l3": subnets and the devices in them, LinkLensRepository::l3Graph())
	 */
	public function graph(array $bind = [], array $options = []): array {
		$graph = $this->repo->graph($this->scope, $this->stats(), self::GRAPH_LIMIT, $bind, !empty($options['mac']),
			!empty($options['l3'])
		);
		$hostids = [];
		foreach ($graph['nodes'] as $node) {
			if ($node['kind'] === 'host') {
				$hostids[] = (string) $node['hostid'];
			}
		}
		$hostids = array_values(array_unique($hostids));
		[$counts, $lists] = self::problemsBySeverity($hostids, $options['problems'] ?? []);
		$graph['problems'] = (object) $counts;
		$graph['problem_list'] = (object) $lists;
		$graph['severities'] = self::severities();
		$graph['maintenance'] = self::inMaintenance($hostids);
		$graph['mac'] = !empty($options['mac']);	// with the devices from the MAC address tables

		$aggregate = $options['aggregate'] ?? null;
		if ($aggregate !== null) {
			self::aggregateTraffic($graph, $aggregate);
		}
		self::dropItemids($graph);
		if (!empty($options['items'])) {
			$graph['item_values'] = (object) self::itemValues($hostids, $options['items'], $aggregate);
		}

		return $graph;
	}

	/**
	 * Problems of the hosts (triggers monitored, not depending on a trigger in problem state, causes only, as the
	 * Problems widget shows them by default) by $filter (see graph()): [hostid => [count of severity 0, ..., 5],
	 * hostid => [problem, ...]]; a problem: [name, severity, acknowledged, suppressed, clock].
	 */
	private static function problemsBySeverity(array $hostids, array $filter): array {
		$severities = array_values(array_intersect(array_map('intval', $filter['severities'] ?? []),
			range(0, TRIGGER_SEVERITY_COUNT - 1)
		));
		$ack = (int) ($filter['ack'] ?? self::ACK_ALL);
		$problems = [];
		foreach (array_chunk($hostids, 500) as $chunk) {
			$options = [
				'output' => ['eventid', 'objectid', 'name', 'severity', 'acknowledged', 'suppressed', 'clock'],
				'source' => EVENT_SOURCE_TRIGGERS,
				'object' => EVENT_OBJECT_TRIGGER,
				'hostids' => $chunk,
				'symptom' => false
			];
			if ($severities) {
				$options['severities'] = $severities;
			}
			if ($ack !== self::ACK_ALL) {
				$options['acknowledged'] = $ack === self::ACK_ACK;
			}
			if (empty($filter['suppressed'])) {
				$options['suppressed'] = false;
			}
			foreach (API::Problem()->get($options) as $problem) {
				$problems[$problem['eventid']] = $problem;
			}
		}
		if (!$problems) {
			return [[], []];
		}

		$triggers = [];
		foreach (array_chunk(array_values(array_unique(array_column($problems, 'objectid'))), 1000) as $chunk) {
			$triggers += API::Trigger()->get([
				'output' => [],
				'selectHosts' => ['hostid'],
				'triggerids' => $chunk,
				'monitored' => true,
				'skipDependent' => true,
				'preservekeys' => true
			]);
		}

		$in_map = array_flip($hostids);
		$counts = [];
		$lists = [];
		foreach ($problems as $problem) {
			foreach ($triggers[$problem['objectid']]['hosts'] ?? [] as $host) {
				$hostid = (string) $host['hostid'];
				if (!array_key_exists($hostid, $in_map)) {
					continue;
				}
				$counts[$hostid] ??= array_fill(0, TRIGGER_SEVERITY_COUNT, 0);
				$counts[$hostid][(int) $problem['severity']]++;
				$lists[$hostid][] = [mb_substr((string) $problem['name'], 0, 200), (int) $problem['severity'],
					$problem['acknowledged'] == 1, $problem['suppressed'] == 1, (int) $problem['clock']
				];
			}
		}
		foreach ($lists as &$list) {
			usort($list, static fn(array $a, array $b): int => [$b[1], $b[4]] <=> [$a[1], $a[4]]);
			$list = array_slice($list, 0, self::PROBLEM_LIST);
		}
		unset($list);

		return [$counts, $lists];
	}

	/** Hostids (of $hostids) in maintenance. */
	private static function inMaintenance(array $hostids): array {
		$out = [];
		foreach (array_chunk($hostids, 1000) as $chunk) {
			foreach (API::Host()->get([
				'output' => ['hostid'],
				'hostids' => $chunk,
				'filter' => ['maintenance_status' => HOST_MAINTENANCE_STATUS_ON]
			]) as $host) {
				$out[] = (string) $host['hostid'];
			}
		}

		return $out;
	}

	/**
	 * Traffic of the links and bound ports over a time period ($aggregate: see graph()): in / out bps and the
	 * utilization (the higher of in and out) aggregated from history or trends, as the Item value widget does;
	 * null where there is no data in the period.
	 */
	private static function aggregateTraffic(array &$graph, array $aggregate): void {
		$itemids = [];
		foreach ($graph['links'] as $link) {
			$itemids = array_merge($itemids, array_values((array) ($link['itemids'] ?? [])));
		}
		foreach ((array) $graph['bound'] as $port) {
			$itemids = array_merge($itemids, array_values((array) ($port['itemids'] ?? [])));
		}
		$values = self::aggregatedValues(array_values(array_unique($itemids)), $aggregate);

		$apply = static function (array $entry) use ($values): array {
			$ids = (array) ($entry['itemids'] ?? []);
			$v = static fn(string $metric) => array_key_exists($metric, $ids) && array_key_exists($ids[$metric], $values)
				? $values[$ids[$metric]]
				: null;
			$utils = array_filter([$v('util.in'), $v('util.out')], static fn($u) => $u !== null);
			$entry['in_bps'] = $v('in.bps');
			$entry['out_bps'] = $v('out.bps');
			$entry['util'] = $utils ? max($utils) : null;

			return $entry;
		};
		$graph['links'] = array_map($apply, $graph['links']);
		$graph['bound'] = (object) array_map($apply, (array) $graph['bound']);
	}

	/** Aggregated values of numeric items over the period: itemid => float. */
	private static function aggregatedValues(array $itemids, array $aggregate): array {
		if (!$itemids) {
			return [];
		}
		$items = API::Item()->get([
			'output' => ['itemid', 'value_type', 'history', 'trends'],
			'itemids' => $itemids,
			'filter' => ['value_type' => [ITEM_VALUE_TYPE_FLOAT, ITEM_VALUE_TYPE_UINT64]]
		]);
		$out = [];
		foreach (self::aggregated($items, $aggregate) as $itemid => $row) {
			$out[(string) $itemid] = (float) $row['value'];
		}

		return $out;
	}

	/** Manager::History()->getAggregatedValues() of the items over the period: itemid => ['value', 'clock']. */
	private static function aggregated(array $items, array $aggregate): array {
		if (!$items) {
			return [];
		}
		$from = (int) $aggregate['from'];
		$items = \CItemHelper::addDataSource($items, $from);
		foreach ($items as &$item) {
			if (!in_array($item['value_type'], [ITEM_VALUE_TYPE_FLOAT, ITEM_VALUE_TYPE_UINT64])) {
				$item['source'] = 'history';
			}
		}
		unset($item);

		return \Manager::History()->getAggregatedValues($items, (int) $aggregate['function'], $from,
			(int) $aggregate['to']
		) ?? [];
	}

	/** The itemids of the traffic metrics are for aggregateTraffic() only. */
	private static function dropItemids(array &$graph): void {
		foreach ($graph['links'] as &$link) {
			unset($link['itemids']);
		}
		unset($link);
		$bound = (array) $graph['bound'];
		foreach ($bound as &$port) {
			unset($port['itemids']);
		}
		unset($port);
		$graph['bound'] = (object) $bound;
	}

	/**
	 * Values of the items matching the name patterns (wildcard *), at most ITEM_VALUES per host in name order:
	 * hostid => [[item name, formatted value (units, value mapping)], ...]. Last values, or aggregated over the
	 * period for numeric items ($aggregate).
	 */
	private static function itemValues(array $hostids, array $patterns, ?array $aggregate): array {
		if (!$hostids) {
			return [];
		}
		$items = API::Item()->get([
			'output' => ['itemid', 'hostid', 'name_resolved', 'units', 'value_type', 'lastvalue', 'lastclock',
				'history', 'trends'
			],
			'selectValueMap' => ['mappings'],
			'hostids' => $hostids,
			'webitems' => true,
			'monitored' => true,
			'searchWildcardsEnabled' => true,
			'searchByAny' => true,
			'search' => ['name_resolved' => in_array('*', $patterns, true) ? null : $patterns],
			'sortfield' => 'name',
			'limit' => self::ITEM_LIMIT
		]);
		usort($items, static fn(array $a, array $b): int => strnatcasecmp($a['name_resolved'], $b['name_resolved']));
		$per_host = [];
		foreach ($items as $item) {
			if (count($per_host[$item['hostid']] ?? []) < self::ITEM_VALUES) {
				$per_host[$item['hostid']][] = $item;
			}
		}
		$picked = array_merge([], ...array_values($per_host));

		$values = [];
		if ($aggregate !== null) {
			$numeric = array_filter($picked, static fn(array $i): bool => in_array($i['value_type'],
				[ITEM_VALUE_TYPE_FLOAT, ITEM_VALUE_TYPE_UINT64]
			));
			foreach (self::aggregated(array_values($numeric), $aggregate) as $itemid => $row) {
				$values[(string) $itemid] = $row['value'];
			}
		}

		$out = [];
		foreach ($picked as $item) {
			$value = $aggregate !== null && in_array($item['value_type'], [ITEM_VALUE_TYPE_FLOAT, ITEM_VALUE_TYPE_UINT64])
				? ($values[$item['itemid']] ?? null)
				: ($item['lastclock'] > 0 ? $item['lastvalue'] : null);
			$text = $value === null ? '-' : formatHistoryValue($value, $item + ['name' => $item['name_resolved']], true,
				['decimals' => 2]
			);
			$out[$item['hostid']][] = [mb_substr($item['name_resolved'], 0, 100), mb_substr($text, 0, 100)];
		}

		return $out;
	}

	/** Names (in the user's language) and colors of the trigger severities as set in Zabbix. */
	private static function severities(): array {
		$out = [];
		for ($severity = 0; $severity < TRIGGER_SEVERITY_COUNT; $severity++) {
			$out[] = [
				'name' => \CSeverityHelper::getName($severity),
				'color' => '#'.\CSettingsHelper::get(constant('\CSettingsHelper::SEVERITY_COLOR_'.$severity))
			];
		}

		return $out;
	}

	/** Ports of one host (physical ports first: the map editor offers them for binding a line). */
	public function ports(string $hostid): array {
		$host = $this->repo->host($this->scope, $this->stats(), $hostid);
		$ports = [];
		foreach ($host['ports'] ?? [] as $port) {
			$ports[] = ['ifindex' => $port['ifindex'], 'name' => $port['name'], 'show' => (int) !empty($port['show'])];
		}
		usort($ports, static fn(array $a, array $b): int => strnatcasecmp($a['name'], $b['name']));

		return ['ports' => $ports];
	}

	public function scopeHosts(): array {
		return $this->scope;
	}

	public function repository(): LinkLensRepository {
		return $this->repo;
	}

	public function statsAll(): array {
		return $this->stats();
	}

	// ------------------------------------------------------------------ port list

	/**
	 * One page of the port list. Without search / filters / sort only the hosts on that page are loaded (row counts
	 * from the statistics); otherwise every host is gone through in batches and only the page is kept.
	 *
	 * @param array $f  ['q' => '', 'physical' => true, 'connected' => false, 'down' => false]
	 */
	public function list(array $f, ?string $sort, int $dir, int $page, int $size): array {
		$size = Paging::size($size, self::LIST_PAGE_SIZES, 250);
		$page = max(0, $page);
		if (trim($f['q']) === '' && !$f['connected'] && !$f['down'] && $sort === null) {
			return $this->plainPage($f['physical'], $page, $size);
		}

		return $sort === null ? $this->filteredPage($f, $page, $size) : $this->sortedPage($f, $sort, $dir, $page, $size);
	}

	/** Page of the port list without search / filters / sort: only the hosts with rows on the page are loaded. */
	private function plainPage(bool $physical, int $page, int $size): array {
		$counts = [];
		foreach ($this->scope as $hostid => $host) {
			$counts[$hostid] = (int) ($this->stats()[$hostid][$physical ? 'rows' : 'rows_all'] ?? 0);
		}
		$total = array_sum($counts);
		$page = min($page, Paging::last($total, $size));
		$start = $page * $size;

		$need = [];	// hostid => position of the host's first row in the list
		$offset = 0;
		foreach ($counts as $hostid => $n) {
			if ($n > 0 && $offset + $n > $start && $offset < $start + $size) {
				$need[$hostid] = $offset;
			}
			$offset += $n;
		}
		$rows = [];
		foreach (array_chunk($need, LinkLensRepository::BATCH, true) as $batch) {
			foreach ($this->rowsOf(array_intersect_key($this->scope, $batch), $physical, false) as $hostid => $host_rows) {
				array_push($rows, ...self::onPage($host_rows, $batch[$hostid], $start, $size));
			}
		}

		return ['rows' => $this->withMetrics($rows), 'total' => $total, 'page' => $page, 'size' => $size];
	}

	/** Rows of a host on the page [$start, $start + $size) of the list; $offset: position of the host's first row. */
	private static function onPage(array $host_rows, int $offset, int $start, int $size): array {
		$from = max(0, $start - $offset);

		return array_slice($host_rows, $from, max(0, $start + $size - $offset - $from));
	}

	/**
	 * Page of the port list with search / filters, in list order: every host is gone through (with the metric items
	 * of every port only when the filter needs them, otherwise only for the rows of the page).
	 */
	private function filteredPage(array $f, int $page, int $size): array {
		$start = $page * $size;
		$rows = [];
		$total = 0;
		foreach ($this->matchingRows($f, $f['down']) as [$row]) {
			if ($total >= $start && $total < $start + $size) {
				$rows[] = $row;
			}
			$total++;
		}
		$last = Paging::last($total, $size);
		if ($page > $last) {	// the filter left fewer pages: show the last one
			return $this->filteredPage($f, $last, $size);
		}

		return ['rows' => $f['down'] ? $rows : $this->withMetrics($rows), 'total' => $total, 'page' => $page,
			'size' => $size
		];
	}

	/**
	 * Page of the port list sorted by $sort ($dir 1 / -1), with search / filters: the sort values of every matching
	 * row (metric items of every port only when the filter or the sort needs them), then the rows of the page.
	 */
	private function sortedPage(array $f, string $sort, int $dir, int $page, int $size): array {
		$metrics = $f['down'] || in_array($sort, self::METRIC_SORT_KEYS, true);
		$matches = [];	// [sort value, seq, hostid, index among the host's matching rows]
		foreach ($this->matchingRows($f, $metrics) as [$row, $hostid, $k]) {
			$matches[] = [self::sortValue($row, $sort), count($matches), $hostid, $k];
		}
		$total = count($matches);
		$last = Paging::last($total, $size);
		if ($page > $last) {	// the filter left fewer pages: show the last one
			return $this->sortedPage($f, $sort, $dir, $last, $size);
		}

		usort($matches, static fn(array $a, array $b): int => (self::compareValues($a[0], $b[0]) * $dir) ?: ($a[1] <=> $b[1]));
		$want = [];	// hostid => index among the host's matching rows => position on the page
		foreach (array_slice($matches, $page * $size, $size) as $pos => [, , $hostid, $k]) {
			$want[$hostid][$k] = $pos;
		}
		// second pass over the hosts of the page only; metric items of every port again only when the filter needs
		// them (the row numbers k must come out the same), otherwise just for the rows of the page
		$rows = [];
		foreach ($this->matchingRows($f, $f['down'], array_keys($want)) as [$row, $hostid, $k]) {
			if (isset($want[$hostid][$k])) {
				$rows[$want[$hostid][$k]] = $row;
			}
		}
		ksort($rows);
		$rows = array_values($rows);

		return ['rows' => $f['down'] ? $rows : $this->withMetrics($rows), 'total' => $total, 'page' => $page,
			'size' => $size
		];
	}

	/**
	 * The port list as CSV, written to the output (UTF-8 with BOM, headers in the user's language, cells starting
	 * with = + - @ or a lone range like 10-13 guarded with '). $all: every physical port, no filters or sort.
	 */
	public function csv(array $f, ?string $sort, int $dir, bool $all): void {
		if ($all) {
			$f = ['q' => '', 'physical' => true, 'connected' => false, 'down' => false];
			$sort = null;
		}
		echo Csv::header(self::CSV_COLUMNS);
		if ($sort === null) {
			foreach ($this->matchingRows($f, true) as [$row]) {
				echo self::csvLine($row);
			}

			return;
		}
		self::writeSorted($this->matchingRows($f, true), $sort, $dir);
	}

	private static function csvLine(array $row): string {
		return Csv::line(self::csvRow($row));
	}

	/**
	 * The CSV lines of $rows (rows of matchingRows) sorted by $sort, stable, written to the output. Up to $run rows
	 * are sorted in memory; beyond that, runs of $run sorted lines go to temporary files (php://temp) and are merged,
	 * so the memory stays bounded however many ports are exported. ($run: smaller in a test.)
	 */
	private static function writeSorted(iterable $rows, string $sort, int $dir, int $run = self::SORT_RUN): void {
		// [sort value, position, CSV line]
		$cmp = static fn(array $a, array $b): int => (self::compareValues($a[0], $b[0]) * $dir) ?: ($a[1] <=> $b[1]);
		$runs = [];
		$lines = [];
		$n = 0;
		foreach ($rows as [$row]) {
			$lines[] = [self::sortValue($row, $sort), $n++, self::csvLine($row)];
			if (count($lines) >= $run) {
				$runs[] = self::writeRun($lines, $cmp);
				$lines = [];
			}
		}
		if (!$runs) {
			usort($lines, $cmp);
			foreach ($lines as [, , $line]) {
				echo $line;
			}

			return;
		}
		if ($lines) {
			$runs[] = self::writeRun($lines, $cmp);
		}
		unset($lines);

		// merge: the next line of each run on a heap, the first one in sort order on top
		$heap = new class($cmp) extends \SplHeap {
			private \Closure $cmp;

			public function __construct(\Closure $cmp) {
				$this->cmp = $cmp;
			}

			protected function compare($value1, $value2): int {
				return ($this->cmp)($value2, $value1);
			}
		};
		foreach ($runs as $i => $file) {
			rewind($file);
			if (($line = self::readRun($file)) !== null) {
				$heap->insert($line + [3 => $i]);
			}
		}
		while (!$heap->isEmpty()) {
			$line = $heap->extract();
			echo $line[2];
			if (($next = self::readRun($runs[$line[3]])) !== null) {
				$heap->insert($next + [3 => $line[3]]);
			}
		}
		foreach ($runs as $file) {
			fclose($file);
		}
	}

	/** $lines sorted, in a temporary stream (length-prefixed serialize(): exact values, any bytes in the lines). */
	private static function writeRun(array $lines, \Closure $cmp) {
		usort($lines, $cmp);
		$file = fopen('php://temp', 'w+b');
		if ($file === false) {
			throw new \RuntimeException('Cannot create a temporary file for sorting the CSV.');
		}
		foreach ($lines as $line) {
			$data = serialize($line);
			fwrite($file, pack('N', strlen($data)).$data);
		}

		return $file;
	}

	/** The next line written by writeRun, null at the end. */
	private static function readRun($file): ?array {
		$head = fread($file, 4);
		if ($head === false || strlen($head) < 4) {
			return null;
		}
		$line = unserialize((string) stream_get_contents($file, unpack('N', $head)[1]), ['allowed_classes' => false]);

		return is_array($line) ? $line : null;
	}

	/** Every physical port row with the compared fields (as written to the CSV) and its key. */
	public function compare(): array {
		$out = [];
		foreach ($this->matchingRows(['q' => '', 'physical' => true, 'connected' => false, 'down' => false], true) as [$row]) {
			$out[] = ['key' => $row['key']] + array_intersect_key(self::csvRow($row), array_flip(self::COMPARE_FIELDS));
		}

		return ['rows' => $out];
	}

	/**
	 * Rows matching $f: [row, hostid, index among the host's matching rows], host by host in name order, loading the
	 * hosts in batches (LinkLensRepository::batches). $only: limit to these hosts.
	 */
	private function matchingRows(array $f, bool $metrics, ?array $only = null): \Generator {
		$hosts = $only === null ? $this->scope : array_intersect_key($this->scope, array_flip($only));
		$q = mb_strtolower(trim($f['q']));
		foreach (LinkLensRepository::batches($hosts, $this->stats(), $f['physical']) as $batch) {
			foreach ($this->rowsOf($batch, $f['physical'], $metrics) as $hostid => $rows) {
				$matching = array_values(array_filter($rows, static fn(array $row): bool => self::rowMatches($row, $f, $q)));
				foreach ($matching as $k => $row) {
					yield [$row, (string) $hostid, $k];
				}
			}
		}
	}

	/** $row passes the filters $f (connected: has a neighbor, down: not up) and contains the search text $q. */
	private static function rowMatches(array $row, array $f, string $q): bool {
		return !($f['connected'] && $row['nbr'] === null) && !($f['down'] && $row['oper'] === 1)
			&& ($q === '' || mb_strpos(self::searchText($row), $q) !== false);
	}

	/**
	 * Port list rows of some hosts: hostid => rows, ports in natural order, one row per neighbor (at least one per
	 * port). key = "host|port|n" (n-th row of that port), as the CSV comparison matches rows.
	 */
	private function rowsOf(array $hosts, bool $physical, bool $metrics = true): array {
		$entries = $this->repo->entries($hosts, $metrics ? 'all' : 'none');
		$this->repo->resolveNeighbors($entries, LinkLensRepository::chassisIndex($this->stats()), $this->scope);
		$out = [];
		foreach ($entries as $hostid => $h) {
			$ports = array_values(array_filter($h['ports'], static fn(array $p): bool => !$physical || !empty($p['show'])));
			usort($ports, static fn(array $a, array $b): int => strnatcasecmp((string) $a['name'], (string) $b['name']));
			$rows = [];
			$seq = [];	// "host|port" => rows so far
			foreach ($ports as $p) {
				$base = self::portRow($h, (string) $hostid, $p);
				foreach ($p['nbrs'] ?: [null] as $n) {
					$hp = $h['name'].'|'.$p['name'];
					$seq[$hp] = ($seq[$hp] ?? 0) + 1;
					$rows[] = $base + ['key' => $hp.'|'.$seq[$hp], 'nbr' => $n === null ? null : self::rowNeighbor($n)];
				}
			}
			$out[$hostid] = $rows;
		}

		return $out;
	}

	/** Fields of the rows of a port (without its neighbor). */
	private static function portRow(array $h, string $hostid, array $p): array {
		$utils = array_filter([$p['util_in'], $p['util_out']], static fn($v) => $v !== null);

		return [
			'host' => $h['name'], 'hostid' => $hostid, 'port' => (string) $p['name'],
			'ifindex' => $p['ifindex'], 'descr' => (string) ($p['descr'] ?? ''), 'alias' => (string) ($p['alias'] ?? ''),
			'speed' => $p['speed'], 'admin' => $p['admin'], 'oper' => $p['oper'], 'pvid' => $p['pvid'] ?? null,
			'tagged_vlans' => $p['tagged_vlans'] ?? null, 'mac' => (string) ($p['mac'] ?? ''),
			'in_bps' => $p['in_bps'], 'out_bps' => $p['out_bps'], 'util' => $utils ? max($utils) : null,
			'problem' => (bool) $p['problem']
		];
	}

	/** Neighbor of a row. */
	private static function rowNeighbor(array $n): array {
		return [
			'sysname' => (string) ($n['sysname'] ?? ''), 'port_id' => (string) ($n['port_id'] ?? ''),
			'port_desc' => (string) ($n['port_desc'] ?? ''), 'chassis_id' => (string) ($n['chassis_id'] ?? ''),
			'mgmt_ip' => (string) ($n['mgmt_ip'] ?? ''), 'caps' => $n['caps'] ?? [],
			'hostid' => $n['hostid'] ?? null, 'host_name' => (string) ($n['host_name'] ?? ''),
			'in_scope' => !empty($n['in_scope'])
		];
	}

	/** Rows built without metric items: fill in state, speed and traffic from the items of these ports only. */
	private function withMetrics(array $rows): array {
		$want = [];
		foreach ($rows as $row) {
			$want[$row['hostid']][] = (int) $row['ifindex'];
		}
		$metrics = $this->repo->portMetrics($want);
		foreach ($rows as &$row) {
			$m = $metrics[$row['hostid']][(int) $row['ifindex']] ?? null;
			if ($m === null) {
				continue;
			}
			$utils = array_filter([$m['util_in'], $m['util_out']], static fn($v) => $v !== null);
			$row['speed'] = $m['speed'] ?: $row['speed'];
			$row['oper'] = $m['oper'] ?? $row['oper'];
			$row['admin'] = $m['admin'] ?? $row['admin'];
			$row['in_bps'] = $m['in_bps'];
			$row['out_bps'] = $m['out_bps'];
			$row['util'] = $utils ? max($utils) : null;
		}
		unset($row);

		return $rows;
	}

	// ------------------------------------------------------------------ row formatting (CSV, search, sort)

	public static function fmtSpeed($bps): string {
		$bps = (float) $bps;
		if ($bps <= 0) {
			return '';
		}
		foreach ([[1e9, 'G'], [1e6, 'M'], [1e3, 'K']] as [$d, $u]) {
			if ($bps >= $d) {
				$v = $bps / $d;

				return ($v == floor($v) ? (string) (int) $v : number_format($v, 1, '.', '')).$u;
			}
		}

		return (string) (int) $bps;
	}

	/** "10,20,30-40" (template) -> "10, 20, 30-40" (as shown and exported). */
	public static function vlanList($s): string {
		return $s === null || $s === '' ? '' : str_replace(',', ', ', (string) $s);
	}

	private static function status($v): string {
		return $v === null ? '' : (self::STATUS[$v] ?? (string) $v);
	}

	/** CSV cells of a row (key => text), as buildRows() in linklens.js. */
	public static function csvRow(array $r): array {
		$n = $r['nbr'] ?? null;

		return [
			'host' => $r['host'], 'port' => $r['port'], 'ifindex' => (string) $r['ifindex'], 'descr' => $r['descr'],
			'alias' => $r['alias'], 'speed' => self::fmtSpeed($r['speed']), 'admin' => self::status($r['admin']),
			'oper' => self::status($r['oper']), 'pvid' => $r['pvid'] === null ? '' : (string) $r['pvid'],
			'tagged_vlans' => self::vlanList($r['tagged_vlans']), 'mac' => $r['mac'],
			'nbr_sysname' => $n['sysname'] ?? '', 'nbr_port_id' => $n['port_id'] ?? '',
			'nbr_port_desc' => $n['port_desc'] ?? '', 'nbr_chassis_id' => $n['chassis_id'] ?? '',
			'nbr_mgmt_ip' => $n['mgmt_ip'] ?? '', 'nbr_caps' => implode(' ', $n['caps'] ?? []),
			'nbr_zabbix_host' => $n['host_name'] ?? '',
			'in_bps' => $r['in_bps'] === null ? '' : (string) round($r['in_bps']),
			'out_bps' => $r['out_bps'] === null ? '' : (string) round($r['out_bps']),
			'util' => $r['util'] === null ? '' : number_format($r['util'], 2, '.', '')
		];
	}

	private static function searchText(array $r): string {
		$n = $r['nbr'] ?? [];

		return mb_strtolower(implode("\n", [$r['host'], $r['port'], $r['descr'], $r['alias'], $n['sysname'] ?? '',
			$n['port_id'] ?? '', $n['port_desc'] ?? '', $n['mgmt_ip'] ?? '', $n['chassis_id'] ?? '', $r['mac'],
			$r['pvid'] === null ? '' : (string) $r['pvid'], self::vlanList($r['tagged_vlans'])
		]));
	}

	private static function sortValue(array $r, string $key) {
		$n = $r['nbr'] ?? [];
		switch ($key) {
			case 'oper':
				return self::status($r['oper']);
			case 'tagged_vlans':
				return self::vlanList($r['tagged_vlans']);
			case 'nbr_sysname':
				return $n['sysname'] ?? '';
			case 'nbr_port_id':
				return $n['port_id'] ?? '';
			case 'nbr_mgmt_ip':
				return $n['mgmt_ip'] ?? '';
			case 'nbr_zabbix_host':
				return $n['host_name'] ?? '';
			default:
				return $r[$key] ?? '';
		}
	}

	/** Numbers numerically, everything else in natural order; empty values first. */
	private static function compareValues($a, $b): int {
		if (is_numeric($a) && is_numeric($b)) {
			return $a <=> $b;
		}

		return strnatcasecmp((string) $a, (string) $b);
	}
}
