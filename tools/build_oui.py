#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Build module/LinkLens/oui/oui.txt, the vendors of MAC addresses, from the public listings of the IEEE Registration
Authority: MA-L (oui.csv, the first 24 bits), MA-M (mam.csv, 28 bits), MA-S (oui36.csv, 36 bits) and the IABs
(iab.csv, 36 bits: the blocks assigned before MA-S).

  python3 tools/build_oui.py                      # downloads the four listings
  python3 tools/build_oui.py oui.csv mam.csv oui36.csv iab.csv

oui.txt: comment lines ("#"), then one line per assignment, "<prefix>\\t<vendor>", sorted by the prefix: 6, 7 or 9
upper-case hex digits. The frontend module (lib/Oui.php) and the CLI (class Oui of cli/linklens_cli.py) find a
prefix by a binary search in the file, the longest first. A block of MA-L that the IEEE divided into MA-M / MA-S
("IEEE Registration Authority") is left out: its addresses are found by the longer prefixes. The vendor is the
organization name without its legal form ("Cisco Systems, Inc" -> "Cisco Systems") and blanks, at most NAME_MAX
characters.
"""
import csv
import io
import os
import re
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'module/LinkLens/oui/oui.txt')
URLS = ['https://standards-oui.ieee.org/oui/oui.csv', 'https://standards-oui.ieee.org/oui28/mam.csv',
        'https://standards-oui.ieee.org/oui36/oui36.csv', 'https://standards-oui.ieee.org/iab/iab.csv']
# the IEEE refuses requests without the headers of a browser
HEADERS = {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)',
           'Accept': 'text/csv,*/*'}
PREFIX_LEN = {'MA-L': 6, 'MA-M': 7, 'MA-S': 9, 'IAB': 9}
NAME_MAX = 48
DIVIDED = 'IEEE REGISTRATION AUTHORITY'
# legal forms at the end of a name, taken off one after another ("Foo Co., Ltd." -> "Foo")
LEGAL = re.compile(
    r'[\s,.]*\b(?:inc|incorporated|corp|corporation|co|company|ltd|limited|llc|l\.l\.c|gmbh|ag|kg|sa|s\.a|sas|s\.a\.s|'
    r'srl|s\.r\.l|spa|s\.p\.a|bv|b\.v|nv|n\.v|oy|ab|as|a/s|aps|plc|pty|pte|kk|k\.k|sdn\s+bhd|bhd|sro|s\.r\.o|'
    r'sp\.?\s*z\s*o\.?\s*o|co\.?,?\s*ltd|co\.?\s*,?\s*limited|technology\s+co|group\s+co)\b[\s,.]*$', re.I)


def vendor_name(name):
    """The organization name without its legal form, blanks squeezed, at most NAME_MAX characters."""
    s = re.sub(r'\s+', ' ', name).strip().strip(',')
    for _ in range(4):
        short = LEGAL.sub('', s).strip().strip(',').strip()
        if short == s or not short:
            break
        s = short
    return s[:NAME_MAX].rstrip(' ,.')


def read_listing(text):
    """[(prefix, vendor), ...] of an IEEE listing (CSV: Registry, Assignment, Organization Name, ...)."""
    rows = []
    for row in csv.DictReader(io.StringIO(text)):
        n = PREFIX_LEN.get(row.get('Registry', ''))
        prefix = (row.get('Assignment') or '').strip().upper()
        name = vendor_name(row.get('Organization Name') or '')
        if n is None or not re.fullmatch('[0-9A-F]{%d}' % n, prefix) or not name:
            continue
        if n == 6 and name.upper() == DIVIDED:
            continue
        rows.append((prefix, name))
    return rows


def download(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=120) as res:
        return res.read().decode('utf-8')


def main(argv):
    sources = argv or URLS
    texts = []
    for i, src in enumerate(sources):
        if src.startswith('https://'):
            texts.append(download(src))
            if i + 1 < len(sources):
                time.sleep(2)
        else:
            with open(src, encoding='utf-8') as f:
                texts.append(f.read())
    entries = {}
    for text in texts:
        for prefix, name in read_listing(text):
            entries.setdefault(prefix, name)
    if len(entries) < 1000:
        raise SystemExit('build_oui: only %d assignments read: not the IEEE listings?' % len(entries))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write('# LinkLens for Zabbix - vendors of MAC addresses (tools/build_oui.py), %d assignments.\n'
                '# From the public listings of the IEEE Registration Authority (MA-L, MA-M, MA-S, IAB), %s.\n'
                '# <prefix: 6, 7 or 9 hex digits>\\t<organization name without its legal form>, sorted by prefix.\n'
                % (len(entries), time.strftime('%Y-%m-%d')))
        for prefix in sorted(entries):
            f.write('%s\t%s\n' % (prefix, entries[prefix]))
    print('written', OUT, len(entries), 'assignments')


if __name__ == '__main__':
    main(sys.argv[1:])
