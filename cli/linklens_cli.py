#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""
LinkLens for Zabbix - CLI (cron / batch)

  find      the switch port where a MAC address / IP address / Zabbix host is connected
  discover  network devices not in Zabbix (LLDP / CDP neighbors); --register adds them as disabled hosts

The commands maps, csv, snapshot, diff, history, unused, work, netbox and newmac, and find --history, are LinkLens Pro:
they and their options are in linklens_pro.py next to this file (Pro edition only). The free edition knows their names:
whatever their arguments are, they end with the Pro notice and the exit code 2 (pro_notice(): a cron line made for
the Pro edition is no usage error).

Language of CSV headers and messages: --lang (any bundled locale, e.g. en, ja, de, fr, pt_BR, zh_TW),
$LINKLENS_LANG or $LANG.
Catalogs are read from ./locale, ../module/LinkLens/locale or the installed module.

Environment:
  ZABBIX_URL    e.g. https://zabbix.example.com/  (api_jsonrpc.php is appended)
  ZABBIX_TOKEN  API token (Users > API tokens)

Requires: Python 3.8+, requests
"""
import argparse
import csv
import datetime as dt
import errno
import hashlib
import json
import math
import os
import re
import shutil
import socket
import stat
import sys
import tempfile
import time

PORTS_KEY = 'linklens.ports'
# parts of the port table (a Zabbix text value holds at most 65,535 bytes: about 200 ports); template 7.0-4+
PART_KEY_PREFIX = 'linklens.ports.part['
PART_KEY_RE = re.compile(r'^linklens\.ports\.part\[(\d+)\]$')
METRIC_RE = re.compile(r'^linklens\.if\.([a-z.]+)\[(\d+)\]$')
# per-port metric items read by load(): state and speed come from the port table (the same walk), as in the module
LOAD_METRICS = ('in.bps', 'out.bps', 'util.in', 'util.out', 'in.errors', 'out.errors')
FDB_KEY = 'linklens.fdb'                     # MAC address table (template 7.0-9)
ARP_KEY_PREFIX = 'linklens.arp['             # ARP table parts
ARP_KEY_RE = re.compile(r'^linklens\.arp\[(\d+)\]$')
IPADDR_KEY = 'linklens.ipaddr'                # IPv4 addresses of the interfaces (template 7.0-10): L3 view
# devices of a port the map shows one by one (more: only their number). linklens.fdb lists the addresses of a port
# up to LIST_MAX of fdb.js (64 since template 7.0-11, 8 before): the search reads them all
MAC_EDGE_MAX = 8
# template 7.0-11
FDB_VLAN_KEY_PREFIX = 'linklens_ciscofdb.sh['                         # MAC address table per VLAN (Cisco IOS)
# port details: a later one wins; linklens.hub: the ports of the switching hubs of Yamaha RTX (template 7.0-13)
DETAIL_KEYS = ('linklens.portx', 'linklens.hub', 'linklens.dom', 'linklens.cisco.vlan')
DEVICE_KEY = 'linklens.device'                # model, serial number, software version of the device
SERIAL_KEY = 'linklens.device.serial'         # the serial number (template 7.0-13: its walk may fail on its own)
L3_KEY = 'linklens.l3'                        # routing neighbors (OSPF / BGP)
DUPLEX = {2: 'half', 3: 'full'}
STP = {2: 'blocking', 3: 'listening', 4: 'learning', 5: 'forwarding', 6: 'broken'}
POE = {1: 'disabled', 2: 'searching', 3: 'delivering', 4: 'fault', 5: 'test', 6: 'fault'}
HUB = {0: 'unknown', 1: 'up', 2: 'down'}
PSE = {0: 'unknown', 1: 'on', 2: 'off', 3: 'faulty'}   # PoE power source status (template 7.0-19)
PSE_MAX = 64                # PoE power sources of a device at most (as PortDetails::PSE_MAX)
MTU_MIN, MTU_MAX = 64, 65535                # ifMtu taken (as PortDetails::MTU_MIN / MTU_MAX)
MTU_TYPES = (6, 62, 69, 117, 161)           # ifType of the ports the MTU of the device is of (Ethernet, LAG)
HUB_MAX = 64    # ports of a built-in switching hub (template/src/portx.js)
TAG_MAX = 16384             # characters of the tagged VLANs of a port detail (as PortDetails::TAG_MAX)
# characters at most of the name of a link aggregation, of a transceiver and of a VLAN; of the texts of the device
# (model and software version; product name; serial number and description); chassis of a stack counted at most;
# watts of a PoE power source at most: the same as the constants of PortDetails
LAG_MAX, XCVR_MAX, VLAN_NAME_MAX = 64, 40, 32
MODEL_MAX, PRODUCT_MAX, DESCR_MAX = 64, 80, 200
MEMBERS_MAX = 999
PSE_WATTS_MAX = 1000000
NAME_BATCH = 100            # neighbor names per host.get (as LinkLensRepository::NAME_BATCH)
OSPF_STATES = {1: 'down', 2: 'attempt', 3: 'init', 4: 'two-way', 5: 'exchange start', 6: 'exchange', 7: 'loading',
               8: 'full'}
BGP_STATES = {1: 'idle', 2: 'connect', 3: 'active', 4: 'open sent', 5: 'open confirm', 6: 'established'}
PEERS_MAX = 20                               # routing neighbors not in Zabbix listed per device in the L3 view
FIND_RESULT_MAX = 100                        # addresses listed by find at most
FIND_OTHERS_MAX = 5                          # other ports listed per address
PHP_INT_MAX = 2 ** 63 - 1                    # integers of the PHP module (a larger number is a float there)


# --------------------------------------------------------------------------------------------
# i18n (same catalogs as the frontend module: module/LinkLens/locale/<lang>.json)
# --------------------------------------------------------------------------------------------
class I18n:
    catalogs = {}
    lang = 'en'

    @classmethod
    def locale_dirs(cls, extra=None):
        here = os.path.dirname(os.path.abspath(__file__))
        return [d for d in (extra, os.environ.get('LINKLENS_LOCALE_DIR'), os.path.join(here, 'locale'),
                            os.path.join(here, '..', 'module', 'LinkLens', 'locale'),
                            '/usr/share/zabbix/modules/LinkLens/locale',
                            '/usr/share/zabbix/ui/modules/LinkLens/locale') if d]

    @classmethod
    def load(cls, extra_dir=None):
        """Catalogs of the first locale directory that has some; returns that directory (None when none has)."""
        for d in (d for d in cls.locale_dirs(extra_dir) if os.path.isdir(d)):
            cls._load_dir(d)
            if cls.catalogs:
                return d
        return None

    @classmethod
    def _load_dir(cls, d):
        for f in sorted(f for f in os.listdir(d) if f.endswith('.json')):
            data = cls._read_catalog(os.path.join(d, f))
            if data is not None:
                cls.catalogs.setdefault(data.get('lang', f[:-5]), data)

    @staticmethod
    def _read_catalog(path):
        """The catalog in the file path; None, with a warning, for a file that is not one (edited by hand, cut short):
        the texts of that language are then the English ones."""
        try:
            with open(path, encoding='utf-8') as fp:
                data = json.load(fp)
        except (OSError, ValueError, RecursionError) as e:  # ValueError: also a text that is not UTF-8
            data, why = None, e
        else:
            why = 'not a catalog of LinkLens'
            if isinstance(data, dict) and all(isinstance(data.get(k, {}), dict) for k in ('messages', 'one')) \
                    and isinstance(data.get('lang', ''), str):
                return data
        print('WARNING: %s skipped: %s' % (path, why), file=sys.stderr)
        return None

    @classmethod
    def normalize(cls, code):
        if not code:
            return None
        code = code.split('.')[0].replace('-', '_')          # ja_JP.UTF-8 -> ja_JP
        low = code.lower()
        for k in cls.catalogs:
            if k.lower() == low:
                return k
        base = low.split('_')[0]
        if base == 'zh':  # Traditional (Taiwan, Hong Kong, Macao) -> zh_TW, everything else -> zh_CN
            want = 'zh_TW' if re.search(r'_(tw|hk|mo|hant)', low) else 'zh_CN'
            return want if want in cls.catalogs else 'en'
        base = {'no': 'nb', 'nn': 'nb', 'iw': 'he'}.get(base, base)  # aliases
        for k in cls.catalogs:
            if k.lower().split('_')[0] == base:
                return k
        return 'en' if base in ('c', 'posix', 'en') else None

    @classmethod
    def set_lang(cls, code):
        for c in (code, os.environ.get('LINKLENS_LANG'), os.environ.get('LC_ALL'), os.environ.get('LC_MESSAGES'),
                  os.environ.get('LANG')):
            n = cls.normalize(c)
            if n:
                cls.lang = n
                return n
        cls.lang = 'en'
        return 'en'


def tr(msgid, **params):
    """Translate; "{name}" placeholders are replaced by params; when n is 1, the catalog's form for 1 ("one")."""
    cat = I18n.catalogs.get(I18n.lang, {})
    one = cat.get('one', {}).get(msgid) if re.sub(r'<[^>]*>', '', str(params.get('n', ''))).strip() == '1' else None
    text = one if one is not None else cat.get('messages', {}).get(msgid, msgid)
    return re.sub(r'\{([a-z_]+)\}', lambda m: str(params[m.group(1)]) if m.group(1) in params else m.group(0), text)


# --------------------------------------------------------------------------------------------
# Zabbix API
# --------------------------------------------------------------------------------------------
class ZabbixAPI:
    # Zabbix 7.0 rejects these methods with an authorization header
    NO_AUTH_METHODS = ('apiinfo.version', 'user.checkAuthentication')

    def __init__(self, url, token, verify=True, timeout=60):
        try:
            import requests  # imported lazily so diff works without requests
        except ImportError:
            raise SystemExit('the Python module "requests" is required: install python3-requests (dnf / apt) or '
                             'run pip3 install requests')
        self._s = requests.Session()
        # given with every request as well: requests does not look at Session.verify when REQUESTS_CA_BUNDLE or
        # CURL_CA_BUNDLE is set (--insecure would then be ignored)
        self._s.verify = self.verify = verify
        self.url = url.rstrip('/') + ('' if url.endswith('api_jsonrpc.php') else '/api_jsonrpc.php')
        self.token = token
        self.timeout = timeout
        self._id = 0

    def call(self, method, params):
        self._id += 1
        headers = {'Content-Type': 'application/json-rpc'}
        if method not in self.NO_AUTH_METHODS:
            headers['Authorization'] = 'Bearer ' + self.token
        # a redirect is not followed: it would carry the API token to the address it names, and turn the call into
        # a GET that the API does not answer
        r = self._s.post(self.url, json={'jsonrpc': '2.0', 'method': method, 'params': params, 'id': self._id},
                         headers=headers, timeout=self.timeout, allow_redirects=False, verify=self.verify)
        if 300 <= r.status_code < 400:
            raise RuntimeError('%s: %s redirects to %s: give that URL as ZABBIX_URL (--url)'
                               % (method, self.url, r.headers.get('Location', '?')))
        r.raise_for_status()
        try:
            body = r.json()
        except ValueError:  # a web page, not the API: the URL is not that of the Zabbix frontend
            raise RuntimeError('%s: not an answer of the Zabbix API (%s)' % (method, self.url))
        if not isinstance(body, dict) or ('error' not in body and 'result' not in body):
            raise RuntimeError('%s: not an answer of the Zabbix API (%s)' % (method, self.url))
        if 'error' in body:
            e = body['error'] if isinstance(body['error'], dict) else {'message': body['error']}
            raise RuntimeError('%s: %s %s' % (method, e.get('message'), e.get('data')))
        return body['result']


# --------------------------------------------------------------------------------------------
# helpers (kept identical in PHP: lib/LinkLensRepository.php)
# --------------------------------------------------------------------------------------------
def norm(s):
    return re.sub(r'\s+', '', str(s or '')).lower()


SURROGATE_RE = re.compile(r'\\u[dD][89a-fA-F]|[\ud800-\udfff]')


def _load_json(text):
    """The JSON object of an item value (the template stores objects), None for anything else: no JSON, nested too
    deep to read, or with a lone surrogate ("\\ud800": no UTF-8 text, refused by json_decode of PHP as well)."""
    text = text or ''
    try:
        js = json.loads(text)
        if SURROGATE_RE.search(text):  # a pair is a character, a lone one cannot be encoded
            json.dumps(js, ensure_ascii=False).encode('utf-8')
    except (ValueError, RecursionError):  # ValueError: also UnicodeEncodeError
        return None
    return js if isinstance(js, dict) else None


# --------------------------------------------------------------------------------------------
# A port table (or a part) with the types the CLI expects: the item value can also be written by others (a trapper
# item, history.push, an older template). As LinkLensRepository::cleanTable().
# --------------------------------------------------------------------------------------------
PORT_TEXT = ('name', 'descr', 'alias', 'mac', 'tagged_vlans', 'nbr_label')
PORT_TEXT_MAX = 255     # characters of a text of a port or a neighbor (not of tagged_vlans: a list of VLANs)
# fields of a port that are numbers: an integer, None for anything else
PORT_NUMBERS = ('speed', 'oper', 'admin', 'type', 'pvid', 'show', 'mtu', 'port_subtype')
# what the loader adds to a port (its metric items, link-down trigger, MAC address table and details; "triggerid":
# LinkLens Pro): never taken from the item value
PORT_LOADED = ('itemids', 'problem', 'fdb', 'triggerid', 'in_bps', 'out_bps', 'util_in', 'util_out', 'in_err',
               'out_err', 'lag', 'duplex', 'stp', 'poe', 'rx_dbm', 'tx_dbm', 'xcvr', 'hub')
NBR_TEXT = ('sysname', 'chassis_id', 'port_id', 'port_desc', 'sys_desc', 'mgmt_ip')
# what resolving a neighbor adds to it (_resolve_neighbors): never taken from the item value
NBR_RESOLVED = ('hostid', 'host_name', 'host_tech', 'node', 'in_scope', 'self')
CONTROL_CHARS_RE = re.compile(r'[\x00-\x1f\x7f]')


def _text(v):
    """A scalar as text, without control characters: a CSV line with a NUL cannot be read back by Python before
    3.11, a port name with a tab or a line break cannot be stored in a front panel definition."""
    if v is None or isinstance(v, (dict, list)):
        return ''
    return CONTROL_CHARS_RE.sub('', ('1' if v else '') if isinstance(v, bool) else str(v))


def _port_text(v):
    """A text of a port or a neighbor: PORT_TEXT_MAX characters at most."""
    return _text(v)[:PORT_TEXT_MAX]


# a number in text as PHP reads it: blanks, a sign, digits with a fraction and an exponent
PHP_BLANKS = ' \t\n\r\v\f'
PHP_NUMBER_RE = re.compile(r'[ \t\n\r\v\f]*(?P<sign>[+-]?)(?:(?P<int>[0-9]+)(?P<frac>\.[0-9]*)?|\.[0-9]+)'
                           r'(?P<exp>[eE][+-]?[0-9]+)?')
PHP_INT_DIGITS = 19     # digits of PHP_INT_MAX: more of them are not read (Python refuses to read very long numbers)


def _php_number(s, whole):
    """The number at the start of a text as PHP reads it: an integer, or a float (a fraction, an exponent, or too
    large for an integer of PHP); None without one. whole: only when the text is nothing but the number and blanks
    (is_numeric() of PHP)."""
    m = PHP_NUMBER_RE.match(s)
    if not m or (whole and s[m.end():].strip(PHP_BLANKS) != ''):
        return None
    if m.group('int') is not None and m.group('frac') is None and m.group('exp') is None:
        digits = m.group('int').lstrip('0') or '0'
        n = int(m.group('sign') + digits) if len(digits) <= PHP_INT_DIGITS else None
        if n is not None and -PHP_INT_MAX - 1 <= n <= PHP_INT_MAX:
            return n
    return float(s[m.start('sign'):m.end()])


def _int_or_none(v):
    """An integer, a float or a number in text as an integer of the PHP module (within PHP_INT_MAX), else None."""
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, int):
        return v if -PHP_INT_MAX - 1 <= v <= PHP_INT_MAX else None
    if isinstance(v, str):
        v = _php_number(v, whole=True)
    if not isinstance(v, (int, float)) or not math.isfinite(v) or abs(float(v)) >= PHP_INT_MAX:
        return None
    return int(v)


def _plain(v):
    """A value of a field of a port that is neither one of its texts nor a list: a number (a number in text as an
    integer), another text as _port_text(), else None."""
    if v is None or isinstance(v, (bool, int, float)):
        return int(v) if isinstance(v, bool) else v
    if isinstance(v, str):
        return _int_or_none(v) if _php_number(v, whole=True) is not None else _port_text(v)
    return None


