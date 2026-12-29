# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Browser test of what a user does in quick succession, with the keyboard or with an input method (demo page): the map
editor (rename by a double-click, undo in both views, areas moved with the arrow keys, layouts loaded while editing) and
the page (search box, dates, text selected while the page refreshes)."""
import asyncio
import os
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
T = 'LinkLensMap._test'
ST, ED = T + '.st', T + '.ed'
P = 'LinkLens._test'


def key_event(key, composing):
    return "new KeyboardEvent('keydown', {key: '%s', isComposing: %s, bubbles: true, cancelable: true})" % (
        key, 'true' if composing else 'false')


async def open_page(browser, tab):
    pg = await browser.new_page(viewport={'width': 1400, 'height': 900})
    pg.errs, pg.dialogs, pg.answer = [], [], True
    pg.on('pageerror', lambda e: pg.errs.append(str(e)))
    pg.on('console', lambda m: pg.errs.append(m.text) if m.type == 'error' else None)

    def on_dialog(d):
        pg.dialogs.append(d.message)
        asyncio.ensure_future(d.accept() if pg.answer else d.dismiss())
    pg.on('dialog', on_dialog)
    await pg.goto('file://' + os.path.join(H, 'demo/index.html') + '?zbxlang=en_US')
    await pg.evaluate("(tab) => { localStorage.clear(); localStorage.setItem('linklens.tab', tab); }", tab)
    await pg.reload()
    await pg.wait_for_timeout(600)
    return pg


# ---------------------------------------------------------------------------------------------------- map editor
async def rename_by_double_click(pg):
    """A double-click on a device puts the cursor in the name field of its panel."""
    await pg.evaluate(f"{T}.setEdit(true)")
    # (the panel opens at the right: a device that it does not cover)
    boxes = [await b.bounding_box() for b in await pg.locator('.pmx-node .pmx-box').all()]
    box = min((b for b in boxes if b['x'] > 300), key=lambda b: b['x'])
    await pg.mouse.dblclick(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    assert await pg.evaluate("document.activeElement.dataset.f") == 'label'
    await pg.keyboard.press('Escape')


async def area_moves_with_its_devices(pg):
    """An area moved with an arrow key takes its devices and notes along, as a drag does."""
    got = await pg.evaluate(f"""(() => {{
        const n = Object.values({T}.world().nodes)[0], L = {ST}.layout;
        L.areas = [{{id: 'a:t', x: n.x - 150, y: n.y - 80, w: 300, h: 160, title: 'A', members: [n.id, 'n:t']}}];
        L.notes = [{{id: 'n:t', x: n.x - 100, y: n.y + 50, text: 'x'}}];
        {T}.setEdit(true); {T}.select({{kind: 'area', id: 'a:t'}});
        window.llAt = () => [{T}.world().nodes[n.id].x, {ST}.layout.areas[0].x, {ST}.layout.notes[0].x];
        return window.llAt(); }})()""")
    await pg.evaluate("document.activeElement.blur()")
    await pg.keyboard.press('ArrowRight')
    now = await pg.evaluate("window.llAt()")
    steps = [b - a for a, b in zip(got, now)]
    assert steps[0] > 0 and steps == [steps[0]] * 3, steps
    await pg.evaluate(f"{T}.undo()")
    assert await pg.evaluate("window.llAt()") == got


async def undo_leaves_the_other_view(pg):
    """An undo in the L3 view does not take back a setting changed in the physical view since."""
    await pg.evaluate(f"{ST}.layout.settings.sketch = false")
    mode = "(m) => document.querySelector(`[data-a=mode-${m}]`).click()"
    await pg.evaluate(mode, 'l3')
    await pg.wait_for_timeout(300)
    await pg.evaluate(f"""(() => {{ {T}.setEdit(true);
        {T}.select({{kind: 'node', id: Object.keys({T}.world().nodes)[0]}}); document.activeElement.blur(); }})()""")
    await pg.keyboard.press('ArrowRight')
    assert await pg.evaluate(f"{ED}.undo.length") > 0
    await pg.evaluate(mode, 'l2')
    await pg.wait_for_timeout(300)
    await pg.evaluate(f"{T}.setEdit(true)")
    await pg.check('input[data-s=sketch]')
    await pg.evaluate(mode, 'l3')
    await pg.wait_for_timeout(300)
    await pg.evaluate(f"{T}.undo()")
    assert await pg.evaluate(f"{ST}.layout.settings.sketch") is True, 'undone in the other view'
    await pg.evaluate(mode, 'l2')
    await pg.wait_for_timeout(300)


async def bound_device_keeps_its_name(pg):
    """A device bound to a host takes the host's name only while it has the name it was given when added."""
    host = await pg.evaluate(f"(({{hostid, name}}) => [String(hostid), name])({ST}.data.hosts[0])")
    names = []
    for label in (None, 'Rack 12'):
        await pg.evaluate(f"""(label) => {{ {T}.setEdit(true); {T}.addItem('switch', 300, 300);
            const d = {ST}.layout.custom_nodes.slice(-1)[0]; if (label) d.label = label;
            {T}.select({{kind: 'node', id: d.id}}); }}""", label)
        await pg.select_option('.pmx-panel select[data-f=hostid]', host[0])
        names.append(await pg.evaluate(f"{ST}.layout.custom_nodes.slice(-1)[0].label"))
    assert names == [host[1], 'Rack 12'], names


