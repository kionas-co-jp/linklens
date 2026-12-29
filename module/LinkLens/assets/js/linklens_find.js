// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the search of the module page (window.LinkLensFind)
 * The search box of the toolbar (where a device is connected: its results in the panel below the toolbar) and the
 * view "Network devices not in Zabbix" of the tab Changes & inventory, with the registration of those devices as
 * hosts. Asked only when the user does; what was found is kept (S.find) and drawn again when shown again. The auto
 * refresh leaves it as it is.
 * LinkLensFind.create(page, face): made once by linklens.js (page: what the parts use of the page, see the end of
 * that file; face: LinkLensFace).
 */
window.LinkLensFind = {create: function (page, face) {
	'use strict';

	const {DASH, el, errorDiv, esc, findMsg, findTable, ICON_SEARCH, latestUrl, lookupHtml, orDash,
		portLink, zbxUrl} = window.LinkLensUtil;
	const {api, isPro, noMatch, postForm, PRO_BADGE, render, S, setQuery, tr, updateQueryHint} = page;
	const {jumpToHost} = face;

	// ------------------------------------------------------------------ requests and links of the results
	// a request of the search or of the devices not in Zabbix: draw(answer), or the error, in box; an older answer
	// that arrives late is dropped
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

	// links "data-port" (hostid:ifindex) of the results: the front panel of the switch with the port selected
	function bindPortLinks(box) {
		box.querySelectorAll('a[data-port]').forEach((a) => a.addEventListener('click', (e) => {
			e.preventDefault();
			const [hostid, ifindex] = a.dataset.port.split(':');
			S.selected = ifindex === '' ? null : {hostid, ifindex: +ifindex};
			jumpToHost(hostid);
		}));
	}

	// ------------------------------------------------------------------ the search box of the toolbar
	// ---- the one search box of the page (toolbar, every tab). Typing narrows what the tab shows (the devices of the
	// front panel, the rows of the port list and of the reports, the devices of the map: setQuery). While the box has
	// the focus and a text, a suggestion below it offers the lookup of the text: where a device is connected (the
	// switch port of a MAC address / IP address / Zabbix host), shown in the panel below the toolbar with what was
	// asked as its title; Enter (Map tab: when no device of the map matches) or a click on the suggestion. The panel is
	// closed with × or Esc; what was asked and found stays (S.find), also over the tabs.
	function searchTool(panel) {
		const form = el('form', {class: 'pm-search-bar', role: 'search'});
		form.insertAdjacentHTML('beforeend', ICON_SEARCH);
		const input = el('input', {type: 'search', class: 'pm-search pm-query', autocomplete: 'off',
			'aria-controls': 'pm-search-suggest', 'aria-expanded': 'false'});
		input.value = S.query;
		form.appendChild(input);
		// Map tab: how many devices match (showFound)
		form.appendChild(el('span', {class: 'pm-query-n', 'aria-live': 'polite'}));
		S.queryInput = input;
		const offer = suggestion(form, input), results = lookupPanel(panel, input);
		S.lookup = () => form.requestSubmit();
		// other hosts are shown: what was found is of the hosts before, and the text can be looked up again
		S.resetLookup = () => { results.reset(); offer.done(null); };
		onSearch(input, (q) => setQuery(q.trim(), true));
		form.addEventListener('submit', (e) => {
			e.preventDefault();
			const q = input.value.trim();
			if (q === '') return;
			setQuery(q, true);
			offer.done(q);
			results.ask(q);
		});
		input.addEventListener('keydown', (e) => searchKeys(e, input, offer, results));
		updateQueryHint();
		return {form};
	}

	// the text of the box narrows the tab this long after the last key (ms)
	const SEARCH_DELAY_MS = 300;
	function onSearch(input, apply) {
		let t = null;
		input.addEventListener('input', () => {
			clearTimeout(t);
			t = setTimeout(() => apply(input.value), SEARCH_DELAY_MS);
		});
	}

	// The suggestion below the box (form: the box and what belongs to it), offered while the box has the focus and a
	// text: {button: the lookup of the text, shown(), done(q): q was looked up, or the suggestion turned down: none
	// for it again until the text changes}
	function suggestion(form, input) {
		const box = el('div', {class: 'pm-search-suggest', id: 'pm-search-suggest', hidden: ''});
		const button = el('button', {type: 'submit', class: 'pm-suggest-item'});
		box.appendChild(button);
		form.appendChild(box);
		// A press on the suggestion leaves the focus in the box. With the focus gone the suggestion would be hidden, or
		// drawn again under the pointer, before the release: no click.
		box.addEventListener('mousedown', (e) => e.preventDefault());
		let asked = null, shown = '';
		function sync() {
			const q = input.value.trim(), on = q !== '' && q !== asked && form.contains(document.activeElement);
			box.hidden = !on;
			input.setAttribute('aria-expanded', String(on));
			if (!on) return;
			// on the Map tab Enter first steps through the devices that match
			const html = lookupHtml(q) + (S.tab === 'topology' ? '' : '<kbd>Enter</kbd>');
			if (html !== shown) button.innerHTML = shown = html;
		}
		// also when the text is set from outside (applyQuery)
		S.syncSearch = sync;
		input.addEventListener('input', () => { asked = null; sync(); });
		input.addEventListener('focus', sync);
		form.addEventListener('focusout', () => setTimeout(sync));
		button.addEventListener('keydown', (e) => {
			if (e.key === 'ArrowUp' || e.key === 'Escape') { e.preventDefault(); input.focus(); }
		});
		return {button, shown: () => !box.hidden, done: (q) => { asked = q; sync(); }};
	}

	// The panel below the toolbar: the results of the lookup under what was asked, closed with × or Esc (the focus
	// back in the box): {shown(), hide(), ask(q): looks q up and shows the panel}
	function lookupPanel(panel, input) {
		const finder = endpointFinder();
		const head = el('div', {class: 'pm-search-head'});
		const title = el('div', {class: 'pm-search-title'});
		const close = el('button', {type: 'button', class: 'pm-btn pm-btn-icon pm-search-close', title: tr('Close'),
			'aria-label': tr('Close')}, '×');
		head.appendChild(title);
		head.appendChild(close);
		panel.appendChild(head);
		panel.appendChild(finder.sec);
		if (S.find.q) title.innerHTML = lookupHtml(S.find.q);
		const show = (on) => { panel.hidden = !on; };
		const leave = () => { show(false); input.focus(); };
		close.addEventListener('click', leave);
		panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') leave(); });
		return {
			shown: () => !panel.hidden,
			hide: () => show(false),
			reset: () => { show(false); title.innerHTML = ''; finder.find(''); },
			ask(q) {
				title.innerHTML = lookupHtml(q);
				show(true);
				finder.find(q);
			}
		};
	}

	// keys in the box: the arrow down goes to the suggestion; Escape turns the suggestion down, then closes the results
	function searchKeys(e, input, offer, results) {
		if (e.isComposing) return;  // the arrows, Enter and Esc of an input method (its candidates)
		if (e.key === 'ArrowDown' && offer.shown()) { e.preventDefault(); offer.button.focus(); }
		else if (e.key === 'Escape' && offer.shown()) { e.preventDefault(); offer.done(input.value.trim()); }
		else if (e.key === 'Escape' && results.shown()) { e.preventDefault(); results.hide(); }
		// Map tab: Enter centers the next device that matches (Shift+Enter the previous one), as the map's own box
		// did; the lookup when none matches, and always with the suggestion
		else if (e.key === 'Enter' && S.tab === 'topology' && window.LinkLensMap && window.LinkLensMap.isActive() &&
			input.value.trim()) {
			setQuery(input.value.trim(), true);  // at once: the search SEARCH_DELAY_MS after typing would start over
			if (window.LinkLensMap.next(S.query, e.shiftKey ? -1 : 1) > 0) e.preventDefault();
		}
	}

	// where is a device connected: the switch port of a MAC address / IP address / Zabbix host (the text of the
	// search box, find(q) by its button)
	function endpointFinder() {
		const f = S.find;
		const sec = el('div', {class: 'pm-find-endpoint', id: 'pm-find-endpoint'});
		const out = el('div', {class: 'pm-find-out'}), hist = el('div', {class: 'pm-find-hist'});
		[out, hist].forEach((x) => sec.appendChild(x));
		// the location history of a device found (Pro): asked by the button of its row
		const loc = S.pro && S.pro.find.locationHistory(f, hist);
		function draw(d) {
			f.res = d;
			out.innerHTML = findResultHtml(d);
			if (loc) out.querySelectorAll('button[data-mac]').forEach((b) => b.addEventListener('click', () => loc.load(b.dataset.mac, 7)));
			bindPortLinks(out);
		}
		function find(q) {
			f.q = q;
			f.hist = null;
			hist.innerHTML = '';
			[out, hist].forEach((box) => { box.pmSeq = (box.pmSeq || 0) + 1; });  // answers on their way: dropped
			f.res = null;
			if (f.q === '') { out.innerHTML = ''; return; }
			findRequest(out, 'find', {q: f.q}, draw);
		}
		if (f.res) draw(f.res);
		return {sec, find};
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
			const head = ['MAC', tr('Vendor'), tr('IP address'), tr('Zabbix host'), tr('Switch'), tr('Port'), tr('Description'), 'PVID',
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
		const sub = [n.chassis_id, n.vendor].filter(Boolean).join(' · ');
		const name = n.name ? esc(n.name) + (sub ? `<br><span class="pm-dim">${esc(sub)}</span>` : '')
			: orDash(n.chassis_id) + (n.vendor ? `<br><span class="pm-dim">${esc(n.vendor)}</span>` : '');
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
		return `<tr><td>${esc(r.mac)}</td><td class="pm-wrap">${orDash(r.vendor)}</td><td>${orDash(r.ip)}</td>` +
			`<td>${r.host ? `<a href="${latestUrl(r.host.hostid)}">${esc(r.host.name)}</a>` : DASH}</td>` +
			`<td>${portLink(r.hostid, r.ifindex, r.switch)}</td>` +
			`<td class="pm-wrap">${esc(r.port)}${r.uplink ? `<br><span class="pm-dim">${esc(tr('Seen through a neighbor device'))}</span>` : ''}</td>` +
			`<td class="pm-wrap">${orDash(r.alias)}</td><td>${orDash(r.pvid)}</td><td>${esc(r.count)}</td>` +
			`<td class="pm-wrap">${others || DASH}</td><td>${hist}</td></tr>`;
	}

	// ------------------------------------------------------------------ network devices not in Zabbix
	// ---- Changes & inventory tab, network devices not in Zabbix (Discovery, both editions): the neighbors that are switches /
	// routers, and their registration as hosts by the users who may edit hosts. Asked when the view is first shown and
	// with its button Refresh (the auto refresh leaves what is checked as it is).
	async function fetchDiscover() {
		if (S.find.disc) return;
		const seq = ++S.seq.disc;
		const d = await api('discover');
		if (seq !== S.seq.disc) return;
		S.find.disc = d;
		if (!S.find.adding) S.find.result = '';  // of the hosts added before the list was asked again
	}

	function renderDiscover(body) {
		body.appendChild(discoverSection(S.find));
	}

	// hosts added by one request at most (same as Discovery::REGISTER_MAX): the server leaves out the ones after them
	const REGISTER_MAX = 100;

	// For a user who may add hosts (the demo page has none: it gives no can_edit_hosts), one line above the table: what
	// "Add to Zabbix" does (Discovery::register(): disabled hosts, without the SNMP credentials of the switch) and, at
	// its right end, the button for the devices checked. No line while the list has no device.
	function discoverSection(f) {
		const sec = el('section', {class: 'pm-find-discover', 'data-q': S.query});
		const canRegister = !!S.cfg.can_edit_hosts;
		const info = el('div', {class: 'pm-info-bar', hidden: ''}, `<span>${esc(tr('Added to Data collection > Hosts with the status "Disabled" (to monitor a host, set its SNMP credentials or other settings if needed and enable it).'))}</span>`);
		const out = el('div', {class: 'pm-find-out'}), result = el('div', {class: 'pm-find-result'});
		result.innerHTML = f.result;
		const add = addButton(out, (rest) => search(rest));
		info.appendChild(add.button);
		// keep: the addresses that stay checked
		function draw(d, keep = []) {
			f.disc = sec.pmDrawn = d;
			info.hidden = !d.rows.some((r) => discoverMatches(r, S.query));
			out.innerHTML = discoverHtml(d, canRegister, S.query);
			const none = out.querySelector('.pm-find-none');
			if (none) none.replaceWith(noMatch(tr('No such devices.')));
			out.querySelectorAll('input[data-ip]').forEach((c) => {
				c.checked = keep.includes(c.dataset.ip);
				c.addEventListener('change', add.sync);
			});
			add.sync();
			bindPortLinks(out);
		}
		// The list asked again after hosts were added. The newest request of the list counts (fetchDiscover()); when
		// the view was drawn again meanwhile, the section it has now shows the answer.
		function search(keep) {
			const seq = ++S.seq.disc;
			findRequest(out, 'discover', {}, (d) => {
				if (seq !== S.seq.disc) return;
				if (sec.isConnected) {
					draw(d, keep);
					return;
				}
				f.disc = d;
				render();
			});
		}
		if (canRegister) sec.appendChild(info);
		sec.appendChild(result);
		sec.appendChild(out);
		if (f.disc) draw(f.disc);
		return sec;
	}

	// "Add to Zabbix": the devices checked in the list (out) made hosts, the first REGISTER_MAX of them by one request;
	// what the server did in .pm-find-result, then done(rest) (rest: the addresses checked that were not sent, for the
	// next request). {button, sync(): the button works while a device is checked and no request is on its way}. The
	// view can be drawn again while the request runs (a text typed in the search box): S.find has the result and that
	// a request runs, for the section and the button there are by then.
	function addButton(out, done) {
		const f = S.find;
		const showResult = (html) => {
			f.result = html;
			const box = S.root.querySelector('.pm-find-discover .pm-find-result');
			if (box) box.innerHTML = html;
		};
		const button = el('button', {type: 'button', class: 'pm-btn pm-btn-primary', disabled: ''}, esc(tr('Add to Zabbix')));
		const checked = () => Array.from(out.querySelectorAll('input[data-ip]:checked')).map((c) => c.dataset.ip);
		const sync = f.syncAdd = () => { button.disabled = f.adding || !checked().length; };
		button.addEventListener('click', async () => {
			const ips = checked(), sent = ips.slice(0, REGISTER_MAX);
			if (f.adding || !sent.length || !window.confirm(tr('Create {n} hosts in Zabbix?', {n: sent.length}))) return;
			f.adding = true;
			sync();
			showResult(`<div class="pm-dim">${esc(tr('Loading...'))}</div>`);
			try {
				showResult(registerResultHtml(await registerHosts(sent)));
				done(ips.slice(REGISTER_MAX));
			}
			catch (e) {
				showResult(errorDiv(tr('Error:') + ' ' + e.message));
			}
			finally {
				f.adding = false;
				f.syncAdd();
			}
		});
		return {button, sync};
	}

	// the devices not in Zabbix that the text of the search box matches (address, name, chassis ID, description, the
	// switch that sees it)
	const discoverMatches = (r, q) => !q || [r.ip, r.name, r.chassis_id, r.descr, r.from, r.from_port]
		.some((v) => String(v || '').toLowerCase().includes(q.toLowerCase()));

	function discoverHtml(d, canRegister, q) {
		const rows = d.rows.filter((r) => discoverMatches(r, q));
		if (!rows.length) return '<div class="pm-find-none"></div>';  // noMatch(), by draw()
		const head = (canRegister ? [''] : []).concat([tr('Management IP'), tr('Name'), tr('Chassis ID'), tr('Capabilities'),
			tr('System description'), tr('Seen from')]);
		return (d.truncated ? findMsg(tr('Only the first {n} are shown.', {n: d.rows.length}), true) : '') +
			findTable(head, rows.map((r) => '<tr>' +
				(canRegister ? `<td><input type="checkbox" data-ip="${esc(r.ip)}" aria-label="${esc(r.name || r.ip)}"></td>` : '') +
				`<td>${esc(r.ip)}</td><td class="pm-wrap">${orDash(r.name)}</td><td>${orDash(r.chassis_id)}</td>` +
				`<td>${esc((r.caps || []).join(', '))}</td><td class="pm-wrap pm-dim">${esc(r.descr)}</td>` +
				`<td class="pm-wrap">${portLink(r.from_hostid, null, r.from)} ${esc(r.from_port)}` +
				`${r.seen > 1 ? ` <span class="pm-dim">+${r.seen - 1}</span>` : ''}</td></tr>`));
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

	return {findRequest, bindPortLinks, searchTool, fetchDiscover, renderDiscover};
}};
