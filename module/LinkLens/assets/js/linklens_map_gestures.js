// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: the pointer (window.LinkLensMapGestures)
 * Pan and zoom, the hover highlight and tooltip, the click that keeps a tooltip open or opens a link, and the
 * double-click. The editor takes over what is pressed in edit mode (hooks of the extension).
 * LinkLensMapGestures.create(viewer, tips): made for each map by create() of linklens_map.js (viewer: what the parts
 * use of the map, see there; tips: LinkLensMapTips).
 */
window.LinkLensMapGestures = {create: function (viewer, tips) {
	'use strict';

	const {tr} = window.LinkLensMapBase;
	const {cleanUrl} = window.LinkLensMapLayout;
	const {applyFocus, applyView, flush, hook, st, toWorld, zoomAt} = viewer;
	const {tipOf} = tips;

	function hitTarget(e) {
		const el = e.target.closest && e.target.closest('[data-kind]');
		return el ? {kind: el.dataset.kind, id: el.dataset.id} : null;
	}

	// the event is of another pointer than the one of the drag (a second finger)
	const otherPointer = (d, e) => d.pointer != null && e.pointerId !== d.pointer;

	function onDown(e) {
		if (e.button !== 0 && e.button !== 1) return;
		// a second pointer while the first still drags: the drag goes on as it is
		if (st.drag && otherPointer(st.drag, e) && st.svg.hasPointerCapture(st.drag.pointer)) return;
		st.ctx.helpers.hideTip();
		const t = e.button === 1 ? null : hitTarget(e);
		st.svg.setPointerCapture(e.pointerId);
		const base = {sx: e.clientX, sy: e.clientY, moved: false, pointer: e.pointerId};
		st.drag = hook('pointerDown', t, toWorld(e), base, e) || null;
		if (st.drag) return;
		// pan; a click (no move) on a device or a line keeps its tooltip open (pinnable()), on the link badge of a
		// device or the title of an area opens the link
		const v = st.view || {x: 0, y: 0};
		const clickable = pinnable() ? ['node', 'nlink', 'alink', 'link'] : ['node', 'nlink', 'alink'];
		st.drag = Object.assign(base, {type: 'pan', vx: v.x, vy: v.y,
			click: t && clickable.includes(t.kind) ? t : null});
		if (!st.drag.click) st.svg.classList.add('panning');
	}

	function onMove(e) {
		const d = st.drag;
		if (!d) { hover(e); return; }
		if (otherPointer(d, e)) return;
		if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
		if (!d.moved) return;
		if (d.type === 'pan') {
			st.view = Object.assign({z: 1}, st.view, {x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy});
			st.autoFit = false;
			applyView();
			return;
		}
		hook('dragMove', d, toWorld(e), e);
	}

	// cancelled: the pointer is gone without being released (the system took the gesture over). Nothing is
	// clicked; a drag of the extension ends where it is (dragEnd(d, e, true))
	function onUp(e, cancelled) {
		const d = st.drag;
		if (d && otherPointer(d, e)) return;
		st.drag = null;
		st.svg.classList.remove('panning');
		if (!d) return;
		flush();
		if (d.type !== 'pan') { hook('dragEnd', d, e, cancelled); return; }
		if (cancelled) return;
		if (!d.moved && d.click) {
			if (pinnable() && (d.click.kind === 'node' || d.click.kind === 'link')) { clickPin(e, d.click); return; }
			const act = actionOf(d.click);
			if (act) act.run();
		}
	}

	// the page keeps a clicked tooltip open (helpers.pinTip); the dashboard widget has none: a click opens the device
	const pinnable = () => !!st.ctx.helpers.pinTip;

	// what opening a device / area does: {label, run}, null when nothing. jumpToHost(hostid, node id): the page
	// opens the front panel, the dashboard widget passes the host on; a device that is not a managed host, and an
	// area, open their link
	function actionOf(t) {
		if (t.kind === 'alink') {
			const a = st.layout.areas.find((x) => x.id === t.id);
			return a && (a.goto || a.url) ? {label: tr('Open link'), run: () => openLink(a)} : null;
		}
		const n = st.W && st.W.nodes[t.id];
		if (!n || t.kind === 'link') return null;
		if (t.kind !== 'nlink' && n.hostid && st.data.hosts.some((h) => String(h.hostid) === String(n.hostid))) {
			return {label: tr('Open front panel'), run: () => st.ctx.helpers.jumpToHost(n.hostid, n.id)};
		}
		return n.goto || n.url ? {label: tr('Open link'), run: () => openLink(n)} : null;
	}

	// the tooltip of a clicked device / area / line, kept open (text to copy), with the button of actionOf()
	function pin(e, t) {
		const H = st.ctx.helpers, html = tipOf(t, H);
		H.hideTip();
		if (!html) return;
		const act = actionOf(t);
		const tip = H.pinTip(e, html + (act ? `<div class="pm-tip-actions"><button type="button" class="pm-btn">${H.esc(act.label)}</button></div>` : ''));
		st.pinned = {kind: t.kind, id: t.id, tip};
		const b = act && tip.querySelector('.pm-tip-actions button');
		if (b) b.addEventListener('click', () => { H.unpinTip(); act.run(); });
	}

	// a click keeps the tooltip open; a second click on the same thing soon after (a double-click) opens it at once.
	// Told from the clicks themselves: the dblclick event goes to the svg (pointer capture), not to the device.
	function clickPin(e, t) {
		const now = Date.now(), prev = st.lastClick;
		st.lastClick = {kind: t.kind, id: t.id, at: now};
		const act = prev && prev.kind === t.kind && prev.id === t.id && now - prev.at < 450 ? actionOf(t) : null;
		if (act) {
			st.lastClick = null;
			st.ctx.helpers.unpinTip();
			act.run();
			return;
		}
		pin(e, t);
	}

	// link of a device / area: the saved layout (drill-down: the editor on the Map tab, the widget), else the URL
	function openLink(o) {
		if (!o) return;
		st.ctx.helpers.hideTip();
		if (o.goto) {
			if (st.ext && st.ext.openLayout) hook('openLayout', o.goto);
			else if (st.ctx.helpers.openLayout) st.ctx.helpers.openLayout(o.goto);
			return;
		}
		const url = cleanUrl(o.url);
		if (url) window.open(url, '_blank', 'noopener');
	}

	// zoom by the scrolled distance: smooth on trackpads (and pinch: ctrlKey), a step of about 12 % per wheel notch
	function onWheel(e) {
		e.preventDefault();
		const r = st.svg.getBoundingClientRect();
		const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey ? 3 : 1);
		zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-Math.max(-120, Math.min(120, px)) * 0.00113));
	}

	// the device under the pointer and its neighbors highlighted (not while editing: the selection is shown there)
	function setHover(id) {
		const v = id && !hook('editing') ? id : null;
		if (v === st.hoverId) return;
		st.hoverId = v;
		if (!st.query) applyFocus();
	}

	function hover(e) {
		const t = hitTarget(e), H = st.ctx.helpers;
		setHover(t && (t.kind === 'node' || t.kind === 'nlink') ? t.id : null);
		if (!t || !st.W || !['alink', 'node', 'nlink', 'link'].includes(t.kind)) { H.hideTip(); return; }
		// not over the thing whose tooltip is kept open (pin())
		const p = st.pinned;
		if (p && p.tip.isConnected && p.kind === t.kind && p.id === t.id) { H.hideTip(); return; }
		const html = tipOf(t, H);
		if (html) H.showTip(e, html);	// null: gone since it was drawn, the tooltip stays as it is
	}

	return {hitTarget, onDown, onMove, onUp, onWheel, setHover};
}};
