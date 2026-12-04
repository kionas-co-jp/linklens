# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Browser test of the editions (demo page): in the free edition the map and its editor work, while Zabbix map
generation, JSON export / import of layouts, the CSV comparison and the change history show Pro notices; the Pro
edition (default) shows the features. The map viewer also works without the editor (linklens_map.js without linklens_map_edit.js)."""
import asyncio
import os
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
PAGE = 'file://' + os.path.join(H, 'demo/index.html')
NOTICE_JA = 'この機能はLinkLens Proで利用できます。'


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


# the items of the "More" menu of the map: [text, with the Pro badge]
MORE_ITEMS = "[...document.querySelectorAll('.pmx-menu div[data-i]')].map(e=>[e.textContent.trim(), !!e.querySelector('.pm-pro-badge')])"


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**({'executable_path': os.environ['LINKLENS_CHROMIUM']} if os.environ.get('LINKLENS_CHROMIUM') else {}))
        await free_edition(b)
        await free_notice(b)
        await pro_edition(b)
        await viewer_only(b)
        print('EDITION TESTS PASSED')
        await b.close()


async def free_edition(b):
    """Free edition: the map (viewer, editor) works; Zabbix map generation, JSON export / import, the CSV comparison,
    the change history and the unused ports are Pro."""
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP&edition=free')
    # the Pro badge on the tabs: only on "Change history"
    badged = "[...document.querySelectorAll('.pm-tabs button')].filter(b=>b.querySelector('.pm-pro-badge')).map(b=>b.dataset.tab)"
    assert await pg.evaluate(badged) == ['history', 'unused'], await pg.evaluate(badged)
    # "Generate Zabbix maps": shown disabled with the Pro badge
    gen = pg.locator('.pm-toolbar .pm-btn-primary')
    assert await gen.count() == 1
    assert await gen.is_disabled()
    assert await gen.locator('.pm-pro-badge').count() == 1
    assert 'Zabbixマップ生成' in await gen.inner_text()
    assert await gen.get_attribute('title') == NOTICE_JA
    await gen.click(force=True)
    await pg.wait_for_timeout(200)
    assert await pg.locator('.pm-gen, .pm-modal, dialog[open]').count() == 0, 'no generate dialog in free'
    # front panel works as usual
    assert await pg.locator('.pm-port').count() > 0
    # map tab: the map and the editor
    await pg.click('.pm-tabs button[data-tab=topology]')
    await pg.wait_for_timeout(400)
    assert await pg.locator('.pm-pro').count() == 0
    assert await pg.locator('.pmx-stage').count() == 1
    assert await pg.locator('.pmx-node').count() > 10
    for a in ('edit', 'save', 'savemenu', 'more'):
        assert await pg.locator(f'[data-a={a}]').count() == 1, a
    await pg.click('[data-a=edit]')
    await pg.wait_for_timeout(150)
    assert await pg.evaluate('LinkLensMap._test.ed.edit') is True, 'edit mode in free'
    # JSON export / import: grayed out and marked Pro; a click does nothing (no download, menu stays open)
    await pg.click('[data-a=more]')
    await pg.wait_for_timeout(100)
    items = await pg.evaluate(MORE_ITEMS)
    assert items == [['画像で保存', False], ['レイアウトをJSONで書き出す Pro', True], ['JSONからレイアウトを読み込む Pro', True],
                     ['表示をリセット', False]], items
    assert await pg.locator('.pmx-menu div.pmx-off').count() == 2
    assert await pg.get_attribute('.pmx-menu div[data-i="1"]', 'title') == NOTICE_JA
    assert await pg.evaluate("getComputedStyle(document.querySelector('.pmx-menu div.pmx-off')).cursor") == 'not-allowed'
    downloads = []
    pg.on('download', lambda d: downloads.append(d))
    await pg.click('.pmx-menu div[data-i="1"]')
    await pg.wait_for_timeout(300)
    await pg.click('.pmx-menu div[data-i="2"]')
    await pg.wait_for_timeout(300)
    assert not downloads, 'no JSON download in free'
    assert await pg.locator('.pmx-toast').count() == 0
    assert await pg.locator('.pmx-menu').count() == 1, 'menu stays open'
    await pg.click('.pmx-menu div[data-i="3"]')
    await pg.wait_for_timeout(100)   # "Reset view" still works
    assert await pg.locator('.pmx-menu').count() == 0
    # refresh on the map tab keeps the map
    await pg.click('.pm-toolbar > button.pm-btn')
    await pg.wait_for_timeout(300)   # "Refresh"
    assert await pg.locator('.pmx-stage').count() == 1
    await free_pro_tabs(pg)
    await pg.click('.pm-tabs button[data-tab=topology]')
    await pg.wait_for_timeout(300)
    await free_port_list(pg)
    assert not errs, errs
    await ctx.close()


async def free_pro_tabs(pg):
    """Free edition: the tabs of the change history and the unused ports show the Pro notice, nothing is requested."""
    await pg.click('.pm-tabs button[data-tab=history]')
    await pg.wait_for_timeout(250)
    assert await pg.locator('.pm-body > .pm-pro').count() == 1
    assert NOTICE_JA in await pg.inner_text('.pm-pro')
    assert '配線変更の履歴' in await pg.inner_text('.pm-pro')
    assert await pg.locator('.pm-hist, .pm-hist-ctl').count() == 0
    assert await pg.evaluate('LinkLens._test.S.histData') is None
    await pg.click('.pm-tabs button[data-tab=unused]')
    await pg.wait_for_timeout(250)
    assert await pg.locator('.pm-body > .pm-pro').count() == 1
    assert '未使用ポートの棚卸し' in await pg.inner_text('.pm-pro')
    assert await pg.locator('.pm-unused, .pm-unused-ctl').count() == 0
    assert await pg.evaluate('LinkLens._test.S.unusedData') is None


async def free_port_list(pg):
    """Free edition: the CSV export of the port list stays, "Load CSV to compare" toggles the Pro notice."""
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.wait_for_timeout(250)
    assert await pg.locator('.pm-list-ctl input[type=file]').count() == 0
    assert await pg.locator('.pm-table tbody tr').count() > 0
    async with pg.expect_download() as dl:
        await pg.click('.pm-list-ctl button >> nth=0')
    assert (await dl.value).suggested_filename.endswith('.csv')
    await pg.click('.pm-list-ctl .pm-btn-pro')
    await pg.wait_for_timeout(100)
    assert await pg.locator('.pm-list-ctl + .pm-pro').count() == 1
    assert NOTICE_JA in await pg.inner_text('.pm-pro')
    assert await pg.locator('.pm-pro a').count() == 0, 'no link without pro_url'
    await pg.click('.pm-list-ctl .pm-btn-pro')
    await pg.wait_for_timeout(100)
    assert await pg.locator('.pm-pro').count() == 0


async def free_notice(b):
    """Free edition: the notice in English, product page link (Edition::PRO_URL): https only."""
    ctx, pg, errs = await open_page(b, '?zbxlang=en_US&edition=free', tab='list')
    init = "(u) => LinkLens.init(document.getElementById('app'), {demoData: DEMO, i18n: I18N, lang: 'en_US', edition: 'free', pro_url: u})"
    await pg.evaluate(init, 'https://example.com/linklens-pro')
    await pg.wait_for_timeout(300)
    await pg.click('.pm-list-ctl .pm-btn-pro')
    await pg.wait_for_timeout(100)
    text = await pg.inner_text('.pm-pro')
    assert 'This feature is available in LinkLens Pro.' in text
    assert 'Zabbix map generation, JSON export and import of map layouts' in text, text
    assert 'cabling change history' in text, text
    assert await pg.get_attribute('.pm-pro a', 'href') == 'https://example.com/linklens-pro'
    assert await pg.inner_text('.pm-pro a') == 'Learn more about LinkLens Pro'
    await pg.evaluate(init, 'javascript:alert(1)')
    await pg.wait_for_timeout(300)
    await pg.click('.pm-list-ctl .pm-btn-pro')
    await pg.wait_for_timeout(100)
    assert await pg.locator('.pm-pro').count() == 1
    assert await pg.locator('.pm-pro a').count() == 0
    assert not errs, errs
    await ctx.close()


async def pro_edition(b):
    """Pro edition (default of the demo page): the features without badges or notices."""
    ctx, pg, errs = await open_page(b, '?zbxlang=ja_JP', tab='topology')
    assert await pg.locator('.pm-pro-badge').count() == 0
    assert await pg.locator('.pm-toolbar .pm-btn-primary').count() == 1
    assert await pg.locator('.pmx-stage').count() == 1
    assert await pg.locator('.pm-pro').count() == 0
    await pg.click('[data-a=more]')
    await pg.wait_for_timeout(100)
    assert not any(x[1] for x in await pg.evaluate(MORE_ITEMS))
    assert await pg.locator('.pmx-menu div.pmx-off').count() == 0
    async with pg.expect_download() as dl:
        await pg.click('.pmx-menu div[data-i="1"]')
    assert (await dl.value).suggested_filename.endswith('.json')
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.wait_for_timeout(250)
    assert await pg.locator('.pm-list-ctl input[type=file]').count() == 1
    assert await pg.locator('.pm-btn-pro').count() == 0
    await pro_history(pg)
    await pro_unused(pg)
    assert not errs, errs
    await ctx.close()


async def pro_history(pg):
    """Change history: the changes of the demo data, search, not acknowledged only, CSV, a period without changes."""
    await pg.click('.pm-tabs button[data-tab=history]')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-pro').count() == 0
    assert await pg.locator('.pm-hist tbody tr').count() == 6
    assert await pg.locator('.pm-hist tbody .pm-hist-unack').count() == 2
    assert await pg.locator('.pm-hist-kind.pm-hist-changed').count() == 1
    assert (await pg.locator('.pm-hist tbody tr a').first.get_attribute('href')).startswith('tr_events.php?triggerid=')
    await pg.fill('.pm-hist-ctl .pm-search', 'WO-2477')
    await pg.wait_for_timeout(600)
    assert await pg.locator('.pm-hist tbody tr').count() == 2
    await pg.fill('.pm-hist-ctl .pm-search', '')
    await pg.wait_for_timeout(600)
    await pg.check('[data-h=unack]')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-hist tbody tr').count() == 2
    assert '未確認 2 件' in await pg.inner_text('.pm-hist-info')
    async with pg.expect_download() as dl:
        await pg.click('.pm-hist-ctl .pm-btn')
    d = await dl.value
    assert d.suggested_filename.startswith('linklens_history_')
    lines = open(await d.path(), encoding='utf-8-sig').read().splitlines()
    assert lines[0] == '日時,ホスト,ポート,種別,変更前の対向機器,変更後の対向機器,確認済み,確認の記録,イベントID', lines[0]
    assert len(lines) == 3 and all(line.split(',')[6] == 'いいえ' for line in lines[1:]), lines
    # a period without changes
    await pg.uncheck('[data-h=unack]')
    await pg.fill('[data-h=from]', '2020-01-01')
    await pg.dispatch_event('[data-h=from]', 'change')
    await pg.fill('[data-h=to]', '2020-01-31')
    await pg.dispatch_event('[data-h=to]', 'change')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-hist tbody tr').count() == 0
    assert 'この期間に変更はありません。' in await pg.inner_text('.pm-body')


async def pro_unused(pg):
    """Unused port inventory: the demo ports, per host summary, days, kind, search, CSV."""
    await pg.click('.pm-tabs button[data-tab=unused]')
    await pg.wait_for_timeout(300)
    n90 = await pg.locator('.pm-unused tbody tr').count()
    assert n90 > 10 and await pg.locator('.pm-unused-hosts tbody tr').count() == 5
    assert '90 日以上の未使用ポート' in await pg.inner_text('.pm-hist-info')
    await pg.select_option('[data-u=days]', '365')
    await pg.wait_for_timeout(300)
    assert 0 < await pg.locator('.pm-unused tbody tr').count() < n90
    await pg.select_option('[data-u=days]', '30')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-unused tbody tr').count() >= n90
    await pg.select_option('[data-u=kind]', 'idle')
    await pg.wait_for_timeout(300)
    kinds = await pg.evaluate("[...document.querySelectorAll('.pm-unused tbody .pm-hist-kind')].map(e=>e.className)")
    assert kinds and all('pm-unused-idle' in k for k in kinds), kinds
    await pg.select_option('[data-u=kind]', 'all')
    await pg.wait_for_timeout(300)
    await pg.click('.pm-unused-hosts a[data-host=edge-sw01]')
    await pg.wait_for_timeout(500)
    hosts = await pg.evaluate("[...new Set([...document.querySelectorAll('.pm-unused tbody tr td:first-child')].map(e=>e.textContent))]")
    assert hosts == ['edge-sw01'] and await pg.input_value('.pm-unused-ctl .pm-search') == 'edge-sw01', hosts
    async with pg.expect_download() as dl:
        await pg.click('.pm-unused-ctl .pm-btn')
    d = await dl.value
    lines = open(await d.path(), encoding='utf-8-sig').read().splitlines()
    assert d.suggested_filename.startswith('linklens_unused_')
    assert lines[0] == 'ホスト,ポート,説明(ifAlias),状態,未使用,最後のリンクアップ,最後の通信,未使用日数', lines[0]
    assert len(lines) - 1 == await pg.locator('.pm-unused tbody tr').count()


async def viewer_only(b):
    """Map viewer only: the demo page without linklens_map_edit.js."""
    edit_js = '<script src="../../module/LinkLens/assets/js/linklens_map_edit.js"></script>\n'
    html = open(os.path.join(H, 'demo/index.html'), encoding='utf-8').read()
    assert edit_js in html
    viewer = os.path.join(H, 'demo/_viewer_only.html')
    with open(viewer, 'w', encoding='utf-8') as f:
        f.write(html.replace(edit_js, ''))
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
    # a click on a managed device opens its front panel
    await pg.click('.pmx-node.pmx-in >> nth=0')
    await pg.wait_for_timeout(300)
    assert await pg.locator('.pm-tabs button[data-tab=face].active').count() == 1, 'front panel tab'
    assert await pg.locator('.pm-port').count() > 0, 'front panel'
    assert await pg.locator('.pmx-stage').count() == 0
    assert not errs, errs
    await ctx.close()


asyncio.run(main())
