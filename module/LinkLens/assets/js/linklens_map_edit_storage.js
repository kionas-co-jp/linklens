// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: where the layouts are kept (window.LinkLensMapEditStorage)
 * serverApi(): the actions linklens.layout.get / .save / .delete of the module; localApi(): the browser's storage
 * (the demo page has no server). Both have the same functions:
 *   list()                                 the layouts: [{name, updated, updated_by(, owner, can_edit)}]
 *   load(name, scope)                      a layout, as the user may see it on the map of the hosts scope
 *   save(name, layout, base, force, seen)  base: "updated" of the version loaded (0: a new layout), force: save over
 *                                          another version (else an error with the code "conflict"), seen:
 *                                          the ids of the entries the page was sent of that version (null: of none).
 *                                          Answers {name, updated, updated_by} and, from the server, skipped (the ids
 *                                          of the entries sent that were not saved as sent: {key: [id, ...]})
 *   remove(name)
 * The browser's storage holds everything of a layout for everybody: scope and seen are not used there.
 * LinkLensMapEditStorage.create(editor): made for each editor by linklens_map_edit.js (editor: what the parts use
 * of the editor, see there).
 */
window.LinkLensMapEditStorage = {create: function (editor) {
	'use strict';

	const {clone, tr} = editor;

	function serverApi(ctx) {
		const H = ctx.helpers;
		async function json(r) {
			const t = await r.text();
			let j;
			try { j = JSON.parse(t); } catch (e) { throw new Error(tr('Cannot parse server response (HTTP {status})', {status: r.status})); }
			if (j.error) throw Object.assign(new Error((j.error.messages || [j.error.title || 'error']).join(' / ')), j.error);
			return j;
		}
		// posted when the URL would be too long for the web server (hundreds of hosts), as request() of linklens.js
		const URL_MAX = 4000;
		async function get(params) {
			const action = 'linklens.layout.get', url = H.zbxUrl(action, params), opts = {credentials: 'same-origin'};
			return json(await (url.length <= URL_MAX ? fetch(url, opts) : fetch(H.zbxUrl(action),
				Object.assign(opts, {method: 'POST', body: new URLSearchParams(url.slice(url.indexOf('?') + 1))}))));
		}
		async function post(action, fields) {
			const fd = new FormData();
			for (const k in fields) fd.append(k, fields[k]);
			const tokens = ctx.cfg.csrf_tokens || {};
			if (ctx.cfg.csrf_field && tokens[action]) fd.append(ctx.cfg.csrf_field, tokens[action]);
			return json(await fetch(H.zbxUrl(action), {method: 'POST', body: fd, credentials: 'same-origin'}));
		}
		return {
			list: async () => (await get()).layouts || [],
			// the hosts of the map: the server leaves out entries about neighbors not in Zabbix the user cannot see there
			load: async (name, scope) =>
				(await get({name, groupids: scope.groupids || [], hostids: scope.hostids || []})).layout,
			save: (name, layout, base, force, seen) => post('linklens.layout.save', Object.assign(
				{name, layout: JSON.stringify(layout), base_updated: base || 0, force: force ? 1 : 0},
				seen ? {seen: JSON.stringify(seen)} : {})),
			remove: (name) => post('linklens.layout.delete', {name})
		};
	}

	// demo page: layouts in localStorage
	function localApi() {
		const KEY = 'linklens.layouts.demo';
		// layouts by name, in an object without the properties every object has: a layout can be named "constructor"
		// or "__proto__"
		const all = () => Object.assign(Object.create(null), JSON.parse(localStorage.getItem(KEY) || '{}'));
		const put = (o) => localStorage.setItem(KEY, JSON.stringify(o));
		return {
			list: async () => Object.values(all()).map((l) => ({name: l.name, updated: l.updated, updated_by: l.updated_by}))
				.sort((a, b) => a.name.localeCompare(b.name, 'ja')),
			load: async (name) => all()[name] || null,
			save: async (name, layout, base, force) => {
				const o = all();
				if (o[name] && !force && o[name].updated !== base) {
					throw Object.assign(new Error('conflict'), {code: 'conflict', updated_by: o[name].updated_by});
				}
				const updated = Math.floor(Date.now() / 1000);
				o[name] = Object.assign(clone(layout), {name, updated, updated_by: 'demo'});
				put(o);
				return {name, updated, updated_by: 'demo'};
			},
			remove: async (name) => { const o = all(); delete o[name]; put(o); return {}; }
		};
	}

	return {serverApi, localApi};
}};
