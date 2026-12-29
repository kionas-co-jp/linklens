// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor
 *  - free placement of switches / links / areas / notes on the LLDP map, undo-redo (per view), automatic re-arrangement
 *  - L3 view: devices / subnets moved and lines bent (positions of their own in the layout: l3_nodes / l3_links)
 *  - named layouts saved on the server (shared) / PNG export; the JSON export and import, the draw.io export and the
 *    Excel workbook are LinkLens Pro (linklens_map_pro.js)
 * Extends the map viewer (linklens_map.js, loaded before this file) through LinkLensMap.use(). Plain JavaScript
 * (ES2020: optional chaining).
 *
 * This file is the editor itself: its state (ed), the undo history and the changes of the layout (mutate()), the
 * background image, the keyboard and the hooks it gives the viewer. Its parts are in files of their own, loaded
 * before it (manifest.json):
 *   linklens_map_edit_style.js    LinkLensMapEditStyle    the style sheet of the editor
 *   linklens_map_edit_storage.js  LinkLensMapEditStorage  where the layouts are kept (server, or browser on the demo page)
 *   linklens_map_edit_dialogs.js  LinkLensMapEditDialogs  messages, questions, menus, downloads
 *   linklens_map_edit_png.js      LinkLensMapEditPng      PNG export
 *   linklens_map_edit_panel.js    LinkLensMapEditPanel    the selection and its property panel
 *   linklens_map_edit_pointer.js  LinkLensMapEditPointer  press, drag and release in edit mode
 *   linklens_map_edit_layouts.js  LinkLensMapEditLayouts  the named layouts: list, open, save, delete
 *   linklens_map_edit_toolbar.js  LinkLensMapEditToolbar  the bars and the actions of their buttons
 * The style sheet is a plain text; the others are made for each editor (see "the parts of the editor" below).
 */