def clean_table(js):
    out = {k: v for k, v in js.items()
           if k not in ('ports', 'local') and (v is None or isinstance(v, (str, int, float)))}
    out['lldp_unmapped'] = _int_or_none(js.get('lldp_unmapped', 0)) or 0
    local = js.get('local') if isinstance(js.get('local'), dict) else {}
    vlans = local.get('vlans') if isinstance(local.get('vlans'), dict) else {}
    out['local'] = {k: _text(local[k]) for k in ('chassis_id', 'sysname') if k in local}
    if 'vlans' in local:
        out['local']['vlans'] = {str(k): _text(v) for k, v in vlans.items() if not isinstance(v, (dict, list))}
    out['ports'] = [p for p in (clean_port(p) for p in js.get('ports') or [] if isinstance(p, dict)) if p]
    return out


def clean_port(port):
    ifindex = _int_or_none(port.get('ifindex'))
    if ifindex is None or ifindex < 0:
        return None
    out = {}
    for k, v in port.items():
        if k == 'nbrs' or k in PORT_LOADED:
            continue
        if k == 'tagged_vlans':
            out[k] = None if v is None else _text(v)
        elif k in PORT_TEXT:
            out[k] = _port_text(v)
        elif k in PORT_NUMBERS:
            out[k] = _int_or_none(v)
        elif not isinstance(v, (dict, list)):
            out[k] = _plain(v)
    out.update(ifindex=ifindex, name=out.get('name', ''))
    out['nbrs'] = [clean_neighbor(n) for n in (port.get('nbrs') if isinstance(port.get('nbrs'), list) else [])
                   if isinstance(n, dict)]
    return out


def clean_neighbor(nbr):
    out = {}
    for k, v in nbr.items():
        if k in NBR_RESOLVED:
            continue
        if k in NBR_TEXT:
            if v is not None:
                out[k] = _port_text(v)
        elif k == 'proto':  # the protocol the neighbor was found by: the template names it for CDP only
            out[k] = 'cdp' if v == 'cdp' else 'lldp'
        elif k == 'caps':
            out['caps'] = [_port_text(c) for c in (v if isinstance(v, list) else []) if isinstance(c, str)]
        elif v is None or (isinstance(v, (int, float)) and not isinstance(v, bool)):
            out[k] = v
        elif isinstance(v, str) and _php_number(v, whole=True) is not None:
            out[k] = _int_or_none(v)
    out.setdefault('caps', [])
    return out


def short_name(s):
    s = str(s or '').strip().lower()
    if re.match(r'^\d+\.\d+\.\d+\.\d+$', s):
        return s
    return s.split('.')[0]


# the serial number NX-OS writes after the name it announces with CDP: "sw01.example.com(FOC1234ABCD)"
SERIAL_SUFFIX = re.compile(r'(?<=\S)\([0-9a-z]+\)$')


def _full_name(s):
    return str(s or '').strip().lower().rstrip('.')


def _has_domain(name):
    return short_name(name) != name


def _announced_names(sysname):
    """The name a neighbor announces, and without the serial number of NX-OS."""
    name = _full_name(sysname)
    return [n for n in dict.fromkeys((name, SERIAL_SUFFIX.sub('', name))) if n]


def _name_starts(name):
    """The shorter forms of a name with a domain part, the longest first: "sw01.tokyo" and "sw01" of
    "sw01.tokyo.lan"."""
    parts = name.split('.') if _has_domain(name) else []
    return ['.'.join(parts[:n]) for n in range(len(parts) - 1, 0, -1)]


def host_name_keys(names):
    """The keys of a host by its names: each name in lower case; "sw01.tokyo." and "sw01." (a neighbor that announces
    only the start of the name) of "sw01.tokyo.lan"; ".sw01" (a neighbor with any domain part) of a name without one,
    unless another name of the host tells its domain part. So "sw01" is also "SW01.example.com", and "sw01.tokyo" is
    not "sw01.osaka". As DeviceNames::hostKeys()."""
    full = [n for n in map(_full_name, names) if n]
    with_domain = {short_name(n) for n in full if _has_domain(n)}
    keys = []
    for name in full:
        keys += [name] + [start + '.' for start in _name_starts(name)]
        if not _has_domain(name) and name not in with_domain:
            keys.append('.' + name)
    return list(dict.fromkeys(keys))


def neighbor_name_keys(sysname):
    """The keys a neighbor is searched by among those of the hosts (host_name_keys()), the whole name first."""
    names = _announced_names(sysname)
    keys = names + [n + '.' for n in names]
    for name in filter(_has_domain, names):
        keys += _name_starts(name)[:-1] + ['.' + short_name(name)]
    return keys


def index_host_names(hosts):
    """{key: hostid} of the hosts (rows with hostid, host, name), the lowest hostid first; None for a key "sw01." of
    hosts with different names: a neighbor "sw01" can be any of them. As DeviceNames::index()."""
    index = {}
    for f in sorted(hosts, key=lambda h: int(h['hostid'])):
        names = [f['host'], f['name']]
        for key in host_name_keys(names):
            if key not in index:
                index[key] = f['hostid']
            elif key.endswith('.') and not (index[key] and any(  # not a device that is in Zabbix twice
                    _has_domain(n) and index.get(n) == index[key] for n in map(_full_name, names))):
                index[key] = None
    return index


def host_by_name(sysname, index):
    """Hostid of the host of a neighbor by its name (index: index_host_names()), None: none."""
    return next((index[k] for k in neighbor_name_keys(sysname) if index.get(k)), None)


def nat_key(s):
    """Natural sort key: "Gi1/0/10" after "Gi1/0/9". The digits are 0-9 only: "²" is one for str.isdigit(), not for
    int()."""
    return [(0, int(t), '') if '0' <= t[0] <= '9' else (1, 0, t) for t in re.findall(r'[0-9]+|[^0-9]+', str(s))]


def nat_key_nocase(s):
    """nat_key() without the case of a-z (the order of strnatcasecmp() of PHP, which the page sorts hosts and ports
    by)."""
    return nat_key(re.sub('[a-z]+', lambda m: m.group().upper(), str(s)))


