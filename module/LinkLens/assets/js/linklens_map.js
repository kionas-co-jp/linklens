// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map (viewer)
 *  - LLDP auto topology: automatic arrangement, line color / width / labels from the port metrics
 *  - pan / zoom, tooltips; a click on a device keeps its tooltip open, with a button to open its front panel (or its
 *    link), as a double-click does (the dashboard widget: a click opens it, the page passes the host on); a click on
 *    the link badge of a device or the title of an area opens the link
 *  - views (toolbar): physical (L2, LLDP / CDP) with one VLAN highlighted, or L3 (the subnets of the interface
 *    addresses and the devices in them, arranged automatically; positions moved in the editor are kept in the layout,
 *    apart from those of the physical view)
 *
 * This file is the map itself: create() (a map with its state, mounting, drawing, pan / zoom, search, full screen),
 * the extension API and the map of the module page. Its parts are in files of their own, loaded before it
 * (manifest.json):
 *   linklens_map_base.js      LinkLensMapBase      constants, colors, icons
 *   linklens_map_geom.js      LinkLensMapGeom      VLAN lists, geometry of the lines, places of the labels
 *   linklens_map_layout.js    LinkLensMapLayout    the layout (what the editor saves) and its sanitizing
 *   linklens_map_arrange.js   LinkLensMapArrange   automatic arrangement
 *   linklens_map_style.js     LinkLensMapStyle     the style sheet
 *   linklens_map_scene.js     LinkLensMapScene     what a map shows: devices, lines, areas, notes (world())
 *   linklens_map_shapes.js    LinkLensMapShapes    their SVG
 *   linklens_map_tips.js      LinkLensMapTips      tooltips
 *   linklens_map_gestures.js  LinkLensMapGestures  the pointer: pan, zoom, hover, click
 *   linklens_map_toolbar.js   LinkLensMapToolbar   the toolbar
 * The first five are plain libraries; the others are made for each map (see "the parts of this map" in create()).
 *
 * linklens_map_edit.js extends it with the editor, shared layouts and the PNG export (linklens_map_pro.js, LinkLens
 * Pro: the JSON, draw.io and Excel exports), through LinkLensMap.use() (see "extension" below). Plain JavaScript,
 * no libraries (ES2019: flatMap).
 *
 * Each map has its own state (LinkLensMap.create(options), see create()):
 *  - the Map tab of the module page (linklens.js): LinkLensMap.mount() / setData() / ... use the page's map, with
 *    the editor
 *  - the dashboard widget "LinkLens map" (module/LinkLensMapWidget, LinkLens Pro): one viewer per widget, no editor
 */
