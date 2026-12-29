// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: the selection and its property panel (window.LinkLensMapEditPanel)
 * select() and the panel at the right of the map with the properties of what is selected: a device, a line (with
 * the port its metrics come from), an area, a note, the background image, a line of the L3 view.
 * LinkLensMapEditPanel.create(editor): made for each editor by linklens_map_edit.js (editor: what the parts use
 * of the editor, see there).
 */
window.LinkLensMapEditPanel = {create: function (editor) {
	'use strict';

	const {AREA_COLORS, areaContents, core, customLink, customNode, ed, esc, isL3, LINK_COLORS, mutate, NODE_COLORS,
		NOTE_COLORS, removeSelected, st, targetOf, tr, TYPES, valuesOf} = editor;

	function select(s) {
		st.sel = s;
		core.draw();
		renderPanel();
	}

	function swatches(colors, cur, field) {
		return `<div class="pmx-sw">` + colors.map((c) =>
			`<button type="button" class="${c === '' ? 'none' : ''}${(cur || '') === c ? ' cur' : ''}" data-color="${c}" data-f="${field}"
				style="${c ? 'background:' + c : ''}" title="${esc(c === '' ? tr('Auto') : c)}"></button>`).join('') + '</div>';
	}

	function seg(options, cur, field) {
		return `<div class="pmx-seg">` + options.map(([v, t]) =>
			`<button type="button" class="${String(cur) === String(v) ? 'cur' : ''}" data-seg="${v}" data-f="${field}">${t}</button>`).join('') + '</div>';
	}

	// the hosts of the map; the one chosen (cur) also when it is not one of them (another host group): by its ID
	function hostOptions(cur) {
		const hosts = st.data.hosts || [], id = String(cur || '');
		return (id === '' || hosts.some((h) => String(h.hostid) === id) ? hosts : hosts.concat({hostid: id, name: 'ID ' + id}))
			.map((h) => `<option value="${esc(h.hostid)}"${String(h.hostid) === id ? ' selected' : ''}>${esc(h.name)}</option>`).join('');
	}

	// link of a device / area: a saved layout opened from the map (drill-down), or a URL
	function linkFields(o) {
		const names = ed.layouts.map((l) => l.name).filter((x) => x !== ed.current);
		if (o.goto && !names.includes(o.goto)) names.push(o.goto);
		return `<label>${tr('Link to layout')}</label><select data-f="goto"><option value="">${tr('None')}</option>${names.map((x) =>
				`<option value="${esc(x)}"${x === o.goto ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
				<label>${tr('URL')}</label><input type="text" data-f="url" value="${esc(o.url || '')}" placeholder="https://">`;
	}

	function bgPanel(B) {
		return `<h4>${tr('Background image')}</h4>
				<label>${tr('Opacity')}</label><input type="range" data-f="opacity" min="10" max="100" step="5" value="${Math.round((B.opacity == null ? 1 : B.opacity) * 100)}">
				<div class="pmx-row"><button class="pmx-pill" data-p="del">${tr('Delete')}</button></div>`;
	}

	function nodePanel(n, c, o) {
		return `<h4>${n.auto ? tr('Device (detected by LLDP)') : tr('Device (added manually)')}</h4>
				<label>${tr('Name')}</label><input type="text" data-f="label" value="${esc(o.label || '')}" placeholder="${esc(n.auto ? n.src.label : '')}">
				${c ? `<label>${tr('Note (IP etc.)')}</label><input type="text" data-f="sub" value="${esc(c.sub || '')}">` :
					`<div class="pmx-ro">${esc(n.sub || '')}</div>`}
				<label>${tr('Icon')}</label><select data-f="${c ? 'type' : 'icon'}">${Object.keys(TYPES).map((k) =>
					`<option value="${k}"${n.type === k ? ' selected' : ''}>${esc(tr(TYPES[k].label))}</option>`).join('')}</select>
				<label>${tr('Color')}</label>${swatches(NODE_COLORS, o.color, 'color')}
				${c ? `<label>${tr('Bind to Zabbix host (problem display, click opens front panel)')}</label><select data-f="hostid"><option value="">${tr('None')}</option>${
					hostOptions(c.hostid)}</select>` : ''}
				${linkFields(o)}
				<div class="pmx-row"><button class="pmx-pill" data-p="del">${c ? tr('Delete') : tr('Hide')}</button>
				${!c && (o.label || o.color || o.icon) ? ('<button class="pmx-pill" data-p="reset">' + tr('Reset') + '</button>') : ''}</div>`;
	}

	function linkPanel(l, c, o) {
		const W = st.W;
		// binding: host, then one of its ports (loaded on demand)
		const bindHost = c ? (ed.bindHost && ed.bindHost.link === c.id ? ed.bindHost.hostid : (c.bind ? String(c.bind.hostid) : '')) : '';
		return `<h4>${l.auto ? tr('Line (detected by LLDP)') : tr('Line (added manually)')}</h4>
				${l.auto ? `<div class="pmx-ro">${esc(W.nodes[l.a].label)} <b>${esc(l.pa)}</b><br>⇔ ${esc(W.nodes[l.b].label)} <b>${esc(l.pb)}</b></div>` : ''}
				<label>${tr('Label')}</label><input type="text" data-f="label" value="${esc(o.label || '')}" placeholder="${esc(tr('e.g. fiber / LAG'))}">
				${c ? `<label>${tr('Port names (both ends)')}</label><div style="display:flex;gap:var(--pmx-space-s)"><input type="text" data-f="pa" value="${esc(c.pa || '')}" placeholder="${esc(tr('Start'))}">
					<input type="text" data-f="pb" value="${esc(c.pb || '')}" placeholder="${esc(tr('End'))}"></div>
					<label>${tr('Bind to a port (shows status and traffic)')}</label><select data-f="bindhost"><option value="">${tr('None')}</option>${hostOptions(bindHost)}</select>
					<select data-f="bind" hidden></select>` : ''}
				<label>${esc(tr('Color (striped = automatic by utilization)'))}</label>${swatches(LINK_COLORS, o.color, 'color')}
				<label>${tr('Line style')}</label>${seg([['solid', tr('Solid')], ['dashed', tr('Dashed')], ['dotted', tr('Dotted')]], o.style || 'solid', 'style')}
				<label>${tr('Width')}</label>${seg([[0, tr('Auto')], [2, tr('Thin')], [4, tr('Medium')], [7, tr('Thick')]], o.width || 0, 'width')}
				${shapeField(l)}
				<div class="pmx-row"><button class="pmx-pill" data-p="straight">${tr('Straighten')}</button>
				<button class="pmx-pill" data-p="del">${c ? tr('Delete') : tr('Hide')}</button></div>`;
	}

	// shape of a line: curved or with right angles (its own; the map's setting "Right-angle lines" until chosen)
	function shapeField(l) {
		return `<label>${tr('Line shape')}</label>${seg([['curve', tr('Curved')], ['elbow', tr('Right angle')]],
				core.isElbow(l) ? 'elbow' : 'curve', 'shape')}`;
	}

	function areaPanel(a) {
		return `<h4>${tr('Area')}</h4><label>${tr('Title')}</label><input type="text" data-f="title" value="${esc(a.title || '')}">
				<label>${tr('Color')}</label>${swatches(AREA_COLORS, a.color, 'color')}
				${linkFields(a)}
				<div class="pmx-ro" style="margin-top:var(--pmx-space-s)">${tr('Devices and notes dragged into the area move with it (dashed frame). Resize with the handle at the bottom right.')}</div>
				<div class="pmx-row"><button class="pmx-pill" data-p="adopt">${tr('Add everything inside')}</button>
				<button class="pmx-pill" data-p="release">${tr('Release all')}</button>
				<button class="pmx-pill" data-p="del">${tr('Delete')}</button></div>`;
	}

	function notePanel(n) {
		return `<h4>${tr('Note')}</h4><label>${tr('Text')}</label><textarea data-f="text">${esc(n.text || '')}</textarea>
				<label>${tr('Color')}</label>${swatches(NOTE_COLORS, n.color, 'color')}
				<div class="pmx-row"><button class="pmx-pill" data-p="del">${tr('Delete')}</button></div>`;
	}

	// line of the L3 view: its ends, straighten (names, icons and colors of the devices: in the physical view)
	function l3LinkPanel(l) {
		const W = st.W;
		return `<h4>${esc(l.src.cidr || '')}</h4>
				<div class="pmx-ro">${esc(W.nodes[l.a].label)} <b>${esc(l.pa)}</b><br>⇔ ${esc(W.nodes[l.b].label)} <b>${esc(l.pb)}</b></div>
				${shapeField(l)}
				<div class="pmx-row"><button class="pmx-pill" data-p="straight">${tr('Straighten')}</button></div>`;
	}

	// panel markup of the selection, null when the selected item is gone
	function panelHtml(s) {
		const W = st.W;
		if (s.kind === 'nodes') return null;  // several devices: no panel
		if (isL3()) {
			const l = s.kind === 'link' && W.links.find((x) => x.id === s.id);
			return l ? l3LinkPanel(l) : null;
		}
		if (s.kind === 'node') {
			const n = W.nodes[s.id];
			return n ? nodePanel(n, customNode(s.id), valuesOf(s)) : null;
		}
		if (s.kind === 'link') {
			const l = W.links.find((x) => x.id === s.id);
			return l ? linkPanel(l, customLink(s.id), valuesOf(s)) : null;
		}
		const t = valuesOf(s);
		if (!t) return null;
		if (s.kind === 'bg') return bgPanel(t);
		return s.kind === 'area' ? areaPanel(t) : notePanel(t);
	}

	// ports of a host for the "bind to a port" select; the answer for a host chosen before another one is dropped
	async function fillPorts(sel, hostid, current) {
		sel.hidden = false;
		sel.disabled = true;
		sel.dataset.host = hostid;
		sel.innerHTML = `<option value="">${esc(tr('Loading...'))}</option>`;
		const stale = () => !sel.isConnected || sel.dataset.host !== String(hostid);
		let ports = ed.portsCache[hostid];
		if (!ports) {
			try {
				ports = ed.portsCache[hostid] = (await st.ctx.api('ports', {hostid})).ports;
			}
			catch (e) {
				if (!stale()) sel.innerHTML = `<option value="">${esc(e.message)}</option>`;
				return;
			}
		}
		if (stale()) return;
		sel.innerHTML = '<option value="">-</option>' + ports.filter((p) => p.show).map((p) =>
			`<option value="${esc(p.ifindex)}"${String(p.ifindex) === String(current) ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
		sel.disabled = false;
	}

	function renderPanel() {
		let p = st.root && st.root.querySelector('.pmx-panel');
		if (p) p.remove();
		const s = st.sel;
		if (!ed.edit || !s || !st.W) return;
		const html = panelHtml(s);
		if (html == null) return;
		p = document.createElement('div');
		p.className = 'pmx-panel';
		p.innerHTML = html;
		// a layout keeps no more of a text: what is typed beyond it would be lost with the next load
		p.querySelectorAll('input[type=text][data-f], textarea[data-f]').forEach((inp) => {
			inp.maxLength = inp.dataset.f === 'text' ? core.LONG_TEXT_MAX : inp.dataset.f === 'url' ? core.URL_MAX : core.TEXT_MAX;
		});
		st.stage.appendChild(p);
		p.addEventListener('pointerdown', (e) => e.stopPropagation());
		p.addEventListener('keydown', (e) => e.stopPropagation());

		const isOverride = s.kind === 'node' && !customNode(s.id);  // LLDP device: an empty field means "automatic"
		p.querySelectorAll('input[data-f], textarea[data-f]').forEach((inp) => inp.addEventListener('input', () => {
			setPanelText(s, inp.dataset.f, inp.value, isOverride);
			if (inp.dataset.f === 'url') inp.classList.toggle('pmx-bad', inp.value.trim() !== '' && !core.cleanUrl(inp.value));
		}));
		const portSel = p.querySelector('select[data-f=bind]');
		const hostSel = p.querySelector('select[data-f=bindhost]');
		if (portSel && hostSel.value) {
			const c = customLink(s.id);
			fillPorts(portSel, hostSel.value, c && c.bind && String(c.bind.hostid) === hostSel.value ? c.bind.ifindex : '');
		}
		p.querySelectorAll('select[data-f]').forEach((sel) => sel.addEventListener('change', () =>
			onPanelSelect(s, sel.dataset.f, sel.value, portSel, hostSel)));
		p.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => {
			mutate(() => { targetOf(s).color = b.dataset.color; });
			renderPanel();
		}));
		p.querySelectorAll('[data-seg]').forEach((b) => b.addEventListener('click', () => {
			mutate(() => { const v = b.dataset.seg; targetOf(s)[b.dataset.f] = b.dataset.f === 'width' ? +v : v; });
			renderPanel();
		}));
		p.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => onPanelAction(s, b.dataset.p)));
	}

	// text field f of the panel of the selected item s; isOverride: an empty field means "automatic"
	function setPanelText(s, f, value, isOverride) {
		mutate(() => {
			const t = targetOf(s);
			if (f === 'opacity') { t.opacity = Math.max(0.1, Math.min(1, +value / 100)); return; }
			// a link: only a valid one is kept (http(s) or relative)
			if (f === 'url') value = core.cleanUrl(value) || '';
			t[f] = value;
			if (!value && (isOverride || f === 'url')) delete t[f];
		}, s.id + f);
	}

	// select f of the panel changed to value v
	function onPanelSelect(s, f, v, portSel, hostSel) {
		if (f === 'bindhost') {  // host chosen: offer its ports; "None" removes the binding
			ed.bindHost = {link: s.id, hostid: v};
			if (v) fillPorts(portSel, v, '');
			else { mutate(() => { targetOf(s).bind = null; }); renderPanel(); }
			return;
		}
		mutate(() => setPanelChoice(targetOf(s), f, v, hostSel));
		if (f === 'bind') core.ensureBound();
		renderPanel();
	}

	// value v of select f on the item t (bind: port of the host chosen in hostSel the line is bound to)
	function setPanelChoice(t, f, v, hostSel) {
		if (f === 'bind') t.bind = v && hostSel.value ? {hostid: hostSel.value, ifindex: v} : null;
		else if (f === 'hostid') bindDeviceHost(t, v);
		else if (f === 'goto') { if (v) t.goto = v; else delete t.goto; }
		else t[f] = v;
	}

	// the name addItem() gives a device of any type ("Switch 2")
	const isDefaultName = (label) => Object.values(TYPES).some((t) => {
		const name = tr(t.label) + ' ';
		return label.startsWith(name) && /^\d+$/.test(label.slice(name.length));
	});

	// device added by hand bound to Zabbix host hostid: named after the host unless it was renamed
	function bindDeviceHost(t, hostid) {
		t.hostid = hostid || null;
		const h = (st.data.hosts || []).find((x) => String(x.hostid) === hostid);
		if (h && (!t.label || isDefaultName(t.label))) { t.label = h.name; t.sub = h.ip || t.sub; }
	}

	// button a of the panel
	function onPanelAction(s, a) {
		if (a === 'del') removeSelected();
		else if (a === 'straight') {
			mutate(() => { const t = targetOf(s); t.bend = 0; t.shape = 'curve'; });
			renderPanel();
		}
		else if (a === 'adopt' || a === 'release') mutate(() => setAreaMembers(targetOf(s), a === 'adopt'));
		else if (a === 'reset') {
			mutate(() => { const t = targetOf(s); delete t.label; delete t.color; delete t.icon; });
			renderPanel();
		}
	}

	// area t: take in what is inside it (adopt) / let everything go
	function setAreaMembers(t, adopt) {
		if (!adopt) { t.members = []; return; }
		const c = areaContents(Object.assign({}, t, {members: null}));  // everything inside
		t.members = [...new Set((t.members || []).concat(c.nodes, c.notes).map((n) => (typeof n === 'string' ? n : n.id)))];
	}

	return {select, renderPanel};
}};