def fnum(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


# --------------------------------------------------------------------------------------------
# last values of many items: item.get reads the last value of each item with an SQL query of its own (seconds for
# thousands of ports); history.get reads them in chunks. As PortMetrics::withLastValues() of the module.
# --------------------------------------------------------------------------------------------
DAY = 86400                     # seconds
TIME_UNITS = {'s': 1, 'm': 60, 'h': 3600, 'd': DAY, 'w': 7 * DAY}
USER_MACRO_RE = re.compile(r'^\{\$[A-Z0-9_.]+\}$')
HISTORY_CHUNK = 2000            # items per history.get (same as PortMetrics::HISTORY_CHUNK)
ITEM_CHUNK = 5000               # items per item.get by item ID (same as PortMetrics::ITEM_CHUNK)
HISTORY_PERIOD = DAY            # seconds of history item.get takes a last value from (the default of Zabbix)


def time_unit_seconds(s):
    """'90', '30s', '5m', '1h' -> seconds; None for anything else (flexible intervals, macros)."""
    m = re.match(r'^(\d+)([smhdw]?)$', str(s).strip())
    return int(m.group(1)) * TIME_UNITS[m.group(2) or 's'] if m else None


TEMPLATE_DEPTH = 16    # levels of templates linked to templates followed at most (user_macro_values())


def user_macro_values(api, wanted):
    """{hostid: user macro} -> {hostid: value}, resolved as Zabbix resolves user macros: on the host, else on its
    templates level by level (the templates linked to the host, then the templates linked to those, and so on; in a
    level the one with the lowest template ID), else the global one (macros not found are left out)."""
    found = {}
    hids = sorted(wanted)
    if not hids:
        return found
    for m in api.call('usermacro.get', {'output': ['hostid', 'macro', 'value'], 'hostids': hids}):
        if wanted.get(m['hostid']) == m['macro']:
            found[m['hostid']] = m.get('value', '')
    rest = [h for h in hids if h not in found]
    # hostid -> template IDs of the level, from the templates linked to the host
    level = {h['hostid']: [t['templateid'] for t in h.get('parentTemplates', [])]
             for h in (api.call('host.get', {'output': ['hostid'], 'hostids': rest,
                                             'selectParentTemplates': ['templateid']}) if rest else [])}
    on_template = {}    # (template ID, macro) -> value, of the templates asked
    asked = set()
    linked = {}         # template ID -> the templates linked to it
    seen = {h: set() for h in level}    # hostid -> template IDs of the levels gone through
    for _ in range(TEMPLATE_DEPTH):
        level = {h: ids for h, ids in level.items() if ids}
        if not level:
            break
        tids = sorted({t for ids in level.values() for t in ids} - asked, key=int)
        if tids:
            asked.update(tids)
            # "hostids": the macros of the templates themselves ("templateids" gives those of the hosts linked to
            # them, Zabbix 8.0)
            for m in api.call('usermacro.get', {'output': ['hostid', 'macro', 'value'], 'hostids': tids}):
                on_template[(m['hostid'], m['macro'])] = m.get('value', '')
        for h in list(level):
            tid = next((t for t in sorted(level[h], key=int) if (t, wanted[h]) in on_template), None)
            if tid is not None:
                found[h] = on_template[(tid, wanted[h])]
                del level[h]
        # the next level: the templates linked to the templates of this one
        need = sorted({t for ids in level.values() for t in ids} - set(linked), key=int)
        for t in (api.call('template.get', {'output': ['templateid'], 'templateids': need,
                                            'selectParentTemplates': ['templateid']}) if need else []):
            linked[t['templateid']] = [p['templateid'] for p in t.get('parentTemplates', [])]
        for h, ids in level.items():
            seen[h].update(ids)
            level[h] = sorted({p for t in ids for p in linked.get(t, [])} - seen[h], key=int)
    missing = [h for h in hids if h not in found]
    if missing:
        on_global = {m['macro']: m.get('value', '') for m in api.call(
            'usermacro.get', {'output': ['macro', 'value'], 'globalmacro': True})}
        found.update({h: on_global[wanted[h]] for h in missing if wanted[h] in on_global})
    return found


def host_intervals(api, items):
    """Update interval (s) of the hosts of the items: the delay of an item that is not dependent (delay 0), user
    macros resolved. Hosts with flexible or scheduling intervals are left out. As PortMetrics::updateIntervals()."""
    delays = {}
    for it in items:
        if str(it.get('delay', '0')) != '0':
            delays.setdefault(it['hostid'], str(it['delay']))
    macros = user_macro_values(api, {h: d for h, d in delays.items() if USER_MACRO_RE.match(d)})
    out = {}
    for hid, delay in delays.items():
        sec = time_unit_seconds(macros.get(hid, delay))
        if sec:
            out[hid] = sec
    return out


def metric_last_values(api, items, now=None):
    """The items (item.get output itemid, hostid, key_, value_type, delay) with lastvalue / lastclock as item.get
    gives them: the float items of hosts with an update interval from the history of their last two intervals (each of
    them gets a value every interval), HISTORY_CHUNK items per history.get; the others with item.get."""
    now = int(now if now is not None else time.time())
    interval = host_intervals(api, items)
    groups = {}             # interval => itemids
    for it in items:
        if str(it['value_type']) == '0' and it['hostid'] in interval:
            groups.setdefault(interval[it['hostid']], []).append(it['itemid'])
    last = {}
    for sec, ids in groups.items():
        for k in range(0, len(ids), HISTORY_CHUNK):
            for r in api.call('history.get', {'output': ['itemid', 'clock', 'ns', 'value'], 'history': 0,
                                              'itemids': ids[k:k + HISTORY_CHUNK],
                                              'time_from': max(now - 2 * sec, now - HISTORY_PERIOD + 1)}):
                cur = last.get(r['itemid'])
                if cur is None or (int(r['clock']), int(r['ns'])) > (int(cur['clock']), int(cur['ns'])):
                    last[r['itemid']] = r
    missing = [it['itemid'] for it in items if it['itemid'] not in last]
    fallback = {}
    for k in range(0, len(missing), ITEM_CHUNK):
        for it in api.call('item.get', {'output': ['itemid', 'lastvalue', 'lastclock'],
                                        'itemids': missing[k:k + ITEM_CHUNK]}):
            fallback[it['itemid']] = it
    out = []
    for it in items:
        row = last.get(it['itemid'])
        value = ({'lastvalue': row['value'], 'lastclock': row['clock']} if row else
                 {k: fallback.get(it['itemid'], {}).get(k, '0') for k in ('lastvalue', 'lastclock')})
        out.append(dict(it, **value))
    return out


# --------------------------------------------------------------------------------------------
# Repository: Zabbix -> normalized model (hosts / nodes / links)
# --------------------------------------------------------------------------------------------
GRAPH_LIMIT = 1000      # hosts loaded at most, the default of --limit (same as LinkLensViews::GRAPH_LIMIT)


class LinkLensRepository:
    def __init__(self, api):
        self.api = api

    def load(self, groupids=None, hostids=None, limit=GRAPH_LIMIT, metrics=True, neighbors=True, graph=True):
        """The model of the hosts with a port table, at most limit of them: {'generated', 'hosts': [entry], 'nodes',
        'links', 'l3', 'truncated': more hosts than limit, 'limit'}. What a caller does not read can be left out, with
        the API requests for it:
        metrics=False: no traffic and error items, no link-down triggers (those fields of a port are None, 'problem'
        False);
        neighbors=False: the neighbors are not looked up among the Zabbix hosts (no 'hostid' in them);
        graph=False: no map (no 'nodes', 'links', 'l3'; no 'fdb' in the ports). The map needs the neighbors looked
        up."""
        groupids = [str(x) for x in (groupids or [])]
        hostids = [str(x) for x in (hostids or [])]
        opt = {'output': ['itemid', 'hostid', 'lastclock'], 'filter': {'key_': PORTS_KEY},
               'monitored': True, 'sortfield': 'itemid', 'limit': limit + 1}
        if groupids:
            opt['groupids'] = groupids
        if hostids:
            opt['hostids'] = hostids
        port_items = self.api.call('item.get', opt)
        # one linklens.ports item per host: one extra item means the host limit was exceeded
        truncated = len(port_items) > limit
        port_items = port_items[:limit]
        hids = sorted({i['hostid'] for i in port_items}, key=int)
        model = {'generated': int(dt.datetime.now().timestamp()), 'hosts': []}
        if not hids:
            return dict(model, nodes=[], links=[]) if graph else model

        out_hosts = self._host_entries(port_items, hids, metrics)
        if graph:
            self._attach_fdb(out_hosts)
        for h in out_hosts.values():
            h['vlans'] = host_vlans(h['ports'])
        if neighbors or graph:
            self._resolve_neighbors(out_hosts)
        model['hosts'] = list(out_hosts.values())
        if graph:
            model.update(self._map(out_hosts, hids))
        model.update({'truncated': truncated, 'limit': limit})
        return model

    def _host_entries(self, port_items, hids, metrics):
        """{hostid: entry} of the hosts of the port table items, by host name: the ports with their details and, with
        metrics, their traffic, errors and link-down problem."""
        tables = self._port_tables(hids)
        hosts = {h['hostid']: h for h in self.api.call('host.get', {
            'output': ['hostid', 'host', 'name', 'maintenance_status'], 'hostids': hids,
            'selectInterfaces': ['ip', 'dns', 'useip', 'main', 'type']})}
        mindex = self._metric_index(hids) if metrics else {}
        tindex = self._link_down_triggers(hids) if metrics else {}
        details = port_details(self.api, sorted(tables, key=int))

        out_hosts = {}
        for it in sorted(port_items, key=lambda i: nat_key_nocase(hosts.get(i['hostid'], {}).get('name', ''))):
            h = hosts.get(it['hostid'])
            if h:
                out_hosts[h['hostid']] = self._host_entry(h, tables.get(h['hostid']), mindex.get(h['hostid'], {}),
                                                          tindex.get(h['hostid'], {}), details.get(h['hostid']))
        return out_hosts

    def _map(self, out_hosts, hids):
        """The map of the hosts: {'nodes', 'links', 'l3'}: the LLDP / CDP links, the devices of the MAC address
        tables, the L3 view."""
        nodes, links = self._build_graph(out_hosts)
        self._mac_devices(out_hosts, nodes, links, self._arp_table(hids))
        return {'nodes': list(nodes.values()), 'links': list(links.values()),
                'l3': l3_graph(out_hosts, nodes, links.values(), self._ip_addresses(hids),
                               routing_neighbors(self.api, hids))}

    def _metric_index(self, hids):
        """Traffic, utilization and error items of the hosts with their last values (metric_last_values()), by host
        and port: {hostid: {ifindex: {metric: item}}}."""
        index = {}
        items = self.api.call('item.get', {
            'output': ['itemid', 'hostid', 'key_', 'value_type', 'delay'], 'hostids': hids,
            'search': {'key_': ['linklens.if.%s[' % m for m in LOAD_METRICS]}, 'startSearch': True,
            'searchByAny': True, 'monitored': True})
        for it in metric_last_values(self.api, items):
            m = METRIC_RE.match(it['key_'])
            if m:
                index.setdefault(it['hostid'], {}).setdefault(int(m.group(2)), {})[m.group(1)] = it
        return index

    def _link_down_triggers(self, hids):
        """Link-down triggers of the hosts (map link indicators and port highlight): {hostid: {ifindex: trigger}}."""
        index = {}
        for t in self.api.call('trigger.get', {
                'output': ['triggerid', 'value', 'priority'], 'hostids': hids, 'monitored': True,
                'tags': [{'tag': 'linklens', 'value': 'linkdown', 'operator': 1}],
                'selectTags': ['tag', 'value'], 'selectHosts': ['hostid']}):
            idx = next((tg['value'] for tg in t.get('tags', []) if tg['tag'] == 'ifindex'), None)
            if idx is not None and t.get('hosts'):
                index.setdefault(t['hosts'][0]['hostid'], {})[_php_int(idx)] = t
        return index

    @classmethod
    def _host_entry(cls, h, table, metrics, triggers, details=None):
        """Entry of a host with the ports of its port table (None when it has none), their metrics
        ({ifindex: {metric: item}}), link-down triggers ({ifindex: trigger}) and details (port_details(), template
        7.0-11; the VLAN names of Cisco IOS when the port table has none)."""
        main_if = next((i for i in h.get('interfaces', []) if str(i.get('main')) == '1' and str(i.get('type')) == '2'),
                       (h.get('interfaces') or [{}])[0])
        entry = {'hostid': h['hostid'], 'host': h['host'], 'name': h['name'],
                 'ip': main_if.get('ip') if str(main_if.get('useip', '1')) == '1' else main_if.get('dns'),
                 'maintenance': str(h.get('maintenance_status')) == '1',
                 'lastclock': (table or {}).get('lastclock', 0), 'local': {}, 'lldp_unmapped': 0,
                 'device': None, 'poe': None, 'ports': [], 'error': None}
        if table is None:
            entry['error'] = 'no data'
            return entry
        entry['local'] = table.get('local') or {}
        entry['lldp_unmapped'] = table.get('lldp_unmapped', 0)
        entry['device'] = (details or {}).get('device')
        entry['poe'] = (details or {}).get('poe')
        if details and details['vlans'] and isinstance(entry['local'], dict) and not entry['local'].get('vlans'):
            entry['local'] = dict(entry['local'], vlans=details['vlans'])
        dports = (details or {}).get('ports', {})
        mtu = (details or {}).get('mtu')

        def with_details(p):
            p = apply_details(p, dports[int(p['ifindex'])]) if int(p['ifindex']) in dports else p
            # the MTU of the device for its Ethernet ports and link aggregations without one of their own
            if mtu is not None and p.get('mtu') is None and p.get('type') in MTU_TYPES:
                p = dict(p, mtu=mtu)
            return p

        entry['ports'] = [cls._entry_port(with_details(p), metrics.get(int(p['ifindex']), {}),
                                          triggers.get(int(p['ifindex']))) for p in table['ports']]
        return entry

    @staticmethod
    def _entry_port(p, items, trig):
        """Port of the port table with its metrics (traffic, utilization, errors); state and speed (bps) from the port
        table."""
        def mv(k):
            return fnum(items[k]['lastvalue']) if k in items and int(items[k].get('lastclock') or 0) > 0 else None

        port = dict(p)
        port.update({
            'speed': (_int_or_none(p.get('speed')) or 0) * 1000000,
            'in_bps': mv('in.bps'), 'out_bps': mv('out.bps'),
            'util_in': mv('util.in'), 'util_out': mv('util.out'),
            'in_err': mv('in.errors'), 'out_err': mv('out.errors'),
            'itemids': {k: v['itemid'] for k, v in items.items()},
            'problem': bool(trig and str(trig['value']) == '1'),
        })
        return port

    # ---- MAC address table / ARP table: devices without LLDP / CDP ----
    def _attach_fdb(self, out_hosts):
        """The MAC addresses learned on each port (linklens.fdb): port['fdb'] = {'n': count, 'macs': [address, ...]}
        (the addresses the template lists: ports with at most 64 of them), None without. Mirrors
        MacTables::attach()."""
        tables = fdb_tables(self.api, [h for h, e in out_hosts.items() if e['ports']])
        for hid, h in out_hosts.items():
            ports = tables.get(hid, {})
            for p in h['ports']:
                p['fdb'] = fdb_entry(ports.get(str(p['ifindex'])))

    def _arp_table(self, hids):
        """IPv4 address per MAC address from the ARP tables of the hosts (linklens.arp[N]): {address: ip}."""
        out = {}
        for it in sorted(self.api.call('item.get', {
                'output': ['hostid', 'key_', 'lastvalue'], 'hostids': hids, 'search': {'key_': ARP_KEY_PREFIX},
                'startSearch': True, 'monitored': True}), key=lambda i: (int(i['hostid']), i['key_'])):
            js = _load_json(it.get('lastvalue')) if ARP_KEY_RE.match(it['key_']) else None
            table = js.get('m') if js is not None else None
            for mac, ip in (table.items() if isinstance(table, dict) else ()):
                # an IPv4 address in its usual form: no other text (an empty one) is an address to find a host by
                if isinstance(mac, str) and ip_num(ip) is not None:
                    out.setdefault(mac.lower(), ip)
        return out

    def _ip_addresses(self, hids):
        """IPv4 addresses of the hosts' interfaces (linklens.ipaddr): {hostid: [[ifIndex, address, prefix length]]}.
        As L3Topology::ipAddresses()."""
        out = {}
        for it in self.api.call('item.get', {'output': ['hostid', 'lastvalue', 'lastclock'], 'hostids': hids,
                                             'filter': {'key_': IPADDR_KEY}, 'monitored': True}):
            js = _load_json(it.get('lastvalue'))
            if js is None or not isinstance(js.get('a'), list) or int(it.get('lastclock') or 0) <= 0:
                continue
            for row in js['a']:
                if isinstance(row, list) and len(row) == 3 and _is_int(row[0]) and isinstance(row[1], str) \
                        and _is_int(row[2]) and ip_num(row[1]) is not None and 0 <= row[2] <= 32:
                    out.setdefault(it['hostid'], []).append(row)
        return out

    def _mac_devices(self, out_hosts, nodes, links, arp):
        """Devices without LLDP / CDP from the MAC address tables (nodes / links marked "inferred"), as
        MacTables::devices(): see mac_candidates()."""
        places = mac_candidates(out_hosts)
        ips = sorted({arp[m] for _, _, macs, _ in places for m in macs if m in arp})
        by_ip = self._hosts_by_ip(ips)
        names = {}
        hostids = sorted(set(by_ip.values()) - set(out_hosts), key=int)
        if hostids:
            for f in self.api.call('host.get', {'output': ['hostid', 'host', 'name'], 'hostids': hostids}):
                names[f['hostid']] = f
        for h in out_hosts.values():
            names[h['hostid']] = h
        add_mac_devices(places, nodes, links, mac_owners(places, arp, by_ip, names))

    # ---- neighbor -> Zabbix host ----
    def _port_tables(self, hids):
        """Port table per host: the parts (linklens.ports.part[N]) put together, or linklens.ports for hosts with an
        older template. Part 0 carries the host data and the number of parts; parts beyond it are leftovers of a
        switch that got smaller. Hosts without a complete table are missing.
        Mirrors LinkLensRepository::portTables()."""
        def load(text):
            js = _load_json(text)
            return clean_table(js) if js is not None and isinstance(js.get('ports'), list) else None
        parts = {}
        for it in self.api.call('item.get', {'output': ['hostid', 'key_', 'lastvalue', 'lastclock'], 'hostids': hids,
                                             'search': {'key_': PART_KEY_PREFIX}, 'startSearch': True,
                                             'monitored': True}):
            m, js = PART_KEY_RE.match(it['key_']), load(it.get('lastvalue'))
            if m and js is not None:
                parts.setdefault(it['hostid'], {})[int(m.group(1))] = dict(js, lastclock=int(it.get('lastclock') or 0))
        tables = {}
        for hid, hp in parts.items():
            count = _php_int((hp.get(0) or {}).get('parts')) or 0
            if count < 1 or any(k not in hp or (_php_int(hp[k].get('parts')) or 0) != count for k in range(count)):
                continue  # a part not collected yet, or from a different split: incomplete
            tables[hid] = {'local': hp[0].get('local') or {}, 'lldp_unmapped': hp[0].get('lldp_unmapped', 0),
                           'ports': [p for k in range(count) for p in hp[k]['ports']],
                           'lastclock': max(hp[k]['lastclock'] for k in range(count))}
        older = [h for h in hids if h not in parts]  # templates before 7.0-4: the whole table in linklens.ports
        if older:
            for it in self.api.call('item.get', {'output': ['hostid', 'lastvalue', 'lastclock'], 'hostids': older,
                                                 'filter': {'key_': PORTS_KEY}, 'monitored': True}):
                js = load(it.get('lastvalue'))
                if js is not None:
                    tables[it['hostid']] = dict(js, lastclock=int(it.get('lastclock') or 0))
        return tables

    def _resolve_neighbors(self, out_hosts):
        """Neighbor -> Zabbix host: chassis ID of the hosts loaded, then host name / visible name, then management IP
        (LinkLensRepository::resolveNeighbors()). Sets hostid / host_name / host_tech / node of each neighbor; "self"
        of a neighbor that is the host of the port itself (it stays a device not in Zabbix on the map)."""
        chassis = {}
        for h in out_hosts.values():
            if (h.get('local') or {}).get('chassis_id'):
                chassis.setdefault(h['local']['chassis_id'].lower(), []).append(h['hostid'])
        names = {short_name(s) for _, _, n in _neighbors(out_hosts) for s in _announced_names(n.get('sysname'))}
        ips = {n['mgmt_ip'] for _, _, n in _neighbors(out_hosts) if n.get('mgmt_ip')}
        by_name, extra_hosts = self._hosts_by_name(names)
        by_ip = self._hosts_by_ip(ips)
        # hosts found by IP address only
        missing = [hid for hid in set(by_ip.values()) if hid not in extra_hosts and hid not in out_hosts]
        if missing:
            for f in self.api.call('host.get', {'output': ['hostid', 'host', 'name'], 'hostids': missing}):
                extra_hosts[f['hostid']] = f
        for h, _, n in _neighbors(out_hosts):
            hid = _match_neighbor(n, chassis, by_name, by_ip)
            if hid and hid == h['hostid']:
                n['self'] = True  # the switch hears its own frames (a loop): not a device missing in Zabbix
            if hid and hid != h['hostid']:
                src = out_hosts.get(hid) or extra_hosts.get(hid) or {}
                n['hostid'] = hid
                n['host_name'] = src.get('name', '')
                n['host_tech'] = src.get('host', '')
                n['node'] = 'h:' + hid
            else:
                n['node'] = ext_node_id(n)

    def _hosts_by_name(self, names):
        """Hosts whose host name / visible name has one of the short names (short_name()):
        (index_host_names(), {hostid: host}). Searched by the start of the names, NAME_BATCH names at a time and without
        a limit (a short name can start the names of many hosts); only the hosts whose short name is one of names are
        kept. An empty name (sysName of blanks or dots only, such as ".")
        is left out: Zabbix ignores an empty search, so a host.get with only that one would return every host. As
        LinkLensRepository::hostsByName()."""
        hosts = {}
        names = sorted(n for n in set(names) if n)
        for k in range(0, len(names), NAME_BATCH):
            chunk = names[k:k + NAME_BATCH]
            wanted = set(chunk)
            for f in self.api.call('host.get', {
                    'output': ['hostid', 'host', 'name'], 'search': {'host': chunk, 'name': chunk},
                    'startSearch': True, 'searchByAny': True, 'sortfield': 'hostid'}):
                if short_name(f['host']) in wanted or short_name(f['name']) in wanted:
                    hosts[f['hostid']] = f
        return index_host_names(hosts.values()), hosts

    def _hosts_by_ip(self, ips):
        """Hosts with an interface with one of the IP addresses: {ip: hostid} (the first interface). An address that
        names no device (ip_key()) finds none: a neighbor that announces 127.0.0.1 is not the Zabbix server. As
        LinkLensRepository::hostsByIp()."""
        keys = {ip: ip_key(ip) for ip in ips if ip_key(ip)}
        hosts = {}
        if keys:
            for i in self.api.call('hostinterface.get', {
                    'output': ['hostid', 'ip'], 'filter': {'ip': sorted(set(keys) | set(keys.values()))}}):
                hosts.setdefault(ip_key(i['ip']), i['hostid'])
        return {ip: hosts[key] for ip, key in keys.items() if key in hosts}

    @staticmethod
    def _find_remote_port(out_hosts, local_host, local_port, n, indexes):
        """The port of the neighbor's host (one of out_hosts) at the other end of the link that local_port of
        local_host has with the neighbor n, None when it is not found. indexes: the port indexes of the hosts looked
        at so far (_port_index()), kept by the caller for the next neighbor."""
        rh = out_hosts.get(n.get('hostid'))
        if not rh:
            return None
        index = indexes.get(rh['hostid'])
        if index is None:
            index = indexes[rh['hostid']] = _port_index(rh)
        # the port the neighbor names
        rp = _first_port(index, index['named'], (norm(n.get('port_id')), norm(n.get('port_desc'))))
        if rp is None:  # reverse: the remote port that sees us on local_port
            rp = _first_port(index, index['seen'].get(local_host['hostid'], {}), (
                norm(local_port.get('name')), norm(local_port.get('descr')), norm(local_port.get('mac')),
                '#%s' % local_port.get('ifindex')))
        if rp is not None:
            return rp
        # last resort: a locally assigned port ID that is the remote ifIndex (Junos sends "515" by default)
        return _first_port(index, index['ifindex'], (str(n['port_id']),)) if _is_ifindex_id(n) else None

    def _build_graph(self, out_hosts):
        """Nodes (hosts and their neighbors) and links (one per pair of ports, either way round) of the map."""
        nodes = {'h:' + h['hostid']: {'id': 'h:' + h['hostid'], 'kind': 'host', 'hostid': h['hostid'],
                                      'host': h['host'], 'label': h['name'], 'ip': h.get('ip'), 'in_scope': True}
                 for h in out_hosts.values()}
        links, seen_caps, indexes = {}, {}, {}
        for h, p, n in _neighbors(out_hosts):
            if n['node'] not in nodes:
                nodes[n['node']] = _neighbor_node(n)
            seen_caps.setdefault(n['node'], set()).update(n.get('caps') or [])
            rp = self._find_remote_port(out_hosts, h, p, n, indexes)
            key = _link_key(h, p, n, rp)
            if key not in links:
                links[key] = _link(key, h, p, n, rp)
        # a Zabbix host: the capabilities its neighbors see it advertise (a router gets the router icon on the map)
        for nid, node in nodes.items():
            if node['kind'] == 'host' and seen_caps.get(nid):
                node['caps'] = sorted(seen_caps[nid])
        return nodes, links


def _port_index(host):
    """What finds a port of host from what a neighbor says, read once per host instead of a search through its ports
    for every neighbor: 'ports' (the ports in order), and the place in them of the port by key: 'named' (its name,
    else its description, else its MAC address, normalized), 'seen' (hostid of a neighbor it sees: the port ID, else
    the port description of that neighbor, normalized, else "#" and a port ID that is an ifIndex), 'ifindex'. A key of
    several ports names none of them (_unique_places()). As LinkLensRepository::portIndex()."""
    ports = host['ports']
    named = ({}, {}, {})  # by name, description, MAC address: {key: places}
    seen, ifindex = {}, {}
    for at, rp in enumerate(ports):
        for places, field in zip(named, ('name', 'descr', 'mac')):
            places.setdefault(norm(rp.get(field)), []).append(at)
        for rn in rp.get('nbrs', []):
            by_id, by_desc, by_ifindex = seen.setdefault(rn.get('hostid'), ({}, {}, {}))
            by_id.setdefault(norm(rn.get('port_id')), []).append(at)
            by_desc.setdefault(norm(rn.get('port_desc')), []).append(at)
            if _is_ifindex_id(rn):
                by_ifindex.setdefault('#%s' % rn['port_id'], []).append(at)
        ifindex.setdefault(str(rp.get('ifindex')), at)
    return {'ports': ports, 'named': _unique_places(ports, named), 'ifindex': ifindex,
            'seen': {hid: _unique_places(ports, found) for hid, found in seen.items()}}


def _is_ifindex_id(n):
    """The port ID of a neighbor is locally assigned and a number: the ifIndex of its port (Junos: "515")."""
    return n.get('port_subtype') == 7 and re.fullmatch(r'[0-9]+', str(n.get('port_id') or '')) is not None


def _unique_places(ports, found):
    """The place in ports by key, of the places by kind of key (found: [{key: [place, ...]}, ...]), an earlier kind
    before a later one. A key of several ports (the MAC address of a whole switch, one description on the ports of a
    link aggregation) is the port shown when only one of them is, else no port: None. As
    LinkLensRepository::uniquePlaces()."""
    out = {}
    for by_key in found:
        for key, places in by_key.items():
            places = sorted(set(places))
            shown = places if len(places) == 1 else [at for at in places if ports[at].get('show', 1)]
            out.setdefault(key, shown[0] if len(shown) == 1 else None)
    return out


def _first_port(index, places, keys):
    """The port that the first of keys found in places (key: place in index['ports'], None: several ports) names,
    None: none. The keys in their order: a port ID or name before a description, which several ports can have (both
    members of a stack, a link aggregation and its ports)."""
    for key in keys:
        if key and places.get(key) is not None:
            return index['ports'][places[key]]
    return None


def _neighbors(hosts):
    """Every LLDP neighbor of the hosts ({hostid: entry}): (host, port, neighbor), in host and port order."""
    for h in hosts.values():
        for p in h['ports']:
            for n in p.get('nbrs', []):
                yield h, p, n


def _match_neighbor(n, chassis, by_name, by_ip):
    """Hostid of the Zabbix host of a neighbor, None: none. By chassis ID (chassis: {chassis ID: [hostid, ...]}),
    then host name / visible name, then management IP. A chassis ID that several hosts have (a device in Zabbix twice,
    cloned virtual switches) tells them apart only by the name or the address, else it is the host added last. As
    LinkLensRepository::hostOfNeighbor()."""
    hids = chassis.get((n.get('chassis_id') or '').lower(), [])
    if len(hids) == 1:
        return hids[0]
    found = [hid for hid in (host_by_name(n.get('sysname'), by_name), by_ip.get(n.get('mgmt_ip'))) if hid]
    return next(iter([hid for hid in found if hid in hids] if hids else found), max(hids, key=int, default=None))


def ext_node_id(n):
    """Node id of a neighbor not resolved to a Zabbix host: "x:" + hash of its chassis ID (else of its name)."""
    ident = (n.get('chassis_id') or n.get('sysname') or '').lower()
    return 'x:' + md5_hex(ident.encode())[:12]


def md5_hex(data):
    """MD5 of data as an identifier (not for security): allowed on FIPS systems, where plain md5() is refused."""
    try:
        return hashlib.md5(data, usedforsecurity=False).hexdigest()
    except TypeError:  # Python 3.8: no usedforsecurity
        return hashlib.md5(data).hexdigest()


def _neighbor_node(n):
    """Node of a neighbor: a Zabbix host not in the map's hosts, or a device not in Zabbix ("ext")."""
    if n.get('hostid'):
        return {'id': n['node'], 'kind': 'host', 'hostid': n['hostid'], 'host': n.get('host_tech'),
                'label': n.get('host_name') or n.get('sysname'), 'ip': n.get('mgmt_ip'), 'in_scope': False}
    return {'id': n['node'], 'kind': 'ext', 'label': n.get('sysname') or n.get('chassis_id'), 'ip': n.get('mgmt_ip'),
            'desc': n.get('sys_desc'), 'caps': n.get('caps', []), 'chassis_id': n.get('chassis_id'),
            'vendor': Oui.label(n.get('chassis_id') or ''), 'proto': n.get('proto') or 'lldp'}


def _link_key(h, p, n, rp):
    """Id of a link: its two ends ("<node>/i<ifindex>", or "/n<port>" when the remote port is unknown), sorted."""
    a = ('h:' + h['hostid'], 'i%s' % p['ifindex'])
    b = (n['node'], 'i%s' % rp['ifindex'] if rp else 'n' + norm(n.get('port_id') or n.get('port_desc')))
    return '|'.join('%s/%s' % x for x in sorted([a, b]))


def _link(key, h, p, n, rp):
    utils = [u for u in (p.get('util_in'), p.get('util_out')) if u is not None]
    return {
        'id': key, 'a': 'h:' + h['hostid'], 'a_hostid': h['hostid'], 'a_ifindex': p['ifindex'],
        'a_port': p['name'], 'b': n['node'], 'b_hostid': n.get('hostid'),
        'b_ifindex': rp['ifindex'] if rp else None,
        'b_port': rp['name'] if rp else (n.get('port_id') or n.get('port_desc') or ''),
        'in_bps': p.get('in_bps'), 'out_bps': p.get('out_bps'),
        'util': max(utils) if utils else None, 'speed': p.get('speed'),
        'oper': p.get('oper'), 'problem': p.get('problem'),
        'proto': n.get('proto') or 'lldp',  # neighbor protocol: lldp / cdp
        # VLANs of the ends: PVID and tagged VLANs ("10,20-30"), None when not known
        'a_pvid': p.get('pvid'), 'a_tagged': p.get('tagged_vlans'),
        'b_pvid': rp.get('pvid') if rp else None, 'b_tagged': rp.get('tagged_vlans') if rp else None,
        **_link_details(p, rp),
    }


def _link_details(p, rp):
    """Link aggregation and spanning tree state of the ends of a link (template 7.0-11), only what is known: "lag"
    ("Po1", or "Po1 / ae0" when the ends name it differently) and "stp" ('blocking' when an end does not forward);
    "mismatch" (mismatch(), template 7.0-19) when the ends differ; "mtu" (template 7.0-19): [a, b], the MTU of both
    ends when both are known, for reference only (devices report the largest frame or packet they take, by vendor
    1500 to 10000 by default: a difference is no fault). As LinkLensRepository::linkDetails()."""
    out = {}
    lags = []
    for x in (p.get('lag'), (rp or {}).get('lag')):
        if isinstance(x, str) and x not in lags:
            lags.append(x)
    if lags:
        out['lag'] = ' / '.join(lags)
    for stp in (p.get('stp'), (rp or {}).get('stp')):
        if stp is not None and stp != 'forwarding':
            out['stp'] = stp
            break
    differ = mismatch(p, rp) if rp else {}
    if differ:
        out['mismatch'] = differ
    mtus = [p.get('mtu'), (rp or {}).get('mtu')]
    if rp and all(_is_int(m) and m >= MTU_MIN for m in mtus):
        out['mtu'] = mtus
    return out


def mismatch(a, b):
    """What differs at the two ends of a link that is up at both: {'speed': [a, b] (bps), 'duplex': [a, b]}, only
    those that differ. As LinkLensRepository::mismatch()."""
    if a.get('oper') != 1 or b.get('oper') != 1:
        return {}
    out = {}
    sa, sb = a.get('speed'), b.get('speed')
    if _is_num(sa) and _is_num(sb) and sa > 0 and sb > 0 and float(sa) != float(sb):
        out['speed'] = [sa, sb]
    da, db = a.get('duplex'), b.get('duplex')
    if isinstance(da, str) and isinstance(db, str) and da != db:
        out['duplex'] = [da, db]
    return out


# ---- port details (template 7.0-11): as lib/PortDetails.php
def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _is_digits(s):
    """A text of the digits 0-9 only, as PHP's ctype_digit() (str.isdigit() also takes digits such as "²", which
    int() refuses)."""
    return re.fullmatch(r'[0-9]+', str(s)) is not None


PHP_TRIM = ' \t\n\r\0\x0b'     # what trim() of PHP takes away


def detail_fields(raw):
    """A port of one of the detail items as port fields (only those it has): lag, duplex ('half' / 'full'), stp,
    poe ({'status', 'class', 'watts'}), rx_dbm / tx_dbm, xcvr (the transceiver, template 7.0-12), hub (the link
    states of the ports of a built-in switching hub: Yamaha RTX, template 7.0-13), mtu (template 7.0-19) and pvid /
    tagged_vlans (Cisco). As PortDetails::fields()."""
    out = {}
    lag = _text(raw['lag'])[:LAG_MAX] if isinstance(raw.get('lag'), str) else ''
    if lag:
        out['lag'] = lag
    if _is_int(raw.get('dx')) and raw['dx'] in DUPLEX:
        out['duplex'] = DUPLEX[raw['dx']]
    if _is_int(raw.get('stp')) and raw['stp'] in STP:
        out['stp'] = STP[raw['stp']]
    poe = _port_poe(raw.get('poe'))
    if poe:
        out['poe'] = poe
    for src, dst in (('rx', 'rx_dbm'), ('tx', 'tx_dbm')):
        v = raw.get(src)
        if _is_num(v) and -60 <= v <= 30:
            out[dst] = round(v, 1)
    if isinstance(raw.get('x'), str):
        x = re.sub(r'[\x00-\x1f\x7f]+', ' ', raw['x'])[:XCVR_MAX].strip(PHP_TRIM)
        if x:
            out['xcvr'] = x
    hub = raw.get('hub')
    if isinstance(hub, list) and 2 <= len(hub) <= HUB_MAX:
        out['hub'] = [HUB[h] if _is_int(h) and h in HUB else 'unknown' for h in hub]
    if _is_int(raw.get('mtu')) and (raw['mtu'] == 0 or MTU_MIN <= raw['mtu'] <= MTU_MAX):
        out['mtu'] = raw['mtu']  # 0: the device reports junk there
    if _is_int(raw.get('pvid')) and 1 <= raw['pvid'] <= VLAN_MAX:
        out['pvid'] = raw['pvid']
    if isinstance(raw.get('tag'), str) and len(raw['tag']) <= TAG_MAX and re.fullmatch(r'[0-9,\- ]*', raw['tag']):
        out['tagged_vlans'] = raw['tag']
    return out


def _port_poe(poe):
    """The PoE state of a port ("poe" of a port of linklens.portx: [status, class, watts]), None without a status.
    As PortDetails::portPoe()."""
    if not isinstance(poe, list) or not poe or not _is_int(poe[0]) or poe[0] not in POE:
        return None
    cls = poe[1] if len(poe) > 1 else None
    watts = poe[2] if len(poe) > 2 else None
    return {'status': POE[poe[0]], 'class': cls if _is_int(cls) and 0 <= cls <= 8 else None,
            'watts': round(watts, 1) if _is_num(watts) and 0 < watts < 1000 else None}


def _detail_text(raw, key, limit):
    """The text raw[key] without control characters and blanks around it, at most limit characters; '' without
    one. As PortDetails::text()."""
    return _text(raw[key]).strip(PHP_TRIM)[:limit] if isinstance(raw.get(key), str) else ''


def device_fields(raw):
    """The device of linklens.device (template/src/device.js), None when it says nothing: model, name, members,
    serial, version, descr. As PortDetails::device()."""
    out = {'model': _detail_text(raw, 'model', MODEL_MAX), 'name': _detail_text(raw, 'name', PRODUCT_MAX),
           'members': min(raw['members'], MEMBERS_MAX) if _is_int(raw.get('members')) and raw['members'] > 1 else 1,
           'serial': _detail_text(raw, 'serial', DESCR_MAX), 'version': _detail_text(raw, 'version', MODEL_MAX),
           'descr': _detail_text(raw, 'descr', DESCR_MAX)}
    return None if out['model'] == '' and out['descr'] == '' else out


def port_details(api, hids):
    """The details of the hosts' ports: {hostid: {'ports': {ifIndex: fields}, 'vlans': {VLAN ID: name}}}, and
    'device' (device_fields()) when the host has it. As PortDetails::tables()."""
    if not hids:
        return {}
    items = api.call('item.get', {'output': ['hostid', 'key_', 'lastvalue', 'lastclock'], 'hostids': hids,
                                  'filter': {'key_': list(DETAIL_KEYS) + [DEVICE_KEY, SERIAL_KEY]}, 'monitored': True})
    out = _devices(items)
    for it in sorted((i for i in items if i['key_'] in DETAIL_KEYS), key=lambda i: DETAIL_KEYS.index(i['key_'])):
        js = _load_json(it.get('lastvalue'))
        if js is not None and isinstance(js.get('ports'), dict) and int(it.get('lastclock') or 0) > 0:
            _add_details(out.setdefault(it['hostid'], {'ports': {}, 'vlans': {}}), it['key_'], js)
    return out


def _devices(items):
    """The devices of the hosts from the items DEVICE_KEY and SERIAL_KEY: {hostid: {'ports': {}, 'vlans': {},
    'device': device_fields()}}. The serial number of its own item, else the one of linklens.device (a template
    before 7.0-13). As PortDetails::devices()."""
    out, serials = {}, {}
    for it in items:
        if it['key_'] not in (DEVICE_KEY, SERIAL_KEY) or int(it.get('lastclock') or 0) <= 0:
            continue
        js = _load_json(it.get('lastvalue'))
        if js is None:
            continue
        if it['key_'] == SERIAL_KEY:
            serial = _detail_text(js, 'serial', DESCR_MAX)
            if serial:
                serials[it['hostid']] = serial
            continue
        device = device_fields(js)
        if device:
            out.setdefault(it['hostid'], {'ports': {}, 'vlans': {}})['device'] = device
    for hostid, serial in serials.items():
        if out.get(hostid, {}).get('device'):
            out[hostid]['device']['serial'] = serial
    return out


def _add_details(host, key, js):
    """The details of one item (key, its value js) into those of its host ('ports', 'vlans', ...): the fields of the
    item win over those the host has, field by field; the MTU of the device and its PoE power sources from
    linklens.portx. As PortDetails::withItem()."""
    if key == 'linklens.portx':
        if _is_int(js.get('mtu')) and MTU_MIN <= js['mtu'] <= MTU_MAX:
            host['mtu'] = js['mtu']
        poe = poe_fields(js)
        if poe:
            host['poe'] = poe
    for ifindex, raw in js['ports'].items():
        if isinstance(raw, dict) and _is_digits(ifindex):
            idx = _php_int(ifindex)
            host['ports'][idx] = dict(host['ports'].get(idx, {}), **detail_fields(raw))
    for vid, name in (js.get('vlans') if isinstance(js.get('vlans'), dict) else {}).items():
        name = _text(name)[:VLAN_NAME_MAX] if _is_digits(vid) and isinstance(name, str) else ''
        if name:
            host['vlans'][str(vid)] = name


def poe_fields(js):
    """The PoE power sources of linklens.portx (template 7.0-19), None without one: {'sources': [{'group', 'power',
    'used', 'status', 'pct'}, ...], 'power', 'used', 'pct'}. As PortDetails::poe()."""
    sources = []
    for row in (js.get('pse') if isinstance(js.get('pse'), list) else [])[:PSE_MAX]:
        if not isinstance(row, list) or len(row) < 3 or not all(_is_int(v) for v in row[:3]) \
                or not 0 < row[1] <= PSE_WATTS_MAX or not 0 <= row[2] <= PSE_WATTS_MAX:
            continue
        status = row[3] if len(row) > 3 and _is_int(row[3]) and row[3] in PSE else 0
        sources.append({'group': row[0], 'power': row[1], 'used': row[2], 'status': PSE[status],
                        'pct': _php_round1(row[2] * 100 / row[1])})
    if not sources:
        return None
    return {'sources': sources, 'power': sum(x['power'] for x in sources), 'used': sum(x['used'] for x in sources),
            'pct': max(x['pct'] for x in sources)}


def _php_round1(v):
    """round(v, 1) of PHP (half away from zero), not the banker's rounding of Python."""
    return math.floor(abs(v) * 10 + 0.5) / 10 * (1 if v >= 0 else -1)


def apply_details(port, fields):
    """A port of the port table with its details; the VLANs only where the port table has none.
    As PortDetails::apply()."""
    fields = {k: v for k, v in fields.items()
              if not (k in ('pvid', 'tagged_vlans') and port.get(k) is not None)}
    return dict(port, **fields)


def fdb_items(api, hids, output, now=False):
    """The MAC address table item of each host: the table read per VLAN where the host has it with a value (Cisco
    IOS: linklens.fdb holds only VLAN 1 there), else linklens.fdb. now: the current table, so not the one read per
    VLAN while it is not supported (the external check fails: its last value would stay forever); the history of its
    values is still good. {hostid: item} with the fields of output (and hostid, key_, lastclock, state). As
    MacTables::fdbItems()."""
    if not hids:
        return {}
    plain, per_vlan = {}, {}
    for it in api.call('item.get', {'output': sorted(set(output) | {'hostid', 'key_', 'lastclock', 'state'}),
                                    'hostids': hids,
                                    'search': {'key_': [FDB_KEY, FDB_VLAN_KEY_PREFIX]}, 'searchByAny': True,
                                    'startSearch': True, 'monitored': True}):
        if it['key_'] == FDB_KEY:
            plain[it['hostid']] = it
        elif it['key_'].startswith(FDB_VLAN_KEY_PREFIX) and int(it.get('lastclock') or 0) > 0 \
                and (not now or str(it.get('state', '0')) == '0'):
            per_vlan[it['hostid']] = it
    return dict(plain, **per_vlan)


def fdb_tables(api, hids):
    """The MAC address tables of the hosts (fdb_items()): {hostid: {ifIndex: entry}}. As MacTables::fdbTables()."""
    tables = {}
    for hid, it in fdb_items(api, hids, ['lastvalue'], now=True).items():
        js = _load_json(it.get('lastvalue'))
        if js is not None and isinstance(js.get('ports'), dict) and int(it.get('lastclock') or 0) > 0:
            tables[hid] = js['ports']
    return tables


# ---- routing neighbors (template 7.0-11)
def routing_neighbors(api, hids):
    """Routing neighbors of the hosts (linklens.l3): {hostid: {'rid', 'as', 'ospf': [[address, router ID, state]],
    'bgp': [[address, AS, state, identifier]]}}. As L3Topology::routingNeighbors()."""
    out = {}
    if not hids:
        return out
    for it in api.call('item.get', {'output': ['hostid', 'lastvalue', 'lastclock'], 'hostids': hids,
                                    'filter': {'key_': L3_KEY}, 'monitored': True}):
        js = _load_json(it.get('lastvalue'))
        if js is None or int(it.get('lastclock') or 0) <= 0:
            continue
        ospf = [[r[0], r[1] if isinstance(r[1], str) else '', r[2]]
                for r in (js.get('ospf') if isinstance(js.get('ospf'), list) else [])
                if isinstance(r, list) and len(r) == 3 and ip_num(r[0]) is not None and _is_int(r[2])]
        bgp = [[r[0], r[1] if _is_int(r[1]) else None, r[2], r[3] if isinstance(r[3], str) else '']
               for r in (js.get('bgp') if isinstance(js.get('bgp'), list) else [])
               if isinstance(r, list) and len(r) == 4 and ip_num(r[0]) is not None and _is_int(r[2])]
        if ospf or bgp:
            out[it['hostid']] = {'rid': js['rid'] if isinstance(js.get('rid'), str) else None,
                                 'as': js['as'] if _is_int(js.get('as')) else None, 'ospf': ospf, 'bgp': bgp}
    return out


def routing_links(routing, addrs, nodes, out_nodes, out_links):
    """Adds the routing neighbors to the L3 view: links "rt|<protocol>|<a>|<b>" between two devices of the map, the
    neighbors not on the map in "peers" of the device. As L3Topology::routingLinks()."""
    owner = _address_owners(addrs, nodes)
    adj = {}
    for hid in sorted(routing, key=int):
        r, a = routing[hid], 'h:' + hid
        if a not in nodes:
            continue
        peers = []
        for row in _routing_rows(r):
            b = owner.get(row['ip'])
            if b is None or b == a or b not in nodes:
                peers.append(row)
                continue
            _add_adjacency(adj, a, b, row, nodes)
        node = out_nodes.setdefault(a, dict(nodes[a], routes=True))
        for k in ('rid', 'as'):
            if r[k] is not None:
                node.setdefault(k, r[k])
        if peers:
            node['peers'] = peers[:PEERS_MAX]
            node['peers_more'] = max(0, len(peers) - PEERS_MAX)
    for link in adj.values():
        out_nodes.setdefault(link['a'], dict(nodes[link['a']], routes=True))
        out_nodes.setdefault(link['b'], dict(nodes[link['b']], routes=True))
        out_links.append(link)


def _address_owners(addrs, nodes):
    """Which device of the map has an address: {address: node id}, by the interface addresses of the hosts (addrs),
    then by the addresses of the nodes (not of those inferred from the MAC address tables). As
    L3Topology::addressOwners()."""
    owner = {}
    for hid in addrs:
        for _, ip, _ in addrs[hid]:
            owner.setdefault(ip, 'h:' + hid)
    for nid, n in nodes.items():
        if (n.get('ip') or '') != '' and not n.get('inferred'):
            owner.setdefault(n['ip'], nid)
    return owner


def _routing_rows(r):
    """The routing neighbors of a device (r of routing_neighbors()), OSPF first: [{'proto': 'ospf' | 'bgp', 'ip',
    'state' (its name), 'up' (full or two-way / established), 'rid' (OSPF) or 'as' (BGP)}]. As
    L3Topology::routingRows()."""
    rows = []
    for proto, states in (('ospf', OSPF_STATES), ('bgp', BGP_STATES)):
        for row in r[proto]:
            rows.append({'proto': proto, 'ip': row[0], 'state': states.get(row[2], 'unknown'),
                         'up': row[2] in (4, 8) if proto == 'ospf' else row[2] == 6,
                         'as' if proto == 'bgp' else 'rid': row[1]})
    return rows


def _add_adjacency(adj, a, b, row, nodes):
    """The neighbor row (_routing_rows()) that the device a sees at the device b, in the routing links (adj: {id:
    link}): one link per protocol and pair of devices, not up as soon as one side says so. As
    L3Topology::addAdjacency()."""
    pair = sorted([a, b])
    key = 'rt|%s|%s' % (row['proto'], '|'.join(pair))
    link = adj.get(key)
    if link is None:
        link = adj[key] = {
            'id': key, 'a': pair[0], 'b': pair[1], 'cidr': '', 'proto': row['proto'], 'state': row['state'],
            'up': row['up'], 'a_ip': '', 'b_ip': '', 'a_port': '', 'b_port': '', 'a_ifindex': None,
            'b_ifindex': None, 'a_hostid': nodes[pair[0]].get('hostid'), 'b_hostid': nodes[pair[1]].get('hostid')}
    elif not row['up'] and link['up']:
        link['up'], link['state'] = False, row['state']
    link['a_ip' if b == pair[0] else 'b_ip'] = row['ip']  # the address of the neighbor: one of the other end


def _network(ip, plen):
    """The network of an address (a number, ip_num()) with the prefix length plen."""
    return 0 if plen == 0 else ip & ((0xffffffff << (32 - plen)) & 0xffffffff)


# ---- where a device is connected (as lib/EndpointFinder.php)
def classify_query(q):
    """What a search text is: ('ip', address), ('ipprefix', '10.1.'), ('mac', 4 to 12 hex digits) or ('name', text).
    As EndpointFinder::classify()."""
    q = (q or '').strip()
    if ip_num(q) is not None and re.fullmatch(r'\d+\.\d+\.\d+\.\d+', q):
        return 'ip', q
    if re.fullmatch(r'\d{1,3}(\.\d{1,3}){0,2}\.', q) or re.fullmatch(r'\d{1,3}(\.\d{1,3}){1,2}', q):
        return 'ipprefix', q.rstrip('.') + '.'
    hx = re.sub(r'[\s:.\-]', '', q.lower())
    if re.fullmatch(r'[0-9a-f]{4,12}', hx) and (len(hx) >= 6 or re.search(r'[:.\-]', q)):
        return 'mac', hx
    return 'name', q


def through_neighbor(port, mac):
    """The port has an LLDP / CDP neighbor other than the device with the address mac (12 hex digits): the address
    is seen through that neighbor. As EndpointFinder::throughNeighbor()."""
    return any(mac_hex(n.get('chassis_id')) != mac and mac_hex(n.get('port_id')) != mac
               for n in port.get('nbrs') or [])


def mac_has_part(mac, part):
    """A part of a MAC address (hex digits) is in an address (12 hex digits), from the start of an octet: "00:11" is
    in 00:11:22:33:44:55, not in a0:01:1f:22:33:44. As EndpointFinder::macHasPart()."""
    i = mac.find(part)
    while i >= 0:
        if i % 2 == 0:
            return True
        i = mac.find(part, i + 1)
    return False


def neighbor_matches(nbr, kind, value, name_ips=()):
    """An LLDP / CDP neighbor matches a search (kind, value of classify_query()): its management address (or the start
    of it), its chassis ID or port ID as a MAC address (or a part of one), its system name (a part of it, case ignored)
    or the address of a Zabbix host with that name (name_ips). As EndpointFinder::neighborMatches()."""
    ip = str(nbr.get('mgmt_ip') or '')
    if kind in ('ip', 'ipprefix'):
        return ip != '' and (ip == value if kind == 'ip' else ip.startswith(value))
    if kind == 'mac':
        for ident in (nbr.get('chassis_id'), nbr.get('port_id')):
            hx = mac_hex(ident)
            if hx and (hx == value if len(value) == 12 else mac_has_part(hx, value)):
                return True
        return False
    return value.lower() in str(nbr.get('sysname') or '').lower() or (ip != '' and ip in name_ips)


def find_endpoints(api, hosts, q):
    """The switch ports where the devices matching q (MAC address or a part of it, IPv4 address or the start of it,
    Zabbix host name) are connected, from the MAC address tables, the ARP tables and the LLDP / CDP neighbors. hosts:
    {hostid: entry} of the loaded model. Returns {'kind', 'results': [...], 'truncated', 'tables', 'arp', 'neighbors':
    [...], 'nbr_truncated', 'nbrs'}; as EndpointFinder::find() of the module, where the rows are described."""
    kind, value = classify_query(q)
    hids = sorted(hosts, key=int)
    arp = LinkLensRepository(api)._arp_table(hids) if hids else {}
    out = {'kind': 'ip' if kind == 'ipprefix' else kind, 'results': [], 'truncated': False, 'tables': 0,
           'arp': len(arp), 'neighbors': [], 'nbr_truncated': False, 'nbrs': 0}
    if value == '':
        return out
    name_ips = _host_addresses(api, value) if kind == 'name' else set()
    hits = _listing_ports(api, hids, _wanted_addresses(kind, value, arp, name_ips), value, out)
    if hits:
        _address_rows(api, hosts, hits, arp, out)
    _neighbor_rows(api, hosts, (kind, value, name_ips), out)
    return out


def _address_rows(api, hosts, hits, arp, out):
    """The rows of the addresses found (hits of _listing_ports()) in out['results'], by IP address
    (EndpointFinder::addressRows())."""
    ports = {hid: {int(p['ifindex']): p for p in with_member_neighbors(hosts[hid]['ports'])}
             for hid in {h for places in hits.values() for h, _, _ in places}}
    ip_hosts = _hosts_of_addresses(api, sorted({arp[m] for m in hits if arp.get(m)}))
    for mac, places in hits.items():
        ip = arp.get(mac, '')
        row = {'mac': fmt_mac(mac), 'vendor': Oui.label(mac), 'ip': ip, 'host': ip_hosts.get(ip)}
        row.update(_places_row(mac, places, ports, hosts))
        out['results'].append(row)
    out['results'].sort(key=lambda r: (r['ip'] == '', ip_num(r['ip']) or 0, r['mac']))


def with_member_neighbors(ports):
    """The ports, a link aggregation with the neighbors of its ports too: a switch learns the addresses on the link
    aggregation, LLDP / CDP runs on its ports. As EndpointFinder::withMemberNeighbors()."""
    members = {}
    for p in ports:
        if p.get('lag') and p.get('nbrs'):
            members.setdefault(p['lag'], []).extend(p['nbrs'])
    return [dict(p, nbrs=(p.get('nbrs') or []) + members[p['name']]) if p.get('name') in members else p for p in ports]


def _neighbor_rows(api, hosts, search, out):
    """The ports with an LLDP / CDP neighbor that matches the search (kind, value, name_ips: the arguments of
    neighbor_matches()) in out['neighbors'] (at most FIND_RESULT_MAX, out['nbr_truncated'] when more), the neighbors
    gone through in out['nbrs'] (EndpointFinder::neighborRows())."""
    rows = []
    for hid, p, n in _neighbors_by_place(hosts):
        out['nbrs'] += 1
        if not neighbor_matches(n, *search):
            continue
        if len(rows) >= FIND_RESULT_MAX:
            out['nbr_truncated'] = True
            continue
        rows.append({'hostid': str(hid), 'switch': hosts[hid]['name'], 'ifindex': int(p['ifindex']),
                     'port': str(p.get('name', '')), 'alias': p.get('alias') or '',
                     'name': n.get('sysname') or '', 'chassis_id': n.get('chassis_id') or '',
                     'vendor': Oui.label(n.get('chassis_id') or ''),
                     'port_id': n.get('port_id') or '', 'port_desc': n.get('port_desc') or '',
                     'ip': n.get('mgmt_ip') or '', 'proto': n.get('proto') or 'lldp'})
    ip_hosts = _hosts_of_addresses(api, sorted({r['ip'] for r in rows if r['ip']}))
    for r in rows:
        r['host'] = ip_hosts.get(r['ip'])
    out['neighbors'] = rows


def _neighbors_by_place(hosts):
    """The LLDP / CDP neighbors the hosts see, one after another, in hostid and ifIndex order: (hostid, port,
    neighbor). As EndpointFinder::neighbors()."""
    for hid in sorted(hosts, key=int):
        for p in sorted((p for p in hosts[hid].get('ports', []) if p.get('nbrs')), key=lambda p: int(p['ifindex'])):
            for n in p['nbrs']:
                yield hid, p, n


def _host_addresses(api, name):
    """The interface addresses of the Zabbix hosts whose name contains name (EndpointFinder::hostAddresses())."""
    return {i['ip'] for h in api.call('host.get', {
        'output': ['hostid'], 'selectInterfaces': ['ip'], 'search': {'name': name, 'host': name},
        'searchByAny': True, 'limit': FIND_RESULT_MAX}) for i in h.get('interfaces', []) if i['ip']}


def _wanted_addresses(kind, value, arp, name_ips):
    """The addresses looked for (a set of MAC addresses), None for a part of a MAC address
    (EndpointFinder::wantedAddresses())."""
    if kind in ('ip', 'ipprefix'):
        return {m for m, ip in arp.items() if (ip == value if kind == 'ip' else ip.startswith(value))}
    if kind == 'name':
        return {m for m, ip in arp.items() if ip in name_ips}
    return {value} if len(value) == 12 else None


def _listing_ports(api, hids, wanted, part, out):
    """{mac: [(hostid, ifIndex, addresses on the port)]} of the ports whose MAC address table lists the addresses
    looked for, at most FIND_RESULT_MAX addresses; out['tables'] and out['truncated'] set
    (EndpointFinder::listingPorts())."""
    tables = fdb_tables(api, hids)
    out['tables'] = len(tables)
    hits = {}
    if wanted is not None and not wanted:
        return hits
    for hid, ifindex, mac, n in _listed_addresses(tables):
        if (mac not in wanted) if wanted is not None else not mac_has_part(mac, part):
            continue
        if mac not in hits and len(hits) >= FIND_RESULT_MAX:
            out['truncated'] = True
            continue
        hits.setdefault(mac, []).append((hid, _php_int(ifindex), n))
    return hits


def _listed_addresses(tables):
    """The addresses the MAC address tables (fdb_tables()) list, one after another, in hostid order: (hostid,
    ifIndex, address, addresses on the port). As EndpointFinder::listedAddresses()."""
    for hid in sorted(tables, key=int):
        for ifindex, entry in tables[hid].items():
            f = fdb_entry(entry)
            for mac in (f or {}).get('macs', []):
                yield hid, ifindex, mac, f['n']


def _hosts_of_addresses(api, ips):
    """{address: {'hostid', 'name'}} of the Zabbix hosts with an interface with one of the addresses."""
    by_ip = LinkLensRepository(api)._hosts_by_ip(ips) if ips else {}
    if not by_ip:
        return {}
    names = {h['hostid']: h['name'] for h in api.call('host.get', {
        'output': ['hostid', 'name'], 'hostids': sorted(set(by_ip.values()), key=int)})}
    return {ip: {'hostid': str(hid), 'name': names[hid]} for ip, hid in by_ip.items() if hid in names}


def _places_row(mac, places, ports, hosts):
    """The port where the address is connected (the one with the fewest addresses, not leading to a neighbor), with
    the others (EndpointFinder::placesRow())."""
    rows = []
    for hid, ifindex, n in places:
        p = ports[hid].get(ifindex, {})
        rows.append({'hostid': hid, 'switch': hosts[hid]['name'], 'ifindex': ifindex,
                     'port': str(p.get('name', ifindex)), 'alias': p.get('alias') or '', 'pvid': p.get('pvid'),
                     'count': n, 'uplink': through_neighbor(p, mac)})
    rows.sort(key=lambda r: (r['uplink'], r['count'], int(r['hostid']), r['ifindex']))
    others = [{k: v for k, v in r.items() if k not in ('alias', 'pvid')} for r in rows[1:]]
    return dict(rows[0], others=others[:FIND_OTHERS_MAX], others_more=max(0, len(others) - FIND_OTHERS_MAX))


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _is_php_int(v):
    """An integer of the PHP module too: json_decode() reads a larger number as a float (is_int() is false)."""
    return _is_int(v) and -PHP_INT_MAX - 1 <= v <= PHP_INT_MAX


VLAN_MAX = 4094  # highest VLAN ID; also the ranges read of a list of VLANs (a port cannot list more)


def _merge_spans(spans):
    """Spans [from, to] in ascending order, those that overlap or touch as one."""
    out = []
    for lo, hi in sorted(spans):
        if out and lo <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], hi)
        else:
            out.append([lo, hi])
    return out


