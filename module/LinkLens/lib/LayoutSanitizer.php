<?php declare(strict_types = 0);
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the fields a map layout may have.
 * Layouts are shared (saved by any user with "Create and edit maps", or imported from a file) and are rendered into
 * SVG markup in every viewer's browser, so a layout is rebuilt from a whitelist wherever it is read (a request, a
 * file of LayoutStore): only known fields with the expected types are kept (numbers, colors, enums, limited
 * strings, links without a scheme other than http / https), unknown keys are dropped.
 * The same rules: normalizeLayout() of assets/js/linklens_map_layout.js (the page); the CLI of LinkLens Pro reads
 * layouts by them too.
 */

namespace Modules\LinkLens\Lib;

class LayoutSanitizer {

	/** Background image of a layout: a data: URL of a PNG / JPEG / WebP / GIF image, at most this many characters. */
	public const IMAGE_MAX = 4194304;
	/** Its width and height in pixels, at most: a small file can hold a huge image, decoded in full by every viewer. */
	private const IMAGE_SIDE_MAX = 4096;
	/** The image types of a background image, as getimagesizefromstring() names them. */
	private const IMAGE_TYPES = [IMAGETYPE_PNG, IMAGETYPE_JPEG, IMAGETYPE_WEBP, IMAGETYPE_GIF];
	/** Bytes of an entry id: a link id holds the port names of its two ends (an LLDP port of up to 255 characters). */
	public const ID_MAX = 1024;
	/** Characters of a short text ('text': label, title, port name). */
	private const TEXT_MAX = 200;
	/** Characters of the text of a note ('long'). */
	private const LONG_TEXT_MAX = 5000;
	/** Characters of a layout name (validName()). */
	private const NAME_MAX = 100;
	/** Bytes of a link (URL). */
	private const URL_MAX = 2048;
	/** A coordinate is within -COORD_MAX to COORD_MAX. */
	private const COORD_MAX = 1000000;
	/** Size of a note, as a factor of its natural size: from, to; as NOTE_SCALE in assets/js/linklens_map_base.js. */
	private const NOTE_SCALE = [0.5, 4];
	private const TYPES = ['switch', 'router', 'firewall', 'server', 'wlan', 'pc', 'phone', 'cloud', 'other'];
	/** as newLayout() in assets/js/linklens_map_layout.js */
	private const SETTINGS = ['snap' => true, 'sketch' => false, 'flow' => true, 'ports' => true, 'traffic' => true,
		'util' => false, 'arrange' => 'tb', 'l3_arrange' => 'tb', 'mac' => false, 'elbow' => false];
	/** automatic arrangement styles (arrange: the physical view, l3_arrange: the L3 view): layered top-down /
	 * left-right, radial around the core, grid */
	private const ARRANGES = ['tb', 'lr', 'radial', 'grid'];

	// field => type, same whitelist as normalizeLayout() in assets/js/linklens_map_layout.js
	private const SPEC = [
		// url: link opened from the map; goto: saved layout opened from the map (drill-down)
		'node' => ['x' => 'num', 'y' => 'num', 'label' => 'text', 'color' => 'color', 'icon' => 'type',
			'hidden' => 'bool', 'url' => 'url', 'goto' => 'name'
		],
		'link' => ['hidden' => 'bool', 'bend' => 'num', 'shape' => 'shape', 'color' => 'color', 'style' => 'style',
			'width' => 'width', 'label' => 'text'
		],
		'custom_node' => ['id' => 'text', 'type' => 'type', 'label' => 'text', 'sub' => 'text', 'color' => 'color',
			'x' => 'num', 'y' => 'num', 'hostid' => 'digits', 'hidden' => 'bool', 'url' => 'url', 'goto' => 'name'
		],
		'custom_link' => ['id' => 'text', 'a' => 'text', 'b' => 'text', 'label' => 'text', 'color' => 'color',
			'style' => 'style', 'width' => 'width', 'bend' => 'num', 'shape' => 'shape', 'pa' => 'text', 'pb' => 'text',
			'bind' => 'bind', 'hidden' => 'bool'
		],
		'area' => ['id' => 'text', 'x' => 'num', 'y' => 'num', 'w' => 'size', 'h' => 'size', 'title' => 'text',
			'color' => 'color', 'members' => 'ids', 'url' => 'url', 'goto' => 'name'
		],
		'note' => ['id' => 'text', 'x' => 'num', 'y' => 'num', 'text' => 'long', 'color' => 'color', 'rot' => 'num',
			'scale' => 'scale'],
		// L3 view: position of a device / subnet ("net:<cidr>"), bend and shape of a line ("l3:...")
		'l3_node' => ['x' => 'num', 'y' => 'num'],
		'l3_link' => ['bend' => 'num', 'shape' => 'shape'],
		// background image under the map (world coordinates, opacity 0.1 to 1)
		'background' => ['src' => 'image', 'x' => 'num', 'y' => 'num', 'w' => 'size', 'h' => 'size',
			'opacity' => 'opacity'
		]
	];
	/** Entries by id: overrides of the physical view, positions / bends of the L3 view. */
	public const MAPS = ['nodes' => 'node', 'links' => 'link', 'l3_nodes' => 'l3_node', 'l3_links' => 'l3_link'];
	public const LISTS = [
		'custom_nodes' => ['custom_node', ['x', 'y'], 'c:'],
		'custom_links' => ['custom_link', ['a', 'b'], 'l:'],
		'areas' => ['area', ['x', 'y', 'w', 'h'], 'a:'],
		'notes' => ['note', ['x', 'y'], 'm:']
	];