window.LinkLensMap = (function () {
	'use strict';

	const {AUTO_NEAR, AUTO_SPARE, CARET, esc, GLYPH, GRID, I, ICON, injectStyle, NODE_H, NOTE_COLOR, NOTE_SCALE, NS, tr,
		trunc, TYPES, uid, UPSTREAM, UTIL_STEPS, utilRgb, VLAN_MAX, xmlSafe, zbxMenu} = window.LinkLensMapBase;
	const {geom, inRanges, vlanIds} = window.LinkLensMapGeom;
	const {AREA_MEMBERS_MAX, cleanUrl, IMAGE_MAX, LIST_ENTRIES_MAX, LONG_TEXT_MAX, MAP_ENTRIES_MAX, NAME_MAX, newLayout,
		normalizeLayout, TEXT_MAX, URL_MAX} = window.LinkLensMapLayout;
	const {arrangeLayout, autoType, isInfra, layerGraph} = window.LinkLensMapArrange;
	const {CSS} = window.LinkLensMapStyle;

	// ---------------------------------------------------------------- instance
	let instances = 0;
	let extension = null;  // factory of the editor (use())

	/**
	 * A map: own state, DOM and SVG ids, so that several maps can be on one page (dashboard widgets).
	 *   editor   the editor extension (linklens_map_edit.js) is installed: the Map tab of the module page
	 *   toolbar  the viewer's toolbar (display settings with the legend, device search); "fit" is with the zoom buttons
	 *   fill     the map fills the height of its container (dashboard widget) instead of the window height
	 *   hint     the hint text at the bottom left
	 *   extension  factory of an extension of this map (see "Extension" below; the editor comes with "editor")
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
			fitDue: false,        // fit() was asked for while the map was not laid out: fitted when it is
			W: null,              // world() of the last draw()
			hostIdx: null,        // hosts of the map data by hostid
			hoverId: null,        // device under the pointer: it and its neighbors are highlighted
			query: '', found: [], foundAt: -1,  // device search: matching node ids, the one shown last
			max: false,           // full screen (the map over the whole window)
			frame: 0,             // requestAnimationFrame of drawSoon()
			editingNow: false,    // draw(): the editor is in edit mode
			// view of the toolbar: 'l2' physical (LLDP / CDP, the layout), 'l3' subnets (data "l3", automatic arrangement);
			// vlan: VLAN highlighted in the physical view (null: none); l3hosts: the L3 view also shows the devices
			// with an address in one subnet only (else the routers / L3 switches and their subnets)
			mode: 'l2', vlan: null, l3hosts: false,
			ext: null              // the extension of this map (see "extension API" below), null: none
		};
		const hook = (name, ...args) => (st.ext && st.ext[name] ? st.ext[name](...args) : undefined);
		const actions = {fit: () => fit(), view: () => toolbar.showPop(!toolbar.popOpen())};

		// resolved values of the theme tokens (used where colors are written into SVG attributes, and for the PNG export),
		// but the arrow of the select boxes (no part of the map's image)
		const TOKENS = [...new Set(CSS.match(/--pmx-[a-z-]+/g))].filter((t) => t !== '--pmx-caret');
		const TOKEN_DEFAULTS = {'--pmx-bg': '#f8f9fa', '--pmx-link-idle': '#acbbc2', '--pmx-link-down': '#ccd5d9', '--pmx-link-prob': '#e33734'};
		function themeValues() {
			if (st.themeOverride) return st.themeOverride;
			const cs = getComputedStyle(st.root || document.documentElement), o = {};
			TOKENS.forEach((t) => { o[t] = cs.getPropertyValue(t).trim() || TOKEN_DEFAULTS[t] || ''; });
			return o;
		}

		// line color by utilization
		const utilColor = utilRgb;

		/**
		 * The map data shown: the devices / lines inferred from the MAC address tables only with the display setting
		 * "mac" (the server sends them when asked: "mac" in the map data)
		 */
		function shown(mode) {
			const d = st.data;
			if ((mode || st.mode) === 'l3') return shownL3();
			if (st.layout.settings.mac) return d;
			return {nodes: d.nodes.filter((n) => !n.inferred), links: d.links.filter((l) => !l.inferred)};
		}

		/**
		 * The L3 view (data "l3"): the subnets and the routers / L3 switches (addresses in two subnets or more), the
		 * devices joined to a router directly (a /30 or /31 of two devices: e.g. the provider's router of an Internet
		 * line; its OSPF / BGP neighbors), with l3hosts also the other devices in one subnet; subnets without a device
		 * shown are left out.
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
			toolbar.updateBars();  // the editor's palette shown / hidden: fitted after it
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
		// name of a VLAN: the first host that names it, '' without. Made once per data (setData()): the VLAN choice
		// asks for every VLAN of the map (up to 4094) after each edit
		let vlanNameMap = null, vlanNameData = null;
		function vlanName(v) {
			if (vlanNameData !== st.data) {
				vlanNameData = st.data;
				vlanNameMap = new Map();
				for (const h of (st.data && st.data.hosts) || []) {
					for (const k in h.vlan_names || {}) {
						if (h.vlan_names[k] && !vlanNameMap.has(k)) vlanNameMap.set(k, String(h.vlan_names[k]));
					}
				}
			}
			return vlanNameMap.get(String(v)) || '';
		}

		// the VLANs of the map: of the switches' ports and of the ends of the lines, sorted. Made once per data: every
		// frame of a drag asks for them while a VLAN is chosen
		let vlanList = [], vlanListData = null;
		function vlanChoices() {
			if (vlanListData === st.data) return vlanList;
			const set = new Set(), d = vlanListData = st.data;
			((d && d.hosts) || []).forEach((h) => vlanIds(h.vlans).forEach((v) => set.add(v)));
			((d && d.links) || []).forEach((l) => {
				[l.a_pvid, l.b_pvid].forEach((v) => { if (v != null) set.add(+v); });
				[l.a_tagged, l.b_tagged].forEach((t) => vlanIds(t).forEach((v) => set.add(v)));
			});
			return (vlanList = [...set].filter((v) => v >= 1 && v <= VLAN_MAX).sort((a, b) => a - b));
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

		// positions of the devices that the layout does not place: while it places none, all arranged automatically
		// (arrangeAll()), else the ones it does not place beside the others (placeNew())
		function computeAutoPos() {
			const d = shown(), L = st.layout, l3 = st.mode === 'l3';
			const ids = d.nodes.map((n) => n.id);
			// L3: the subnets decide the arrangement; a line between routing neighbors counts only for a device that has
			// no other line (else an OSPF / BGP session would pull the routers out of their layers)
			const wired = new Set(d.links.filter((l) => !scene.isRouting(l)).flatMap((l) => [l.a, l.b]));
			const edges = d.links.filter((l) => !scene.isRouting(l) || !wired.has(l.a) || !wired.has(l.b)).map((l) => [l.a, l.b]);
			// positions saved in the layout: of the view shown (the L3 view has its own)
			const P = l3 ? L.l3_nodes : L.nodes;
			const saved = (id) => P[id] && P[id].x != null;
			st.autoPos = ids.some(saved) ? placeNew(ids, edges, P, saved) : arrangeAll(d.nodes, ids, edges, l3);
		}

		// every device of a view (nodes: of the map data, ids: their ids) in the arrangement style of the view
		function arrangeAll(nodes, ids, edges, l3) {
			const L = st.layout, byId = {};
			nodes.forEach((n) => { byId[n.id] = n; });
			const widthOf = (id) => scene.nodeW({label: (L.nodes[id] && L.nodes[id].label) || dataLabel(byId[id]) || '?',
				sub: dataSub(byId[id])});
			// L3: the routers with most subnets are the core, their subnets the next layer, and so on
			// physical view: the routers, firewalls and Internet lines (by their icon) are upstream (placeTree())
			const up = l3 ? new Set() : new Set(nodes.filter((n) =>
				UPSTREAM.includes((L.nodes[n.id] && L.nodes[n.id].icon) || autoType(n))).map((n) => n.id));
			return arrangeLayout(l3 ? L.settings.l3_arrange : L.settings.arrange, ids, edges,
				new Set(nodes.filter(l3 ? (n) => n.routes || n.kind === 'net' : isInfra).map((n) => n.id)), widthOf, up);
		}

		// The devices that the layout does not place while it places others (saved(id): placed, at P[id]), new ones as
		// a rule: each below its first placed neighbor (AUTO_NEAR), one without such a neighbor in rows below
		// everything (AUTO_SPARE). {id: {x, y}} of these devices only.
		function placeNew(ids, edges, P, saved) {
			// the first placed neighbor of a device, in the order of the lines
			const near = new Map();
			edges.forEach(([a, b]) => {
				if (!near.has(a) && saved(b)) near.set(a, b);
				if (!near.has(b) && saved(a)) near.set(b, a);
			});
			const pos = {}, used = {};
			let maxY = -Infinity, minX = Infinity, spare = 0;
			ids.filter(saved).forEach((id) => { maxY = Math.max(maxY, P[id].y); minX = Math.min(minX, P[id].x); });
			ids.filter((id) => !saved(id)).forEach((id) => {
				const nb = near.get(id);
				if (nb) {
					const k = used[nb] = (used[nb] || 0) + 1, N = AUTO_NEAR;
					pos[id] = {x: P[nb].x + ((k - 1) % N.per - (N.per - 1) / 2) * N.dx,
						y: P[nb].y + N.dy + Math.floor((k - 1) / N.per) * N.row};
				}
				else {
					const N = AUTO_SPARE;
					pos[id] = {x: minX + (spare % N.per) * N.dx, y: maxY + N.dy + Math.floor(spare / N.per) * N.row};
					spare++;
				}
			});
			return pos;
		}

		// ---------------------------------------------------------------- mount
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
			st.drag = null;  // the Map tab was left with a button held down: that gesture is over
			if (opt.toolbar) toolbar.buildBars();
			buildStage();
			if (!opt.fill) {
				window.removeEventListener('resize', onWindowResize);
				window.addEventListener('resize', onWindowResize);
			}
			hook('mount');
			setData(ctx.data, true);
		}

		const isActive = () => !!(st.mounted && st.root && st.root.isConnected);

		// ---------------------------------------------------------------- search / focus
		/**
		 * Device search: the devices whose name, address or host name contain q (case-insensitive) are highlighted
		 * and the others faded; go: center the next (step 1) or previous (-1) match.
		 */
		function find(q, go, step) {
			st.query = String(q || '').trim();
			st.found = matches();
			if (!go) st.foundAt = -1;
			else if (st.found.length) {
				st.foundAt = (st.foundAt + (step || 1) + st.found.length) % st.found.length;
				centerOn(st.found[st.foundAt]);
			}
			applyFocus();
		}

		// ids of the devices that match the search (st.query)
		function matches() {
			const ql = st.query.toLowerCase();
			return !ql || !st.W ? [] : Object.values(st.W.nodes).filter((n) => !n.hidden && [n.label, n.sub,
				n.src && n.src.host, n.src && n.src.label].some((v) => v && String(v).toLowerCase().includes(ql))).map((n) => n.id);
		}

		// the map was drawn again (new data, an edit): the same search, the match shown last stays the one shown
		function refind() {
			const shown = st.found[st.foundAt];
			st.found = matches();
			st.foundAt = shown == null ? -1 : st.found.indexOf(shown);
			applyFocus();
		}

		// center a device in the view, zoomed in to at least 100 %
		function centerOn(id) {
			const n = st.W && st.W.nodes[id];
			if (!n) return;
			const r = st.svg.getBoundingClientRect(), z = Math.max(1, viewNow().z);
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
			const searching = !!st.query;
			const marked = searching || st.hoverId ? [] : (hook('marked') || []).map((id) => 'node|' + id);
			if (searching) st.found.forEach((id) => on.add('node|' + id));
			else if (marked.length) marked.forEach((k) => on.add(k));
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
			// the page's own search box (ctx.search false): how many devices match (null: no search), the one centered
			if (st.ctx && st.ctx.onFind) st.ctx.onFind(searching ? st.found.length : null, st.foundAt);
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
			requestAnimationFrame(() => {
				if (!st.max) fitHeight();  // the window may have another size than before full screen
				if (st.autoFit) fit(); else applyView();
			});
		}

		// Esc does one thing: it closes the display settings, else the extension uses it (the editor ends the line
		// tool and deselects), else it leaves full screen. Not behind a dialog, not while typing in a field.
		function onEscape(e) {
			if (e.key !== 'Escape' || !isActive()) return;
			if (toolbar.popOpen()) { toolbar.showPop(false); return; }
			if (document.querySelector('.pmx-modal-bg')) return;
			if (/INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || '')) return;
			if (hook('escape')) return;
			if (st.max) setMax(false);
		}

		// ---------------------------------------------------------------- Zabbix host menu
		// right-click on a device of a Zabbix host: the host menu of the Zabbix frontend (Problems, Latest data,
		// Graphs, Dashboards, Inventory, scripts, ...), opened like a host name link of Zabbix opens it
		function hostMenu(e) {
			if (!zbxMenu()) return;
			const t = gestures.hitTarget(e), n = t && t.kind === 'node' && st.W ? st.W.nodes[t.id] : null;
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

		function buildStage() {
			const stage = document.createElement('div');
			stage.className = 'pmx-stage';
			stage.innerHTML = stageHtml();
			st.root.appendChild(stage);
			st.stage = stage;
			fitHeight();
			hook('overlays');
			st.svg = stage.querySelector('svg');
			const w = st.svg.querySelector('.pmx-world');
			st.worldG = w;
			st.bg = st.svg.querySelector('.pmx-bgrect');
			st.layers = {
				bgimg: w.querySelector('.pmx-l-bgimg'), areas: w.querySelector('.pmx-l-areas'), links: w.querySelector('.pmx-l-links'),
				nodes: w.querySelector('.pmx-l-nodes'), notes: w.querySelector('.pmx-l-notes'), ui: w.querySelector('.pmx-l-ui')
			};
			bindStage();
		}

		// the stage: the svg with the layers of the map, the hint, the zoom buttons
		function stageHtml() {
			// fill: as high as the container (CSS), else as the window minus the page header and the toolbars
			const H = opt.fill ? '' : ` height="${Math.max(520, window.innerHeight - 300)}"`;
			// ids of the pattern / filter: unique per map (the page can have several maps)
			const dots = 'pmx-dots-' + uidN, rough = 'pmx-rough-' + uidN;
			return `<svg class="pmx-svg" xmlns="${NS}"${H} style="--pmx-rough:url(#${rough})">
				<defs>
					<pattern id="${dots}" width="${GRID}" height="${GRID}" patternUnits="userSpaceOnUse">
						<circle class="pmx-dot" cx="1.5" cy="1.5" r="1.3"/></pattern>
					<!-- region in user space (as the grid below): a region relative to the element (objectBoundingBox) is
						empty for a straight horizontal or vertical line, which is then not drawn at all -->
					<filter id="${rough}" filterUnits="userSpaceOnUse" x="-50000" y="-50000" width="100000" height="100000">
						<feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="3"/>
						<feDisplacementMap in="SourceGraphic" scale="3.2"/></filter>
				</defs>
				<rect class="pmx-bgrect" x="-50000" y="-50000" width="100000" height="100000" fill="url(#${dots})"/>
				<g class="pmx-world"><g class="pmx-l-bgimg"></g><g class="pmx-l-areas"></g><g class="pmx-l-links"></g><g class="pmx-l-nodes"></g>
				<g class="pmx-l-notes"></g><g class="pmx-l-ui"></g></g></svg>
				${opt.hint ? '<div class="pmx-hint"></div>' : ''}
				<div class="pmx-zoom">${opt.fill ? '' : `<button data-z="max" title="${esc(tr(st.max ? 'Exit full screen' : 'Full screen'))}">${st.max ? I.unmax : I.max}</button>`}<button data-z="fit" title="${esc(tr('Fit to view'))}">${I.fit}</button><button data-z="in" title="${esc(tr('Zoom in'))}">${I.zoomIn}</button><button data-z="out" title="${esc(tr('Zoom out'))}">${I.zoomOut}</button></div>`;
		}

		// the pointer and the keys of the stage, its zoom buttons
		function bindStage() {
			st.svg.addEventListener('pointerdown', gestures.onDown);
			st.svg.addEventListener('pointermove', gestures.onMove);
			st.svg.addEventListener('pointerup', (e) => gestures.onUp(e, false));
			st.svg.addEventListener('pointercancel', (e) => gestures.onUp(e, true));
			// the pointer is no longer followed (after a release: nothing is left to end)
			st.svg.addEventListener('lostpointercapture', (e) => gestures.onUp(e, true));
			st.svg.addEventListener('wheel', gestures.onWheel, {passive: false});
			st.svg.addEventListener('pointerleave', () => { st.ctx.helpers.hideTip(); gestures.setHover(null); });
			st.svg.addEventListener('contextmenu', hostMenu);
			if (!opt.fill) {
				document.removeEventListener('keydown', onEscape);
				document.addEventListener('keydown', onEscape);
			}
			st.stage.querySelectorAll('[data-z]').forEach((b) => b.addEventListener('click', () => {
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
				if (!st.view || st.fitDue) requestAnimationFrame(fit);
				else applyView();
			}
			toolbar.updateBars();
		}

		// ---------------------------------------------------------------- view (pan / zoom)
		// zoom z and place x, y of the map in the svg (none yet: as it is)
		const viewNow = () => st.view || {z: 1, x: 0, y: 0};

		function applyView() {
			const v = viewNow();
			st.worldG.setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.z})`);
			st.bg.setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.z})`);
		}

		function toWorld(e) {
			const r = st.svg.getBoundingClientRect(), v = viewNow();
			return {x: (e.clientX - r.left - v.x) / v.z, y: (e.clientY - r.top - v.y) / v.z};
		}

		function viewCenter() {
			const r = st.svg.getBoundingClientRect(), v = viewNow();
			return {x: (r.width / 2 - v.x) / v.z, y: (r.height / 2 - v.y) / v.z};
		}

		function zoomAt(mx, my, f) {
			const v = viewNow();
			// (a very large map fitted to the view can be smaller than the usual limit)
			const z = Math.max(Math.min(0.15, v.z), Math.min(4, v.z * f));
			st.view = {z, x: mx - (mx - v.x) * z / v.z, y: my - (my - v.y) * z / v.z};
			st.autoFit = false;
			applyView();
		}

		function fit() {
			if (!st.mounted || !st.data) return;
			const b = scene.bbox(scene.world());
			const r = st.svg.getBoundingClientRect();
			// not laid out yet (hidden dashboard page, widget being created, the Map tab not shown): fitted again by
			// resize(), or when the map is mounted again
			st.fitDue = !r.width || !r.height;
			if (!b || st.fitDue) { st.view = {z: 1, x: 0, y: 0}; applyView(); return; }
			// left: pixels kept free at the left (the editor's palette)
			const left = Math.min(hook('inset') || 0, r.width / 3), w = r.width - left;
			const z = Math.min(1.4, w / b.w, r.height / b.h);
			st.view = {z, x: left + (w - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z};
			st.autoFit = true;
			applyView();
		}

		function draw() {
			if (st.frame) { cancelAnimationFrame(st.frame); st.frame = 0; }
			if (!st.mounted || !st.data) return;
			const W = scene.world(), L = st.layout, S = L.settings, H = st.ctx.helpers, tv = themeValues();
			const own = st.mode !== 'l3';  // areas, notes, background: of the physical view
			// the VLAN highlighted is not on the map any more (new data): all VLANs
			if (st.vlan != null && !vlanChoices().includes(st.vlan)) st.vlan = null;
			const V = vlanView(W);
			const voff = (kind, id) => (!V ? '' : (kind === 'node' ? V.nodes.has(id) : V.links.has(id)) ? '' : ' pmx-voff');
			st.W = W;
			st.svg.classList.toggle('pmx-sketch', !!S.sketch);
			const sel = st.sel || {};
			// several devices selected in the editor (Shift+click): {kind: 'nodes', ids}
			const selIds = sel.kind === 'nodes' ? new Set(sel.ids) : null;
			const selCls = (kind, id) => ((sel.kind === kind && sel.id === id) || (kind === 'node' && selIds && selIds.has(id)) ? ' sel' : '');
			st.editingNow = !!hook('editing');

			st.layers.bgimg.innerHTML = own && L.background ? shapes.bgSvg(L.background, sel.kind === 'bg' && st.editingNow) : '';
			st.layers.areas.innerHTML = own ? L.areas.map((a) => shapes.areaSvg(a, selCls('area', a.id))).join('') : '';
			const items = W.links.filter((l) => !l.skip).map((l) => {
				const a = W.nodes[l.a], b = W.nodes[l.b];
				return Object.assign({l, a, b, g: scene.lineGeom(a, b, l), m: l.metric},
					shapes.linkStyle(l, S, tv, H, V ? V.links.get(l.id) : undefined));
			});
			scene.placeLabels(W, items, !!S.ports);
			st.layers.links.innerHTML = items.map((it) => shapes.linkSvg(it, S.flow, selCls('link', it.l.id) + voff('link', it.l.id))).join('');
			st.layers.nodes.innerHTML = Object.values(W.nodes).filter((n) => !n.hidden)
				.map((n) => shapes.nodeSvg(n, selCls('node', n.id) + voff('node', n.id))).join('');
			st.layers.notes.innerHTML = own ? L.notes.map((n) => shapes.noteSvg(n, selCls('note', n.id))).join('') : '';

			drawUi();
			updateHint();
			if (!Object.values(W.nodes).length && (!own || !L.areas.length)) {
				// L3 view: its data is asked for when the view is chosen (ensureL3()), and is not there until the answer
				const msg = own ? tr('No devices to display')
					: !st.data.l3 ? tr('Loading...')
						: tr('No IP addresses of the devices yet (template 7.0-10 or later: item "LinkLens: IP addresses")');
				st.layers.ui.innerHTML += `<text class="pmx-empty" x="400" y="200">${esc(msg)}</text>`;
			}
			if (st.query) refind();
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

		function drawUi() {
			st.layers.ui.innerHTML = hook('drawUi', st.W) || '';
		}

		function updateHint() {
			const h = st.root.querySelector('.pmx-hint');
			if (h) h.textContent = hook('hint') || (st.mode === 'l3'
				? tr('L3 view: subnets and the devices in them · click a device for its details, double-click to open its front panel')
				: tr('Drag to pan · wheel to zoom · click a device for its details, double-click to open its front panel'));
		}

		// fn() run with the view mode shown (its automatic positions computed for the moment); the view shown is kept
		function inMode(mode, fn) {
			const cur = st.mode;
			if (mode === cur) return fn();
			st.mode = mode; computeAutoPos();
			try { return fn(); }
			finally { st.mode = cur; computeAutoPos(); }
		}

		// ---------------------------------------------------------------- the parts of this map
		// What the parts use of the map (viewer), and the parts: each is made here, with the map and the parts made
		// before it. Nothing above runs before this point, so the functions above may use them.
		const viewer = {st, shown, dataLabel, dataSub, utilColor, hook, vlanOfLink, toWorld, applyView, flush, zoomAt,
			applyFocus, actions, draw, computeAutoPos, ensureMac, setMode, fit, vlanChoices, vlanName, find, themeValues,
			isActive};
		const scene = window.LinkLensMapScene.create(viewer);
		const shapes = window.LinkLensMapShapes.create(viewer, scene);
		const tips = window.LinkLensMapTips.create(viewer, scene, shapes);
		const gestures = window.LinkLensMapGestures.create(viewer, tips);
		const toolbar = window.LinkLensMapToolbar.create(viewer, scene, shapes);

		// ---------------------------------------------------------------- extension API
		const test = {st, world: scene.world, arrangeLayout, layerGraph, geom, lineGeom: scene.lineGeom,
			isElbow: scene.isElbow, find, setMax, utilColor, cleanUrl, shown, setMode, vlanOfLink, vlanChoices};

		// the map down to the bottom of the window, 24 px of the page below it (the window minus 300 px before it is on
		// the page); at least 520 px. The page may scroll in a box (Zabbix: div.wrapper): down to its bottom.
		// fill (the dashboard widget, full screen): the height is the container's (CSS).
		function fitHeight() {
			const svg = !opt.fill && st.stage && st.stage.querySelector('.pmx-svg');
			if (!svg || !svg.getClientRects().length) return;
			let bottom = window.innerHeight;
			for (let e = st.root.parentElement; e && e !== document.body; e = e.parentElement) {
				if (/^(auto|scroll)$/.test(getComputedStyle(e).overflowY)) {
					bottom = Math.min(bottom, e.getBoundingClientRect().top + e.clientTop + e.clientHeight);
					break;
				}
			}
			svg.setAttribute('height', Math.max(520, Math.floor(bottom - svg.getBoundingClientRect().top - 24)));
		}
		function onWindowResize() {
			if (!isActive()) return;
			if (!st.max) fitHeight();
			resize();
		}

		// the container changed size: fit again unless the user has panned / zoomed since the last fit
		function resize() {
			if (!st.mounted) return;
			if (st.autoFit || st.fitDue) fit();
			else applyView();
		}

		function destroy() {
			window.removeEventListener('resize', onWindowResize);
			document.removeEventListener('keydown', onEscape);
			document.removeEventListener('pointerdown', toolbar.onDocDown, true);
			if (st.frame) { cancelAnimationFrame(st.frame); st.frame = 0; }
			if (st.ctx && st.ctx.helpers) st.ctx.helpers.hideTip();
			if (st.root) st.root.remove();
			st.mounted = false;
			st.root = st.stage = st.svg = st.worldG = st.bg = st.layers = null;
		}

		// what an extension can use (factory argument of use())
		const core = {
			st, tr, NS, GRID, NODE_H, NOTE_COLOR, TYPES, GLYPH, ICON, CARET, CSS, TOKENS, actions, test, esc, trunc,
			injectStyle, themeValues, newLayout, lineGeom: scene.lineGeom, isElbow: scene.isElbow, normalizeLayout,
			computeAutoPos, world: scene.world, nodeW: scene.nodeW, noteSize: scene.noteSize, noteRot: shapes.noteRot,
			NOTE_SCALE, cleanUrl, xmlSafe, uid, IMAGE_MAX, NAME_MAX, TEXT_MAX, LONG_TEXT_MAX, URL_MAX, MAP_ENTRIES_MAX,
			LIST_ENTRIES_MAX, AREA_MEMBERS_MAX,
			ensureMac, bbox: scene.bbox, geom,
			ensureBound: scene.ensureBound, isActive, draw, drawSoon, drawUi, updateBars: toolbar.updateBars, fit,
			toWorld, viewCenter, inMode, legendHtml: toolbar.legendHtml, bindSearch: toolbar.bindSearch, centerOn,
			applyFocus, dataLabel
		};
		const factory = opt.extension || (opt.editor ? extension : null);
		if (factory) st.ext = factory(core) || null;

		return Object.assign({
			mount,
			setData: (d) => setData(d, false),
			wantsMac: () => !!st.layout.settings.mac,
			wantsL3: () => st.mode === 'l3',
			bindings: scene.bindings,
			isActive,
			fit,
			// fit again after setData() with other devices, unless the user has panned / zoomed since the last fit
			refit: () => { if (st.autoFit || st.fitDue) fit(); },
			resize,
			destroy,
			redraw: () => { draw(); },
			// device search of a page that has its own search box (ctx.search false): as typed in the map's own;
			// next: as Enter (step 1) / Shift+Enter (-1) in it, centers the next match; how many match
			find: (q) => find(q, false),
			next: (q, step) => { find(q, true, step); return st.found.length; },
			_test: test
		}, st.ext && st.ext.api);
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
		utilColor: utilRgb,   // (u): color of a utilization (front panel ports: linklens_util.js)
		CARET,                // the arrow of a menu button (the CSV menu of linklens_list.js)
		UTIL_STEPS,
		mount: (container, ctx) => pageMap().mount(container, ctx),
		setData: (d) => pageMap().setData(d),
		bindings: () => pageMap().bindings(),
		wantsMac: () => pageMap().wantsMac(),
		wantsL3: () => pageMap().wantsL3(),
		isActive: () => !!page && page.isActive(),
		redraw: () => pageMap().redraw(),
		find: (q) => pageMap().find(q),
		next: (q, step) => pageMap().next(q, step),
		get _test() { return pageMap()._test; }
	};
})();