def vlan_spans(ranges):
    """Ranges of VLAN IDs as the template writes them ("10,20,30-40") as spans [[from, to], ...] in ascending order
    that neither overlap nor touch, within 1 to VLAN_MAX; at most VLAN_MAX ranges are read (the text is data of the
    device: its size must not decide the memory used). As Vlans::spans()."""
    spans = []
    for r in str(ranges or '').split(',', VLAN_MAX)[:VLAN_MAX]:
        m = re.fullmatch(r'\s*([0-9]+)\s*(?:-\s*([0-9]+)\s*)?', r)
        if m:
            lo = max(1, _php_int(m.group(1)))
            hi = min(_php_int(m.group(2) or m.group(1)), VLAN_MAX)
            if lo <= hi:
                spans.append([lo, hi])
    return _merge_spans(spans)


def host_vlans(ports):
    """VLANs of the shown ports of a host (PVID and tagged VLANs) as ranges ("1,10-20,99"), None without VLAN data.
    VLAN IDs from 1 to VLAN_MAX; the ranges are merged, not listed ID by ID. As Vlans::ofPorts()."""
    spans, known = [], False
    for p in ports:
        if not p.get('show'):
            continue
        pvid, tagged = p.get('pvid'), p.get('tagged_vlans')
        if pvid is not None:
            known = True
            n = _php_int(pvid)
            if n is not None and 1 <= n <= VLAN_MAX:
                spans.append([n, n])
        if tagged is not None:
            known = True
            if isinstance(tagged, (str, int)) and not isinstance(tagged, bool):
                spans += vlan_spans(tagged)
    if not known:
        return None
    return ','.join(str(lo) if lo == hi else '%d-%d' % (lo, hi) for lo, hi in _merge_spans(spans))


