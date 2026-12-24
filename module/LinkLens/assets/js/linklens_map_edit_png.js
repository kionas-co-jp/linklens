// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - map editor: PNG export (window.LinkLensMapEditPng)
 * The map as an image: the SVG of the map with the style rules and theme colors written into it, drawn on a canvas.
 * LinkLensMapEditPng.create(editor, dialogs): made for each editor by linklens_map_edit.js (editor: what the parts
 * use of the editor, see there; dialogs: LinkLensMapEditDialogs).
 */
window.LinkLensMapEditPng = {create: function (editor, dialogs) {
	'use strict';

	const {core, ed, st, tr} = editor;
	const {download, fileName, toast} = dialogs;

	const PNG_MAX_SIDE = 16384, PNG_MAX_AREA = 100e6;

	// the map as drawn in view mode (no selection, no handles), at twice the size, in the current theme's colors
	function exportPng() {
		mapImage().then((im) => download(`linklens_${fileName(ed.current || 'map')}.png`, im.blob),
			() => toast(tr('Failed to create the image'), true));
	}

	/**
	 * The view shown as a PNG image: {blob, width, height} (width / height: the size of the map, half the pixels of
	 * the image or less). theme: the values of the theme's tokens ({'--pmx-bg': ..., ...}) to draw it with instead
	 * of those of the page's theme (and without the rules of the high contrast themes).
	 */
	function mapImage(theme) {
		const {svgText, box} = standaloneSvg(theme);
		// twice the size, but within the canvas limits of the browsers (side 16,384 px, area about 100 M px);
		// a larger canvas is not created and the image would silently be missing
		const scale = Math.min(2, PNG_MAX_SIDE / box.w, PNG_MAX_SIDE / box.h, Math.sqrt(PNG_MAX_AREA / (box.w * box.h)));
		return new Promise((resolve, reject) => {
			const img = new Image();
			const failed = () => reject(new Error(tr('Failed to create the image')));
			img.onload = () => {
				const cv = document.createElement('canvas');
				cv.width = Math.floor(box.w * scale);
				cv.height = Math.floor(box.h * scale);
				const g = cv.getContext('2d');
				if (!g) { failed(); return; }
				g.scale(scale, scale);
				g.drawImage(img, 0, 0);
				cv.toBlob((blob) => (blob ? resolve({blob, width: box.w, height: box.h}) : failed()), 'image/png');
			};
			img.onerror = failed;
			img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
		});
	}

	/**
	 * The view shown as an SVG document that needs nothing of the page: {svgText, box: {x, y, w, h} of the map}.
	 * Drawn as in view mode (no selection, no handles, no device search), the whole map, with the styles of the
	 * map and the values of the theme's tokens in it (theme: see mapImage()).
	 */
	function standaloneSvg(theme) {
		const {CSS, TOKENS, NS} = core;
		const prevSel = st.sel, prevEdit = ed.edit;
		const tv = theme || core.themeValues();
		st.sel = null;
		ed.edit = false;
		st.themeOverride = theme || null;
		let b, c;
		try {
			core.draw();
			b = core.bbox(st.W) || {x: 0, y: 0, w: 800, h: 400};
			c = st.svg.cloneNode(true);
		}
		finally {
			st.sel = prevSel;
			ed.edit = prevEdit;
			st.themeOverride = null;
			core.draw();
		}
		c.querySelectorAll('.pmx-l-ui, .pmx-alert').forEach((x) => x.remove());
		c.querySelectorAll('.pmx-found').forEach((x) => x.classList.remove('pmx-found'));  // device search
		c.querySelector('.pmx-world').removeAttribute('transform');
		const bg = c.querySelector('.pmx-bgrect');
		bg.removeAttribute('transform');
		c.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`);
		c.setAttribute('width', b.w);
		c.setAttribute('height', b.h);
		c.setAttribute('class', 'pmx-svg' + (st.layout.settings.sketch ? ' pmx-sketch' : ''));
		const bgc = document.createElementNS(NS, 'rect');
		Object.entries({x: b.x, y: b.y, width: b.w, height: b.h, fill: tv['--pmx-bg']}).forEach(([k, v]) => bgc.setAttribute(k, v));
		c.insertBefore(bgc, bg);
		const style = document.createElementNS(NS, 'style');
		// the image is rendered standalone: carry the theme's token values into it
		const hc = !theme && /^hc-/.test(document.documentElement.getAttribute('theme') || '');
		style.textContent = 'svg{' + TOKENS.map((t) => t + ':' + tv[t]).join(';') + '}' +
			CSS.slice(CSS.indexOf('/* ---- SVG ---- */')).replace(/animation:[^;}]+;?/g, '')
				.replace(/^html\[theme\^="hc-"\] (.*)$/gm, hc ? '$1' : '');
		c.insertBefore(style, c.firstChild);
		return {svgText: core.xmlSafe(new XMLSerializer().serializeToString(c)), box: b};
	}

	return {exportPng, mapImage};
}};
