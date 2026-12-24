// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: VLAN lists, lines and label places (window.LinkLensMapGeom)
 * The VLAN IDs of a port as ranges, the geometry of a line between two devices (straight, with bends, with right
 * angles) and the free place of a label next to a line. Plain functions of their arguments (no state of a map).
 */
window.LinkLensMapGeom = (function () {
	'use strict';

	const {ELBOW_RADIUS, NODE_H, VLAN_MAX} = window.LinkLensMapBase;

	// Ranges of VLAN IDs as the template writes them ("10,20,30-40") as spans [[from, to], ...] in ascending order
	// that neither overlap nor touch, within 1 to VLAN_MAX; at most VLAN_MAX ranges are read (the text is data of
	// the device: its size must not decide the work). As Vlans::spans() of the module.
	function vlanSpans(ranges) {
		const spans = [];
		String(ranges == null ? '' : ranges).split(',', VLAN_MAX).forEach((r) => {
			const m = r.match(/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/);
			if (!m) return;
			const from = Math.max(1, +m[1]), to = Math.min(m[2] ? +m[2] : +m[1], VLAN_MAX);
			if (from <= to) spans.push([from, to]);
		});
		spans.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
		const out = [];
		spans.forEach(([from, to]) => {
			const last = out[out.length - 1];
			if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
			else out.push([from, to]);
		});
		return out;
	}
	// the VLAN IDs of ranges: each once, ascending
	function vlanIds(ranges) {
		const out = [];
		vlanSpans(ranges).forEach(([from, to]) => { for (let v = from; v <= to; v++) out.push(v); });
		return out;
	}
	const inRanges = (ranges, v) => vlanSpans(ranges).some(([from, to]) => from <= v && v <= to);

	// ---------------------------------------------------------------- line geometry
	// A line from a to b: its path d, point at(t) for t 0..1 from a to b, length len, handle (where the editor's
	// handle is) and drag(p) (the bend for the handle dragged to p). Pure functions of the end points.

	/** A curve from a to b (a quadratic curve; bend: offset of its middle along the normal, 0: straight). */
	function geom(a, b, bend) {
		const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
		const nx = -dy / len, ny = dx / len;
		const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
		const c = {x: mx + nx * bend * 2, y: my + ny * bend * 2};
		const at = (t) => ({
			x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
			y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y
		});
		return {d: `M${a.x} ${a.y}Q${c.x} ${c.y} ${b.x} ${b.y}`, at, nx, ny, mx, my, len, handle: at(0.5),
			drag: (p) => (p.x - mx) * nx + (p.y - my) * ny};
	}

	/**
	 * A right-angle line from a to b: horizontal, vertical, horizontal (horiz) or vertical, horizontal, vertical.
	 * The arrangement style of the view (style: settings.arrange / l3_arrange) decides: layered top to bottom,
	 * vertical first unless the devices are side by side (one layer); left to right, horizontal first unless one is
	 * above the other; else the way the devices are further apart. shift moves the middle segment from halfway (the
	 * bend of the line); par: the distance of a parallel line between the same devices, which runs beside the others
	 * (its middle segment shifted so that they do not cross). The corners are rounded.
	 */
	function elbowGeom(a, b, shift, par, style) {
		const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
		const horiz = style === 'tb' ? dy < NODE_H : style === 'lr' ? dx >= 120 : dx >= dy;
		const turn = Math.sign(b.x - a.x) * Math.sign(b.y - a.y);
		const base = horiz ? (a.x + b.x) / 2 - par * turn : (a.y + b.y) / 2 - par * turn, m = base + shift;
		const pts = horiz
			? [{x: a.x, y: a.y + par}, {x: m, y: a.y + par}, {x: m, y: b.y + par}, {x: b.x, y: b.y + par}]
			: [{x: a.x + par, y: a.y}, {x: a.x + par, y: m}, {x: b.x + par, y: m}, {x: b.x + par, y: b.y}];
		const g = polyline(pts);
		const mid = {x: (pts[1].x + pts[2].x) / 2, y: (pts[1].y + pts[2].y) / 2};
		return Object.assign(g, {handle: mid, mx: mid.x, my: mid.y, points: pts, horiz,
			drag: (p) => (horiz ? p.x : p.y) - base});
	}

	// a path through points: d with rounded corners, at(t) by length along it
	function polyline(pts) {
		const segs = [];
		let len = 0;
		for (let i = 1; i < pts.length; i++) {
			const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
			segs.push({p: pts[i - 1], q: pts[i], l, from: len});
			len += l;
		}
		const at = (t) => {
			const want = Math.max(0, Math.min(1, t)) * len;
			const s = segs.find((x) => want <= x.from + x.l) || segs[segs.length - 1];
			const k = s.l ? (want - s.from) / s.l : 0;
			return {x: s.p.x + (s.q.x - s.p.x) * k, y: s.p.y + (s.q.y - s.p.y) * k};
		};
		let d = `M${pts[0].x} ${pts[0].y}`;
		for (let i = 1; i < pts.length - 1; i++) {
			const r = Math.min(ELBOW_RADIUS, segs[i - 1].l / 2, segs[i].l / 2);
			const c = pts[i], p = pts[i - 1], q = pts[i + 1];
			const u = segs[i - 1].l ? r / segs[i - 1].l : 0, v = segs[i].l ? r / segs[i].l : 0;
			d += `L${c.x + (p.x - c.x) * u} ${c.y + (p.y - c.y) * u}Q${c.x} ${c.y} ${c.x + (q.x - c.x) * v} ${c.y + (q.y - c.y) * v}`;
		}
		const e = pts[pts.length - 1];
		return {d: d + `L${e.x} ${e.y}`, at, len: len || 1};
	}

	// Grid index of placed rectangles {x1, y1, x2, y2}; cost() = area of a rectangle covered by placed ones.
	function rectIndex() {
		const C = 80, cells = new Map();
		const keys = (r) => {
			const out = [];
			for (let gx = Math.floor(r.x1 / C); gx <= Math.floor(r.x2 / C); gx++) {
				for (let gy = Math.floor(r.y1 / C); gy <= Math.floor(r.y2 / C); gy++) out.push(gx + ',' + gy);
			}
			return out;
		};
		return {
			add(r) {
				keys(r).forEach((k) => { if (!cells.has(k)) cells.set(k, []); cells.get(k).push(r); });
			},
			cost(r) {
				const seen = new Set();
				let c = 0;
				keys(r).forEach((k) => (cells.get(k) || []).forEach((o) => {
					if (seen.has(o)) return;
					seen.add(o);
					const w = Math.min(r.x2, o.x2) - Math.max(r.x1, o.x1), h = Math.min(r.y2, o.y2) - Math.max(r.y1, o.y1);
					if (w > 0 && h > 0) c += w * h;
				}));
				return c;
			}
		};
	}

	// first candidate {x, y} whose w x h box is free, else (unless freeOnly) the one overlapping least;
	// the chosen box is indexed
	function pickSpot(idx, cands, w, h, freeOnly) {
		let best = null;
		for (const p of cands) {
			const r = {x1: p.x - w / 2, y1: p.y - h / 2, x2: p.x + w / 2, y2: p.y + h / 2};
			const cost = idx.cost(r);
			if (!best || cost < best.cost) best = {p, r, cost};
			if (!cost) break;
		}
		if (!best || (freeOnly && best.cost)) return null;
		idx.add(best.r);
		return best.p;
	}

	return {vlanIds, inRanges, geom, elbowGeom, rectIndex, pickSpot};
})();
