// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the ports of a front panel in the chassis and groups they are drawn in
 *
 * Without a definition the panel is one chassis with the ports in groups of the same name prefix ("Gi1/0/", "Te1/1/"),
 * two rows each. A front panel definition (lib/PanelStore.php: one per model, or one for a host; made with the editor,
 * linklens_panel_edit.js) arranges them:
 *
 *   {rows: 1 | 2, order: 'alt' | 'half', units: bool, blocks: [...], hidden: [port name, ...]}
 *
 *   rows, order  the rows of a group: 2 rows with the ports alternating (1 above 2, 3 above 4: 'alt', as without a
 *                definition) or with the first half above the second ('half'), or 1 row
 *   blocks       the groups in their order: {match, from, to, label, rows, order, split, below, break}
 *                  match     the name prefix of its ports (the name without the number at its end)
 *                  from, to  only the ports with a number in this range (the part of a prefix: "25 to 28")
 *                  label     shown instead of the prefix
 *                  rows, order  for this group, when not those of the definition
 *                  split     a gap after every so many ports
 *                  below     the group is drawn below the group before it on its chassis, which is then its top row
 *                            and this group its bottom row (each in one row): two groups that are the two rows of the
 *                            ports, as LAN1 above LAN2 on a Yamaha RTX3510. Not below a group that is below another
 *                  break     the group starts a new chassis (the first group of a panel starts one anyway)
 *   units        true: the blocks describe one unit (a stack member, a slot) and are repeated for each, "{m}" in
 *                "match" being its number, the first number of the port names ("Gi{m}/0/": "Gi1/0/", "Gi2/0/").
 *                "break" starts a new chassis in each unit: on the first block, every unit is a chassis of its own;
 *                without any, the units follow each other on one chassis. Names of "hidden" may have "{m}" there too
 *   hidden       ports not drawn
 *
 * Ports no block takes follow the blocks (units: those of their unit; the ports without a unit number come last, as
 * a unit of their own), grouped by prefix. The "break" of a block without ports goes to the next group that has some
 * (units: of the same unit).
 *
 * The definitions come from the server as it stores them: rebuilt from these fields in their types
 * (lib/PanelDefinition.php). resolve() reads a field of another type as not given, so it also draws what the editor
 * is working on.
 * The Zabbix map generation of LinkLens Pro arranges the ports the same way. tests/test_panel.py checks this file with
 * tests/panel_cases.json. Plain ES2017, also loaded by node there.
 */
