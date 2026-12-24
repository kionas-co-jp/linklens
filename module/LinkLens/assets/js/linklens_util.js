// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - helpers of the module page (window.LinkLensUtil)
 * Formats of numbers and texts, elements, addresses of Zabbix pages, what is shown of a port, cells of the lists.
 * No state: each function answers from its arguments (and the translations). Used by linklens.js and its parts
 * (linklens_tips.js, linklens_table.js, linklens_face.js, linklens_list.js, linklens_find.js); loaded after
 * linklens_i18n.js.
 */
window.LinkLensUtil = (function () {
	'use strict';

	const tr = (msgid, params) => window.LinkLensI18n.tr(msgid, params);

	// ------------------------------------------------------------------ text and numbers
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

	const pad2 = (n) => String(n).padStart(2, '0');
	// "YYYY-MM-DD HH:MM:SS" in the time zone of the browser (the times the server sends as text are in that of the
	// Zabbix user)
	const fmtTime = (clock) => {
		const d = new Date(clock * 1000);
		return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
	};

	// a text with its number {n} in bold, as HTML (the translation itself is escaped)
	const countHtml = (msgid, n) => esc(tr(msgid, {n: `<b>${n}</b>`})).replace('&lt;b&gt;', '<b>').replace('&lt;/b&gt;', '</b>');

	// ------------------------------------------------------------------ elements
	const SVGNS = 'http://www.w3.org/2000/svg';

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

	// ------------------------------------------------------------------ addresses of Zabbix pages
	function zbxUrl(action, params) {
		const q = new URLSearchParams({action});
		for (const k in params || {}) {
			const v = params[k];
			if (Array.isArray(v)) v.forEach((x) => q.append(k + '[]', x));
			else q.append(k, v);
		}
		return 'zabbix.php?' + q.toString();
	}

	const latestUrl = (hostid) => zbxUrl('latest.view', {hostids: [hostid], filter_set: 1});
	const graphUrl = (ids) => 'history.php?' + ids.map((i) => 'itemids[]=' + encodeURIComponent(i)).join('&') +
		'&action=showgraph';

	// ------------------------------------------------------------------ ports: state, traffic, neighbors, VLANs
	const STATUS = {1: 'up', 2: 'down', 3: 'testing', 4: 'unknown', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown'};

	const statusText = (v) => STATUS[v] || (v == null ? '' : String(v));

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

	function utilBar(u) {
		if (u == null) return '';
		return `<span class="pm-ubar"><span style="width:${Math.min(100, u).toFixed(1)}%;background:${utilColor(u)}"></span></span>`;
	}

	// a neighbor: its name and its port (the description of the port when its ID is a MAC address, or when it has none)
	function nbrText(n) {
		const port = (n.port_subtype === 3 && n.port_desc ? n.port_desc : n.port_id) || n.port_desc;
		return esc(n.sysname || n.chassis_id) + (port ? ' <span class="pm-dim">(' + esc(port) + ')</span>' : '');
	}

	// tagged VLANs from the template: "10,20,30-40"; "" = none, null = not provided by the device
	function vlanList(s) {
		return s ? String(s).replace(/,/g, ', ') : '';
	}

	// ---- port details (template 7.0-11): link aggregation, duplex, spanning tree state, PoE, optical levels; a field
	// is null / absent when the device does not report it. p: a port or a row of the port list (the same fields).
	// a number with at most one decimal, without a trailing ".0"; a half away from zero (LinkLensViews::fmtNumber)
	const fmtNum1 = (v) => (v == null || v === '' ? '' : String(Math.sign(+v) * Math.round(Math.abs(+v) * 10) / 10 || 0));
	// PoE as text: the state, with the power when the device reports it ("delivering 6.3W"): LinkLensViews::fmtPoe
	const fmtPoe = (poe) => (poe && typeof poe.status === 'string'
		? poe.status + (poe.watts != null ? ' ' + fmtNum1(poe.watts) + 'W' : '') : '');
	// the PoE power of a device (template 7.0-19: PortDetails::poe()): "PoE 703 / 1110 W (63%)", of one power source
	// "PSE 2: 703 / 740 W (95%)" (with its state when it is off or faulty)
	const poeText = (p) => `PoE ${fmtNum1(p.used)} / ${fmtNum1(p.power)} W (${fmtNum1(poeShare(p.used, p.power))}%)`;
	const poeSourceText = (x) => `PSE ${x.group}: ${fmtNum1(x.used)} / ${fmtNum1(x.power)} W (${fmtNum1(x.pct)}%)` +
		(poeDown(x) ? ' ' + x.status : '');
	const poeShare = (used, power) => (power > 0 ? Math.round(used * 1000 / power) / 10 : 0);
	// a power source that is off or faulty (a device that does not report the state: "unknown")
	const poeDown = (x) => x.status === 'off' || x.status === 'faulty';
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

	// ------------------------------------------------------------------ cells and tables of the lists
	const DASH = '<span class="pm-dim">-</span>';
	// a cell: html (default: v escaped), a dash when v is empty
	const orDash = (v, html) => (v == null || v === '' ? DASH : (html || esc(v)));
	// a host name (escaped) that a narrow cell breaks after a dot only, not at a hyphen ("core-" / "sw01.example.local");
	// the text copied stays the same
	const hostName = (s) => String(s).replace(/\.(?=.)/g, '.\n').split('\n')
		.map((seg) => `<span class="pm-nw">${esc(seg)}</span>`).join('<wbr>');

	const th = (t) => `<th>${esc(t)}</th>`;
	// a line of text (escaped here) above or instead of a table of the tab; warn: shown as a warning
	const findMsg = (text, warn) => `<div class="pm-find-msg${warn ? ' pm-find-warn' : ''}">${esc(text)}</div>`;
	const errorDiv = (text) => `<div class="pm-error">${esc(text)}</div>`;
	// a table of the tab: the headers (text) and the rows (HTML, one <tr> each)
	const findTable = (head, rows) => '<div class="pm-table-wrap"><table class="pm-table pm-find-table"><thead><tr>' +
		head.map(th).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
	const portLink = (hostid, ifindex, text) =>
		`<a href="#" data-port="${esc(hostid)}:${ifindex == null ? '' : esc(ifindex)}">${esc(text)}</a>`;

	// ------------------------------------------------------------------ icons
	// icons of the search box: a magnifier in the box, a plug before the lookup it offers
	const ICON_SEARCH = '<svg class="pm-search-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">' +
		'<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>';
	const ICON_PLUG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">' +
		'<path d="M5 1.5v3M11 1.5v3M3.5 4.5h9v3a4.5 4.5 0 0 1-9 0zM8 12v2.5"/></svg>';
	// the lookup of the text q of the search box as it is offered (the suggestion of the box, the button of a tab
	// where nothing matches) and as the title of its results
	const lookupHtml = (q) => ICON_PLUG + `<span>${esc(tr('Where is a device connected?'))}</span><b>${esc(q)}</b>`;

	return {esc, natCmp, fmtBps, fmtSpeed, fmtPct, portUtil, utilColor, portState, portNumber, el, svg, zbxUrl,
		latestUrl, graphUrl, countHtml, nbrText, vlanList, fmtNum1, fmtPoe, poeText, poeSourceText, poeDown,
		hasXcvr, detailPairs, detailText, detailBadges, DASH, orDash, hostName, utilBar, statusText, findMsg,
		errorDiv, findTable, portLink, th, ICON_SEARCH, lookupHtml, fmtTime};
})();
