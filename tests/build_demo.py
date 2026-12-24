# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Demo pages of the frontend with mock data, used by the browser tests: tests/demo/index.html, and big.html with the
2,304-port switch. ?zbxlang=<Zabbix locale> sets the language, ?edition=free shows the free edition, ?panels=0 the
page of a user who cannot edit the front panel definitions (role without "Create and edit maps"), ?readonly=<hostid>,...
the hosts the user has no write permission to.
The data of the pages comes from tests/mock_env.py: it is run here when the data is missing; run it yourself after
changing the mock network."""
import glob
import json
import os
import subprocess
import sys
H = os.path.dirname(os.path.abspath(__file__))
os.makedirs(os.path.join(H, 'demo'), exist_ok=True)
if not os.path.exists(os.path.join(H, 'demo/demo_data.json')):
    subprocess.run([sys.executable, os.path.join(H, 'mock_env.py')], check=True, stdout=subprocess.DEVNULL)
i18n = {}
for f in sorted(glob.glob(os.path.join(H, '../module/LinkLens/locale/*.json'))):
    c = json.load(open(f, encoding='utf-8'))
    i18n[c['lang']] = c
i18n = json.dumps(i18n, ensure_ascii=False)


def present(*paths):
    """The files (relative to tests/demo/) that are there: the Pro features (LinkLens Pro) are not in the free edition's
    source tree, whose demo page then shows the free edition."""
    return [p for p in paths if os.path.exists(os.path.join(H, 'demo', p))]


def scripts(*paths):
    return ''.join('<script src="%s"></script>\n' % p for p in present(*paths))


def styles(*paths):
    return ''.join('<link rel="stylesheet" href="%s">\n' % p for p in present(*paths))


JS = '../../module/LinkLens/assets/js/'
MAP_PRO_JS = scripts(JS + 'linklens_map_pro.js', JS + 'linklens_xlsx.js', JS + 'linklens_workbook.js',
                     '../../module/LinkLensMapWidget/assets/js/linklens_map_overlays.js')
PRO_JS = scripts(*(JS + 'linklens_%s.js' % f for f in ('changes', 'pro_compare', 'pro_unused', 'pro_generate', 'pro')))
PRO_CSS = styles('../../module/LinkLens/assets/css/linklens_pro.css')
DEMO_PRO_JS = scripts('../demo_server_pro.js')
# as in manifest.json. The translations, the front panel and its editor, the map (its parts, then linklens_map.js,
# which makes them) and the editor of the map
BASE_JS = scripts(*(JS + 'linklens_%s.js' % f for f in (
    'i18n', 'panel', 'panel_def', 'panel_edit', 'map_base', 'map_geom', 'map_layout', 'map_arrange', 'map_style',
    'map_scene', 'map_shapes', 'map_tips', 'map_gestures', 'map_toolbar', 'map',
    'map_edit_style', 'map_edit_storage', 'map_edit_dialogs', 'map_edit_png',
    'map_edit_panel', 'map_edit_pointer', 'map_edit_layouts', 'map_edit_toolbar', 'map_edit')))
# the page: its parts, then linklens.js, which makes them (as in manifest.json)
PAGE_JS = scripts(*(JS + f for f in ('linklens_util.js', 'linklens_table.js', 'linklens_face.js', 'linklens_list.js',
                                     'linklens_find.js', 'linklens_tips.js', 'linklens.js')))


def build(data_file, out_file, title, note, scope_label, groupids):
    data = open(os.path.join(H, 'demo', data_file), encoding='utf-8').read()
    html = f"""<!DOCTYPE html><html lang="ja" theme="blue-theme" color-scheme="light"><head><meta charset="utf-8"><title>{title}</title>
<script>(function () {{ // ?theme=blue-theme|dark-theme|dark-blue-theme|hc-light|hc-dark|... (like Zabbix: <html theme=".." color-scheme="..">)
  var t = new URLSearchParams(location.search).get('theme');
  if (/^(blue-theme|blue-classic-theme|dark-theme|dark-blue-theme|dark-classic-theme|hc-light|hc-dark)$/.test(t || '')) {{
    document.documentElement.setAttribute('theme', t);
    document.documentElement.setAttribute('color-scheme', /dark/.test(t) ? 'dark' : 'light');
  }}
}})();</script>
<link rel="stylesheet" href="../../module/LinkLens/assets/css/linklens.css">
{PRO_CSS}<style>html[color-scheme=dark]{{color-scheme:dark}} body{{font-family:Arial,'Hiragino Sans','Meiryo',sans-serif;background:var(--ll-page);color:var(--ll-text);margin:0;padding:16px 24px}}
h1{{font-size:20px;font-weight:normal;margin:0 0 8px}}</style></head>
<body><h1>LinkLens <small style="color:#888;font-size:12px">({note})</small></h1><div id="app" class="pm-app"></div>
{BASE_JS}{MAP_PRO_JS}{PRO_JS}{PAGE_JS}<script src="../demo_server.js"></script>
{DEMO_PRO_JS}<script>const DEMO={data};const I18N={i18n};const Q=new URLSearchParams(location.search);const LANG=Q.get('zbxlang')||'';LinkLens.init(document.getElementById('app'),{{demoData:DEMO,i18n:I18N,lang:LANG,edition:Q.get('edition')||'pro',demoGenerate:true,can_edit_layout:true,can_edit_panels:Q.get('panels')!=='0',scope_label:'{scope_label}',groupids:{json.dumps(groupids).replace('"', "'").replace(' ', '')}}});</script>
</body></html>"""
    open(os.path.join(H, 'demo', out_file), 'w', encoding='utf-8').write(html)


build('demo_data.json', 'index.html', 'LinkLens demo', 'demo / mock data', 'Network/Core, Network/Access', ['1', '2'])
# scale test switch (2,304 ports): data written by tests/mock_env.py, not in git
if os.path.exists(os.path.join(H, 'demo/big_data.json')):
    build('big_data.json', 'big.html', 'LinkLens demo: 2,304 ports', 'demo / mock data: 2,304-port switch dc-n9516',
          'Network/DataCenter', ['4'])
print('ok')
