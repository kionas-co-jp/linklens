# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Browser test of the map editor (demo page, layouts stored in localStorage)."""
import asyncio
import base64
import json
import os
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
# screenshots: next to the demo page, or in the folder LINKLENS_SHOTS (docs: the screenshots of the READMEs)
OUT = os.environ.get('LINKLENS_SHOTS') or os.path.join(H, 'demo')


async def right_angle_lines(pg, T, center):
    """Right-angle lines: the shape of the selected line (panel), its middle segment moved by the handle; the map's
    setting for the lines without a shape of their own; kept by the layout sanitizing; "Straighten" makes a straight
    line; the draw.io export routes them orthogonally. The custom line selected is left curved as before."""
    line = f"{T}.st.layout.custom_links[0]"
    # horizontal / vertical segments only (the points of the line's geometry)
    straight_segments = f"""(() => {{ const W = {T}.world(), l = W.links.find((x) => x.id === {line}.id);
        const g = {T}.lineGeom(W.nodes[l.a], W.nodes[l.b], l);
        return !!g.points && g.points.slice(1).every((q, i) => q.x === g.points[i].x || q.y === g.points[i].y); }})()"""
    bend0 = await pg.evaluate(f"{line}.bend")
    await pg.click('.pmx-panel [data-f=shape][data-seg=elbow]')
    assert await pg.evaluate(f"{line}.shape") == 'elbow'
    assert await pg.evaluate(straight_segments)
    lid = await pg.evaluate(f"{line}.id")
    assert 'L' in await pg.get_attribute(f'.pmx-link[data-id="{lid}"] .pmx-line', 'd')
    hx, hy = await center('.pmx-handle')
    await pg.mouse.move(hx, hy)
    await pg.mouse.down()
    await pg.mouse.move(hx + 40, hy + 40, steps=5)
    await pg.mouse.up()
    assert await pg.evaluate(f"{line}.bend") != bend0
    assert await pg.evaluate(straight_segments), 'still right angles after moving the middle segment'
    # the map's setting: lines without a shape of their own (an LLDP line)
    auto = await pg.evaluate(f"{T}.world().links.find((l) => l.auto && !l.skip).id")
    assert not await pg.evaluate(f"{T}.isElbow({T}.world().links.find((l) => l.id === '{auto}'))")
    await pg.check('input[data-s=elbow]')
    assert await pg.evaluate(f"{T}.st.layout.settings.elbow") is True
    assert await pg.evaluate(f"{T}.isElbow({T}.world().links.find((l) => l.id === '{auto}'))")
    # sanitizing: shape and setting kept, an unknown shape dropped
    kept = await pg.evaluate(f"""(() => {{ const L = JSON.parse(JSON.stringify({T}.st.layout));
        L.links.x = {{shape: 'zigzag', bend: 3}};
        const N = {T}.normalizeLayout(L);
        return [N.settings.elbow, N.custom_links[0].shape, 'shape' in N.links.x]; }})()""")
    assert kept == [True, 'elbow', False], kept
    # straighten (an LLDP line): straight, and stays so with the map's setting on
    await pg.evaluate(f"{T}.select({{kind: 'link', id: '{auto}'}})")
    await pg.click('.pmx-panel [data-p=straight]')
    assert await pg.evaluate(f"[{T}.st.layout.links['{auto}'].shape, {T}.st.layout.links['{auto}'].bend]") == ['curve', 0]
    await pg.uncheck('input[data-s=elbow]')
    await pg.evaluate(f"{T}.select({{kind: 'link', id: {line}.id}})")
    await pg.click('.pmx-panel [data-f=shape][data-seg=curve]')
    assert await pg.evaluate(f"{line}.shape") == 'curve'


