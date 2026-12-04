// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map (viewer)
 *  - LLDP auto topology: automatic arrangement, line color / width / labels from the port metrics
 *  - pan / zoom, tooltips, click a managed device to open its front panel
 *  - views (toolbar): physical (L2, LLDP / CDP) with one VLAN highlighted, or L3 (the subnets of the interface
 *    addresses and the devices in them, arranged automatically; positions moved in the editor are kept in the layout,
 *    apart from those of the physical view)
 * linklens_map_edit.js extends it with the editor, shared layouts and the PNG / JSON export (JSON: LinkLens Pro),
 * through LinkLensMap.use() (see "extension" below). Plain ES2017, no libraries.
 *
 * Each map has its own state (LinkLensMap.create(options), see create()):
 *  - the Map tab of the module page (linklens.js): LinkLensMap.mount() / setData() / ... use the page's map, with
 *    the editor
 *  - the dashboard widget "LinkLens map" (module/LinkLensMapWidget, LinkLens Pro): one viewer per widget, no editor
 */
window.LinkLensMap = (function () {
	'use strict';

	const tr = (msgid, params) => window.LinkLensI18n.tr(msgid, params);

	const NS = 'http://www.w3.org/2000/svg';
	const GRID = 20;
	const NODE_H = 48;
	const NOTE_COLOR = '#fff3a8';  // default sticky note color
	const NOTE_SCALE = [0.5, 4];   // size of a note (factor of its natural size): min, max. Mirrors LayoutStore.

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
	const VLAN_MAX = 4094;  // highest VLAN ID; also the ranges read of a list of VLANs. As LinkLensRepository::VLAN_MAX.

	// Colors of the bandwidth utilization, shared by the map lines and the front panel ports (LinkLens.face of
	// linklens.js): green at 0 %, yellow at 50 %, red from 100 % on, mixed in between (fixed: not a setting)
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

	// Theme tokens: Zabbix renders <html theme=".." color-scheme="light|dark"> (themes: see linklens.css). The colors
	// of the canvas, buttons and devices are those of the Zabbix theme (page / container / border / button colors);
	// a theme not known here gets the light or dark tokens from its color-scheme. Tokens are on <html> so that the
	// modal and toasts of the editor (attached to <body>) follow the theme too; the PNG export copies the resolved
	// values into the image, with the rules from "---- SVG ----" on.
	const CSS = `
html{--pmx-bg:#f8f9fa;--pmx-ink:#1f2c33;--pmx-sub:#768d99;--pmx-card:#fff;--pmx-line:#ccd5d9;--pmx-accent:#0275b8;--pmx-accent-on:#fff;
	--pmx-accent-ink:#02659f;--pmx-accent-soft:#e3f0f8;--pmx-dot:#dfe4e7;--pmx-box:#fff;--pmx-box-stroke:#4f6470;--pmx-box-out:#acbbc2;
	--pmx-box-ext:#c5d0d5;--pmx-shadow:rgba(31,44,51,.08);--pmx-link-idle:#acbbc2;--pmx-link-down:#ccd5d9;--pmx-link-prob:#e33734;
	--pmx-pill-bg:#fff;--pmx-strong:#1f2c33;--pmx-strong-ink:#fff;--pmx-modal-bg:rgba(31,44,51,.3);--pmx-panel-shadow:rgba(31,44,51,.14);
	--pmx-note-ink:#4a4030;--pmx-handle:#fff;--pmx-err:#e33734;--pmx-glass:transparent;--pmx-hover:#f3f6f8;--pmx-line-hover:#acbbc2;--pmx-ctl:#acbbc2;--pmx-input:#fff}
html[color-scheme="dark"],html[theme="dark-theme"],html[theme="dark-classic-theme"]{--pmx-bg:#232323;--pmx-ink:#f2f2f2;--pmx-sub:#9aa5ad;
	--pmx-card:#2b2b2b;--pmx-line:#4f4f4f;--pmx-accent:#4796c4;--pmx-accent-on:#fff;--pmx-accent-ink:#76b3d8;
	--pmx-accent-soft:rgba(71,150,196,.2);--pmx-dot:#383838;--pmx-box:#2b2b2b;--pmx-box-stroke:#c9d1d8;--pmx-box-out:#69808d;
	--pmx-box-ext:#4f5a61;--pmx-shadow:rgba(0,0,0,.35);--pmx-link-idle:#768d99;--pmx-link-down:#4f5a61;--pmx-link-prob:#e45959;
	--pmx-pill-bg:#2b2b2b;--pmx-strong:#f2f2f2;--pmx-strong-ink:#1f1f1f;--pmx-modal-bg:rgba(0,0,0,.55);--pmx-panel-shadow:rgba(0,0,0,.5);
	--pmx-handle:#2b2b2b;--pmx-err:#e45959;--pmx-glass:transparent;--pmx-hover:#383838;--pmx-line-hover:#768d99;--pmx-ctl:#4f4f4f;--pmx-input:#383838}
html[theme="dark-blue-theme"]{--pmx-bg:#001b3b;--pmx-ink:#e5f1ff;--pmx-sub:#939ca4;--pmx-card:#001f42;--pmx-line:#003a7a;--pmx-accent:#0066d9;
	--pmx-accent-on:#e5f1ff;--pmx-accent-ink:#3d98ff;--pmx-accent-soft:rgba(61,152,255,.2);--pmx-dot:#06294f;--pmx-box:#002247;
	--pmx-box-stroke:#a9c8ee;--pmx-box-out:#4d6d93;--pmx-box-ext:#2d4d73;--pmx-shadow:rgba(0,0,0,.35);--pmx-link-idle:#6f88a6;
	--pmx-link-down:#34506f;--pmx-link-prob:#ff6b6b;--pmx-pill-bg:#001f42;--pmx-strong:#e5f1ff;--pmx-strong-ink:#001833;
	--pmx-modal-bg:rgba(0,8,20,.6);--pmx-panel-shadow:rgba(0,0,0,.5);--pmx-handle:#001f42;--pmx-err:#ff5555;--pmx-glass:transparent;
	--pmx-hover:#002a59;--pmx-line-hover:#0066d9;--pmx-ctl:#0058bb;--pmx-input:#001f42}
html[theme="hc-light"]{--pmx-bg:#fff;--pmx-ink:#000;--pmx-sub:#333;--pmx-card:#fff;--pmx-line:#555;--pmx-accent:#0050ff;--pmx-accent-on:#fff;
	--pmx-accent-ink:#003bbd;--pmx-accent-soft:#e0e9ff;--pmx-dot:#bbb;--pmx-box:#fff;--pmx-box-stroke:#000;--pmx-box-out:#555;--pmx-box-ext:#555;
	--pmx-shadow:transparent;--pmx-link-idle:#555;--pmx-link-down:#999;--pmx-link-prob:#cc0000;--pmx-pill-bg:#fff;--pmx-strong:#000;
	--pmx-strong-ink:#fff;--pmx-modal-bg:rgba(0,0,0,.5);--pmx-panel-shadow:rgba(0,0,0,.3);--pmx-handle:#fff;--pmx-err:#990000;--pmx-glass:transparent;
	--pmx-hover:#f0f0f0;--pmx-line-hover:#000;--pmx-ctl:#555;--pmx-input:#fff}
html[theme="hc-dark"]{--pmx-bg:#000;--pmx-ink:#fff;--pmx-sub:#cacaca;--pmx-card:#000;--pmx-line:#888;--pmx-accent:#66b3ff;--pmx-accent-on:#000;
	--pmx-accent-ink:#a3d1ff;--pmx-accent-soft:rgba(102,179,255,.22);--pmx-dot:#333;--pmx-box:#000;--pmx-box-stroke:#fff;--pmx-box-out:#cacaca;
	--pmx-box-ext:#9a9a9a;--pmx-shadow:transparent;--pmx-link-idle:#cacaca;--pmx-link-down:#7d7d7d;--pmx-link-prob:#ff5050;--pmx-pill-bg:#000;
	--pmx-strong:#fff;--pmx-strong-ink:#000;--pmx-modal-bg:rgba(0,0,0,.7);--pmx-panel-shadow:rgba(0,0,0,.7);--pmx-handle:#000;--pmx-err:#ff5050;
	--pmx-glass:transparent;--pmx-hover:#1f1f1f;--pmx-line-hover:#fff;--pmx-ctl:#e0e0e0;--pmx-input:#383838}
.pmx{color:var(--pmx-ink);position:relative}
.pmx-bar{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin-bottom:8px}
/* groups of related controls: a group wraps to the next line as a whole */
.pmx-grp{display:inline-flex;flex-wrap:nowrap;align-items:center;gap:6px}
.pmx-grp-end{margin-left:auto}
.pmx-i{width:14px;height:14px;vertical-align:-2.5px;margin-right:4px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
/* buttons: as the buttons of the other tabs and of Zabbix (.pm-btn of linklens.css: 1px border, 4px corners, 24px high).
   One look for every state: the colors of a state are variables (--b-bg / --b-bd / --b-fg), applied by one rule that is
   stronger than the Zabbix theme, which colors every <button> blue on hover, focus and click. */
.pmx-pill{--b-bg:var(--pmx-card);--b-bd:var(--pmx-ctl);--b-fg:var(--pmx-ink);border:1px solid;border-radius:4px;padding:0 11px;margin:0;
	font:inherit;font-size:12px;cursor:pointer;transition:background-color .12s,border-color .12s,color .12s;white-space:nowrap;
	display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:24px;min-width:0;line-height:normal}
button.pmx-pill,button.pmx-pill:hover,button.pmx-pill:focus,button.pmx-pill:active{background:var(--b-bg);border-color:var(--b-bd);color:var(--b-fg);box-shadow:none}
.pmx-pill:hover:not(:disabled){--b-bg:var(--pmx-hover)}
/* "on": the soft accent (translucent in the dark themes) over the card color, whatever is behind the button */
.pmx-pill.on{--b-bg:linear-gradient(var(--pmx-accent-soft),var(--pmx-accent-soft)) var(--pmx-card);--b-bd:var(--pmx-accent);--b-fg:var(--pmx-accent-ink)}
.pmx-pill.on:hover:not(:disabled){--b-bd:var(--pmx-accent-ink)}
.pmx-pill.primary{--b-bg:var(--pmx-accent);--b-bd:var(--pmx-accent);--b-fg:var(--pmx-accent-on)}
.pmx-pill.primary:hover:not(:disabled){--b-bg:var(--pmx-accent-ink);--b-bd:var(--pmx-accent-ink)}
.pmx-pill.edit-on{--b-bg:var(--pmx-strong);--b-bd:var(--pmx-strong);--b-fg:var(--pmx-strong-ink)}
.pmx-pill.edit-on:hover:not(:disabled){--b-bg:var(--pmx-strong);--b-bd:var(--pmx-accent)}
.pmx-pill[hidden]{display:none}
.pmx-pill:disabled{opacity:.45;cursor:default}
.pmx-pill:focus-visible,.pmx-zoom button:focus-visible,.pmx-sel-layout:focus-visible,.pmx-sel-label:focus-visible{outline:2px solid var(--pmx-accent);outline-offset:1px}
.pmx-pill.icon{padding:0 8px}
.pmx-pill.icon .pmx-i{margin-right:0}
/* joined buttons: the view switch (L2 / L3) in one frame; a button with its menu (save | more save actions) */
.pmx-vseg{display:inline-flex;border:1px solid var(--pmx-ctl);border-radius:4px;overflow:hidden;box-sizing:border-box;height:24px;flex:none}
.pmx-vseg button.pmx-pill{height:22px;border:0;border-radius:0}
.pmx-vseg button.pmx-pill+button.pmx-pill{box-shadow:inset 1px 0 0 var(--pmx-ctl)}
/* the view selected: as the selected tab (.pm-seg button.active) */
.pmx-vseg .pmx-pill.on,.pmx-vseg .pmx-pill.on:hover:not(:disabled){--b-bg:var(--pmx-accent);--b-fg:var(--pmx-accent-on)}
.pmx-split{display:inline-flex;flex:none}
.pmx-split .pmx-pill:first-child{border-radius:4px 0 0 4px}
.pmx-split .pmx-pill:last-child{border-radius:0 4px 4px 0;padding:0 7px 0 6px;margin-left:1px}
/* select boxes and inputs of the bars: as those of the other tabs (.pm-refresh / .pm-search of linklens.css), as high as
   the buttons (also stronger than the Zabbix theme) */
.pmx select.pmx-sel-layout,.pmx select.pmx-sel-label,.pmx input.pmx-search{border:1px solid var(--pmx-ctl);border-radius:4px;
	font:inherit;font-size:12px;background-color:var(--pmx-input);color:var(--pmx-ink);box-sizing:border-box;height:24px;padding:0 6px;
	box-shadow:none;transition:border-color .12s}
.pmx select.pmx-sel-layout,.pmx select.pmx-sel-label{max-width:200px;cursor:pointer}
.pmx select.pmx-sel-layout:hover:not(:disabled),.pmx select.pmx-sel-label:hover:not(:disabled),.pmx input.pmx-search:hover{border-color:var(--pmx-line-hover)}
.pmx select.pmx-sel-layout:focus,.pmx select.pmx-sel-label:focus,.pmx input.pmx-search:focus{border-color:var(--pmx-accent);
	background-color:var(--pmx-input);box-shadow:none}
.pmx select:disabled{opacity:.45;cursor:default}
.pmx-pop-row[hidden],.pmx-chk[hidden],.pmx-sel-vlan[hidden]{display:none}
.pmx-sep{width:1px;height:20px;background:var(--pmx-line);margin:0 2px;flex:none}
.pmx-lbl{display:inline-flex;align-items:center;font-size:11px;line-height:1;color:var(--pmx-sub);margin-right:-2px;white-space:nowrap}
.pmx-lbl .pmx-i{vertical-align:0}
.pmx-chk{display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;user-select:none}
.pmx-chk input{accent-color:var(--pmx-accent)}
.pmx-stage{position:relative;border-radius:4px;overflow:hidden;border:1px solid var(--pmx-line);background:var(--pmx-bg);
	box-shadow:inset 0 0 0 6px var(--pmx-glass)}
.pmx-svg{display:block;width:100%;touch-action:none;user-select:none;cursor:grab}
.pmx-svg.panning{cursor:grabbing}
.pmx-hint{position:absolute;left:14px;bottom:10px;font-size:11px;color:var(--pmx-sub);background:var(--pmx-card);
	border-radius:4px;padding:3px 10px;border:1px solid var(--pmx-line);pointer-events:none}
.pmx-zoom{position:absolute;right:12px;bottom:10px;display:flex;flex-direction:column;gap:4px}
.pmx-zoom button{width:28px;height:28px;border-radius:4px;border:1px solid var(--pmx-ctl);background:var(--pmx-card);color:var(--pmx-ink);
	cursor:pointer;line-height:1;padding:0;margin:0;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center}
/* icon in the middle of the button (Zabbix styles give buttons a side padding: reset above) */
.pmx-zoom .pmx-i{width:16px;height:16px;margin:0;vertical-align:0;stroke-width:1.8}
/* fill: the map fills its container (dashboard widget) */
.pmx.pmx-fill{height:100%;display:flex;flex-direction:column}
.pmx-fill .pmx-stage{flex:1;min-height:0;border:0;border-radius:0;box-shadow:none}
.pmx-fill .pmx-svg{height:100%}
.pmx-fill .pmx-zoom{right:8px;bottom:8px;gap:4px}
.pmx-fill .pmx-zoom button{width:26px;height:26px}
.pmx-fill .pmx-zoom .pmx-i{width:14px;height:14px}
/* display settings: popover under the "Display" button (line labels, animation, legend) */
.pmx-dd{position:relative;display:inline-flex}
.pmx-pop{position:absolute;top:calc(100% + 4px);right:0;z-index:30;background:var(--pmx-card);border:1px solid var(--pmx-line);
	border-radius:4px;padding:10px 12px;box-shadow:0 8px 24px var(--pmx-panel-shadow);width:270px;box-sizing:border-box;
	display:flex;flex-direction:column;gap:9px;font-size:12px;animation:pmx-pop .15s}
.pmx-pop[hidden]{display:none}
.pmx-pop-row{display:flex;align-items:center;gap:8px}
.pmx-pop-row .pmx-sel-label{flex:1;min-width:0}
.pmx-legend{font-size:11px;line-height:1.6;color:var(--pmx-sub);border-top:1px solid var(--pmx-line);padding-top:8px}
/* second line of the legend: the utilization scale, VLAN */
.pmx-legend-th{margin-top:4px}
/* overlays of a map without toolbar (dashboard widget): back to the previous layout, device search (top left), legend
   (bottom left) */
.pmx-ov{position:absolute;left:8px;top:8px;display:flex;gap:6px;align-items:center;z-index:4;max-width:calc(100% - 60px)}
.pmx-ov .pmx-search{width:170px}
.pmx-ov-legend{position:absolute;left:8px;bottom:8px;z-index:4;font-size:10.5px;line-height:1.5;color:var(--pmx-sub);
	background:var(--pmx-card);border:1px solid var(--pmx-line);border-radius:4px;padding:4px 10px;max-width:calc(100% - 60px);
	opacity:.92}
.pmx-ov-period{color:var(--pmx-ink);font-weight:bold}
/* device search (right end of the main toolbar) */
.pmx-find{display:inline-flex;align-items:center;gap:6px}
.pmx .pmx-search{width:200px}
.pmx-find-n{font-size:11px;color:var(--pmx-sub);min-width:3em;text-align:right}
.pmx-find-n:empty{display:none}
.pmx-find-n.none{color:var(--pmx-err)}
/* full screen: the map (toolbars and stage) over the whole browser window, above the Zabbix sidebar (998); Zabbix
   popups and dialogs (1000: host menu) stay above */
.pmx.pmx-max{position:fixed;inset:0;z-index:999;background:var(--pmx-bg);padding:10px 14px;display:flex;flex-direction:column;box-sizing:border-box}
.pmx-max .pmx-stage{flex:1;min-height:0}
.pmx-max .pmx-svg{height:100%}
/* anchor of the Zabbix host menu (right-click on a device): where the pointer is */
.pmx-ctxa{position:fixed;width:1px;height:1px;opacity:0;pointer-events:none}
@keyframes pmx-pop{0%{transform:scale(.92);opacity:0}100%{transform:scale(1);opacity:1}}
@media (prefers-reduced-motion:reduce){.pmx *{animation:none!important;transition:none!important}}

/* ---- SVG ---- */
.pmx-svg text{font-family:"M PLUS Rounded 1c","Hiragino Maru Gothic ProN","Hiragino Sans","BIZ UDPGothic","Meiryo","PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Apple SD Gothic Neo","Malgun Gothic","Noto Sans CJK KR",sans-serif}
.pmx-dot{fill:var(--pmx-dot)}
.pmx-shadow{fill:var(--pmx-shadow)}
.pmx-box{fill:var(--pmx-box);stroke:var(--pmx-box-stroke);stroke-width:2}
.pmx-in .pmx-box{stroke:var(--pmx-box-stroke)}
.pmx-out .pmx-box{stroke:var(--pmx-box-out)}
.pmx-ext .pmx-box{stroke:var(--pmx-box-ext);stroke-dasharray:5 4}
.pmx-custom .pmx-box{stroke:var(--pmx-box-stroke)}
.pmx-node{cursor:pointer}
.pmx-node:hover .pmx-box{stroke-width:2.6}
.pmx-node.sel .pmx-box{stroke:var(--pmx-accent);stroke-width:3}
.pmx-ico path,.pmx-ico rect,.pmx-ico circle{fill:none;stroke:#fff;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.pmx-ico-bg{stroke:rgba(0,0,0,.06);stroke-width:1}
.pmx-label{font-size:12.5px;font-weight:bold;fill:var(--pmx-ink)}
.pmx-sub{font-size:10px;fill:var(--pmx-sub)}
.pmx-alert{fill:var(--pmx-link-prob);stroke:var(--pmx-box);stroke-width:2;animation:pmx-blink 1.2s infinite}
/* Zabbix problems of the host: frame and count in the color of the highest severity */
.pmx-node.pmx-sev:not(.sel) .pmx-box{stroke:var(--pmx-sev);stroke-width:3}
.pmx-badge rect{stroke:var(--pmx-box);stroke-width:2}
/* host in maintenance (top left), link to a layout / URL (bottom right), item values (below the device) */
.pmx-maint circle,.pmx-nlink circle{stroke:var(--pmx-box);stroke-width:2}
.pmx-maint path,.pmx-nlink path{fill:none;stroke:#fff;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.pmx-nlink circle{fill:var(--pmx-accent)}
.pmx-nlink[data-kind]{cursor:pointer}
.pmx-nlink[data-kind]:hover circle{stroke:var(--pmx-accent-ink)}
.pmx-val{font-size:10px;fill:var(--pmx-ink);text-anchor:middle;paint-order:stroke;stroke:var(--pmx-bg);stroke-width:4px;
	stroke-linejoin:round;pointer-events:none}
.pmx-area-tag[data-kind]{cursor:pointer}
.pmx-area-tag[data-kind]:hover text{text-decoration:underline}
/* background image: selectable only in the editor (selected from the editor's menu) */
.pmx-bgimg{pointer-events:none}
.pmx-bgimg[data-kind]{pointer-events:auto;cursor:move}
.pmx-bgsel{fill:none;stroke:var(--pmx-accent);stroke-width:2;stroke-dasharray:8 6;pointer-events:none}
.pmx-badge text{font-size:10px;font-weight:bold;text-anchor:middle}
/* focus (hover on a device, search): the rest is faded */
.pmx-node,.pmx-link{transition:opacity .15s}
.pmx-dim .pmx-node:not(.pmx-on),.pmx-dim .pmx-link:not(.pmx-on){opacity:.16}
.pmx-svg .pmx-node.pmx-found .pmx-box{stroke:var(--pmx-accent);stroke-width:3.5}
/* VLAN view: devices / lines not in the VLAN faded */
.pmx-svg .pmx-voff{opacity:.13}
.pmx-dim .pmx-node.pmx-voff:not(.pmx-on),.pmx-dim .pmx-link.pmx-voff:not(.pmx-on){opacity:.06}
@keyframes pmx-blink{50%{opacity:.35}}
.pmx-new rect{fill:var(--pmx-accent)}
.pmx-new text{fill:var(--pmx-accent-on);font-size:9px;font-weight:bold;text-anchor:middle}
.pmx-hit{fill:none;stroke:transparent;stroke-width:16;cursor:pointer}
.pmx-line{fill:none;stroke-linecap:round}
.pmx-link.sel .pmx-line{filter:drop-shadow(0 0 3px var(--pmx-accent))}
.pmx-flow{fill:none;stroke:var(--pmx-bg);stroke-width:2;stroke-linecap:round;stroke-dasharray:1 12;opacity:.9;animation:pmx-flow 1.5s linear infinite;pointer-events:none}
.pmx-flow.to-a{animation-direction:reverse}
@keyframes pmx-flow{to{stroke-dashoffset:-26}}
.pmx-port{font-size:9.5px;fill:var(--pmx-sub);text-anchor:middle;paint-order:stroke;stroke:var(--pmx-bg);stroke-width:4px;stroke-linejoin:round;pointer-events:none}
.pmx-pillbg{fill:var(--pmx-pill-bg);stroke-width:2}
.pmx-pilltxt{font-size:10px;font-weight:bold;fill:var(--pmx-ink);text-anchor:middle;pointer-events:none}
.pmx-area-box{stroke-width:2;stroke-dasharray:8 6}
.pmx-area.sel .pmx-area-box{stroke-width:3;stroke-dasharray:none}
.pmx-area-tag text{font-size:12px;font-weight:bold;fill:#fff;text-anchor:middle}
.pmx-note rect.paper{stroke:rgba(0,0,0,.06);vector-effect:non-scaling-stroke}
.pmx-note.sel rect.paper{stroke:var(--pmx-accent);stroke-width:2.5}
.pmx-note text{font-size:12px;fill:var(--pmx-note-ink)}
/* the filter of this map (--pmx-rough on the svg: ids are per map) */
.pmx-sketch .pmx-line,.pmx-sketch .pmx-box,.pmx-sketch .pmx-area-box,.pmx-sketch .paper{filter:var(--pmx-rough)}
.pmx-empty{font-size:14px;fill:var(--pmx-sub);text-anchor:middle}
html[theme^="hc-"] .pmx-box{stroke-width:2.5}
html[theme^="hc-"] .pmx-note rect.paper{stroke:var(--pmx-box-stroke);stroke-width:1.5}
html[theme^="hc-"] .pmx-area-box{stroke-width:2.5}
`;

	// automatic arrangement styles (settings.arrange of the physical view, settings.l3_arrange of the L3 view; labels:
	// ARRANGES of linklens_map_edit.js). Mirrors LayoutStore::ARRANGES.
	const ARRANGE_KEYS = ['tb', 'lr', 'radial', 'grid'];
	const uid = (p) => p + Math.random().toString(36).slice(2, 9);

	function newLayout() {
		return {
			v: 1,
			// mac: devices without LLDP / CDP from the MAC address tables (inferred)
			settings: {snap: true, sketch: false, flow: true, ports: true, traffic: true, util: false, arrange: 'tb',
				l3_arrange: 'tb', mac: false},
			nodes: {}, links: {}, custom_nodes: [], custom_links: [], areas: [], notes: [],
			// L3 view: positions of its devices / subnets and bends of its lines (ids of the data "l3"); the names, icons
			// and colors are those of "nodes"
			l3_nodes: {}, l3_links: {}
		};
	}

	// ---------------------------------------------------------------- layout sanitizing
	// Layouts are shared (saved by any user with "Create and edit maps", or imported from a file) and are rendered
	// into SVG markup, so every field is rebuilt from a whitelist and coerced to its type: numbers, #rgb colors,
	// known enums and length-limited strings. Unknown keys are dropped. Mirrors LayoutStore::sanitize() (PHP).
	const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
	const DIGITS_RE = /^\d{1,20}$/;
	const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
	const IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
	const IMAGE_MAX = 4194304;  // characters of a background image (data: URL), as LayoutStore::IMAGE_MAX

	/**
	 * Link of a device or area: http(s) URL, or a relative one (a Zabbix page); no other scheme (javascript: ...), at
	 * most 2,048 characters, no spaces or markup characters. null when not valid. As LayoutStore::cleanUrl().
	 */
	function cleanUrl(v) {
		v = String(v == null ? '' : v).trim();
		return v !== '' && new TextEncoder().encode(v).length <= 2048 && !/[\s<>"\x00-\x1f\x7f]/.test(v)
			&& (/^https?:\/\/[^/]/i.test(v) || !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(v)) ? v : null;
	}
	const validName = (v) => typeof v === 'string' && v !== '' && [...v].length <= 100 && !/[\x00-\x1f\x7f]/.test(v);
	const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
	const clean = {
		num: (v) => {
			const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
			return Number.isFinite(n) ? Math.max(-1e6, Math.min(1e6, n)) : null;
		},
		bool: (v) => (typeof v === 'boolean' ? v : null),
		color: (v) => (typeof v === 'string' && (v === '' || COLOR_RE.test(v)) ? v : null),
		text: (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 200) : null),
		long: (v) => (typeof v === 'string' ? v.slice(0, 5000) : null),
		digits: (v) => (v != null && DIGITS_RE.test(String(v)) ? String(v) : null),
		type: (v) => (typeof v === 'string' && has(TYPES, v) ? v : null),
		style: (v) => (v === 'solid' || v === 'dashed' || v === 'dotted' ? v : null),
		url: (v) => (typeof v === 'string' ? cleanUrl(v) : null),
		name: (v) => (validName(v) ? v : null),  // a layout name (drill-down)
		image: (v) => (typeof v === 'string' && v.length <= IMAGE_MAX && IMAGE_RE.test(v) ? v : null),
		opacity: (v) => { const n = clean.num(v); return n == null ? null : Math.max(0.1, Math.min(1, n)); },
		// size of a note: factor of its natural size (text included)
		scale: (v) => { const n = clean.num(v); return n == null ? null : Math.max(NOTE_SCALE[0], Math.min(NOTE_SCALE[1], n)); },
		// ids of the devices / notes that move with an area
		ids: (v) => (Array.isArray(v) ? [...new Set(v.slice(0, 5000).filter((x) => typeof x === 'string' && x !== '' && x.length <= 200))] : null),
		bind: (v) => (isObj(v) && DIGITS_RE.test(String(v.hostid)) && DIGITS_RE.test(String(v.ifindex))
			? {hostid: String(v.hostid), ifindex: String(v.ifindex)} : null)
	};
	const SPEC = {
		// url: link opened from the map; goto: saved layout opened from the map (drill-down)
		node: {x: clean.num, y: clean.num, label: clean.text, color: clean.color, icon: clean.type, hidden: clean.bool,
			url: clean.url, goto: clean.name},
		link: {hidden: clean.bool, bend: clean.num, color: clean.color, style: clean.style, width: clean.num,
			label: clean.text},
		custom_node: {id: clean.text, type: clean.type, label: clean.text, sub: clean.text, color: clean.color,
			x: clean.num, y: clean.num, hostid: clean.digits, hidden: clean.bool, url: clean.url, goto: clean.name},
		custom_link: {id: clean.text, a: clean.text, b: clean.text, label: clean.text, color: clean.color,
			style: clean.style, width: clean.num, bend: clean.num, pa: clean.text, pb: clean.text, bind: clean.bind,
			hidden: clean.bool},
		area: {id: clean.text, x: clean.num, y: clean.num, w: clean.num, h: clean.num, title: clean.text,
			color: clean.color, members: clean.ids, url: clean.url, goto: clean.name},
		note: {id: clean.text, x: clean.num, y: clean.num, text: clean.long, color: clean.color, rot: clean.num,
			scale: clean.scale},
		// L3 view: position of a device / subnet, bend of a line
		l3_node: {x: clean.num, y: clean.num},
		l3_link: {bend: clean.num},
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

	function pickMap(src, spec) {
		const out = {};
		if (!isObj(src)) return out;
		Object.keys(src).slice(0, 5000).forEach((k) => {
			if (k === '__proto__' || k.length > 200) return;
			out[k] = pick(src[k], spec);
		});
		return out;
	}

	// (ids are keys of plain objects in the viewer: "__proto__" is not one, as in pickMap())
	function pickList(src, spec, need, prefix) {
		return (Array.isArray(src) ? src.slice(0, 2000) : []).map((o) => pick(o, spec))
			.filter((o) => need.every((k) => has(o, k)))
			.map((o) => (has(o, 'id') && o.id !== '__proto__' ? o : Object.assign(o, {id: uid(prefix)})));
	}

	// a layout from the server, a file or the undo history; name / updated / updated_by are not kept
	function normalizeLayout(src) {
		const L = newLayout(), s = isObj(src) ? src : {};
		const set = isObj(s.settings) ? s.settings : {};
		Object.keys(L.settings).forEach((k) => { if (typeof set[k] === 'boolean') L.settings[k] = set[k]; });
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
		L.areas.forEach((a) => { a.w = Math.max(20, a.w); a.h = Math.max(20, a.h); });
		return L;
	}

	// ---------------------------------------------------------------- instance
	let instances = 0;
	let extension = null;  // factory of the editor (use())

	/**
	 * A map: own state, DOM and SVG ids, so that several maps can be on one page (dashboard widgets).
	 *   editor   the editor extension (linklens_map_edit.js) is installed: the Map tab of the module page
	 *   toolbar  the viewer's toolbar (display settings with the legend, device search); "fit" is with the zoom buttons
	 *   fill     the map fills the height of its container (dashboard widget) instead of the window height
	 *   hint     the hint text at the bottom left
	 */
	function create(options) {
		const opt = Object.assign({editor: false, toolbar: true, fill: false, hint: true}, options);
		const uidN = ++instances;

		// ---------------------------------------------------------------- state (per map, survives tab switch)
		const st = {
			ctx: null, data: null, mounted: false,
			root: null, stage: null, svg: null, worldG: null, bg: null, layers: null,
			layout: newLayout(),  // replaced by the editor when a saved layout is loaded
			knownIds: null,       // node ids of the loaded layout: other nodes get a "NEW" badge
			sel: null,            // selection of the editor {kind, id}, drawn highlighted
			autoPos: {}, view: null, drag: null,
			autoFit: true,        // the view is fitted to the map (until panned / zoomed): fitted again on resize
			W: null,              // world() of the last draw()
			hostIdx: null,        // hosts of the map data by hostid
			hoverId: null,        // device under the pointer: it and its neighbors are highlighted
			query: '', found: [], foundAt: -1,  // device search: matching node ids, the one shown last
			max: false,           // full screen (the map over the whole window)
			frame: 0,             // requestAnimationFrame of drawSoon()
			// map without toolbar (dashboard widget), setOptions(): legend, device search, period of the traffic shown,
			// back: {label, run} button back to the previous layout (drill-down)
			opts: {legend: false, search: false, period: '', back: null},
			markHosts: [],        // hostids highlighted (setHighlight(): dashboard widget)
			editingNow: false,    // draw(): the editor is in edit mode
			// view of the toolbar: 'l2' physical (LLDP / CDP, the layout), 'l3' subnets (data "l3", automatic arrangement);
			// vlan: VLAN highlighted in the physical view (null: none); l3hosts: the L3 view also shows the devices
			// with an address in one subnet only (else the routers / L3 switches and their subnets)
			mode: 'l2', vlan: null, l3hosts: false
		};

		// Extension (linklens_map_edit.js): LinkLensMap.use(factory) calls factory(core) once per map created with
		// {editor: true}; the returned object may have
		//   mount()                      after the bars and the stage are built (each time the map tab is shown)
		//   updateBars(root)             after the viewer's controls are updated
		//   pointerDown(t, p, base, e)   pointer pressed on the map (t: {kind, id} under the pointer or null, p: world
		//                                position): return a drag object {type, ...} to handle the drag, else the map pans
		//   dragMove(d, p, e) / dragEnd(d, e)   for those drags
		//   drawUi(W)                    markup of the UI layer (handles), drawn above everything
		//   hint()                       hint text at the bottom left, null for the viewer's
		//   layoutInfo()                 {name, dirty} of the layout shown (name '' = automatic layout)
		//   editing()                    true while editing (no highlight of the device under the pointer)
		//   modeChanged()                the view of the toolbar (st.mode: physical / L3) was switched
		//   inset()                      pixels at the left of the map that "fit" keeps free (palette of the editor)
		//   openLayout(name)             a device / area linked to a saved layout was clicked (drill-down)
		// and may add toolbar buttons: core.actions[name] = (button) => {...} for <button data-a="name">.
		let ext = null;
		const hook = (name, ...args) => (ext && ext[name] ? ext[name](...args) : undefined);
		const actions = {fit: () => fit(), view: () => showPop(!popOpen())};

		// resolved values of the theme tokens (used where colors are written into SVG attributes, and for the PNG export)
		const TOKENS = [...new Set(CSS.match(/--pmx-[a-z-]+/g))];
		const TOKEN_DEFAULTS = {'--pmx-bg': '#f8f9fa', '--pmx-link-idle': '#acbbc2', '--pmx-link-down': '#ccd5d9', '--pmx-link-prob': '#e33734'};
		function themeValues() {
			const cs = getComputedStyle(st.root || document.documentElement), o = {};
			TOKENS.forEach((t) => { o[t] = cs.getPropertyValue(t).trim() || TOKEN_DEFAULTS[t] || ''; });
			return o;
		}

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

		// approximate text width: CJK / full-width characters are square, the others a bit more than half as wide
		function textW(s, px) {
			let w = 0;
			for (const ch of String(s)) w += /[\u1100-\u11FF\u3000-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/.test(ch) ? px : px * 0.58;
			return w;
		}

		function trunc(s, n) {
			s = String(s == null ? '' : s);
			return s.length > n ? s.slice(0, n - 1) + '…' : s;
		}

		// line color by utilization
		const utilColor = utilRgb;

		// ---------------------------------------------------------------- automatic arrangement
		function isInfra(n) {
			if (n.inferred) return false;
			const c = n.caps || [];
			return n.kind === 'host' || c.includes('router')
				|| (c.includes('bridge') && !c.includes('phone') && !c.includes('wlan') && !c.includes('station'));
		}

		function autoType(n) {
			// from the MAC address tables: a Zabbix host (a server, as it has no LLDP), a device, a group (hub)
			if (n.inferred && n.kind === 'host') return 'server';
			if (n.kind === 'mac') return 'pc';
			if (n.kind === 'macgroup') return n.count <= 8 ? 'switch' : 'other';
			if (n.kind === 'host') return 'switch';
			const c = n.caps || [];
			if (c.includes('router') && !c.includes('bridge')) return 'router';
			if (c.includes('wlan')) return 'wlan';
			if (c.includes('phone')) return 'phone';
			if (c.includes('bridge')) return 'switch';
			if (c.includes('station')) return 'pc';
			return 'server';
		}

		/**
		 * Layers of the graph: per connected component, multi-source BFS from the core (nodes with most links to
		 * infrastructure nodes) and barycenter ordering to reduce crossings; isolated nodes separately.
		 */
		function layerGraph(ids, edges, infraSet) {
			const adj = {};
			ids.forEach((i) => { adj[i] = new Set(); });
			edges.forEach(([a, b]) => {
				if (adj[a] && adj[b] && a !== b) { adj[a].add(b); adj[b].add(a); }
			});
			const deg = {};
			ids.forEach((n) => { deg[n] = [[...adj[n]].filter((x) => infraSet.has(x)).length, adj[n].size]; });
			const cmp = (x, y) => (deg[y][0] - deg[x][0]) || (deg[y][1] - deg[x][1]) || (x < y ? -1 : x > y ? 1 : 0);
			const order = ids.slice().sort(cmp);
			const layer = {}, comps = [];
			order.forEach((root) => {
				if (root in layer || !adj[root].size) return;
				const comp = [root], seen = new Set([root]);
				for (let i = 0; i < comp.length; i++) {
					adj[comp[i]].forEach((nb) => { if (!seen.has(nb)) { seen.add(nb); comp.push(nb); } });
				}
				const maxInfra = Math.max(...comp.map((n) => deg[n][0]));
				const core = comp.filter((n) => maxInfra > 0 ? deg[n][0] >= Math.max(1, Math.ceil(maxInfra * 0.75)) : n === root).sort(cmp);
				const q = [];
				core.forEach((c) => { layer[c] = 0; q.push(c); });
				while (q.length) {
					const cur = q.shift();
					[...adj[cur]].sort(cmp).forEach((nb) => { if (!(nb in layer)) { layer[nb] = layer[cur] + 1; q.push(nb); } });
				}
				const rows = [];
				for (let i = 0; i <= Math.max(...comp.map((n) => layer[n])); i++) rows.push([]);
				comp.sort(cmp).forEach((n) => rows[layer[n]].push(n));
				for (let i = 1; i < rows.length; i++) {
					const idx = {};
					rows[i - 1].forEach((n, k) => { idx[n] = k; });
					const bc = {};
					rows[i].forEach((n) => {
						const ps = [...adj[n]].filter((x) => x in idx).map((x) => idx[x]);
						bc[n] = ps.length ? ps.reduce((s, v) => s + v, 0) / ps.length : 1e9;
					});
					rows[i].sort((x, y) => (bc[x] - bc[y]) || cmp(x, y));
				}
				comps.push(rows);
			});
			return {adj, comps, isolated: order.filter((n) => !adj[n].size)};
		}

		const snapPos = (x, y) => ({x: Math.round(x / GRID) * GRID, y: Math.round(y / GRID) * GRID});
		const LAYOUT_M = 100;

		/**
		 * Layers as a tree: tb = layers as rows from the top, lr = as columns from the left. Every node hangs under one
		 * neighbor in the layer before it (the one with the fewest children so far), each parent centered over its
		 * children; the core (first layer) is a row centered over the whole second layer. Children without children of
		 * their own (phones, APs, PCs, servers, ...) are packed in a block of staggered lines right under their parent
		 * instead of spreading over the whole layer, so a switch stays next to what is plugged into it and its lines
		 * stay short. The width of these blocks is the one that gives each component the shape closest to the screen.
		 * Components are packed in shelves, isolated nodes in rows below.
		 */
		function placeTree(G, widthOf, vertical) {
			const pos = {};
			const ratio = (p) => Math.abs(Math.log((p.w + 1) / (p.h + 1) / (vertical ? 2 : 1.6)));
			// fewer, longer lines unless shorter ones give a clearly better shape
			const parts = G.comps.map((rows) => [48, 32, 24, 16, 12, 10, 8, 6, 5, 4, 3]
				.map((cap) => treePart(G, rows, widthOf, vertical, cap))
				.reduce((best, p) => (ratio(p) < ratio(best) - 0.08 ? p : best)));
			// shelves: components side by side up to about a screen ratio, then the next shelf below
			const area = parts.reduce((s, p) => s + p.w * p.h, 0);
			const maxRow = Math.max(0, ...parts.map((p) => p.w), Math.sqrt(area) * 1.8);
			let x = 0, y = 0, rowH = 0;
			parts.forEach((p) => {
				if (x > 0 && x + p.w > maxRow) { x = 0; y += rowH + 140; rowH = 0; }
				Object.keys(p.pos).forEach((n) => {
					pos[n] = snapPos(LAYOUT_M + x + p.pos[n].x - p.x0, LAYOUT_M + y + p.pos[n].y - p.y0);
				});
				x += p.w + 160;
				rowH = Math.max(rowH, p.h);
			});
			const n = G.isolated.length;
			placeRows(G.isolated, widthOf, LAYOUT_M, LAYOUT_M + y + rowH + (parts.length ? 120 : 0),
				Math.max(6, Math.ceil(Math.sqrt(n * 2))), pos);
			return pos;
		}

		/**
		 * One component of placeTree() (rows: its layers), leaves of a parent in lines of at most cap: positions {x, y}
		 * (node centers) and the bounding box {x0, y0, w, h}.
		 */
		function treePart(G, rows, widthOf, vertical, cap) {
			const ROOT = '\u0000core';           // the core row, as one node over the second layer
			const roots = rows[0];
			const GAP = vertical ? 56 : 34;       // between neighbor subtrees / leaves along a layer
			const pitch0 = Math.max(...roots.map((n) => (vertical ? widthOf(n) : NODE_H))) + (vertical ? 190 : 110);
			// "breadth": the size along a layer (x in tb), "depth": across the layers (y in tb)
			const breadth = (n) => (n === ROOT ? (roots.length - 1) * pitch0 + NODE_H : vertical ? widthOf(n) : NODE_H);
			const layerOf = {[ROOT]: 0}, rank = {}, kids = {[ROOT]: (rows[1] || []).slice()};
			rows.forEach((r, li) => r.forEach((n, k) => { layerOf[n] = li; rank[n] = k; kids[n] = []; }));
			for (let li = 2; li < rows.length; li++) {
				rows[li].forEach((n) => {
					const ups = [...G.adj[n]].filter((x) => layerOf[x] === li - 1)
						.sort((a, b) => (kids[a].length - kids[b].length) || (rank[a] - rank[b]));
					kids[ups[0]].push(n);
				});
			}
			// depth of each layer: tb rows 170 apart; lr columns by the widest nodes, with room for the link labels
			const maxW = rows.map((r) => Math.max(...r.map(widthOf)));
			const depthAt = [0];
			for (let li = 1; li < rows.length; li++) {
				depthAt.push(depthAt[li - 1] + (vertical ? 170 : maxW[li - 1] / 2 + 200 + maxW[li] / 2));
			}
			const W = {}, slots = {};
			function block(leaves) {
				const n = leaves.length;
				// never more lines than leaves in a line
				const per = Math.min(n, Math.max(cap, Math.ceil(Math.sqrt(n))));
				const lines = Math.ceil(n / per), cell = Math.max(...leaves.map(breadth)) + GAP;
				const step = vertical ? NODE_H + 46 : Math.max(...leaves.map(widthOf)) + 46;
				return {ids: leaves, per, cell, step, w: per * cell - GAP + (lines > 1 ? cell / 2 : 0)};
			}
			function measure(n) {
				const list = kids[n].filter((c) => kids[c].length).map((c) => ({id: c, w: measure(c)}));
				const leaves = kids[n].filter((c) => !kids[c].length);
				// leaves in the middle: the parent stays above them
				if (leaves.length) list.splice(Math.floor(list.length / 2), 0, block(leaves));
				const cw = list.reduce((s, x) => s + x.w, 0) + Math.max(0, list.length - 1) * GAP;
				slots[n] = {list, cw};
				return (W[n] = Math.max(breadth(n), cw));
			}
			const uv = {};
			function place(n, u0) {
				const d = layerOf[n], s = slots[n];
				uv[n] = {u: u0 + W[n] / 2, v: depthAt[d]};
				let u = u0 + (W[n] - s.cw) / 2;
				s.list.forEach((x) => {
					if (!x.ids) place(x.id, u);
					else {
						// lines after the first shifted by half a cell: the lines to the far ones pass between the near ones
						x.ids.forEach((c, k) => {
							const line = Math.floor(k / x.per);
							uv[c] = {u: u + (k % x.per) * x.cell + (line % 2 ? x.cell / 2 : 0) + (x.cell - GAP) / 2,
								v: depthAt[d + 1] + line * x.step};
						});
					}
					u += x.w + GAP;
				});
			}
			measure(ROOT);
			place(ROOT, 0);
			const mid = uv[ROOT].u;
			delete uv[ROOT];
			roots.forEach((r, k) => { uv[r] = {u: mid + (k - (roots.length - 1) / 2) * pitch0, v: 0}; });
			const out = {};
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
			Object.keys(uv).forEach((n) => {
				const p = out[n] = vertical ? {x: uv[n].u, y: uv[n].v} : {x: uv[n].v, y: uv[n].u};
				const w = widthOf(n) / 2;
				x0 = Math.min(x0, p.x - w); x1 = Math.max(x1, p.x + w);
				y0 = Math.min(y0, p.y - NODE_H / 2); y1 = Math.max(y1, p.y + NODE_H / 2);
			});
			return {pos: out, x0, y0, w: x1 - x0, h: y1 - y0};
		}

		// each component as rings around its core (ellipses: nodes are wider than tall), components side by side,
		// isolated nodes in rows below
		function placeRadial(G, widthOf) {
			const pos = {};
			let left = LAYOUT_M, bottom = LAYOUT_M;
			G.comps.forEach((rows) => {
				const ang = {}, local = {};
				let rx = 0, ry = 0, outer = 0;
				rows.forEach((ring, ri) => {
					const maxW = Math.max(...ring.map(widthOf));
					// room for the ring's nodes side by side (top/bottom) and stacked (left/right), and at least one link
					// length with its labels outside the previous ring
					const fit = ring.length > 1 ? ring.length * (maxW + 40) / (2 * Math.PI) : 0;
					rx = ri ? Math.max(rx + 220, fit) : fit;
					ry = ri ? Math.max(ry + 150, fit * 0.6) : fit * 0.6;
					// order by the mean angle of the neighbors in the inner ring, then spread evenly
					const ideal = {};
					ring.forEach((n, k) => {
						const inner = [...G.adj[n]].filter((x) => x in ang);
						if (!inner.length) { ideal[n] = -Math.PI / 2 + 2 * Math.PI * k / ring.length; return; }
						const sx = inner.reduce((s, x) => s + Math.cos(ang[x]), 0), sy = inner.reduce((s, x) => s + Math.sin(ang[x]), 0);
						ideal[n] = Math.atan2(sy, sx);
					});
					const sorted = ring.slice().sort((a, b) => ideal[a] - ideal[b]);
					const step = 2 * Math.PI / ring.length;
					// rotation that keeps the nodes closest to their ideal angles
					const sx = sorted.reduce((s, n, k) => s + Math.cos(ideal[n] - k * step), 0);
					const sy = sorted.reduce((s, n, k) => s + Math.sin(ideal[n] - k * step), 0);
					const rot = ring.length > 1 ? Math.atan2(sy, sx) : (ri ? ideal[ring[0]] : 0);
					sorted.forEach((n, k) => {
						ang[n] = rot + k * step;
						local[n] = {x: rx * Math.cos(ang[n]), y: ry * Math.sin(ang[n])};
					});
					outer = Math.max(outer, rx + maxW / 2);
				});
				const outerY = Math.max(...Object.values(local).map((p) => Math.abs(p.y))) + NODE_H;
				Object.keys(local).forEach((n) => { pos[n] = snapPos(left + outer + local[n].x, LAYOUT_M + outerY + local[n].y); });
				left += 2 * outer + 120;
				bottom = Math.max(bottom, LAYOUT_M + 2 * outerY);
			});
			placeRows(G.isolated, widthOf, LAYOUT_M, bottom + 80, 8, pos);
			return pos;
		}

		// all nodes in a grid: core first, then layer by layer (neighbors stay close), isolated nodes last
		function placeGrid(G, widthOf) {
			const order = [];
			G.comps.forEach((rows) => rows.forEach((r) => order.push(...r)));
			order.push(...G.isolated);
			const pos = {};
			placeRows(order, widthOf, LAYOUT_M, LAYOUT_M, Math.max(3, Math.round(Math.sqrt(order.length * 1.6))), pos);
			return pos;
		}

		function placeRows(ids, widthOf, x0, y0, perRow, pos) {
			if (!ids.length) return;
			const cell = Math.max(...ids.map(widthOf)) + 60;
			ids.forEach((n, i) => { pos[n] = snapPos(x0 + cell / 2 + (i % perRow) * cell, y0 + Math.floor(i / perRow) * (NODE_H + 72)); });
		}

		// style: settings.arrange / l3_arrange (tb, lr, radial, grid; labels in ARRANGES of linklens_map_edit.js)
		function arrangeLayout(style, ids, edges, infraSet, widthOf) {
			const G = layerGraph(ids, edges, infraSet);
			if (style === 'radial') return placeRadial(G, widthOf);
			if (style === 'grid') return placeGrid(G, widthOf);
			return placeTree(G, widthOf, style !== 'lr');
		}

		// positions of the LLDP nodes that the layout does not place
		/**
		 * The map data shown: the devices / lines inferred from the MAC address tables only with the display setting
		 * "mac" (the server sends them when asked: "mac" in the map data)
		 */
		function shown() {
			const d = st.data;
			if (st.mode === 'l3') return shownL3();
			if (st.layout.settings.mac) return d;
			return {nodes: d.nodes.filter((n) => !n.inferred), links: d.links.filter((l) => !l.inferred)};
		}

		/**
		 * The L3 view (data "l3"): the subnets and the routers / L3 switches (addresses in two subnets or more), the
		 * devices joined to a router directly (a /30 or /31 of two devices: e.g. the provider's router of an Internet
		 * line), with l3hosts also the other devices in one subnet; subnets without a device shown are left out.
		 */
		function shownL3() {
			const g = st.data.l3 || {nodes: [], links: []};
			const ids = new Set(g.nodes.filter((n) => n.kind === 'net' || n.routes || st.l3hosts).map((n) => n.id));
			const byId = new Map(g.nodes.map((n) => [n.id, n]));
			const router = (id) => !!(byId.get(id) && byId.get(id).routes);
			g.links.forEach((l) => {
				const a = byId.get(l.a), b = byId.get(l.b), direct = a && b && a.kind !== 'net' && b.kind !== 'net';
				if (direct && router(l.a)) ids.add(l.b);
				if (direct && router(l.b)) ids.add(l.a);
			});
			const links = g.links.filter((l) => ids.has(l.a) && ids.has(l.b));
			const used = new Set(links.flatMap((l) => [l.a, l.b]));
			return {nodes: g.nodes.filter((n) => ids.has(n.id) && (n.kind !== 'net' || used.has(n.id))), links};
		}

		// the view of the toolbar is shown (data asked for again when the L3 view has no data yet)
		function setMode(mode) {
			mode = mode === 'l3' ? 'l3' : 'l2';
			if (mode === st.mode) return;
			st.mode = mode;
			st.sel = null;
			hook('modeChanged');
			st.ctx.helpers.hideTip();
			if (st.data) { computeAutoPos(); draw(); }
			updateBars();  // the editor's palette shown / hidden: fitted after it
			if (st.data) fit();
			ensureL3();
		}

		function ensureL3() {
			if (st.mode === 'l3' && st.data && !st.data.l3 && st.ctx && st.ctx.reload) st.ctx.reload();
		}

		// display name / second line of a node of the map data (subnet: its VLAN with the name, else its devices)
		const dataLabel = (n) => (n.kind === 'macgroup' ? tr('{n} devices', {n: n.count}) : n.label);
		const dataSub = (n) => (n.kind === 'macgroup' ? tr('MAC address table')
			: n.kind === 'net' ? (n.vlan != null ? ('VLAN ' + n.vlan + (vlanName(n.vlan) ? ' ' + vlanName(n.vlan) : ''))
				: tr('{n} devices', {n: n.count}))
			: n.kind === 'mac' ? (n.ip ? n.mac : '') : n.ip || (n.kind === 'ext' ? tr('Not in Zabbix') : ''));

		// ---------------------------------------------------------------- VLANs
		// Ranges of VLAN IDs as the template writes them ("10,20,30-40") as spans [[from, to], ...] in ascending order
		// that neither overlap nor touch, within 1 to VLAN_MAX; at most VLAN_MAX ranges are read (the text is data of
		// the device: its size must not decide the work). As LinkLensRepository::vlanSpans().
		function vlanSpans(ranges) {
			const spans = [];
			String(ranges == null ? '' : ranges).split(',', VLAN_MAX).forEach((r) => {
				const m = r.match(/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/);
				if (!m) return;
				const from = Math.max(1, +m[1]), to = Math.min(m[2] ? +m[2] : +m[1], VLAN_MAX);
				if (from <= to) spans.push([from, to]);
			});
			spans.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
			const out = [];
			spans.forEach(([from, to]) => {
				const last = out[out.length - 1];
				if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
				else out.push([from, to]);
			});
			return out;
		}
		// the VLAN IDs of ranges: each once, ascending
		function vlanIds(ranges) {
			const out = [];
			vlanSpans(ranges).forEach(([from, to]) => { for (let v = from; v <= to; v++) out.push(v); });
			return out;
		}
		const inRanges = (ranges, v) => vlanSpans(ranges).some(([from, to]) => from <= v && v <= to);

		// name of a VLAN from the switches (the first that names it), '' without
		function vlanName(v) {
			for (const h of (st.data && st.data.hosts) || []) {
				const n = h.vlan_names && h.vlan_names[v];
				if (n) return String(n);
			}
			return '';
		}

		// the VLANs of the map: of the switches' ports and of the ends of the lines, sorted
		function vlanChoices() {
			const set = new Set(), d = st.data || {};
			(d.hosts || []).forEach((h) => vlanIds(h.vlans).forEach((v) => set.add(v)));
			(d.links || []).forEach((l) => {
				[l.a_pvid, l.b_pvid].forEach((v) => { if (v != null) set.add(+v); });
				[l.a_tagged, l.b_tagged].forEach((t) => vlanIds(t).forEach((v) => set.add(v)));
			});
			return [...set].filter((v) => v >= 1 && v <= VLAN_MAX).sort((a, b) => a - b);
		}

		// an end of a line in VLAN v: 'u' untagged (PVID), 't' tagged, '' not, null not known
		function vlanEnd(pvid, tagged, v) {
			if (pvid == null && tagged == null) return null;
			if (pvid != null && +pvid === v) return 'u';
			return inRanges(tagged, v) ? 't' : '';
		}

		/**
		 * A line in VLAN v (the ends known): 'u' / 't' carried untagged / tagged, 'mis' only one end has it or one end
		 * tagged and the other untagged, '' not carried (or not known)
		 */
		function vlanOfLink(src, v) {
			if (!src) return '';
			const ends = [vlanEnd(src.a_pvid, src.a_tagged, v), vlanEnd(src.b_pvid, src.b_tagged, v)].filter((e) => e !== null);
			const on = ends.filter((e) => e !== '');
			if (!on.length) return '';
			if (on.length < ends.length || new Set(on).size > 1) return 'mis';
			return on[0];
		}

		/** Devices / lines of the VLAN shown (st.vlan): {nodes: Set, links: Map id => state}, null without. */
		function vlanView(W) {
			const v = st.vlan;
			if (st.mode !== 'l2' || v == null) return null;
			const nodes = new Set(), links = new Map();
			(st.data.hosts || []).forEach((h) => { if (inRanges(h.vlans, v)) nodes.add('h:' + h.hostid); });
			W.links.forEach((l) => {
				const s = l.auto ? vlanOfLink(l.src, v) : '';
				if (!s) return;
				links.set(l.id, s);
				nodes.add(l.a); nodes.add(l.b);
			});
			return {nodes, links};
		}

		// the display setting "mac" is on but the map data came without them: ask for the data again
		function ensureMac() {
			if (st.layout.settings.mac && st.data && !st.data.mac && st.ctx && st.ctx.reload) st.ctx.reload();
		}

		function computeAutoPos() {
			const d = shown(), L = st.layout;
			const ids = d.nodes.map((n) => n.id);
			const edges = d.links.map((l) => [l.a, l.b]);
			const byId = {};
			d.nodes.forEach((n) => { byId[n.id] = n; });
			const widthOf = (id) => nodeW({label: (L.nodes[id] && L.nodes[id].label) || dataLabel(byId[id]) || '?',
				sub: dataSub(byId[id])});
			const l3 = st.mode === 'l3';
			// L3: the routers with most subnets are the core, their subnets the next layer, and so on
			const base = arrangeLayout(l3 ? L.settings.l3_arrange : L.settings.arrange, ids, edges,
				new Set(d.nodes.filter(l3 ? (n) => n.routes || n.kind === 'net' : isInfra).map((n) => n.id)), widthOf);
			// positions saved in the layout: of the view shown (the L3 view has its own)
			const P = l3 ? L.l3_nodes : L.nodes;
			const saved = (id) => P[id] && P[id].x != null;
			if (!ids.some(saved)) { st.autoPos = base; return; }
			// new nodes: put them next to an already placed neighbor, else below everything
			const pos = {}, used = {};
			let maxY = -Infinity, minX = Infinity;
			ids.filter(saved).forEach((id) => { maxY = Math.max(maxY, P[id].y); minX = Math.min(minX, P[id].x); });
			let spare = 0;
			ids.filter((id) => !saved(id)).forEach((id) => {
				const nb = edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => a === id ? b : a).find(saved);
				if (nb) {
					const k = used[nb] = (used[nb] || 0) + 1;
					pos[id] = {x: P[nb].x + ((k - 1) % 5 - 2) * 150, y: P[nb].y + 140 + Math.floor((k - 1) / 5) * 80};
				}
				else {
					pos[id] = {x: minX + (spare % 8) * 180, y: maxY + 180 + Math.floor(spare / 8) * 100};
					spare++;
				}
			});
			st.autoPos = pos;
		}

		// ---------------------------------------------------------------- world model (map data + layout)
		// hosts of the map data by hostid (built by setData())
		function hostProblem(hostid) {
			const h = st.hostIdx && st.hostIdx.get(String(hostid));
			return !!(h && h.problem);
		}

		/**
		 * Zabbix problems of a host: {n, sev, by} (n problems, highest severity sev, by: count per severity) or null.
		 * The map data has them per hostid as counts per severity ("problems"), with the severity names and colors of
		 * the Zabbix settings ("severities").
		 */
		function problemsOf(hostid) {
			const by = hostid != null && st.data.problems ? st.data.problems[hostid] : null;
			if (!Array.isArray(by)) return null;
			const n = by.reduce((s, c) => s + (+c || 0), 0);
			if (!n) return null;
			let sev = 0;
			by.forEach((c, i) => { if (+c) sev = i; });
			return {n, sev, by};
		}

		// hosts in maintenance ("maintenance": hostids), item values of a host ("item_values": [[name, value], ...],
		// dashboard widget), the most severe problems of a host ("problem_list": [[name, severity, acknowledged,
		// suppressed, clock], ...])
		const inMaintenance = (hostid) => hostid != null && Array.isArray(st.data.maintenance) &&
			st.data.maintenance.some((h) => String(h) === String(hostid));
		function itemValuesOf(hostid) {
			const v = hostid != null && st.data.item_values ? st.data.item_values[hostid] : null;
			return Array.isArray(v) && v.length ? v : null;
		}
		function problemListOf(hostid) {
			const v = hostid != null && st.data.problem_list ? st.data.problem_list[hostid] : null;
			return Array.isArray(v) ? v : [];
		}

		const SEVERITY_DEFAULTS = [['Not classified', '#97AAB3'], ['Information', '#7499FF'], ['Warning', '#FFC859'],
			['Average', '#FFA059'], ['High', '#E97659'], ['Disaster', '#E45959']];
		function severity(i) {
			const s = (st.data.severities || [])[i] || {};
			const d = SEVERITY_DEFAULTS[i] || SEVERITY_DEFAULTS[0];
			return {name: s.name || d[0], color: /^#[0-9a-fA-F]{6}$/.test(s.color || '') ? s.color : d[1]};
		}

		// dark or white text on a severity color
		function inkOn(hex) {
			const v = parseInt(hex.slice(1), 16), r = v >> 16, g = (v >> 8) & 255, b = v & 255;
			return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#1f2328' : '#fff';
		}

		// metrics of a port that a hand-drawn line is bound to: sent with the map data ("bound", see bindings())
		function findPort(hostid, ifindex) {
			return (st.data.bound && st.data.bound[hostid + ':' + ifindex]) || null;
		}

		// "hostid:ifindex" of every bound line: the map data is requested with these
		function bindings() {
			return st.layout.custom_links.filter((c) => c.bind).map((c) => c.bind.hostid + ':' + c.bind.ifindex);
		}

		// a binding whose metrics are not in the map data yet (layout loaded, line just bound): ask for the data again
		function ensureBound() {
			const bound = st.data && st.data.bound ? st.data.bound : {};
			if (bindings().some((k) => !(k in bound)) && st.ctx && st.ctx.reload) st.ctx.reload();
		}

		// metrics of an LLDP link or a bound port
		const metricOf = (p) => ({in: p.in_bps, out: p.out_bps, util: p.util, speed: p.speed, oper: p.oper, problem: p.problem});

		/**
		 * Nodes and links to draw: the LLDP devices / links of the map data with the layout's overrides (position, label,
		 * icon, color, hidden, bend, ...), and the devices / lines added by hand.
		 */
		function world(mode) {
			if ((mode || st.mode) === 'l3') return worldL3();
			const L = st.layout, nodes = {}, links = [], D = shown();
			D.nodes.forEach((n) => {
				const o = L.nodes[n.id] || {};
				const p = o.x != null ? o : (st.autoPos[n.id] || {x: 0, y: 0});
				nodes[n.id] = {
					id: n.id, auto: true, src: n, type: o.icon || autoType(n),
					label: o.label || dataLabel(n) || '?',
					sub: dataSub(n),
					color: o.color || '', x: p.x, y: p.y, hidden: !!o.hidden,
					cls: n.kind === 'host' ? (n.in_scope ? 'pmx-in' : 'pmx-out') : 'pmx-ext',
					problem: n.kind === 'host' && hostProblem(n.hostid),
					prob: n.kind === 'host' ? problemsOf(n.hostid) : null,
					isNew: !!(st.knownIds && !st.knownIds.has(n.id)),
					hostid: n.kind === 'host' ? n.hostid : null,
					maint: n.kind === 'host' && inMaintenance(n.hostid),
					values: n.kind === 'host' ? itemValuesOf(n.hostid) : null,
					url: o.url || null, goto: o.goto || null
				};
			});
			L.custom_nodes.forEach((c) => {
				nodes[c.id] = Object.assign({}, c, {
					auto: false, cls: 'pmx-custom', label: c.label || tr(TYPES[c.type || 'other'].label),
					problem: c.hostid ? hostProblem(c.hostid) : false,
					prob: c.hostid ? problemsOf(c.hostid) : null,
					maint: !!c.hostid && inMaintenance(c.hostid),
					values: c.hostid ? itemValuesOf(c.hostid) : null
				});
			});
			D.links.forEach((l) => {
				const o = L.links[l.id] || {};
				links.push({
					id: l.id, auto: true, src: l, a: l.a, b: l.b, hidden: !!o.hidden, bend: o.bend,
					color: o.color || '', style: o.style || 'solid', width: o.width || 0, label: o.label || '',
					pa: l.a_port, pb: l.b_port, metric: metricOf(l)
				});
			});
			L.custom_links.forEach((c) => {
				const b = c.bind ? findPort(c.bind.hostid, c.bind.ifindex) : null;
				// the bound port belongs to the start of the line, unless only the end is (bound to) its host
				const ofHost = (id) => !!c.bind && !!nodes[id] && String(nodes[id].hostid || '') === String(c.bind.hostid);
				links.push(Object.assign({}, c, {auto: false, metric: b ? metricOf(b) : null, pa: c.pa || (b ? b.name : ''),
					pb: c.pb || '', metricAtB: !ofHost(c.a) && ofHost(c.b)}));
			});
			parallel(nodes, links);
			return {nodes, links};
		}

		/**
		 * The L3 view: subnets and devices of the data "l3", at their positions of the L3 view (l3_nodes / l3_links of
		 * the layout), else placed automatically (the positions, hidden devices and the items drawn by hand of the
		 * layout are of the physical view); names, icons and colors of the layout. The
		 * lines carry no metrics. Line to a subnet: the device's address (with the interface unless it is the VLAN
		 * interface of the subnet's VLAN) at the subnet end, where the lines of a router with many subnets spread
		 * out; /30 or /31 between two devices: the subnet on the line, the addresses at the ends.
		 */
		function worldL3() {
			const L = st.layout, nodes = {}, links = [], D = shown();
			D.nodes.forEach((n) => {
				const o = n.kind === 'net' ? {} : (L.nodes[n.id] || {});
				const q = L.l3_nodes[n.id];
				const p = q && q.x != null ? q : st.autoPos[n.id] || {x: 0, y: 0};
				nodes[n.id] = {
					id: n.id, auto: true, src: n, type: o.icon || (n.kind === 'net' ? 'net' : n.routes ? 'router' : autoType(n)),
					label: o.label || dataLabel(n) || '?', sub: dataSub(n), color: o.color || '', x: p.x, y: p.y,
					hidden: false, cls: n.kind === 'net' ? 'pmx-in pmx-net' : n.kind === 'host' ? (n.in_scope ? 'pmx-in' : 'pmx-out') : 'pmx-ext',
					problem: n.kind === 'host' && hostProblem(n.hostid), prob: n.kind === 'host' ? problemsOf(n.hostid) : null,
					isNew: false, hostid: n.kind === 'host' ? n.hostid : null, maint: n.kind === 'host' && inMaintenance(n.hostid),
					values: n.kind === 'host' ? itemValuesOf(n.hostid) : null, url: o.url || null, goto: o.goto || null
				};
			});
			const end = (port, ip, cidr, vlan) => [vlan != null && interfaceVlan(port) === vlan ? '' : port, shortIp(ip, cidr)]
				.filter((x) => x).join(' ');
			D.links.forEach((l) => {
				const net = nodes[l.b] && nodes[l.b].src.kind === 'net' ? nodes[l.b].src : null;
				links.push({
					id: l.id, auto: true, src: l, a: l.a, b: l.b, hidden: false, color: '', style: 'solid', width: 3,
					label: net ? '' : l.cidr, pa: net ? '' : end(l.a_port, l.a_ip, l.cidr),
					pb: net ? end(l.a_port, l.a_ip, l.cidr, net.vlan) : end(l.b_port, l.b_ip, l.cidr), metric: null,
					bend: L.l3_links[l.id] && L.l3_links[l.id].bend != null ? L.l3_links[l.id].bend : null
				});
			});
			parallel(nodes, links);
			return {nodes, links};
		}

		// VLAN ID in the name of a VLAN interface (Vlan10, Vl10, Vlanif10, Vlan-interface10, irb.10, ve 10, BVI10), else
		// null. As LinkLensRepository::interfaceVlan().
		function interfaceVlan(name) {
			const m = String(name || '').trim().match(/^(?:vlan(?:if|-interface)?|vl|irb|ve|bvi)[\s.-]*(\d{1,4})$/i);
			return m && +m[1] >= 1 && +m[1] <= 4094 ? +m[1] : null;
		}

		// addresses in a subnet of /24 or longer as their last octet (".1, .2"), else as they are
		function shortIp(ips, cidr) {
			if (!ips) return '';
			const len = +String(cidr || '').split('/')[1];
			return len >= 24 ? String(ips).split(', ').map((ip) => '.' + ip.split('.')[3]).join(', ') : String(ips);
		}

		// default offsets for parallel links; links to a hidden device are skipped
		function parallel(nodes, links) {
			const groups = {};
			links.forEach((l) => {
				if (l.hidden || !nodes[l.a] || !nodes[l.b] || nodes[l.a].hidden || nodes[l.b].hidden) { l.skip = true; return; }
				const k = [l.a, l.b].sort().join('|');
				(groups[k] = groups[k] || []).push(l);
			});
			Object.values(groups).forEach((g) => g.forEach((l, i) => {
				if (l.bend == null) {
					const sign = l.a < l.b ? 1 : -1;
					l.bendEff = ((i - (g.length - 1) / 2) * 26 + (g.length === 1 ? 14 : 0)) * sign;
				}
				else l.bendEff = l.bend;
			}));
		}

		function nodeW(n) {
			return Math.max(118, Math.min(220, Math.max(textW(trunc(n.label, 22), 12.5), textW(n.sub, 10)) + 62));
		}

		// size of a note on the map (w, h); bw, bh: its natural size (from the text), drawn scaled by k (note.scale)
		function noteSize(n) {
			const lines = wrapLines(n.text || '');
			const bw = Math.max(130, Math.min(280, Math.max(...lines.map((l) => textW(l, 12))) + 28)), bh = lines.length * 17 + 24;
			const k = n.scale || 1;
			return {w: bw * k, h: bh * k, bw, bh, k, lines};
		}

		function wrapLines(text) {
			const out = [];
			String(text || ' ').split('\n').forEach((line) => {
				let cur = '';
				for (const ch of line) {
					if (textW(cur + ch, 12) > 250) { out.push(cur); cur = ''; }
					cur += ch;
				}
				out.push(cur);
			});
			return out.slice(0, 20);
		}

		// bounding box of everything drawn (world coordinates), null when empty
		function bbox(W) {
			const xs = [], ys = [];
			Object.values(W.nodes).forEach((n) => {
				if (n.hidden) return;
				const w = nodeW(n);
				xs.push(n.x - w / 2, n.x + w / 2); ys.push(n.y - NODE_H / 2 - 12, n.y + NODE_H / 2);
			});
			const own = st.mode !== 'l3';  // areas, notes, background: of the physical view
			if (own) st.layout.areas.forEach((a) => { xs.push(a.x, a.x + a.w); ys.push(a.y - 16, a.y + a.h); });
			if (own) st.layout.notes.forEach((n) => { const s = noteSize(n); xs.push(n.x, n.x + s.w); ys.push(n.y, n.y + s.h); });
			const B = own && st.layout.background;
			if (B) { xs.push(B.x, B.x + B.w); ys.push(B.y, B.y + B.h); }
			if (!xs.length) return null;
			return {x: Math.min(...xs) - 50, y: Math.min(...ys) - 50, w: Math.max(...xs) - Math.min(...xs) + 100,
				h: Math.max(...ys) - Math.min(...ys) + 100};
		}

		// quadratic curve helpers (bend = offset of curve midpoint along the normal)
		function geom(a, b, bend) {
			const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
			const nx = -dy / len, ny = dx / len;
			const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
			const c = {x: mx + nx * bend * 2, y: my + ny * bend * 2};
			const at = (t) => ({
				x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
				y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y
			});
			return {d: `M${a.x} ${a.y}Q${c.x} ${c.y} ${b.x} ${b.y}`, at, nx, ny, mx, my, len};
		}

		// ---------------------------------------------------------------- label placement
		// Grid index of placed rectangles {x1, y1, x2, y2}; cost() = area of a rectangle covered by placed ones.
		function rectIndex() {
			const C = 80, cells = new Map();
			const keys = (r) => {
				const out = [];
				for (let gx = Math.floor(r.x1 / C); gx <= Math.floor(r.x2 / C); gx++) {
					for (let gy = Math.floor(r.y1 / C); gy <= Math.floor(r.y2 / C); gy++) out.push(gx + ',' + gy);
				}
				return out;
			};
			return {
				add(r) {
					keys(r).forEach((k) => { if (!cells.has(k)) cells.set(k, []); cells.get(k).push(r); });
				},
				cost(r) {
					const seen = new Set();
					let c = 0;
					keys(r).forEach((k) => (cells.get(k) || []).forEach((o) => {
						if (seen.has(o)) return;
						seen.add(o);
						const w = Math.min(r.x2, o.x2) - Math.max(r.x1, o.x1), h = Math.min(r.y2, o.y2) - Math.max(r.y1, o.y1);
						if (w > 0 && h > 0) c += w * h;
					}));
					return c;
				}
			};
		}

		// first candidate {x, y} whose w x h box is free, else (unless freeOnly) the one overlapping least;
		// the chosen box is indexed
		function pickSpot(idx, cands, w, h, freeOnly) {
			let best = null;
			for (const p of cands) {
				const r = {x1: p.x - w / 2, y1: p.y - h / 2, x2: p.x + w / 2, y2: p.y + h / 2};
				const cost = idx.cost(r);
				if (!best || cost < best.cost) best = {p, r, cost};
				if (!cost) break;
			}
			if (!best || (freeOnly && best.cost)) return null;
			idx.add(best.r);
			return best.p;
		}

		/**
		 * Positions of the traffic pills and port names along each link: pills near the middle, port names just outside
		 * the end nodes, each at the first spot that covers no node and no label placed before. A pill that finds no free
		 * spot goes where it overlaps least; such a port name is left out (it is still in the link tooltip).
		 */
		function placeLabels(W, items, ports) {
			const idx = rectIndex();
			const boxes = {};
			Object.values(W.nodes).forEach((n) => {
				if (n.hidden) return;
				const w = nodeW(n) / 2 + 4, h = NODE_H / 2 + 4;
				idx.add(boxes[n.id] = {x1: n.x - w, y1: n.y - h, x2: n.x + w, y2: n.y + h});
			});
			const inside = (p, r) => p.x > r.x1 && p.x < r.x2 && p.y > r.y1 && p.y < r.y2;
			const MID = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82];
			items.forEach((it) => {
				if (!it.pill) return;
				it.pillAt = pickSpot(idx, MID.map((t) => it.g.at(t)), textW(it.pill, 10) + 20, 20) || it.g.at(0.5);
			});
			if (!ports) return;
			items.forEach((it) => {
				const g = it.g, dt = 14 / g.len;
				[['portA', it.l.pa, it.a, 1], ['portB', it.l.pb, it.b, -1]].forEach(([key, name, node, dir]) => {
					if (!name) return;
					// leave the node box, then try spots further along the link (up to the middle)
					const box = boxes[node.id];
					let t = dir > 0 ? 0 : 1;
					while (Math.abs(t - (dir > 0 ? 0 : 1)) < 0.5 && inside(g.at(t), box)) t += dir * 0.02;
					const cands = [];
					for (let k = 1; k <= 16; k++) {
						const tt = t + dir * k * dt;
						if (dir > 0 ? tt >= 0.45 : tt <= 0.55) break;
						cands.push(g.at(tt));
					}
					const text = trunc(name, 18);
					const p = pickSpot(idx, cands, textW(text, 9.5) + 8, 13, true);
					if (p) it[key] = {x: p.x, y: p.y, text};
				});
			});
		}

		// ---------------------------------------------------------------- mount / toolbar
		function mount(container, ctx) {
			st.ctx = ctx;
			injectStyle('pmx-style', CSS);
			container.innerHTML = '';
			const root = document.createElement('div');
			root.className = 'pmx' + (opt.fill ? ' pmx-fill' : '');
			container.appendChild(root);
			st.root = root;
			st.mounted = true;
			st.max = false;
			st.hoverId = null;
			if (opt.toolbar) buildBars();
			buildStage();
			hook('mount');
			setData(ctx.data, true);
		}

		const isActive = () => !!(st.mounted && st.root && st.root.isConnected);

		function buildBars() {
			const r = st.root;
			const bar = document.createElement('div');
			bar.className = 'pmx-bar pmx-bar-main';
			// right end: display settings (popover with the legend), [editor: image, more,] device search; the editor
			// puts the layout and edit controls at the left. "Fit to view" is with the zoom buttons on the map.
			// view: physical (L2) with a VLAN highlighted, or L3
			bar.innerHTML = `<span class="pmx-grp pmx-grp-view"><span class="pmx-vseg" role="group" aria-label="L2 / L3">
					<button class="pmx-pill" data-a="mode-l2">${tr('Physical (L2)')}</button>
					<button class="pmx-pill" data-a="mode-l3">${tr('IP (L3)')}</button></span>
				<select class="pmx-sel-label pmx-sel-vlan" data-a="vlan" aria-label="VLAN"></select></span>
				<span class="pmx-grp pmx-grp-end">
				<span class="pmx-dd"><button class="pmx-pill" data-a="view" aria-haspopup="true" aria-expanded="false">${I.eye}${tr('Display')} ▾</button>
				<div class="pmx-pop pmx-pop-view" hidden>
					<label class="pmx-chk"><input type="checkbox" data-s="ports">${tr('Port names')}</label>
					<div class="pmx-pop-row"><span class="pmx-lbl">${tr('Traffic labels')}</span><select class="pmx-sel-label" data-a="label">
						<option value="">${tr('None')}</option><option value="traffic">${tr('Traffic (bps)')}</option>
						<option value="util">${tr('Bandwidth utilization (%)')}</option></select></div>
					<label class="pmx-chk"><input type="checkbox" data-s="flow">${tr('Flow animation')}</label>
					<label class="pmx-chk"><input type="checkbox" data-s="mac">${tr('Devices from the MAC address table')}</label>
					<label class="pmx-chk" data-l3-only><input type="checkbox" data-v="l3hosts">${tr('L3: also show devices other than routers')}</label>
					<div class="pmx-legend"></div>
				</div></span>
				<span class="pmx-find"><span class="pmx-find-n"></span><input type="search" class="pmx-search"
					placeholder="${esc(tr('Find a device (name / IP)'))}" aria-label="${esc(tr('Find a device (name / IP)'))}"></span></span>`;
			r.append(bar);
			const view = bar.querySelector('.pmx-pop-view');

			document.removeEventListener('pointerdown', onDocDown, true);
			document.addEventListener('pointerdown', onDocDown, true);
			r.addEventListener('click', (e) => {
				const b = e.target.closest('[data-a]');
				if (b && b.tagName !== 'SELECT' && actions[b.dataset.a]) actions[b.dataset.a](b);
			});
			// display settings (part of the layout settings, saved with a layout); traffic labels: none / bps / %
			// (settings.traffic + settings.util, booleans like the other settings)
			view.querySelector('[data-a=label]').addEventListener('change', (e) => {
				st.layout.settings.traffic = e.target.value !== '';
				st.layout.settings.util = e.target.value === 'util';
				draw(); updateBars();
			});
			view.querySelectorAll('input[data-s]').forEach((c) => c.addEventListener('change', () => {
				st.layout.settings[c.dataset.s] = c.checked;
				if (c.dataset.s === 'mac') { computeAutoPos(); ensureMac(); }  // devices shown / hidden
				draw(); updateBars();
			}));
			actions['mode-l2'] = () => setMode('l2');
			actions['mode-l3'] = () => setMode('l3');
			bar.querySelector('[data-a=vlan]').addEventListener('change', (e) => {
				st.vlan = e.target.value === '' ? null : +e.target.value;
				draw(); updateBars();
			});
			view.querySelector('input[data-v=l3hosts]').addEventListener('change', (e) => {
				st.l3hosts = e.target.checked;
				if (st.mode === 'l3') { computeAutoPos(); draw(); fit(); }
				updateBars();
			});
			bindSearch(bar.querySelector('.pmx-search'));
		}

		// the VLAN choice: "all" and the VLANs of the map with their names; disabled without VLAN data
		function updateVlanSelect(sel) {
			const list = vlanChoices();
			if (st.vlan != null && !list.includes(st.vlan)) st.vlan = null;
			const key = list.join(',') + '|' + list.map(vlanName).join('|');
			if (sel.dataset.k !== key) {
				sel.dataset.k = key;
				sel.innerHTML = `<option value="">${esc(list.length ? tr('All VLANs') : tr('No VLAN data'))}</option>` +
					list.map((v) => `<option value="${v}">VLAN ${v}${vlanName(v) ? ' ' + esc(trunc(vlanName(v), 24)) : ''}</option>`).join('');
			}
			sel.value = st.vlan == null ? '' : String(st.vlan);
			sel.disabled = !list.length;
			sel.hidden = st.mode !== 'l2';
		}

		// device search: matches highlighted as they are typed, Enter shows the next one
		function bindSearch(q) {
			q.value = st.query;
			q.addEventListener('input', () => find(q.value, false));
			q.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') { e.preventDefault(); find(q.value, true, e.shiftKey ? -1 : 1); }
				else if (e.key === 'Escape') { q.value = ''; find('', false); }
			});
		}

		const searchHtml = () => `<span class="pmx-find"><input type="search" class="pmx-search"
			placeholder="${esc(tr('Find a device (name / IP)'))}" aria-label="${esc(tr('Find a device (name / IP)'))}"><span class="pmx-find-n"></span></span>`;

		// legend of the lines: colors (the utilization scale of the front panel legend), width, dotted; the period of
		// the traffic (widget)
		function legendHtml() {
			const dot = (c) => `<span style="color:${c}">●</span>`;
			// L3 view: none (the lines carry no metrics; subnets, VLANs and addresses are written on the map)
			if (st.mode === 'l3') return '';
			const vl = st.vlan == null ? '' : `<div class="pmx-legend-th">${esc('VLAN ' + st.vlan + (vlanName(st.vlan) ? ' ' + vlanName(st.vlan) : ''))}: ` +
				tr('faded = not in this VLAN / {mis} = VLAN mismatch (only one end, or tagged at one end and untagged at the other)',
					{mis: dot(VLAN_MISMATCH)}) + '</div>';
			return vl + tr('Line color = bandwidth utilization ({low} low {mid} medium {high} high) / width = speed / dotted = problem or down',
				{low: dot(UTIL_GREEN), mid: dot(UTIL_YELLOW), high: dot(UTIL_RED)}) +
				`<div class="pmx-legend-th">${UTIL_STEPS.map((u) => `${dot(utilRgb(u))} ${u}%`).join(' ')}</div>` +
				(st.opts.period ? `<div class="pmx-ov-period">${esc(st.opts.period)}</div>` : '');
		}

		/**
		 * Overlays of a map without toolbar (dashboard widget, setOptions()): back to the previous layout and device
		 * search at the top left, the legend at the bottom left.
		 */
		function updateOverlays() {
			if (!st.stage) return;
			let ov = st.stage.querySelector('.pmx-ov');
			const O = st.opts, want = !!(O.search || O.back);
			if (ov && (!want || ov.dataset.k !== (O.search ? 's' : '') + (O.back ? 'b' + O.back.label : ''))) { ov.remove(); ov = null; }
			if (want && !ov) {
				ov = document.createElement('div');
				ov.className = 'pmx-ov';
				ov.dataset.k = (O.search ? 's' : '') + (O.back ? 'b' + O.back.label : '');
				ov.innerHTML = (O.back ? `<button class="pmx-pill" data-ov="back">← ${esc(trunc(O.back.label || tr('Back'), 30))}</button>` : '') +
					(O.search ? searchHtml() : '');
				st.stage.appendChild(ov);
				const b = ov.querySelector('[data-ov=back]');
				if (b) b.addEventListener('click', () => O.back && O.back.run());
				const q = ov.querySelector('.pmx-search');
				if (q) bindSearch(q);
			}
			let lg = st.stage.querySelector('.pmx-ov-legend');
			if (!O.legend) { if (lg) lg.remove(); }
			else {
				if (!lg) {
					lg = document.createElement('div');
					lg.className = 'pmx-ov-legend';
					st.stage.appendChild(lg);
				}
				lg.innerHTML = legendHtml();
			}
		}

		// display settings popover: closed by a click outside it, Esc or the button
		const popOpen = () => !!(st.root && st.root.querySelector('.pmx-pop-view:not([hidden])'));
		function showPop(on) {
			const p = st.root && st.root.querySelector('.pmx-pop-view');
			if (!p) return;
			p.hidden = !on;
			st.root.querySelector('[data-a=view]').setAttribute('aria-expanded', String(!!on));
		}
		function onDocDown(e) {
			if (isActive() && popOpen() && !(e.target.closest && e.target.closest('.pmx-dd'))) showPop(false);
		}

		// ---------------------------------------------------------------- search / focus
		/**
		 * Device search: the devices whose name, address or host name contain q (case-insensitive) are highlighted
		 * and the others faded; go: center the next (step 1) or previous (-1) match.
		 */
		function find(q, go, step) {
			st.query = String(q || '').trim();
			const ql = st.query.toLowerCase();
			st.found = !ql || !st.W ? [] : Object.values(st.W.nodes).filter((n) => !n.hidden && [n.label, n.sub,
				n.src && n.src.host, n.src && n.src.label].some((v) => v && String(v).toLowerCase().includes(ql))).map((n) => n.id);
			if (!go) st.foundAt = -1;
			else if (st.found.length) {
				st.foundAt = (st.foundAt + (step || 1) + st.found.length) % st.found.length;
				centerOn(st.found[st.foundAt]);
			}
			applyFocus();
		}

		// devices of the highlighted hosts (setHighlight())
		function markedIds() {
			if (!st.markHosts.length || !st.W) return [];
			const set = new Set(st.markHosts.map(String));
			return Object.values(st.W.nodes).filter((n) => !n.hidden && n.hostid != null && set.has(String(n.hostid))).map((n) => n.id);
		}

		// center a device in the view, zoomed in to at least 100 %
		function centerOn(id) {
			const n = st.W && st.W.nodes[id];
			if (!n) return;
			const r = st.svg.getBoundingClientRect(), z = Math.max(1, (st.view || {z: 1}).z);
			st.view = {z, x: r.width / 2 - n.x * z, y: r.height / 2 - n.y * z};
			st.autoFit = false;
			applyView();
		}

		/**
		 * Highlight without redrawing: the search matches, else the device under the pointer with its lines and
		 * neighbors; the rest of the map is faded. Class names only (elements of the last draw()).
		 */
		function applyFocus() {
			if (!st.mounted || !st.W) return;
			const on = new Set();
			const searching = !!st.query, marked = !searching && !st.hoverId ? markedIds() : [];
			if (searching) st.found.forEach((id) => on.add('node|' + id));
			else if (marked.length) marked.forEach((id) => on.add('node|' + id));
			else if (st.hoverId && st.W.nodes[st.hoverId] && !hook('editing')) {
				on.add('node|' + st.hoverId);
				st.W.links.forEach((l) => {
					if (l.skip || (l.a !== st.hoverId && l.b !== st.hoverId)) return;
					on.add('link|' + l.id); on.add('node|' + l.a); on.add('node|' + l.b);
				});
			}
			st.svg.classList.toggle('pmx-dim', on.size > 0);
			st.svg.querySelectorAll('.pmx-node,.pmx-link').forEach((el) => {
				const k = el.dataset.kind + '|' + el.dataset.id;
				el.classList.toggle('pmx-on', on.has(k));
				el.classList.toggle('pmx-found', (searching || marked.length > 0) && on.has(k));
			});
			const cnt = st.root.querySelector('.pmx-find-n');
			if (cnt) {
				cnt.textContent = !searching ? '' : st.found.length ? (st.foundAt >= 0 ? st.foundAt + 1 + ' / ' : '') + st.found.length : '0';
				cnt.classList.toggle('none', searching && !st.found.length);
			}
		}

		// ---------------------------------------------------------------- full screen
		// The map over the whole browser window (CSS, not the Fullscreen API: the tooltips, menus and dialogs of the
		// page and the Zabbix host menu, attached to <body>, stay visible). Esc leaves it.
		function setMax(on) {
			st.max = !!on;
			if (!st.mounted) return;
			st.root.classList.toggle('pmx-max', st.max);
			const b = st.stage.querySelector('[data-z=max]');
			if (b) {
				b.innerHTML = st.max ? I.unmax : I.max;
				b.title = st.max ? tr('Exit full screen') : tr('Full screen');
			}
			st.ctx.helpers.hideTip();
			requestAnimationFrame(() => { if (st.autoFit) fit(); else applyView(); });
		}

		function onKeyMax(e) {
			if (e.key === 'Escape' && popOpen() && isActive()) { showPop(false); return; }
			if (e.key !== 'Escape' || !st.max || !isActive() || document.querySelector('.pmx-modal-bg')) return;
			if (!/INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || '')) setMax(false);
		}

		// ---------------------------------------------------------------- Zabbix host menu
		// right-click on a device of a Zabbix host: the host menu of the Zabbix frontend (Problems, Latest data,
		// Graphs, Dashboards, Inventory, scripts, ...), opened like a host name link of Zabbix opens it
		function hostMenu(e) {
			if (!zbxMenu()) return;
			const t = hitTarget(e), n = t && t.kind === 'node' && st.W ? st.W.nodes[t.id] : null;
			if (!n || !n.hostid) return;
			e.preventDefault();
			st.ctx.helpers.hideTip();
			let a = st.root.querySelector('.pmx-ctxa');
			if (!a) {
				a = document.createElement('a');
				a.className = 'pmx-ctxa';
				a.setAttribute('aria-hidden', 'true');
				st.root.appendChild(a);
			}
			a.style.left = e.clientX + 'px';
			a.style.top = e.clientY + 'px';
			a.setAttribute('data-menu-popup', JSON.stringify({type: 'host', data: {hostid: String(n.hostid)}}));
			a.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY,
				screenX: e.screenX, screenY: e.screenY, detail: 1, view: window}));
		}

		function updateBars() {
			if (!st.mounted) return;
			const r = st.root, S = st.layout.settings;
			r.querySelectorAll('input[data-s]').forEach((c) => { c.checked = !!S[c.dataset.s]; });
			const label = r.querySelector('[data-a=label]');
			if (label) label.value = !S.traffic ? '' : S.util ? 'util' : 'traffic';
			const lg = r.querySelector('.pmx-pop-view .pmx-legend');
			if (lg) { lg.innerHTML = legendHtml(); lg.hidden = !lg.innerHTML; }
			['l2', 'l3'].forEach((m) => {
				const b = r.querySelector(`[data-a=mode-${m}]`);
				if (b) { b.classList.toggle('on', st.mode === m); b.setAttribute('aria-pressed', String(st.mode === m)); }
			});
			const vs = r.querySelector('[data-a=vlan]');
			if (vs) updateVlanSelect(vs);
			const l3h = r.querySelector('input[data-v=l3hosts]');
			if (l3h) { l3h.checked = st.l3hosts; l3h.closest('[data-l3-only]').hidden = st.mode !== 'l3'; }
			if (!opt.toolbar) updateOverlays();
			hook('updateBars', r);
		}

		function buildStage() {
			const stage = document.createElement('div');
			stage.className = 'pmx-stage';
			// fill: as high as the container (CSS), else as the window minus the page header and the toolbars
			const H = opt.fill ? '' : ` height="${Math.max(520, window.innerHeight - 300)}"`;
			// ids of the pattern / filter: unique per map (the page can have several maps)
			const dots = 'pmx-dots-' + uidN, rough = 'pmx-rough-' + uidN;
			stage.innerHTML = `<svg class="pmx-svg" xmlns="${NS}"${H} style="--pmx-rough:url(#${rough})">
				<defs>
					<pattern id="${dots}" width="${GRID}" height="${GRID}" patternUnits="userSpaceOnUse">
						<circle class="pmx-dot" cx="1.5" cy="1.5" r="1.3"/></pattern>
					<filter id="${rough}" x="-5%" y="-5%" width="110%" height="110%">
						<feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="3"/>
						<feDisplacementMap in="SourceGraphic" scale="3.2"/></filter>
				</defs>
				<rect class="pmx-bgrect" x="-50000" y="-50000" width="100000" height="100000" fill="url(#${dots})"/>
				<g class="pmx-world"><g class="pmx-l-bgimg"></g><g class="pmx-l-areas"></g><g class="pmx-l-links"></g><g class="pmx-l-nodes"></g>
				<g class="pmx-l-notes"></g><g class="pmx-l-ui"></g></g></svg>
				${opt.hint ? '<div class="pmx-hint"></div>' : ''}
				<div class="pmx-zoom">${opt.fill ? '' : `<button data-z="max" title="${esc(tr(st.max ? 'Exit full screen' : 'Full screen'))}">${st.max ? I.unmax : I.max}</button>`}<button data-z="fit" title="${esc(tr('Fit to view'))}">${I.fit}</button><button data-z="in" title="${esc(tr('Zoom in'))}">${I.zoomIn}</button><button data-z="out" title="${esc(tr('Zoom out'))}">${I.zoomOut}</button></div>`;
			st.root.appendChild(stage);
			st.stage = stage;
			if (!opt.toolbar) updateOverlays();
			st.svg = stage.querySelector('svg');
			const w = st.svg.querySelector('.pmx-world');
			st.worldG = w;
			st.bg = st.svg.querySelector('.pmx-bgrect');
			st.layers = {
				bgimg: w.querySelector('.pmx-l-bgimg'), areas: w.querySelector('.pmx-l-areas'), links: w.querySelector('.pmx-l-links'),
				nodes: w.querySelector('.pmx-l-nodes'), notes: w.querySelector('.pmx-l-notes'), ui: w.querySelector('.pmx-l-ui')
			};
			st.svg.addEventListener('pointerdown', onDown);
			st.svg.addEventListener('pointermove', onMove);
			st.svg.addEventListener('pointerup', onUp);
			st.svg.addEventListener('pointercancel', onUp);
			st.svg.addEventListener('wheel', onWheel, {passive: false});
			st.svg.addEventListener('pointerleave', () => { st.ctx.helpers.hideTip(); setHover(null); });
			st.svg.addEventListener('contextmenu', hostMenu);
			if (!opt.fill) {
				document.removeEventListener('keydown', onKeyMax);
				document.addEventListener('keydown', onKeyMax);
			}
			stage.querySelectorAll('[data-z]').forEach((b) => b.addEventListener('click', () => {
				if (b.dataset.z === 'fit') { fit(); return; }
				if (b.dataset.z === 'max') { setMax(!st.max); return; }
				const r = st.svg.getBoundingClientRect();
				zoomAt(r.width / 2, r.height / 2, b.dataset.z === 'in' ? 1.2 : 1 / 1.2);
			}));
		}

		function setData(data, initial) {
			// the L3 view waiting for its data (asked for when it was chosen): fitted when it comes
			const l3came = st.mode === 'l3' && !(st.data && st.data.l3) && !!(data && data.l3);
			st.data = data;
			st.hostIdx = new Map(((data && data.hosts) || []).map((h) => [String(h.hostid), h]));
			if (!st.mounted) return;
			computeAutoPos();
			draw();
			if (l3came && st.autoFit) requestAnimationFrame(fit);
			else if (initial || !st.view) {
				if (!st.view) requestAnimationFrame(fit);
				else applyView();
			}
			updateBars();
		}

		// ---------------------------------------------------------------- view (pan / zoom)
		function applyView() {
			const v = st.view || {z: 1, x: 0, y: 0};
			st.worldG.setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.z})`);
			st.bg.setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.z})`);
		}

		function toWorld(e) {
			const r = st.svg.getBoundingClientRect(), v = st.view || {z: 1, x: 0, y: 0};
			return {x: (e.clientX - r.left - v.x) / v.z, y: (e.clientY - r.top - v.y) / v.z};
		}

		function viewCenter() {
			const r = st.svg.getBoundingClientRect(), v = st.view || {z: 1, x: 0, y: 0};
			return {x: (r.width / 2 - v.x) / v.z, y: (r.height / 2 - v.y) / v.z};
		}

		function zoomAt(mx, my, f) {
			const v = st.view || {z: 1, x: 0, y: 0};
			const z = Math.max(0.15, Math.min(4, v.z * f));
			st.view = {z, x: mx - (mx - v.x) * z / v.z, y: my - (my - v.y) * z / v.z};
			st.autoFit = false;
			applyView();
		}

		function fit() {
			if (!st.mounted || !st.data) return;
			const b = bbox(world());
			const r = st.svg.getBoundingClientRect();
			// not laid out yet (hidden dashboard page, widget being created): fitted again by resize()
			if (!b || !r.width || !r.height) { st.view = {z: 1, x: 0, y: 0}; applyView(); return; }
			// left: pixels kept free at the left (the editor's palette)
			const left = Math.min(hook('inset') || 0, r.width / 3), w = r.width - left;
			const z = Math.min(1.4, w / b.w, r.height / b.h);
			st.view = {z, x: left + (w - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z};
			st.autoFit = true;
			applyView();
		}

		// ---------------------------------------------------------------- rendering
		// vs: the line in the VLAN shown ('u' / 't' / 'mis', see vlanOfLink()), undefined when no VLAN is shown
		function linkStyle(l, S, tv, H, vs) {
			const m = l.metric;
			let col = l.color, dash = l.style === 'dashed' ? '10 8' : l.style === 'dotted' ? '1 8' : '';
			if (vs === 'mis') { col = VLAN_MISMATCH; dash = '9 6'; }
			else if (!col) {
				if (!m) col = tv['--pmx-link-idle'];
				else if (m.problem) { col = tv['--pmx-link-prob']; dash = dash || '8 7'; }
				else if (m.oper != null && m.oper !== 1) { col = tv['--pmx-link-down']; dash = dash || '4 7'; }
				else col = utilColor(m.util);
			}
			let pill = vs ? (vs === 'mis' ? tr('VLAN mismatch') : vs === 't' ? tr('Tagged') : tr('Untagged')) : l.label || '';
			if (S.traffic && m && m.in != null) {
				const v = S.util ? H.fmtPct(m.util) : H.fmtBps(Math.max(m.in || 0, m.out || 0));
				pill = pill ? pill + ' · ' + v : v;
			}
			const width = l.width || (!m || !m.speed ? 3.5 : m.speed >= 40e9 ? 8 : m.speed >= 10e9 ? 6 : m.speed >= 1e9 ? 4 : 3);
			return {col, dash, pill, width};
		}

		function draw() {
			if (st.frame) { cancelAnimationFrame(st.frame); st.frame = 0; }
			if (!st.mounted || !st.data) return;
			const W = world(), L = st.layout, S = L.settings, H = st.ctx.helpers, tv = themeValues();
			const own = st.mode !== 'l3';  // areas, notes, background: of the physical view
			const V = vlanView(W);
			const voff = (kind, id) => (!V ? '' : (kind === 'node' ? V.nodes.has(id) : V.links.has(id)) ? '' : ' pmx-voff');
			st.W = W;
			st.svg.classList.toggle('pmx-sketch', !!S.sketch);
			const sel = st.sel || {};
			const selCls = (kind, id) => (sel.kind === kind && sel.id === id ? ' sel' : '');
			st.editingNow = !!hook('editing');

			st.layers.bgimg.innerHTML = own && L.background ? bgSvg(L.background, sel.kind === 'bg' && st.editingNow) : '';
			st.layers.areas.innerHTML = own ? L.areas.map((a) => areaSvg(a, selCls('area', a.id))).join('') : '';
			const items = W.links.filter((l) => !l.skip).map((l) => {
				const a = W.nodes[l.a], b = W.nodes[l.b];
				return Object.assign({l, a, b, g: geom(a, b, l.bendEff), m: l.metric},
					linkStyle(l, S, tv, H, V ? V.links.get(l.id) : undefined));
			});
			placeLabels(W, items, !!S.ports);
			st.layers.links.innerHTML = items.map((it) => linkSvg(it, S.flow, selCls('link', it.l.id) + voff('link', it.l.id))).join('');
			st.layers.nodes.innerHTML = Object.values(W.nodes).filter((n) => !n.hidden)
				.map((n) => nodeSvg(n, selCls('node', n.id) + voff('node', n.id))).join('');
			st.layers.notes.innerHTML = own ? L.notes.map((n) => noteSvg(n, selCls('note', n.id))).join('') : '';

			drawUi();
			updateHint();
			if (!Object.values(W.nodes).length && (!own || !L.areas.length)) {
				// L3 view: its data is asked for when the view is chosen (ensureL3()), and is not there until the answer
				const msg = own ? tr('No devices to display')
					: !st.data.l3 ? tr('Loading...')
						: tr('No IP addresses of the devices yet (template 7.0-10 or later: item "LinkLens: IP addresses")');
				st.layers.ui.innerHTML += `<text class="pmx-empty" x="400" y="200">${esc(msg)}</text>`;
			}
			if (st.query) find(st.query, false);
			else applyFocus();
		}

		// draw() at the next frame, once however often it is asked for (dragging in the editor: one redraw per frame,
		// not per pointer event); flush(): draw now if a frame is pending (before using st.W)
		function drawSoon() {
			if (st.frame) return;
			st.frame = requestAnimationFrame(() => { st.frame = 0; draw(); });
		}

		function flush() {
			if (!st.frame) return;
			cancelAnimationFrame(st.frame);
			st.frame = 0;
			draw();
		}

		// an area (sel: " sel" when selected)
		// an area (sel: " sel" when selected); with a link (layout / URL) its title opens it (not while editing)
		function areaSvg(a, sel) {
			const link = !!(a.goto || a.url), title = (a.title || tr('Area')) + (link ? ' ↗' : '');
			const tw = Math.max(60, textW(title, 12) + 28);
			return `<g class="pmx-area${sel}" data-kind="area" data-id="${esc(a.id)}"
					transform="translate(${a.x},${a.y})">
					<rect class="pmx-area-box" width="${a.w}" height="${a.h}" rx="26" fill="${a.color}" fill-opacity=".14" stroke="${a.color}"/>
					<g class="pmx-area-tag" transform="rotate(-2)"${link && !st.editingNow ? ` data-kind="alink" data-id="${esc(a.id)}"` : ''}><rect x="18" y="-14" width="${tw}" height="27" rx="13.5" fill="${a.color}"/>
					<text x="${18 + tw / 2}" y="4">${esc(title)}</text></g></g>`;
		}

		// the background image; selected in the editor: movable (data-kind), with a frame
		function bgSvg(B, selected) {
			return `<image class="pmx-bgimg" href="${esc(B.src || '')}" x="${B.x}" y="${B.y}" width="${B.w}" height="${B.h}"
					preserveAspectRatio="none" opacity="${B.opacity == null ? 1 : B.opacity}"${selected ? ' data-kind="bg" data-id="bg"' : ''}/>` +
				(selected ? `<rect class="pmx-bgsel" x="${B.x}" y="${B.y}" width="${B.w}" height="${B.h}"/>` : '');
		}

		/**
		 * A link with its style and placed labels (linkStyle(), placeLabels()); flow: traffic animation on. The flow
		 * runs the way most of the traffic goes: the metrics are those of the port at the start of the line (end b with
		 * metricAtB), out = from that end, in = towards it; the path is drawn from a to b.
		 */
		function linkSvg({l, g, m, col, dash, pill, width, pillAt, portA, portB}, flow, sel) {
			const flowOn = flow && m && m.oper === 1 && !m.problem && (m.in || m.out) > 0;
			const dur = flowOn ? Math.max(0.35, 2.6 - 2.2 * Math.min(1, (m.util || 0) / 60)) : 0;
			const toA = flowOn && ((m.in || 0) > (m.out || 0)) !== !!l.metricAtB;
			let s = `<g class="pmx-link${sel}" data-kind="link" data-id="${esc(l.id)}">
					<path class="pmx-hit" d="${g.d}"/>
					<path class="pmx-line" d="${g.d}" stroke="${col}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>
					${flowOn ? `<path class="pmx-flow${toA ? ' to-a' : ''}" d="${g.d}" style="animation-duration:${dur.toFixed(2)}s"/>` : ''}`;
			if (portA) s += `<text class="pmx-port" x="${portA.x}" y="${portA.y + 3}">${esc(portA.text)}</text>`;
			if (portB) s += `<text class="pmx-port" x="${portB.x}" y="${portB.y + 3}">${esc(portB.text)}</text>`;
			if (pill) {
				const pw = textW(pill, 10) + 16;
				s += `<rect class="pmx-pillbg" x="${pillAt.x - pw / 2}" y="${pillAt.y - 9}" width="${pw}" height="18" rx="9" stroke="${col}"/>
						<text class="pmx-pilltxt" x="${pillAt.x}" y="${pillAt.y + 3.5}">${esc(pill)}</text>`;
			}
			return s + '</g>';
		}

		// a device: icon, name, address, problem / "NEW" marks. Zabbix problems: frame in the color of the highest
		// severity and their number (else, a port with link down: the blinking dot)
		function nodeSvg(n, sel) {
			const w = nodeW(n), h = NODE_H, t = TYPES[n.type] || VIEW_TYPES[n.type] || TYPES.other;
			const col = n.color || t.color;
			const sv = n.prob ? severity(n.prob.sev) : null;
			const cnt = n.prob ? (n.prob.n > 99 ? '99+' : String(n.prob.n)) : '';
			const bw = Math.max(18, textW(cnt, 10) + 10);
			return `<g class="pmx-node ${n.cls}${sv ? ' pmx-sev' : ''}${sel}" data-kind="node" data-id="${esc(n.id)}"
					transform="translate(${n.x},${n.y})"${sv ? ` style="--pmx-sev:${sv.color}"` : ''}>
					<rect class="pmx-shadow" x="${-w / 2 + 3}" y="${-h / 2 + 5}" width="${w}" height="${h}" rx="16"/>
					<rect class="pmx-box" x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="16"/>
					<circle class="pmx-ico-bg" cx="${-w / 2 + 25}" cy="0" r="16" fill="${col}"/>
					<g class="pmx-ico" transform="translate(${-w / 2 + 25},0)">${GLYPH[n.type] || GLYPH.other}</g>
					<text class="pmx-label" x="${-w / 2 + 48}" y="${n.sub ? -2 : 4}">${esc(trunc(n.label, 22))}</text>
					${n.sub ? `<text class="pmx-sub" x="${-w / 2 + 48}" y="13">${esc(trunc(n.sub, 26))}</text>` : ''}
					${sv ? `<g class="pmx-badge" transform="translate(${w / 2 - 4},${-h / 2 + 2})"><rect x="${-bw / 2}" y="-9" width="${bw}" height="18" rx="9" fill="${sv.color}"/><text y="3.5" fill="${inkOn(sv.color)}">${cnt}</text></g>`
						: n.problem ? `<circle class="pmx-alert" cx="${w / 2 - 9}" cy="${-h / 2 + 9}" r="6"/>` : ''}
					${n.isNew ? `<g class="pmx-new" transform="translate(${w / 2 - 8},${-h / 2 - 3}) rotate(10)"><rect x="-18" y="-9" width="36" height="17" rx="8.5"/><text y="3">NEW</text></g>` : ''}
					${n.maint ? `<g class="pmx-maint" transform="translate(${-w / 2 + 6},${-h / 2 + 4})"><circle r="9" fill="#e8a33d"/><path d="${WRENCH}"/></g>` : ''}
					${n.url || n.goto ? `<g class="pmx-nlink" transform="translate(${w / 2 - 6},${h / 2 - 4})"${st.editingNow ? '' : ` data-kind="nlink" data-id="${esc(n.id)}"`}><circle r="9"/><path d="M-3 3L3.5-3.5M-1-3.5h4.5V1"/></g>` : ''}
					${n.values ? `<text class="pmx-val" y="${h / 2 + 15}">${esc(trunc(n.values.map((v) => v[1]).join(' · '), 44))}</text>` : ''}
					</g>`;
		}
		// wrench of the maintenance badge (centered on 0,0)
		const WRENCH = 'M3.6-4.3a2.6 2.6 0 0 0-3.4 3.3L-4.3 3.5a1 1 0 0 0 1.4 1.4L1.6.4a2.6 2.6 0 0 0 3.3-3.4L3.2-1.3 1.9-1.8 1.4-3.1z';

		const noteRot = (n) => (n.rot == null ? -1.5 : n.rot);

		// a sticky note
		function noteSvg(n, sel) {
			const s = noteSize(n);
			return `<g class="pmx-note${sel}" data-kind="note" data-id="${esc(n.id)}"
					transform="translate(${n.x},${n.y}) rotate(${noteRot(n)})${s.k !== 1 ? ` scale(${s.k})` : ''}">
					<rect x="3" y="5" width="${s.bw}" height="${s.bh}" rx="4" fill="rgba(80,60,30,.10)"/>
					<rect class="paper" width="${s.bw}" height="${s.bh}" rx="4" fill="${n.color || NOTE_COLOR}"/>
					<rect x="${s.bw / 2 - 22}" y="-7" width="44" height="14" rx="2" fill="rgba(255,255,255,.55)" transform="rotate(2 ${s.bw / 2} 0)"/>
					${s.lines.map((ln, i) => `<text x="14" y="${24 + i * 17}">${esc(ln)}</text>`).join('')}</g>`;
		}

		function drawUi() {
			st.layers.ui.innerHTML = hook('drawUi', st.W) || '';
		}

		function updateHint() {
			const h = st.root.querySelector('.pmx-hint');
			if (h) h.textContent = hook('hint') || (st.mode === 'l3'
				? tr('L3 view: subnets and the devices in them · click a managed device to open its front panel')
				: tr('Drag to pan · wheel to zoom · click a managed device to open its front panel'));
		}

		// ---------------------------------------------------------------- pointer handling
		function hitTarget(e) {
			const el = e.target.closest && e.target.closest('[data-kind]');
			return el ? {kind: el.dataset.kind, id: el.dataset.id} : null;
		}

		function onDown(e) {
			if (e.button !== 0 && e.button !== 1) return;
			st.ctx.helpers.hideTip();
			const t = e.button === 1 ? null : hitTarget(e);
			st.svg.setPointerCapture(e.pointerId);
			const base = {sx: e.clientX, sy: e.clientY, moved: false};
			st.drag = hook('pointerDown', t, toWorld(e), base, e) || null;
			if (st.drag) return;
			// pan; a click on a device (no move) opens its front panel
			const v = st.view || {x: 0, y: 0};
			st.drag = Object.assign(base, {type: 'pan', vx: v.x, vy: v.y,
				click: t && ['node', 'nlink', 'alink'].includes(t.kind) ? t : null});
			if (!st.drag.click) st.svg.classList.add('panning');
		}

		function onMove(e) {
			const d = st.drag;
			if (!d) { hover(e); return; }
			if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
			if (!d.moved) return;
			if (d.type === 'pan') {
				st.view = Object.assign({z: 1}, st.view, {x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy});
				st.autoFit = false;
				applyView();
				return;
			}
			hook('dragMove', d, toWorld(e), e);
		}

		function onUp(e) {
			const d = st.drag;
			st.drag = null;
			st.svg.classList.remove('panning');
			if (!d) return;
			flush();
			if (d.type !== 'pan') { hook('dragEnd', d, e); return; }
			if (!d.moved && d.click) {
				if (d.click.kind === 'alink') { openLink(st.layout.areas.find((a) => a.id === d.click.id)); return; }
				const n = st.W.nodes[d.click.id];
				if (d.click.kind === 'nlink') { openLink(n); return; }
				// jumpToHost(hostid, node id): the page opens the front panel, the dashboard widget passes the host on;
				// a device that is not a managed host opens its link
				if (n && n.hostid && st.data.hosts.some((h) => String(h.hostid) === String(n.hostid))) st.ctx.helpers.jumpToHost(n.hostid, n.id);
				else if (n && (n.goto || n.url)) openLink(n);
			}
		}

		// link of a device / area: the saved layout (drill-down: the editor on the Map tab, the widget), else the URL
		function openLink(o) {
			if (!o) return;
			st.ctx.helpers.hideTip();
			if (o.goto) {
				if (ext && ext.openLayout) hook('openLayout', o.goto);
				else if (st.ctx.helpers.openLayout) st.ctx.helpers.openLayout(o.goto);
				return;
			}
			const url = cleanUrl(o.url);
			if (url) window.open(url, '_blank', 'noopener');
		}

		// zoom by the scrolled distance: smooth on trackpads (and pinch: ctrlKey), a step of about 12 % per wheel notch
		function onWheel(e) {
			e.preventDefault();
			const r = st.svg.getBoundingClientRect();
			const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey ? 3 : 1);
			zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-Math.max(-120, Math.min(120, px)) * 0.00113));
		}

		// the device under the pointer and its neighbors highlighted (not while editing: the selection is shown there)
		function setHover(id) {
			const v = id && !hook('editing') ? id : null;
			if (v === st.hoverId) return;
			st.hoverId = v;
			if (!st.query) applyFocus();
		}

		function hover(e) {
			const t = hitTarget(e), H = st.ctx.helpers;
			setHover(t && (t.kind === 'node' || t.kind === 'nlink') ? t.id : null);
			if (!t || !st.W) { H.hideTip(); return; }
			if (t.kind === 'alink') {
				const a = st.layout.areas.find((x) => x.id === t.id);
				if (a) H.showTip(e, `<div class="pm-tip-title">${H.esc(a.title || tr('Area'))}</div><table>${linkRows(a, H)}</table>`);
				return;
			}
			if (t.kind === 'node' || t.kind === 'nlink') {
				const n = st.W.nodes[t.id];
				if (!n) return;
				const src = n.src || {};
				const deg = st.W.links.filter((l) => !l.skip && (l.a === n.id || l.b === n.id)).length;
				if (src.kind === 'net') {
					H.showTip(e, `<div class="pm-tip-title">${H.esc(n.label)}</div><table>` +
						`<tr><th>${tr('Category')}</th><td>${tr('Subnet')}</td></tr>` +
						(src.vlan != null ? `<tr><th>VLAN</th><td>${H.esc(n.sub)}</td></tr>` : '') +
						`<tr><th>${tr('Devices')}</th><td>${H.esc(src.count)}</td></tr>` +
						// the same addresses at several sites: one subnet per site (LinkLensRepository::subnetGroups())
						(src.reused ? `<tr><td colspan="2" class="pm-dim">${tr('This subnet is used in several places')}</td></tr>` : '') +
						'</table>');
					return;
				}
				H.showTip(e, `<div class="pm-tip-title">${H.esc(n.label)}</div><table>` +
					`<tr><th>${tr('Category')}</th><td>${n.auto ? (src.inferred ? tr('Inferred from the MAC address table') : src.kind === 'host' ? (src.in_scope ? tr('Managed device') : tr('Zabbix host (out of scope)')) : (src.proto === 'cdp' ? tr('Not in Zabbix (found by CDP)') : tr('Not in Zabbix (found by LLDP)'))) : tr('Added manually')}</td></tr>` +
					(src.mac ? `<tr><th>MAC</th><td>${H.esc(src.mac)}</td></tr>` : '') +
					(src.kind === 'macgroup' && src.members ? src.members.map((m, i) => `<tr><th>${i ? '' : 'MAC'}</th><td>${H.esc(m.mac)}${m.ip ? ' ' + H.esc(m.ip) : ''}${m.host ? ' (' + H.esc(m.host) + ')' : ''}</td></tr>`).join('') : '') +
					(n.sub ? `<tr><th>${tr('IP / note')}</th><td>${H.esc(n.sub)}</td></tr>` : '') +
					(src.chassis_id ? `<tr><th>${tr('Chassis ID')}</th><td>${H.esc(src.chassis_id)}</td></tr>` : '') +
					(src.caps && src.caps.length ? `<tr><th>${tr('Capabilities')}</th><td>${H.esc(src.caps.join(', '))}</td></tr>` : '') +
					(src.desc ? `<tr><th>${tr('Description')}</th><td>${H.esc(src.desc)}</td></tr>` : '') +
					`<tr><th>${tr('Lines')}</th><td>${deg}</td></tr>` +
					(n.maint ? `<tr><td colspan="2"><b style="color:#c47f17">🔧 ${tr('In maintenance')}</b></td></tr>` : '') +
					(n.prob ? `<tr><th>${tr('Problems')}</th><td>${problemText(n.prob, H)}</td></tr>` : '') +
					(n.problem ? ('<tr><th>' + tr('Problem') + '</th><td class="pm-c-prob">' + tr('Has link down') + '</td></tr>') : '') +
					(n.values || []).map((v) => `<tr><th>${H.esc(v[0])}</th><td>${H.esc(v[1])}</td></tr>`).join('') +
					linkRows(n, H) + '</table>' + problemList(n.hostid, H) +
					(n.hostid && zbxMenu() ? `<div class="pm-dim">${tr('Right-click: Zabbix host menu')}</div>` : ''));
			}
			else if (t.kind === 'link') {
				const l = st.W.links.find((x) => x.id === t.id);
				if (!l) return;
				const a = st.W.nodes[l.a], b = st.W.nodes[l.b], m = l.metric;
				if (l.src && l.src.proto === 'ip') {
					const r = l.src, ends = [[a, r.a_port, r.a_ip], ...(r.b_ip ? [[b, r.b_port, r.b_ip]] : [])];
					H.showTip(e, `<div class="pm-tip-title">${H.esc(a.label)} ⇔ ${H.esc(b.label)}</div><table>` +
						`<tr><th>${tr('Subnet')}</th><td>${H.esc(r.cidr)}</td></tr>` +
						ends.map(([nd, port, ip]) => `<tr><th>${H.esc(trunc(nd.label, 24))}</th><td>${H.esc(port ? port + ' ' : '')}${H.esc(ip)}</td></tr>`).join('') +
						(r.a_ifindex == null ? `<tr><td colspan="2" class="pm-dim">${tr('Placed by its address')}</td></tr>` : '') + '</table>');
					return;
				}
				const vs = st.vlan != null && st.mode === 'l2' && l.auto ? vlanOfLink(l.src, st.vlan) : '';
				const vrow = (k, x, y) => (x == null && y == null ? '' : `<tr><th>${k}</th><td>${H.esc(x == null ? '-' : x === '' ? tr('None') : x)} ⇔ ${H.esc(y == null ? '-' : y === '' ? tr('None') : y)}</td></tr>`);
				H.showTip(e, `<div class="pm-tip-title">${H.esc(a.label)} ${H.esc(l.pa || '')} ⇔ ${H.esc(b.label)} ${H.esc(l.pb || '')}</div><table>` +
					(l.auto && l.src ? vrow('PVID', l.src.a_pvid, l.src.b_pvid) + vrow(tr('Tagged VLANs'), l.src.a_tagged, l.src.b_tagged) : '') +
					(vs ? `<tr><th>VLAN ${st.vlan}</th><td${vs === 'mis' ? ` style="color:${VLAN_MISMATCH};font-weight:bold"` : ''}>${vs === 'mis' ? tr('VLAN mismatch') : vs === 't' ? tr('Tagged') : tr('Untagged')}</td></tr>` : '') +
					(l.label ? `<tr><th>${tr('Label')}</th><td>${H.esc(l.label)}</td></tr>` : '') +
					(m ? `<tr><th>${tr('Speed')}</th><td>${H.esc(H.fmtSpeed(m.speed) || '-')}</td></tr>
						<tr><th>${tr('In / Out')}</th><td>${H.fmtBps(m.in)} / ${H.fmtBps(m.out)}</td></tr>
						<tr><th>${tr('Utilization')}</th><td>${H.fmtPct(m.util)}</td></tr>` +
						(m.problem ? ('<tr><th>' + tr('Problem') + '</th><td class="pm-c-prob">' + tr('Link down') + '</td></tr>') : '')
						: ('<tr><td colspan="2" class="pm-dim">' + tr('Line not bound to a port (manual)') + '</td></tr>')) +
					`<tr><td colspan="2" class="pm-dim">${!l.auto ? tr('Added manually') : l.src.proto === 'mac' ? tr('Inferred from the MAC address table') : l.src.proto === 'cdp' ? tr('Detected by CDP') : tr('Detected by LLDP')}</td></tr></table>`);
			}
			else H.hideTip();
		}

		// the link of a device / area (tooltip rows)
		function linkRows(o, H) {
			return (o.goto ? `<tr><th>${tr('Link to layout')}</th><td>→ ${H.esc(o.goto)}</td></tr>` : '') +
				(o.url ? `<tr><th>${tr('URL')}</th><td>${H.esc(o.url)}</td></tr>` : '');
		}

		// the most severe problems of a host (names in the severity colors, ✓ acknowledged)
		function problemList(hostid, H) {
			const list = problemListOf(hostid);
			if (!list.length) return '';
			return '<div style="margin-top:4px">' + list.map((p) => {
				const sv = severity(p[1]);
				return `<div style="white-space:normal;max-width:360px"><span style="color:${sv.color}">●</span> ${H.esc(p[0])}${p[2] ? ' <span class="pm-dim">✓</span>' : ''}</div>`;
			}).join('') + '</div>';
		}

		// "3: High 1, Average 2" (highest severity first, in the severity colors)
		function problemText(p, H) {
			const parts = [];
			for (let i = p.by.length - 1; i >= 0; i--) {
				if (!+p.by[i]) continue;
				const sv = severity(i);
				parts.push(`<span style="color:${sv.color}">●</span> ${H.esc(sv.name)} ${+p.by[i]}`);
			}
			return `<b>${p.n}</b> (${parts.join(', ')})`;
		}

		/**
		 * The map as the Map tab shows it, for the Zabbix map generation: the layout (with unsaved changes) with the
		 * position of every LLDP device, also the automatically placed ones. null until the map has been shown.
		 */
		function snapshot() {
			if (!st.mounted || !st.data) return null;
			const L = JSON.parse(JSON.stringify(st.layout));
			// the physical view (the L3 view shown: its automatic positions computed for the moment)
			const W = inMode('l2', () => world());
			Object.values(W.nodes).forEach((n) => {
				if (!n.auto) return;
				const o = L.nodes[n.id] = L.nodes[n.id] || {};
				if (o.x == null || o.y == null) { o.x = n.x; o.y = n.y; }
			});
			const info = hook('layoutInfo') || {name: '', dirty: false};
			return {layout: L, name: info.name || '', dirty: !!info.dirty};
		}

		// fn() run with the view mode shown (its automatic positions computed for the moment); the view shown is kept
		function inMode(mode, fn) {
			const cur = st.mode;
			if (mode === cur) return fn();
			st.mode = mode; computeAutoPos();
			try { return fn(); }
			finally { st.mode = cur; computeAutoPos(); }
		}

		// ---------------------------------------------------------------- extension API
		const test = {st, world, arrangeLayout, layerGraph, geom, snapshot, find, setMax, utilColor, cleanUrl, shown, setMode,
			vlanOfLink, vlanChoices};

		/**
		 * Show a saved layout without the editor (dashboard widget): sanitized like the editor does, devices that are
		 * not in it get the "NEW" badge (as on the Map tab). null = automatic layout.
		 */
		function setLayout(src) {
			st.layout = src ? normalizeLayout(src) : newLayout();
			st.knownIds = src ? new Set(Object.keys(st.layout.nodes)) : null;
			st.sel = null;
			if (st.mounted && st.data) { computeAutoPos(); draw(); updateBars(); }
		}

		// display settings set from outside (dashboard widget: its configuration over the layout's settings)
		function setSettings(s) {
			const mac = !!st.layout.settings.mac;
			Object.assign(st.layout.settings, s);
			if (st.mounted && st.data) {
				if (mac !== !!st.layout.settings.mac) computeAutoPos();
				draw(); updateBars();
			}
		}

		/**
		 * Overlays of a map without toolbar (dashboard widget): {legend, search, period: label of the period the
		 * traffic is aggregated over, back: {label, run} or null}
		 */
		function setOptions(o) {
			Object.assign(st.opts, o || {});
			if (st.mounted) updateOverlays();
		}

		// hosts to highlight (dashboard widget: from its configuration or another widget); a new set is centered on its
		// first device
		function setHighlight(hostids) {
			const list = (hostids || []).map(String), changed = list.join(',') !== st.markHosts.join(',');
			st.markHosts = list;
			if (!st.mounted || !st.data) return;
			applyFocus();
			const ids = markedIds();
			if (changed && ids.length) requestAnimationFrame(() => centerOn(ids[0]));
		}

		// highlight an item ({kind, id}, null = none), as the editor's selection (dashboard widget: the device whose
		// host is passed to the other widgets)
		function select(t) {
			st.sel = t || null;
			if (st.mounted && st.data) draw();
		}

		// the container changed size: fit again unless the user has panned / zoomed since the last fit
		function resize() {
			if (!st.mounted) return;
			if (st.autoFit) fit();
			else applyView();
		}

		function destroy() {
			document.removeEventListener('keydown', onKeyMax);
			document.removeEventListener('pointerdown', onDocDown, true);
			if (st.frame) { cancelAnimationFrame(st.frame); st.frame = 0; }
			if (st.ctx && st.ctx.helpers) st.ctx.helpers.hideTip();
			if (st.root) st.root.remove();
			st.mounted = false;
			st.root = st.stage = st.svg = st.worldG = st.bg = st.layers = null;
		}

		// what an extension can use (factory argument of use())
		const core = {
			st, tr, NS, GRID, NODE_H, NOTE_COLOR, TYPES, GLYPH, ICON, CSS, TOKENS, actions, test,
			esc, textW, trunc, injectStyle, themeValues, newLayout, normalizeLayout, computeAutoPos, world, nodeW,
			noteSize, noteRot, NOTE_SCALE, cleanUrl, IMAGE_MAX, ensureMac, bbox, geom, ensureBound, isActive, draw, drawSoon, flush, drawUi, updateBars, fit, toWorld, viewCenter,
			setMode, inMode
		};
		if (opt.editor && extension) ext = extension(core) || null;

		return {
			mount,
			setData: (d) => setData(d, false),
			setLayout,
			setSettings,
			setOptions,
			setHighlight,
			select,
			wantsMac: () => !!st.layout.settings.mac,
			wantsL3: () => st.mode === 'l3',
			bindings,
			snapshot,
			isActive,
			fit,
			resize,
			destroy,
			redraw: () => { draw(); },
			_test: test
		};
	}

	// the editor: installed into the maps created with {editor: true} from then on
	function use(factory) {
		if (extension) throw new Error('LinkLensMap: an extension is already installed');
		extension = factory;
	}

	// The map of the module page (Map tab, with the editor), created when first used: linklens_map_edit.js is loaded
	// after this file and installs the editor before.
	let page = null;
	const pageMap = () => page || (page = create({editor: true}));

	return {
		create,
		use,
		normalizeLayout,
		utilColor: utilRgb,   // (u): color of a utilization (front panel ports of linklens.js)
		UTIL_STEPS,
		mount: (container, ctx) => pageMap().mount(container, ctx),
		setData: (d) => pageMap().setData(d),
		bindings: () => pageMap().bindings(),
		wantsMac: () => pageMap().wantsMac(),
		wantsL3: () => pageMap().wantsL3(),
		snapshot: () => pageMap().snapshot(),
		isActive: () => !!page && page.isActive(),
		redraw: () => pageMap().redraw(),
		get _test() { return pageMap()._test; }
	};
})();
