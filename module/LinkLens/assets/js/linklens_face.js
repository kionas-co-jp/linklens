// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the tab "Front panel" of the module page (window.LinkLensFace)
 * One card per device: the header (model, PoE, problems), the front panel drawn as SVG from the panel definition
 * (linklens_panel.js), the details of the port clicked and the connection list. The dashboard widget "LinkLens
 * map" draws the same card (LinkLens.face of linklens.js).
 * LinkLensFace.create(page, table): made once by linklens.js (page: what the parts use of the page, see the end of
 * that file; table: LinkLensTable).
 */
window.LinkLensFace = {create: function (page, table) {
	'use strict';

	const {DASH, detailBadges, detailPairs, el, esc, fmtBps, fmtPct, fmtSpeed, fmtTime, graphUrl, hasXcvr, hostName,
		latestUrl, natCmp, nbrText, orDash, poeDown, poeSourceText, poeText, portNumber, portState, portUtil, svg,
		th, utilBar, utilColor, vlanList} = window.LinkLensUtil;
	const {api, applyQuery, CONN_PAGE_SIZES, FACE_PAGE_SIZES, hideTip, isPinned, noMatch, pinTip, reloadView, render,
		S, setStatus, showTip, tr, updateTabs} = page;
	const {clampPage, hScroll, pager, pageSlice, stickyHead} = table;

	// ------------------------------------------------------------------ the tab: the cards of the devices
	// the newest request of the devices
	let faceRequest = null;
	function fetchFace() {
		faceRequest = requestFace();
		return faceRequest;
	}

	// one page of devices; with the host a jump asks for (f.focus, until an answer with it has come: whichever request
	// brings it), the page that has it
	async function requestFace() {
		const f = S.face, seq = ++S.seq.face, focus = f.focus;
		const params = {q: f.q, page: f.page, size: f.size};
		if (focus) params.focus = focus;
		const d = await api('face', params);
		if (seq !== S.seq.face) return;
		if (f.focus === focus) f.focus = null;
		f.page = d.page;
		f.q = d.q;
		S.faceData = d;
	}

	// front panel: one page of hosts from the server (name / IP filter there too)
	function renderFace(body) {
		const f = S.face;
		// the pager above the cards (none: the row is hidden); the legend, with the button of the connection lists at
		// its right (the legend wraps beside it)
		const ctl = el('div', {class: 'pm-list-ctl pm-face-ctl'});
		body.appendChild(ctl);
		const bar = el('div', {class: 'pm-face-bar'});
		bar.appendChild(legend());
		body.appendChild(bar);
		const cards = el('div', {class: 'pm-cards'});
		body.appendChild(cards);
		const conn = connToggle(cards);
		bar.appendChild(conn.btn);
		const bottom = el('div', {class: 'pm-pager-row pm-pager-bottom'});
		body.appendChild(bottom);
		const maxW = Math.max(600, body.clientWidth - 40);

		function draw(fromPager) {
			const d = S.faceData;
			const onPage = () => reloadView(() => {
				draw(true);
				if (ctl.getBoundingClientRect().top < 0) ctl.scrollIntoView({block: 'start'});
			});
			ctl.querySelectorAll('.pm-pager').forEach((p) => p.remove());
			bottom.innerHTML = '';
			const top = pager(d.total, f, FACE_PAGE_SIZES, 'linklens.face.size', onPage);
			ctl.hidden = !top;
			if (top) {
				ctl.appendChild(top);
				bottom.appendChild(pager(d.total, f, FACE_PAGE_SIZES, 'linklens.face.size', onPage));
			}
			cards.innerHTML = '';
			if (!d.hosts.length) cards.appendChild(noMatch(tr('No hosts match the filter')));
			d.hosts.forEach((h) => cards.appendChild(hostCard(h, maxW)));
			conn.update();
			if (S.selected) {
				const c = cards.querySelector(`.pm-card[data-hostid="${CSS.escape(String(S.selected.hostid))}"]`);
				if (c) selectPort(c, S.selected.hostid, S.selected.ifindex, false);
			}
			if (fromPager) hideTip();
		}

		draw();
	}

	// one button for the connection lists of every device on the page (cards): closes them all when one is open, else
	// opens them all, also those of the devices on other pages (setConnAll). update(): its icon and text, after the
	// cards were drawn
	function connToggle(cards) {
		const lists = () => [...cards.querySelectorAll('details.pm-conn')];
		const anyOpen = () => lists().some((d) => d.open);
		const btn = el('button', {type: 'button', class: 'pm-btn pm-conn-all', onclick: () => {
			const open = !anyOpen();
			setConnAll(open);
			lists().forEach((d) => { d.open = open; });
			update();
		}});
		// icon: chevrons pointing together (collapse) or apart (expand), before what the button does
		const chevrons = (pts) => '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><polyline points="' +
			pts[0] + '"/><polyline points="' + pts[1] + '"/></svg>';
		function update() {
			const open = anyOpen(), full = open ? tr('Collapse all connections') : tr('Expand all connections');
			btn.innerHTML = chevrons(open ? ['4,2 8,6 12,2', '4,14 8,10 12,14'] : ['4,6 8,2 12,6', '4,10 8,14 12,10']) +
				esc(open ? tr('Collapse all') : tr('Expand all'));
			btn.title = full;
			btn.setAttribute('aria-label', full);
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
		lg.appendChild(el('span', {class: 'pm-legend-item'}, ('<span class="pm-sw-nbr"></span>' + esc(tr('Has LLDP neighbor')))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, ('<span class="pm-sw-prob"></span>' + esc(tr('Problem (link down detected)')))));
		// port details (template 7.0-11): shown when a device reports them
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-poe"></span>' + esc(tr('PoE'))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-lag"></span>' + esc(tr('LAG'))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-xcvr"></span>' + esc(tr('Transceiver'))));
		lg.appendChild(el('span', {class: 'pm-legend-item'}, '<span class="pm-sw-warn"></span>' +
			esc(tr('Duplex') + ': half / ' + tr('STP') + ': blocking')));
		return lg;
	}

	// ------------------------------------------------------------------ a device: its card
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
	// PoE power used from this share of the budget up: a warning in the header of a card (the default of {$LINKLENS.POE.WARN})
	const POE_WARN = 90;

	// the PoE power of the device in the header of its card: used / budget, a warning when a power source uses
	// POE_WARN % or more of its rated power, or is off or faulty; each power source in the tooltip
	function poeBadge(p) {
		if (!p || !p.sources || !p.sources.length) return '';
		const warn = p.pct >= POE_WARN || p.sources.some(poeDown);
		return `<span class="pm-badge${warn ? ' pm-badge-warn' : ''}" title="${esc(p.sources.map(poeSourceText).join('\n'))}">` +
			`${esc(poeText(p))}</span>`;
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
		// how old the data is, by the clock of the server (the time of its answer) where the page has it; when it
		// was read, as the server writes it (last_time: in the time zone of the Zabbix user)
		const now = (S.faceData && S.faceData.generated) || Date.now() / 1000;
		const age = h.lastclock ? Math.round(now - h.lastclock) : null;
		const head = el('div', {class: 'pm-card-head'});
		head.innerHTML =
			`<a class="pm-host" href="${latestUrl(h.hostid)}">${esc(h.name)}</a>` +
			`<span class="pm-dim">${esc(h.ip || '')}</span>` +
			(deviceLabel(h.device) ? `<span class="pm-model">${esc(deviceLabel(h.device))}</span>` : '') +
			`<span class="pm-badge">${up}/${drawn.length} up</span><span class="pm-badge pm-badge-nbr">${esc(tr('LLDP neighbors: {n}', {n: conn}))}</span>` +
			(h.maintenance ? ('<span class="pm-badge pm-badge-mnt">' + esc(tr('In maintenance')) + '</span>') : '') +
			poeBadge(h.poe) +
			(h.lldp_unmapped ? `<span class="pm-badge pm-badge-warn" title="${esc(tr('lldpRemLocalPortNum cannot be mapped to ifIndex. Check macro {macro}.', {macro: '{$LINKLENS.LLDP.LOCALPORT.MODE}'}))}">` +
				`${esc(tr('LLDP unmapped: {n}', {n: h.lldp_unmapped}))}</span>` : '') +
			(age != null && age > 3600 * 2 ? `<span class="pm-badge pm-badge-warn" title="${esc(h.last_time || fmtTime(h.lastclock))}">` +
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
			card.appendChild(el('div', {class: 'pm-empty'}, esc(tr('No data (waiting for SNMP walk / LLDP collection)'))));
			return card;
		}
		if (!opts && S.cfg.can_edit_panels && h.editable && S.panelEditor) head.appendChild(panelEditEntry(h, ports));
		card.appendChild(frontPanel(h, plan, maxW, opts));
		card.appendChild(el('div', {class: 'pm-detail'}));
		if (!opts) card.appendChild(connectionTable(h, connectionPorts(ports)));
		return card;
	}

	// The front panel definition of a card (how the ports of the model or of the host are arranged: linklens_panel.js),
	// for the users who may change it (role: "Create and edit maps"; write permission to the host: h.editable): which
	// one the panel is drawn with, in the tooltip of the button of its editor
	function panelEditEntry(h, ports) {
		const box = el('span', {class: 'pm-panel-edit'});
		// an icon: what it does and the definition the panel is drawn with in its tooltip (none said: the automatic one)
		const src = !h.panel ? '' : h.panel.source === 'host' ? tr('Layout of this host') : tr('Layout of the model');
		const text = tr('Edit front panel layout') + (src ? ' (' + src + ')' : '');
		box.appendChild(el('button', {type: 'button', class: 'pm-btn pm-btn-icon', title: text, 'aria-label': text,
			'data-src': src, onclick: () => S.panelEditor.open(h, ports)},
		'<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2.5 13.5l.6-3 7.6-7.6 2.4 2.4-7.6 7.6z"/>' +
			'<path d="M9.4 4.2l2.4 2.4"/></svg>'));
		return box;
	}

	// ------------------------------------------------------------------ the front panel of a device (SVG)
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
		// a port at its place ([x, y, row]; off: one the definition hides), with its tooltip and its pick (a click, Enter)
		const portAt = (p, [px, py, row], off) => {
			const gEl = portSvg(p, px, py, row);
			if (off) gEl.classList.add('pm-port-off');
			if (edit) edit.onDraw(p, gEl);
			gEl.addEventListener('mousemove', (e) => tip(e, edit ? esc(p.name) : portTipHtml(h, p)));
			gEl.addEventListener('mouseleave', untip);
			gEl.addEventListener('click', () => pick(gEl, p, off));
			gEl.addEventListener('keydown', (e) => {
				if (e.key !== 'Enter') return;
				e.preventDefault();  // not also for what the pick gives the focus to (the menu of the editor)
				pick(gEl, p, off);
			});
			return gEl;
		};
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
					into.appendChild(svg('rect', {x: g.x - 6, y: g.boxY, width: g.w + 12, height: g.boxH, rx: 4,
						class: 'pm-grp-box'}));
				}
				if (g.title) into.appendChild(svg('text', {x: g.x, y: g.y + 2, class: 'pm-grp-label'}, g.title));
				g.ports.forEach((p, k) => into.appendChild(portAt(p, g.at[k], c.off)));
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
	 * rows of each group (two, or one); a group "below" the one before it is the bottom row under that group:
	 *   {chassis: [{unit, off, y, h, blocks: [{title, x, y (its label line), w, bh (the height of its band), boxY, boxH
	 *   (of its box in the editor: its rows), src (its block of the definition), ports, at: [[x, y, row], ...]}]}],
	 *   width, height, units (the chassis have their unit numbers at the left)}
	 * The label of a group below another one follows the label of that group ("LAN1 / LAN2"). A group has its label
	 * when it is given one, or when the panel has several groups: then its name prefix. It is at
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
		// the groups of a chassis in bands: [[{b, title, g, w, x, row (0, 1: below the group before)}, ...], ...]
		const inBands = (blocks) => {
			const bands = [[]];
			let x = x0;
			blocks.map(sized).forEach((group) => {
				const band = bands[bands.length - 1], above = band[band.length - 1];
				if (group.b.below && above) {
					if (group.title) {
						above.title = above.title ? above.title + ' / ' + group.title : group.title;
						above.w = Math.max(above.w, labelW(above.title));
					}
					band.push(Object.assign(group, {title: '', x: above.x, row: 1}));
					x = above.x + Math.max(above.w, group.w) + GG;
					width = Math.max(width, x - GG + PAD);
					return;
				}
				group.row = 0;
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
		// A group of a band whose label line is at y: its ports in their cells (the bottom row: below another group).
		// Its box: the band; of two groups one below the other, each its row, parted halfway between them.
		const placed = ({b, title, g, w, x, row: below}, labelY, bh, stacked) => {
			const rowY = (row) => labelY + LBL + 6 + row * (PH + RG - 14), mid = rowY(1) - (RG - 14) / 2;
			const [boxY, boxEnd] = !stacked ? [labelY - 9, labelY - 5 + bh] : below ? [mid, labelY - 5 + bh] : [labelY - 9, mid];
			return {title, x, y: labelY, w, bh, boxY, boxH: boxEnd - boxY, src: b.src, ports: b.ports,
				at: g.cells.map(([col, row]) => [x + col * (PW + CG) + (g.gapEvery ? Math.floor(col / g.gapEvery) * SG : 0),
					rowY(row + below), row + below])};
		};

		const chassis = chassisList.map((c) => {
			const bands = inBands(c.blocks), blocks = [];
			let top = PAD;	// of the band, in the chassis
			bands.forEach((band, i) => {
				const bh = bandHeight(Math.max(...band.map(({b, row}) => b.rows + row)));
				band.forEach((group, k) => blocks.push(placed(group, y + top, bh,
					group.row === 1 || (k + 1 < band.length && band[k + 1].row === 1))));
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

	function portTipHtml(h, p) {
		const st = portState(p);
		let s = `<div class="pm-tip-title">${esc(h.name)} : ${esc(p.name)}</div><table>`;
		const row = (k, v) => { s += `<tr><th>${esc(k)}</th><td>${v}</td></tr>`; };
		if (p.alias) row(tr('Description'), esc(p.alias));
		row(tr('Status'), `<span class="pm-st pm-st-${st}">${st}</span>` + (p.problem ? (' <b class="pm-c-prob">' + esc(tr('Problem')) + '</b>') : ''));
		row(tr('Speed'), esc(fmtSpeed(p.speed)) || '-');
		if (p.pvid != null) row('PVID', esc(p.pvid));
		if (p.tagged_vlans) row(tr('Tagged VLANs'), esc(vlanList(p.tagged_vlans)));
		const of = p.hubOf ? ` (${esc(p.hubOf)})` : '';	// a port of a hub: the traffic of the hub
		if (p.in_bps != null) row(tr('In / Out'), fmtBps(p.in_bps) + ' / ' + fmtBps(p.out_bps) + of);
		if (p.util_in != null) row(tr('Utilization (in/out)'), fmtPct(p.util_in) + ' / ' + fmtPct(p.util_out) + of);
		detailPairs(p).forEach(([k, v, warn]) => row(k, warn ? `<b class="pm-c-warn">${esc(v)}</b>` : esc(v)));
		p.nbrs.forEach((n, i) => {
			row(i ? '' : tr('Neighbor'), nbrText(n) + (n.mgmt_ip ? '<br><span class="pm-dim">' + esc(n.mgmt_ip) + '</span>' : ''));
		});
		if (!p.nbrs.length && p.fdb) row(tr('MAC address table'), fdbText(p.fdb, 8));
		return s + '</table>';
	}

	// ------------------------------------------------------------------ a port: its details below the panel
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
			`<th>${esc(tr('Status'))}</th><td><span class="pm-st pm-st-${portState(p)}">${portState(p)}</span></td>` +
			`<th>${esc(tr('Speed'))}</th><td>${esc(fmtSpeed(p.speed) || '-')}</td><th>PVID</th><td>${esc(p.pvid == null ? '-' : p.pvid)}</td>` +
			`<th>MAC</th><td>${esc(p.mac || '-')}</td><th>ifIndex</th><td>${esc(p.ifindex)}</td></tr><tr>` +
			`<th>${esc(tr('In'))}</th><td>${fmtBps(p.in_bps)}</td><th>${esc(tr('Out'))}</th><td>${fmtBps(p.out_bps)}</td>` +
			`<th>${esc(tr('Utilization'))}</th><td>${fmtPct(p.util_in)} / ${fmtPct(p.util_out)}</td>` +
			`<th>${esc(tr('Errors'))}</th><td class="pm-errors">${errText(p)}</td>` +
			`<th>${esc(tr('Tagged VLANs'))}</th><td>${esc(vlanList(p.tagged_vlans)) || '-'}</td></tr>` +
			(detailPairs(p).length ? '<tr>' + detailPairs(p).map(([k, v, warn]) =>
				`<th>${esc(k)}</th><td${warn ? ' class="pm-c-warn"' : ''}>${esc(v)}</td>`).join('') + '</tr>' : '') + '</table>';
		if (p.nbrs.length) {
			html += ('<table class="pm-table pm-nbr-table"><thead><tr><th>' + esc(tr('Neighbor')) + '</th><th>' + esc(tr('Port ID')) + '</th><th>' + esc(tr('Port description')) + '</th>') +
				('<th>' + esc(tr('Chassis ID')) + '</th><th>' + esc(tr('Management IP')) + '</th><th>' + esc(tr('Capabilities')) + '</th><th>' + esc(tr('System description')) + '</th><th>Zabbix</th></tr></thead><tbody>');
			p.nbrs.forEach((n) => {
				const z = n.hostid
					? (n.in_scope && opts.jump
						? `<a href="#" data-jump="${esc(n.hostid)}">${esc(n.host_name)}</a>`
						: `<a href="${latestUrl(n.hostid)}">${esc(n.host_name)}</a>`)
					: ('<span class="pm-dim">' + esc(tr('Not registered')) + '</span>');
				html += `<tr><td>${esc(n.sysname)}</td><td>${esc(n.port_id)}</td><td>${esc(n.port_desc)}</td>` +
					`<td>${esc(n.chassis_id)}</td><td>${esc(n.mgmt_ip)}</td><td>${esc((n.caps || []).join(', '))}</td>` +
					`<td class="pm-dim">${esc(n.sys_desc)}</td><td>${z}</td></tr>`;
			});
			html += '</tbody></table>';
		}
		else {
			html += ('<div class="pm-dim">' + esc(tr('No LLDP neighbor information')) + '</div>');
		}
		if (!p.nbrs.length && p.fdb) html += `<div class="pm-dim">${esc(tr('MAC address table'))}: ${fdbText(p.fdb)}</div>`;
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
			(gids.length ? ` <a href="${graphUrl(gids)}" target="_blank">${esc(tr('Traffic graph'))}</a>` : '') + '</div>';
	}

	// show a host of the scope on the front panel: the server returns its page (clearing the filter if it hides it)
	async function jumpToHost(hostid) {
		// the host is shown whatever the search box had narrowed the tabs to: the box is emptied
		applyQuery('', false);
		S.tab = 'face';
		// as a click on the tab: the CSV menu of the port list is not open again later, a dialog of the tab left closed
		S.csvMenu = null;
		if (S.pro) S.pro.closeGenerate();
		updateTabs();
		const focus = S.face.focus = String(hostid);
		setStatus(tr('Loading...'));
		try {
			// the answer with the host: of this request, or of the one that took its place (a refresh that came due
			// asks for the host too)
			let request = fetchFace();
			await request;
			while (S.face.focus === focus && request !== faceRequest) {
				request = faceRequest;
				await request;
			}
			// a refresh on its way draws the tab when all its answers are in (and tells its own error): the host is
			// shown and marked after that
			if (S.loading) await S.loading;
			else setStatus('');
		}
		catch (e) {
			setStatus((tr('Error:') + ' ') + e.message, true);
			return;
		}
		finally {
			if (S.face.focus === focus) S.face.focus = null;
		}
		render();
		const c = S.root.querySelector(`.pm-card[data-hostid="${CSS.escape(String(hostid))}"]`);
		if (c) {
			c.scrollIntoView({behavior: 'smooth', block: 'start'});
			c.classList.add('pm-flash');
			setTimeout(() => c.classList.remove('pm-flash'), 1500);
		}
	}

	// ------------------------------------------------------------------ the connection list of a device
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
		return Object.prototype.hasOwnProperty.call(m, hostid) ? !!m[hostid] : connAllOpen();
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
		det.appendChild(el('summary', null, esc(tr('Connections ({n})', {n: ports.length}))));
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
			const html = '<table class="pm-table"><thead><tr>' + head.map(th).join('') + '</tr></thead><tbody>' +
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

	return {fetchFace, renderFace, legend, deviceLabel, hostCard, frontPanel, panelPorts, showPortDetail, jumpToHost};
}};