async def sketch_straight_lines(pg, T):
    """Sketch mode: a straight horizontal or vertical line (a right-angle line between aligned devices) is drawn. Its
    bounding box has no width or height, so a filter region relative to it was empty and the line was missing. The
    pixels of a strip along each such line, with the sketch filter and without, are compared."""
    ink = """async (png) => { const im = new Image(); im.src = 'data:image/png;base64,' + png; await im.decode();
        const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
        const g = c.getContext('2d'); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data;
        const bg = [d[0], d[1], d[2]]; let n = 0;
        for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 90) n++;
        return n; }"""
    strips = """(() => { const view = document.querySelector('.pmx-svg').getBoundingClientRect();
        return [...document.querySelectorAll('.pmx-line')].filter((l) => { const b = l.getBBox(); return b.width < 0.01 || b.height < 0.01; })
          .map((l) => l.getBoundingClientRect()).filter((r) => r.left > view.left && r.right < view.right && r.top > view.top && r.bottom < view.bottom)
          .map((r) => ({x: r.left - 6, y: r.top - 6, width: r.width + 12, height: r.height + 12})); })()"""
    await pg.evaluate(f"{T}.st.layout.settings.elbow = true; LinkLensMap.redraw()")
    await pg.click('.pmx-zoom [data-z=fit]')
    await pg.wait_for_timeout(150)
    clips = await pg.evaluate(strips)
    assert clips, 'straight right-angle lines on the demo map'
    plain = [await pg.evaluate(ink, base64.b64encode(await pg.screenshot(clip=c)).decode()) for c in clips]
    await pg.evaluate(f"{T}.st.layout.settings.sketch = true; LinkLensMap.redraw()")
    sketch = [await pg.evaluate(ink, base64.b64encode(await pg.screenshot(clip=c)).decode()) for c in clips]
    assert all(p > 10 and s >= 0.9 * p for p, s in zip(plain, sketch)), ('straight lines in sketch mode', plain, sketch)
    await pg.evaluate(f"{T}.st.layout.settings.sketch = false; {T}.st.layout.settings.elbow = false; LinkLensMap.redraw()")


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**({'executable_path': os.environ['LINKLENS_CHROMIUM']} if os.environ.get('LINKLENS_CHROMIUM') else {}))
        ctx = await b.new_context(viewport={'width': 1440, 'height': 940}, accept_downloads=True)
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.goto('file://' + os.path.join(H, 'demo/index.html') + '?zbxlang=ja_JP')
        await pg.evaluate("localStorage.clear(); localStorage.setItem('linklens.tab','topology')")
        await pg.reload()
        await pg.wait_for_timeout(600)
        await pg.screenshot(path=os.path.join(OUT, 'screenshot_map_view.png'))

        T = 'LinkLensMap._test'
        # flow animation: the way most of the traffic goes. An LLDP link has the metrics of its port at a (in: from b
        # to a, out: from a to b) and is drawn from a to b; "to-a" runs the flow backwards.
        flows = await pg.evaluate(f"""(() => {{
            const W = {T}.world(), r = [];
            document.querySelectorAll('.pmx-link').forEach((g) => {{
                const f = g.querySelector('.pmx-flow'), l = W.links.find((x) => x.id === g.dataset.id);
                if (f && l.auto) r.push([f.classList.contains('to-a'), getComputedStyle(f).animationDirection,
                    (l.metric.in || 0) > (l.metric.out || 0)]);
            }});
            return r;
        }})()""")
        assert flows and all(to_a == more_in and (d == 'reverse') == to_a for to_a, d, more_in in flows), flows
        assert any(f[0] for f in flows) and not all(f[0] for f in flows), 'flows both ways in the demo'
        # a line drawn by hand bound to a port: the port is at its start, unless only its end is that port's host
        ends = await pg.evaluate(f"""(() => {{
            const st = {T}.st, h = st.data.hosts[0], keep = st.layout.custom_links;
            const bind = {{hostid: h.hostid, ifindex: 1}}, host = 'h:' + h.hostid, other = st.data.nodes.find((n) => n.id !== host).id;
            st.layout.custom_links = [{{id: 'l:t1', a: other, b: host, bind}}, {{id: 'l:t2', a: host, b: other, bind}}];
            const W = {T}.world(), r = ['l:t1', 'l:t2'].map((id) => W.links.find((l) => l.id === id).metricAtB);
            st.layout.custom_links = keep;
            return r;
        }})()""")
        assert ends == [True, False], ends
        await pg.click('[data-a=edit]')
        # --- add areas by drag&drop from palette
        stage = await pg.query_selector('.pmx-stage')
        sb = await stage.bounding_box()

        async def drop(kind, x, y):
            await pg.drag_and_drop(f'[data-add={kind}]', '.pmx-stage', target_position={'x': x, 'y': y})
            await pg.wait_for_timeout(80)
        await drop('area', 300, 200)

        # move node core-sw01 by dragging
        async def center(sel):
            bb = await (await pg.query_selector(sel)).bounding_box()
            return bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
        n_before = await pg.evaluate(f"{T}.world().nodes[Object.keys({T}.world().nodes).find(k=>{T}.world().nodes[k].label==='RT01')]")
        x, y = await center('.pmx-node:has(text:text-is("RT01")) .pmx-box')
        await pg.mouse.move(x, y)
        await pg.mouse.down()
        await pg.mouse.move(x + 60, y - 80, steps=8)
        await pg.mouse.up()
        n_after = await pg.evaluate(f"{T}.world().nodes[Object.keys({T}.world().nodes).find(k=>{T}.world().nodes[k].label==='RT01')]")
        assert (n_after['x'], n_after['y']) != (n_before['x'], n_before['y']), 'drag node'

        # regression: undo/redo after the first drag must not move other devices
        def pos():
            return pg.evaluate(f"(()=>{{const W={T}.world(); return Object.values(W.nodes).filter(n=>n.label!=='RT01').map(n=>[n.id,n.x,n.y]);}})()")

        others = await pos()
        await pg.keyboard.press('Control+z')
        await pg.keyboard.press('Control+y')
        assert await pos() == others, 'other nodes moved after undo/redo'
        # add custom firewall + cloud via click, then connect with connector handle
        await pg.click('[data-add=cloud]')
        await pg.wait_for_timeout(80)
        cloud = await pg.evaluate(f"{T}.st.sel.id")
        # above core-sw01 (RT01 can be at the right edge of the map, under the property panel), at the height of RT01
        top_x = await pg.evaluate(f"Object.values({T}.world().nodes).find(n=>n.label==='core-sw01').x")
        await pg.evaluate(f"(()=>{{const c={T}.st.layout.custom_nodes.find(n=>n.id==='{cloud}'); c.x={top_x}; c.y={n_after['y']}-200; c.label='インターネット (KDDI)'; c.sub='光回線 1Gbps';}})()")
        await pg.click('[data-add=firewall]')
        await pg.wait_for_timeout(80)
        fw = await pg.evaluate(f"{T}.st.sel.id")
        await pg.evaluate(f"(()=>{{const c={T}.st.layout.custom_nodes.find(n=>n.id==='{fw}'); c.x={top_x}; c.y={n_after['y']}-100; c.label='FW01';}})()")
        await pg.evaluate("LinkLensMap.redraw()")
        # bring both into view whatever the size of the network (they sit above the top row of devices)
        await pg.click('.pmx-zoom [data-z=fit]')
        await pg.wait_for_timeout(150)
        # connector drag: fw selected -> drag "+" to cloud
        await pg.evaluate(f"LinkLensMap._test.st.sel={{kind:'node',id:'{fw}'}}; LinkLensMap.redraw()")
        cx, cy = await center('.pmx-conn circle')
        tx, ty = await center(f'.pmx-node[data-id="{cloud}"] .pmx-box')
        await pg.mouse.move(cx, cy)
        await pg.mouse.down()
        await pg.mouse.move(tx, ty, steps=10)
        await pg.mouse.up()
        nl = await pg.evaluate(f"{T}.st.layout.custom_links.length")
        assert nl == 1, nl
        # link tool: fw -> RT01 (nothing selected: no property panel over RT01 at the right edge of the map)
        await pg.keyboard.press('Escape')
        await pg.click('[data-a=tool-link]')
        fx, fy = await center(f'.pmx-node[data-id="{fw}"] .pmx-box')
        rx, ry = await center('.pmx-node:has(text:text-is("RT01")) .pmx-box')
        await pg.mouse.move(fx, fy)
        await pg.mouse.down()
        await pg.mouse.move(rx, ry, steps=10)
        await pg.mouse.up()
        await pg.keyboard.press('Escape')
        assert await pg.evaluate(f"{T}.st.layout.custom_links.length") == 2
        # set link label via panel
        lid = await pg.evaluate(f"{T}.st.layout.custom_links[0].id")
        await pg.evaluate("LinkLensMap._test.ed.edit=true")
        lx, ly = await center(f'.pmx-link[data-id="{lid}"] .pmx-line')
        await pg.mouse.click(lx, ly)
        await pg.fill('.pmx-panel [data-f=label]', 'WAN')
        await pg.click('.pmx-panel [data-seg=dashed]')
        # bend link by drag
        hx, hy = await center('.pmx-handle')
        await pg.mouse.move(hx, hy)
        await pg.mouse.down()
        await pg.mouse.move(hx + 50, hy, steps=5)
        await pg.mouse.up()
        assert abs(await pg.evaluate(f"{T}.st.layout.custom_links[0].bend")) > 10
        await right_angle_lines(pg, T, center)
        # note
        await drop('note', 1150, 120)
        await pg.fill('.pmx-panel [data-f=text]', '2026/11 配線変更予定\nGi1/0/24 → 予備')
        # note size: the handle at the bottom right corner of the selected note scales it (text too); undone in one step
        await pg.click('[data-add=note]')
        await pg.wait_for_timeout(80)
        nid = await pg.evaluate(f"{T}.st.sel.id")
        paper = f'.pmx-note[data-id="{nid}"] rect.paper'
        w0 = (await (await pg.query_selector(paper)).bounding_box())['width']
        hx, hy = await center('.pmx-handle[data-kind=nresize]')
        await pg.mouse.move(hx, hy)
        await pg.mouse.down()
        await pg.mouse.move(hx + 90, hy + 40, steps=6)
        await pg.mouse.up()
        note = f"{T}.st.layout.notes.find(n=>n.id==='{nid}')"
        k = await pg.evaluate(f"{note}.scale")
        assert k and k > 1.3, k
        w1 = (await (await pg.query_selector(paper)).bounding_box())['width']
        assert abs(w1 / w0 / k - 1) < 0.06, (w0, w1, k)  # drawn scaled (the frame line keeps its width)
        nx, ny = await center('.pmx-handle[data-kind=nresize]')
        assert abs(nx - hx - 90) < 25 and abs(ny - hy - 40) < 40, 'handle follows the pointer'
        await pg.mouse.move(nx, ny)
        await pg.mouse.down()
        await pg.mouse.move(nx - 2000, ny - 2000, steps=4)
        await pg.mouse.up()
        assert await pg.evaluate(f"{note}.scale") == 0.5, 'smallest size'
        await pg.evaluate(f"{T}.undo()")
        assert await pg.evaluate(f"{note}.scale") == k, 'undo: one step per drag'
        await pg.evaluate(f"{T}.undo(); {T}.undo()")
        assert await pg.evaluate(f"{T}.st.layout.notes.length") == 1
        assert await pg.evaluate(f"{T}.normalizeLayout({{notes: [{{x: 0, y: 0, scale: 9}}, {{x: 0, y: 0, scale: 'x'}}]}}).notes.map(n=>n.scale)") == [4, None]
        # area title + resize and position it around access switches
        await pg.evaluate(f"""(()=>{{const W={T}.world(); const acc=Object.values(W.nodes).filter(n=>/access/.test(n.label));
            const a={T}.st.layout.areas[0]; const xs=acc.map(n=>n.x), ys=acc.map(n=>n.y);
            a.x=Math.min(...xs)-120; a.y=Math.min(...ys)-60; a.w=Math.max(...xs)-Math.min(...xs)+240; a.h=120; a.title='2F フロアスイッチ';
            {T}.st.layout.areas.push({{id:'a:x',x:a.x, y:a.y+150, w:a.w, h:330, title:'2F 執務エリア', color:'#8be0b3'}});
            {T}.st.sel=null; LinkLensMap.redraw();}})()""")
        # hide an ext node via Delete key
        await pg.evaluate(f"""(()=>{{const W={T}.world(); const id=Object.keys(W.nodes).find(k=>W.nodes[k].label==='SEP00AABB0206');
            {T}.st.sel={{kind:'node',id}}; LinkLensMap.redraw();}})()""")
        await pg.mouse.click(sb['x'] + 5, sb['y'] + 5)  # focus page (bg click deselects) -> reselect
        await pg.evaluate(f"""(()=>{{const W={T}.world(); const id=Object.keys(W.nodes).find(k=>W.nodes[k].label==='SEP00AABB0206'); {T}.st.sel={{kind:'node',id}};}})()""")
        await pg.keyboard.press('Delete')
        assert await pg.evaluate("document.querySelector('.pmx-hcount').textContent") == '1'
        # undo / redo
        await pg.keyboard.press('Control+z')
        assert await pg.evaluate("document.querySelector('.pmx-hcount').textContent") == '0'
        await pg.keyboard.press('Control+y')
        assert await pg.evaluate("document.querySelector('.pmx-hcount').textContent") == '1'
        # auto arrange: pick a style from the menu (confirm dialog accepted) -> LLDP devices re-placed,
        # manually added ones kept; undo restores the style and the dragged position
        rt01 = f"(()=>{{const W={T}.world(); const n=Object.values(W.nodes).find(n=>n.label==='RT01'); return [n.x,n.y];}})()"
        dragged = await pg.evaluate(rt01)
        # menus: the button of the open one closes it; the menu of another button opens at once and stays open
        menus = []
        for a in ('bg', 'bg', 'relayout', 'bg', 'bg'):
            await pg.click(f'[data-a={a}]')
            await pg.wait_for_timeout(50)
            menus.append(await pg.evaluate("document.querySelectorAll('.pmx-menu').length"))
        assert menus == [1, 0, 1, 1, 0], menus
        await pg.click('[data-a=relayout]')
        assert await pg.evaluate("[...document.querySelectorAll('.pmx-menu div')].map(e=>e.textContent.trim())") == \
            ['✓ 階層(上から下)', '階層(左から右)', '放射状(コアを中心に)', '格子状']
        await pg.click('.pmx-menu div[data-i="1"]')
        await pg.wait_for_timeout(150)
        assert await pg.evaluate(f"{T}.st.layout.settings.arrange") == 'lr'
        assert await pg.evaluate(rt01) != dragged, 'auto arrange keeps the dragged position'
        assert await pg.evaluate(f"{T}.st.layout.custom_nodes.length") == 2
        await pg.keyboard.press('Control+z')
        assert await pg.evaluate(f"{T}.st.layout.settings.arrange") == 'tb' and await pg.evaluate(rt01) == dragged
        await pg.keyboard.press('Control+y')
        assert await pg.evaluate(f"{T}.st.layout.settings.arrange") == 'lr'
        for style in ('radial', 'grid', 'tb', 'lr'):  # every style places every node
            placed = await pg.evaluate(f"""(()=>{{const d=LinkLens._test.S.graph, ids=d.nodes.map(n=>n.id);
                const p={T}.arrangeLayout('{style}', ids, d.links.map(l=>[l.a,l.b]), new Set(), ()=>140);
                return ids.every(id=>p[id] && isFinite(p[id].x) && isFinite(p[id].y)) &&
                    new Set(ids.map(id=>p[id].x+','+p[id].y)).size === ids.length;}})()""")
            assert placed, style
        await arrange_core(pg, T)
        # save
        await pg.click('[data-a=save]')
        await pg.fill('.pmx-modal input', '本社2F ネットワーク図')
        await pg.click('.pmx-modal [data-r="1"]')
        await pg.wait_for_timeout(300)
        assert not await pg.evaluate("document.querySelector('.pmx-dirty').classList.contains('show')")
        await pg.click('.pmx-zoom [data-z=fit]')
        await pg.wait_for_timeout(200)
        await pg.screenshot(path=os.path.join(OUT, 'screenshot_map_edit.png'))
        # PNG export
        await pg.click('[data-a=more]')
        assert await pg.evaluate("document.querySelector('.pmx-menu div[data-i=\"0\"]').textContent") == '画像で保存'
        async with pg.expect_download() as dl:
            await pg.click('.pmx-menu div[data-i="0"]')
        d = await dl.value
        await d.save_as(os.path.join(H, 'demo/export.png'))
        # reload: layout restored
        await pg.reload()
        await pg.wait_for_timeout(800)
        sel = await pg.evaluate("document.querySelector('[data-a=pick]').value")
        assert sel == '本社2F ネットワーク図', sel
        assert await pg.evaluate(f"{T}.st.layout.custom_nodes.length") == 2
        assert await pg.evaluate(f"{T}.st.layout.notes.length") == 1
        assert await pg.evaluate(f"{T}.st.layout.settings.arrange") == 'lr', 'arrange style saved with the layout'
        # the page shows other hosts (the map is mounted with another scope): the layout shown last for those, here none
        scope = await pg.evaluate(f"{T}.st.ctx.scopeKey")
        for key, name in (('other', ''), (scope, '本社2F ネットワーク図')):
            await pg.evaluate(f"key => {{ const t = {T}; "
                              "LinkLensMap.mount(t.st.root.parentNode, Object.assign({}, t.st.ctx, {scopeKey: key})); }", key)
            await pg.wait_for_timeout(300)
            assert await pg.evaluate(f"[{T}.ed.current, document.querySelector('[data-a=pick]').value]") == [name, name]
        # traffic labels: bps (default) / % / none
        pills = "[...document.querySelectorAll('.pmx-pilltxt')].map(e=>e.textContent)"
        assert await pg.evaluate("document.querySelector('[data-a=label]').value") == 'traffic'
        assert any('bps' in t for t in await pg.evaluate(pills)), 'bps labels'
        await pg.click('[data-a=view]')  # display settings: popover
        await pg.select_option('[data-a=label]', 'util')
        assert await pg.evaluate(f"[{T}.st.layout.settings.traffic, {T}.st.layout.settings.util]") == [True, True]
        assert any(t.endswith('%') for t in await pg.evaluate(pills)) and \
            not any('bps' in t for t in await pg.evaluate(pills)), 'utilization labels'
        await pg.select_option('[data-a=label]', '')
        assert await pg.evaluate(f"{T}.st.layout.settings.traffic") is False
        assert not any('bps' in t or t.endswith('%') for t in await pg.evaluate(pills)), 'no traffic labels'
        await pg.select_option('[data-a=label]', 'traffic')
        await pg.keyboard.press('Escape')
        assert await pg.evaluate("document.querySelector('.pmx-pop-view').hidden"), 'Esc closes the display popover'
        await sketch_straight_lines(pg, T)
        # sketch mode screenshot (view mode)
        await pg.evaluate(f"{T}.st.layout.settings.sketch=true; LinkLensMap.redraw()")
        await pg.screenshot(path=os.path.join(H, 'demo/shot_sketch.png'))
        # data refresh keeps editor state
        await pg.evaluate("LinkLens._test.S.graph && LinkLensMap.setData(LinkLens._test.S.graph)")
        # areas: a new area over a device does not take it in; only devices dragged into the area move with it
        await pg.evaluate(f"{T}.st.layout.settings.sketch=false; {T}.setEdit(true)")
        await pg.wait_for_timeout(100)
        await pg.click('.pmx-zoom [data-z=fit]')
        await pg.wait_for_timeout(150)
        rt_id = await pg.evaluate(f"Object.values({T}.world().nodes).find(n=>n.label==='RT01').id")
        rt_pos = f"(()=>{{const n={T}.world().nodes['{rt_id}']; return [n.x,n.y];}})()"
        p0 = await pg.evaluate(rt_pos)
        await pg.evaluate(f"{T}.addItem('area', {p0[0]}, {p0[1]})")
        aid = await pg.evaluate(f"{T}.st.sel.id")
        area = f"{T}.st.layout.areas.find(a=>a.id==='{aid}')"
        assert await pg.evaluate(f"{area}.members") == []
        # a free point of the area (not covered by a device or a line)
        free_pt = f"""(()=>{{const id='{aid}', r=document.querySelector(`.pmx-area[data-id="${{id}}"] .pmx-area-box`).getBoundingClientRect();
            for (let fy=0.9; fy>0.1; fy-=0.1) for (let fx=0.1; fx<0.9; fx+=0.1) {{
                const x=r.left+r.width*fx, y=r.top+r.height*fy, k=document.elementFromPoint(x,y)?.closest('[data-kind]');
                if (k && k.dataset.kind==='area' && k.dataset.id===id) return [x,y];
            }} return null;}})()"""

        async def drag(x, y, dx, dy):
            await pg.mouse.move(x, y)
            await pg.mouse.down()
            await pg.mouse.move(x + dx, y + dy, steps=8)
            await pg.mouse.up()
            await pg.wait_for_timeout(60)
        a0 = await pg.evaluate(f"[{area}.x, {area}.y]")
        await drag(*await pg.evaluate(free_pt), 120, 80)
        assert await pg.evaluate(f"[{area}.x, {area}.y]") != a0, 'area moved'
        assert await pg.evaluate(rt_pos) == p0, 'device below a new area moved with it'
        # drag RT01 into the area: it becomes a member and moves with the area
        x, y = await center(f'.pmx-node[data-id="{rt_id}"] .pmx-box')
        ab = await (await pg.query_selector(f'.pmx-area[data-id="{aid}"] .pmx-area-box')).bounding_box()
        await drag(x, y, ab['x'] + ab['width'] * 0.5 - x, ab['y'] + ab['height'] * 0.5 - y)
        assert await pg.evaluate(f"{area}.members") == [rt_id]
        assert await pg.evaluate("document.querySelectorAll('.pmx-member').length") == 0  # RT01 selected, not the area
        a1, p1 = await pg.evaluate(f"[{area}.x, {area}.y]"), await pg.evaluate(rt_pos)
        await drag(*await pg.evaluate(free_pt), -100, 40)
        a2, p2 = await pg.evaluate(f"[{area}.x, {area}.y]"), await pg.evaluate(rt_pos)
        assert a2 != a1 and [p2[0] - p1[0], p2[1] - p1[1]] == [a2[0] - a1[0], a2[1] - a1[1]], 'member moved with the area'
        assert await pg.evaluate("document.querySelectorAll('.pmx-member').length") == 1  # member framed
        # "Release all" / undo / "Add everything inside"
        await pg.click('.pmx-panel [data-p=release]')
        assert await pg.evaluate(f"{area}.members") == []
        await pg.evaluate("document.activeElement.blur()")  # the panel keeps its keys
        await pg.keyboard.press('Control+z')
        assert await pg.evaluate(f"{area}.members") == [rt_id]
        await pg.click('.pmx-panel [data-p=release]')
        await pg.click('.pmx-panel [data-p=adopt]')
        assert rt_id in await pg.evaluate(f"{area}.members")
        # drag RT01 out of the area: no longer a member
        x, y = await center(f'.pmx-node[data-id="{rt_id}"] .pmx-box')
        await drag(x, y, 0, -ab['height'] * 1.5)
        assert rt_id not in await pg.evaluate(f"{area}.members")
        # areas saved before "members" carry what is inside, then keep it as their members
        await pg.evaluate(f"delete {area}.members; {T}.select({{kind:'area',id:'{aid}'}})")
        x, y = await center(f'.pmx-node[data-id="{rt_id}"] .pmx-box')
        ab = await (await pg.query_selector(f'.pmx-area[data-id="{aid}"] .pmx-area-box')).bounding_box()
        await drag(x, y, ab['x'] + ab['width'] * 0.5 - x, ab['y'] + ab['height'] * 0.5 - y)
        assert await pg.evaluate(f"{area}.members") is None, 'older area left as it is'
        await drag(*await pg.evaluate(free_pt), 60, 0)
        assert rt_id in await pg.evaluate(f"{area}.members"), 'older area: members from what is inside'
        assert await pg.evaluate(f"{T}.normalizeLayout({{areas:[{{x:0,y:0,w:50,h:50,members:['a','a',3,'b']}}]}}).areas[0].members") == ['a', 'b']
        await multi_select(pg, T, center, drag)
        await editor_details(pg, T, center, errs)
        await layout_saving(pg, T, '本社2F ネットワーク図')
        print('errors:', errs)
        assert not errs
        print('EDITOR TESTS PASSED')
        await b.close()


