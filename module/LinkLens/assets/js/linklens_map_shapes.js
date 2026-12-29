// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: the SVG of the things of a map (window.LinkLensMapShapes)
 * The markup of a line (color, width and flow from its metrics; VLAN and mismatch marks), a device, an area, a note
 * and the background image. draw() of linklens_map.js puts them into the layers.
 * LinkLensMapShapes.create(viewer, scene): made for each map by create() of linklens_map.js (viewer: what the parts
 * use of the map, see there; scene: LinkLensMapScene).
 */
window.LinkLensMapShapes = {create: function (viewer, scene) {
	'use strict';

	const {END_MISMATCH, esc, GLYPH, NODE_H, NOTE_COLOR, NOTE_LINE_H, textW, fitText, tr, TYPES, VIEW_TYPES,
		VLAN_MISMATCH} = window.LinkLensMapBase;
	const {hook, st, utilColor} = viewer;
	const {areaTitle, areaTitleW, inkOn, NODE_TEXT, nodeW, noteSize, severity} = scene;

	// vs: the line in the VLAN shown ('u' / 't' / 'mis', see vlanOfLink()), undefined when no VLAN is shown
	function linkStyle(l, S, tv, H, vs) {
		const m = l.metric;
		let col = l.color, dash = l.style === 'dashed' ? '10 8' : l.style === 'dotted' ? '1 8' : '';
		if (vs === 'mis') { col = VLAN_MISMATCH; dash = '9 6'; }
		else if (l.routing) { col = l.src.up ? tv['--pmx-link-idle'] : tv['--pmx-link-prob']; dash = '3 6'; }
		else if (!col) {
			if (!m) col = tv['--pmx-link-idle'];
			else if (m.problem) { col = tv['--pmx-link-prob']; dash = dash || '8 7'; }
			// blocked by the spanning tree (a standby line): up, but carries no traffic
			else if (l.auto && l.src && l.src.stp === 'blocking' && m.oper === 1) { col = tv['--pmx-link-idle']; dash = dash || '2 6'; }
			else if (m.oper != null && m.oper !== 1) { col = tv['--pmx-link-down']; dash = dash || '4 7'; }
			else col = utilColor(m.util);
		}
		let pill = vs ? (vs === 'mis' ? tr('VLAN mismatch') : vs === 't' ? tr('Tagged') : tr('Untagged')) : l.label || '';
		if (S.traffic && m && m.in != null) {
			const v = S.util ? H.fmtPct(m.util) : H.fmtBps(Math.max(m.in || 0, m.out || 0));
			pill = pill ? pill + ' · ' + v : v;
		}
		// the ends differ (speed, duplex): "⚠ Duplex" in the label, framed in END_MISMATCH (not in a VLAN view)
		const mis = !vs && mismatchOf(l);
		if (mis) pill = '⚠ ' + mismatchNames(mis) + (pill ? ' · ' + pill : '');
		const width = l.width || (!m || !m.speed ? 3.5 : m.speed >= 40e9 ? 8 : m.speed >= 10e9 ? 6 : m.speed >= 1e9 ? 4 : 3);
		return {col, dash, pill, width, pillCol: mis ? END_MISMATCH : ''};
	}

	// what differs at the two ends of an automatic link: {speed: [a, b], duplex: [a, b]}, null when nothing
	function mismatchOf(l) {
		return l.auto && l.src ? mismatchIn(l.src) : null;
	}

	// the same for a line of the map data
	const mismatchIn = (d) => (d.mismatch && Object.keys(d.mismatch).length ? d.mismatch : null);

	// the names of what differs: "Speed / Duplex"
	function mismatchNames(x) {
		return [['speed', tr('Speed')], ['duplex', tr('Duplex')]]
			.filter(([k]) => x[k]).map(([, name]) => name).join(' / ');
	}

	// an area (sel: " sel" when selected); with a link (layout / URL) its title opens it (not while editing)
	function areaSvg(a, sel) {
		const link = !!(a.goto || a.url), title = areaTitle(a), tw = areaTitleW(a);
		return `<g class="pmx-area${sel}" data-kind="area" data-id="${esc(a.id)}"
					transform="translate(${a.x},${a.y})">
					<rect class="pmx-area-box" width="${a.w}" height="${a.h}" rx="26" fill="${a.color}" fill-opacity=".14" stroke="${a.color}"/>
					<g class="pmx-area-tag" transform="rotate(-2)"${link && !st.editingNow ? ` data-kind="alink" data-id="${esc(a.id)}"` : ''}><rect x="18" y="-14" width="${tw}" height="27" rx="13.5" fill="${a.color}"/>
					<text x="${18 + tw / 2}" y="4">${esc(title)}</text></g></g>`;
	}

	// the background image; selected in the editor: movable (data-kind), with a frame
	function bgSvg(B, selected) {
		return `<image class="pmx-bgimg" href="${esc(B.src || '')}" x="${B.x}" y="${B.y}" width="${B.w}" height="${B.h}"
					preserveAspectRatio="none" opacity="${B.opacity == null ? 1 : B.opacity}"${selected ? ' data-kind="bg" data-id="bg"' : ''}/>` +
			(selected ? `<rect class="pmx-bgsel" x="${B.x}" y="${B.y}" width="${B.w}" height="${B.h}"/>` : '');
	}

	/**
	 * A link with its style and placed labels (linkStyle(), placeLabels()); flow: traffic animation on. The flow
	 * runs the way most of the traffic goes: the metrics are those of the port at the start of the line (end b with
	 * metricAtB), out = from that end, in = towards it; the path is drawn from a to b.
	 */
	function linkSvg({l, g, m, col, dash, pill, pillCol, width, pillAt, portA, portB}, flow, sel) {
		const flowOn = flow && m && m.oper === 1 && !m.problem && (m.in || m.out) > 0;
		const dur = flowOn ? Math.max(0.35, 2.6 - 2.2 * Math.min(1, (m.util || 0) / 60)) : 0;
		const toA = flowOn && ((m.in || 0) > (m.out || 0)) !== !!l.metricAtB;
		let s = `<g class="pmx-link${sel}" data-kind="link" data-id="${esc(l.id)}">
					<path class="pmx-hit" d="${g.d}"/>
					<path class="pmx-line" d="${g.d}" stroke="${col}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>
					${flowOn ? `<path class="pmx-flow${toA ? ' to-a' : ''}" d="${g.d}" style="animation-duration:${dur.toFixed(2)}s"/>` : ''}`;
		if (portA) s += `<text class="pmx-port" x="${portA.x}" y="${portA.y + 3}">${esc(portA.text)}</text>`;
		if (portB) s += `<text class="pmx-port" x="${portB.x}" y="${portB.y + 3}">${esc(portB.text)}</text>`;
		if (pill) {
			const pw = textW(pill, 10) + 16;
			s += `<rect class="pmx-pillbg" x="${pillAt.x - pw / 2}" y="${pillAt.y - 9}" width="${pw}" height="18" rx="9" stroke="${pillCol || col}"${pillCol ? ' stroke-width="2"' : ''}/>
						<text class="pmx-pilltxt" x="${pillAt.x}" y="${pillAt.y + 3.5}">${esc(pill)}</text>`;
		}
		return s + '</g>';
	}

	// a device: icon, name, address, problem / "NEW" marks. Zabbix problems: frame in the color of the highest
	// severity and their number (else, a port with link down: the blinking dot)
	function nodeSvg(n, sel) {
		const w = nodeW(n), h = NODE_H, t = TYPES[n.type] || VIEW_TYPES[n.type] || TYPES.other;
		const col = n.color || t.color;
		const sv = n.prob ? severity(n.prob.sev) : null;
		const cnt = n.prob ? (n.prob.n > 99 ? '99+' : String(n.prob.n)) : '';
		const bw = Math.max(18, textW(cnt, 10) + 10);
		return `<g class="pmx-node ${n.cls}${sv ? ' pmx-sev' : ''}${sel}" data-kind="node" data-id="${esc(n.id)}"
					transform="translate(${n.x},${n.y})"${sv ? ` style="--pmx-sev:${sv.color}"` : ''}>
					<rect class="pmx-shadow" x="${-w / 2 + 3}" y="${-h / 2 + 5}" width="${w}" height="${h}" rx="16"/>
					<rect class="pmx-box" x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="16"/>
					<circle class="pmx-ico-bg" cx="${-w / 2 + 25}" cy="0" r="16" fill="${col}"/>
					<g class="pmx-ico" transform="translate(${-w / 2 + 25},0)">${GLYPH[n.type] || GLYPH.other}</g>
					<text class="pmx-label" x="${-w / 2 + 48}" y="${n.sub ? -2 : 4}">${esc(fitText(n.label, 22, 12.5, w - NODE_TEXT))}</text>
					${n.sub ? `<text class="pmx-sub" x="${-w / 2 + 48}" y="13">${esc(fitText(n.sub, 26, 10, w - NODE_TEXT))}</text>` : ''}
					${sv ? `<g class="pmx-badge" transform="translate(${w / 2 - 4},${-h / 2 + 2})"><rect x="${-bw / 2}" y="-9" width="${bw}" height="18" rx="9" fill="${sv.color}"/><text y="3.5" fill="${inkOn(sv.color)}">${cnt}</text></g>`
						: n.problem ? `<circle class="pmx-alert" cx="${w / 2 - 9}" cy="${-h / 2 + 9}" r="6"/>` : ''}
					${n.isNew ? `<g class="pmx-new" transform="translate(${w / 2 - 8},${-h / 2 - 3}) rotate(10)"><rect x="-18" y="-9" width="36" height="17" rx="8.5"/><text y="3">NEW</text></g>` : ''}
					${n.maint ? `<g class="pmx-maint" transform="translate(${-w / 2 + 6},${-h / 2 + 4})"><circle r="9" fill="#e8a33d"/><path d="${WRENCH}"/></g>` : ''}
					${n.url || n.goto ? `<g class="pmx-nlink" transform="translate(${w / 2 - 6},${h / 2 - 4})"${st.editingNow ? '' : ` data-kind="nlink" data-id="${esc(n.id)}"`}><circle r="9"/><path d="M-3 3L3.5-3.5M-1-3.5h4.5V1"/></g>` : ''}
					${hook('deviceMarkup', n, w, h) || ''}
					</g>`;
	}
	// wrench of the maintenance badge (centered on 0,0)
	const WRENCH = 'M3.6-4.3a2.6 2.6 0 0 0-3.4 3.3L-4.3 3.5a1 1 0 0 0 1.4 1.4L1.6.4a2.6 2.6 0 0 0 3.3-3.4L3.2-1.3 1.9-1.8 1.4-3.1z';

	const noteRot = (n) => (n.rot == null ? -1.5 : n.rot);

	// a sticky note
	function noteSvg(n, sel) {
		const s = noteSize(n);
		return `<g class="pmx-note${sel}" data-kind="note" data-id="${esc(n.id)}"
					transform="translate(${n.x},${n.y}) rotate(${noteRot(n)})${s.k !== 1 ? ` scale(${s.k})` : ''}">
					<rect x="3" y="5" width="${s.bw}" height="${s.bh}" rx="4" fill="rgba(80,60,30,.10)"/>
					<rect class="paper" width="${s.bw}" height="${s.bh}" rx="4" fill="${n.color || NOTE_COLOR}"/>
					<rect x="${s.bw / 2 - 22}" y="-7" width="44" height="14" rx="2" fill="rgba(255,255,255,.55)" transform="rotate(2 ${s.bw / 2} 0)"/>
					${s.lines.map((ln, i) => `<text x="14" y="${24 + i * NOTE_LINE_H}">${esc(ln)}</text>`).join('')}</g>`;
	}

	return {linkStyle, mismatchOf, mismatchIn, areaSvg, bgSvg, linkSvg, nodeSvg, noteRot, noteSvg};
}};