async def wide_names_fit(pg):
    """The name of a device in full-width letters stays inside its box, also with a font whose letters take a bit more
    room (a bold made by the browser, on Linux)."""
    over = await pg.evaluate(f"""(() => {{ {T}.addItem('switch', 500, 500);
        const d = {ST}.layout.custom_nodes.slice(-1)[0]; d.label = '東京本社営業部第二会議室前フロアスイッチ予備機一号';
        LinkLensMap.redraw();
        const g = document.querySelector(`.pmx-node[data-id="${{d.id}}"]`);
        g.querySelector('.pmx-label').style.letterSpacing = '0.8px';
        const right = (cls) => g.querySelector(cls).getBoundingClientRect().right;
        return right('.pmx-label') - right('.pmx-box'); }})()""")
    assert over <= 0, 'the name is %.0f px wider than the box' % over


async def edit_while_a_layout_loads(pg):
    """Changes made while another layout is loaded: the user is asked before they are lost."""
    await pg.evaluate(f"""(async () => {{ const api = {ED}.api;
        await api.save('slow', {T}.normalizeLayout({{}}), 0, true, null);
        await api.save('here', {T}.normalizeLayout({{}}), 0, true, null);
        {ED}.layouts = await api.list(); {ED}.savedJson = {T}.layoutJson({ST}.layout);
        await {T}.openLayout('here');
        const load = api.load;
        api.load = async (...a) => {{ await new Promise((r) => setTimeout(r, 400)); return load(...a); }}; }})()""")
    pg.dialogs.clear()
    pg.answer = False
    await pg.evaluate(f"(() => {{ {T}.openLayout('slow'); }})()")
    await pg.wait_for_timeout(100)
    await pg.evaluate(f"(() => {{ {T}.setEdit(true); {T}.addItem('note', 50, 50); }})()")
    await pg.wait_for_timeout(700)
    got = await pg.evaluate(f"[{ED}.current, {ST}.layout.notes.length]")
    assert got == ['here', 1] and len(pg.dialogs) == 1, (got, pg.dialogs)
    # the same with the button "back": it stays
    await pg.evaluate(f"""(() => {{ {ED}.trail = ['slow']; {ED}.savedJson = {T}.layoutJson({ST}.layout);
        {T}.setEdit(true); }})()""")
    await pg.evaluate("document.querySelector('[data-a=back]').click()")
    await pg.wait_for_timeout(100)
    await pg.evaluate(f"(() => {{ {T}.addItem('note', 90, 90); }})()")
    await pg.wait_for_timeout(700)
    assert await pg.evaluate(f"[{ED}.current, {ED}.trail]") == ['here', ['slow']]
    pg.answer = True


async def new_name_taken_meanwhile(pg):
    """A new layout under a name someone else has used since the list was loaded: a conflict, not overwritten."""
    code = await pg.evaluate(f"""(async () => {{ const api = {ED}.api, L = {T}.normalizeLayout({{}});
        await api.save('taken', L, 0, true, null);
        try {{ await api.save('taken', L, 0, false, null); return null; }} catch (e) {{ return e.code; }} }})()""")
    assert code == 'conflict', code


async def check_editor(browser):
    pg = await open_page(browser, 'topology')
    for step in (rename_by_double_click, area_moves_with_its_devices, undo_leaves_the_other_view,
                 bound_device_keeps_its_name, wide_names_fit, edit_while_a_layout_loads, new_name_taken_meanwhile):
        await step(pg)
        print('%s: ok' % step.__name__)
    assert not pg.errs, pg.errs
    await pg.close()


# ---------------------------------------------------------------------------------------------------- page
async def input_method_in_the_search_box(pg):
    """Esc while a text is composed belongs to the input method: the results stay open."""
    box = 'input.pm-query'
    await pg.fill(box, 'core-sw01')
    await pg.press(box, 'Enter')
    await pg.wait_for_timeout(400)
    panel = "!document.querySelector('#pm-search-panel').hidden"
    assert await pg.evaluate(panel), 'results of the search'
    for composing, shown in ((True, True), (False, False)):
        await pg.evaluate(f"document.querySelector('{box}').dispatchEvent({key_event('Escape', composing)})")
        if not composing:  # the first Esc turns the suggestion down
            await pg.evaluate(f"document.querySelector('{box}').dispatchEvent({key_event('Escape', False)})")
        assert await pg.evaluate(panel) is shown, ('composing', composing)
    await pg.fill(box, '')
    await pg.wait_for_timeout(400)


