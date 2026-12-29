// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: the bars (window.LinkLensMapEditToolbar)
 * The main bar (layout picker, save, edit, the "Export" menu) and the bar of edit mode (tools, undo / redo, hidden
 * devices, automatic arrangement), what they show of the state of the editor, and the actions of their buttons.
 * LinkLensMapEditToolbar.create(editor, dialogs, png, panel, layouts): made for each editor by linklens_map_edit.js
 * (editor: what the parts use of the editor, see there; the others: the parts made before it).
 */
window.LinkLensMapEditToolbar = {create: function (editor, dialogs, png, panel, layouts) {
	'use strict';

	const {addItem, arrangeKey, ARRANGES, canEdit, CARET, chooseBackground, core, ed, esc, GLYPH, hiddenList, I, isL3,
		isPro, mutate, NOTE_COLORS, redo, st, tr, TYPES, undo, unsaved} = editor;
	const {openMenu} = dialogs;
	const {exportPng} = png;
	const {renderPanel, select} = panel;
	const {goBack, layoutMeta, onPick, ownsLayout, removeLayout, save} = layouts;

	// main bar: [layout picker] [save | menu: save as, delete] [edit] ... [display (viewer), export (menu: image,
	// draw.io, Excel | Zabbix map generation | JSON export, JSON import), search (viewer)]
	// edit bar (edit mode, under the main bar): line tool, undo / redo, hidden, auto arrange, editor settings
	// palette (edit mode): column at the top left of the map
	function buildBars() {
		const main = st.root.querySelector('.pmx-bar-main');
		main.insertAdjacentHTML('afterbegin', `
				<span class="pmx-grp pmx-grp-layout"><span class="pmx-lbl">${I.folder}${tr('Layout')}</span><span class="pmx-layout-box"><select class="pmx-sel-layout" data-a="pick"></select><span class="pmx-dirty" title="${esc(tr('There are unsaved changes'))}"></span></span>
				<button class="pmx-pill" data-a="back" hidden></button></span>
				${canEdit() ? `<span class="pmx-grp"><span class="pmx-split"><button class="pmx-pill primary" data-a="save">${I.save}${tr('Save')}</button><button
					class="pmx-pill primary" data-a="savemenu" aria-haspopup="true" title="${esc(tr('More'))}" aria-label="${esc(tr('More'))}">${CARET}</button></span>
				<span class="pmx-sep"></span>
				<button class="pmx-pill" data-a="edit">${I.edit}${tr('Edit')}</button></span>` : ''}`);
		// before the device search (right end of the bar)
		const find = main.querySelector('.pmx-find');
		(find || main).insertAdjacentHTML(find ? 'beforebegin' : 'beforeend', `
				<button class="pmx-pill" data-a="more" aria-haspopup="true" aria-expanded="false">${I.download}${tr('Export')}${CARET}</button>`);
		main.querySelector('[data-a=pick]').addEventListener('change', onPick);

		// edit bar (shown in edit mode)
		const bar2 = document.createElement('div');
		bar2.className = 'pmx-bar pmx-bar2';
		bar2.style.display = 'none';
		bar2.innerHTML = `<span class="pmx-grp">
					<button class="pmx-pill" data-a="tool-link" title="${esc(tr('Drag from device to device to draw a line'))}">${I.link}${tr('Draw line')}</button>
					<button class="pmx-pill icon" data-a="undo" title="${esc(tr('Undo (Ctrl+Z)'))}" aria-label="${esc(tr('Undo (Ctrl+Z)'))}">${I.undo}</button>
					<button class="pmx-pill icon" data-a="redo" title="${esc(tr('Redo (Ctrl+Y)'))}" aria-label="${esc(tr('Redo (Ctrl+Y)'))}">${I.redo}</button></span>
				<span class="pmx-grp"><span class="pmx-sep"></span>
					<button class="pmx-pill" data-a="hidden">${I.eye}${tr('Hidden')}<b class="pmx-hcount">0</b></button>
					<button class="pmx-pill" data-a="relayout" title="${esc(tr('Re-arrange LLDP devices automatically'))}">${I.magic}${tr('Auto arrange')}${CARET}</button>
					<button class="pmx-pill" data-a="bg">${I.image}${tr('Background image')}${CARET}</button></span>
				<span class="pmx-grp"><span class="pmx-sep"></span>
					<label class="pmx-chk"><input type="checkbox" data-s="snap">${tr('Snap to grid')}</label>
					<label class="pmx-chk"><input type="checkbox" data-s="sketch">${tr('Hand-drawn')}</label>
					<label class="pmx-chk"><input type="checkbox" data-s="elbow">${tr('Right-angle lines')}</label></span>`;
		main.after(bar2);
		bar2.querySelectorAll('input[data-s]').forEach((c) => c.addEventListener('change', () => {
			mutate(() => { st.layout.settings[c.dataset.s] = c.checked; });
		}));

		// palette: device types, then area and note
		const pal = document.createElement('div');
		pal.className = 'pmx-palette';
		pal.style.display = 'none';
		const item = (kind, title, icon, label) => `<div class="pmx-pal" draggable="true" data-add="${kind}" title="${esc(title)}">
				<svg viewBox="-16 -16 32 32">${icon}</svg>${label}</div>`;
		const add = tr('Drag onto the map / click to add in the center');
		pal.innerHTML = Object.keys(TYPES).map((t) => item(t, add,
			`<circle r="15" fill="${TYPES[t].color}"/><g class="pmx-ico">${GLYPH[t]}</g>`, esc(tr(TYPES[t].label)))).join('') +
			'<div class="pmx-pal-sep"></div>' +
			item('area', tr('Area (floor, room, ...)'),
				'<rect x="-12" y="-9" width="24" height="18" rx="5" fill="#ffd27a55" stroke="#f0b43c" stroke-width="2" stroke-dasharray="4 3"/>', tr('Area')) +
			item('note', tr('Sticky note'), `<rect x="-10" y="-10" width="20" height="20" rx="2" fill="${NOTE_COLORS[0]}" transform="rotate(-6)"/>`, tr('Note'));
		st.stage.appendChild(pal);
		pal.querySelectorAll('[data-add]').forEach((p) => {
			p.addEventListener('dragstart', (e) => {
				e.dataTransfer.setData('text/plain', 'pmx:' + p.dataset.add);
				e.dataTransfer.effectAllowed = 'copy';
			});
			p.addEventListener('click', () => {
				const v = core.viewCenter();
				addItem(p.dataset.add, v.x, v.y);
			});
		});
	}

	function updateBars(r) {
		const sel = r.querySelector('[data-a=pick]');
		const names = ed.layouts.map((l) => l.name);
		if (ed.current && !names.includes(ed.current)) names.push(ed.current);
		const options = names.map((n) => {
			const m = layoutMeta(n);
			const owner = m && m.can_edit === false && m.owner ? ' (' + tr('owner: {user}', {user: m.owner}) + ')' : '';
			return `<option value="${esc(n)}">${esc(n + owner)}</option>`;
		}).join('');
		// written only when the layouts changed: writing them closes the list the user has open
		if (sel.dataset.options !== options) {
			sel.dataset.options = options;
			sel.innerHTML = `<option value="">${tr('(automatic layout, not saved)')}</option>` + options;
		}
		sel.value = ed.current;
		r.querySelector('.pmx-dirty').classList.toggle('show', unsaved());
		const back = r.querySelector('[data-a=back]');
		back.hidden = !ed.trail.length;
		if (ed.trail.length) {
			const prev = ed.trail[ed.trail.length - 1];
			back.textContent = '← ' + core.trunc(prev || tr('(automatic layout, not saved)'), 24);
			back.title = tr('Back');
		}
		const q = (a) => r.querySelector(`[data-a=${a}]`);
		if (q('edit')) {
			q('edit').classList.toggle('edit-on', ed.edit);
			q('edit').innerHTML = ed.edit ? I.done + tr('Finish editing') : I.edit + tr('Edit');
			q('save').title = ed.current && !ownsLayout(ed.current)
				? tr('Only the owner ({owner}) or a Super admin can change this layout. Use "Save as" to keep your own copy.',
					{owner: (layoutMeta(ed.current) || {}).owner || '?'})
				: '';
		}
		r.querySelector('.pmx-bar2').style.display = ed.edit ? '' : 'none';
		r.querySelector('.pmx-palette').style.display = ed.edit && !isL3() ? '' : 'none';
		// L3 view: placing and bending only
		['tool-link', 'hidden', 'bg'].forEach((a) => { q(a).hidden = isL3(); });
		q('undo').disabled = !ed.undo.length;
		q('redo').disabled = !ed.redo.length;
		q('tool-link').classList.toggle('on', ed.tool === 'link');
		r.querySelector('.pmx-hcount').textContent = hiddenList().length;
		// the map was mounted again (tab switch) with something selected: its panel again
		if (ed.edit && st.sel && !r.querySelector('.pmx-panel')) renderPanel();
	}

	function setTool(tool) {
		ed.tool = tool;
		st.svg.classList.toggle('tool-link', tool === 'link');
	}

	function setEdit(on) {
		ed.edit = on;
		setTool('select');
		if (!on) st.sel = null;
		core.draw(); renderPanel(); core.updateBars();
		if (st.autoFit) core.fit();  // the palette is shown / hidden: keep the map beside it
	}

	const ACTIONS = {
		edit: () => setEdit(!ed.edit),
		save: () => save(false),
		// save as / delete this layout (only by its owner)
		savemenu: (b) => openMenu(b, [
			{label: tr('Save as'), run: () => save(true)},
			{label: tr('Delete this layout'), run: removeLayout, off: !ed.current || !ownsLayout(ed.current)}
		]),
		undo: () => undo(),
		redo: () => redo(),
		'tool-link': () => { setTool(ed.tool === 'link' ? 'select' : 'link'); core.draw(); core.updateBars(); },
		hidden: (b) => openMenu(b, hiddenList().map((h) => ({
			label: (tr('Show again:') + ' ') + h.label,
			run: () => {
				// (undone with the keyboard while the menu was open: nothing hidden any more)
				const entry = (h.kind === 'node' ? st.layout.nodes : st.layout.links)[h.id];
				if (entry && entry.hidden) mutate(() => { delete entry.hidden; });
			}
		}))),
		back: () => goBack(),
		bg: (b) => openMenu(b, [
			{label: tr('Choose an image...'), run: chooseBackground},
			...(st.layout.background ? [
				{label: tr('Adjust position and size'), run: () => select({kind: 'bg', id: 'bg'})},
				{label: tr('Delete'), run: () => { mutate(() => { delete st.layout.background; }); select(null); }}
			] : [])
		]),
		relayout: (b) => openMenu(b, Object.keys(ARRANGES).map((k) => ({
			label: (k === st.layout.settings[arrangeKey()] ? '✓ ' : ' ') + tr(ARRANGES[k]),
			run: () => relayout(k)
		}))),
		// by use: documents of the map (image, draw.io, Excel) | Zabbix maps | the layout itself, out and in (JSON)
		// ("Fit to view" is with the zoom buttons on the map)
		more: (b) => openMenu(b, [
			{label: tr('Save as image'), icon: I.image, run: exportPng},
			// free edition: the entries stay, grayed out and marked "Pro"
			{label: tr('Export for draw.io'), icon: I.download, run: () => ed.pro.exportDrawio(), pro: !isPro()},
			// left out of the menu where the Pro page cannot write it (linklens_map_pro.js: canWorkbook())
			...(isPro() && !ed.pro.canWorkbook() ? [] : [
				{label: tr('Export as Excel workbook'), icon: I.download, run: () => ed.pro.exportWorkbook(), pro: !isPro()}]),
			// the dialog of the main page (linklens.js), not in the dashboard widget
			...(st.ctx.helpers.generate ? [{sep: true},
				{label: tr('Generate Zabbix maps'), icon: I.sysmap, run: st.ctx.helpers.generate, pro: !isPro()}] : []),
			{sep: true},
			{label: tr('Export layout as JSON'), icon: I.download, run: () => ed.pro.exportJson(), pro: !isPro()},
			{label: tr('Import layout from JSON'), icon: I.upload, run: () => ed.pro.importJson(), pro: !isPro()}
		])
	};

	// the view shown only: its style, and its positions and bends (the L3 view) or those of the devices found by LLDP
	function relayout(style) {
		const l3 = isL3();
		if (!confirm(l3 ? tr('Reset the positions and bends of the L3 view and arrange it automatically.')
			: tr('Reset the positions and bends of devices found by LLDP and arrange them automatically.\n(Manually added devices, areas and notes are kept.)'))) return;
		mutate(() => {
			st.layout.settings[arrangeKey()] = style;
			if (l3) { st.layout.l3_nodes = {}; st.layout.l3_links = {}; }
			else {
				Object.values(st.layout.nodes).forEach((o) => { delete o.x; delete o.y; });
				Object.values(st.layout.links).forEach((o) => { delete o.bend; });
			}
			core.computeAutoPos();
		});
		core.fit();
	}

	return {buildBars, updateBars, setTool, setEdit, ACTIONS};
}};
