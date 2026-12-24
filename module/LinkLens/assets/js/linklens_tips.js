// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the tooltips of the module page (window.LinkLensTips)
 * The tooltip that follows the pointer (a port of a front panel, a device or a line of the map) and the one kept open
 * after a click, to copy from and to use its buttons.
 * LinkLensTips.create(S): made once by linklens.js (S: the state of the page, which has the element of the tooltip
 * that follows the pointer: S.tooltip, made with the shell of the page by mount()).
 */
window.LinkLensTips = {create: function (S) {
	'use strict';

	const {el} = window.LinkLensUtil;

	// the content of the tooltip: not replaced while the pointer moves over the same thing (only moved)
	let tipHtml = null;

	// the element of the tooltip that follows the pointer, made with the shell of the page
	function mount() {
		S.tooltip = el('div', {class: 'pm-tooltip'});
		tipHtml = null;
		document.body.appendChild(S.tooltip);
	}

	function showTip(evt, html) {
		if (html !== tipHtml) { S.tooltip.innerHTML = tipHtml = html; }
		S.tooltip.style.display = 'block';
		placeTip(S.tooltip, evt);
	}

	// puts a shown tooltip next to the pointer, inside the window
	function placeTip(tip, evt) {
		const r = tip.getBoundingClientRect();
		let x = evt.clientX + 14, y = evt.clientY + 14;
		if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - 14;
		if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - 14;
		tip.style.left = (x + window.scrollX) + 'px';
		tip.style.top = (y + window.scrollY) + 'px';
	}

	const hideTip = () => { S.tooltip.style.display = 'none'; };

	// a tooltip kept open after a click (the model of a device, a device of the map), so that its text can be selected
	// and copied and its buttons used: closed by a press outside it (and outside its anchor, the element whose click
	// opened it, if any) or Escape. Its own element, not S.tooltip: the dashboard widget (no S) uses it too, and the
	// hover tooltips stay as they are.
	let pinned = null;	// {tip, anchor, onDown, onKey}
	function unpinTip() {
		if (!pinned) return;
		pinned.tip.remove();
		document.removeEventListener('pointerdown', pinned.onDown, true);
		document.removeEventListener('keydown', pinned.onKey, true);
		pinned = null;
	}

	// opens the tooltip html next to the pointer of evt and returns its element (to bind its buttons); toggle: a second
	// click on the same anchor closes it instead (returns null)
	function pinTip(evt, html, anchor, toggle) {
		const again = toggle && pinned && anchor && pinned.anchor === anchor;
		unpinTip();
		if (again) return null;
		const tip = el('div', {class: 'pm-tooltip pm-tip-pinned'});
		tip.innerHTML = html;
		document.body.appendChild(tip);
		placeTip(tip, evt);
		const onDown = (e) => {
			if (!tip.contains(e.target) && !(anchor && anchor.contains(e.target))) unpinTip();
		};
		// Escape closes only the tooltip (not the full-window map as well)
		const onKey = (e) => {
			if (e.key === 'Escape') { e.stopPropagation(); unpinTip(); }
		};
		document.addEventListener('pointerdown', onDown, true);
		document.addEventListener('keydown', onKey, true);
		pinned = {tip, anchor, onDown, onKey};
		return tip;
	}

	const isPinned = (anchor) => !!pinned && pinned.anchor === anchor;

	return {mount, showTip, hideTip, pinTip, unpinTip, isPinned};
}};
