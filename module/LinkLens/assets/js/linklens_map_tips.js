// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: tooltips (window.LinkLensMapTips)
 * The tooltip of a device, a subnet, a line (ports, traffic, VLANs, mismatches, problems) and an area, as HTML.
 * LinkLensMapTips.create(viewer, scene, shapes): made for each map by create() of linklens_map.js (viewer: what the
 * parts use of the map, see there; scene, shapes: the parts made before it).
 */
window.LinkLensMapTips = {create: function (viewer, scene, shapes) {
	'use strict';

	const {POE_WARN, tr, trunc, VLAN_MISMATCH, zbxMenu} = window.LinkLensMapBase;
	const {hook, st, vlanOfLink} = viewer;
	const {problemListOf, severity} = scene;
	const {mismatchOf} = shapes;

	// the tooltip of a device / area / line under the pointer, null when it is gone since the map was drawn
	function tipOf(t, H) {
		return t.kind === 'alink' ? areaTip(st.layout.areas.find((x) => x.id === t.id), H)
			: t.kind === 'link' ? linkTip(st.W.links.find((x) => x.id === t.id), H)
			: nodeTip(st.W.nodes[t.id], H);
	}

	// rows of a tooltip table (th, td: HTML)
	const tipTitle = (html) => `<div class="pm-tip-title">${html}</div>`;
	const tipRow = (th, td, cls) => `<tr><th>${th}</th><td${cls ? ` class="${cls}"` : ''}>${td}</td></tr>`;
	const tipNote = (html) => `<tr><td colspan="2" class="pm-dim">${html}</td></tr>`;

	function areaTip(a, H) {
		return a ? tipTitle(H.esc(a.title || tr('Area'))) + `<table>${linkRows(a, H)}</table>` : null;
	}

	// a device of the map, or a subnet of the L3 view
	function nodeTip(n, H) {
		if (!n) return null;
		const src = n.src || {};
		if (src.kind === 'net') return subnetTip(n, src, H);
		const deg = st.W.links.filter((l) => !l.skip && (l.a === n.id || l.b === n.id)).length;
		const member = (m) => `${H.esc(m.mac)}${m.ip ? ' ' + H.esc(m.ip) : ''}${m.host ? ' (' + H.esc(m.host) + ')' : ''}` +
			(m.vendor ? ` <span class="pm-dim">${H.esc(m.vendor)}</span>` : '');
		return tipTitle(H.esc(n.label)) + '<table>' +
			tipRow(tr('Category'), nodeCategory(n, src)) +
			(src.mac ? tipRow('MAC', H.esc(src.mac)) : '') +
			(src.vendor ? tipRow(tr('Vendor'), H.esc(src.vendor)) : '') +
			(src.kind === 'macgroup' && src.members ? src.members.map((m, i) => tipRow(i ? '' : 'MAC', member(m))).join('') : '') +
			(n.sub ? tipRow(tr('IP / note'), H.esc(n.sub)) : '') +
			modelRow(n.hostid, H) + poeRow(n.hostid, H) +
			(src.chassis_id ? tipRow(tr('Chassis ID'), H.esc(src.chassis_id)) : '') +
			(src.caps && src.caps.length ? tipRow(tr('Capabilities'), H.esc(src.caps.join(', '))) : '') +
			(src.desc ? tipRow(tr('Description'), H.esc(src.desc)) : '') +
			(src.rid ? tipRow(tr('Router ID'), H.esc(src.rid)) : '') +
			(src.as != null ? tipRow('AS', H.esc(src.as)) : '') +
			peerRows(src, H) +
			tipRow(tr('Lines'), deg) +
			(n.maint ? `<tr><td colspan="2"><b style="color:#c47f17">🔧 ${tr('In maintenance')}</b></td></tr>` : '') +
			(n.prob ? tipRow(tr('Problems'), problemText(n.prob, H)) : '') +
			(n.problem ? tipRow(tr('Problem'), tr('Has link down'), 'pm-c-prob') : '') +
			(hook('deviceTip', n, H) || '') +
			linkRows(n, H) + '</table>' + problemList(n.hostid, H) +
			(n.hostid && zbxMenu() ? `<div class="pm-dim">${tr('Right-click: Zabbix host menu')}</div>` : '');
	}

	// what a device of the map is: added by hand, a Zabbix host, a neighbor not in Zabbix or a device from a MAC
	// address table
	function nodeCategory(n, src) {
		if (!n.auto) return tr('Added manually');
		if (src.inferred) return tr('Inferred from the MAC address table');
		if (src.kind === 'host') return src.in_scope ? tr('Managed device') : tr('Zabbix host (out of scope)');
		return src.proto === 'cdp' ? tr('Not in Zabbix (found by CDP)') : tr('Not in Zabbix (found by LLDP)');
	}

	function subnetTip(n, src, H) {
		return tipTitle(H.esc(n.label)) + '<table>' +
			tipRow(tr('Category'), tr('Subnet')) +
			(src.vlan != null ? tipRow('VLAN', H.esc(n.sub)) : '') +
			tipRow(tr('Devices'), H.esc(src.count)) +
			// the same addresses at several sites: one subnet per site (L3Topology::subnetGroups())
			(src.reused ? tipNote(tr('This subnet is used in several places')) : '') +
			'</table>';
	}

	// a line of the map: a link of the L2 view (LLDP / CDP / MAC address table / drawn by hand), a line to a subnet
	// or between routing neighbors (L3 view)
	function linkTip(l, H) {
		if (!l) return null;
		const a = st.W.nodes[l.a], b = st.W.nodes[l.b];
		if (l.src && l.src.proto === 'ip') return subnetLinkTip(l.src, a, b, H);
		if (l.routing) return routingLinkTip(l.src, a, b, H);
		const m = l.metric, src = l.auto ? l.src : null;
		const vs = st.vlan != null && st.mode === 'l2' && l.auto ? vlanOfLink(l.src, st.vlan) : '';
		const end = (x) => H.esc(x == null ? '-' : x === '' ? tr('None') : x);
		const vrow = (k, x, y) => (x == null && y == null ? '' : tipRow(k, `${end(x)} ⇔ ${end(y)}`));
		return tipTitle(`${H.esc(a.label)} ${H.esc(l.pa || '')} ⇔ ${H.esc(b.label)} ${H.esc(l.pb || '')}`) + '<table>' +
			(src ? vrow('PVID', src.a_pvid, src.b_pvid) + vrow(tr('Tagged VLANs'), src.a_tagged, src.b_tagged) : '') +
			(vs ? `<tr><th>VLAN ${st.vlan}</th><td${vs === 'mis' ? ` style="color:${VLAN_MISMATCH};font-weight:bold"` : ''}>${vs === 'mis' ? tr('VLAN mismatch') : vs === 't' ? tr('Tagged') : tr('Untagged')}</td></tr>` : '') +
			(l.label ? tipRow(tr('Label'), H.esc(l.label)) : '') +
			(src && src.lag ? tipRow(tr('LAG'), H.esc(src.lag)) : '') +
			(src && src.stp ? tipRow(tr('STP'), H.esc(src.stp), 'pm-c-warn') : '') +
			mismatchRows(mismatchOf(l), H) + mtuRow(src, H) +
			(m ? (mismatchOf(l) && mismatchOf(l).speed ? '' : tipRow(tr('Speed'), H.esc(H.fmtSpeed(m.speed) || '-'))) +
				tipRow(tr('In / Out'), `${H.fmtBps(m.in)} / ${H.fmtBps(m.out)}`) +
				tipRow(tr('Utilization'), H.fmtPct(m.util)) +
				(m.problem ? tipRow(tr('Problem'), tr('Link down'), 'pm-c-prob') : '')
				: tipNote(tr('Line not bound to a port (manual)'))) +
			tipNote(linkOrigin(l)) + '</table>';
	}

	// the rows of what differs at the two ends of a link: "1 Gbps ⇔ 100 Mbps", "full ⇔ half"
	function mismatchRows(x, H) {
		if (!x) return '';
		const both = (k, f) => (x[k] ? tipRow(tr(k === 'speed' ? 'Speed' : 'Duplex'),
			`⚠ ${H.esc(f(x[k][0]))} ⇔ ${H.esc(f(x[k][1]))}`, 'pm-c-warn') : '');
		return both('speed', (v) => H.fmtSpeed(v) || String(v)) + both('duplex', String) +
			tipNote(tr('The two ends differ: a device between them that does not send LLDP, or auto-negotiation at one end only.'));
	}

	// the MTU of the two ends, for reference ("1500 ⇔ 9216", or "1500" when both have it): devices report the
	// largest frame or packet they take, 1500 to 10000 by default by vendor, so a difference is no warning
	function mtuRow(src, H) {
		const x = src && src.mtu;
		return x ? tipRow('MTU', H.esc(x[0] === x[1] ? String(x[0]) : `${x[0]} ⇔ ${x[1]}`)) : '';
	}

	function linkOrigin(l) {
		if (!l.auto) return tr('Added manually');
		return l.src.proto === 'mac' ? tr('Inferred from the MAC address table')
			: l.src.proto === 'cdp' ? tr('Detected by CDP') : tr('Detected by LLDP');
	}

	// a line of the L3 view to a subnet: the subnet, the port and address of each end
	function subnetLinkTip(r, a, b, H) {
		const ends = [[a, r.a_port, r.a_ip], ...(r.b_ip ? [[b, r.b_port, r.b_ip]] : [])];
		return tipTitle(`${H.esc(a.label)} ⇔ ${H.esc(b.label)}`) + '<table>' +
			tipRow(tr('Subnet'), H.esc(r.cidr)) +
			ends.map(([nd, port, ip]) => tipRow(H.esc(trunc(nd.label, 24)), `${H.esc(port ? port + ' ' : '')}${H.esc(ip)}`)).join('') +
			// an end placed by its address (no interface of its own): the device of a line to a subnet, the second end
			// of a /30 or /31 between two devices (L3Topology::graph() puts the device with the address first)
			(r.a_ifindex == null || (r.b_ip && r.b_ifindex == null) ? tipNote(tr('Placed by its address')) : '') +
			'</table>';
	}

	// a line of the L3 view between two routing neighbors: the protocol and its state, the address of each end
	function routingLinkTip(r, a, b, H) {
		return tipTitle(`${H.esc(a.label)} ⇔ ${H.esc(b.label)}`) + '<table>' +
			tipRow(H.esc(r.proto.toUpperCase()), H.esc(r.state), r.up ? '' : 'pm-c-prob') +
			[[a, r.a_ip], [b, r.b_ip]].filter((x) => x[1]).map(([nd, ip]) => tipRow(H.esc(trunc(nd.label, 24)), H.esc(ip))).join('') +
			'</table>';
	}

	// routing neighbors of a device that are not on the map (tooltip rows): the protocol, address, router ID or AS,
	// and the state (L3Topology::routingLinks(): "peers", at most 20, "peers_more" left out)
	function peerRows(src, H) {
		return (src.peers || []).map((p) => `<tr><th>${H.esc(p.proto.toUpperCase())}</th><td>${H.esc(p.ip)}` +
			`${p.as != null ? ' AS' + H.esc(p.as) : p.rid ? ' (' + H.esc(p.rid) + ')' : ''} ` +
			`<span${p.up ? ' class="pm-dim"' : ' class="pm-c-prob"'}>${H.esc(p.state)}</span></td></tr>`).join('') +
			(src.peers_more ? `<tr><th></th><td class="pm-dim">+${H.esc(src.peers_more)}</td></tr>` : '');
	}

	// the host of the map data with this hostid (st.hostIdx: made by setData()), null without
	const hostOf = (hostid) => (hostid != null && st.hostIdx && st.hostIdx.get(String(hostid))) || null;

	// the model of a host (template 7.0-11, linklens.device; tooltip row)
	function modelRow(hostid, H) {
		const h = H.deviceLabel ? hostOf(hostid) : null;
		const label = h ? H.deviceLabel(h.device) : '';
		return label ? `<tr><th>${tr('Model')}</th><td>${H.esc(label)}</td></tr>` : '';
	}

	// the PoE power of a device (template 7.0-19): "PoE 703 / 1110 W (63%)", per power source when there are several
	function poeRow(hostid, H) {
		const h = hostOf(hostid), p = h && h.poe;
		if (!p || !H.poeText) return '';
		return tipRow('PoE', H.esc(H.poeText(p)), p.pct >= POE_WARN ? 'pm-c-warn' : '') +
			(p.sources.length > 1 ? p.sources.map((x) => tipRow('', H.esc(H.poeSourceText(x)))).join('') : '');
	}

	// the link of a device / area (tooltip rows)
	function linkRows(o, H) {
		return (o.goto ? `<tr><th>${tr('Link to layout')}</th><td>→ ${H.esc(o.goto)}</td></tr>` : '') +
			(o.url ? `<tr><th>${tr('URL')}</th><td>${H.esc(o.url)}</td></tr>` : '');
	}

	// the most severe problems of a host (names in the severity colors, ✓ acknowledged)
	function problemList(hostid, H) {
		const list = problemListOf(hostid);
		if (!list.length) return '';
		return '<div style="margin-top:4px">' + list.map((p) => {
			const sv = severity(p[1]);
			return `<div style="white-space:normal;max-width:360px"><span style="color:${sv.color}">●</span> ${H.esc(p[0])}${p[2] ? ' <span class="pm-dim">✓</span>' : ''}</div>`;
		}).join('') + '</div>';
	}

	// "3: High 1, Average 2" (highest severity first, in the severity colors)
	function problemText(p, H) {
		const parts = [];
		for (let i = p.by.length - 1; i >= 0; i--) {
			if (!+p.by[i]) continue;
			const sv = severity(i);
			parts.push(`<span style="color:${sv.color}">●</span> ${H.esc(sv.name)} ${+p.by[i]}`);
		}
		return `<b>${p.n}</b> (${parts.join(', ')})`;
	}

	return {tipOf};
}};
