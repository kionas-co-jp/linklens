<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * The logic of the PHP module that needs no Zabbix, for tests/test_find.py: reads {"texts": [...],
 * "numbers": [...], "devices": [...], "mac_parts": [[mac, part], ...],
 * "neighbors": [...], "hub_counts": [{"ports": [...], "hubs": {...}}, ...],
 * "nbr_matches": [[neighbor, kind, value, [address, ...]], ...], "mismatches": [[port, port], ...],
 * "poes": [portx, ...], "vendors": [mac, ...], "graphs": [[host, ...], ...]} from the standard input and prints
 * {"classify": [...], "numbers": [...], "devices": [...], "fields": [...], "mac_parts": [...],
 * "hub_counts": [...], "nbr_matches": [...], "candidates": [...], "mismatches": [...], "poes": [...],
 * "vendors": [...], "graphs": [[link, ...], ...]} (EndpointFinder::classify(), LinkLensViews::fmtNumber(),
 * PortDetails::device(), PortDetails::fields(), EndpointFinder::macHasPart(), PortDetails::hubCounts(), EndpointFinder::neighborMatches(),
 * Discovery::isCandidate(), LinkLensRepository::mismatch(), PortDetails::poe(), Oui::vendor(),
 * LinkLensRepository::cleanTable(), LinkLensRepository::mapScope(), Discovery::requested(),
 * LinkLensRepository::buildGraph()).
 * For tests/test_map_features.py: "layouts": [[op, ...], ...] -> "layouts": [[result, ...], ...], the shared layouts
 * of the map (LayoutStore, LayoutAccess), see layoutScenario().
 *
 *   php tests/php_logic.php < cases.json
 */

namespace Modules\LinkLens\Lib;

$lib = __DIR__.'/../module/LinkLens/lib/';
require $lib.'EndpointFinder.php';
require $lib.'MacTables.php';
require $lib.'LinkLensViews.php';
require $lib.'Vlans.php';
require $lib.'PortDetails.php';
require $lib.'Discovery.php';
require $lib.'LinkLensRepository.php';
require $lib.'DeviceNames.php';
require $lib.'Oui.php';
require $lib.'I18n.php';
require $lib.'UserError.php';
require $lib.'LayoutSanitizer.php';
require $lib.'LayoutAccess.php';
require $lib.'DataDir.php';
require $lib.'LayoutStore.php';

/**
 * A scenario of the shared layouts: the ops on an empty layout directory, per op its result. A PHP warning ends it.
 *   ["save", request, user, viewer | null]  LayoutStore::save(): its answer, or {"error": [code, message]}.
 *       request.layout and request.seen are values here (sent as JSON texts); request.base_updated "stored": the
 *       "updated" of the stored layout
 *   ["load", name, scope, viewer]           the layout as linklens.layout.get answers it to that user
 *   ["stored", name]                        the layout as it is stored (null: none)
 *   ["list", user]                          the list of layouts
 *   ["write", name, text]                   a layout file of that name with this content, written by hand
 *   ["files"]                               the names of the files in the directory
 * viewer: {"hosts": [hostid, ...], "neighbors": {scope: [node id, ...]}, "subnets": {scope: [subnet, ...]}}: the
 * hosts the user can read, and what they can see on the map of a scope ("<group ids>|<host ids>", ids joined by ",")
 */
function layoutScenario(array $ops): array {
	$dir = sys_get_temp_dir().'/linklens_layouts_'.bin2hex(random_bytes(8));
	mkdir($dir, 0700);
	$store = new LayoutStore($dir);
	set_error_handler(static function (int $no, string $text, string $file, int $line): bool {
		if (!(error_reporting() & $no)) {
			return false;	// silenced with "@"
		}
		throw new \ErrorException($text, 0, $no, $file, $line);
	});
	try {
		return array_map(static fn(array $op) => layoutOp($store, $dir, ...$op), $ops);
	}
	finally {
		restore_error_handler();
		foreach (array_diff(scandir($dir), ['.', '..']) as $name) {
			unlink($dir.'/'.$name);
		}
		rmdir($dir);
	}
}

function layoutOp(LayoutStore $store, string $dir, string $op, ...$args) {
	switch ($op) {
		case 'save':
			[$request, $user, $viewer] = $args;
			$request['layout'] = json_encode($request['layout'], JSON_THROW_ON_ERROR);
			if (($request['seen'] ?? null) !== null) {
				$request['seen'] = json_encode($request['seen'], JSON_THROW_ON_ERROR);
			}
			if (($request['base_updated'] ?? 0) === 'stored') {
				$request['base_updated'] = $store->get($request['name'])['updated'];
			}
			try {
				return $store->save($request, $user, $viewer === null ? null : layoutViewer($viewer));
			}
			catch (UserError $e) {
				return ['error' => [$e->getCode(), $e->getMessage()]];
			}

		case 'load':
			[$name, $scope, $viewer] = $args;

			return LayoutSanitizer::forJson(LayoutAccess::shownTo($store->get($name), $scope, layoutViewer($viewer)));

		case 'stored':
			$layout = $store->get($args[0]);

			return $layout === null ? null : LayoutSanitizer::forJson($layout);

		case 'list':
			return $store->list($args[0]);

		case 'write':
			return file_put_contents($dir.'/layout_'.substr(sha1($args[0]), 0, 20).'.php', $args[1]);

		case 'files':
			return array_values(array_diff(scandir($dir), ['.', '..']));
	}

	throw new \InvalidArgumentException($op);
}