async def arrange_core(pg, T):
    """Automatic arrangement: the core is the center of the network (a lone switch, not its phones; a cascade hangs
    down from its middle switch; a redundant core pair together, not the dual-homed access switches); radial: every
    device next to its own switch."""
    r = await pg.evaluate(f"""(() => {{
        const ids = [], edges = [], infra = new Set();
        const node = (id, inf) => {{ ids.push(id); if (inf) infra.add(id); return id; }};
        const leaves = (p, n) => {{ for (let i = 0; i < n; i++) edges.push([p, node(p + '-' + i)]); }};
        const graph = () => {{ const G = {T}.layerGraph(ids, edges, infra); return G.comps.map((rows) => rows.map((r) => r.slice())); }};
        const out = {{}};
        // a lone switch with 12 phones
        node('sw', 1); leaves('sw', 12);
        out.star = graph()[0][0];
        const tb = {T}.arrangeLayout('tb', ids, edges, infra, () => 140);
        out.starTop = ids.every((id) => id === 'sw' || tb[id].y > tb.sw.y);
        // a cascade rt - c1 - f0 - f1 - f2, three devices each
        ids.length = 0; edges.length = 0; infra.clear();
        let prev = node('rt', 1);
        ['c1', 'f0', 'f1', 'f2'].forEach((f) => {{ edges.push([prev, node(f, 1)]); leaves(f, 3); prev = f; }});
        out.chain = graph()[0].map((r) => r.filter((n) => infra.has(n))).filter((r) => r.length);
        // a core pair, four access switches on both, a0 and a1 also linked to each other
        ids.length = 0; edges.length = 0; infra.clear();
        node('c1', 1); node('c2', 1); edges.push(['c1', 'c2']);
        for (let i = 0; i < 4; i++) {{ const a = node('a' + i, 1); edges.push(['c1', a], ['c2', a]); leaves(a, 3); }}
        edges.push(['a0', 'a2']);
        const rows = graph()[0];
        out.pair = rows[0];
        // linked within a layer: side by side
        out.side = Math.abs(rows[1].indexOf('a0') - rows[1].indexOf('a2'));
        // upstream (routers, firewalls, Internet): above the core in tb, left of it in lr; a firewall with a switch
        // behind it stays below
        const up = new Set(['fw', 'net', 'fw2']);
        node('fw', 1); node('net', 1); node('fw2', 1); node('dmz', 1);
        edges.push(['c1', 'fw'], ['fw', 'net'], ['c2', 'fw2'], ['fw2', 'dmz']);
        const t = {T}.arrangeLayout('tb', ids, edges, infra, () => 140, up), l = {T}.arrangeLayout('lr', ids, edges, infra, () => 140, up);
        out.up = [t.net.y < t.fw.y, t.fw.y < t.c1.y, t.fw2.y > t.c1.y, l.fw.x < l.c1.x];
        // radial: each device closer to its own switch than to any other switch
        const rad = {T}.arrangeLayout('radial', ids, edges, infra, () => 140);
        const d = (a, b) => Math.hypot(rad[a].x - rad[b].x, rad[a].y - rad[b].y);
        out.radial = ids.filter((id) => !infra.has(id) && rad[id.split('-')[0]]).every((id) => {{
            const own = id.split('-')[0];
            return [...infra].every((s) => s === own || d(id, own) < d(id, s));
        }});
        return out;
    }})()""")
    assert r['star'] == ['sw'] and r['starTop'], r
    assert r['chain'] == [['f0'], ['c1', 'f1'], ['rt', 'f2']], r['chain']
    assert r['pair'] == ['c1', 'c2'], r['pair']
    assert r['side'] == 1, r['side']
    assert r['radial'], 'radial: devices next to their switch'
    assert r['up'] == [True, True, True, True], r['up']
    # a device given the router icon goes above the core when arranged again (RT01: router and bridge, a switch)
    node = "Object.values({T}.world().nodes).find(n=>n.label==='{label}')"
    rt, core = node.format(T=T, label='RT01'), node.format(T=T, label='core-sw01')
    assert await pg.evaluate(f"{rt}.type") == 'switch'
    above = f"{rt}.y < {core}.y"
    assert not await pg.evaluate(above)
    await pg.evaluate(f"{T}.st.layout.nodes[{rt}.id].icon = 'router'")
    await pg.click('[data-a=relayout]')
    await pg.click('.pmx-menu div[data-i="0"]')
    await pg.wait_for_timeout(150)
    assert await pg.evaluate(above), 'router above the core'
    await pg.keyboard.press('Control+z')
    await pg.evaluate(f"delete {T}.st.layout.nodes[{rt}.id].icon; LinkLensMap.redraw()")
    assert await pg.evaluate(f"{T}.st.layout.settings.arrange") == 'lr' and not await pg.evaluate(above)


