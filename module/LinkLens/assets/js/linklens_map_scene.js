// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: what a map shows (window.LinkLensMapScene)
 * world(): the devices, lines, areas and notes of a view, from the map data (LLDP / CDP, MAC address tables, L3)
 * and the layout; the problems and maintenance of a host, the port a line is bound to, the size of a device and of
 * a note, the bounding box, and the places of the line labels.
 * LinkLensMapScene.create(viewer): made for each map by create() of linklens_map.js (viewer: what the parts use of
 * the map, see there).
 */
window.LinkLensMapScene = {create: function (viewer) {
	'use strict';

	const {autoType} = window.LinkLensMapArrange;
	const {ELBOW_GAP, NODE_H, NOTE_LINE_H, NOTE_LINES_MAX, NOTE_PAD_X, NOTE_PAD_Y, NOTE_W, NOTE_WRAP, textW, tr, trunc,
		TYPES, VLAN_MAX} = window.LinkLensMapBase;
	const {elbowGeom, geom, pickSpot, rectIndex} = window.LinkLensMapGeom;
	const {dataLabel, dataSub, shown, st} = viewer;

	// hosts of the map data by hostid (built by setData())
	function hostProblem(hostid) {
		const h = st.hostIdx && st.hostIdx.get(String(hostid));
		return !!(h && h.problem);
	}

	/**
	 * Zabbix problems of a host: {n, sev, by} (n problems, highest severity sev, by: count per severity) or null.
	 * The map data has them per hostid as counts per severity ("problems"), with the severity names and colors of
	 * the Zabbix settings ("severities").
	 */
	function problemsOf(hostid) {
		const by = hostid != null && st.data.problems ? st.data.problems[hostid] : null;
		if (!Array.isArray(by)) return null;
		const n = by.reduce((s, c) => s + (+c || 0), 0);
		if (!n) return null;
		let sev = 0;
		by.forEach((c, i) => { if (+c) sev = i; });
		return {n, sev, by};
	}

	// hosts in maintenance ("maintenance": hostids), the most severe problems of a host ("problem_list": [[name,
	// severity, acknowledged, suppressed, clock], ...])
	const inMaintenance = (hostid) => hostid != null && Array.isArray(st.data.maintenance) &&
		st.data.maintenance.some((h) => String(h) === String(hostid));
	function problemListOf(hostid) {
		const v = hostid != null && st.data.problem_list ? st.data.problem_list[hostid] : null;
		return Array.isArray(v) ? v : [];
	}

	const SEVERITY_DEFAULTS = [['Not classified', '#97AAB3'], ['Information', '#7499FF'], ['Warning', '#FFC859'],
		['Average', '#FFA059'], ['High', '#E97659'], ['Disaster', '#E45959']];
	function severity(i) {
		const s = (st.data.severities || [])[i] || {};
		const d = SEVERITY_DEFAULTS[i] || SEVERITY_DEFAULTS[0];
		return {name: s.name || d[0], color: /^#[0-9a-fA-F]{6}$/.test(s.color || '') ? s.color : d[1]};
	}

	// dark or white text on a severity color
	function inkOn(hex) {
		const v = parseInt(hex.slice(1), 16), r = v >> 16, g = (v >> 8) & 255, b = v & 255;
		return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#1f2328' : '#fff';
	}

	// metrics of a port that a hand-drawn line is bound to: sent with the map data ("bound", see bindings())
	function findPort(hostid, ifindex) {
		return (st.data.bound && st.data.bound[hostid + ':' + ifindex]) || null;
	}

	// "hostid:ifindex" of every bound line: the map data is requested with these
	function bindings() {
		return st.layout.custom_links.filter((c) => c.bind).map((c) => c.bind.hostid + ':' + c.bind.ifindex);
	}

	// a binding whose metrics are not in the map data yet (layout loaded, line just bound): ask for the data again
	function ensureBound() {
		const bound = st.data && st.data.bound ? st.data.bound : {};
		if (bindings().some((k) => !(k in bound)) && st.ctx && st.ctx.reload) st.ctx.reload();
	}

	// metrics of an LLDP link or a bound port
	const metricOf = (p) => ({in: p.in_bps, out: p.out_bps, util: p.util, speed: p.speed, oper: p.oper, problem: p.problem});

	/**
	 * Nodes and links to draw: the LLDP devices / links of the map data with the layout's overrides (position, label,
	 * icon, color, hidden, bend, ...), and the devices / lines added by hand.
	 */
	function world(mode) {
		if ((mode || st.mode) === 'l3') return worldL3();
		// (no prototype: the ends of a line and the members of an area are ids of the layout, maybe of no node)
		const L = st.layout, nodes = Object.create(null), links = [], D = shown('l2');
		D.nodes.forEach((n) => {
			const o = L.nodes[n.id] || {};
			const p = o.x != null ? o : (st.autoPos[n.id] || {x: 0, y: 0});
			nodes[n.id] = {
				id: n.id, auto: true, src: n, type: o.icon || autoType(n),
				label: o.label || dataLabel(n) || '?',
				sub: dataSub(n),
				color: o.color || '', x: p.x, y: p.y, hidden: !!o.hidden,
				cls: n.kind === 'host' ? (n.in_scope ? 'pmx-in' : 'pmx-out') : 'pmx-ext',
				problem: n.kind === 'host' && hostProblem(n.hostid),
				prob: n.kind === 'host' ? problemsOf(n.hostid) : null,
				isNew: !!(st.knownIds && !st.knownIds.has(n.id)),
				hostid: n.kind === 'host' ? n.hostid : null,
				maint: n.kind === 'host' && inMaintenance(n.hostid),
				url: o.url || null, goto: o.goto || null
			};
		});
		L.custom_nodes.forEach((c) => {
			nodes[c.id] = Object.assign({}, c, {
				auto: false, cls: 'pmx-custom', label: c.label || tr(TYPES[c.type || 'other'].label),
				problem: c.hostid ? hostProblem(c.hostid) : false,
				prob: c.hostid ? problemsOf(c.hostid) : null,
				maint: !!c.hostid && inMaintenance(c.hostid)
			});
		});
		D.links.forEach((l) => {
			const o = L.links[l.id] || {};
			links.push({
				id: l.id, auto: true, src: l, a: l.a, b: l.b, hidden: !!o.hidden, bend: o.bend, shape: o.shape || null,
				color: o.color || '', style: o.style || 'solid', width: o.width || 0, label: o.label || '',
				pa: l.a_port, pb: l.b_port, metric: metricOf(l)
			});
		});
		L.custom_links.forEach((c) => {
			const b = c.bind ? findPort(c.bind.hostid, c.bind.ifindex) : null;
			// the bound port belongs to the start of the line, unless only the end is (bound to) its host
			const ofHost = (id) => !!c.bind && !!nodes[id] && String(nodes[id].hostid || '') === String(c.bind.hostid);
			links.push(Object.assign({}, c, {auto: false, metric: b ? metricOf(b) : null, pa: c.pa || (b ? b.name : ''),
				pb: c.pb || '', metricAtB: !ofHost(c.a) && ofHost(c.b)}));
		});
		parallel(nodes, links);
		return {nodes, links};
	}

	/**
	 * The L3 view: subnets and devices of the data "l3", at their positions of the L3 view (l3_nodes / l3_links of
	 * the layout), else placed automatically (the positions, hidden devices and the items drawn by hand of the
	 * layout are of the physical view); names, icons and colors of the layout. The
	 * lines carry no metrics. Line to a subnet: the device's address (with the interface unless it is the VLAN
	 * interface of the subnet's VLAN) at the subnet end, where the lines of a router with many subnets spread
	 * out; /30 or /31 between two devices: the subnet on the line, the addresses at the ends.
	 */
	function worldL3() {
		const L = st.layout, nodes = Object.create(null), links = [], D = shown('l3');
		D.nodes.forEach((n) => {
			const o = n.kind === 'net' ? {} : (L.nodes[n.id] || {});
			const q = L.l3_nodes[n.id];
			const p = q && q.x != null ? q : st.autoPos[n.id] || {x: 0, y: 0};
			nodes[n.id] = {
				id: n.id, auto: true, src: n, type: o.icon || (n.kind === 'net' ? 'net' : n.routes ? 'router' : autoType(n)),
				label: o.label || dataLabel(n) || '?', sub: dataSub(n), color: o.color || '', x: p.x, y: p.y,
				hidden: false, cls: n.kind === 'net' ? 'pmx-in pmx-net' : n.kind === 'host' ? (n.in_scope ? 'pmx-in' : 'pmx-out') : 'pmx-ext',
				problem: n.kind === 'host' && hostProblem(n.hostid), prob: n.kind === 'host' ? problemsOf(n.hostid) : null,
				isNew: false, hostid: n.kind === 'host' ? n.hostid : null, maint: n.kind === 'host' && inMaintenance(n.hostid),
				url: o.url || null, goto: o.goto || null
			};
		});
		const end = (port, ip, cidr, vlan) => [vlan != null && interfaceVlan(port) === vlan ? '' : port, shortIp(ip, cidr)]
			.filter((x) => x).join(' ');
		// bend and shape of a line, as moved in the editor
		const bent = (id) => {
			const o = L.l3_links[id] || {};
			return {bend: o.bend != null ? o.bend : null, shape: o.shape || null};
		};
		D.links.forEach((l) => {
			if (isRouting(l)) {
				// routing neighbors (OSPF / BGP): a thin dashed line with the protocol, the state when it is not up
				links.push(Object.assign({
					id: l.id, auto: true, src: l, a: l.a, b: l.b, hidden: false, color: '', style: 'dashed', width: 2,
					label: l.proto.toUpperCase() + (l.up ? '' : ' ' + l.state), pa: '', pb: '', metric: null, routing: true
				}, bent(l.id)));
				return;
			}
			const net = nodes[l.b] && nodes[l.b].src.kind === 'net' ? nodes[l.b].src : null;
			links.push(Object.assign({
				id: l.id, auto: true, src: l, a: l.a, b: l.b, hidden: false, color: '', style: 'solid', width: 3,
				label: net ? '' : l.cidr, pa: net ? '' : end(l.a_port, l.a_ip, l.cidr),
				pb: net ? end(l.a_port, l.a_ip, l.cidr, net.vlan) : end(l.b_port, l.b_ip, l.cidr), metric: null
			}, bent(l.id)));
		});
		parallel(nodes, links);
		return {nodes, links};
	}

	// a line of the L3 view between two routing neighbors (L3Topology::routingLinks(): proto ospf / bgp)
	const isRouting = (l) => l.proto === 'ospf' || l.proto === 'bgp';

	// VLAN ID in the name of a VLAN interface (Vlan10, Vl10, Vlanif10, Vlan-interface10, irb.10, ve 10, BVI10), else
	// null. As L3Topology::interfaceVlan().
	function interfaceVlan(name) {
		const m = String(name || '').trim().match(/^(?:vlan(?:if|-interface)?|vl|irb|ve|bvi)[\s.-]*(\d{1,4})$/i);
		return m && +m[1] >= 1 && +m[1] <= VLAN_MAX ? +m[1] : null;
	}

	// addresses in a subnet of /24 or longer as their last octet (".1, .2"), else as they are
	function shortIp(ips, cidr) {
		if (!ips) return '';
		const len = +String(cidr || '').split('/')[1];
		return len >= 24 ? String(ips).split(', ').map((ip) => '.' + ip.split('.')[3]).join(', ') : String(ips);
	}

	// default offsets for parallel links (curves: their bend; right-angle lines: par, the distance between them);
	// links to a hidden device are skipped
	function parallel(nodes, links) {
		const groups = {};
		links.forEach((l) => {
			if (l.hidden || !nodes[l.a] || !nodes[l.b] || nodes[l.a].hidden || nodes[l.b].hidden) { l.skip = true; return; }
			const k = [l.a, l.b].sort().join('|');
			(groups[k] = groups[k] || []).push(l);
		});
		Object.values(groups).forEach((g) => g.forEach((l, i) => {
			l.par = (i - (g.length - 1) / 2) * ELBOW_GAP;
			if (l.bend == null) {
				const sign = l.a < l.b ? 1 : -1;
				l.bendEff = ((i - (g.length - 1) / 2) * 26 + (g.length === 1 ? 14 : 0)) * sign;
			}
			else l.bendEff = l.bend;
		}));
	}

	// width of a device; NODE_TEXT: of it, the room that is not for its name and address (icon, right margin)
	const NODE_TEXT = 60;
	function nodeW(n) {
		return Math.max(118, Math.min(220, Math.max(textW(trunc(n.label, 22), 12.5), textW(n.sub, 10)) + NODE_TEXT + 2));
	}

	// the title of an area as it is drawn (with a link: marked), the width of its tag
	const areaTitle = (a) => (a.title || tr('Area')) + (a.goto || a.url ? ' ↗' : '');
	const areaTitleW = (a) => Math.max(60, textW(areaTitle(a), 12) + 28);

	// size of a note on the map (w, h); bw, bh: its natural size (from the text), drawn scaled by k (note.scale)
	function noteSize(n) {
		const lines = wrapLines(n.text || '');
		const widest = Math.max(...lines.map((l) => textW(l, 12)));  // (NOTE_LINES_MAX lines at most)
		const bw = Math.max(NOTE_W[0], Math.min(NOTE_W[1], widest + NOTE_PAD_X)), bh = lines.length * NOTE_LINE_H + NOTE_PAD_Y;
		const k = n.scale || 1;
		return {w: bw * k, h: bh * k, bw, bh, k, lines};
	}

	function wrapLines(text) {
		const out = [];
		String(text || ' ').split('\n').forEach((line) => {
			let cur = '';
			for (const ch of line) {
				if (textW(cur + ch, 12) > NOTE_WRAP) { out.push(cur); cur = ''; }
				cur += ch;
			}
			out.push(cur);
		});
		return out.slice(0, NOTE_LINES_MAX);
	}

	// where a curve is looked at for the bounding box (0..1 of its length)
	const LINE_SPOTS = [0.2, 0.35, 0.5, 0.65, 0.8];

	// bounding box of everything drawn (world coordinates), null when empty
	function bbox(W) {
		let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
		const add = (left, top, right, bottom) => {
			x1 = Math.min(x1, left); y1 = Math.min(y1, top); x2 = Math.max(x2, right); y2 = Math.max(y2, bottom);
		};
		Object.values(W.nodes).forEach((n) => {
			if (n.hidden) return;
			const w = nodeW(n);
			add(n.x - w / 2, n.y - NODE_H / 2 - 12, n.x + w / 2, n.y + NODE_H / 2);
		});
		const own = st.mode !== 'l3';  // areas, notes, background: of the physical view
		// the lines: bent ones, and those beside each other, reach out of the devices
		W.links.forEach((l) => {
			if (l.skip) return;
			const g = lineGeom(W.nodes[l.a], W.nodes[l.b], l);
			(g.points || LINE_SPOTS.map(g.at)).forEach((p) => add(p.x, p.y, p.x, p.y));
		});
		if (own) st.layout.areas.forEach((a) => add(a.x, a.y - 16, a.x + Math.max(a.w, 18 + areaTitleW(a)), a.y + a.h));
		if (own) st.layout.notes.forEach((n) => { const s = noteSize(n); add(n.x, n.y, n.x + s.w, n.y + s.h); });
		const B = own && st.layout.background;
		if (B) add(B.x, B.y, B.x + B.w, B.y + B.h);
		if (x1 === Infinity) return null;
		return {x: x1 - 50, y: y1 - 50, w: x2 - x1 + 100, h: y2 - y1 + 100};
	}

	// Geometry of a line (path d, point at(t) for t 0..1 from a to b, length len, handle: where the editor's handle
	// is, drag(p): the bend for the handle dragged to p): a curve, or a right-angle line (isElbow())
	const isElbow = (l) => (l.shape ? l.shape === 'elbow' : !!st.layout.settings.elbow);
	const lineGeom = (a, b, l) => (isElbow(l)
		? elbowGeom(a, b, l.bend || 0, l.par || 0, st.layout.settings[st.mode === 'l3' ? 'l3_arrange' : 'arrange'])
		: geom(a, b, l.bendEff || 0));

	// ---------------------------------------------------------------- label placement

	/**
	 * Positions of the traffic pills and port names along each link: pills near the middle, port names just outside
	 * the end nodes, each at the first spot that covers no node and no label placed before. A pill that finds no free
	 * spot goes where it overlaps least; such a port name is left out (it is still in the link tooltip).
	 */
	function placeLabels(W, items, ports) {
		const idx = rectIndex();
		const boxes = {};
		Object.values(W.nodes).forEach((n) => {
			if (n.hidden) return;
			const w = nodeW(n) / 2 + 4, h = NODE_H / 2 + 4;
			idx.add(boxes[n.id] = {x1: n.x - w, y1: n.y - h, x2: n.x + w, y2: n.y + h});
		});
		const inside = (p, r) => p.x > r.x1 && p.x < r.x2 && p.y > r.y1 && p.y < r.y2;
		const MID = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82];
		items.forEach((it) => {
			if (!it.pill) return;
			it.pillAt = pickSpot(idx, MID.map((t) => it.g.at(t)), textW(it.pill, 10) + 20, 20) || it.g.at(0.5);
		});
		if (!ports) return;
		items.forEach((it) => {
			const g = it.g, dt = 14 / g.len;
			[['portA', it.l.pa, it.a, 1], ['portB', it.l.pb, it.b, -1]].forEach(([key, name, node, dir]) => {
				if (!name) return;
				// leave the node box, then try spots further along the link (up to the middle)
				const box = boxes[node.id];
				let t = dir > 0 ? 0 : 1;
				while (Math.abs(t - (dir > 0 ? 0 : 1)) < 0.5 && inside(g.at(t), box)) t += dir * 0.02;
				const cands = [];
				for (let k = 1; k <= 16; k++) {
					const tt = t + dir * k * dt;
					if (dir > 0 ? tt >= 0.45 : tt <= 0.55) break;
					cands.push(g.at(tt));
				}
				const text = trunc(name, 18);
				const p = pickSpot(idx, cands, textW(text, 9.5) + 8, 13, true);
				if (p) it[key] = {x: p.x, y: p.y, text};
			});
		});
	}

	return {problemListOf, severity, inkOn, bindings, ensureBound, world, isRouting, NODE_TEXT, nodeW, areaTitle, areaTitleW, noteSize, bbox,
		isElbow, lineGeom, placeLabels};
}};