def _php_int(v):
    """A scalar as PHP's (int) reads it (the number at the start of a text, "1e3" is 1000, else 0; a number too
    large for an integer of PHP is the largest one, as PHP has it for a text); None when it is not a scalar."""
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, str):
        v = _php_number(v, whole=False) or 0
    elif not isinstance(v, (int, float)):
        return None
    n = int(v) if math.isfinite(v) else 0
    return max(-PHP_INT_MAX - 1, min(PHP_INT_MAX, n))


def ip_num(s):
    """An IPv4 address in its usual form (four numbers, no leading zeros: as ip2long() of PHP) as a number, None
    when it is not one."""
    m = re.fullmatch(r'(0|[1-9][0-9]{0,2})' + r'\.(0|[1-9][0-9]{0,2})' * 3, s if isinstance(s, str) else '')
    if not m or any(int(x) > 255 for x in m.groups()):
        return None
    a, b, c, d = (int(x) for x in m.groups())
    return (a << 24) | (b << 16) | (c << 8) | d


def num_ip(n):
    return '.'.join(str(n >> sh & 255) for sh in (24, 16, 8, 0))


def interface_vlan(name):
    """VLAN ID in the name of a VLAN interface (Vlan10, Vl10, Vlanif10, Vlan-interface10, irb.10, ve 10, BVI10)."""
    m = re.fullmatch(r'(?:vlan(?:if|-interface)?|vl|irb|ve|bvi)[\s.\-]*(\d{1,4})', str(name or '').strip(), re.I)
    return int(m.group(1)) if m and 1 <= int(m.group(1)) <= VLAN_MAX else None


