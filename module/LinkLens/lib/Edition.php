<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - edition of this build (free / Pro).
 *
 * Both editions are built from this source by tools/build_edition.py (the list of what is Pro: its PRO_ONLY). The
 * free edition differs in three ways:
 *  - The files of the Pro features are left out, with their actions and assets in manifest.json: the CSV export and
 *    comparison of the port list, Zabbix map generation, the cabling change history, the new devices, the unused port
 *    inventory, the location history of the search, the Excel workbook of the Map tab, the JSON / draw.io exports of
 *    the map (assets/js/linklens_pro.js, linklens_map_pro.js), the dashboard widget (module/LinkLensMapWidget),
 *    cli/linklens_pro.py and cli/linklens_newmac.py. A file of both editions must not use a class or define a function
 *    of these (the build checks it).
 *  - PRO is false: the page settings of LinkLensView (edition, the token of Zabbix map generation).
 *  - The page (edition "free" from LinkLensView, or without linklens_pro.js) shows the entry points of the Pro
 *    features marked "Pro", without requesting their actions: isPro() of assets/js/linklens.js and
 *    linklens_map_edit.js; the CLI prints the Pro notice when linklens_pro.py is not there (load_pro() of
 *    cli/linklens_cli.py).
 */

namespace Modules\LinkLens\Lib;

final class Edition {

	/** Pro edition. Set to false by the free edition build. */
	public const PRO = false;

	/** Product page of LinkLens Pro, linked from the notices of the free edition: English, and Japanese for a Japanese UI. */
	public const PRO_URL = 'https://kionas.co.jp/en/linklens/';
	public const PRO_URL_JA = 'https://kionas.co.jp/linklens/';

	/** The product page for a Zabbix locale such as "ja_JP". */
	public static function proUrl(string $locale): string {
		return strncmp($locale, 'ja', 2) === 0 ? self::PRO_URL_JA : self::PRO_URL;
	}

	public static function name(): string {
		return self::PRO ? 'pro' : 'free';
	}
}
