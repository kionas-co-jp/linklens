// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
/*
 * LinkLens for Zabbix - i18n runtime (shared by linklens.js, linklens_map.js and linklens_map_edit.js)
 *
 *   LinkLensI18n.load(catalogs)      catalogs = {ja: {lang, name, messages: {msgid: text}}, ...}: the module page and
 *                                    the dashboard widget get the catalog of the user's language, the demo page all
 *   LinkLensI18n.alias(map)          map = {msgid: [text, ...]}: translations of msgids in the other languages
 *                                    (allTranslations(): CSV headers are read in any language)
 *   LinkLensI18n.init(zabbixLang)    pick language: Zabbix user language ("System default" = server default, resolved
 *                                    by the module) > <html lang> > browser > en
 *   LinkLensI18n.tr(msgid, params)   translate, "{name}" placeholders are replaced by params.name; when params.n is 1
 *                                    (HTML tags around it ignored), the catalog's form for 1 ("one") if it has one
 *
 * msgids are English (like Zabbix gettext); a missing translation falls back to English.
 */
window.LinkLensI18n = (function () {
	'use strict';

	const OLD_OVERRIDE_KEY = 'linklens.lang';  // per-browser language override of earlier versions
	const catalogs = {en: {lang: 'en', name: 'English', messages: {}}};
	const aliases = new Map();  // msgid -> translations in languages whose catalog is not loaded (alias())
	let current = 'en';

	function load(list) {
		Object.keys(list || {}).forEach((k) => {
			const c = list[k];
			if (c && c.messages) catalogs[c.lang || k] = c;
		});
	}

	function alias(map) {
		Object.keys(map || {}).forEach((msgid) => {
			if (Array.isArray(map[msgid])) aliases.set(msgid, (aliases.get(msgid) || []).concat(map[msgid].map(String)));
		});
	}

	/** Map any locale string (ja_JP, zh-CN, ko-KR, en_US, "default") to an available catalog code. */
	function normalize(code) {
		if (!code || code === 'default') return null;
		const c = String(code).replace(/-/g, '_');
		if (catalogs[c]) return c;
		const lower = c.toLowerCase();
		const keys = Object.keys(catalogs);
		// exact region match, ignoring case (zh_cn -> zh_CN)
		let hit = keys.find((k) => k.toLowerCase() === lower);
		if (hit) return hit;
		let base = lower.split('_')[0];
		// Chinese: Traditional (Taiwan, Hong Kong, Macao) -> zh_TW, everything else -> zh_CN
		if (base === 'zh') { const z = /_(tw|hk|mo|hant)/.test(lower) ? 'zh_TW' : 'zh_CN'; return catalogs[z] ? z : null; }
		base = {no: 'nb', nn: 'nb', iw: 'he'}[base] || base;   // aliases (browser language codes)
		hit = keys.find((k) => k.toLowerCase().split('_')[0] === base);
		return hit || null;
	}

	function detect(zabbixLang) {
		const cands = [zabbixLang, document.documentElement.getAttribute('lang')].concat(navigator.languages || [navigator.language]);
		for (const c of cands) {
			const n = normalize(c);
			if (n) return n;
		}
		return 'en';
	}

	function init(zabbixLang) {
		// The UI always follows the Zabbix language. Earlier versions had a language selector that stored an
		// override in the browser: drop it, or those users would stay stuck in the old choice.
		try { localStorage.removeItem(OLD_OVERRIDE_KEY); } catch (e) { /* storage unavailable */ }
		current = detect(zabbixLang);
		return current;
	}

	/** {n} is 1: "1", 1 or "<b>1</b>" (the summary bar puts the count in bold) */
	function isOne(params) {
		return params != null && params.n != null && String(params.n).replace(/<[^>]*>/g, '').trim() === '1';
	}

	function tr(msgid, params) {
		const c = catalogs[current];
		const one = isOne(params) && c && c.one ? c.one[msgid] : null;
		let s = one != null ? one : (c && c.messages[msgid] != null) ? c.messages[msgid] : msgid;
		if (params) s = s.replace(/\{([a-z_]+)\}/g, (m, k) => (params[k] != null ? String(params[k]) : m));
		return s;
	}

	/**
	 * Every translation of msgid: in the catalogs loaded and of alias() (used to read CSVs exported in any language).
	 */
	function allTranslations(msgid) {
		const out = new Set([msgid]);
		Object.values(catalogs).forEach((c) => { if (c.messages[msgid]) out.add(c.messages[msgid]); });
		(aliases.get(msgid) || []).forEach((t) => out.add(t));
		return [...out];
	}

	return {
		load, alias, init, tr, normalize, detect, allTranslations,
		get lang() { return current; },
		set lang(v) { current = normalize(v) || 'en'; },
		/** BCP 47 tag for Intl / toLocale*String */
		get bcp47() { return current.replace('_', '-'); }
	};
})();
