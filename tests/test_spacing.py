# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Browser test of the spacing of the page (demo page): one scale for every tab, the map and its editor.

  12 px  between the items of a bar; each side of a separator line; from the frame of a bar, card or table to what
         is in it; the sides of a button
   8 px  inside an item (a label and its control, buttons that belong together); between the blocks of the page;
         above and below what is in a bar
   4 px  a check box and its text
  24 px  the height of every button, select box and input

  32 px  the height of the line above a list (how many it has), with or without a button; a button at its right
         end is where the right edge of what is in a card is

The scale is in the style sheets as --ll-space-* / --ll-ctl-h (linklens.css) and --pmx-space-* / --pmx-ctl-h
(linklens_map_style.js). No distance between the items of a bar is made with a negative margin: in a narrow window,
where a bar takes several lines, nothing of it is outside it.
The Pro edition: test_edition_pro.py runs spacing() of this file with the Pro views.

  python3 tests/build_demo.py && python3 tests/test_spacing.py
"""
import asyncio
import os
import re
from playwright.async_api import async_playwright
from test_edition import H, open_page

# the style sheets of the page (linklens_pro.css: not in the free edition), of the map and of its editor
ASSETS = os.path.join(H, '../module/LinkLens/assets')
SOURCES = ['css/linklens.css', 'css/linklens_pro.css', 'js/linklens_map_style.js', 'js/linklens_map_edit_style.js']
SCALE = {'space-xs': '4px', 'space-s': '8px', 'space-m': '12px', 'space-l': '16px', 'ctl-h': '24px'}

# the items of these are 12 px apart (a separator line is one of them); more before an item at the right end
BARS = ['.pm-toolbar', '.pm-scope', '.pm-filter', '.pm-list-ctl', '.pm-info-bar', '.pm-face-bar', '.pm-legend',
        '.pm-card-head', '.pm-search-head', '.pmx-bar', '.pm-menu-cols-head']
# what is in these is 8 px apart; two check boxes with their texts, and each side of a separator line, 12 px
GROUPS = ['.pm-field', '.pm-filter-field', '.pm-pager', '.pm-panel-edit', '.pm-search-bar', '.pmx-grp', '.pmx-find',
          '.pm-ack-form', '.pm-menu-foot', '.pm-pe-foot', '.pm-pe-choices', '.pmx-row', '.pmx-pop-row']
# the blocks in these are 8 px below one another
STACKS = ['.pm-app:not(.pm-pe)', '.pm-body', '.pm-report-view', '.pm-cards', '.pmx']
# a frame, and what is 12 px from its left edge (the frame line included: 13 px from the outer edge); "+pad": the
# text of the item (a tab without a frame, a table cell), not its edge
FRAMES = [['.pm-scope', ':scope > *, .pm-filter-field', ''], ['.pm-summary', ':scope > *', ''], ['.pm-info-bar', ':scope > *', ''],
          ['.pm-card', '.pm-card-head > *', ''], ['.pmx-bar2', ':scope > *', ''], ['.pm-views-bar', '.pm-views button', '+pad'],
          ['.pm-table-wrap', ':scope > table th', '+pad'], ['.pm-find-sec', ':scope > *', '']]
# buttons, select boxes and inputs: 24 px high (in a table row: lower, as the row); 12 px at the sides of a text button
CONTROLS = ('.pm-btn, .pm-seg, select.pm-refresh, .pm-search, .pm-input, .pm-gen-name, .pmx-vseg, '
            '.pmx-pill, .pmx-sel-layout, .pmx-sel-label, .pmx-search, .pmx-panel input[type=text], .pmx-panel select, '
            '.pmx-seg button, .pmx-sw button')
TEXT_BUTTONS = '.pm-btn:not(.pm-btn-icon):not(.pm-pager .pm-btn), .pm-seg button, .pmx-pill:not(.icon):not(.pmx-split .pmx-pill:last-child)'

MEASURE = r"""
([BARS, GROUPS, STACKS, FRAMES, CONTROLS, TEXT_BUTTONS]) => {
    const out = [], near = (a, b) => Math.abs(a - b) < 0.6, px = (v) => parseFloat(v) || 0;
    const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.position !== 'absolute' && s.position !== 'fixed'; };
    const name = (e) => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim()
        ? '.' + e.className.trim().split(/\s+/).join('.') : '') + ' "' + (e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 18) + '"';
    const isSep = (e) => e.matches('.pm-ctl-sep, .pmx-sep');
    const isCheck = (e) => e.matches('label') && !!e.querySelector(':scope > input[type=checkbox]');
    const rows = (sels, want) => {
        for (const sel of sels) for (const box of document.querySelectorAll(sel)) {
            if (!vis(box)) continue;
            let prev = null, pushed = false;
            for (const k of box.children) {
                // an item at the right end: itself, or after an empty one, pushed there by its margin
                if (k.computedStyleMap().get('margin-left').toString() === 'auto') pushed = true;
                if (!vis(k)) continue;
                const r = k.getBoundingClientRect(), p = prev && prev.getBoundingClientRect();
                const sameLine = p && r.left >= p.right - 1 && Math.min(p.bottom, r.bottom) - Math.max(p.top, r.top) > 2;
                if (sameLine) {
                    const gap = r.left - p.right;
                    const atEnd = pushed || px(getComputedStyle(prev).flexGrow) > 0 || getComputedStyle(box).justifyContent === 'space-between';
                    pushed = false;
                    const need = isSep(k) || isSep(prev) || (isCheck(k) && isCheck(prev)) ? 12 : want;
                    if (!(near(gap, need) || (atEnd && gap >= need - 0.6)))
                        out.push(`${sel}: ${Math.round(gap * 10) / 10}px (not ${need}) between ${name(prev)} and ${name(k)}`);
                }
                prev = k;
            }
        }
    };
    rows(BARS, 12);
    rows(GROUPS, 8);
    // nothing that is not shown takes room in a bar (it would make the distance to the next item larger)
    for (const sel of BARS.concat(GROUPS)) for (const e of document.querySelectorAll(sel + ' *')) {
        const r = e.getBoundingClientRect(), s = getComputedStyle(e);
        if (s.visibility === 'hidden' && r.width > 0 && s.position !== 'absolute' && s.position !== 'fixed' && vis(e.parentNode))
            out.push(`${sel}: ${name(e)} is not shown and takes ${Math.round(r.width * 10) / 10}px`);
    }
    // on every line of a bar: nothing is outside the bar (left of where its first line starts, or beyond its end)
    for (const sel of BARS) for (const box of document.querySelectorAll(sel)) {
        if (!vis(box)) continue;
        const b = box.getBoundingClientRect(), s = getComputedStyle(box);
        const left = b.left + px(s.borderLeftWidth) + px(s.paddingLeft), right = b.right - px(s.borderRightWidth) - px(s.paddingRight);
        for (const k of [...box.querySelectorAll(':scope > *, :scope > .pmx-grp > *')].filter(vis)) {
            const r = k.getBoundingClientRect();
            if (r.left < left - 0.6 || (r.right > right + 0.6 && r.width <= right - left))
                out.push(`${sel}: ${name(k)} is outside the bar (${Math.round((r.left - left) * 10) / 10}px from its left, ${Math.round((right - r.right) * 10) / 10}px from its right)`);
        }
    }
    for (const e of document.querySelectorAll('label')) {
        const box = e.querySelector(':scope > input[type=checkbox]');
        if (!box || !vis(e) || e.closest('table') || !e.closest('.pm-app, .pmx') || !e.lastElementChild) continue;
        const range = document.createRange();
        range.selectNodeContents(e); range.setStartAfter(box);
        const t = [...range.getClientRects()].find((r) => r.width > 1);
        if (t && !near(t.left - box.getBoundingClientRect().right, 4))
            out.push(`check box: ${Math.round((t.left - box.getBoundingClientRect().right) * 10) / 10}px (not 4) to its text in ${name(e)}`);
    }
    for (const sel of STACKS) for (const box of document.querySelectorAll(sel)) {
        if (!vis(box)) continue;
        let prev = null;
        for (const k of [...box.children].filter(vis)) {
            const r = k.getBoundingClientRect(), p = prev && prev.getBoundingClientRect();
            if (p && r.top >= p.bottom - 1 && !near(r.top - p.bottom, 8))
                out.push(`${sel}: ${Math.round((r.top - p.bottom) * 10) / 10}px (not 8) between the blocks ${name(prev)} and ${name(k)}`);
            prev = k;
        }
    }
    for (const [sel, item, how] of FRAMES) for (const box of document.querySelectorAll(sel)) {
        const first = vis(box) && [...box.querySelectorAll(item)].find(vis);
        if (!first) continue;
        const left = first.getBoundingClientRect().left + (how ? px(getComputedStyle(first).paddingLeft) : 0) - box.getBoundingClientRect().left;
        if (!near(left, 13)) out.push(`${sel}: ${name(first)} is ${Math.round(left * 10) / 10}px (not 13) from the left edge`);
    }
    for (const bar of document.querySelectorAll('.pm-info-bar')) {
        if (!vis(bar)) continue;
        const r = bar.getBoundingClientRect(), last = [...bar.children].filter(vis).pop();
        if (!near(r.height, 32)) out.push(`.pm-info-bar: ${name(bar)} is ${Math.round(r.height * 10) / 10}px high (not 32)`);
        if (last && last.matches('.pm-btn') && !near(r.right - last.getBoundingClientRect().right, 13))
            out.push(`.pm-info-bar: ${name(last)} is ${Math.round((r.right - last.getBoundingClientRect().right) * 10) / 10}px (not 13) from the right edge`);
    }
    for (const e of document.querySelectorAll(CONTROLS)) {
        if (!vis(e) || e.closest('table, .pm-seg') && !e.matches('.pm-seg') || e.closest('.pmx-vseg') && !e.matches('.pmx-vseg')) continue;
        const h = e.getBoundingClientRect().height;
        if (!near(h, 24)) out.push(`${name(e)} is ${Math.round(h * 10) / 10}px high (not 24)`);
    }
    for (const e of document.querySelectorAll(TEXT_BUTTONS)) {
        if (!vis(e) || e.closest('table')) continue;
        const s = getComputedStyle(e);
        if (!near(px(s.paddingLeft), 12) || !near(px(s.paddingRight), 12))
            out.push(`${name(e)} has ${s.paddingLeft} / ${s.paddingRight} at its sides (not 12px)`);
    }
    return [...new Set(out)];
}
"""
ARGS = [BARS, GROUPS, STACKS, FRAMES, CONTROLS, TEXT_BUTTONS]


def scale_in_sources():
    """The scale is defined once for the page (--ll-*) and once for the map (--pmx-*), with the same values, and
    every gap of the style sheets is taken from it."""
    texts = {f: open(os.path.join(ASSETS, f), encoding='utf-8').read() for f in SOURCES if os.path.exists(os.path.join(ASSETS, f))}
    assert 'css/linklens.css' in texts and 'js/linklens_map_style.js' in texts, sorted(texts)
    for prefix, f in (('--ll-', 'css/linklens.css'), ('--pmx-', 'js/linklens_map_style.js')):
        for name, value in SCALE.items():
            found = re.findall(r'%s%s:\s*([^;}]+)' % (prefix, name), ''.join(texts.values()))
            assert found == [value], (prefix + name, found)
    for f, text in texts.items():
        for gap in re.findall(r'(?<![-\w])gap:\s*([^;}"]+)', text):
            assert re.fullmatch(r'(?:(?:0|var\(--(?:ll|pmx)-space-(?:xs|s|m|l)\))\s*){1,2}', gap.strip() + ' '), (f, gap)


async def measured(pg, where):
    await pg.wait_for_timeout(300)
    return ['%s: %s' % (where, line) for line in await pg.evaluate(MEASURE, ARGS)]


async def spacing(b, query=''):
    """Every tab, the CSV menu of the port list, the views of the tab Changes & inventory, the map, its display
    settings and its editor with a device selected, the lookup of the search box and the editor of a front panel
    layout keep the scale; the devices not in Zabbix also as a user who may add hosts sees them."""
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US' + query, tab='face')
    found = []
    tabs = await pg.evaluate("[...document.querySelectorAll('.pm-tabs button[data-tab]')].map((t) => t.dataset.tab)")
    assert tabs[:3] == ['face', 'list', 'topology'], tabs
    for tab in tabs:
        await pg.click('.pm-tabs button[data-tab=%s]' % tab)
        if tab == 'topology':
            await pg.wait_for_selector('.pmx-node')
            found += await measured(pg, 'map')
            await pg.evaluate("LinkLensMap._test.setEdit(true)")
            await pg.locator('.pmx-node').first.click()
            found += await measured(pg, 'map editor')
            await pg.evaluate("LinkLensMap._test.setEdit(false)")
            await pg.click('.pmx-dd > .pmx-pill')
            found += await measured(pg, 'map display settings')
            await pg.keyboard.press('Escape')
            continue
        found += await measured(pg, tab)
        if tab == 'list' and await pg.locator('.pm-menu-box > .pm-btn').count():
            await pg.click('.pm-menu-box > .pm-btn')
            found += await measured(pg, 'CSV menu of the port list')
            await pg.click('.pm-menu-box > .pm-btn')
        for i in range(1, await pg.locator('.pm-views button').count()):
            await pg.locator('.pm-views button').nth(i).click()
            found += await measured(pg, '%s view %d' % (tab, i + 1))
    # narrow windows: the bars of the port list and of the map editor take several lines
    for width in (1000, 860, 760, 660, 560, 460):
        await pg.set_viewport_size({'width': width, 'height': 900})
        await pg.click('.pm-tabs button[data-tab=list]')
        found += await measured(pg, 'port list, window %d px wide' % width)
        await pg.click('.pm-tabs button[data-tab=topology]')
        await pg.wait_for_selector('.pmx-node')
        await pg.evaluate("LinkLensMap._test.setEdit(true)")
        found += await measured(pg, 'map editor, window %d px wide' % width)
        await pg.evaluate("LinkLensMap._test.setEdit(false)")
    await pg.set_viewport_size({'width': 1440, 'height': 940})
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.fill('.pm-query', 'core-sw01')
    await pg.press('.pm-query', 'Enter')
    found += await measured(pg, 'lookup of the search box')
    await pg.fill('.pm-query', '')
    await pg.click('.pm-tabs button[data-tab=face]')
    if await pg.locator('.pm-panel-edit .pm-btn').count():
        await pg.locator('.pm-panel-edit .pm-btn').first.click()
        await pg.wait_for_selector('.pm-pe')
        found += await measured(pg, 'front panel editor')
    # the line with "Add to Zabbix": the page of a user who may add hosts (read again: the editor is closed)
    await pg.reload()
    await pg.wait_for_timeout(500)
    await pg.evaluate("(q) => LinkLens.init(document.getElementById('app'), {demoData: DEMO, i18n: I18N, lang: 'en_US',"
                      " edition: new URLSearchParams(q).get('edition') || 'pro', can_edit_hosts: true})", query)
    await pg.wait_for_timeout(400)
    await pg.click('.pm-tabs button[data-tab=report]')
    await pg.click('.pm-views button[data-view=discover]')
    await pg.wait_for_selector('.pm-find-discover tbody tr')
    assert await pg.locator('.pm-find-discover .pm-info-bar button').count() == 1
    found += await measured(pg, 'devices not in Zabbix, with "Add to Zabbix"')
    assert not found, '%d places off the scale:\n  %s' % (len(found), '\n  '.join(sorted(set(found))))
    assert not errs, errs
    await ctx.close()


async def main():
    scale_in_sources()
    async with async_playwright() as p:
        b = await p.chromium.launch(**({'executable_path': os.environ['LINKLENS_CHROMIUM']} if os.environ.get('LINKLENS_CHROMIUM') else {}))
        await spacing(b, '&edition=free')
        print('SPACING TESTS PASSED')
        await b.close()


if __name__ == '__main__':
    asyncio.run(main())