	/**
	 * Entries a layout holds at most when it is read (sanitizeMap(), sanitizeList(), cleanIds() keep the first ones).
	 */
	public const MAP_ENTRIES_MAX = 5000;
	public const LIST_ENTRIES_MAX = 2000;
	public const AREA_MEMBERS_MAX = 5000;

	/**
	 * Whether a layout (as sent, or sanitized) has more entries than sanitize() keeps: in one of its maps or lists, or
	 * members in one of its areas. Such a layout is not saved: it would lose the entries above the limit.
	 */
	public static function exceedsLimits(array $src): bool {
		$count = static fn($entries): int => is_array($entries) ? count($entries) : 0;
		foreach (array_keys(self::MAPS) as $key) {
			if ($count($src[$key] ?? null) > self::MAP_ENTRIES_MAX) {
				return true;
			}
		}
		foreach (array_keys(self::LISTS) as $key) {
			if ($count($src[$key] ?? null) > self::LIST_ENTRIES_MAX) {
				return true;
			}
		}
		foreach (is_array($src['areas'] ?? null) ? $src['areas'] : [] as $area) {
			if (is_array($area) && $count($area['members'] ?? null) > self::AREA_MEMBERS_MAX) {
				return true;
			}
		}

		return false;
	}

	/**
	 * A layout name: 1 to NAME_MAX characters of valid UTF-8 without control characters. Not UTF-8 (a request can send
	 * any bytes) could not be written to the layout file as JSON.
	 */
	public static function validName(string $name): bool {
		return $name !== '' && mb_check_encoding($name, 'UTF-8') && mb_strlen($name, 'UTF-8') <= self::NAME_MAX
			&& !preg_match('/[\x00-\x1f\x7f]/', $name);
	}

	// ------------------------------------------------------------------ a layout

	/**
	 * Rebuild a layout from the whitelist: layouts are rendered into SVG markup in every viewer's browser,
	 * so only known fields with the expected types are kept (numbers, #rgb colors, enums, limited strings).
	 */
	public static function sanitize(array $src): array {
		$out = ['v' => 1, 'settings' => self::sanitizeSettings($src['settings'] ?? null)];
		foreach (self::MAPS as $key => $spec) {
			$out[$key] = self::sanitizeMap($src[$key] ?? null, self::SPEC[$spec]);
		}
		foreach (self::LISTS as $key => [$spec, $required, $prefix]) {
			$out[$key] = self::sanitizeList($src[$key] ?? null, self::SPEC[$spec], $required, $prefix);
		}
		$background = self::pick($src['background'] ?? null, self::SPEC['background']);
		if (count($background) === count(self::SPEC['background'])
				|| (count($background) === count(self::SPEC['background']) - 1 && !array_key_exists('opacity', $background))) {
			$out['background'] = $background;
		}
		$out['scope'] = [
			'groupids' => self::sanitizeIds($src['scope']['groupids'] ?? null),
			'hostids' => self::sanitizeIds($src['scope']['hostids'] ?? null)
		];

		return $out;
	}

