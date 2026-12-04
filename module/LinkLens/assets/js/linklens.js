// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - frontend (front panel / topology / port list)
 * Loaded as module asset; started from views/linklens.view.php via LinkLens.init(root, config).
 */
window.LinkLens = (function () {
	'use strict';

	const I18N = window.LinkLensI18n;
	const tr = (msgid, params) => I18N.tr(msgid, params);

	const STATUS = {1: 'up', 2: 'down', 3: 'testing', 4: 'unknown', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown'};
	// CSV columns: key + English header. Headers are translated at export time; on import, headers of
	// every bundled language are accepted (see csvHeaderMap).
	const CSV_COLUMNS = [
		['host', 'Host'], ['port', 'Port'], ['ifindex', 'ifIndex'], ['descr', 'ifDescr'], ['alias', 'Description (ifAlias)'],
		['speed', 'Speed'], ['admin', 'Admin'], ['oper', 'Oper'], ['pvid', 'PVID'], ['tagged_vlans', 'Tagged VLANs'],
		['mac', 'MAC'], ['nbr_sysname', 'Neighbor name'], ['nbr_port_id', 'Neighbor port ID'], ['nbr_port_desc', 'Neighbor port description'],
		['nbr_chassis_id', 'Neighbor chassis ID'], ['nbr_mgmt_ip', 'Neighbor management IP'], ['nbr_caps', 'Neighbor capabilities'],
		['nbr_zabbix_host', 'Neighbor Zabbix host'], ['in_bps', 'In bps'], ['out_bps', 'Out bps'], ['util', 'Utilization %']
	];
	// first column of a CSV of several Zabbix servers (CLI --servers): SERVER_COLUMN of cli/linklens_cli.py
	const SERVER_COLUMN = ['server', 'Zabbix server'];
	const DIFF_FIELDS = ['alias', 'speed', 'admin', 'oper', 'pvid', 'tagged_vlans', 'nbr_sysname', 'nbr_port_id',
		'nbr_port_desc', 'nbr_chassis_id', 'nbr_mgmt_ip'];
	const SVGNS = 'http://www.w3.org/2000/svg';
	// page sizes (no "show all": up to 1000 hosts are loaded); the pager is shown only when there are more items
	// than the smallest size. A stored size that is not listed (e.g. the former 0 = all) falls back to the default.
	const FACE_PAGE_SIZES = [10, 25, 50, 100];
	const LIST_PAGE_SIZES = [100, 250, 500, 1000];
	const CONN_PAGE_SIZES = [100, 250, 500, 1000];  // connection list of a device (front panel)
	const HIST_PAGE_SIZES = [100, 250, 500, 1000];  // cabling change history (ChangeHistory::PAGE_SIZES)
	const HIST_KINDS = {connected: 'Connected', disconnected: 'Disconnected', changed: 'Changed'};
	const UNUSED_PAGE_SIZES = [100, 250, 500, 1000];  // unused port inventory (UnusedPorts::PAGE_SIZES)
	const UNUSED_DAYS = [30, 60, 90, 180, 365];
	const UNUSED_KINDS = {down: 'Link not up', idle: 'Low traffic'};

	// fields compared with a CSV and shown for added / removed rows (LinkLensViews::COMPARE_FIELDS)
	const COMPARE_FIELDS = ['host', 'port', 'alias', 'speed', 'admin', 'oper', 'pvid', 'tagged_vlans', 'nbr_sysname',
		'nbr_port_id', 'nbr_port_desc', 'nbr_chassis_id', 'nbr_mgmt_ip'];

	const S = {
		cfg: null, root: null, tab: 'face', timer: null, refresh: 60,
		selected: null, listFilter: {q: '', connected: false, physical: true, down: false}, sort: null,
		baseline: null, baselineName: '', diff: null, loading: false, fetchSeq: 0,
		face: {q: '', page: 0, size: 25}, listPage: {page: 0, size: 250}, connPage: {}, connSize: 100,
		// cabling change history (Pro): period (YYYY-MM-DD, set when the tab is first shown), search, not acknowledged
		hist: {from: '', to: '', q: '', unack: false, page: 0, size: 100}, histData: null,
		// unused port inventory (Pro): days, kind (all / down / idle), search
		unused: {days: 90, kind: 'all', q: '', page: 0, size: 100}, unusedData: null,
		// data of the views, one request each (module/LinkLens/lib/LinkLensViews.php; the demo answers them locally)
		model: null, summary: null, faceData: null, listData: null, graph: null,
		seq: {face: 0, list: 0, compare: 0, graph: 0, hist: 0, unused: 0, view: 0}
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

	const fmtPct = (v) => (v == null || isNaN(v)) ? '-' : v.toFixed(v < 10 ? 2 : 1) + ' %';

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

	function portGroup(name) {
		const m = String(name).match(/^(.*?)(\d+)$/);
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

	// edition (lib/Edition.php): the free edition has no Zabbix map generation (the button is shown disabled), no JSON
	// export / import of layouts (linklens_map_edit.js), no CSV comparison and no change history (its tab shows the Pro
	// notice). Without "edition" (demo page) the Pro features are shown.
	const isPro = () => S.cfg.edition !== 'free';
	const PRO_BADGE = ' <span class="pm-pro-badge">Pro</span>';  // after the label of a Pro feature (free edition)

	const latestUrl = (hostid) => zbxUrl('latest.view', {hostids: [hostid], filter_set: 1});
	const graphUrl = (ids) => 'history.php?' + ids.map((i) => 'itemids[]=' + encodeURIComponent(i)).join('&') +
		'&action=showgraph';

	// ------------------------------------------------------------------ init / data
	function init(root, cfg) {
		S.root = root;
		S.cfg = cfg || {};
		I18N.load(S.cfg.i18n || {});
		I18N.alias(S.cfg.csv_headers || {});
		I18N.init(S.cfg.lang);
		S.tab = localStorage.getItem('linklens.tab') || 'face';
		S.refresh = parseInt(localStorage.getItem('linklens.refresh') || '60', 10);
		S.face.size = storedSize('linklens.face.size', FACE_PAGE_SIZES, S.face.size);
		S.listPage.size = storedSize('linklens.list.size', LIST_PAGE_SIZES, S.listPage.size);
		S.connSize = storedSize('linklens.conn.size', CONN_PAGE_SIZES, S.connSize);
		S.hist.size = storedSize('linklens.hist.size', HIST_PAGE_SIZES, S.hist.size);
		S.unused.size = storedSize('linklens.unused.size', UNUSED_PAGE_SIZES, S.unused.size);
		S.unused.days = storedSize('linklens.unused.days', UNUSED_DAYS, S.unused.days);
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

	// view: a view of linklens.data, or "history" / "unused" (actions linklens.history / linklens.unused, Pro)
	async function api(view, params) {
		if (S.cfg.demoData) return LOCAL[view](params || {});
		const r = await (view === 'history' || view === 'unused'
			? request('linklens.' + view, Object.assign(scopeParams(), params || {}))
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

	// comparison with a CSV: every row, compared fields only
	async function fetchCompare() {
		if (!S.baseline) { S.diff = null; return; }
		const seq = ++S.seq.compare;
		const d = await api('compare');
		if (seq !== S.seq.compare || !S.baseline) return;
		S.diff = computeDiff(d.rows);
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

	// cabling change history (Pro): one page of the changes in the period
	async function fetchHistory() {
		if (!isPro()) return;
		histDefaults();
		const h = S.hist, seq = ++S.seq.hist;
		const d = await api('history', Object.assign(histParams(), {page: h.page, size: h.size}));
		if (seq !== S.seq.hist) return;
		h.page = d.page;
		S.histData = d;
	}

	// unused port inventory (Pro): one page of the unused ports, the summary per host
	async function fetchUnused() {
		if (!isPro()) return;
		const u = S.unused, seq = ++S.seq.unused;
		const d = await api('unused', {days: u.days, kind: u.kind, q: u.q, page: u.page, size: u.size});
		if (seq !== S.seq.unused) return;
		u.page = d.page;
		S.unusedData = d;
	}

	// data of the current tab
	function fetchView() {
		if (S.tab === 'face') return fetchFace();
		if (S.tab === 'list') return Promise.all([fetchList(), fetchCompare()]);
		if (S.tab === 'history') return fetchHistory();
		if (S.tab === 'unused') return fetchUnused();
		return fetchGraph();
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
		const tabs = el('div', {class: 'pm-seg pm-tabs'});
		// the change history is Pro: in the free edition its tab carries the Pro badge and shows the Pro notice
		[['face', tr('Front panel')], ['list', tr('Port list')], ['topology', tr('Map')],
			['history', esc(tr('Change history')) + (isPro() ? '' : PRO_BADGE)],
			['unused', esc(tr('Unused ports')) + (isPro() ? '' : PRO_BADGE)]].forEach(([k, t]) => {
			tabs.appendChild(el('button', {type: 'button', 'data-tab': k, class: S.tab === k ? 'active' : '',
				onclick: () => { S.tab = k; localStorage.setItem('linklens.tab', k); updateTabs(); render(); reloadView(); }}, t));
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
		if (S.cfg.can_edit_maps && !S.cfg.demoData || S.cfg.demoGenerate) {
			if (isPro()) {
				tb.appendChild(el('button', {type: 'button', class: 'pm-btn pm-btn-primary', onclick: openGenerate},
					tr('Generate Zabbix maps')));
			}
			else {  // free edition: the button stays, disabled and marked "Pro"
				tb.appendChild(el('button', {type: 'button', class: 'pm-btn pm-btn-primary pm-btn-pro', disabled: '',
					title: tr('This feature is available in LinkLens Pro.')}, esc(tr('Generate Zabbix maps')) + PRO_BADGE));
			}
		}
		S.root.appendChild(tb);
		S.root.appendChild(el('div', {class: 'pm-summary'}));
		S.root.appendChild(el('div', {class: 'pm-notice', role: 'status'}));  // host limit exceeded
		S.root.appendChild(el('div', {class: 'pm-body'}));
		S.tooltip = el('div', {class: 'pm-tooltip'});
		document.body.appendChild(S.tooltip);
	}

	function updateTabs() {
		S.root.querySelectorAll('.pm-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
	}

	function render() {
		renderSummary();
		const body = S.root.querySelector('.pm-body');
		if (S.tab === 'topology' && S.graph && window.LinkLensMap && window.LinkLensMap.isActive()) {
			window.LinkLensMap.setData(S.graph);   // keep editor state (selection, unsaved edits) on refresh
			return;
		}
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
		if ((S.tab === 'history' || S.tab === 'unused') && !isPro()) {
			body.appendChild(proNotice());
			return;
		}
		if (!{face: S.faceData, list: S.listData, topology: S.graph, history: S.histData, unused: S.unusedData}[S.tab]) {
			body.appendChild(el('div', {class: 'pm-empty'}, esc(tr('Loading...'))));
			return;
		}
		if (S.tab === 'face') renderFace(body);
		else if (S.tab === 'topology') renderTopology(body);
		else if (S.tab === 'history') renderHistory(body);
		else if (S.tab === 'unused') renderUnused(body);
		else renderList(body);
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

	// ------------------------------------------------------------------ controls and tables
	// a search box: apply(text) 300 ms after the last key
	function onSearch(input, apply) {
		let t = null;
		input.addEventListener('input', () => {
			clearTimeout(t);
			t = setTimeout(() => apply(input.value), 300);
		});
	}

	// <option>s of [[value, label], ...], the one of `selected` selected
	const optionsHtml = (options, selected) => options.map(([v, label]) =>
		`<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');

	// a table: the headers (text) and the rows (HTML of each <tr>)
	const tableHtml = (cls, head, rows) => `<table class="${cls}"><thead><tr>` + head.map((x) => `<th>${esc(x)}</th>`).join('') +
		'</tr></thead><tbody>' + rows.join('') + '</tbody></table>';

	// ------------------------------------------------------------------ tooltip
	function showTip(evt, html) {
		S.tooltip.innerHTML = html;
		S.tooltip.style.display = 'block';
		const r = S.tooltip.getBoundingClientRect();
		let x = evt.clientX + 14, y = evt.clientY + 14;
		if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - 14;
		if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - 14;
		S.tooltip.style.left = (x + window.scrollX) + 'px';
		S.tooltip.style.top = (y + window.scrollY) + 'px';
	}

	const hideTip = () => { S.tooltip.style.display = 'none'; };

	function nbrText(n) {
		return esc(n.sysname || n.chassis_id) + (n.port_id || n.port_desc
			? ' <span class="pm-dim">(' + esc(n.port_subtype === 3 && n.port_desc ? n.port_desc : n.port_id) + ')</span>'
			: '');
	}

	// tagged VLANs from the template: "10,20,30-40"; "" = none, null = not provided by the device
	function vlanList(s) {
		return s ? String(s).replace(/,/g, ', ') : '';
	}

	function portTipHtml(h, p) {
		const st = portState(p);
		let s = `<div class="pm-tip-title">${esc(h.name)} : ${esc(p.name)}</div><table>`;
		const row = (k, v) => { s += `<tr><th>${k}</th><td>${v}</td></tr>`; };
		if (p.alias) row(tr('Description'), esc(p.alias));
		row(tr('Status'), `<span class="pm-st pm-st-${st}">${st}</span>` + (p.problem ? (' <b class="pm-c-prob">' + tr('Problem') + '</b>') : ''));
		row(tr('Speed'), esc(fmtSpeed(p.speed)) || '-');
		if (p.pvid != null) row('PVID', esc(p.pvid));
		if (p.tagged_vlans) row(tr('Tagged VLANs'), esc(vlanList(p.tagged_vlans)));
		if (p.in_bps != null) row(tr('In / Out'), fmtBps(p.in_bps) + ' / ' + fmtBps(p.out_bps));
		if (p.util_in != null) row(tr('Utilization (in/out)'), fmtPct(p.util_in) + ' / ' + fmtPct(p.util_out));
		p.nbrs.forEach((n, i) => {
			row(i ? '' : tr('Neighbor'), nbrText(n) + (n.mgmt_ip ? '<br><span class="pm-dim">' + esc(n.mgmt_ip) + '</span>' : ''));
		});
		if (!p.nbrs.length && p.fdb) row(tr('MAC address table'), fdbText(p.fdb));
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
			if (S.selected) {
				const c = cards.querySelector(`.pm-card[data-hostid="${S.selected.hostid}"]`);
				if (c) selectPort(c, S.selected.hostid, S.selected.ifindex, false);
			}
			if (fromPager) hideTip();
		}

		onSearch(search, (q) => { f.q = q; f.page = 0; reloadView(() => draw()); });
		draw();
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
		return lg;
	}

	// opts: the dashboard widget "LinkLens map" (kind "Front panel"): its tooltip and port click {showTip, hideTip,
	// onPort(card, h, p)}, and no connection list (the widget shows the port detail in .pm-detail: showPortDetail)
	function hostCard(h, maxW, opts) {
		const card = el('div', {class: 'pm-card', 'data-hostid': h.hostid});
		const ports = h.ports.filter((p) => p.show).sort((a, b) => natCmp(a.name, b.name));
		const up = ports.filter((p) => p.oper === 1).length;
		const conn = ports.filter((p) => p.nbrs.length).length;
		const age = h.lastclock ? Math.round(Date.now() / 1000 - h.lastclock) : null;
		const head = el('div', {class: 'pm-card-head'});
		head.innerHTML =
			`<a class="pm-host" href="${latestUrl(h.hostid)}">${esc(h.name)}</a>` +
			`<span class="pm-dim">${esc(h.ip || '')}</span>` +
			(h.local && h.local.chassis_id ? `<span class="pm-dim">Chassis ${esc(h.local.chassis_id)}</span>` : '') +
			`<span class="pm-badge">${up}/${ports.length} up</span><span class="pm-badge pm-badge-nbr">${esc(tr('LLDP neighbors: {n}', {n: conn}))}</span>` +
			(h.maintenance ? ('<span class="pm-badge pm-badge-mnt">' + tr('In maintenance') + '</span>') : '') +
			(h.lldp_unmapped ? `<span class="pm-badge pm-badge-warn" title="${esc(tr('lldpRemLocalPortNum cannot be mapped to ifIndex. Check macro {macro}.', {macro: '{$LINKLENS.LLDP.LOCALPORT.MODE}'}))}">` +
				`${esc(tr('LLDP unmapped: {n}', {n: h.lldp_unmapped}))}</span>` : '') +
			(age != null && age > 3600 * 2 ? `<span class="pm-badge pm-badge-warn">${esc(tr('Data updated {n} min ago', {n: Math.round(age / 60)}))}</span>` : '');
		card.appendChild(head);
		if (h.error) {
			card.appendChild(el('div', {class: 'pm-empty'}, tr('No data (waiting for SNMP walk / LLDP collection)')));
			return card;
		}
		card.appendChild(frontPanel(h, ports, maxW, opts));
		card.appendChild(el('div', {class: 'pm-detail'}));
		if (!opts) card.appendChild(connectionTable(h, ports));
		return card;
	}

	// front panel geometry (px): port width / height, gaps between columns / rows / groups, padding, label line
	const PANEL = {PW: 30, PH: 24, CG: 6, RG: 22, GG: 22, PAD: 14, LBL: 13};

	function frontPanel(h, ports, maxW, opts) {
		const tip = opts ? opts.showTip : showTip, untip = opts ? opts.hideTip : hideTip;
		const pick = opts
			? (gEl, p) => opts.onPort(gEl.closest('.pm-card'), h, p)
			: (gEl, p) => selectPort(gEl.closest('.pm-card'), h.hostid, p.ifindex, true);
		const {PW, PH, CG, RG, PAD, LBL} = PANEL;
		const {groups, bandH, width, height} = panelBands(ports, maxW);
		const s = svg('svg', {class: 'pm-panel', width, height, viewBox: `0 0 ${width} ${height}`});
		s.appendChild(svg('rect', {x: 1, y: 1, width: width - 2, height: height - 2, rx: 6, class: 'pm-chassis'}));
		groups.forEach((g) => {
			const y0 = PAD / 2 + g.band * bandH + LBL;
			if (groups.length > 1) {
				s.appendChild(svg('text', {x: g.x, y: y0 - LBL + 2, class: 'pm-grp-label'}, g.key.replace(/[/.:-]$/, '')));
			}
			g.ports.forEach((p, k) => {
				const row = k % 2;
				const gEl = portSvg(p, g.x + Math.floor(k / 2) * (PW + CG), y0 + 6 + row * (PH + RG - 14), row);
				gEl.addEventListener('mousemove', (e) => tip(e, portTipHtml(h, p)));
				gEl.addEventListener('mouseleave', untip);
				gEl.addEventListener('click', () => pick(gEl, p));
				gEl.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') pick(gEl, p);
				});
				s.appendChild(gEl);
			});
		});
		const wrap = el('div', {class: 'pm-panel-wrap'});
		wrap.appendChild(s);
		return wrap;
	}

	// ports in groups of the same name prefix, two rows each, groups side by side in bands (wrapped when wider than
	// maxW): {groups: [{key, ports, x, band}], bandH, width, height}
	function panelBands(ports, maxW) {
		const {PW, PH, CG, RG, GG, PAD, LBL} = PANEL;
		const groups = [];
		ports.forEach((p) => {
			const g = portGroup(p.name);
			if (!groups.length || groups[groups.length - 1].key !== g) groups.push({key: g, ports: []});
			groups[groups.length - 1].ports.push(p);
		});
		const bandH = LBL + PH * 2 + RG - 14 + LBL + 10;
		let x = PAD, band = 0, width = 0;
		groups.forEach((g) => {
			const cols = Math.ceil(g.ports.length / 2);
			const gw = cols * (PW + CG) - CG;
			if (x > PAD && x + gw + PAD > maxW) { band++; x = PAD; }
			g.x = x; g.band = band;
			x += gw + GG;
			width = Math.max(width, x - GG + PAD);
		});
		return {groups, bandH, width, height: (band + 1) * bandH + PAD};
	}

	// a port at (px, py) in the top (row 0) or bottom row (1): RJ45-like body colored by utilization, LED, neighbor dot
	function portSvg(p, px, py, row) {
		const {PW, PH} = PANEL;
		const st = portState(p);
		const gEl = svg('g', {class: `pm-port pm-p-${st}` + (p.problem ? ' pm-prob' : '') +
			(p.nbrs.length ? ' pm-has-nbr' : ''), 'data-ifindex': p.ifindex, tabindex: 0});
		const body = svg('rect', {x: px, y: py, width: PW, height: PH, rx: 3, class: 'pm-port-body'});
		if (st === 'up') body.style.fill = utilColor(portUtil(p) || 0);
		gEl.appendChild(body);
		gEl.appendChild(svg('rect', {x: px + PW / 2 - 6, y: row ? py + PH - 6 : py + 1, width: 12, height: 5,
			class: 'pm-notch'}));
		gEl.appendChild(svg('circle', {cx: px + 5, cy: row ? py + 5 : py + PH - 5, r: 2.4, class: 'pm-led'}));
		if (p.nbrs.length) {
			gEl.appendChild(svg('circle', {cx: px + PW - 5, cy: row ? py + 5 : py + PH - 5, r: 3,
				class: 'pm-nbr-dot'}));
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
		const g = card.querySelector(`.pm-port[data-ifindex="${ifindex}"]`);
		if (g) g.classList.add('pm-sel');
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

	// the MAC addresses learned on a port (template 7.0-9: port.fdb {n, macs}, addresses on ports with at most 8)
	function fdbText(f) {
		const macs = (f.macs || []).map((m) => m.match(/../g).join(':'));
		return macs.length ? esc(macs.join(', ')) : esc(tr('{n} devices', {n: f.n}));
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
			`<th>${tr('Tagged VLANs')}</th><td>${esc(vlanList(p.tagged_vlans)) || '-'}</td></tr></table>`;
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
		const c = S.root.querySelector(`.pm-card[data-hostid="${hostid}"]`);
		if (c) {
			c.scrollIntoView({behavior: 'smooth', block: 'start'});
			c.classList.add('pm-flash');
			setTimeout(() => c.classList.remove('pm-flash'), 1500);
		}
	}

	const DASH = '<span class="pm-dim">-</span>';
	// a cell: html (default: v escaped), a dash when v is empty
	const orDash = (v, html) => (v == null || v === '' ? DASH : (html || esc(v)));

	// cells of the connection table that wrap (by column): description, tagged VLANs, neighbor, neighbor port
	const CONN_WRAP = {1: 'pm-wrap', 5: 'pm-wrap pm-vlans', 6: 'pm-wrap', 7: 'pm-wrap'};

	// rows of a port in the connection table: one per neighbor (at least one), the port's own cells on the first only
	function connectionRowsHtml(p) {
		const u = portUtil(p);
		const port = [esc(p.name), orDash(p.alias), orDash(fmtSpeed(p.speed)),
			`<span class="pm-st pm-st-${portState(p)}">${portState(p)}</span>`, orDash(p.pvid),
			orDash(p.tagged_vlans, esc(vlanList(p.tagged_vlans)))];
		const metric = [orDash(p.in_bps, fmtBps(p.in_bps)), orDash(p.out_bps, fmtBps(p.out_bps)), orDash(u, utilBar(u) + ' ' + fmtPct(u))];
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
		return [orDash(n.sysname || n.chassis_id), orDash(n.port_id, esc(n.port_id) + (n.port_desc && n.port_desc !== n.port_id
			? ' <span class="pm-dim">' + esc(n.port_desc) + '</span>' : '')), orDash(n.mgmt_ip), zbx];
	}

	function connectionTable(h, ports) {
		// every displayed port is listed; ports without an LLDP neighbor get one row with empty neighbor cells.
		// Same columns as the port list (without Host: one table per device). Paged like the other lists.
		const det = el('details', {class: 'pm-conn'});
		if (localStorage.getItem('linklens.conn.open') !== '0') det.open = true;
		det.addEventListener('toggle', () => localStorage.setItem('linklens.conn.open', det.open ? '1' : '0'));
		det.appendChild(el('summary', null, tr('Connections ({n})', {n: ports.length})));
		if (!ports.length) return det;
		const st = S.connPage[h.hostid] = S.connPage[h.hostid] || {page: 0};
		st.size = S.connSize;
		const top = el('div', {class: 'pm-pager-row'}), wrap = el('div', {class: 'pm-conn-wrap'});
		const bottom = el('div', {class: 'pm-pager-row pm-pager-bottom'});
		det.appendChild(top);
		det.appendChild(wrap);
		det.appendChild(bottom);
		const head = [tr('Port'), tr('Description'), tr('Speed'), tr('Status'), 'PVID', tr('Tagged VLANs'), tr('Neighbor'),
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
			helpers: {esc, fmtBps, fmtPct, fmtSpeed, showTip, hideTip, jumpToHost, zbxUrl}
		};
	}

	// free edition: what a Pro feature would show ("Load CSV to compare")
	function proNotice() {
		const box = el('div', {class: 'pm-pro'});
		box.appendChild(el('div', {class: 'pm-pro-title'}, esc(tr('This feature is available in LinkLens Pro.'))));
		box.appendChild(el('div', null, esc(tr('Zabbix map generation, JSON export and import of map layouts, comparison with a previous CSV, the cabling change history and the unused port inventory are available in LinkLens Pro.'))));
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
				out_bps: p.out_bps, util: portUtil(p), problem: !!p.problem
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

	// CSV cells of a row (LinkLensViews::csvRow)
	function csvRow(r) {
		const n = r.nbr || {};
		return {
			host: r.host, port: r.port, ifindex: String(r.ifindex), descr: r.descr, alias: r.alias, speed: fmtSpeed(r.speed),
			admin: statusText(r.admin), oper: statusText(r.oper), pvid: r.pvid == null ? '' : String(r.pvid),
			tagged_vlans: vlanList(r.tagged_vlans), mac: r.mac, nbr_sysname: n.sysname || '', nbr_port_id: n.port_id || '',
			nbr_port_desc: n.port_desc || '', nbr_chassis_id: n.chassis_id || '', nbr_mgmt_ip: n.mgmt_ip || '',
			nbr_caps: (n.caps || []).join(' '), nbr_zabbix_host: n.host_name || '',
			in_bps: r.in_bps == null ? '' : String(Math.round(r.in_bps)),
			out_bps: r.out_bps == null ? '' : String(Math.round(r.out_bps)), util: r.util == null ? '' : r.util.toFixed(2)
		};
	}

	function searchText(r) {
		const n = r.nbr || {};
		return [r.host, r.port, r.descr, r.alias, n.sysname, n.port_id, n.port_desc, n.mgmt_ip, n.chassis_id, r.mac,
			r.pvid == null ? '' : String(r.pvid), vlanList(r.tagged_vlans)].join('\n').toLowerCase();
	}

	function sortValue(r, key) {
		const n = r.nbr || {};
		return {oper: statusText(r.oper), tagged_vlans: vlanList(r.tagged_vlans), nbr_sysname: n.sysname,
			nbr_port_id: n.port_id, nbr_mgmt_ip: n.mgmt_ip, nbr_zabbix_host: n.host_name}[key] ?? r[key] ?? '';
	}

	// numbers numerically, everything else in natural order (empty first): LinkLensViews::compareValues
	function cmpValues(a, b) {
		const num = (v) => v !== '' && v != null && !isNaN(v);
		return num(a) && num(b) ? (+a) - (+b) : natCmp(a == null ? '' : a, b == null ? '' : b);
	}

	// ------------------------------------------------------------------ demo: the server views answered locally
	// (the standalone demo page has no Zabbix: the whole mock model is in the page; same results as LinkLensViews.php)
	const LOCAL = {
		inScope: (hostid) => S.model.hosts.some((h) => String(h.hostid) === String(hostid)),

		// one page of rows as Paging::of() (PHP): {rows, page, size} with the size one of sizes (else def)
		pageOf(rows, p, sizes, def) {
			const size = sizes.includes(+p.size) ? +p.size : def;
			const page = Math.max(0, Math.min(+p.page || 0, Math.max(0, Math.ceil(rows.length / size) - 1)));
			return {rows: rows.slice(page * size, (page + 1) * size), page, size};
		},

		// a CSV as the server writes it: the translated headers of columns, then the cells(row) of each row
		csvText(columns, rows, cells) {
			const lines = [columns.map((c) => csvEscape(tr(c[1]))).join(',')];
			rows.forEach((r) => { const c = cells(r); lines.push(columns.map(([k]) => csvEscape(c[k])).join(',')); });
			return lines.join('\r\n') + '\r\n';
		},

		summary() {
			const s = {devices: S.model.hosts.length, ports: 0, up: 0, down: 0, nbr_ports: 0, no_data: 0, problems: 0};
			S.model.hosts.forEach((h) => {
				if (h.error) { s.no_data++; return; }
				h.ports.forEach((p) => {
					if (!p.show) return;
					s.ports++;
					const st = portState(p);
					if (st === 'up') s.up++;
					else if (st === 'down') s.down++;
					if (p.nbrs.length) s.nbr_ports++;
					if (p.problem) s.problems++;
				});
			});
			return s;
		},

		face({q = '', page = 0, size = 25, focus}) {
			size = FACE_PAGE_SIZES.includes(+size) ? +size : 25;
			const all = S.model.hosts, ql = q.trim().toLowerCase();
			let hosts = ql ? all.filter((h) => [h.name, h.host, h.ip].some((v) => String(v || '').toLowerCase().includes(ql))) : all;
			if (focus && all.some((h) => String(h.hostid) === String(focus))) {
				if (!hosts.some((h) => String(h.hostid) === String(focus))) { q = ''; hosts = all; }
				page = Math.floor(hosts.findIndex((h) => String(h.hostid) === String(focus)) / size);
			}
			const shown = LOCAL.pageOf(hosts, {page, size}, FACE_PAGE_SIZES, 25);
			const fill = (h) => Object.assign({}, h, {ports: h.ports.map(({in_err, out_err, ...p}) => Object.assign(p, {
				nbrs: p.nbrs.map((n) => Object.assign({}, n, {in_scope: !!(n.hostid && LOCAL.inScope(n.hostid))}))}))});
			return {hosts: shown.rows.map(fill), total: hosts.length, page: shown.page, size: shown.size, q};
		},

		port({hostid, ifindex}) {
			const h = S.model.hosts.find((x) => String(x.hostid) === String(hostid));
			const p = h && h.ports.find((x) => String(x.ifindex) === String(ifindex));
			return {port: p ? {in_err: p.in_err == null ? null : p.in_err, out_err: p.out_err == null ? null : p.out_err} : null};
		},

		matching(f) {
			const q = (f.q || '').trim().toLowerCase();
			return S.model.hosts.flatMap((h) => (h.error ? [] : rowsOfHost(h, f.physical, LOCAL.inScope)))
				.filter((r) => !(f.connected && !r.nbr) && !(f.down && r.oper === 1) && (!q || searchText(r).includes(q)));
		},

		sorted(rows, sort, dir) {
			if (!sort) return rows;
			return rows.map((r, i) => [sortValue(r, sort), i, r])
				.sort((a, b) => (cmpValues(a[0], b[0]) * (+dir || 1)) || (a[1] - b[1])).map((x) => x[2]);
		},

		filterOf: (p) => ({q: p.q || '', physical: +p.physical === 1, connected: +p.connected === 1, down: +p.down === 1}),

		list(p) {
			const rows = LOCAL.sorted(LOCAL.matching(LOCAL.filterOf(p)), p.sort, p.dir);
			const shown = LOCAL.pageOf(rows, p, LIST_PAGE_SIZES, 250);
			return {rows: shown.rows, total: rows.length, page: shown.page, size: shown.size};
		},

		compare() {
			return {rows: LOCAL.matching({q: '', physical: true}).map((r) => {
				const c = csvRow(r), o = {key: r.key};
				COMPARE_FIELDS.forEach((k) => { o[k] = c[k]; });
				return o;
			})};
		},

		csv(p) {
			const all = +p.all === 1;
			const rows = all ? LOCAL.matching({q: '', physical: true}) : LOCAL.sorted(LOCAL.matching(LOCAL.filterOf(p)), p.sort, p.dir);
			return LOCAL.csvText(CSV_COLUMNS, rows, csvRow);
		},

		graph({bind = []}) {
			const hosts = S.model.hosts, bound = {};
			bind.forEach((b) => {
				const [hostid, ifindex] = String(b).split(':');
				const h = hosts.find((x) => String(x.hostid) === hostid);
				const p = h && h.ports.find((x) => String(x.ifindex) === ifindex);
				if (p) {
					bound[b] = {name: p.name, in_bps: p.in_bps, out_bps: p.out_bps, util: portUtil(p), speed: p.speed,
						oper: p.oper, problem: !!p.problem};
				}
			});
			const [problems, problemList] = LOCAL.problems();
			return {nodes: S.model.nodes, links: S.model.links, bound, truncated: !!S.model.truncated,
				limit: S.model.limit || 1000, hosts: hosts.map((h) => ({hostid: h.hostid, host: h.host, name: h.name, ip: h.ip,
					problem: h.ports.some((p) => p.problem), error: h.error, vlans: h.vlans == null ? null : h.vlans,
					vlan_names: (h.local && h.local.vlans) || {}})), problems, problem_list: problemList,
				// hosts in maintenance: the last host of the demo
				maintenance: hosts.length ? [hosts[hosts.length - 1].hostid] : [],
				mac: true,  // the demo data has the devices from the MAC address tables (shown with the setting)
				l3: S.model.l3 || {nodes: [], links: []}};
		},

		// Zabbix problems per host and severity and the most severe ones by name (LinkLensViews::graph()): the demo has
		// the template's triggers only, "Link down" (Average) and "High bandwidth usage" (Warning), and a problem of
		// its own on the router
		problems() {
			const out = {}, list = {}, t0 = Math.floor(Date.now() / 1000);
			const add = (hostid, sev, name) => {
				(out[hostid] = out[hostid] || [0, 0, 0, 0, 0, 0])[sev]++;
				(list[hostid] = list[hostid] || []).push([name, sev, false, false, t0]);
			};
			S.model.hosts.forEach((h) => h.ports.forEach((p) => {
				if (p.problem) add(h.hostid, 3, `Port ${p.name}: Link down`);
				if (portUtil(p) > 80) add(h.hostid, 2, `Port ${p.name}: High bandwidth usage`);
			}));
			S.model.nodes.filter((n) => n.kind === 'host' && !n.in_scope).slice(0, 1).forEach((n) => add(n.hostid, 4, 'BGP peer down'));
			Object.keys(list).forEach((k) => { list[k] = list[k].sort((a, b) => b[1] - a[1]).slice(0, 5); });
			return [out, list];
		},

		// cabling change history of the demo data (model.history: rows as ChangeHistory::changes() returns them)
		history(p) {
			const rows = LOCAL.histRows(p), shown = LOCAL.pageOf(rows, p, HIST_PAGE_SIZES, 100);
			const withTimes = (r) => Object.assign({}, r, {time: fmtTime(r.clock),
				acks: r.acks.map((a) => Object.assign({}, a, {time: fmtTime(a.clock)}))});
			return {rows: shown.rows.map(withTimes), total: rows.length, unacknowledged: rows.filter((r) => !r.acknowledged).length,
				page: shown.page, size: shown.size, truncated: false, limit: 5000};
		},

		histRows(p) {
			const q = String(p.q || '').trim().toLowerCase();
			const text = (r) => [r.host, r.port, r.before || '', r.after].concat(r.acks.map((a) => a.user + ' ' + a.message)).join(' ');
			return (S.model.history || []).filter((r) => r.clock >= +p.time_from && r.clock <= +p.time_till)
				.filter((r) => !(+p.unack === 1 && r.acknowledged))
				.filter((r) => !q || text(r).toLowerCase().includes(q))
				.sort((a, b) => b.clock - a.clock);
		},

		history_csv: (p) => LOCAL.csvText(HIST_COLUMNS, LOCAL.histRows(p), histCsvRow),

		// unused port inventory of the demo data: the days since last use derived from the port (not recorded for a few)
		unusedAll(p) {
			const days = +p.days || 90, now = S.model.generated, rows = [], hosts = [];
			S.model.hosts.forEach((h) => {
				const sum = {hostid: h.hostid, host: h.name, ports: 0, unused: 0, down: 0, idle: 0};
				h.ports.filter((x) => x.show).sort((a, b) => natCmp(a.name, b.name)).forEach((x) => {
					sum.ports++;
					const row = LOCAL.unusedRow(h, x, now, days);
					if (!row) return;
					sum.unused++;
					sum[row.kind]++;
					rows.push(row);
				});
				hosts.push(sum);
			});
			return {rows, hosts, no_items: 0, days};
		},

		// a made-up last use: down ports some days ago, up ports below 10 kbps idle as long; none for every 7th port
		unusedRow(h, x, now, days) {
			const st = portState(x), n = (x.ifindex * 37) % 400 + 5;
			const ago = x.ifindex % 7 !== 0 ? now - n * 86400 : null;
			let kind = null, up = now, used = now;
			if (st !== 'up') { kind = 'down'; up = ago; used = ago; }
			else if ((x.in_bps || 0) < 10000) { kind = 'idle'; used = ago; }
			const since = kind === 'down' ? up : used;
			if (!kind || (since != null && now - since < days * 86400)) return null;
			return {hostid: h.hostid, host: h.name, port: x.name, ifindex: x.ifindex, alias: x.alias || '',
				state: st, kind, last_up: up, last_used: used, days: since == null ? null : Math.floor((now - since) / 86400)};
		},

		unusedRows(p) {
			const q = String(p.q || '').trim().toLowerCase(), kind = p.kind || 'all';
			return LOCAL.unusedAll(p).rows.filter((r) => (kind === 'all' || r.kind === kind)
				&& (!q || (r.host + ' ' + r.port + ' ' + r.alias).toLowerCase().includes(q)));
		},

		unused(p) {
			const all = LOCAL.unusedAll(p), rows = LOCAL.unusedRows(p), shown = LOCAL.pageOf(rows, p, UNUSED_PAGE_SIZES, 100);
			const day = (c) => c == null ? null : fmtDay(c);
			return {rows: shown.rows.map((r) => Object.assign({}, r, {last_up_day: day(r.last_up), last_used_day: day(r.last_used)})),
				total: rows.length, page: shown.page, size: shown.size, hosts: all.hosts, no_items: 0, days: all.days};
		},

		unused_csv: (p) => LOCAL.csvText(UNUSED_COLUMNS, LOCAL.unusedRows(p), unusedCsvRow),

		ports({hostid}) {
			const h = S.model.hosts.find((x) => String(x.hostid) === String(hostid));
			return {ports: (h ? h.ports : []).map((p) => ({ifindex: p.ifindex, name: p.name, show: p.show ? 1 : 0}))
				.sort((a, b) => natCmp(a.name, b.name))};
		}
	};

	// ------------------------------------------------------------------ comparison with a CSV
	function rowKeyed(rows) {
		const out = new Map(), seq = {};
		rows.forEach((r) => {
			const hp = r.host + '|' + r.port;
			seq[hp] = (seq[hp] || 0) + 1;
			out.set(hp + '|' + seq[hp], r);
		});
		return out;
	}

	// cur: every current row with its key and the compared fields (view "compare")
	function computeDiff(cur) {
		const now = new Map(cur.map((r) => [r.key, r])), old = rowKeyed(S.baseline);
		const res = {changed: new Map(), before: new Map(), added: new Set(), removed: [], list: []};
		now.forEach((r, k) => {
			if (!old.has(k)) {
				res.added.add(k);
				res.list.push([tr('Added'), k, '', '', summ(r)]);
				return;
			}
			const o = old.get(k), ch = {};
			DIFF_FIELDS.forEach((f) => {
				if (!(f in o)) return;  // column not in the comparison CSV (written before it was added)
				if (String(o[f] == null ? '' : o[f]) !== String(r[f] == null ? '' : r[f])) {
					ch[f] = o[f];
					res.list.push([tr('Changed'), k, tr(CSV_COLUMNS.find((c) => c[0] === f)[1]), o[f], r[f]]);
				}
			});
			if (Object.keys(ch).length) {
				res.changed.set(k, ch);
				res.before.set(k, o);
			}
		});
		old.forEach((r, k) => {
			if (!now.has(k)) {
				res.removed.push(r);
				res.list.push([tr('Removed'), k, '', summ(r), '']);
			}
		});
		return res;
	}

	const summ = (r) => (`${r.oper || ''} ${r.nbr_sysname || ''}` + (r.nbr_port_id ? ` (${r.nbr_port_id})` : '')).trim();

	// ------------------------------------------------------------------ port list: one page from the server
	function renderList(body) {
		const f = S.listFilter;
		const ctl = listControls(f, body);
		body.appendChild(ctl);
		const refresh = () => reloadView(drawTable);
		bindListFilters(ctl, f, refresh);
		const info = el('div', {class: 'pm-diff-info'});
		body.appendChild(info);
		const area = pagedArea(body, ctl);

		function drawTable() {
			const d = S.listData, pg = S.listPage, diff = S.diff;
			const removed = diff ? diff.removed : [];
			const [rows, del] = listPageRows(d, pg, removed);
			showDiffInfo(info, diff, removed);
			area.wrap.innerHTML = listTableHtml(listColumns(), rows, del, diff) +
				`<div class="pm-dim pm-count">${esc(tr('{n} rows', {n: d.total}))}</div>`;
			area.pagers(d.total + removed.length, pg, LIST_PAGE_SIZES, 'linklens.list.size', drawTable);
			bindListSort(area.wrap, refresh);
		}
		drawTable();
	}

	// search box, filters and CSV buttons of the port list
	function listControls(f, body) {
		const ctl = el('div', {class: 'pm-list-ctl'});
		ctl.innerHTML =
			`<input type="search" class="pm-search" placeholder="${tr('Search (host / port / description / neighbor / IP)')}" value="${esc(f.q)}">` +
			`<label><input type="checkbox" data-f="physical" ${f.physical ? 'checked' : ''}> ${tr('Physical ports only')}</label>` +
			`<label><input type="checkbox" data-f="connected" ${f.connected ? 'checked' : ''}> ${tr('With LLDP neighbor only')}</label>` +
			`<label><input type="checkbox" data-f="down" ${f.down ? 'checked' : ''}> ${tr('Link down only')}</label>` +
			'<span class="pm-ctl-sep"></span>';
		const csvBtn = el('button', {type: 'button', class: 'pm-btn', onclick: () => exportCsv(false)}, tr('Export CSV'));
		const csvAll = el('button', {type: 'button', class: 'pm-btn', onclick: () => exportCsv(true),
			title: tr('Ignore filters and export all ports')}, tr('Export CSV (all)'));
		ctl.appendChild(csvBtn);
		ctl.appendChild(csvAll);
		compareButtons(ctl, body);
		return ctl;
	}

	// CSV comparison: load a CSV (Pro; the free edition shows / hides the Pro notice), export the diff, clear it
	function compareButtons(ctl, body) {
		const cmpTitle = tr('Load a previously exported CSV (evidence before work) and highlight differences from the current state');
		if (isPro()) {
			const file = el('input', {type: 'file', accept: '.csv,text/csv', style: 'display:none'});
			file.addEventListener('change', () => file.files[0] && loadBaseline(file.files[0]));
			ctl.appendChild(el('button', {type: 'button', class: 'pm-btn', onclick: () => file.click(), title: cmpTitle},
				tr('Load CSV to compare')));
			ctl.appendChild(file);
		}
		else {
			// free edition: the button shows / hides the Pro notice below the controls
			ctl.appendChild(el('button', {type: 'button', class: 'pm-btn pm-btn-pro', title: cmpTitle, onclick: () => {
				const shown = body.querySelector('.pm-pro');
				if (shown) shown.remove();
				else ctl.after(proNotice());
			}}, tr('Load CSV to compare') + PRO_BADGE));
		}
		if (!S.baseline) return;
		ctl.appendChild(el('button', {type: 'button', class: 'pm-btn', onclick: exportDiff}, tr('Export diff CSV')));
		ctl.appendChild(el('button', {type: 'button', class: 'pm-btn', onclick: () => {
			S.baseline = null;
			S.diff = null;
			render();
		}}, tr('Clear comparison')));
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

	// rows of the page: [rows of the server, rows removed since the compared CSV]. The removed rows follow the last
	// row of the server and are paged with them; pg.page becomes the page the server sent (unless after its last).
	function listPageRows(d, pg, removed) {
		let rows = d.rows;
		if (d.page !== pg.page) {
			if (removed.length && pg.page > d.page) rows = [];  // a page after the last one of the server
			else pg.page = d.page;
		}
		const from = Math.max(0, pg.page * pg.size - d.total);
		return [rows, removed.length ? removed.slice(from, from + pg.size - rows.length) : []];
	}

	// counts of the comparison with a CSV (hidden without one)
	function showDiffInfo(info, diff, removed) {
		if (!diff) {
			info.style.display = 'none';
			return;
		}
		info.innerHTML = tr('<b>Comparison</b> ({file}), ports: added <b>{added}</b> / changed <b>{changed}</b> / removed <b>{removed}</b>',
			{file: esc(S.baselineName), added: diff.added.size, changed: diff.changed.size, removed: removed.length}) +
			(diff.added.size + diff.changed.size + removed.length === 0 ? (' ' + tr('— no differences')) : '');
		info.style.display = 'block';
	}

	// columns of the port list: [field, header]
	const listColumns = () => [['host', tr('Host')], ['port', tr('Port')], ['alias', tr('Description')], ['speed', tr('Speed')], ['oper', tr('Status')],
		['pvid', 'PVID'], ['tagged_vlans', tr('Tagged VLANs')], ['nbr_sysname', tr('Neighbor')], ['nbr_port_id', tr('Neighbor port')], ['nbr_mgmt_ip', tr('Neighbor management IP')],
		['nbr_zabbix_host', tr('Zabbix host')], ['in_bps', tr('In')], ['out_bps', tr('Out')], ['util', tr('Utilization')]];

	// the port list table: the rows of the page, then the removed ones (del); sorted column marked
	function listTableHtml(cols, rows, del, diff) {
		return '<table class="pm-table pm-list"><thead><tr>' + cols.map(([k, t]) =>
			`<th data-sort="${k}">${t}${S.sort && S.sort.key === k ? (S.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') +
			'</tr></thead><tbody>' +
			rows.map((r) => listRowHtml(r, cols, diff)).join('') +
			del.map((r) => '<tr class="pm-row-del">' + cols.map(([c]) => `<td${listTdClass(c)}>${esc(r[c] == null ? '' : r[c])}</td>`).join('') + '</tr>').join('') +
			'</tbody></table>';
	}

	// columns of the port list whose cells wrap (free text); the others stay on one line
	const LIST_WRAP = new Set(['alias', 'tagged_vlans', 'nbr_sysname', 'nbr_port_id']);
	const listTdClass = (c, extra) => {
		const cls = [LIST_WRAP.has(c) ? 'pm-wrap' : '', extra || ''].filter(Boolean).join(' ');
		return cls ? ` class="${cls}"` : '';
	};

	// a row of the port list: problem / added / changed marked, changed cells as a diff (listDiffCell)
	function listRowHtml(r, cols, diff) {
		const ch = diff && diff.changed.get(r.key);
		const cls = [r.problem ? 'pm-row-prob' : '', diff && diff.added.has(r.key) ? 'pm-row-add' : '', ch ? 'pm-row-chg' : '']
			.filter(Boolean).join(' ');
		return `<tr class="${cls}">` + cols.map(([c]) => {
			// the status column shows admin and oper together (portState)
			const changed = ch && (c in ch || (c === 'oper' && 'admin' in ch));
			return changed ? `<td${listTdClass(c, 'pm-cell-chg')}>${listDiffCell(r, c, diff.before.get(r.key))}</td>` : `<td${listTdClass(c)}>${listCell(r, c)}</td>`;
		}).join('') + '</tr>';
	}

	// a changed cell, as in a diff: the value of the compared CSV (old row o) after "−", the current one after "+"
	function listDiffCell(r, c, o) {
		const empty = '<span class="pm-diff-empty">—</span>';
		let before = o[c] == null ? '' : String(o[c]);
		if (c === 'oper') {
			// the CSV has admin and oper apart: the state as listCell shows it, the raw status if that did not change
			const st = o.admin === 'down' ? 'admin-down' : o.oper === 'up' ? 'up'
				: ['down', 'lowerLayerDown', 'notPresent'].includes(o.oper) ? 'down' : o.oper ? 'unknown' : '';
			before = st && st !== portState(r) ? `<span class="pm-st pm-st-${st}">${esc(st)}</span>` : esc(before);
		}
		else before = esc(c === 'tagged_vlans' ? vlanList(before) : before);
		const now = listCell(r, c);
		return `<del class="pm-diff-old"><span class="pm-diff-sign">−</span>${before ? `<span class="pm-diff-val">${before}</span>` : empty}</del>` +
			`<ins class="pm-diff-new"><span class="pm-diff-sign">+</span>${now ? `<span class="pm-diff-val">${now}</span>` : empty}</ins>`;
	}

	// cell (HTML) of column c of a port list row
	function listCell(r, c) {
		const n = r.nbr || {};
		if (c === 'host') return `<a href="${latestUrl(r.hostid)}">${esc(r.host)}</a>`;
		if (c === 'speed') return esc(fmtSpeed(r.speed));
		if (c === 'oper') return `<span class="pm-st pm-st-${portState(r)}">${esc(portState(r))}</span>`;
		if (c === 'pvid') return esc(r.pvid == null ? '' : r.pvid);
		if (c === 'tagged_vlans') return esc(vlanList(r.tagged_vlans));
		if (c === 'in_bps' || c === 'out_bps') return r[c] == null ? '-' : fmtBps(+r[c]);
		if (c === 'util') return r.util == null ? '-' : utilBar(+r.util) + ' ' + fmtPct(+r.util);
		if (c === 'nbr_zabbix_host') return n.hostid ? `<a href="${latestUrl(n.hostid)}">${esc(n.host_name)}</a>` : '';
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

	// ------------------------------------------------------------------ cabling change history (Pro)
	const pad2 = (n) => String(n).padStart(2, '0');
	const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
	// "YYYY-MM-DD HH:MM:SS" in the time zone of the browser (demo page; the server sends the times of the Zabbix user)
	const fmtTime = (clock) => {
		const d = new Date(clock * 1000);
		return `${ymd(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
	};
	const fmtDay = (clock) => fmtTime(clock).slice(0, 10);

	// default period: the last 7 days (on the demo page up to the time of its data)
	function histDefaults() {
		const h = S.hist;
		if (h.from && h.to) return;
		const end = S.cfg.demoData && S.model && S.model.generated ? new Date(S.model.generated * 1000) : new Date();
		h.to = ymd(end);
		h.from = ymd(new Date(end.getFullYear(), end.getMonth(), end.getDate() - 6));
	}

	// the period (whole days in the time zone of the browser), search and filter of the change history
	function histParams() {
		const h = S.hist;
		const day = (s, end) => {
			const [y, m, d] = s.split('-').map(Number);
			return Math.floor(new Date(y, m - 1, d + (end ? 1 : 0)).getTime() / 1000) - (end ? 1 : 0);
		};
		return {time_from: day(h.from), time_till: day(h.to, true), q: h.q, unack: h.unack ? 1 : 0};
	}

	function renderHistory(body) {
		const h = S.hist;
		const ctl = histControls(h);
		body.appendChild(ctl);
		body.appendChild(el('div', {class: 'pm-hist-hint pm-dim'}, esc(tr('LLDP neighbor changes (trigger "LLDP neighbor changed"). To record who approved one, open its time and acknowledge it with a message.'))));
		const info = el('div', {class: 'pm-hist-info'});
		body.appendChild(info);
		const area = pagedArea(body, ctl);
		const refresh = () => reloadView(draw);

		function draw() {
			const d = S.histData;
			info.innerHTML = histInfoHtml(d);
			area.wrap.innerHTML = histTableHtml(d.rows);
			area.pagers(d.total, h, HIST_PAGE_SIZES, 'linklens.hist.size', draw);
		}

		bindHistControls(ctl, h, refresh);
		draw();
	}

	// period, search, "not acknowledged only" and CSV export of the change history
	function histControls(h) {
		const ctl = el('div', {class: 'pm-list-ctl pm-hist-ctl'});
		ctl.innerHTML =
			`<label class="pm-field">${esc(tr('From'))} <input type="date" class="pm-input" data-h="from" value="${esc(h.from)}" max="${esc(h.to)}"></label>` +
			`<label class="pm-field">${esc(tr('To'))} <input type="date" class="pm-input" data-h="to" value="${esc(h.to)}" min="${esc(h.from)}"></label>` +
			`<input type="search" class="pm-search" placeholder="${esc(tr('Search (host / port / neighbor / acknowledgement)'))}" value="${esc(h.q)}">` +
			`<label><input type="checkbox" data-h="unack" ${h.unack ? 'checked' : ''}> ${esc(tr('Not acknowledged only'))}</label>` +
			'<span class="pm-ctl-sep"></span>';
		ctl.appendChild(el('button', {type: 'button', class: 'pm-btn', onclick: exportHistory}, esc(tr('Export CSV'))));
		return ctl;
	}

	// a change of the period, the search or the filter shows the first page again
	function bindHistControls(ctl, h, refresh) {
		const from = ctl.querySelector('[data-h=from]'), to = ctl.querySelector('[data-h=to]');
		[from, to].forEach((inp) => inp.addEventListener('change', () => {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.value)) return;
			setHistDay(h, inp.dataset.h, inp.value);
			from.value = h.from;
			to.value = h.to;
			from.max = h.to;
			to.min = h.from;
			h.page = 0;
			refresh();
		}));
		onSearch(ctl.querySelector('.pm-search'), (q) => { h.q = q; h.page = 0; refresh(); });
		ctl.querySelector('[data-h=unack]').addEventListener('change', (e) => { h.unack = e.target.checked; h.page = 0; refresh(); });
	}

	// one end of the period ("from" / "to"); the other end follows when the period would be reversed
	function setHistDay(h, end, day) {
		h[end] = day;
		if (h.from > h.to) h[end === 'from' ? 'to' : 'from'] = day;
	}

	// number of changes, not acknowledged, and the notice when only the newest changes are listed
	function histInfoHtml(d) {
		return esc(tr('{n} changes', {n: d.total})) + (d.unacknowledged
			? ` <span class="pm-hist-unack">${esc(tr('{n} not acknowledged', {n: d.unacknowledged}))}</span>` : '') +
			(d.truncated ? ` <span class="pm-error">${esc(tr('Only the newest {n} changes are shown. Shorten the period or narrow down the hosts.', {n: d.limit}))}</span>` : '');
	}

	// the changes of the page: the time opens the event in Zabbix (details, Update problem to acknowledge it)
	function histTableHtml(rows) {
		if (!rows.length) return `<div class="pm-empty">${esc(tr('No changes in this period.'))}</div>`;
		const nbr = (v) => v == null ? `<span class="pm-dim">${esc(tr('(not in the history)'))}</span>`
			: v === '' ? '<span class="pm-diff-empty">—</span>' : esc(v);
		const head = [tr('Time'), tr('Host'), tr('Port'), tr('Change'), tr('Neighbor before'), tr('Neighbor after'),
			tr('Acknowledgement')];
		return tableHtml('pm-table pm-hist', head, rows.map((r) => `<tr class="${r.acknowledged ? '' : 'pm-hist-row-unack'}">` +
			`<td><a href="${esc(eventUrl(r))}" title="${esc(tr('Event details'))}">${esc(r.time)}</a></td>` +
			`<td><a href="${latestUrl(r.hostid)}">${esc(r.host)}</a></td><td>${esc(r.port)}</td>` +
			`<td><span class="pm-hist-kind pm-hist-${esc(r.kind)}">${esc(tr(HIST_KINDS[r.kind] || 'Changed'))}</span></td>` +
			`<td class="pm-wrap">${nbr(r.before)}</td><td class="pm-wrap">${nbr(r.after)}</td><td class="pm-wrap pm-hist-acks">${histAcks(r)}</td></tr>`));
	}

	const eventUrl = (r) => 'tr_events.php?triggerid=' + encodeURIComponent(r.triggerid) + '&eventid=' + encodeURIComponent(r.eventid);

	// who acknowledged the change, when and with which message (oldest first); "not acknowledged" without any
	function histAcks(r) {
		if (!r.acks.length) {
			return r.acknowledged ? esc(tr('Acknowledged')) : `<span class="pm-hist-unack">${esc(tr('Not acknowledged'))}</span>`;
		}
		return r.acks.map((a) => `<div class="pm-hist-ack"><span class="pm-dim">${esc(a.time)} ${esc(a.user)}</span> ` +
			`${a.message ? esc(a.message) : esc(tr('Acknowledged'))}</div>`).join('');
	}

	// CSV columns of the change history (ChangeHistory::CSV_COLUMNS) and the cells of a change (ChangeHistory::csvRow)
	const HIST_COLUMNS = [['time', 'Time'], ['host', 'Host'], ['port', 'Port'], ['change', 'Change'],
		['before', 'Neighbor before'], ['after', 'Neighbor after'], ['acknowledged', 'Acknowledged'],
		['acks', 'Acknowledgements'], ['eventid', 'Event ID']];

	function histCsvRow(r) {
		return {time: fmtTime(r.clock), host: r.host, port: r.port, change: tr(HIST_KINDS[r.kind] || 'Changed'),
			before: r.before == null ? tr('(not in the history)') : r.before, after: r.after,
			acknowledged: r.acknowledged ? tr('Yes') : tr('No'),
			acks: r.acks.map((a) => `${fmtTime(a.clock)} ${a.user}: ${a.message || tr('Acknowledged')}`).join(' / '),
			eventid: r.eventid};
	}

	// CSV of the change history (period, search and filter as shown)
	const exportHistory = () => downloadCsv('linklens_history_', LOCAL.history_csv, 'linklens.history', {csv: 1}, histParams());

	// ------------------------------------------------------------------ unused port inventory (Pro)
	function renderUnused(body) {
		const u = S.unused;
		const ctl = unusedControls(u);
		body.appendChild(ctl);
		body.appendChild(el('div', {class: 'pm-hist-hint pm-dim'}, esc(tr('Ports with no day of link up in the chosen number of days ("Link not up"), or no day with {$LINKLENS.UNUSED.BPS} bps (default 10 kbps) received from the device ("Low traffic").'))));
		const info = el('div', {class: 'pm-hist-info'});
		body.appendChild(info);
		const sumWrap = el('div', {class: 'pm-table-wrap pm-unused-sum'});
		body.appendChild(sumWrap);
		const area = pagedArea(body, ctl);
		const refresh = () => reloadView(draw);
		const search = ctl.querySelector('.pm-search');

		function draw() {
			const d = S.unusedData;
			info.innerHTML = unusedInfoHtml(d);
			sumWrap.innerHTML = unusedHostsHtml(d.hosts);
			// a host of the summary: only the ports of that host
			sumWrap.querySelectorAll('a[data-host]').forEach((a) => a.addEventListener('click', (e) => {
				e.preventDefault();
				u.q = a.dataset.host;
				search.value = u.q;
				u.page = 0;
				refresh();
			}));
			area.wrap.innerHTML = unusedTableHtml(d.rows);
			area.pagers(d.total, u, UNUSED_PAGE_SIZES, 'linklens.unused.size', draw);
		}

		bindUnusedControls(ctl, u, refresh);
		draw();
	}

	// days, kind, search and CSV export of the inventory
	function unusedControls(u) {
		const ctl = el('div', {class: 'pm-list-ctl pm-unused-ctl'});
		const days = UNUSED_DAYS.map((n) => [n, tr('{n} days or more', {n})]);
		const kinds = [['all', tr('All')], ['down', tr(UNUSED_KINDS.down)], ['idle', tr(UNUSED_KINDS.idle)]];
		ctl.innerHTML =
			`<label class="pm-field">${esc(tr('Unused for'))} <select class="pm-refresh" data-u="days">${optionsHtml(days, u.days)}</select></label>` +
			`<select class="pm-refresh" data-u="kind" aria-label="${esc(tr('Unused'))}">${optionsHtml(kinds, u.kind)}</select>` +
			`<input type="search" class="pm-search" placeholder="${esc(tr('Search (host / port / description)'))}" value="${esc(u.q)}">` +
			'<span class="pm-ctl-sep"></span>';
		ctl.appendChild(el('button', {type: 'button', class: 'pm-btn', onclick: exportUnused}, esc(tr('Export CSV'))));
		return ctl;
	}

	// a change of the days (remembered), the kind or the search shows the first page again
	function bindUnusedControls(ctl, u, refresh) {
		ctl.querySelector('[data-u=days]').addEventListener('change', (e) => {
			u.days = +e.target.value;
			localStorage.setItem('linklens.unused.days', u.days);
			u.page = 0;
			refresh();
		});
		ctl.querySelector('[data-u=kind]').addEventListener('change', (e) => { u.kind = e.target.value; u.page = 0; refresh(); });
		onSearch(ctl.querySelector('.pm-search'), (q) => { u.q = q; u.page = 0; refresh(); });
	}

	// unused ports of all physical ports (per kind), and the ports without the usage items of template 7.0-7
	function unusedInfoHtml(d) {
		const sum = (key) => d.hosts.reduce((a, h) => a + h[key], 0);
		return esc(tr('{n} unused ports of {total} (link not up {down}, low traffic {idle}) for {days} days or more',
			{n: sum('unused'), total: sum('ports'), down: sum('down'), idle: sum('idle'), days: d.days})) +
			(d.no_items ? ` <span class="pm-error">${esc(tr('{n} physical ports have no usage records (template 7.0-7 or later; the items appear at the next port discovery).', {n: d.no_items}))}</span>` : '');
	}

	// per host: the switches with unused ports, the most first; a host links to its ports
	function unusedHostsHtml(hosts) {
		const shown = hosts.filter((h) => h.unused).sort((a, b) => b.unused - a.unused || natCmp(a.host, b.host));
		if (!shown.length) return '';
		const head = [tr('Host'), tr('Physical ports'), tr('Unused'), tr(UNUSED_KINDS.down), tr(UNUSED_KINDS.idle)];
		return tableHtml('pm-table pm-unused-hosts', head, shown.map((h) => `<tr><td><a href="#" data-host="${esc(h.host)}">${esc(h.host)}</a></td>` +
			`<td>${h.ports}</td><td><b>${h.unused}</b> <span class="pm-dim">(${Math.round(100 * h.unused / Math.max(1, h.ports))} %)</span></td>` +
			`<td>${h.down}</td><td>${h.idle}</td></tr>`));
	}

	// the unused ports of the page: the host opens its front panel's latest data, the state as on the port list
	function unusedTableHtml(rows) {
		if (!rows.length) return `<div class="pm-empty">${esc(tr('No unused ports.'))}</div>`;
		const day = (v) => v == null ? `<span class="pm-dim">${esc(tr('(not recorded)'))}</span>` : esc(v);
		const head = [tr('Host'), tr('Port'), tr('Description'), tr('Status'), tr('Unused'), tr('Last link up'),
			tr('Last traffic'), tr('Days unused')];
		return tableHtml('pm-table pm-unused', head, rows.map((r) => '<tr>' +
			`<td><a href="${latestUrl(r.hostid)}">${esc(r.host)}</a></td><td>${esc(r.port)}</td><td class="pm-wrap">${esc(r.alias)}</td>` +
			`<td><span class="pm-st pm-st-${esc(r.state)}">${esc(r.state)}</span></td>` +
			`<td><span class="pm-hist-kind pm-unused-${esc(r.kind)}">${esc(tr(UNUSED_KINDS[r.kind]))}</span></td>` +
			`<td>${day(r.last_up_day)}</td><td>${day(r.last_used_day)}</td>` +
			`<td class="pm-num">${r.days == null ? `<span class="pm-dim">${S.unusedData.days}+</span>` : esc(r.days)}</td></tr>`));
	}

	// CSV columns of the inventory (UnusedPorts::CSV_COLUMNS) and the cells of an unused port (UnusedPorts::csvRow)
	const UNUSED_COLUMNS = [['host', 'Host'], ['port', 'Port'], ['alias', 'Description (ifAlias)'], ['state', 'Status'],
		['kind', 'Unused'], ['last_up', 'Last link up'], ['last_used', 'Last traffic'], ['days', 'Days unused']];

	function unusedCsvRow(r) {
		const day = (c) => c == null ? tr('(not recorded)') : fmtDay(c);
		return {host: r.host, port: r.port, alias: r.alias, state: r.state, kind: tr(UNUSED_KINDS[r.kind]),
			last_up: day(r.last_up), last_used: day(r.last_used), days: r.days == null ? '' : r.days};
	}

	// CSV of the inventory (days, kind and search as shown)
	const exportUnused = () => downloadCsv('linklens_unused_', LOCAL.unused_csv, 'linklens.unused', {csv: 1},
		{days: S.unused.days, kind: S.unused.kind, q: S.unused.q});

	// Cell values come from SNMP/LLDP (e.g. a neighbor's sysName), so a leading = + - @ (or tab / CR) would be run
	// as a formula by Excel / LibreOffice. Such cells are prefixed with ' (OWASP "CSV injection"); csvUnguard()
	// removes the prefix again when a CSV is loaded for comparison.
	// A lone VLAN range like "2-5" or "10-13" would become a date in Excel: guarded the same way.
	const CSV_FORMULA_RE = /^[=+\-@\t\r]/;
	const CSV_NUMBER_RE = /^[+-]?\d+(\.\d+)?$/;
	const CSV_DATELIKE_RE = /^\d{1,4}-\d{1,4}$/;
	const csvNeedsGuard = (s) => (CSV_FORMULA_RE.test(s) && !CSV_NUMBER_RE.test(s)) || CSV_DATELIKE_RE.test(s);

	function csvGuard(s) {
		return csvNeedsGuard(s) ? "'" + s : s;
	}

	function csvUnguard(s) {
		return s.length > 1 && s[0] === "'" && csvNeedsGuard(s.slice(1)) ? s.slice(1) : s;
	}

	function csvEscape(v) {
		const s = csvGuard(String(v == null ? '' : v));
		return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
	}

	function download(name, text) {
		const blob = new Blob(['\uFEFF' + text], {type: 'text/csv;charset=utf-8'});
		const a = el('a', {href: URL.createObjectURL(blob), download: name});
		document.body.appendChild(a);
		a.click();
		setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
	}

	const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);

	// a CSV export (<prefix>YYYYmmdd_HHMMSS.csv): on the demo page local(params), else written by the server (action
	// with the head parameters, the scope of the page and params)
	function downloadCsv(prefix, local, action, head, params) {
		if (S.cfg.demoData) {
			download(`${prefix}${stamp()}.csv`, local(params));
			return;
		}
		const a = el('a', {href: zbxUrl(action, Object.assign({}, head, scopeParams(), params))});
		document.body.appendChild(a);
		a.click();
		a.remove();
	}

	// CSV of the port list (filters and sort as shown; "all": every physical port)
	const exportCsv = (all) => downloadCsv('linklens_', LOCAL.csv, 'linklens.data', {view: 'csv'},
		Object.assign(listParams(), {all: all ? 1 : 0}));

	function exportDiff() {
		if (!S.diff) return;
		const lines = [[tr('Type'), tr('Host|Port|#'), tr('Field'), tr('Before'), tr('After')].map(csvEscape).join(',')];
		S.diff.list.forEach((r) => lines.push(r.map(csvEscape).join(',')));
		download(`linklens_diff_${stamp()}.csv`, lines.join('\r\n') + '\r\n');
	}

	function parseCsv(text) {
		text = text.replace(/^\uFEFF/, '');
		const rows = [];
		let row = [], f = '';
		for (let i = 0; i < text.length; i++) {
			const c = text[i];
			if (c === '"') {
				const [quoted, end] = quotedField(text, i);
				f += quoted;
				i = end;
			}
			else if (c === ',') { row.push(f); f = ''; }
			else if (c === '\n' || c === '\r') {
				if (c === '\r' && text[i + 1] === '\n') i++;
				row.push(f); rows.push(row); row = []; f = '';
			}
			else f += c;
		}
		if (f !== '' || row.length) { row.push(f); rows.push(row); }
		return rows.filter((r) => r.length > 1 || r[0] !== '');
	}

	// quoted part of a CSV field opening at text[start] ("" is a quote): [its text, index of the closing quote]
	function quotedField(text, start) {
		let out = '', i = start + 1;
		for (; i < text.length; i++) {
			if (text[i] !== '"') out += text[i];
			else if (text[i + 1] === '"') { out += '"'; i++; }
			else break;
		}
		return [out, i];
	}

	// header of a CSV column in any bundled language -> its key (the Zabbix server column of the CLI too)
	function csvHeaderMap() {
		const map = {};
		CSV_COLUMNS.concat([SERVER_COLUMN]).forEach(([k, l]) => I18N.allTranslations(l).forEach((x) => { map[x] = k; }));
		return map;
	}

	// keys of the columns of a CSV from its header row (a header that is not a column of the port list: as it is)
	function csvKeys(header) {
		const map = csvHeaderMap();
		return header.map((h) => (Object.prototype.hasOwnProperty.call(map, h) ? map[h] : h));
	}

	// a CSV to compare with: kept in the browser; the current rows (compared fields only) come from the server
	function loadBaseline(file) {
		const rd = new FileReader();
		rd.onload = () => {
			const data = parseCsv(String(rd.result));
			if (!data.length) return;
			const keys = csvKeys(data[0]);
			if (!keys.includes('host') || !keys.includes('port')) {
				alert(tr('Not a LinkLens CSV file (columns Host / Port are required)'));
				return;
			}
			// a CSV of several Zabbix servers (CLI --servers): this page shows one server
			const si = keys.indexOf('server');
			if (si >= 0 && new Set(data.slice(1).map((r) => r[si])).size > 1) {
				alert(tr('This CSV has the ports of several Zabbix servers. Compare it with the CLI command diff.'));
				return;
			}
			S.baseline = data.slice(1).map((r) => {
				const o = {};
				keys.forEach((k, i) => { o[k] = r[i] == null ? '' : csvUnguard(r[i]); });
				return o;
			});
			S.baselineName = file.name;
			reloadView();
		};
		rd.readAsText(file, 'utf-8');
	}

	// ------------------------------------------------------------------ Zabbix map generation
	// Layout of the topology map: what the Map tab shows (unsaved changes included), else the layout the Map tab
	// opens with (the last one used for this scope), else none (automatic arrangement on the server)
	function generateLayout() {
		const snap = window.LinkLensMap && window.LinkLensMap.snapshot ? window.LinkLensMap.snapshot() : null;
		if (snap) {
			return {snap, text: (snap.name || tr('(automatic layout, not saved)')) +
				(snap.dirty ? ' · ' + tr('There are unsaved changes') : '')};
		}
		const last = localStorage.getItem('linklens.layout.last.' + mapCtx().scopeKey);
		return last ? {name: last, text: last} : null;
	}

	function openGenerate() {
		let dlg = S.root.querySelector('.pm-gen');
		if (dlg) { dlg.remove(); return; }
		const lay = generateLayout();
		dlg = el('div', {class: 'pm-gen'});
		dlg.innerHTML = generateDialogHtml(lay);
		S.root.querySelector('.pm-summary').after(dlg);
		dlg.querySelector('.pm-gen-close').addEventListener('click', () => dlg.remove());
		// the layout applies to the topology map only
		const syncLayoutRow = () => {
			dlg.querySelector('.pm-gen-layout').style.display =
				dlg.querySelector('input[name=pm_type]:checked').value === 'face' ? 'none' : '';
		};
		dlg.querySelectorAll('input[name=pm_type]').forEach((r) => r.addEventListener('change', syncLayoutRow));
		dlg.querySelector('.pm-gen-run').addEventListener('click', (e) => runGenerate(dlg, lay, e.target));
	}

	// dialog of the Zabbix map generation; lay: the layout of the Map tab (generateLayout()), null without one
	function generateDialogHtml(lay) {
		const labelMode = lay && lay.snap ? (!lay.snap.layout.settings.traffic ? 'none' : lay.snap.layout.settings.util ? 'util' : 'traffic')
			: 'traffic';
		const radio = (name, value, checked, text, disabled) => `<label><input type="radio" name="${name}" value="${value}"` +
			`${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}> ${text}</label>`;
		return ('<div class="pm-gen-title">' + tr('Generate / update Zabbix network maps') + '</div>') +
			('<div class="pm-gen-row"><span>' + tr('Kind') + '</span>') +
			('<label><input type="radio" name="pm_type" value="topology" checked> ' + tr('Topology map') + '</label>') +
			('<label><input type="radio" name="pm_type" value="face"> ' + tr('Front panel (per host)') + '</label></div>') +
			('<div class="pm-gen-row pm-gen-layout"><span>' + tr('Layout') + '</span>') +
			radio('pm_layout', 'map', !!lay, tr('Same as the Map tab') + (lay ? ': <b>' + esc(lay.text) + '</b>' : ''), !lay) +
			radio('pm_layout', 'auto', !lay, tr('Automatic arrangement')) +
			(lay ? '' : '<span class="pm-dim">' + esc(tr('Open the Map tab to use its arrangement.')) + '</span>') + '</div>' +
			('<div class="pm-gen-row"><span>' + tr('Link label') + '</span>') +
			radio('pm_label', 'traffic', labelMode === 'traffic', tr('Traffic (bps)')) +
			radio('pm_label', 'util', labelMode === 'util', tr('Bandwidth utilization (%)')) +
			radio('pm_label', 'none', labelMode === 'none', tr('None')) + '</div>' +
			('<div class="pm-gen-row"><span>' + tr('Topology map name') + '</span><input type="text" class="pm-gen-name" ') +
			'placeholder="' + esc(tr('Empty: LinkLens Topology: <host group names>')) + '" size="50"></div>' +
			('<div class="pm-gen-row"><span></span><label><input type="checkbox" class="pm-gen-public"> ' +
				tr('Create as public map (visible to all users)') + '</label></div>') +
			('<div class="pm-gen-row"><button type="button" class="pm-btn pm-btn-primary pm-gen-run">' + tr('Run') + '</button>') +
			('<button type="button" class="pm-btn pm-gen-close">' + tr('Close') + '</button></div><div class="pm-gen-result"></div>');
	}

	// "Run": generate the maps chosen in the dialog, list the maps written and the errors
	async function runGenerate(dlg, lay, btn) {
		const res = dlg.querySelector('.pm-gen-result');
		btn.disabled = true;
		res.innerHTML = tr('Generating...');
		try {
			const r = await fetch(zbxUrl('linklens.sysmap.generate'), {method: 'POST', body: generateForm(dlg, lay),
				credentials: 'same-origin'});
			const txt = await r.text();
			let j;
			try { j = JSON.parse(txt); } catch (err) { throw new Error(tr('Cannot parse server response (HTTP {status})', {status: r.status})); }
			if (j.error) throw new Error((j.error.messages || []).join(' / '));
			res.innerHTML = generateResultHtml(j);
		}
		catch (err) {
			res.innerHTML = `<span class="pm-error">${esc(err.message)}</span>`;
		}
		finally {
			btn.disabled = false;
		}
	}

	// request of linklens.sysmap.generate: the scope of the page and the choices of the dialog
	function generateForm(dlg, lay) {
		const fd = new FormData();
		(S.cfg.groupids || []).forEach((g) => fd.append('groupids[]', g));
		(S.cfg.hostids || []).forEach((h) => fd.append('hostids[]', h));
		fd.append('type', dlg.querySelector('input[name=pm_type]:checked').value);
		fd.append('label', dlg.querySelector('input[name=pm_label]:checked').value);
		fd.append('name', dlg.querySelector('.pm-gen-name').value);
		fd.append('public', dlg.querySelector('.pm-gen-public').checked ? 1 : 0);
		if (lay && dlg.querySelector('input[name=pm_layout]:checked').value === 'map') {
			// the Map tab as it is now (taken when run: edits made while the dialog is open count)
			const now = generateLayout() || lay;
			if (now.snap) fd.append('layout', JSON.stringify(now.snap.layout));
			else fd.append('layout_name', now.name);
		}
		const token = (S.cfg.csrf_tokens || {})['linklens.sysmap.generate'];
		if (S.cfg.csrf_field && token) fd.append(S.cfg.csrf_field, token);
		return fd;
	}

	// maps written (links open them) and errors of a generation
	function generateResultHtml(j) {
		let html = '<ul>';
		(j.maps || []).forEach((m) => {
			html += `<li>${m.action === 'created' ? tr('Created') : tr('Updated')}: <a href="${zbxUrl('map.view', {sysmapid: m.sysmapid})}" ` +
				`target="_blank">${esc(m.name)}</a> <span class="pm-dim">${esc(tr('({elements} elements / {links} links)', {elements: m.elements, links: m.links}))}</span></li>`;
		});
		(j.errors || []).forEach((m) => { html += `<li class="pm-error">${esc(m)}</li>`; });
		return html + '</ul>';
	}

	// helpers / face: also used by the dashboard widget "LinkLens map" (module/LinkLensMapWidget): the same formats and
	// front panel as this page (face.card: see hostCard; face.showPort: see showPortDetail)
	return {init, helpers: {esc, fmtBps, fmtPct, fmtSpeed, zbxUrl},
		face: {card: hostCard, legend, showPort: showPortDetail},
		_test: {rowsOfHost, csvRow, computeDiff, parseCsv, csvKeys, request, csvEscape, csvUnguard, fmtSpeed, histParams, histCsvRow, S, LOCAL}};
})();
