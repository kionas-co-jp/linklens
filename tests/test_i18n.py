# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Browser test: every UI language renders without errors; English/Chinese/Korean screens contain no Japanese kana."""
import asyncio
import os
import re
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
# screenshots: next to the demo page, or in the folder LINKLENS_SHOTS (docs: the screenshots of the READMEs)
OUT = os.environ.get('LINKLENS_SHOTS') or os.path.join(H, 'demo')
KANA = re.compile(r'[\u3040-\u30ff]')
DATA_WORDS = re.compile(r'')  # demo data has no Japanese device names


def demo_time():
    """Fixed page clock for screenshots: 5 min after the newest data in the demo (no "data updated .. ago" badge)."""
    import json
    d = json.load(open(os.path.join(H, 'demo/demo_data.json'), encoding='utf-8'))
    return max([h.get('lastclock') or 0 for h in d['hosts']] + [0]) + 300


async def visible_text(pg):
    return await pg.evaluate("""() => {
        const parts = [document.querySelector('#app').innerText];
        document.querySelectorAll('#app [title], #app [placeholder]').forEach(e => parts.push(e.title || '', e.placeholder || ''));
        document.querySelectorAll('#app svg text').forEach(e => parts.push(e.textContent));
        return parts.join('\\n');
    }""")


async def tab_texts(pg, lang):
    """Visible text of the front panel (with a port detail), map (editor, a firewall added) and port list tabs;
    screenshots of the map in the languages other than Japanese."""
    texts = []
    for tab in ('face', 'topology', 'list'):
        await pg.click(f'.pm-tabs button[data-tab={tab}]')
        await pg.wait_for_timeout(250)
        if tab == 'face':
            await pg.click('.pm-port[data-ifindex="5001"]')
        if tab == 'topology':
            await pg.click('[data-a=edit]')
            await pg.wait_for_timeout(100)
            await pg.click('[data-add=firewall]')
            await pg.wait_for_timeout(100)
        if tab == 'topology' and lang != 'ja':
            await pg.screenshot(path=os.path.join(OUT, f'screenshot_map_{lang}.png'))
        texts.append(await visible_text(pg))
    return '\n'.join(texts)


async def check_language(b, lang, zbx, expect, errs):
    """The page for a Zabbix user with language zbx: in language lang (expect: a word of it), no kana outside
    Japanese, no language selector."""
    ctx = await b.new_context(viewport={'width': 1440, 'height': 940}, locale='en-US')
    await ctx.clock.set_fixed_time(demo_time())
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    # language comes from the Zabbix user setting (cfg.lang)
    await pg.goto('file://' + os.path.join(H, 'demo/index.html') + '?zbxlang=' + zbx)
    await pg.wait_for_timeout(500)
    assert await pg.evaluate('LinkLensI18n.lang') == lang
    txt = await tab_texts(pg, lang)
    await pg.click('.pm-tabs button[data-tab=face]')
    await pg.wait_for_timeout(150)
    if lang != 'ja':
        await pg.screenshot(path=os.path.join(OUT, f'screenshot_face_{lang}.png'))
    assert expect in txt, (lang, expect)
    if lang != 'ja':
        left = sorted({line for line in txt.split('\n') if KANA.search(line)})
        assert not left, (lang, left[:10])
    # no language selector / "Last update": the UI always follows the Zabbix language. A per-browser
    # override saved by earlier versions (which had a selector) is ignored and removed.
    assert await pg.locator('.pm-lang').count() == 0
    assert await pg.inner_text('.pm-status') == ''
    await pg.evaluate("localStorage.setItem('linklens.lang', '%s')" % ('de' if lang == 'ja' else 'ja'))
    await pg.reload()
    await pg.wait_for_timeout(500)
    assert await pg.evaluate('LinkLensI18n.lang') == lang
    assert await pg.evaluate("localStorage.getItem('linklens.lang')") is None
    print(lang, 'OK')
    await ctx.close()


async def check_csv_cross_language(b):
    """CSV exported in Chinese can be re-imported for comparison in Korean."""
    ctx = await b.new_context(viewport={'width': 1400, 'height': 900}, accept_downloads=True)
    pg = await ctx.new_page()
    await pg.goto('file://' + os.path.join(H, 'demo/index.html') + '?zbxlang=zh_CN')
    await pg.wait_for_timeout(400)
    await pg.click('.pm-tabs button[data-tab=list]')
    async with pg.expect_download() as dl:
        await pg.click('.pm-list-ctl button >> nth=1')
    f = os.path.join(H, 'demo/export_zh.csv')
    await (await dl.value).save_as(f)
    assert open(f, encoding='utf-8-sig').read().startswith('主机,端口')
    await pg.goto('file://' + os.path.join(H, 'demo/index.html') + '?zbxlang=ko_KR')  # a Korean Zabbix user
    await pg.wait_for_timeout(400)
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.set_input_files('.pm-list-ctl input[type=file]', f)
    await pg.wait_for_timeout(300)
    info = await pg.inner_text('.pm-diff-info')
    assert '비교 결과' in info and '차이 없음' in info, info
    # headers of a language whose catalog is not loaded (the module page loads the user's language only) come as
    # aliases (config csv_headers); a header that is no column stays as it is, also one named like an Object method
    keys = await pg.evaluate("""() => { LinkLensI18n.alias({'Host': ['Wirt']});
        return LinkLens._test.csvKeys(['Wirt', 'Zabbixサーバー', 'Zabbix server', '포트', 'constructor', 'x']); }""")
    assert keys == ['host', 'server', 'server', 'port', 'constructor', 'x'], keys
    # a CSV of several Zabbix servers (CLI --servers, here with Japanese headers) is refused: this page shows one
    dialogs = []

    async def on_dialog(d):
        dialogs.append(d.message)
        await d.accept()
    pg.on('dialog', on_dialog)
    with open(f, 'w', encoding='utf-8-sig', newline='') as fp:
        fp.write('Zabbixサーバー,ホスト,ポート,Oper\r\ntokyo,sw1,Gi1,up\r\nosaka,sw1,Gi1,down\r\n')
    before = await pg.evaluate("LinkLens._test.S.baseline.length")
    await pg.set_input_files('.pm-list-ctl input[type=file]', f)
    await pg.wait_for_timeout(300)
    assert len(dialogs) == 1 and 'Zabbix' in dialogs[0], dialogs
    assert await pg.evaluate("LinkLens._test.S.baseline.length") == before, 'the comparison shown is kept'
    await pg.evaluate("localStorage.clear()")
    os.remove(f)
    print('csv cross-language OK')


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**({'executable_path': os.environ['LINKLENS_CHROMIUM']} if os.environ.get('LINKLENS_CHROMIUM') else {}))
        errs = []
        for lang, zbx, expect in (('en', 'en_US', 'Front panel'), ('ja', 'ja_JP', '機器外観図'),
                                  ('zh_CN', 'zh_CN', '设备面板图'), ('ko', 'ko_KR', '장비 전면도')):
            await check_language(b, lang, zbx, expect, errs)
        await check_csv_cross_language(b)
        assert not errs, errs
        print('I18N TESTS PASSED')
        await b.close()


asyncio.run(main())
