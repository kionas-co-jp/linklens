// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the module page (front panel / port list / map / changes & inventory)
 * Loaded as module asset; started from views/linklens.view.php via LinkLens.init(root, config).
 *
 * This file is the page itself: its state (S), the requests of the data (one per view: api()), the tabs (TABS: each
 * with its request, data and drawing), the shell (toolbar, tabs, summary), the tab Map (drawn by linklens_map.js /
 * linklens_map_edit.js), the search box and the host group / host filter. Its parts are in files of their own, loaded
 * before it (manifest.json), and made at the end of this file with what they use of the page:
 *   linklens_util.js   LinkLensUtil   formats, elements, addresses of Zabbix pages, cells (no state)
 *   linklens_tips.js   LinkLensTips   the tooltip that follows the pointer, and the one kept open after a click
 *   linklens_table.js  LinkLensTable  paging, sticky table headers, the scroll bar of wide tables, the scroll kept
 *   linklens_face.js   LinkLensFace   tab Front panel: the cards, the panel (SVG), the port details, the connection list
 *   linklens_list.js   LinkLensList   tab Port list: rows, filters, sorting, the CSV menu
 *   linklens_find.js   LinkLensFind   the search box of the toolbar, network devices not in Zabbix
 * The Pro features are in linklens_pro.js (LinkLens Pro only: the free edition shows their entry points marked
 * "Pro"). The demo page answers the views with tests/demo_server.js.
 */