async def multi_select(pg, T, center, drag):
    """Shift+click selects several devices; they move together (one undo step), by drag or arrow keys."""
    await pg.keyboard.press('Escape')
    await pg.click('.pmx-zoom [data-z=fit]')
    await pg.wait_for_timeout(150)
    assert 'Shift+クリックで複数選択' in await pg.inner_text('.pmx-hint'), 'hint'
    # two devices in the left half of the map (the property panel is at the right), not covered by anything
    a, b = await pg.evaluate("""(() => {
        const r = document.querySelector('.pmx-stage').getBoundingClientRect(), out = [];
        document.querySelectorAll('.pmx-node').forEach((g) => {
            const q = g.querySelector('.pmx-box').getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2;
            const k = document.elementFromPoint(x, y)?.closest('[data-kind]');
            if (x < r.left + r.width * 0.55 && y > r.top + 60 && k && k.dataset.id === g.dataset.id) out.push(g.dataset.id);
        });
        return out.slice(0, 2);
    })()""")
    sel_a, sel_b = f'.pmx-node[data-id="{a}"] .pmx-box', f'.pmx-node[data-id="{b}"] .pmx-box'
    pos = f"[{T}.world().nodes['{a}'], {T}.world().nodes['{b}']].map(n => [n.x, n.y])"
    sel = f"{T}.st.sel"
    highlighted = "[...document.querySelectorAll('.pmx-node.sel')].map(g => g.dataset.id).sort()"

    async def shift_click(s):
        await pg.keyboard.down('Shift')
        await pg.mouse.click(*await center(s))
        await pg.keyboard.up('Shift')
        await pg.wait_for_timeout(60)

    await pg.mouse.click(*await center(sel_a))
    await shift_click(sel_b)
    assert await pg.evaluate(sel) == {'kind': 'nodes', 'ids': [a, b]}
    assert await pg.evaluate(highlighted) == sorted([a, b]), 'both highlighted'
    assert await pg.evaluate("!document.querySelector('.pmx-panel') && !document.querySelector('.pmx-conn')"), 'no panel'
    # drag one of them: both move by the same distance; one undo step puts both back
    p0 = await pg.evaluate(pos)
    await drag(*await center(sel_b), 40, 60)
    p1 = await pg.evaluate(pos)
    d = [p1[0][0] - p0[0][0], p1[0][1] - p0[0][1]]
    assert d != [0, 0] and d == [p1[1][0] - p0[1][0], p1[1][1] - p0[1][1]], (p0, p1)
    assert (await pg.evaluate(sel))['kind'] == 'nodes', 'still selected after the drag'
    await pg.keyboard.press('Control+z')
    assert await pg.evaluate(pos) == p0, 'one undo step'
    await pg.keyboard.press('Control+y')
    # arrow keys move both
    await pg.keyboard.press('ArrowRight')
    p2 = await pg.evaluate(pos)
    assert [p2[0][0] - p1[0][0], p2[1][0] - p1[1][0]] == [2, 2], (p1, p2)
    # Shift+click on a selected device takes it out; a click without moving on one of the selection selects it alone
    await shift_click(sel_b)
    assert await pg.evaluate(sel) == {'kind': 'node', 'id': a}
    await shift_click(sel_b)
    await pg.mouse.click(*await center(sel_b))
    assert await pg.evaluate(sel) == {'kind': 'node', 'id': b}
    # Shift and drag in one go: adds the device and moves the selection
    p3 = await pg.evaluate(pos)
    x, y = await center(sel_a)
    await pg.keyboard.down('Shift')
    await drag(x, y, -40, 40)
    await pg.keyboard.up('Shift')
    p4 = await pg.evaluate(pos)
    assert await pg.evaluate(sel) == {'kind': 'nodes', 'ids': [b, a]}
    assert p4[0] != p3[0] and [p4[0][0] - p3[0][0], p4[0][1] - p3[0][1]] == [p4[1][0] - p3[1][0], p4[1][1] - p3[1][1]]
    # Delete hides both LLDP devices (undone), Esc deselects
    await pg.keyboard.press('Delete')
    assert await pg.evaluate(f"[{T}.st.layout.nodes['{a}'].hidden, {T}.st.layout.nodes['{b}'].hidden]") == [True, True]
    assert await pg.evaluate(sel) is None
    await pg.keyboard.press('Control+z')
    assert await pg.evaluate(f"!{T}.st.layout.nodes['{a}'].hidden && !{T}.st.layout.nodes['{b}'].hidden")
    await pg.keyboard.press('Escape')
    assert await pg.evaluate(sel) is None and await pg.evaluate(highlighted) == []


