// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the tab "Port list" of the module page (window.LinkLensList)
 * The rows of the ports (the same as LinkLensViews.php makes them: the demo page and the CSV comparison use them),
 * the filters, the sorting and the CSV menu. The server sends one page of rows (view "list").
 * LinkLensList.create(page, table): made once by linklens.js (page: what the parts use of the page, see the end of
 * that file; table: LinkLensTable).
 */
window.LinkLensList = {create: function (page, table) {
	'use strict';

	const {detailBadges, detailText, el, esc, fmtBps, fmtPct, fmtPoe, fmtSpeed, hostName, latestUrl, natCmp,
		portState, portUtil, statusText, utilBar, vlanList} = window.LinkLensUtil;
	const {api, isPro, LIST_PAGE_SIZES, noMatch, PRO_BADGE, proNotice, reloadView, S, tr} = page;
	const {pagedArea} = table;

	// ------------------------------------------------------------------ the request of a page of rows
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
		// the page the server sent (the one asked, its last one at most). With a comparison with a CSV (Pro) the page
		// asked stays: the pages after the last one of the server have the rows removed since the CSV
		if (!(S.pro && S.pro.list.comparing())) S.listPage.page = d.page;
		S.listData = d;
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
		const info = S.pro ? body.appendChild(el('div', {class: 'pm-info-bar pm-info-note pm-diff-info'})) : null;
		const area = pagedArea(body, ctl);

		function drawTable() {
			// a comparison with a CSV (Pro: linklens_pro.js) marks the rows and cells changed since the CSV and adds the
			// rows removed since then after the server's, paged with them
			const d = S.listData, pg = S.listPage, cmp = S.pro && S.pro.list.comparison(d, pg);
			if (info) S.pro.list.info(info);
			// the header sorted by with the keyboard keeps the focus
			const sorted = area.wrap.contains(document.activeElement) ? document.activeElement.dataset.sort : null;
			area.wrap.innerHTML = listTableHtml(listColumns(), cmp ? cmp.rows : d.rows, cmp) +
				`<div class="pm-dim pm-count">${esc(tr('{n} rows', {n: d.total}))}</div>`;
			const head = sorted && area.wrap.querySelector(`th[data-sort="${CSS.escape(sorted)}"]`);
			if (head) head.focus();
			if (!d.total && S.query && S.query !== S.find.q) area.wrap.appendChild(noMatch(''));
			area.pagers(cmp ? cmp.total : d.total, pg, LIST_PAGE_SIZES, 'linklens.list.size', drawTable);
			bindListSort(area.wrap, refresh);
		}
		drawTable();
	}

	// filters and CSV buttons of the port list (its text: the search box of the toolbar)
	function listControls(f, body) {
		const ctl = el('div', {class: 'pm-list-ctl'});
		ctl.innerHTML =
			`<label><input type="checkbox" data-f="physical" ${f.physical ? 'checked' : ''}> ${esc(tr('Physical ports only'))}</label>` +
			`<label><input type="checkbox" data-f="connected" ${f.connected ? 'checked' : ''}> ${esc(tr('With LLDP neighbor only'))}</label>` +
			`<label><input type="checkbox" data-f="down" ${f.down ? 'checked' : ''}> ${esc(tr('Link down only'))}</label>` +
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
		'CSV' + (S.pro && S.pro.list.comparing() ? '<span class="pm-menu-dot" aria-hidden="true"></span>' : '') + window.LinkLensMap.CARET);
		box.appendChild(btn);
		ctl.appendChild(box);
		const pro = S.pro && S.pro.list.csvMenu(ctl);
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

	// filter check boxes of the port list: from the first page again
	function bindListFilters(ctl, f, refresh) {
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

	// the header of a column of the port list: sorts by it (click, Enter or the space bar: bindListSort()); the
	// column sorted by marked
	function listHeadHtml(k, text) {
		const dir = S.sort && S.sort.key === k ? S.sort.dir : 0;
		return `<th data-sort="${k}" tabindex="0" aria-sort="${dir > 0 ? 'ascending' : dir < 0 ? 'descending' : 'none'}">` +
			`${esc(text)}${dir > 0 ? ' ▲' : dir < 0 ? ' ▼' : ''}</th>`;
	}

	// the port list table: the rows of the page (with a comparison: then its rows, cmp.extraRows())
	function listTableHtml(cols, rows, cmp) {
		return '<table class="pm-table pm-list"><thead><tr>' + cols.map(([k, t]) => listHeadHtml(k, t)).join('') +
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
		const sortBy = (k) => {
			S.sort = S.sort && S.sort.key === k ? (S.sort.dir > 0 ? {key: k, dir: -1} : null) : {key: k, dir: 1};
			S.listPage.page = 0;
			refresh();
		};
		wrap.querySelectorAll('th[data-sort]').forEach((th) => {
			th.addEventListener('click', () => sortBy(th.dataset.sort));
			th.addEventListener('keydown', (e) => {
				if (e.key !== 'Enter' && e.key !== ' ') return;
				e.preventDefault();  // the space bar would scroll the page
				sortBy(th.dataset.sort);
			});
		});
	}

	return {listParams, fetchList, rowsOfHost, searchText, sortValue, cmpValues, renderList, listCell};
}};