def l3_islands(links):
    """Islands of the physical map: the devices joined by LLDP / CDP links, directly or through other devices (links
    inferred from the MAC address tables left out). {node id: island}; devices without such a link are in no island.
    As L3Topology::islands()."""
    parent = {}

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for lnk in links:
        a, b = str(lnk['a']), str(lnk['b'])
        if lnk.get('inferred') or a == b:
            continue
        parent.setdefault(a, a)
        parent.setdefault(b, b)
        parent[find(a)] = find(b)
    return {i: find(i) for i in parent}


def l3_subnet_groups(members, islands):
    """The devices of a subnet by place: one group ({'': members}) unless the subnet is used in several places, which
    it is when the same address is on devices of two islands (two sites with the same address space). Then each island
    is a subnet of its own ('|<device>': the Zabbix host of the group with the lowest hostid, else its first neighbor
    not in Zabbix) and the devices in no island stay together (''). Devices of different islands with different
    addresses are one subnet (a line between two sites joins two islands). As L3Topology::subnetGroups()."""
    seen, reused = {}, False
    for i, m in members.items():
        island = islands.get(i)
        for ip in (m['ips'] if island is not None else []):
            if seen.setdefault(ip, island) != island:
                reused = True
    if not reused:
        return {'': members}
    by_island = {}
    for i, m in members.items():
        by_island.setdefault(islands.get(i, ''), {})[i] = m
    groups = {}
    for island, group in by_island.items():
        hostids = [int(i[2:]) for i in group if re.fullmatch(r'h:[0-9]+', i)]
        groups['' if island == '' else '|' + ('h:%d' % min(hostids) if hostids else min(group))] = group
    return groups


def l3_graph(hosts, nodes, links, addrs, routing=None):
    """L3 view of the map: the subnets of the hosts' interface addresses and the devices in them
    ({'nodes': [...], 'links': [...]}), as L3Topology::graph(): subnets /8 to /31 ("net:<network>/<length>",
    the VLAN of the VLAN interfaces in them), /32 left out; devices without interface addresses (the other hosts and
    the LLDP / CDP neighbors) by their address in the longest matching subnet; a /30 or /31 with two devices drawn as a
    line between them; "routes": addresses in two subnets or more. A subnet used in several places is one subnet per
    place ("net:<network>/<length>|<device>", "reused"), told apart by the LLDP / CDP links of the map (links:
    l3_subnet_groups())."""
    nets = _l3_host_subnets(hosts, addrs)
    _l3_add_by_address(nets, nodes)
    count = {}  # devices with addresses in two subnets or more route between them
    for e in nets.values():
        for i, m in e['members'].items():
            count[i] = count.get(i, 0) + (1 if m['own'] else 0)
    out_nodes, out_links = {}, []
    islands = l3_islands(links)
    for cidr, e in nets.items():
        groups = l3_subnet_groups(e['members'], islands)
        for place, members in groups.items():
            for i in members:
                if i not in out_nodes:
                    out_nodes[i] = dict(nodes[i], routes=count.get(i, 0) >= 2)
            # the subnet of one place: with "|<device>" when it is used in several places
            _l3_add_subnet({'key': cidr + place, 'cidr': cidr, 'len': e['len'], 'members': members,
                            'reused': len(groups) > 1}, nodes, out_nodes, out_links)
    if routing:
        routing_links(routing, addrs, nodes, out_nodes, out_links)
    return {'nodes': list(out_nodes.values()), 'links': out_links}


def _l3_host_subnets(hosts, addrs):
    """The subnets of the hosts' interface addresses (/8 to /31), in address order: {"<network>/<length>": {'net',
    'len', 'members': {node id: {'ifindex', 'port', 'ips', 'own': True}}}} (L3Topology::hostSubnets())."""
    nets = {}
    for hid, h in hosts.items():
        names = {p['ifindex']: p.get('name', '') for p in h['ports']}
        for ifindex, ip, plen in addrs.get(hid, []):
            if plen < 8 or plen > 31:
                continue
            net = _network(ip_num(ip), plen)
            cidr = '%s/%d' % (num_ip(net), plen)
            e = nets.setdefault(cidr, {'net': net, 'len': plen, 'members': {}})
            m = e['members'].setdefault('h:' + hid, {'ifindex': ifindex, 'port': str(names.get(ifindex, '')),
                                                     'ips': [], 'own': True})
            m['ips'].append(ip)
    return dict(sorted(nets.items(), key=lambda kv: (kv[1]['net'], kv[1]['len'])))


def _l3_add_by_address(nets, nodes):
    """Adds to the subnets the devices of the map without interface addresses (the other hosts, the LLDP / CDP
    neighbors): by their address, in the longest matching subnet (L3Topology::addByAddress())."""
    by_len = sorted(nets.items(), key=lambda kv: -kv[1]['len'])  # stable: same order as PHP's uasort
    placed = {i for e in nets.values() for i in e['members']}
    for nid, n in nodes.items():
        ip = ip_num(n.get('ip'))
        if ip is None or n.get('inferred') or n.get('kind') not in ('host', 'ext') or nid in placed:
            continue
        for _, e in by_len:
            if _network(ip, e['len']) == e['net']:
                e['members'][nid] = {'ifindex': None, 'port': '', 'ips': [n['ip']], 'own': False}
                break


def _l3_add_subnet(subnet, nodes, out_nodes, out_links):
    """The subnet of one place (subnet: 'key', its 'cidr', 'len', 'members', 'reused': it is used in several places):
    a line between the two devices of a /30 or /31, else a subnet node ("net:<key>", with the VLAN most of its VLAN
    interfaces are in; "reused") and a line from each member to it (L3Topology::addSubnet())."""
    def end(i, m):
        return {'hostid': nodes[i].get('hostid'), 'ifindex': m['ifindex'], 'port': m['port'], 'ip': ', '.join(m['ips'])}
    key, cidr, plen, members, reused = (subnet[k] for k in ('key', 'cidr', 'len', 'members', 'reused'))
    ids = list(members)
    if plen >= 30 and len(members) == 2:
        a, b = end(ids[0], members[ids[0]]), end(ids[1], members[ids[1]])
        out_links.append({'id': 'l3:' + key, 'a': ids[0], 'b': ids[1], 'cidr': cidr,
                          'a_hostid': a['hostid'], 'a_ifindex': a['ifindex'], 'a_port': a['port'],
                          'a_ip': a['ip'], 'b_hostid': b['hostid'], 'b_ifindex': b['ifindex'],
                          'b_port': b['port'], 'b_ip': b['ip'], 'proto': 'ip'})
        return
    vlans = {}
    for m in members.values():
        v = interface_vlan(m['port']) if m['own'] else None
        if v is not None:
            vlans[v] = vlans.get(v, 0) + 1
    best = max(vlans.items(), key=lambda kv: kv[1])[0] if vlans else None  # the first of the most common
    out_nodes['net:' + key] = {'id': 'net:' + key, 'kind': 'net', 'label': cidr, 'cidr': cidr, 'vlan': best,
                               'count': len(members)}
    if reused:
        out_nodes['net:' + key]['reused'] = True
    for i, m in members.items():
        a = end(i, m)
        out_links.append({'id': 'l3:%s|%s' % (i, cidr), 'a': i, 'b': 'net:' + key, 'cidr': cidr,
                          'a_hostid': a['hostid'], 'a_ifindex': a['ifindex'], 'a_port': a['port'],
                          'a_ip': a['ip'], 'b_hostid': None, 'b_ifindex': None, 'b_port': '', 'b_ip': '',
                          'proto': 'ip'})


def mac_hex(s):
    """A MAC address (any separators) as 12 lowercase hex digits, '' when it is not one (192.168.100.200 is none)."""
    if re.fullmatch(r'[0-9]+(\.[0-9]+){3}', str(s or '')):
        return ''
    h = re.sub(r'[^0-9a-f]', '', str(s or '').lower())
    return h if len(h) == 12 else ''


def fdb_entry(e):
    """An entry of linklens.fdb (one address, [n, [addresses]] or n) as {'n': count, 'macs': [...]}, None without."""
    if isinstance(e, str) and mac_hex(e):
        return {'n': 1, 'macs': [mac_hex(e)]}
    if isinstance(e, list) and len(e) == 2 and isinstance(e[1], list):
        macs = [mac_hex(m) for m in e[1] if isinstance(m, str) and mac_hex(m)]
        return {'n': max(len(macs), e[0] if _is_php_int(e[0]) else 0), 'macs': macs}
    if _is_php_int(e) and e > 0:
        return {'n': e, 'macs': []}
    return None


def mac_candidates(out_hosts):
    """Where the devices of the MAC address tables are connected: ports without LLDP / CDP neighbor (shown, link
    not down), the addresses of the switches and of the LLDP / CDP neighbors left out; an address seen on several such
    ports belongs to the one with the fewest addresses (then the lowest hostid, ifIndex). Returns
    [(host, port, addresses placed there, count)], count > MAC_EDGE_MAX: only the number is known."""
    own = set()
    for h in out_hosts.values():
        own.add(mac_hex((h.get('local') or {}).get('chassis_id')))
        for p in h['ports']:
            own.add(mac_hex(p.get('mac')))
            for n in p.get('nbrs', []):
                own.add(mac_hex(n.get('chassis_id')))
                own.add(mac_hex(n.get('port_id')))
    own.discard('')
    cands = []
    for h in out_hosts.values():
        for p in h['ports']:
            f = p.get('fdb')
            if not f or p.get('nbrs') or not p.get('show') or p.get('oper') not in (1, None):
                continue
            macs = [m for m in f['macs'] if m not in own] if f['n'] <= MAC_EDGE_MAX else []
            n = f['n'] if f['n'] > MAC_EDGE_MAX else len(macs)
            if n:
                cands.append((h, p, macs, n))
    cands.sort(key=lambda c: (c[3], int(c[0]['hostid']), int(c[1]['ifindex'])))
    best = {}
    for c in cands:
        for m in c[2]:
            best.setdefault(m, c)
    out = []
    for c in cands:
        macs = [m for m in c[2] if best[m] is c]
        if macs or c[3] > MAC_EDGE_MAX:
            out.append((c[0], c[1], macs, c[3]))
    return out


def fmt_mac(m):
    return ':'.join(m[i:i + 2] for i in range(0, 12, 2))


# --------------------------------------------------------------------------------------------
# vendors of MAC addresses (oui.txt of tools/build_oui.py; as lib/Oui.php of the module)
# --------------------------------------------------------------------------------------------
class Oui:
    """The vendor of a MAC address by a binary search in oui.txt ("<prefix>\\t<vendor>" lines sorted by the prefix of
    6, 7 or 9 hex digits), the longest prefix first. The file is next to this script (/opt/linklens/oui.txt), in the
    module of this source tree or in the installed module."""
    PREFIXES = (9, 7, 6)
    _data = None
    _cache = {}

    @classmethod
    def paths(cls):
        here = os.path.dirname(os.path.abspath(__file__))
        return [p for p in (os.environ.get('LINKLENS_OUI'), os.path.join(here, 'oui.txt'),
                            os.path.join(here, '..', 'module', 'LinkLens', 'oui', 'oui.txt'),
                            '/usr/share/zabbix/modules/LinkLens/oui/oui.txt',
                            '/usr/share/zabbix/ui/modules/LinkLens/oui/oui.txt') if p]

    @classmethod
    def _open(cls):
        """(file, size, start of the data) of the first file found; None without one."""
        if cls._data is None:
            cls._data = False
            for path in cls.paths():
                try:
                    fh = open(path, 'rb')
                except OSError:
                    continue
                start = 0
                for line in iter(fh.readline, b''):
                    if not line.startswith(b'#'):
                        break
                    start = fh.tell()
                cls._data = (fh, os.fstat(fh.fileno()).st_size, start)
                break
        return cls._data or None

    @classmethod
    def _find(cls, key):
        data = cls._open()
        if data is None:
            return None
        fh, size, start = data
        key = key.encode('ascii')
        lo, hi = start, size
        while lo < hi:
            mid = (lo + hi) >> 1
            fh.seek(mid - 1 if mid > start else mid)
            if mid > start:
                fh.readline()
            pos = fh.tell()
            line = fh.readline() if pos < hi else b''
            if not line:
                hi = mid
                continue
            prefix, _, name = line.rstrip(b'\r\n').partition(b'\t')
            if prefix == key:
                return name.decode('utf-8', 'replace')
            if prefix < key:
                lo = pos + len(line)
            else:
                hi = mid
        return None

    @staticmethod
    def is_local(h):
        """A locally administered address (12 hex digits), as phones and laptops use for privacy (Oui::isLocal())."""
        return len(h) == 12 and bool(int(h[:2], 16) & 0x02)

    @classmethod
    def vendor(cls, mac):
        """The vendor of a MAC address in any notation: '' when not listed, locally administered, a group address or not
        an address (Oui::vendor())."""
        h = mac_hex(mac).upper()
        if not h or int(h[:2], 16) & 0x03:
            return ''
        if h[:9] not in cls._cache:
            cls._cache[h[:9]] = next((v for v in (cls._find(h[:n]) for n in cls.PREFIXES) if v is not None), '')
        return cls._cache[h[:9]]

    @classmethod
    def label(cls, mac):
        """The vendor, or "Locally administered" for such an address (Oui::label())."""
        h = mac_hex(mac)
        if h and cls.is_local(h) and not int(h[:2], 16) & 0x01:
            return tr('Locally administered')
        return cls.vendor(h) if h else ''


