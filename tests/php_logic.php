<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * The logic of the PHP module that needs no Zabbix, for tests/test_find.py: reads {"texts": [...], "addrs": {...},
 * "routes": {...}, "paths": [[src, dst], ...], "numbers": [...], "devices": [...], "mac_parts": [[mac, part], ...],
 * "neighbors": [...]} from the standard input and prints {"classify": [...], "paths": [...], "numbers": [...],
 * "devices": [...], "fields": [...], "mac_parts": [...], "candidates": [...]} (EndpointFinder::classify(), PathTrace::trace(),
 * LinkLensViews::fmtNumber(), PortDetails::device(), PortDetails::fields(), EndpointFinder::macHasPart(),
 * Discovery::isCandidate()).
 *
 *   php tests/php_logic.php < cases.json
 */

namespace Modules\LinkLens\Lib;

$lib = __DIR__.'/../module/LinkLens/lib/';
require $lib.'PathTrace.php';
require $lib.'EndpointFinder.php';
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
	'mac_parts' => array_map(static fn(array $p): bool => EndpointFinder::macHasPart($p[0], $p[1]), $in['mac_parts'] ?? [])
], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE), "\n";
