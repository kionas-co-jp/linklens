// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - the editor of the front panel definitions
 *
 * A definition says how the ports of a device are arranged on its front panel (linklens_panel.js). It is saved for the
 * model of the device (every device of the model) or for the host only (actions linklens.panel.save / .delete: users
 * whose role allows "Create and edit maps", with write permission to the host). The button of a card of the Front
 * panel tab opens the editor as a dialog:
 *   - the panel as it would be drawn, which is worked on directly: a click on a group selects it; a group dragged
 *     (by its label or its box) onto another one takes its place next to it; a port dragged takes the ports from it
 *     on to the end of its group there, as a group of their own; a click on a port hides it, or starts a new group
 *     from it
 *   - what the panel does not show how to do, in four lines (what a drag and a click of a port or a group do)
 *   - one set of settings: the rows, the gaps and the chassis. They are those of every group, or of the group selected
 *     in the panel (then with its label, and whether it is below the group before it); one click each
 *
 * This file is the dialog (create()). The definition being made and the changes the editor makes to it are plain
 * functions in linklens_panel_def.js (LinkLensPanelDef), loaded before this file. linklens.js makes the editor with
 * the page (LinkLensPanelEdit.create(core), core: the parts of the page it uses). Plain ES2017.
 */
window.LinkLensPanelEdit = (function () {
	'use strict';

	const PL = window.LinkLensPanel;
	const {arrangementIn, ARRANGEMENTS, blockOfPort, chassisOf, copyOf, fits, GAPS, LABEL_MAX, looksStacked,
		mergeBefore, moveBlock, movePortsFrom, normalized, partBefore, repeated, savedDef, setArrangementAt, setBelow,
		setBreak, setGapAt, setHidden, setLabel, sharedArrangement, sharedGap, splitAt, startDef, unitOfPort, unitsOf,
		unrepeated, withChassis} = window.LinkLensPanelDef;

	// ------------------------------------------------------------------ the pictures of the choices

	// the picture of an arrangement: six ports with their numbers where it places them
	function arrangementIcon(a) {
		const w = a.rows === 1 ? 13 : 16, width = (a.rows === 1 ? 6 : 3) * w;
		return `<svg class="pm-pe-icon" viewBox="0 0 ${width} 28" width="${width}" height="28" aria-hidden="true">` +
			PL.grid(6, a.rows, a.order, 0).cells.map(([col, row], k) => {
				const x = 1 + col * w, y = a.rows === 1 ? 8 : 1 + row * 14;
				return `<rect x="${x}" y="${y}" width="${w - 2}" height="12" rx="1.5"/>` +
					`<text x="${x + (w - 2) / 2}" y="${y + 9}" text-anchor="middle">${k + 1}</text>`;
			}).join('') + '</svg>';
	}

	// the picture of the chassis: one with all the ports ('one'), or two with theirs
	const chassisIcon = (v) => '<svg class="pm-pe-icon" viewBox="0 0 50 28" width="50" height="28" aria-hidden="true">' +
		(v === 'one' ? '<rect x="1" y="1" width="48" height="26" rx="2.5"/><path d="M6 9h38M6 19h38"/>'
			: '<rect x="1" y="1" width="48" height="11" rx="2.5"/><rect x="1" y="16" width="48" height="11" rx="2.5"/>' +
				'<path d="M6 6.5h38M6 21.5h38"/>') + '</svg>';

	// ------------------------------------------------------------------ the dialog (the editor of one page)
	function create(core) {
		const {S, tr, esc, el, demo, reloadView, frontPanel, panelPorts, deviceLabel, postForm, showTip, hideTip} = core;
		const SVGNS = 'http://www.w3.org/2000/svg';
		const DROP_REACH = 24;	// px around the panel where what is dragged can still be dropped
		const DRAG_START = 6;	// px the pointer moves with a group before the group is dragged
		// the controls of the dialog that take the focus (the ports of the panel are reached with the pointer)
		const FOCUSABLE = 'input, button';
		/*
		 * The dialog shown, null when there is none:
		 *   host         the entry of the host in the Front panel tab
		 *   ports        its ports as the panel draws them (panelPorts() of the ports of its card)
		 *   def          the definition being made
		 *   initial      the definition as it was when the dialog opened (as saved, JSON): whether it was changed
		 *   selected     the index of the block of the group selected, null: none (the settings are of every group)
		 *   perUnit      the choice of the chassis is offered: the ports are those of two stack members or slots or
		 *                more, or the definition has one chassis per unit (or had: the choice does not go away)
		 *   justDragged  a group or ports were dragged: the click that ends the drag does nothing else
		 *   portOf       the port each port element of the panel is drawn for (as the panel was drawn last)
		 *   backdrop     the element of the dialog, over the page
		 *   menu         the menu of a port, null when it is closed
		 */
		let E = null;

		const part = (name) => E.backdrop.querySelector('.pm-pe-' + name);
		const selectedBlock = () => E.def.blocks[E.selected];
		const changed = () => JSON.stringify(savedDef(E.def)) !== E.initial;

		const arrangementLabel = (id) => ({'2alt': tr('Two rows, alternating'), '2half': tr('Two rows, first half on top'),
			'1': tr('One row')})[id];

		// ---- the pieces of the dialog as HTML

		// a row of the dialog: what is chosen, and its controls
		const row = (name, html, cls) => `<div class="pm-pe-opt${cls ? ' ' + cls : ''}">` +
			`<span class="pm-pe-opt-name">${esc(name)}</span>${html}</div>`;
		// the buttons of one choice; one of them is pressed
		const choices = (name, html) => `<span class="pm-pe-choices" role="group" aria-label="${esc(name)}">${html}</span>`;
		const choice = (k, v, label, icon, pressed) => `<button type="button" class="pm-pe-choice" data-k="${k}" ` +
			`data-v="${esc(String(v))}" aria-pressed="${pressed}">${icon}<span>${esc(label)}</span></button>`;
		const arrangementChoices = (pressed) => ARRANGEMENTS.map((a) =>
			choice('arrangement', a.id, arrangementLabel(a.id), arrangementIcon(a), pressed === a.id)).join('');
		// what the panel does not show: what is done with a port and with a group, and what that does
		const howTo = () => [
			[tr('Drag a port'), tr('Moves the ports from it to the end of its group')],
			[tr('Drag a group name'), tr('Moves the group')],
			[tr('Click a port'), tr('Hides it or starts a new group there')],
			[tr('Click a group'), tr('Settings of that group only')]
		].map(([what, does]) => `<dt>${esc(what)}</dt><dd>${esc(does)}</dd>`).join('');

		function dialogHtml(h) {
			const model = (h.device && h.device.model) || '', device = deviceLabel(h.device);
			const footButton = (act, label, primary) => `<button type="button" class="pm-btn${primary ? ' pm-btn-primary' : ''}" ` +
				`data-act="${act}">${esc(label)}</button>`;
			return `<h4>${esc(tr('Front panel layout'))}: ${esc(h.name)}` +
				(device ? ` <span class="pm-dim">${esc(device)}</span>` : '') + '</h4>' +
				'<div class="pm-pe-preview"></div>' +
				`<dl class="pm-pe-how">${howTo()}</dl>` +
				'<div class="pm-pe-opts"></div>' +
				'<div class="pm-error pm-pe-error" role="alert"></div>' +
				'<div class="pm-pe-foot">' +
				(h.panel ? footButton('delete', tr('Delete this layout')) +
					`<span class="pm-dim">${esc(h.panel.source === 'host' ? tr('Layout of this host') : tr('Layout of the model'))}</span>` : '') +
				'<span class="pm-pe-gap"></span>' + footButton('cancel', tr('Cancel')) +
				footButton('save-host', tr('Save for this host only'), !model) +
				(model ? footButton('save-model', tr('Save for model {model}', {model}), true) : '') +
				'</div>';
		}

		// what a block is called: its ports on this device ("Gi1/0/1 – 24", "×2" in two units), else its prefix
		function groupNameHtml(i) {
			const drawn = PL.resolve(E.ports, E.def).chassis.flatMap((c) => c.blocks).filter((g) => g.src === i);
			if (!drawn.length) {
				return `${esc(E.def.blocks[i].match)} <span class="pm-dim">${esc(tr('Not on this device'))}</span>`;
			}
			const ports = drawn[0].ports, last = ports[ports.length - 1].name;
			return esc(ports[0].name) + (ports.length > 1 ? ' – ' + esc(PL.nameParts(last)[2] || last) : '') +
				(drawn.length > 1 ? ` <span class="pm-dim">×${drawn.length}</span>` : '');
		}

		/*
		 * The settings below the panel: those of every group, or of the group selected in the panel.
		 *   - what they apply to: "All groups" (pressed, or the way back to them) and the group selected, with the
		 *     button that joins it to the part it was split from
		 *   - the label of the group
		 *   - the rows and the gap after every so many ports: the ones pressed are those of the group, or those all the
		 *     groups have (none when they differ); for a group after another one on its chassis, whether it is below
		 *     that one (two groups one below the other have one row each: their rows are not offered)
		 *   - the chassis: for every group, one chassis or one per stack member or slot (a stack or a chassis with
		 *     slots; none pressed: the groups say it); for a group, whether it starts a new one (the first group starts
		 *     one anyway)
		 */
		function settingsHtml() {
			const i = E.selected, b = i === null ? null : E.def.blocks[i], stack = b ? stackOf(i) : null;
			const gap = b ? b.split || 0 : sharedGap(E.def);
			// the gaps offered, and the one set when it is another
			const gaps = !gap || GAPS.includes(gap) ? GAPS : GAPS.concat(gap).sort((x, y) => x - y);
			return row(tr('Applies to'), choices(tr('Applies to'), choice('scope', 'all', tr('All groups'), '', !b) +
				(b ? '<button type="button" class="pm-pe-choice" data-k="scope" data-v="group" aria-pressed="true">' +
					`<span class="pm-pe-group-name">${groupNameHtml(i)}</span></button>` : '')) +
				(b && partBefore(E.def, i) >= 0
					? `<button type="button" class="pm-btn" data-k="merge">${esc(tr('Merge with the group before'))}</button>` : ''),
			'pm-pe-scope') +
				(b ? row(tr('Label'), `<input type="text" data-k="label" maxlength="${LABEL_MAX}" value="${esc(b.label || '')}" ` +
					`aria-label="${esc(tr('Label'))}">`) : '') +
				row(tr('Rows'), (b && stack.pair ? choices(tr('Rows'), arrangementChoices('1')).replace(/<button /g, '<button disabled ')
					: choices(tr('Rows'), arrangementChoices(b ? arrangementIn(E.def, b) : sharedArrangement(E.def)))) +
					(b && (b.below || stack.canBelow) ? '<label class="pm-pe-below">' +
						`<input type="checkbox" data-k="below"${b.below ? ' checked' : ''}> ${esc(tr('Place this group below the group before'))}</label>` : '')) +
				row(tr('Gap every N ports'), choices(tr('Gap every N ports'), choice('split', 0, tr('None'), '', gap === 0) +
					gaps.map((n) => choice('split', n, String(n), '', gap === n)).join(''))) +
				(b ? startsNewHtml(i, b) : chassisHtml());
		}

		// Block i as it is drawn: whether a group is before it on its chassis (it can be below that one), and whether it
		// is one of two groups one below the other (each in one row then, whatever its rows say)
		function stackOf(i) {
			const out = {canBelow: false, pair: false};
			PL.resolve(E.ports, E.def).chassis.forEach((c) => c.blocks.forEach((g, k) => {
				if (g.src !== i) return;
				out.canBelow = out.canBelow || k > 0;
				out.pair = out.pair || g.below || (k + 1 < c.blocks.length && c.blocks[k + 1].below);
			}));
			return out;
		}

		// for every group: one chassis, or one per stack member or slot
		function chassisHtml() {
			const chassis = chassisOf(E.def);
			E.perUnit = E.perUnit || chassis === 'unit';
			return E.perUnit ? row(tr('Chassis'), choices(tr('Chassis'),
				choice('chassis', 'one', tr('One chassis'), chassisIcon('one'), chassis === 'one') +
				choice('chassis', 'unit', tr('One per stack member or slot'), chassisIcon('unit'), chassis === 'unit'))) : '';
		}

		// for a group: whether it starts a new chassis (with units, in each unit: the first one is the choice above)
		const startsNewHtml = (i, b) => (i > 0 ? row(tr('Chassis'), '<label class="pm-pe-break">' +
			`<input type="checkbox" data-k="break"${b.break ? ' checked' : ''}> ${esc(tr('Start a new chassis with this group'))}</label>`) : '');

		// ---- opened and closed

		// the dialog for the front panel of a host (h: its entry of the Front panel tab, cardPorts: those of its card)
		function openEditor(h, cardPorts) {
			closeEditor();
			const ports = panelPorts(cardPorts), def = startDef(h.panel && h.panel.def, ports);
			E = {host: h, ports, def, initial: JSON.stringify(savedDef(def)), selected: null,
				perUnit: unitsOf(ports).size > 1 && looksStacked(ports), justDragged: false, portOf: new WeakMap(),
				backdrop: el('div', {class: 'pm-pe-bg'}), menu: null};
			E.backdrop.appendChild(el('div', {class: 'pm-pe pm-app', role: 'dialog', 'aria-modal': 'true',
				'aria-label': tr('Front panel layout')}, dialogHtml(h)));
			document.body.appendChild(E.backdrop);
			// on the document: the keys work wherever the focus is (a click on the panel leaves it on no control)
			document.addEventListener('keydown', onKey, true);
			part('foot').addEventListener('click', onFootClick);
			part('opts').addEventListener('click', onSettingsClick);
			part('opts').addEventListener('input', onLabelInput);
			part('opts').addEventListener('change', onStartsNewChange);
			draw();
			const first = E.backdrop.querySelector(FOCUSABLE);
			if (first) first.focus();
		}

		function closeEditor() {
			if (!E) return;
			hideTip();
			document.removeEventListener('keydown', onKey, true);
			E.backdrop.remove();
			const hostid = E.host.hostid;
			E = null;
			// the focus back on the button that opened the dialog
			const btn = S.root.querySelector(`.pm-card[data-hostid="${CSS.escape(String(hostid))}"] .pm-panel-edit button`);
			if (btn) btn.focus();
		}

		// closed without saving: asked first when the definition was changed
		function cancel() {
			if (!changed() || window.confirm(tr('Discard the changes?'))) closeEditor();
		}

		// Escape closes the menu of a port, else the dialog; Tab stays in the dialog
		function onKey(e) {
			if (!E) return;
			if (e.key === 'Tab') keepFocus(e);
			if (e.key !== 'Escape' || e.isComposing) return;  // (Esc of an input method: its own)
			e.stopPropagation();
			if (E.menu) closePortMenu();
			else cancel();
		}

		// Tab from the last control of the dialog on to the first one, and back
		function keepFocus(e) {
			const all = [...E.backdrop.querySelectorAll(FOCUSABLE)].filter((x) => !x.disabled && !x.closest('[hidden]'));
			const edge = all[e.shiftKey ? 0 : all.length - 1];
			if (all.length && (document.activeElement === edge || !E.backdrop.contains(document.activeElement))) {
				e.preventDefault();
				all[e.shiftKey ? all.length - 1 : 0].focus();
			}
		}

		function onFootClick(e) {
			const btn = e.target.closest('button'), act = btn && btn.dataset.act;
			if (act === 'cancel') cancel();
			else if (act === 'delete') remove();
			else if (act) saveLayout(act === 'save-model' ? 'model' : 'host');
		}

		// ---- drawn

		// the whole dialog after a change
		function draw() {
			drawPreview();
			drawSettings();
		}

		// The control of the settings with this data-k (and data-v) focused: the one just used, which was drawn again.
		// When it is not there any more, the name of what the settings are of.
		function focusControl(k, v) {
			const box = part('opts');
			const control = box.querySelector(`[data-k="${CSS.escape(k)}"]` + (v === undefined ? '' : `[data-v="${CSS.escape(v)}"]`))
				|| box.querySelector('[data-k="scope"][aria-pressed="true"]');
			if (control && !control.disabled) control.focus();
		}

		// the panel as the definition draws it; its groups are selected with a click, they and their ports are moved by
		// dragging them (E.portOf: the port each element of the panel is drawn for)
		function drawPreview() {
			closePortMenu();
			const box = part('preview');
			box.textContent = '';
			E.portOf = new WeakMap();
			box.appendChild(frontPanel(E.host, PL.resolve(E.ports, E.def), Math.max(600, box.clientWidth - 4),
				{showTip, hideTip, edit: {onPort: portMenu, onDraw: (p, portEl) => E.portOf.set(portEl, p)}}));
			markSelected();
			const panel = box.querySelector('svg');
			panel.addEventListener('click', onPreviewClick);
			dragGroups(panel);
		}

		// a click on a group (or on one of its ports) selects it, one beside the groups none; on a hidden port: no change
		function onPreviewClick(e) {
			if (E.justDragged) return;
			const g = e.target.closest('.pm-grp');
			if (g) select(+g.dataset.src);
			else if (!e.target.closest('.pm-port')) select(null);
		}

		// the group of block i selected (null: none): marked in the panel, its settings below it
		function select(i) {
			const selected = i !== null && E.def.blocks[i] ? i : null;
			if (selected === E.selected) return;
			E.selected = selected;
			markSelected();
			drawSettings();
		}

		const markSelected = () => part('preview').querySelectorAll('.pm-grp').forEach((g) =>
			g.classList.toggle('pm-grp-sel', +g.dataset.src === E.selected));

		// the settings of every group, or of the group selected
		function drawSettings() {
			if (E.selected !== null && !selectedBlock()) E.selected = null;
			part('opts').innerHTML = settingsHtml();
		}

		// a button of the settings: whose they are, the rows, the gap, the chassis, the part joined
		function onSettingsClick(e) {
			const btn = e.target.closest('button');
			if (!btn) return;
			const {k, v} = btn.dataset;
			if (k === 'scope') select(v === 'all' ? null : E.selected);
			else if (k === 'merge') E.selected = mergeBefore(E.def, E.selected);
			else if (k === 'arrangement') setArrangementAt(E.def, E.selected, v);
			else if (k === 'split') setGapAt(E.def, E.selected, +v);
			else if (k === 'chassis') E.def = withChassis(E.def, v, E.ports);
			else return;
			if (k !== 'scope') draw();
			focusControl(k, v);
		}

		function onLabelInput(e) {
			if (e.target.dataset.k !== 'label') return;
			setLabel(selectedBlock(), e.target.value);
			drawPreview();
		}

		// the checkboxes of the group selected: it starts a new chassis, it is below the group before
		function onStartsNewChange(e) {
			const k = e.target.dataset.k;
			if (k !== 'break' && k !== 'below') return;
			(k === 'break' ? setBreak : setBelow)(selectedBlock(), e.target.checked);
			draw();
			focusControl(k);
		}

		// The names of the ports a drag from a port moves: those from it on to the end of its group (of every unit,
		// with units). null: the group itself, as the port is its first one or the group cannot be split
		// (movePortsFrom()).
		function portsFrom(name) {
			const trial = copyOf(E.def), at = splitAt(trial, E.ports, name);
			if (at < 0) return null;
			const names = new Set();
			PL.resolve(E.ports, trial).chassis.forEach((c) => c.blocks.forEach((g) => {
				if (g.src === at) g.ports.forEach((p) => names.add(p.name));
			}));
			return names;
		}

		/*
		 * What is dragged in the panel, onto a group: it takes its place next to that group, before or after it as the
		 * pointer is over its left or right half, in its chassis. A line shows where.
		 *   - a group, pressed beside its ports (its label, its box)
		 *   - the ports from the one pressed on to the end of its group, as a group of their own; next to a group with
		 *     the ports before or after them, they are ports of that group (movePortsFrom())
		 * Where the groups are those of one unit, repeated for each (a definition with units), the groups of every unit
		 * change places the same way, as long as what is dragged stays in its unit. Onto a group of another unit, it goes
		 * there by itself: the units have groups of their own from then on (unrepeated()). What would move is pale.
		 * The click that ends a drag does nothing else.
		 */
		function dragGroups(panel) {
			// what is pressed: {group (the element of its group), port (the name of the port pressed, null: beside the
			// ports), names (of the ports that go with that port in every unit, null: the whole group), x, y (where),
			// moving (far enough: it is dragged), target (the group under the pointer), after, alone (onto a group of
			// another unit), line (where it would go)}
			let drag = null;
			// a port of a group: the group is that of its ports
			const portOfGroup = (g) => E.portOf.get(g.querySelector('.pm-port')).name;
			const stop = () => {
				if (drag && drag.line) drag.line.remove();
				panel.classList.remove('pm-grp-dragging');
				panel.querySelectorAll('.pm-grp-moved').forEach((x) => x.classList.remove('pm-grp-moved'));
				drag = null;
			};
			// what would move is pale: the ports or the group, those of every unit or (alone) of the unit pressed
			const mark = () => {
				const unit = unitOfPort(portOfGroup(drag.group));
				const moved = drag.names
					? [...panel.querySelectorAll('.pm-grp .pm-port')].filter((x) => {
						const name = E.portOf.get(x).name;
						return drag.names.has(name) && (!drag.alone || unitOfPort(name) === unit);
					})
					: drag.alone ? [drag.group] : [...panel.querySelectorAll(`.pm-grp[data-src="${drag.group.dataset.src}"]`)];
				panel.querySelectorAll('.pm-grp-moved').forEach((x) => x.classList.remove('pm-grp-moved'));
				moved.forEach((x) => x.classList.add('pm-grp-moved'));
			};
			const start = (e) => {
				drag.names = drag.port === null ? null : portsFrom(drag.port);
				drag.moving = true;
				closePortMenu();
				hideTip();
				panel.setPointerCapture(e.pointerId);
				panel.classList.add('pm-grp-dragging');
				mark();
				drag.line = panel.appendChild(document.createElementNS(SVGNS, 'rect'));
				drag.line.setAttribute('class', 'pm-grp-drop');
			};
			/*
			 * The group that what is dragged would go next to: the one nearest to the pointer in the chassis the pointer
			 * is over (or nearest to), so that the gaps between the groups, the rest of a chassis and its edges count
			 * too. None: beyond the panel (DROP_REACH around it), over the hidden ports, and for a whole group over
			 * itself, or in a chassis that has no other group.
			 */
			const groupAt = (e) => {
				const x = e.clientX, y = e.clientY;
				const within = (r, reach) => x >= r.left - reach && x <= r.right + reach && y >= r.top - reach && y <= r.bottom + reach;
				// how far the pointer is from a box: 0 in it
				const away = (r) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
				const nearest = (items, far) => items.reduce((best, item) => (best && far(best) <= far(item) ? best : item), null);
				const hiddenPorts = panel.querySelector('.pm-chassis-off');
				if (!within(panel.getBoundingClientRect(), DROP_REACH)
						|| (hiddenPorts && within(hiddenPorts.getBoundingClientRect(), 0))) return null;
				const chassis = nearest([...panel.querySelectorAll('.pm-chassis:not(.pm-chassis-off)')]
					.map((c) => c.getBoundingClientRect()), (r) => Math.max(r.top - y, 0, y - r.bottom));
				const boxes = [...panel.querySelectorAll('.pm-grp')]
					.map((g) => ({g, r: g.querySelector('.pm-grp-box').getBoundingClientRect()}))
					.filter(({r}) => chassis && (r.top + r.bottom) / 2 > chassis.top && (r.top + r.bottom) / 2 < chassis.bottom);
				if (drag.names) return (nearest(boxes, ({r}) => away(r)) || {g: null}).g;
				const own = boxes.find(({g}) => g === drag.group);
				if (own && away(own.r) === 0) return null;
				return (nearest(boxes.filter((b) => b !== own), ({r}) => away(r)) || {g: null}).g;
			};
			// where it would go: the group (groupAt()), the line at its left or right
			const aim = (e) => {
				drag.target = groupAt(e);
				const alone = !!drag.target && E.def.units
					&& unitOfPort(portOfGroup(drag.target)) !== unitOfPort(portOfGroup(drag.group));
				if (alone !== drag.alone) {
					drag.alone = alone;
					mark();
				}
				drag.line.style.display = drag.target ? '' : 'none';
				if (!drag.target) return;
				const box = drag.target.querySelector('.pm-grp-box'), r = box.getBoundingClientRect();
				drag.after = e.clientX > r.left + r.width / 2;
				const x = +box.getAttribute('x') + (drag.after ? +box.getAttribute('width') + 3 : -6);
				[['x', x], ['y', box.getAttribute('y')], ['width', 3], ['height', box.getAttribute('height')], ['rx', 1.5]]
					.forEach(([k, v]) => drag.line.setAttribute(k, v));
			};
			panel.addEventListener('pointerdown', (e) => {
				const g = e.button === 0 ? e.target.closest('.pm-grp') : null;
				stop();
				if (!g) return;
				const port = E.portOf.get(e.target.closest('.pm-port'));
				drag = {group: g, port: port ? port.name : null, names: null, x: e.clientX, y: e.clientY,
					moving: false, target: null, after: false, alone: false, line: null};
			});
			panel.addEventListener('pointermove', (e) => {
				if (!drag) return;
				// the button was let go where the panel did not see it
				if (!(e.buttons & 1)) {
					stop();
					return;
				}
				if (!drag.moving) {
					if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_START) return;
					start(e);
				}
				aim(e);
			});
			panel.addEventListener('pointerup', () => {
				if (!drag) return;
				const {group, port, moving, target, after, alone} = drag;
				stop();
				if (!moving) return;
				// the click that follows the drag picks neither a port nor a group
				E.justDragged = true;
				setTimeout(() => { if (E) E.justDragged = false; }, 0);
				if (!target) return;
				// by itself: in the definition where each unit has its groups, the blocks of the two groups
				const def = alone ? unrepeated(E.def, E.ports) : E.def;
				const [from, onto] = alone ? [group, target].map((g) => blockOfPort(def, E.ports, portOfGroup(g)))
					: [+group.dataset.src, +target.dataset.src];
				const at = port === null ? moveBlock(def, from, onto, after) : movePortsFrom(def, E.ports, port, onto, after);
				if (at < 0) return;
				E.def = def;
				E.selected = at;
				draw();
			});
			panel.addEventListener('pointercancel', stop);
			// a group pressed and not dragged yet: the pointer leaves the panel, where the button may be let go
			panel.addEventListener('pointerleave', () => { if (drag && !drag.moving) stop(); });
		}

		// ---- the menu of a port of the panel: hide it / show it again, start a new group from it

		function portMenu(p, portEl, isHidden) {
			closePortMenu();
			if (E.justDragged) return;
			hideTip();
			const menu = el('div', {class: 'pm-pe-menu', role: 'menu', 'aria-label': p.name});
			const item = (label, change) => menu.appendChild(el('button', {type: 'button', class: 'pm-btn', role: 'menuitem',
				onclick: () => {
					change();
					draw();
				}}, esc(label)));
			if (isHidden) item(tr('Show this port'), () => setHidden(E.def, p.name, false));
			else {
				// a port without a name (no ifName, no ifDescr) cannot be hidden: a layout names the ports it hides
				if (p.name) item(tr('Hide this port'), () => setHidden(E.def, p.name, true));
				// only where it would make one (tried on a copy): not from the first port of a group
				if (splitAt(copyOf(E.def), E.ports, p.name) >= 0) {
					item(tr('Start a new group here'), () => { E.selected = splitAt(E.def, E.ports, p.name); });
				}
			}
			if (!menu.firstChild) return;
			E.backdrop.appendChild(menu);
			E.menu = menu;
			placeMenu(menu, portEl.getBoundingClientRect());
			menu.querySelector('button').focus();
			// a press beside the menu closes it (not the press that opened it)
			setTimeout(() => { if (E && E.menu === menu) E.backdrop.addEventListener('mousedown', outsideMenu, true); }, 0);
		}

		// the menu below a port (r: its box); moved left / above the port where it would end beyond the window
		function placeMenu(menu, r) {
			menu.style.left = Math.round(r.left) + 'px';
			menu.style.top = Math.round(r.bottom + 4) + 'px';
			const m = menu.getBoundingClientRect();
			if (m.right > window.innerWidth - 8) menu.style.left = Math.max(8, window.innerWidth - 8 - m.width) + 'px';
			if (m.bottom > window.innerHeight - 8) menu.style.top = Math.max(8, Math.round(r.top - 4 - m.height)) + 'px';
		}

		const outsideMenu = (e) => { if (E && E.menu && !E.menu.contains(e.target)) closePortMenu(); };

		function closePortMenu() {
			if (!E || !E.menu) return;
			E.backdrop.removeEventListener('mousedown', outsideMenu, true);
			E.menu.remove();
			E.menu = null;
		}

		// ---- saved and deleted

		const showError = (e) => { part('error').textContent = e ? e.message : ''; };
		const footButtons = (off) => part('foot').querySelectorAll('button').forEach((b) => { b.disabled = off; });

		// the request of a change: the action of the server, or its view of the demo page (tests/demo_server.js)
		function send(action, view, fields) {
			if (S.cfg.demoData) return Promise.resolve().then(() => demo()[view](fields));
			const fd = new FormData();
			for (const k in fields) fd.append(k, fields[k]);
			return postForm(action, fd);
		}

		// A change sent. Done: the dialog closed, the front panels loaded and drawn again; refused: its error in the
		// dialog. The dialog may be closed, or another one open, by then
		async function afterRequest(request) {
			const dialog = E;
			footButtons(true);
			showError(null);
			try {
				await request;
			}
			catch (e) {
				if (E === dialog) {
					footButtons(false);
					showError(e);
				}
				return;
			}
			if (E === dialog) closeEditor();
			reloadView();
		}

		// scope: 'model' (every device of the model) or 'host'. A definition with more than the server keeps is not
		// sent: it would be refused as a whole
		function saveLayout(scope) {
			const def = savedDef(E.def);
			if (!fits(def)) {
				showError(new Error(tr('Layout is too large.')));
				return null;
			}
			return afterRequest(send('linklens.panel.save', 'panel_save',
				{hostid: E.host.hostid, scope, panel: JSON.stringify(def)}));
		}

		// the definition the panel is drawn with deleted: the one of the host, else the one of its model
		function remove() {
			const h = E.host, scope = h.panel.source === 'host' ? 'host' : 'model';
			if (scope === 'model' && !window.confirm(tr('Delete the layout of model {model}? It is used for every device of this model.',
				{model: (h.device && h.device.model) || ''}))) return null;
			return afterRequest(send('linklens.panel.delete', 'panel_delete', {hostid: h.hostid, scope}));
		}

		return {open: openEditor, _test: {state: () => E}};
	}

	return {create, _test: {normalized, startDef, savedDef, repeated, unrepeated, chassisOf, withChassis, moveBlock,
		splitAt, mergeBefore, movePortsFrom, sharedArrangement, sharedGap, setArrangementAt, setGapAt}};
})();