(function () {
	'use strict';

	if (!window.LinkLensMap) {
		console.error('linklens_map_edit.js: linklens_map.js must be loaded first');
		return;
	}

	window.LinkLensMap.use((core) => {
		const {st, tr, esc, GRID, TYPES, GLYPH, ICON, CARET, uid} = core;

		// automatic arrangement styles (settings.arrange of the physical view, settings.l3_arrange of the L3 view); labels
		// are English msgids. Mirrors LayoutSanitizer::ARRANGES.
		const arrangeKey = () => isL3() ? 'l3_arrange' : 'arrange';
		const {CSS} = window.LinkLensMapEditStyle;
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

		// ------------------------------------------------------------ state (per map with the editor: the Map tab; survives tab switch)
		const ed = {
			edit: false, tool: 'select',                     // edit mode, tool "select" or "link" (draw lines)
			api: null, layouts: [], layoutsLoaded: false,    // layout storage, list of saved layouts
			scopeKey: null,                                  // scope of the page (ctx.scopeKey) the layouts were loaded for
			current: '', currentMeta: null, savedJson: null, // layout shown, its {updated, updated_by}, as last saved
			saving: false,                                   // a save is running (the name dialog, the request)
			lastCoalesce: null,                              // undo / redo: ed.undo, ed.redo (below)
			menu: null, menuBtn: null,                       // menu open, its button (aria-expanded)
			menuAnchor: null, menuTimer: 0,                  // the element it was opened from, timer of its closing click
			portsCache: {}, bindHost: null,                  // ports per host (binding a line), host chosen in the panel
			trail: [],                                       // layouts opened before (drill-down; "back")
			pick: 0,                                         // layouts picked so far: only the last one is shown
			pro: null                                        // the Pro exports (linklens_map_pro.js), made below
		};

		const clone = (o) => JSON.parse(JSON.stringify(o));
		const canEdit = () => !!st.ctx.cfg.can_edit_layout;
		// edition (lib/Edition.php): the JSON export / import, the draw.io and Excel exports (linklens_map_pro.js: ed.pro,
		// made below) and the Zabbix map generation (linklens_pro.js) are Pro, shown grayed out with the "Pro" badge in
		// the free edition ("Export" menu); without "edition" (demo page) Pro where linklens_map_pro.js is loaded
		const isPro = () => !!ed.pro && st.ctx.cfg.edition !== 'free';
		// the layout shown last, per scope, is kept in the browser (name '': the automatic one, nothing kept); where
		// the storage cannot be used (blocked, full) it is not remembered and the map works as usual
		const lastKey = () => 'linklens.layout.last.' + st.ctx.scopeKey;
		function remember(name) {
			try {
				if (name) localStorage.setItem(lastKey(), name);
				else localStorage.removeItem(lastKey());
			}
			catch (e) { /* storage unavailable */ }
		}
		function remembered() {
			try { return localStorage.getItem(lastKey()); }
			catch (e) { return null; }
		}

		// layouts from the server, a file or the undo history are sanitized by the viewer (shared with the dashboard
		// widget, which shows saved layouts without the editor)
		const normalizeLayout = core.normalizeLayout;

		// Layout as JSON for the undo history and the "unsaved changes" check: the background image (a data: URL of up to
		// a few MB) by reference, so that the history does not hold a copy per step
		const bgRefs = new Map();
		let bgRefSeq = 0;  // a reference is never given twice (images are let go: clearHistory())
		const bgRef = (src) => { if (!bgRefs.has(src)) bgRefs.set(src, 'ref:' + (++bgRefSeq)); return bgRefs.get(src); };
		const layoutJson = (L) => JSON.stringify(L, (k, v) => (k === 'src' && typeof v === 'string' && v.startsWith('data:') ? bgRef(v) : v));
		function fromJson(json) {
			const o = JSON.parse(json);
			if (o.background && /^ref:/.test(o.background.src || '')) {
				o.background.src = [...bgRefs].find(([, r]) => r === o.background.src)?.[0] || null;
			}
			return normalizeLayout(o);
		}
		const isDirty = () => layoutJson(st.layout) !== ed.savedJson;
		// changes the user could save: one who may not save layouts is not told about the display settings changed
		// (the dot, the question before another layout, leaving the page)
		const unsaved = () => canEdit() && isDirty();
		// the L3 view is shown: only its positions / bends are edited (no palette, lines, areas, notes, background)
		const isL3 = () => st.mode === 'l3';

		// Undo / redo history: one per view (physical, L3), steps {json: the layout (layoutJson()), settings: the names
		// of those of STEP_SETTINGS and the arrangement styles that the step changed}, newest last. What is undone
		// is what was done in the view shown, so a step never changes the other view behind it: a step restores the
		// part of the layout that its view edits (restoreView()). ed.undo / ed.redo: those of the view shown.
		const histories = {l2: {undo: [], redo: []}, l3: {undo: [], redo: []}};
		const viewHistory = () => histories[isL3() ? 'l3' : 'l2'];
		Object.defineProperties(ed, {
			undo: {get: () => viewHistory().undo, enumerable: true},
			redo: {get: () => viewHistory().redo, enumerable: true}
		});
		// called with the layout shown as last saved (showLayout()): no step refers to another background image than
		// its own, the others are let go
		function clearHistory() {
			Object.values(histories).forEach((h) => { h.undo.length = 0; h.redo.length = 0; });
			ed.lastCoalesce = null;
			const shown = st.layout.background && st.layout.background.src;
			[...bgRefs.keys()].filter((src) => src !== shown).forEach((src) => bgRefs.delete(src));
		}

		// background image from a file: at most BG_SIDE px on the longer side and BG_BYTES_MAX bytes (a larger one is
		// scaled down to JPEG), placed over the map
		const BG_SIDE = 2400, BG_BYTES_MAX = 1572864;
		// the first bytes of the image types the server keeps (LayoutSanitizer::imageFits() looks at what a file is
		// inside, whatever its name says): PNG, JPEG, GIF, WebP
		const BG_MAGIC = [/^\x89PNG/, /^\xff\xd8\xff/, /^GIF8/, /^RIFF[\s\S]{4}WEBP/];
		const isKeptImage = (src) => {
			const m = /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/]{16})/.exec(src);
			return !!m && BG_MAGIC.some((re) => re.test(atob(m[1])));
		};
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
					img.onerror = () => dialogs.toast(tr('Cannot read the image.'), true);
					img.src = String(rd.result);
				};
				rd.readAsDataURL(file);
			};
			f.click();
		}

		function setBackground(src, img, bytes) {
			let w = img.naturalWidth, h = img.naturalHeight;
			if (!w || !h) { dialogs.toast(tr('Cannot read the image.'), true); return; }
			// (also an image of another type that the browser can show, e.g. a BMP or AVIF file named .png)
			if (Math.max(w, h) > BG_SIDE || bytes > BG_BYTES_MAX || !isKeptImage(src)) {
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
			if (src.length > core.IMAGE_MAX) { dialogs.toast(tr('The image is too large.'), true); return; }
			// over the map: as wide as what is drawn (else its own size), centered on it
			const W = core.world(), had = st.layout.background;
			delete st.layout.background;
			const b = core.bbox(W);
			if (had) st.layout.background = had;
			const bw = b ? b.w : w, bh = bw * h / w;
			const B = {src, x: Math.round(b ? b.x : 0), y: Math.round(b ? b.y + (b.h - bh) / 2 : 0), w: Math.round(bw), h: Math.round(bh), opacity: 1};
			if (!ed.edit) toolbar.setEdit(true);
			mutate(() => { st.layout.background = B; });
			panel.select({kind: 'bg', id: 'bg'});
		}

		// ------------------------------------------------------------ mutations / history
		// json: the layout before the change (layoutJson()); both: a change of both views (a layout imported), a step
		// of each history
		function pushUndo(json, both) {
			(both ? Object.values(histories) : [viewHistory()]).forEach((h) => {
				h.undo.push({json, settings: []});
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
			const before = Object.assign({}, st.layout.settings);
			fn();
			(both ? Object.values(histories) : [viewHistory()]).forEach((h) => {
				const step = h.undo[h.undo.length - 1];
				step.settings = STEP_SETTINGS.filter((k) => step.settings.includes(k) || st.layout.settings[k] !== before[k]);
			});
			core.draw();
			core.updateBars();
		}

		// the settings a step restores when it changed them: those of the edit bar, the arrangement styles. The display
		// settings (the viewer's "Display" menu changes them without a step) stay as they are.
		const STEP_SETTINGS = ['snap', 'sketch', 'elbow', 'arrange', 'l3_arrange'];

		/**
		 * The layout shown with the part that the view shown edits taken from a step of its history: the L3 view its
		 * positions and bends, the physical view everything else; of the settings, those the step changed (they are of
		 * both views: another one can have been changed in the other view since).
		 */
		function restoreView(step) {
			const snap = fromJson(step.json), L = st.layout;
			const settings = Object.assign({}, L.settings);
			step.settings.forEach((k) => { settings[k] = snap.settings[k]; });
			if (isL3()) Object.assign(L, {l3_nodes: snap.l3_nodes, l3_links: snap.l3_links, settings});
			else st.layout = Object.assign(snap, {l3_nodes: L.l3_nodes, l3_links: L.l3_links, settings});
		}

		function undo() {
			const h = viewHistory();
			if (!h.undo.length) return;
			const step = h.undo.pop();
			h.redo.push({json: layoutJson(st.layout), settings: step.settings});
			restoreView(step);
			afterRestore();
		}

		function redo() {
			const h = viewHistory();
			if (!h.redo.length) return;
			const step = h.redo.pop();
			h.undo.push({json: layoutJson(st.layout), settings: step.settings});
			restoreView(step);
			afterRestore();
		}

		function afterRestore() {
			ed.lastCoalesce = null;  // what is typed next is a step of its own
			core.computeAutoPos();
			if (st.sel && !selExists(st.sel)) st.sel = null;
			core.draw();
			panel.renderPanel();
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

		// the same to read (the property panel of the physical view): an LLDP device / link without an override gets
		// none by being looked at
		function valuesOf(s) {
			if (s.kind === 'node') return customNode(s.id) || st.layout.nodes[s.id] || {};
			if (s.kind === 'link') return customLink(s.id) || st.layout.links[s.id] || {};
			return targetOf(s);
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
				panel.select({kind: 'area', id: a.id});
			}
			else if (kind === 'note') {
				const n = {id: uid('m:'), x: snap(x - 70), y: snap(y - 25), text: tr('Note'), color: NOTE_COLORS[0],
					rot: +(Math.random() * 4 - 2).toFixed(1)};
				mutate(() => { L.notes.push(n); updateMembership(n.id, n.x, n.y); });
				panel.select({kind: 'note', id: n.id});
			}
			else if (Object.prototype.hasOwnProperty.call(TYPES, kind)) {	// a device type (not any text dropped)
				const count = L.custom_nodes.filter((n) => n.type === kind).length + 1;
				const n = {id: uid('c:'), type: kind, label: tr(TYPES[kind].label) + ' ' + count, sub: '', x: snap(x), y: snap(y), color: ''};
				mutate(() => { L.custom_nodes.push(n); updateMembership(n.id, n.x, n.y); });
				panel.select({kind: 'node', id: n.id});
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
			panel.select(null);
		}

		function hiddenList() {
			if (!st.data) return [];
			const L = st.layout, out = [];
			// the name the map shows: the one given in the editor, else that of the map data
			const nameOf = (n) => (L.nodes[n.id] && L.nodes[n.id].label) || core.dataLabel(n) || '?';
			const byId = new Map(st.data.nodes.map((n) => [n.id, n]));
			const name = (id) => (byId.has(id) ? nameOf(byId.get(id)) : '?');
			st.data.nodes.forEach((n) => {
				if (L.nodes[n.id] && L.nodes[n.id].hidden) out.push({kind: 'node', id: n.id, label: tr('Device:') + ' ' + nameOf(n)});
			});
			st.data.links.forEach((l) => {
				if (L.links[l.id] && L.links[l.id].hidden) {
					out.push({kind: 'link', id: l.id, label: `${tr('Line:')} ${name(l.a)} ${l.a_port} ⇔ ${name(l.b)} ${l.b_port}`});
				}
			});
			return out;
		}

		// ------------------------------------------------------------ keyboard
		document.addEventListener('keydown', onKey);

		// ------------------------------------------------------------ the parts of the editor
		// What the parts use of the editor (editor), and the parts: each is made here, with the editor and the parts made
		// before it. Nothing above runs before this point, so the functions above may use them.
		const editor = {tr, st, clone, esc, ed, core, TYPES, NODE_COLORS, LINK_COLORS, AREA_COLORS, NOTE_COLORS, isL3,
			customNode, targetOf, valuesOf, customLink, mutate, removeSelected, areaContents, layoutJson, noteOf, areaOf,
			setNodePos, snap, uid, updateMembership, pushUndo, addItem, unsaved, clearHistory, remember, remembered,
			normalizeLayout, snapshotPositions, I, canEdit, CARET, GLYPH, hiddenList, undo, redo, chooseBackground,
			ARRANGES, arrangeKey, isPro};
		const storage = window.LinkLensMapEditStorage.create(editor);
		const dialogs = window.LinkLensMapEditDialogs.create(editor);
		const png = window.LinkLensMapEditPng.create(editor, dialogs);
		const panel = window.LinkLensMapEditPanel.create(editor);
		const pointer = window.LinkLensMapEditPointer.create(editor, dialogs, panel);
		const layouts = window.LinkLensMapEditLayouts.create(editor, dialogs, panel);
		const toolbar = window.LinkLensMapEditToolbar.create(editor, dialogs, png, panel, layouts);

		function onKey(e) {
			if (!core.isActive()) return;
			if (document.querySelector('.pmx-modal-bg')) return;  // a dialog is open: the map behind it is not edited
			const tag = (document.activeElement && document.activeElement.tagName) || '';
			if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
			const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
			// (a key held down repeats: one save; none while something is dragged)
			if (mod && key === 's' && canEdit()) { e.preventDefault(); if (!e.repeat && !st.drag) layouts.save(false); return; }
			// while something is dragged no key changes the layout: the drag goes on with what it holds
			if (!ed.edit || st.drag) return;
			if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
			else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
			else if (e.key === 'Delete' || e.key === 'Backspace') { if (st.sel) { e.preventDefault(); removeSelected(); } }
			else if (st.sel && /^Arrow/.test(e.key)) { e.preventDefault(); nudge(st.sel, e.key, e.shiftKey ? GRID : 2); }
		}

		// Esc (the viewer asks, see onEscape() of linklens_map.js; true: the key is used): ends the line tool and
		// deselects
		function onEscape() {
			if (!ed.edit) return false;
			if (st.drag) return true;
			if (ed.tool === 'select' && !st.sel) return false;
			toolbar.setTool('select'); panel.select(null); core.updateBars();
			return true;
		}

		// arrow key: move the selected device(s) / area with what moves with it / note / background image by step px,
		// as a drag does (a line has no place of its own: no step)
		function nudge(s, key, step) {
			const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
			const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
			const nodes = pointer.selectedNodes().filter((id) => st.W.nodes[id]);
			const item = ['area', 'note', 'bg'].includes(s.kind) ? targetOf(s) : null;
			if (!nodes.length && !item) return;
			const inside = s.kind === 'area' ? areaContents(item) : {nodes: [], notes: []};
			const moved = nodes.concat(inside.nodes.map((n) => n.id)).map((id) =>
				({id, x: st.W.nodes[id].x + dx, y: st.W.nodes[id].y + dy}));
			mutate(() => {
				if (s.kind === 'area' && !Array.isArray(item.members)) {  // older area
					item.members = inside.nodes.concat(inside.notes).map((n) => n.id);
				}
				moved.forEach((n) => setNodePos(n.id, n.x, n.y));
				(item ? inside.notes.concat(item) : []).forEach((o) => { o.x += dx; o.y += dy; });
				if (isL3()) return;  // no areas in the L3 view
				if (s.kind === 'note') updateMembership(item.id, item.x, item.y);
				else if (s.kind !== 'area') moved.forEach((n) => updateMembership(n.id, n.x, n.y));
			}, 'nudge' + (s.id || s.ids.join(',')));
		}
		// unsaved changes (the dot by the layout picker), also after leaving edit mode, on the automatic layout and with
		// the Map tab not shown (the layout survives a tab switch); savedJson is null until the Map tab is first shown
		window.addEventListener('beforeunload', (e) => {
			if (ed.savedJson != null && unsaved()) { e.preventDefault(); e.returnValue = ''; }
		});

		// ------------------------------------------------------------ hooks
		Object.assign(core.actions, toolbar.ACTIONS);
		Object.assign(core.test, {ed, undo, redo, addItem, normalizeLayout, select: panel.select,
			setEdit: toolbar.setEdit, setBackground, openLayout: layouts.openLayout, goBack: layouts.goBack,
			layoutJson, mapImage: png.mapImage});
		// the Pro exports (linklens_map_pro.js, LinkLens Pro): what they use of the editor
		if (window.LinkLensMapPro) {
			ed.pro = window.LinkLensMapPro.create({core, st, ed, tr, download: dialogs.download,
				fileName: dialogs.fileName, clone, normalizeLayout, mutate, canEdit, isDirty, toast: dialogs.toast,
				save: layouts.save, mapImage: png.mapImage, isL3, select: panel.select});
		}

		return {
			mount() {
				if (!ed.api) ed.api = st.ctx.cfg.demoData ? storage.localApi() : storage.serverApi(st.ctx);
				core.injectStyle('pmx-edit-style', CSS);
				if (ed.savedJson == null) ed.savedJson = layoutJson(st.layout);
				toolbar.buildBars();
				pointer.bindStage();
				toolbar.setTool(ed.tool);
				// once per scope of the page (the layout shown last is remembered per scope)
				if (!ed.layoutsLoaded || ed.scopeKey !== st.ctx.scopeKey) {
					const again = ed.layoutsLoaded;
					ed.layoutsLoaded = true;
					ed.scopeKey = st.ctx.scopeKey;
					if (again) st.view = null;  // other hosts: the view is fitted to them
					layouts.initLayouts(again);  // async: the map is drawn first
				}
			},
			updateBars: toolbar.updateBars, pointerDown: pointer.pointerDown, dragMove: pointer.dragMove,
			dragEnd: pointer.dragEnd, drawUi: pointer.drawUi, hint: pointer.hint,
			editing: () => ed.edit,
			escape: onEscape,
			// physical / L3 view switched (the selection is gone): back to the select tool, no panel; the undo / redo
			// buttons are those of the view shown (updated by the viewer: updateBars())
			modeChanged: () => { dialogs.closeMenu(); toolbar.setTool('select'); ed.lastCoalesce = null; panel.renderPanel(); },
			openLayout: layouts.openLayout,
			inset: () => {
				const p = ed.edit && st.root.querySelector('.pmx-palette');
				return p ? p.offsetLeft + p.offsetWidth + 8 : 0;
			}
		};
	});
})();
