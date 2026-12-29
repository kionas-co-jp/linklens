<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - server side views of the module page: each request returns only what one view shows.
 *
 *  summary  counts of the scope (from the per-host statistics, no port tables)
 *  face     one page of the front panel: the hosts of that page with their ports (traffic / utilization items;
 *           state and speed from the port table) and the front panel definition of their model or of the host
 *           ("panel": PanelStore::ofHosts()); "editable" where the user has write permission to the host (asked for
 *           by the page of a user who may change the front panel definitions)
 *  port     the metrics of one port (front panel: port detail, errors)
 *  list     one page of the port list; search / filters / sort run here over every host, in batches
 *  graph    the map: nodes and links (LinkLensRepository::graph)
 *  ports    the ports of one host (map editor: bind a line to a port)
 *
 * The rows mirror module/LinkLens/assets/js/linklens_list.js (local demo) and cli/linklens_cli.py. The CSV of the port
 * list and the comparison with a CSV (LinkLens Pro) use the rows of matchingRows().
 */

namespace Modules\LinkLens\Lib;

use API;

class LinkLensViews {

	public const FACE_PAGE_SIZES = [10, 25, 50, 100];
	public const LIST_PAGE_SIZES = [100, 250, 500, 1000];
	/** The page sizes of a request without one (or with one not offered). */
	public const FACE_PAGE_SIZE = 25;
	public const LIST_PAGE_SIZE = 250;
	/** Hosts on the map at most (the first ones in name order). */
	public const GRAPH_LIMIT = 1000;
	/** Sortable port list columns. */
	public const SORT_KEYS = ['host', 'port', 'alias', 'speed', 'oper', 'pvid', 'tagged_vlans', 'nbr_sysname',
		'nbr_port_id', 'nbr_mgmt_ip', 'nbr_zabbix_host', 'in_bps', 'out_bps', 'util', 'details'
	];
	/** Sort keys that need the traffic of every port (state and speed come from the port table). */
	private const TRAFFIC_SORT_KEYS = ['in_bps', 'out_bps', 'util'];
	private const STATUS = [1 => 'up', 2 => 'down', 3 => 'testing', 4 => 'unknown', 5 => 'dormant', 6 => 'notPresent',
		7 => 'lowerLayerDown'
	];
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
		$stats = $this->repo->hubStats($this->stats());	// the ports of a switching hub one by one (Yamaha RTX)
		foreach ($this->scope as $hostid => $host) {
			$s = $stats[$hostid] ?? null;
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
	public function face(string $q, int $page, int $size, ?string $focus, bool $editable = false): array {
		$size = Paging::size($size, self::FACE_PAGE_SIZES, self::FACE_PAGE_SIZE);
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
		MacTables::attach($entries);	// port detail: the MAC addresses learned on the port
		// how the ports are arranged, where the model of the device or the host has a front panel definition
		$panels = (new PanelStore())->ofHosts(array_map(
			static fn(array $entry): string => (string) ($entry['device']['model'] ?? ''), $entries
		));
		// the hosts this user has write permission to ("editable": where the front panel definitions can be changed)
		$writable = $editable ? array_flip(Access::writableHosts(array_keys($entries))) : [];
		foreach ($entries as $hostid => &$entry) {
			foreach ($entry['ports'] as &$port) {
				$port['itemids'] = (object) array_intersect_key((array) $port['itemids'], ['in.bps' => 0, 'out.bps' => 0]);
				unset($port['in_err'], $port['out_err']);
			}
			unset($port);
			if (array_key_exists($hostid, $panels)) {
				$entry['panel'] = $panels[$hostid];
			}
			if (array_key_exists((string) $hostid, $writable)) {
				$entry['editable'] = true;
			}
			// when the port table was read last, as the other times of the page: in the time zone of the user
			if ($entry['lastclock'] > 0) {
				$entry['last_time'] = date('Y-m-d H:i:s', (int) $entry['lastclock']);
			}
		}
		unset($entry);

		return ['hosts' => array_values($entries), 'total' => $total, 'page' => $page, 'size' => $size, 'q' => $q];
	}

	/** Metrics of one port (front panel: port detail), as PortMetrics::ofPorts(); null when not in scope. */
	public function port(string $hostid, int $ifindex): array {
		if (!array_key_exists($hostid, $this->scope)) {
			return ['port' => null];
		}
		$m = PortMetrics::ofPorts([$hostid => [$ifindex]])[$hostid][$ifindex] ?? null;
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

	/** Problems listed per host (tooltip of a device): the most severe, newest first. */
	private const PROBLEM_LIST = 5;
	/** Characters of the name of a problem listed, at most. */
	private const PROBLEM_NAME_MAX = 200;
	/** Hosts whose problems one problem.get reads. */
	private const PROBLEM_HOSTS_BATCH = 500;
	/** IDs one get by IDs asks for (triggers, hosts in maintenance). */
	private const ID_BATCH = 1000;

	/**
	 * The map, with the Zabbix problems of its hosts ("problems": hostid => count per severity 0..5, hosts without
	 * problems left out; "problem_list": hostid => the most severe problems), the severity names / colors of the
	 * Zabbix settings ("severities") and the hosts in maintenance ("maintenance": hostids).
	 *
	 * $options:
	 *   mac        devices without LLDP / CDP from the MAC address tables (display setting "mac")
	 *   l3         the L3 view ("l3": subnets and the devices in them, L3Topology::graph())
	 */
	public function graph(array $bind = [], array $options = []): array {
		$graph = $this->repo->graph($this->scope, $this->stats(), self::GRAPH_LIMIT, $bind, $options);
		$hostids = self::graphHostids($graph);
		[$counts, $lists] = self::hostProblems($hostids);
		$graph['problems'] = (object) $counts;
		$graph['problem_list'] = (object) $lists;
		$graph['severities'] = self::severities();
		$graph['maintenance'] = self::inMaintenance($hostids);
		$graph['mac'] = !empty($options['mac']);	// with the devices from the MAC address tables

		return $graph;
	}

	/** The hostids of the managed devices on a map (graph()). */
	public static function graphHostids(array $graph): array {
		$hostids = [];
		foreach ($graph['nodes'] as $node) {
			if ($node['kind'] === 'host') {
				$hostids[] = (string) $node['hostid'];
			}
		}

		return array_values(array_unique($hostids));
	}

	/**
	 * Problems of the hosts (triggers monitored, not depending on a trigger in problem state, causes only, as the
	 * Problems widget shows them by default; $filters: problem.get options that narrow them down, by default the
	 * problems not suppressed): [hostid => [count of severity 0, ..., 5], hostid => [problem, ...]]; a problem:
	 * [name, severity, acknowledged, suppressed, clock].
	 */
	public static function hostProblems(array $hostids, array $filters = ['suppressed' => false]): array {
		$problems = self::problems($hostids, $filters);
		if (!$problems) {
			return [[], []];
		}
		$triggers = self::problemTriggers($problems);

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
				$lists[$hostid][] = [mb_substr((string) $problem['name'], 0, self::PROBLEM_NAME_MAX),
					(int) $problem['severity'], $problem['acknowledged'] == 1, $problem['suppressed'] == 1,
					(int) $problem['clock']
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

	/** The problems of the hosts as hostProblems() takes them: eventid => problem. */
	private static function problems(array $hostids, array $filters): array {
		$problems = [];
		foreach (array_chunk($hostids, self::PROBLEM_HOSTS_BATCH) as $chunk) {
			$options = [
				'output' => ['eventid', 'objectid', 'name', 'severity', 'acknowledged', 'suppressed', 'clock'],
				'source' => EVENT_SOURCE_TRIGGERS,
				'object' => EVENT_OBJECT_TRIGGER,
				'hostids' => $chunk,
				'symptom' => false
			] + $filters;
			// a call the API refuses (an option of $filters) returns false: no problems, the view still loads
			foreach (API::Problem()->get($options) ?: [] as $problem) {
				$problems[$problem['eventid']] = $problem;
			}
		}

		return $problems;
	}

	/**
	 * The triggers of the problems with their hosts, those monitored and not depending on a trigger in problem state:
	 * triggerid => ['hosts' => [['hostid'], ...]].
	 */
	private static function problemTriggers(array $problems): array {
		$triggers = [];
		$triggerids = array_values(array_unique(array_column($problems, 'objectid')));
		foreach (array_chunk($triggerids, self::ID_BATCH) as $chunk) {
			$triggers += API::Trigger()->get([
				'output' => [],
				'selectHosts' => ['hostid'],
				'triggerids' => $chunk,
				'monitored' => true,
				'skipDependent' => true,
				'preservekeys' => true
			]) ?: [];
		}

		return $triggers;
	}

	/** Hostids (of $hostids) in maintenance. */
	private static function inMaintenance(array $hostids): array {
		$out = [];
		foreach (array_chunk($hostids, self::ID_BATCH) as $chunk) {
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
		// the names of the ports: of the port table alone, no metric item is read
		$host = array_key_exists($hostid, $this->scope)
			? $this->repo->entries([$hostid => $this->scope[$hostid]], 'none')[$hostid]
			: null;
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
		$size = Paging::size($size, self::LIST_PAGE_SIZES, self::LIST_PAGE_SIZE);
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

		return ['rows' => $this->withTraffic($rows), 'total' => $total, 'page' => $page, 'size' => $size];
	}

	/** Rows of a host on the page [$start, $start + $size) of the list; $offset: position of the host's first row. */
	private static function onPage(array $host_rows, int $offset, int $start, int $size): array {
		$from = max(0, $start - $offset);

		return array_slice($host_rows, $from, max(0, $start + $size - $offset - $from));
	}

	/**
	 * Page of the port list with search / filters, in list order: every host is gone through, the traffic is read
	 * for the rows of the page only.
	 */
	private function filteredPage(array $f, int $page, int $size): array {
		$start = $page * $size;
		$rows = [];
		$total = 0;
		foreach ($this->matchingRows($f, false) as [$row]) {
			if ($total >= $start && $total < $start + $size) {
				$rows[] = $row;
			}
			$total++;
		}
		$last = Paging::last($total, $size);
		if ($page > $last) {	// the filter left fewer pages: show the last one
			return $this->filteredPage($f, $last, $size);
		}

		return ['rows' => $this->withTraffic($rows), 'total' => $total, 'page' => $page, 'size' => $size];
	}

	/**
	 * Page of the port list sorted by $sort ($dir 1 / -1), with search / filters: the sort values of every matching
	 * row (the traffic of every port only when sorted by it), then the rows of the page.
	 */
	private function sortedPage(array $f, string $sort, int $dir, int $page, int $size): array {
		$traffic = in_array($sort, self::TRAFFIC_SORT_KEYS, true);
		$matches = [];	// [sort value, seq, hostid, index among the host's matching rows]
		foreach ($this->matchingRows($f, $traffic) as [$row, $hostid, $k]) {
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
		// second pass over the hosts of the page only (the filters do not depend on the traffic: the row numbers k
		// come out the same), the traffic just for the rows of the page
		$rows = [];
		foreach ($this->matchingRows($f, false, array_keys($want)) as [$row, $hostid, $k]) {
			if (isset($want[$hostid][$k])) {
				$rows[$want[$hostid][$k]] = $row;
			}
		}
		ksort($rows);

		return ['rows' => $this->withTraffic(array_values($rows)), 'total' => $total, 'page' => $page, 'size' => $size];
	}

	/**
	 * Rows matching $f: [row, hostid, index among the host's matching rows], host by host in name order, loading the
	 * hosts in batches (LinkLensRepository::batches). $only: limit to these hosts.
	 */
	public function matchingRows(array $f, bool $traffic, ?array $only = null): \Generator {
		$hosts = $only === null ? $this->scope : array_intersect_key($this->scope, array_flip($only));
		$q = mb_strtolower(trim($f['q']));
		foreach (LinkLensRepository::batches($hosts, $this->stats(), $f['physical']) as $batch) {
			foreach ($this->rowsOf($batch, $f['physical'], $traffic) as $hostid => $rows) {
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
	 * port). key = "host|port|n" (n-th row of that port), the name of the row in the CSV comparison (which pairs the
	 * rows of a port by their neighbor). $traffic: with traffic and utilization (state and speed come from the port
	 * table either way).
	 */
	private function rowsOf(array $hosts, bool $physical, bool $traffic = true): array {
		return self::entryRows($this->resolvedEntries($hosts, $traffic), $physical);
	}

	/**
	 * Entries of some hosts of the scope (LinkLensRepository::entries) with their neighbors resolved; with or without
	 * traffic. The rows of their ports: entryRows().
	 */
	public function resolvedEntries(array $hosts, bool $traffic): array {
		$entries = $this->repo->entries($hosts, $traffic ? 'traffic' : 'none');
		$this->repo->resolveNeighbors($entries, LinkLensRepository::chassisIndex($this->stats()), $this->scope);

		return $entries;
	}

	/** Port list rows of resolved entries (resolvedEntries()): hostid => rows; $physical: of the physical ports only. */
	public static function entryRows(array $entries, bool $physical): array {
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
			'problem' => (bool) $p['problem'],
			// port details (template 7.0-11): null when the device does not report them
			'lag' => $p['lag'] ?? null, 'duplex' => $p['duplex'] ?? null, 'stp' => $p['stp'] ?? null,
			'poe' => $p['poe'] ?? null, 'rx_dbm' => $p['rx_dbm'] ?? null, 'tx_dbm' => $p['tx_dbm'] ?? null,
			'xcvr' => $p['xcvr'] ?? null	// template 7.0-12
		];
	}

	/** PoE of a port as text: the state, with the power when the device reports it ("delivering 6.3W"). */
	public static function fmtPoe($poe): string {
		if (!is_array($poe) || !is_string($poe['status'] ?? null)) {
			return '';
		}

		return $poe['status'].(($poe['watts'] ?? null) !== null ? ' '.self::fmtNumber($poe['watts']).'W' : '');
	}

	/** A number with at most one decimal, without a trailing ".0" ("-3.2", "6"). */
	public static function fmtNumber($v): string {
		if ($v === null || $v === '') {
			return '';
		}
		$s = number_format((float) $v, 1, '.', '');
		$s = $s === '-0.0' ? '0.0' : $s;

		return substr($s, -2) === '.0' ? substr($s, 0, -2) : $s;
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

	/** The traffic and utilization of the rows (rows built without them), read for these ports only. */
	private function withTraffic(array $rows): array {
		$want = [];
		foreach ($rows as $row) {
			$want[$row['hostid']][] = (int) $row['ifindex'];
		}
		$traffic = PortMetrics::traffic($want);
		foreach ($rows as &$row) {
			$t = $traffic[$row['hostid']][(int) $row['ifindex']] ?? null;
			if ($t !== null) {
				$utils = array_filter([$t['util_in'], $t['util_out']], static fn($v) => $v !== null);
				$row = ['in_bps' => $t['in_bps'], 'out_bps' => $t['out_bps'], 'util' => $utils ? max($utils) : null] + $row;
			}
		}
		unset($row);

		return $rows;
	}

	// ------------------------------------------------------------------ row formatting (search, sort)

	/** "10,20,30-40" (template) -> "10, 20, 30-40" (as shown and exported). */
	public static function vlanList($s): string {
		return $s === null || $s === '' ? '' : str_replace(',', ', ', (string) $s);
	}

	/** The status (ifAdminStatus / ifOperStatus) as text: "up", "down", ... */
	public static function status($v): string {
		return $v === null ? '' : (self::STATUS[$v] ?? (string) $v);
	}

	private static function searchText(array $r): string {
		$n = $r['nbr'] ?? [];

		return mb_strtolower(implode("\n", [$r['host'], $r['port'], $r['descr'], $r['alias'], $n['sysname'] ?? '',
			$n['port_id'] ?? '', $n['port_desc'] ?? '', $n['mgmt_ip'] ?? '', $n['chassis_id'] ?? '', $r['mac'],
			$r['pvid'] === null ? '' : (string) $r['pvid'], self::vlanList($r['tagged_vlans']), $r['lag'] ?? '',
			$r['duplex'] ?? '', $r['stp'] ?? '', self::fmtPoe($r['poe'] ?? null), $r['xcvr'] ?? ''
		]));
	}

	/** What the column "Status" shows of a port: up / down / admin-down / unknown. As portState() of linklens_util.js. */
	public static function portState(array $p): string {
		if (($p['admin'] ?? null) == 2) {
			return 'admin-down';
		}
		if (($p['oper'] ?? null) == 1) {
			return 'up';
		}

		return in_array((int) ($p['oper'] ?? 0), [2, 6, 7], true) ? 'down' : 'unknown';
	}

	/** The value of a row that the column $key sorts by. */
	public static function sortValue(array $r, string $key) {
		$n = $r['nbr'] ?? [];
		switch ($key) {
			case 'oper':
				return self::portState($r);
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
			case 'details':
				return self::detailText($r);
			default:
				return $r[$key] ?? '';
		}
	}

	/**
	 * What the column "Details" of the port list shows of a row, as text (sorting): the link aggregation, half
	 * duplex, a spanning tree state other than forwarding, a PoE fault, PoE that delivers (with the power when the
	 * device reports it: "PoE 6.3W"), the light received.
	 * As detailText() of linklens_util.js.
	 */
	private static function detailText(array $r): string {
		$poe = $r['poe']['status'] ?? '';

		return implode(' ', array_filter([
			(string) ($r['lag'] ?? ''),
			($r['duplex'] ?? '') === 'half' ? 'half' : '',
			in_array($r['stp'] ?? 'forwarding', ['forwarding', ''], true) ? '' : 'STP '.$r['stp'],
			$poe === 'fault' ? 'PoE fault' : '',
			$poe === 'delivering' ? 'PoE'.(($r['poe']['watts'] ?? null) !== null ? ' '.self::fmtNumber($r['poe']['watts']).'W' : '') : '',
			($r['rx_dbm'] ?? null) === null ? '' : 'Rx '.self::fmtNumber($r['rx_dbm'])
		], 'strlen'));
	}

	/**
	 * Empty values first, then numbers numerically, then everything else in natural order. By class first, so that
	 * the order is the same whatever values are compared ("1e3", "200", "5x" mixed): usort() and the merge of the
	 * sorted CSV (LinkLens Pro) need one order. As cmpValues() of linklens_list.js.
	 */
	public static function compareValues($a, $b): int {
		$class = static fn($v): int => $v === null || $v === '' ? 0 : (is_numeric($v) ? 1 : 2);
		$ca = $class($a);
		$cb = $class($b);
		if ($ca !== $cb) {
			return $ca <=> $cb;
		}
		if ($ca === 1) {
			return (float) $a <=> (float) $b;
		}

		return strnatcasecmp((string) $a, (string) $b);
	}
}
