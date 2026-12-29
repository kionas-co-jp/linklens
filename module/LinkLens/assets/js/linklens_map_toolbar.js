// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map: the toolbar (window.LinkLensMapToolbar)
 * The bar above the map (view, VLAN, device search, the "Display" menu with the legend) and the zoom buttons, and
 * what they show of the state of the map (updateBars()).
 * LinkLensMapToolbar.create(viewer, scene, shapes): made for each map by create() of linklens_map.js (viewer: what
 * the parts use of the map, see there; scene, shapes: the parts made before it).
 */
window.LinkLensMapToolbar = {create: function (viewer, scene, shapes) {
	'use strict';

	const {CARET, END_MISMATCH, esc, I, tr, trunc, UTIL_GREEN, UTIL_RED, UTIL_STEPS, UTIL_YELLOW, utilRgb,
		VLAN_MISMATCH} = window.LinkLensMapBase;
	const {actions, computeAutoPos, draw, ensureMac, find, fit, hook, isActive, setMode, shown, st, themeValues,
		vlanChoices, vlanName} = viewer;
	const {isRouting} = scene;
	const {mismatchIn} = shapes;

	function buildBars() {
		const r = st.root;
		const bar = document.createElement('div');
		bar.className = 'pmx-bar pmx-bar-main';
		// right end: display settings (popover with the legend), [editor: the "Export" menu,] device search (none when
		// the page searches with its own box: ctx.search false, find()); the editor puts the layout and edit controls
		// at the left. "Fit to view" is with the zoom buttons on the map.
		// view: physical (L2) with a VLAN highlighted, or L3
		const searchable = st.ctx.search !== false;
		bar.innerHTML = `<span class="pmx-grp pmx-grp-view"><span class="pmx-vseg" role="group" aria-label="L2 / L3">
					<button class="pmx-pill" data-a="mode-l2">${tr('Physical (L2)')}</button>
					<button class="pmx-pill" data-a="mode-l3">${tr('IP (L3)')}</button></span>
				<select class="pmx-sel-label pmx-sel-vlan" data-a="vlan" aria-label="VLAN"></select></span>
				<span class="pmx-grp pmx-grp-end">
				<span class="pmx-dd"><button class="pmx-pill" data-a="view" aria-haspopup="true" aria-expanded="false">${I.eye}${tr('Display')}${CARET}</button>
				<div class="pmx-pop pmx-pop-view" hidden>
					<label class="pmx-chk"><input type="checkbox" data-s="ports">${tr('Port names')}</label>
					<div class="pmx-pop-row"><span class="pmx-lbl">${tr('Traffic labels')}</span><select class="pmx-sel-label" data-a="label">
						<option value="">${tr('None')}</option><option value="traffic">${tr('Traffic (bps)')}</option>
						<option value="util">${tr('Bandwidth utilization (%)')}</option></select></div>
					<label class="pmx-chk"><input type="checkbox" data-s="flow">${tr('Flow animation')}</label>
					<label class="pmx-chk"><input type="checkbox" data-s="mac">${tr('Devices from the MAC address table')}</label>
					<label class="pmx-chk" data-l3-only><input type="checkbox" data-v="l3hosts">${tr('L3: also show devices other than routers')}</label>
					<div class="pmx-legend"></div>
				</div></span>${searchable ? `
				<span class="pmx-find"><span class="pmx-find-n"></span><input type="search" class="pmx-search"
					placeholder="${esc(tr('Find a device (name / IP)'))}" aria-label="${esc(tr('Find a device (name / IP)'))}"></span>` : ''}</span>`;
		r.append(bar);
		const view = bar.querySelector('.pmx-pop-view');

		document.removeEventListener('pointerdown', onDocDown, true);
		document.addEventListener('pointerdown', onDocDown, true);
		r.addEventListener('click', (e) => {
			const b = e.target.closest('[data-a]');
			if (b && b.tagName !== 'SELECT' && actions[b.dataset.a]) actions[b.dataset.a](b);
		});
		// display settings (part of the layout settings, saved with a layout); traffic labels: none / bps / %
		// (settings.traffic + settings.util, booleans like the other settings)
		view.querySelector('[data-a=label]').addEventListener('change', (e) => {
			st.layout.settings.traffic = e.target.value !== '';
			st.layout.settings.util = e.target.value === 'util';
			draw(); updateBars();
		});
		view.querySelectorAll('input[data-s]').forEach((c) => c.addEventListener('change', () => {
			st.layout.settings[c.dataset.s] = c.checked;
			if (c.dataset.s === 'mac') { computeAutoPos(); ensureMac(); }  // devices shown / hidden
			draw(); updateBars();
		}));
		actions['mode-l2'] = () => setMode('l2');
		actions['mode-l3'] = () => setMode('l3');
		bar.querySelector('[data-a=vlan]').addEventListener('change', (e) => {
			st.vlan = e.target.value === '' ? null : +e.target.value;
			draw(); updateBars();
		});
		view.querySelector('input[data-v=l3hosts]').addEventListener('change', (e) => {
			st.l3hosts = e.target.checked;
			if (st.mode === 'l3') { computeAutoPos(); draw(); fit(); }
			updateBars();
		});
		if (searchable) bindSearch(bar.querySelector('.pmx-search'));
	}

	// the VLAN choice: "all" and the VLANs of the map with their names; disabled without VLAN data
	function updateVlanSelect(sel) {
		const list = vlanChoices();
		if (st.vlan != null && !list.includes(st.vlan)) st.vlan = null;
		const key = list.join(',') + '|' + list.map(vlanName).join('|');
		if (sel.dataset.k !== key) {
			sel.dataset.k = key;
			sel.innerHTML = `<option value="">${esc(list.length ? tr('All VLANs') : tr('No VLAN data'))}</option>` +
				list.map((v) => `<option value="${v}">VLAN ${v}${vlanName(v) ? ' ' + esc(trunc(vlanName(v), 24)) : ''}</option>`).join('');
		}
		sel.value = st.vlan == null ? '' : String(st.vlan);
		sel.disabled = !list.length;
		sel.hidden = st.mode !== 'l2';
	}

	// device search: matches highlighted as they are typed, Enter shows the next one
	function bindSearch(q) {
		q.value = st.query;
		q.addEventListener('input', () => find(q.value, false));
		q.addEventListener('keydown', (e) => {
			if (e.isComposing) return;  // the key belongs to the input method
			if (e.key === 'Enter') { e.preventDefault(); find(q.value, true, e.shiftKey ? -1 : 1); }
			else if (e.key === 'Escape') { q.value = ''; find('', false); }
		});
	}

	// legend of the lines: colors (the utilization scale of the front panel legend), width, dotted; then the
	// extension's note (the widget: the period of the traffic)
	function legendHtml() {
		const dot = (c) => `<span style="color:${c}">●</span>`;
		// L3 view: the lines carry no metrics (subnets, VLANs and addresses are written on the map); the lines
		// between routing neighbors are explained when there are some
		if (st.mode === 'l3') {
			return shown().links.some(isRouting)
				? tr('Dotted line = routing neighbors (OSPF / BGP), {bad} when the session is not up',
					{bad: dot(themeValues()['--pmx-link-prob'])}) : '';
		}
		const vl = st.vlan == null ? '' : `<div class="pmx-legend-th">${esc('VLAN ' + st.vlan + (vlanName(st.vlan) ? ' ' + vlanName(st.vlan) : ''))}: ` +
			tr('faded = not in this VLAN / {mis} = VLAN mismatch (only one end, or tagged at one end and untagged at the other)',
				{mis: dot(VLAN_MISMATCH)}) + '</div>';
		// (the legend is drawn with the stage, before the data of the map)
		const mis = st.vlan == null && st.data && shown().links.some(mismatchIn)
			? `<div class="pmx-legend-th">${tr('{mark} = the two ends differ in speed or duplex', {mark: `<span style="color:${END_MISMATCH}">⚠</span>`})}</div>` : '';
		return vl + mis + tr('Line color = bandwidth utilization ({low} low {mid} medium {high} high) / width = speed / dotted = problem or down',
			{low: dot(UTIL_GREEN), mid: dot(UTIL_YELLOW), high: dot(UTIL_RED)}) +
			`<div class="pmx-legend-th">${UTIL_STEPS.map((u) => `${dot(utilRgb(u))} ${u}%`).join(' ')}</div>` +
			(hook('legendNote') || '');
	}

	// display settings popover: closed by a click outside it, Esc or the button
	const popOpen = () => !!(st.root && st.root.querySelector('.pmx-pop-view:not([hidden])'));
	function showPop(on) {
		const p = st.root && st.root.querySelector('.pmx-pop-view');
		if (!p) return;
		p.hidden = !on;
		st.root.querySelector('[data-a=view]').setAttribute('aria-expanded', String(!!on));
	}
	function onDocDown(e) {
		if (isActive() && popOpen() && !(e.target.closest && e.target.closest('.pmx-dd'))) showPop(false);
	}

	function updateBars() {
		if (!st.mounted) return;
		const r = st.root, S = st.layout.settings;
		r.querySelectorAll('input[data-s]').forEach((c) => { c.checked = !!S[c.dataset.s]; });
		const label = r.querySelector('[data-a=label]');
		if (label) label.value = !S.traffic ? '' : S.util ? 'util' : 'traffic';
		const lg = r.querySelector('.pmx-pop-view .pmx-legend');
		if (lg) { lg.innerHTML = legendHtml(); lg.hidden = !lg.innerHTML; }
		['l2', 'l3'].forEach((m) => {
			const b = r.querySelector(`[data-a=mode-${m}]`);
			if (b) { b.classList.toggle('on', st.mode === m); b.setAttribute('aria-pressed', String(st.mode === m)); }
		});
		const vs = r.querySelector('[data-a=vlan]');
		if (vs) updateVlanSelect(vs);
		const l3h = r.querySelector('input[data-v=l3hosts]');
		if (l3h) { l3h.checked = st.l3hosts; l3h.closest('[data-l3-only]').hidden = st.mode !== 'l3'; }
		hook('overlays');
		hook('updateBars', r);
	}

	return {buildBars, bindSearch, legendHtml, popOpen, showPop, onDocDown, updateBars};
}};