async def other_hosts_clear_the_lookup(pg):
    """The results of a search are of the hosts shown then: gone when other hosts are chosen."""
    left = await pg.evaluate(f"""(async () => {{ const S = {P}.S;
        const box = document.querySelector('input.pm-query'); box.value = 'core-sw01';
        box.dispatchEvent(new Event('input', {{bubbles: true}})); S.lookup();
        await new Promise((r) => setTimeout(r, 400));
        const open = !document.querySelector('#pm-search-panel').hidden; S.resetLookup();
        return [open, !document.querySelector('#pm-search-panel').hidden, S.find.q]; }})()""")
    assert left == [True, False, ''], left
    await pg.fill('input.pm-query', '')
    await pg.wait_for_timeout(400)


async def dates_typed(pg):
    """A date typed digit by digit is used once it is complete; two dates typed one after the other are both used."""
    await pg.click('.pm-tabs button[data-tab=report]')
    await pg.wait_for_timeout(300)
    await pg.select_option('select[data-h=period]', 'custom')
    typed = """(dates) => dates.forEach(([h, v]) => {
        const i = document.querySelector(`.pm-changes-dates [data-h=${h}]`);
        i.value = v; i.dispatchEvent(new Event('change', {bubbles: true})); })"""
    values = "['from', 'to'].map((h) => document.querySelector(`.pm-changes-dates [data-h=${h}]`).value)"
    await pg.evaluate(typed, [['from', '2026-12-20'], ['to', '2026-12-24']])
    await pg.wait_for_timeout(1200)
    assert await pg.evaluate(values) == ['2026-12-20', '2026-12-24']
    # the year on its way (0002, 0020, ...): the other date does not follow it
    await pg.evaluate(typed, [['to', '0002-12-26']])
    await pg.wait_for_timeout(100)
    await pg.evaluate(typed, [['to', '2026-12-26']])
    await pg.wait_for_timeout(1200)
    assert await pg.evaluate(values) == ['2026-12-20', '2026-12-26']


async def selected_text_stays(pg):
    """A text selected in the port list to be copied is still selected after a refresh."""
    await pg.click('.pm-tabs button[data-tab=list]')
    await pg.wait_for_timeout(400)
    text = await pg.evaluate("""(() => { const td = document.querySelector('#app tbody tr td:nth-child(2)');
        document.getSelection().selectAllChildren(td); return String(document.getSelection()); })()""")
    await pg.wait_for_timeout(50)
    await pg.evaluate(f"{P}.load()")
    await pg.wait_for_timeout(300)
    assert text and await pg.evaluate("String(document.getSelection())") == text
    # the button Refresh does not wait for it
    row = "document.querySelector('#app tbody tr').dataset.old = '1'"
    await pg.evaluate(row)
    await pg.click('.pm-toolbar button:text-is("Refresh")')
    await pg.wait_for_timeout(300)
    assert await pg.locator('#app tbody tr[data-old]').count() == 0, 'not drawn again'
    await pg.evaluate("document.getSelection().removeAllRanges()")


async def date_typed_before_leaving(pg):
    """A date typed just before another view is opened does not take the answer of that view."""
    await pg.click('.pm-tabs button[data-tab=report]')
    await pg.wait_for_timeout(300)
    await pg.evaluate("""(() => { const i = document.querySelector('.pm-changes-dates [data-h=from]');
        i.value = '2026-12-10'; i.dispatchEvent(new Event('change', {bubbles: true}));
        document.querySelector('.pm-views button[data-view=discover]').click(); })()""")
    await pg.wait_for_timeout(1300)
    assert await pg.locator('.pm-find-discover').count() == 1 and await pg.locator('.pm-changes-info').count() == 0


async def check_page(browser):
    pg = await open_page(browser, 'face')
    # (the change history: LinkLens Pro)
    changes = (dates_typed, date_typed_before_leaving) if await pg.evaluate(f"!!{P}.pro()") else ()
    for step in (input_method_in_the_search_box, other_hosts_clear_the_lookup, selected_text_stays) + changes:
        await step(pg)
        print('%s: ok' % step.__name__)
    assert not pg.errs, pg.errs
    await pg.close()


async def main():
    async with async_playwright() as p:
        exe = os.environ.get('LINKLENS_CHROMIUM')
        browser = await p.chromium.launch(**({'executable_path': exe} if exe else {}))
        await check_editor(browser)
        await check_page(browser)
        await browser.close()
    print('USER ACTION TESTS PASSED')


if __name__ == '__main__':
    asyncio.run(main())
