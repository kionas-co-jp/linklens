// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: messages, questions, menus and downloads (window.LinkLensMapEditDialogs)
 * toast() (a message that goes away), ask() (the dialog that asks for the name of a layout), the menus of the bar
 * buttons and the download of a file made in the browser.
 * LinkLensMapEditDialogs.create(editor): made for each editor by linklens_map_edit.js (editor: what the parts use
 * of the editor, see there).
 */
window.LinkLensMapEditDialogs = {create: function (editor) {
	'use strict';

	const {core, ed, esc, st, tr} = editor;

	// ------------------------------------------------------------ dialogs
	function toast(msg, err) {
		const t = document.createElement('div');
		t.className = 'pmx-toast' + (err ? ' err' : '');
		t.textContent = msg;
		document.body.appendChild(t);
		setTimeout(() => t.remove(), err ? 4500 : 2200);
	}

	function ask(title, value) {
		return new Promise((resolve) => {
			const bg = document.createElement('div');
			bg.className = 'pmx-modal-bg';
			bg.innerHTML = `<div class="pmx-modal"><h4>${esc(title)}</h4><input type="text" value="${esc(value || '')}" maxlength="${core.NAME_MAX}">
					<div class="pmx-row" style="justify-content:flex-end"><button class="pmx-pill" data-r="0">${tr('Cancel')}</button>
					<button class="pmx-pill primary" data-r="1">OK</button></div></div>`;
			// (takes the focus when the dialog is clicked beside its input and buttons: the keys below still reach it)
			bg.tabIndex = -1;
			document.body.appendChild(bg);
			const inp = bg.querySelector('input');
			// (maxlength does not cut a name proposed)
			inp.value = [...inp.value].slice(0, core.NAME_MAX).join('').trim();
			inp.focus();
			inp.select();
			const done = (ok) => { const v = inp.value.trim(); bg.remove(); resolve(ok && v ? v : null); };
			bg.addEventListener('click', (e) => {
				if (e.target === bg) done(false);
				const r = e.target.getAttribute && e.target.getAttribute('data-r');
				if (r != null) done(r === '1');
			});
			// Esc cancels wherever the focus is in the dialog; Enter is OK, but on a button the button itself (while a
			// character is being composed both belong to the input method)
			bg.addEventListener('keydown', (e) => {
				if (e.key === 'Escape' && !e.isComposing) done(false);
				else if (e.key === 'Enter' && !e.isComposing && !e.target.closest('button')) done(true);
				e.stopPropagation();
			});
		});
	}

	function closeMenu() {
		// the click that would close it (openMenu()) is not waited for any more: it would close the next menu
		clearTimeout(ed.menuTimer);
		document.removeEventListener('click', closeMenu);
		if (ed.menu) { ed.menu.remove(); ed.menu = null; }
		if (ed.menuBtn) { ed.menuBtn.setAttribute('aria-expanded', 'false'); ed.menuBtn = null; }
		ed.menuAnchor = null;
	}

	// the menu of a button: a click on the button while it is open closes it
	function openMenu(anchor, items) {
		const again = ed.menu && ed.menuAnchor === anchor;
		closeMenu();
		if (again) return;
		const m = document.createElement('div');
		m.className = 'pmx-menu';
		// pro: a Pro feature in the free edition, shown grayed out with the "Pro" badge, not selectable; off: not
		// available now (grayed out, not selectable); icon: markup of an icon (I) before the label; sep: a line
		// between groups (no entry)
		const proTip = esc(tr('This feature is available in LinkLens Pro.'));
		m.innerHTML = items.length ? items.map((it, i) => {
			if (it.sep) return '<hr class="pmx-menu-sep">';
			const label = (it.icon || '') + esc(it.label);
			return (it.pro
				? `<div data-i="${i}" class="pmx-off" aria-disabled="true" title="${proTip}">${label} <span class="pm-pro-badge">Pro</span>`
				: it.off ? `<div data-i="${i}" class="pmx-off" aria-disabled="true">${label}`
					: `<div data-i="${i}">${label}`) + '</div>';
		}).join('')
			: ('<div style="color:var(--pmx-sub);cursor:default">' + tr('Nothing here') + '</div>');
		const r = anchor.getBoundingClientRect(), rr = st.root.getBoundingClientRect();
		m.style.left = (r.left - rr.left) + 'px';
		m.style.top = (r.bottom - rr.top + 6) + 'px';
		st.root.appendChild(m);
		// near the right end of the bar: inside the map, right-aligned with its button
		if (r.left - rr.left + m.offsetWidth > rr.width) m.style.left = Math.max(0, r.right - rr.left - m.offsetWidth) + 'px';
		ed.menu = m;
		ed.menuAnchor = anchor;
		if (anchor.hasAttribute('aria-expanded')) { anchor.setAttribute('aria-expanded', 'true'); ed.menuBtn = anchor; }
		m.addEventListener('click', (e) => {
			const d = e.target.closest('[data-i]');
			// a Pro / unavailable entry, a line or the padding: the menu stays open
			if (!d || d.classList.contains('pmx-off')) { e.stopPropagation(); return; }
			closeMenu();
			items[+d.dataset.i].run();
		});
		// closed by the next click anywhere (not by the one that opened it, still on its way to the document)
		ed.menuTimer = setTimeout(() => document.addEventListener('click', closeMenu, {once: true}), 0);
	}

	function download(name, blob) {
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = name;
		document.body.appendChild(a);
		a.click();
		setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
	}

	const fileName = (s) => s.replace(/[\\/:*?"<>|\s]+/g, '_');

	return {toast, ask, closeMenu, openMenu, download, fileName};
}};
