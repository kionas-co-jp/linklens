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
try:  # the messages of LinkLens Pro (not in the free source tree)
    import i18n_messages_pro as PRO  # noqa: E402
except ModuleNotFoundError:
    PRO = None

# msgids that are passed indirectly (constants translated at display time)
INDIRECT = {
    # map: kinds of devices (TYPES in linklens_map.js)
    'Switch', 'Router', 'Firewall', 'Server', 'Wireless AP', 'PC', 'Phone', 'Internet', 'Other',
    # CLI: header of a CSV column (FIND_COLUMNS)
    'Description (ifAlias)',
    # map editor: arrangement styles (ARRANGES in linklens_map_edit.js)
    'Layered, top to bottom', 'Layered, left to right', 'Radial, core in the center', 'Grid',
}
LITERAL = r"'((?:[^'\\]|\\.)*)'"
SOURCES = [
    ('module/LinkLens/assets/js/*.js', r"\btr\(" + LITERAL),
    # the demo page answers the views itself (its messages are those of the server)
    ('tests/demo_server.js', r"\btr\(" + LITERAL),
    ('tests/demo_server_pro.js', r"\btr\(" + LITERAL),
    ('module/LinkLens/**/*.php', r"I18n::t\(" + LITERAL),
    # dashboard widget: translated by the LinkLens module (WidgetForm::t() / self::t() when it is not enabled)
    ('module/LinkLensMapWidget/**/*.php', r"\b(?:I18n|WidgetForm|self)::t\(" + LITERAL),
    ('cli/*.py', r"\btr\(" + LITERAL),
]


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
    catalog = set(MESSAGES) | set(PRO.MESSAGES if PRO else ())
    indirect = INDIRECT | (PRO.INDIRECT if PRO else set())
    used, missing = set(), []
    for f, msgid in msgids():
        used.add(msgid)
        if msgid not in catalog:
            missing.append('%s: %r' % (f, msgid))
    print('used %d, catalog %d' % (len(used), len(catalog)))
    unused = sorted(catalog - used - indirect)
    if unused:
        print('UNUSED:\n  ' + '\n  '.join(repr(m) for m in unused))
    if missing:
        print('MISSING:\n  ' + '\n  '.join(missing))
    if unused or missing:
        return 1
    print('OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
