#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Verify every tr('...') / I18n::t('...') msgid used in the code exists in the catalog, and report unused ones."""
import glob
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from i18n_messages import MESSAGES  # noqa: E402

# msgids that are passed indirectly (constants translated at display time)
INDIRECT = {
    'Switch', 'Router', 'Firewall', 'Server', 'Wireless AP', 'PC', 'Phone', 'Internet', 'Other',
    'Host', 'Port', 'Description (ifAlias)', 'Speed', 'Neighbor name', 'Neighbor port ID', 'Neighbor port description',
    'Neighbor chassis ID', 'Neighbor management IP', 'Neighbor capabilities', 'Neighbor Zabbix host', 'In bps',
    'Out bps', 'Utilization %', 'Port map', 'Tagged VLANs',
    # cabling change history: CSV headers and kinds of change (HISTORY_COLUMNS / CHANGE_KINDS, HIST_KINDS)
    'Zabbix server', 'Acknowledgements', 'Event ID', 'Connected', 'Disconnected',
    # unused port inventory: kinds (UNUSED_KINDS)
    'Link not up', 'Low traffic',
    # map editor: arrangement styles (ARRANGES in linklens_map_edit.js)
    'Layered, top to bottom', 'Layered, left to right', 'Radial, core in the center', 'Grid',
}
LITERAL = r"'((?:[^'\\]|\\.)*)'"
SOURCES = [
    ('module/LinkLens/assets/js/*.js', r"\btr\(" + LITERAL),
    ('module/LinkLens/**/*.php', r"I18n::t\(" + LITERAL),
    # dashboard widget: translated by the LinkLens module (WidgetForm::t() / self::t() when it is not enabled)
    ('module/LinkLensMapWidget/**/*.php', r"\b(?:I18n|WidgetForm|self)::t\(" + LITERAL),
    ('cli/*.py', r"\btr\(" + LITERAL),
]
# the catalog also has the messages of the Pro features: unused messages are only reported where their files exist
PRO_FILE = os.path.join(ROOT, 'cli', 'linklens_pro.py')


def unescape(s):
    return s.replace("\\'", "'").replace('\\n', '\n').replace('\\\\', '\\')


def msgids():
    """(file, msgid) of every translated string literal in the code."""
    for pattern, regex in SOURCES:
        for f in sorted(glob.glob(os.path.join(ROOT, pattern), recursive=True)):
            with open(f, encoding='utf-8') as fp:
                text = fp.read()
            for m in re.finditer(regex, text):
                yield os.path.relpath(f, ROOT), unescape(m.group(1))


def main():
    used, missing = set(), []
    for f, msgid in msgids():
        used.add(msgid)
        if msgid not in MESSAGES:
            missing.append('%s: %r' % (f, msgid))
    print('used %d, catalog %d' % (len(used), len(MESSAGES)))
    if os.path.exists(PRO_FILE):
        unused = sorted(set(MESSAGES) - used - INDIRECT)
        if unused:
            print('unused:', unused)
    else:
        print('unused messages not checked (the catalog also has the messages of LinkLens Pro)')
    if missing:
        print('MISSING:\n  ' + '\n  '.join(missing))
        return 1
    print('OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
