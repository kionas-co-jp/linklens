// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: the named layouts (window.LinkLensMapEditLayouts)
 * The layouts saved on the server (shared): the list, the one shown last per scope, opening one (also from a
 * device that links to it: drill-down and back), saving and deleting.
 * The server sends of a layout what the user may see on the map of the hosts shown (LayoutAccess::redact()): no
 * entries about devices not in Zabbix that the map does not show, or about hosts the user cannot read. The page
 * saves the layout for the same hosts and tells the ids of the entries it was sent (ed.stored), so that the
 * entries it was not sent stay as they are stored.
 * LinkLensMapEditLayouts.create(editor, dialogs, panel): made for each editor by linklens_map_edit.js (editor: what the parts use
 * of the editor, see there; dialogs, panel: the parts made before it).
 */
window.LinkLensMapEditLayouts = {create: function (editor, dialogs, panel) {
	'use strict';

	const {clearHistory, clone, core, ed, layoutJson, normalizeLayout, remember, remembered, snapshotPositions, st,
		tr, unsaved} = editor;
	const {ask, toast} = dialogs;
	const {renderPanel} = panel;

	// layout list entries carry owner / can_edit from the server (owner or Super admin may overwrite / delete)
	const layoutMeta = (name) => ed.layouts.find((l) => l.name === name) || null;
	const ownsLayout = (name) => { const m = layoutMeta(name); return !m || m.can_edit !== false; };

	// the layout shown may be left for another one: no unsaved changes, or the user discards them
	const mayLeave = () => !unsaved() || confirm(tr('There are unsaved changes. Discard them and switch?'));

	// the entries of a layout that the server leaves out for a user who may not see them: those by id, the devices
	// and lines added by hand (the members of the areas besides)
	const REDACTED_MAPS = ['nodes', 'links', 'l3_nodes', 'l3_links'], REDACTED_LISTS = ['custom_nodes', 'custom_links'];

	// The ids of these entries in a layout as the server sent it (also of entries the page does not take), or as
	// the page saved it: what the user has seen of the stored layout ("seen" of a save, LayoutAccess::seen()).
	function seenIds(L) {
		const objects = (v) => (Array.isArray(v) ? v : []).filter((o) => o && typeof o === 'object');
		const seen = {areas: {}};
		REDACTED_MAPS.forEach((k) => { seen[k] = Object.keys(L[k] || {}); });
		REDACTED_LISTS.forEach((k) => { seen[k] = objects(L[k]).map((o) => o.id); });
		objects(L.areas).forEach((a) => { seen.areas[a.id] = Array.isArray(a.members) ? a.members.slice() : []; });
		return seen;
	}

	// After a save: the entries sent, but those the server did not save (skipped: the user cannot see what they are
	// about now, or a stored entry the page was not sent has that id) unless the page had been sent them (before).
	function seenAfterSave(sent, skipped, before) {
		const seen = seenIds(sent);
		REDACTED_MAPS.concat(REDACTED_LISTS).forEach((k) => {
			const not = new Set(skipped[k] || []), had = new Set(before ? before[k] : []);
			seen[k] = seen[k].filter((id) => !not.has(id) || had.has(id));
		});
		return seen;
	}

	// More entries than a layout holds (the limits of linklens_map_layout.js, as LayoutSanitizer): it is not saved,
	// the entries above the limit would be lost. Devices at automatic places count: a save keeps the place of each.
	function tooLarge(L) {
		return REDACTED_MAPS.some((k) => Object.keys(L[k]).length > core.MAP_ENTRIES_MAX)
			|| REDACTED_LISTS.concat('areas', 'notes').some((k) => L[k].length > core.LIST_ENTRIES_MAX)
			|| L.areas.some((a) => (a.members || []).length > core.AREA_MEMBERS_MAX);
	}

	// The hosts of the page (ctx.scope; key: ctx.scopeKey): those a layout is loaded for, and saved for.
	const pageHosts = () => ({scope: st.ctx.scope || {}, key: st.ctx.scopeKey});

	// Show a layout: name '' = automatic layout (not saved). stored: what the page knows of the stored version of a
	// saved layout, {scope, key: the hosts it was loaded for (pageHosts()), seen: seenIds()}. keepView: the map
	// shows the same devices as before (the view is not fitted again).
	function showLayout(name, L, meta, stored, keepView) {
		ed.pick++;  // a load still running for a layout picked before is not shown
		ed.current = name;
		ed.currentMeta = meta;
		ed.stored = stored || null;
		ed.portsCache = {};  // the ports of a host are asked for again (binding a line): they change over time
		st.layout = L;
		ed.savedJson = layoutJson(L);
		st.knownIds = name ? new Set(Object.keys(L.nodes)) : null;
		clearHistory(); st.sel = null;
		remember(name);
		core.computeAutoPos(); core.draw(); renderPanel(); core.updateBars();
		if (!keepView) core.fit();
	}

	// again: the page shows other host groups / hosts than the layouts were loaded for before
	async function initLayouts(again) {
		const scopeKey = ed.scopeKey, pick = ed.pick;
		try {
			ed.layouts = await ed.api.list();
		}
		catch (err) {
			ed.layouts = [];
			toast((tr('Cannot get the layout list:') + ' ') + err.message, true);
		}
		// meanwhile the scope changed once more, or the user picked a layout: that one stays
		if (!again || (ed.scopeKey === scopeKey && ed.pick === pick)) await showRemembered(again);
		core.updateBars();
	}

	// The layout shown last in the scope of the page. again (see initLayouts()): the layout of the scope before is
	// on the map; it stays when it is the one of this scope too, or when it has unsaved changes that the user
	// keeps, and a scope with no layout shown last gets the automatic one, as on a first visit.
	async function showRemembered(again) {
		const last = remembered();
		const name = last && ed.layouts.some((l) => l.name === last) ? last : '';
		if (again && name === ed.current) {
			// loaded again for the hosts shown now: the server sends what the user may see on their map. With
			// unsaved changes it stays as it is (and is saved for the hosts it was loaded for).
			if (name && !unsaved()) await loadLayout(name);
			return;
		}
		// (a first visit: the user can have started on the automatic layout while the list was loaded)
		if ((!again && !name) || !mayLeave()) return;
		ed.trail = [];
		if (name) await loadLayout(name);
		else showLayout('', core.newLayout(), null);
	}

	async function onPick(e) {
		const name = e.target.value;
		if (!mayLeave()) { core.updateBars(); return; }
		ed.trail = [];
		if (name) await loadLayout(name);
		else showLayout('', core.newLayout(), null);
	}

	// keepView: see showLayout(). The changes made on the map while the layout is loaded are the user's to discard;
	// the layout shown, loaded again, does not replace them. Resolves true when the changes were kept instead.
	async function loadLayout(name, keepView) {
		const pick = ++ed.pick, hosts = pageHosts(), before = layoutJson(st.layout);
		let L;
		try {
			L = await ed.api.load(name, hosts.scope);
			if (!L) throw new Error(tr('Not found'));
		}
		catch (err) {
			L = null;
			if (ed.pick === pick) toast((tr('Failed to load:') + ' ') + err.message, true);
		}
		if (!L || ed.pick !== pick) return false;  // not loaded, or another layout was picked meanwhile
		if (layoutJson(st.layout) !== before && ((unsaved() && name === ed.current) || !mayLeave())) {
			core.updateBars();
			return true;
		}
		showLayout(name, normalizeLayout(L), {updated: L.updated, updated_by: L.updated_by},
			Object.assign({}, hosts, {seen: seenIds(L)}), keepView);
		core.ensureBound();
		core.ensureMac();
		return false;
	}

	// a device / area linked to a saved layout was clicked: open it (the layout shown is remembered for "back")
	async function openLayout(name) {
		if (!ed.layouts.some((l) => l.name === name)) { toast(tr('Layout not found.') + ' (' + name + ')', true); return; }
		if (name === ed.current) return;
		if (!mayLeave()) return;
		const from = ed.current;
		await loadLayout(name);
		if (ed.current === name) ed.trail.push(from);  // shown (not when the load failed): "back" leads to the one before
		core.updateBars();
	}

	async function goBack() {
		if (!ed.trail.length) return;
		if (!mayLeave()) return;
		const name = ed.trail.pop();
		if (!name) showLayout('', core.newLayout(), null);
		else if (await loadLayout(name)) ed.trail.push(name);  // the layout shown was kept: "back" as before
		core.updateBars();
	}

	// suggest: always ask the name, with this one proposed (a layout imported from JSON: the name it was exported
	// with). Resolves true when saved, false when the user cancelled, null on an error (shown). One save at a time:
	// one asked for while another runs (its name dialog, its request) is not done (false).
	async function save(asNew, suggest) {
		if (ed.saving) return false;
		ed.saving = true;
		try {
			return await saveLayout(asNew, suggest);
		}
		finally {
			ed.saving = false;
		}
	}

	async function saveLayout(asNew, suggest) {
		let name = ed.current;
		let confirmed = false;  // the user said to save over the layout of that name
		if (name && !ownsLayout(name)) asNew = true;     // somebody else's layout: save a copy
		if (asNew || !name || suggest != null) {
			name = await ask(asNew ? tr('Save with a new name') : tr('Layout name'), suggest != null ? suggest
				: asNew && name ? tr('{name} copy', {name}) : (st.ctx.scopeLabel || tr('Network diagram')));
			if (!name) return false;
			if (!ownsLayout(name)) {
				toast(tr('"{name}" belongs to {user}. Choose another name.', {name, user: layoutMeta(name).owner || '?'}), true);
				return null;
			}
			// an import over the layout shown is confirmed too: the name was proposed, not chosen
			if (ed.layouts.some((l) => l.name === name) && (name !== ed.current || suggest != null)) {
				if (!confirm(tr('"{name}" already exists. Overwrite?', {name}))) return false;
				confirmed = name !== ed.current;
			}
		}
		snapshotPositions();
		if (tooLarge(st.layout)) { toast(tr('Layout is too large.'), true); return null; }
		// The layout shown is saved over the version it was loaded in: for the hosts it was loaded for (the page may
		// show others by now), with the ids of the entries the page was sent of it. Under another name, and an
		// import (a whole layout of its own): for the hosts of the page, without ids.
		const over = name === ed.current;
		const stored = (over && suggest == null && ed.stored) || Object.assign(pageHosts(), {seen: null});
		// what is sent: changes made while the request runs are not saved by it
		const payload = Object.assign(clone(st.layout), {scope: stored.scope});
		const sentJson = layoutJson(st.layout);
		const base = over && ed.currentMeta ? ed.currentMeta.updated : 0;
		const pick = ed.pick;	// another layout shown before the answer: it stays as it is
		try {
			let r;
			try {
				r = await ed.api.save(name, payload, base, confirmed, stored.seen);
			}
			catch (err) {
				if (err.code !== 'conflict') throw err;
				if (!confirm(tr('Another user ({user}) has updated this layout. Overwrite?', {user: err.updated_by || '?'}))) return false;
				r = await ed.api.save(name, payload, base, true, stored.seen);
			}
			ed.layouts = await ed.api.list();
			if (ed.pick !== pick) { core.updateBars(); toast(tr('Saved "{name}"', {name})); return true; }
			ed.current = name;
			ed.currentMeta = {updated: r.updated, updated_by: r.updated_by};
			ed.stored = {scope: stored.scope, key: stored.key, seen: seenAfterSave(payload, r.skipped || {}, stored.seen)};
			ed.savedJson = sentJson;
			st.knownIds = new Set(Object.keys(payload.nodes));
			remember(name);
			core.draw(); core.updateBars();
			toast(tr('Saved "{name}"', {name}));
			await showStored(name, r, sentJson);
			return true;
		}
		catch (err) {
			toast((tr('Failed to save:') + ' ') + err.message, true);
			return null;
		}
	}

	// After a save (r: its answer): the server did not save entries as the page sent them (r.skipped: a neighbor
	// that is listed again, which the page showed as a new device, keeps its stored entry; one the user cannot see
	// any more), or the page shows other hosts than those the layout was loaded for. It is loaded again and shown as
	// it is stored, unless it was changed meanwhile (then after the next save).
	async function showStored(name, r, sentJson) {
		const skipped = r.skipped || {};
		const stale = Object.keys(skipped).some((k) => skipped[k].length > 0) || ed.stored.key !== st.ctx.scopeKey;
		if (stale && layoutJson(st.layout) === sentJson) await loadLayout(name, true);
	}

	// the map stays as it is, as an unsaved automatic layout
	async function removeLayout() {
		if (!ed.current || !ownsLayout(ed.current) || !confirm(tr('Delete layout "{name}"?', {name: ed.current}))) return;
		const pick = ed.pick;	// another layout shown before the answer: it stays as it is
		try {
			await ed.api.remove(ed.current);
			ed.layouts = await ed.api.list();
			if (ed.pick !== pick) { core.updateBars(); toast(tr('Deleted')); return; }
			ed.current = ''; ed.currentMeta = null;
			ed.stored = null;
			ed.savedJson = '';
			st.knownIds = null;
			remember('');
			core.draw(); core.updateBars();
			toast(tr('Deleted'));
		}
		catch (err) {
			toast((tr('Failed to delete:') + ' ') + err.message, true);
		}
	}

	return {layoutMeta, ownsLayout, initLayouts, onPick, openLayout, goBack, save, removeLayout};
}};
