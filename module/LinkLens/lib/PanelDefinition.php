<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - a front panel definition as it is stored: how the ports of a device are arranged on its front
 * panel (its fields: assets/js/linklens_panel.js).
 *
 * A definition is never used as it comes. What a browser sends (the editor: assets/js/linklens_panel_edit.js) and
 * what a file holds (PanelStore) is rebuilt from the known fields in their types (clean()), as the layouts of the map
 * are (LayoutSanitizer::sanitize()): every reader of a definition then reads the same one.
 */

namespace Modules\LinkLens\Lib;

class PanelDefinition {

	/** A definition as the JSON text a browser sends, at most. */
	public const MAX_JSON_BYTES = 131072;
	/**
	 * Groups and hidden ports of a definition, at most: the editor makes a group for each group of ports of the
	 * device (a chassis of 2,304 ports with a group for every four ports has 576).
	 */
	public const MAX_BLOCKS = 2000;
	public const MAX_HIDDEN = 5000;

	// characters of the name prefix of a group and of a port name (as long as a port name of the port table can be),
	// and of a label, at most
	private const MATCH_MAX = 255;
	private const NAME_MAX = 255;
	private const LABEL_MAX = 40;
	private const NUMBER_MAX = 999999999;	// a port number compared (9 digits: nameParts() of linklens_panel.js)
	private const SPLIT_MAX = 999;
	private const CONTROL_CHARS = '/[\x00-\x1f\x7f]/';

	/**
	 * The definition of the text a browser sends: a JSON object.
	 *
	 * @throws UserError  when it is too large or not a definition
	 */
	public static function fromJson(string $json): array {
		// an object: a JSON list is an array here too
		$def = strlen($json) <= self::MAX_JSON_BYTES && preg_match('/^\s*\{/', $json) ? json_decode($json, true) : null;
		$def = self::clean($def);
		if ($def === null) {
			throw new UserError(I18n::t('Invalid input.'));
		}

		return $def;
	}

	/**
	 * A definition with the known fields in their types only: fields that are not known, or not valid, are left out.
	 *
	 * @param mixed $def  a decoded JSON object
	 *
	 * @return array|null  null when it is not a definition: not an object, or its groups or hidden ports are not lists
	 *                     of the expected entries (a group without a name prefix, a port name that is not text)
	 */
	public static function clean($def): ?array {
		if (!is_array($def) || ($def !== [] && self::isList($def))) {
			return null;
		}
		$blocks = $def['blocks'] ?? [];
		$hidden = $def['hidden'] ?? [];
		if (!self::isList($blocks) || count($blocks) > self::MAX_BLOCKS || !self::isList($hidden)
				|| count($hidden) > self::MAX_HIDDEN) {
			return null;
		}
		$out = ['rows' => self::rowsOf($def) ?? 2, 'order' => self::orderOf($def) ?? 'alt',
			'units' => ($def['units'] ?? false) === true, 'blocks' => [], 'hidden' => []
		];
		foreach ($blocks as $block) {
			if (!is_array($block) || !self::isName($block['match'] ?? null, self::MATCH_MAX)) {
				return null;
			}
			$out['blocks'][] = self::cleanBlock($block);
		}
		foreach ($hidden as $name) {
			if (!self::isName($name, self::NAME_MAX) || $name === '') {
				return null;
			}
			$out['hidden'][$name] = $name;	// each name once
		}
		$out['hidden'] = array_values($out['hidden']);

		return $out;
	}

	/** A group of a definition: its name prefix, then the fields it has. */
	private static function cleanBlock(array $block): array {
		$out = ['match' => $block['match']];
		foreach (['from', 'to'] as $end) {
			if (self::isIntIn($block[$end] ?? null, 0, self::NUMBER_MAX)) {
				$out[$end] = $block[$end];
			}
		}
		$label = self::labelOf($block['label'] ?? null);
		if ($label !== '') {
			$out['label'] = $label;
		}
		// the rows of the group, where they are not those of the definition
		foreach (['rows' => self::rowsOf($block), 'order' => self::orderOf($block)] as $field => $value) {
			if ($value !== null) {
				$out[$field] = $value;
			}
		}
		if (self::isIntIn($block['split'] ?? null, 1, self::SPLIT_MAX)) {
			$out['split'] = $block['split'];
		}
		if (($block['below'] ?? false) === true) {
			$out['below'] = true;
		}
		if (($block['break'] ?? false) === true) {
			$out['break'] = true;
		}

		return $out;
	}

	/** "rows" of a definition or of a group: 1 or 2, null when it is neither. */
	private static function rowsOf(array $from): ?int {
		return in_array($from['rows'] ?? null, [1, 2], true) ? $from['rows'] : null;
	}

	/** "order" of a definition or of a group: 'alt' or 'half', null when it is neither. */
	private static function orderOf(array $from): ?string {
		return in_array($from['order'] ?? null, ['alt', 'half'], true) ? $from['order'] : null;
	}

	/** The label of a group: without control characters and the spaces around it, cut to LABEL_MAX; '' without one. */
	private static function labelOf($v): string {
		if (!is_string($v) || !mb_check_encoding($v, 'UTF-8')) {
			return '';
		}

		return mb_substr(trim(preg_replace(self::CONTROL_CHARS, '', $v), ' '), 0, self::LABEL_MAX, 'UTF-8');
	}

	/** A port name or a name prefix: text of valid UTF-8 without control characters, $max characters at most. */
	private static function isName($v, int $max): bool {
		return is_string($v) && mb_check_encoding($v, 'UTF-8') && mb_strlen($v, 'UTF-8') <= $max
			&& !preg_match(self::CONTROL_CHARS, $v);
	}

	private static function isIntIn($v, int $min, int $max): bool {
		return is_int($v) && $v >= $min && $v <= $max;
	}

	private static function isList($v): bool {
		return is_array($v) && ($v === [] || array_keys($v) === range(0, count($v) - 1));
	}
}
