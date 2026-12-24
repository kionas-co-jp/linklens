// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the front panel definition being made in the editor (window.LinkLensPanelDef)
 *
 * The changes the editor of the front panel definitions (linklens_panel_edit.js) makes to a definition: the
 * arrangement, gaps and labels of the groups, the chassis, groups moved, split and joined, ports hidden, and the
 * definition as it is saved. Plain functions of a definition and the ports of the device: no page, no requests.
 * Loaded after linklens_panel.js (which draws a definition) and before linklens_panel_edit.js. Plain ES2017.
 */
window.LinkLensPanelDef = (function () {
	'use strict';

	const PL = window.LinkLensPanel;

	// the arrangements of the ports of a group, as the choices name them
	const ARRANGEMENTS = [{id: '2alt', rows: 2, order: 'alt'}, {id: '2half', rows: 2, order: 'half'},
		{id: '1', rows: 1, order: 'alt'}];
	const GAPS = [4, 6, 8, 12, 16, 24];	// the gaps offered: after every so many ports
	// as the server keeps a definition (lib/PanelDefinition.php)
	const LABEL_MAX = 40, NUMBER_MAX = 999999999, SPLIT_MAX = 999;
	// what the server takes of a definition at most: groups, hidden ports, bytes of its JSON text
	const MAX_BLOCKS = 2000, MAX_HIDDEN = 5000, MAX_JSON_BYTES = 131072;

	const copyOf = (o) => JSON.parse(JSON.stringify(o));
	const isIntIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
	const arrangementOf = (rows, order) => (rows === 1 ? '1' : order === 'half' ? '2half' : '2alt');

	/*
	 * ------------------------------------------------------------------ the definition being made
	 *
	 * {rows, order, units, blocks, hidden} as linklens_panel.js explains it, kept the way it is saved:
	 *   - a block has "label" (text, not empty), "split" (a number above 0), "below" and "break" (true) only when they
	 *     say something, and "rows" with "order" (its own arrangement) or neither
	 *   - every group of the ports of the device has a block (completed()), so that each can be selected and moved
	 *   - without units, the first block does not have "break": the first group starts a chassis anyway
	 * The functions below change the definition they are given.
	 */

	// a port name as a definition with units names it: "Gi2/0/5" -> "Gi{m}/0/5"
	function unitName(name) {
		const [prefix, , digits] = PL.nameParts(name);
		return PL.generalize(prefix) + digits;
	}

	// the units the ports have: the first numbers of their names
	const unitsOf = (ports) => new Set(ports.map((p) => PL.unitOf(PL.nameParts(p.name)[0])).filter((u) => u !== null));

	/*
	 * Whether the ports look like those of stack members or slots, whose groups a definition can repeat for each unit:
	 * most of the ports have a unit number in their name, and a unit has 8 ports or more on average (not the lanes of
	 * a breakout port, "Ethernet49/1" to "/4").
	 */
	function looksStacked(ports) {
		const withUnit = ports.filter((p) => PL.unitOf(PL.nameParts(p.name)[0]) !== null).length;
		return withUnit * 2 > ports.length && withUnit / unitsOf(ports).size >= 8;
	}

	// the arrangement of a definition or of a block: one of ARRANGEMENTS (id), for a block also '' (that of the
	// definition)
	function setArrangement(target, id) {
		const a = ARRANGEMENTS.find((x) => x.id === id);
		if (a) Object.assign(target, {rows: a.rows, order: a.order});
		else {
			delete target.rows;
			delete target.order;
		}
	}

	// the label of a block: without control characters and the spaces around it, LABEL_MAX characters at most
	function setLabel(b, text) {
		const label = typeof text === 'string' ? [...text.replace(/[\x00-\x1f\x7f]/g, '').trim()].slice(0, LABEL_MAX).join('') : '';
		if (label) b.label = label;
		else delete b.label;
	}

	// the gap of a block: after every n ports, 0: none
	function setGap(b, n) {
		if (isIntIn(n, 1, SPLIT_MAX)) b.split = n;
		else delete b.split;
	}

	// the arrangement block b is drawn in: its own, else that of the definition (id of ARRANGEMENTS)
	const arrangementIn = (def, b) => (b.rows ? arrangementOf(b.rows, b.order) : arrangementOf(def.rows, def.order));

	// What the groups of a definition have in common: the arrangement they are drawn in ('' when they differ), and the
	// gap after every so many ports (0: none, null when they differ)
	function sharedArrangement(def) {
		const ids = new Set(def.blocks.map((b) => arrangementIn(def, b)));
		return ids.size > 1 ? '' : ids.size ? [...ids][0] : arrangementOf(def.rows, def.order);
	}
	function sharedGap(def) {
		const gaps = new Set(def.blocks.map((b) => b.split || 0));
		return gaps.size > 1 ? null : gaps.size ? [...gaps][0] : 0;
	}

	// The arrangement (id of ARRANGEMENTS) of block i, or of every group (i: null): the one of the definition then,
	// and no block has its own. A block has its own only when it is not that of the definition.
	function setArrangementAt(def, i, id) {
		if (i === null) {
			setArrangement(def, id);
			def.blocks.forEach((b) => setArrangement(b, ''));
		}
		else setArrangement(def.blocks[i], id === arrangementOf(def.rows, def.order) ? '' : id);
	}

	// the gap of block i, or of every group (i: null)
	function setGapAt(def, i, n) {
		(i === null ? def.blocks : [def.blocks[i]]).forEach((b) => setGap(b, n));
	}

	// whether a block starts a new chassis
	function setBreak(b, on) {
		if (on) b.break = true;
		else delete b.break;
	}

	// whether a block is below the block before it
	function setBelow(b, on) {
		if (on) b.below = true;
		else delete b.below;
	}

	// A stored definition (or none) as the editor keeps one: the known fields in their types, as the server reads
	// them; a block with rows or an order of its own has both, as it is drawn
	function normalized(stored) {
		const d = stored && typeof stored === 'object' ? stored : {};
		const def = {rows: d.rows === 1 ? 1 : 2, order: d.order === 'half' ? 'half' : 'alt', units: d.units === true,
			blocks: [], hidden: (Array.isArray(d.hidden) ? d.hidden : []).filter((n) => typeof n === 'string' && n !== '')};
		(Array.isArray(d.blocks) ? d.blocks : []).forEach((b) => {
			if (!b || typeof b !== 'object' || typeof b.match !== 'string') return;
			const out = {match: b.match}, rows = b.rows === 1 || b.rows === 2, order = b.order === 'alt' || b.order === 'half';
			if (isIntIn(b.from, 0, NUMBER_MAX)) out.from = b.from;
			if (isIntIn(b.to, 0, NUMBER_MAX)) out.to = b.to;
			setLabel(out, b.label);
			if (rows || order) setArrangement(out, arrangementOf(rows ? b.rows : def.rows, order ? b.order : def.order));
			setGap(out, b.split);
			setBelow(out, b.below === true);
			setBreak(out, b.break === true && (def.units || def.blocks.length > 0));
			def.blocks.push(out);
		});
		return def;
	}

	// the groups of ports that no block of the definition describes, added as blocks
	function completed(def, ports) {
		const added = new Set();
		PL.resolve(ports, def).chassis.forEach((c) => c.blocks.forEach((g) => {
			const match = def.units ? PL.generalize(g.key) : g.key;
			if (g.src >= 0 || added.has(match)) return;
			added.add(match);
			def.blocks.push({match});
		}));
		return def;
	}

	// the ports of a plan as they are drawn: the names of the ports of each group of each chassis
	const drawnAs = (plan) => JSON.stringify(plan.chassis.map((c) => c.blocks.map((g) => g.ports.map((p) => p.name))));

	// The definition the editor starts with: the stored one, else one that draws the ports as they are drawn without
	// one, on one chassis: where they look stacked and it is the same picture (one unit), the groups of one unit,
	// which a stack of the model then repeats; else every group named.
	function startDef(stored, ports) {
		if (stored) return completed(normalized(stored), ports);
		const made = (units) => completed({rows: 2, order: 'alt', units, blocks: [], hidden: []}, ports);
		if (looksStacked(ports)) {
			const def = made(true);
			if (drawnAs(PL.resolve(ports, def)) === drawnAs(PL.resolve(ports, null))) return def;
		}
		return made(false);
	}

	// the definition as it is saved (a copy)
	function savedDef(def) {
		return {
			rows: def.rows, order: def.order, units: def.units,
			blocks: def.blocks.map((b, i) => {
				const out = {match: b.match};
				if (Number.isInteger(b.from)) out.from = b.from;
				if (Number.isInteger(b.to)) out.to = b.to;
				if (b.label) out.label = b.label;
				if (b.rows) Object.assign(out, {rows: b.rows, order: b.order});
				if (b.split) out.split = b.split;
				if (b.below) out.below = true;
				if (startsChassis(def, i)) out.break = true;
				return out;
			}),
			hidden: def.hidden.slice()
		};
	}

	// whether the server takes the definition as it is saved (savedDef()): not more than it keeps
	const fits = (saved) => saved.blocks.length <= MAX_BLOCKS && saved.hidden.length <= MAX_HIDDEN &&
		new TextEncoder().encode(JSON.stringify(saved)).length <= MAX_JSON_BYTES;

	// ---- stack members and slots: the groups of one unit, repeated for each

	// the units of two blocks in their order (as linklens_panel.js has them: by number, without a number last)
	function unitOrder(a, b) {
		const x = PL.unitOf(a.match), y = PL.unitOf(b.match);
		if (x === null || y === null) return (x === null) - (y === null);
		return (+x - +y) || (x < y ? -1 : x > y ? 1 : 0);
	}

	// The definition with its blocks as those of one unit, repeated for each ("{m}" for the unit number; blocks that
	// differ only in the unit are one, which starts a chassis where one of them did). The groups of the first unit
	// come first, in their order, then those only later units have. A new definition, unless it has units already.
	function repeated(def, ports) {
		if (def.units) return def;
		const out = Object.assign({}, def, {units: true, blocks: [], hidden: [...new Set(def.hidden.map(unitName))]});
		const seen = new Map();	// [match, from, to] -> the block of the new definition
		def.blocks.map((b, i) => [b, i]).sort((x, y) => unitOrder(x[0], y[0]) || x[1] - y[1]).forEach(([b]) => {
			const nb = Object.assign({}, b, {match: PL.generalize(b.match)});
			const id = JSON.stringify([nb.match, nb.from, nb.to]);
			if (!seen.has(id)) {
				seen.set(id, nb);
				out.blocks.push(nb);
			}
			else if (nb.break) seen.get(id).break = true;
		});
		return completed(out, ports);
	}

	// The definition without units that draws the same panel: a block for each group as it is drawn, with what its
	// block says, so that the groups of one unit can be changed by themselves. A new definition, unless it has no
	// units already. Hidden ports: those of this device by their names (and the names kept as they are).
	function unrepeated(def, ports) {
		if (!def.units) return def;
		const plan = PL.resolve(ports, def);
		const out = {rows: def.rows, order: def.order, units: false, blocks: [],
			hidden: [...new Set(plan.hidden.map((p) => p.name).concat(def.hidden.filter((n) => !n.includes('{m}'))))]};
		plan.chassis.forEach((c) => c.blocks.forEach((g, k) => {
			const b = Object.assign({}, def.blocks[g.src], {match: g.key});
			setBreak(b, k === 0 && out.blocks.length > 0);
			out.blocks.push(b);
		}));
		return out;
	}

	// ---- the chassis: which group starts one

	// whether block i starts a chassis: the first one does not need to say so; with units it says it of every unit
	const startsChassis = (def, i) => def.blocks[i].break === true && (i > 0 || def.units);

	/*
	 * The chassis of a definition: 'one' (no group starts one), 'unit' (one per unit: with units the first group, and
	 * no other, starts one; else the groups are in the order of their units and those of another unit than the group
	 * before them start one), else 'custom' (as the groups say).
	 */
	function chassisOf(def) {
		const starts = def.blocks.map((b, i) => startsChassis(def, i));
		if (!starts.includes(true)) return 'one';
		if (def.units) return starts.every((v, i) => v === (i === 0)) ? 'unit' : 'custom';
		const perUnit = def.blocks.every((b, i) => i === 0 || (unitOrder(def.blocks[i - 1], b) <= 0
			&& starts[i] === (PL.unitOf(b.match) !== PL.unitOf(def.blocks[i - 1].match))));
		return perUnit ? 'unit' : 'custom';
	}

	// The definition with one chassis ('one': no group starts one), or with one per unit ('unit': its groups become
	// those of one unit, repeated for each, the first one starting a chassis)
	function withChassis(def, chassis, ports) {
		const out = chassis === 'unit' ? repeated(def, ports) : def;
		out.blocks.forEach((b, i) => setBreak(b, chassis === 'unit' && i === 0));
		return out;
	}

	// the chassis each block of a definition is in: 0, 1, ... (with units: in each unit)
	function chassisIds(def) {
		const ids = [];
		def.blocks.forEach((b, i) => ids.push(i === 0 ? 0 : ids[i - 1] + (startsChassis(def, i) ? 1 : 0)));
		return ids;
	}

	// the blocks of a definition with the chassis each is in: [{b, id}]
	const inChassis = (def) => {
		const ids = chassisIds(def);
		return def.blocks.map((b, i) => ({b, id: ids[i]}));
	};

	// The blocks of a definition in a new order, each in its chassis (items: of inChassis(), those of a chassis
	// together); with units, whether each unit starts a chassis stays as it is
	function arranged(def, items) {
		const eachUnit = def.blocks.length > 0 && startsChassis(def, 0);
		def.blocks.splice(0, def.blocks.length, ...items.map((x) => x.b));
		items.forEach((x, i) => setBreak(x.b, i === 0 ? eachUnit : x.id !== items[i - 1].id));
	}

	// Block i next to block j (after it, or before it), in the chassis of block j; the other blocks stay in theirs.
	// Its new index, -1 when it cannot be moved.
	function moveBlock(def, i, j, after) {
		if (i === j || !def.blocks[i] || !def.blocks[j]) return -1;
		const items = inChassis(def), moved = items[i], target = items[j];
		items.splice(i, 1);
		moved.id = target.id;
		items.splice(items.indexOf(target) + (after ? 1 : 0), 0, moved);
		arranged(def, items);
		return items.indexOf(moved);
	}

	// ---- groups split and joined, ports hidden

	// the group a port is drawn in (of a plan of the definition), null: none
	function groupOfPort(plan, name) {
		for (const c of plan.chassis) {
			for (const g of c.blocks) if (g.ports.some((p) => p.name === name)) return g;
		}
		return null;
	}

	// the index of the block of the group a port is drawn in, -1: none
	function blockOfPort(def, ports, name) {
		const g = groupOfPort(PL.resolve(ports, def), name);
		return g ? g.src : -1;
	}

	// the unit of a port: the first number of its name, null without one
	const unitOfPort = (name) => PL.unitOf(PL.nameParts(name)[0]);

	// A new group from a port on: the block of the port ends before it, a block after it has the ports from it on.
	// The index of the new block; -1 when there would be none: the port is the first of its group, or its ports are
	// not all numbered (every port stays in one of the two).
	function splitAt(def, ports, name) {
		const g = groupOfPort(PL.resolve(ports, def), name), num = PL.nameParts(name)[1];
		if (!g || g.src < 0 || num === null) return -1;
		const nums = g.ports.map((p) => PL.nameParts(p.name)[1]);
		if (nums.includes(null) || nums[0] >= num) return -1;
		const b = def.blocks[g.src], rest = Object.assign({}, b, {from: num});
		delete rest.label;
		delete rest.break;
		b.to = num - 1;
		def.blocks.splice(g.src + 1, 0, rest);
		return g.src + 1;
	}

	// the block that ends where block i begins (the other part of a group that was split): its index, -1 without
	const partBefore = (def, i) => (Number.isInteger(def.blocks[i].from)
		? def.blocks.findIndex((b, j) => j !== i && b.match === def.blocks[i].match && b.to === def.blocks[i].from - 1) : -1);

	// Block i joined to the part before it (partBefore()): the index of that part then, -1 without one
	function mergeBefore(def, i) {
		const j = partBefore(def, i);
		if (j < 0) return -1;
		const part = def.blocks[i], whole = def.blocks[j];
		if (Number.isInteger(part.to)) whole.to = part.to;
		else delete whole.to;
		const items = inChassis(def);
		items.splice(i, 1);
		arranged(def, items);
		return def.blocks.indexOf(whole);
	}

	// whether the ports of block b follow those of block a: the same prefix, the numbers of b from where a ends
	const follows = (a, b) => a.match === b.match && Number.isInteger(a.to) && a.to + 1 === b.from;

	// Block i as part of a group next to it in its chassis that has the ports just before its own, or those just after
	// them: that group has them all then (first: the block to join where both would do). The index of the block its
	// ports are in then: i when there is no such group.
	function joinedAt(def, i, first) {
		const items = inChassis(def), me = items[i];
		const sides = [items[i - 1], items[i + 1]].filter((x, k) => x && x.id === me.id
			&& (k === 0 ? follows(x.b, me.b) : follows(me.b, x.b)));
		const to = sides.find((x) => x.b === first) || sides[0];
		if (!to) return i;
		const end = items.indexOf(to) < i ? 'to' : 'from';	// the end of that group that the ports are beyond
		if (Number.isInteger(me.b[end])) to.b[end] = me.b[end];
		else delete to.b[end];
		items.splice(i, 1);
		arranged(def, items);
		return def.blocks.indexOf(to.b);
	}

	// The ports from a port on to the end of its group, next to block j (after it, or before it) as a group of their
	// own; the group itself when the port is its first one, or where the group cannot be split (splitAt()). Next to a
	// group with the ports just before or after them they are ports of that group (joinedAt()): put back where they
	// were, nothing changes. A whole group that has a label stays the group it is. The index of the block the ports
	// are in then; -1 when they cannot be moved.
	function movePortsFrom(def, ports, name, j, after) {
		const g = groupOfPort(PL.resolve(ports, def), name), target = def.blocks[j];
		if (!g || g.src < 0 || !target) return -1;
		const cut = g.ports[0].name === name ? -1 : splitAt(def, ports, name);	// -1: the whole group goes
		const at = moveBlock(def, cut < 0 ? g.src : cut, def.blocks.indexOf(target), after);
		return at < 0 || (cut < 0 && def.blocks[at].label) ? at : joinedAt(def, at, target);
	}

	// a port hidden or shown again; a port without a name cannot be hidden (the server refuses an empty name)
	function setHidden(def, name, hide) {
		const names = [String(name || ''), unitName(String(name || ''))];
		def.hidden = def.hidden.filter((n) => !names.includes(n));
		const kept = def.units ? names[1] : names[0];
		if (hide && kept !== '') def.hidden.push(kept);
	}

	return {ARRANGEMENTS, GAPS, LABEL_MAX, copyOf, fits, unitsOf, looksStacked, setLabel, arrangementIn,
		sharedArrangement, sharedGap, setArrangementAt, setGapAt, setBreak, setBelow, normalized,
		startDef, savedDef, repeated, unrepeated, chassisOf, withChassis, moveBlock, blockOfPort, unitOfPort,
		splitAt, partBefore, mergeBefore, movePortsFrom, setHidden};
})();