/** What a user can see, as LayoutAccess::viewer() gives it for the current user. */
function layoutViewer(array $spec): array {
	$seen = static fn(string $kind, array $scope): array =>
		$spec[$kind][implode(',', $scope['groupids']).'|'.implode(',', $scope['hostids'])] ?? [];

	return [
		'readable' => static fn(array $hostids): array => array_values(array_intersect($hostids, $spec['hosts'])),
		// (devices from the MAC address tables only when asked for, as Access::visibleNeighbors())
		'neighbors' => static fn(array $scope, bool $mac): array => array_fill_keys(array_filter($seen('neighbors', $scope),
			static fn(string $id): bool => $mac || strncmp($id, 'm:', 2) !== 0
		), true),
		'subnets' => static fn(array $scope): array => array_fill_keys($seen('subnets', $scope), true)
	];
}

/** The links of the map between the hosts (LinkLensRepository::buildGraph(), private), neighbors resolved already. */
function graphLinks(array $hosts): array {
	$build = \Closure::bind(fn(array $out_hosts): array => $this->buildGraph($out_hosts), new LinkLensRepository(),
		LinkLensRepository::class
	);

	return array_values($build(array_column($hosts, null, 'hostid'))[1]);
}

$in = json_decode(stream_get_contents(STDIN), true, 64, JSON_THROW_ON_ERROR);
echo json_encode((isset($in['neighbors'])
	? ['candidates' => array_map([Discovery::class, 'isCandidate'], $in['neighbors'])]
	: []) + [
	'classify' => array_map([EndpointFinder::class, 'classify'], $in['texts']),
	'numbers' => array_map([LinkLensViews::class, 'fmtNumber'], $in['numbers']),
	'devices' => array_map([PortDetails::class, 'device'], $in['devices'] ?? []),
	'fields' => array_map(static fn(array $r): object => (object) PortDetails::fields($r), $in['fields'] ?? []),
	'mac_parts' => array_map(static fn(array $p): bool => EndpointFinder::macHasPart($p[0], $p[1]), $in['mac_parts'] ?? []),
	'hub_counts' => array_map(static fn(array $c): array => PortDetails::hubCounts($c['ports'], $c['hubs']),
		$in['hub_counts'] ?? []),
	'nbr_matches' => array_map(static fn(array $c): bool =>
		EndpointFinder::neighborMatches($c[0], $c[1], $c[2], array_fill_keys($c[3], true)), $in['nbr_matches'] ?? []
	),
	'mismatches' => array_map(static fn(array $c): object => (object) LinkLensRepository::mismatch($c[0], $c[1]),
		$in['mismatches'] ?? []
	),
	'poes' => array_map([PortDetails::class, 'poe'], $in['poes'] ?? []),
	'vendors' => array_map([Oui::class, 'vendor'], $in['vendors'] ?? []),
	'tables' => array_map([LinkLensRepository::class, 'cleanTable'], $in['tables'] ?? []),
	'map_scopes' => array_map(static fn(array $c): array =>
		array_map('strval', array_keys(LinkLensRepository::mapScope($c[0], $c[1], $c[2]))), $in['map_scopes'] ?? []
	),
	'requested' => array_map([Discovery::class, 'requested'], $in['requested'] ?? []),
	'graphs' => array_map(__NAMESPACE__.'\\graphLinks', $in['graphs'] ?? []),
	'nbr_hosts' => array_map(static fn(array $c): ?string => LinkLensRepository::hostOfNeighbor(...$c),
		$in['nbr_hosts'] ?? []
	),
	'name_hosts' => array_map(static fn(array $c): ?string => DeviceNames::hostOf($c[0], DeviceNames::index(
		array_column(array_map(static fn(array $h): array => array_combine(['hostid', 'host', 'name'], $h), $c[1]),
			null, 'hostid'
		)
	)), $in['name_hosts'] ?? []),
	'ip_keys' => array_map([LinkLensRepository::class, 'ipKey'], $in['ip_keys'] ?? []),
	'mac_hexes' => array_map([MacTables::class, 'macHex'], $in['mac_hexes'] ?? []),
	'lag_ports' => EndpointFinder::withMemberNeighbors($in['lag_ports'] ?? []),
	// no neighbor counted, a neighbor, none of the ports shown but other ports
	'has_nbrs' => array_map([EndpointFinder::class, 'hasNeighbors'], [
		['nbrs' => 0, 'rows' => 5, 'rows_all' => 5], ['nbrs' => 1, 'rows' => 5, 'rows_all' => 5],
		['nbrs' => 0, 'rows' => 5, 'rows_all' => 7]
	])
] + (isset($in['layouts'])
	? ['layouts' => array_map(__NAMESPACE__.'\\layoutScenario', $in['layouts'])]
	: []), JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE), "\n";