async def editor_details(pg, T, center, errs):
    """A click that changes nothing leaves the layout as saved; keys while dragging; what a step of the history
    restores; Esc and the window size in full screen; the keys of the name dialog; the dot for unsaved changes; the
    names of the "Hidden" menu; a background image whose file name does not say what it is; very large maps."""
    st, ed = f"{T}.st", f"{T}.ed"
    world_link = f"{T}.world().links.find((l) => l.auto && !l.skip && !{st}.layout.links[l.id])"
    # --- an LLDP device / line selected and nothing changed: no entry of the layout is made for it
    same = await pg.evaluate(f"""(() => {{ const L = {st}.layout, n = Object.values({T}.world().nodes).find((x) => x.auto && !x.hidden);
        const had = L.nodes[n.id]; delete L.nodes[n.id];
        const before = {T}.layoutJson(L);
        {T}.select({{kind: 'node', id: n.id}}); {T}.select({{kind: 'link', id: {world_link}.id}});
        const after = {T}.layoutJson(L);
        if (had) L.nodes[n.id] = had;
        return before === after; }})()""")
    assert same, 'selecting a device / line found by LLDP changed the layout'
    # --- arrow keys with a line selected: nothing moves, no step
    steps = await pg.evaluate(f"{ed}.undo.length")
    await pg.keyboard.press('ArrowRight')
    assert await pg.evaluate(f"{ed}.undo.length") == steps, 'arrow key with a line selected: a step'
    # --- Delete / Ctrl+Z while a note is dragged: not done (the drag goes on, nothing is thrown)
    await pg.click('[data-add=note]')
    await pg.wait_for_timeout(80)
    nid = await pg.evaluate(f"{st}.sel.id")
    note = f"{st}.layout.notes.find((n) => n.id === '{nid}')"
    x0 = await pg.evaluate(f"{note}.x")
    x, y = await center(f'.pmx-note[data-id="{nid}"] rect.paper')
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x + 30, y + 10, steps=3)
    await pg.keyboard.press('Delete')
    await pg.mouse.move(x + 60, y + 20, steps=3)
    await pg.keyboard.press('Control+z')
    await pg.mouse.move(x + 90, y + 30, steps=3)
    await pg.mouse.up()
    await pg.wait_for_timeout(60)
    assert not errs, errs
    assert await pg.evaluate(f"!!{note} && {note}.x > {x0}"), 'the note dragged is still there, moved'
    # --- typing in a field right after Undo is a step of its own (and nothing is left to redo)
    await pg.fill('.pmx-panel [data-f=text]', 'a')
    await pg.evaluate(f"{T}.undo()")
    steps = await pg.evaluate(f"[{ed}.undo.length, {ed}.redo.length]")
    await pg.fill('.pmx-panel [data-f=text]', 'b')
    assert await pg.evaluate(f"[{ed}.undo.length, {ed}.redo.length]") == [steps[0] + 1, 0], 'typing after Undo'
    # --- the display settings are no steps: Undo of the step before leaves them as they are
    await pg.click('[data-a=view]')
    await pg.click('label:has(input[data-s=ports])')
    await pg.keyboard.press('Escape')
    ports = await pg.evaluate(f"{st}.layout.settings.ports")
    await pg.evaluate(f"{T}.undo()")
    assert await pg.evaluate(f"{st}.layout.settings.ports") == ports, 'Undo changed a display setting'
    await pg.click('[data-a=view]')
    await pg.click('label:has(input[data-s=ports])')
    await pg.keyboard.press('Escape')
    # --- L3 view: a setting of the edit bar is a step there too, undone as in the physical view
    await pg.click('[data-a=mode-l3]')
    await pg.wait_for_timeout(500)
    elbow = await pg.evaluate(f"{st}.layout.settings.elbow")
    await pg.click('label:has(input[data-s=elbow])')
    assert await pg.evaluate(f"{st}.layout.settings.elbow") is not elbow
    await pg.evaluate(f"{T}.undo()")
    assert await pg.evaluate(f"{st}.layout.settings.elbow") is elbow, 'L3 view: Undo of a setting of the edit bar'
    await pg.click('[data-a=mode-l2]')
    await pg.wait_for_timeout(300)
    # --- full screen: Esc first ends the line tool / deselects, the next one leaves; the map is fitted to the window
    await pg.click('.pmx-zoom [data-z=max]')
    await pg.wait_for_timeout(100)
    await pg.click('[data-a=tool-link]')
    await pg.keyboard.press('Escape')
    assert await pg.evaluate(f"[{st}.max, {ed}.tool]") == [True, 'select'], 'Esc with the line tool: full screen left'
    await pg.evaluate(f"{T}.select({{kind: 'node', id: Object.keys({T}.world().nodes)[0]}})")
    await pg.keyboard.press('Escape')
    assert await pg.evaluate(f"[{st}.max, {st}.sel]") == [True, None], 'Esc with a selection: full screen left'
    await pg.click('.pmx-zoom [data-z=fit]')
    view = await pg.evaluate(f"{st}.view")
    await pg.set_viewport_size({'width': 1000, 'height': 900})
    await pg.wait_for_timeout(150)
    assert await pg.evaluate(f"{st}.view") != view, 'full screen: the map is not fitted to the resized window'
    await pg.keyboard.press('Escape')
    await pg.wait_for_timeout(150)
    assert await pg.evaluate(f"{st}.max") is False
    high = await pg.evaluate("""(() => { const s = document.querySelector('.pmx-svg');
        return [+s.getAttribute('height'), Math.max(520, Math.floor(innerHeight - s.getBoundingClientRect().top - 24))]; })()""")
    assert high[0] == high[1], ('height of the map after full screen in a resized window', high)
    await pg.set_viewport_size({'width': 1440, 'height': 940})
    await pg.wait_for_timeout(150)
    # --- name dialog: Esc closes it wherever the focus is; Enter on "Cancel" is Cancel
    names = await pg.evaluate(f"{ed}.layouts.length")
    for where, key in (('.pmx-modal h4', 'Escape'), ('.pmx-modal [data-r="0"]', 'Escape'), ('.pmx-modal [data-r="0"]', 'Enter')):
        await pg.click('[data-a=savemenu]')
        await pg.click('.pmx-menu div[data-i="0"]')
        if where.endswith('h4'):
            await pg.click(where)
        else:
            await pg.focus(where)
        await pg.keyboard.press(key)
        await pg.wait_for_timeout(200)
        assert await pg.locator('.pmx-modal-bg').count() == 0, ('name dialog still open', where, key)
    assert await pg.evaluate(f"{ed}.layouts.length") == names, 'Enter on "Cancel" saved'
    # --- the dot for unsaved changes: on the corner of the layout box, also with the "back" button next to it
    await pg.evaluate(f"{ed}.trail.push(''); {T}.setEdit(true)")
    dot = await pg.evaluate("""(() => { const r = (s) => document.querySelector(s).getBoundingClientRect();
        const d = r('.pmx-dirty'), s = r('[data-a=pick]'), b = r('[data-a=back]');
        return {shown: d.width > 0 && b.width > 0, on: d.left < s.right && s.right < d.right && d.top < s.top && s.top < d.bottom}; })()""")
    assert dot == {'shown': True, 'on': True}, dot
    await pg.evaluate(f"{ed}.trail.pop(); {T}.setEdit(true)")
    # --- "Hidden" menu: a device under the name the map shows (given in the editor; a group of MAC addresses)
    hid = await pg.evaluate(f"""(() => {{ const L = {st}.layout, n = {st}.data.nodes.find((x) => !x.inferred && !(L.nodes[x.id] || {{}}).hidden);
        L.nodes[n.id] = Object.assign({{}}, L.nodes[n.id], {{label: 'Renamed-1', hidden: true}});
        {st}.data.nodes.push({{id: 'g:test', kind: 'macgroup', count: 3, inferred: true}});
        L.nodes['g:test'] = {{hidden: true}};
        {T}.setEdit(true); return n.id; }})()""")
    await pg.click('[data-a=hidden]')
    menu = await pg.evaluate("[...document.querySelectorAll('.pmx-menu div')].map((e) => e.textContent)")
    group = await pg.evaluate("LinkLensI18n.tr('{n} devices', {n: 3})")
    assert any(m.endswith(' Renamed-1') for m in menu) and any(m.endswith(' ' + group) for m in menu), menu
    await pg.click('[data-a=hidden]')
    await pg.evaluate(f"""(() => {{ const L = {st}.layout; delete L.nodes['{hid}'].label; delete L.nodes['{hid}'].hidden;
        delete L.nodes['g:test']; {st}.data.nodes.pop(); {T}.setEdit(true); }})()""")
    # --- background image: a file that is none of PNG / JPEG / GIF / WebP inside (a BMP named .png) is drawn again
    src = await pg.evaluate(f"""(async () => {{
        const b = new Uint8Array(70), v = new DataView(b.buffer);
        b[0] = 0x42; b[1] = 0x4d; v.setUint32(2, 70, true); v.setUint32(10, 54, true); v.setUint32(14, 40, true);
        v.setInt32(18, 2, true); v.setInt32(22, 2, true); v.setUint16(26, 1, true); v.setUint16(28, 24, true); v.setUint32(34, 16, true);
        const url = 'data:image/png;base64,' + btoa(String.fromCharCode(...b));
        const img = new Image(); img.src = url; await img.decode();
        {T}.setBackground(url, img, 70);
        const s = {st}.layout.background.src; {T}.undo(); {T}.select(null); return s.slice(0, 22); }})()""")
    assert src.startswith('data:image/jpeg;'), src
    # --- very large maps: no list of all devices is passed as arguments of one call
    placed = await pg.evaluate(f"""(() => {{ const ids = Array.from({{length: 200000}}, (_, i) => 'x:' + i);
        return ['grid', 'tb', 'radial'].map((s) => Object.keys({T}.arrangeLayout(s, ids, [], new Set(), () => 140)).length); }})()""")
    assert placed == [200000] * 3, placed
    # --- a map can be told to fit its content again (the dashboard widget, after the devices changed)
    assert await pg.evaluate("typeof LinkLensMap.create({toolbar: false}).refit") == 'function'
    # --- a gesture ends when the pointer is no longer followed, and none is left when the map is mounted again
    held = f"{st}.drag = {{type: 'pan', pointer: 7, sx: 0, sy: 0, moved: false, vx: 0, vy: 0, click: null}}"
    lost = f"{st}.svg.dispatchEvent(new PointerEvent('lostpointercapture', {{pointerId: 7}}))"
    left = await pg.evaluate(f"(() => {{ {held}; {lost}; const a = {st}.drag; {held}; "
                             f"LinkLensMap.mount({st}.root.parentNode, {st}.ctx); return [a, {st}.drag]; }})()")
    assert left == [None, None], ('gesture left after lostpointercapture / after the map was mounted again', left)
    await pg.wait_for_timeout(300)