	/** Settings of the editor: the known ones of the expected types, defaults for the others. */
	private static function sanitizeSettings($src): array {
		$settings = self::SETTINGS;
		if (!is_array($src)) {
			return $settings;
		}
		foreach ($settings as $key => $default) {
			$value = $src[$key] ?? null;
			if (is_bool($default) ? is_bool($value) : in_array($value, self::ARRANGES, true)) {
				$settings[$key] = $value;
			}
		}
		// layouts saved before the L3 view had a style of its own: the one of the physical view, as then
		if (!in_array($src['l3_arrange'] ?? null, self::ARRANGES, true)) {
			$settings['l3_arrange'] = $settings['arrange'];
		}

		return $settings;
	}

	/** Entries by id (node / link overrides): at most MAP_ENTRIES_MAX, ids of at most ID_MAX bytes. */
	private static function sanitizeMap($src, array $spec): array {
		$map = [];
		foreach (array_slice(is_array($src) ? $src : [], 0, self::MAP_ENTRIES_MAX, true) as $id => $item) {
			$id = (string) $id;
			if ($id !== '' && strlen($id) <= self::ID_MAX) {
				$entry = self::pick($item, $spec);
				// a position is both x and y: one alone is no position (the entry is placed automatically)
				if (array_key_exists('x', $entry) !== array_key_exists('y', $entry)) {
					unset($entry['x'], $entry['y']);
				}
				$map[$id] = $entry;
			}
		}

		return $map;
	}

	/** List of entries (devices, lines, areas, notes): at most LIST_ENTRIES_MAX with the $required fields, ids added. */
	private static function sanitizeList($src, array $spec, array $required, string $prefix): array {
		$list = [];
		$seen = [];
		foreach (array_slice(is_array($src) ? array_values($src) : [], 0, self::LIST_ENTRIES_MAX) as $item) {
			$item = self::pick($item, $spec);
			if (count(array_intersect_key(array_flip($required), $item)) === count($required)) {
				// an id of another kind (a device of the map: "h:...") or of an entry before gets a new one
				$id = (string) ($item['id'] ?? '');
				if (strncmp($id, $prefix, strlen($prefix)) !== 0 || array_key_exists($id, $seen)) {
					$item['id'] = $prefix.bin2hex(random_bytes(4));
				}
				$seen[(string) $item['id']] = true;
				$list[] = $item;
			}
		}

		return $list;
	}

	/** Group / host ids of the scope: at most 1,000. */
	private static function sanitizeIds($src): array {
		$ids = [];
		foreach (array_slice(is_array($src) ? $src : [], 0, 1000) as $id) {
			if ((is_string($id) || is_int($id)) && preg_match('/^\d{1,20}$/D', (string) $id)) {
				$ids[] = (string) $id;
			}
		}

		return $ids;
	}

	private static function pick($src, array $spec): array {
		if (!is_array($src)) {
			return [];
		}
		$out = [];
		foreach (array_intersect_key($spec, $src) as $key => $type) {
			$value = self::cleanValue($type, $src[$key]);
			if ($value !== null) {
				$out[$key] = $value;
			}
		}

		return $out;
	}

	private static function cleanValue(string $type, $v) {
		switch ($type) {
			case 'num':
			case 'size':
			case 'width':
			case 'scale':
			case 'opacity':
				return self::cleanNumber($type, $v);

			case 'url':
				return is_string($v) ? self::cleanUrl($v) : null;

			case 'name':	// a layout name (drill-down)
				return is_string($v) && self::validName($v) ? $v : null;

			case 'image':
				return is_string($v) && strlen($v) <= self::IMAGE_MAX
					&& preg_match('#^data:image/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$#D', $v)
					&& self::imageFits($v) ? $v : null;

			case 'bool':
				return is_bool($v) ? $v : null;

			case 'color':
				// #rgb, #rgba, #rrggbb or #rrggbbaa: what a browser takes as a color
				return is_string($v) && ($v === ''
					|| preg_match('/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/D', $v)) ? $v : null;

			case 'text':
				return is_string($v) || is_int($v) || is_float($v) ? mb_substr((string) $v, 0, self::TEXT_MAX) : null;

			case 'long':
				return is_string($v) ? mb_substr($v, 0, self::LONG_TEXT_MAX) : null;

			case 'digits':
				return (is_string($v) || is_int($v)) && preg_match('/^\d{1,20}$/D', (string) $v) ? (string) $v : null;

			case 'type':
				return is_string($v) && in_array($v, self::TYPES, true) ? $v : null;

			case 'style':
				return in_array($v, ['solid', 'dashed', 'dotted'], true) ? $v : null;

			case 'shape':	// a line: curved (or straight) / right angles
				return in_array($v, ['curve', 'elbow'], true) ? $v : null;

			case 'ids':	// list of distinct ids (devices / notes moving with an area)
				return is_array($v) ? self::cleanIds($v) : null;

			case 'bind':
				if (!is_array($v)) {
					return null;
				}
				$hostid = self::cleanValue('digits', $v['hostid'] ?? null);
				$ifindex = self::cleanValue('digits', $v['ifindex'] ?? null);

				return $hostid !== null && $ifindex !== null ? ['hostid' => $hostid, 'ifindex' => $ifindex] : null;
		}

		return null;
	}

