<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * The logic of the PHP module that needs no Zabbix, for tests/test_find.py: reads {"texts": [...], "addrs": {...},
 * "routes": {...}, "paths": [[src, dst], ...], "numbers": [...], "devices": [...], "mac_parts": [[mac, part], ...],
 * "neighbors": [...], "hub_counts": [{"ports": [...], "hubs": {...}}, ...],
 * "nbr_matches": [[neighbor, kind, value, [address, ...]], ...]} from the standard input and prints
 * {"classify": [...], "paths": [...], "numbers": [...], "devices": [...], "fields": [...], "mac_parts": [...],
 * "hub_counts": [...], "nbr_matches": [...], "candidates": [...]} (EndpointFinder::classify(), PathTrace::trace(),
 * LinkLensViews::fmtNumber(), PortDetails::device(), PortDetails::fields(), EndpointFinder::macHasPart(),
 * PortDetails::hubCounts(), EndpointFinder::neighborMatches(), Discovery::isCandidate()).
 *
 *   php tests/php_logic.php < cases.json
 */

namespace Modules\LinkLens\Lib;

$lib = __DIR__.'/../module/LinkLens/lib/';
require $lib.'PathTrace.php';
require $lib.'EndpointFinder.php';
require $lib.'MacTables.php';
require $lib.'LinkLensViews.php';
require $lib.'Vlans.php';
require $lib.'PortDetails.php';
require $lib.'Discovery.php';

$in = json_decode(stream_get_contents(STDIN), true, 64, JSON_THROW_ON_ERROR);
$trace = new PathTrace($in['addrs'], $in['routes']);
echo json_encode((isset($in['neighbors'])
	? ['candidates' => array_map([Discovery::class, 'isCandidate'], $in['neighbors'])]
	: []) + [
	'classify' => array_map([EndpointFinder::class, 'classify'], $in['texts']),
	'paths' => array_map(static fn(array $p): array => $trace->trace($p[0], $p[1]), $in['paths']),
	'numbers' => array_map([LinkLensViews::class, 'fmtNumber'], $in['numbers']),
	'devices' => array_map([PortDetails::class, 'device'], $in['devices'] ?? []),
	'fields' => array_map(static fn(array $r): object => (object) PortDetails::fields($r), $in['fields'] ?? []),
	'mac_parts' => array_map(static fn(array $p): bool => EndpointFinder::macHasPart($p[0], $p[1]), $in['mac_parts'] ?? []),
	'hub_counts' => array_map(static fn(array $c): array => PortDetails::hubCounts($c['ports'], $c['hubs']),
		$in['hub_counts'] ?? []),
	'nbr_matches' => array_map(static fn(array $c): bool =>
		EndpointFinder::neighborMatches($c[0], $c[1], $c[2], array_fill_keys($c[3], true)), $in['nbr_matches'] ?? []
	)
], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE), "\n";
