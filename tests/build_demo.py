# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Demo pages of the frontend with mock data, used by the browser tests: tests/demo/index.html, and big.html with the
2,304-port switch. ?zbxlang=<Zabbix locale> sets the language, ?edition=free shows the free edition.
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
<style>html[color-scheme=dark]{{color-scheme:dark}} body{{font-family:Arial,'Hiragino Sans','Meiryo',sans-serif;background:var(--ll-page);color:var(--ll-text);margin:0;padding:16px 24px}}
h1{{font-size:20px;font-weight:normal;margin:0 0 8px}}</style></head>
<body><h1>LinkLens <small style="color:#888;font-size:12px">({note})</small></h1><div id="app" class="pm-app"></div>
<script src="../../module/LinkLens/assets/js/linklens_i18n.js"></script>
<script src="../../module/LinkLens/assets/js/linklens_map.js"></script>
<script src="../../module/LinkLens/assets/js/linklens_map_edit.js"></script>
<script src="../../module/LinkLens/assets/js/linklens.js"></script>
<script>const DEMO={data};const I18N={i18n};const Q=new URLSearchParams(location.search);const LANG=Q.get('zbxlang')||'';LinkLens.init(document.getElementById('app'),{{demoData:DEMO,i18n:I18N,lang:LANG,edition:Q.get('edition')||'pro',demoGenerate:true,can_edit_layout:true,scope_label:'{scope_label}',groupids:{json.dumps(groupids).replace('"', "'").replace(' ', '')}}});</script>
</body></html>"""
    open(os.path.join(H, 'demo', out_file), 'w', encoding='utf-8').write(html)


build('demo_data.json', 'index.html', 'LinkLens demo', 'demo / mock data', 'Network/Core, Network/Access', ['1', '2'])
# scale test switch (2,304 ports): data written by tests/mock_env.py, not in git
if os.path.exists(os.path.join(H, 'demo/big_data.json')):
    build('big_data.json', 'big.html', 'LinkLens demo: 2,304 ports', 'demo / mock data: 2,304-port switch dc-n9516',
          'Network/DataCenter', ['4'])
print('ok')
