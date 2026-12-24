// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - paging and tables of the module page (window.LinkLensTable)
 * The page sizes and the pager of the lists, the table header that stays below the top of the window, the
 * horizontal scroll bar of a wide table kept at the bottom of the window, and the scroll kept when a tab is drawn
 * again.
 * LinkLensTable.create(page): made once by linklens.js (page: what the parts use of the page, see the end of that
 * file).
 */
window.LinkLensTable = {create: function (page) {
	'use strict';

	const {el, esc} = window.LinkLensUtil;
	const {reloadView, S, tr} = page;

	// ------------------------------------------------------------------ paging
	function storedSize(key, sizes, def) {
		const v = parseInt(localStorage.getItem(key), 10);
		return sizes.includes(v) ? v : def;
	}

	// st = {page, size}. Keeps st.page inside the valid range for `total` items.
	function clampPage(total, st) {
		const pages = Math.max(1, Math.ceil(total / st.size));
		st.page = Math.max(0, Math.min(st.page, pages - 1));
		return pages;
	}

	const pageSlice = (items, st) => items.slice(st.page * st.size, (st.page + 1) * st.size);

	// "‹ 26–50 / 120 ›" + page size select. Returns null when everything fits on the smallest page.
	function pager(total, st, sizes, storeKey, onChange) {
		if (total <= sizes[0]) return null;
		const pages = clampPage(total, st);
		const from = st.page * st.size + 1;
		const to = Math.min(total, (st.page + 1) * st.size);
		const nav = el('div', {class: 'pm-pager'});
		const go = (page) => { st.page = page; onChange(); };
		const prev = el('button', {type: 'button', class: 'pm-btn', title: tr('Previous page'),
			'aria-label': tr('Previous page'), onclick: () => go(st.page - 1)}, '&lsaquo;');
		const next = el('button', {type: 'button', class: 'pm-btn', title: tr('Next page'),
			'aria-label': tr('Next page'), onclick: () => go(st.page + 1)}, '&rsaquo;');
		prev.disabled = st.page <= 0;
		next.disabled = st.page >= pages - 1;
		nav.appendChild(prev);
		nav.appendChild(el('span', {class: 'pm-pager-range'}, `${from}&ndash;${to} / ${total}`));
		nav.appendChild(next);
		const size = el('select', {class: 'pm-refresh pm-page-size', onchange: (e) => {
			const first = st.page * st.size;   // keep the first visible item on screen
			st.size = +e.target.value;
			st.page = Math.floor(first / st.size);
			localStorage.setItem(storeKey, st.size);
			onChange();
		}});
		sizes.forEach((n) => {
			const o = el('option', {value: n}, esc(tr('{n} per page', {n})));
			if (n === st.size) o.selected = true;
			size.appendChild(o);
		});
		nav.appendChild(size);
		return nav;
	}

	// a table between two pagers (the same pager above and below it), added to body; the upper pager is at the right
	// end of the controls ctl (as on the front panel). pagers(total, st, sizes, storeKey, draw, local) redraws the
	// pagers; a page change loads that page (local: a list paged in the browser, nothing to load), draws it and
	// scrolls back to the upper pager.
	function pagedArea(body, ctl) {
		const top = el('span', {class: 'pm-pager-slot'});
		const wrap = el('div', {class: 'pm-table-wrap'});
		const bottom = el('div', {class: 'pm-pager-row pm-pager-bottom'});
		ctl.appendChild(top);
		[wrap, bottom].forEach((e) => body.appendChild(e));
		stickyHead(wrap);
		hScroll(wrap);

		function pagers(total, st, sizes, storeKey, draw, local) {
			const drawPage = () => {
				draw();
				if (top.getBoundingClientRect().top < 0) top.scrollIntoView({block: 'start'});
			};
			const onPage = local === true ? drawPage : () => reloadView(drawPage);
			top.innerHTML = '';
			bottom.innerHTML = '';
			const nav = pager(total, st, sizes, storeKey, onPage);
			if (!nav) return;
			top.appendChild(nav);
			bottom.appendChild(pager(total, st, sizes, storeKey, onPage));
		}
		return {wrap, pagers};
	}

	// the box that scrolls the page around node (Zabbix: div.wrapper, below the page title), null: the window
	function pageScroller(node) {
		for (let e = node.parentElement; e && e !== document.body; e = e.parentElement) {
			if (/^(auto|scroll)$/.test(getComputedStyle(e).overflowY)) return e;
		}
		return null;
	}

	// ------------------------------------------------------------------ wide tables: sticky header, scroll bar in the window
	// the header of the table in wrap follows the scrolling of the page: while the table's own header is above the
	// scrolled area, a copy of it is fixed at the top of that area, scrolled sideways with the table, and a click on one of
	// its cells clicks the cell of the table (sorting). CSS sticky cannot do it: wrap scrolls sideways (wide tables),
	// which makes it the box the header would stick in, and the page scrolls instead (Zabbix: div.wrapper). Ends when
	// wrap leaves the page (another tab, or the view drawn again) and is seen at the next scroll, resize or redraw, or
	// when another one starts (a refresh draws the tables again without scrolling: their listeners are dropped then).
	const stickyHeads = new Set();	// the end() of each header that follows the scrolling
	function stickyHead(wrap) {
		for (const end of [...stickyHeads]) end();	// each ends only when its table left the page
		// of a table with its own frame: the paddings of its first and last column (linklens.css)
		const box = el('div', {class: 'pm-sticky-head' + (wrap.classList.contains('pm-table-wrap') ? ' pm-framed' : '')});
		wrap.after(box);
		let src = null, srcWidth = 0, frame = 0, scroller;
		// top of the scrolled area in the window
		function viewTop() {
			if (scroller === undefined) scroller = pageScroller(wrap);
			return scroller ? Math.max(0, scroller.getBoundingClientRect().top + scroller.clientTop) : 0;
		}
		box.addEventListener('click', (e) => {
			const th = e.target.closest('th');
			const cells = src ? src.querySelectorAll('th') : [];
			const i = th ? [...box.querySelectorAll('th')].indexOf(th) : -1;
			if (cells[i]) cells[i].click();
		});

		function build(head) {
			const table = head.parentNode, copy = table.cloneNode(false), h = head.cloneNode(true);
			const widths = [...head.querySelectorAll('th')].map((th) => th.getBoundingClientRect().width);
			h.querySelectorAll('th').forEach((th, i) => {
				th.style.width = th.style.minWidth = th.style.maxWidth = widths[i] + 'px';
				th.removeAttribute('tabindex');  // the keyboard uses the header of the table itself
			});
			copy.appendChild(h);
			copy.style.width = table.getBoundingClientRect().width + 'px';
			box.replaceChildren(copy);
			src = head;
			srcWidth = table.offsetWidth;
		}

		function end() {
			if (wrap.isConnected) return;
			document.removeEventListener('scroll', schedule, true);
			window.removeEventListener('resize', rebuild);
			redrawn.disconnect();
			if (frame) cancelAnimationFrame(frame);
			box.remove();
			stickyHeads.delete(end);
		}

		function update() {
			frame = 0;
			if (!wrap.isConnected) { end(); return; }
			const table = wrap.querySelector(':scope > table'), head = table && table.tHead;
			const r = wrap.getBoundingClientRect(), hr = head ? head.getBoundingClientRect() : null, top = viewTop();
			if (!head || hr.top >= top || r.bottom <= top + hr.height) {
				box.style.display = 'none';
				return;
			}
			if (head !== src || table.offsetWidth !== srcWidth) build(head);
			box.style.display = 'block';
			// pushed up by the end of the table
			box.style.top = Math.min(top, r.bottom - hr.height) + 'px';
			box.style.left = (r.left + wrap.clientLeft) + 'px';
			box.style.width = wrap.clientWidth + 'px';
			box.firstChild.style.transform = `translateX(${-wrap.scrollLeft}px)`;
		}

		const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
		const rebuild = () => { src = null; schedule(); };
		document.addEventListener('scroll', schedule, true);	// the page and the table (sideways)
		window.addEventListener('resize', rebuild);
		const redrawn = new MutationObserver(rebuild);	// another page, sorted: a new table
		redrawn.observe(wrap, {childList: true});
		stickyHeads.add(end);
	}

	// A box that scrolls sideways (a wide table, a long front panel) has its scroll bar at its end, which can be far
	// below the window (a list of 250 ports): while the box crosses the bottom of the scrolled area and its own bar is
	// below it, a bar fixed at that bottom scrolls the box (both ways). One bar for the page: only one box can cross the
	// bottom. hScroll(box) adds a box; boxes that left the page are dropped.
	const hScroll = (() => {
		const boxes = new Set();
		let bar = null, cur = null, frame = 0;
		function make() {
			bar = el('div', {class: 'pm-hscroll', 'aria-hidden': 'true', onscroll: () => {
				if (cur && cur.scrollLeft !== bar.scrollLeft) cur.scrollLeft = bar.scrollLeft;
			}});
			bar.appendChild(el('div', {class: 'pm-hscroll-in'}));
			document.body.appendChild(bar);
			document.addEventListener('scroll', (e) => {
				if (e.target === cur && bar.scrollLeft !== cur.scrollLeft) bar.scrollLeft = cur.scrollLeft;
				schedule();
			}, true);
			window.addEventListener('resize', schedule);
			document.addEventListener('toggle', schedule, true);	// a connection list opened or closed
			// a box drawn, another page or tab: the page changed under the bar
			new MutationObserver(schedule).observe(S.root, {childList: true, subtree: true});
		}
		function update() {
			frame = 0;
			let found = null, bottom = 0;
			for (const box of boxes) {
				if (!box.isConnected) { boxes.delete(box); continue; }
				if (box.scrollWidth <= box.clientWidth + 1 || !box.offsetParent) continue;
				const sc = pageScroller(box);
				const vb = sc ? Math.min(window.innerHeight, sc.getBoundingClientRect().top + sc.clientTop + sc.clientHeight)
					: window.innerHeight;
				const r = box.getBoundingClientRect();
				// some rows above the bottom, and the box's own bar below it
				if (r.top + 60 < vb && r.bottom > vb) { found = box; bottom = vb; break; }
			}
			cur = found;
			if (!found) { bar.style.display = 'none'; return; }
			const r = found.getBoundingClientRect();
			bar.style.display = 'block';
			bar.style.left = (r.left + found.clientLeft) + 'px';
			bar.style.width = found.clientWidth + 'px';
			bar.style.top = '';
			bar.style.bottom = (window.innerHeight - bottom) + 'px';
			bar.firstChild.style.width = found.scrollWidth + 'px';
			if (bar.scrollLeft !== found.scrollLeft) bar.scrollLeft = found.scrollLeft;
		}
		function schedule() { if (!frame) frame = requestAnimationFrame(update); }
		return (box) => {
			if (!bar) make();
			boxes.add(box);
			schedule();
		};
	})();

	// ------------------------------------------------------------------ a tab drawn again: its scroll kept
	// what scrolls sideways inside a tab: the wide tables and front panels
	const SIDEWAYS = '.pm-table-wrap, .pm-conn-wrap, .pm-panel-wrap';

	// Rebuild without moving the page: Zabbix scrolls the page in div.wrapper, not the window. While the tab is
	// rebuilt its content is empty for a moment, and a layout then (e.g. reading clientWidth) clamps the scroll of
	// that element to the top. The height is kept during the rebuild and the scroll of every ancestor restored; with
	// sideways (the tab and view are the ones shown before) the tables and panels scrolled sideways too.
	function keepScroll(body, sideways, rebuild) {
		const saved = [];
		for (let e = body.parentElement; e; e = e.parentElement) {
			if (e.scrollTop || e.scrollLeft) saved.push([e, e.scrollTop, e.scrollLeft]);
		}
		const lefts = sideways ? [...body.querySelectorAll(SIDEWAYS)].map((e) => e.scrollLeft) : [];
		body.style.minHeight = body.offsetHeight + 'px';
		try {
			rebuild();
		}
		finally {
			body.style.minHeight = '';
			saved.forEach(([e, top, left]) => { e.scrollTop = top; e.scrollLeft = left; });
			const now = body.querySelectorAll(SIDEWAYS);
			if (now.length === lefts.length) now.forEach((e, i) => { if (lefts[i]) e.scrollLeft = lefts[i]; });
		}
	}

	return {storedSize, clampPage, pageSlice, pager, pagedArea, stickyHead, hScroll, keepScroll};
}};
