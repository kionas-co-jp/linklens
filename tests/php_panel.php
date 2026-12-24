<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * The front panel definitions in the PHP module, for tests/test_panel.py. Reads from the standard input
 *   {"clean": [definition as the JSON text a browser sends, ...],
 *    "store": {"dir": directory, "save": [[kind, key, definition as JSON text], ...]},
 *    "blocked": directory that cannot be made (below a file)}
 * and prints
 *   {"clean": [...]   what PanelDefinition::fromJson() makes of each (null: not a definition),
 *    "read": [...]    what PanelDefinition::clean() makes of each as a file would hold it (null: not a definition),
 *    "store": [...]   each definition saved in the directory (PanelStore::save()) and read again (panelOf()):
 *                     the definition read, false when it was not saved,
 *    "blocked": the message a save into the "blocked" directory gives}
 *
 *   php tests/php_panel.php < cases.json
 */

namespace Modules\LinkLens\Lib;

$lib = __DIR__.'/../module/LinkLens/lib/';
require $lib.'UserError.php';
require $lib.'PanelDefinition.php';
require $lib.'DataDir.php';
require $lib.'PanelStore.php';

// the messages of the module, untranslated
class I18n {
	public static function t(string $msgid): string {
		return $msgid;
	}
}

$in = json_decode(stream_get_contents(STDIN), true, 64, JSON_THROW_ON_ERROR);
$out = ['clean' => [], 'read' => [], 'store' => []];
foreach ($in['clean'] ?? [] as $json) {
	try {
		$out['clean'][] = PanelDefinition::fromJson($json);
	}
	catch (UserError $e) {
		$out['clean'][] = null;
	}
	$out['read'][] = PanelDefinition::clean(json_decode($json, true));
}
if (isset($in['store'])) {
	$store = new PanelStore($in['store']['dir']);
	foreach ($in['store']['save'] as [$kind, $key, $json]) {
		try {
			$store->save($kind, $key, PanelDefinition::fromJson($json), 'tester');
			$out['store'][] = $store->panelOf($kind, $key);
		}
		catch (UserError $e) {
			$out['store'][] = false;
		}
	}
}
if (isset($in['blocked'])) {
	try {
		(new PanelStore($in['blocked']))->save('host', '1', PanelDefinition::fromJson('{"rows":2}'), 'tester');
		$out['blocked'] = 'saved';
	}
	catch (UserError $e) {
		$out['blocked'] = $e->getMessage();
	}
}
echo json_encode($out, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE), "\n";
