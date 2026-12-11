#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Validate tools/i18n/<code>.json against tools/i18n_messages.py and write module/LinkLens/locale/<code>.json.

  python3 tools/build_i18n.py            # validate all languages, write locale files
  python3 tools/build_i18n.py --check    # validate only

Checks per language: every msgid translated (no missing / extra / empty entries), identical {placeholders},
HTML tags and line breaks, no characters that would need escaping (" < > &) unless the English text has them.
The forms for a count of 1 ("one", i18n_messages.ONE for English) get the same checks, for messages with {n} only.

Where tools/i18n_messages_pro.py is (LinkLens Pro: not in the free source tree), its messages and their translations
(tools/i18n_pro/<code>.json) are checked the same way and written to the same catalogs.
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
try:
    import i18n_messages_pro as PRO  # noqa: E402
except ModuleNotFoundError:
    PRO = None

SRC = os.path.join(HERE, 'i18n')
PRO_SRC = os.path.join(HERE, 'i18n_pro')
OUT = os.path.join(ROOT, 'module', 'LinkLens', 'locale')
PH = re.compile(r'\{[a-z_]+\}')
TAG = re.compile(r'</?[a-z]+>')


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


def check_one(lang, one, messages, errors):
    """Forms for n = 1: of known msgids (messages) with {n} only."""
    if not isinstance(one, dict):
        errors.append('[%s] "one" must be an object {msgid: text}' % lang)
        return
    for en, text in sorted(one.items()):
        if en not in messages or '{n}' not in en:
            errors.append('[%s] "one": not a msgid with {n}: %r' % (lang, en))
        else:
            check_text(lang + ' one', en, text, errors)


def validate(lang, data, messages, errors):
    """The translations of a file (data) of the msgids messages."""
    msgs = data.get('messages', {})
    for en in messages:
        check_text(lang, en, msgs.get(en), errors)
    for extra in sorted(set(msgs) - set(messages)):
        errors.append('[%s] unknown msgid: %r' % (lang, extra))
    check_one(lang, data.get('one', {}), messages, errors)


def load(path, code, messages, errors):
    """A translation file, validated against the msgids messages."""
    with open(path, encoding='utf-8') as fp:
        data = json.load(fp)
    if data.get('lang') != code:
        errors.append('[%s] %s: "lang" must be %r' % (code, os.path.relpath(path, ROOT), code))
    validate(code, data, messages, errors)
    return data


def with_pro(code, data, errors):
    """The translations of a language with those of the Pro messages (tools/i18n_pro/<code>.json)."""
    path = os.path.join(PRO_SRC, code + '.json')
    if not os.path.exists(path):
        errors.append('[%s] %s missing' % (code, os.path.relpath(path, ROOT)))
        return data
    pro = load(path, code, PRO.MESSAGES, errors)
    merged = dict(data, messages=dict(data.get('messages', {}), **pro.get('messages', {})))
    if data.get('one') or pro.get('one'):
        merged['one'] = dict(data.get('one', {}), **pro.get('one', {}))
    return merged


def main():
    errors = []
    messages = MESSAGES + (PRO.MESSAGES if PRO else [])
    one = dict(ONE, **(PRO.ONE if PRO else {}))
    if len(set(messages)) != len(messages):
        errors.append('duplicate msgids in i18n_messages.py%s' % (' / i18n_messages_pro.py' if PRO else ''))
    check_one('en', ONE, MESSAGES, errors)
    if PRO:
        check_one('en', PRO.ONE, PRO.MESSAGES, errors)
    langs = {}
    for f in sorted(glob.glob(os.path.join(SRC, '*.json'))):
        code = os.path.basename(f)[:-5]
        data = load(f, code, MESSAGES, errors)
        if not data.get('name'):
            errors.append('[%s] missing "name"' % code)
        langs[code] = with_pro(code, data, errors) if PRO else data
    if PRO:
        errors += PRO.check_csv_headers(langs)

    if errors:
        print('\n'.join(errors), file=sys.stderr)
        sys.exit(1)
    if '--check' in sys.argv:
        print('%d messages, %d languages: OK' % (len(messages), len(langs)))
        return

    os.makedirs(OUT, exist_ok=True)
    catalogs = {'en': {'lang': 'en', 'name': 'English', 'messages': {}, 'one': dict(sorted(one.items()))}}
    for code, data in langs.items():
        translated = {en: data['messages'][en] for en in sorted(messages) if data['messages'][en] != en}
        catalogs[code] = {'lang': code, 'name': data['name'], 'messages': translated}
        if data.get('one'):
            catalogs[code]['one'] = dict(sorted(data['one'].items()))
    for old in glob.glob(os.path.join(OUT, '*.json')):
        if os.path.basename(old)[:-5] not in catalogs:
            os.remove(old)
    for code, cat in catalogs.items():
        with open(os.path.join(OUT, code + '.json'), 'w', encoding='utf-8') as f:
            json.dump(cat, f, ensure_ascii=False, indent='\t')
            f.write('\n')
    print('%d messages, %d languages (%s) -> %s' % (len(messages), len(catalogs), ', '.join(sorted(catalogs)), OUT))


if __name__ == '__main__':
    main()
