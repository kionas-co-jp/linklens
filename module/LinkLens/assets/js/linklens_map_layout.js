// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: the layout and its sanitizing (window.LinkLensMapLayout)
 * A layout is what the editor saves of a map: positions, names, icons and colors of the devices, the lines drawn by
 * hand, areas, notes, the background image and the display settings. Layouts are shared (saved by any user with
 * "Create and edit maps", or imported from a file) and are rendered into SVG markup, so every field is rebuilt from
 * a whitelist and coerced to its type: numbers, #rgb colors, known enums and length-limited strings. Unknown keys
 * are dropped. Mirrors LayoutSanitizer::sanitize() (PHP).
 */
window.LinkLensMapLayout = (function () {
	'use strict';

	const {AREA_COLOR, ARRANGE_KEYS, NOTE_SCALE, TYPES, uid} = window.LinkLensMapBase;

	function newLayout() {
		return {
			v: 1,
			// mac: devices without LLDP / CDP from the MAC address tables (inferred)
			// elbow: lines with right angles (horizontal and vertical segments) unless a line has a shape of its own
			settings: {snap: true, sketch: false, flow: true, ports: true, traffic: true, util: false, arrange: 'tb',
				l3_arrange: 'tb', mac: false, elbow: false},
			nodes: {}, links: {}, custom_nodes: [], custom_links: [], areas: [], notes: [],
			// L3 view: positions of its devices / subnets and bends of its lines (ids of the data "l3"); the names, icons
			// and colors are those of "nodes"
			l3_nodes: {}, l3_links: {}
		};
	}

	// #rgb, #rgba, #rrggbb or #rrggbbaa (what a browser takes as a color), as LayoutSanitizer
	const COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
	// a number written as text: decimal only, as PHP's is_numeric() (no 0x10, Infinity, ...)
	const NUM_RE = /^[ \t\n\r\v\f]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[ \t\n\r\v\f]*$/;
	const DIGITS_RE = /^\d{1,20}$/;
	// Limits of a layout, each the same as the one of this name in LayoutSanitizer (PHP)
	const ID_MAX = 1024;            // bytes of an entry id (UTF-8); same as LayoutSanitizer::ID_MAX
	const TEXT_MAX = 200;           // characters of a name, a label, a port name; same as LayoutSanitizer::TEXT_MAX
	const LONG_TEXT_MAX = 5000;     // characters of the text of a note; same as LayoutSanitizer::LONG_TEXT_MAX
	const URL_MAX = 2048;           // bytes of a link (UTF-8); same as LayoutSanitizer::URL_MAX
	const NAME_MAX = 100;           // characters of a layout name; same as LayoutSanitizer::NAME_MAX
	const COORD_MAX = 1e6;          // a number (position, size, bend) is within +-COORD_MAX; same as LayoutSanitizer::COORD_MAX
	// entries read of nodes / links / l3_nodes / l3_links, of custom_nodes / custom_links / areas / notes, members of
	// an area; same as LayoutSanitizer::MAP_ENTRIES_MAX, ::LIST_ENTRIES_MAX, ::AREA_MEMBERS_MAX
	const MAP_ENTRIES_MAX = 5000, LIST_ENTRIES_MAX = 2000, AREA_MEMBERS_MAX = 5000;
	const idOk = (s) => s !== '' && s.length <= ID_MAX && new TextEncoder().encode(s).length <= ID_MAX;
	const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
	const IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
	const IMAGE_MAX = 4194304;  // characters of a background image (data: URL), as LayoutSanitizer::IMAGE_MAX

	/**
	 * Link of a device or area: http(s) URL, or a relative one (a Zabbix page); no other scheme (javascript: ...), at
	 * most URL_MAX bytes, no spaces or markup characters. null when not valid. As LayoutSanitizer::cleanUrl().
	 */
	function cleanUrl(v) {
		v = String(v == null ? '' : v).trim();
		// no backslash: browsers read "/\host" and "\\host" as "//host", a link to another site
		return v !== '' && new TextEncoder().encode(v).length <= URL_MAX && !/[\s<>"\\\x00-\x1f\x7f]/.test(v)
			&& (/^https?:\/\/[^/]/i.test(v) || !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(v)) ? v : null;
	}
	const validName = (v) => typeof v === 'string' && v !== '' && [...v].length <= NAME_MAX && !/[\x00-\x1f\x7f]/.test(v);
	// the first n characters of a text (code points, as mb_substr() of LayoutSanitizer), without half a surrogate pair:
	// JSON with one is refused by the server, and the layout could not be saved
	const LONE_SURROGATE_RE = /^[\ud800-\udfff]$/;
	const firstChars = (s, n) => [...s.slice(0, 2 * n)].filter((ch) => !LONE_SURROGATE_RE.test(ch)).slice(0, n).join('');
	const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
	const clean = {
		num: (v) => {
			const n = typeof v === 'number' ? v : (typeof v === 'string' && NUM_RE.test(v) ? Number(v) : NaN);
			return Number.isFinite(n) ? Math.max(-COORD_MAX, Math.min(COORD_MAX, n)) : null;
		},
		bool: (v) => (typeof v === 'boolean' ? v : null),
		color: (v) => (typeof v === 'string' && (v === '' || COLOR_RE.test(v)) ? v : null),
		text: (v) => (typeof v === 'string' || typeof v === 'number' ? firstChars(String(v), TEXT_MAX) : null),
		long: (v) => (typeof v === 'string' ? firstChars(v, LONG_TEXT_MAX) : null),
		digits: (v) => (v != null && DIGITS_RE.test(String(v)) ? String(v) : null),
		type: (v) => (typeof v === 'string' && has(TYPES, v) ? v : null),
		style: (v) => (v === 'solid' || v === 'dashed' || v === 'dotted' ? v : null),
		// shape of a line: curve (straight, or bent by "bend") or elbow (right angles; "bend" moves its middle segment)
		shape: (v) => (v === 'curve' || v === 'elbow' ? v : null),
		url: (v) => (typeof v === 'string' ? cleanUrl(v) : null),
		name: (v) => (validName(v) ? v : null),  // a layout name (drill-down)
		image: (v) => (typeof v === 'string' && v.length <= IMAGE_MAX && IMAGE_RE.test(v) ? v : null),
		opacity: (v) => { const n = clean.num(v); return n == null ? null : Math.max(0.1, Math.min(1, n)); },
		// size of a note: factor of its natural size (text included)
		scale: (v) => { const n = clean.num(v); return n == null ? null : Math.max(NOTE_SCALE[0], Math.min(NOTE_SCALE[1], n)); },
		// ids of the devices / notes that move with an area
		ids: (v) => (Array.isArray(v) ? [...new Set(v.slice(0, AREA_MEMBERS_MAX).filter((x) => typeof x === 'string' && x !== '' && idOk(x)))] : null),
		bind: (v) => (isObj(v) && DIGITS_RE.test(String(v.hostid)) && DIGITS_RE.test(String(v.ifindex))
			? {hostid: String(v.hostid), ifindex: String(v.ifindex)} : null)
	};
	const SPEC = {
		// url: link opened from the map; goto: saved layout opened from the map (drill-down)
		node: {x: clean.num, y: clean.num, label: clean.text, color: clean.color, icon: clean.type, hidden: clean.bool,
			url: clean.url, goto: clean.name},
		link: {hidden: clean.bool, bend: clean.num, shape: clean.shape, color: clean.color, style: clean.style,
			width: clean.num, label: clean.text},
		custom_node: {id: clean.text, type: clean.type, label: clean.text, sub: clean.text, color: clean.color,
			x: clean.num, y: clean.num, hostid: clean.digits, hidden: clean.bool, url: clean.url, goto: clean.name},
		custom_link: {id: clean.text, a: clean.text, b: clean.text, label: clean.text, color: clean.color,
			style: clean.style, width: clean.num, bend: clean.num, shape: clean.shape, pa: clean.text, pb: clean.text,
			bind: clean.bind, hidden: clean.bool},
		area: {id: clean.text, x: clean.num, y: clean.num, w: clean.num, h: clean.num, title: clean.text,
			color: clean.color, members: clean.ids, url: clean.url, goto: clean.name},
		note: {id: clean.text, x: clean.num, y: clean.num, text: clean.long, color: clean.color, rot: clean.num,
			scale: clean.scale},
		// L3 view: position of a device / subnet, bend and shape of a line
		l3_node: {x: clean.num, y: clean.num},
		l3_link: {bend: clean.num, shape: clean.shape},
		// background image under the map (world coordinates)
		background: {src: clean.image, x: clean.num, y: clean.num, w: clean.num, h: clean.num, opacity: clean.opacity}
	};

	function pick(src, spec) {
		const out = {};
		if (!isObj(src)) return out;
		for (const k in spec) {
			if (!has(src, k)) continue;
			const v = spec[k](src[k]);
			if (v !== null) out[k] = v;
		}
		return out;
	}

	// ids are keys of objects in the viewer: not the name of a property every object has ("__proto__", "constructor",
	// "toString", ...), which a lookup of a missing id would find
	const protoKey = (k) => k in Object.prototype;

	function pickMap(src, spec) {
		const out = {};
		if (!isObj(src)) return out;
		Object.keys(src).slice(0, MAP_ENTRIES_MAX).forEach((k) => {
			if (protoKey(k) || !idOk(k)) return;
			out[k] = pick(src[k], spec);
			// a position is both x and y: one alone is no position (the entry is placed automatically)
			if (has(out[k], 'x') !== has(out[k], 'y')) { delete out[k].x; delete out[k].y; }
		});
		return out;
	}

	// (an entry whose id is such a name gets a new one, as an entry without id; so does an id of another kind, which
	// could be the one of a device of the map, "h:...", and an id of an entry before)
	function pickList(src, spec, need, prefix) {
		const seen = new Set();
		return (Array.isArray(src) ? src.slice(0, LIST_ENTRIES_MAX) : []).map((o) => pick(o, spec))
			.filter((o) => need.every((k) => has(o, k)))
			.map((o) => {
				if (!has(o, 'id') || protoKey(o.id) || !o.id.startsWith(prefix) || seen.has(o.id)) o.id = uid(prefix);
				seen.add(o.id);
				return o;
			});
	}

	// a layout from the server, a file or the undo history; name / updated / updated_by are not kept
	function normalizeLayout(src) {
		const L = newLayout(), s = isObj(src) ? src : {};
		const set = isObj(s.settings) ? s.settings : {};
		Object.keys(L.settings).forEach((k) => {
			if (typeof L.settings[k] === 'boolean' && typeof set[k] === 'boolean') L.settings[k] = set[k];
		});
		if (ARRANGE_KEYS.includes(set.arrange)) L.settings.arrange = set.arrange;
		// layouts saved before the L3 view had a style of its own: the one of the physical view, as then
		L.settings.l3_arrange = ARRANGE_KEYS.includes(set.l3_arrange) ? set.l3_arrange : L.settings.arrange;
		const bg = pick(s.background, SPEC.background);
		if (['src', 'x', 'y', 'w', 'h'].every((k) => has(bg, k))) {
			L.background = Object.assign(bg, {w: Math.max(20, bg.w), h: Math.max(20, bg.h)});
		}
		L.nodes = pickMap(s.nodes, SPEC.node);
		L.links = pickMap(s.links, SPEC.link);
		L.custom_nodes = pickList(s.custom_nodes, SPEC.custom_node, ['x', 'y'], 'c:');
		L.custom_links = pickList(s.custom_links, SPEC.custom_link, ['a', 'b'], 'l:');
		L.areas = pickList(s.areas, SPEC.area, ['x', 'y', 'w', 'h'], 'a:');
		L.notes = pickList(s.notes, SPEC.note, ['x', 'y'], 'm:');
		L.l3_nodes = pickMap(s.l3_nodes, SPEC.l3_node);
		L.l3_links = pickMap(s.l3_links, SPEC.l3_link);
		L.custom_links.concat(Object.values(L.links)).forEach((l) => {
			if (has(l, 'width')) l.width = Math.max(0, Math.min(20, l.width));
		});
		L.areas.forEach((a) => { a.w = Math.max(20, a.w); a.h = Math.max(20, a.h); a.color = a.color || AREA_COLOR; });
		return L;
	}

	return {newLayout, IMAGE_MAX, NAME_MAX, TEXT_MAX, LONG_TEXT_MAX, URL_MAX, MAP_ENTRIES_MAX, LIST_ENTRIES_MAX, AREA_MEMBERS_MAX, cleanUrl, normalizeLayout};
})();
