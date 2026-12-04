<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - edition of this build (free / Pro).
 *
 * Pro features: Zabbix map generation, JSON export / import of map layouts and the comparison with a previously
 * exported CSV. The map itself (topology, map editor, shared layouts) is in both editions. The free edition is built
 * from the same source without the Pro files; the build sets PRO to false.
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

	/** @throws UserError in the free edition */
	public static function requirePro(): void {
		if (!self::PRO) {
			throw new UserError(I18n::t('This feature is available in LinkLens Pro.'));
		}
	}
}