def mac_owners(places, arp, by_ip, names):
    """Who has the addresses of the places (mac_candidates()): {address: {'ip': its ARP address ('' when not known),
    'host': the Zabbix host with an interface at that address (hostid, host, name) or None}}. An address without an
    ARP address is nobody's: the interfaces with a DNS name alone have the address '' too. As MacTables::owners()."""
    owners = {}
    for _, _, macs, _ in places:
        for m in macs:
            ip = arp.get(m, '')
            owners[m] = {'ip': ip, 'host': names.get(by_ip.get(ip)) if ip else None}
    return owners


def add_mac_devices(places, nodes, links, owners):
    """Nodes / links of the devices placed by mac_candidates(): one address on a port: the device (a Zabbix host
    when its ARP address is one, else node "m:<address>"); more: a group "g:<hostid>:<ifindex>" of n devices, with
    the Zabbix hosts among them behind it. owners: mac_owners()."""
    for h, p, macs, n in places:
        # where the lines of the port start (_add_mac_link())
        at_port = {'node': 'h:' + h['hostid'], 'end': 'i%s' % p['ifindex'], 'switch': h['hostid'], 'port': p}
        if n == 1 and len(macs) == 1:
            _add_mac_device(nodes, links, at_port, macs[0], owners[macs[0]])
            continue
        gid = 'g:%s:%s' % (h['hostid'], p['ifindex'])
        nodes[gid] = {'id': gid, 'kind': 'macgroup', 'label': '', 'count': n, 'members': [
            {'mac': fmt_mac(m), 'vendor': Oui.label(m), 'ip': owners[m]['ip'],
             'host': owners[m]['host']['name'] if owners[m]['host'] else ''} for m in macs], 'inferred': True}
        _add_mac_link(links, at_port, gid, 'g', None)
        # the Zabbix hosts of the group, behind it: lines of no port
        at_group = {'node': gid, 'end': 'g', 'switch': h['hostid'], 'port': None}
        for m in macs:
            if owners[m]['host']:
                _add_mac_device(nodes, links, at_group, m, owners[m])


def _add_mac_device(nodes, links, start, m, owner):
    """The node of the device with the address m (owner of mac_owners()) and its line from start (_add_mac_link());
    no line for the switch itself (its own address on one of its ports)."""
    device = _mac_device_node(m, owner)
    nodes.setdefault(device['id'], device)
    if device.get('hostid') != start['switch']:
        _add_mac_link(links, start, device['id'], 'm' + m, device.get('hostid'))


def _mac_device_node(m, owner):
    """The node of the device with the address m: the Zabbix host that has its ARP address, else "m:<address>"."""
    host, ip = owner['host'], owner['ip']
    if host:
        return {'id': 'h:' + host['hostid'], 'kind': 'host', 'hostid': host['hostid'], 'host': host['host'],
                'label': host['name'], 'ip': ip, 'in_scope': False, 'inferred': True}
    return {'id': 'm:' + m, 'kind': 'mac', 'label': ip or fmt_mac(m), 'ip': ip, 'mac': fmt_mac(m),
            'vendor': Oui.label(m), 'inferred': True}


def _add_mac_link(links, start, b, b_end, b_hostid):
    """A line once (by its two ends, "<node>/<end>" sorted, as the LLDP links) from start ({'node', 'end', 'switch':
    the hostid of the switch, 'port': the port of the switch the line is of, None behind a group}) to the node b:
    the metrics of the port, marked "inferred"."""
    key = '|'.join(sorted(['%s/%s' % (start['node'], start['end']), '%s/%s' % (b, b_end)]))
    if key in links:
        return
    p = start['port'] or {}
    utils = [u for u in (p.get('util_in'), p.get('util_out')) if u is not None]
    links[key] = {
        'id': key, 'a': start['node'], 'a_hostid': start['switch'] if start['port'] is not None else None,
        'a_ifindex': p.get('ifindex'), 'a_port': p.get('name', ''), 'b': b, 'b_hostid': b_hostid,
        'b_ifindex': None, 'b_port': '', 'in_bps': p.get('in_bps'), 'out_bps': p.get('out_bps'),
        'util': max(utils) if utils else None, 'speed': p.get('speed'), 'oper': p.get('oper'),
        'problem': p.get('problem'), 'proto': 'mac', 'inferred': True,
        'a_pvid': p.get('pvid'), 'a_tagged': p.get('tagged_vlans'), 'b_pvid': None, 'b_tagged': None,
    }


# --------------------------------------------------------------------------------------------
# CSV cells (the -o CSV of find / discover; the port list CSV of LinkLens Pro: linklens_pro.py)
# --------------------------------------------------------------------------------------------
# Cell values come from SNMP/LLDP (e.g. a neighbor's sysName): a leading = + - @ (also after spaces, and the full-width
# ＝ ＋ － ＠ that Japanese Excel takes as these) or tab / CR would be run as a formula by Excel / LibreOffice, so such
# cells are prefixed with ' ("CSV injection"). So is a cell that starts with ' itself: the prefix is taken away again
# when a CSV is read for a comparison (LinkLens Pro), only before a cell that needs it.
# Numbers joined by - / or : alone (a VLAN range like "10-13", a port name like "1/1", "1/1/1" or "1:1") would become
# a date or a time in Excel: guarded the same way.
CSV_FORMULA_RE = re.compile(r"^(?:[ \u3000]*[=+\-@\uff1d\uff0b\uff0d\uff20]|[\t\r'])")
# (the digits 0-9 only and up to the very end of the cell, as the module: Csv::escape())
CSV_NUMBER_RE = re.compile(r'^[+-]?\d+(\.\d+)?\Z', re.ASCII)
CSV_DATELIKE_RE = re.compile(r'^\d{1,4}([-/:])\d{1,4}(?:\1\d{1,4})?\Z', re.ASCII)


def csv_needs_guard(s):
    return bool((CSV_FORMULA_RE.match(s) and not CSV_NUMBER_RE.match(s)) or CSV_DATELIKE_RE.match(s))


def csv_guard(v):
    """The text of a CSV cell: guarded (csv_needs_guard()), without NUL characters (a CSV line with one cannot be read
    back by Python before 3.11)."""
    s = '' if v is None else str(v).replace('\x00', '')
    return "'" + s if csv_needs_guard(s) else s


# --------------------------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------------------------
def groupids_with_subgroups(api, groups):
    """The IDs of the host groups found (rows of hostgroup.get: groupid, name) and of their subgroups."""
    subgroups = api.call('hostgroup.get', {'output': ['groupid'], 'search': {'name': [g['name'] + '/' for g in groups]},
                                           'startSearch': True, 'searchByAny': True}) if groups else []
    return list(dict.fromkeys(g['groupid'] for g in groups + subgroups))


def resolve_scope(api, groups, hosts):
    """(groupids, hostids) of the names given; a host group with its subgroups ("Network" with "Network/Tokyo"), as
    LinkLensRepository::scope()."""
    gids, hids = [], []
    if groups:
        res = api.call('hostgroup.get', {'output': ['groupid', 'name'], 'filter': {'name': groups}})
        missing = set(groups) - {g['name'] for g in res}
        if missing:
            raise SystemExit('host group not found: %s' % ', '.join(sorted(missing)))
        gids = groupids_with_subgroups(api, res)
    if hosts:
        res = api.call('host.get', {'output': ['hostid', 'host'], 'filter': {'host': hosts}})
        missing = set(hosts) - {h['host'] for h in res}
        if missing:
            raise SystemExit('host not found: %s' % ', '.join(sorted(missing)))
        hids = [h['hostid'] for h in res]
    return gids, hids


def make_api(args):
    url = args.url or os.environ.get('ZABBIX_URL')
    # stripped: a line break after the token (a file read into the variable) is no part of it
    token = (args.token or os.environ.get('ZABBIX_TOKEN') or '').strip()
    if not url or not token:
        raise SystemExit('ZABBIX_URL / ZABBIX_TOKEN (or --url / --token) are required')
    return ZabbixAPI(url, token, verify=not args.insecure)


def warn_truncated(model):
    if model.get('truncated'):
        print('WARNING: more than %d hosts matched; only the first %d were loaded. '
              'Narrow down the scope with --group / --host.' % (model['limit'], model['limit']), file=sys.stderr)


# The commands of LinkLens Pro (linklens_pro.py: their options and code).
PRO_COMMANDS = ('maps', 'csv', 'snapshot', 'diff', 'history', 'unused', 'work', 'netbox', 'newmac')


def load_pro():
    """linklens_pro.py (Pro edition), or None when it is not installed next to this file (free edition)."""
    try:
        import linklens_pro
    except ModuleNotFoundError as e:
        if e.name != 'linklens_pro':
            raise  # a module that linklens_pro.py itself needs is missing
        return None
    return linklens_pro


def pro_notice(args=None, api=None):
    """A command of LinkLens Pro in the free edition (PRO_COMMANDS): the Pro notice, exit code 2."""
    print(tr('This feature is available in LinkLens Pro.'), file=sys.stderr)
    return 2


# What the system has for the files a process has open (links, on Linux)
OPEN_FILE_RE = re.compile(r'/{1,2}(?:dev/(?:(?P<std>stdout|stderr)|fd/(?P<fd>[0-9]+))|proc/self/fd/(?P<proc>[0-9]+))\Z')


def _is_open_file(path):
    """/dev/stdout, /dev/fd/N and the like, however the path is spelled (/dev//stdout)."""
    return OPEN_FILE_RE.match(os.path.abspath(path)) is not None


def _open_file_number(path):
    """The file descriptor an open-file path (_is_open_file()) names, None for another path."""
    m = OPEN_FILE_RE.match(os.path.abspath(path))
    if not m:
        return None
    return {'stdout': 1, 'stderr': 2}[m.group('std')] if m.group('std') else int(m.group('fd') or m.group('proc'))


def _is_device(path):
    """A device or a pipe (/dev/stdout, /dev/null, a FIFO): written as it is, there is no file to replace. Not
    any path under /dev: /dev/shm is a directory for everyone, where a file is replaced as elsewhere."""
    if _is_open_file(path):
        return True
    try:
        mode = os.lstat(path).st_mode
    except OSError:
        return False
    return stat.S_ISCHR(mode) or stat.S_ISFIFO(mode)


# A new file of the CLI is for its owner and group, not for everyone: the lists name devices, addresses and neighbors.
OUTPUT_MODE = 0o640


def _open_in_place(path, mode='w', **text):
    """The file path opened for writing where it is (truncated), never through a symbolic link (a pipe or a device
    seen at path a moment ago may be a link now). An open file of the process (/dev/stdout, /dev/fd/N) is written
    through a copy of its descriptor, not opened again: what the shell opened it for stays (-o /dev/stdout >> log
    appends, it does not empty the log)."""
    fd = _open_file_number(path)
    if fd is not None:
        return os.fdopen(os.dup(fd), mode, **text)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, 'O_BINARY', 0)  # Windows: no CR added below Python
    return os.fdopen(os.open(path, flags | getattr(os, 'O_NOFOLLOW', 0), OUTPUT_MODE), mode, **text)


def _as_file_there(fd, path):
    """Gives the new file (fd) that takes the place of path the mode and the group of the file there, and its owner
    where the system lets this user (what an administrator gave the file stays: root:www-data 0640 for the readers
    of a list a job of root writes). A new file, and one in place of a symbolic link: OUTPUT_MODE less the umask."""
    try:
        there = os.lstat(path)
    except OSError:
        there = None
    if there is None or not stat.S_ISREG(there.st_mode):
        umask = os.umask(0)
        os.umask(umask)
        _try(os.fchmod, fd, OUTPUT_MODE & ~umask)
        return
    # the owner is not this user's to give, as a rule: then the file is this user's, in the group if it is one of
    # this user's
    if hasattr(os, 'fchown') and not _try(os.fchown, fd, there.st_uid, there.st_gid):
        _try(os.fchown, fd, -1, there.st_gid)
    _try(os.fchmod, fd, there.st_mode & 0o777)


def _try(call, *args):
    """call(*args): False when the system refuses it (a file system without modes or owners: the file stays as
    mkstemp() made it, for its owner only)."""
    try:
        call(*args)
    except OSError:
        return False
    return True


def write_text_file(path, write, encoding='utf-8-sig'):
    """write(fp) into the file path. The text goes to a temporary file in the same directory that then takes the
    place of path: a reader never sees a half-written file, a failure leaves the file as it was, and a symbolic link
    at path is replaced, not followed (a job of root must not write where a link of another user points). Its mode
    and group: _as_file_there(). A character that cannot be encoded is written as \\uXXXX. A device or a pipe, a
    file in a directory that takes no new files and a file that cannot be replaced (mounted alone into a container)
    are written in place."""
    text = {'encoding': encoding, 'errors': 'backslashreplace', 'newline': ''}
    directory, name = os.path.split(os.path.abspath(path))
    try:
        fd, tmp = (None, None) if _is_device(path) else tempfile.mkstemp(prefix='.' + name[:64] + '.', dir=directory)
    except PermissionError:
        fd, tmp = None, None
    if tmp is None:
        with _open_in_place(path, **text) as f:
            write(f)
        return
    try:
        with os.fdopen(fd, 'w', **text) as f:
            write(f)
            # mkstemp() makes it for the owner only. Not on Windows (Python 3.13 has os.fchmod() there): the mode
            # of a read-only file there would make the new file read-only, which then can be neither moved over the
            # file nor deleted
            if hasattr(os, 'fchmod') and os.name != 'nt':
                _as_file_there(f.fileno(), path)
        try:
            os.replace(tmp, path)
        except OSError as e:
            if e.errno != errno.EBUSY:
                raise
            with open(tmp, 'rb') as written, _open_in_place(path, 'wb') as f:
                shutil.copyfileobj(written, f)
            os.unlink(tmp)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def csv_stdout():
    """sys.stdout for a CSV: in the encoding of the locale (as the terminal or the next command of a pipe reads it),
    a character it does not have as \\uXXXX, and the line ends as they are written (no CR CR LF on Windows)."""
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(errors='backslashreplace', newline='')
    return sys.stdout


def write_output(args, rows, write):
    """write(fp) to -o (UTF-8 with BOM for Excel, write_text_file()) or stdout; rows: the rows written (for the
    message)."""
    if args.output in (None, '-'):
        write(csv_stdout())
    else:
        write_text_file(args.output, write)
        print(tr('wrote {n} rows to {file}', n=len(rows), file=args.output), file=sys.stderr)
    return 0


FIND_COLUMNS = [('mac', 'MAC'), ('vendor', 'Vendor'), ('ip', 'IP address'), ('host', 'Zabbix host'),
                ('switch', 'Switch'), ('port', 'Port'), ('alias', 'Description (ifAlias)'), ('pvid', 'PVID'),
                ('count', 'Addresses on the port'), ('others', 'Other ports'), ('nbr', 'Neighbor')]


def write_table_csv(rows, fp, columns):
    w = csv.writer(fp, lineterminator='\r\n')
    w.writerow([tr(label) for _, label in columns])
    for r in rows:
        w.writerow([csv_guard(r.get(k, '')) for k, _ in columns])


def find_rows(res):
    """The results of find_endpoints() as CSV rows (FIND_COLUMNS): the addresses of the MAC address tables, then the
    ports with a matching LLDP / CDP neighbor (column "Neighbor": its name and port, the MAC address its chassis ID)."""
    return [{'mac': r['mac'], 'vendor': r['vendor'], 'ip': r['ip'], 'host': (r['host'] or {}).get('name', ''),
             'switch': r['switch'],
             'port': r['port'], 'alias': r['alias'], 'pvid': '' if r['pvid'] is None else r['pvid'],
             'count': r['count'],
             'others': '; '.join('%s %s (%d)' % (o['switch'], o['port'], o['count']) for o in r['others'])
             + (' ...' if r['others_more'] else '')} for r in res['results']] + \
        [{'mac': fmt_mac(mac_hex(n['chassis_id'])) if mac_hex(n['chassis_id']) else '',
          'vendor': n['vendor'], 'ip': n['ip'],
          'host': (n['host'] or {}).get('name', ''), 'switch': n['switch'], 'port': n['port'], 'alias': n['alias'],
          'nbr': '%s (%s)' % (n['name'] or n['chassis_id'], n['port_id'] or n['port_desc'])
          if n['port_id'] or n['port_desc'] else n['name'] or n['chassis_id']} for n in res['neighbors']]


