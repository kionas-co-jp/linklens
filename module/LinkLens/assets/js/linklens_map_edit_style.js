// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: the style sheet (window.LinkLensMapEditStyle)
 * The CSS of the editor (bars, menus, palette, property panel, dialogs), added to the page when a map with the
 * editor is mounted. The theme tokens are those of linklens_map_style.js. Not part of the PNG export.
 */
window.LinkLensMapEditStyle = (function () {
	'use strict';

	const CSS = `
.pmx-bar2{background:var(--pmx-card);border:1px dashed var(--pmx-ctl);border-radius:4px;padding:var(--pmx-space-s) var(--pmx-space-m);width:fit-content;
	max-width:100%;box-sizing:border-box}
/* unsaved changes: a dot on the top right corner of the layout box (in a frame of their own: the "back" button of a
   layout opened from another one is next to it). It takes no room in the bar, so the distance from the layout box to
   what is next is the same with or without it */
.pmx-layout-box{position:relative;display:inline-flex}
.pmx-dirty{position:absolute;top:-4px;right:-4px;width:9px;height:9px;border-radius:50%;background:var(--pmx-accent);display:none}
.pmx-dirty.show{display:block;animation:pmx-pop .4s}
.pmx-hcount{margin-left:var(--pmx-space-xs)}
/* palette (edit mode): a column at the top left of the map; drag an item onto the map or click it */
.pmx-palette{position:absolute;left:var(--pmx-space-m);top:var(--pmx-space-m);z-index:5;display:flex;flex-direction:column;gap:0;background:var(--pmx-card);
	border:1px solid var(--pmx-line);border-radius:4px;padding:var(--pmx-space-xs);box-shadow:0 6px 18px var(--pmx-panel-shadow);
	max-height:calc(100% - 64px);overflow-y:auto;box-sizing:border-box;animation:pmx-pop .18s}
.pmx-pal{display:flex;align-items:center;gap:var(--pmx-space-s);border-radius:4px;padding:3px var(--pmx-space-m) 3px var(--pmx-space-xs);cursor:grab;font-size:12px;user-select:none;
	white-space:nowrap;transition:background .12s}
.pmx-pal:hover{background:var(--pmx-accent-soft)}
.pmx-pal svg{width:24px;height:24px;flex:none}
.pmx-pal-sep{height:1px;background:var(--pmx-line);margin:var(--pmx-space-xs);flex:none}
.pmx-svg.tool-link{cursor:crosshair}
/* property panel: left of the zoom buttons (they stay usable whatever its height) */
.pmx-panel{position:absolute;top:var(--pmx-space-m);right:calc(2 * var(--pmx-space-m) + 28px);width:250px;background:var(--pmx-card);border:1px solid var(--pmx-line);border-radius:4px;
	padding:var(--pmx-space-m);box-shadow:0 8px 24px var(--pmx-panel-shadow);font-size:12px;animation:pmx-pop .18s;max-height:calc(100% - 40px);overflow:auto}
.pmx-panel h4{margin:0 0 var(--pmx-space-s);font-size:13px;display:flex;align-items:center;gap:var(--pmx-space-s)}
.pmx-panel h4::before{content:'';width:10px;height:10px;border-radius:50%;background:var(--pmx-accent)}
.pmx-panel label{display:block;color:var(--pmx-sub);margin:var(--pmx-space-s) 0 var(--pmx-space-xs);font-size:11px}
/* fields as those of the toolbars (1px border, 4px corners, 24px high) */
.pmx-panel input[type=text],.pmx-panel textarea,.pmx-panel select{width:100%;box-sizing:border-box;border:1px solid var(--pmx-ctl);border-radius:4px;
	padding:0 var(--pmx-space-s);font:inherit;font-size:12px;background:var(--pmx-input);color:var(--pmx-ink);height:var(--pmx-ctl-h)}
.pmx-panel input[type=text]:focus,.pmx-panel textarea:focus,.pmx-panel select:focus{border-color:var(--pmx-accent);outline:none}
.pmx-panel textarea{height:auto;min-height:70px;padding:var(--pmx-space-xs) var(--pmx-space-s);resize:vertical}
.pmx-panel input.pmx-bad{border-color:var(--pmx-err)}
.pmx-panel input[type=range]{width:100%;accent-color:var(--pmx-accent)}
.pmx-sw{display:flex;flex-wrap:wrap;gap:var(--pmx-space-xs)}
.pmx-sw button{width:var(--pmx-ctl-h);height:var(--pmx-ctl-h);border-radius:4px;border:1px solid var(--pmx-ctl);cursor:pointer;padding:0;margin:0;position:relative}
.pmx-sw button.cur{box-shadow:0 0 0 2px var(--pmx-card),0 0 0 4px var(--pmx-ink)}
.pmx-sw button.none{background:repeating-linear-gradient(45deg,var(--pmx-card) 0 4px,var(--pmx-line) 4px 8px)}
.pmx-seg{display:flex;gap:var(--pmx-space-xs);flex-wrap:wrap}
.pmx-seg button{border:1px solid var(--pmx-ctl);background:var(--pmx-card);color:var(--pmx-ink);border-radius:4px;padding:0 var(--pmx-space-s);margin:0;font:inherit;
	font-size:11px;cursor:pointer;height:var(--pmx-ctl-h);line-height:normal;display:inline-flex;align-items:center}
.pmx-seg button:hover{background:var(--pmx-hover)}
.pmx-seg button.cur,.pmx-seg button.cur:hover{border-color:var(--pmx-accent);background:var(--pmx-accent);color:var(--pmx-accent-on)}
.pmx-row{display:flex;gap:var(--pmx-space-s);margin-top:var(--pmx-space-m);flex-wrap:wrap}
.pmx-ro{color:var(--pmx-sub);line-height:1.6}
.pmx-menu{position:absolute;z-index:20;background:var(--pmx-card);border:1px solid var(--pmx-line);border-radius:4px;padding:var(--pmx-space-xs);
	box-shadow:0 8px 24px var(--pmx-panel-shadow);min-width:200px;max-height:300px;overflow:auto;font-size:12px}
.pmx-menu div{display:flex;align-items:center;padding:var(--pmx-space-xs) var(--pmx-space-s);border-radius:2px;cursor:pointer}
.pmx-menu .pmx-i{flex:none;margin-right:var(--pmx-space-s)}
.pmx-menu div:hover{background:var(--pmx-accent-soft)}
.pmx-menu div.pmx-off{color:var(--pmx-sub);opacity:.6;cursor:not-allowed}
.pmx-menu div.pmx-off:hover{background:none}
.pmx-menu .pmx-menu-sep{border:0;border-top:1px solid var(--pmx-line);margin:var(--pmx-space-xs)}
.pmx-modal-bg{position:fixed;inset:0;background:var(--pmx-modal-bg);z-index:10001;display:flex;align-items:center;justify-content:center}
.pmx-modal{background:var(--pmx-card);color:var(--pmx-ink);border:1px solid var(--pmx-line);border-radius:4px;padding:var(--pmx-space-l);min-width:340px;
	box-shadow:0 14px 40px var(--pmx-panel-shadow);animation:pmx-pop .18s;font-size:12px}
.pmx-modal h4{margin:0 0 var(--pmx-space-m);font-size:14px}
.pmx-modal input{width:100%;box-sizing:border-box;border:1px solid var(--pmx-ctl);border-radius:4px;height:var(--pmx-ctl-h);padding:0 var(--pmx-space-s);font:inherit;
	background:var(--pmx-input);color:var(--pmx-ink)}
.pmx-modal input:focus{border-color:var(--pmx-accent);outline:none}
.pmx-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:var(--pmx-strong);color:var(--pmx-strong-ink);border-radius:4px;
	padding:var(--pmx-space-s) var(--pmx-space-l);font-size:12px;z-index:10002;animation:pmx-pop .2s;font-family:inherit}
.pmx-toast.err{background:var(--pmx-err);color:#fff}
@media (prefers-reduced-motion:reduce){.pmx-toast,.pmx-modal{animation:none!important;transition:none!important}}
.pmx-area,.pmx-note{cursor:move}
.pmx-handle{fill:var(--pmx-handle);stroke:var(--pmx-accent);stroke-width:2.5;cursor:pointer}
.pmx-handle[data-kind=resize],.pmx-handle[data-kind=nresize]{cursor:nwse-resize}
.pmx-conn{cursor:crosshair}
.pmx-conn circle{fill:var(--pmx-accent);stroke:var(--pmx-handle);stroke-width:2}
.pmx-conn path{stroke:var(--pmx-accent-on);stroke-width:2;stroke-linecap:round}
.pmx-member{fill:none;stroke:var(--pmx-accent);stroke-width:2;stroke-dasharray:5 4;pointer-events:none}
.pmx-temp{fill:none;stroke:var(--pmx-accent);stroke-width:3;stroke-dasharray:6 6;stroke-linecap:round;pointer-events:none}
`;

	return {CSS};
})();
