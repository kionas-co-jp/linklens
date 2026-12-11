# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Browser test of the map features for dashboards (demo page, mock data; writes no files):
line color thresholds, the VLAN view and the L3 view (editing its positions), hosts in maintenance, problem names, links of devices / areas (saved layout: drill-down with
"back", URL), background image, and the map without toolbar of the dashboard widget (legend, device search, period,
highlighted hosts, item values, back); the front panel's connection lists stay open or closed over a refresh, and their
header follows the scrolling."""
import asyncio
import os
from playwright.async_api import async_playwright
H = os.path.dirname(os.path.abspath(__file__))
T = 'LinkLensMap._test'

# a 600x300 PNG drawn on a canvas, then set as the background image
BG = f"""(()=>{{const c=document.createElement('canvas'); c.width=600; c.height=300; const g=c.getContext('2d');
    g.fillStyle='#dfe9f3'; g.fillRect(0,0,600,300); g.strokeStyle='#7a8a99'; g.lineWidth=6; g.strokeRect(20,20,560,260);
    return new Promise((ok)=>{{const img=new Image(); img.onload=()=>{{ {T}.setBackground(c.toDataURL('image/png'), img, 5000); ok(); }};
    img.src=c.toDataURL('image/png');}});}})()"""


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**({'executable_path': os.environ['LINKLENS_CHROMIUM']} if os.environ.get('LINKLENS_CHROMIUM') else {}))
        pg = await b.new_page(viewport={'width': 1400, 'height': 950})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.goto('file://' + os.path.join(H, 'demo/index.html') + '?zbxlang=ja_JP')
        await pg.evaluate("localStorage.clear()")
        await pg.reload()
        await pg.wait_for_timeout(500)
        await pg.click('.pm-tabs button[data-tab=topology]')
        await pg.wait_for_timeout(600)

        # --- line colors by utilization: fixed (yellow at 50 %, red from 100 % on), the same as the front panel ports
        assert await pg.evaluate(f"[{T}.utilColor(0), {T}.utilColor(50), {T}.utilColor(100), {T}.utilColor(150)]") == \
            ['rgb(92,201,139)', 'rgb(255,201,77)', 'rgb(255,107,107)', 'rgb(255,107,107)']
        assert await pg.evaluate(f"[25, 75].map((u) => {T}.utilColor(u) === LinkLensMap.utilColor(u))") == [True, True]
        await pg.click('[data-a=view]')
        assert await pg.locator('.pmx-pop-view input[type=number]').count() == 0, 'no threshold settings'
        legend = await pg.inner_text('.pmx-pop-view .pmx-legend')
        assert all('%d%%' % u in legend for u in (0, 25, 50, 75, 100)), legend
        await pg.keyboard.press('Escape')
        # thresholds of older layouts (settings warn / crit) are dropped
        norm = await pg.evaluate("LinkLensMap.normalizeLayout({settings: {warn: 20, crit: 60}}).settings")
        assert 'warn' not in norm and 'crit' not in norm, norm

        # --- devices from the MAC address tables: hidden by default, shown with the display setting
        inferred = await pg.evaluate(f"{T}.st.data.nodes.filter(n => n.inferred).length")
        assert inferred > 0 and await pg.locator('.pmx-node[data-id^="m:"], .pmx-node[data-id^="g:"]').count() == 0
        await pg.click('[data-a=view]')
        await pg.click('label:has(input[data-s=mac])')
        await pg.keyboard.press('Escape')
        await pg.wait_for_timeout(200)
        assert await pg.evaluate(f"{T}.st.layout.settings.mac") is True
        assert await pg.locator('.pmx-node[data-id^="m:"]').count() > 5, 'devices by MAC address'
        group = pg.locator('.pmx-node[data-id^="g:"] .pmx-box').first
        bb = await group.bounding_box()
        await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2)
        await pg.wait_for_timeout(200)
        tip = await pg.inner_text('.pm-tooltip')
        assert 'MACアドレス表から推定' in tip and '10.0.10.201' in tip, tip
        srv = await pg.evaluate(f"Object.values({T}.world().nodes).find(n => n.label === 'file-srv01')")
        assert srv and srv['type'] == 'server' and srv['hostid'], 'Zabbix host found by its IP address'
        link = await pg.evaluate(f"{T}.world().links.find(l => l.b === '{srv['id']}' || l.a === '{srv['id']}')")
        assert link and link['src']['proto'] == 'mac' and link['metric'] is not None
        await pg.click('[data-a=view]')
        await pg.click('label:has(input[data-s=mac])')
        await pg.keyboard.press('Escape')
        assert await pg.locator('.pmx-node[data-id^="m:"]').count() == 0, 'hidden again'
        await pg.mouse.move(5, 5)

        # --- VLAN view: the VLANs of the map with their names; VLAN 40: lines / devices without it faded, the trunk
        # that carries it at one end only marked as a mismatch (dashed, orange), tagged / untagged on the lines
        opts = await pg.eval_on_selector_all('[data-a=vlan] option', 'os => os.map(o => o.textContent)')
        assert opts[1:] == ['VLAN 1 default', 'VLAN 10 DATA', 'VLAN 20 VOICE', 'VLAN 30 PRINT', 'VLAN 40 CAMERA', 'VLAN 99 MGMT'], opts
        await pg.select_option('[data-a=vlan]', '40')
        await pg.wait_for_timeout(200)
        st = await pg.evaluate(f"""(() => {{const W = {T}.world(), by = (a, b) => W.links.find(l => !l.skip &&
            [W.nodes[l.a].label, W.nodes[l.b].label].sort().join('|') === [a, b].sort().join('|'));
            const s = (l) => {T}.vlanOfLink(l.src, 40), cls = (l) => document.querySelector(`.pmx-link[data-id="${{CSS.escape(l.id)}}"]`).className.baseVal;
            const mis = by('core-sw02', 'access-sw01'), up = by('core-sw01', 'access-sw01'), ap = by('access-sw01', 'ap-1f-01');
            return [s(mis), s(up), s(ap), cls(mis).includes('pmx-voff'), cls(ap).includes('pmx-voff'),
                document.querySelector(`.pmx-link[data-id="${{CSS.escape(mis.id)}}"] .pmx-line`).getAttribute('stroke-dasharray')];}})()""")
        assert st == ['mis', 't', '', False, True, '9 6'], st
        assert 'VLAN不一致' in await pg.evaluate("document.querySelector('.pmx-l-links').textContent"), 'mismatch label'
        assert await pg.locator('.pmx-node.pmx-voff').count() > 10 and await pg.locator('.pmx-node:not(.pmx-voff)').count() >= 5
        await pg.click('[data-a=view]')
        assert 'VLAN 40 CAMERA' in await pg.inner_text('.pmx-pop-view .pmx-legend')
        await pg.keyboard.press('Escape')
        await pg.select_option('[data-a=vlan]', '')
        await pg.wait_for_timeout(100)
        assert await pg.locator('.pmx-voff').count() == 0, 'all VLANs: nothing faded'
        # lists of VLANs (data of the devices) are read as merged ranges within 1..4094: one as long as a text value
        # of Zabbix can be costs no more than a short one
        got = await pg.evaluate(f"""(() => {{const big = Array(9000).fill('1-4094').join(','), t = performance.now();
            const s = [{T}.vlanOfLink({{a_pvid: null, a_tagged: big, b_pvid: null, b_tagged: big}}, 4094),
                {T}.vlanOfLink({{a_pvid: 1, a_tagged: '0-3,30-20,5000', b_pvid: 1, b_tagged: '2,3'}}, 3),
                {T}.vlanOfLink({{a_pvid: 1, a_tagged: '0-3', b_pvid: 1, b_tagged: '0-3'}}, 0),
                {T}.vlanOfLink({{a_pvid: 1, a_tagged: '10 - 12', b_pvid: 1, b_tagged: '11'}}, 12)];
            return [s, performance.now() - t < 200];}})()""")
        assert got == [['t', 't', '', 'mis'], True], got

        # --- L3 view: the routers and their subnets (arranged automatically), the /30 between the cores as one line;
        # editable (positions / bends of its own); devices in one subnet only with the display setting; back to the
        # physical view as it was
        pos = await pg.evaluate(f"Object.values({T}.world().nodes).filter(n => n.auto).map(n => [n.id, n.x, n.y]).sort()")
        await pg.click('[data-a=mode-l3]')
        await pg.wait_for_timeout(400)
        W3 = await pg.evaluate(f"""(() => {{const W = {T}.world(), N = Object.values(W.nodes);
            return {{nets: N.filter(n => n.src.kind === 'net').length, others: N.filter(n => n.src.kind !== 'net').map(n => n.label).sort(),
                p2p: W.links.filter(l => l.label === '10.0.255.0/30').length, edit: document.querySelector('[data-a=edit]').disabled,
                areas: document.querySelectorAll('.pmx-area').length}};}})()""")
        # RT01 is in one subnet only: shown as the OSPF neighbor of the cores
        assert W3 == {'nets': 10, 'others': ['RT01', 'core-sw01', 'core-sw02', 'isp-gw01'], 'p2p': 1, 'edit': False, 'areas': 0}, W3
        # routing neighbors (OSPF / BGP): dashed lines with the protocol, the state and the problem color when not up
        rt = await pg.evaluate(f"""{T}.world().links.filter(l => l.routing).map(l => [l.id, l.label, l.style]).sort()""")
        assert rt == [['rt|bgp|h:10101|x:42890b5c2c7e', 'BGP', 'dashed'], ['rt|ospf|h:10101|h:10102', 'OSPF', 'dashed'],
                      ['rt|ospf|h:10101|h:10106', 'OSPF', 'dashed'], ['rt|ospf|h:10102|h:10106', 'OSPF init', 'dashed']], rt
        strokes = await pg.evaluate("""['rt|ospf|h:10101|h:10102', 'rt|ospf|h:10102|h:10106'].map((id) => {
            const e = [...document.querySelectorAll('.pmx-link')].find((x) => x.dataset.id === id);
            const line = e && e.querySelector('.pmx-line');
            return line ? [getComputedStyle(line).stroke, getComputedStyle(line).strokeDasharray] : null;})""")
        assert strokes[0] and strokes[1] and strokes[0][0] != strokes[1][0], strokes
        assert strokes[0][1] not in ('', 'none') and strokes[1][0] == 'rgb(227, 55, 52)', strokes
        # routed ports: the subnet of a physical port with its name on the line; the /30 to isp-gw01 (not a router
        # itself, placed by its address) shown too, as the device joined to a router directly; lab-srv01 (in one
        # subnet, not joined directly) only with the display setting
        assert await pg.evaluate(f"{T}.world().links.find(l => l.b === 'net:192.168.50.0/24' && l.a.startsWith('h:')).pb") == 'Gi1/0/22 .1'
        isp = await pg.evaluate(f"(l => l && [l.label, l.pa, l.pb])({T}.world().links.find(l => l.label === '203.0.113.0/30'))")
        assert isp == ['203.0.113.0/30', 'Gi1/0/21 .1', '.2'], isp
        # tooltips of the lines: "placed by its address" for isp-gw01 at the second end of the /30, not for the /30
        # between the cores (both ends with an interface address) nor for a router's line to its subnet
        line_tip = f"""(id => {{const e = [...document.querySelectorAll('.pmx-link')].find(x => x.dataset.id === id).querySelector('.pmx-hit');
            e.dispatchEvent(new PointerEvent('pointermove', {{bubbles: true, clientX: 300, clientY: 300}}));
            const t = document.querySelector('.pm-tooltip').innerText; {T}.st.ctx.helpers.hideTip(); return t;}})"""
        tips = await pg.evaluate(f"""[{T}.world().links.find(l => l.label === '203.0.113.0/30').id,
            {T}.world().links.find(l => l.label === '10.0.255.0/30').id,
            {T}.world().links.find(l => l.b === 'net:192.168.50.0/24' && l.a.startsWith('h:')).id].map({line_tip})""")
        assert 'isp-gw01' in tips[0] and 'アドレスから配置' in tips[0], tips
        assert all('サブネット' in t and 'アドレスから配置' not in t for t in tips[1:]), tips
        assert await pg.locator('.pmx-node[data-id="net:10.0.10.0/24"]').count() == 1
        assert 'VLAN 10 DATA' in await pg.evaluate("document.querySelector('.pmx-node[data-id=\"net:10.0.10.0/24\"]').textContent")
        assert await pg.evaluate("document.querySelector('[data-a=vlan]').hidden"), 'no VLAN choice in the L3 view'
        # the legend of the L3 view: only the lines between routing neighbors (everything else is written on the map)
        await pg.click('[data-a=view]')
        legend = await pg.evaluate("(() => {const e = document.querySelector('.pmx-pop-view .pmx-legend'); return [e.hidden, e.textContent];})()")
        assert legend[0] is False and 'OSPF / BGP' in legend[1] and '%' not in legend[1], legend
        await pg.keyboard.press('Escape')
        # tooltip of a subnet: every value of the data as text
        count = await pg.evaluate(f"""(() => {{const n = {T}.st.data.l3.nodes.find(n => n.id === 'net:10.0.30.0/24'), c = n.count;
            n.count = '<b class="x-count">7</b>'; return c;}})()""")
        bb = await (await pg.query_selector('.pmx-node[data-id="net:10.0.30.0/24"] .pmx-box')).bounding_box()
        await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2)
        await pg.wait_for_timeout(200)
        tip = await pg.inner_text('.pm-tooltip')
        assert 'サブネット' in tip and '<b class="x-count">7</b>' in tip and await pg.locator('.pm-tooltip .x-count').count() == 0, tip
        await pg.evaluate(f"{T}.st.data.l3.nodes.find(n => n.id === 'net:10.0.30.0/24').count = {count}")
        await pg.mouse.move(5, 5)
        # the data of the L3 view is asked for when the view is chosen: "loading" until it comes, "no IP addresses"
        # only when it came without subnets
        got = await pg.evaluate(f"""(() => {{const st = {T}.st, real = st.data, reload = st.ctx.reload, d = Object.assign({{}}, real);
            const msg = () => (document.querySelector('.pmx-empty') || {{}}).textContent || '';
            let asked = 0;
            st.ctx.reload = () => {{ asked++; }};
            delete d.l3;
            {T}.setMode('l2'); LinkLensMap.setData(d); {T}.setMode('l3');
            const waiting = msg();
            LinkLensMap.setData(Object.assign({{}}, d, {{l3: {{nodes: [], links: []}}}}));
            const none = msg();
            st.ctx.reload = reload; LinkLensMap.setData(real);
            return [asked, waiting, none, msg()];}})()""")
        assert got[:2] == [1, '読み込み中...'] and got[2].startswith('機器のIPアドレスがまだありません') and got[3] == '', got
        await pg.wait_for_timeout(300)

        # --- editing the L3 view: placing and bending only (no palette, line tool, hidden list, background); a subnet
        # dragged pins every position of the L3 view in l3_nodes, a line bent in l3_links, the physical view untouched
        await pg.click('[data-a=edit]')
        await pg.wait_for_timeout(150)
        assert await pg.evaluate("[...document.querySelectorAll('[data-a=tool-link], [data-a=hidden], [data-a=bg]')].every(b => b.hidden)")
        assert await pg.evaluate("getComputedStyle(document.querySelector('.pmx-palette')).display") == 'none'
        assert 'L3表示: ドラッグで配置' in await pg.inner_text('.pmx-hint')
        net = 'net:10.0.30.0/24'
        p0 = await pg.evaluate(f"(({{x, y}}) => [x, y])({T}.world().nodes['{net}'])")
        bb = await (await pg.query_selector(f'.pmx-node[data-id="{net}"] .pmx-box')).bounding_box()
        cx, cy = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
        await pg.mouse.move(cx, cy)
        await pg.mouse.down()
        await pg.mouse.move(cx + 120, cy + 60, steps=6)
        await pg.mouse.up()
        L3 = await pg.evaluate(f"""(() => {{const L = {T}.st.layout, W = {T}.world();
            return {{p: [W.nodes['{net}'].x, W.nodes['{net}'].y], saved: L.l3_nodes['{net}'], pinned: Object.keys(W.nodes).every(id => L.l3_nodes[id] && L.l3_nodes[id].x != null),
                l2: Object.keys(L.nodes).filter(k => k.startsWith('net:')).length + Object.values(L.nodes).filter(o => o.x != null).length}};}})()""")
        assert L3['p'][0] > p0[0] and L3['p'][1] > p0[1] and L3['saved'] == {'x': L3['p'][0], 'y': L3['p'][1]}, (p0, L3)
        assert L3['pinned'] and L3['l2'] == 0, L3
        lid = await pg.evaluate(f"{T}.world().links.find(l => l.b === '{net}').id")
        await pg.evaluate(f"{T}.select({{kind: 'link', id: '{lid}'}})")
        hb = await (await pg.query_selector('.pmx-handle[data-kind=bend]')).bounding_box()
        hx, hy = hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2
        await pg.mouse.move(hx, hy)
        await pg.mouse.down()
        await pg.mouse.move(hx + 50, hy - 50, steps=6)
        await pg.mouse.up()
        bend = await pg.evaluate(f"{T}.st.layout.l3_links['{lid}'].bend")
        assert bend and abs(bend) > 6 and await pg.evaluate(f"{T}.world().links.find(l => l.id === '{lid}').bendEff") == bend
        assert '10.0.30.0/24' in await pg.inner_text('.pmx-panel')
        await pg.click('.pmx-panel [data-p=straight]')
        assert await pg.evaluate(f"{T}.st.layout.l3_links['{lid}'].bend") == 0
        await pg.keyboard.press('Delete')
        assert await pg.evaluate(f"{T}.world().links.some(l => l.id === '{lid}' && !l.skip)"), 'Delete: nothing hidden in the L3 view'
        await pg.evaluate(f"{T}.undo()")
        assert await pg.evaluate(f"{T}.st.layout.l3_links['{lid}'].bend") == bend, 'undo'
        # automatic arrangement: the positions / bends of the L3 view only; undone
        await pg.click('[data-a=relayout]')
        await pg.click('.pmx-menu div[data-i="0"]')
        await pg.wait_for_timeout(150)
        assert await pg.evaluate(f"[Object.keys({T}.st.layout.l3_nodes).length, Object.keys({T}.st.layout.l3_links).length]") == [0, 0]
        assert await pg.evaluate(f"(({{x, y}}) => [x, y])({T}.world().nodes['{net}'])") == p0
        await pg.evaluate(f"{T}.undo()")
        assert await pg.evaluate(f"{T}.st.layout.l3_nodes['{net}']") == L3['saved']
        await pg.click('[data-a=edit]')
        await pg.wait_for_timeout(100)
        await pg.click('[data-a=view]')
        await pg.click('label:has(input[data-v=l3hosts])')
        await pg.keyboard.press('Escape')
        await pg.wait_for_timeout(300)
        labels = await pg.evaluate(f"Object.values({T}.world().nodes).map(n => n.label)")
        assert 'access-sw01' in labels and 'RT01' in labels and 'ap-1f-01' in labels and 'lab-srv01' in labels, labels
        assert await pg.evaluate(f"(({{x, y}}) => ({{x, y}}))({T}.world().nodes['{net}'])") == L3['saved'], 'moved subnet stays'
        await pg.click('[data-a=mode-l2]')
        await pg.wait_for_timeout(300)
        await pg.click('[data-a=view]')
        assert not await pg.evaluate("document.querySelector('.pmx-pop-view .pmx-legend').hidden"), 'legend of the physical view'
        await pg.keyboard.press('Escape')
        assert await pg.evaluate(f"Object.values({T}.world().nodes).filter(n => n.auto).map(n => [n.id, n.x, n.y]).sort()") == pos
        assert not await pg.evaluate("document.querySelector('[data-a=edit]').disabled")

        # --- undo / redo: a history per view. A step undone in the physical view is one made there, and leaves what
        # was done in the L3 view as it is (and the other way round)
        await pg.evaluate(f"{T}.setEdit(true)")
        dev = await pg.evaluate(f"Object.values({T}.world().nodes).find(n => n.auto && n.hostid).id")
        state = f"""(() => {{const L = {T}.st.layout, o = L.nodes['{dev}'];
            return [o && o.x != null ? o.x : null, L.l3_nodes['{net}'].x, {T}.ed.undo.length, {T}.ed.redo.length,
                document.querySelector('[data-a=undo]').disabled, document.querySelector('[data-a=redo]').disabled];}})()"""
        x3 = L3['saved']['x']
        assert await pg.evaluate(state) == [None, x3, 0, 0, True, True], 'physical view: nothing to undo (the L3 view was edited)'
        await pg.evaluate(f"{T}.select({{kind: 'node', id: '{dev}'}})")
        await pg.keyboard.press('ArrowRight')
        s2 = await pg.evaluate(state)
        assert s2[0] is not None and s2[1:] == [x3, 1, 0, False, True], s2
        await pg.click('[data-a=mode-l3]')
        await pg.wait_for_timeout(300)
        n3 = await pg.evaluate(f"{T}.ed.undo.length")
        assert n3 > 0, 'L3 view: its own steps'
        await pg.evaluate(f"{T}.select({{kind: 'node', id: '{net}'}})")
        await pg.keyboard.press('ArrowRight')
        assert await pg.evaluate(state) == [s2[0], x3 + 2, n3 + 1, 0, False, True]
        await pg.click('[data-a=mode-l2]')
        await pg.wait_for_timeout(300)
        assert await pg.evaluate(state) == [s2[0], x3 + 2, 1, 0, False, True]
        await pg.evaluate(f"{T}.undo()")
        assert await pg.evaluate(state) == [None, x3 + 2, 0, 1, True, False], 'undo in the physical view: the L3 view as it was left'
        await pg.evaluate(f"{T}.redo()")
        assert await pg.evaluate(state) == [s2[0], x3 + 2, 1, 0, False, True], 'redo'
        await pg.click('[data-a=mode-l3]')
        await pg.wait_for_timeout(300)
        await pg.evaluate(f"{T}.undo()")
        assert await pg.evaluate(state) == [s2[0], x3, n3, 1, False, False], 'undo in the L3 view: the physical view as it was left'
        await pg.click('[data-a=mode-l2]')
        await pg.wait_for_timeout(300)
        await pg.evaluate(f"{T}.undo()")
        assert await pg.evaluate(state) == [None, x3, 0, 1, True, False]
        assert await pg.evaluate(f"Object.values({T}.world().nodes).filter(n => n.auto).map(n => [n.id, n.x, n.y]).sort()") == pos
        await pg.evaluate(f"{T}.setEdit(false)")

        # --- automatic arrangement with another style: each view has a style of its own, and arranging one view
        # leaves the other as it is, also right after its own automatic arrangement (no position saved there: every
        # device placed by the style)
        auto_pos = f"Object.values({T}.world().nodes).filter(n => n.auto).map(n => [n.id, n.x, n.y]).sort()"
        menu_checked = "[...document.querySelectorAll('.pmx-menu div')].findIndex(e => e.textContent.trim().startsWith('✓'))"
        await pg.evaluate(f"{T}.setEdit(true)")
        await pg.click('[data-a=mode-l3]')
        await pg.wait_for_timeout(300)
        await pg.click('[data-a=relayout]')
        await pg.click('.pmx-menu div[data-i="0"]')  # layered, top to bottom: the positions moved by hand go
        await pg.wait_for_timeout(150)
        assert await pg.evaluate(f"Object.keys({T}.st.layout.l3_nodes).length") == 0
        l3_before = await pg.evaluate(auto_pos)
        await pg.click('[data-a=mode-l2]')
        await pg.wait_for_timeout(300)
        await pg.click('[data-a=relayout]')
        await pg.click('.pmx-menu div[data-i="2"]')  # radial
        await pg.wait_for_timeout(150)
        l2_radial = await pg.evaluate(auto_pos)
        assert l2_radial != pos, 'physical view arranged again'
        assert await pg.evaluate(f"[{T}.st.layout.settings.arrange, {T}.st.layout.settings.l3_arrange]") == ['radial', 'tb']
        await pg.click('[data-a=mode-l3]')
        await pg.wait_for_timeout(300)
        assert await pg.evaluate(auto_pos) == l3_before, 'L3 view not arranged by the physical view'
        await pg.click('[data-a=relayout]')
        await pg.click('.pmx-menu div[data-i="3"]')  # grid
        await pg.wait_for_timeout(150)
        assert await pg.evaluate(auto_pos) != l3_before, 'L3 view arranged again'
        assert await pg.evaluate(f"[{T}.st.layout.settings.arrange, {T}.st.layout.settings.l3_arrange]") == ['radial', 'grid']
        await pg.evaluate(f"{T}.undo()")  # undone in the L3 view: its style only
        assert await pg.evaluate(f"[{T}.st.layout.settings.arrange, {T}.st.layout.settings.l3_arrange]") == ['radial', 'tb']
        assert await pg.evaluate(auto_pos) == l3_before
        await pg.evaluate(f"{T}.redo()")
        await pg.click('[data-a=relayout]')
        assert await pg.evaluate(menu_checked) == 3, 'menu of the L3 view: its own style checked'
        await pg.keyboard.press('Escape')
        await pg.click('[data-a=mode-l2]')
        await pg.wait_for_timeout(300)
        assert await pg.evaluate(auto_pos) == l2_radial, 'physical view not arranged by the L3 view'
        await pg.click('[data-a=relayout]')
        assert await pg.evaluate(menu_checked) == 2, 'menu of the physical view: its own style checked'
        await pg.keyboard.press('Escape')
        await pg.evaluate(f"{T}.undo()")  # undone in the physical view: its style only
        assert await pg.evaluate(f"[{T}.st.layout.settings.arrange, {T}.st.layout.settings.l3_arrange]") == ['tb', 'grid']
        assert await pg.evaluate(auto_pos) == pos
        await pg.click('[data-a=mode-l3]')
        await pg.wait_for_timeout(300)
        await pg.evaluate(f"{T}.undo(); {T}.undo()")  # grid, then the first arrangement: the subnet moved by hand is back
        assert await pg.evaluate(f"{T}.st.layout.l3_nodes['{net}']") == L3['saved']
        await pg.click('[data-a=mode-l2]')
        await pg.wait_for_timeout(300)
        # layouts saved before: the L3 view keeps the style of the physical view; the style of each view is saved
        norm = f"{T}.normalizeLayout"
        assert await pg.evaluate(f"[{norm}({{settings: {{arrange: 'lr'}}}}).settings.l3_arrange, "
                                 f"{norm}({{settings: {{arrange: 'lr', l3_arrange: 'grid'}}}}).settings.l3_arrange, "
                                 f"{norm}({{settings: {{arrange: 'lr', l3_arrange: 'x'}}}}).settings.l3_arrange]") == ['lr', 'grid', 'lr']
        # a setting of another type (a JSON file) is not taken; numbers as text: decimal only, as LayoutStore (PHP)
        bad = await pg.evaluate(f"{norm}({{settings: {{arrange: true, l3_arrange: true, snap: 'x', grid: true}}, "
                                f"nodes: {{'h:1': {{x: '0x10', y: ' 7 '}}, '': {{x: 1, y: 1}}}}}})")
        assert {k: bad['settings'][k] for k in ('arrange', 'l3_arrange', 'snap')} == {'arrange': 'tb', 'l3_arrange': 'tb', 'snap': True}, bad
        assert 'grid' not in bad['settings'] and bad['nodes'] == {'h:1': {'y': 7}}, bad
        # a name with characters XML does not allow (a vertical tab, a lone surrogate): the PNG is made (draw.io:
        # test_edition_pro.py)
        ctl = await pg.evaluate(f"""(async () => {{
            const T = {T}, id = Object.keys(T.world().nodes)[0], had = T.st.layout.nodes[id];
            T.st.layout.nodes[id] = Object.assign({{}}, had, {{label: 'a\\u000bb\\ud800c'}});
            T.st.layout.notes.push({{id: 'm:ctl', x: 0, y: 0, text: 'x\\u0001y'}});
            try {{
                const im = await T.mapImage();
                return im.blob.size > 0;
            }}
            finally {{
                if (had) T.st.layout.nodes[id] = had; else delete T.st.layout.nodes[id];
                T.st.layout.notes.pop();
                LinkLensMap.redraw();
            }}
        }})()""")
        assert ctl is True, ctl
        await pg.evaluate(f"{T}.setEdit(false)")

        # --- hosts in maintenance: wrench badge, tooltip
        maint = await pg.evaluate(f"{T}.st.data.maintenance")
        assert len(maint) == 1 and await pg.locator('.pmx-maint').count() == 1
        # --- problems: names of the most severe in the tooltip
        pid = await pg.evaluate(f"Object.keys({T}.st.data.problem_list)[0]")
        node = await pg.evaluate(f"Object.values({T}.world().nodes).find(n=>String(n.hostid)==='{pid}').id")
        bb = await (await pg.query_selector(f'.pmx-node[data-id="{node}"] .pmx-box')).bounding_box()
        await pg.mouse.move(bb['x'] + 30, bb['y'] + 20)
        await pg.wait_for_timeout(200)
        first = await pg.evaluate(f"{T}.st.data.problem_list['{pid}'][0][0]")
        assert first in await pg.inner_text('.pm-tooltip'), 'problem name in the tooltip'
        mnode = await pg.evaluate(f"Object.values({T}.world().nodes).find(n=>String(n.hostid)==='{maint[0]}').id")
        bb = await (await pg.query_selector(f'.pmx-node[data-id="{mnode}"] .pmx-box')).bounding_box()
        await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2)
        await pg.wait_for_timeout(200)
        assert 'メンテナンス中' in await pg.inner_text('.pm-tooltip')
        await pg.mouse.move(5, 5)

        # --- links: two saved layouts, core-sw01 opens "2F" (drill-down), an area opens a URL
        async def save_as(name):
            await pg.click('[data-a=savemenu]')
            await pg.click('.pmx-menu div[data-i="0"]')
            await pg.fill('.pmx-modal input', name)
            await pg.click('.pmx-modal [data-r="1"]')
            await pg.wait_for_timeout(300)
        await save_as('2F')
        await save_as('Main')
        await pg.click('[data-a=edit]')
        await pg.wait_for_timeout(150)
        core = await pg.evaluate(f"Object.values({T}.world().nodes).find(n=>n.label==='core-sw01').id")
        await pg.evaluate(f"{T}.select({{kind:'node', id:'{core}'}})")
        assert await pg.evaluate("[...document.querySelectorAll('.pmx-panel select[data-f=goto] option')].map(o=>o.value)") == ['', '2F'], \
            'saved layouts other than the one shown'
        await pg.select_option('.pmx-panel select[data-f=goto]', '2F')
        await pg.fill('.pmx-panel input[data-f=url]', 'javascript:alert(1)')
        assert await pg.evaluate("document.querySelector('.pmx-panel input[data-f=url]').classList.contains('pmx-bad')")
        assert 'url' not in await pg.evaluate(f"{T}.st.layout.nodes['{core}']"), 'invalid URL not kept'
        await pg.fill('.pmx-panel input[data-f=url]', 'https://wiki.example.com/core')
        assert await pg.evaluate(f"[{T}.st.layout.nodes['{core}'].goto, {T}.st.layout.nodes['{core}'].url]") == \
            ['2F', 'https://wiki.example.com/core']
        await pg.evaluate(f"{T}.addItem('area', 0, 0)")
        await pg.fill('.pmx-panel input[data-f=url]', 'zabbix.php?action=problem.view')
        assert await pg.locator('.pmx-nlink[data-kind]').count() == 0, 'links do not open while editing'

        # --- background image: added over the map, selected; moved, resized (keeps its shape), opacity; the undo
        # history keeps it by reference
        await pg.evaluate(BG)
        bg = f"{T}.st.layout.background"
        B0 = await pg.evaluate(f"(()=>{{const B={bg}; return [B.x, B.y, B.w, B.h, B.opacity];}})()")
        assert await pg.evaluate(f"{T}.st.sel") == {'kind': 'bg', 'id': 'bg'} and B0[4] == 1 and abs(B0[2] / B0[3] - 2) < 0.01
        assert all(len(s) < 20000 for s in await pg.evaluate(f"{T}.ed.undo")), 'undo history: image by reference'
        await pg.click('.pmx-zoom [data-z=fit]')
        await pg.click('.pmx-zoom [data-z=out]')
        await pg.wait_for_timeout(150)
        hb = await (await pg.query_selector('.pmx-handle[data-kind=bgresize]')).bounding_box()
        hx, hy = hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2
        await pg.mouse.move(hx, hy)
        await pg.mouse.down()
        await pg.mouse.move(hx - 200, hy - 50, steps=6)
        await pg.mouse.up()
        B1 = await pg.evaluate(f"(()=>{{const B={bg}; return [B.x, B.y, B.w, B.h];}})()")
        assert B1[2] < B0[2] and abs(B1[2] / B1[3] - 2) < 0.02, ('resized, same shape', B0, B1)
        ib = await (await pg.query_selector('.pmx-bgimg')).bounding_box()
        free = await pg.evaluate("""(()=>{const r=document.querySelector('.pmx-bgimg').getBoundingClientRect();
            for (let fy=0.1; fy<0.9; fy+=0.05) for (let fx=0.1; fx<0.9; fx+=0.05) { const x=r.left+r.width*fx, y=r.top+r.height*fy;
            const e=document.elementFromPoint(x,y); if (e && e.classList.contains('pmx-bgimg')) return [x,y]; } return null;})()""")
        await pg.mouse.move(*free)
        await pg.mouse.down()
        await pg.mouse.move(free[0] + 80, free[1] + 40, steps=6)
        await pg.mouse.up()
        B2 = await pg.evaluate(f"(()=>{{const B={bg}; return [B.x, B.y, B.w, B.h];}})()")
        assert B2[0] > B1[0] and B2[1] > B1[1] and B2[2:] == B1[2:], ('moved', B1, B2)
        await pg.evaluate("(()=>{const r=document.querySelector('.pmx-panel input[data-f=opacity]'); r.value='40'; r.dispatchEvent(new Event('input'));})()")
        assert await pg.evaluate(f"{bg}.opacity") == 0.4
        await pg.evaluate(f"{T}.undo()")
        assert await pg.evaluate(f"{bg}.opacity") == 1 and await pg.evaluate(f"{bg}.src.startsWith('data:image/png;base64,')"), \
            'undo restores the image from its reference'
        await pg.evaluate(f"{T}.redo()")
        await pg.mouse.click(ib['x'] + 3, ib['y'] - 30 if ib['y'] > 300 else ib['y'] + 3)
        # sanitized like the server does it: SVG / other images and invalid URLs dropped
        san = await pg.evaluate("""(()=>{const L=LinkLensMap.normalizeLayout({background: {src: 'data:image/svg+xml;base64,AAAA', x: 0, y: 0, w: 9, h: 9},
            nodes: {a: {url: 'javascript:x', goto: 'B'}}, areas: [{x: 0, y: 0, w: 50, h: 50, url: '//evil.example', goto: ''}]});
            return [L.background || null, L.nodes.a, L.areas[0].url || null, L.areas[0].goto || null];})()""")
        assert san == [None, {'goto': 'B'}, None, None], san

        # --- save, view mode: the link badge opens "2F", "back" returns; the area title opens its URL
        await pg.click('[data-a=save]')
        await pg.wait_for_timeout(300)
        await pg.click('[data-a=edit]')
        await pg.wait_for_timeout(150)
        assert await pg.locator('.pmx-nlink[data-kind]').count() == 1 and await pg.locator('.pmx-area-tag[data-kind=alink]').count() == 1
        await pg.click(f'.pmx-node[data-id="{core}"] .pmx-nlink')
        await pg.wait_for_timeout(400)
        assert await pg.evaluate(f"{T}.ed.current") == '2F'
        assert await pg.evaluate("document.querySelector('[data-a=back]').hidden") is False
        assert 'Main' in await pg.inner_text('[data-a=back]')
        await pg.click('[data-a=back]')
        await pg.wait_for_timeout(400)
        assert await pg.evaluate(f"{T}.ed.current") == 'Main' and await pg.evaluate("document.querySelector('[data-a=back]').hidden")
        assert await pg.evaluate(f"!!{bg} && {bg}.opacity === 0.4"), 'background saved with the layout'
        await pg.evaluate("() => { window.__opened = []; window.open = (u, t, f) => { window.__opened.push([u, t, f]); }; }")
        await pg.click('.pmx-area-tag[data-kind=alink]')
        await pg.wait_for_timeout(100)
        assert await pg.evaluate("window.__opened") == [['zabbix.php?action=problem.view', '_blank', 'noopener']]
        # reload: the layout comes back with its links and background
        await pg.reload()
        await pg.wait_for_timeout(800)
        assert await pg.evaluate(f"[{T}.ed.current, !!{bg}, {T}.st.layout.nodes['{core}'].goto, {T}.st.layout.l3_nodes['{net}']]") == \
            ['Main', True, '2F', L3['saved']], 'positions of the L3 view saved with the layout'

        # ---- data requests: GET, but POST when the URL would be too long (a layout with hundreds of bound lines)
        calls = await pg.evaluate("""(() => {
            const calls = [], real = window.fetch;
            window.fetch = (url, o) => { calls.push([url, o.method || 'GET', o.body ? String(o.body) : '']); return Promise.resolve(); };
            const bind = (n) => Array.from({length: n}, (_, i) => (10000 + i) + ':' + (1000 + i));
            LinkLens._test.request('linklens.data', {view: 'graph', groupids: ['5'], bind: bind(3)});
            LinkLens._test.request('linklens.data', {view: 'graph', groupids: ['5'], bind: bind(500)});
            window.fetch = real;
            return calls;
        })()""")
        assert calls[0][1] == 'GET' and 'bind%5B%5D=10002%3A1002' in calls[0][0] and calls[0][2] == '', calls[0]
        assert calls[1][:2] == ['zabbix.php?action=linklens.data', 'POST'], calls[1][:2]
        assert 'view=graph' in calls[1][2] and 'groupids%5B%5D=5' in calls[1][2] and 'bind%5B%5D=10499%3A1499' in calls[1][2]

        # ---- front panel: the connection lists opened or closed one by one stay so over a refresh and a reload; the
        # button sets them all (also on other pages) and drops what was set one by one
        await pg.evaluate("localStorage.setItem('linklens.tab', 'face'); localStorage.removeItem('linklens.conn.hosts')")
        await pg.reload()
        await pg.wait_for_timeout(600)
        conn = "[...document.querySelectorAll('details.pm-conn')].map(d => d.open)"
        summaries = pg.locator('details.pm-conn > summary')
        all_btn, refresh = pg.locator('.pm-face-ctl .pm-btn-icon'), pg.locator('.pm-toolbar > button.pm-btn').first

        async def click_wait(loc):
            await loc.click()
            await pg.wait_for_timeout(500)
        if any(await pg.evaluate(conn)):
            await click_wait(all_btn)
        assert len(await pg.evaluate(conn)) >= 3 and not any(await pg.evaluate(conn))
        await click_wait(summaries.nth(0))
        await click_wait(summaries.nth(2))
        opened = await pg.evaluate(conn)
        assert opened[:3] == [True, False, True] and not any(opened[3:]), opened
        await click_wait(refresh)
        assert await pg.evaluate(conn) == opened, await pg.evaluate(conn)
        await pg.reload()
        await pg.wait_for_timeout(600)
        assert await pg.evaluate(conn) == opened
        await click_wait(all_btn)   # one is open: closes all
        await click_wait(refresh)
        assert not any(await pg.evaluate(conn)) and await pg.evaluate("localStorage.getItem('linklens.conn.hosts')") is None
        await click_wait(all_btn)   # opens all, then one closed on its own
        await click_wait(summaries.nth(1))
        await click_wait(refresh)
        st = await pg.evaluate(conn)
        assert st[1] is False and all(st[:1] + st[2:]), st
        # the header of an open connection list stays at the top of the window while its table is scrolled (also sideways)
        await pg.set_viewport_size({'width': 900, 'height': 450})
        tall = await pg.evaluate("""() => { const h = [...document.querySelectorAll('details.pm-conn')].map((d) =>
            d.open ? d.querySelector('.pm-conn-wrap > table').getBoundingClientRect().height : 0);
            return h[h.indexOf(Math.max(...h))] > 700 ? h.indexOf(Math.max(...h)) : -1; }""")
        assert tall >= 0
        await pg.evaluate("""(i) => { const d = document.querySelectorAll('details.pm-conn')[i], w = d.querySelector('.pm-conn-wrap');
            document.scrollingElement.scrollTop += w.getBoundingClientRect().top + 300; w.scrollLeft = 150; }""", tall)
        await pg.wait_for_timeout(300)
        head = await pg.evaluate("""(i) => { const d = document.querySelectorAll('details.pm-conn')[i], box = d.querySelector('.pm-sticky-head');
            const own = [...d.querySelector('.pm-conn-wrap thead').querySelectorAll('th')].map((th) => th.getBoundingClientRect());
            const fix = [...box.querySelectorAll('th')].map((th) => th.getBoundingClientRect());
            return {shown: box.checkVisibility(), top: Math.round(box.getBoundingClientRect().top), n: fix.length,
                off: Math.max(...own.map((r, k) => Math.abs(r.left - fix[k].left) + Math.abs(r.width - fix[k].width))),
                others: [...document.querySelectorAll('.pm-sticky-head')].filter((b) => b !== box && b.checkVisibility()).length}; }""", tall)
        assert head['shown'] and head['top'] == 0 and head['n'] == 14 and head['off'] < 1.5 and not head['others'], head
        await pg.evaluate("(i) => { document.querySelectorAll('details.pm-conn')[i].open = false; }", tall)
        await pg.wait_for_timeout(200)
        assert not await pg.evaluate("[...document.querySelectorAll('.pm-sticky-head')].some((b) => b.checkVisibility())")

        print('errors:', errs)
        assert not errs
        print('MAP FEATURE TESTS PASSED')
        await b.close()


asyncio.run(main())