def cmd_find(args, api=None):
    """find: the switch ports where a MAC address / IP address / Zabbix host / LLDP or CDP neighbor is connected;
    --history (LinkLens Pro): the ports a MAC address was on before."""
    pro = load_pro() if args.history else None
    if args.history and pro is None:
        return pro_notice()
    api = api or make_api(args)
    gids, hids = resolve_scope(api, args.group, args.host)
    # the ports and their neighbors as the port tables give them: no metric, no map
    model = LinkLensRepository(api).load(gids, hids, limit=args.limit, metrics=False, neighbors=False, graph=False)
    warn_truncated(model)
    hosts = {h['hostid']: h for h in model['hosts']}
    if pro is not None:
        return pro.cmd_find_history(args, api, hosts)
    res = find_endpoints(api, hosts, args.query)
    rows = find_rows(res)
    write_output(args, rows, lambda fp: write_table_csv(rows, fp, FIND_COLUMNS))
    if res['truncated']:
        print('WARNING: more than %d addresses match; only the first %d are listed.'
              % (FIND_RESULT_MAX, FIND_RESULT_MAX), file=sys.stderr)
    if res['nbr_truncated']:
        print('WARNING: more than %d LLDP / CDP neighbors match; only the first %d are listed.'
              % (FIND_RESULT_MAX, FIND_RESULT_MAX), file=sys.stderr)
    if not rows:
        print('not found (%d hosts with a MAC address table, %d addresses in the ARP tables, %d LLDP / CDP neighbors)'
              % (res['tables'], res['arp'], res['nbrs']), file=sys.stderr)
    return 0 if rows else 3


# --------------------------------------------------------------------------------------------
# Discovery along LLDP / CDP: the neighbors of the monitored switches that are switches or routers (capability bridge
# / router), have an IPv4 management address and are not hosts in Zabbix; --register creates them as disabled hosts
# with the template, an SNMP interface at their management address, and the host groups and proxy of the switch that
# sees them. Mirrors module/LinkLens/lib/Discovery.php.
# The SNMP credentials of the switch are not copied: the address is what the neighbor announces, and any device on an
# access port could announce an address of its own to collect them. The interface has the SNMP version and port of the
# switch, the community {$SNMP_COMMUNITY} (resolved on the template / globally) or SNMPv3 without a security name; the
# host is disabled until an administrator has checked its SNMP settings and enabled it.
# --------------------------------------------------------------------------------------------
DISCOVER_TEMPLATE = 'LinkLens LLDP by SNMP'
REGISTER_MAX = 100      # hosts registered by one run at most (as Discovery::REGISTER_MAX)
HOST_NAME_MAX = 128     # characters of a technical host name at most (same as Discovery::HOST_NAME_MAX)
# a bridge or a router, but no phone or station (an IP phone with a PC port announces a bridge too): as Discovery::CAPS
DISCOVER_CAPS = ('bridge', 'router')
DISCOVER_ENDPOINT_CAPS = ('phone', 'station')
# macros copied from the switch: the LinkLens ones that are not secret and hold no credentials (the options of the
# Cisco MAC address table can carry SNMPv3 passphrases)
DISCOVER_MACRO_RE = re.compile(r'^\{\$LINKLENS\.(?!CISCO\.FDB\.OPTIONS[:}])[A-Z0-9_.]*(:.*)?\}$')
DISCOVER_COLUMNS = [('ip', 'Management IP'), ('name', 'Name'), ('chassis_id', 'Chassis ID'),
                    ('caps', 'Capabilities'), ('descr', 'System description'), ('from', 'Host'),
                    ('from_port', 'Port')]


def host_address(s):
    """An IPv4 address a device can be monitored at, in its usual form (no leading zeros): not 0.0.0.0/8, loopback,
    link-local, multicast, reserved or broadcast (any device can announce any address in LLDP / CDP). As
    Discovery::hostAddress()."""
    n = ip_num(s)
    return n is not None and (n >> 24) not in (0, 127) and (n >> 24) < 224 and (n >> 16) != 0xA9FE


def ip_key(ip):
    """What an IP address is compared by: an IPv6 address in its short form ("2001:db8:0:0:0:0:0:1" is
    "2001:db8::1"); '' for one that names no device: not an address, loopback, link-local, multicast, ...
    (host_address()). As LinkLensRepository::ipKey()."""
    ip = str(ip or '')
    if ':' not in ip:
        return ip if host_address(ip) else ''
    try:
        short = socket.inet_ntop(socket.AF_INET6, socket.inet_pton(socket.AF_INET6, ip))
    except (OSError, ValueError):
        return ''
    return '' if re.match(r'(::1?$|fe[89ab]|ff)', short) else short


def is_candidate(n):
    return n.get('hostid') is None and not n.get('self') and host_address(n.get('mgmt_ip')) \
        and bool(set(DISCOVER_CAPS) & set(n.get('caps') or [])) \
        and not set(DISCOVER_ENDPOINT_CAPS) & set(n.get('caps') or [])


def discover_later(n):
    """A candidate listed after the switches and routers: an access point (capability WLAN), or a host that announces
    a MAC address as port ID (LLDP port ID subtype 3: the virtual switch of ESXi, lldpd on a Linux hypervisor). As
    Discovery::listedLater()."""
    return 'wlan' in (n.get('caps') or []) or n.get('port_subtype') == 3


def discover(model):
    """The candidates of a loaded model (neighbors resolved), switches and routers first, then the others
    (discover_later()), each by address: [{'ip', 'name', 'chassis_id', 'caps', 'descr', 'proto', 'from_hostid', 'from',
    'from_port', 'seen'}]. As Discovery::candidates()."""
    found, later = {}, {}
    for h in model['hosts']:
        for p in h['ports']:
            for n in p.get('nbrs') or []:
                if not is_candidate(n):
                    continue
                later.setdefault(n['mgmt_ip'], discover_later(n))
                row = found.setdefault(n['mgmt_ip'], {
                    'ip': n['mgmt_ip'], 'name': n.get('sysname') or '', 'chassis_id': n.get('chassis_id') or '',
                    'caps': list(n['caps']), 'descr': n.get('sys_desc') or '', 'proto': n.get('proto') or 'lldp',
                    'from_hostid': h['hostid'], 'from': h['name'], 'from_port': p['name'], 'seen': 0})
                row['seen'] += 1
    return [found[ip] for ip in sorted(found, key=lambda ip: (later[ip], ip_num(ip)))]


def discovered_host_name(sysname, ip):
    """Technical host name of a discovered device: its system name with the characters Zabbix allows, at most
    HOST_NAME_MAX; no blank, dot or hyphen at its ends (also after the cut). "device-<address>" without a usable
    name. As Discovery::hostName()."""
    name = re.sub(r'[^0-9A-Za-z._\- ]+', '-', sysname or '').strip('-. ')[:HOST_NAME_MAX].rstrip('-. ')
    return name or 'device-' + ip


def discovered_interface(src):
    """The SNMP interface details of a discovered device: the version, bulk and max repetitions of the main SNMP
    interface of the switch that sees it (SNMPv2c, port 161 without one), no credentials: (port, details)."""
    snmp = None
    for i in src.get('interfaces', []):
        if str(i.get('type')) == '2' and (snmp is None or str(i.get('main')) == '1'):
            snmp = i
    snmp = snmp or {'port': '161', 'details': {'version': 2, 'bulk': 1}}
    details = {k: v for k, v in snmp['details'].items() if k in ('version', 'bulk', 'max_repetitions')}
    if str(details.get('version')) == '3':
        details['securitylevel'] = 0   # noAuthNoPriv, no security name
    else:
        details['community'] = '{$SNMP_COMMUNITY}'
    return snmp['port'], details


def discovered_host(r, src, templateid):
    """The host created for a candidate r (host.create): not monitored, with the template, an SNMP interface at its
    management address (discovered_interface()), and the host groups, the proxy and the LinkLens macros (not the
    secret ones, DISCOVER_MACRO_RE) of the switch src that sees it. As Discovery::hostOf()."""
    port, details = discovered_interface(src)
    host = {
        'host': discovered_host_name(r['name'], r['ip']), 'status': 1,   # not monitored
        'groups': [{'groupid': g['groupid']} for g in src.get('hostgroups', [])],
        'interfaces': [{'type': 2, 'main': 1, 'useip': 1, 'ip': r['ip'], 'dns': '', 'port': port,
                        'details': details}],
        'templates': [{'templateid': templateid}],
        'macros': [{'macro': m['macro'], 'value': m['value'], 'description': m.get('description', '')}
                   for m in src.get('macros', [])
                   if str(m.get('type', '0')) == '0' and DISCOVER_MACRO_RE.match(m['macro'])],
        'monitored_by': src.get('monitored_by', '0'),
        'tags': [{'tag': 'linklens', 'value': 'discovered'}],
        'description': 'LinkLens: %s neighbor of %s (%s).' % (r['proto'], r['from'], r['from_port']),
    }
    if str(host['monitored_by']) == '1':
        host['proxyid'] = src['proxyid']
    elif str(host['monitored_by']) == '2':
        host['proxy_groupid'] = src['proxy_groupid']
    return host


def register(api, rows, dry_run=False):
    """Creates the candidates as disabled hosts without SNMP credentials, the first REGISTER_MAX of them (any device
    on a port can announce any number of neighbors; the rest is an error: the next run takes them); returns (created
    [{'hostid', 'name', 'ip', 'from'}], errors [text])."""
    created, errors = [], []
    if not rows:
        return created, errors
    more = len(rows) - REGISTER_MAX
    rows = rows[:REGISTER_MAX]
    template = api.call('template.get', {'output': ['templateid'], 'filter': {'host': [DISCOVER_TEMPLATE]}})
    if not template:
        raise SystemExit('template "%s" not found' % DISCOVER_TEMPLATE)
    sources = {h['hostid']: h for h in api.call('host.get', {
        'output': ['hostid', 'monitored_by', 'proxyid', 'proxy_groupid'],
        'hostids': sorted({r['from_hostid'] for r in rows}, key=int), 'selectHostGroups': ['groupid'],
        'selectInterfaces': ['type', 'main', 'useip', 'ip', 'dns', 'port', 'details'],
        'selectMacros': ['macro', 'value', 'type', 'description']})}
    for r in rows:
        host = discovered_host(r, sources.get(r['from_hostid'], {}), template[0]['templateid'])
        if dry_run:
            created.append({'hostid': None, 'name': host['host'], 'ip': r['ip'], 'from': r['from']})
            continue
        try:
            res = api.call('host.create', host)
        except RuntimeError as e:
            errors.append('%s: %s' % (r['ip'], e))
            continue
        created.append({'hostid': str(res['hostids'][0]), 'name': host['host'], 'ip': r['ip'], 'from': r['from']})
    if more > 0:
        errors.append('%d more devices are not registered: at most %d in one run (run it again, or narrow them '
                      'down with --match)' % (more, REGISTER_MAX))
    return created, errors


def cmd_discover(args, api=None):
    api = api or make_api(args)
    gids, hids = resolve_scope(api, args.group, args.host)
    # the neighbors looked up among the Zabbix hosts: no metric, no map
    model = LinkLensRepository(api).load(gids, hids, limit=args.limit, metrics=False, graph=False)
    warn_truncated(model)
    rows = discover(model)
    if args.match:
        rows = [r for r in rows if args.match.search(r['name']) or args.match.search(r['ip'])]
    out = [dict(r, caps=' '.join(r['caps'])) for r in rows]
    write_output(args, out, lambda fp: write_table_csv(out, fp, DISCOVER_COLUMNS))
    if not args.register:
        return 0
    created, errors = register(api, rows, dry_run=args.dry_run)
    for c in created:
        verb = 'would register' if args.dry_run else 'registered'
        print('%s %s (%s), seen from %s' % (verb, c['name'], c['ip'], c['from']), file=sys.stderr)
    if created:
        print('note: added as disabled hosts', file=sys.stderr)
    for e in errors:
        print('ERROR: ' + e, file=sys.stderr)
    return 1 if errors else 0


def regex(s):
    """argparse type: a regular expression."""
    try:
        return re.compile(s)
    except re.error as e:
        raise argparse.ArgumentTypeError('%r is not a regular expression: %s' % (s, e))


def _int_from(s, least):
    try:
        n = int(s)
    except ValueError:
        raise argparse.ArgumentTypeError('%r is not an integer' % s)
    if n < least:
        raise argparse.ArgumentTypeError('must be %d or more, not %d' % (least, n))
    return n


def non_negative_int(s):
    """argparse type: an integer >= 0 (--days: a period)."""
    return _int_from(s, 0)


def positive_int(s):
    """argparse type: an integer >= 1 (--limit: a number of hosts)."""
    return _int_from(s, 1)


def build_parser():
    ap = argparse.ArgumentParser(description='LinkLens for Zabbix CLI')
    ap.add_argument('--url', help='Zabbix frontend URL (env ZABBIX_URL)')
    ap.add_argument('--token', help='API token (prefer env ZABBIX_TOKEN: command line arguments are visible in ps)')
    ap.add_argument('--insecure', action='store_true', help='do not verify the TLS certificate of Zabbix')
    ap.add_argument('--lang', help='language of CSV headers / messages: any bundled locale (en, ja, de, fr, '
                                   'es, pt_BR, ru, zh_CN, zh_TW, ... - same codes as the Zabbix frontend) '
                                   '(default: $LINKLENS_LANG, then $LANG)')
    ap.add_argument('--locale-dir', help='directory with <lang>.json catalogs (default: auto-detect)')
    sub = ap.add_subparsers(dest='cmd', required=True)
    pro = load_pro()
    _find_parser(sub, '' if pro else ' (LinkLens Pro)')
    _discover_parser(sub)
    if pro:
        pro.add_parsers(sub)
    else:
        for name in PRO_COMMANDS:
            sub.add_parser(name, help='(LinkLens Pro)', add_help=False).set_defaults(func=pro_notice)
    return ap


# ---- options shared by the commands
def scope_args(p):
    p.add_argument('-g', '--group', action='append', help='host group name (repeatable)')
    p.add_argument('-H', '--host', action='append', help='host technical name (repeatable)')


def output_arg(p):
    p.add_argument('-o', '--output', help='file (default stdout)')


def limit_arg(p):
    p.add_argument('--limit', type=positive_int, default=GRAPH_LIMIT,
                   help='max hosts to load (default %d)' % GRAPH_LIMIT)


# ---- the commands (those of LinkLens Pro: add_parsers() of linklens_pro.py)
def _find_parser(sub, pro):
    """pro: " (LinkLens Pro)" after the help of --history in the free edition."""
    p = sub.add_parser('find', help='where a device is connected: the switch port of a MAC address (or a part of '
                                    'it), an IPv4 address, a Zabbix host name (template 7.0-9+) or an LLDP / CDP '
                                    'neighbor')
    p.add_argument('query', help='MAC address (any notation, or 6+ hex digits of it), IPv4 address (or its start: '
                                 '"10.1."), or a part of a Zabbix host name or of the system name of an LLDP / CDP '
                                 'neighbor')
    scope_args(p)
    p.add_argument('--history', action='store_true',
                   help='the ports the MAC address was on before, from the history of the MAC address tables' + pro)
    p.add_argument('--days', type=non_negative_int, default=7, help='period of --history in days (default 7)')
    limit_arg(p)
    output_arg(p)
    p.set_defaults(func=cmd_find)


def _discover_parser(sub):
    p = sub.add_parser('discover', help='LLDP / CDP neighbors that work as a switch or router (no IP phones) and are '
                                        'not hosts in Zabbix; '
                                        '--register adds them as hosts with the template')
    scope_args(p)
    p.add_argument('--register', action='store_true',
                   help='add them as disabled hosts, with the template, host groups and proxy of the host that '
                        'sees them')
    p.add_argument('--match', metavar='REGEX', type=regex, help='only neighbors whose name or address matches')
    p.add_argument('--dry-run', action='store_true', help='with --register: only say what would be created')
    limit_arg(p)
    output_arg(p)
    p.set_defaults(func=cmd_discover)


def main(argv=None):
    parser = build_parser()
    # a Pro command of the free edition has no options of its own: its arguments are read as unknown ones
    args, unknown = parser.parse_known_args(argv)
    if unknown and args.func is not pro_notice:
        parser.error('unrecognized arguments: ' + ' '.join(unknown))
    I18n.load(args.locale_dir)
    I18n.set_lang(args.lang)
    try:
        return args.func(args)
    except (RuntimeError, OSError) as e:  # Zabbix API errors, connection / HTTP errors (requests), files
        print('ERROR: %s' % e, file=sys.stderr)
        return 1


if __name__ == '__main__':
    # linklens_pro.py imports this module by name: let it share this instance (language, catalogs) instead of a copy
    sys.modules.setdefault('linklens_cli', sys.modules[__name__])
    sys.exit(main())
