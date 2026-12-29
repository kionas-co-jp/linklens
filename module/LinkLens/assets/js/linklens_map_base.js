// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: constants, colors, icons and small helpers (window.LinkLensMapBase)
 * Sizes of the grid and the devices, the device types with their colors and pictures, the colors of the bandwidth
 * utilization, the icons of the buttons; the text helpers every part of the map uses. No state. Loaded first of the
 * files of the map (manifest.json).
 */
window.LinkLensMapBase = (function () {
	'use strict';

	const NS = 'http://www.w3.org/2000/svg';
	const GRID = 20;
	const NODE_H = 48;
	// right-angle lines: distance between parallel lines, radius of the corners
	const ELBOW_GAP = 12, ELBOW_RADIUS = 10;
	const NOTE_COLOR = '#fff3a8';  // default sticky note color
	const AREA_COLOR = '#7cc4fa';  // color of an area that has none
	const NOTE_SCALE = [0.5, 4];   // size of a note (factor of its natural size): min, max. Mirrors LayoutSanitizer.
	// Natural size of a note, from its text (noteSize() of linklens_map_scene.js): its width at least and at most,
	// the room at the sides of the text and above and below it, the width at which a line is wrapped, the height of
	// a line and the lines shown at most. The Zabbix map generation draws the notes with the same numbers
	// (SysmapBuilder::noteGeometry() of lib/SysmapBuilder.php, note_geometry() of cli/linklens_pro.py).
	const NOTE_W = [130, 280], NOTE_PAD_X = 28, NOTE_PAD_Y = 24, NOTE_WRAP = 250, NOTE_LINE_H = 17, NOTE_LINES_MAX = 20;

	// Place of a device that the layout does not place while it places others (placeNew() of linklens_map.js).
	// AUTO_NEAR: below a placed neighbor, `per` in a row dx apart, the first row dy below the neighbor, the rows
	// `row` apart. AUTO_SPARE: one without a placed neighbor, in such rows below everything. The Zabbix map
	// generation places them the same way (SysmapBuilder::layoutCenters() of lib/SysmapBuilder.php,
	// layout_centers() of cli/linklens_pro.py).
	const AUTO_NEAR = {per: 5, dx: 150, dy: 140, row: 80};
	const AUTO_SPARE = {per: 8, dx: 180, dy: 180, row: 100};
	// Automatic arrangement: the devices of one part of the network tried as its core, at most (coreOf() of
	// linklens_map_arrange.js; SysmapBuilder::componentCore(), _component_core() of cli/linklens_pro.py)
	const CORE_CANDIDATES_MAX = 300;

	const TYPES = {
		// "label" is an English msgid, translated with tr() where displayed
		switch: {label: 'Switch', color: '#7cc4fa'},
		router: {label: 'Router', color: '#ffb38a'},
		firewall: {label: 'Firewall', color: '#ff9a9a'},
		server: {label: 'Server', color: '#8be0b3'},
		wlan: {label: 'Wireless AP', color: '#c7a6f5'},
		pc: {label: 'PC', color: '#9fd8f0'},
		phone: {label: 'Phone', color: '#ffd27a'},
		cloud: {label: 'Internet', color: '#b8c8ff'},
		other: {label: 'Other', color: '#c5ced6'}
	};
	const GLYPH = {
		switch: '<rect x="-9" y="-5.5" width="18" height="11" rx="2.5"/><path d="M-5 -1.5v3M-1.7 -1.5v3M1.7 -1.5v3M5 -1.5v3"/>',
		router: '<circle r="8.5"/><path d="M-5 -2.5h9M1.5 -5l3 2.5-3 2.5M5 2.5h-9M-1.5 0l-3 2.5 3 2.5"/>',
		firewall: '<rect x="-8.5" y="-6.5" width="17" height="13" rx="1.5"/><path d="M-8.5 -2h17M-8.5 2.5h17M-3 -6.5v4.5M3.5 -2v4.5M-3 2.5v4"/>',
		server: '<rect x="-6.5" y="-8.5" width="13" height="17" rx="2.5"/><path d="M-3.5 -4h7M-3.5 0h7"/><circle cx="0" cy="4.5" r="1.1"/>',
		wlan: '<path d="M-8.5 -1.5Q0 -10 8.5 -1.5M-5.2 1.8Q0 -3.5 5.2 1.8"/><circle cx="0" cy="5.3" r="1.7"/>',
		pc: '<rect x="-8.5" y="-7" width="17" height="11" rx="2"/><path d="M-3.5 7.5h7M0 4v3.5"/>',
		phone: '<rect x="-5.5" y="-8.5" width="11" height="17" rx="3"/><path d="M-2 5.2h4"/>',
		cloud: '<path d="M-7 5Q-11.5 5 -11 0.5Q-10.5 -3.5 -6.5 -3.5Q-4.5 -9 1 -8.5Q6 -8 6.5 -3Q11 -3 11 1Q11 5 6.5 5Z"/>',
		other: '<circle r="6.5"/><path d="M-2.5 0h5"/>',
		// subnet of the L3 view: a segment with devices on it
		net: '<path d="M-9.5 0h19M-6 0v-5.5M0 0v5.5M6 0v-5.5"/><circle cx="-6" cy="-6.5" r="1.6"/><circle cx="0" cy="6.5" r="1.6"/><circle cx="6" cy="-6.5" r="1.6"/>'
	};
	// device types of the views only (not in the editor's palette, not stored in a layout)
	const VIEW_TYPES = {net: {label: 'Subnet', color: '#7fd1c2'}};
	// line of a VLAN that only one end carries, or tagged at one end and untagged at the other
	const VLAN_MISMATCH = '#f0781e';
	// a link whose ends differ in speed or duplex (LinkLensRepository::mismatch()): the frame of its label
	const END_MISMATCH = '#d6336c';
	// PoE power used from this share of the budget up: shown as a warning (the default of {$LINKLENS.POE.WARN})
	const POE_WARN = 90;
	const VLAN_MAX = 4094;  // highest VLAN ID; also the ranges read of a list of VLANs. As Vlans::MAX.

	// Colors of the bandwidth utilization, shared by the map lines and the front panel ports (utilColor() of
	// linklens_util.js): green at 0 %, yellow at 50 %, red from 100 % on, mixed in between (fixed: not a setting)
	const UTIL_GREEN = '#5cc98b', UTIL_YELLOW = '#ffc94d', UTIL_RED = '#ff6b6b';
	const UTIL_STEPS = [0, 25, 50, 75, 100];  // legends: the map's and the front panel's
	function utilRgb(u) {
		if (u == null || isNaN(u)) return UTIL_GREEN;
		const warn = 50, crit = 100;
		const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
		const G = rgb(UTIL_GREEN), Y = rgb(UTIL_YELLOW), R = rgb(UTIL_RED);
		const [a, b] = u <= warn ? [[0, G], [warn, Y]] : [[warn, Y], [crit, R]];
		const k = Math.max(0, Math.min(1, (u - a[0]) / (b[0] - a[0])));
		const c = a[1].map((v, i) => Math.round(v + (b[1][i] - v) * k));
		return `rgb(${c[0]},${c[1]},${c[2]})`;
	}

	const ICON = (d) => `<svg class="pmx-i" viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
	// the arrow of a button that opens a menu ("Display", "CSV" ...): drawn (the same in every font), its look in the
	// attributes and its distance from the label in .ll-caret (linklens.css and linklens_map_style.js: also before the
	// map is drawn)
	const CARET = '<svg class="ll-caret" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" ' +
		'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.75L5 6.25 7.5 3.75"/></svg>';
	const I = {
		fit: ICON('<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>'),
		eye: ICON('<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>'),
		// zoom buttons: drawn, not "+" / "-" characters (centered whatever the font)
		zoomIn: ICON('<path d="M3 8h10M8 3v10"/>'),
		zoomOut: ICON('<path d="M3 8h10"/>'),
		max: ICON('<path d="M2.5 6V2.5H6M2.5 2.5l4 4M10 2.5h3.5V6M13.5 2.5l-4 4M13.5 10v3.5H10M13.5 13.5l-4-4M6 13.5H2.5V10M2.5 13.5l4-4"/>'),
		unmax: ICON('<path d="M6 2.5V6H2.5M2.5 2.5L6 6M10 2.5V6h3.5M13.5 2.5L10 6M13.5 10H10v3.5M13.5 13.5L10 10M2.5 10H6v3.5M2.5 13.5L6 10"/>')
	};

	// the Zabbix host menu (data-menu-popup of the Zabbix frontend) can be opened: not on the demo page
	const zbxMenu = () => typeof window.jQuery === 'function' && !!document.querySelector('.wrapper');

	// automatic arrangement styles (settings.arrange of the physical view, settings.l3_arrange of the L3 view; labels:
	// ARRANGES of linklens_map_edit.js). Mirrors LayoutSanitizer::ARRANGES.
	const ARRANGE_KEYS = ['tb', 'lr', 'radial', 'grid'];
	// icons of the devices on the way out (above the core in the tb / lr arrangements)
	const UPSTREAM = ['router', 'firewall', 'cloud'];
	const uid = (p) => p + Math.random().toString(36).slice(2, 9);
	// the largest number of a list, -Infinity of an empty one (Math.max(...list) fails with the devices of a very
	// large map: too many arguments)
	const maxOf = (list) => list.reduce((m, v) => (v > m ? v : m), -Infinity);
	// text for an XML file (the SVG of the PNG export, draw.io): without the characters XML 1.0 does not allow (control
	// characters such as a vertical tab in an LLDP name, U+FFFE / U+FFFF, lone surrogates), one of which makes the whole
	// file unreadable
	const xmlSafe = (s) => String(s).replace(/[\ud800-\udbff][\udc00-\udfff]|[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/g,
		(m) => (m.length === 2 ? m : ''));

	// ---------------------------------------------------------------- helpers
	// a message in the language of the page (linklens_i18n.js)
	const tr = (msgid, params) => window.LinkLensI18n.tr(msgid, params);

	// a style sheet of the map, added to the page once
	function injectStyle(id, css) {
		if (document.getElementById(id)) return;
		const s = document.createElement('style');
		s.id = id;
		s.textContent = css;
		document.head.appendChild(s);
	}

	function esc(s) {
		return String(s == null ? '' : s).replace(/[&<>"']/g,
			(c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
	}

	// approximate text width: CJK / full-width characters are square (also the "…" after one, which comes from the same
	// font), the others a bit more than half as wide
	const WIDE = /[\u1100-\u11FF\u3000-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/;
	function textW(s, px) {
		let w = 0, wide = false;
		for (const ch of String(s)) {
			wide = WIDE.test(ch) || (wide && ch === '…');
			w += wide ? px : px * 0.58;
		}
		return w;
	}

	// at most n characters (code points: a pair of surrogates is not cut in two)
	function trunc(s, n) {
		s = String(s == null ? '' : s);
		if (s.length <= n) return s;
		const chars = [...s];
		return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : s;
	}

	// a text of at most n characters that is at most w wide (textW(): full-width characters take more room)
	function fitText(s, n, px, w) {
		let t = trunc(s, n);
		while (n > 1 && textW(t, px) > w) t = trunc(s, --n);
		return t;
	}

	return {NS, GRID, NODE_H, ELBOW_GAP, ELBOW_RADIUS, NOTE_COLOR, AREA_COLOR, NOTE_SCALE, NOTE_W, NOTE_PAD_X, NOTE_PAD_Y,
		NOTE_WRAP, NOTE_LINE_H, NOTE_LINES_MAX, AUTO_NEAR, AUTO_SPARE, CORE_CANDIDATES_MAX, TYPES, GLYPH, VIEW_TYPES,
		VLAN_MISMATCH, END_MISMATCH, POE_WARN, VLAN_MAX, UTIL_GREEN, UTIL_YELLOW, UTIL_RED, UTIL_STEPS, utilRgb, ICON,
		CARET, I, zbxMenu, ARRANGE_KEYS, UPSTREAM, uid, maxOf, xmlSafe, tr, injectStyle, esc, textW, trunc, fitText};
})();