	/**
	 * The data of a data: URL (base64) is an image of one of IMAGE_TYPES, at most IMAGE_SIDE_MAX pixels wide and high.
	 * Not necessarily of the type the URL says: a browser shows a JPEG file named ".png" all the same, and layouts
	 * saved with one keep their background.
	 */
	private static function imageFits(string $url): bool {
		$data = base64_decode(substr($url, strpos($url, ',') + 1), true);
		// (a text that is no image: false, with a notice that says nothing more)
		$size = $data === false ? false : @getimagesizefromstring($data);
		if ($size === false || !in_array($size[2], self::IMAGE_TYPES, true)) {
			return false;
		}

		return $size[0] >= 1 && $size[0] <= self::IMAGE_SIDE_MAX && $size[1] >= 1 && $size[1] <= self::IMAGE_SIDE_MAX;
	}

	/**
	 * Link of a device or area: http(s) URL, or a relative one (Zabbix page); no other scheme (javascript: ...), at most
	 * URL_MAX bytes, no spaces or markup characters. null when not valid.
	 */
	public static function cleanUrl(string $v): ?string {
		// the spaces around it: those of trim() of the browser, written out (with /u, \s has more: U+0085); a text that
		// is not UTF-8 is no link
		$v = preg_replace('/^[\t\n\x0b\x0c\r \p{Z}\x{FEFF}]+|[\t\n\x0b\x0c\r \p{Z}\x{FEFF}]+$/Du', '', $v) ?? '';

		// no backslash: browsers read "/\host" and "\\host" as "//host", a link to another site; spaces: those of
		// Unicode too, as \s of the browser
		return $v !== '' && strlen($v) <= self::URL_MAX && preg_match('/[\x00-\x20\x7f<>"\\\\\p{Z}\x{FEFF}]/u', $v) === 0
			&& (preg_match('#^https?://[^/]#i', $v) || !preg_match('#^(?:[a-z][a-z0-9+.\-]*:|//)#i', $v)) ? $v : null;
	}

	/**
	 * A coordinate ('num'), size ('size': at least 20), line width ('width': 0 to 20) or size of a note ('scale':
	 * NOTE_SCALE); null when not a number.
	 */
	private static function cleanNumber(string $type, $v) {
		if ((!is_int($v) && !is_float($v) && !(is_string($v) && is_numeric($v))) || !is_finite((float) $v)) {
			return null;
		}
		$n = max(-self::COORD_MAX, min(self::COORD_MAX, (float) $v));
		if ($type === 'size') {
			$n = max(20, $n);
		}
		elseif ($type === 'width') {
			$n = max(0, min(20, $n));
		}
		elseif ($type === 'scale') {
			$n = max(self::NOTE_SCALE[0], min(self::NOTE_SCALE[1], $n));
		}
		elseif ($type === 'opacity') {
			$n = max(0.1, min(1, $n));
		}

		return floor($n) == $n ? (int) $n : $n;
	}

	/** Distinct ids (strings of at most ID_MAX bytes), at most AREA_MEMBERS_MAX. */
	private static function cleanIds(array $v): array {
		$ids = [];
		foreach (array_slice(array_values($v), 0, self::AREA_MEMBERS_MAX) as $id) {
			if (is_string($id) && $id !== '' && strlen($id) <= self::ID_MAX) {
				$ids[$id] = true;
			}
		}

		return array_map('strval', array_keys($ids));
	}

	/** nodes / links / l3_nodes / l3_links (and their entries) as JSON objects, also when empty. */
	public static function forJson(array $layout): array {
		foreach (array_keys(self::MAPS) as $key) {
			if (array_key_exists($key, $layout)) {
				$layout[$key] = (object) array_map(static fn($v) => (object) $v, (array) $layout[$key]);
			}
		}

		return $layout;
	}
}
