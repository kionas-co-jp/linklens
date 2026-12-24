# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Browser test of the editions (demo page): in the free edition the map and its editor work, while Zabbix map
generation, JSON export / import of layouts, the draw.io and Excel exports, the CSV export and comparison, the change
history, the unused ports and the location history of a device show Pro notices. The editor of the front panel
layouts is in both editions. The map viewer also works without the editor (linklens_map.js without
linklens_map_edit.js). The Pro edition: test_edition_pro.py (not in the free source tree)."""
import asyncio
import os
import re
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
PAGE = 'file://' + os.path.join(H, 'demo/index.html')
NOTICE_JA = 'この機能はLinkLens Proで利用できます。'
# a click as a person makes it: the button is down for a moment (ms). What the page does between the press and the
# release (the focus moves, something is drawn again) must not take the click
PRESS_MS = 90


async def open_page(b, query, tab=None, page=PAGE):
    ctx = await b.new_context(viewport={'width': 1440, 'height': 940})
    pg = await ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    await pg.goto(page + query)
    await pg.evaluate("localStorage.clear()" + (f"; localStorage.setItem('linklens.tab', '{tab}')" if tab else ''))
    await pg.reload()
    await pg.wait_for_timeout(500)
    return ctx, pg, errs


# the note at the end of the CSV menu of the port list (both editions): where the Excel workbook is
WORKBOOK_NOTE = 'マップタブの「書き出し」メニューの「Excelブックとして書き出す」で、構成図、機器一覧、機器ごとのポート管理表をExcelで保存できます。'


# the front panel layouts the demo page keeps (PANELS_KEY of tests/demo_server.js), and the ports of the front panel in
# an element: [ifindex, x, y] of each
PANELS = "JSON.parse(localStorage.getItem('linklens.panels.demo') || '{}')"
PORTS_AT = """(sel) => [...document.querySelectorAll(sel + ' .pm-port')].map((g) => {
    const r = g.querySelector('.pm-port-body'); return [+g.dataset.ifindex, +r.getAttribute('x'), +r.getAttribute('y')]; })"""


# the items of the "More" menu of the map: [text, with the Pro badge]
MORE_ITEMS = "[...document.querySelectorAll('.pmx-menu div[data-i]')].map(e=>[e.textContent.trim(), !!e.querySelector('.pm-pro-badge')])"


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**({'executable_path': os.environ['LINKLENS_CHROMIUM']} if os.environ.get('LINKLENS_CHROMIUM') else {}))
        await free_edition(b)
        await panel_editor(b, '&edition=free')
        await free_notice(b)
        await viewer_only(b)
        await discover_register(b)
        await page_state(b)
        await late_answers(b)
        await sort_by_keyboard(b)
        print('EDITION TESTS PASSED')
        await b.close()


async def free_edition(b):
    """Free edition: the map (viewer, editor) works; Zabbix map generation, JSON export / import, the CSV comparison,
    the change history and the unused ports are Pro."""
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP&edition=free')
    # the tabs: no badge (the tab Changes & inventory has views of both editions); the search in the toolbar
    tabs = "[...document.querySelectorAll('.pm-tabs button')].map(b => [b.dataset.tab, b.textContent])"
    assert await pg.evaluate(tabs) == [['face', '機器外観図'], ['list', 'ポート管理表'], ['topology', 'マップ'],
                                       ['report', '変更と棚卸し']], await pg.evaluate(tabs)
    # one search box, in the bar below the tabs, for every tab (none in the tabs, none in the map's bar); no host
    # filter on the demo page (the bar has the search box only), no button to open one
    assert await pg.locator('input[type=search]').count() == 1
    assert await pg.locator('.pm-toolbar + .pm-scope > .pm-search-bar .pm-query').count() == 1
    assert await pg.locator('.pm-scope form[name=linklens_filter], .pm-tool').count() == 0
    # "Generate Zabbix maps": not in the toolbar (in the "..." menu of the map)
    assert await pg.locator('.pm-toolbar > .pm-btn-primary').count() == 0
    # front panel works as usual
    assert await pg.locator('.pm-port').count() > 0
    # PoE power of the switches (template 7.0-19): the badge in the card header, a warning from 90 % used
    poe = await pg.evaluate("[...document.querySelectorAll('.pm-badge')].filter(b => b.textContent.startsWith('PoE'))"
                            ".map(b => [b.textContent, b.classList.contains('pm-badge-warn')])")
    assert sorted(poe) == [['PoE 52 / 370 W (14.1%)', False], ['PoE 703 / 740 W (95%)', True]], poe
    # two power sources: the share of their sum next to it, the state of one only when it is off or faulty
    two = await pg.evaluate("((H) => [H.poeText({used: 703, power: 1110, pct: 95}), H.poeSourceText("
                            "{group: 1, used: 0, power: 370, pct: 0, status: 'unknown'}), H.poeSourceText("
                            "{group: 2, used: 0, power: 370, pct: 0, status: 'faulty'})])(LinkLens.helpers)")
    assert two == ['PoE 703 / 1110 W (63.3%)', 'PSE 1: 0 / 370 W (0%)', 'PSE 2: 0 / 370 W (0%) faulty'], two
    # map tab: the map and the editor
    await pg.click('.pm-tabs button[data-tab=topology]')
    await pg.wait_for_timeout(400)
    assert await pg.locator('.pm-pro').count() == 0
    # the lines whose two ends differ (speed, duplex) in the summary
    assert await pg.locator('.pm-summary .pm-c-warn').inner_text() == '不一致のリンク 1 本'
    assert await pg.locator('.pmx-stage').count() == 1
    assert await pg.locator('.pmx-node').count() > 10
    for a in ('edit', 'save', 'savemenu', 'more'):
        assert await pg.locator(f'[data-a={a}]').count() == 1, a
    await pg.click('[data-a=edit]')
    await pg.wait_for_timeout(150)
    assert await pg.evaluate('LinkLensMap._test.ed.edit') is True, 'edit mode in free'
    # the "Export" menu (a button with its name, as "Display"): draw.io and Excel (with the image), after a line Zabbix
    # map generation, after another line JSON export and import are grayed out and marked Pro; a click does nothing (no
    # download, no dialog, menu stays open)
    more = pg.locator('[data-a=more]')
    assert (await more.inner_text()).strip() == '書き出し'
    assert await more.get_attribute('aria-expanded') == 'false'
    await more.click()
    await pg.wait_for_timeout(100)
    assert await more.get_attribute('aria-expanded') == 'true'
    items = await pg.evaluate(MORE_ITEMS)
    assert items == [['画像で保存', False], ['draw.io用に書き出す Pro', True], ['Excelブックとして書き出す Pro', True],
                     ['Zabbixマップ生成 Pro', True], ['レイアウトをJSONで書き出す Pro', True],
                     ['JSONからレイアウトを読み込む Pro', True]], items
    assert await pg.locator('.pmx-menu hr.pmx-menu-sep + div[data-i="4"]').count() == 1, 'a line before the generation'
    assert await pg.locator('.pmx-menu hr.pmx-menu-sep + div[data-i="6"]').count() == 1, 'a line before the JSON'
    assert await pg.locator('.pmx-menu hr.pmx-menu-sep').count() == 2
    assert await pg.locator('.pmx-menu div.pmx-off').count() == 5
    assert await pg.get_attribute('.pmx-menu div[data-i="4"]', 'title') == NOTICE_JA
    assert await pg.get_attribute('.pmx-menu div[data-i="1"]', 'title') == NOTICE_JA
    assert await pg.evaluate("getComputedStyle(document.querySelector('.pmx-menu div.pmx-off')).cursor") == 'not-allowed'
    downloads = []
    pg.on('download', lambda d: downloads.append(d))
    await pg.click('.pmx-menu div[data-i="1"]')
    await pg.wait_for_timeout(300)
    await pg.click('.pmx-menu div[data-i="2"]')
    await pg.wait_for_timeout(300)
    await pg.click('.pmx-menu div[data-i="4"]')
    await pg.wait_for_timeout(300)
    await pg.click('.pmx-menu div[data-i="6"]')
    await pg.wait_for_timeout(300)
    await pg.click('.pmx-menu div[data-i="7"]')
    await pg.wait_for_timeout(300)
    await pg.click('.pmx-menu hr >> nth=0')
    await pg.wait_for_timeout(100)
    assert not downloads, 'no JSON / draw.io / Excel download in free'
    assert await pg.locator('.pm-gen').count() == 0, 'no generate dialog in free'
    assert await pg.locator('.pmx-toast').count() == 0
    assert await pg.locator('.pmx-menu').count() == 1, 'menu stays open'
    await pg.click('.pmx-menu div[data-i="0"]')
    await pg.wait_for_timeout(300)   # "Save as image" still works
    assert await pg.locator('.pmx-menu').count() == 0
    assert await more.get_attribute('aria-expanded') == 'false'
    # refresh on the map tab keeps the map
    await pg.click('.pm-toolbar > button.pm-btn:not(.pm-tool)')
    await pg.wait_for_timeout(300)   # "Refresh"
    assert await pg.locator('.pmx-stage').count() == 1
    await free_pro_tabs(pg)
    await free_find(pg)
    await one_search_box(pg)
    await pg.click('.pm-tabs button[data-tab=topology]')
    await pg.wait_for_timeout(300)
    await free_port_list(pg)
    await face_group_labels(pg)
    await face_hub_ports(pg)
    await panel_hub_below(pg)
    await hidden_needs_name(pg)
    assert not errs, errs
    await ctx.close()


async def face_group_labels(pg):
    """Front panel: a group of ports is at least as wide as its label (a stack of three switches with two ports of
    "FortyGigE1/0" each, as an NEC QX): the labels neither overlap the next group's nor leave the panel; with the
    groups in two bands, the labels of the second band are clear of the port numbers above them; the text is clear
    of the frame (drawn on the panel's edge, 2 px wide)."""
    boxes = await pg.evaluate("""(() => {
        const h = JSON.parse(JSON.stringify(LinkLens._test.S.model.hosts.find((x) => x.ports.length)));
        const port = h.ports.find((p) => p.show);
        const names = [];
        for (const g of ['FortyGigE1/0/', 'FortyGigE2/0/', 'FortyGigE3/0/']) names.push(g + '33', g + '34');
        for (let i = 1; i <= 28; i++) names.push('GigabitEthernet1/0/' + i);
        for (const g of ['Ten-GigabitEthernet1/0/', 'Ten-GigabitEthernet2/0/']) for (let i = 29; i <= 32; i++) names.push(g + i);
        names.push('M-GigabitEthernet0/0/0');
        h.ports = names.map((name, i) => Object.assign({}, port, {name, ifindex: 1000 + i, nbrs: []}));
        const card = LinkLens.face.card(h, 900, {showTip() {}, hideTip() {}, onPort() {}});
        document.body.appendChild(card);
        const svg = card.querySelector('svg.pm-panel'), width = +svg.getAttribute('width'), height = +svg.getAttribute('height');
        const out = [...svg.querySelectorAll('.pm-grp-label')].map((t) => { const b = t.getBBox(); return [t.textContent, b.x, b.y, b.width, width]; });
        const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        const nums = [...svg.querySelectorAll('.pm-port-num')].map((t) => t.getBBox());
        const clash = [...svg.querySelectorAll('.pm-grp-label')].filter((t) => nums.some((n) => hit(t.getBBox(), n))).map((t) => t.textContent);
        const text = [...svg.querySelectorAll('text')].map((t) => t.getBBox());
        const edges = [Math.min(...text.map((b) => b.y)), height - Math.max(...text.map((b) => b.y + b.height))];
        card.remove();
        return [out, clash, edges]; })()""")
    boxes, clash, edges = boxes
    assert min(edges) >= 5, ('text on the frame (space above, below)', edges)
    assert not clash, ('group labels over port numbers', clash)
    assert len({round(b[2]) for b in boxes}) == 2, ('two bands', boxes)
    assert len(boxes) == 7, boxes
    for i, (text, x, y, w, width) in enumerate(boxes):
        assert x + w <= width, ('group label beyond the panel', text, x + w, width)
        nxt = boxes[i + 1] if i + 1 < len(boxes) else None
        if nxt and abs(nxt[2] - y) < 1:   # the next group in the same band
            assert x + w < nxt[1], ('group labels overlap', text, nxt[0], x + w, nxt[1])


async def face_hub_ports(pg):
    """Front panel (template 7.0-13): the built-in switching hubs of a Yamaha RTX3510 (LAN1 and LAN2, 4 ports each, one
    interface each) are drawn as their ports LAN1.1 .. LAN2.4 with the link state of each; LAN3 and LAN4 as they are.
    The neighbor of a hub on its one port that is up; a port of a hub selects the interface; the header and the summary
    count the ports drawn."""
    res = await pg.evaluate("""(() => {
        const h = JSON.parse(JSON.stringify(LinkLens._test.S.model.hosts.find((x) => x.ports.some((p) => p.show && p.nbrs.length))));
        const port = h.ports.find((p) => p.show && p.nbrs.length);
        const lan = (n, extra) => Object.assign({}, port, {name: 'LAN' + n, ifindex: n, oper: 1, admin: 1}, extra);
        h.ports = [lan(1, {hub: ['up', 'down', 'down', 'down']}), lan(2, {hub: ['down', 'up', 'unknown', 'up']}),
            lan(3, {nbrs: []}), lan(4, {oper: 2, nbrs: []})];
        let picked = null;
        const card = LinkLens.face.card(h, 900, {showTip() {}, hideTip() {}, onPort(c, hh, p) { picked = p.ifindex; }});
        document.body.appendChild(card);
        const ports = [...card.querySelectorAll('.pm-port')];
        const out = {
            n: ports.length,
            idx: ports.map((g) => +g.dataset.ifindex),
            st: ports.map((g) => (g.getAttribute('class').match(/pm-p-([a-z-]+)/) || [])[1]),
            nbr: ports.map((g) => g.classList.contains('pm-has-nbr')),
            nums: [...card.querySelectorAll('.pm-port-num')].map((t) => t.textContent),
            labels: [...card.querySelectorAll('.pm-grp-label')].map((t) => t.textContent),
            badge: card.querySelector('.pm-card-head .pm-badge').textContent};
        ports[2].dispatchEvent(new MouseEvent('click', {bubbles: true}));
        out.picked = picked;
        card.remove();
        // the connection list of the page (no widget options): the same ports, one by one
        const page = LinkLens.face.card(h, 900);
        document.body.appendChild(page);
        out.conn = page.querySelector('.pm-conn summary').textContent;
        out.rows = [...page.querySelectorAll('.pm-conn tbody tr')].map((r) => [...r.cells].map((c) => c.textContent));
        page.remove();
        // the summary of the demo page (as LinkLensViews::summary()): the ports of the hubs one by one too
        const T = LinkLens._test, keep = T.S.model;
        T.S.model = Object.assign({}, keep, {hosts: [h]});
        try { out.sum = T.demo().summary(); } finally { T.S.model = keep; }
        return out; })()""")
    assert res['n'] == 10, res
    assert res['idx'] == [1, 1, 1, 1, 2, 2, 2, 2, 3, 4], res
    assert res['st'] == ['up', 'down', 'down', 'down', 'down', 'up', 'unknown', 'up', 'up', 'down'], res
    # LAN1: one port up, its neighbor there; LAN2: two ports up, which one is not known
    assert res['nbr'] == [True] + [False] * 9, res
    assert res['nums'] == ['1', '2', '3', '4', '1', '2', '3', '4', '3', '4'], res
    assert res['labels'] == ['LAN1', 'LAN2', 'LAN'], res
    assert res['picked'] == 1, res
    assert res['badge'] == '4/10 up', res   # the ports of the hubs counted one by one
    assert (res['sum']['ports'], res['sum']['up'], res['sum']['down']) == (10, 4, 5), res['sum']   # one unknown
    # connection list: the ports as drawn; LAN2 (two ports up) keeps its interface row for its neighbor, before its ports
    rows = res['rows']
    named = [r[0] for r in rows if r[0]]
    assert named == ['LAN1.1', 'LAN1.2', 'LAN1.3', 'LAN1.4', 'LAN2', 'LAN2.1', 'LAN2.2', 'LAN2.3', 'LAN2.4', 'LAN3',
                     'LAN4'], rows
    assert res['conn'] == '接続一覧(11)', res
    nbr = {r[0]: r[7] for r in rows if r[0]}
    assert nbr['LAN1.1'] != '-' and nbr['LAN2'] == nbr['LAN1.1'], rows
    assert all(nbr[n] == '-' for n in named if n not in ('LAN1.1', 'LAN2')), rows
    first = next(r for r in rows if r[0] == 'LAN1.1')
    assert '(LAN1)' in first[11] or first[11] == '-', first   # the traffic of the hub


async def hidden_needs_name(pg):
    """Front panel layout editor: a port without a name (no ifName, no ifDescr) cannot be hidden, since the server
    refuses a layout with an empty hidden name: hiding it leaves the list as it is, and shown again it stays out."""
    got = await pg.evaluate("""() => {
        const D = window.LinkLensPanelDef, def = {units: false, hidden: ['Gi1']};
        D.setHidden(def, '', true);
        const units = {units: true, hidden: []};
        D.setHidden(units, '', true);
        D.setHidden(def, null, true);
        D.setHidden(def, 'Gi2', true);
        return [def.hidden, units.hidden];
    }""")
    assert got == [['Gi1', 'Gi2'], []], got


async def panel_hub_below(pg):
    """Front panel layout editor, a Yamaha RTX3510 (LAN1 and LAN2: switching hubs of 4 ports): without a layout its
    groups are side by side, as on any device. LAN2 selected, "Place this group below the group before" puts it below
    LAN1, each in one row (LAN1.1 .. 4 above LAN2.1 .. 4, port under port, one label "LAN1 / LAN2"), and the rows of
    the group are not offered then; unchecked, LAN2 is beside LAN1 again. LAN1, the first group, has no such checkbox."""
    await pg.evaluate("""(() => {
        const h = JSON.parse(JSON.stringify(LinkLens._test.S.model.hosts.find((x) => x.ports.some((p) => p.show))));
        const port = h.ports.find((p) => p.show);
        const lan = (n, extra) => Object.assign({}, port, {name: 'LAN' + n, ifindex: n, oper: 1, admin: 1, nbrs: []}, extra);
        Object.assign(h, {name: 'rtx01', hostid: '99999', editable: true, panel: null});
        h.ports = [lan(1, {hub: ['up', 'down', 'down', 'down']}), lan(2, {hub: ['down', 'up', 'down', 'up']}), lan(3, {}), lan(4, {})];
        const card = LinkLens.face.card(h, 900);
        card.id = 'rtx-card';
        document.body.appendChild(card);
    })()""")
    await pg.click('#rtx-card .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    preview = '.pm-pe-preview'
    below = '.pm-pe-opts input[data-k=below]'
    lan_at = "(sel) => [...document.querySelectorAll(sel + ' .pm-port')].slice(0, 8).map((g) => { const r = g.querySelector('.pm-port-body'); return [+r.getAttribute('x'), +r.getAttribute('y')]; })"
    labels = "[...document.querySelectorAll('.pm-pe-preview .pm-grp-label')].map((t) => t.textContent)"
    side_by_side = await pg.evaluate(lan_at, preview)
    xs, ys = [x for x, _ in side_by_side], [y for _, y in side_by_side]
    assert min(xs[4:]) > max(xs[:4]) and len(set(ys)) == 2, side_by_side   # two rows each, LAN2 right of LAN1
    assert await pg.evaluate(labels) == ['LAN1', 'LAN2', 'LAN']
    r = await pg.locator(f'{preview} .pm-grp[data-src="1"] .pm-grp-box').bounding_box()
    await pg.mouse.click(r['x'] + 3, r['y'] + r['height'] - 3)
    await pg.wait_for_timeout(100)
    assert await pg.inner_text('.pm-pe-group-name') == 'LAN2.1 – 4'
    assert not await pg.is_checked(below)
    assert (await pg.inner_text('.pm-pe-below')).strip() == 'このグループを前のグループの下段に置く'
    await pg.click(below)
    await pg.wait_for_timeout(100)
    stacked = await pg.evaluate(lan_at, preview)
    xs, ys = [x for x, _ in stacked], [y for _, y in stacked]
    assert xs[:4] == sorted(set(xs[:4])) and xs[4:] == xs[:4], stacked
    assert len(set(ys[:4])) == 1 and len(set(ys[4:])) == 1 and ys[4] > ys[0], stacked
    assert await pg.evaluate(labels) == ['LAN1 / LAN2', 'LAN']
    assert await pg.is_checked(below)
    assert await pg.evaluate("[...document.querySelectorAll('.pm-pe-choice[data-k=arrangement]')].map((b) => [b.disabled, b.getAttribute('aria-pressed')])") == [
        [True, 'false'], [True, 'false'], [True, 'true']]
    # LAN2 and LAN1 each have their own box: LAN2 is still the group selected, the box of LAN1 above it
    boxes = await pg.evaluate("[...document.querySelectorAll('.pm-pe-preview .pm-grp-box')].slice(0, 2).map((r) => [+r.getAttribute('y'), +r.getAttribute('height')])")
    assert boxes[0][0] + boxes[0][1] <= boxes[1][0], boxes
    await pg.click(below)
    await pg.wait_for_timeout(100)
    assert await pg.evaluate(lan_at, preview) == side_by_side
    assert await pg.locator('.pm-pe-choice[data-k=arrangement]:disabled').count() == 0
    # LAN1: the first group, below none
    r = await pg.locator(f'{preview} .pm-grp[data-src="0"] .pm-grp-box').bounding_box()
    await pg.mouse.click(r['x'] + 3, r['y'] + 3)
    await pg.wait_for_timeout(100)
    assert await pg.inner_text('.pm-pe-group-name') == 'LAN1.1 – 4'
    assert await pg.locator(below).count() == 0
    pg.once('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await pg.click('.pm-pe-foot [data-act=cancel]')
    await pg.wait_for_timeout(100)
    assert await pg.locator('.pm-pe').count() == 0
    await pg.evaluate("document.getElementById('rtx-card').remove()")


async def free_pro_tabs(pg):
    """Free edition: the tab Changes & inventory opens at the network devices not in Zabbix (both editions); its changes (cabling
    changes and new devices) and unused ports are marked Pro and show the Pro notice, nothing is requested; no
    numbers."""
    await pg.click('.pm-tabs button[data-tab=report]')
    await pg.wait_for_timeout(300)
    views = ("[...document.querySelectorAll('.pm-views button')].map(b => [b.dataset.view, "
             "b.querySelector('.pm-view-name').textContent, b.classList.contains('active')])")
    assert await pg.evaluate(views) == [['changes', '変更履歴 Pro', False],
                                        ['unused', '未使用ポート Pro', False],
                                        ['discover', 'Zabbix未登録のネットワーク機器', True]], await pg.evaluate(views)
    # what a view lists: its tooltip, and the line at the right of the row for the view shown
    assert await pg.get_attribute('.pm-views button[data-view=changes]', 'title') == '配線の変更と新規機器を新しい順に'
    assert await pg.inner_text('.pm-views-bar .pm-view-desc') == 'LLDP / CDP で見つかったスイッチ・ルーター'
    assert await pg.locator('.pm-report-view .pm-find-discover').count() == 1
    assert await pg.evaluate('LinkLens._test.pro()') is None, 'the Pro part of the page is off'
    for view, text, cls in (('changes', '配線変更の履歴', '.pm-hist, .pm-hist-ctl'),
                            ('changes', '新規機器の検知', '.pm-changes, .pm-changes-ctl'),
                            ('unused', '未使用ポートの棚卸し', '.pm-unused, .pm-unused-ctl')):
        await pg.click(f'.pm-views button[data-view={view}]')
        await pg.wait_for_timeout(250)
        assert await pg.locator('.pm-report-view > .pm-pro').count() == 1, view
        assert NOTICE_JA in await pg.inner_text('.pm-pro') and text in await pg.inner_text('.pm-pro'), view
        assert await pg.locator(cls).count() == 0, view
    assert await pg.evaluate("localStorage.getItem('linklens.view.report')") == 'unused'
    await pg.click('.pm-views button[data-view=discover]')
    await pg.wait_for_timeout(250)


async def find_device(pg, q):
    """The search box of the toolbar and the suggestion below it while it has a text: where a device is connected;
    the text of the results (below the toolbar, the text asked as their title)."""
    await pg.fill('.pm-query', q)
    suggestion = pg.locator('.pm-search-suggest .pm-suggest-item')
    assert q.strip() in await suggestion.inner_text()
    await suggestion.locator('span').click(delay=PRESS_MS)
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-search-suggest').is_hidden(), 'no suggestion for the text just looked up'
    assert q.strip() in await pg.inner_text('.pm-search-panel .pm-search-title')
    return await pg.locator('.pm-find-endpoint .pm-find-out').inner_text()


async def one_search_box(pg):
    """The one search box of the toolbar: what it narrows on each tab (its placeholder), its text kept over the tabs,
    the devices of the map that match highlighted with their number next to the box; "Open front panel" (the map)
    empties it."""
    async def tab(t):
        await pg.click(f'.pm-tabs button[data-tab={t}]')
        await pg.wait_for_timeout(600)
        return await pg.get_attribute('.pm-query', 'placeholder')

    if await pg.locator('.pm-search-panel').is_visible():
        await pg.click('.pm-search-panel .pm-search-close')
    assert await tab('face') == 'ホスト名 / IPで絞り込み'
    cards = await pg.locator('.pm-card').count()
    await pg.fill('.pm-query', 'core')
    await pg.wait_for_timeout(700)
    names = await pg.evaluate("[...document.querySelectorAll('.pm-card')].map(c => c.dataset.hostid)")
    assert 0 < len(names) < cards, names
    assert await tab('list') == '絞り込み(ホスト / ポート / 説明 / 対向機器 / IP)'
    rows = await pg.evaluate("[...document.querySelectorAll('.pm-body tbody tr')].map(r => r.textContent.toLowerCase())")
    assert rows and all('core' in r for r in rows), rows[:3]
    assert await tab('topology') == '機器を検索(名前 / IP)'
    await pg.wait_for_timeout(400)
    assert await pg.locator('.pmx-node.pmx-found').count() == 2
    assert await pg.inner_text('.pm-query-n') == '2'
    assert await pg.locator('.pmx-bar input[type=search]').count() == 0, 'no search box of its own on the map'
    # Enter on the map: the next device that matches is centered (no lookup); Shift+Enter the previous one
    await pg.press('.pm-query', 'Enter')
    assert await pg.inner_text('.pm-query-n') == '1 / 2' and await pg.locator('.pm-search-panel').is_hidden()
    await pg.press('.pm-query', 'Enter')
    assert await pg.inner_text('.pm-query-n') == '2 / 2'
    await pg.press('.pm-query', 'Shift+Enter')
    assert await pg.inner_text('.pm-query-n') == '1 / 2'
    # Enter at once after typing: the search typed is not started over after it
    await pg.fill('.pm-query', 'core-sw')
    await pg.press('.pm-query', 'Enter')
    await pg.wait_for_timeout(600)
    assert await pg.inner_text('.pm-query-n') == '1 / 2'
    await pg.fill('.pm-query', 'zz-none')
    await pg.wait_for_timeout(600)
    assert await pg.inner_text('.pm-query-n') == '0'
    await pg.fill('.pm-query', 'core')
    await pg.wait_for_timeout(600)
    await pg.evaluate("LinkLensMap._test.st.ctx.helpers.jumpToHost('10101')")
    await pg.wait_for_timeout(600)
    assert await pg.input_value('.pm-query') == ''
    assert await pg.locator('.pm-search-suggest').is_hidden(), 'the box emptied: nothing to look up'
    assert await pg.locator('.pm-tabs button[data-tab=face].active').count() == 1
    assert await pg.locator('.pm-query-n').inner_text() == ''


async def free_find(pg):
    """Free edition: the search for a device (toolbar) works, the location history is Pro; the network devices not in
    Zabbix (tab Changes & inventory) work."""
    assert await pg.locator('.pm-search-panel').is_hidden()
    # nothing (or only spaces) typed: nothing to look up, no suggestion and Enter opens no panel
    for text in ('', '   '):
        await pg.fill('.pm-query', text)
        assert await pg.locator('.pm-search-suggest').is_hidden(), repr(text)
        await pg.press('.pm-query', 'Enter')
        await pg.wait_for_timeout(300)
        assert await pg.locator('.pm-search-panel').is_hidden(), repr(text)
    text = await find_device(pg, '00:aa:bb:00:01:02')
    assert 'access-sw01' in text and 'port1.0.2' in text, text
    hist = pg.locator('.pm-find-endpoint .pm-find-out button')
    assert await hist.count() == 1 and await hist.is_disabled()
    assert await hist.locator('.pm-pro-badge').count() == 1
    assert await hist.get_attribute('title') == NOTICE_JA
    # the results stay over the tabs; closed with ×, or Escape in the results or in the search box, the focus back in
    # the search box; Enter in the box looks it up as its button
    await pg.click('.pm-search-panel .pm-search-close')
    assert await pg.locator('.pm-search-panel').is_hidden()
    assert await pg.evaluate("document.activeElement.matches('.pm-query')")
    await pg.press('.pm-query', 'Enter')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-search-panel').is_visible()
    assert 'port1.0.2' in await pg.inner_text('.pm-find-endpoint .pm-find-out')
    await pg.focus('.pm-search-panel .pm-search-close')
    await pg.keyboard.press('Escape')
    assert await pg.locator('.pm-search-panel').is_hidden()
    assert await pg.evaluate("document.activeElement.matches('.pm-query')")
    await pg.press('.pm-query', 'Enter')
    await pg.wait_for_timeout(300)
    await pg.press('.pm-query', 'Escape')
    assert await pg.locator('.pm-search-panel').is_hidden()
    # a new text: the suggestion again; Escape hides it (the text stays), the arrow key goes to it and Enter looks up
    await pg.fill('.pm-query', '00:aa:bb:00:02:03')
    assert await pg.locator('.pm-search-suggest').is_visible()
    await pg.press('.pm-query', 'Escape')
    assert await pg.locator('.pm-search-suggest').is_hidden() and await pg.input_value('.pm-query') == '00:aa:bb:00:02:03'
    await pg.fill('.pm-query', '00:aa:bb:00:01:02')
    await pg.press('.pm-query', 'ArrowDown')
    assert await pg.evaluate("document.activeElement.matches('.pm-suggest-item')")
    await pg.keyboard.press('Enter')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-search-panel').is_visible() and 'port1.0.2' in await pg.inner_text('.pm-find-endpoint .pm-find-out')
    await pg.click('.pm-search-panel .pm-search-close')
    assert await pg.input_value('.pm-query') == '00:aa:bb:00:01:02', 'Escape that closes the panel keeps the text'
    # a text no device of the tab matches (a PC's address): the empty tab offers its lookup; gone once looked up
    for tab, text in (('list', '10.9.9.1'), ('face', '10.9.9.2')):
        await pg.click(f'.pm-tabs button[data-tab={tab}]')
        await pg.fill('.pm-query', text)
        await pg.wait_for_timeout(700)
        offer = pg.locator('.pm-empty .pm-lookup-btn')
        assert await offer.count() == 1 and text in await offer.inner_text(), tab
        await offer.locator('span').click(delay=PRESS_MS)
        await pg.wait_for_timeout(300)
        assert await pg.locator('.pm-search-panel').is_visible(), tab
        assert text in await pg.inner_text('.pm-search-panel .pm-search-title'), tab
        assert await offer.count() == 0, tab
        await pg.click('.pm-search-panel .pm-search-close')
    await pg.fill('.pm-query', '')
    await pg.wait_for_timeout(500)
    # network devices not in Zabbix: as in the Pro edition (the demo cannot register them), asked when shown
    await pg.click('.pm-tabs button[data-tab=report]')
    await pg.wait_for_timeout(300)
    disc = pg.locator('.pm-find-discover')
    assert await disc.locator('.pm-pro-badge').count() == 0
    ips = await pg.evaluate("[...document.querySelectorAll('.pm-find-discover tbody tr')].map(r => r.cells[0].textContent.trim())")
    assert ips == ['203.0.113.2', '10.0.2.21', '10.0.2.22', '10.0.2.23'], ips   # the router first
    # the switch that sees a device: its link opens the front panel of that switch
    seen_from = disc.locator('tbody tr >> nth=1').locator('a[data-port]')
    switch = await seen_from.inner_text()
    await seen_from.click(delay=PRESS_MS)
    await pg.wait_for_timeout(400)
    assert await pg.locator('.pm-tabs button[data-tab=face].active').count() == 1, 'the link "Seen from" does nothing'
    assert await pg.locator('.pm-card.pm-flash .pm-host').inner_text() == switch


async def free_port_list(pg):
    """Free edition: the CSV menu of the port list stays; "Export CSV" and "Load CSV to compare" are marked Pro and
    toggle the Pro notice (no download, no choice of ports and columns)."""
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.wait_for_timeout(250)
    assert await pg.locator('.pm-list-ctl input[type=file]').count() == 0
    assert await pg.locator('.pm-table tbody tr').count() > 0
    await pg.click('.pm-menu-btn')
    menu = "[...document.querySelectorAll('.pm-menu button')].map(b => [b.dataset.k, b.textContent.trim()])"
    assert await pg.evaluate(menu) == [['export', 'CSV出力 Pro'], ['load', '比較CSV読込 Pro']], await pg.evaluate(menu)
    assert await pg.locator('.pm-menu input').count() == 0
    assert await pg.inner_text('.pm-menu > .pm-menu-aside:last-child') == WORKBOOK_NOTE + ' Pro'
    downloads = []
    pg.on('download', lambda d: downloads.append(d))
    await pg.click('.pm-menu [data-k=export]')
    await pg.wait_for_timeout(300)
    assert not downloads, 'no CSV download in free'
    assert await pg.locator('.pm-menu').count() == 0, 'the CSV menu closes'
    assert await pg.locator('.pm-list-ctl + .pm-pro').count() == 1
    assert 'ポート管理表のCSV出力' in await pg.inner_text('.pm-pro')
    await pro_button(pg)
    assert await pg.locator('.pm-pro').count() == 0, '"Load CSV to compare" hides the notice again'
    await pro_button(pg)
    assert await pg.locator('.pm-list-ctl + .pm-pro').count() == 1
    assert NOTICE_JA in await pg.inner_text('.pm-pro')
    assert await pg.locator('.pm-pro a').count() == 0, 'no link without pro_url'
    await pro_button(pg)
    assert await pg.locator('.pm-pro').count() == 0


async def pro_button(pg):
    """The button "Load CSV to compare" with the Pro badge, in the CSV menu of the port list."""
    await pg.click('.pm-menu-btn')
    await pg.click('.pm-menu .pm-btn-pro[data-k=load]')
    await pg.wait_for_timeout(100)


# the groups of the panel in the layout editor, by their ports: "Gi1/0/1 – 24" (hostid: the device)
GROUPS = """(hostid) => {
    const ports = LinkLens._test.S.model.hosts.find((h) => h.hostid === hostid).ports;
    return [...document.querySelectorAll('.pm-pe-preview .pm-grp')].map((g) => {
        const names = [...g.querySelectorAll('.pm-port')].map((p) => ports.find((x) => x.ifindex === +p.dataset.ifindex).name);
        return names[0] + (names.length > 1 ? ' – ' + /\\d+$/.exec(names[names.length - 1])[0] : ''); }); }"""
# the group selected there (the one the settings below the panel apply to): its name, [] when they apply to all groups
SELECTED = "[...document.querySelectorAll('.pm-pe-scope .pm-pe-group-name')].map((n) => n.textContent)"
# the rows of the settings: their names
SETTINGS = "[...document.querySelectorAll('.pm-pe-opts .pm-pe-opt-name')].map((n) => n.textContent)"
# the buttons of one choice of the settings (k: 'arrangement', 'split', 'chassis', 'scope'): [text, pressed]
CHOICES = ("(k) => [...document.querySelectorAll(`.pm-pe-opts .pm-pe-choice[data-k=${k}]`)]"
           ".map((b) => [b.textContent, b.getAttribute('aria-pressed') === 'true'])")


async def select_group(pg, src, nth=0):
    """A click on a group of the panel in the layout editor (at the corner of its box: not on a port)."""
    await pg.click(f'.pm-pe-preview .pm-grp[data-src="{src}"] >> nth={nth}', position={'x': 3, 'y': 3})
    await pg.wait_for_timeout(50)


async def all_groups(pg):
    """The settings of the layout editor for all groups again (no group selected)."""
    await pg.click('.pm-pe-opts [data-k=scope][data-v=all]')
    await pg.wait_for_timeout(50)


async def drag_to(pg, x, y, to_x, to_y, check=None):
    """What is at (x, y) of the panel in the layout editor dragged to (to_x, to_y); check: called while it is there."""
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x + 10, y + 8, steps=3)
    await pg.mouse.move(to_x, to_y, steps=6)
    if check:
        await check()
    await pg.mouse.up()
    await pg.wait_for_timeout(80)


async def drag_onto(pg, x, y, onto, right, onto_nth=0, check=None):
    """What is at (x, y) of the panel in the layout editor dragged onto the left or right half of a group."""
    t = await pg.locator(f'.pm-pe-preview .pm-grp[data-src="{onto}"] .pm-grp-box >> nth={onto_nth}').bounding_box()
    await drag_to(pg, x, y, t['x'] + t['width'] * (0.75 if right else 0.25), t['y'] + t['height'] / 2, check)


async def drag_group(pg, src, onto, right, nth=0, onto_nth=0, check=None):
    """A group of the panel dragged onto the left or right half of another one: pressed at the corner of its box,
    beside its ports."""
    a = await pg.locator(f'.pm-pe-preview .pm-grp[data-src="{src}"] .pm-grp-box >> nth={nth}').bounding_box()
    await drag_onto(pg, a['x'] + 3, a['y'] + 3, onto, right, onto_nth, check)


async def port_at(pg, hostid, name):
    """Where a port of the panel in the layout editor is (of the host of the card, by its name): x, y of its middle."""
    ifindex = await pg.evaluate("""([hostid, name]) => LinkLens._test.S.model.hosts.find((h) => h.hostid === hostid)
        .ports.find((p) => p.name === name).ifindex""", [hostid, name])
    a = await pg.locator(f'.pm-pe-preview .pm-grp .pm-port[data-ifindex="{ifindex}"] .pm-port-body').bounding_box()
    return a['x'] + a['width'] / 2, a['y'] + a['height'] / 2


async def drag_port(pg, hostid, name, onto, right, onto_nth=0, check=None):
    """A port of the panel (of the host of the card, by its name) dragged onto the left or right half of a group."""
    await drag_onto(pg, *await port_at(pg, hostid, name), onto, right, onto_nth, check)


async def panel_editor(b, edition=''):
    """The editor of the front panel layouts (Front panel tab, for users whose role allows "Create and edit maps", on
    the hosts they have write permission to; both editions): one set of settings (rows, gaps), of all groups or of the group
    selected in the panel (with its label); the groups of ports of a device split, merged and moved by dragging them;
    ports hidden; saved for the model of the
    device (drawn for every device of the model) or for the host only (which then has its own); deleted. The demo page
    keeps the layouts in localStorage (panel_save / panel_delete of tests/demo_server.js)."""
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP' + edition)
    answers = []   # what the next confirm() is answered with (accepted when none is left)
    asked = []

    def on_dialog(d):
        asked.append(d.message)
        asyncio.ensure_future(d.accept() if not answers or answers.pop(0) else d.dismiss())
    pg.on('dialog', on_dialog)

    def card(hostid):
        return f'.pm-card[data-hostid="{hostid}"]'

    def rows(ports):
        return len({y for _, _, y in ports})
    core1, core2, edge = card('10101'), card('10102'), card('10105')
    preview, foot, opts = '.pm-pe-preview', '.pm-pe-foot', '.pm-pe-opts'

    async def groups():
        return await pg.evaluate(GROUPS, '10101')
    menu = "[...document.querySelectorAll('.pm-pe-menu button')].map((b) => b.textContent)"
    labels = "(sel) => [...document.querySelectorAll(sel + ' .pm-grp-label')].map((t) => t.textContent)"
    notes = "[...document.querySelectorAll('.pm-card')].map((c) => (c.querySelector('.pm-panel-edit button') || {dataset: {}}).dataset.src || '')"

    async def port_menu(nth, item=None):
        await pg.click(f'{preview} .pm-port >> nth={nth}')
        await pg.wait_for_timeout(80)
        items = await pg.evaluate(menu)
        if item is not None:
            await pg.click(f'.pm-pe-menu button >> nth={item}')
            await pg.wait_for_timeout(80)
        return items

    # the button of the editor on each card (no Pro feature: no badge): an icon, the layout the panel is drawn with in
    # its tooltip; the automatic one: nothing said about it
    assert await pg.locator('.pm-card .pm-panel-edit button').count() == 5
    assert await pg.locator('.pm-panel-edit .pm-pro-badge').count() == 0
    assert await pg.inner_text(core1 + ' .pm-panel-edit') == ''
    assert await pg.evaluate(notes) == [''] * 5
    assert await pg.get_attribute(core1 + ' .pm-panel-edit button', 'title') == '機器外観図のレイアウトを編集'
    auto = {c: await pg.evaluate(PORTS_AT, c) for c in (core1, core2, edge, card('10104'))}
    assert len(auto[core1]) == 28 and rows(auto[core1]) == 2, auto[core1]

    # the editor of core-sw01 (C9300-24T, Gi1/0/1 - 24 and Te1/1/1 - 4): the preview as the card, the groups listed
    await pg.click(core1 + ' .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    assert await pg.locator('.pm-pe[role=dialog][aria-modal=true]').count() == 1
    assert (await pg.inner_text('.pm-pe h4')).startswith('機器外観図のレイアウト: core-sw01'), await pg.inner_text('.pm-pe h4')
    assert await pg.evaluate("document.querySelector('.pm-pe').contains(document.activeElement)"), 'focus in the dialog'
    assert [p[0] for p in await pg.evaluate(PORTS_AT, preview)] == [p[0] for p in auto[core1]]
    assert await groups() == ['Gi1/0/1 – 24', 'Te1/1/1 – 4'], await groups()
    # what is done in the panel: four lines, what is done and what that does
    how = await pg.evaluate("[...document.querySelectorAll('.pm-pe-how > *')].map((n) => [n.tagName, n.textContent])")
    assert how == [['DT', 'ポートをドラッグ'], ['DD', 'そのポートからグループの最後までを移動'],
                   ['DT', 'グループ名をドラッグ'], ['DD', 'グループを移動'],
                   ['DT', 'ポートをクリック'], ['DD', '非表示にする、またはそこから新しいグループにする'],
                   ['DT', 'グループをクリック'], ['DD', 'そのグループだけを設定']], how
    # the settings: of all groups, as no group is selected; no button but those of the choices, no label
    assert await pg.evaluate(SELECTED) == [], 'no group is selected'
    assert await pg.evaluate(SETTINGS) == ['対象', '段', 'Nポートごとに隙間'], await pg.evaluate(SETTINGS)
    assert await pg.evaluate(CHOICES, 'scope') == [['すべてのグループ', True]]
    assert await pg.locator(f'{opts} button:not(.pm-pe-choice), {opts} input').count() == 0
    assert await pg.locator(f'{foot} [data-act=delete]').count() == 0, 'nothing saved yet'
    assert await pg.inner_text(f'{foot} [data-act=save-model]') == '型番 C9300-24T に保存'
    # the rows and the gaps: a button each, with the one all the groups have pressed
    assert await pg.evaluate(CHOICES, 'arrangement') == [
        ['1234562段(交互)', True], ['1234562段(前半が上)', False], ['1234561段', False]]
    assert await pg.evaluate(CHOICES, 'split') == [['なし', True]] + [[n, False] for n in ('4', '6', '8', '12', '16', '24')]
    assert await pg.locator('.pm-pe-opts .pm-pe-icon').count() == 3 and await pg.locator('.pm-pe-choice[data-k=chassis]').count() == 0
    # Tab stays in the dialog: from the last control to the first, and back
    await pg.focus(f'{foot} [data-act=save-model]')
    await pg.keyboard.press('Tab')
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe .pm-pe-choice')"), 'Tab wraps'
    await pg.keyboard.press('Shift+Tab')
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-foot [data-act=save-model]')")

    # one row for all groups: the 24 ports of the first group side by side
    await pg.click('.pm-pe-choice[data-k=arrangement][data-v="1"]')
    assert rows((await pg.evaluate(PORTS_AT, preview))[:24]) == 1
    assert [c[1] for c in await pg.evaluate(CHOICES, 'arrangement')] == [False, False, True]
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-choice[data-v=\"1\"]')")
    # a port of the preview: its menu. A new group from Gi1/0/13; none from the first port of a group
    assert await port_menu(12, 1) == ['このポートを非表示にする', 'ここから新しいグループにする']
    assert await groups() == ['Gi1/0/1 – 12', 'Gi1/0/13 – 24', 'Te1/1/1 – 4'], await groups()
    # the new group is selected: marked in the panel, the settings below it are its own (with its label, and the
    # button that joins it to the group it was split from); no buttons that move it: it is dragged
    assert await pg.evaluate(SELECTED) == ['Gi1/0/13 – 24'] and await pg.locator(f'{preview} .pm-grp-sel').count() == 1
    assert await pg.evaluate(CHOICES, 'scope') == [['すべてのグループ', False], ['Gi1/0/13 – 24', True]]
    assert await pg.evaluate(SETTINGS) == ['対象', 'ラベル', '段', 'Nポートごとに隙間', '筐体'], await pg.evaluate(SETTINGS)
    assert await pg.evaluate(f"[...document.querySelectorAll('{opts} button:not(.pm-pe-choice)')].map((b) => b.textContent)") == [
        '前のグループと結合']
    assert await port_menu(12) == ['このポートを非表示にする']
    # Escape closes the menu, not the dialog
    await pg.keyboard.press('Escape')
    assert await pg.locator('.pm-pe-menu').count() == 0 and await pg.locator('.pm-pe').count() == 1
    # Enter on a port opens its menu; the same key press does not choose the first item of the menu
    hidden = "LinkLens._test.S.panelEditor._test.state().def.hidden || []"
    await pg.focus(f'{preview} .pm-port >> nth=12')
    await pg.keyboard.press('Enter')
    await pg.wait_for_timeout(80)
    assert await pg.evaluate(menu) == ['このポートを非表示にする'], 'Enter on a port: no menu'
    assert await pg.evaluate(hidden) == [], 'Enter on a port hid it'
    await pg.keyboard.press('Escape')
    # a group dragged in the panel: onto the left half of another one, it goes before it; a line shows where. It is
    # the group selected then; no port was clicked
    box = "(sel) => { const e = document.querySelector(sel); return e && ['x', 'y', 'width', 'height'].map((k) => +e.getAttribute(k)); }"

    async def line_before_first():
        first, line = await pg.evaluate(box, f'{preview} .pm-grp[data-src="0"] .pm-grp-box'), await pg.evaluate(box, f'{preview} .pm-grp-drop')
        assert line == [first[0] - 6, first[1], 3, first[3]], (first, line)
        assert await pg.locator(f'{preview} .pm-grp-moved').count() == 1
    await drag_group(pg, 2, 0, False, check=line_before_first)
    assert await groups() == ['Te1/1/1 – 4', 'Gi1/0/1 – 12', 'Gi1/0/13 – 24'], await groups()
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 4'] and await pg.locator('.pm-pe-menu').count() == 0
    assert await pg.locator(f'{preview} .pm-grp-drop').count() == 0 and await pg.locator(f'{preview} .pm-grp-moved').count() == 0
    # onto the right half of the last one: after it; dropped beside the groups: nothing moves
    await drag_group(pg, 0, 2, True)
    assert await groups() == ['Gi1/0/1 – 12', 'Gi1/0/13 – 24', 'Te1/1/1 – 4'], await groups()
    await pg.mouse.move(700, 150)
    await pg.mouse.down()
    await pg.mouse.move(720, 60, steps=3)
    await pg.mouse.up()
    assert await groups() == ['Gi1/0/1 – 12', 'Gi1/0/13 – 24', 'Te1/1/1 – 4'], await groups()
    # a click on a group selects it: the first one has no "merge" (nothing before it); the second is merged back
    await select_group(pg, 0)
    assert await pg.evaluate(SELECTED) == ['Gi1/0/1 – 12'] and await pg.locator(f'{opts} [data-k=merge]').count() == 0
    await select_group(pg, 1)
    assert await pg.evaluate(SELECTED) == ['Gi1/0/13 – 24']
    await pg.click(f'{opts} [data-k=merge]')
    assert await groups() == ['Gi1/0/1 – 24', 'Te1/1/1 – 4'], await groups()
    assert await pg.evaluate(SELECTED) == ['Gi1/0/1 – 24']
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-opts [data-k=scope][data-v=group]')")
    # a click beside the groups, or on "All groups": none is selected
    await pg.click(f'{preview} svg', position={'x': 3, 'y': 3})
    assert await pg.evaluate(SELECTED) == []
    await select_group(pg, 1)
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 4'] and await pg.locator(f'{preview} .pm-grp-sel').count() == 1
    await all_groups(pg)
    assert await pg.evaluate(SELECTED) == [] and await pg.locator(f'{preview} .pm-grp-sel').count() == 0
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-opts [data-k=scope][data-v=all]')")

    # a port dragged: the ports from it on to the end of its group go with it (they are pale meanwhile, the others
    # are not), next to the group they are dropped on, as a group of their own, which is selected; no menu of a port
    async def four_ports_pale():
        assert await pg.locator(f'{preview} .pm-port.pm-grp-moved').count() == 4
        assert await pg.locator(f'{preview} .pm-grp.pm-grp-moved').count() == 0
        assert await pg.locator(f'{preview} .pm-grp-drop').count() == 1
    await drag_port(pg, '10101', 'Gi1/0/21', 1, True, check=four_ports_pale)
    assert await groups() == ['Gi1/0/1 – 20', 'Te1/1/1 – 4', 'Gi1/0/21 – 24'], await groups()
    assert await pg.evaluate(SELECTED) == ['Gi1/0/21 – 24'] and await pg.locator('.pm-pe-menu').count() == 0
    assert await pg.locator(f'{preview} .pm-grp-moved').count() == 0 and await pg.locator(f'{preview} .pm-grp-drop').count() == 0
    # ports of the uplinks before the first group; next to the ports before them, where they are: nothing changes;
    # dropped beside the groups, nothing moves
    await drag_port(pg, '10101', 'Te1/1/3', 0, False)
    moved = ['Te1/1/3 – 4', 'Gi1/0/1 – 20', 'Te1/1/1 – 2', 'Gi1/0/21 – 24']
    assert await groups() == moved, await groups()
    await drag_port(pg, '10101', 'Gi1/0/11', 2, False)
    await drag_port(pg, '10101', 'Gi1/0/5', 3, True, check=lambda: pg.mouse.move(720, 60))
    assert await groups() == moved, await groups()

    # put back after the ports before them: ports of that group again (the first port of a group takes the group)
    async def group_pale():
        assert await pg.locator(f'{preview} .pm-grp.pm-grp-moved').count() == 1
        assert await pg.locator(f'{preview} .pm-port.pm-grp-moved').count() == 0
    await drag_port(pg, '10101', 'Te1/1/3', 2, True)
    assert await groups() == ['Gi1/0/1 – 20', 'Te1/1/1 – 4', 'Gi1/0/21 – 24'], await groups()
    await drag_port(pg, '10101', 'Gi1/0/21', 0, True, check=group_pale)
    assert await groups() == ['Gi1/0/1 – 24', 'Te1/1/1 – 4'], await groups()
    assert await pg.evaluate(SELECTED) == ['Gi1/0/1 – 24']
    # onto the left half of their own group: before it; onto its right half: where they are, nothing changes
    await drag_port(pg, '10101', 'Gi1/0/13', 0, False)
    assert await groups() == ['Gi1/0/13 – 24', 'Gi1/0/1 – 12', 'Te1/1/1 – 4'], await groups()
    await drag_port(pg, '10101', 'Gi1/0/13', 1, True)
    await drag_port(pg, '10101', 'Gi1/0/7', 0, True)
    assert await groups() == ['Gi1/0/1 – 24', 'Te1/1/1 – 4'], await groups()
    # What is dragged need not be over a group: beside the groups, it goes next to the nearest one of the chassis
    # (a line shows where), from a little beyond the panel too. Above the panel, over the right half of the uplinks:

    async def box_of(src):
        return await pg.locator(f'{preview} .pm-grp[data-src="{src}"] .pm-grp-box').bounding_box()

    async def line_is(n):
        assert await pg.locator(f'{preview} .pm-grp-drop:visible').count() == n
    panel, te = await pg.locator(f'{preview} svg.pm-panel').bounding_box(), await box_of(1)
    await drag_to(pg, *await port_at(pg, '10101', 'Gi1/0/21'), te['x'] + te['width'] * 0.75, panel['y'] - 10,
                  check=lambda: line_is(1))
    assert await groups() == ['Gi1/0/1 – 20', 'Te1/1/1 – 4', 'Gi1/0/21 – 24'], await groups()
    # left of the panel: before the first group
    first = await box_of(0)
    await drag_to(pg, *await port_at(pg, '10101', 'Gi1/0/21'), panel['x'] - 10, first['y'] + first['height'] / 2,
                  check=lambda: line_is(1))
    assert await groups() == ['Gi1/0/21 – 24', 'Gi1/0/1 – 20', 'Te1/1/1 – 4'], await groups()
    # in the gap after the ports before them: after those, ports of that group again
    rest = await box_of(1)
    await drag_to(pg, *await port_at(pg, '10101', 'Gi1/0/21'), rest['x'] + rest['width'] + 2,
                  rest['y'] + rest['height'] / 2, check=lambda: line_is(1))
    assert await groups() == ['Gi1/0/1 – 24', 'Te1/1/1 – 4'], await groups()
    # a group over itself, and what is dragged farther from the panel: no line, nothing moves
    first = await box_of(0)
    await drag_to(pg, first['x'] + 3, first['y'] + 3, first['x'] + first['width'] / 2, first['y'] + first['height'] / 2,
                  check=lambda: line_is(0))
    await drag_to(pg, *await port_at(pg, '10101', 'Gi1/0/21'), te['x'] + te['width'] * 0.75, panel['y'] - 40,
                  check=lambda: line_is(0))
    assert await groups() == ['Gi1/0/1 – 24', 'Te1/1/1 – 4'], await groups()
    # a port pressed and let go where it is: its menu, as before
    assert await port_menu(4) == ['このポートを非表示にする', 'ここから新しいグループにする']
    await pg.keyboard.press('Escape')
    await pg.click(f'{preview} svg', position={'x': 3, 'y': 3})
    assert await pg.evaluate(SELECTED) == []

    # Gi1/0/24 hidden: drawn below the panel in the editor, where it can be shown again
    await port_menu(23, 0)
    assert await pg.locator(f'{preview} .pm-port-off').count() == 1
    assert await pg.locator(f'{preview} .pm-port:not(.pm-port-off)').count() == 27
    await pg.click(f'{preview} .pm-port-off')
    await pg.wait_for_timeout(80)
    assert await pg.evaluate(menu) == ['このポートを表示する']
    await pg.keyboard.press('Escape')
    # the first group with a gap after every 12 ports; the uplinks labeled, in two rows with the first half on top
    before = await pg.evaluate(PORTS_AT, preview)
    pressed = CHOICES
    await select_group(pg, 0)
    assert [c[0] for c in await pg.evaluate(pressed, 'split')] == ['なし', '4', '6', '8', '12', '16', '24']
    await pg.click(f'{opts} [data-k=split][data-v="12"]')
    gap = await pg.evaluate(PORTS_AT, preview)
    assert gap[11][1] == before[11][1] and gap[12][1] > before[12][1], 'a gap after the 12th port'
    assert [c[0] for c in await pg.evaluate(pressed, 'split') if c[1]] == ['12']
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-opts [data-k=split][data-v=\"12\"]')")
    # the rows of a group: those it is drawn in pressed (one, as all groups)
    await select_group(pg, 1)
    assert [c for c in await pg.evaluate(pressed, 'arrangement')] == [
        ['1234562段(交互)', False], ['1234562段(前半が上)', False], ['1234561段', True]]
    assert [c[0] for c in await pg.evaluate(pressed, 'split') if c[1]] == ['なし']
    await pg.fill(f'{opts} [data-k=label]', 'Uplink')
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-opts [data-k=label]')"), 'typing goes on'
    await pg.click(f'{opts} [data-k=arrangement][data-v="2half"]')
    assert 'Uplink' in await pg.evaluate(labels, preview)
    up = (await pg.evaluate(PORTS_AT, preview))[23:27]
    assert up[0][2] == up[1][2] < up[2][2] == up[3][2] and up[0][1] == up[2][1] < up[1][1] == up[3][1], up
    # all groups: the rows and the gaps the groups do not all have: none is pressed
    await all_groups(pg)
    assert [c[0] for c in await pg.evaluate(pressed, 'arrangement') if c[1]] == []
    assert [c[0] for c in await pg.evaluate(pressed, 'split') if c[1]] == []

    # Cancel asks first, as the layout was changed: refused, the dialog stays
    answers.append(False)
    await pg.click(f'{foot} [data-act=cancel]')
    assert asked == ['変更を破棄しますか？'] and await pg.locator('.pm-pe').count() == 1
    # saved for the model: both devices of the model are drawn with it, the others as before
    await pg.click(f'{foot} [data-act=save-model]')
    await pg.wait_for_timeout(400)
    assert await pg.locator('.pm-pe').count() == 0
    saved = {'rows': 1, 'order': 'alt', 'units': True, 'hidden': ['Gi{m}/0/24'], 'blocks': [
        {'match': 'Gi{m}/0/', 'split': 12},
        {'match': 'Te{m}/1/', 'label': 'Uplink', 'rows': 2, 'order': 'half'}]}
    assert await pg.evaluate(PANELS) == {'model\nC9300-24T': saved}, await pg.evaluate(PANELS)
    assert await pg.evaluate(notes) == ['', '', '型番のレイアウト', '型番のレイアウト', ''], await pg.evaluate(notes)
    for c in (core1, core2):
        drawn = await pg.evaluate(PORTS_AT, c)
        assert len(drawn) == 27 and rows(drawn[:23]) == 1, drawn
        assert 'Uplink' in await pg.evaluate(labels, c)
        # the header counts the ports drawn: not the hidden one
        assert (await pg.inner_text(c + ' .pm-card-head .pm-badge')).endswith('/27 up')
    for c in (edge, card('10104')):
        assert await pg.evaluate(PORTS_AT, c) == auto[c], 'a device of another model'
    # the card as the dashboard widget draws it (LinkLens.face.card()): with the layout, without the button
    widget = await pg.evaluate("""(def) => {
        const h = Object.assign(JSON.parse(JSON.stringify(LinkLens._test.S.model.hosts.find((x) => x.name === 'core-sw01'))),
            {panel: {source: 'model', def}});
        const c = LinkLens.face.card(h, 900, {showTip() {}, hideTip() {}, onPort() {}});
        return [c.querySelectorAll('.pm-port').length, c.querySelectorAll('.pm-panel-edit').length,
            [...c.querySelectorAll('.pm-grp-label')].map((t) => t.textContent)]; }""", saved)
    assert widget == [27, 0, ['Gi1/0', 'Uplink']], widget

    # core-sw02 gets a layout of its own: the editor starts from the one of the model, which it can delete
    await pg.click(core2 + ' .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    assert await pg.inner_text(f'{foot} .pm-dim') == '型番のレイアウト'
    assert await pg.inner_text(f'{foot} [data-act=delete]') == 'このレイアウトを削除'
    assert await pg.locator(f'{preview} .pm-port-off').count() == 1
    await select_group(pg, 1)
    assert await pg.input_value(f'{opts} [data-k=label]') == 'Uplink'
    assert [c[0] for c in await pg.evaluate(pressed, 'arrangement') if c[1]] == ['1234562段(前半が上)']
    # rows and a gap chosen for all groups: every group has them then, the one selected next too
    await all_groups(pg)
    await pg.click(f'{opts} [data-k=arrangement][data-v="2half"]')
    await pg.click(f'{opts} [data-k=split][data-v="6"]')
    assert [c[0] for c in await pg.evaluate(pressed, 'arrangement') if c[1]] == ['1234562段(前半が上)']
    assert [c[0] for c in await pg.evaluate(pressed, 'split') if c[1]] == ['6']
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-opts [data-k=split][data-v=\"6\"]')")
    await select_group(pg, 0)
    assert [c[0] for c in await pg.evaluate(pressed, 'arrangement') if c[1]] == ['1234562段(前半が上)']
    assert [c[0] for c in await pg.evaluate(pressed, 'split') if c[1]] == ['6']
    # more hidden ports than the server keeps: not sent, the editor stays open and says why
    state = 'LinkLens._test.S.panelEditor._test.state()'
    await pg.evaluate(f"""() => {{ const E = {state}; E.kept = E.def.hidden;
        E.def.hidden = Array.from({{length: 5001}}, (_, i) => 'x' + i); }}""")
    await pg.click(f'{foot} [data-act=save-host]')
    await pg.wait_for_timeout(200)
    assert await pg.inner_text('.pm-pe-error') == 'レイアウトが大きすぎます。', await pg.inner_text('.pm-pe-error')
    assert sorted(await pg.evaluate(PANELS)) == ['model\nC9300-24T']
    await pg.evaluate(f'() => {{ const E = {state}; E.def.hidden = E.kept; }}')
    await pg.click(f'{foot} [data-act=save-host]')
    await pg.wait_for_timeout(400)
    assert sorted(await pg.evaluate(PANELS)) == ['host\n10102', 'model\nC9300-24T']
    assert (await pg.evaluate(PANELS))['host\n10102'] == {'rows': 2, 'order': 'half', 'units': True, 'hidden': ['Gi{m}/0/24'], 'blocks': [
        {'match': 'Gi{m}/0/', 'split': 6}, {'match': 'Te{m}/1/', 'label': 'Uplink', 'split': 6}]}, await pg.evaluate(PANELS)
    assert await pg.evaluate(notes) == ['', '', '型番のレイアウト', 'このホストのレイアウト', ''], await pg.evaluate(notes)
    titles = "[...document.querySelectorAll('.pm-card .pm-panel-edit button')].map((b) => b.title)"
    assert (await pg.evaluate(titles))[3] == '機器外観図のレイアウトを編集 (このホストのレイアウト)', await pg.evaluate(titles)
    one, two = await pg.evaluate(PORTS_AT, core1), await pg.evaluate(PORTS_AT, core2)
    assert rows(one[:23]) == 1 and rows(two[:23]) == 2, (one, two)
    assert two[0][2] == two[11][2] < two[12][2], 'first half on top'

    # the layout of the host deleted (no question): the one of the model again
    await pg.click(core2 + ' .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    assert await pg.inner_text(f'{foot} .pm-dim') == 'このホストのレイアウト'
    await pg.click(f'{foot} [data-act=delete]')
    await pg.wait_for_timeout(400)
    assert sorted(await pg.evaluate(PANELS)) == ['model\nC9300-24T'] and len(asked) == 1
    assert await pg.evaluate(PORTS_AT, core2) == one
    # the layout of the model deleted: asked first (every device of the model loses it); refused, then accepted
    await pg.click(core2 + ' .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    answers.append(False)
    await pg.click(f'{foot} [data-act=delete]')
    await pg.wait_for_timeout(200)
    assert asked[-1] == '型番 C9300-24T のレイアウトを削除しますか？この型番のすべての機器で使われています。', asked
    assert await pg.locator('.pm-pe').count() == 1 and len(await pg.evaluate(PANELS)) == 1
    await pg.click(f'{foot} [data-act=delete]')
    await pg.wait_for_timeout(400)
    assert await pg.evaluate(PANELS) == {} and await pg.evaluate(notes) == [''] * 5
    for c in auto:
        assert await pg.evaluate(PORTS_AT, c) == auto[c], 'the automatic layout again'

    # a device whose model is not known (edge-sw01): for the host only; Escape closes the editor when nothing was
    # changed (no question), and the button of the card has the focus again
    await pg.click(edge + ' .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    assert await pg.locator(f'{foot} [data-act=save-model]').count() == 0
    assert await pg.evaluate("document.querySelector('.pm-pe-foot [data-act=save-host]').classList.contains('pm-btn-primary')")
    await pg.keyboard.press('Escape')
    assert await pg.locator('.pm-pe').count() == 0 and len(asked) == 3
    assert await pg.evaluate(f"document.activeElement === document.querySelector('{edge} .pm-panel-edit button')")
    assert not errs, errs
    await ctx.close()

    # a role without "Create and edit maps" (can_edit_panels false): no button; a saved layout is drawn all the same
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP&panels=0' + edition)
    await pg.evaluate("(d) => localStorage.setItem('linklens.panels.demo', JSON.stringify(d))", {'model\nC9300-24T': saved})
    await pg.reload()
    await pg.wait_for_timeout(500)
    assert await pg.locator('.pm-panel-edit').count() == 0
    assert len(await pg.evaluate(PORTS_AT, core1)) == 27 and 'Uplink' in await pg.evaluate(labels, core1)
    assert not errs, errs
    await ctx.close()

    # no write permission to core-sw02 (not "editable"): no button on its card, which is drawn with the layout of its
    # model; the other cards have theirs
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP&readonly=10102' + edition)
    await pg.evaluate("(d) => localStorage.setItem('linklens.panels.demo', JSON.stringify(d))", {'model\nC9300-24T': saved})
    await pg.reload()
    await pg.wait_for_timeout(500)
    assert await pg.locator('.pm-card .pm-panel-edit button').count() == 4
    assert await pg.locator(core2 + ' .pm-panel-edit').count() == 0
    assert await pg.locator(core1 + ' .pm-panel-edit button').count() == 1
    assert len(await pg.evaluate(PORTS_AT, core2)) == 27 and 'Uplink' in await pg.evaluate(labels, core2)
    assert not errs, errs
    await ctx.close()
    await panel_chassis(b, edition)
    await panel_edges(b, edition)


async def panel_chassis(b, edition=''):
    """The chassis of a front panel layout in its editor. For all groups, a stack (or a chassis with slots) has the
    choice "Chassis": one, or one per stack member or slot (the groups are then those of one member, repeated for
    each). The group selected can start a new chassis; the choice shows what the groups say. A group dragged onto a
    group goes into the chassis of that group. A layout starts as the panel is drawn without one."""
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP' + edition)
    preview, opts = '.pm-pe-preview', '.pm-pe-opts'
    chassis = f"document.querySelectorAll('{preview} .pm-chassis:not(.pm-chassis-off)').length"
    # "Start a new chassis with this group" of the group selected: checked or not, null without the checkbox
    starts = "(() => { const c = document.querySelector('.pm-pe-opts [data-k=break]'); return c ? c.checked : null; })()"
    # the settings: their names; the chassis of all groups: [value, text] of its buttons, and the one pressed
    names = SETTINGS
    buttons = "[...document.querySelectorAll('.pm-pe-choice[data-k=chassis]')].map((b) => [b.dataset.v, b.textContent])"
    pressed = "[...document.querySelectorAll('.pm-pe-choice[data-k=chassis][aria-pressed=true]')].map((b) => b.dataset.v)"
    pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))  # "Discard the changes?"

    # the ports of a panel in the order they are drawn in, and its chassis
    order = "(sel) => [...document.querySelectorAll(sel + ' .pm-port')].map((g) => +g.dataset.ifindex)"
    drawn = "(sel) => document.querySelectorAll(sel + ' .pm-chassis:not(.pm-chassis-off)').length"

    async def as_card(hostid):
        card = f'.pm-card[data-hostid="{hostid}"] .pm-panel'
        assert await pg.evaluate(order, preview) == await pg.evaluate(order, card)
        assert await pg.evaluate(drawn, preview) == await pg.evaluate(drawn, card) == 1

    async def choose(v):
        await all_groups(pg)
        await pg.click(f'.pm-pe-choice[data-k=chassis][data-v={v}]')

    # core-sw01 (Gi1/0/1 - 24, Te1/1/1 - 4: the ports of one stack member), without a layout: the editor starts with
    # the panel as it is drawn; no choice of chassis, as there is one member
    await pg.click('.pm-card[data-hostid="10101"] .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    await as_card('10101')
    assert await pg.evaluate(names) == ['対象', '段', 'Nポートごとに隙間'] and await pg.evaluate(buttons) == []
    # the uplinks on a chassis of their own (the first group starts one anyway: nothing to choose, no row "Chassis")
    await select_group(pg, 0)
    assert await pg.evaluate(SELECTED) == ['Gi1/0/1 – 24'] and await pg.evaluate(starts) is None
    assert await pg.evaluate(names) == ['対象', 'ラベル', '段', 'Nポートごとに隙間']
    await select_group(pg, 1)
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 4'] and await pg.evaluate(starts) is False
    assert await pg.evaluate(names) == ['対象', 'ラベル', '段', 'Nポートごとに隙間', '筐体']
    assert (await pg.inner_text(f'{opts} .pm-pe-break')).strip() == 'このグループから新しい筐体にする'
    await pg.check(f'{opts} [data-k=break]')
    assert await pg.evaluate(chassis) == 2 and await pg.evaluate(starts) is True
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-opts [data-k=break]')")
    # dragged before the first group: into its chassis, which is the only one then
    await drag_group(pg, 1, 0, False)
    assert await pg.evaluate(GROUPS, '10101') == ['Te1/1/1 – 4', 'Gi1/0/1 – 24'] and await pg.evaluate(chassis) == 1
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 4'] and await pg.evaluate(starts) is None
    # two chassis again; the first group dragged onto the other one: into its chassis, which is the only one then
    await select_group(pg, 1)
    await pg.check(f'{opts} [data-k=break]')
    assert await pg.evaluate(chassis) == 2
    await drag_group(pg, 0, 1, True)
    assert await pg.evaluate(GROUPS, '10101') == ['Gi1/0/1 – 24', 'Te1/1/1 – 4'] and await pg.evaluate(chassis) == 1
    await pg.click('.pm-pe-foot [data-act=cancel]')
    assert await pg.locator('.pm-pe').count() == 0

    # access-sw02 as a stack of two members (Gi1/0/1 - 24, Te1/1/1 - 2 and the same of member 2), edge-sw01 with ports
    # without a unit number (ether1 - 8)
    await pg.evaluate("""(() => {
        DEMO.hosts.find((h) => h.hostid === '10105').ports.forEach((p) => { p.name = p.name.replace('Gi0/', 'ether'); });
        DEMO.hosts.find((h) => h.hostid === '10104').ports.forEach((p) => {
            const m = /^(Gi1\\/0\\/|Te1\\/1\\/)(\\d+)$/.exec(p.name);
            if (!m) return;
            const half = m[1][0] === 'G' ? 24 : 2;
            if (+m[2] > half) p.name = m[1].replace('1', '2') + (+m[2] - half);
        });
        localStorage.removeItem('linklens.panels.demo');
        LinkLens.init(document.getElementById('app'), {demoData: DEMO, i18n: I18N, lang: LANG,
            edition: Q.get('edition') || 'pro', can_edit_layout: true, can_edit_panels: true});
    })()""")
    await pg.wait_for_timeout(400)

    async def groups():
        return await pg.evaluate(GROUPS, '10104')
    # the stack without a layout: the editor starts with the panel as it is drawn: one chassis, every group named
    await pg.click('.pm-card[data-hostid="10104"] .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    await as_card('10104')
    assert await pg.evaluate(names) == ['対象', '段', 'Nポートごとに隙間', '筐体']
    assert await pg.evaluate(buttons) == [['one', '1つにまとめる'], ['unit', 'スタックメンバーまたはスロットごとに分ける']]
    assert await pg.evaluate(pressed) == ['one'] and await pg.evaluate(SELECTED) == []
    assert await groups() == ['Gi1/0/1 – 24', 'Gi2/0/1 – 24', 'Te1/1/1 – 2', 'Te2/1/1 – 2']
    # a group selected: the choice is of all groups, not there; whether the group starts a chassis instead
    await select_group(pg, 3)
    assert await pg.evaluate(SELECTED) == ['Te2/1/1 – 2']
    assert await pg.evaluate(buttons) == [] and await pg.evaluate(starts) is False
    # one per member, with one click: each member on a chassis, with the same groups
    await choose('unit')
    assert await pg.evaluate(pressed) == ['unit'] and await pg.evaluate(chassis) == 2
    by_member = ['Gi1/0/1 – 24', 'Te1/1/1 – 2', 'Gi2/0/1 – 24', 'Te2/1/1 – 2']
    assert await groups() == by_member
    assert await pg.evaluate(SELECTED) == [] and await pg.locator(f'{preview} .pm-grp-sel').count() == 0
    assert await pg.evaluate("document.activeElement === document.querySelector('.pm-pe-choice[data-v=unit]')")
    # a group selected: the one of every member (its settings are those of all of them)
    await select_group(pg, 1, nth=1)
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 2 ×2'] and await pg.locator(f'{preview} .pm-grp-sel').count() == 2
    # the uplinks of each member on a chassis of their own: for all groups, neither choice is pressed
    await pg.check(f'{opts} [data-k=break]')
    assert await pg.evaluate(chassis) == 4
    await all_groups(pg)
    assert len(await pg.evaluate(buttons)) == 2 and await pg.evaluate(pressed) == []
    # one chassis again: no group starts one; the members follow each other
    await choose('one')
    assert await pg.evaluate(pressed) == ['one'] and await pg.evaluate(chassis) == 1
    await select_group(pg, 1, nth=1)
    assert await pg.evaluate(starts) is False and await groups() == by_member
    # the uplinks of member 2 dragged before the ports of that member: those of every member go before its ports
    # (both are pale meanwhile)
    pale = "(sel) => document.querySelectorAll('.pm-pe-preview ' + sel + '.pm-grp-moved').length"

    async def pale_is(sel, n):
        assert await pg.evaluate(pale, sel) == n, await pg.evaluate(pale, sel)
    await drag_group(pg, 1, 0, False, nth=1, onto_nth=1, check=lambda: pale_is('.pm-grp', 2))
    assert await groups() == ['Te1/1/1 – 2', 'Gi1/0/1 – 24', 'Te2/1/1 – 2', 'Gi2/0/1 – 24'], await groups()
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 2 ×2']
    # one per member again: the first group has nothing to choose about its chassis
    await choose('unit')
    await select_group(pg, 0)
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 2 ×2']
    assert await pg.evaluate(chassis) == 2 and await pg.evaluate(starts) is None
    # The uplinks of member 2 dragged onto a group of member 1: they go there by themselves (they alone are pale),
    # into its chassis; the members have groups of their own from then on
    await drag_group(pg, 0, 1, True, nth=1, onto_nth=0, check=lambda: pale_is('.pm-grp', 1))
    assert await groups() == ['Te1/1/1 – 2', 'Gi1/0/1 – 24', 'Te2/1/1 – 2', 'Gi2/0/1 – 24'], await groups()
    in_chassis = "[...document.querySelectorAll('.pm-pe-preview .pm-chassis:not(.pm-chassis-off)')].map((c) => +c.getAttribute('y'))"
    group_y = "[...document.querySelectorAll('.pm-pe-preview .pm-grp-box')].map((b) => +b.getAttribute('y'))"
    tops, ys = await pg.evaluate(in_chassis), await pg.evaluate(group_y)
    assert len(tops) == 2 and [sum(1 for t in tops if y > t) for y in ys] == [1, 1, 1, 2], (tops, ys)
    assert await pg.evaluate(SELECTED) == ['Te2/1/1 – 2'] and await pg.locator(f'{preview} .pm-grp-sel').count() == 1
    await pg.click('.pm-pe-foot [data-act=cancel]')
    assert await pg.locator('.pm-pe').count() == 0

    # the same with ports: within their member, the ports of every member go (8 are pale); onto a group of another
    # member, those of the member pressed only (10)
    await pg.click('.pm-card[data-hostid="10104"] .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    await choose('unit')
    assert await groups() == by_member
    await drag_port(pg, '10104', 'Gi1/0/21', 1, True, check=lambda: pale_is('.pm-port', 8))
    assert await groups() == ['Gi1/0/1 – 20', 'Te1/1/1 – 2', 'Gi1/0/21 – 24',
                              'Gi2/0/1 – 20', 'Te2/1/1 – 2', 'Gi2/0/21 – 24'], await groups()
    await drag_port(pg, '10104', 'Gi1/0/11', 1, False, onto_nth=1, check=lambda: pale_is('.pm-port', 10))
    assert await groups() == ['Gi1/0/1 – 10', 'Te1/1/1 – 2', 'Gi1/0/21 – 24',
                              'Gi2/0/1 – 20', 'Gi1/0/11 – 20', 'Te2/1/1 – 2', 'Gi2/0/21 – 24'], await groups()
    assert await pg.evaluate(chassis) == 2 and await pg.evaluate(SELECTED) == ['Gi1/0/11 – 20']
    await pg.click('.pm-pe-foot [data-act=cancel]')
    assert await pg.locator('.pm-pe').count() == 0

    # ports without unit numbers: no choice of chassis; one group: it cannot be moved, nor start a chassis
    await pg.click('.pm-card[data-hostid="10105"] .pm-panel-edit button')
    await pg.wait_for_timeout(150)
    await as_card('10105')
    assert await pg.evaluate(names) == ['対象', '段', 'Nポートごとに隙間'] and await pg.evaluate(buttons) == []
    assert await pg.evaluate(GROUPS, '10105') == ['ether1 – 8']
    await select_group(pg, 0)
    assert await pg.evaluate(SELECTED) == ['ether1 – 8'] and await pg.evaluate(starts) is None
    assert await pg.evaluate(names) == ['対象', 'ラベル', '段', 'Nポートごとに隙間']
    assert await pg.evaluate(chassis) == 1

    # the definitions the editor makes of a stack of two members and of one member, and their chassis
    got = await pg.evaluate("""(() => {
        const T = LinkLensPanelEdit._test, ports = [], single = [];
        [1, 2].forEach((m) => { for (let i = 1; i <= 8; i++) ports.push({name: `Gi${m}/0/${i}`}); });
        [1, 2].forEach((m) => ports.push({name: `Te${m}/1/1`}));
        for (let i = 1; i <= 8; i++) single.push({name: `Gi1/0/${i}`});
        single.push({name: 'Te1/1/1'});
        const plan = (def) => LinkLensPanel.resolve(ports, def).chassis.map((c) => [c.unit, c.blocks.map((b) => b.key)]);
        const blocks = (def) => T.savedDef(def).blocks;
        const named = (...b) => ({rows: 2, order: 'alt', units: false, hidden: [], blocks: b});
        // without a stored one: as the ports are drawn without a definition
        const start = T.startDef(null, ports), out = {start: T.savedDef(start), startPlan: plan(start), auto: plan(null)};
        out.single = T.savedDef(T.startDef(null, single));
        out.startChassis = T.chassisOf(start);
        // one per unit: the groups of one unit, repeated, the first one starting a chassis
        const each = T.withChassis(start, 'unit', ports);
        out.each = [T.savedDef(each), plan(each), T.chassisOf(each)];
        each.blocks[1].break = true;
        out.uplinks = [plan(each), T.chassisOf(each)];
        const one = T.withChassis(each, 'one', ports);
        out.one = [blocks(one), plan(one), T.chassisOf(one)];
        // a stored definition with every group named: one per unit when the groups are in the order of their units and
        // those of another unit start a chassis
        out.stored = [
            named({match: 'Gi1/0/'}, {match: 'Te1/1/'}, {match: 'Gi2/0/', break: true}, {match: 'Te2/1/'}),
            named({match: 'Gi2/0/'}, {match: 'Gi1/0/', break: true}),
            named({match: 'Gi1/0/'}, {match: 'Gi2/0/'}, {match: 'Te1/1/', break: true})].map(T.chassisOf);
        // the groups of every unit as those of one: what they have, a chassis where one of them starts one, the
        // hidden ports of every unit
        const mixed = named({match: 'Gi1/0/', split: 4}, {match: 'Gi2/0/', break: true}, {match: 'Te1/1/'}, {match: 'Te2/1/'});
        mixed.hidden = ['Gi2/0/3'];
        out.repeated = T.savedDef(T.repeated(mixed, ports));
        // the groups of the first unit first, then those only a later unit has
        out.later = T.savedDef(T.repeated(named({match: 'Fo2/1/'}, {match: 'Gi1/0/'}, {match: 'Gi2/0/'}, {match: 'Te2/1/'},
            {match: 'Te1/1/'}), ports)).blocks;
        // a group moved next to another one: into its chassis; the others stay in theirs (an empty chassis is gone)
        const abc = () => named({match: 'a'}, {match: 'b', break: true}, {match: 'c'});
        const moved = (def, ...args) => [T.moveBlock(def, ...args), blocks(def)];
        out.moves = [moved(abc(), 2, 0, true), moved(abc(), 0, 2, false), moved(abc(), 1, 1, true),
            moved(named({match: 'a'}, {match: 'b', break: true}), 1, 0, false),
            // with units: whether each unit starts a chassis stays with the first place
            moved(Object.assign(named({match: 'g{m}/', break: true}, {match: 't{m}/'}), {units: true}), 1, 0, false)];
        // The rows and the gap of all groups: those every group has ('' and null when they differ); set for all
        // groups, no group keeps its own; set for one group, the rows of the definition are not said again
        const shared = (def) => [T.sharedArrangement(def), T.sharedGap(def)];
        const set = Object.assign(named({match: 'a', split: 4}, {match: 'b', rows: 1, order: 'alt'}, {match: 'c'}), {order: 'half'});
        out.shared = [shared(named()), shared(named({match: 'a'}, {match: 'b', rows: 2, order: 'alt'})), shared(set)];
        T.setArrangementAt(set, 2, '2half');
        T.setArrangementAt(set, 0, '1');
        T.setGapAt(set, 1, 8);
        out.shared.push(blocks(set), shared(set));
        T.setArrangementAt(set, null, '1');
        T.setGapAt(set, null, 6);
        out.shared.push(T.savedDef(set), shared(set));
        T.setGapAt(set, null, 0);
        out.shared.push(blocks(set), shared(set));
        return out;
    })()""")
    all_named = [{'match': 'Gi1/0/'}, {'match': 'Gi2/0/'}, {'match': 'Te1/1/'}, {'match': 'Te2/1/'}]
    assert got['start'] == {'rows': 2, 'order': 'alt', 'units': False, 'hidden': [], 'blocks': all_named}, got['start']
    assert got['startPlan'] == got['auto'] == [[None, ['Gi1/0/', 'Gi2/0/', 'Te1/1/', 'Te2/1/']]], got['startPlan']
    assert got['single'] == {'rows': 2, 'order': 'alt', 'units': True, 'hidden': [], 'blocks': [
        {'match': 'Gi{m}/0/'}, {'match': 'Te{m}/1/'}]}, got['single']
    assert got['startChassis'] == 'one'
    assert got['each'] == [
        {'rows': 2, 'order': 'alt', 'units': True, 'hidden': [], 'blocks': [{'match': 'Gi{m}/0/', 'break': True}, {'match': 'Te{m}/1/'}]},
        [['1', ['Gi1/0/', 'Te1/1/']], ['2', ['Gi2/0/', 'Te2/1/']]], 'unit'], got['each']
    assert got['uplinks'] == [[['1', ['Gi1/0/']], ['1', ['Te1/1/']], ['2', ['Gi2/0/']], ['2', ['Te2/1/']]], 'custom'], got['uplinks']
    assert got['one'] == [[{'match': 'Gi{m}/0/'}, {'match': 'Te{m}/1/'}],
                          [[None, ['Gi1/0/', 'Te1/1/', 'Gi2/0/', 'Te2/1/']]], 'one'], got['one']
    assert got['stored'] == ['unit', 'custom', 'custom'], got['stored']
    assert got['repeated'] == {'rows': 2, 'order': 'alt', 'units': True, 'hidden': ['Gi{m}/0/3'], 'blocks': [
        {'match': 'Gi{m}/0/', 'split': 4, 'break': True}, {'match': 'Te{m}/1/'}]}, got['repeated']
    assert got['later'] == [{'match': 'Gi{m}/0/'}, {'match': 'Te{m}/1/'}, {'match': 'Fo{m}/1/'}], got['later']
    a, b, c, bb = {'match': 'a'}, {'match': 'b'}, {'match': 'c'}, {'match': 'b', 'break': True}
    assert got['moves'] == [[1, [a, c, bb]], [1, [b, a, c]], [-1, [a, bb, c]], [0, [b, a]],
                            [0, [{'match': 't{m}/', 'break': True}, {'match': 'g{m}/'}]]], got['moves']
    assert got['shared'] == [
        ['2alt', 0], ['2alt', 0], ['', None],
        [{'match': 'a', 'rows': 1, 'order': 'alt', 'split': 4}, {'match': 'b', 'rows': 1, 'order': 'alt', 'split': 8}, c], ['', None],
        {'rows': 1, 'order': 'alt', 'units': False, 'hidden': [], 'blocks': [
            {'match': 'a', 'split': 6}, {'match': 'b', 'split': 6}, {'match': 'c', 'split': 6}]}, ['1', 6],
        [a, b, c], ['1', 0]], got['shared']
    assert not errs, errs
    await ctx.close()


async def panel_edges(b, edition=''):
    """The editor of the front panel layouts where it is easy to get wrong: the keys of the dialog when the focus is
    on none of its controls, a group pressed and let go beside the panel, the choice of the chassis on a single switch
    whose model has a layout for stacks, and stored layouts that are not as the editor keeps them."""
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP' + edition)
    preview = '.pm-pe-preview'
    answers, asked = [], []   # what the next confirm() is answered with (accepted when none is left)

    def on_dialog(d):
        asked.append(d.message)
        asyncio.ensure_future(d.accept() if not answers or answers.pop(0) else d.dismiss())
    pg.on('dialog', on_dialog)
    focused = "(() => { const a = document.activeElement; return [a.tagName, a.dataset.k || '', a.dataset.v || '']; })()"

    async def open_editor(hostid='10101'):
        await pg.click(f'.pm-card[data-hostid="{hostid}"] .pm-panel-edit button')
        await pg.wait_for_timeout(150)

    # a click on a group leaves the focus on no control of the dialog: Tab goes to its first one, Escape closes it
    await open_editor()
    await select_group(pg, 0)
    assert (await pg.evaluate(focused))[0] == 'BODY'
    await pg.keyboard.press('Tab')
    assert await pg.evaluate(focused) == ['BUTTON', 'scope', 'all']
    await select_group(pg, 1)
    await pg.keyboard.press('Escape')
    assert await pg.locator('.pm-pe').count() == 0 and not asked
    # with a change: asked first; the menu of a port is closed before the dialog
    await open_editor()
    await pg.click('.pm-pe-opts .pm-pe-choice[data-v="1"]')
    await pg.click(f'{preview} .pm-port >> nth=5')
    await pg.wait_for_timeout(80)
    assert await pg.locator('.pm-pe-menu').count() == 1
    await pg.keyboard.press('Escape')
    assert await pg.locator('.pm-pe-menu').count() == 0 and await pg.locator('.pm-pe').count() == 1 and not asked
    answers.append(False)
    await pg.keyboard.press('Escape')
    await pg.wait_for_timeout(80)
    assert asked == ['変更を破棄しますか？'] and await pg.locator('.pm-pe').count() == 1
    await pg.keyboard.press('Escape')
    await pg.wait_for_timeout(80)
    assert len(asked) == 2 and await pg.locator('.pm-pe').count() == 0

    # a group pressed at its edge and let go beside the panel, before it was dragged: nothing is dragged when the
    # pointer comes back, and nothing moves with the next click
    await open_editor()
    before = await pg.evaluate(GROUPS, '10101')
    box = await pg.locator(f'{preview} .pm-grp[data-src="0"] .pm-grp-box').bounding_box()
    panel = await pg.locator(f'{preview} .pm-panel').bounding_box()
    # at the top of its box, less than the 6 px of a drag from a place above the panel
    press, beside = box['y'] + 0.1, box['y'] - 5.7
    under = "([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && !!e.closest('.pm-grp, .pm-panel') && e.getAttribute('class'); }"
    assert await pg.evaluate(under, [box['x'] + 30, press]) == 'pm-grp-box', (box, panel)
    assert await pg.evaluate(under, [box['x'] + 30, beside]) is False, (box, panel)
    await pg.mouse.move(box['x'] + 30, press)
    await pg.mouse.down()
    await pg.mouse.move(box['x'] + 30, beside)
    await pg.mouse.up()
    other = await pg.locator(f'{preview} .pm-grp[data-src="1"] .pm-grp-box').bounding_box()
    await pg.mouse.move(other['x'] + other['width'] * 0.75, other['y'] + 3, steps=5)   # beside its ports
    assert await pg.locator('.pm-grp-dragging, .pm-grp-moved, .pm-grp-drop').count() == 0
    await pg.mouse.down()
    await pg.mouse.up()
    await pg.wait_for_timeout(80)
    assert await pg.evaluate(GROUPS, '10101') == before
    assert await pg.evaluate(SELECTED) == ['Te1/1/1 – 4']
    await pg.keyboard.press('Escape')

    # a single switch whose model has a layout with one chassis per stack member: the choice of the chassis is
    # there, and stays when the other one is chosen
    per_member = {'rows': 2, 'order': 'alt', 'units': True, 'hidden': [], 'blocks': [
        {'match': 'Gi{m}/0/', 'break': True}, {'match': 'Te{m}/1/'}]}
    await pg.evaluate("(d) => localStorage.setItem('linklens.panels.demo', JSON.stringify(d))",
                      {'model\nC9300-24T': per_member})
    await pg.evaluate("LinkLens._test.load()")
    await pg.wait_for_timeout(400)
    await open_editor()
    pressed = "[...document.querySelectorAll('.pm-pe-choice[data-k=chassis]')].map((b) => b.getAttribute('aria-pressed'))"
    assert await pg.evaluate(pressed) == ['false', 'true']
    await pg.click('.pm-pe-choice[data-k=chassis][data-v=one]')
    assert await pg.evaluate(pressed) == ['true', 'false']
    assert await pg.evaluate(focused) == ['BUTTON', 'chassis', 'one']
    await pg.click('.pm-pe-choice[data-k=chassis][data-v=unit]')
    assert await pg.evaluate(pressed) == ['false', 'true']
    await pg.click('.pm-pe-foot [data-act=cancel]')
    await pg.evaluate("localStorage.removeItem('linklens.panels.demo'); LinkLens._test.load()")
    await pg.wait_for_timeout(400)

    got = await pg.evaluate("""(() => {
        const T = LinkLensPanelEdit._test, out = {};
        const ports = (...names) => names.map((name) => ({name}));
        const gi = ports('Gi1/0/1', 'Gi1/0/2', 'Gi1/0/3', 'Gi1/0/4', 'Gi1/0/5', 'Gi1/0/6');
        const groups = (def, p) => LinkLensPanel.resolve(p, def).chassis.map((c) => c.blocks.map((g) =>
            [g.src, g.ports.map((x) => x.name.replace('Gi1/0/', '')).join(' ')]));
        // a stored definition is read in the types of its fields, as the server keeps it: nothing else reaches the
        // page of the dialog
        out.strict = T.normalized({rows: '1', order: 'half', units: 1, hidden: ['Gi1/0/1', 5, '', null], blocks: [
            {match: 'A', from: 1.5, to: '2', label: 5, rows: '2', split: '"><b>', break: 1},
            {match: 'B', label: '  \\u0001x  ', split: 1000, order: 'half'}, {match: 'C', rows: 1, break: true},
            {match: 'D', label: '\\u{1F600}'.repeat(41)}, {label: 'no prefix'}, null, 'E']});
        out.strict.blocks[3].label = [...out.strict.blocks[3].label].length;
        // the first group starts a chassis anyway: its "break" says nothing (without units)
        out.first = [{match: 'A', break: true}, {match: 'B'}].map((b, i, all) =>
            T.chassisOf(T.normalized({blocks: all.slice(i)})));
        // ports that the blocks of a stored definition leave out get a block of their own: every group can be selected
        const partly = T.startDef({blocks: [{match: 'Gi1/0/', from: 1, to: 2}, {match: 'Gi1/0/', from: 3, to: 4}]}, gi);
        out.partly = [T.savedDef(partly).blocks, groups(partly, gi)];
        // split: not at the first port of a group, nor where a port would be in neither part (numbers that are not
        // in their order, a number too long to compare)
        const split = (p, name) => { const def = T.startDef(null, p); return [T.splitAt(def, p, name), T.savedDef(def).blocks]; };
        out.split = [split(gi, 'Gi1/0/4'), split(gi, 'Gi1/0/1'), split(ports('Gi1/0/01', 'Gi1/0/1', 'Gi1/0/2'), 'Gi1/0/1'),
            split(ports('Gi1/0/1', 'Gi1/0/2', 'Gi1/0/12345678901'), 'Gi1/0/2'), split(ports('mgmt'), 'mgmt')];
        // a part joined to the one before it: the groups after it stay on their chassis
        const merged = (blocks, i) => { const def = T.normalized({blocks}); return [T.mergeBefore(def, i), T.savedDef(def).blocks]; };
        out.merged = [
            merged([{match: 'a', to: 4}, {match: 'a', from: 5, break: true}, {match: 'b'}], 1),
            merged([{match: 'a', from: 5}, {match: 'b', break: true}, {match: 'a', to: 4}], 0),
            merged([{match: 'a'}, {match: 'b'}], 1)];
        // The ports from a port on, next to a group ([port, block, after it], one after the other): a group of
        // their own; next to the ports before or after them, ports of that group, which keeps its label and its
        // settings; a whole group with a label stays one; with units, the ports of every unit; a group that cannot
        // be split goes as it is; a port or a block that is not there: nothing
        const moved = (blocks, p, steps, units) => {
            const def = T.startDef({units: !!units, blocks}, p);
            return [steps.map(([name, j, after]) => T.movePortsFrom(def, p, name, j, after)), T.savedDef(def).blocks];
        };
        const sw = ports('Gi1/0/1', 'Gi1/0/2', 'Gi1/0/3', 'Gi1/0/4', 'Gi1/0/5', 'Gi1/0/6', 'Gi1/0/7', 'Gi1/0/8',
            'Te1/1/1', 'Te1/1/2');
        const plain = [{match: 'Gi1/0/'}, {match: 'Te1/1/'}];
        const halves = [{match: 'Gi1/0/', to: 4, label: 'A', split: 2},
            {match: 'Gi1/0/', from: 5, label: 'B', rows: 1, order: 'alt'}, {match: 'Te1/1/', break: true}];
        out.moved = [
            moved(plain, sw, [['Gi1/0/7', 1, true]]),
            moved(plain, sw, [['Gi1/0/7', 1, true], ['Gi1/0/7', 0, true]]),
            moved(plain, sw, [['Gi1/0/5', 0, true], ['Gi1/0/5', 0, false], ['Gi1/0/5', 0, true]]),
            moved(halves, sw, [['Gi1/0/3', 1, false]]),
            moved(halves, sw, [['Gi1/0/5', 2, true], ['Gi1/0/5', 0, true]]),
            moved(halves, sw, [['Gi1/0/7', 2, true], ['Gi1/0/7', 1, true]]),
            moved([{match: 'Gi{m}/0/', break: true}, {match: 'Te{m}/1/'}], ports('Gi1/0/1', 'Gi1/0/2', 'Gi1/0/3',
                'Gi2/0/1', 'Gi2/0/2', 'Gi2/0/3', 'Te1/1/1', 'Te2/1/1'), [['Gi2/0/3', 1, true]], true),
            moved(plain, ports('Gi1/0/1', 'Gi1/0/2', 'Gi1/0/12345678901', 'Te1/1/1'), [['Gi1/0/2', 1, true]]),
            moved(plain, sw, [['nope', 0, true], ['Gi1/0/3', 9, true]])];
        // The definition whose groups are those of one unit, with groups of their own for each unit: the same panel
        // (a block for each group drawn, the hidden ports by their names; the name of a port the device does not
        // have stays). A definition without units is left as it is.
        const slots = ports('Gi0/0', 'Gi1/0/1', 'Gi1/0/2', 'Gi1/0/3', 'Gi1/0/4', 'Gi2/0/1', 'Gi2/0/2', 'Gi2/0/3',
            'Gi2/0/4', 'Te3/0/1', 'Te3/0/2');
        const picture = (def) => {
            const plan = LinkLensPanel.resolve(slots, def);
            return JSON.stringify([plan.hidden.map((p) => p.name), plan.chassis.map((c) => c.blocks.map((g) =>
                [g.label, g.rows, g.order, g.split, g.ports.map((p) => p.name)]))]);
        };
        const perSlot = T.startDef({units: true, hidden: ['Gi{m}/0/4', 'Te3/0/2', 'Gi9/0/1'], blocks: [
            {match: 'Gi{m}/0/', to: 2, break: true, label: 'A', split: 2},
            {match: 'Gi{m}/0/', from: 3, rows: 1, order: 'alt'}, {match: 'Te{m}/0/'}]}, slots);
        const each = T.unrepeated(perSlot, slots);
        out.each = [picture(each) === picture(perSlot), T.unrepeated(each, slots) === each, T.savedDef(each)];
        return out;
    })()""")
    assert got['strict'] == {'rows': 2, 'order': 'half', 'units': False, 'hidden': ['Gi1/0/1'], 'blocks': [
        {'match': 'A'}, {'match': 'B', 'label': 'x', 'rows': 2, 'order': 'half'},
        {'match': 'C', 'rows': 1, 'order': 'alt', 'break': True}, {'match': 'D', 'label': 40}]}, got['strict']
    assert got['first'] == ['one', 'one'], got['first']
    assert got['partly'] == [
        [{'match': 'Gi1/0/', 'from': 1, 'to': 2}, {'match': 'Gi1/0/', 'from': 3, 'to': 4}, {'match': 'Gi1/0/'}],
        [[[0, '1 2'], [1, '3 4'], [2, '5 6']]]], got['partly']
    gi = {'match': 'Gi1/0/'}
    assert got['split'] == [[1, [{'match': 'Gi1/0/', 'to': 3}, {'match': 'Gi1/0/', 'from': 4}]], [-1, [gi]], [-1, [gi]],
                            [-1, [gi]], [-1, [{'match': 'mgmt'}]]], got['split']
    a, b = {'match': 'a'}, {'match': 'b'}
    assert got['merged'] == [[0, [a, {'match': 'b', 'break': True}]], [1, [b, a]], [-1, [a, b]]], got['merged']
    te, te_chassis = {'match': 'Te1/1/'}, {'match': 'Te1/1/', 'break': True}
    half_a = {'match': 'Gi1/0/', 'to': 4, 'label': 'A', 'split': 2}
    half_b = {'match': 'Gi1/0/', 'from': 5, 'label': 'B', 'rows': 1, 'order': 'alt'}
    assert got['moved'] == [
        [[2], [{'match': 'Gi1/0/', 'to': 6}, te, {'match': 'Gi1/0/', 'from': 7}]],
        [[2, 0], [gi, te]],
        [[0, 0, -1], [{'match': 'Gi1/0/', 'from': 5}, {'match': 'Gi1/0/', 'to': 4}, te]],
        [[1], [dict(half_a, to=2), dict(half_b, **{'from': 3}), te_chassis]],
        [[2, 1], [half_a, half_b, te_chassis]],
        [[3, 1], [half_a, half_b, te_chassis]],
        [[2], [{'match': 'Gi{m}/0/', 'to': 2, 'break': True}, {'match': 'Te{m}/1/'}, {'match': 'Gi{m}/0/', 'from': 3}]],
        [[1], [te, gi]],
        [[-1, -1], [gi, te]]], got['moved']
    slot_a, slot_b = {'to': 2, 'label': 'A', 'split': 2, 'break': True}, {'from': 3, 'rows': 1, 'order': 'alt'}
    assert got['each'] == [True, True, {'rows': 2, 'order': 'alt', 'units': False, 'blocks': [
        {'match': 'Gi0/'}, dict(slot_a, match='Gi1/0/'), dict(slot_b, match='Gi1/0/'), dict(slot_a, match='Gi2/0/'),
        dict(slot_b, match='Gi2/0/'), {'match': 'Te3/0/', 'break': True}],
        'hidden': ['Gi1/0/4', 'Gi2/0/4', 'Te3/0/2', 'Gi9/0/1']}], got['each']
    assert not errs, errs
    await ctx.close()


# what "Add to Zabbix" does (Discovery::register())
REGISTER_NOTE = ('Added to Data collection > Hosts with the status "Disabled" (to monitor a host, set its SNMP credentials '
                 'or other settings if needed and enable it).')


async def discover_register(b):
    """Network devices not in Zabbix, for a user who may add hosts: one line above the list says what "Add to Zabbix"
    does and has the button at its right end. It does not say how many devices there are, and it is not shown while
    the list has none."""
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='report')
    await pg.evaluate("LinkLens.init(document.getElementById('app'), {demoData: DEMO, i18n: I18N, lang: 'en_US',"
                      " edition: 'free', can_edit_hosts: true})")
    await pg.wait_for_timeout(400)
    await pg.click('.pm-tabs button[data-tab=report]')
    await pg.click('.pm-views button[data-view=discover]')
    await pg.wait_for_timeout(400)
    disc = pg.locator('.pm-find-discover')
    bar, add = disc.locator('.pm-info-bar'), disc.locator('.pm-info-bar button')
    assert await disc.locator('tbody input[data-ip]').count() == 4
    assert await bar.count() == 1 and await bar.is_visible()
    parts = await bar.evaluate("(e) => [...e.children].map((c) => [c.tagName, c.textContent])")
    assert parts == [['SPAN', REGISTER_NOTE], ['BUTTON', 'Add to Zabbix']], parts
    assert ' devices' not in await disc.inner_text(), 'not how many devices'
    assert await disc.locator('.pm-find-msg').count() == 0, 'the note is in the line of the button only'
    # one line of text, as high as the line above the other lists, the button at its right end
    box = await bar.evaluate("""(e) => { const r = e.getBoundingClientRect(), t = e.children[0].getBoundingClientRect(),
        k = e.children[1].getBoundingClientRect();
        return [r.height, t.height, r.right - k.right, k.top > r.top && k.bottom < r.bottom].map((v) => +v); }""")
    assert [round(v) for v in box] == [32, 16, 13, 1], box
    # the button works once a device is checked
    assert await add.is_disabled()
    await disc.locator('tbody input[data-ip]').first.check()
    assert await add.is_enabled()
    # nothing to add: no line
    await pg.fill('.pm-query', 'zz-none')
    await pg.wait_for_timeout(600)
    assert 'No such devices.' in await disc.inner_text() and not await bar.is_visible()
    await pg.fill('.pm-query', '')
    await pg.wait_for_timeout(600)
    assert await bar.is_visible() and await add.is_disabled()
    # "Add to Zabbix" is sent once: the button stays off while its request runs, also when a box is changed then
    await pg.evaluate("""() => { window.posted = []; window.confirm = (text) => { window.asked = text; return true; };
        window.fetch = (url, o) => { window.posted.push(o.body.getAll('ips[]'));
            return new Promise((ok) => setTimeout(() => ok(new Response('{"created": [], "errors": []}')), 300)); }; }""")
    boxes = disc.locator('tbody input[data-ip]')
    await boxes.nth(0).check()
    await boxes.nth(1).check()
    await add.click()
    await pg.wait_for_timeout(50)
    await boxes.nth(1).uncheck()
    assert await add.is_disabled(), 'the button works again while its request runs'
    await pg.wait_for_timeout(600)
    sent = await pg.evaluate('[window.asked, window.posted.length, window.posted[0].length]')
    assert sent == ['Create 2 hosts in Zabbix?', 1, 2], sent
    assert 'Created 0 hosts.' in await disc.inner_text() and await add.is_disabled()
    # at most 100 hosts in one request (Discovery::REGISTER_MAX): the confirmation says how many are sent, the other
    # devices stay checked for the next one
    await pg.evaluate("""() => { const d = LinkLens._test.demo(), answer = d.discover.bind(d);
        d.discover = (p) => { const a = answer(p); return Object.assign({}, a, {rows: Array.from({length: 120}, (x, i) =>
            Object.assign({}, a.rows[0], {ip: '10.7.' + Math.floor(i / 100) + '.' + (i % 100 + 1), name: 'sw-' + i}))}); }; }""")
    await pg.click('.pm-toolbar > button.pm-btn')
    await pg.wait_for_timeout(400)
    assert await boxes.count() == 120
    await disc.evaluate("(e) => e.querySelectorAll('tbody input[data-ip]').forEach((c) => c.click())")
    await add.click()
    await pg.wait_for_timeout(700)
    sent = await pg.evaluate('[window.asked, window.posted.length, window.posted[1].length, window.posted[1][99]]')
    assert sent == ['Create 100 hosts in Zabbix?', 2, 100, '10.7.0.100'], sent
    left = await disc.evaluate("(e) => [...e.querySelectorAll('tbody input[data-ip]:checked')].map((c) => c.dataset.ip)")
    assert len(left) == 20 and left[0] == '10.7.1.1' and await add.is_enabled(), left
    # the list asked again after hosts were added: its answer is dropped when the view was drawn again meanwhile (the
    # button Refresh, whose answer is the newer one)
    await pg.evaluate("""() => { const d = LinkLens._test.demo(), answer = d.discover.bind(d); let n = 0;
        d.discover = (p) => new Promise((ok) => { const k = ++n; setTimeout(() => {
            const a = answer(p); ok(k === 1 ? Object.assign({}, a, {rows: a.rows.slice(0, 1)}) : a); }, k === 1 ? 700 : 50); }); }""")
    await add.click()
    await pg.wait_for_timeout(450)
    await pg.click('.pm-toolbar > button.pm-btn')
    await pg.wait_for_timeout(1000)
    assert await boxes.count() == 120
    assert await pg.evaluate('LinkLens._test.S.find.disc.rows.length') == 120, 'the late answer of a list no longer shown'
    # an error answer without messages: its title is shown; the button works again for the devices still checked
    await pg.evaluate("""() => { window.fetch = () => Promise.resolve(new Response(
        '{"error": {"title": "Cannot add hosts", "messages": []}}')); }""")
    await boxes.nth(0).check()
    await add.click()
    await pg.wait_for_timeout(200)
    assert await disc.locator('.pm-find-result .pm-error').inner_text() == 'Error: Cannot add hosts'
    assert await add.is_enabled() and await boxes.nth(0).is_checked()
    assert not errs, errs
    await ctx.close()


async def free_notice(b):
    """Free edition: the notice in English, product page link (Edition::PRO_URL): https only."""
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='list')
    init = "(u) => LinkLens.init(document.getElementById('app'), {demoData: DEMO, i18n: I18N, lang: 'en_US', edition: 'free', pro_url: u})"
    await pg.evaluate(init, 'https://example.com/linklens-pro')
    await pg.wait_for_timeout(300)
    await pro_button(pg)
    text = await pg.inner_text('.pm-pro')
    assert 'This feature is available in LinkLens Pro.' in text
    assert 'Zabbix map generation, JSON export and import of map layouts' in text, text
    assert 'cabling change history' in text, text
    assert await pg.get_attribute('.pm-pro a', 'href') == 'https://example.com/linklens-pro'
    assert await pg.inner_text('.pm-pro a') == 'Learn more about LinkLens Pro'
    await pg.evaluate(init, 'javascript:alert(1)')
    await pg.wait_for_timeout(300)
    await pro_button(pg)
    assert await pg.locator('.pm-pro').count() == 1
    assert await pg.locator('.pm-pro a').count() == 0
    assert not errs, errs
    await ctx.close()


async def viewer_only(b):
    """Map viewer only: the demo page without linklens_map_edit.js and its parts (linklens_map_edit_*.js)."""
    edit_js = r'<script src="../../module/LinkLens/assets/js/linklens_map_edit(?:_[a-z]+)?\.js"></script>\n'
    html = open(os.path.join(H, 'demo/index.html'), encoding='utf-8').read()
    html, found = re.subn(edit_js, '', html)
    assert found == 9, found
    viewer = os.path.join(H, 'demo/_viewer_only.html')
    with open(viewer, 'w', encoding='utf-8') as f:
        f.write(html)
    try:
        ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP', tab='topology', page='file://' + viewer)
    finally:
        os.remove(viewer)
    assert await pg.evaluate("typeof LinkLensMap._test.ed") == 'undefined', 'editor not loaded'
    assert await pg.locator('.pmx-stage').count() == 1
    assert await pg.locator('.pmx-node').count() > 10
    assert await pg.locator('.pmx-link').count() > 10
    # viewer controls only: no layouts, editing, image / JSON export
    assert await pg.locator('.pmx-zoom [data-z=fit]').count() == 1
    for a in ('pick', 'save', 'edit', 'png', 'more'):
        assert await pg.locator(f'[data-a={a}]').count() == 0, a
    assert await pg.locator('.pmx-bar2').count() == 0
    assert 'ホイールで拡大縮小' in await pg.inner_text('.pmx-hint')
    # display settings (popover of the "Display" button)
    assert await pg.locator('.pmx-port').count() > 0
    await pg.click('[data-a=view]')
    await pg.wait_for_timeout(100)
    await pg.click('label:has(input[data-s=ports])')
    await pg.wait_for_timeout(100)
    assert await pg.locator('.pmx-port').count() == 0
    pills = "[...document.querySelectorAll('.pmx-pilltxt')].map(e=>e.textContent)"
    assert any('bps' in t for t in await pg.evaluate(pills))
    await pg.select_option('[data-a=label]', 'util')
    await pg.wait_for_timeout(100)
    assert any(t.endswith('%') for t in await pg.evaluate(pills))
    # zoom, pan
    zoom = "document.querySelector('.pmx-world').getAttribute('transform')"
    before = await pg.evaluate(zoom)
    await pg.click('.pmx-zoom [data-z=in]')
    assert await pg.evaluate(zoom) != before
    sb = await (await pg.query_selector('.pmx-stage')).bounding_box()
    before = await pg.evaluate(zoom)
    await pg.mouse.move(sb['x'] + 20, sb['y'] + 20)
    await pg.mouse.down()
    await pg.mouse.move(sb['x'] + 120, sb['y'] + 80, steps=5)
    await pg.mouse.up()
    assert await pg.evaluate(zoom) != before, 'pan'
    await pg.click('.pmx-zoom [data-z=fit]')
    await pg.wait_for_timeout(100)
    # a click on a managed device keeps its tooltip open; its button opens the front panel
    await pg.click('.pmx-node.pmx-in >> nth=0')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-tip-pinned').count() == 1, 'tooltip kept open'
    await pg.click('.pm-tip-pinned .pm-tip-actions button')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-tip-pinned').count() == 0, 'tooltip closed'
    assert await pg.locator('.pm-tabs button[data-tab=face].active').count() == 1, 'front panel tab'
    assert await pg.locator('.pm-port').count() > 0, 'front panel'
    assert await pg.locator('.pmx-stage').count() == 0
    assert not errs, errs
    await ctx.close()


# the demo answers at once; a view answered after ms milliseconds instead (the first n answers)
SLOW = """([view, delays]) => { const d = LinkLens._test.demo(), answer = d[view].bind(d); let n = 0;
    d[view] = (p) => new Promise((ok) => setTimeout(() => ok(answer(p)), delays[Math.min(n++, delays.length - 1)])); }"""
# the port list: the header marked as sorted, the first rows shown and the first rows of the data
LIST = """(() => { const S = LinkLens._test.S, cell = (r, i) => r.cells[i].textContent;
    return {mark: [...document.querySelectorAll('.pm-list th')].map((t) => t.textContent).filter((t) => /[▲▼]/.test(t)),
        shown: [...document.querySelectorAll('.pm-list tbody tr')].slice(0, 5).map((r) => cell(r, 0) + '|' + cell(r, 1)),
        data: S.listData.rows.slice(0, 5).map((r) => r.host + '|' + r.port)}; })()"""


async def page_state(b):
    """What the browser stored and answers that arrive in another order do not break the page."""
    # stored values that are no tab, no list of devices and no refresh period offered
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='constructor')
    assert await pg.locator('.pm-tabs button[data-tab=face].active').count() == 1, 'a stored tab that is none'
    await pg.evaluate("""localStorage.setItem('linklens.conn.hosts', '{"hasOwnProperty":1}');
        localStorage.setItem('linklens.refresh', '2')""")
    await pg.reload()
    await pg.wait_for_timeout(500)
    assert await pg.locator('.pm-card').count() > 0, 'front panel with odd stored connection lists'
    assert await pg.evaluate("[LinkLens._test.S.refresh, document.querySelector('select.pm-refresh').value]") == [60, '60']
    assert not errs, errs
    await ctx.close()

    # a column sorted while a refresh is on its way: the refresh draws the tab again, the sorted rows come after it
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='list')
    await pg.evaluate("localStorage.setItem('linklens.refresh', '0')")
    await pg.reload()
    await pg.wait_for_timeout(500)
    await pg.evaluate(SLOW, ['summary', [300]])
    await pg.evaluate(SLOW, ['list', [50, 700]])
    await pg.evaluate('LinkLens._test.load()')
    await pg.wait_for_timeout(30)
    await pg.click('.pm-list th[data-sort=port]')
    await pg.wait_for_timeout(1200)
    st = await pg.evaluate(LIST)
    assert len(st['mark']) == 1 and st['shown'] == st['data'], st
    assert not errs, errs

    # the devices not in Zabbix: the button Refresh asks them again and draws them; of two answers the newer one stays
    await pg.click('.pm-tabs button[data-tab=report]')
    await pg.wait_for_timeout(300)
    rows = "document.querySelectorAll('.pm-find-discover tbody tr').length"
    assert await pg.evaluate(rows) > 1
    await pg.evaluate("""() => { const d = LinkLens._test.demo(), answer = d.discover.bind(d); let n = 0;
        d.discover = (p) => new Promise((ok) => { const k = ++n; setTimeout(() => {
            const a = answer(p); ok(k === 1 ? a : Object.assign({}, a, {rows: a.rows.slice(0, 1)})); }, k === 1 ? 600 : 50); }); }""")
    await pg.click('.pm-toolbar > button.pm-btn')
    await pg.wait_for_timeout(20)
    await pg.click('.pm-toolbar > button.pm-btn')
    await pg.wait_for_timeout(1000)
    assert await pg.evaluate(rows) == 1 and await pg.evaluate('LinkLens._test.S.find.disc.rows.length') == 1
    assert not errs, errs

    # a text being composed (IME) in a field of the tab: a refresh leaves the tab as it is until the text is entered
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.wait_for_timeout(300)
    await pg.evaluate("""() => { const t = document.createElement('textarea'); t.id = 'composed';
        document.querySelector('.pm-body').appendChild(t); t.focus();
        t.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true})); return LinkLens._test.load(); }""")
    await pg.wait_for_timeout(300)
    assert await pg.locator('#composed').count() == 1, 'tab built again under a text being composed'
    await pg.evaluate("document.getElementById('composed').dispatchEvent(new CompositionEvent('compositionend', {bubbles: true}))")
    await pg.wait_for_timeout(300)
    assert await pg.locator('#composed').count() == 0 and await pg.locator('.pm-list tbody tr').count() > 0
    assert not errs, errs

    # a field of the tab the user is typing in (a date half typed has no value yet): the automatic refresh leaves the
    # tab as it is, and builds it once the field is left; a field that only has the focus does not hold it up
    typed = """() => { const t = document.createElement('input'); t.type = 'date'; t.id = 'typed';
        document.querySelector('.pm-body').appendChild(t); t.focus(); return t; }"""
    await pg.evaluate('(' + typed + ")().dispatchEvent(new KeyboardEvent('keydown', {key: '2', bubbles: true}))")
    await pg.evaluate('LinkLens._test.load()')
    await pg.wait_for_timeout(300)
    assert await pg.locator('#typed').count() == 1, 'tab built again under a field being typed in'
    await pg.evaluate("document.getElementById('typed').blur()")
    await pg.wait_for_timeout(300)
    assert await pg.locator('#typed').count() == 0 and await pg.locator('.pm-list tbody tr').count() > 0
    await pg.evaluate('(' + typed + ')()')
    await pg.evaluate('LinkLens._test.load()')
    await pg.wait_for_timeout(300)
    assert await pg.locator('#typed').count() == 0, 'refresh held up by a field that only has the focus'
    # the control the user goes to from the field (the button of its form): the refresh held up does not build the
    # tab again under the pointer between its press and its release, nor under the focus that Tab moved there
    form = """(tag) => { const t = document.createElement('input'); t.id = 'typed';
        const b = document.createElement(tag); b.id = 'go'; b.textContent = 'go'; window.gone = 0;
        b.onclick = () => { window.gone++; };
        document.querySelector('.pm-body').append(t, b); t.focus(); }"""

    async def typed_over_a_refresh(tag):
        await pg.evaluate(form, tag)
        await pg.keyboard.type('ab')
        await pg.evaluate('LinkLens._test.load()')
        await pg.wait_for_timeout(300)
        assert await pg.input_value('#typed') == 'ab', 'tab built again under a field being typed in'

    async def press(selector):
        box = await pg.locator(selector).bounding_box()
        await pg.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        await pg.mouse.down()
        await pg.wait_for_timeout(120)
        await pg.mouse.up()
        await pg.wait_for_timeout(50)

    await typed_over_a_refresh('button')
    await press('#go')
    assert await pg.evaluate('window.gone') == 1, 'the click after typing was lost to the refresh'
    await pg.evaluate("document.getElementById('go').blur()")
    await pg.wait_for_timeout(300)
    assert await pg.locator('#go').count() == 0, 'the refresh held up did not come when the button was left'
    # an element that does not take the focus (as a button in Safari)
    await typed_over_a_refresh('span')
    await press('#go')
    assert await pg.evaluate('window.gone') == 1, 'the click on an element without focus was lost to the refresh'
    await pg.wait_for_timeout(300)
    assert await pg.locator('#go').count() == 0, 'the refresh held up did not come after the click'
    # the press that is down when the field has been left alone long enough (TYPING_IDLE_MS)
    await typed_over_a_refresh('span')
    await pg.evaluate('LinkLens._test.S.typedAt = Date.now() - 13000')  # 2 s of the wait are left
    await pg.evaluate('LinkLens._test.load()')
    left = await pg.evaluate('LinkLens._test.S.typedAt + 15000 - Date.now()')
    assert left > 300, left
    box = await pg.locator('#go').bounding_box()
    await pg.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    await pg.mouse.down()
    await pg.wait_for_timeout(left + 400)
    assert await pg.locator('#go').count() == 1, 'tab built again under a pointer that is down'
    await pg.mouse.up()
    await pg.wait_for_timeout(50)
    assert await pg.evaluate('window.gone') == 1, 'the click of a press over the end of the wait was lost'
    await pg.wait_for_timeout(600)
    assert await pg.locator('#go').count() == 0, 'the refresh held up did not come after the press'
    # a text composed while the window was left: the refresh comes when the window has the focus again
    await pg.evaluate("""() => { const t = document.createElement('textarea'); t.id = 'composed';
        document.querySelector('.pm-body').appendChild(t); t.focus();
        t.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}));
        document.hasFocus = () => false; return LinkLens._test.load(); }""")
    await pg.evaluate("document.getElementById('composed').dispatchEvent(new CompositionEvent('compositionend', {bubbles: true}))")
    await pg.wait_for_timeout(300)
    assert await pg.locator('#composed').count() == 1, 'tab built again while the window was left'
    await pg.evaluate("delete document.hasFocus; window.dispatchEvent(new Event('focus'))")
    await pg.wait_for_timeout(300)
    assert await pg.locator('#composed').count() == 0, 'the refresh held up did not come with the focus of the window'
    await typed_over_a_refresh('button')
    await pg.keyboard.press('Tab')
    await pg.wait_for_timeout(300)
    assert await pg.evaluate("document.activeElement.id") == 'go', 'the focus that Tab moved was lost to the refresh'
    await pg.keyboard.press('Enter')
    assert await pg.evaluate('window.gone') == 1
    await pg.keyboard.press('Shift+Tab')
    await pg.wait_for_timeout(300)
    assert await pg.evaluate("document.activeElement.id") == 'typed', 'back in the field'
    await pg.evaluate("document.getElementById('typed').blur()")
    await pg.wait_for_timeout(300)
    assert await pg.locator('#go').count() == 0 and await pg.locator('.pm-list tbody tr').count() > 0
    # the automatic refresh waits while the page is not shown (another tab of the browser, a minimized window) and
    # comes at once when the page is shown again; the Refresh button works as ever
    shown = """(hidden) => { Object.defineProperty(document, 'hidden', {configurable: true, get: () => hidden});
        Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => hidden ? 'hidden' : 'visible'});
        document.dispatchEvent(new Event('visibilitychange')); }"""
    loads = 'LinkLens._test.S.fetchSeq'
    await pg.evaluate('LinkLens._test.S.refresh = 0.2; LinkLens._test.load()')
    before = await pg.evaluate(loads)
    await pg.wait_for_function(loads + ' >= %d' % (before + 2), timeout=10000)  # shown: the refresh goes on
    await pg.evaluate(shown, True)
    await pg.wait_for_timeout(1500)  # a refresh on its way ends
    hidden = await pg.evaluate(loads)
    await pg.wait_for_timeout(1500)
    assert await pg.evaluate(loads) == hidden, 'automatic refresh of a page that is not shown'
    await pg.evaluate('LinkLens._test.load()')  # as the button does
    await pg.wait_for_timeout(1500)
    assert await pg.evaluate(loads) == hidden + 1, 'asked again once, and no timer while the page is not shown'
    await pg.evaluate(shown, False)
    await pg.wait_for_timeout(100)
    assert await pg.evaluate(loads) == hidden + 2, 'no refresh at once when the page is shown again'
    await pg.wait_for_function(loads + ' >= %d' % (hidden + 4), timeout=10000)  # and goes on
    # shown again before a refresh was due: none at once
    await pg.evaluate('LinkLens._test.S.refresh = 30; LinkLens._test.load()')
    await pg.wait_for_timeout(1500)
    due = await pg.evaluate(loads)
    await pg.evaluate(shown, True)
    await pg.evaluate(shown, False)
    await pg.wait_for_timeout(300)
    assert await pg.evaluate(loads) == due, 'refresh at once though none was due'
    # hidden and shown again while the refresh that had come due is on its way: asked once
    await pg.evaluate('LinkLens._test.S.refresh = 0.2; LinkLens._test.load()')
    await pg.evaluate(shown, True)
    await pg.wait_for_timeout(2000)
    assert await pg.evaluate('LinkLens._test.S.refreshDue') is True
    due = await pg.evaluate(loads)
    await pg.evaluate('LinkLens._test.S.refresh = 30')
    await pg.evaluate(shown, False)
    await pg.evaluate(shown, True)
    await pg.evaluate(shown, False)
    await pg.wait_for_timeout(100)
    assert await pg.evaluate(loads) == due + 1, 'the refresh that was due asked twice'
    assert not errs, errs
    await ctx.close()


# the hosts of the front panel shown, and the range of the pager of the tab ("1–100 / 155")
CARDS = "[...document.querySelectorAll('.pm-card .pm-host')].map((a) => a.textContent)"
PAGER_RANGE = "document.querySelector('.pm-pager-range').textContent"


async def late_answers(b):
    """The search box and a jump to a device while an answer is on its way, or while another tab is shown: every tab
    shows what the box says, from its first page, and the device asked for."""
    # a text typed on another tab while an answer of the front panel is on its way: the answer of the old text is
    # dropped (it would put that text back)
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='face')
    await pg.evaluate("localStorage.setItem('linklens.list.size', '100')")
    await pg.reload()
    await pg.wait_for_timeout(500)
    await pg.evaluate(SLOW, ['face', [800, 0]])
    await pg.fill('.pm-query', 'core')
    await pg.wait_for_timeout(400)
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.fill('.pm-query', 'access')
    await pg.wait_for_timeout(1000)
    assert await pg.evaluate('[LinkLens._test.S.query, LinkLens._test.S.face.q]') == ['access', 'access']
    await pg.click('.pm-tabs button[data-tab=face]')
    await pg.wait_for_timeout(400)
    assert await pg.evaluate(CARDS) == ['access-sw01', 'access-sw02'], await pg.evaluate(CARDS)
    # the port list on its second page, then a text typed on another tab: the list is on its first page again
    await pg.fill('.pm-query', '')
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.wait_for_timeout(500)
    assert (await pg.evaluate(PAGER_RANGE)).startswith('1–100 / ')
    await pg.click('.pm-pager button[aria-label="Next page"] >> nth=0')
    await pg.wait_for_timeout(300)
    assert (await pg.evaluate(PAGER_RANGE)).startswith('101–')
    await pg.click('.pm-tabs button[data-tab=face]')
    await pg.fill('.pm-query', 'sw')
    await pg.wait_for_timeout(500)
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.wait_for_timeout(500)
    at = await pg.evaluate('[%s, LinkLens._test.S.listPage.page]' % PAGER_RANGE)
    assert at[0].startswith('1–100 / ') and at[1] == 0, at
    assert not errs, errs
    await ctx.close()

    # a jump to a device on another page of the front panel (the link of a neighbor) while a refresh comes due: the
    # page with the device is shown, the device marked
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='face')
    await pg.evaluate("localStorage.setItem('linklens.face.size', '10')")
    await pg.reload()
    await pg.wait_for_timeout(500)
    await pg.evaluate("""() => { for (let i = 0; i < 30; i++) {
            DEMO.hosts.unshift(Object.assign(JSON.parse(JSON.stringify(DEMO.hosts[i % 5])),
                {hostid: String(90000 + i), name: 'clone-' + i, host: 'clone-' + i})); }
        return LinkLens._test.load(); }""")
    await pg.wait_for_timeout(300)
    target = await pg.evaluate("""() => { const shown = new Set(LinkLens._test.S.faceData.hosts.map((h) => String(h.hostid)));
        const a = [...document.querySelectorAll('.pm-conn a[data-jump]')].find((x) => !shown.has(x.dataset.jump));
        a.id = 'jump'; return a.dataset.jump; }""")
    # the answer of the jump comes first and is dropped: the refresh, asked after it, brings the page
    await pg.evaluate(SLOW, ['face', [300, 600, 0]])
    await pg.evaluate("document.getElementById('jump').click()")
    await pg.wait_for_timeout(100)
    await pg.evaluate('() => { LinkLens._test.load(); }')  # not waited for: the device is marked for 1.5 s from its end
    await pg.wait_for_timeout(1000)
    assert await pg.locator(f'.pm-card.pm-flash[data-hostid="{target}"]').count() == 1, 'the jump was lost to a refresh'
    assert await pg.evaluate('LinkLens._test.S.faceData.hosts.some((h) => String(h.hostid) === "%s")' % target)
    assert await pg.evaluate('LinkLens._test.S.face.focus') is None
    assert not errs, errs
    await ctx.close()


async def sort_by_keyboard(b):
    """The column headers of the port list by keyboard: Enter or the space bar sorts by the column that has the focus,
    which keeps it; the direction is told (aria-sort)."""
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='list')
    head = "((t) => [t.textContent, t.getAttribute('aria-sort'), t === document.activeElement])(document.querySelector('.pm-list th[data-sort=port]'))"
    assert await pg.evaluate(head) == ['Port', 'none', False]
    await pg.focus('.pm-list th[data-sort=port]')
    await pg.keyboard.press('Enter')
    await pg.wait_for_timeout(300)
    assert await pg.evaluate(head) == ['Port ▲', 'ascending', True], await pg.evaluate(head)
    await pg.keyboard.press('Space')
    await pg.wait_for_timeout(300)
    assert await pg.evaluate(head) == ['Port ▼', 'descending', True], await pg.evaluate(head)
    assert await pg.evaluate('LinkLens._test.S.sort') == {'key': 'port', 'dir': -1}
    assert await pg.evaluate("document.querySelector('.pm-list th[data-sort=host]').getAttribute('aria-sort')") == 'none'
    assert not errs, errs
    await ctx.close()


if __name__ == '__main__':
    asyncio.run(main())
