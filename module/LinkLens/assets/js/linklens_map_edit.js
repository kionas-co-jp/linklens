// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor
 *  - free placement of switches / links / areas / notes on the LLDP map, undo-redo (per view), automatic re-arrangement
 *  - L3 view: devices / subnets moved and lines bent (positions of their own in the layout: l3_nodes / l3_links)
 *  - named layouts saved on the server (shared) / PNG export; the JSON export and import, the draw.io export and the
 *    Excel workbook are LinkLens Pro (linklens_map_pro.js)
 * Extends the map viewer (linklens_map.js, loaded before this file) through LinkLensMap.use(). Plain ES2017.
 */
(function () {
	'use strict';

	if (!window.LinkLensMap) {
		console.error('linklens_map_edit.js: linklens_map.js must be loaded first');
		return;
	}

	window.LinkLensMap.use((core) => {
		const {st, tr, esc, GRID, TYPES, GLYPH, ICON, CARET} = core;

		// automatic arrangement styles (settings.arrange of the physical view, settings.l3_arrange of the L3 view); labels
		// are English msgids. Mirrors LayoutStore::ARRANGES.
		const arrangeKey = () => isL3() ? 'l3_arrange' : 'arrange';
		const ARRANGES = {
			tb: 'Layered, top to bottom',
			lr: 'Layered, left to right',
			radial: 'Radial, core in the center',
			grid: 'Grid'
		};
		const NODE_COLORS = ['', '#7cc4fa', '#8be0b3', '#ffd27a', '#ffb38a', '#ff9a9a', '#c7a6f5', '#f8a5c2', '#9fe3e0', '#c5ced6'];
		const LINK_COLORS = ['', '#5cc98b', '#4aa3f0', '#ffb547', '#ff6b6b', '#a07cf0', '#f78fb3', '#8d99a6'];
		const AREA_COLORS = ['#7cc4fa', '#8be0b3', '#ffd27a', '#ffb38a', '#c7a6f5', '#f8a5c2', '#9fe3e0', '#b0bec5'];
		const NOTE_COLORS = [core.NOTE_COLOR, '#ffd6e0', '#d4f5d0', '#d6ecff', '#efe1ff'];

		const I = {
			save: ICON('<path d="M3 2.5h8l2.5 2.5v8.5h-10.5z"/><path d="M5.5 2.5v3h4.5v-3M5 13.5v-4h6v4"/>'),
			edit: ICON('<path d="M3 13l.6-2.8L10.8 3a1.4 1.4 0 012 2l-7.2 7.2z"/><path d="M9.6 4.2l2.2 2.2"/>'),
			done: ICON('<path d="M3 8.5l3 3 7-7"/>'),
			image: ICON('<rect x="2.5" y="3" width="11" height="10" rx="2"/><circle cx="6" cy="6.5" r="1.2"/><path d="M3 12l3.5-3.5 2.5 2.5 1.5-1.5 3 3"/>'),
			trash: ICON('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>'),
			eye: ICON('<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>'),
			magic: ICON('<path d="M3 13L11 5M9.5 3.5l3 3"/><path d="M12.5 1.5v2M11.5 2.5h2M3.5 4v2M2.5 5h2"/>'),
			undo: ICON('<path d="M5.5 3L2.5 6l3 3"/><path d="M2.5 6h7a3.5 3.5 0 010 7H7"/>'),
			redo: ICON('<path d="M10.5 3l3 3-3 3"/><path d="M13.5 6h-7a3.5 3.5 0 000 7H9"/>'),
			link: ICON('<path d="M2 11c2.5 0 2.5-6 5-6s2.5 6 5 6 2-3 2-3"/>'),
			folder: ICON('<path d="M2 4.5h4.5l1.5 1.5h6v7H2z"/>'),
			// menu "Export": the exports (download, also the icon of the button), JSON import (upload)
			download: ICON('<path d="M8 2.5V10M4.8 6.8L8 10l3.2-3.2"/><path d="M2.5 10.5v3h11v-3"/>'),
			upload: ICON('<path d="M8 10V2.5M4.8 5.7L8 2.5l3.2 3.2"/><path d="M2.5 10.5v3h11v-3"/>'),
			// "Generate Zabbix maps": a device above two
			sysmap: ICON('<rect x="6" y="2" width="4" height="3"/><rect x="2" y="11" width="4" height="3"/><rect x="10" y="11" width="4" height="3"/><path d="M8 5v3M4 11V8h8v3"/>')
		};

		// editor-only styles (theme tokens: CSS of linklens_map.js); not part of the PNG export
		const CSS = `
.pmx-bar2{background:var(--pmx-card);border:1px dashed var(--pmx-ctl);border-radius:4px;padding:6px 10px;width:fit-content;
	max-width:100%;box-sizing:border-box}
.pmx-dirty{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--pmx-accent);margin-left:-2px;visibility:hidden;flex:none}
.pmx-dirty.show{visibility:visible;animation:pmx-pop .4s}
.pmx-hcount{margin-left:4px}
/* palette (edit mode): a column at the top left of the map; drag an item onto the map or click it */
.pmx-palette{position:absolute;left:12px;top:12px;z-index:5;display:flex;flex-direction:column;gap:2px;background:var(--pmx-card);
	border:1px solid var(--pmx-line);border-radius:4px;padding:6px;box-shadow:0 6px 18px var(--pmx-panel-shadow);
	max-height:calc(100% - 64px);overflow-y:auto;box-sizing:border-box;animation:pmx-pop .18s}
.pmx-pal{display:flex;align-items:center;gap:7px;border-radius:4px;padding:2px 12px 2px 3px;cursor:grab;font-size:12px;user-select:none;
	white-space:nowrap;transition:background .12s}
.pmx-pal:hover{background:var(--pmx-accent-soft)}
.pmx-pal svg{width:24px;height:24px;flex:none}
.pmx-pal-sep{height:1px;background:var(--pmx-line);margin:3px 4px;flex:none}
.pmx-svg.tool-link{cursor:crosshair}
/* property panel: left of the zoom buttons (they stay usable whatever its height) */
.pmx-panel{position:absolute;top:12px;right:52px;width:250px;background:var(--pmx-card);border:1px solid var(--pmx-line);border-radius:4px;
	padding:12px 14px;box-shadow:0 8px 24px var(--pmx-panel-shadow);font-size:12px;animation:pmx-pop .18s;max-height:calc(100% - 40px);overflow:auto}
.pmx-panel h4{margin:0 0 8px;font-size:13px;display:flex;align-items:center;gap:6px}
.pmx-panel h4::before{content:'';width:10px;height:10px;border-radius:50%;background:var(--pmx-accent)}
.pmx-panel label{display:block;color:var(--pmx-sub);margin:8px 0 3px;font-size:11px}
/* fields as those of the toolbars (1px border, 4px corners, 24px high) */
.pmx-panel input[type=text],.pmx-panel textarea,.pmx-panel select{width:100%;box-sizing:border-box;border:1px solid var(--pmx-ctl);border-radius:4px;
	padding:0 6px;font:inherit;font-size:12px;background:var(--pmx-input);color:var(--pmx-ink);height:24px}
.pmx-panel input[type=text]:focus,.pmx-panel textarea:focus,.pmx-panel select:focus{border-color:var(--pmx-accent);outline:none}
.pmx-panel textarea{height:auto;min-height:70px;padding:4px 6px;resize:vertical}
.pmx-panel input.pmx-bad{border-color:var(--pmx-err)}
.pmx-panel input[type=range]{width:100%;accent-color:var(--pmx-accent)}
.pmx-sw{display:flex;flex-wrap:wrap;gap:5px}
.pmx-sw button{width:22px;height:22px;border-radius:4px;border:1px solid var(--pmx-ctl);cursor:pointer;padding:0;margin:0;position:relative}
.pmx-sw button.cur{box-shadow:0 0 0 2px var(--pmx-card),0 0 0 4px var(--pmx-ink)}
.pmx-sw button.none{background:repeating-linear-gradient(45deg,var(--pmx-card) 0 4px,var(--pmx-line) 4px 8px)}
.pmx-seg{display:flex;gap:4px;flex-wrap:wrap}
.pmx-seg button{border:1px solid var(--pmx-ctl);background:var(--pmx-card);color:var(--pmx-ink);border-radius:4px;padding:0 9px;margin:0;font:inherit;
	font-size:11px;cursor:pointer;height:22px;line-height:normal;display:inline-flex;align-items:center}
.pmx-seg button:hover{background:var(--pmx-hover)}
.pmx-seg button.cur,.pmx-seg button.cur:hover{border-color:var(--pmx-accent);background:var(--pmx-accent);color:var(--pmx-accent-on)}
.pmx-row{display:flex;gap:6px;margin-top:12px;flex-wrap:wrap}
.pmx-ro{color:var(--pmx-sub);line-height:1.6}
.pmx-menu{position:absolute;z-index:20;background:var(--pmx-card);border:1px solid var(--pmx-line);border-radius:4px;padding:4px;
	box-shadow:0 8px 24px var(--pmx-panel-shadow);min-width:200px;max-height:300px;overflow:auto;font-size:12px}
.pmx-menu div{display:flex;align-items:center;padding:5px 10px;border-radius:2px;cursor:pointer}
.pmx-menu .pmx-i{flex:none;margin-right:8px}
.pmx-menu div:hover{background:var(--pmx-accent-soft)}
.pmx-menu div.pmx-off{color:var(--pmx-sub);opacity:.6;cursor:not-allowed}
.pmx-menu div.pmx-off:hover{background:none}
.pmx-menu .pmx-menu-sep{border:0;border-top:1px solid var(--pmx-line);margin:4px 6px}
.pmx-modal-bg{position:fixed;inset:0;background:var(--pmx-modal-bg);z-index:10001;display:flex;align-items:center;justify-content:center}
.pmx-modal{background:var(--pmx-card);color:var(--pmx-ink);border:1px solid var(--pmx-line);border-radius:4px;padding:18px 20px;min-width:340px;
	box-shadow:0 14px 40px var(--pmx-panel-shadow);animation:pmx-pop .18s;font-size:12px}
.pmx-modal h4{margin:0 0 10px;font-size:14px}
.pmx-modal input{width:100%;box-sizing:border-box;border:1px solid var(--pmx-ctl);border-radius:4px;height:24px;padding:0 6px;font:inherit;
	background:var(--pmx-input);color:var(--pmx-ink)}
.pmx-modal input:focus{border-color:var(--pmx-accent);outline:none}
.pmx-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:var(--pmx-strong);color:var(--pmx-strong-ink);border-radius:4px;
	padding:8px 18px;font-size:12px;z-index:10002;animation:pmx-pop .2s;font-family:inherit}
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

		// ------------------------------------------------------------ state (per map with the editor: the Map tab; survives tab switch)
		const ed = {
			edit: false, tool: 'select',                     // edit mode, tool "select" or "link" (draw lines)
			api: null, layouts: [], layoutsLoaded: false,    // layout storage, list of saved layouts
			current: '', currentMeta: null, savedJson: null, // layout shown, its {updated, updated_by}, as last saved
			lastCoalesce: null,                              // undo / redo: ed.undo, ed.redo (below)
			menu: null, menuBtn: null,                       // menu open, its button (aria-expanded)
			portsCache: {}, bindHost: null,                  // ports per host (binding a line), host chosen in the panel
			trail: [],                                       // layouts opened before (drill-down; "back")
			pick: 0                                          // layouts picked so far: only the last one is shown
		};

		const uid = (p) => p + Math.random().toString(36).slice(2, 9);
		const clone = (o) => JSON.parse(JSON.stringify(o));
		const canEdit = () => !!st.ctx.cfg.can_edit_layout;
		// edition (lib/Edition.php): the JSON export / import, the draw.io and Excel exports (linklens_map_pro.js: PRO,
		// made below) and the Zabbix map generation (linklens_pro.js) are Pro, shown grayed out with the "Pro" badge in
		// the free edition ("Export" menu); without "edition" (demo page) Pro where linklens_map_pro.js is loaded
		let PRO = null;
		const isPro = () => !!PRO && st.ctx.cfg.edition !== 'free';
		const lastKey = () => 'linklens.layout.last.' + st.ctx.scopeKey;

		// layouts from the server, a file or the undo history are sanitized by the viewer (shared with the dashboard
		// widget, which shows saved layouts without the editor)
		const normalizeLayout = core.normalizeLayout;

		// Layout as JSON for the undo history and the "unsaved changes" check: the background image (a data: URL of up to
		// a few MB) by reference, so that the history does not hold a copy per step
		const bgRefs = new Map();
		const bgRef = (src) => { if (!bgRefs.has(src)) bgRefs.set(src, 'ref:' + (bgRefs.size + 1)); return bgRefs.get(src); };
		const layoutJson = (L) => JSON.stringify(L, (k, v) => (k === 'src' && typeof v === 'string' && v.startsWith('data:') ? bgRef(v) : v));
		function fromJson(json) {
			const o = JSON.parse(json);
			if (o.background && /^ref:/.test(o.background.src || '')) {
				o.background.src = [...bgRefs].find(([, r]) => r === o.background.src)?.[0] || null;
			}
			return normalizeLayout(o);
		}
		const isDirty = () => layoutJson(st.layout) !== ed.savedJson;
		// the L3 view is shown: only its positions / bends are edited (no palette, lines, areas, notes, background)
		const isL3 = () => st.mode === 'l3';

		// Undo / redo history: one per view (physical, L3), layouts as JSON (layoutJson()), newest last. What is undone
		// is what was done in the view shown, so a step never changes the other view behind it: a step restores the
		// part of the layout that its view edits (restoreView()). ed.undo / ed.redo: those of the view shown.
		const histories = {l2: {undo: [], redo: []}, l3: {undo: [], redo: []}};
		const viewHistory = () => histories[isL3() ? 'l3' : 'l2'];
		Object.defineProperties(ed, {
			undo: {get: () => viewHistory().undo, enumerable: true},
			redo: {get: () => viewHistory().redo, enumerable: true}
		});
		function clearHistory() {
			Object.values(histories).forEach((h) => { h.undo.length = 0; h.redo.length = 0; });
			ed.lastCoalesce = null;
		}

		// ------------------------------------------------------------ storage adapters
		function serverApi(ctx) {
			const H = ctx.helpers;
			async function json(r) {
				const t = await r.text();
				let j;
				try { j = JSON.parse(t); } catch (e) { throw new Error(tr('Cannot parse server response (HTTP {status})', {status: r.status})); }
				if (j.error) throw Object.assign(new Error((j.error.messages || [j.error.title || 'error']).join(' / ')), j.error);
				return j;
			}
			const get = async (params) => json(await fetch(H.zbxUrl('linklens.layout.get', params), {credentials: 'same-origin'}));
			async function post(action, fields) {
				const fd = new FormData();
				for (const k in fields) fd.append(k, fields[k]);
				const tokens = ctx.cfg.csrf_tokens || {};
				if (ctx.cfg.csrf_field && tokens[action]) fd.append(ctx.cfg.csrf_field, tokens[action]);
				return json(await fetch(H.zbxUrl(action), {method: 'POST', body: fd, credentials: 'same-origin'}));
			}
			return {
				list: async () => (await get()).layouts || [],
				// the hosts of the map: the server leaves out entries about neighbors not in Zabbix the user cannot see there
				load: async (name) => {
					const scope = st.ctx.scope || {};
					return (await get({name, groupids: scope.groupids || [], hostids: scope.hostids || []})).layout;
				},
				save: (name, layout, base, force) => post('linklens.layout.save',
					{name, layout: JSON.stringify(layout), base_updated: base || 0, force: force ? 1 : 0}),
				remove: (name) => post('linklens.layout.delete', {name})
			};
		}

		// demo page: layouts in localStorage
		function localApi() {
			const KEY = 'linklens.layouts.demo';
			const all = () => JSON.parse(localStorage.getItem(KEY) || '{}');
			const put = (o) => localStorage.setItem(KEY, JSON.stringify(o));
			return {
				list: async () => Object.values(all()).map((l) => ({name: l.name, updated: l.updated, updated_by: l.updated_by}))
					.sort((a, b) => a.name.localeCompare(b.name, 'ja')),
				load: async (name) => all()[name] || null,
				save: async (name, layout, base, force) => {
					const o = all();
					if (o[name] && !force && base && o[name].updated !== base) {
						throw Object.assign(new Error('conflict'), {code: 'conflict', updated_by: o[name].updated_by});
					}
					const updated = Math.floor(Date.now() / 1000);
					o[name] = Object.assign(clone(layout), {name, updated, updated_by: 'demo'});
					put(o);
					return {name, updated, updated_by: 'demo'};
				},
				remove: async (name) => { const o = all(); delete o[name]; put(o); return {}; }
			};
		}

		// ------------------------------------------------------------ dialogs
		function toast(msg, err) {
			const t = document.createElement('div');
			t.className = 'pmx-toast' + (err ? ' err' : '');
			t.textContent = msg;
			document.body.appendChild(t);
			setTimeout(() => t.remove(), err ? 4500 : 2200);
		}

		function ask(title, value) {
			return new Promise((resolve) => {
				const bg = document.createElement('div');
				bg.className = 'pmx-modal-bg';
				bg.innerHTML = `<div class="pmx-modal"><h4>${esc(title)}</h4><input type="text" value="${esc(value || '')}" maxlength="100">
					<div class="pmx-row" style="justify-content:flex-end"><button class="pmx-pill" data-r="0">${tr('Cancel')}</button>
					<button class="pmx-pill primary" data-r="1">OK</button></div></div>`;
				document.body.appendChild(bg);
				const inp = bg.querySelector('input');
				inp.focus();
				inp.select();
				const done = (ok) => { const v = inp.value.trim(); bg.remove(); resolve(ok && v ? v : null); };
				bg.addEventListener('click', (e) => {
					if (e.target === bg) done(false);
					const r = e.target.getAttribute && e.target.getAttribute('data-r');
					if (r != null) done(r === '1');
				});
				inp.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') done(true);
					if (e.key === 'Escape') done(false);
					e.stopPropagation();
				});
			});
		}

		function closeMenu() {
			if (ed.menu) { ed.menu.remove(); ed.menu = null; }
			if (ed.menuBtn) { ed.menuBtn.setAttribute('aria-expanded', 'false'); ed.menuBtn = null; }
		}

		function openMenu(anchor, items) {
			closeMenu();
			const m = document.createElement('div');
			m.className = 'pmx-menu';
			// pro: a Pro feature in the free edition, shown grayed out with the "Pro" badge, not selectable; off: not
			// available now (grayed out, not selectable); icon: markup of an icon (I) before the label; sep: a line
			// between groups (no entry)
			const proTip = esc(tr('This feature is available in LinkLens Pro.'));
			m.innerHTML = items.length ? items.map((it, i) => {
				if (it.sep) return '<hr class="pmx-menu-sep">';
				const label = (it.icon || '') + esc(it.label);
				return (it.pro
					? `<div data-i="${i}" class="pmx-off" aria-disabled="true" title="${proTip}">${label} <span class="pm-pro-badge">Pro</span>`
					: it.off ? `<div data-i="${i}" class="pmx-off" aria-disabled="true">${label}`
						: `<div data-i="${i}">${label}`) + '</div>';
			}).join('')
				: ('<div style="color:var(--pmx-sub);cursor:default">' + tr('Nothing here') + '</div>');
			const r = anchor.getBoundingClientRect(), rr = st.root.getBoundingClientRect();
			m.style.left = (r.left - rr.left) + 'px';
			m.style.top = (r.bottom - rr.top + 6) + 'px';
			st.root.appendChild(m);
			// near the right end of the bar: inside the map, right-aligned with its button
			if (r.left - rr.left + m.offsetWidth > rr.width) m.style.left = Math.max(0, r.right - rr.left - m.offsetWidth) + 'px';
			ed.menu = m;
			if (anchor.hasAttribute('aria-expanded')) { anchor.setAttribute('aria-expanded', 'true'); ed.menuBtn = anchor; }
			m.addEventListener('click', (e) => {
				const d = e.target.closest('[data-i]');
				// a Pro / unavailable entry, a line or the padding: the menu stays open
				if (!d || d.classList.contains('pmx-off')) { e.stopPropagation(); return; }
				closeMenu();
				items[+d.dataset.i].run();
			});
			setTimeout(() => document.addEventListener('click', closeMenu, {once: true}), 0);
		}

		function download(name, blob) {
			const a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.download = name;
			document.body.appendChild(a);
			a.click();
			setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
		}

		const fileName = (s) => s.replace(/[\\/:*?"<>|\s]+/g, '_');

		// background image from a file: at most BG_SIDE px on the longer side (a larger one, or a large file, is
		// scaled down to JPEG), placed over the map
		const BG_SIDE = 2400;
		function chooseBackground() {
			const f = document.createElement('input');
			f.type = 'file';
			f.accept = 'image/png,image/jpeg,image/webp,image/gif';
			f.onchange = () => {
				const file = f.files && f.files[0];
				if (!file) return;
				const rd = new FileReader();
				rd.onload = () => {
					const img = new Image();
					img.onload = () => setBackground(String(rd.result), img, file.size);
					img.onerror = () => toast(tr('Cannot read the image.'), true);
					img.src = String(rd.result);
				};
				rd.readAsDataURL(file);
			};
			f.click();
		}

		function setBackground(src, img, bytes) {
			let w = img.naturalWidth, h = img.naturalHeight;
			if (!w || !h) { toast(tr('Cannot read the image.'), true); return; }
			if (Math.max(w, h) > BG_SIDE || bytes > 1572864 || !/^data:image\/(png|jpeg|webp|gif);/.test(src)) {
				const k = Math.min(1, BG_SIDE / Math.max(w, h));
				const c = document.createElement('canvas');
				c.width = Math.round(w * k); c.height = Math.round(h * k);
				const g = c.getContext('2d');
				g.fillStyle = '#fff';
				g.fillRect(0, 0, c.width, c.height);
				g.drawImage(img, 0, 0, c.width, c.height);
				src = c.toDataURL('image/jpeg', 0.85);
				w = c.width; h = c.height;
			}
			if (src.length > core.IMAGE_MAX) { toast(tr('The image is too large.'), true); return; }
			// over the map: as wide as what is drawn (else its own size), centered on it
			const W = core.world(), had = st.layout.background;
			delete st.layout.background;
			const b = core.bbox(W);
			if (had) st.layout.background = had;
			const bw = b ? b.w : w, bh = bw * h / w;
			const B = {src, x: Math.round(b ? b.x : 0), y: Math.round(b ? b.y + (b.h - bh) / 2 : 0), w: Math.round(bw), h: Math.round(bh), opacity: 1};
			if (!ed.edit) setEdit(true);
			mutate(() => { st.layout.background = B; });
			select({kind: 'bg', id: 'bg'});
		}

		// ------------------------------------------------------------ toolbar
		// main bar: [layout picker] [save | menu: save as, delete] [edit] ... [display (viewer), export (menu: image,
		// draw.io, Excel | Zabbix map generation | JSON export, JSON import), search (viewer)]
		// edit bar (edit mode, under the main bar): line tool, undo / redo, hidden, auto arrange, editor settings
		// palette (edit mode): column at the top left of the map
		function buildBars() {
			const main = st.root.querySelector('.pmx-bar-main');
			main.insertAdjacentHTML('afterbegin', `
				<span class="pmx-grp"><span class="pmx-lbl">${I.folder}${tr('Layout')}</span><select class="pmx-sel-layout" data-a="pick"></select><span class="pmx-dirty" title="${esc(tr('There are unsaved changes'))}"></span>
				<button class="pmx-pill" data-a="back" hidden></button></span>
				${canEdit() ? `<span class="pmx-grp"><span class="pmx-split"><button class="pmx-pill primary" data-a="save">${I.save}${tr('Save')}</button><button
					class="pmx-pill primary" data-a="savemenu" aria-haspopup="true" title="${esc(tr('More'))}" aria-label="${esc(tr('More'))}">${CARET}</button></span>
				<span class="pmx-sep"></span>
				<button class="pmx-pill" data-a="edit">${I.edit}${tr('Edit')}</button></span>` : ''}`);
			// before the device search (right end of the bar)
			const find = main.querySelector('.pmx-find');
			(find || main).insertAdjacentHTML(find ? 'beforebegin' : 'beforeend', `
				<button class="pmx-pill" data-a="more" aria-haspopup="true" aria-expanded="false">${I.download}${tr('Export')}${CARET}</button>`);
			main.querySelector('[data-a=pick]').addEventListener('change', onPick);

			// edit bar (shown in edit mode)
			const bar2 = document.createElement('div');
			bar2.className = 'pmx-bar pmx-bar2';
			bar2.style.display = 'none';
			bar2.innerHTML = `<span class="pmx-grp">
					<button class="pmx-pill" data-a="tool-link" title="${esc(tr('Drag from device to device to draw a line'))}">${I.link}${tr('Draw line')}</button>
					<button class="pmx-pill icon" data-a="undo" title="${esc(tr('Undo (Ctrl+Z)'))}" aria-label="${esc(tr('Undo (Ctrl+Z)'))}">${I.undo}</button>
					<button class="pmx-pill icon" data-a="redo" title="${esc(tr('Redo (Ctrl+Y)'))}" aria-label="${esc(tr('Redo (Ctrl+Y)'))}">${I.redo}</button></span>
				<span class="pmx-grp"><span class="pmx-sep"></span>
					<button class="pmx-pill" data-a="hidden">${I.eye}${tr('Hidden')}<b class="pmx-hcount">0</b></button>
					<button class="pmx-pill" data-a="relayout" title="${esc(tr('Re-arrange LLDP devices automatically'))}">${I.magic}${tr('Auto arrange')}${CARET}</button>
					<button class="pmx-pill" data-a="bg">${I.image}${tr('Background image')}${CARET}</button></span>
				<span class="pmx-grp"><span class="pmx-sep"></span>
					<label class="pmx-chk"><input type="checkbox" data-s="snap">${tr('Snap to grid')}</label>
					<label class="pmx-chk"><input type="checkbox" data-s="sketch">${tr('Hand-drawn')}</label>
					<label class="pmx-chk"><input type="checkbox" data-s="elbow">${tr('Right-angle lines')}</label></span>`;
			main.after(bar2);
			bar2.querySelectorAll('input[data-s]').forEach((c) => c.addEventListener('change', () => {
				mutate(() => { st.layout.settings[c.dataset.s] = c.checked; });
			}));

			// palette: device types, then area and note
			const pal = document.createElement('div');
			pal.className = 'pmx-palette';
			pal.style.display = 'none';
			const item = (kind, title, icon, label) => `<div class="pmx-pal" draggable="true" data-add="${kind}" title="${esc(title)}">
				<svg viewBox="-16 -16 32 32">${icon}</svg>${label}</div>`;
			const add = tr('Drag onto the map / click to add in the center');
			pal.innerHTML = Object.keys(TYPES).map((t) => item(t, add,
				`<circle r="15" fill="${TYPES[t].color}"/><g class="pmx-ico">${GLYPH[t]}</g>`, esc(tr(TYPES[t].label)))).join('') +
				'<div class="pmx-pal-sep"></div>' +
				item('area', tr('Area (floor, room, ...)'),
					'<rect x="-12" y="-9" width="24" height="18" rx="5" fill="#ffd27a55" stroke="#f0b43c" stroke-width="2" stroke-dasharray="4 3"/>', tr('Area')) +
				item('note', tr('Sticky note'), `<rect x="-10" y="-10" width="20" height="20" rx="2" fill="${NOTE_COLORS[0]}" transform="rotate(-6)"/>`, tr('Note'));
			st.stage.appendChild(pal);
			pal.querySelectorAll('[data-add]').forEach((p) => {
				p.addEventListener('dragstart', (e) => {
					e.dataTransfer.setData('text/plain', 'pmx:' + p.dataset.add);
					e.dataTransfer.effectAllowed = 'copy';
				});
				p.addEventListener('click', () => {
					const v = core.viewCenter();
					addItem(p.dataset.add, v.x, v.y);
				});
			});
		}

		function updateBars(r) {
			const sel = r.querySelector('[data-a=pick]');
			const names = ed.layouts.map((l) => l.name);
			if (ed.current && !names.includes(ed.current)) names.push(ed.current);
			sel.innerHTML = `<option value="">${tr('(automatic layout, not saved)')}</option>` +
				names.map((n) => {
					const m = layoutMeta(n);
					const owner = m && m.can_edit === false && m.owner ? ' (' + tr('owner: {user}', {user: m.owner}) + ')' : '';
					return `<option value="${esc(n)}"${n === ed.current ? ' selected' : ''}>${esc(n + owner)}</option>`;
				}).join('');
			r.querySelector('.pmx-dirty').classList.toggle('show', isDirty());
			const back = r.querySelector('[data-a=back]');
			back.hidden = !ed.trail.length;
			if (ed.trail.length) {
				const prev = ed.trail[ed.trail.length - 1];
				back.textContent = '← ' + core.trunc(prev || tr('(automatic layout, not saved)'), 24);
				back.title = tr('Back');
			}
			const q = (a) => r.querySelector(`[data-a=${a}]`);
			if (q('edit')) {
				q('edit').classList.toggle('edit-on', ed.edit);
				q('edit').innerHTML = ed.edit ? I.done + tr('Finish editing') : I.edit + tr('Edit');
				q('save').title = ed.current && !ownsLayout(ed.current)
					? tr('Only the owner ({owner}) or a Super admin can change this layout. Use "Save as" to keep your own copy.',
						{owner: (layoutMeta(ed.current) || {}).owner || '?'})
					: '';
			}
			r.querySelector('.pmx-bar2').style.display = ed.edit ? '' : 'none';
			r.querySelector('.pmx-palette').style.display = ed.edit && !isL3() ? '' : 'none';
			// L3 view: placing and bending only
			['tool-link', 'hidden', 'bg'].forEach((a) => { q(a).hidden = isL3(); });
			q('undo').disabled = !ed.undo.length;
			q('redo').disabled = !ed.redo.length;
			q('tool-link').classList.toggle('on', ed.tool === 'link');
			r.querySelector('.pmx-hcount').textContent = hiddenList().length;
		}

		function setTool(tool) {
			ed.tool = tool;
			st.svg.classList.toggle('tool-link', tool === 'link');
		}

		function setEdit(on) {
			ed.edit = on;
			setTool('select');
			if (!on) st.sel = null;
			core.draw(); renderPanel(); core.updateBars();
			if (st.autoFit) core.fit();  // the palette is shown / hidden: keep the map beside it
		}

		const ACTIONS = {
			edit: () => setEdit(!ed.edit),
			save: () => save(false),
			// save as / delete this layout (only by its owner)
			savemenu: (b) => openMenu(b, [
				{label: tr('Save as'), run: () => save(true)},
				{label: tr('Delete this layout'), run: removeLayout, off: !ed.current || !ownsLayout(ed.current)}
			]),
			undo: () => undo(),
			redo: () => redo(),
			'tool-link': () => { setTool(ed.tool === 'link' ? 'select' : 'link'); core.draw(); core.updateBars(); },
			hidden: (b) => openMenu(b, hiddenList().map((h) => ({
				label: (tr('Show again:') + ' ') + h.label,
				run: () => mutate(() => { delete (h.kind === 'node' ? st.layout.nodes : st.layout.links)[h.id].hidden; })
			}))),
			back: () => goBack(),
			bg: (b) => openMenu(b, [
				{label: tr('Choose an image...'), run: chooseBackground},
				...(st.layout.background ? [
					{label: tr('Adjust position and size'), run: () => select({kind: 'bg', id: 'bg'})},
					{label: tr('Delete'), run: () => { mutate(() => { delete st.layout.background; }); select(null); }}
				] : [])
			]),
			relayout: (b) => openMenu(b, Object.keys(ARRANGES).map((k) => ({
				label: (k === st.layout.settings[arrangeKey()] ? '✓ ' : ' ') + tr(ARRANGES[k]),
				run: () => relayout(k)
			}))),
			// by use: documents of the map (image, draw.io, Excel) | Zabbix maps | the layout itself, out and in (JSON)
			// ("Fit to view" is with the zoom buttons on the map)
			more: (b) => openMenu(b, [
				{label: tr('Save as image'), icon: I.image, run: exportPng},
				// free edition: the entries stay, grayed out and marked "Pro"
				{label: tr('Export for draw.io'), icon: I.download, run: () => PRO.exportDrawio(), pro: !isPro()},
				// left out of the menu where the Pro page cannot write it (linklens_map_pro.js: canWorkbook())
				...(isPro() && !PRO.canWorkbook() ? [] : [
					{label: tr('Export as Excel workbook'), icon: I.download, run: () => PRO.exportWorkbook(), pro: !isPro()}]),
				// the dialog of the main page (linklens.js), not in the dashboard widget
				...(st.ctx.helpers.generate ? [{sep: true},
					{label: tr('Generate Zabbix maps'), icon: I.sysmap, run: st.ctx.helpers.generate, pro: !isPro()}] : []),
				{sep: true},
				{label: tr('Export layout as JSON'), icon: I.download, run: () => PRO.exportJson(), pro: !isPro()},
				{label: tr('Import layout from JSON'), icon: I.upload, run: () => PRO.importJson(), pro: !isPro()}
			])
		};

		// the view shown only: its style, and its positions and bends (the L3 view) or those of the devices found by LLDP
		function relayout(style) {
			const l3 = isL3();
			if (!confirm(l3 ? tr('Reset the positions and bends of the L3 view and arrange it automatically.')
				: tr('Reset the positions and bends of devices found by LLDP and arrange them automatically.\n(Manually added devices, areas and notes are kept.)'))) return;
			mutate(() => {
				st.layout.settings[arrangeKey()] = style;
				if (l3) { st.layout.l3_nodes = {}; st.layout.l3_links = {}; }
				else {
					Object.values(st.layout.nodes).forEach((o) => { delete o.x; delete o.y; });
					Object.values(st.layout.links).forEach((o) => { delete o.bend; });
				}
				core.computeAutoPos();
			});
			core.fit();
		}

		// ------------------------------------------------------------ mutations / history
		// snap: the layout before the change (layoutJson()); both: a change of both views (a layout imported), a step
		// of each history
		function pushUndo(snap, both) {
			(both ? Object.values(histories) : [viewHistory()]).forEach((h) => {
				h.undo.push(snap);
				if (h.undo.length > 100) h.undo.shift();
				h.redo.length = 0;
			});
		}

		// fn changes st.layout; changes with the same coalesceKey within 1.5 s are one undo step (typing, nudging);
		// both: see pushUndo()
		function mutate(fn, coalesceKey, both) {
			const now = Date.now();
			const co = coalesceKey && ed.lastCoalesce && ed.lastCoalesce.key === coalesceKey && now - ed.lastCoalesce.t < 1500;
			if (!co) pushUndo(layoutJson(st.layout), both);
			ed.lastCoalesce = coalesceKey ? {key: coalesceKey, t: now} : null;
			fn();
			core.draw();
			core.updateBars();
		}

		/**
		 * The layout shown with the part that the view shown edits taken from a step of its history (json): the L3
		 * view its positions, bends and arrangement style, the physical view everything else.
		 */
		function restoreView(json) {
			const snap = fromJson(json), L = st.layout;
			if (isL3()) {
				L.l3_nodes = snap.l3_nodes;
				L.l3_links = snap.l3_links;
				L.settings.l3_arrange = snap.settings.l3_arrange;
			}
			else {
				snap.settings.l3_arrange = L.settings.l3_arrange;
				st.layout = Object.assign(snap, {l3_nodes: L.l3_nodes, l3_links: L.l3_links});
			}
		}

		function undo() {
			const h = viewHistory();
			if (!h.undo.length) return;
			h.redo.push(layoutJson(st.layout));
			restoreView(h.undo.pop());
			afterRestore();
		}

		function redo() {
			const h = viewHistory();
			if (!h.redo.length) return;
			h.undo.push(layoutJson(st.layout));
			restoreView(h.redo.pop());
			afterRestore();
		}

		function afterRestore() {
			core.computeAutoPos();
			if (st.sel && !selExists(st.sel)) st.sel = null;
			core.draw();
			renderPanel();
			core.updateBars();
		}

		function selExists(s) {
			const W = core.world();
			if (s.kind === 'node') return !!W.nodes[s.id];
			if (s.kind === 'nodes') return s.ids.every((id) => !!W.nodes[id]);
			if (s.kind === 'link') return W.links.some((l) => l.id === s.id);
			if (s.kind === 'area') return st.layout.areas.some((a) => a.id === s.id);
			if (s.kind === 'note') return st.layout.notes.some((a) => a.id === s.id);
			if (s.kind === 'bg') return !!st.layout.background;
			return false;
		}

		const snap = (v) => st.layout.settings.snap ? Math.round(v / GRID) * GRID : Math.round(v);

		function nodeOverride(id) {
			return st.layout.nodes[id] = st.layout.nodes[id] || {};
		}

		function linkOverride(id) {
			return st.layout.links[id] = st.layout.links[id] || {};
		}

		// L3 view: position of a device / subnet, bend of a line
		function l3NodeOverride(id) {
			return st.layout.l3_nodes[id] = st.layout.l3_nodes[id] || {};
		}

		function l3LinkOverride(id) {
			return st.layout.l3_links[id] = st.layout.l3_links[id] || {};
		}

		const customNode = (id) => st.layout.custom_nodes.find((n) => n.id === id);
		const customLink = (id) => st.layout.custom_links.find((l) => l.id === id);
		const areaOf = (id) => st.layout.areas.find((a) => a.id === id);
		const noteOf = (id) => st.layout.notes.find((n) => n.id === id);

		// Areas: a device / note moves with an area when it was dropped into it (area.members), not because the area
		// was created, moved or resized over it. Areas saved before "members" existed carry whatever is inside, and get
		// their members from that the first time they are moved.
		const inArea = (a, x, y) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h;

		// what moves with the area: members that are inside (a member moved out by the automatic arrangement stays)
		function areaContents(a) {
			const m = Array.isArray(a.members) ? new Set(a.members) : null;
			const ok = (id, x, y) => inArea(a, x, y) && (!m || m.has(id));
			return {
				nodes: Object.values(st.W.nodes).filter((n) => !n.hidden && ok(n.id, n.x, n.y)),
				notes: st.layout.notes.filter((n) => ok(n.id, n.x, n.y))
			};
		}

		// an item dropped at x, y: member of the areas it is in, no longer of the others
		function updateMembership(id, x, y) {
			st.layout.areas.forEach((a) => {
				if (!Array.isArray(a.members)) return;  // older area: carries what is inside anyway
				const i = a.members.indexOf(id), inside = inArea(a, x, y);
				if (inside && i < 0) a.members.push(id);
				else if (!inside && i >= 0) a.members.splice(i, 1);
			});
		}

		function forgetMember(id) {
			st.layout.areas.forEach((a) => {
				if (Array.isArray(a.members)) a.members = a.members.filter((m) => m !== id);
			});
		}

		// what the property panel / arrow keys change: the hand-added item, or the override of an LLDP device / link
		function targetOf(s) {
			if (isL3()) return s.kind === 'node' ? l3NodeOverride(s.id) : s.kind === 'link' ? l3LinkOverride(s.id) : null;
			if (s.kind === 'node') return customNode(s.id) || nodeOverride(s.id);
			if (s.kind === 'link') return customLink(s.id) || linkOverride(s.id);
			if (s.kind === 'area') return areaOf(s.id);
			if (s.kind === 'bg') return st.layout.background || null;
			return noteOf(s.id);
		}

		// persist positions of every auto node so the layout is stable when new devices appear (those of the physical
		// view, also when the L3 view is shown)
		function snapshotPositions() {
			Object.values(core.inMode('l2', () => core.world()).nodes).forEach((n) => {
				if (!n.auto) return;
				const o = nodeOverride(n.id);
				if (o.x == null) { o.x = n.x; o.y = n.y; }
			});
		}

		function setNodePos(id, x, y) {
			if (isL3()) {
				// first move in the L3 view: pin every position of the L3 view shown, as in the physical view
				if (!Object.values(st.layout.l3_nodes).some((o) => o.x != null)) {
					Object.values(st.W.nodes).forEach((n) => { Object.assign(l3NodeOverride(n.id), {x: n.x, y: n.y}); });
				}
				Object.assign(l3NodeOverride(id), {x, y});
				return;
			}
			const c = customNode(id);
			// first manual move of an LLDP device: pin every auto position so nothing else jumps later
			if (!c && !st.data.nodes.some((n) => st.layout.nodes[n.id] && st.layout.nodes[n.id].x != null)) snapshotPositions();
			Object.assign(c || nodeOverride(id), {x, y});
		}

		function addItem(kind, x, y) {
			if (!ed.edit || isL3()) return;
			const L = st.layout;
			if (kind === 'area') {
				// empty: the devices below a new area are not taken in (drag them into the area)
				const a = {id: uid('a:'), x: snap(x - 160), y: snap(y - 100), w: 320, h: 200, title: tr('Area'),
					color: AREA_COLORS[L.areas.length % AREA_COLORS.length], members: []};
				mutate(() => L.areas.push(a));
				select({kind: 'area', id: a.id});
			}
			else if (kind === 'note') {
				const n = {id: uid('m:'), x: snap(x - 70), y: snap(y - 25), text: tr('Note'), color: NOTE_COLORS[0],
					rot: +(Math.random() * 4 - 2).toFixed(1)};
				mutate(() => { L.notes.push(n); updateMembership(n.id, n.x, n.y); });
				select({kind: 'note', id: n.id});
			}
			else if (Object.prototype.hasOwnProperty.call(TYPES, kind)) {	// a device type (not any text dropped)
				const count = L.custom_nodes.filter((n) => n.type === kind).length + 1;
				const n = {id: uid('c:'), type: kind, label: tr(TYPES[kind].label) + ' ' + count, sub: '', x: snap(x), y: snap(y), color: ''};
				mutate(() => { L.custom_nodes.push(n); updateMembership(n.id, n.x, n.y); });
				select({kind: 'node', id: n.id});
			}
		}

		// hand-added items are deleted, LLDP devices / links hidden
		function removeSelected() {
			const s = st.sel;
			if (!s || !ed.edit || isL3()) return;
			mutate(() => {
				const L = st.layout;
				const removeNode = (id) => {
					if (customNode(id)) {
						L.custom_nodes = L.custom_nodes.filter((n) => n.id !== id);
						L.custom_links = L.custom_links.filter((l) => l.a !== id && l.b !== id);
						forgetMember(id);
					}
					else nodeOverride(id).hidden = true;
				};
				if (s.kind === 'node') removeNode(s.id);
				else if (s.kind === 'nodes') s.ids.forEach(removeNode);
				else if (s.kind === 'link') {
					if (customLink(s.id)) L.custom_links = L.custom_links.filter((l) => l.id !== s.id);
					else linkOverride(s.id).hidden = true;
				}
				else if (s.kind === 'area') L.areas = L.areas.filter((a) => a.id !== s.id);
				else if (s.kind === 'note') { L.notes = L.notes.filter((a) => a.id !== s.id); forgetMember(s.id); }
				else if (s.kind === 'bg') delete L.background;
			});
			select(null);
		}

		function hiddenList() {
			if (!st.data) return [];
			const L = st.layout, out = [];
			const label = (id) => { const n = st.data.nodes.find((x) => x.id === id); return n ? n.label : '?'; };
			st.data.nodes.forEach((n) => {
				if (L.nodes[n.id] && L.nodes[n.id].hidden) out.push({kind: 'node', id: n.id, label: tr('Device:') + ' ' + n.label});
			});
			st.data.links.forEach((l) => {
				if (L.links[l.id] && L.links[l.id].hidden) {
					out.push({kind: 'link', id: l.id, label: `${tr('Line:')} ${label(l.a)} ${l.a_port} ⇔ ${label(l.b)} ${l.b_port}`});
				}
			});
			return out;
		}

		// ------------------------------------------------------------ pointer (hooks of linklens_map.js)
		// devices selected (several with Shift+click: {kind: 'nodes', ids})
		function selectedNodes() {
			const s = st.sel;
			return !s ? [] : s.kind === 'node' ? [s.id] : s.kind === 'nodes' ? s.ids.slice() : [];
		}

		function selectNodes(ids) {
			select(!ids.length ? null : ids.length === 1 ? {kind: 'node', id: ids[0]} : {kind: 'nodes', ids});
		}

		// drag of the selected devices together: the device under the pointer snaps to the grid, the others keep their
		// distance to it
		function groupDrag(base, id, p, ids) {
			const n = st.W.nodes[id];
			const carry = ids.filter((x) => st.W.nodes[x]).map((x) => ({id: x, x: st.W.nodes[x].x, y: st.W.nodes[x].y}));
			return Object.assign(base, {type: 'nodes', id, px: p.x, py: p.y, nx: n.x, ny: n.y, carry});
		}

		function pointerDown(t, p, base, e) {
			closeMenu();
			if (!ed.edit) return null;
			if (!t) { select(null); return null; }  // background: deselect and pan
			const L = st.layout, W = st.W;
			base.snap = layoutJson(L);               // undo step when the drag moved something
			if (isL3() && !['node', 'link', 'bend'].includes(t.kind)) return null;
			if ((t.kind === 'node' && ed.tool === 'link') || t.kind === 'connector') {
				return Object.assign(base, {type: 'connect', from: t.id, px: p.x, py: p.y});
			}
			if (t.kind === 'node' && e && e.shiftKey) {
				// Shift+click: add the device to the selection (and drag them all), or take it out
				const ids = selectedNodes(), i = ids.indexOf(t.id);
				if (i >= 0) { ids.splice(i, 1); selectNodes(ids); return Object.assign(base, {type: 'none'}); }
				ids.push(t.id);
				selectNodes(ids);
				return groupDrag(base, t.id, p, ids);
			}
			if (t.kind === 'node' && st.sel && st.sel.kind === 'nodes' && st.sel.ids.includes(t.id)) {
				// a device of the selection: they move together; a click without moving selects that device alone
				return Object.assign(groupDrag(base, t.id, p, st.sel.ids), {single: true});
			}
			if (t.kind === 'node') {
				select({kind: 'node', id: t.id});
				const n = W.nodes[t.id];
				return Object.assign(base, {type: 'node', id: t.id, ox: p.x - n.x, oy: p.y - n.y});
			}
			if (t.kind === 'link' || t.kind === 'bend') {
				select({kind: 'link', id: t.id});
				return Object.assign(base, {type: 'bend', id: t.id});
			}
			if (t.kind === 'bg') {
				const B = st.layout.background;
				return Object.assign(base, {type: 'bg', ox: p.x - B.x, oy: p.y - B.y});
			}
			if (t.kind === 'bgresize') {
				// the bottom right corner follows the pointer, the image keeps its shape
				const B = st.layout.background;
				return Object.assign(base, {type: 'bgresize', ox: p.x - (B.x + B.w), oy: p.y - (B.y + B.h), ratio: B.h / B.w});
			}
			if (t.kind === 'nresize') {
				// note size: the bottom right corner follows the pointer, the text is scaled with the note
				const n = noteOf(t.id), z = core.noteSize(n), q = noteLocal(n, p);
				return Object.assign(base, {type: 'nresize', id: t.id, ox: q.x - z.w, oy: q.y - z.h, bw: z.bw, bh: z.bh});
			}
			if (t.kind === 'resize') {
				const a = areaOf(t.id);
				return Object.assign(base, {type: 'resize', id: t.id, ox: p.x - (a.x + a.w), oy: p.y - (a.y + a.h)});
			}
			if (t.kind === 'area') {
				// the member devices and notes move with the area
				select({kind: 'area', id: t.id});
				const a = areaOf(t.id), c = areaContents(a);
				const carry = c.nodes.map((n) => ({id: n.id, x: n.x, y: n.y}));
				const notes = c.notes.map((n) => ({id: n.id, x: n.x, y: n.y}));
				return Object.assign(base, {type: 'area', id: t.id, px: p.x, py: p.y, ax: a.x, ay: a.y, carry, notes});
			}
			if (t.kind === 'note') {
				select({kind: 'note', id: t.id});
				const n = noteOf(t.id);
				return Object.assign(base, {type: 'note', id: t.id, ox: p.x - n.x, oy: p.y - n.y});
			}
			return null;
		}

		function dragMove(d, p) {
			if (d.type === 'connect') {
				d.px = p.x; d.py = p.y;
				core.drawUi();
				return;
			}
			if (d.type === 'none') return;
			if (d.type === 'node') setNodePos(d.id, snap(p.x - d.ox), snap(p.y - d.oy));
			else if (d.type === 'nodes') {
				const dx = snap(d.nx + p.x - d.px) - d.nx, dy = snap(d.ny + p.y - d.py) - d.ny;
				d.carry.forEach((c) => setNodePos(c.id, c.x + dx, c.y + dy));
			}
			else if (d.type === 'note') Object.assign(noteOf(d.id), {x: snap(p.x - d.ox), y: snap(p.y - d.oy)});
			else if (d.type === 'area') {
				const a = areaOf(d.id);
				if (!Array.isArray(a.members)) a.members = d.carry.concat(d.notes).map((c) => c.id);  // older area
				const dx = snap(d.ax + p.x - d.px) - d.ax, dy = snap(d.ay + p.y - d.py) - d.ay;
				a.x = d.ax + dx; a.y = d.ay + dy;
				d.carry.forEach((c) => setNodePos(c.id, c.x + dx, c.y + dy));
				d.notes.forEach((c) => Object.assign(noteOf(c.id), {x: c.x + dx, y: c.y + dy}));
			}
			else if (d.type === 'bg') Object.assign(st.layout.background, {x: snap(p.x - d.ox), y: snap(p.y - d.oy)});
			else if (d.type === 'bgresize') {
				const B = st.layout.background;
				B.w = Math.max(40, Math.round(p.x - d.ox - B.x));
				B.h = Math.round(B.w * d.ratio);
			}
			else if (d.type === 'nresize') {
				const n = noteOf(d.id), q = noteLocal(n, p), x = q.x - d.ox, y = q.y - d.oy;
				// along the diagonal: the note keeps its shape
				const k = (x * d.bw + y * d.bh) / (d.bw * d.bw + d.bh * d.bh);
				n.scale = Math.round(Math.max(core.NOTE_SCALE[0], Math.min(core.NOTE_SCALE[1], k)) * 100) / 100;
				if (n.scale === 1) delete n.scale;
			}
			else if (d.type === 'resize') {
				const a = areaOf(d.id);
				a.w = Math.max(120, snap(p.x - d.ox - a.x)); a.h = Math.max(80, snap(p.y - d.oy - a.y));
			}
			else if (d.type === 'bend') {
				// a curve: the bend; a right-angle line: where its middle segment is (halfway: 0)
				const l = st.W.links.find((x) => x.id === d.id);
				let b = core.lineGeom(st.W.nodes[l.a], st.W.nodes[l.b], l).drag(p);
				if (Math.abs(b) < 6) b = 0;
				targetOf({kind: 'link', id: d.id}).bend = Math.round(b);
			}
			core.drawSoon();  // one redraw per frame, not per pointer event (large maps)
		}

		function dragEnd(d, e) {
			if (d.type === 'connect') {
				const el = document.elementFromPoint(e.clientX, e.clientY);
				const tn = el && el.closest && el.closest('[data-kind=node]');
				core.drawUi();
				if (tn && tn.dataset.id !== d.from) {
					const l = {id: uid('l:'), a: d.from, b: tn.dataset.id, label: '', color: '', style: 'solid', width: 0, bend: null};
					mutate(() => st.layout.custom_links.push(l));
					select({kind: 'link', id: l.id});
					toast(tr('Line added'));
				}
				return;
			}
			if (d.type === 'none') return;
			if (d.type === 'nodes' && !d.moved && d.single) { select({kind: 'node', id: d.id}); return; }
			if (d.moved) {
				if (isL3()) { /* no areas in the L3 view */ }
				else if (d.type === 'node') { const n = st.W.nodes[d.id]; updateMembership(d.id, n.x, n.y); }
				else if (d.type === 'nodes') d.carry.forEach((c) => { const n = st.W.nodes[c.id]; updateMembership(c.id, n.x, n.y); });
				else if (d.type === 'note') { const n = noteOf(d.id); updateMembership(d.id, n.x, n.y); }
				pushUndo(d.snap);
				ed.lastCoalesce = null;
				core.updateBars();
			}
		}

		// a note is drawn rotated (note.rot) around its top left corner: map position p in the note's own axes, and back
		function noteLocal(n, p) {
			const r = -core.noteRot(n) * Math.PI / 180, x = p.x - n.x, y = p.y - n.y;
			return {x: x * Math.cos(r) - y * Math.sin(r), y: x * Math.sin(r) + y * Math.cos(r)};
		}
		function noteMap(n, x, y) {
			const r = core.noteRot(n) * Math.PI / 180;
			return {x: n.x + x * Math.cos(r) - y * Math.sin(r), y: n.y + x * Math.sin(r) + y * Math.cos(r)};
		}

		// handles of the selection, the line being drawn
		function drawUi(W) {
			const sel = st.sel;
			let s = '';
			if (ed.edit && sel) {
				if (sel.kind === 'node' && W.nodes[sel.id] && !W.nodes[sel.id].hidden && !isL3()) {
					const n = W.nodes[sel.id], w = core.nodeW(n);
					s += `<g class="pmx-conn" data-kind="connector" data-id="${esc(n.id)}" transform="translate(${n.x + w / 2 + 16},${n.y})">
						<circle r="11"/><path d="M-4.5 0h9M0 -4.5v9"/><title>${tr('Drag to draw a line')}</title></g>`;
				}
				if (sel.kind === 'link') {
					const l = W.links.find((x) => x.id === sel.id);
					if (l && !l.skip) {
						const m = core.lineGeom(W.nodes[l.a], W.nodes[l.b], l).handle;
						s += `<circle class="pmx-handle" data-kind="bend" data-id="${esc(l.id)}" cx="${m.x}" cy="${m.y}" r="8"><title>${tr('Drag to bend')}</title></circle>`;
					}
				}
				if (sel.kind === 'area') {
					const a = areaOf(sel.id);
					if (a) {
						// what moves with the area
						const c = areaContents(a);
						c.nodes.forEach((n) => {
							const w = core.nodeW(n) + 12, h = core.NODE_H + 12;
							s += `<rect class="pmx-member" x="${n.x - w / 2}" y="${n.y - h / 2}" width="${w}" height="${h}" rx="20"/>`;
						});
						c.notes.forEach((n) => {
							const z = core.noteSize(n);
							s += `<rect class="pmx-member" x="${n.x - 6}" y="${n.y - 6}" width="${z.w + 12}" height="${z.h + 12}" rx="10"/>`;
						});
					}
					if (a) s += `<rect class="pmx-handle" data-kind="resize" data-id="${esc(a.id)}" x="${a.x + a.w - 8}" y="${a.y + a.h - 8}" width="16" height="16" rx="4"/>`;
				}
				if (sel.kind === 'bg' && st.layout.background) {
					const B = st.layout.background;
					s += `<rect class="pmx-handle" data-kind="bgresize" data-id="bg" x="${B.x + B.w - 9}" y="${B.y + B.h - 9}" width="18" height="18" rx="4"/>`;
				}
				if (sel.kind === 'note') {
					const n = noteOf(sel.id);
					if (n) {
						const z = core.noteSize(n), c = noteMap(n, z.w, z.h);
						s += `<rect class="pmx-handle" data-kind="nresize" data-id="${esc(n.id)}" x="${c.x - 8}" y="${c.y - 8}" width="16" height="16" rx="4"
							transform="rotate(${core.noteRot(n)} ${c.x} ${c.y})"/>`;
					}
				}
			}
			if (st.drag && st.drag.type === 'connect') {
				const a = W.nodes[st.drag.from];
				s += `<path class="pmx-temp" d="M${a.x} ${a.y}L${st.drag.px} ${st.drag.py}"/>`;
			}
			return s;
		}

		function hint() {
			if (!ed.edit) return null;
			if (isL3()) return tr('L3 view: drag to place · drag a line to bend it · these positions are kept apart from the physical view · Shift+click to select several');
			return ed.tool === 'link' ? tr('Draw line: drag from device to device (Esc to finish)')
				: tr('Drag to place · drag a line to bend it · + to draw a line · Del to delete · double-click to rename · Shift+click to select several');
		}

		function bindStage() {
			const stage = st.stage;
			stage.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
			stage.addEventListener('drop', (e) => {
				const v = e.dataTransfer.getData('text/plain');
				if (!v.startsWith('pmx:') || !ed.edit) return;
				e.preventDefault();
				const p = core.toWorld(e);
				addItem(v.slice(4), p.x, p.y);
			});
			// double-click: rename (focus the name / title / text field of the panel)
			st.svg.addEventListener('dblclick', (e) => {
				if (!ed.edit || !(e.target.closest && e.target.closest('[data-kind]'))) return;
				const inp = st.root.querySelector('.pmx-panel [data-f=label], .pmx-panel [data-f=title], .pmx-panel [data-f=text]');
				if (inp) { inp.focus(); inp.select && inp.select(); }
			});
		}

		// ------------------------------------------------------------ selection & property panel
		function select(s) {
			st.sel = s;
			core.draw();
			renderPanel();
		}

		function swatches(colors, cur, field) {
			return `<div class="pmx-sw">` + colors.map((c) =>
				`<button type="button" class="${c === '' ? 'none' : ''}${(cur || '') === c ? ' cur' : ''}" data-color="${c}" data-f="${field}"
				style="${c ? 'background:' + c : ''}" title="${esc(c === '' ? tr('Auto') : c)}"></button>`).join('') + '</div>';
		}

		function seg(options, cur, field) {
			return `<div class="pmx-seg">` + options.map(([v, t]) =>
				`<button type="button" class="${String(cur) === String(v) ? 'cur' : ''}" data-seg="${v}" data-f="${field}">${t}</button>`).join('') + '</div>';
		}

		const hostOptions = (cur) => (st.data.hosts || []).map((h) =>
			`<option value="${esc(h.hostid)}"${String(h.hostid) === String(cur) ? ' selected' : ''}>${esc(h.name)}</option>`).join('');

		// link of a device / area: a saved layout opened from the map (drill-down), or a URL
		function linkFields(o) {
			const names = ed.layouts.map((l) => l.name).filter((x) => x !== ed.current);
			if (o.goto && !names.includes(o.goto)) names.push(o.goto);
			return `<label>${tr('Link to layout')}</label><select data-f="goto"><option value="">${tr('None')}</option>${names.map((x) =>
				`<option value="${esc(x)}"${x === o.goto ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
				<label>${tr('URL')}</label><input type="text" data-f="url" value="${esc(o.url || '')}" placeholder="https://">`;
		}

		function bgPanel(B) {
			return `<h4>${tr('Background image')}</h4>
				<label>${tr('Opacity')}</label><input type="range" data-f="opacity" min="10" max="100" step="5" value="${Math.round((B.opacity == null ? 1 : B.opacity) * 100)}">
				<div class="pmx-row"><button class="pmx-pill" data-p="del">${tr('Delete')}</button></div>`;
		}

		function nodePanel(n, c, o) {
			return `<h4>${n.auto ? tr('Device (detected by LLDP)') : tr('Device (added manually)')}</h4>
				<label>${tr('Name')}</label><input type="text" data-f="label" value="${esc(o.label || '')}" placeholder="${esc(n.auto ? n.src.label : '')}">
				${c ? `<label>${tr('Note (IP etc.)')}</label><input type="text" data-f="sub" value="${esc(c.sub || '')}">` :
					`<div class="pmx-ro">${esc(n.sub || '')}</div>`}
				<label>${tr('Icon')}</label><select data-f="${c ? 'type' : 'icon'}">${Object.keys(TYPES).map((k) =>
					`<option value="${k}"${n.type === k ? ' selected' : ''}>${esc(tr(TYPES[k].label))}</option>`).join('')}</select>
				<label>${tr('Color')}</label>${swatches(NODE_COLORS, o.color, 'color')}
				${c ? `<label>${tr('Bind to Zabbix host (problem display, click opens front panel)')}</label><select data-f="hostid"><option value="">${tr('None')}</option>${
					hostOptions(c.hostid)}</select>` : ''}
				${linkFields(o)}
				<div class="pmx-row"><button class="pmx-pill" data-p="del">${c ? tr('Delete') : tr('Hide')}</button>
				${!c && (o.label || o.color || o.icon) ? ('<button class="pmx-pill" data-p="reset">' + tr('Reset') + '</button>') : ''}</div>`;
		}

		function linkPanel(l, c, o) {
			const W = st.W;
			// binding: host, then one of its ports (loaded on demand)
			const bindHost = c ? (ed.bindHost && ed.bindHost.link === c.id ? ed.bindHost.hostid : (c.bind ? String(c.bind.hostid) : '')) : '';
			return `<h4>${l.auto ? tr('Line (detected by LLDP)') : tr('Line (added manually)')}</h4>
				${l.auto ? `<div class="pmx-ro">${esc(W.nodes[l.a].label)} <b>${esc(l.pa)}</b><br>⇔ ${esc(W.nodes[l.b].label)} <b>${esc(l.pb)}</b></div>` : ''}
				<label>${tr('Label')}</label><input type="text" data-f="label" value="${esc(o.label || '')}" placeholder="${esc(tr('e.g. fiber / LAG'))}">
				${c ? `<label>${tr('Port names (both ends)')}</label><div style="display:flex;gap:4px"><input type="text" data-f="pa" value="${esc(c.pa || '')}" placeholder="${esc(tr('Start'))}">
					<input type="text" data-f="pb" value="${esc(c.pb || '')}" placeholder="${esc(tr('End'))}"></div>
					<label>${tr('Bind to a port (shows status and traffic)')}</label><select data-f="bindhost"><option value="">${tr('None')}</option>${hostOptions(bindHost)}</select>
					<select data-f="bind" hidden></select>` : ''}
				<label>${esc(tr('Color (striped = automatic by utilization)'))}</label>${swatches(LINK_COLORS, o.color, 'color')}
				<label>${tr('Line style')}</label>${seg([['solid', tr('Solid')], ['dashed', tr('Dashed')], ['dotted', tr('Dotted')]], o.style || 'solid', 'style')}
				<label>${tr('Width')}</label>${seg([[0, tr('Auto')], [2, tr('Thin')], [4, tr('Medium')], [7, tr('Thick')]], o.width || 0, 'width')}
				${shapeField(l)}
				<div class="pmx-row"><button class="pmx-pill" data-p="straight">${tr('Straighten')}</button>
				<button class="pmx-pill" data-p="del">${c ? tr('Delete') : tr('Hide')}</button></div>`;
		}

		// shape of a line: curved or with right angles (its own; the map's setting "Right-angle lines" until chosen)
		function shapeField(l) {
			return `<label>${tr('Line shape')}</label>${seg([['curve', tr('Curved')], ['elbow', tr('Right angle')]],
				core.isElbow(l) ? 'elbow' : 'curve', 'shape')}`;
		}

		function areaPanel(a) {
			return `<h4>${tr('Area')}</h4><label>${tr('Title')}</label><input type="text" data-f="title" value="${esc(a.title || '')}">
				<label>${tr('Color')}</label>${swatches(AREA_COLORS, a.color, 'color')}
				${linkFields(a)}
				<div class="pmx-ro" style="margin-top:8px">${tr('Devices and notes dragged into the area move with it (dashed frame). Resize with the handle at the bottom right.')}</div>
				<div class="pmx-row"><button class="pmx-pill" data-p="adopt">${tr('Add everything inside')}</button>
				<button class="pmx-pill" data-p="release">${tr('Release all')}</button>
				<button class="pmx-pill" data-p="del">${tr('Delete')}</button></div>`;
		}

		function notePanel(n) {
			return `<h4>${tr('Note')}</h4><label>${tr('Text')}</label><textarea data-f="text">${esc(n.text || '')}</textarea>
				<label>${tr('Color')}</label>${swatches(NOTE_COLORS, n.color, 'color')}
				<div class="pmx-row"><button class="pmx-pill" data-p="del">${tr('Delete')}</button></div>`;
		}

		// line of the L3 view: its ends, straighten (names, icons and colors of the devices: in the physical view)
		function l3LinkPanel(l) {
			const W = st.W;
			return `<h4>${esc(l.src.cidr || '')}</h4>
				<div class="pmx-ro">${esc(W.nodes[l.a].label)} <b>${esc(l.pa)}</b><br>⇔ ${esc(W.nodes[l.b].label)} <b>${esc(l.pb)}</b></div>
				${shapeField(l)}
				<div class="pmx-row"><button class="pmx-pill" data-p="straight">${tr('Straighten')}</button></div>`;
		}

		// panel markup of the selection, null when the selected item is gone
		function panelHtml(s) {
			const W = st.W;
			if (s.kind === 'nodes') return null;  // several devices: no panel
			if (isL3()) {
				const l = s.kind === 'link' && W.links.find((x) => x.id === s.id);
				return l ? l3LinkPanel(l) : null;
			}
			if (s.kind === 'node') {
				const n = W.nodes[s.id];
				return n ? nodePanel(n, customNode(s.id), targetOf(s)) : null;
			}
			if (s.kind === 'link') {
				const l = W.links.find((x) => x.id === s.id);
				return l ? linkPanel(l, customLink(s.id), targetOf(s)) : null;
			}
			const t = targetOf(s);
			if (!t) return null;
			if (s.kind === 'bg') return bgPanel(t);
			return s.kind === 'area' ? areaPanel(t) : notePanel(t);
		}

		// ports of a host for the "bind to a port" select; the answer for a host chosen before another one is dropped
		async function fillPorts(sel, hostid, current) {
			sel.hidden = false;
			sel.disabled = true;
			sel.dataset.host = hostid;
			sel.innerHTML = `<option value="">${esc(tr('Loading...'))}</option>`;
			const stale = () => !sel.isConnected || sel.dataset.host !== String(hostid);
			let ports = ed.portsCache[hostid];
			if (!ports) {
				try {
					ports = ed.portsCache[hostid] = (await st.ctx.api('ports', {hostid})).ports;
				}
				catch (e) {
					if (!stale()) sel.innerHTML = `<option value="">${esc(e.message)}</option>`;
					return;
				}
			}
			if (stale()) return;
			sel.innerHTML = '<option value="">-</option>' + ports.filter((p) => p.show).map((p) =>
				`<option value="${esc(p.ifindex)}"${String(p.ifindex) === String(current) ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
			sel.disabled = false;
		}

		function renderPanel() {
			let p = st.root && st.root.querySelector('.pmx-panel');
			if (p) p.remove();
			const s = st.sel;
			if (!ed.edit || !s || !st.W) return;
			const html = panelHtml(s);
			if (html == null) return;
			p = document.createElement('div');
			p.className = 'pmx-panel';
			p.innerHTML = html;
			st.stage.appendChild(p);
			p.addEventListener('pointerdown', (e) => e.stopPropagation());
			p.addEventListener('keydown', (e) => e.stopPropagation());

			const isOverride = s.kind === 'node' && !customNode(s.id);  // LLDP device: an empty field means "automatic"
			p.querySelectorAll('input[data-f], textarea[data-f]').forEach((inp) => inp.addEventListener('input', () => {
				setPanelText(s, inp.dataset.f, inp.value, isOverride);
				if (inp.dataset.f === 'url') inp.classList.toggle('pmx-bad', inp.value.trim() !== '' && !core.cleanUrl(inp.value));
			}));
			const portSel = p.querySelector('select[data-f=bind]');
			const hostSel = p.querySelector('select[data-f=bindhost]');
			if (portSel && hostSel.value) {
				const c = customLink(s.id);
				fillPorts(portSel, hostSel.value, c && c.bind && String(c.bind.hostid) === hostSel.value ? c.bind.ifindex : '');
			}
			p.querySelectorAll('select[data-f]').forEach((sel) => sel.addEventListener('change', () =>
				onPanelSelect(s, sel.dataset.f, sel.value, portSel, hostSel)));
			p.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => {
				mutate(() => { targetOf(s).color = b.dataset.color; });
				renderPanel();
			}));
			p.querySelectorAll('[data-seg]').forEach((b) => b.addEventListener('click', () => {
				mutate(() => { const v = b.dataset.seg; targetOf(s)[b.dataset.f] = b.dataset.f === 'width' ? +v : v; });
				renderPanel();
			}));
			p.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => onPanelAction(s, b.dataset.p)));
		}

		// text field f of the panel of the selected item s; isOverride: an empty field means "automatic"
		function setPanelText(s, f, value, isOverride) {
			mutate(() => {
				const t = targetOf(s);
				if (f === 'opacity') { t.opacity = Math.max(0.1, Math.min(1, +value / 100)); return; }
				// a link: only a valid one is kept (http(s) or relative)
				if (f === 'url') value = core.cleanUrl(value) || '';
				t[f] = value;
				if (!value && (isOverride || f === 'url')) delete t[f];
			}, s.id + f);
		}

		// select f of the panel changed to value v
		function onPanelSelect(s, f, v, portSel, hostSel) {
			if (f === 'bindhost') {  // host chosen: offer its ports; "None" removes the binding
				ed.bindHost = {link: s.id, hostid: v};
				if (v) fillPorts(portSel, v, '');
				else { mutate(() => { targetOf(s).bind = null; }); renderPanel(); }
				return;
			}
			mutate(() => setPanelChoice(targetOf(s), f, v, hostSel));
			if (f === 'bind') core.ensureBound();
			renderPanel();
		}

		// value v of select f on the item t (bind: port of the host chosen in hostSel the line is bound to)
		function setPanelChoice(t, f, v, hostSel) {
			if (f === 'bind') t.bind = v && hostSel.value ? {hostid: hostSel.value, ifindex: v} : null;
			else if (f === 'hostid') bindDeviceHost(t, v);
			else if (f === 'goto') { if (v) t.goto = v; else delete t.goto; }
			else t[f] = v;
		}

		// device added by hand bound to Zabbix host hostid: named after the host unless it was renamed
		function bindDeviceHost(t, hostid) {
			t.hostid = hostid || null;
			const h = (st.data.hosts || []).find((x) => String(x.hostid) === hostid);
			if (h && (!t.label || /\s\d+$/.test(t.label))) { t.label = h.name; t.sub = h.ip || t.sub; }
		}

		// button a of the panel
		function onPanelAction(s, a) {
			if (a === 'del') removeSelected();
			else if (a === 'straight') mutate(() => { const t = targetOf(s); t.bend = 0; t.shape = 'curve'; });
			else if (a === 'adopt' || a === 'release') mutate(() => setAreaMembers(targetOf(s), a === 'adopt'));
			else if (a === 'reset') {
				mutate(() => { const t = targetOf(s); delete t.label; delete t.color; delete t.icon; });
				renderPanel();
			}
		}

		// area t: take in what is inside it (adopt) / let everything go
		function setAreaMembers(t, adopt) {
			if (!adopt) { t.members = []; return; }
			const c = areaContents(Object.assign({}, t, {members: null}));  // everything inside
			t.members = [...new Set((t.members || []).concat(c.nodes, c.notes).map((n) => (typeof n === 'string' ? n : n.id)))];
		}

		// ------------------------------------------------------------ layouts (named, shared)
		// layout list entries carry owner / can_edit from the server (owner or Super admin may overwrite / delete)
		const layoutMeta = (name) => ed.layouts.find((l) => l.name === name) || null;
		const ownsLayout = (name) => { const m = layoutMeta(name); return !m || m.can_edit !== false; };

		// the layout shown may be left for another one: no unsaved changes, or the user discards them
		const mayLeave = () => !isDirty() || confirm(tr('There are unsaved changes. Discard them and switch?'));

		// show a layout: name '' = automatic layout (not saved)
		function showLayout(name, L, meta) {
			ed.pick++;  // a load still running for a layout picked before is not shown
			ed.current = name;
			ed.currentMeta = meta;
			st.layout = L;
			ed.savedJson = layoutJson(L);
			st.knownIds = name ? new Set(Object.keys(L.nodes)) : null;
			clearHistory(); st.sel = null;
			if (name) localStorage.setItem(lastKey(), name);
			else localStorage.removeItem(lastKey());
			core.computeAutoPos(); core.draw(); renderPanel(); core.updateBars(); core.fit();
		}

		async function initLayouts() {
			try {
				ed.layouts = await ed.api.list();
			}
			catch (err) {
				ed.layouts = [];
				toast((tr('Cannot get the layout list:') + ' ') + err.message, true);
			}
			const last = localStorage.getItem(lastKey());
			if (last && ed.layouts.some((l) => l.name === last)) await loadLayout(last);
			core.updateBars();
		}

		async function onPick(e) {
			const name = e.target.value;
			if (!mayLeave()) { core.updateBars(); return; }
			ed.trail = [];
			if (name) await loadLayout(name);
			else showLayout('', core.newLayout(), null);
		}

		async function loadLayout(name) {
			const pick = ++ed.pick;
			let L;
			try {
				L = await ed.api.load(name);
				if (!L) throw new Error(tr('Not found'));
			}
			catch (err) {
				L = null;
				if (ed.pick === pick) toast((tr('Failed to load:') + ' ') + err.message, true);
			}
			if (!L || ed.pick !== pick) return;  // not loaded, or another layout was picked meanwhile
			showLayout(name, normalizeLayout(L), {updated: L.updated, updated_by: L.updated_by});
			core.ensureBound();
			core.ensureMac();
		}

		// a device / area linked to a saved layout was clicked: open it (the layout shown is remembered for "back")
		async function openLayout(name) {
			if (!ed.layouts.some((l) => l.name === name)) { toast(tr('Layout not found.') + ' (' + name + ')', true); return; }
			if (name === ed.current) return;
			if (!mayLeave()) return;
			ed.trail.push(ed.current);
			await loadLayout(name);
			core.updateBars();
		}

		async function goBack() {
			if (!ed.trail.length) return;
			if (!mayLeave()) return;
			const name = ed.trail.pop();
			if (name) await loadLayout(name);
			else showLayout('', core.newLayout(), null);
			core.updateBars();
		}

		// suggest: always ask the name, with this one proposed (a layout imported from JSON: the name it was exported
		// with). Resolves true when saved, false when the user cancelled, null on an error (shown).
		async function save(asNew, suggest) {
			let name = ed.current;
			if (name && !ownsLayout(name)) asNew = true;     // somebody else's layout: save a copy
			if (asNew || !name || suggest != null) {
				name = await ask(asNew ? tr('Save with a new name') : tr('Layout name'), suggest != null ? suggest
					: asNew && name ? tr('{name} copy', {name}) : (st.ctx.scopeLabel || tr('Network diagram')));
				if (!name) return false;
				if (!ownsLayout(name)) {
					toast(tr('"{name}" belongs to {user}. Choose another name.', {name, user: layoutMeta(name).owner || '?'}), true);
					return null;
				}
				// an import over the layout shown is confirmed too: the name was proposed, not chosen
				if (ed.layouts.some((l) => l.name === name) && (name !== ed.current || suggest != null) &&
					!confirm(tr('"{name}" already exists. Overwrite?', {name}))) return false;
			}
			snapshotPositions();
			const payload = Object.assign(clone(st.layout), {scope: st.ctx.scope || {}});
			const base = name === ed.current && ed.currentMeta ? ed.currentMeta.updated : 0;
			const pick = ed.pick;	// another layout shown before the answer: it stays as it is
			try {
				let r;
				try {
					r = await ed.api.save(name, payload, base, name !== ed.current);
				}
				catch (err) {
					if (err.code !== 'conflict') throw err;
					if (!confirm(tr('Another user ({user}) has updated this layout. Overwrite?', {user: err.updated_by || '?'}))) return false;
					r = await ed.api.save(name, payload, base, true);
				}
				ed.layouts = await ed.api.list();
				if (ed.pick !== pick) { core.updateBars(); toast(tr('Saved "{name}"', {name})); return true; }
				ed.current = name;
				ed.currentMeta = {updated: r.updated, updated_by: r.updated_by};
				ed.savedJson = layoutJson(st.layout);
				st.knownIds = new Set(Object.keys(st.layout.nodes));
				localStorage.setItem(lastKey(), name);
				core.draw(); core.updateBars();
				toast(tr('Saved "{name}"', {name}));
				return true;
			}
			catch (err) {
				toast((tr('Failed to save:') + ' ') + err.message, true);
				return null;
			}
		}

		// the map stays as it is, as an unsaved automatic layout
		async function removeLayout() {
			if (!ed.current || !ownsLayout(ed.current) || !confirm(tr('Delete layout "{name}"?', {name: ed.current}))) return;
			const pick = ed.pick;	// another layout shown before the answer: it stays as it is
			try {
				await ed.api.remove(ed.current);
				ed.layouts = await ed.api.list();
				if (ed.pick !== pick) { core.updateBars(); toast(tr('Deleted')); return; }
				ed.current = ''; ed.currentMeta = null;
				ed.savedJson = '';
				st.knownIds = null;
				localStorage.removeItem(lastKey());
				core.draw(); core.updateBars();
				toast(tr('Deleted'));
			}
			catch (err) {
				toast((tr('Failed to delete:') + ' ') + err.message, true);
			}
		}

		// ------------------------------------------------------------ PNG export
		const PNG_MAX_SIDE = 16384, PNG_MAX_AREA = 100e6;

		// the map as drawn in view mode (no selection, no handles), at twice the size, in the current theme's colors
		function exportPng() {
			mapImage().then((im) => download(`linklens_${fileName(ed.current || 'map')}.png`, im.blob),
				() => toast(tr('Failed to create the image'), true));
		}

		/**
		 * The view shown as a PNG image: {blob, width, height} (width / height: the size of the map, half the pixels of
		 * the image or less). theme: the values of the theme's tokens ({'--pmx-bg': ..., ...}) to draw it with instead
		 * of those of the page's theme (and without the rules of the high contrast themes).
		 */
		function mapImage(theme) {
			const {svgText, box} = standaloneSvg(theme);
			// twice the size, but within the canvas limits of the browsers (side 16,384 px, area about 100 M px);
			// a larger canvas is not created and the image would silently be missing
			const scale = Math.min(2, PNG_MAX_SIDE / box.w, PNG_MAX_SIDE / box.h, Math.sqrt(PNG_MAX_AREA / (box.w * box.h)));
			return new Promise((resolve, reject) => {
				const img = new Image();
				const failed = () => reject(new Error(tr('Failed to create the image')));
				img.onload = () => {
					const cv = document.createElement('canvas');
					cv.width = Math.floor(box.w * scale);
					cv.height = Math.floor(box.h * scale);
					const g = cv.getContext('2d');
					if (!g) { failed(); return; }
					g.scale(scale, scale);
					g.drawImage(img, 0, 0);
					cv.toBlob((blob) => (blob ? resolve({blob, width: box.w, height: box.h}) : failed()), 'image/png');
				};
				img.onerror = failed;
				img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
			});
		}

		/**
		 * The view shown as an SVG document that needs nothing of the page: {svgText, box: {x, y, w, h} of the map}.
		 * Drawn as in view mode (no selection, no handles, no device search), the whole map, with the styles of the
		 * map and the values of the theme's tokens in it (theme: see mapImage()).
		 */
		function standaloneSvg(theme) {
			const {CSS, TOKENS, NS} = core;
			const prevSel = st.sel, prevEdit = ed.edit;
			const tv = theme || core.themeValues();
			st.sel = null;
			ed.edit = false;
			st.themeOverride = theme || null;
			let b, c;
			try {
				core.draw();
				b = core.bbox(st.W) || {x: 0, y: 0, w: 800, h: 400};
				c = st.svg.cloneNode(true);
			}
			finally {
				st.sel = prevSel;
				ed.edit = prevEdit;
				st.themeOverride = null;
				core.draw();
			}
			c.querySelectorAll('.pmx-l-ui, .pmx-alert').forEach((x) => x.remove());
			c.querySelectorAll('.pmx-found').forEach((x) => x.classList.remove('pmx-found'));  // device search
			c.querySelector('.pmx-world').removeAttribute('transform');
			const bg = c.querySelector('.pmx-bgrect');
			bg.removeAttribute('transform');
			c.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`);
			c.setAttribute('width', b.w);
			c.setAttribute('height', b.h);
			c.setAttribute('class', 'pmx-svg' + (st.layout.settings.sketch ? ' pmx-sketch' : ''));
			const bgc = document.createElementNS(NS, 'rect');
			Object.entries({x: b.x, y: b.y, width: b.w, height: b.h, fill: tv['--pmx-bg']}).forEach(([k, v]) => bgc.setAttribute(k, v));
			c.insertBefore(bgc, bg);
			const style = document.createElementNS(NS, 'style');
			// the image is rendered standalone: carry the theme's token values into it
			const hc = !theme && /^hc-/.test(document.documentElement.getAttribute('theme') || '');
			style.textContent = 'svg{' + TOKENS.map((t) => t + ':' + tv[t]).join(';') + '}' +
				CSS.slice(CSS.indexOf('/* ---- SVG ---- */')).replace(/animation:[^;}]+;?/g, '')
					.replace(/^html\[theme\^="hc-"\] (.*)$/gm, hc ? '$1' : '');
			c.insertBefore(style, c.firstChild);
			return {svgText: core.xmlSafe(new XMLSerializer().serializeToString(c)), box: b};
		}

		// ------------------------------------------------------------ keyboard
		document.addEventListener('keydown', onKey);

		function onKey(e) {
			if (!core.isActive()) return;
			const tag = (document.activeElement && document.activeElement.tagName) || '';
			if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
			const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
			if (mod && key === 's' && canEdit()) { e.preventDefault(); save(false); return; }
			if (!ed.edit) return;
			if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
			else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
			else if (e.key === 'Delete' || e.key === 'Backspace') { if (st.sel) { e.preventDefault(); removeSelected(); } }
			else if (e.key === 'Escape') { setTool('select'); select(null); core.updateBars(); }
			else if (st.sel && /^Arrow/.test(e.key)) { e.preventDefault(); nudge(st.sel, e.key, e.shiftKey ? GRID : 2); }
		}

		// arrow key: move the selected device(s) / area / note by step px
		function nudge(s, key, step) {
			const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
			const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
			mutate(() => {
				if (s.kind === 'node' || s.kind === 'nodes') {
					selectedNodes().forEach((id) => { const n = st.W.nodes[id]; if (n) setNodePos(id, n.x + dx, n.y + dy); });
				}
				else if (s.kind === 'area' || s.kind === 'note' || s.kind === 'bg') { const o = targetOf(s); o.x += dx; o.y += dy; }
			}, 'nudge' + (s.id || s.ids.join(',')));
		}
		// unsaved changes (the dot by the layout picker), also after leaving edit mode, on the automatic layout and with
		// the Map tab not shown (the layout survives a tab switch); savedJson is null until the Map tab is first shown
		window.addEventListener('beforeunload', (e) => {
			if (ed.savedJson != null && isDirty()) { e.preventDefault(); e.returnValue = ''; }
		});

		// ------------------------------------------------------------ hooks
		Object.assign(core.actions, ACTIONS);
		Object.assign(core.test, {ed, undo, redo, addItem, normalizeLayout, select, setEdit, setBackground, openLayout, goBack, layoutJson,
			mapImage});
		// the Pro exports (linklens_map_pro.js, LinkLens Pro): what they use of the editor
		if (window.LinkLensMapPro) {
			PRO = window.LinkLensMapPro.create({core, st, ed, tr, download, fileName, clone, normalizeLayout, mutate, canEdit,
				isDirty, toast, save, mapImage, isL3});
		}

		return {
			mount() {
				if (!ed.api) ed.api = st.ctx.cfg.demoData ? localApi() : serverApi(st.ctx);
				core.injectStyle('pmx-edit-style', CSS);
				if (ed.savedJson == null) ed.savedJson = layoutJson(st.layout);
				buildBars();
				bindStage();
				setTool(ed.tool);
				if (!ed.layoutsLoaded) {
					ed.layoutsLoaded = true;
					initLayouts();  // async: the map is drawn first
				}
			},
			updateBars, pointerDown, dragMove, dragEnd, drawUi, hint,
			editing: () => ed.edit,
			// physical / L3 view switched (the selection is gone): back to the select tool, no panel; the undo / redo
			// buttons are those of the view shown (updated by the viewer: updateBars())
			modeChanged: () => { closeMenu(); setTool('select'); ed.lastCoalesce = null; renderPanel(); },
			openLayout,
			inset: () => {
				const p = ed.edit && st.root.querySelector('.pmx-palette');
				return p ? p.offsetLeft + p.offsetWidth + 8 : 0;
			}
		};
	});
})();
