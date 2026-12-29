// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: the pointer in edit mode (window.LinkLensMapEditPointer)
 * What a press, a drag and a release do in edit mode (hooks of linklens_map_gestures.js): select, move devices,
 * areas and notes, bend lines, draw a line between two devices, resize; and the handles drawn over the selection.
 * LinkLensMapEditPointer.create(editor, dialogs, panel): made for each editor by linklens_map_edit.js (editor: what
 * the parts use of the editor, see there; dialogs, panel: the parts made before it).
 */
window.LinkLensMapEditPointer = {create: function (editor, dialogs, panel) {
	'use strict';

	const {addItem, areaContents, areaOf, core, ed, esc, isL3, layoutJson, mutate, noteOf, pushUndo, setNodePos, snap,
		st, targetOf, tr, uid, updateMembership} = editor;
	const {closeMenu, toast} = dialogs;
	const {select} = panel;

	// devices selected (several with Shift+click: {kind: 'nodes', ids})
	function selectedNodes() {
		const s = st.sel;
		return !s ? [] : s.kind === 'node' ? [s.id] : s.kind === 'nodes' ? s.ids.slice() : [];
	}

	function selectNodes(ids) {
		select(!ids.length ? null : ids.length === 1 ? {kind: 'node', id: ids[0]} : {kind: 'nodes', ids});
	}

	// drag of the selected devices together: the device under the pointer snaps to the grid, the others keep their
	// distance to it
	function groupDrag(base, id, p, ids) {
		const n = st.W.nodes[id];
		const carry = ids.filter((x) => st.W.nodes[x]).map((x) => ({id: x, x: st.W.nodes[x].x, y: st.W.nodes[x].y}));
		return Object.assign(base, {type: 'nodes', id, px: p.x, py: p.y, nx: n.x, ny: n.y, carry});
	}

	// a press in edit mode on t ({kind, id}, null: the background) at map position p: the drag it starts (base with
	// its type and what it needs), null when the viewer pans
	function pointerDown(t, p, base, e) {
		closeMenu();
		if (!ed.edit) return null;
		if (!t) { select(null); return null; }  // background: deselect and pan
		base.snap = layoutJson(st.layout);       // undo step when the drag moved something
		if (isL3() && !['node', 'link', 'bend'].includes(t.kind)) return null;
		if ((t.kind === 'node' && ed.tool === 'link') || t.kind === 'connector') {
			return Object.assign(base, {type: 'connect', from: t.id, px: p.x, py: p.y});
		}
		if (t.kind === 'node') return nodeDown(t.id, p, base, !!(e && e.shiftKey));
		if (t.kind === 'link' || t.kind === 'bend') {
			select({kind: 'link', id: t.id});
			return Object.assign(base, {type: 'bend', id: t.id});
		}
		return itemDown(t, p, base);
	}

	// a device pressed
	function nodeDown(id, p, base, shift) {
		if (shift) {
			// Shift+click: add the device to the selection (and drag them all), or take it out
			const ids = selectedNodes(), i = ids.indexOf(id);
			if (i >= 0) { ids.splice(i, 1); selectNodes(ids); return Object.assign(base, {type: 'none'}); }
			ids.push(id);
			selectNodes(ids);
			return groupDrag(base, id, p, ids);
		}
		if (st.sel && st.sel.kind === 'nodes' && st.sel.ids.includes(id)) {
			// a device of the selection: they move together; a click without moving selects that device alone
			return Object.assign(groupDrag(base, id, p, st.sel.ids), {single: true});
		}
		select({kind: 'node', id});
		const n = st.W.nodes[id];
		return Object.assign(base, {type: 'node', id, ox: p.x - n.x, oy: p.y - n.y});
	}

	// the background image, an area, a note or the handle of one of them pressed (physical view)
	function itemDown(t, p, base) {
		if (t.kind === 'bg') {
			const B = st.layout.background;
			return Object.assign(base, {type: 'bg', ox: p.x - B.x, oy: p.y - B.y});
		}
		if (t.kind === 'bgresize') {
			// the bottom right corner follows the pointer, the image keeps its shape
			const B = st.layout.background;
			return Object.assign(base, {type: 'bgresize', ox: p.x - (B.x + B.w), oy: p.y - (B.y + B.h), ratio: B.h / B.w});
		}
		if (t.kind === 'nresize') {
			// note size: the bottom right corner follows the pointer, the text is scaled with the note
			const n = noteOf(t.id), z = core.noteSize(n), q = noteLocal(n, p);
			return Object.assign(base, {type: 'nresize', id: t.id, ox: q.x - z.w, oy: q.y - z.h, bw: z.bw, bh: z.bh});
		}
		if (t.kind === 'resize') {
			const a = areaOf(t.id);
			return Object.assign(base, {type: 'resize', id: t.id, ox: p.x - (a.x + a.w), oy: p.y - (a.y + a.h)});
		}
		if (t.kind === 'area') {
			// the member devices and notes move with the area
			select({kind: 'area', id: t.id});
			const a = areaOf(t.id), c = areaContents(a);
			const carry = c.nodes.map((n) => ({id: n.id, x: n.x, y: n.y}));
			const notes = c.notes.map((n) => ({id: n.id, x: n.x, y: n.y}));
			return Object.assign(base, {type: 'area', id: t.id, px: p.x, py: p.y, ax: a.x, ay: a.y, carry, notes});
		}
		if (t.kind === 'note') {
			select({kind: 'note', id: t.id});
			const n = noteOf(t.id);
			return Object.assign(base, {type: 'note', id: t.id, ox: p.x - n.x, oy: p.y - n.y});
		}
		return null;
	}

	function dragMove(d, p) {
		if (d.type === 'connect') {
			d.px = p.x; d.py = p.y;
			core.drawUi();
			return;
		}
		if (d.type === 'none') return;
		if (d.type === 'node') setNodePos(d.id, snap(p.x - d.ox), snap(p.y - d.oy));
		else if (d.type === 'nodes') {
			const dx = snap(d.nx + p.x - d.px) - d.nx, dy = snap(d.ny + p.y - d.py) - d.ny;
			d.carry.forEach((c) => setNodePos(c.id, c.x + dx, c.y + dy));
		}
		else if (d.type === 'note') Object.assign(noteOf(d.id), {x: snap(p.x - d.ox), y: snap(p.y - d.oy)});
		else if (d.type === 'area') {
			const a = areaOf(d.id);
			if (!Array.isArray(a.members)) a.members = d.carry.concat(d.notes).map((c) => c.id);  // older area
			const dx = snap(d.ax + p.x - d.px) - d.ax, dy = snap(d.ay + p.y - d.py) - d.ay;
			a.x = d.ax + dx; a.y = d.ay + dy;
			d.carry.forEach((c) => setNodePos(c.id, c.x + dx, c.y + dy));
			d.notes.forEach((c) => Object.assign(noteOf(c.id), {x: c.x + dx, y: c.y + dy}));
		}
		else if (d.type === 'bg') Object.assign(st.layout.background, {x: snap(p.x - d.ox), y: snap(p.y - d.oy)});
		else if (d.type === 'bgresize') {
			const B = st.layout.background;
			B.w = Math.max(40, Math.round(p.x - d.ox - B.x));
			B.h = Math.round(B.w * d.ratio);
		}
		else if (d.type === 'nresize') {
			const n = noteOf(d.id), q = noteLocal(n, p), x = q.x - d.ox, y = q.y - d.oy;
			// along the diagonal: the note keeps its shape
			const k = (x * d.bw + y * d.bh) / (d.bw * d.bw + d.bh * d.bh);
			n.scale = Math.round(Math.max(core.NOTE_SCALE[0], Math.min(core.NOTE_SCALE[1], k)) * 100) / 100;
			if (n.scale === 1) delete n.scale;
		}
		else if (d.type === 'resize') {
			const a = areaOf(d.id);
			a.w = Math.max(120, snap(p.x - d.ox - a.x)); a.h = Math.max(80, snap(p.y - d.oy - a.y));
		}
		else if (d.type === 'bend') {
			// a curve: the bend; a right-angle line: where its middle segment is (halfway: 0)
			const l = st.W.links.find((x) => x.id === d.id);
			const a = l && st.W.nodes[l.a], z = l && st.W.nodes[l.b];
			if (!a || !z) return;  // the line is gone (new data during the drag)
			let b = core.lineGeom(a, z, l).drag(p);
			if (Math.abs(b) < 6) b = 0;
			targetOf({kind: 'link', id: d.id}).bend = Math.round(b);
		}
		core.drawSoon();  // one redraw per frame, not per pointer event (large maps)
	}

	// cancelled: the pointer was not released (no line is drawn, nothing is selected); a device dragged can be gone
	// (new data during the drag)
	function dragEnd(d, e, cancelled) {
		if (d.type === 'connect') {
			const el = !cancelled && document.elementFromPoint(e.clientX, e.clientY);
			const tn = el && el.closest && el.closest('[data-kind=node]');
			core.drawUi();
			if (tn && tn.dataset.id !== d.from && st.W.nodes[d.from]) {
				const l = {id: uid('l:'), a: d.from, b: tn.dataset.id, label: '', color: '', style: 'solid', width: 0, bend: null};
				mutate(() => st.layout.custom_links.push(l));
				select({kind: 'link', id: l.id});
				toast(tr('Line added'));
			}
			return;
		}
		if (d.type === 'none') return;
		if (d.type === 'nodes' && !d.moved && d.single) { if (!cancelled) select({kind: 'node', id: d.id}); return; }
		if (d.moved) {
			if (isL3()) { /* no areas in the L3 view */ }
			else if (d.type === 'node') { const n = st.W.nodes[d.id]; if (n) updateMembership(d.id, n.x, n.y); }
			else if (d.type === 'nodes') d.carry.forEach((c) => { const n = st.W.nodes[c.id]; if (n) updateMembership(c.id, n.x, n.y); });
			else if (d.type === 'note') { const n = noteOf(d.id); updateMembership(d.id, n.x, n.y); }
			pushUndo(d.snap);
			ed.lastCoalesce = null;
			core.updateBars();
		}
	}

	// a note is drawn rotated (note.rot) around its top left corner: map position p in the note's own axes, and back
	function noteLocal(n, p) {
		const r = -core.noteRot(n) * Math.PI / 180, x = p.x - n.x, y = p.y - n.y;
		return {x: x * Math.cos(r) - y * Math.sin(r), y: x * Math.sin(r) + y * Math.cos(r)};
	}
	function noteMap(n, x, y) {
		const r = core.noteRot(n) * Math.PI / 180;
		return {x: n.x + x * Math.cos(r) - y * Math.sin(r), y: n.y + x * Math.sin(r) + y * Math.cos(r)};
	}

	// handles of the selection, the line being drawn
	function drawUi(W) {
		const sel = st.sel;
		let s = '';
		if (ed.edit && sel) {
			if (sel.kind === 'node' && W.nodes[sel.id] && !W.nodes[sel.id].hidden && !isL3()) {
				const n = W.nodes[sel.id], w = core.nodeW(n);
				s += `<g class="pmx-conn" data-kind="connector" data-id="${esc(n.id)}" transform="translate(${n.x + w / 2 + 16},${n.y})">
						<circle r="11"/><path d="M-4.5 0h9M0 -4.5v9"/><title>${tr('Drag to draw a line')}</title></g>`;
			}
			if (sel.kind === 'link') {
				const l = W.links.find((x) => x.id === sel.id);
				if (l && !l.skip) {
					const m = core.lineGeom(W.nodes[l.a], W.nodes[l.b], l).handle;
					s += `<circle class="pmx-handle" data-kind="bend" data-id="${esc(l.id)}" cx="${m.x}" cy="${m.y}" r="8"><title>${tr('Drag to bend')}</title></circle>`;
				}
			}
			if (sel.kind === 'area') {
				const a = areaOf(sel.id);
				if (a) {
					// what moves with the area
					const c = areaContents(a);
					c.nodes.forEach((n) => {
						const w = core.nodeW(n) + 12, h = core.NODE_H + 12;
						s += `<rect class="pmx-member" x="${n.x - w / 2}" y="${n.y - h / 2}" width="${w}" height="${h}" rx="20"/>`;
					});
					c.notes.forEach((n) => {
						const z = core.noteSize(n);
						s += `<rect class="pmx-member" x="${n.x - 6}" y="${n.y - 6}" width="${z.w + 12}" height="${z.h + 12}" rx="10"/>`;
					});
				}
				if (a) s += `<rect class="pmx-handle" data-kind="resize" data-id="${esc(a.id)}" x="${a.x + a.w - 8}" y="${a.y + a.h - 8}" width="16" height="16" rx="4"/>`;
			}
			if (sel.kind === 'bg' && st.layout.background) {
				const B = st.layout.background;
				s += `<rect class="pmx-handle" data-kind="bgresize" data-id="bg" x="${B.x + B.w - 9}" y="${B.y + B.h - 9}" width="18" height="18" rx="4"/>`;
			}
			if (sel.kind === 'note') {
				const n = noteOf(sel.id);
				if (n) {
					const z = core.noteSize(n), c = noteMap(n, z.w, z.h);
					s += `<rect class="pmx-handle" data-kind="nresize" data-id="${esc(n.id)}" x="${c.x - 8}" y="${c.y - 8}" width="16" height="16" rx="4"
							transform="rotate(${core.noteRot(n)} ${c.x} ${c.y})"/>`;
				}
			}
		}
		if (st.drag && st.drag.type === 'connect') {
			const a = W.nodes[st.drag.from];
			if (a) s += `<path class="pmx-temp" d="M${a.x} ${a.y}L${st.drag.px} ${st.drag.py}"/>`;
		}
		return s;
	}

	function hint() {
		if (!ed.edit) return null;
		if (isL3()) return tr('L3 view: drag to place · drag a line to bend it · these positions are kept apart from the physical view · Shift+click to select several');
		return ed.tool === 'link' ? tr('Draw line: drag from device to device (Esc to finish)')
			: tr('Drag to place · drag a line to bend it · + to draw a line · Del to delete · double-click to rename · Shift+click to select several');
	}

	function bindStage() {
		const stage = st.stage;
		stage.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
		stage.addEventListener('drop', (e) => {
			const v = e.dataTransfer.getData('text/plain');
			if (!v.startsWith('pmx:') || !ed.edit) return;
			e.preventDefault();
			const p = core.toWorld(e);
			addItem(v.slice(4), p.x, p.y);
		});
		// double-click: rename (focus the name / title / text field of the panel). At the second release: what is pressed
		// is drawn again, so there is no "dblclick"; and the event goes to the svg (pointer capture), not to what is
		// under the pointer
		st.svg.addEventListener('mouseup', (e) => {
			if (e.button !== 0 || e.detail !== 2) return;
			const el = document.elementFromPoint(e.clientX, e.clientY);
			if (!ed.edit || !(el && el.closest && el.closest('[data-kind]'))) return;
			const inp = st.root.querySelector('.pmx-panel [data-f=label], .pmx-panel [data-f=title], .pmx-panel [data-f=text]');
			if (inp) { inp.focus(); inp.select && inp.select(); }
		});
	}

	return {selectedNodes, pointerDown, dragMove, dragEnd, drawUi, hint, bindStage};
}};