window.LinkLens = (function () {
	'use strict';

	const I18N = window.LinkLensI18n;
	const tr = (msgid, params) => I18N.tr(msgid, params);
	const {countHtml, el, esc, findMsg, findTable, fmtBps, fmtNum1, fmtPct, fmtPoe, fmtSpeed, fmtTime,
		latestUrl, lookupHtml, natCmp, orDash, poeSourceText, poeText, portLink, portState, portUtil, statusText,
		vlanList, zbxUrl} = window.LinkLensUtil;
	// page sizes (no "show all": up to 1000 hosts are loaded); the pager is shown only when there are more items
	// than the smallest size. A stored size that is not listed (e.g. the former 0 = all) falls back to the default.
	const FACE_PAGE_SIZES = [10, 25, 50, 100];
	const LIST_PAGE_SIZES = [100, 250, 500, 1000];
	const CONN_PAGE_SIZES = [100, 250, 500, 1000];  // connection list of a device (front panel)
	// auto refresh: the periods offered, in seconds (0: none), and the default
	const REFRESH_PERIODS = [0, 30, 60, 300];
	const REFRESH_DEFAULT = 60;

	const S = {
		cfg: null, root: null, tab: 'face', timer: null, refresh: REFRESH_DEFAULT,
		// an automatic refresh came due while the page was not shown (scheduleRefresh())
		refreshDue: false,
		// the view shown of each tab with views (TABS: views), stored per tab
		view: {},
		selected: null, listFilter: {q: '', connected: false, physical: true, down: false}, sort: null,
		// requests of load() (the newest answer counts), and how often the body of the tab was built (reloadView)
		fetchSeq: 0, bodyBuilt: 0,
		// the promise of the newest load() until it has ended (null: none on its way)
		loading: null,
		// the tab and view the body was built for last ("tab/view")
		bodyShown: null,
		// a text is being composed in a field of the body (IME), and the body is to be built again when that ends
		composing: false, renderDue: false,
		// the text field the user last typed in or clicked (or the control gone to from it) and when (ms), the timer
		// of the refresh held up, when a pointer went down in the page (0: none is), the timer of renderHeld()
		typedIn: null, typedAt: 0, selectedAt: 0, typingTimer: null, pointerDownAt: 0, heldTimer: null,
		// front panel: the text and page asked; focus: the host a jump asks its page for (jumpToHost()), until an answer
		// with it has come
		face: {q: '', page: 0, size: 25, focus: null},
		listPage: {page: 0, size: 250}, connPage: {}, connSize: 100,
		// the CSV menu of the port list while it is open ({all, focus}: csvMenu() of linklens_list.js), so that a
		// refresh opens it again; null: closed
		csvMenu: null,
		// the element of the tooltip that follows the pointer (linklens_tips.js), made with the shell
		tooltip: null,
		// the text of the search box (every tab is narrowed by it: setQuery) and the box
		query: '', queryInput: null, syncSearch: null, lookup: null,
		// what was looked up: where a device is connected, the location history, the devices not in Zabbix (tab Changes & inventory)
		// result, adding, syncAdd: "Add to Zabbix" (addButton() of linklens_find.js)
		find: {q: '', res: null, hist: null, disc: null, result: '', adding: false, syncAdd: null},
		// data of the views, one request each (module/LinkLens/lib/LinkLensViews.php; the demo answers them locally)
		model: null, summary: null, faceData: null, listData: null, graph: null,
		// the requests of each (an answer that is not of the newest request is dropped)
		seq: {face: 0, list: 0, graph: 0, disc: 0, view: 0},
		// the Pro features of this page (linklens_pro.js) and the editor of the front panel definitions
		// (linklens_panel_edit.js), both made at init; null: not loaded
		pro: null, panelEditor: null
	};
	// Edition (lib/Edition.php explains the split). The Pro features are in linklens_pro.js (S.pro), which the free
	// edition does not have; there the page shows their entry points, marked "Pro": the views Change history and Unused
	// ports of the tab Changes & inventory (TABS: the Pro notice instead), the CSV export and comparison of the port
	// list (the buttons of the CSV menu open the Pro notice), the location history in the results of the search
	// (disabled), and in the "Export" menu of the map (linklens_map_edit_toolbar.js) the JSON / draw.io / Excel
	// export, the JSON import of layouts and Zabbix map generation. Without "edition" (demo page): Pro where
	// linklens_pro.js is loaded.
	const isPro = () => !!S.pro;
	const PRO_BADGE = ' <span class="pm-pro-badge">Pro</span>';  // after the label of a Pro feature (free edition)

	// ------------------------------------------------------------------ init / data
	function init(root, cfg) {
		S.root = root;
		S.cfg = cfg || {};
		I18N.load(S.cfg.i18n || {});
		I18N.init(S.cfg.lang);
		S.tab = storedTab();
		S.tab = currentTab().id;
		TABS.filter((t) => t.views).forEach((t) => { S.view[t.id] = localStorage.getItem('linklens.view.' + t.id); });
		S.refresh = table.storedSize('linklens.refresh', REFRESH_PERIODS, REFRESH_DEFAULT);
		S.face.size = table.storedSize('linklens.face.size', FACE_PAGE_SIZES, S.face.size);
		S.listPage.size = table.storedSize('linklens.list.size', LIST_PAGE_SIZES, S.listPage.size);
		S.connSize = table.storedSize('linklens.conn.size', CONN_PAGE_SIZES, S.connSize);
		S.pro = S.cfg.edition !== 'free' && window.LinkLensPro ? window.LinkLensPro.page(proCore()) : null;
		S.panelEditor = window.LinkLensPanelEdit ? window.LinkLensPanelEdit.create({S, tr, esc, el, demo, reloadView,
			frontPanel: face.frontPanel, panelPorts: face.panelPorts, deviceLabel: face.deviceLabel, postForm,
			showTip: tips.showTip, hideTip: tips.hideTip}) : null;
		buildShell();
		load();
	}

	// ------------------------------------------------------------------ data: one request per view
	// host groups / hosts of the page (the filter)
	const scopeParams = () => ({groupids: S.cfg.groupids || [], hostids: S.cfg.hostids || []});

	// Longest URL of a data request. A longer one (the map of a layout with hundreds of lines bound to ports: "bind")
	// is posted: web servers refuse a request line of more than about 8,000 characters (HTTP 414).
	const URL_MAX = 4000;

	// GET of a read-only action with its parameters; POST when the URL would be too long (the data of the page, and
	// the CSV downloads of linklens_pro.js)
	function request(action, params) {
		const opts = {credentials: 'same-origin', headers: {'Accept': 'application/json'}};
		const url = zbxUrl(action, params);
		if (url.length <= URL_MAX) return fetch(url, opts);
		return fetch(zbxUrl(action), Object.assign(opts, {method: 'POST', body: new URLSearchParams(url.slice(url.indexOf('?') + 1))}));
	}

	// views with an action of their own (the others: views of linklens.data; the Pro views: S.pro.actions)
	const VIEW_ACTIONS = {find: 'linklens.find', discover: 'linklens.discover'};
	const viewAction = (view) => VIEW_ACTIONS[view] || (S.pro && S.pro.actions[view]) || null;

	// The demo page (tests/build_demo.py) has no Zabbix: tests/demo_server.js answers the views there, from the model in
	// the page (S.model), with the parts of this page that the server views share with it (rows of the port list,
	// page sizes; pro: those of the Pro features, for the Pro views of tests/demo_server_pro.js). Made when first asked.
	let demoServer = null;
	const demo = () => demoServer || (demoServer = window.LinkLensDemoServer.create({
		model: () => S.model, tr, natCmp, portState, portUtil, rowsOfHost: list.rowsOfHost, searchText: list.searchText,
		sortValue: list.sortValue, cmpValues: list.cmpValues,
		FACE_PAGE_SIZES, LIST_PAGE_SIZES, pro: S.pro && S.pro.demo
	}));

	// the text of the error of an answer ({title, messages}): its messages, its title when it has none
	const errorText = (e) => (Array.isArray(e.messages) && e.messages.length ? e.messages : [e.title || 'error']).join(' / ');

	// the answer of an action (JSON); one that is no JSON, and the error of an error answer, are thrown
	async function readJson(response) {
		const text = await response.text();
		let j;
		try { j = JSON.parse(text); }
		catch (e) { throw new Error(tr('Cannot parse server response (HTTP {status})', {status: response.status})); }
		if (j && j.error) throw new Error(errorText(j.error));
		return j;
	}

	// view: a view of linklens.data, or one with an action of its own (viewAction())
	async function api(view, params) {
		if (S.cfg.demoData) return demo()[view](params || {});
		const action = viewAction(view);
		return readJson(await (action
			? request(action, Object.assign(scopeParams(), params || {}))
			: request('linklens.data', Object.assign({view}, scopeParams(), params || {}))));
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
	const proTab = (id) => ({fetch: (full) => S.pro.tabs[id].fetch(full), data: () => S.pro.tabs[id].data(),
		render: (body) => S.pro.tabs[id].render(body)});

	/*
	 * The tabs of the page, in their order: label, Pro feature (the free edition shows the tab with the Pro badge, and
	 * the Pro notice instead of its content: nothing is requested), the request of its data (full: everything the tab
	 * shows, see fetchView()), its data (null: not loaded yet, "Loading..." is shown) and the drawing of its content.
	 * The tab Changes & inventory shows one of its views at a time (the row of tabs above it); a view has the same
	 * parts, desc (what it lists: its tooltip and the line at the right of the views) and hint (what the search box
	 * narrows in it). Where a device is connected is asked in the toolbar (searchTool of linklens_find.js). The parts
	 * (face, list, find) are made at the end of this file: the tabs ask them when they are shown.
	 */
	const TABS = [
		{id: 'face', label: () => tr('Front panel'), fetch: () => face.fetchFace(), data: () => S.faceData,
			render: (body) => face.renderFace(body)},
		// with the comparison with a CSV (Pro)
		{id: 'list', label: () => tr('Port list'),
			fetch: (full) => Promise.all([list.fetchList(), S.pro && S.pro.list.fetch(full)]),
			data: () => S.listData, render: (body) => list.renderList(body)},
		{id: 'topology', label: () => tr('Map'), fetch: fetchGraph, data: () => S.graph, render: renderTopology},
		// the lists to look through and check: what changed, what the monitoring misses and what is free
		{id: 'report', label: () => tr('Changes & inventory'), views: [
			{id: 'changes', label: () => tr('Change history'), desc: () => tr('Cabling changes and new devices, newest first'),
				pro: true, ...proTab('changes')},
			{id: 'unused', label: () => tr('Unused ports'), desc: () => tr('Ports not used for a long time'), pro: true,
				...proTab('unused')},
			{id: 'discover', label: () => tr('Network devices not in Zabbix'),
				desc: () => tr('Switches and routers found by LLDP / CDP'), fetch: () => find.fetchDiscover(),
				data: () => S.find.disc, render: (body) => find.renderDiscover(body),
				hint: () => tr('Filter by host name / IP')}
		]}
	];
	// tabs of an older version: the tab (and view) that has what they showed now (Find: the search of the toolbar)
	const OLD_TABS = {find: ['face'], history: ['report', 'changes'], unused: ['report', 'unused'],
		changes: ['report', 'changes'], newdevices: ['report', 'changes'], inventory: ['report', 'discover']};
	// the tab stored (that of an older version: the tab and view it is now; one that no longer exists: the first)
	function storedTab() {
		const t = localStorage.getItem('linklens.tab') || 'face';
		if (!Object.prototype.hasOwnProperty.call(OLD_TABS, t)) return TABS.some((x) => x.id === t) ? t : TABS[0].id;
		const [tab, view] = OLD_TABS[t];
		localStorage.setItem('linklens.tab', tab);
		if (view) localStorage.setItem('linklens.view.' + tab, view);
		return tab;
	}
	// the tab shown (a tab stored by another version that no longer exists: the first one)
	const currentTab = () => TABS.find((t) => t.id === S.tab) || TABS[0];
	// a Pro tab / view in the free edition: its Pro notice is shown instead
	const tabLocked = (tab) => !!tab.pro && !isPro();
	// the view shown of a tab: the one chosen, by default the first that is not locked; the tab itself without views
	const currentView = (tab) => !tab.views ? tab
		: tab.views.find((v) => v.id === S.view[tab.id]) || tab.views.find((v) => !tabLocked(v)) || tab.views[0];
	const viewLocked = (tab) => tabLocked(tab) || tabLocked(currentView(tab));

	// data of the current tab. full: everything the tab shows (the first load, a refresh); else what a change of the
	// page, the sorting or a filter of the tab asks again (a tab may keep what such a change does not touch)
	function fetchView(full) {
		const tab = currentTab();
		return viewLocked(tab) ? Promise.resolve() : currentView(tab).fetch(full);
	}

	// the button Refresh: also under a text selected in the table (typingIn())
	function refreshNow() {
		S.find.disc = null;
		S.selectedAt = 0;
		load();
	}

	// auto refresh / refresh button: the summary and the current tab (S.loading until it has drawn them)
	function load() {
		const loading = S.loading = loadAll();
		loading.finally(() => { if (S.loading === loading) S.loading = null; });
		return loading;
	}

	async function loadAll() {
		const seq = ++S.fetchSeq;
		setStatus(tr('Loading...'));
		try {
			if (S.cfg.demoData) {
				S.model = typeof S.cfg.demoData === 'function' ? await S.cfg.demoData() : S.cfg.demoData;
			}
			const [summary] = await Promise.all([api('summary'), fetchView(true)]);
			if (seq !== S.fetchSeq) return;
			S.summary = summary;
			setStatus('');
			render(true);
		}
		catch (e) {
			// (not over what a newer request has shown)
			if (seq === S.fetchSeq) setStatus((tr('Error:') + ' ') + e.message, true);
		}
		finally {
			scheduleRefresh();
		}
	}

	// page / filter / sort / tab change: only the data of the current tab, then draw (default: render). draw fills
	// the table it was made for: when the body was built again meanwhile (a refresh that ended first), render instead
	async function reloadView(draw) {
		const seq = ++S.seq.view, built = S.bodyBuilt;
		setStatus(tr('Loading...'));
		try {
			await fetchView(false);
			if (seq !== S.seq.view) return;
			setStatus('');
			(draw && built === S.bodyBuilt ? draw : render)();
		}
		catch (e) {
			if (seq === S.seq.view) setStatus((tr('Error:') + ' ') + e.message, true);
		}
	}

	// The automatic refresh waits while the page is not shown (another tab of the browser, a minimized window): the
	// one that came due then is made when the page is shown again (buildShell()).
	function scheduleRefresh() {
		clearTimeout(S.timer);
		S.refreshDue = false;
		if (S.refresh > 0) S.timer = setTimeout(autoRefresh, S.refresh * 1000);
	}

	function autoRefresh() {
		if (document.hidden) S.refreshDue = true;
		else load();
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
		watchTyping(S.root);
		document.addEventListener('visibilitychange', () => {
			if (document.hidden || !S.refreshDue) return;
			S.refreshDue = false;  // asked once, also when the page is hidden and shown again before the answer
			load();
		});
		const tb = el('div', {class: 'pm-toolbar'});
		// below the tabs, always shown: what the page shows, narrowed in order (the host groups / hosts of the
		// Zabbix form, none on the demo page, then the one search box of every tab); the panel of the lookup of the
		// search box opens below it
		const panel = el('div', {class: 'pm-search-panel pm-find-sec', id: 'pm-search-panel', hidden: ''});
		const bar = el('div', {class: 'pm-scope'});
		const scope = scopeFilter();
		if (scope) bar.appendChild(scope);
		bar.appendChild(find.searchTool(panel).form);
		tb.appendChild(tabButtons());
		tb.appendChild(el('span', {class: 'pm-status'}));  // "Loading..." / errors only; pushes the rest to the right
		const auto = el('label', {class: 'pm-field'}, esc(tr('Auto refresh')));
		auto.appendChild(refreshSelect());
		tb.appendChild(auto);
		// the button asks everything again, also the network devices not in Zabbix (the auto refresh leaves those and
		// what is checked in them as they are)
		tb.appendChild(el('button', {type: 'button', class: 'pm-btn', onclick: refreshNow},
			esc(tr('Refresh'))));
		S.root.appendChild(tb);
		S.root.appendChild(bar);
		S.root.appendChild(panel);
		S.root.appendChild(el('div', {class: 'pm-summary'}));
		S.root.appendChild(el('div', {class: 'pm-notice', role: 'status'}));  // host limit exceeded
		S.root.appendChild(el('div', {class: 'pm-body'}));
		tips.mount();
	}

	// What tells that a field of the body is in use (typingIn()) or that a pointer is down (renderHeld()): a refresh
	// does not build the body again under either
	function watchTyping(root) {
		// a text being composed (IME) is in no value yet: the body is not built again under it (render())
		root.addEventListener('compositionstart', () => { S.composing = true; });
		root.addEventListener('compositionend', () => {
			S.composing = false;
			renderHeld();  // after the field has the text (its input event)
		});
		// a text field of the body in use (typingIn()): the refresh it held up comes when the user is done with it
		const typed = (e) => {
			if (e.type === 'pointerdown') S.pointerDownAt = Date.now();
			if (e.target !== S.typedIn && !(e.target.matches && e.target.matches(TEXT_FIELD))) return;
			S.typedIn = e.target;
			S.typedAt = Date.now();
		};
		['keydown', 'input', 'pointerdown'].forEach((type) => root.addEventListener(type, typed, true));
		// released anywhere; the click, if the release makes one, has been handled when renderHeld() looks
		['pointerup', 'pointercancel'].forEach((type) => window.addEventListener(type, () => {
			if (!S.pointerDownAt) return;
			S.pointerDownAt = 0;
			renderHeld();
		}, true));
		document.addEventListener('selectionchange', () => { S.selectedAt = Date.now(); });  // typingIn()
		window.addEventListener('focus', () => renderHeld());  // back in the window (renderHeld() waits for that)
		root.addEventListener('focusout', (e) => {
			if (e.target !== S.typedIn) return;
			// on to another control of the body (Tab, or the button of the form pressed): that one is in use now
			const next = e.relatedTarget;
			if (next && root.querySelector('.pm-body').contains(next)) {
				S.typedIn = next;
				S.typedAt = Date.now();
				return;
			}
			renderHeld();
		});
	}

	// the tabs of the page (TABS), the one shown selected
	function tabButtons() {
		const tabs = el('div', {class: 'pm-seg pm-tabs', role: 'tablist', onkeydown: tabKeys});
		TABS.forEach((tab) => {
			tabs.appendChild(el('button', {type: 'button', role: 'tab', 'data-tab': tab.id, class: S.tab === tab.id ? 'active' : '',
				'aria-selected': String(S.tab === tab.id), tabindex: S.tab === tab.id ? '0' : '-1',
				onclick: () => {
					S.tab = tab.id;
					S.csvMenu = null;	// the CSV menu of the port list: not open again when it is shown again
					if (S.pro) S.pro.closeGenerate();	// a dialog of the Pro features that belongs to the tab left
					localStorage.setItem('linklens.tab', tab.id);
					updateTabs(); render(); reloadView();
				}}, tabHtml(tab)));
		});
		return tabs;
	}

	// the choice of the automatic refresh: its periods, the one in use selected
	function refreshSelect() {
		const refresh = el('select', {class: 'pm-refresh',
			onchange: (e) => { S.refresh = +e.target.value; localStorage.setItem('linklens.refresh', S.refresh);
				scheduleRefresh(); }});
		const periods = {0: tr('No auto refresh'), 30: tr('30 sec'), 60: tr('1 min'), 300: tr('5 min')};
		REFRESH_PERIODS.forEach((v) => {
			const o = el('option', {value: v}, esc(periods[v]));
			if (v === S.refresh) o.selected = true;
			refresh.appendChild(o);
		});
		return refresh;
	}

	// a tab list (role tablist, a row): left / right (and Home / End) choose the tab next to the focused one, Tab goes on
	function tabKeys(e) {
		const all = [...e.currentTarget.querySelectorAll('[role=tab]')], i = all.indexOf(document.activeElement);
		const to = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: all.length - 1}[e.key];
		if (i < 0 || to == null) return;
		e.preventDefault();
		const b = all[(to + all.length) % all.length];
		b.focus();
		b.click();
	}

	// the label of a tab / view and the Pro badge (of a locked one)
	const tabHtml = (x, badge = tabLocked(x)) => esc(x.label()) + (badge ? PRO_BADGE : '');

	// the tab selected, and the labels of the tabs and views
	function updateTabs() {
		S.root.querySelectorAll('.pm-tabs button').forEach((b) => {
			const on = b.dataset.tab === S.tab;
			b.classList.toggle('active', on);
			b.setAttribute('aria-selected', String(on));
			b.tabIndex = on ? 0 : -1;
			b.innerHTML = tabHtml(TABS.find((t) => t.id === b.dataset.tab));
		});
		const tab = currentTab();
		S.root.querySelectorAll('.pm-views button').forEach((b) => {
			const v = (tab.views || []).find((x) => x.id === b.dataset.view);
			if (v) b.innerHTML = viewHtml(v);
		});
	}

	// a view of the tab Changes & inventory: its name and Pro badge (what it shows: its tooltip and the line of the view
	// shown)
	const viewHtml = (v) => `<span class="pm-view-name">${tabHtml(v)}</span>`;

	// the views of a tab: a row of tabs above the view, which has the whole width; at its right what the view shown
	// lists
	function viewNav(tab) {
		const cur = currentView(tab);
		const bar = el('div', {class: 'pm-views-bar'});
		const nav = el('div', {class: 'pm-views', role: 'tablist', 'aria-label': tab.label(), onkeydown: tabKeys});
		tab.views.forEach((v) => {
			const on = v === cur;
			nav.appendChild(el('button', {type: 'button', role: 'tab', 'data-view': v.id, class: on ? 'active' : '',
				id: 'pm-view-' + v.id, 'aria-controls': 'pm-view-panel', 'aria-selected': String(on), tabindex: on ? '0' : '-1',
				title: v.desc(),
				onclick: () => {
					if (v === currentView(tab)) return;
					S.view[tab.id] = v.id;
					localStorage.setItem('linklens.view.' + tab.id, v.id);
					render(); reloadView();
				}}, viewHtml(v)));
		});
		bar.appendChild(nav);
		bar.appendChild(el('span', {class: 'pm-view-desc'}, esc(cur.desc())));
		return bar;
	}

	// Fields the user types in: a date half typed and an open date picker are in no value that could be put back.
	const TEXT_FIELD = 'textarea, input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit])';
	// such a field counts as in use this long after the last key or click in it (ms): a field that only has the
	// focus does not hold up the refresh. The same for the control the user goes to from the field (S.typedIn).
	const TYPING_IDLE_MS = 15000;

	// ms for which the field or control of the body that has the focus is still in use, 0: none is
	function typingIn(body) {
		const field = document.activeElement, selection = document.getSelection();
		const typed = field && field === S.typedIn && body.contains(field) ? S.typedAt : 0;
		// a text selected in the body, to be copied, is not taken away either
		const selected = selection && !selection.isCollapsed && body.contains(selection.anchorNode) ? S.selectedAt : 0;
		return Math.max(0, Math.max(typed, selected) + TYPING_IDLE_MS - Date.now());
	}

	// a pointer down for longer is no click any more, or its release was not told (a context menu) (ms)
	const PRESS_MAX_MS = 10000;
	const PRESS_POLL_MS = 250;

	// The refresh held up by a field in use (render()), once the events at hand are handled. Not while a pointer is
	// down: the body built again between press and release would take the click from the button under the pointer.
	// Not while the window is without focus, unless away: the field still is where the user will type on (away:
	// the field has been left alone for TYPING_IDLE_MS).
	function renderHeld(away) {
		clearTimeout(S.heldTimer);
		S.heldTimer = setTimeout(() => {
			if (!S.renderDue || S.composing) return;
			if (S.pointerDownAt && Date.now() - S.pointerDownAt < PRESS_MAX_MS) {
				S.heldTimer = setTimeout(() => renderHeld(away), PRESS_POLL_MS);
				return;
			}
			if (away || document.hasFocus()) render(true);
		}, 0);
	}

	// The summary and the body of the tab from the data read. background: by the automatic refresh, which does not
	// build the body again under a field the user is typing in: then when the field is left, or left alone.
	function render(background) {
		renderSummary();
		updateQueryHint();
		const body = S.root.querySelector('.pm-body');
		if (S.tab === 'topology' && S.graph && window.LinkLensMap && window.LinkLensMap.isActive()) {
			window.LinkLensMap.setData(S.graph);   // keep editor state (selection, unsaved edits) on refresh
			return;
		}
		// network devices not in Zabbix: the auto refresh does not ask them again, and what the user has checked stays
		// (drawn again for another text of the search box, and when they were asked again: the button Refresh)
		const disc = body.querySelector('.pm-find-discover');
		if (S.tab === 'report' && currentView(currentTab()).id === 'discover' && disc && disc.dataset.q === S.query &&
			disc.pmDrawn === S.find.disc) return;
		if (S.composing && body.contains(document.activeElement)) {
			S.renderDue = true;
			return;
		}
		clearTimeout(S.typingTimer);
		const typing = background === true ? typingIn(body) : 0;
		if (typing) {
			S.renderDue = true;
			S.typingTimer = setTimeout(() => renderHeld(true), typing);
			return;
		}
		S.renderDue = false;
		// the control focused in the body (keyboard) keeps the focus over the rebuild
		const focused = focusKey(body);
		S.bodyBuilt++;
		const shown = S.tab + '/' + currentView(currentTab()).id;
		table.keepScroll(body, shown === S.bodyShown, () => {
			body.innerHTML = '';
			renderBody(body);
		});
		S.bodyShown = shown;
		const again = focused && document.activeElement === document.body ? body.querySelector(focused) : null;
		if (again) again.focus({preventScroll: true});
	}

	// the selector of the control focused in the body, by what the views tell their controls by (view buttons, check
	// boxes and columns of the port list, fields of the reports); null: none, or another element
	const FOCUS_KEYS = ['view', 'f', 'sort', 'h', 'kind', 'u'];
	function focusKey(body) {
		const field = document.activeElement;
		const key = field && body.contains(field) ? FOCUS_KEYS.find((k) => field.dataset[k]) : null;
		return key ? `${field.tagName.toLowerCase()}[data-${key}="${CSS.escape(field.dataset[key])}"]` : null;
	}

	function renderBody(body) {
		if (S.summary && !S.summary.devices) {
			body.appendChild(el('div', {class: 'pm-empty'},
				esc(tr('No target hosts. Select hosts linked to the template "LinkLens LLDP by SNMP".'))));
			return;
		}
		const tab = currentTab(), view = currentView(tab);
		let box = body;
		if (tab.views) {
			body.appendChild(viewNav(tab));
			box = el('div', {class: 'pm-report-view', id: 'pm-view-panel', role: 'tabpanel', 'aria-labelledby': 'pm-view-' + view.id});
			body.appendChild(box);
		}
		if (viewLocked(tab)) box.appendChild(proNotice());
		else if (!view.data()) box.appendChild(el('div', {class: 'pm-empty'}, esc(tr('Loading...'))));
		else view.render(box);
	}

	// counts of the whole scope (server: per-host statistics); neighbors not in Zabbix are known from the map data
	function renderSummary() {
		const s = S.summary, box = S.root.querySelector('.pm-summary');
		const g = S.tab === 'topology' ? S.graph : null;
		if (!s) { box.innerHTML = ''; return; }
		const ext = g ? g.nodes.filter((n) => n.kind === 'ext').length : null;
		// links whose ends differ in speed or duplex (LinkLensRepository::mismatch())
		const mis = g ? g.links.filter((l) => l.mismatch).length : 0;
		box.innerHTML =
			`<span>${countHtml('{n} devices', s.devices)}</span><span>${countHtml('{n} ports', s.ports)}</span>` +
			`<span class="pm-c-up">${countHtml('{n} link up', s.up)}</span><span class="pm-c-down">${countHtml('{n} link down', s.down)}</span>` +
			`<span class="pm-c-nbr">${countHtml('{n} LLDP connections', s.nbr_ports)}</span>` +
			(ext != null ? `<span>${countHtml('{n} neighbors not in Zabbix', ext)}</span>` : '') +
			(mis ? `<span class="pm-c-warn" title="${esc(tr('The two ends differ in speed or duplex'))}">` +
				`${countHtml('{n} mismatched links', mis)}</span>` : '') +
			(s.problems ? `<span class="pm-c-prob">${countHtml('{n} problems', s.problems)}</span>` : '');
		const notice = S.root.querySelector('.pm-notice');
		notice.textContent = g && g.truncated
			? tr('Only the first {n} hosts are shown. Narrow down the hosts with the host group / host filter.', {n: g.limit})
			: '';
		notice.style.display = g && g.truncated ? 'block' : 'none';
	}

	// ------------------------------------------------------------------ topology
	function mapCtx() {
		const scope = scopeParams();
		return {
			data: S.graph, cfg: S.cfg, scope,
			api: (view, params) => api(view, params),  // e.g. ports of a host (binding a line to a port)
			reload: () => reloadView(),               // after binding a line: metrics of that port
			scopeKey: scope.groupids.join(',') + '|' + scope.hostids.join(','),
			scopeLabel: S.cfg.scope_label || '',
			// devices searched with the search box of the toolbar, not one of the map's own
			search: false, onFind: showFound,
			helpers: {esc, fmtBps, fmtPct, fmtSpeed, showTip: tips.showTip, hideTip: tips.hideTip, pinTip: tips.pinTip,
				unpinTip: tips.unpinTip, jumpToHost: face.jumpToHost, zbxUrl,
				deviceLabel: face.deviceLabel, poeText, poeSourceText,
				// the data of the Excel workbook (Pro): the devices in scope with their ports
				workbookData: S.pro ? S.pro.workbookData : null,
				// "Generate Zabbix maps" in the "Export" menu of the map: users allowed to create and edit maps (marked
				// "Pro" and grayed out in the free edition: nothing to run), not in the demo page unless it asks for it
				generate: S.cfg.can_edit_maps && !S.cfg.demoData || S.cfg.demoGenerate ? (S.pro ? S.pro.openGenerate : () => {}) : null}
		};
	}

	// free edition: what a Pro feature would show ("Load CSV to compare")
	function proNotice() {
		const box = el('div', {class: 'pm-pro'});
		box.appendChild(el('div', {class: 'pm-pro-title'}, esc(tr('This feature is available in LinkLens Pro.'))));
		box.appendChild(el('div', null, esc(tr('Zabbix map generation, JSON export and import of map layouts, CSV export of the port list, comparison with a previous CSV, the cabling change history, the unused port inventory and the detection of new devices are available in LinkLens Pro.'))));
		if (/^https:\/\//.test(S.cfg.pro_url || '')) {
			const p = el('div', {class: 'pm-pro-link'});
			p.appendChild(el('a', {href: S.cfg.pro_url, target: '_blank', rel: 'noopener'}, esc(tr('Learn more about LinkLens Pro'))));
			box.appendChild(p);
		}
		return box;
	}

	function renderTopology(body) {
		if (!window.LinkLensMap) {
			body.appendChild(el('div', {class: 'pm-empty'}, esc(tr('linklens_map.js is not loaded'))));
			return;
		}
		// the map empties the element it is mounted in: its own
		const holder = el('div', {class: 'pm-map-holder'});
		body.appendChild(holder);
		window.LinkLensMap.mount(holder, mapCtx());
		window.LinkLensMap.find(S.query);
	}

	// how many devices of the map match the search box (null: none searched) and the one centered by Enter (at: from
	// 0, -1 none), next to the box
	function showFound(n, at) {
		const span = S.queryInput && S.queryInput.parentElement.querySelector('.pm-query-n');
		const text = n == null || S.tab !== 'topology' ? '' : (n && at >= 0 ? at + 1 + ' / ' : '') + n;  // as the map's own box
		if (!span || span.textContent === text) return;  // the map asks on every hover
		span.textContent = text;
		span.classList.toggle('pm-error', n === 0);
	}

	// nothing of the tab matches the search box: the message and, for a text, the button that looks up where a device
	// with it is connected (a MAC address / IP address of a PC is in no switch's name), as the suggestion of the box
	function noMatch(msg) {
		const box = el('div', {class: 'pm-empty'}, msg ? esc(msg) : '');
		// not again for the text looked up last (its answer is in the panel above)
		if (!S.query || !S.lookup || S.query === S.find.q) return box;
		const btn = el('button', {type: 'button', class: 'pm-btn pm-lookup-btn'});
		btn.innerHTML = lookupHtml(S.query);
		btn.addEventListener('click', () => { btn.remove(); S.lookup(); });
		box.appendChild(btn);
		return box;
	}

	// the text of the search box narrows every tab (each asks the server again with it when shown), the tab shown at
	// once; typed: from the box, else (set by a view of the page) the box shows it
	function setQuery(q, typed) {
		if (q === S.query) return;
		applyQuery(q, typed);
		if (S.tab === 'topology') {
			if (window.LinkLensMap && window.LinkLensMap.isActive()) window.LinkLensMap.find(q);
			return;
		}
		if (queryHint()) reloadView();  // a view the text does not narrow (Changes & inventory: devices not in Zabbix): not asked again
	}

	// the text of the search box, kept by every tab (first page again, no jump to a device pending); nothing asked.
	// The answers on their way were asked with the text before: dropped
	function applyQuery(q, typed) {
		S.query = q;
		S.seq.face++;
		S.seq.list++;
		if (!typed && S.queryInput) {
			S.queryInput.value = q;
			S.syncSearch();
		}
		S.face.q = q;
		S.face.page = 0;
		S.face.focus = null;
		S.listFilter.q = q;
		S.listPage.page = 0;
		if (S.pro) S.pro.setQuery(q);
	}

	// what the search box narrows on the tab or view shown ('': nothing, e.g. a locked Pro view)
	function queryHint() {
		const tab = currentTab(), view = tab.views ? currentView(tab) : null;
		const hint = {face: () => tr('Filter by host name / IP'),
			list: () => tr('Filter (host / port / description / neighbor / IP)'),
			topology: () => tr('Find a device (name / IP)')}[tab.id];
		if (hint) return hint();
		if (!view || viewLocked(tab)) return '';
		return view.hint ? view.hint() : (S.pro && S.pro.queryHint(view.id)) || '';
	}

	// what the search box narrows on the tab shown (its placeholder); the lookup of its button in the title
	function updateQueryHint() {
		const input = S.queryInput;
		if (!input) return;
		const text = queryHint() || tr('MAC address, IP address or host name');
		input.placeholder = text;
		input.title = text;
		input.setAttribute('aria-label', text);
		if (S.tab !== 'topology') showFound(null);
	}

	// a change of the host groups / hosts applied this long after the last one (ms)
	const SCOPE_DELAY_MS = 400;

	// the host group / host filter of the page (the Zabbix form above the app; none on the demo page), in the bar
	// below the tabs. A change of its multiselects (jQuery 'change' of Zabbix) applies at once, without a page reload
	// (setScope); no buttons Apply / Reset: a host group or host is removed with its own ×.
	function scopeFilter() {
		const form = document.querySelector('form[name="linklens_filter"]');
		if (!form) return null;
		form.addEventListener('submit', (e) => e.preventDefault());	// Enter in a multiselect: nothing to submit
		// a URL of the form (filter_set=1&groupids[]=...: an older version, a bookmark) would set the profile again
		// on a reload: the page's own address instead
		if (/[?&](filter_set|filter_rst|groupids|hostids)/.test(location.search)) {
			history.replaceState(history.state, '', location.pathname + '?action=linklens.view' + location.hash);
		}
		const $ = window.jQuery;
		const ms = (id) => ($ && $('#' + id).length && $('#' + id).data('multiSelect') ? $('#' + id) : null);
		const groups = ms('groupids_'), hosts = ms('hostids_');
		const chosen = (m) => (m ? m.multiSelect('getData') : []);
		let timer = null;
		const apply = () => {
			const g = chosen(groups), h = chosen(hosts);
			setScope(g.map((x) => x.id), h.map((x) => x.id), (g.length ? g : h).map((x) => x.name).join(', '));
		};
		// several picked one after another (or all of a popup): asked once
		[groups, hosts].forEach((m) => m && m.on('change', () => { clearTimeout(timer); timer = setTimeout(apply, SCOPE_DELAY_MS); }));
		return form;
	}

	// the host groups / hosts the page shows (ids as the server sends them: strings): kept in the user's profile, as
	// the form did (filter_set=1, no ids: none); the data of every tab asked again, the map mounted again (its
	// layout is remembered per scope)
	function setScope(groupids, hostids, label) {
		const same = (a, b) => a.length === b.length && a.every((x, i) => String(x) === String(b[i]));
		if (same(groupids, S.cfg.groupids || []) && same(hostids, S.cfg.hostids || [])) return;
		S.cfg.groupids = groupids;
		S.cfg.hostids = hostids;
		S.cfg.scope_label = label;
		saveScope(groupids, hostids);
		S.face.page = 0;
		S.face.focus = null;
		S.listPage.page = 0;
		S.faceData = S.listData = S.graph = null;
		S.find.disc = null;
		S.find.result = '';
		S.resetLookup();
		// answers on their way are of the hosts shown before: dropped
		Object.keys(S.seq).forEach((k) => { S.seq[k]++; });
		if (S.pro && S.pro.reset) S.pro.reset();  // and the data of the Pro features
		S.root.querySelector('.pm-body').innerHTML = '';
		render();
		load();
	}

	// the saves run one after another, so that the profile ends with the hosts chosen last
	let scopeSaved = Promise.resolve();
	function saveScope(groupids, hostids) {
		scopeSaved = scopeSaved.then(async () => {
			try {
				const r = await request('linklens.view', {filter_set: 1, groupids, hostids});
				if (!r.ok) throw new Error('HTTP ' + r.status);
			}
			catch (e) {
				setStatus(tr('Error:') + ' ' + e.message, true);
			}
		});
	}

	// POST of an action that changes something (fd: its inputs), with its CSRF token: its answer; an error answer is
	// thrown
	async function postForm(action, fd) {
		const token = (S.cfg.csrf_tokens || {})[action];
		if (S.cfg.csrf_field && token) fd.append(S.cfg.csrf_field, token);
		return readJson(await fetch(zbxUrl(action), {method: 'POST', body: fd, credentials: 'same-origin'}));
	}

	// ------------------------------------------------------------------ the parts of the page
	// What the parts use of this page (page), and the parts: each is made once, here, with the page and the parts made
	// before it. Nothing above runs before init(), so the functions above may use them.
	const tips = window.LinkLensTips.create(S);
	const page = {S, tr, api, postForm, render, reloadView, setStatus, updateTabs, showTip: tips.showTip,
		hideTip: tips.hideTip, pinTip: tips.pinTip, isPinned: tips.isPinned, setQuery, applyQuery, updateQueryHint,
		noMatch, isPro, proNotice, PRO_BADGE, FACE_PAGE_SIZES, LIST_PAGE_SIZES, CONN_PAGE_SIZES};
	const table = window.LinkLensTable.create(page);
	const face = window.LinkLensFace.create(page, table);
	const list = window.LinkLensList.create(page, table);
	const find = window.LinkLensFind.create(page, face);

	// ------------------------------------------------------------------ the Pro features (linklens_pro.js)
	// what LinkLensPro.page() uses of this page
	function proCore() {
		return {S, tr, esc, el, api, demo, render, reloadView, scopeParams, mapCtx, postForm, request, readJson, errorText,
			setStatus, setQuery: (q) => setQuery(q, false),
			latestUrl, zbxUrl, natCmp, fmtSpeed, fmtNum1, fmtPoe, fmtTime, vlanList, statusText, portState, findMsg, findTable,
			portLink, orDash, noMatch, pagedArea: table.pagedArea, storedSize: table.storedSize, listParams: list.listParams,
			listCell: list.listCell, findRequest: find.findRequest, bindPortLinks: find.bindPortLinks};
	}

	// helpers / face: also used by the dashboard widget "LinkLens map" (module/LinkLensMapWidget): the same formats and
	// front panel as this page (face.card: see hostCard; face.showPort: see showPortDetail)
	return {init, helpers: {esc, fmtBps, fmtPct, fmtSpeed, zbxUrl, deviceLabel: face.deviceLabel, poeText, poeSourceText},
		face: {card: face.hostCard, legend: face.legend, showPort: face.showPortDetail},
		_test: {rowsOfHost: list.rowsOfHost, request, fmtSpeed, S, demo, fmtNum1, load, pro: () => S.pro}};
})();
