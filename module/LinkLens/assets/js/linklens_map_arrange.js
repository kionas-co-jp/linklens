// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: automatic arrangement (window.LinkLensMapArrange)
 * The positions of the devices a layout does not place, and the icon a device gets when the layout has none.
 * Plain functions of the graph (no state of a map).
 */
window.LinkLensMapArrange = (function () {
	'use strict';

	const {CORE_CANDIDATES_MAX, GRID, maxOf, NODE_H} = window.LinkLensMapBase;

	// ---------------------------------------------------------------- automatic arrangement
	// Positions of the devices a layout does not place: arrangeLayout(style, ids, edges, infraSet, widthOf, up) gives
	// {id: {x, y}} for the node ids and lines [[a, b], ...] of a view. Pure functions of the graph (no state of a map):
	// layerGraph() finds the core of each part of the network and the layers around it, then placeTree() (layered,
	// top to bottom or left to right), placeRadial() or placeGrid() place them. The Zabbix map generation of LinkLens
	// Pro arranges the same way.

	/** An infrastructure device (a Zabbix host, a router, a switch): what the layers are made of. */
	function isInfra(n) {
		if (n.inferred) return false;
		const c = n.caps || [];
		return n.kind === 'host' || c.includes('router')
			|| (c.includes('bridge') && !c.includes('phone') && !c.includes('wlan') && !c.includes('station'));
	}

	/** Device type (icon) of a node of the map data, from what it is and the capabilities LLDP / CDP advertise. */
	function autoType(n) {
		// from the MAC address tables: a Zabbix host (a server, as it has no LLDP), a device, a group (hub)
		if (n.inferred && n.kind === 'host') return 'server';
		if (n.kind === 'mac') return 'pc';
		if (n.kind === 'macgroup') return n.count <= 8 ? 'switch' : 'other';
		const c = n.caps || [];
		// a Zabbix host: by what its neighbors see it advertise (LinkLensRepository::buildGraph())
		if (n.kind === 'host') return c.includes('router') && !c.includes('bridge') ? 'router' : 'switch';
		if (c.includes('router') && !c.includes('bridge')) return 'router';
		if (c.includes('wlan')) return 'wlan';
		if (c.includes('phone')) return 'phone';
		if (c.includes('bridge')) return 'switch';
		if (c.includes('station')) return 'pc';
		return 'server';
	}

	/**
	 * Layers of the graph: per connected component, multi-source BFS from the core and ordering of the layers to
	 * reduce crossings; isolated nodes separately.
	 * The core is the center of the component: the infrastructure node with the fewest hops to the other
	 * infrastructure nodes (phones, APs, PCs count a tenth: a switch with many of them is not the center for
	 * that), with the infrastructure neighbors that share most of its neighbors (the other switch of a redundant
	 * core pair, a stack). So a lone switch is the core of its phones and APs, and switches in a cascade hang one
	 * under the other.
	 */
	function layerGraph(ids, edges, infraSet) {
		const adj = {};
		ids.forEach((i) => { adj[i] = new Set(); });
		edges.forEach(([a, b]) => {
			if (adj[a] && adj[b] && a !== b) { adj[a].add(b); adj[b].add(a); }
		});
		const deg = {};
		ids.forEach((n) => { deg[n] = [[...adj[n]].filter((x) => infraSet.has(x)).length, adj[n].size]; });
		const cmp = (x, y) => (deg[y][0] - deg[x][0]) || (deg[y][1] - deg[x][1]) || (x < y ? -1 : x > y ? 1 : 0);
		const order = ids.slice().sort(cmp);
		const layer = {}, comps = [];
		order.forEach((root) => {
			if (root in layer || !adj[root].size) return;
			const comp = [root], seen = new Set([root]);
			for (let i = 0; i < comp.length; i++) {
				adj[comp[i]].forEach((nb) => { if (!seen.has(nb)) { seen.add(nb); comp.push(nb); } });
			}
			const core = coreOf(comp, adj, infraSet, cmp);
			const q = [];
			core.forEach((c) => { layer[c] = 0; q.push(c); });
			for (let i = 0; i < q.length; i++) {
				const cur = q[i];
				[...adj[cur]].sort(cmp).forEach((nb) => { if (!(nb in layer)) { layer[nb] = layer[cur] + 1; q.push(nb); } });
			}
			const rows = [];
			for (let i = 0, last = maxOf(comp.map((n) => layer[n])); i <= last; i++) rows.push([]);
			comp.sort(cmp).forEach((n) => rows[layer[n]].push(n));
			orderRows(rows, adj, cmp);
			comps.push(rows);
		});
		return {adj, comps, isolated: order.filter((n) => !adj[n].size)};
	}

	// the core of a component (see layerGraph): its center, and the infrastructure neighbors of the center with
	// mostly the same infrastructure neighbors
	function coreOf(comp, adj, infraSet, cmp) {
		let cand = comp.filter((n) => infraSet.has(n));
		if (!cand.length) cand = comp;
		// many candidates: the best connected (a hop count from each is a BFS over the component)
		if (cand.length > CORE_CANDIDATES_MAX) cand = cand.slice().sort(cmp).slice(0, CORE_CANDIDATES_MAX);
		// hops (x 10 to an infrastructure node, x 1 to another: integers, the same in the PHP module and the CLI)
		const hops = {};
		cand.forEach((c) => {
			const dist = new Map([[c, 0]]), q = [c];
			let sum = 0;
			for (let i = 0; i < q.length; i++) {
				const d = dist.get(q[i]) + 1;
				adj[q[i]].forEach((nb) => {
					if (!dist.has(nb)) { dist.set(nb, d); sum += infraSet.has(nb) ? 10 * d : d; q.push(nb); }
				});
			}
			hops[c] = sum;
		});
		const best = cand.slice().sort((a, b) => (hops[a] - hops[b]) || cmp(a, b))[0];
		// infrastructure neighbors of n and of the center, but those in skip: [shared, all of the two]
		const overlap = (n, skip) => {
			const a = [...adj[n]].filter((x) => infraSet.has(x) && !skip.has(x));
			const b = new Set([...adj[best]].filter((x) => infraSet.has(x) && !skip.has(x)));
			const shared = a.filter((x) => b.has(x)).length;
			return [shared, a.length + b.size - shared];
		};
		// at least half of their infrastructure neighbors in common; then again without the other candidates: a
		// dual-homed access switch shares only the other core switch (and an access switch it is linked to)
		const first = [...adj[best]].filter((n) => n in hops && 2 * hops[n] <= 3 * hops[best]).filter((n) => {
			const [shared, all] = overlap(n, new Set([best, n]));
			return 2 * shared >= all;
		});
		const skip = new Set([best, ...first]);
		const twins = first.filter((n) => {
			const [shared, all] = overlap(n, skip);
			return shared >= 2 && 2 * shared >= all;
		});
		return [best, ...twins].sort(cmp);
	}

	/**
	 * Order of the nodes in each layer, from the top: by the mean position of their neighbors in the layer above
	 * (barycenter; a node without any at the end). Nodes linked within a layer (two core switches, access switches
	 * linked to each other) stay side by side, ordered as a group: the line between them is level, and would
	 * cross the devices in between.
	 */
	function orderRows(rows, adj, cmp) {
		const pos = {}, lay = {};
		rows.forEach((r, i) => r.forEach((n, k) => { lay[n] = i; pos[n] = k; }));
		rows.forEach((row, i) => {
			const bc = {};
			row.forEach((n) => {
				const ps = [...adj[n]].filter((x) => lay[x] === i - 1).map((x) => pos[x]);
				bc[n] = ps.length ? ps.reduce((s, v) => s + v, 0) / ps.length : 1e9;
			});
			// groups: the nodes of this layer joined by lines within it
			const group = {};
			row.forEach((n) => {
				if (n in group) return;
				const g = [n];
				group[n] = g;
				for (let k = 0; k < g.length; k++) {
					adj[g[k]].forEach((x) => { if (lay[x] === i && !(x in group)) { group[x] = g; g.push(x); } });
				}
				const known = g.filter((x) => bc[x] < 1e9);
				g.key = known.length ? known.reduce((s, x) => s + bc[x], 0) / known.length : 1e9;
				g.first = g.slice().sort(cmp)[0];
			});
			row.sort((x, y) => (group[x].key - group[y].key) || cmp(group[x].first, group[y].first)
				|| (bc[x] - bc[y]) || cmp(x, y));
			row.forEach((n, k) => { pos[n] = k; });
		});
	}

	const snapPos = (x, y) => ({x: Math.round(x / GRID) * GRID, y: Math.round(y / GRID) * GRID});
	const LAYOUT_M = 100;

	/**
	 * Layers as a tree: tb = layers as rows from the top, lr = as columns from the left. Every node hangs under one
	 * neighbor in the layer before it (the one with the fewest children so far), each parent centered over its
	 * children; the core (first layer) is a row centered over the whole second layer. Children without children of
	 * their own (phones, APs, PCs, servers, ...) are packed in a block of staggered lines right under their parent
	 * instead of spreading over the whole layer, so a switch stays next to what is plugged into it and its lines
	 * stay short. The width of these blocks is the one that gives each component the shape closest to the screen.
	 * Components are packed in shelves, isolated nodes in rows below.
	 * up: routers, firewalls, Internet lines (by their icon). Those next to the core with nothing but more of them
	 * behind (the way out to the Internet or the WAN) go above the core (tb) / left of it (lr), as drawn by hand.
	 */
	function placeTree(G, widthOf, vertical, up) {
		const pos = {};
		const ratio = (p) => Math.abs(Math.log((p.w + 1) / (p.h + 1) / (vertical ? 2 : 1.6)));
		// fewer, longer lines unless shorter ones give a clearly better shape
		const parts = G.comps.map((rows) => [48, 32, 24, 16, 12, 10, 8, 6, 5, 4, 3]
			.map((cap) => treePart(G, rows, widthOf, vertical, cap, up))
			.reduce((best, p) => (ratio(p) < ratio(best) - 0.08 ? p : best)));
		// shelves: components side by side up to about a screen ratio, then the next shelf below
		const area = parts.reduce((s, p) => s + p.w * p.h, 0);
		const maxRow = Math.max(0, maxOf(parts.map((p) => p.w)), Math.sqrt(area) * 1.8);
		let x = 0, y = 0, rowH = 0;
		parts.forEach((p) => {
			if (x > 0 && x + p.w > maxRow) { x = 0; y += rowH + 140; rowH = 0; }
			Object.keys(p.pos).forEach((n) => {
				pos[n] = snapPos(LAYOUT_M + x + p.pos[n].x - p.x0, LAYOUT_M + y + p.pos[n].y - p.y0);
			});
			x += p.w + 160;
			rowH = Math.max(rowH, p.h);
		});
		const n = G.isolated.length;
		placeRows(G.isolated, widthOf, LAYOUT_M, LAYOUT_M + y + rowH + (parts.length ? 120 : 0),
			Math.max(6, Math.ceil(Math.sqrt(n * 2))), pos);
		return pos;
	}

	/**
	 * One component of placeTree() (rows: its layers), leaves of a parent in lines of at most cap: positions {x, y}
	 * (node centers) and the bounding box {x0, y0, w, h}.
	 */
	function treePart(G, rows, widthOf, vertical, cap, up) {
		const ROOT = '\u0000core';           // the core row, as one node over the second layer
		const UP = '\u0000up';               // the same above the core: what is lifted (placeTree())
		const roots = rows[0];
		const GAP = vertical ? 56 : 34;       // between neighbor subtrees / leaves along a layer
		const pitch0 = maxOf(roots.map((n) => (vertical ? widthOf(n) : NODE_H))) + (vertical ? 190 : 110);
		// "breadth": the size along a layer (x in tb), "depth": across the layers (y in tb)
		const breadth = (n) => (n === ROOT ? (roots.length - 1) * pitch0 + NODE_H : n === UP ? 0 : vertical ? widthOf(n) : NODE_H);
		// the second layer hangs from the core row, the layers below it as in treeKids()
		const kids = Object.assign(treeKids(G, rows, 2), {[ROOT]: (rows[1] || []).slice()});
		const layerOf = {[ROOT]: 0};
		rows.forEach((r, li) => r.forEach((n) => { layerOf[n] = li; }));
		// lifted above the core: an upstream node of the second layer with only upstream nodes under it
		const upstream = (n) => up.has(n) && kids[n].every(upstream);
		kids[UP] = up.size ? kids[ROOT].filter(upstream) : [];
		kids[ROOT] = kids[ROOT].filter((n) => !kids[UP].includes(n));
		layerOf[UP] = 0;
		// depth of each layer: tb rows 170 apart; lr columns by the widest nodes, with room for the link labels
		const maxW = rows.map((r) => maxOf(r.map(widthOf)));
		const gap = [0];
		for (let li = 1; li < rows.length; li++) gap.push(vertical ? 170 : maxW[li - 1] / 2 + 200 + maxW[li] / 2);
		const W = {}, slots = {};
		function block(leaves) {
			const n = leaves.length;
			// never more lines than leaves in a line
			const per = Math.min(n, Math.max(cap, Math.ceil(Math.sqrt(n))));
			const lines = Math.ceil(n / per), cell = maxOf(leaves.map(breadth)) + GAP;
			const step = vertical ? NODE_H + 46 : maxOf(leaves.map(widthOf)) + 46;
			return {ids: leaves, per, cell, step, w: per * cell - GAP + (lines > 1 ? cell / 2 : 0)};
		}
		function measure(n) {
			const list = kids[n].filter((c) => kids[c].length).map((c) => ({id: c, w: measure(c)}));
			const leaves = kids[n].filter((c) => !kids[c].length);
			// leaves in the middle: the parent stays above them
			if (leaves.length) list.splice(Math.floor(list.length / 2), 0, block(leaves));
			const cw = list.reduce((s, x) => s + x.w, 0) + Math.max(0, list.length - 1) * GAP;
			slots[n] = {list, cw};
			return (W[n] = Math.max(breadth(n), cw));
		}
		const uv = {};
		function place(n, u0) {
			const d = layerOf[n], s = slots[n];
			uv[n] = {u: u0 + W[n] / 2, li: d, line: 0};
			let u = u0 + (W[n] - s.cw) / 2;
			s.list.forEach((x) => {
				if (!x.ids) place(x.id, u);
				else {
					// lines after the first shifted by half a cell: the lines to the far ones pass between the near ones
					x.ids.forEach((c, k) => {
						const line = Math.floor(k / x.per);
						uv[c] = {u: u + (k % x.per) * x.cell + (line % 2 ? x.cell / 2 : 0) + (x.cell - GAP) / 2,
							li: d + 1, line, step: x.step};
					});
				}
				u += x.w + GAP;
			});
		}
		measure(ROOT);
		place(ROOT, 0);
		const mid = uv[ROOT].u;
		delete uv[ROOT];
		roots.forEach((r, k) => { uv[r] = {u: mid + (k - (roots.length - 1) / 2) * pitch0, li: 0, line: 0}; });
		// the lifted part: centered over the core, its layers upwards (leaves in lines further up)
		const below = new Set(Object.keys(uv));
		if (kids[UP].length) {
			measure(UP);
			place(UP, mid - W[UP] / 2);
			delete uv[UP];
			Object.keys(uv).forEach((n) => { if (!below.has(n)) uv[n].up = true; });
		}
		const depthAt = [0], upAt = [0];
		for (let li = 1; li < rows.length; li++) {
			depthAt.push(depthAt[li - 1] + layerGap(G, rows, li, uv, gap[li], breadth, widthOf, vertical));
			upAt.push(upAt[li - 1] + gap[li]);
		}
		Object.values(uv).forEach((p) => {
			p.v = p.up ? -(upAt[p.li] + p.line * (p.step || 0)) : depthAt[p.li] + p.line * (p.step || 0);
		});
		const out = {};
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		Object.keys(uv).forEach((n) => {
			const p = out[n] = vertical ? {x: uv[n].u, y: uv[n].v} : {x: uv[n].v, y: uv[n].u};
			const w = widthOf(n) / 2;
			x0 = Math.min(x0, p.x - w); x1 = Math.max(x1, p.x + w);
			y0 = Math.min(y0, p.y - NODE_H / 2); y1 = Math.max(y1, p.y + NODE_H / 2);
		});
		return {pos: out, x0, y0, w: x1 - x0, h: y1 - y0};
	}

	/**
	 * Distance between layer li - 1 and li of treePart(): at least base, more where a line to a node far to the side
	 * would cross the box of the node next to it in the same layer (the line from the layer above meets the layer at
	 * a shallow angle). Only the first line of each layer (a block of leaves has more) is looked at; at most
	 * base + 260.
	 */
	function layerGap(G, rows, li, uv, base, breadth, widthOf, vertical) {
		const first = rows[li].filter((n) => uv[n] && !uv[n].line && !uv[n].up).sort((a, b) => uv[a].u - uv[b].u);
		const us = first.map((n) => uv[n].u);
		let need = base;
		first.forEach((c, ci) => {
			G.adj[c].forEach((p) => {
				if (!uv[p] || uv[p].up || uv[p].li !== li - 1) return;
				const x = uv[c].u - uv[p].u, dir = Math.sign(x);
				// the node next to c on the side of p, if it is between them
				const qi = ci - dir;
				if (!dir || qi < 0 || qi >= first.length || (us[qi] - uv[p].u) * dir <= 0) return;
				const q = first[qi], s = Math.abs(us[ci] - us[qi]), bu = breadth(q) / 2;
				const bv = (vertical ? NODE_H : widthOf(q)) / 2 + 8;
				if (s > bu + 1) need = Math.max(need, Math.abs(x) * bv / (s - bu));
			});
		});
		return Math.round(Math.min(need, base + 260));
	}

	/**
	 * Each component as a radial tree around its core (ellipses: nodes are wider than tall), components side by
	 * side, isolated nodes in rows below. Every node hangs under one neighbor in the ring further in (as in
	 * treePart()); each subtree gets a wedge of the circle in proportion to its leaves, its node in the middle of
	 * it, so a switch's devices are around it and the subtrees do not cross. One core node is in the center,
	 * several are on a small ring (each in the middle of its wedge). The radius of a ring is the smallest at which
	 * its neighbor nodes do not touch, and at least one link length (with its labels) out of the ring before.
	 */
	function placeRadial(G, widthOf) {
		const pos = {};
		let left = LAYOUT_M, bottom = LAYOUT_M;
		G.comps.forEach((rows) => {
			const kids = treeKids(G, rows), roots = rows[0], ROOT = '\u0000core';
			// several core nodes (a redundant pair): the second ring hangs under the core as a whole, in the order of
			// its layer (each of its nodes is usually linked to all the core nodes)
			kids[ROOT] = roots.length > 1 ? (rows[1] || []).slice() : roots.slice();
			if (roots.length > 1) roots.forEach((r) => { kids[r] = []; });
			const leaves = {};
			const count = (n) => (leaves[n] = kids[n].length ? kids[n].reduce((s, c) => s + count(c), 0) : 1);
			const total = count(ROOT);
			const ang = {}, depth = {};
			// wedges: from the top, clockwise
			function wedge(n, a0, d) {
				const a1 = a0 + 2 * Math.PI * leaves[n] / total;
				ang[n] = (a0 + a1) / 2;
				depth[n] = d;
				let a = a0;
				kids[n].forEach((c) => { wedge(c, a, d + 1); a += 2 * Math.PI * leaves[c] / total; });
			}
			wedge(ROOT, -1.5 * Math.PI, roots.length > 1 ? 0 : -1);
			delete ang[ROOT]; delete depth[ROOT];
			// the core nodes on the innermost ring, evenly
			if (roots.length > 1) roots.forEach((r, k) => { ang[r] = -Math.PI / 2 + 2 * Math.PI * k / roots.length; depth[r] = 0; });
			// radii: rx of each ring (ry = 0.6 rx at least, and 150 further out than the ring before)
			const rings = [];
			Object.keys(depth).forEach((n) => { (rings[depth[n]] = rings[depth[n]] || []).push(n); });
			const R = [];
			rings.forEach((ring, d) => {
				ring.sort((x, y) => ang[x] - ang[y]);
				let need = 0;
				if (ring.length > 1) {
					ring.forEach((n, k) => {
						const m = ring[(k + 1) % ring.length];
						const dc = Math.abs(Math.cos(ang[n]) - Math.cos(ang[m])), ds = Math.abs(Math.sin(ang[n]) - Math.sin(ang[m]));
						// apart side by side or one above the other, whichever needs the smaller radius
						const byX = dc > 1e-6 ? ((widthOf(n) + widthOf(m)) / 2 + 30) / dc : Infinity;
						const byY = ds > 1e-6 ? (NODE_H + 24) / (0.6 * ds) : Infinity;
						need = Math.max(need, Math.min(byX, byY));
					});
				}
				// one core node: in the center
				const rx = d === 0 ? (ring.length > 1 ? Math.max(need, 120) : 0) : Math.max(R[d - 1].rx + 220, need);
				const ry = d === 0 ? rx * 0.6 : Math.max(R[d - 1].ry + 150, rx * 0.6);
				R.push({rx, ry, outer: rx + maxOf(ring.map(widthOf)) / 2});
			});
			const local = {};
			Object.keys(ang).forEach((n) => {
				const r = R[depth[n]];
				local[n] = {x: r.rx * Math.cos(ang[n]), y: r.ry * Math.sin(ang[n])};
			});
			const outer = maxOf(R.map((r) => r.outer));
			const outerY = maxOf(Object.values(local).map((p) => Math.abs(p.y))) + NODE_H;
			Object.keys(local).forEach((n) => { pos[n] = snapPos(left + outer + local[n].x, LAYOUT_M + outerY + local[n].y); });
			left += 2 * outer + 120;
			bottom = Math.max(bottom, LAYOUT_M + 2 * outerY);
		});
		placeRows(G.isolated, widthOf, LAYOUT_M, bottom + 80, 8, pos);
		return pos;
	}

	/**
	 * The tree of a component (rows: its layers): every node of a layer (from the layer first on) under one neighbor in
	 * the layer before (the one with the fewest children so far), in the order of the layer. {node: [children]}
	 */
	function treeKids(G, rows, first = 1) {
		const kids = {}, layerOf = {}, rank = {};
		rows.forEach((r, li) => r.forEach((n, k) => { layerOf[n] = li; rank[n] = k; kids[n] = []; }));
		for (let li = first; li < rows.length; li++) {
			rows[li].forEach((n) => {
				const ups = [...G.adj[n]].filter((x) => layerOf[x] === li - 1)
					.sort((a, b) => (kids[a].length - kids[b].length) || (rank[a] - rank[b]));
				kids[ups[0]].push(n);
			});
		}
		return kids;
	}

	// all nodes in a grid: core first, then layer by layer (neighbors stay close), isolated nodes last
	function placeGrid(G, widthOf) {
		const order = G.comps.flat(2).concat(G.isolated), pos = {};
		placeRows(order, widthOf, LAYOUT_M, LAYOUT_M, Math.max(3, Math.round(Math.sqrt(order.length * 1.6))), pos);
		return pos;
	}

	function placeRows(ids, widthOf, x0, y0, perRow, pos) {
		if (!ids.length) return;
		const cell = maxOf(ids.map(widthOf)) + 60;
		ids.forEach((n, i) => { pos[n] = snapPos(x0 + cell / 2 + (i % perRow) * cell, y0 + Math.floor(i / perRow) * (NODE_H + 72)); });
	}

	// style: settings.arrange / l3_arrange (tb, lr, radial, grid; labels in ARRANGES of linklens_map_edit.js)
	// up: upstream nodes (routers, firewalls, Internet lines), above the core in tb / lr (placeTree())
	function arrangeLayout(style, ids, edges, infraSet, widthOf, up = new Set()) {
		const G = layerGraph(ids, edges, infraSet);
		if (style === 'radial') return placeRadial(G, widthOf);
		if (style === 'grid') return placeGrid(G, widthOf);
		return placeTree(G, widthOf, style !== 'lr', up);
	}

	return {isInfra, autoType, layerGraph, arrangeLayout};
})();