# the ids of the entries of a layout a page tells with a save of it ("seen"), as LayoutAccess::seen() reads them
SEEN_IDS = """(L) => { const s = {areas: {}};
    ['nodes', 'links', 'l3_nodes', 'l3_links'].forEach((k) => { s[k] = Object.keys(L[k] || {}); });
    ['custom_nodes', 'custom_links'].forEach((k) => { s[k] = (L[k] || []).map((o) => o.id); });
    (L.areas || []).forEach((a) => { s.areas[a.id] = a.members || []; });
    return s; }"""


async def layout_saving(pg, T, name):
    """Saving the layout shown (demo page: layouts in localStorage, a save takes 400 ms here): the ids of the entries
    the page was sent of it go with the save, none with a copy; it is saved for the hosts it was loaded for, and loaded
    again for the hosts the page shows; a change made while the save runs stays unsaved; a layout with more entries
    than it holds is not saved; layouts named like the properties of every object."""
    st, ed = f"{T}.st", f"{T}.ed"
    stored = f"JSON.parse(localStorage.getItem('linklens.layouts.demo'))[{json.dumps(name)}]"
    dirty = f"({T}.layoutJson({st}.layout) !== {ed}.savedJson)"
    saves = 'window.llSaves'
    await pg.evaluate(f"{T}.openLayout({json.dumps(name)})")
    await pg.wait_for_timeout(300)
    assert await pg.evaluate(f"{ed}.current") == name
    await pg.evaluate(f"""(() => {{ const api = {ed}.api, save = api.save, load = api.load;
        window.llApi = {{save, load}}; window.llSaves = []; window.llLoads = [];
        api.save = async (...a) => {{ window.llSaves.push(JSON.parse(JSON.stringify(a)));
            await new Promise((r) => setTimeout(r, 400)); return save(...a); }};
        api.load = async (...a) => {{ window.llLoads.push(JSON.parse(JSON.stringify(a))); return load(...a); }};
        {T}.setEdit(true); }})()""")
    # --- saved over the version shown: with the ids of its entries; an area added while it is saved stays unsaved
    seen = await pg.evaluate(f"({SEEN_IDS})({stored})")
    areas = await pg.evaluate(f"{st}.layout.areas.length")
    await pg.evaluate(f"{T}.addItem('note', 120, 120)")
    await pg.click('[data-a=save]')
    await pg.wait_for_timeout(150)
    await pg.evaluate(f"{T}.addItem('area', 400, 300)")
    await pg.wait_for_timeout(700)
    first = await pg.evaluate(f"{saves}[0]")
    assert [first[0], first[3], first[4]] == [name, False, seen], ('first save: name, force, seen', first[:1] + first[2:])
    assert await pg.evaluate(f"{stored}.areas.length") == areas, 'the area added while saving was saved'
    assert await pg.evaluate(dirty), 'the area added while saving is shown as saved'
    # the next save: the ids of what was saved
    seen = await pg.evaluate(f"({SEEN_IDS})({stored})")
    await pg.click('[data-a=save]')
    await pg.wait_for_timeout(700)
    second = await pg.evaluate(f"{saves}[1]")
    assert second[4] == seen and second[1]['scope'] == first[1]['scope'], second[2:]
    assert await pg.evaluate(f"[{stored}.areas.length, {dirty}]") == [areas + 1, False]
    # --- the page shows other hosts, with the same layout remembered for them: loaded again for those (the ports
    # of the hosts are asked for again); with unsaved changes it stays, saved for the hosts it was loaded for, and is
    # then loaded again for the hosts shown
    scope, other, third = ({'groupids': [g], 'hostids': []} for g in ('77', '78', '79'))
    home = await pg.evaluate(f"[{st}.ctx.scopeKey, {st}.ctx.scope || null]")
    mount = f"""([key, scope]) => {{ localStorage.setItem('linklens.layout.last.' + key, {json.dumps(name)});
        LinkLensMap.mount({st}.root.parentNode, Object.assign({{}}, {st}.ctx, {{scopeKey: key, scope}})); }}"""
    await pg.evaluate(f"{ed}.portsCache = {{'1': []}}")
    await pg.evaluate(mount, ['t-77', scope])
    await pg.wait_for_timeout(400)
    assert await pg.evaluate("window.llLoads.slice(-1)[0]") == [name, scope], 'not loaded again for other hosts'
    assert await pg.evaluate(f"[{ed}.current, {ed}.portsCache]") == [name, {}]
    loads = await pg.evaluate("window.llLoads.length")
    await pg.evaluate(f"{T}.setEdit(true); {T}.addItem('note', 160, 160)")
    await pg.evaluate(mount, ['t-78', other])
    await pg.wait_for_timeout(400)
    assert await pg.evaluate(f"[window.llLoads.length, {dirty}]") == [loads, True], 'unsaved changes not kept'
    await pg.click('[data-a=save]')
    await pg.wait_for_timeout(800)
    assert await pg.evaluate(f"{saves}.slice(-1)[0][1].scope") == scope, 'saved for other hosts than loaded for'
    assert await pg.evaluate("window.llLoads.slice(-1)[0]") == [name, other], 'not loaded again for the hosts shown'
    # --- "Save as": no ids, for the hosts of the page
    await pg.evaluate(mount, ['t-79', third])
    await pg.wait_for_timeout(400)
    await pg.click('[data-a=savemenu]')
    await pg.click('.pmx-menu div[data-i="0"]')
    await pg.fill('.pmx-modal input', 'copy-test')
    await pg.click('.pmx-modal [data-r="1"]')
    await pg.wait_for_timeout(700)
    copy = await pg.evaluate(f"{saves}.slice(-1)[0]")
    assert [copy[0], copy[1]['scope'], copy[2], copy[3], copy[4]] == ['copy-test', third, 0, False, None], copy[2:]
    # --- more entries than a layout holds: not saved
    count = await pg.evaluate(f"{saves}.length")
    await pg.evaluate(f"(() => {{ const n = {st}.layout.nodes; for (let i = 0; i < 5001; i++) n['x:big' + i] = {{x: i, y: 0}}; }})()")
    await pg.click('[data-a=save]')
    await pg.wait_for_timeout(200)
    toasts = await pg.evaluate("[...document.querySelectorAll('.pmx-toast.err')].map((e) => e.textContent)")
    assert await pg.evaluate("LinkLensI18n.tr('Layout is too large.')") in toasts, toasts
    assert await pg.evaluate(f"{saves}.length") == count, 'a layout with 5,001 devices was saved'
    await pg.evaluate(f"Object.keys({st}.layout.nodes).filter((k) => k.startsWith('x:big')).forEach((k) => delete {st}.layout.nodes[k])")
    # --- layouts named like the properties of every object (demo page storage)
    odd = await pg.evaluate(f"""(async () => {{ const api = window.llApi, names = ['__proto__', 'constructor'];
        for (const n of names) await api.save(n, {T}.normalizeLayout({{}}), 0, true, null);
        const listed = (await {ed}.api.list()).map((l) => l.name).filter((n) => names.includes(n)).sort();
        const loaded = [];
        for (const n of names) {{ const l = await api.load(n); loaded.push(l && typeof l === 'object' ? l.name : typeof l); }}
        const other = (await api.load('toString')) === null;
        for (const n of names.concat('copy-test')) await {ed}.api.remove(n);
        return [listed, loaded, other]; }})()""")
    assert odd == [['__proto__', 'constructor'], ['__proto__', 'constructor'], True], odd
    await pg.evaluate(f"(() => {{ Object.assign({ed}.api, window.llApi); }})()")
    await pg.evaluate(mount, home)
    await pg.wait_for_timeout(400)
    await pg.evaluate(f"(async () => {{ {ed}.layouts = await {ed}.api.list(); await {T}.openLayout({json.dumps(name)}); }})()")
    await pg.wait_for_timeout(300)
    assert await pg.evaluate(f"{ed}.current") == name


asyncio.run(main())
