// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - frontend (front panel / topology / port list)
 * Loaded as module asset; started from views/linklens.view.php via LinkLens.init(root, config).
 *
 * Sections, in this order: constants and the page state (S); utils; init and the data of the views (one request per
 * view: api(); TABS lists the tabs with their data and drawing); the shell (toolbar, tabs, summary); paging; tooltip;
 * the tabs: front panel, map (linklens_map.js draws it), port list (rows, CSV menu), find, change history (Pro),
 * unused ports (Pro). The Pro features themselves are in linklens_pro.js (LinkLens Pro only: the free edition shows
 * their entry points marked "Pro"). The map itself is in linklens_map.js and linklens_map_edit.js; the demo page
 * answers the views with tests/demo_server.js.
 */
window.LinkLens = (function () {
	'use strict';

	const I18N = window.LinkLensI18n;
	const tr = (msgid, params) => I18N.tr(msgid, params);

	const STATUS = {1: 'up', 2: 'down', 3: 'testing', 4: 'unknown', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown'};
	const SVGNS = 'http://www.w3.org/2000/svg';
	// page sizes (no "show all": up to 1000 hosts are loaded); the pager is shown only when there are more items
	// than the smallest size. A stored size that is not listed (e.g. the former 0 = all) falls back to the default.
	const FACE_PAGE_SIZES = [10, 25, 50, 100];
	const LIST_PAGE_SIZES = [100, 250, 500, 1000];
	const CONN_PAGE_SIZES = [100, 250, 500, 1000];  // connection list of a device (front panel)

	const S = {
		cfg: null, root: null, tab: 'face', timer: null, refresh: 60,
		selected: null, listFilter: {q: '', connected: false, physical: true, down: false}, sort: null,
		loading: false, fetchSeq: 0,
		face: {q: '', page: 0, size: 25}, listPage: {page: 0, size: 250}, connPage: {}, connSize: 100,
		// Find tab: what was asked and found (search, location history, path, devices not in Zabbix)
		find: {q: '', res: null, hist: null, src: '', dst: '', path: null, disc: null},
		// data of the views, one request each (module/LinkLens/lib/LinkLensViews.php; the demo answers them locally)
		model: null, summary: null, faceData: null, listData: null, graph: null,
		seq: {face: 0, list: 0, graph: 0, view: 0}
	};

	// ------------------------------------------------------------------ utils
	const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
		(c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

	function natCmp(a, b) {
		return String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'});
	}

	function fmtBps(v) {
		if (v == null || isNaN(v)) return '-';
		const u = [['T', 1e12], ['G', 1e9], ['M', 1e6], ['K', 1e3]];
		for (const [s, d] of u) if (Math.abs(v) >= d) return (v / d).toFixed(v / d >= 100 ? 0 : 2) + ' ' + s + 'bps';
		return Math.round(v) + ' bps';
	}

	function fmtSpeed(bps) {
		if (!bps) return '';
		for (const [d, u] of [[1e9, 'G'], [1e6, 'M'], [1e3, 'K']]) {
			if (bps >= d) {
				const v = bps / d;
				return (v === Math.trunc(v) ? String(v) : v.toFixed(1)) + u;
			}
		}
		return String(bps);
	}

	// "0 %" for no traffic at all (not "0.00 %"), else 3 significant digits
	const fmtPct = (v) => (v == null || isNaN(v)) ? '-' : v === 0 ? '0 %' : v.toFixed(v < 10 ? 2 : 1) + ' %';

	function portUtil(p) {
		const u = [p.util_in, p.util_out].filter((x) => x != null && !isNaN(x));
		return u.length ? Math.max(...u) : null;
	}

	// green -> yellow (50 %) -> red (100 %): the colors of the map lines (LinkLensMap.utilColor of linklens_map.js,
	// loaded before this script)
	function utilColor(u) {
		if (u == null) return null;
		return window.LinkLensMap.utilColor(u);
	}

	function portState(p) {
		if (p.admin === 2) return 'admin-down';
		if (p.oper === 1) return 'up';
		if (p.oper === 2 || p.oper === 7 || p.oper === 6) return 'down';
		return 'unknown';
	}

	function portNumber(name) {
		const m = String(name).match(/(\d+)$/);
		return m ? m[1] : String(name);
	}

	function el(tag, attrs, html) {
		const e = document.createElement(tag);
		if (attrs) for (const k in attrs) {
			if (k === 'class') e.className = attrs[k];
			else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]);
			else e.setAttribute(k, attrs[k]);
		}
		if (html != null) e.innerHTML = html;
		return e;
	}

	function svg(tag, attrs, text) {
		const e = document.createElementNS(SVGNS, tag);
		if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
		if (text != null) e.textContent = text;
		return e;
	}

	function zbxUrl(action, params) {
		const q = new URLSearchParams({action});
		for (const k in params || {}) {
			const v = params[k];
			if (Array.isArray(v)) v.forEach((x) => q.append(k + '[]', x));
			else q.append(k, v);
		}
		return 'zabbix.php?' + q.toString();
	}

	// Edition (lib/Edition.php explains the split). The Pro features are in linklens_pro.js (PRO: its features of this
	// page, made at init), which the free edition does not have; there the page shows their entry points, marked "Pro":
	// the tabs Change history and Unused ports (TABS: the Pro notice instead), the CSV export and comparison of the port
	// list (the buttons of the CSV menu open the Pro notice), the location history of the Find tab (disabled), and in
	// linklens_map_edit.js the JSON / draw.io / Excel export, the JSON import of layouts and Zabbix map generation.
	// Without "edition" (demo page): Pro where linklens_pro.js is loaded.
	let PRO = null;
	const isPro = () => !!PRO;
	// the editor of the front panel definitions (linklens_panel_edit.js), made at init
	let panelEditor = null;
	const PRO_BADGE = ' <span class="pm-pro-badge">Pro</span>';  // after the label of a Pro feature (free edition)

	const latestUrl = (hostid) => zbxUrl('latest.view', {hostids: [hostid], filter_set: 1});
	const graphUrl = (ids) => 'history.php?' + ids.map((i) => 'itemids[]=' + encodeURIComponent(i)).join('&') +
		'&action=showgraph';

	// ------------------------------------------------------------------ init / data
	function init(root, cfg) {
		S.root = root;
		S.cfg = cfg || {};
		I18N.load(S.cfg.i18n || {});
		I18N.init(S.cfg.lang);
		S.tab = localStorage.getItem('linklens.tab') || 'face';
		S.tab = currentTab().id;
		S.refresh = parseInt(localStorage.getItem('linklens.refresh') || '60', 10);
		S.face.size = storedSize('linklens.face.size', FACE_PAGE_SIZES, S.face.size);
		S.listPage.size = storedSize('linklens.list.size', LIST_PAGE_SIZES, S.listPage.size);
		S.connSize = storedSize('linklens.conn.size', CONN_PAGE_SIZES, S.connSize);
		PRO = S.cfg.edition !== 'free' && window.LinkLensPro ? window.LinkLensPro.page(proCore()) : null;
		panelEditor = window.LinkLensPanelEdit ? window.LinkLensPanelEdit.create(
			{S, tr, esc, el, demo, reloadView, frontPanel, panelPorts, deviceLabel, postForm, showTip, hideTip}) : null;
		buildShell();
		load();
	}

	// ------------------------------------------------------------------ data: one request per view
	// host groups / hosts of the page (the filter)
	const scopeParams = () => ({groupids: S.cfg.groupids || [], hostids: S.cfg.hostids || []});

	// Longest URL of a data request. A longer one (the map of a layout with hundreds of lines bound to ports: "bind")
	// is posted: web servers refuse a request line of more than about 8,000 characters (HTTP 414).
	const URL_MAX = 4000;

	// GET of a read-only action with its parameters; POST when the URL would be too long
	function request(action, params) {
		const opts = {credentials: 'same-origin', headers: {'Accept': 'application/json'}};
		const url = zbxUrl(action, params);
		if (url.length <= URL_MAX) return fetch(url, opts);
		return fetch(zbxUrl(action), Object.assign(opts, {method: 'POST', body: new URLSearchParams(url.slice(url.indexOf('?') + 1))}));
	}

	// views with an action of their own (the others: views of linklens.data; the Pro views: PRO.actions)
	const VIEW_ACTIONS = {find: 'linklens.find', path: 'linklens.path', discover: 'linklens.discover'};
	const viewAction = (view) => VIEW_ACTIONS[view] || (PRO && PRO.actions[view]) || null;

	// The demo page (tests/build_demo.py) has no Zabbix: tests/demo_server.js answers the views there, from the model in
	// the page (S.model), with the parts of this page that the server views share with it (rows of the port list,
	// page sizes; pro: those of the Pro features, for the Pro views of tests/demo_server_pro.js). Made when first asked.
	let demoServer = null;
	const demo = () => demoServer || (demoServer = window.LinkLensDemoServer.create({
		model: () => S.model, tr, natCmp, portState, portUtil, rowsOfHost, searchText, sortValue, cmpValues,
		FACE_PAGE_SIZES, LIST_PAGE_SIZES, pro: PRO && PRO.demo
	}));

	// view: a view of linklens.data, or one with an action of its own (viewAction())
	async function api(view, params) {
		if (S.cfg.demoData) return demo()[view](params || {});
		const action = viewAction(view);
		const r = await (action
			? request(action, Object.assign(scopeParams(), params || {}))
			: request('linklens.data', Object.assign({view}, scopeParams(), params || {})));
		const text = await r.text();
		let data;
		try { data = JSON.parse(text); }
		catch (e) { throw new Error(tr('Cannot parse server response (HTTP {status})', {status: r.status})); }
		if (data.error) throw new Error((data.error.messages || [data.error.title || 'error']).join(' / '));
		return data;
	}

	async function fetchFace(focus) {
		const f = S.face, seq = ++S.seq.face;
		const params = {q: f.q, page: f.page, size: f.size};
		if (focus) params.focus = focus;
		const d = await api('face', params);
		if (seq !== S.seq.face) return;
		f.page = d.page;
		f.q = d.q;
		S.faceData = d;
	}

	function listParams() {
		const f = S.listFilter;
		const p = {q: f.q, physical: f.physical ? 1 : 0, connected: f.connected ? 1 : 0, down: f.down ? 1 : 0};
		if (S.sort) Object.assign(p, {sort: S.sort.key, dir: S.sort.dir});
		return p;
	}

	async function fetchList() {
		const seq = ++S.seq.list;
		const d = await api('list', Object.assign(listParams(), {page: S.listPage.page, size: S.listPage.size}));
		if (seq !== S.seq.list) return;
		S.listData = d;
	}

	// map: nodes / links, and the metrics of the ports that hand-drawn lines are bound to
	async function fetchGraph() {
		const seq = ++S.seq.graph;
		const bind = window.LinkLensMap && window.LinkLensMap.bindings ? window.LinkLensMap.bindings() : [];
		// devices from the MAC address tables: only when the map shows them (display setting)
		const mac = window.LinkLensMap && window.LinkLensMap.wantsMac && window.LinkLensMap.wantsMac() ? 1 : 0;
		// subnets of the L3 view: only when the map shows it
		const l3 = window.LinkLensMap && window.LinkLensMap.wantsL3 && window.LinkLensMap.wantsL3() ? 1 : 0;
		const d = await api('graph', l3 ? {bind, mac, l3} : {bind, mac});
		if (seq !== S.seq.graph) return;
		S.graph = d;
	}

	// a tab of linklens_pro.js: its request, data and drawing (only asked in the Pro edition: tabLocked())
	const proTab = (id) => ({fetch: () => PRO.tabs[id].fetch(), data: () => PRO.tabs[id].data(),
		render: (body) => PRO.tabs[id].render(body)});

	/*
	 * The tabs of the page, in their order: label, Pro feature (the free edition shows the tab with the Pro
	 * badge, and the Pro notice instead of its content: nothing is requested), the request of its data, its data
	 * (null: not loaded yet, "Loading..." is shown) and the drawing of its content.
	 */
	const TABS = [
		{id: 'face', label: () => tr('Front panel'), fetch: () => fetchFace(), data: () => S.faceData, render: renderFace},
		// with the comparison with a CSV (Pro)
		{id: 'list', label: () => tr('Port list'), fetch: () => Promise.all([fetchList(), PRO && PRO.list.fetch()]),
			data: () => S.listData, render: renderList},
		{id: 'topology', label: () => tr('Map'), fetch: fetchGraph, data: () => S.graph, render: renderTopology},
		// asks when the user does; what was found stays over a refresh
		{id: 'find', label: () => tr('Find'), fetch: () => Promise.resolve(), data: () => true, render: renderFind},
		{id: 'history', label: () => tr('Change history'), pro: true, ...proTab('history')},
		{id: 'unused', label: () => tr('Unused ports'), pro: true, ...proTab('unused')}
	];
	// the tab shown (a tab stored by another version that no longer exists: the first one)
	const currentTab = () => TABS.find((t) => t.id === S.tab) || TABS[0];
	// a Pro tab in the free edition: its Pro notice is shown instead
	const tabLocked = (tab) => !!tab.pro && !isPro();

	// data of the current tab
	function fetchView() {
		const tab = currentTab();
		return tabLocked(tab) ? Promise.resolve() : tab.fetch();
	}

	// auto refresh / refresh button: the summary and the current tab
	async function load() {
		const seq = ++S.fetchSeq;
		S.loading = true;
		setStatus(tr('Loading...'));
		try {
			if (S.cfg.demoData) {
				S.model = typeof S.cfg.demoData === 'function' ? await S.cfg.demoData() : S.cfg.demoData;
			}
			const [summary] = await Promise.all([api('summary'), fetchView()]);
			if (seq !== S.fetchSeq) return;
			S.summary = summary;
			setStatus('');
			render();
		}
		catch (e) {
			setStatus((tr('Error:') + ' ') + e.message, true);
		}
		finally {
			S.loading = false;
			scheduleRefresh();
		}
	}

	// page / filter / sort / tab change: only the data of the current tab, then draw (default: render)
	async function reloadView(draw) {
		const seq = ++S.seq.view;
		setStatus(tr('Loading...'));
		try {
			await fetchView();
			if (seq !== S.seq.view) return;
			setStatus('');
			(draw || render)();
		}
		catch (e) {
			setStatus((tr('Error:') + ' ') + e.message, true);
		}
	}

	function scheduleRefresh() {
		clearTimeout(S.timer);
		if (S.refresh > 0) S.timer = setTimeout(load, S.refresh * 1000);
	}

	function setStatus(t, err) {
		const s = S.root.querySelector('.pm-status');
		if (s) {
			s.textContent = t;
			s.classList.toggle('pm-error', !!err);
		}
	}

	// ------------------------------------------------------------------ shell
	function buildShell() {
		S.root.innerHTML = '';
		const tb = el('div', {class: 'pm-toolbar'});
		// a tab list: the arrow keys (and Home / End) choose the tab next to the focused one, Tab goes on to the page
		const tabs = el('div', {class: 'pm-seg pm-tabs', role: 'tablist', onkeydown: (e) => {
			const all = [...tabs.querySelectorAll('[role=tab]')], i = all.indexOf(document.activeElement);
			const to = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: all.length - 1}[e.key];
			if (i < 0 || to == null) return;
			e.preventDefault();
			const b = all[(to + all.length) % all.length];
			b.focus();
			b.click();
		}});
		TABS.forEach((tab) => {
			tabs.appendChild(el('button', {type: 'button', role: 'tab', 'data-tab': tab.id, class: S.tab === tab.id ? 'active' : '',
				'aria-selected': String(S.tab === tab.id), tabindex: S.tab === tab.id ? '0' : '-1',
				onclick: () => {
					S.tab = tab.id;
					S.csvMenu = null;	// the CSV menu of the port list: not open again when it is shown again
					if (PRO) PRO.closeGenerate();	// the dialog of the Zabbix map generation belongs to the Map tab
					localStorage.setItem('linklens.tab', tab.id);
					updateTabs(); render(); reloadView();
				}}, esc(tab.label()) + (tabLocked(tab) ? PRO_BADGE : '')));
		});
		const refresh = el('select', {class: 'pm-refresh',
			onchange: (e) => { S.refresh = +e.target.value; localStorage.setItem('linklens.refresh', S.refresh);
				scheduleRefresh(); }});
		[[0, tr('No auto refresh')], [30, tr('30 sec')], [60, tr('1 min')], [300, tr('5 min')]].forEach(([v, t]) => {
			const o = el('option', {value: v}, t);
			if (v === S.refresh) o.selected = true;
			refresh.appendChild(o);
		});
		tb.appendChild(tabs);
		tb.appendChild(el('span', {class: 'pm-status'}));  // "Loading..." / errors only; pushes the rest to the right
		const auto = el('label', {class: 'pm-field'}, esc(tr('Auto refresh')));
		auto.appendChild(refresh);
		tb.appendChild(auto);
		tb.appendChild(el('button', {type: 'button', class: 'pm-btn', onclick: load}, tr('Refresh')));
		S.root.appendChild(tb);
		S.root.appendChild(el('div', {class: 'pm-summary'}));
		S.root.appendChild(el('div', {class: 'pm-notice', role: 'status'}));  // host limit exceeded
		S.root.appendChild(el('div', {class: 'pm-body'}));
		S.tooltip = el('div', {class: 'pm-tooltip'});
		tipHtml = null;
		document.body.appendChild(S.tooltip);
	}

	function updateTabs() {
		S.root.querySelectorAll('.pm-tabs button').forEach((b) => {
			const on = b.dataset.tab === S.tab;
			b.classList.toggle('active', on);
			b.setAttribute('aria-selected', String(on));
			b.tabIndex = on ? 0 : -1;
		});
	}

	function render() {
		renderSummary();
		const body = S.root.querySelector('.pm-body');
		if (S.tab === 'topology' && S.graph && window.LinkLensMap && window.LinkLensMap.isActive()) {
			window.LinkLensMap.setData(S.graph);   // keep editor state (selection, unsaved edits) on refresh
			return;
		}
		// Find tab: nothing of it changes with a refresh; what the user is typing stays
		if (S.tab === 'find' && body.querySelector('.pm-find')) return;
		keepScroll(body, () => {
			body.innerHTML = '';
			renderBody(body);
		});
	}

	// Rebuild without moving the page: Zabbix scrolls the page in div.wrapper, not the window. While the tab is
	// rebuilt its content is empty for a moment, and a layout then (e.g. reading clientWidth) clamps the scroll of
	// that element to the top. The height is kept during the rebuild and the scroll of every ancestor restored.
	function keepScroll(body, rebuild) {
		const saved = [];
		for (let e = body.parentElement; e; e = e.parentElement) {
			if (e.scrollTop || e.scrollLeft) saved.push([e, e.scrollTop, e.scrollLeft]);
		}
		body.style.minHeight = body.offsetHeight + 'px';
		try {
			rebuild();
		}
		finally {
			body.style.minHeight = '';
			saved.forEach(([e, top, left]) => { e.scrollTop = top; e.scrollLeft = left; });
		}
	}

	function renderBody(body) {
		if (S.summary && !S.summary.devices) {
			body.appendChild(el('div', {class: 'pm-empty'},
				tr('No target hosts. Select hosts linked to the template "LinkLens LLDP by SNMP".')));
			return;
		}
		const tab = currentTab();
		if (tabLocked(tab)) body.appendChild(proNotice());
		else if (!tab.data()) body.appendChild(el('div', {class: 'pm-empty'}, esc(tr('Loading...'))));
		else tab.render(body);
	}

	// counts of the whole scope (server: per-host statistics); neighbors not in Zabbix are known from the map data
	function renderSummary() {
		const s = S.summary, box = S.root.querySelector('.pm-summary');
		const g = S.tab === 'topology' ? S.graph : null;
		if (!s) { box.innerHTML = ''; return; }
		const ext = g ? g.nodes.filter((n) => n.kind === 'ext').length : null;
		box.innerHTML =
			`<span>${tr('{n} devices', {n: `<b>${s.devices}</b>`})}</span><span>${tr('{n} ports', {n: `<b>${s.ports}</b>`})}</span>` +
			`<span class="pm-c-up">${tr('{n} link up', {n: `<b>${s.up}</b>`})}</span><span class="pm-c-down">${tr('{n} link down', {n: `<b>${s.down}</b>`})}</span>` +
			`<span class="pm-c-nbr">${tr('{n} LLDP connections', {n: `<b>${s.nbr_ports}</b>`})}</span>` +
			(ext != null ? `<span>${tr('{n} neighbors not in Zabbix', {n: `<b>${ext}</b>`})}</span>` : '') +
			(s.problems ? `<span class="pm-c-prob">${tr('{n} problems', {n: `<b>${s.problems}</b>`})}</span>` : '');
		const notice = S.root.querySelector('.pm-notice');
		notice.textContent = g && g.truncated
			? tr('Only the first {n} hosts are shown. Narrow down the hosts with the host group / host filter.', {n: g.limit})
			: '';
		notice.style.display = g && g.truncated ? 'block' : 'none';
	}

	// ------------------------------------------------------------------ paging
	function storedSize(key, sizes, def) {
		const v = parseInt(localStorage.getItem(key), 10);
		return sizes.includes(v) ? v : def;
	}

	// st = {page, size}. Keeps st.page inside the valid range for `total` items.
	function clampPage(total, st) {
		const pages = Math.max(1, Math.ceil(total / st.size));
		st.page = Math.max(0, Math.min(st.page, pages - 1));
		return pages;
	}

	const pageSlice = (items, st) => items.slice(st.page * st.size, (st.page + 1) * st.size);

	// "‹ 26–50 / 120 ›" + page size select. Returns null when everything fits on the smallest page.
	function pager(total, st, sizes, storeKey, onChange) {
		if (total <= sizes[0]) return null;
		const pages = clampPage(total, st);
		const from = st.page * st.size + 1;
		const to = Math.min(total, (st.page + 1) * st.size);
		const nav = el('div', {class: 'pm-pager'});
		const go = (page) => { st.page = page; onChange(); };
		const prev = el('button', {type: 'button', class: 'pm-btn', title: tr('Previous page'),
			'aria-label': tr('Previous page'), onclick: () => go(st.page - 1)}, '&lsaquo;');
		const next = el('button', {type: 'button', class: 'pm-btn', title: tr('Next page'),
			'aria-label': tr('Next page'), onclick: () => go(st.page + 1)}, '&rsaquo;');
		prev.disabled = st.page <= 0;
		next.disabled = st.page >= pages - 1;
		nav.appendChild(prev);
		nav.appendChild(el('span', {class: 'pm-pager-range'}, `${from}&ndash;${to} / ${total}`));
		nav.appendChild(next);
		const size = el('select', {class: 'pm-refresh pm-page-size', onchange: (e) => {
			const first = st.page * st.size;   // keep the first visible item on screen
			st.size = +e.target.value;
			st.page = Math.floor(first / st.size);
			localStorage.setItem(storeKey, st.size);
			onChange();
		}});
		sizes.forEach((n) => {
			const o = el('option', {value: n}, esc(tr('{n} per page', {n})));
			if (n === st.size) o.selected = true;
			size.appendChild(o);
		});
		nav.appendChild(size);
		return nav;
	}

	// a table between two pagers (the same pager above and below it), added to body; the upper pager is at the right
	// end of the controls ctl (as on the front panel). pagers(total, st, sizes, storeKey, draw) redraws the pagers; a
	// page change loads that page, draws it and scrolls back to the upper pager.
	function pagedArea(body, ctl) {
		const top = el('span', {class: 'pm-pager-slot'});
		const wrap = el('div', {class: 'pm-table-wrap'});
		const bottom = el('div', {class: 'pm-pager-row pm-pager-bottom'});
		ctl.appendChild(top);
		[wrap, bottom].forEach((e) => body.appendChild(e));
		stickyHead(wrap);
		hScroll(wrap);

		function pagers(total, st, sizes, storeKey, draw) {
			const onPage = () => reloadView(() => {
				draw();
				if (top.getBoundingClientRect().top < 0) top.scrollIntoView({block: 'start'});
			});
			top.innerHTML = '';
			bottom.innerHTML = '';
			const nav = pager(total, st, sizes, storeKey, onPage);
			if (!nav) return;
			top.appendChild(nav);
			bottom.appendChild(pager(total, st, sizes, storeKey, onPage));
		}
		return {wrap, pagers};
	}

	// the header of the table in wrap follows the scrolling of the page: while the table's own header is above the
	// scrolled area, a copy of it is fixed at the top of that area, scrolled sideways with the table, and a click on one of
	// its cells clicks the cell of the table (sorting). CSS sticky cannot do it: wrap scrolls sideways (wide tables),
	// which makes it the box the header would stick in, and the page scrolls instead (Zabbix: div.wrapper). Ends when
	// wrap leaves the page (another tab, or the view drawn again) and is seen at the next scroll, resize or redraw, or
	// when another one starts (a refresh draws the tables again without scrolling: their listeners are dropped then).
	// the box that scrolls the page around node (Zabbix: div.wrapper, below the page title), null: the window
	function pageScroller(node) {
		for (let e = node.parentElement; e && e !== document.body; e = e.parentElement) {
			if (/^(auto|scroll)$/.test(getComputedStyle(e).overflowY)) return e;
		}
		return null;
	}

	const stickyHeads = new Set();	// the end() of each header that follows the scrolling
	function stickyHead(wrap) {
		for (const end of [...stickyHeads]) end();	// each ends only when its table left the page
		const box = el('div', {class: 'pm-sticky-head'});
		wrap.after(box);
		let src = null, srcWidth = 0, frame = 0, scroller;
		// top of the scrolled area in the window
		function viewTop() {
			if (scroller === undefined) scroller = pageScroller(wrap);
			return scroller ? Math.max(0, scroller.getBoundingClientRect().top + scroller.clientTop) : 0;
		}
		box.addEventListener('click', (e) => {
			const th = e.target.closest('th');
			const cells = src ? src.querySelectorAll('th') : [];
			const i = th ? [...box.querySelectorAll('th')].indexOf(th) : -1;
			if (cells[i]) cells[i].click();
		});

		function build(head) {
			const table = head.parentNode, copy = table.cloneNode(false), h = head.cloneNode(true);
			const widths = [...head.querySelectorAll('th')].map((th) => th.getBoundingClientRect().width);
			h.querySelectorAll('th').forEach((th, i) => { th.style.width = th.style.minWidth = th.style.maxWidth = widths[i] + 'px'; });
			copy.appendChild(h);
			copy.style.width = table.getBoundingClientRect().width + 'px';
			box.replaceChildren(copy);
			src = head;
			srcWidth = table.offsetWidth;
		}

		function end() {
			if (wrap.isConnected) return;
			document.removeEventListener('scroll', schedule, true);
			window.removeEventListener('resize', rebuild);
			redrawn.disconnect();
			if (frame) cancelAnimationFrame(frame);
			box.remove();
			stickyHeads.delete(end);
		}

		function update() {
			frame = 0;
			if (!wrap.isConnected) { end(); return; }
			const table = wrap.querySelector(':scope > table'), head = table && table.tHead;
			const r = wrap.getBoundingClientRect(), hr = head ? head.getBoundingClientRect() : null, top = viewTop();
			if (!head || hr.top >= top || r.bottom <= top + hr.height) {
				box.style.display = 'none';
				return;
			}
			if (head !== src || table.offsetWidth !== srcWidth) build(head);
			box.style.display = 'block';
			// pushed up by the end of the table
			box.style.top = Math.min(top, r.bottom - hr.height) + 'px';
			box.style.left = (r.left + wrap.clientLeft) + 'px';
			box.style.width = wrap.clientWidth + 'px';
			box.firstChild.style.transform = `translateX(${-wrap.scrollLeft}px)`;
		}

		const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
		const rebuild = () => { src = null; schedule(); };
		document.addEventListener('scroll', schedule, true);	// the page and the table (sideways)
		window.addEventListener('resize', rebuild);
		const redrawn = new MutationObserver(rebuild);	// another page, sorted: a new table
		redrawn.observe(wrap, {childList: true});
		stickyHeads.add(end);
	}

	// A box that scrolls sideways (a wide table, a long front panel) has its scroll bar at its end, which can be far
	// below the window (a list of 250 ports): while the box crosses the bottom of the scrolled area and its own bar is
	// below it, a bar fixed at that bottom scrolls the box (both ways). One bar for the page: only one box can cross the
	// bottom. hScroll(box) adds a box; boxes that left the page are dropped.
	const hScroll = (() => {
		const boxes = new Set();
		let bar = null, cur = null, frame = 0;
		function make() {
			bar = el('div', {class: 'pm-hscroll', 'aria-hidden': 'true', onscroll: () => {
				if (cur && cur.scrollLeft !== bar.scrollLeft) cur.scrollLeft = bar.scrollLeft;
			}});
			bar.appendChild(el('div', {class: 'pm-hscroll-in'}));
			document.body.appendChild(bar);
			document.addEventListener('scroll', (e) => {
				if (e.target === cur && bar.scrollLeft !== cur.scrollLeft) bar.scrollLeft = cur.scrollLeft;
				schedule();
			}, true);
			window.addEventListener('resize', schedule);
			document.addEventListener('toggle', schedule, true);	// a connection list opened or closed
			// a box drawn, another page or tab: the page changed under the bar
			new MutationObserver(schedule).observe(S.root, {childList: true, subtree: true});
		}
		function update() {
			frame = 0;
			let found = null, bottom = 0;
			for (const box of boxes) {
				if (!box.isConnected) { boxes.delete(box); continue; }
				if (box.scrollWidth <= box.clientWidth + 1 || !box.offsetParent) continue;
				const sc = pageScroller(box);
				const vb = sc ? Math.min(window.innerHeight, sc.getBoundingClientRect().top + sc.clientTop + sc.clientHeight)
					: window.innerHeight;
				const r = box.getBoundingClientRect();
				// some rows above the bottom, and the box's own bar below it
				if (r.top + 60 < vb && r.bottom > vb) { found = box; bottom = vb; break; }
			}
			cur = found;
			if (!found) { bar.style.display = 'none'; return; }
			const r = found.getBoundingClientRect();
			bar.style.display = 'block';
			bar.style.left = (r.left + found.clientLeft) + 'px';
			bar.style.width = found.clientWidth + 'px';
			bar.style.top = '';
			bar.style.bottom = (window.innerHeight - bottom) + 'px';
			bar.firstChild.style.width = found.scrollWidth + 'px';
			if (bar.scrollLeft !== found.scrollLeft) bar.scrollLeft = found.scrollLeft;
		}
		function schedule() { if (!frame) frame = requestAnimationFrame(update); }
		return (box) => {
			if (!bar) make();
			boxes.add(box);
			schedule();
		};
	})();

	// ------------------------------------------------------------------ controls and tables
	// a search box: apply(text) 300 ms after the last key
	function onSearch(input, apply) {
		let t = null;
		input.addEventListener('input', () => {
			clearTimeout(t);
			t = setTimeout(() => apply(input.value), 300);
		});
	}

	// ------------------------------------------------------------------ tooltip
	// the content of the tooltip: not replaced while the pointer moves over the same thing (only moved)
	let tipHtml = null;
	function showTip(evt, html) {
		if (html !== tipHtml) { S.tooltip.innerHTML = tipHtml = html; }
		S.tooltip.style.display = 'block';
		placeTip(S.tooltip, evt);
	}

	// puts a shown tooltip next to the pointer, inside the window
	function placeTip(tip, evt) {
		const r = tip.getBoundingClientRect();
		let x = evt.clientX + 14, y = evt.clientY + 14;
		if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - 14;
		if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - 14;
		tip.style.left = (x + window.scrollX) + 'px';
		tip.style.top = (y + window.scrollY) + 'px';
	}

	const hideTip = () => { S.tooltip.style.display = 'none'; };

	// a tooltip kept open after a click (the model of a device, a device of the map), so that its text can be selected
	// and copied and its buttons used: closed by a press outside it (and outside its anchor, the element whose click
	// opened it, if any) or Escape. Its own element, not S.tooltip: the dashboard widget (no S) uses it too, and the
	// hover tooltips stay as they are.
	let pinned = null;	// {tip, anchor, onDown, onKey}
	function unpinTip() {
		if (!pinned) return;
		pinned.tip.remove();
		document.removeEventListener('pointerdown', pinned.onDown, true);
		document.removeEventListener('keydown', pinned.onKey, true);
		pinned = null;
	}

	// opens the tooltip html next to the pointer of evt and returns its element (to bind its buttons); toggle: a second
	// click on the same anchor closes it instead (returns null)
	function pinTip(evt, html, anchor, toggle) {
		const again = toggle && pinned && anchor && pinned.anchor === anchor;
		unpinTip();
		if (again) return null;
		const tip = el('div', {class: 'pm-tooltip pm-tip-pinned'});
		tip.innerHTML = html;
		document.body.appendChild(tip);
		placeTip(tip, evt);
		const onDown = (e) => {
			if (!tip.contains(e.target) && !(anchor && anchor.contains(e.target))) unpinTip();
		};
		// Escape closes only the tooltip (not the full-window map as well)
		const onKey = (e) => {
			if (e.key === 'Escape') { e.stopPropagation(); unpinTip(); }
		};
		document.addEventListener('pointerdown', onDown, true);
		document.addEventListener('keydown', onKey, true);
		pinned = {tip, anchor, onDown, onKey};
		return tip;
	}

	const isPinned = (anchor) => !!pinned && pinned.anchor === anchor;

	function nbrText(n) {
		return esc(n.sysname || n.chassis_id) + (n.port_id || n.port_desc
			? ' <span class="pm-dim">(' + esc(n.port_subtype === 3 && n.port_desc ? n.port_desc : n.port_id) + ')</span>'
			: '');
	}

	// tagged VLANs from the template: "10,20,30-40"; "" = none, null = not provided by the device
	function vlanList(s) {
		return s ? String(s).replace(/,/g, ', ') : '';
	}

	// ---- port details (template 7.0-11): link aggregation, duplex, spanning tree state, PoE, optical levels; a field
	// is null / absent when the device does not report it. p: a port or a row of the port list (the same fields).
	// a number with at most one decimal, without a trailing ".0" (LinkLensViews::fmtNumber)
	const fmtNum1 = (v) => (v == null || v === '' ? '' : String(Math.round(+v * 10) / 10 || 0));
	// PoE as text: the state, with the power when the device reports it ("delivering 6.3W"): LinkLensViews::fmtPoe
	const fmtPoe = (poe) => (poe && typeof poe.status === 'string'
		? poe.status + (poe.watts != null ? ' ' + fmtNum1(poe.watts) + 'W' : '') : '');
	const stpWarn = (p) => !!p.stp && p.stp !== 'forwarding';
	// a transceiver (template 7.0-12) or the optical levels of one
	const hasXcvr = (p) => !!p.xcvr || p.rx_dbm != null || p.tx_dbm != null;

	// [label, value, warn] of the details a port has (tooltip, port detail)
	function detailPairs(p) {
		const out = [];
		if (p.lag) out.push([tr('LAG'), p.lag, false]);
		if (p.duplex) out.push([tr('Duplex'), p.duplex, p.duplex === 'half']);
		if (p.stp) out.push([tr('STP'), p.stp, stpWarn(p)]);
		if (p.poe) {
			out.push([tr('PoE'), fmtPoe(p.poe) + (p.poe.class != null ? ' (class ' + p.poe.class + ')' : ''),
				p.poe.status === 'fault']);
		}
		if (p.xcvr) out.push([tr('Transceiver'), p.xcvr, false]);
		if (p.rx_dbm != null || p.tx_dbm != null) {
			out.push(['Rx / Tx', (fmtNum1(p.rx_dbm) || '-') + ' / ' + (fmtNum1(p.tx_dbm) || '-') + ' dBm', false]);
		}
		return out;
	}

	// what the column "Details" shows: the link aggregation, half duplex, a spanning tree state other than forwarding,
	// a PoE fault, PoE that delivers (with the power when the device reports it), the light received: [text, warn]
	// (LinkLensViews::detailText is their text)
	function detailItems(p) {
		const out = [], poe = p.poe ? p.poe.status : '';
		if (p.lag) out.push([p.lag, false]);
		if (p.duplex === 'half') out.push(['half', true]);
		if (stpWarn(p)) out.push(['STP ' + p.stp, true]);
		if (poe === 'fault') out.push(['PoE fault', true]);
		if (poe === 'delivering') out.push(['PoE' + (p.poe.watts != null ? ' ' + fmtNum1(p.poe.watts) + 'W' : ''), false]);
		if (p.rx_dbm != null) out.push(['Rx ' + fmtNum1(p.rx_dbm), false]);
		return out;
	}
	const detailText = (p) => detailItems(p).map((x) => x[0]).join(' ');
	const detailBadges = (p) => detailItems(p).map(([t, warn]) =>
		`<span class="pm-tag${warn ? ' pm-tag-warn' : ''}">${esc(t)}</span>`).join(' ');

	function portTipHtml(h, p) {
		const st = portState(p);
		let s = `<div class="pm-tip-title">${esc(h.name)} : ${esc(p.name)}</div><table>`;
		const row = (k, v) => { s += `<tr><th>${k}</th><td>${v}</td></tr>`; };
		if (p.alias) row(tr('Description'), esc(p.alias));
		row(tr('Status'), `<span class="pm-st pm-st-${st}">${st}</span>` + (p.problem ? (' <b class="pm-c-prob">' + tr('Problem') + '</b>') : ''));
		row(tr('Speed'), esc(fmtSpeed(p.speed)) || '-');
		if (p.pvid != null) row('PVID', esc(p.pvid));
		if (p.tagged_vlans) row(tr('Tagged VLANs'), esc(vlanList(p.tagged_vlans)));
		const of = p.hubOf ? ` (${esc(p.hubOf)})` : '';	// a port of a hub: the traffic of the hub
		if (p.in_bps != null) row(tr('In / Out'), fmtBps(p.in_bps) + ' / ' + fmtBps(p.out_bps) + of);
		if (p.util_in != null) row(tr('Utilization (in/out)'), fmtPct(p.util_in) + ' / ' + fmtPct(p.util_out) + of);
		detailPairs(p).forEach(([k, v, warn]) => row(esc(k), warn ? `<b class="pm-c-warn">${esc(v)}</b>` : esc(v)));
		p.nbrs.forEach((n, i) => {
			row(i ? '' : tr('Neighbor'), nbrText(n) + (n.mgmt_ip ? '<br><span class="pm-dim">' + esc(n.mgmt_ip) + '</span>' : ''));
		});
		if (!p.nbrs.length && p.fdb) row(tr('MAC address table'), fdbText(p.fdb, 8));
		return s + '</table>';
	}

	// ------------------------------------------------------------------ face (front panel)
	// front panel: one page of hosts from the server (name / IP filter there too)
	function renderFace(body) {
		const f = S.face;
		const ctl = el('div', {class: 'pm-list-ctl pm-face-ctl'});
		const search = el('input', {type: 'search', class: 'pm-search', placeholder: tr('Filter by host name / IP'),
			'aria-label': tr('Filter by host name / IP')});
		search.value = f.q;
		ctl.appendChild(search);
		body.appendChild(ctl);
		body.appendChild(legend());
		const cards = el('div', {class: 'pm-cards'});
		body.appendChild(cards);
		const conn = connToggle(cards);
		ctl.appendChild(conn.btn);
		const bottom = el('div', {class: 'pm-pager-row pm-pager-bottom'});
		body.appendChild(bottom);
		const maxW = Math.max(600, body.clientWidth - 40);

		function draw(fromPager) {
			const d = S.faceData;
			if (document.activeElement !== search) search.value = f.q;  // cleared by the server for "jump to host"
			const onPage = () => reloadView(() => {
				draw(true);
				if (ctl.getBoundingClientRect().top < 0) ctl.scrollIntoView({block: 'start'});
			});
			ctl.querySelectorAll('.pm-pager').forEach((p) => p.remove());
			bottom.innerHTML = '';
			const top = pager(d.total, f, FACE_PAGE_SIZES, 'linklens.face.size', onPage);
			if (top) {
				ctl.appendChild(top);
				bottom.appendChild(pager(d.total, f, FACE_PAGE_SIZES, 'linklens.face.size', onPage));
			}
			cards.innerHTML = '';
			if (!d.hosts.length) cards.appendChild(el('div', {class: 'pm-empty'}, esc(tr('No hosts match the filter'))));
			d.hosts.forEach((h) => cards.appendChild(hostCard(h, maxW)));
			conn.update();
			if (S.selected) {
				const c = cards.querySelector(`.pm-card[data-hostid="${S.selected.hostid}"]`);
				if (c) selectPort(c, S.selected.hostid, S.selected.ifindex, false);
			}
			if (fromPager) hideTip();
		}

		onSearch(search, (q) => { f.q = q; f.page = 0; reloadView(() => draw()); });
		draw();
	}

	// one button for the connection lists of every device on the page (cards): closes them all when one is open, else
	// opens them all, also those of the devices on other pages (setConnAll). update(): its icon and text, after the
	// cards were drawn
	function connToggle(cards) {
		const lists = () => [...cards.querySelectorAll('details.pm-conn')];
		const anyOpen = () => lists().some((d) => d.open);
		const btn = el('button', {type: 'button', class: 'pm-btn pm-btn-icon', onclick: () => {
			const open = !anyOpen();
			setConnAll(open);
			lists().forEach((d) => { d.open = open; });
			update();
		}});
		// icon: chevrons pointing together (collapse) or apart (expand); the text as tooltip and accessible name
		const chevrons = (pts) => '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><polyline points="' +
			pts[0] + '"/><polyline points="' + pts[1] + '"/></svg>';
		function update() {
			const open = anyOpen(), text = open ? tr('Collapse all connections') : tr('Expand all connections');
			btn.innerHTML = chevrons(open ? ['4,2 8,6 12,2', '4,14 8,10 12,14'] : ['4,6 8,2 12,6', '4,10 8,14 12,10']);
			btn.title = text;
			btn.setAttribute('aria-label', text);
			btn.hidden = !lists().length;
		}
		cards.addEventListener('toggle', update, true);	// one opened or closed by its own summary
		return {btn, update};
	}

	function legend() {
		const lg = el('div', {class: 'pm-legend'});
		const add = (swClass, color, text) => {
			const it = el('span', {class: 'pm-legend-item'});
			const sw = el('span', {class: 'pm-sw ' + swClass});
			if (color) sw.style.background = color;
			it.appendChild(sw);
			it.appendChild(document.createTextNode(text));
			lg.appendChild(it);
		};
		// link up: colored by bandwidth utilization
		window.LinkLensMap.UTIL_STEPS.forEach((u) => add('pm-p-up', utilColor(u), u + '%'));
		add('pm-p-down', null, tr('Link down'));
		add('pm-p-admin-down', null, tr('Disabled (admin down)'));
		add('pm-p-unknown', null, tr('Unknown'));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, ('<span class="pm-sw-nbr"></span>' + tr('Has LLDP neighbor'))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, ('<span class="pm-sw-prob"></span>' + tr('Problem (link down detected)'))));
		// port details (template 7.0-11): shown when a device reports them
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-poe"></span>' + esc(tr('PoE'))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-lag"></span>' + esc(tr('LAG'))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-xcvr"></span>' + esc(tr('Transceiver'))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-warn"></span>' +
			esc(tr('Duplex') + ': half / ' + tr('STP') + ': blocking')));
		return lg;
	}

	// the model of a device (template 7.0-11, linklens.device: PortDetails::device()) as text: "C9300-48P ×2" (stack
	// members); the product name when the model is unknown; '' without either
	function deviceLabel(d) {
		const label = d ? (d.model || d.name || '') : '';
		return label && d.members > 1 ? label + ' ×' + d.members : label;
	}

	// tooltip of the model: model, product name, serial number, software version, system description, and the LLDP
	// chassis ID of the device (what its neighbors report: to check why a neighbor is not matched to this host)
	function deviceTipHtml(d, chassisId) {
		const row = (k, v) => (v ? `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>` : '');
		return '<table>' + row(tr('Model'), d.model ? deviceLabel(Object.assign({}, d, {name: ''})) : '') +
			(d.name ? `<tr><th></th><td>${esc(d.model ? d.name : deviceLabel(d))}</td></tr>` : '') +
			row(tr('Serial number'), d.serial) + row(tr('Software version'), d.version) +
			row(tr('System description'), d.descr) + row(tr('Chassis ID'), chassisId) + '</table>';
	}

	// opts: the dashboard widget "LinkLens map" (kind "Front panel"): its tooltip and port click {showTip, hideTip,
	// onPort(card, h, p)}, and no connection list (the widget shows the port detail in .pm-detail: showPortDetail)
	function hostCard(h, maxW, opts) {
		const card = el('div', {class: 'pm-card', 'data-hostid': h.hostid});
		const ports = h.ports.filter((p) => p.show).sort((a, b) => natCmp(a.name, b.name));
		// the ports as drawn: those of a built-in switching hub one by one, without the ones the front panel layout hides
		const plan = window.LinkLensPanel.resolve(panelPorts(ports), h.panel && h.panel.def);
		const drawn = plan.chassis.flatMap((c) => c.blocks.flatMap((b) => b.ports));
		const up = drawn.filter((p) => p.oper === 1).length;
		const conn = ports.filter((p) => p.nbrs.length).length;
		const age = h.lastclock ? Math.round(Date.now() / 1000 - h.lastclock) : null;
		const head = el('div', {class: 'pm-card-head'});
		head.innerHTML =
			`<a class="pm-host" href="${latestUrl(h.hostid)}">${esc(h.name)}</a>` +
			`<span class="pm-dim">${esc(h.ip || '')}</span>` +
			(deviceLabel(h.device) ? `<span class="pm-model">${esc(deviceLabel(h.device))}</span>` : '') +
			`<span class="pm-badge">${up}/${drawn.length} up</span><span class="pm-badge pm-badge-nbr">${esc(tr('LLDP neighbors: {n}', {n: conn}))}</span>` +
			(h.maintenance ? ('<span class="pm-badge pm-badge-mnt">' + tr('In maintenance') + '</span>') : '') +
			(h.lldp_unmapped ? `<span class="pm-badge pm-badge-warn" title="${esc(tr('lldpRemLocalPortNum cannot be mapped to ifIndex. Check macro {macro}.', {macro: '{$LINKLENS.LLDP.LOCALPORT.MODE}'}))}">` +
				`${esc(tr('LLDP unmapped: {n}', {n: h.lldp_unmapped}))}</span>` : '') +
			(age != null && age > 3600 * 2 ? `<span class="pm-badge pm-badge-warn" title="${esc(fmtTime(h.lastclock))}">` +
				`${esc(age < 3600 * 48 ? tr('Data updated {n} h ago', {n: Math.floor(age / 3600)})
					: tr('Data updated {n} days ago', {n: Math.floor(age / 86400)}))}</span>` : '');
		card.appendChild(head);
		const model = head.querySelector('.pm-model');
		if (model) {
			const html = () => deviceTipHtml(h.device, h.local && h.local.chassis_id);
			// hover: the tooltip; click: kept open to copy from (not hovered over while it is open)
			model.addEventListener('mousemove', (e) => {
				if (!isPinned(model)) (opts ? opts.showTip : showTip)(e, html());
			});
			model.addEventListener('mouseleave', () => (opts ? opts.hideTip : hideTip)());
			model.addEventListener('click', (e) => {
				(opts ? opts.hideTip : hideTip)();
				pinTip(e, html(), model, true);
			});
		}
		if (h.error) {
			card.appendChild(el('div', {class: 'pm-empty'}, tr('No data (waiting for SNMP walk / LLDP collection)')));
			return card;
		}
		if (!opts && S.cfg.can_edit_panels && h.editable && panelEditor) head.appendChild(panelEditEntry(h, ports));
		card.appendChild(frontPanel(h, plan, maxW, opts));
		card.appendChild(el('div', {class: 'pm-detail'}));
		if (!opts) card.appendChild(connectionTable(h, connectionPorts(ports)));
		return card;
	}

	// The front panel definition of a card (how the ports of the model or of the host are arranged: linklens_panel.js),
	// for the users who may change it (role: "Create and edit maps"; write permission to the host: h.editable): which
	// one the panel is drawn with, and the button of its editor
	function panelEditEntry(h, ports) {
		const box = el('span', {class: 'pm-panel-edit'});
		if (h.panel) {
			box.appendChild(el('span', {class: 'pm-dim'},
				esc(h.panel.source === 'host' ? tr('Layout of this host') : tr('Layout of the model'))));
		}
		const text = tr('Edit front panel layout');
		box.appendChild(el('button', {type: 'button', class: 'pm-btn pm-btn-icon', title: text, 'aria-label': text,
			onclick: () => panelEditor.open(h, ports)},
		'<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2.5 13.5l.6-3 7.6-7.6 2.4 2.4-7.6 7.6z"/>' +
			'<path d="M9.4 4.2l2.4 2.4"/></svg>'));
		return box;
	}

	// front panel geometry (px): port width / height, gaps between columns / rows / groups, padding, label line; SG: the
	// gap inside a group that is split, UW: the column of the unit numbers, CHG: between two chassis
	const PANEL = {PW: 30, PH: 24, CG: 6, RG: 22, GG: 22, PAD: 14, LBL: 13, SG: 10, UW: 18, CHG: 6};
	const BAND_GAP = 8;	// between the bands of a chassis whose groups wrap

	// The front panel of a host; plan: its ports in chassis and groups (LinkLensPanel.resolve() of panelPorts()).
	// opts: of a dashboard widget (hostCard()), or of the editor of the front panel definitions, which draws the
	// definition being made (linklens_panel_edit.js): {showTip, hideTip, edit: {onPort(p, element, hidden),
	// onDraw(p, element)}} (onDraw: the element of each port, as it is drawn). In the editor the ports the definition
	// hides are drawn too, below the panel, and each group is one element (.pm-grp, with the block of the definition
	// it is drawn for: data-src) with a box behind its label and ports, which the editor selects and drags
	function frontPanel(h, plan, maxW, opts) {
		const tip = opts ? opts.showTip : showTip, untip = opts ? opts.hideTip : hideTip;
		const edit = opts && opts.edit;
		const pick = edit ? (gEl, p, off) => edit.onPort(p, gEl, off)
			: opts ? (gEl, p) => opts.onPort(gEl.closest('.pm-card'), h, p)
				: (gEl, p) => selectPort(gEl.closest('.pm-card'), h.hostid, p.ifindex, true);
		// the chassis drawn: those of the plan; in the editor one more ("off") with the ports the definition hides
		const hiddenPorts = edit && plan.hidden.length
			? [{unit: null, off: true, blocks: [{key: '', label: tr('Hidden'), rows: 1, order: 'alt', split: 0, ports: plan.hidden}]}]
			: [];
		const {chassis, width, height, units} = panelLayout(plan.chassis.concat(hiddenPorts), maxW);
		const s = svg('svg', {class: 'pm-panel', width, height, viewBox: `0 0 ${width} ${height}`});
		chassis.forEach((c) => {
			s.appendChild(svg('rect', {x: 1, y: c.y + 1, width: width - 2, height: c.h - 2, rx: 6,
				class: 'pm-chassis' + (c.off ? ' pm-chassis-off' : '')}));
			if (units && c.unit !== null) {
				s.appendChild(svg('text', {x: 1 + (PANEL.PAD + PANEL.UW) / 2, y: c.y + c.h / 2 + 4, class: 'pm-unit-label'},
					c.unit));
			}
			c.blocks.forEach((g) => {
				// what the group is drawn into: the panel, or in the editor an element of its own, with its box
				let into = s;
				if (edit && !c.off) {
					into = s.appendChild(svg('g', {class: 'pm-grp', 'data-src': g.src}));
					into.appendChild(svg('rect', {x: g.x - 6, y: g.y - 9, width: g.w + 12, height: g.bh + 4, rx: 4,
						class: 'pm-grp-box'}));
				}
				if (g.title) into.appendChild(svg('text', {x: g.x, y: g.y + 2, class: 'pm-grp-label'}, g.title));
				g.ports.forEach((p, k) => {
					const [px, py, row] = g.at[k];
					const gEl = portSvg(p, px, py, row);
					if (c.off) gEl.classList.add('pm-port-off');
					if (edit) edit.onDraw(p, gEl);
					gEl.addEventListener('mousemove', (e) => tip(e, edit ? esc(p.name) : portTipHtml(h, p)));
					gEl.addEventListener('mouseleave', untip);
					gEl.addEventListener('click', () => pick(gEl, p, c.off));
					gEl.addEventListener('keydown', (e) => {
						if (e.key === 'Enter') pick(gEl, p, c.off);
					});
					into.appendChild(gEl);
				});
			});
		});
		const wrap = el('div', {class: 'pm-panel-wrap'});
		if (S.root && !edit) hScroll(wrap);	// the LinkLens page (not a dashboard widget: it scrolls in its own box)
		wrap.appendChild(s);
		return wrap;
	}

	// the ports as drawn: a built-in switching hub that is one interface (Yamaha RTX: "LAN1", template 7.0-13) as its
	// ports "LAN1.1", "LAN1.2", ... (the names Yamaha gives them), each with its link state; the rest (traffic, the
	// details, a click) is the one of the interface. The neighbors of the interface on its port that is up when only
	// one is.
	function panelPorts(ports) {
		const out = [];
		ports.forEach((p) => {
			if (!Array.isArray(p.hub) || p.hub.length < 2) {
				out.push(p);
				return;
			}
			const up = p.hub.filter((st) => st === 'up').length;
			p.hub.forEach((st, k) => out.push(Object.assign({}, p, {
				name: `${p.name}.${k + 1}`, hubOf: p.name,
				oper: st === 'up' ? 1 : (st === 'down' ? 2 : 4),
				nbrs: st === 'up' && up === 1 ? p.nbrs : []
			})));
		});
		return out;
	}

	// the ports of the connection list: those of a built-in switching hub one by one, as the front panel draws them (in
	// the order of their names); a hub whose neighbors are on none of its ports (several of them up: which one is not
	// known) keeps the row of its interface for them, before its ports
	function connectionPorts(ports) {
		const out = [];
		ports.forEach((p) => {
			const hub = panelPorts([p]);
			if (hub.length > 1 && p.nbrs.length && !hub.some((q) => q.nbrs.length)) out.push(p);
			hub.forEach((q) => out.push(q));
		});
		return out;
	}

	// the label of a group of ports (shown when the panel has several): its name prefix without the separator at the end
	const groupLabel = (key) => key.replace(/[/.:-]$/, '');

	// width (px) of group labels as drawn (.pm-grp-label: 10px in the font of the page); a rough guess without a canvas
	function labelWidths() {
		const g = document.createElement('canvas').getContext('2d');
		if (!g) return (text) => text.length * 6.5;
		g.font = '10px ' + getComputedStyle(document.body).fontFamily;
		return (text) => Math.ceil(g.measureText(text).width);
	}

	/*
	 * The chassis of a front panel (plan.chassis of LinkLensPanel.resolve(); "off": the ports a definition hides, in
	 * its editor) one below the other, the groups of each side by side in bands (wrapped when wider than maxW), in the
	 * rows of each group (two, or one):
	 *   {chassis: [{unit, off, y, h, blocks: [{title, x, y (its label line), w, bh (the height of its band), src (its
	 *   block of the definition), ports, at: [[x, y, row], ...]}]}], width, height, units (the chassis have their unit
	 *   numbers at the left)}
	 * A group has its label when it is given one, or when the panel has several groups: then its name prefix. It is at
	 * least as wide as its label, so that the labels of narrow groups (two ports of "FortyGigE1/0") neither overlap the
	 * next one nor leave the panel; BAND_GAP keeps the labels of a band clear of the port numbers under the band
	 * before; PAD above the first band keeps its labels clear of the frame.
	 */
	function panelLayout(chassisList, maxW) {
		const {PW, PH, CG, RG, GG, PAD, LBL, SG, UW, CHG} = PANEL;
		const manyGroups = chassisList.reduce((n, c) => n + c.blocks.length, 0) > 1;
		const units = chassisList.filter((c) => !c.off).length > 1 && chassisList.some((c) => c.unit !== null);
		const x0 = PAD + (units ? UW : 0);
		const bandHeight = (rows) => (rows === 2 ? LBL + PH * 2 + RG - 14 + LBL + 10 : LBL + PH + 14);
		let labelW = null, width = 0, y = 0;

		// a group as wide as its columns, the gaps its definition splits it with, and its label
		const sized = (b) => {
			const title = b.label || (manyGroups ? groupLabel(b.key) : '');
			const g = window.LinkLensPanel.grid(b.ports.length, b.rows, b.order, b.split);
			const gaps = g.gapEvery ? Math.floor((g.cols - 1) / g.gapEvery) : 0;
			if (title && !labelW) labelW = labelWidths();
			return {b, title, g, w: Math.max(g.cols * (PW + CG) - CG + gaps * SG, title ? labelW(title) : 0)};
		};
		// the groups of a chassis in bands: [[{b, title, g, w, x}, ...], ...]
		const inBands = (blocks) => {
			const bands = [[]];
			let x = x0;
			blocks.map(sized).forEach((group) => {
				if (x > x0 && x + group.w + PAD > maxW) {
					bands.push([]);
					x = x0;
				}
				bands[bands.length - 1].push(Object.assign(group, {x}));
				x += group.w + GG;
				width = Math.max(width, x - GG + PAD);
			});
			return bands;
		};
		// a group of a band whose label line is at y: its ports in their cells
		const placed = ({b, title, g, w, x}, labelY, bh) => ({title, x, y: labelY, w, bh, src: b.src, ports: b.ports,
			at: g.cells.map(([col, row]) => [x + col * (PW + CG) + (g.gapEvery ? Math.floor(col / g.gapEvery) * SG : 0),
				labelY + LBL + 6 + row * (PH + RG - 14), row])});

		const chassis = chassisList.map((c) => {
			const bands = inBands(c.blocks), blocks = [];
			let top = PAD;	// of the band, in the chassis
			bands.forEach((band, i) => {
				const bh = bandHeight(Math.max(...band.map(({b}) => b.rows)));
				band.forEach((group) => blocks.push(placed(group, y + top, bh)));
				top += bh + (i < bands.length - 1 ? BAND_GAP : 0);
			});
			const out = {unit: c.unit, off: !!c.off, y, h: top + PAD / 2, blocks};
			y += out.h + CHG;
			return out;
		});
		return {chassis, width, height: Math.max(0, y - CHG), units};
	}

	// a port at (px, py) in the top (row 0) or bottom row (1): RJ45-like body colored by utilization, LED, neighbor dot
	function portSvg(p, px, py, row) {
		const {PW, PH} = PANEL;
		const st = portState(p);
		const warn = p.duplex === 'half' || (p.stp && p.stp !== 'forwarding') || (p.poe && p.poe.status === 'fault');
		const gEl = svg('g', {class: `pm-port pm-p-${st}` + (p.problem ? ' pm-prob' : '') +
			(p.nbrs.length ? ' pm-has-nbr' : '') + (warn ? ' pm-warn' : ''), 'data-ifindex': p.ifindex, tabindex: 0});
		const body = svg('rect', {x: px, y: py, width: PW, height: PH, rx: 3, class: 'pm-port-body'});
		if (st === 'up' && !p.hubOf) body.style.fill = utilColor(portUtil(p) || 0);	// a hub: the traffic of all its ports
		gEl.appendChild(body);
		gEl.appendChild(svg('rect', {x: px + PW / 2 - 6, y: row ? py + PH - 6 : py + 1, width: 12, height: 5,
			class: 'pm-notch'}));
		gEl.appendChild(svg('circle', {cx: px + 5, cy: row ? py + 5 : py + PH - 5, r: 2.4, class: 'pm-led'}));
		if (p.nbrs.length) {
			gEl.appendChild(svg('circle', {cx: px + PW - 5, cy: row ? py + 5 : py + PH - 5, r: 3,
				class: 'pm-nbr-dot'}));
		}
		// port details (template 7.0-11): PoE that delivers power (dot at the other corner), member of a link
		// aggregation (bar along the side away from the notch)
		if (p.poe && p.poe.status === 'delivering') {
			gEl.appendChild(svg('circle', {cx: px + PW - 5, cy: row ? py + PH - 5 : py + 5, r: 2.6, class: 'pm-poe-dot'}));
		}
		if (p.lag) {
			gEl.appendChild(svg('rect', {x: px + 2, y: row ? py + 1 : py + PH - 3, width: PW - 4, height: 2,
				class: 'pm-lag-bar'}));
		}
		// a transceiver or optical levels the device reports (template 7.0-12): diamond at the corner left free; a
		// port without it may be anything (most devices do not report it)
		if (hasXcvr(p)) {
			const cx = px + 5, cy = row ? py + PH - 5 : py + 5;
			gEl.appendChild(svg('path', {d: `M${cx} ${cy - 3.2}L${cx + 3.2} ${cy}L${cx} ${cy + 3.2}L${cx - 3.2} ${cy}Z`,
				class: 'pm-xcvr-mark'}));
		}
		gEl.appendChild(svg('text', {x: px + PW / 2, y: row ? py + PH + 11 : py - 3, class: 'pm-port-num'},
			portNumber(p.name)));
		return gEl;
	}
	function findHost(hostid) {
		return (S.faceData ? S.faceData.hosts : []).find((h) => String(h.hostid) === String(hostid));
	}

	const errText = (p) => (p.in_err == null ? '-' : (+p.in_err).toFixed(2)) + ' / ' +
		(p.out_err == null ? '-' : (+p.out_err).toFixed(2)) + ' /s';

	function selectPort(card, hostid, ifindex, toggle) {
		const h = findHost(hostid);
		const p = h && h.ports.find((x) => x.ifindex === ifindex);
		const det = card.querySelector('.pm-detail');
		card.querySelectorAll('.pm-port.pm-sel').forEach((x) => x.classList.remove('pm-sel'));
		if (!p || (toggle && S.selected && S.selected.hostid === hostid && S.selected.ifindex === ifindex)) {
			S.selected = null;
			det.innerHTML = '';
			return;
		}
		S.selected = {hostid, ifindex};
		// every port of a hub (one interface)
		card.querySelectorAll(`.pm-port[data-ifindex="${CSS.escape(String(ifindex))}"]`)
			.forEach((g) => g.classList.add('pm-sel'));
		showPortDetail(det, hostid, p, {
			jump: true,
			load: (hid, ix) => api('port', {hostid: hid, ifindex: ix}),
			current: () => !!S.selected && S.selected.hostid === hostid && S.selected.ifindex === ifindex
		});
		det.querySelectorAll('[data-jump]').forEach((a) => a.addEventListener('click', (e) => {
			e.preventDefault();
			jumpToHost(a.dataset.jump);
		}));
	}

	// the MAC addresses learned on a port (port.fdb {n, macs}: the addresses on ports with at most 64 of them, 8 before
	// template 7.0-11). max: the addresses shown at most (the tooltip of a port), then how many more there are
	function fdbText(f, max) {
		const macs = (f.macs || []).filter((m) => /^[0-9a-f]{12}$/i.test(m)).map((m) => m.match(/../g).join(':'));
		if (!macs.length) return esc(tr('{n} devices', {n: f.n}));
		return max && macs.length > max ? esc(macs.slice(0, max).join(', ') + ' … +' + (macs.length - max)) : esc(macs.join(', '));
	}

	// port detail in det: first line, key values, LLDP neighbors (also the dashboard widget's port detail).
	// opts: jump (registered neighbors in the scope link to their front panel on this page: data-jump, bound by the
	// caller; otherwise to their latest data), load(hostid, ifindex) -> promise of {port} (error rates), current() (the
	// port is still the one shown when they arrive)
	function showPortDetail(det, hostid, p, opts) {
		let html = portHead(p);
		html += '<table class="pm-kv"><tr>' +
			`<th>${tr('Status')}</th><td><span class="pm-st pm-st-${portState(p)}">${portState(p)}</span></td>` +
			`<th>${tr('Speed')}</th><td>${esc(fmtSpeed(p.speed) || '-')}</td><th>PVID</th><td>${esc(p.pvid == null ? '-' : p.pvid)}</td>` +
			`<th>MAC</th><td>${esc(p.mac || '-')}</td><th>ifIndex</th><td>${esc(p.ifindex)}</td></tr><tr>` +
			`<th>${tr('In')}</th><td>${fmtBps(p.in_bps)}</td><th>${tr('Out')}</th><td>${fmtBps(p.out_bps)}</td>` +
			`<th>${tr('Utilization')}</th><td>${fmtPct(p.util_in)} / ${fmtPct(p.util_out)}</td>` +
			`<th>${tr('Errors')}</th><td class="pm-errors">${errText(p)}</td>` +
			`<th>${tr('Tagged VLANs')}</th><td>${esc(vlanList(p.tagged_vlans)) || '-'}</td></tr>` +
			(detailPairs(p).length ? '<tr>' + detailPairs(p).map(([k, v, warn]) =>
				`<th>${esc(k)}</th><td${warn ? ' class="pm-c-warn"' : ''}>${esc(v)}</td>`).join('') + '</tr>' : '') + '</table>';
		if (p.nbrs.length) {
			html += ('<table class="pm-table pm-nbr-table"><thead><tr><th>' + tr('Neighbor') + '</th><th>' + tr('Port ID') + '</th><th>' + tr('Port description') + '</th>') +
				('<th>' + tr('Chassis ID') + '</th><th>' + tr('Management IP') + '</th><th>' + tr('Capabilities') + '</th><th>' + tr('System description') + '</th><th>Zabbix</th></tr></thead><tbody>');
			p.nbrs.forEach((n) => {
				const z = n.hostid
					? (n.in_scope && opts.jump
						? `<a href="#" data-jump="${esc(n.hostid)}">${esc(n.host_name)}</a>`
						: `<a href="${latestUrl(n.hostid)}">${esc(n.host_name)}</a>`)
					: ('<span class="pm-dim">' + tr('Not registered') + '</span>');
				html += `<tr><td>${esc(n.sysname)}</td><td>${esc(n.port_id)}</td><td>${esc(n.port_desc)}</td>` +
					`<td>${esc(n.chassis_id)}</td><td>${esc(n.mgmt_ip)}</td><td>${esc((n.caps || []).join(', '))}</td>` +
					`<td class="pm-dim">${esc(n.sys_desc)}</td><td>${z}</td></tr>`;
			});
			html += '</tbody></table>';
		}
		else {
			html += ('<div class="pm-dim">' + tr('No LLDP neighbor information') + '</div>');
		}
		if (!p.nbrs.length && p.fdb) html += `<div class="pm-dim">${tr('MAC address table')}: ${fdbText(p.fdb)}</div>`;
		det.innerHTML = html;
		// error rates are not part of the front panel data: load them for this port
		if (!('in_err' in p)) {
			opts.load(hostid, p.ifindex).then((d) => {
				if (!d.port) return;
				p.in_err = d.port.in_err;
				p.out_err = d.port.out_err;
				const cell = det.querySelector('.pm-errors');
				if (cell && opts.current()) {
					cell.textContent = errText(p);
				}
			}).catch(() => {});
		}
	}

	// first line of the port detail: name, ifDescr, alias, link to the traffic graph
	function portHead(p) {
		const ids = p.itemids || {};
		const gids = ['in.bps', 'out.bps'].filter((k) => ids[k]).map((k) => ids[k]);
		return `<div class="pm-detail-head"><b>${esc(p.name)}</b> ${esc(p.descr !== p.name ? p.descr : '')}` +
			(p.alias ? ` — ${esc(p.alias)}` : '') +
			(gids.length ? ` <a href="${graphUrl(gids)}" target="_blank">${tr('Traffic graph')}</a>` : '') + '</div>';
	}

	// show a host of the scope on the front panel: the server returns its page (clearing the filter if it hides it)
	async function jumpToHost(hostid) {
		S.tab = 'face';
		updateTabs();
		setStatus(tr('Loading...'));
		try {
			await fetchFace(String(hostid));
			setStatus('');
		}
		catch (e) {
			setStatus((tr('Error:') + ' ') + e.message, true);
			return;
		}
		render();
		const c = S.root.querySelector(`.pm-card[data-hostid="${CSS.escape(String(hostid))}"]`);
		if (c) {
			c.scrollIntoView({behavior: 'smooth', block: 'start'});
			c.classList.add('pm-flash');
			setTimeout(() => c.classList.remove('pm-flash'), 1500);
		}
	}

	const DASH = '<span class="pm-dim">-</span>';
	// a cell: html (default: v escaped), a dash when v is empty
	const orDash = (v, html) => (v == null || v === '' ? DASH : (html || esc(v)));
	// a host name (escaped) that a narrow cell breaks after a dot only, not at a hyphen ("core-" / "sw01.example.local");
	// the text copied stays the same
	const hostName = (s) => String(s).replace(/\.(?=.)/g, '.\n').split('\n')
		.map((seg) => `<span class="pm-nw">${esc(seg)}</span>`).join('<wbr>');

	// cells of the connection table that wrap (by column): description, tagged VLANs, neighbor, neighbor port
	const CONN_WRAP = {1: 'pm-wrap', 5: 'pm-wrap pm-vlans', 6: 'pm-wrap', 7: 'pm-wrap', 8: 'pm-wrap'};

	// rows of a port in the connection table: one per neighbor (at least one), the port's own cells on the first only
	function connectionRowsHtml(p) {
		const u = portUtil(p);
		const port = [esc(p.name), orDash(p.alias), orDash(fmtSpeed(p.speed)),
			`<span class="pm-st pm-st-${portState(p)}">${portState(p)}</span>`, orDash(p.pvid),
			orDash(p.tagged_vlans, esc(vlanList(p.tagged_vlans))), detailBadges(p) || DASH];
		const of = p.hubOf ? ` <span class="pm-dim">(${esc(p.hubOf)})</span>` : '';	// a port of a hub: the traffic of the hub
		const metric = [orDash(p.in_bps, fmtBps(p.in_bps) + of), orDash(p.out_bps, fmtBps(p.out_bps) + of),
			orDash(u, utilBar(u) + ' ' + fmtPct(u) + of)];
		return (p.nbrs.length ? p.nbrs : [null]).map((n, i) => {
			const cells = (i ? port.map(() => '') : port).concat(neighborCells(n), i ? metric.map(() => '') : metric);
			return `<tr${p.problem ? ' class="pm-row-prob"' : ''}>` + cells.map((c, k) =>
				`<td${CONN_WRAP[k] ? ` class="${CONN_WRAP[k]}"` : ''}>${c}</td>`).join('') + '</tr>';
		}).join('');
	}

	// neighbor cells of the connection table: name, port, management IP, Zabbix host (on this page: jumps there)
	function neighborCells(n) {
		if (!n) return [DASH, DASH, DASH, DASH];
		const zbx = !n.hostid ? DASH : n.in_scope
			? `<a href="#" data-jump="${esc(n.hostid)}">${esc(n.host_name || n.sysname)}</a>`
			: `<a href="${latestUrl(n.hostid)}">${esc(n.host_name || n.sysname)}</a>`;
		return [orDash(n.sysname || n.chassis_id, n.sysname && hostName(n.sysname)), orDash(n.port_id, esc(n.port_id) + (n.port_desc && n.port_desc !== n.port_id
			? ' <span class="pm-dim">' + esc(n.port_desc) + '</span>' : '')), orDash(n.mgmt_ip), zbx];
	}

	// connection lists open or closed: the state set by the button for all of them (linklens.conn.open), and the
	// devices whose list was opened or closed on its own since then (linklens.conn.hosts: {hostid: 1 | 0}), so that a
	// refresh draws every list as it was
	const connAllOpen = () => localStorage.getItem('linklens.conn.open') !== '0';
	function connHosts() {
		try {
			const m = JSON.parse(localStorage.getItem('linklens.conn.hosts') || '{}');
			return m && typeof m === 'object' ? m : {};
		}
		catch (e) {
			return {};
		}
	}
	function setConnAll(open) {
		localStorage.setItem('linklens.conn.open', open ? '1' : '0');
		localStorage.removeItem('linklens.conn.hosts');
	}
	function connOpen(hostid) {
		const m = connHosts();
		return m.hasOwnProperty(hostid) ? !!m[hostid] : connAllOpen();
	}
	function setConnOpen(hostid, open) {
		const m = connHosts();
		if (open === connAllOpen()) delete m[hostid];
		else m[hostid] = open ? 1 : 0;
		if (Object.keys(m).length) localStorage.setItem('linklens.conn.hosts', JSON.stringify(m));
		else localStorage.removeItem('linklens.conn.hosts');
	}

	function connectionTable(h, ports) {
		// every displayed port is listed; ports without an LLDP neighbor get one row with empty neighbor cells.
		// Same columns as the port list (without Host: one table per device). Paged like the other lists.
		const det = el('details', {class: 'pm-conn'});
		if (connOpen(h.hostid)) det.open = true;
		det.addEventListener('toggle', () => setConnOpen(h.hostid, det.open));
		det.appendChild(el('summary', null, tr('Connections ({n})', {n: ports.length})));
		if (!ports.length) return det;
		const st = S.connPage[h.hostid] = S.connPage[h.hostid] || {page: 0};
		st.size = S.connSize;
		const top = el('div', {class: 'pm-pager-row'}), wrap = el('div', {class: 'pm-conn-wrap'});
		const bottom = el('div', {class: 'pm-pager-row pm-pager-bottom'});
		det.appendChild(top);
		det.appendChild(wrap);
		det.appendChild(bottom);
		stickyHead(wrap);	// hidden while the list is closed: its table has no box then
		hScroll(wrap);
		const head = [tr('Port'), tr('Description'), tr('Speed'), tr('Status'), 'PVID', tr('Tagged VLANs'), tr('Details'), tr('Neighbor'),
			tr('Neighbor port'), tr('Neighbor management IP'), tr('Zabbix host'), tr('In'), tr('Out'), tr('Utilization')];
		const onPage = () => {
			S.connSize = st.size;
			draw();
			if (top.getBoundingClientRect().top < 0) top.scrollIntoView({block: 'start'});
		};

		function draw() {
			clampPage(ports.length, st);
			const html = '<table class="pm-table"><thead><tr>' + head.map((t) => `<th>${t}</th>`).join('') + '</tr></thead><tbody>' +
				pageSlice(ports, st).map(connectionRowsHtml).join('');
			wrap.innerHTML = html + '</tbody></table>';
			wrap.querySelectorAll('[data-jump]').forEach((a) => a.addEventListener('click', (e) => {
				e.preventDefault();
				jumpToHost(a.dataset.jump);
			}));
			top.innerHTML = '';
			bottom.innerHTML = '';
			const pg = pager(ports.length, st, CONN_PAGE_SIZES, 'linklens.conn.size', onPage);
			if (pg) {
				top.appendChild(pg);
				bottom.appendChild(pager(ports.length, st, CONN_PAGE_SIZES, 'linklens.conn.size', onPage));
			}
		}
		draw();
		return det;
	}

	function utilBar(u) {
		if (u == null) return '';
		return `<span class="pm-ubar"><span style="width:${Math.min(100, u).toFixed(1)}%;background:${utilColor(u)}"></span></span>`;
	}

	// ------------------------------------------------------------------ topology
	function mapCtx() {
		const scope = {groupids: S.cfg.groupids || [], hostids: S.cfg.hostids || []};
		return {
			data: S.graph, cfg: S.cfg, scope,
			api: (view, params) => api(view, params),  // e.g. ports of a host (binding a line to a port)
			reload: () => reloadView(),               // after binding a line: metrics of that port
			scopeKey: scope.groupids.join(',') + '|' + scope.hostids.join(','),
			scopeLabel: S.cfg.scope_label || '',
			helpers: {esc, fmtBps, fmtPct, fmtSpeed, showTip, hideTip, pinTip, unpinTip, jumpToHost, zbxUrl, deviceLabel,
				// the data of the Excel workbook (Pro): the devices in scope with their ports
				workbookData: PRO ? PRO.workbookData : null,
				// "Generate Zabbix maps" in the "Export" menu of the map: users allowed to create and edit maps (marked
				// "Pro" and grayed out in the free edition: nothing to run), not in the demo page unless it asks for it
				generate: S.cfg.can_edit_maps && !S.cfg.demoData || S.cfg.demoGenerate ? (PRO ? PRO.openGenerate : () => {}) : null}
		};
	}

	// free edition: what a Pro feature would show ("Load CSV to compare")
	function proNotice() {
		const box = el('div', {class: 'pm-pro'});
		box.appendChild(el('div', {class: 'pm-pro-title'}, esc(tr('This feature is available in LinkLens Pro.'))));
		box.appendChild(el('div', null, esc(tr('Zabbix map generation, JSON export and import of map layouts, CSV export of the port list, comparison with a previous CSV, the cabling change history and the unused port inventory are available in LinkLens Pro.'))));
		if (/^https:\/\//.test(S.cfg.pro_url || '')) {
			const p = el('div', {class: 'pm-pro-link'});
			p.appendChild(el('a', {href: S.cfg.pro_url, target: '_blank', rel: 'noopener'}, esc(tr('Learn more about LinkLens Pro'))));
			box.appendChild(p);
		}
		return box;
	}

	function renderTopology(body) {
		if (!window.LinkLensMap) {
			body.appendChild(el('div', {class: 'pm-empty'}, tr('linklens_map.js is not loaded')));
			return;
		}
		window.LinkLensMap.mount(body, mapCtx());
	}

	// ------------------------------------------------------------------ port list rows
	// Same rows as LinkLensViews::rowsOf (PHP): ports in natural order, one row per neighbor (at least one per port),
	// key "host|port|n" (n-th row of that port, as the CSV comparison matches rows).
	function rowsOfHost(h, physical, inScope) {
		const rows = [], seq = {};
		h.ports.filter((p) => !physical || p.show).sort((a, b) => natCmp(a.name, b.name)).forEach((p) => {
			const base = {
				host: h.name, hostid: String(h.hostid), port: p.name, ifindex: p.ifindex, descr: p.descr || '',
				alias: p.alias || '', speed: p.speed, admin: p.admin, oper: p.oper, pvid: p.pvid == null ? null : p.pvid,
				tagged_vlans: p.tagged_vlans == null ? null : p.tagged_vlans, mac: p.mac || '', in_bps: p.in_bps,
				out_bps: p.out_bps, util: portUtil(p), problem: !!p.problem,
				lag: p.lag == null ? null : p.lag, duplex: p.duplex == null ? null : p.duplex, stp: p.stp == null ? null : p.stp,
				poe: p.poe == null ? null : p.poe, rx_dbm: p.rx_dbm == null ? null : p.rx_dbm,
				tx_dbm: p.tx_dbm == null ? null : p.tx_dbm, xcvr: p.xcvr == null ? null : p.xcvr
			};
			(p.nbrs.length ? p.nbrs : [null]).forEach((n) => {
				const hp = h.name + '|' + p.name;
				seq[hp] = (seq[hp] || 0) + 1;
				rows.push(Object.assign({}, base, {key: hp + '|' + seq[hp], nbr: n && {
					sysname: n.sysname || '', port_id: n.port_id || '', port_desc: n.port_desc || '',
					chassis_id: n.chassis_id || '', mgmt_ip: n.mgmt_ip || '', caps: n.caps || [], hostid: n.hostid || null,
					host_name: n.host_name || '', in_scope: !!(n.hostid && inScope(n.hostid))
				}}));
			});
		});
		return rows;
	}

	const statusText = (v) => STATUS[v] || (v == null ? '' : String(v));

	function searchText(r) {
		const n = r.nbr || {};
		return [r.host, r.port, r.descr, r.alias, n.sysname, n.port_id, n.port_desc, n.mgmt_ip, n.chassis_id, r.mac,
			r.pvid == null ? '' : String(r.pvid), vlanList(r.tagged_vlans), r.lag || '', r.duplex || '', r.stp || '',
			fmtPoe(r.poe), r.xcvr || ''].join('\n').toLowerCase();
	}

	function sortValue(r, key) {
		const n = r.nbr || {};
		return {oper: statusText(r.oper), tagged_vlans: vlanList(r.tagged_vlans), nbr_sysname: n.sysname,
			nbr_port_id: n.port_id, nbr_mgmt_ip: n.mgmt_ip, nbr_zabbix_host: n.host_name,
			details: detailText(r)}[key] ?? r[key] ?? '';
	}

	// empty values first, then numbers numerically, then everything else in natural order (by class first: one order
	// whatever values are mixed): LinkLensViews::compareValues
	function cmpValues(a, b) {
		const cls = (v) => (v === '' || v == null ? 0 : String(v).trim() !== '' && !isNaN(v) ? 1 : 2);
		const ca = cls(a), cb = cls(b);
		if (ca !== cb) return ca - cb;
		return ca === 1 ? (+a) - (+b) : ca === 0 ? 0 : natCmp(a, b);
	}

	// ------------------------------------------------------------------ port list: one page from the server
	function renderList(body) {
		const f = S.listFilter;
		const ctl = listControls(f, body);
		body.appendChild(ctl);
		const refresh = () => reloadView(drawTable);
		bindListFilters(ctl, f, refresh);
		// the line about a comparison with a CSV (Pro)
		const info = PRO ? body.appendChild(el('div', {class: 'pm-diff-info'})) : null;
		const area = pagedArea(body, ctl);

		function drawTable() {
			// a comparison with a CSV (Pro: linklens_pro.js) marks the rows and cells changed since the CSV and adds the
			// rows removed since then after the server's, paged with them; else the page is the one the server sent
			const d = S.listData, pg = S.listPage, cmp = PRO && PRO.list.comparison(d, pg);
			if (!cmp) pg.page = d.page;
			if (info) PRO.list.info(info);
			area.wrap.innerHTML = listTableHtml(listColumns(), cmp ? cmp.rows : d.rows, cmp) +
				`<div class="pm-dim pm-count">${esc(tr('{n} rows', {n: d.total}))}</div>`;
			area.pagers(cmp ? cmp.total : d.total, pg, LIST_PAGE_SIZES, 'linklens.list.size', drawTable);
			bindListSort(area.wrap, refresh);
		}
		drawTable();
	}

	// search box, filters and CSV buttons of the port list
	function listControls(f, body) {
		const ctl = el('div', {class: 'pm-list-ctl'});
		ctl.innerHTML =
			`<input type="search" class="pm-search" placeholder="${esc(tr('Search (host / port / description / neighbor / IP)'))}" value="${esc(f.q)}">` +
			`<label><input type="checkbox" data-f="physical" ${f.physical ? 'checked' : ''}> ${tr('Physical ports only')}</label>` +
			`<label><input type="checkbox" data-f="connected" ${f.connected ? 'checked' : ''}> ${tr('With LLDP neighbor only')}</label>` +
			`<label><input type="checkbox" data-f="down" ${f.down ? 'checked' : ''}> ${tr('Link down only')}</label>` +
			'<span class="pm-ctl-sep"></span>';
		csvMenu(ctl, body);
		return ctl;
	}

	// one button "CSV" for the CSV of the port list: a menu to export it (the ports shown or all of them, the columns
	// chosen) and to compare it with a CSV exported before (both Pro: the sections of linklens_pro.js; in the free
	// edition the two buttons open the Pro notice). The menu stays open over a refresh (S.csvMenu).
	function csvMenu(ctl, body) {
		const box = el('span', {class: 'pm-menu-box'});
		const btn = el('button', {type: 'button', class: 'pm-btn pm-menu-btn', 'aria-haspopup': 'dialog',
			'aria-expanded': 'false', title: tr('Export CSV') + ' / ' + tr('Load CSV to compare')},
		'CSV' + (PRO && PRO.list.comparing() ? '<span class="pm-menu-dot" aria-hidden="true"></span>' : '') + window.LinkLensMap.CARET);
		box.appendChild(btn);
		ctl.appendChild(box);
		const pro = PRO && PRO.list.csvMenu(ctl);
		// the free edition: the Pro notice below the controls, shown / hidden
		const toggleProNotice = () => {
			const shown = body.querySelector('.pm-pro');
			if (shown) shown.remove();
			else ctl.after(proNotice());
		};
		let panel = null;
		// a click outside closes it; a menu of a page drawn again since then only stops listening
		const outside = (e) => {
			if (!box.isConnected) document.removeEventListener('mousedown', outside, true);
			else if (!box.contains(e.target)) close(false);
		};

		function close(focus) {
			if (!panel) return;
			panel.remove();
			panel = null;
			S.csvMenu = null;
			btn.setAttribute('aria-expanded', 'false');
			document.removeEventListener('mousedown', outside, true);
			if (focus) btn.focus();
		}

		// focusKey: the control to focus (data-k), undefined: the first one, null: none
		function open(focusKey) {
			S.csvMenu = S.csvMenu || {all: false, focus: null};
			panel = el('div', {class: 'pm-menu', role: 'dialog', 'aria-label': 'CSV'});
			(pro ? pro.sections(close) : freeCsvSections(close, toggleProNotice)).forEach((sec) => panel.appendChild(sec));
			panel.appendChild(workbookNote());
			box.appendChild(panel);
			btn.setAttribute('aria-expanded', 'true');
			document.addEventListener('mousedown', outside, true);
			panel.addEventListener('keydown', (e) => {
				if (e.key === 'Escape') { e.stopPropagation(); close(true); }
			});
			// the control with the focus, to give it back after a refresh drew the menu again
			panel.addEventListener('focusin', (e) => { if (S.csvMenu) S.csvMenu.focus = e.target.dataset.k || null; });
			// kept inside the window: moved left when it would end beyond its right edge
			const r = panel.getBoundingClientRect(), over = r.right - (document.documentElement.clientWidth - 8);
			if (over > 0) panel.style.left = Math.max(-box.getBoundingClientRect().left + 8, -over) + 'px';
			const f = focusKey === undefined ? panel.querySelector('input, button')
				: focusKey === null ? null : panel.querySelector(`[data-k="${focusKey}"]`);
			if (f) f.focus();
		}

		btn.addEventListener('click', () => (panel ? close(true) : open()));
		// drawn again by a refresh while it was open: opened again, the focus where it was
		if (S.csvMenu) {
			const had = S.csvMenu.focus;
			requestAnimationFrame(() => { if (box.isConnected && !panel) open(had); });
		}
	}

	// the last part of the CSV menu, in both editions: the Excel workbook (with a port management table per device) is
	// in the "Export" menu of the Map tab, which has the diagram and the lines it lists; marked "Pro" in the free edition
	const workbookNote = () => el('div', {class: 'pm-menu-sec pm-menu-aside'}, `<div class="pm-dim pm-menu-note pm-menu-lead">${
		esc(tr('"Export as Excel workbook" in the "Export" menu of the Map tab saves the diagram, the device list and a port management table per device as an Excel file.'))}${
		isPro() ? '' : PRO_BADGE}</div>`);

	// CSV menu of the free edition: the export and the comparison as entry points marked "Pro" (no choice of ports and
	// columns); close(focus) closes the menu, toggleProNotice() shows / hides the Pro notice
	function freeCsvSections(close, toggleProNotice) {
		const proButton = (k, label) => el('button', {type: 'button', class: 'pm-btn pm-btn-pro', 'data-k': k,
			onclick: () => { close(true); toggleProNotice(); }}, esc(label) + PRO_BADGE);
		const exp = el('div', {class: 'pm-menu-sec'});
		exp.appendChild(el('div', {class: 'pm-menu-title'}, esc(tr('Export CSV'))));
		const foot = el('div', {class: 'pm-menu-foot'});
		foot.appendChild(proButton('export', tr('Export CSV')));
		exp.appendChild(foot);
		const cmp = el('div', {class: 'pm-menu-sec'});
		cmp.appendChild(el('div', {class: 'pm-dim pm-menu-note pm-menu-lead'},
			esc(tr('Load a previously exported CSV (evidence before work) and highlight differences from the current state'))));
		const foot2 = el('div', {class: 'pm-menu-foot'});
		foot2.appendChild(proButton('load', tr('Load CSV to compare')));
		cmp.appendChild(foot2);
		return [exp, cmp];
	}

	// search (300 ms after typing) and filter check boxes of the port list: from the first page again
	function bindListFilters(ctl, f, refresh) {
		onSearch(ctl.querySelector('.pm-search'), (q) => { f.q = q; S.listPage.page = 0; refresh(); });
		ctl.querySelectorAll('input[data-f]').forEach((c) => c.addEventListener('change', () => {
			f[c.dataset.f] = c.checked;
			S.listPage.page = 0;
			refresh();
		}));
	}

	// columns of the port list: [field, header]
	const listColumns = () => [['host', tr('Host')], ['port', tr('Port')], ['alias', tr('Description')], ['speed', tr('Speed')], ['oper', tr('Status')],
		['pvid', 'PVID'], ['tagged_vlans', tr('Tagged VLANs')], ['details', tr('Details')], ['nbr_sysname', tr('Neighbor')], ['nbr_port_id', tr('Neighbor port')], ['nbr_mgmt_ip', tr('Neighbor management IP')],
		['nbr_zabbix_host', tr('Zabbix host')], ['in_bps', tr('In')], ['out_bps', tr('Out')], ['util', tr('Utilization')]];

	// the port list table: the rows of the page (with a comparison: then its rows, cmp.extraRows()); sorted column
	// marked
	function listTableHtml(cols, rows, cmp) {
		return '<table class="pm-table pm-list"><thead><tr>' + cols.map(([k, t]) =>
			`<th data-sort="${k}">${t}${S.sort && S.sort.key === k ? (S.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') +
			'</tr></thead><tbody>' +
			rows.map((r) => listRowHtml(r, cols, cmp)).join('') + (cmp ? cmp.extraRows(cols, listTdClass) : '') +
			'</tbody></table>';
	}

	// columns of the port list whose cells wrap (free text); the others stay on one line
	const LIST_WRAP = new Set(['alias', 'tagged_vlans', 'details', 'nbr_sysname', 'nbr_port_id']);
	const listTdClass = (c, extra) => {
		const cls = [LIST_WRAP.has(c) ? 'pm-wrap' : '', extra || ''].filter(Boolean).join(' ');
		return cls ? ` class="${cls}"` : '';
	};

	// a row of the port list: problem marked; with a comparison (cmp) also as it marks the row and its cells
	function listRowHtml(r, cols, cmp) {
		const cls = [r.problem ? 'pm-row-prob' : '', cmp ? cmp.rowClass(r) : ''].filter(Boolean).join(' ');
		return `<tr class="${cls}">` + cols.map(([c]) => (cmp && cmp.cell(r, c, listTdClass)) ||
			`<td${listTdClass(c)}>${listCell(r, c)}</td>`).join('') + '</tr>';
	}

	// cell (HTML) of column c of a port list row
	function listCell(r, c) {
		const n = r.nbr || {};
		if (c === 'host') return `<a href="${latestUrl(r.hostid)}">${esc(r.host)}</a>`;
		if (c === 'speed') return esc(fmtSpeed(r.speed));
		if (c === 'oper') return `<span class="pm-st pm-st-${portState(r)}">${esc(portState(r))}</span>`;
		if (c === 'pvid') return esc(r.pvid == null ? '' : r.pvid);
		if (c === 'tagged_vlans') return esc(vlanList(r.tagged_vlans));
		if (c === 'details') return detailBadges(r);
		if (c === 'in_bps' || c === 'out_bps') return r[c] == null ? '-' : fmtBps(+r[c]);
		if (c === 'util') return r.util == null ? '-' : utilBar(+r.util) + ' ' + fmtPct(+r.util);
		if (c === 'nbr_zabbix_host') return n.hostid ? `<a href="${latestUrl(n.hostid)}">${esc(n.host_name)}</a>` : '';
		if (c === 'nbr_sysname') return n.sysname ? hostName(n.sysname) : '';
		if (c.startsWith('nbr_')) return esc(n[c.slice(4)] || '');
		return esc(r[c]);
	}

	// column headers of the port list: sort by the column, then the other way round, then unsorted
	function bindListSort(wrap, refresh) {
		wrap.querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
			const k = th.dataset.sort;
			S.sort = S.sort && S.sort.key === k ? (S.sort.dir > 0 ? {key: k, dir: -1} : null) : {key: k, dir: 1};
			S.listPage.page = 0;
			refresh();
		}));
	}

	// ------------------------------------------------------------------ find: where a device is connected, the path
	// between two addresses, network devices not in Zabbix. The tab asks only when the user does; what it found is
	// kept (S.find) and drawn again when the tab is shown again. The auto refresh leaves the tab as it is.
	const th = (t) => `<th>${esc(t)}</th>`;
	// a line of text (escaped here) above or instead of a table of the tab; warn: shown as a warning
	const findMsg = (text, warn) => `<div class="pm-find-msg${warn ? ' pm-find-warn' : ''}">${esc(text)}</div>`;
	const errorDiv = (text) => `<div class="pm-error">${esc(text)}</div>`;
	// a table of the tab: the headers (text) and the rows (HTML, one <tr> each)
	const findTable = (head, rows) => '<div class="pm-table-wrap"><table class="pm-table pm-find-table"><thead><tr>' +
		head.map(th).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';

	// a request of the Find tab: draw(answer), or the error, in box; an older answer that arrives late is dropped
	async function findRequest(box, view, params, draw) {
		const seq = box.pmSeq = (box.pmSeq || 0) + 1;
		box.innerHTML = `<div class="pm-dim">${esc(tr('Loading...'))}</div>`;
		try {
			const d = await api(view, params);
			if (box.pmSeq === seq) draw(d);
		}
		catch (e) {
			if (box.pmSeq === seq) box.innerHTML = errorDiv(tr('Error:') + ' ' + e.message);
		}
	}

	// links "data-port" (hostid:ifindex) of the Find tab: the front panel of the switch with the port selected
	function bindPortLinks(box) {
		box.querySelectorAll('a[data-port]').forEach((a) => a.addEventListener('click', (e) => {
			e.preventDefault();
			const [hostid, ifindex] = a.dataset.port.split(':');
			S.selected = ifindex === '' ? null : {hostid, ifindex: +ifindex};
			jumpToHost(hostid);
		}));
	}
	const portLink = (hostid, ifindex, text) =>
		`<a href="#" data-port="${esc(hostid)}:${ifindex == null ? '' : esc(ifindex)}">${esc(text)}</a>`;

	function renderFind(body) {
		const root = el('div', {class: 'pm-find'});
		root.appendChild(findSection(S.find));
		root.appendChild(pathSection(S.find));
		root.appendChild(discoverSection(S.find));
		body.appendChild(root);
	}

	// ---- where is a device connected: the switch port of a MAC address / IP address / Zabbix host
	function findSection(f) {
		const sec = el('section', {class: 'pm-find-sec pm-find-endpoint'});
		sec.appendChild(el('h3', null, esc(tr('Where is a device connected?'))));
		const form = el('form', {class: 'pm-find-form'});
		const input = el('input', {type: 'search', class: 'pm-search', placeholder: tr('MAC address, IP address or host name'),
			'aria-label': tr('MAC address, IP address or host name')});
		input.value = f.q;
		form.appendChild(input);
		form.appendChild(el('button', {type: 'submit', class: 'pm-btn pm-btn-primary'}, esc(tr('Search'))));
		const out = el('div', {class: 'pm-find-out'}), hist = el('div', {class: 'pm-find-hist'});
		// the location history of a device found (Pro): asked by the button of its row
		const loc = PRO && PRO.find.locationHistory(f, hist);
		function draw(d) {
			f.res = d;
			out.innerHTML = findResultHtml(d);
			if (loc) out.querySelectorAll('button[data-mac]').forEach((b) => b.addEventListener('click', () => loc.load(b.dataset.mac, 7)));
			bindPortLinks(out);
		}
		form.addEventListener('submit', (e) => {
			e.preventDefault();
			f.q = input.value.trim();
			f.hist = null;
			hist.innerHTML = '';
			if (f.q === '') { f.res = null; out.innerHTML = ''; return; }
			findRequest(out, 'find', {q: f.q}, draw);
		});
		sec.appendChild(form);
		sec.appendChild(out);
		sec.appendChild(hist);
		if (f.res) draw(f.res);
		if (f.hist && loc) loc.draw(f.hist);
		return sec;
	}

	// results of EndpointFinder::find(): from the MAC address tables one row per address, at the port with the fewest
	// addresses; then the ports where a matching device is an LLDP / CDP neighbor
	function findResultHtml(d) {
		if (!d.results.length && !d.neighbors.length) {
			return findMsg(tr('Not found. Searched {tables} MAC address tables, {arp} ARP entries and {nbrs} LLDP / CDP neighbors.',
				{tables: d.tables, arp: d.arp, nbrs: d.nbrs}));
		}
		const sub = (text) => `<h4 class="pm-find-sub">${esc(text)}</h4>`;
		let html = '';
		if (d.results.length) {
			const head = ['MAC', tr('IP address'), tr('Zabbix host'), tr('Switch'), tr('Port'), tr('Description'), 'PVID',
				tr('Addresses on the port'), tr('Other ports'), ''];
			html += sub(tr('MAC address table')) +
				(d.truncated ? findMsg(tr('Only the first {n} are shown.', {n: d.results.length}), true) : '') +
				findTable(head, d.results.map(findRowHtml));
		}
		if (d.neighbors.length) {
			const head = [tr('Neighbor'), tr('Neighbor port'), tr('IP address'), tr('Zabbix host'), tr('Switch'), tr('Port'),
				tr('Description'), tr('Protocol')];
			html += sub(tr('LLDP / CDP neighbors')) +
				(d.nbr_truncated ? findMsg(tr('Only the first {n} are shown.', {n: d.neighbors.length}), true) : '') +
				findTable(head, d.neighbors.map(findNeighborRowHtml));
		}
		return html;
	}

	// a port where the device is an LLDP / CDP neighbor: its name (chassis ID below), its port (description below)
	function findNeighborRowHtml(n) {
		const name = n.name ? esc(n.name) + (n.chassis_id ? `<br><span class="pm-dim">${esc(n.chassis_id)}</span>` : '') : orDash(n.chassis_id);
		const port = !n.port_id ? orDash(n.port_desc) : esc(n.port_id) + (n.port_desc && n.port_desc !== n.port_id
			? `<br><span class="pm-dim">${esc(n.port_desc)}</span>` : '');
		return `<tr><td class="pm-wrap">${name}</td><td class="pm-wrap">${port}</td><td>${orDash(n.ip)}</td>` +
			`<td>${n.host ? `<a href="${latestUrl(n.host.hostid)}">${esc(n.host.name)}</a>` : DASH}</td>` +
			`<td>${portLink(n.hostid, n.ifindex, n.switch)}</td><td class="pm-wrap">${esc(n.port)}</td>` +
			`<td class="pm-wrap">${orDash(n.alias)}</td><td>${esc(String(n.proto).toUpperCase())}</td></tr>`;
	}

	function findRowHtml(r) {
		const others = r.others.map((o) => `${esc(o.switch)} ${esc(o.port)} <span class="pm-dim">(${esc(o.count)})</span>`)
			.concat(r.others_more ? [`<span class="pm-dim">+${esc(r.others_more)}</span>`] : []).join('<br>');
		// location history (Pro): in the free edition the button stays, disabled and marked "Pro"
		const hist = isPro()
			? `<button type="button" class="pm-btn" data-mac="${esc(r.mac)}">${esc(tr('Location history'))}</button>`
			: `<button type="button" class="pm-btn pm-btn-pro" disabled title="${esc(tr('This feature is available in LinkLens Pro.'))}">` +
				`${esc(tr('Location history'))}${PRO_BADGE}</button>`;
		return `<tr><td>${esc(r.mac)}</td><td>${orDash(r.ip)}</td>` +
			`<td>${r.host ? `<a href="${latestUrl(r.host.hostid)}">${esc(r.host.name)}</a>` : DASH}</td>` +
			`<td>${portLink(r.hostid, r.ifindex, r.switch)}</td>` +
			`<td class="pm-wrap">${esc(r.port)}${r.uplink ? `<br><span class="pm-dim">${esc(tr('Seen through a neighbor device'))}</span>` : ''}</td>` +
			`<td class="pm-wrap">${orDash(r.alias)}</td><td>${orDash(r.pvid)}</td><td>${esc(r.count)}</td>` +
			`<td class="pm-wrap">${others || DASH}</td><td>${hist}</td></tr>`;
	}

	// ---- path between two IPv4 addresses through the routers / L3 switches (PathTrace::trace())
	function pathSection(f) {
		const sec = el('section', {class: 'pm-find-sec pm-find-path'});
		sec.appendChild(el('h3', null, esc(tr('Path between two addresses'))));
		const form = el('form', {class: 'pm-find-form'});
		const field = (key, label) => {
			const i = el('input', {type: 'text', class: 'pm-input pm-find-ip', placeholder: label, 'aria-label': label,
				inputmode: 'decimal', autocomplete: 'off'});
			i.value = f[key];
			return i;
		};
		const src = field('src', tr('Source IPv4 address')), dst = field('dst', tr('Destination IPv4 address'));
		form.appendChild(src);
		form.appendChild(el('span', {class: 'pm-dim'}, '→'));
		form.appendChild(dst);
		form.appendChild(el('button', {type: 'submit', class: 'pm-btn pm-btn-primary'}, esc(tr('Trace'))));
		const out = el('div', {class: 'pm-find-out'});
		function draw(d) {
			f.path = d;
			out.innerHTML = pathHtml(d);
			bindPortLinks(out);
		}
		form.addEventListener('submit', (e) => {
			e.preventDefault();
			f.src = src.value.trim();
			f.dst = dst.value.trim();
			if (f.src === '' || f.dst === '') { f.path = null; out.innerHTML = ''; return; }
			findRequest(out, 'path', {src: f.src, dst: f.dst}, draw);
		});
		sec.appendChild(form);
		sec.appendChild(out);
		if (f.path) draw(f.path);
		return sec;
	}

	// why a path ends before the destination, and which device the source starts at: [text, warn] (path_messages() of the CLI)
	function pathMessages(d) {
		const out = [], last = d.hops.length ? d.hops[d.hops.length - 1].name : '';
		const text = {
			no_source: () => tr('No monitored device has an interface in the network of {ip}.', {ip: d.src}),
			no_route: () => tr('{host} has no route to {ip}.', {host: last, ip: d.dst}),
			no_table: () => tr('{host} has no routing table in Zabbix: the path cannot be followed past it.', {host: last}),
			unmonitored: () => tr('The next hop {ip} is not a monitored device.', {ip: d.next}),
			blackhole: () => tr('{host} discards the traffic to {ip} (reject / blackhole route).', {host: last, ip: d.dst}),
			loop: () => tr('The path loops.')
		}[d.status];
		if (text) out.push([text(), true]);
		if (d.gateways > 1) {
			out.push([tr('{n} devices have an interface in the network of the source: the path starts at the one with the lowest address.',
				{n: d.gateways}), false]);
		}
		return out;
	}

	function pathHtml(d) {
		// where the two addresses are connected (the MAC address tables), when known
		const at = (ip, r) => (r ? `<div class="pm-find-at">${esc(ip)}: ${portLink(r.hostid, r.ifindex, r.switch)} ${esc(r.port)}</div>` : '');
		const end = (port, ip) => (port && ip ? `${port} (${ip})` : port || ip || '');
		const html = pathMessages(d).map(([t, warn]) => findMsg(t, warn)).join('') + at(d.src, d.src_at) + at(d.dst, d.dst_at);
		if (!d.hops.length) return html;
		const head = ['#', tr('Host'), tr('In'), tr('Out'), tr('Next hop'), tr('Route'), tr('Protocol')];
		return html + findTable(head, d.hops.map((h, k) =>
			`<tr><td>${k + 1}</td><td>${portLink(h.hostid, h.out_ifindex == null ? h.in_ifindex : h.out_ifindex, h.name || h.hostid)}</td>` +
			`<td>${orDash(end(h.in_port, h.in_ip))}</td><td>${orDash(h.out_port)}</td><td>${orDash(h.next)}</td>` +
			`<td>${orDash(h.prefix)}${h.ecmp > 1 ? ` <span class="pm-dim">ECMP ×${esc(h.ecmp)}</span>` : ''}</td>` +
			`<td>${orDash(h.proto)}</td></tr>`));
	}

	// ---- network devices not in Zabbix (Discovery, both editions): the neighbors that are switches / routers, and
	// their registration as hosts by the users who may edit hosts
	function discoverSection(f) {
		const sec = el('section', {class: 'pm-find-sec pm-find-discover'});
		sec.appendChild(el('h3', null, esc(tr('Network devices not in Zabbix'))));
		const canRegister = !!S.cfg.can_edit_hosts && !S.cfg.demoData;
		const form = el('div', {class: 'pm-find-form'});
		const out = el('div', {class: 'pm-find-out'}), result = el('div', {class: 'pm-find-result'});
		const search = () => findRequest(out, 'discover', {}, draw);
		form.appendChild(el('button', {type: 'button', class: 'pm-btn pm-btn-primary', onclick: () => { result.innerHTML = ''; search(); }},
			esc(tr('Search'))));
		const add = el('button', {type: 'button', class: 'pm-btn', disabled: ''}, esc(tr('Add to Zabbix')));
		if (canRegister) form.appendChild(add);
		const checked = () => Array.from(out.querySelectorAll('input[data-ip]:checked')).map((c) => c.dataset.ip);
		function draw(d) {
			f.disc = d;
			out.innerHTML = discoverHtml(d, canRegister);
			add.disabled = true;
			out.querySelectorAll('input[data-ip]').forEach((c) => c.addEventListener('change', () => { add.disabled = !checked().length; }));
		}
		add.addEventListener('click', async () => {
			const ips = checked();
			if (!ips.length || !window.confirm(tr('Create {n} hosts in Zabbix?', {n: ips.length}))) return;
			add.disabled = true;
			result.innerHTML = `<div class="pm-dim">${esc(tr('Loading...'))}</div>`;
			try {
				result.innerHTML = registerResultHtml(await registerHosts(ips));
				search();
			}
			catch (e) {
				result.innerHTML = errorDiv(tr('Error:') + ' ' + e.message);
				add.disabled = false;
			}
		});
		sec.appendChild(form);
		sec.appendChild(result);
		sec.appendChild(out);
		if (f.disc) draw(f.disc);
		return sec;
	}

	function discoverHtml(d, canRegister) {
		if (!d.rows.length) return findMsg(tr('No such devices.'));
		const head = (canRegister ? [''] : []).concat([tr('Management IP'), tr('Name'), tr('Chassis ID'), tr('Capabilities'),
			tr('System description'), tr('Seen from')]);
		// Discovery::register(): disabled hosts, without the SNMP credentials of the switch
		return (d.truncated ? findMsg(tr('Only the first {n} are shown.', {n: d.rows.length}), true) : '') +
			(canRegister ? findMsg(tr('Added to Data collection > Hosts with the status "Disabled" (to monitor a host, set its SNMP credentials or other settings if needed and enable it).')) : '') +
			findTable(head, d.rows.map((r) => '<tr>' +
				(canRegister ? `<td><input type="checkbox" data-ip="${esc(r.ip)}" aria-label="${esc(r.name || r.ip)}"></td>` : '') +
				`<td>${esc(r.ip)}</td><td class="pm-wrap">${orDash(r.name)}</td><td>${orDash(r.chassis_id)}</td>` +
				`<td>${esc((r.caps || []).join(', '))}</td><td class="pm-wrap pm-dim">${esc(r.descr)}</td>` +
				`<td class="pm-wrap">${portLink(r.from_hostid, null, r.from)} ${esc(r.from_port)}` +
				`${r.seen > 1 ? ` <span class="pm-dim">+${r.seen - 1}</span>` : ''}</td></tr>`));
	}

	// POST of an action that changes something (fd: its inputs), with its CSRF token: its answer; an error answer is
	// thrown
	async function postForm(action, fd) {
		const token = (S.cfg.csrf_tokens || {})[action];
		if (S.cfg.csrf_field && token) fd.append(S.cfg.csrf_field, token);
		const r = await fetch(zbxUrl(action), {method: 'POST', body: fd, credentials: 'same-origin'});
		const text = await r.text();
		let j;
		try { j = JSON.parse(text); }
		catch (e) { throw new Error(tr('Cannot parse server response (HTTP {status})', {status: r.status})); }
		if (j.error) throw new Error((j.error.messages || [j.error.title || 'error']).join(' / '));
		return j;
	}

	// POST linklens.register (Discovery::register()): {created: [{hostid, name, ip, from}], errors: [text]}
	function registerHosts(ips) {
		const fd = new FormData();
		(S.cfg.groupids || []).forEach((g) => fd.append('groupids[]', g));
		(S.cfg.hostids || []).forEach((h) => fd.append('hostids[]', h));
		ips.forEach((ip) => fd.append('ips[]', ip));
		return postForm('linklens.register', fd);
	}

	function registerResultHtml(j) {
		const created = j.created || [];
		return `<div class="pm-find-msg">${esc(tr('Created {n} hosts.', {n: created.length}))} ` +
			// disabled hosts have no data: the host list, where they are set up and enabled
			created.map((c) => `<a href="${zbxUrl('host.list', {filter_host: c.name, filter_set: 1})}">${esc(c.name)}</a>` +
				` <span class="pm-dim">${esc(c.ip)}</span>`).join(', ') +
			'</div>' + (j.errors || []).map(errorDiv).join('');
	}

	// ------------------------------------------------------------------ dates
	const pad2 = (n) => String(n).padStart(2, '0');
	// "YYYY-MM-DD HH:MM:SS" in the time zone of the browser (demo page; the server sends the times of the Zabbix user)
	const fmtTime = (clock) => {
		const d = new Date(clock * 1000);
		return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
	};

	// ------------------------------------------------------------------ the Pro features (linklens_pro.js)
	// what LinkLensPro.page() uses of this page
	function proCore() {
		return {S, tr, esc, el, api, demo, render, reloadView, scopeParams, listParams, pagedArea, onSearch, storedSize,
			latestUrl, zbxUrl, natCmp, fmtSpeed, fmtNum1, fmtPoe, fmtTime, vlanList, statusText, portState, listCell,
			findRequest, findMsg, findTable, bindPortLinks, portLink, orDash, mapCtx};
	}

	// helpers / face: also used by the dashboard widget "LinkLens map" (module/LinkLensMapWidget): the same formats and
	// front panel as this page (face.card: see hostCard; face.showPort: see showPortDetail)
	return {init, helpers: {esc, fmtBps, fmtPct, fmtSpeed, zbxUrl, deviceLabel},
		face: {card: hostCard, legend, showPort: showPortDetail},
		_test: {rowsOfHost, request, fmtSpeed, S, demo, detailText, fmtNum1, load, pro: () => PRO}};
})();