(function (root) {
	'use strict';

	// the name of a port without the number at its end, and that number: "Gi1/0/24" -> ["Gi1/0/", 24, "24"]; without a
	// number, or with one too long to compare: [prefix, null, digits or ""]
	function nameParts(name) {
		const m = String(name).match(/^([\s\S]*?)(\d+)$/);
		if (!m) return [String(name), null, ''];
		return [m[1], m[2].length <= 9 ? +m[2] : null, m[2]];
	}

	// the unit a name prefix belongs to: its first number, as text ("Gi2/0/" -> "2"); null without a number
	function unitOf(prefix) {
		const m = String(prefix).match(/\d+/);
		return m ? m[0] : null;
	}

	// a name prefix with "{m}" for its unit: "Gi2/0/" -> "Gi{m}/0/" (unchanged without a number)
	const generalize = (prefix) => String(prefix).replace(/\d+/, '{m}');

	const rowsOr = (v, fallback) => (v === 1 || v === 2 ? v : fallback);
	const orderOr = (v, fallback) => (v === 'alt' || v === 'half' ? v : fallback);

	// units in their order: by number, then as text ("1", "01", "2", "10")
	const unitCmp = (a, b) => (+a - +b) || (a < b ? -1 : a > b ? 1 : 0);

	/*
	 * ports: the ports drawn ({name, ...}), in name order. def: a definition or null.
	 * Returns {chassis: [{unit, blocks: [{key, label, rows, order, split, below, src, ports}]}], hidden: [port, ...]}:
	 *   unit   of a chassis: its unit when its ports are all of one (definition with units), else null
	 *   key    of a block: the name prefix of its ports
	 *   label  the one of its definition ('' without)
	 *   below  drawn below the block before it (which is a block of the same chassis, not below another one); both
	 *          have one row then
	 *   src    the index of its block in the definition (-1: a group no block describes)
	 * Chassis and blocks without ports are left out.
	 */
	function resolve(ports, def) {
		if (!def || typeof def !== 'object') return {chassis: autoChassis(ports), hidden: []};
		const units = def.units === true;
		const hide = new Set((Array.isArray(def.hidden) ? def.hidden : []).filter((n) => typeof n === 'string'));
		// ctx.left: the ports no block has taken yet, by name prefix in port order: prefix -> [[port, number], ...];
		// ctx.rows, ctx.order: of the groups that have none of their own
		const ctx = {left: new Map(), rows: rowsOr(def.rows, 2), order: orderOr(def.order, 'alt')};
		const hidden = [];
		ports.forEach((p) => {
			const [prefix, num, digits] = nameParts(p.name);
			if (hide.has(String(p.name)) || (units && hide.has(generalize(prefix) + digits))) hidden.push(p);
			else if (ctx.left.has(prefix)) ctx.left.get(prefix).push([p, num]);
			else ctx.left.set(prefix, [[p, num]]);
		});
		// [block, its index in the definition]
		const blocks = (Array.isArray(def.blocks) ? def.blocks : []).map((b, src) => [b, src])
			.filter(([b]) => !!b && typeof b === 'object' && typeof b.match === 'string');
		return {chassis: stacked(units ? chassisByUnit(ctx, blocks) : chassisInOrder(ctx, blocks)), hidden};
	}

	// The chassis with "below" of their blocks as it is drawn: only where the block before is on the same chassis and
	// not below another one; the two blocks in one row each
	function stacked(chassis) {
		chassis.forEach((c) => c.blocks.forEach((b, k) => {
			const above = c.blocks[k - 1];
			b.below = b.below === true && !!above && !above.below;
			if (b.below) above.rows = b.rows = 1;
		}));
		return chassis;
	}

	// without a definition: one chassis, the ports in runs of the same prefix
	function autoChassis(ports) {
		const blocks = [];
		ports.forEach((p) => {
			const prefix = nameParts(p.name)[0], last = blocks[blocks.length - 1];
			if (last && last.key === prefix) last.ports.push(p);
			else blocks.push({key: prefix, label: '', rows: 2, order: 'alt', split: 0, below: false, src: -1, ports: [p]});
		});
		return blocks.length ? [{unit: null, blocks}] : [];
	}

	// The chassis of a definition without units: the blocks in their order, a new chassis where one says so; the
	// ports no block takes at the end of the last one
	function chassisInOrder(ctx, blocks) {
		const chassis = [];
		let c = {unit: null, blocks: []}, starts = false;	// starts: a "break" not used yet
		blocks.forEach(([b, src]) => {
			starts = starts || b.break === true;
			const ports = take(ctx, b, b.match);
			if (!ports.length) return;
			if (starts && c.blocks.length) {
				chassis.push(c);
				c = {unit: null, blocks: []};
			}
			starts = false;
			c.blocks.push(group(ctx, b, src, b.match, ports));
		});
		c.blocks.push(...rest(ctx, () => true));
		if (c.blocks.length) chassis.push(c);
		return chassis;
	}

	// The chassis of a definition with units: for each unit in turn the blocks, as the name prefixes of that unit,
	// then the ports of the unit no block takes; a new chassis where a block says so, else the units follow each
	// other on one
	function chassisByUnit(ctx, blocks) {
		const chassis = [];
		unitsOf(ctx).forEach((unit) => {
			let starts = false;	// a "break" of this unit not used yet
			blocks.forEach(([b, src]) => {
				const prefix = prefixIn(b.match, unit);
				if (prefix === null) return;
				starts = starts || b.break === true;
				const ports = take(ctx, b, prefix);
				if (!ports.length) return;
				addGroup(chassis, unit, group(ctx, b, src, prefix, ports), starts);
				starts = false;
			});
			rest(ctx, (prefix) => unitOf(prefix) === unit).forEach((g) => {
				addGroup(chassis, unit, g, starts);
				starts = false;
			});
		});
		return chassis;
	}

	// a group of a unit on the chassis: on a new one (the first group, or one that starts a chassis), else on the last
	function addGroup(chassis, unit, g, starts) {
		const last = chassis[chassis.length - 1];
		if (!last || starts) {
			chassis.push({unit, blocks: [g]});
			return;
		}
		if (last.unit !== unit) last.unit = null;	// the ports of several units: not the chassis of one
		last.blocks.push(g);
	}

	// the units of the ports, in their order; null (the ports without a unit number) last
	function unitsOf(ctx) {
		const all = [...ctx.left.keys()].map(unitOf);
		const units = [...new Set(all.filter((u) => u !== null))].sort(unitCmp);
		return all.includes(null) ? units.concat(null) : units;
	}

	// The name prefix a block describes in a unit ("Gi{m}/0/" in unit "2": "Gi2/0/"), null when the block is of
	// another unit. For the ports without a unit number (unit null): the blocks without one, and those of every unit
	// too, which take no port there but may start a chassis
	function prefixIn(match, unit) {
		if (unit === null) return match.includes('{m}') || unitOf(match) === null ? match : null;
		const prefix = match.replace('{m}', unit);
		return unitOf(prefix) === unit ? prefix : null;
	}

	// the ports of a block: those of its prefix, in its range, that no block before took
	function take(ctx, b, prefix) {
		const all = ctx.left.get(prefix);
		if (!all) return [];
		const from = Number.isInteger(b.from) ? b.from : null, to = Number.isInteger(b.to) ? b.to : null;
		const inRange = ([, num]) => (from === null && to === null)
			|| (num !== null && (from === null || num >= from) && (to === null || num <= to));
		ctx.left.set(prefix, all.filter((e) => !inRange(e)));
		return all.filter(inRange).map(([p]) => p);
	}

	// a group as it is drawn: the ports a block took, with what the block says of them
	function group(ctx, b, src, prefix, ports) {
		return {key: prefix, label: typeof b.label === 'string' ? b.label : '', rows: rowsOr(b.rows, ctx.rows),
			order: orderOr(b.order, ctx.order), split: Number.isInteger(b.split) && b.split > 0 ? b.split : 0,
			below: b.below === true, src, ports};
	}

	// the ports no block took, of the prefixes wanted, as groups without a block
	function rest(ctx, wanted) {
		const out = [];
		ctx.left.forEach((left, prefix) => {
			if (!left.length || !wanted(prefix)) return;
			out.push({key: prefix, label: '', rows: ctx.rows, order: ctx.order, split: 0, below: false, src: -1,
				ports: left.map(([p]) => p)});
			ctx.left.set(prefix, []);
		});
		return out;
	}

	/*
	 * The cells of the n ports of a block: [[column, row], ...] in port order, columns counted without the gaps, and
	 * the columns between two gaps (0: no gaps). A gap follows every "split" ports: split / rows columns, rounded up.
	 */
	function grid(n, rows, order, split) {
		const half = Math.ceil(n / 2), cells = [];
		for (let k = 0; k < n; k++) {
			cells.push(rows === 1 ? [k, 0] : order === 'half' ? (k < half ? [k, 0] : [k - half, 1]) : [k >> 1, k % 2]);
		}
		return {cells, cols: rows === 1 ? n : half, gapEvery: split > 0 ? Math.ceil(split / rows) : 0};
	}

	const api = {resolve, grid, nameParts, unitOf, generalize};
	if (typeof module === 'object' && module.exports) module.exports = api;
	else root.LinkLensPanel = api;
})(typeof window === 'object' ? window : this);
