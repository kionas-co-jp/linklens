<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - server side i18n.
 * Uses the same catalogs as the browser (locale/<lang>.json, msgid = English text, "{name}" placeholders).
 * Language: Zabbix user language (Users > Profile), "System default" -> Administration > General > GUI.
 *
 * Only the catalog of the language in use is read: the menu entry of the module is translated on every page of the
 * Zabbix frontend (Module::init()), which must not read all the bundled languages for it.
 */

namespace Modules\LinkLens\Lib;

class I18n {

	private static ?string $lang = null;
	private static array $messages = [];
	/** forms for {n} = 1 ("1 device"; catalog "one", see tools/i18n_messages.py) */
	private static array $one = [];
	/** codes of the bundled catalogs (locale/<code>.json) */
	private static ?array $codes = null;
	/** catalogs read so far: code => catalog, null for a file that is not a catalog */
	private static array $loaded = [];

	public static function localeDir(): string {
		return realpath(__DIR__.'/..').'/locale';
	}

	/** Codes of the bundled catalogs ("ja", "pt_BR", ...): the names of the files, which are not read for it. */
	public static function codes(): array {
		if (self::$codes === null) {
			self::$codes = array_map(static fn(string $file): string => basename($file, '.json'),
				glob(self::localeDir().'/*.json') ?: []
			);
		}

		return self::$codes;
	}

	/**
	 * Catalog of a bundled language: ['lang' => 'ja', 'name' => '日本語', 'messages' => [msgid => text],
	 * 'one' => [msgid => text for {n} = 1]]; null when there is none.
	 */
	public static function catalog(string $code): ?array {
		if (!array_key_exists($code, self::$loaded)) {
			$data = in_array($code, self::codes(), true)
				? json_decode((string) @file_get_contents(self::localeDir().'/'.$code.'.json'), true)
				: null;
			self::$loaded[$code] = is_array($data) && is_array($data['messages'] ?? null)
				? ['lang' => $code, 'name' => (string) ($data['name'] ?? $code), 'messages' => $data['messages'],
					'one' => is_array($data['one'] ?? null) ? $data['one'] : []
				]
				: null;
		}

		return self::$loaded[$code];
	}

	/**
	 * The catalog of the user's language for the browser (LinkLensI18n.load() of linklens_i18n.js): [code => catalog],
	 * [] when it has none (the browser then shows the msgids, English).
	 */
	public static function browserCatalogs(): array {
		$catalog = self::catalog(self::lang());
		if ($catalog === null) {
			return [];
		}
		// JSON objects, also when empty
		$catalog['messages'] = (object) $catalog['messages'];
		$catalog['one'] = (object) $catalog['one'];

		return [$catalog['lang'] => $catalog];
	}

	/**
	 * The translations of some msgids in every bundled language: msgid => [text, ...] (each once, the msgid itself
	 * left out). For the headers of a CSV, which is read whatever language it was exported in.
	 */
	public static function translations(array $msgids): array {
		$out = array_fill_keys($msgids, []);
		foreach (self::codes() as $code) {
			$messages = self::catalog($code)['messages'] ?? [];
			foreach ($msgids as $msgid) {
				$text = $messages[$msgid] ?? null;
				if (is_string($text) && $text !== '' && $text !== $msgid) {
					$out[$msgid][$text] = true;
				}
			}
		}

		return array_map(static fn(array $texts): array => array_map('strval', array_keys($texts)), $out);
	}

	/** Zabbix locale of the current user, e.g. "ja_JP", "en_US"; "" if unknown. */
	public static function zabbixLocale(): string {
		$lang = '';
		try {
			if (class_exists('CWebUser') && is_array(\CWebUser::$data ?? null)) {
				$lang = (string) (\CWebUser::$data['lang'] ?? '');
			}
			if (($lang === '' || $lang === 'default') && class_exists('CSettingsHelper')) {
				$lang = (string) \CSettingsHelper::get(\CSettingsHelper::DEFAULT_LANG);
			}
		}
		catch (\Throwable $e) {
			$lang = '';
		}

		return $lang === 'default' ? '' : $lang;
	}

	/** Map a locale (ja_JP, pt_BR, zh_TW, nb_NO, ...) to a bundled catalog code, "en" as fallback. */
	public static function normalize(string $locale): string {
		$codes = self::codes();
		$lower = strtolower(str_replace('-', '_', $locale));
		foreach ($codes as $code) {
			if (strtolower($code) === $lower) {
				return $code;
			}
		}
		$base = explode('_', $lower)[0];
		if ($base === 'zh') {
			// Traditional (Taiwan, Hong Kong, Macao) -> zh_TW, everything else -> zh_CN
			$want = preg_match('/_(tw|hk|mo|hant)/', $lower) ? 'zh_TW' : 'zh_CN';

			return in_array($want, $codes, true) ? $want : 'en';
		}
		$base = ['no' => 'nb', 'nn' => 'nb', 'iw' => 'he'][$base] ?? $base;   // aliases
		foreach ($codes as $code) {
			if (explode('_', strtolower($code))[0] === $base) {
				return $code;
			}
		}

		return 'en';
	}

	public static function lang(): string {
		if (self::$lang === null) {
			self::setLang(self::normalize(self::zabbixLocale()));
		}

		return self::$lang;
	}

	public static function setLang(string $lang): void {
		$catalog = self::catalog($lang);
		self::$lang = $lang;
		self::$messages = $catalog['messages'] ?? [];
		self::$one = $catalog['one'] ?? [];
	}

	public static function t(string $msgid, array $params = []): string {
		self::lang();
		$one = array_key_exists('n', $params) && trim(strip_tags((string) $params['n'])) === '1';
		$text = ($one ? self::$one[$msgid] ?? null : null) ?? self::$messages[$msgid] ?? $msgid;

		return $params
			? preg_replace_callback('/\{([a-z_]+)\}/', static fn(array $m): string =>
				array_key_exists($m[1], $params) ? (string) $params[$m[1]] : $m[0], $text)
			: $text;
	}
}
