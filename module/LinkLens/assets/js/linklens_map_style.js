// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: the style sheet (window.LinkLensMapStyle)
 * The CSS of the map and its toolbar (the bars and buttons of the editor have the same look: its own rules are in
 * linklens_map_edit_style.js), as one text: the map adds it to the page once (mount() of linklens_map.js), and the
 * PNG export copies its SVG rules into the image.
 */
window.LinkLensMapStyle = (function () {
	'use strict';

	// Theme tokens: Zabbix renders <html theme=".." color-scheme="light|dark"> (themes: see linklens.css). The colors
	// of the canvas, buttons and devices are those of the Zabbix theme (page / container / border / button colors);
	// a theme not known here gets the light or dark tokens from its color-scheme. Tokens are on <html> so that the
	// modal and toasts of the editor (attached to <body>) follow the theme too; the PNG export copies the resolved
	// values into the image, with the rules from "---- SVG ----" on.
	// Distances: the scale of the other tabs (--ll-space-* / --ll-ctl-h of linklens.css, the same values: the map is
	// also shown where that file is not), under the names --pmx-space-* and --pmx-ctl-h. 4px: a check box or an icon
	// and its text. 8px: inside a group of controls, between the bars. 12px: between the groups of a bar, each side
	// of a separator line, from a frame to what is in it, the sides of a button. 24px: the height of a control. No
	// distance between the items of a bar is made with a negative margin: where a bar takes several lines, nothing of
	// it is outside it (tests/test_spacing.py).
	const CSS = `
html{--pmx-bg:#f8f9fa;--pmx-ink:#1f2c33;--pmx-caret:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10' fill='none' stroke='%231f2c33' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 3.75L5 6.25 7.5 3.75'/%3E%3C/svg%3E");--pmx-sub:#768d99;--pmx-card:#fff;--pmx-line:#ccd5d9;--pmx-accent:#0275b8;--pmx-accent-on:#fff;
	--pmx-accent-ink:#02659f;--pmx-accent-soft:#e3f0f8;--pmx-dot:#dfe4e7;--pmx-box:#fff;--pmx-box-stroke:#4f6470;--pmx-box-out:#acbbc2;
	--pmx-box-ext:#c5d0d5;--pmx-shadow:rgba(31,44,51,.08);--pmx-link-idle:#acbbc2;--pmx-link-down:#ccd5d9;--pmx-link-prob:#e33734;
	--pmx-pill-bg:#fff;--pmx-strong:#1f2c33;--pmx-strong-ink:#fff;--pmx-modal-bg:rgba(31,44,51,.3);--pmx-panel-shadow:rgba(31,44,51,.14);
	--pmx-note-ink:#4a4030;--pmx-handle:#fff;--pmx-err:#e33734;--pmx-glass:transparent;--pmx-hover:#f3f6f8;--pmx-line-hover:#acbbc2;--pmx-ctl:#acbbc2;--pmx-input:#fff;
	--pmx-space-xs:4px;--pmx-space-s:8px;--pmx-space-m:12px;--pmx-space-l:16px;--pmx-ctl-h:24px}
html[color-scheme="dark"],html[theme="dark-theme"],html[theme="dark-classic-theme"]{--pmx-bg:#232323;--pmx-ink:#f2f2f2;--pmx-caret:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10' fill='none' stroke='%23f2f2f2' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 3.75L5 6.25 7.5 3.75'/%3E%3C/svg%3E");--pmx-sub:#9aa5ad;
	--pmx-card:#2b2b2b;--pmx-line:#4f4f4f;--pmx-accent:#4796c4;--pmx-accent-on:#fff;--pmx-accent-ink:#76b3d8;
	--pmx-accent-soft:rgba(71,150,196,.2);--pmx-dot:#383838;--pmx-box:#2b2b2b;--pmx-box-stroke:#c9d1d8;--pmx-box-out:#69808d;
	--pmx-box-ext:#4f5a61;--pmx-shadow:rgba(0,0,0,.35);--pmx-link-idle:#768d99;--pmx-link-down:#4f5a61;--pmx-link-prob:#e45959;
	--pmx-pill-bg:#2b2b2b;--pmx-strong:#f2f2f2;--pmx-strong-ink:#1f1f1f;--pmx-modal-bg:rgba(0,0,0,.55);--pmx-panel-shadow:rgba(0,0,0,.5);
	--pmx-handle:#2b2b2b;--pmx-err:#e45959;--pmx-glass:transparent;--pmx-hover:#383838;--pmx-line-hover:#768d99;--pmx-ctl:#4f4f4f;--pmx-input:#383838}
html[theme="dark-blue-theme"]{--pmx-bg:#001b3b;--pmx-ink:#e5f1ff;--pmx-caret:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10' fill='none' stroke='%23e5f1ff' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 3.75L5 6.25 7.5 3.75'/%3E%3C/svg%3E");--pmx-sub:#939ca4;--pmx-card:#001f42;--pmx-line:#003a7a;--pmx-accent:#0066d9;
	--pmx-accent-on:#e5f1ff;--pmx-accent-ink:#3d98ff;--pmx-accent-soft:rgba(61,152,255,.2);--pmx-dot:#06294f;--pmx-box:#002247;
	--pmx-box-stroke:#a9c8ee;--pmx-box-out:#4d6d93;--pmx-box-ext:#2d4d73;--pmx-shadow:rgba(0,0,0,.35);--pmx-link-idle:#6f88a6;
	--pmx-link-down:#34506f;--pmx-link-prob:#ff6b6b;--pmx-pill-bg:#001f42;--pmx-strong:#e5f1ff;--pmx-strong-ink:#001833;
	--pmx-modal-bg:rgba(0,8,20,.6);--pmx-panel-shadow:rgba(0,0,0,.5);--pmx-handle:#001f42;--pmx-err:#ff5555;--pmx-glass:transparent;
	--pmx-hover:#002a59;--pmx-line-hover:#0066d9;--pmx-ctl:#0058bb;--pmx-input:#001f42}
html[theme="hc-light"]{--pmx-bg:#fff;--pmx-ink:#000;--pmx-caret:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 3.75L5 6.25 7.5 3.75'/%3E%3C/svg%3E");--pmx-sub:#333;--pmx-card:#fff;--pmx-line:#555;--pmx-accent:#0050ff;--pmx-accent-on:#fff;
	--pmx-accent-ink:#003bbd;--pmx-accent-soft:#e0e9ff;--pmx-dot:#bbb;--pmx-box:#fff;--pmx-box-stroke:#000;--pmx-box-out:#555;--pmx-box-ext:#555;
	--pmx-shadow:transparent;--pmx-link-idle:#555;--pmx-link-down:#999;--pmx-link-prob:#cc0000;--pmx-pill-bg:#fff;--pmx-strong:#000;
	--pmx-strong-ink:#fff;--pmx-modal-bg:rgba(0,0,0,.5);--pmx-panel-shadow:rgba(0,0,0,.3);--pmx-handle:#fff;--pmx-err:#990000;--pmx-glass:transparent;
	--pmx-hover:#f0f0f0;--pmx-line-hover:#000;--pmx-ctl:#555;--pmx-input:#fff}
html[theme="hc-dark"]{--pmx-bg:#000;--pmx-ink:#fff;--pmx-caret:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10' fill='none' stroke='%23fff' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 3.75L5 6.25 7.5 3.75'/%3E%3C/svg%3E");--pmx-sub:#cacaca;--pmx-card:#000;--pmx-line:#888;--pmx-accent:#66b3ff;--pmx-accent-on:#000;
	--pmx-accent-ink:#a3d1ff;--pmx-accent-soft:rgba(102,179,255,.22);--pmx-dot:#333;--pmx-box:#000;--pmx-box-stroke:#fff;--pmx-box-out:#cacaca;
	--pmx-box-ext:#9a9a9a;--pmx-shadow:transparent;--pmx-link-idle:#cacaca;--pmx-link-down:#7d7d7d;--pmx-link-prob:#ff5050;--pmx-pill-bg:#000;
	--pmx-strong:#fff;--pmx-strong-ink:#000;--pmx-modal-bg:rgba(0,0,0,.7);--pmx-panel-shadow:rgba(0,0,0,.7);--pmx-handle:#000;--pmx-err:#ff5050;
	--pmx-glass:transparent;--pmx-hover:#1f1f1f;--pmx-line-hover:#fff;--pmx-ctl:#e0e0e0;--pmx-input:#383838}
.pmx{color:var(--pmx-ink);position:relative}
.pmx-bar{display:flex;flex-wrap:wrap;gap:var(--pmx-space-s) var(--pmx-space-m);align-items:center;margin-bottom:var(--pmx-space-s)}
/* groups of related controls: a group goes to the next line as a whole; one that is wider than the bar (a narrow
   window) takes several lines there, so that nothing of it is outside the bar */
.pmx-grp{display:inline-flex;flex-wrap:wrap;align-items:center;gap:var(--pmx-space-s)}
.pmx-grp-end{margin-left:auto}
.pmx-i{width:14px;height:14px;vertical-align:-2.5px;margin-right:var(--pmx-space-xs);fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
/* buttons: as the buttons of the other tabs and of Zabbix (.pm-btn of linklens.css: 1px border, 4px corners, 24px high).
   One look for every state: the colors of a state are variables (--b-bg / --b-bd / --b-fg), applied by one rule that is
   stronger than the Zabbix theme, which colors every <button> blue on hover, focus and click. */
.pmx-pill{--b-bg:var(--pmx-card);--b-bd:var(--pmx-ctl);--b-fg:var(--pmx-ink);border:1px solid;border-radius:4px;padding:0 var(--pmx-space-m);margin:0;
	font:inherit;font-size:12px;cursor:pointer;transition:background-color .12s,border-color .12s,color .12s;white-space:nowrap;
	display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:var(--pmx-ctl-h);min-width:0;line-height:normal}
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
/* a button with only an icon: 28px wide, as those of the other tabs (.pm-btn-icon) */
.pmx-pill.icon{padding:0 6px}
.ll-caret{flex:none;margin-left:var(--pmx-space-xs)}
.pmx-split .ll-caret{margin-left:0}
.pmx-pill.icon .pmx-i{margin-right:0}
/* joined buttons: the view switch (L2 / L3) in one frame; a button with its menu (save | more save actions) */
.pmx-vseg{display:inline-flex;border:1px solid var(--pmx-ctl);border-radius:4px;overflow:hidden;box-sizing:border-box;height:var(--pmx-ctl-h);flex:none}
.pmx-vseg button.pmx-pill{height:calc(var(--pmx-ctl-h) - 2px);border:0;border-radius:0}
.pmx-vseg button.pmx-pill+button.pmx-pill{box-shadow:inset 1px 0 0 var(--pmx-ctl)}
/* the view selected: as the selected tab (.pm-seg button.active) */
.pmx-vseg .pmx-pill.on,.pmx-vseg .pmx-pill.on:hover:not(:disabled){--b-bg:var(--pmx-accent);--b-fg:var(--pmx-accent-on)}
.pmx-split{display:inline-flex;flex:none}
.pmx-split .pmx-pill:first-child{border-radius:4px 0 0 4px}
.pmx-split .pmx-pill:last-child{border-radius:0 4px 4px 0;padding:0 6px;margin-left:1px}
/* select boxes and inputs of the bars: as those of the other tabs (.pm-refresh / .pm-search of linklens.css), as high as
   the buttons (also stronger than the Zabbix theme) */
.pmx select.pmx-sel-layout,.pmx select.pmx-sel-label,.pmx input.pmx-search{border:1px solid var(--pmx-ctl);border-radius:4px;
	font:inherit;font-size:12px;background-color:var(--pmx-input);color:var(--pmx-ink);box-sizing:border-box;height:var(--pmx-ctl-h);padding:0 var(--pmx-space-s);
	box-shadow:none;transition:border-color .12s}
.pmx select.pmx-sel-layout,.pmx select.pmx-sel-label{max-width:200px;cursor:pointer;appearance:none;
	padding:0 calc(var(--pmx-space-m) + 10px + var(--pmx-space-xs)) 0 var(--pmx-space-m);
	field-sizing:content;background-image:var(--pmx-caret);background-repeat:no-repeat;background-position:right var(--pmx-space-m) center;
	background-size:10px 10px}
.pmx-pop-row .pmx-sel-label{field-sizing:fixed}
.pmx select.pmx-sel-layout:hover:not(:disabled),.pmx select.pmx-sel-label:hover:not(:disabled),.pmx input.pmx-search:hover{border-color:var(--pmx-line-hover)}
.pmx select.pmx-sel-layout:focus,.pmx select.pmx-sel-label:focus,.pmx input.pmx-search:focus{border-color:var(--pmx-accent);
	background-color:var(--pmx-input);box-shadow:none}
.pmx select:disabled{opacity:.45;cursor:default}
.pmx-pop-row[hidden],.pmx-chk[hidden],.pmx-sel-vlan[hidden]{display:none}
/* a line between two groups of controls: 12px from both, as the groups from one another. In a group (8px between
   what is in it) it has the rest as its margin; the first of its group has the distance of the groups before it */
.pmx-sep{width:1px;height:20px;background:var(--pmx-line);margin:0 calc(var(--pmx-space-m) - var(--pmx-space-s));flex:none}
.pmx-grp>.pmx-sep:first-child{margin-left:0}
.pmx-lbl{display:inline-flex;align-items:center;font-size:11px;line-height:1;color:var(--pmx-sub);white-space:nowrap}
.pmx-lbl .pmx-i{vertical-align:0}
.pmx-chk{display:inline-flex;align-items:center;gap:var(--pmx-space-xs);font-size:12px;cursor:pointer;user-select:none}
/* stronger than the Zabbix theme, which gives every check box a margin */
.pmx-chk input[type=checkbox]{accent-color:var(--pmx-accent);margin:0}
/* check boxes next to one another: 12px apart, as the items of a bar */
.pmx-grp>.pmx-chk+.pmx-chk{margin-left:var(--pmx-space-xs)}
.pmx-stage{position:relative;border-radius:4px;overflow:hidden;border:1px solid var(--pmx-line);background:var(--pmx-bg);
	box-shadow:inset 0 0 0 6px var(--pmx-glass)}
.pmx-svg{display:block;width:100%;touch-action:none;user-select:none;cursor:grab}
.pmx-svg.panning{cursor:grabbing}
.pmx-hint{position:absolute;left:var(--pmx-space-m);bottom:var(--pmx-space-m);font-size:11px;color:var(--pmx-sub);background:var(--pmx-card);
	border-radius:4px;padding:var(--pmx-space-xs) var(--pmx-space-s);border:1px solid var(--pmx-line);pointer-events:none}
.pmx-zoom{position:absolute;right:var(--pmx-space-m);bottom:var(--pmx-space-m);display:flex;flex-direction:column;gap:var(--pmx-space-xs)}
.pmx-zoom button{width:28px;height:28px;border-radius:4px;border:1px solid var(--pmx-ctl);background:var(--pmx-card);color:var(--pmx-ink);
	cursor:pointer;line-height:1;padding:0;margin:0;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center}
/* icon in the middle of the button (Zabbix styles give buttons a side padding: reset above) */
.pmx-zoom .pmx-i{width:16px;height:16px;margin:0;vertical-align:0;stroke-width:1.8}
/* fill: the map fills its container (dashboard widget) */
.pmx.pmx-fill{height:100%;display:flex;flex-direction:column}
.pmx-fill .pmx-stage{flex:1;min-height:0;border:0;border-radius:0;box-shadow:none}
.pmx-fill .pmx-svg{height:100%}
.pmx-fill .pmx-zoom{right:var(--pmx-space-s);bottom:var(--pmx-space-s);gap:var(--pmx-space-xs)}
.pmx-fill .pmx-zoom button{width:26px;height:26px}
.pmx-fill .pmx-zoom .pmx-i{width:14px;height:14px}
/* display settings: popover under the "Display" button (line labels, animation, legend) */
.pmx-dd{position:relative;display:inline-flex}
.pmx-pop{position:absolute;top:calc(100% + var(--pmx-space-xs));right:0;z-index:30;background:var(--pmx-card);border:1px solid var(--pmx-line);
	border-radius:4px;padding:var(--pmx-space-m);box-shadow:0 8px 24px var(--pmx-panel-shadow);width:270px;box-sizing:border-box;
	display:flex;flex-direction:column;gap:var(--pmx-space-s);font-size:12px;animation:pmx-pop .15s}
.pmx-pop[hidden]{display:none}
.pmx-pop-row{display:flex;align-items:center;gap:var(--pmx-space-s)}
.pmx-pop-row .pmx-sel-label{flex:1;min-width:0}
.pmx-legend{font-size:11px;line-height:1.6;color:var(--pmx-sub);border-top:1px solid var(--pmx-line);padding-top:var(--pmx-space-s)}
/* second line of the legend: the utilization scale, VLAN */
.pmx-legend-th{margin-top:var(--pmx-space-xs)}
/* device search (right end of the main toolbar) */
.pmx-find{display:inline-flex;align-items:center;gap:var(--pmx-space-s)}
.pmx .pmx-search{width:200px}
.pmx-find-n{font-size:11px;color:var(--pmx-sub);min-width:3em;text-align:right}
.pmx-find-n:empty{display:none}
.pmx-find-n.none{color:var(--pmx-err)}
/* full screen: the map (toolbars and stage) over the whole browser window, above the Zabbix sidebar (998); Zabbix
   popups and dialogs (1000: host menu) stay above */
.pmx.pmx-max{position:fixed;inset:0;z-index:999;background:var(--pmx-bg);padding:var(--pmx-space-s) var(--pmx-space-m);display:flex;flex-direction:column;box-sizing:border-box}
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
/* host in maintenance (top left), link to a layout / URL (bottom right) */
.pmx-maint circle,.pmx-nlink circle{stroke:var(--pmx-box);stroke-width:2}
.pmx-maint path,.pmx-nlink path{fill:none;stroke:#fff;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.pmx-nlink circle{fill:var(--pmx-accent)}
.pmx-nlink[data-kind]{cursor:pointer}
.pmx-nlink[data-kind]:hover circle{stroke:var(--pmx-accent-ink)}
.pmx-area-tag[data-kind]{cursor:pointer}
.pmx-area-tag[data-kind]:hover text{text-decoration:underline}
/* background image: selectable only in the editor (selected from the editor's menu) */
.pmx-bgimg{pointer-events:none}
.pmx-bgimg[data-kind]{pointer-events:auto;cursor:move}
.pmx-bgsel{fill:none;stroke:var(--pmx-accent);stroke-width:2;stroke-dasharray:8 6;pointer-events:none}
.pmx-badge text{font-size:10px;font-weight:bold;text-anchor:middle}
/* focus (hover on a device, search): the rest is faded. No transition of the opacity, and no animation in what is
   faded: with many devices and lines, each faded group with a moving part became a layer of its own that the browser
   painted again at every frame, and the map flickered */
.pmx-dim .pmx-node:not(.pmx-on),.pmx-dim .pmx-link:not(.pmx-on){opacity:.16}
.pmx-dim .pmx-link:not(.pmx-on) .pmx-flow,.pmx-svg .pmx-link.pmx-voff .pmx-flow{display:none}
.pmx-dim .pmx-node:not(.pmx-on) .pmx-alert,.pmx-svg .pmx-node.pmx-voff .pmx-alert{animation:none}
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

	return {CSS};
})();
