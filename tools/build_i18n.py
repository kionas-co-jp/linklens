#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Validate tools/i18n/<code>.json against tools/i18n_messages.py and write module/LinkLens/locale/<code>.json.

  python3 tools/build_i18n.py            # validate all languages, write locale files
  python3 tools/build_i18n.py --check    # validate only

Checks per language: every msgid translated (no missing / extra / empty entries), identical {placeholders},
HTML tags and line breaks, no characters that would need escaping (" < > &) unless the English text has them,
and CSV column headers that are unambiguous across all languages (CSVs in any language can be read back).
The forms for a count of 1 ("one", i18n_messages.ONE for English) get the same checks, for messages with {n} only.
"""
import glob
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from i18n_messages import MESSAGES, ONE  # noqa: E402

SRC = os.path.join(HERE, 'i18n')
OUT = os.path.join(ROOT, 'module', 'LinkLens', 'locale')
PH = re.compile(r'\{[a-z_]+\}')
TAG = re.compile(r'</?[a-z]+>')
# CSV headers (cli/linklens_cli.py CSV_COLUMNS + diff CSV): must map back to exactly one column
CSV_HEADERS = ['Host', 'Port', 'ifIndex', 'ifDescr', 'Description (ifAlias)', 'Speed', 'Admin', 'Oper', 'PVID',
               'Tagged VLANs', 'MAC',
               'Neighbor name', 'Neighbor port ID', 'Neighbor port description', 'Neighbor chassis ID',
               'Neighbor management IP', 'Neighbor capabilities', 'Neighbor Zabbix host', 'In bps', 'Out bps',
               'Utilization %', 'Zabbix server']


def check_text(lang, en, text, errors):
    """A translation (or a form for n = 1) of msgid en: same placeholders, tags and line breaks, nothing to escape."""
    if not isinstance(text, str) or not text.strip():
        errors.append('[%s] missing translation: %r' % (lang, en))
        return
    if sorted(PH.findall(text)) != sorted(PH.findall(en)):
        errors.append('[%s] placeholder mismatch: %r -> %r' % (lang, en, text))
    if TAG.findall(text) != TAG.findall(en):
        errors.append('[%s] HTML tag mismatch: %r -> %r' % (lang, en, text))
    if text.count('\n') != en.count('\n'):
        errors.append('[%s] line break mismatch: %r' % (lang, en))
    for ch in '"<>&':
        if text.count(ch) > en.count(ch):
            errors.append('[%s] unexpected %r (use typographic quotes): %r' % (lang, ch, text))


def check_one(lang, one, errors):
    """Forms for n = 1: of known msgids with {n} only."""
    if not isinstance(one, dict):
        errors.append('[%s] "one" must be an object {msgid: text}' % lang)
        return
    for en, text in sorted(one.items()):
        if en not in MESSAGES or '{n}' not in en:
            errors.append('[%s] "one": not a msgid with {n}: %r' % (lang, en))
        else:
            check_text(lang + ' one', en, text, errors)


def validate(lang, data, errors):
    msgs = data.get('messages', {})
    if not data.get('name'):
        errors.append('[%s] missing "name"' % lang)
    for en in MESSAGES:
        check_text(lang, en, msgs.get(en), errors)
    for extra in sorted(set(msgs) - set(MESSAGES)):
        errors.append('[%s] unknown msgid: %r' % (lang, extra))
    check_one(lang, data.get('one', {}), errors)


def main():
    errors = []
    if len(set(MESSAGES)) != len(MESSAGES):
        errors.append('duplicate msgids in i18n_messages.py')
    check_one('en', ONE, errors)
    langs = {}
    for f in sorted(glob.glob(os.path.join(SRC, '*.json'))):
        code = os.path.basename(f)[:-5]
        with open(f, encoding='utf-8') as fp:
            data = json.load(fp)
        if data.get('lang') != code:
            errors.append('[%s] "lang" must be %r' % (code, code))
        validate(code, data, errors)
        langs[code] = data

    header_owner = {h: h for h in CSV_HEADERS}
    for code, data in langs.items():
        for h in CSV_HEADERS:
            t = data['messages'].get(h, h)
            if header_owner.setdefault(t, h) != h:
                errors.append('[%s] CSV header %r -> %r is also used for %r' % (code, h, t, header_owner[t]))

    if errors:
        print('\n'.join(errors), file=sys.stderr)
        sys.exit(1)
    if '--check' in sys.argv:
        print('%d messages, %d languages: OK' % (len(MESSAGES), len(langs)))
        return

    os.makedirs(OUT, exist_ok=True)
    catalogs = {'en': {'lang': 'en', 'name': 'English', 'messages': {}, 'one': dict(sorted(ONE.items()))}}
    for code, data in langs.items():
        messages = {en: data['messages'][en] for en in sorted(MESSAGES) if data['messages'][en] != en}
        catalogs[code] = {'lang': code, 'name': data['name'], 'messages': messages}
        if data.get('one'):
            catalogs[code]['one'] = dict(sorted(data['one'].items()))
    for old in glob.glob(os.path.join(OUT, '*.json')):
        if os.path.basename(old)[:-5] not in catalogs:
            os.remove(old)
    for code, cat in catalogs.items():
        with open(os.path.join(OUT, code + '.json'), 'w', encoding='utf-8') as f:
            json.dump(cat, f, ensure_ascii=False, indent='\t')
            f.write('\n')
    print('%d messages, %d languages (%s) -> %s' % (len(MESSAGES), len(catalogs), ', '.join(sorted(catalogs)), OUT))


if __name__ == '__main__':
    main()
