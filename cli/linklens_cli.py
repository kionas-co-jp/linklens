#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""
LinkLens for Zabbix - CLI (cron / batch)

  find      the switch port where a MAC address / IP address / Zabbix host is connected
  path      the path between two IPv4 addresses through the routers / L3 switches
  discover  network devices not in Zabbix (LLDP / CDP neighbors); --register adds them as disabled hosts

The commands maps, csv, snapshot, diff, history, unused, work and netbox, and find --history, are LinkLens Pro: they
and their options are in linklens_pro.py next to this file (Pro edition only). The free edition knows their names:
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
import hashlib
import json
import math
import os
import re
import sys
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
ROUTES_KEY_PREFIX = 'linklens.routes['        # routing table
DUPLEX = {2: 'half', 3: 'full'}
STP = {2: 'blocking', 3: 'listening', 4: 'learning', 5: 'forwarding', 6: 'broken'}
POE = {1: 'disabled', 2: 'searching', 3: 'delivering', 4: 'fault', 5: 'test', 6: 'fault'}
HUB = {0: 'unknown', 1: 'up', 2: 'down'}
HUB_MAX = 64    # ports of a built-in switching hub (template/src/portx.js)
TAG_MAX = 16384             # characters of the tagged VLANs of a port detail (as PortDetails::TAG_MAX)
NAME_BATCH = 100            # neighbor names per host.get (as LinkLensRepository::NAME_BATCH)
OSPF_STATES = {1: 'down', 2: 'attempt', 3: 'init', 4: 'two-way', 5: 'exchange start', 6: 'exchange', 7: 'loading',
               8: 'full'}
BGP_STATES = {1: 'idle', 2: 'connect', 3: 'active', 4: 'open sent', 5: 'open confirm', 6: 'established'}
PEERS_MAX = 20                               # routing neighbors not in Zabbix listed per device in the L3 view
ROUTE_PROTOCOLS = {2: 'connected', 3: 'static', 8: 'RIP', 9: 'IS-IS', 13: 'OSPF', 14: 'BGP', 16: 'EIGRP'}
PATH_HOPS_MAX = 32
FIND_RESULT_MAX = 100                        # addresses listed by find at most
FIND_OTHERS_MAX = 5                          # other ports listed per address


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
            with open(os.path.join(d, f), encoding='utf-8') as fp:
                data = json.load(fp)
            cls.catalogs.setdefault(data.get('lang', f[:-5]), data)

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
    def __init__(self, url, token, verify=True, timeout=60):
        try:
            import requests  # imported lazily so diff works without requests
        except ImportError:
            raise SystemExit('the Python module "requests" is required: install python3-requests (dnf / apt) or '
                             'run pip3 install requests')
        self._s = requests.Session()
        self._s.verify = verify
        self.url = url.rstrip('/') + ('' if url.endswith('api_jsonrpc.php') else '/api_jsonrpc.php')
        self.token = token
        self.timeout = timeout
        self._id = 0

    def call(self, method, params):
        self._id += 1
        headers = {'Content-Type': 'application/json-rpc'}
        if method != 'apiinfo.version':  # Zabbix 7.0 rejects apiinfo.version with an authorization header
            headers['Authorization'] = 'Bearer ' + self.token
        r = self._s.post(self.url, json={'jsonrpc': '2.0', 'method': method, 'params': params, 'id': self._id},
                         headers=headers, timeout=self.timeout)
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


def _load_json(text):
    """The JSON object of an item value (the template stores objects), None for anything else."""
    try:
        js = json.loads(text or '')
    except ValueError:
        return None
    return js if isinstance(js, dict) else None


# --------------------------------------------------------------------------------------------
# A port table (or a part) with the types the CLI expects: the item value can also be written by others (a trapper
# item, history.push, an older template). As LinkLensRepository::cleanTable().
# --------------------------------------------------------------------------------------------
PORT_TEXT = ('name', 'descr', 'alias', 'mac', 'tagged_vlans', 'nbr_label')
NBR_TEXT = ('sysname', 'chassis_id', 'port_id', 'port_desc', 'sys_desc', 'mgmt_ip', 'proto')


def _text(v):
    return '' if v is None or isinstance(v, (dict, list)) else (str(int(v)) if isinstance(v, bool) else str(v))


def _int_or_none(v):
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, int):
        return v
    try:
        f = float(v) if isinstance(v, (float, str)) else None
    except ValueError:
        return None
    return int(f) if f is not None and math.isfinite(f) else None


def _plain(v):
    """A value of a field that is neither a text nor a list: a number (numbers in text as numbers), else None."""
    if v is None or isinstance(v, (bool, int, float)):
        return int(v) if isinstance(v, bool) else v
    if isinstance(v, str):
        n = _int_or_none(v)
        return n if n is not None else v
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
        if k == 'nbrs':
            continue
        if k in PORT_TEXT:
            out[k] = None if v is None and k == 'tagged_vlans' else _text(v)
        elif not isinstance(v, (dict, list)):
            out[k] = _plain(v)
    out.update(ifindex=ifindex, name=out.get('name', ''))
    out['nbrs'] = [clean_neighbor(n) for n in (port.get('nbrs') if isinstance(port.get('nbrs'), list) else [])
                   if isinstance(n, dict)]
    return out


def clean_neighbor(nbr):
    out = {}
    for k, v in nbr.items():
        if k in NBR_TEXT:
            if v is not None:
                out[k] = _text(v)
        elif k == 'caps':
            out['caps'] = [c for c in (v if isinstance(v, list) else []) if isinstance(c, str)]
        elif not isinstance(v, (dict, list)):
            out[k] = _plain(v)
    out.setdefault('caps', [])
    return out


def short_name(s):
    s = str(s or '').strip().lower()
    if re.match(r'^\d+\.\d+\.\d+\.\d+$', s):
        return s
    return s.split('.')[0]


def fnum(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


# --------------------------------------------------------------------------------------------
# last values of many items: item.get reads the last value of each item with an SQL query of its own (seconds for
# thousands of ports); history.get reads them in chunks. As trafficLastValues() of LinkLensRepository.php.
# --------------------------------------------------------------------------------------------
TIME_UNITS = {'s': 1, 'm': 60, 'h': 3600, 'd': 86400, 'w': 604800}
USER_MACRO_RE = re.compile(r'^\{\$[A-Z0-9_.]+\}$')
HISTORY_CHUNK = 2000            # items per history.get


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
    macros resolved. Hosts with flexible or scheduling intervals are left out. As updateIntervals() of the module."""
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
                                              'time_from': max(now - 2 * sec, now - 86400 + 1)}):
                cur = last.get(r['itemid'])
                if cur is None or (int(r['clock']), int(r['ns'])) > (int(cur['clock']), int(cur['ns'])):
                    last[r['itemid']] = r
    missing = [it['itemid'] for it in items if it['itemid'] not in last]
    fallback = {}
    for k in range(0, len(missing), 5000):
        for it in api.call('item.get', {'output': ['itemid', 'lastvalue', 'lastclock'],
                                        'itemids': missing[k:k + 5000]}):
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
class LinkLensRepository:
    def __init__(self, api):
        self.api = api

    def load(self, groupids=None, hostids=None, limit=1000):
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
        if not hids:
            return {'generated': int(dt.datetime.now().timestamp()), 'hosts': [], 'nodes': [], 'links': []}

        tables = self._port_tables(hids)
        hosts = {h['hostid']: h for h in self.api.call('host.get', {
            'output': ['hostid', 'host', 'name', 'maintenance_status'], 'hostids': hids,
            'selectInterfaces': ['ip', 'dns', 'useip', 'main', 'type']})}
        mindex = self._metric_index(hids)
        tindex = self._link_down_triggers(hids)
        details = port_details(self.api, sorted(tables, key=int))

        out_hosts = {}
        for it in sorted(port_items, key=lambda i: hosts.get(i['hostid'], {}).get('name', '').lower()):
            h = hosts.get(it['hostid'])
            if h:
                out_hosts[h['hostid']] = self._host_entry(h, tables.get(h['hostid']), mindex.get(h['hostid'], {}),
                                                          tindex.get(h['hostid'], {}), details.get(h['hostid']))

        self._attach_fdb(out_hosts)
        for h in out_hosts.values():
            h['vlans'] = host_vlans(h['ports'])
        self._resolve_neighbors(out_hosts)
        nodes, links = self._build_graph(out_hosts)
        self._mac_devices(out_hosts, nodes, links, self._arp_table(hids))
        return {'generated': int(dt.datetime.now().timestamp()), 'hosts': list(out_hosts.values()),
                'nodes': list(nodes.values()), 'links': list(links.values()),
                'l3': l3_graph(out_hosts, nodes, links.values(), self._ip_addresses(hids),
                               routing_neighbors(self.api, hids)),
                'truncated': truncated, 'limit': limit}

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
                index.setdefault(t['hosts'][0]['hostid'], {})[int(idx)] = t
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
                 'device': None, 'ports': [], 'error': None}
        if table is None:
            entry['error'] = 'no data'
            return entry
        entry['local'] = table.get('local') or {}
        entry['lldp_unmapped'] = table.get('lldp_unmapped', 0)
        entry['device'] = (details or {}).get('device')
        if details and details['vlans'] and isinstance(entry['local'], dict) and not entry['local'].get('vlans'):
            entry['local'] = dict(entry['local'], vlans=details['vlans'])
        dports = (details or {}).get('ports', {})
        entry['ports'] = [cls._entry_port(apply_details(p, dports[int(p['ifindex'])]) if int(p['ifindex']) in dports
                                          else p, metrics.get(int(p['ifindex']), {}), triggers.get(int(p['ifindex'])))
                          for p in table['ports']]
        return entry

    @staticmethod
    def _entry_port(p, items, trig):
        """Port of the port table with its metrics (traffic, utilization, errors); state and speed (bps) from the port
        table."""
        def mv(k):
            return fnum(items[k]['lastvalue']) if k in items and int(items[k].get('lastclock') or 0) > 0 else None

        port = dict(p)
        port.update({
            'speed': (p.get('speed') or 0) * 1000000,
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
                if isinstance(mac, str) and isinstance(ip, str):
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
        add_mac_devices(places, nodes, links, arp, by_ip, names)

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
            count = int((hp.get(0) or {}).get('parts') or 0)
            if count < 1 or any(k not in hp or int(hp[k].get('parts') or 0) != count for k in range(count)):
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
        (LinkLensRepository::resolveNeighbors()). Sets hostid / host_name / host_tech / node of each neighbor."""
        chassis = {h['local']['chassis_id'].lower(): h['hostid'] for h in out_hosts.values()
                   if (h.get('local') or {}).get('chassis_id')}
        names = {short_name(n['sysname']) for _, _, n in _neighbors(out_hosts) if n.get('sysname')}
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
            if hid and hid != h['hostid']:
                src = out_hosts.get(hid) or extra_hosts.get(hid) or {}
                n['hostid'] = hid
                n['host_name'] = src.get('name', '')
                n['host_tech'] = src.get('host', '')
                n['node'] = 'h:' + hid
            else:
                n['node'] = ext_node_id(n)

    def _hosts_by_name(self, names):
        """Hosts whose host name / visible name is one of names (short_name(): "sw01" is also "SW01.example.com"):
        ({name: hostid}, {hostid: host}). Searched by the start of the names, NAME_BATCH names at a time and without
        a limit (a short name can start the names of many hosts); only the hosts whose short name is one of names are
        kept. The lowest hostid first for the same name. An empty name (sysName of blanks or dots only, such as ".")
        is left out: Zabbix ignores an empty search, so a host.get with only that one would return every host. As
        LinkLensRepository::hostsByName()."""
        by_name, hosts = {}, {}
        names = sorted(n for n in set(names) if n)
        for k in range(0, len(names), NAME_BATCH):
            chunk = names[k:k + NAME_BATCH]
            wanted = set(chunk)
            for f in self.api.call('host.get', {
                    'output': ['hostid', 'host', 'name'], 'search': {'host': chunk, 'name': chunk},
                    'startSearch': True, 'searchByAny': True, 'sortfield': 'hostid'}):
                if short_name(f['host']) in wanted or short_name(f['name']) in wanted:
                    hosts[f['hostid']] = f
        for f in sorted(hosts.values(), key=lambda h: int(h['hostid'])):
            for key in (f['host'], f['name']):
                by_name.setdefault(key.lower(), f['hostid'])
                by_name.setdefault(short_name(key), f['hostid'])
        return by_name, hosts

    def _hosts_by_ip(self, ips):
        """Hosts with an interface with one of the IP addresses: {ip: hostid} (the first interface)."""
        by_ip = {}
        if ips:
            for i in self.api.call('hostinterface.get', {'output': ['hostid', 'ip'], 'filter': {'ip': sorted(ips)}}):
                by_ip.setdefault(i['ip'], i['hostid'])
        return by_ip

    @staticmethod
    def _find_remote_port(out_hosts, local_host, local_port, n):
        rh = out_hosts.get(n.get('hostid'))
        if not rh:
            return None
        keys = {norm(n.get('port_id')), norm(n.get('port_desc'))} - {''}
        for rp in rh['ports']:
            if keys & {norm(rp.get('name')), norm(rp.get('descr')), norm(rp.get('mac'))}:
                return rp
        # reverse: the remote port that sees us on local_port
        lk = {norm(local_port.get('name')), norm(local_port.get('descr')), norm(local_port.get('mac'))} - {''}
        for rp in rh['ports']:
            for rn in rp.get('nbrs', []):
                if rn.get('hostid') == local_host['hostid'] and \
                        lk & {norm(rn.get('port_id')), norm(rn.get('port_desc'))}:
                    return rp
        # last resort: a locally assigned port ID that is the remote ifIndex (Junos sends "515" by default)
        pid = str(n.get('port_id') or '')
        if n.get('port_subtype') == 7 and re.fullmatch(r'[0-9]+', pid):
            for rp in rh['ports']:
                if str(rp.get('ifindex')) == pid:
                    return rp
        return None

    def _build_graph(self, out_hosts):
        """Nodes (hosts and their neighbors) and links (one per pair of ports, either way round) of the map."""
        nodes = {'h:' + h['hostid']: {'id': 'h:' + h['hostid'], 'kind': 'host', 'hostid': h['hostid'],
                                      'host': h['host'], 'label': h['name'], 'ip': h.get('ip'), 'in_scope': True}
                 for h in out_hosts.values()}
        links, seen_caps = {}, {}
        for h, p, n in _neighbors(out_hosts):
            if n['node'] not in nodes:
                nodes[n['node']] = _neighbor_node(n)
            seen_caps.setdefault(n['node'], set()).update(n.get('caps') or [])
            rp = self._find_remote_port(out_hosts, h, p, n)
            key = _link_key(h, p, n, rp)
            if key not in links:
                links[key] = _link(key, h, p, n, rp)
        # a Zabbix host: the capabilities its neighbors see it advertise (a router gets the router icon on the map)
        for nid, node in nodes.items():
            if node['kind'] == 'host' and seen_caps.get(nid):
                node['caps'] = sorted(seen_caps[nid])
        return nodes, links


def _neighbors(hosts):
    """Every LLDP neighbor of the hosts ({hostid: entry}): (host, port, neighbor), in host and port order."""
    for h in hosts.values():
        for p in h['ports']:
            for n in p.get('nbrs', []):
                yield h, p, n


def _match_neighbor(n, chassis, by_name, by_ip):
    """Hostid of the Zabbix host of a neighbor: by chassis ID, then host name / visible name, then management IP."""
    hid = chassis.get((n.get('chassis_id') or '').lower())
    if not hid and n.get('sysname'):
        hid = by_name.get(n['sysname'].lower()) or by_name.get(short_name(n['sysname']))
    if not hid and n.get('mgmt_ip'):
        hid = by_ip.get(n['mgmt_ip'])
    return hid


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
            'proto': n.get('proto') or 'lldp'}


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
    ("Po1", or "Po1 / ae0" when the ends name it differently) and "stp" ('blocking' when an end does not forward).
    As LinkLensRepository::linkDetails()."""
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
    return out


# ---- port details (template 7.0-11): as lib/PortDetails.php
def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _is_digits(s):
    """A text of the digits 0-9 only, as PHP's ctype_digit() (str.isdigit() also takes digits such as "²", which
    int() refuses)."""
    return re.fullmatch(r'[0-9]+', str(s)) is not None


def detail_fields(raw):
    """A port of one of the detail items as port fields (only those it has): lag, duplex ('half' / 'full'), stp,
    poe ({'status', 'class', 'watts'}), rx_dbm / tx_dbm, xcvr (the transceiver, template 7.0-12), hub (the link
    states of the ports of a built-in switching hub: Yamaha RTX, template 7.0-13) and pvid / tagged_vlans (Cisco).
    As PortDetails::fields()."""
    out = {}
    if isinstance(raw.get('lag'), str) and raw['lag'] != '':
        out['lag'] = raw['lag'][:64]
    if _is_int(raw.get('dx')) and raw['dx'] in DUPLEX:
        out['duplex'] = DUPLEX[raw['dx']]
    if _is_int(raw.get('stp')) and raw['stp'] in STP:
        out['stp'] = STP[raw['stp']]
    poe = raw.get('poe')
    if isinstance(poe, list) and poe and _is_int(poe[0]) and poe[0] in POE:
        cls = poe[1] if len(poe) > 1 else None
        watts = poe[2] if len(poe) > 2 else None
        out['poe'] = {'status': POE[poe[0]], 'class': cls if _is_int(cls) and 0 <= cls <= 8 else None,
                      'watts': round(watts, 1) if _is_num(watts) and 0 < watts < 1000 else None}
    for src, dst in (('rx', 'rx_dbm'), ('tx', 'tx_dbm')):
        v = raw.get(src)
        if _is_num(v) and -60 <= v <= 30:
            out[dst] = round(v, 1)
    if isinstance(raw.get('x'), str):
        x = re.sub(r'[\x00-\x1f\x7f]+', ' ', raw['x'])[:40].strip()
        if x:
            out['xcvr'] = x
    hub = raw.get('hub')
    if isinstance(hub, list) and 2 <= len(hub) <= HUB_MAX:
        out['hub'] = [HUB[h] if _is_int(h) and h in HUB else 'unknown' for h in hub]
    if _is_int(raw.get('pvid')) and 1 <= raw['pvid'] <= VLAN_MAX:
        out['pvid'] = raw['pvid']
    if isinstance(raw.get('tag'), str) and len(raw['tag']) <= TAG_MAX and re.fullmatch(r'[\d,\- ]*', raw['tag']):
        out['tagged_vlans'] = raw['tag']
    return out


def device_fields(raw):
    """The device of linklens.device (template/src/device.js), None when it says nothing: model, name, members,
    serial, version, descr. As PortDetails::device()."""
    def text(k, n):
        return raw[k].strip()[:n] if isinstance(raw.get(k), str) else ''
    out = {'model': text('model', 64), 'name': text('name', 80),
           'members': min(raw['members'], 999) if _is_int(raw.get('members')) and raw['members'] > 1 else 1,
           'serial': text('serial', 200), 'version': text('version', 64), 'descr': text('descr', 200)}
    return None if out['model'] == '' and out['descr'] == '' else out


def port_details(api, hids):
    """The details of the hosts' ports: {hostid: {'ports': {ifIndex: fields}, 'vlans': {VLAN ID: name}}}, and
    'device' (device_fields()) when the host has it. As PortDetails::tables()."""
    out = {}
    if not hids:
        return out
    items = api.call('item.get', {'output': ['hostid', 'key_', 'lastvalue', 'lastclock'], 'hostids': hids,
                                  'filter': {'key_': list(DETAIL_KEYS) + [DEVICE_KEY, SERIAL_KEY]}, 'monitored': True})
    serials = {}
    for it in items:
        if it['key_'] not in (DEVICE_KEY, SERIAL_KEY) or int(it.get('lastclock') or 0) <= 0:
            continue
        js = _load_json(it.get('lastvalue'))
        if it['key_'] == SERIAL_KEY:
            if isinstance(js, dict) and isinstance(js.get('serial'), str) and js['serial'].strip():
                serials[it['hostid']] = js['serial'].strip()[:200]
            continue
        device = device_fields(js) if isinstance(js, dict) else None
        if device:
            out.setdefault(it['hostid'], {'ports': {}, 'vlans': {}})['device'] = device
    # the serial number of its own item, else the one of linklens.device (a template before 7.0-13)
    for hostid, serial in serials.items():
        if out.get(hostid, {}).get('device'):
            out[hostid]['device']['serial'] = serial
    for it in sorted((i for i in items if i['key_'] in DETAIL_KEYS), key=lambda i: DETAIL_KEYS.index(i['key_'])):
        js = _load_json(it.get('lastvalue'))
        if js is None or not isinstance(js.get('ports'), dict) or int(it.get('lastclock') or 0) <= 0:
            continue
        host = out.setdefault(it['hostid'], {'ports': {}, 'vlans': {}})
        for ifindex, raw in js['ports'].items():
            if isinstance(raw, dict) and _is_digits(ifindex):
                host['ports'][int(ifindex)] = dict(host['ports'].get(int(ifindex), {}), **detail_fields(raw))
        for vid, name in (js.get('vlans') if isinstance(js.get('vlans'), dict) else {}).items():
            if _is_digits(vid) and isinstance(name, str) and name != '':
                host['vlans'][str(vid)] = name[:32]
    return out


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


# ---- routing neighbors, routing tables, the path between two addresses (template 7.0-11)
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
    owner = {}
    for hid in addrs:
        for _, ip, _ in addrs[hid]:
            owner.setdefault(ip, 'h:' + hid)
    for nid, n in nodes.items():
        if (n.get('ip') or '') != '' and not n.get('inferred'):
            owner.setdefault(n['ip'], nid)
    adj = {}
    for hid in sorted(routing, key=int):
        r, a = routing[hid], 'h:' + hid
        if a not in nodes:
            continue
        peers = []
        for proto, states in (('ospf', OSPF_STATES), ('bgp', BGP_STATES)):
            for row in r[proto]:
                state = states.get(row[2], 'unknown')
                up = row[2] in (4, 8) if proto == 'ospf' else row[2] == 6
                b = owner.get(row[0])
                if b is None or b == a or b not in nodes:
                    peer = {'proto': proto, 'ip': row[0], 'state': state, 'up': up}
                    peer['as' if proto == 'bgp' else 'rid'] = row[1]
                    peers.append(peer)
                    continue
                pair = sorted([a, b])
                key = 'rt|%s|%s' % (proto, '|'.join(pair))
                link = adj.get(key)
                if link is None:
                    link = adj[key] = {
                        'id': key, 'a': pair[0], 'b': pair[1], 'cidr': '', 'proto': proto, 'state': state, 'up': up,
                        'a_ip': '', 'b_ip': '', 'a_port': '', 'b_port': '', 'a_ifindex': None, 'b_ifindex': None,
                        'a_hostid': nodes[pair[0]].get('hostid'), 'b_hostid': nodes[pair[1]].get('hostid')}
                elif not up and link['up']:
                    link['up'], link['state'] = False, state
                link['a_ip' if b == pair[0] else 'b_ip'] = row[0]  # the address of the neighbor: one of the other end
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


def route_tables(api, hids):
    """Routing tables of the hosts (linklens.routes[*]): {hostid: {'r': [[next hop, ifIndex, protocol, type,
    [prefix, ...]], ...], 'trunc': routes left out}}. As L3Topology::routeTables()."""
    out = {}
    if not hids:
        return out
    for it in api.call('item.get', {'output': ['hostid', 'key_', 'lastvalue', 'lastclock'], 'hostids': hids,
                                    'search': {'key_': ROUTES_KEY_PREFIX}, 'startSearch': True, 'monitored': True}):
        js = _load_json(it.get('lastvalue'))
        if js is None or not isinstance(js.get('r'), list) or int(it.get('lastclock') or 0) <= 0:
            continue
        groups = [[g[0], g[1], g[2], g[3], [x for x in g[4] if isinstance(x, str)]] for g in js['r']
                  if isinstance(g, list) and len(g) == 5 and isinstance(g[0], str) and _is_int(g[1])
                  and _is_int(g[2]) and _is_int(g[3]) and isinstance(g[4], list)]
        out[it['hostid']] = {'r': groups, 'trunc': js['trunc'] if _is_int(js.get('trunc')) else 0}
    return out


def _network(ip, plen):
    """The network of an address (a number, ip_num()) with the prefix length plen."""
    return 0 if plen == 0 else ip & ((0xffffffff << (32 - plen)) & 0xffffffff)


class PathTrace:
    """The path between two IPv4 addresses through the routers / L3 switches: from the device with an interface in
    the network of the source, device by device along the longest matching route; the path stops at a device without
    a routing table in Zabbix (status "no_table"). As PathTrace of the module (lib/PathTrace.php), where the fields
    are described. addrs: {hostid: [[ifIndex, address, prefix length]]}, routes: route_tables()."""

    def __init__(self, addrs, routes):
        self.routes = routes
        self.owner = {}    # address: (hostid, ifIndex), of the lowest hostid
        self.subnets = {}  # hostid: [(network, prefix length, ifIndex, address)] (/1 to /31)
        self.sorted = {}   # hostid: routes, longest first: [(network, prefix length, group index)]
        for hid in sorted(addrs, key=int):
            for ifindex, ip, plen in addrs[hid]:
                self.owner.setdefault(ip, (hid, ifindex))
                if 1 <= plen <= 31:
                    self.subnets.setdefault(hid, []).append((_network(ip_num(ip), plen), plen, ifindex, ip))

    def connected(self, hid, ip):
        """The interface of a host in whose subnet ip is: (network, prefix length, ifIndex, address), the longest."""
        best = None
        for s in self.subnets.get(hid, []):
            if _network(ip, s[1]) == s[0] and (best is None or s[1] > best[1]):
                best = s
        return best

    def route(self, hid, ip):
        """The longest matching route of a host to ip: (next hop, ifIndex, protocol, type, prefix, routes as long)."""
        if hid not in self.sorted:
            lst = []
            for g, group in enumerate(self.routes[hid]['r']):
                for prefix in group[4]:
                    net, _, plen = prefix.partition('/')
                    if ip_num(net) is not None and _is_digits(plen) and int(plen) <= 32:
                        lst.append((ip_num(net), int(plen), g))
            self.sorted[hid] = sorted(lst, key=lambda x: (-x[1], x[2]))
        found, same = None, 0
        for net, plen, g in self.sorted[hid]:
            if found is not None and plen < found[1]:
                break
            if _network(ip, plen) == net:
                found = found or (net, plen, g)
                same += 1
        if found is None:
            return None
        group = self.routes[hid]['r'][found[2]]
        return group[0], group[1], group[2], group[3], '%s/%d' % (num_ip(found[0]), found[1]), same

    def trace(self, src, dst):
        """{'status': 'ok' | 'no_source' | 'no_route' | 'no_table' | 'unmonitored' | 'blackhole' | 'loop',
        'hops': [...], 'gateways', 'next'} of the path from src to dst."""
        out = {'status': 'ok', 'hops': [], 'gateways': 1, 'next': ''}
        start = self.owner.get(src)
        if start is None:
            start, out['gateways'] = self.gateway(ip_num(src))
        if start is None:
            out['status'] = 'no_source'
            return out
        hostid, in_if = start
        in_ip, seen = '', set()
        while True:
            if hostid in seen or len(out['hops']) >= PATH_HOPS_MAX:
                out['status'] = 'loop'
                break
            seen.add(hostid)
            hop, status, nxt = self.forward(hostid, in_if, in_ip, dst)
            out['hops'].append(hop)
            if nxt is None:
                out['status'], out['next'] = status, hop['next'] if status == 'unmonitored' else ''
                break
            hostid, in_if = nxt
            in_ip = hop['next']
        return out

    def gateway(self, ip):
        """(hostid, ifIndex) of the device a path from ip starts at when no device has that address: of those with an
        interface in its network, the one in the longest network, then one with a routing table, then the one with the
        lowest address; None when there is none. With how many devices are in that network."""
        cands = []
        for hid in self.subnets:
            c = self.connected(hid, ip)
            if c is not None:
                cands.append((-c[1], hid not in self.routes, ip_num(c[3]), hid, c[2]))
        if not cands:
            return None, 1
        cands.sort()
        return (cands[0][3], cands[0][4]), len([c for c in cands if c[0] == cands[0][0]])

    def forward(self, hostid, in_if, in_ip, dst):
        """One device of the path to dst, reached on in_if from in_ip ('' on the first): (its hop, status of the path
        when it ends there, the next device (hostid, ifIndex) or None when the path ends there)."""
        d = ip_num(dst)
        hop = {'hostid': hostid, 'in_ifindex': in_if, 'in_ip': in_ip, 'out_ifindex': None, 'next': '', 'prefix': '',
               'proto': '', 'via': 'local', 'ecmp': 1, 'partial': False}
        if self.owner.get(dst, (None,))[0] == hostid:
            return hop, 'ok', None
        c = self.connected(hostid, d)
        if c is not None:
            hop.update({'out_ifindex': c[2], 'prefix': '%s/%d' % (num_ip(c[0]), c[1]), 'proto': 'connected',
                        'via': 'connected'})
            return hop, 'ok', None
        if hostid not in self.routes:
            return hop, 'no_table', None
        hop['partial'] = self.routes[hostid]['trunc'] > 0
        r = self.route(hostid, d)
        if r is None:
            return hop, 'no_route', None
        hop.update({'out_ifindex': r[1] or None, 'next': r[0], 'prefix': r[4],
                    'proto': ROUTE_PROTOCOLS.get(r[2], str(r[2])), 'via': 'connected' if r[0] == '' else 'route',
                    'ecmp': r[5]})
        if r[3] in (2, 5):  # route type reject / blackhole
            return hop, 'blackhole', None
        if r[0] == '':  # the destination is in a network of the interface of the route
            return hop, 'ok', None
        nxt = self.owner.get(r[0])
        if nxt is None:
            return hop, 'unmonitored', None
        if hop['out_ifindex'] is None:  # a recursive route (ifIndex 0): the interface towards the next hop
            via = self.connected(hostid, ip_num(r[0]))
            hop['out_ifindex'] = via[2] if via else None
        return hop, 'ok', nxt


def trace_path(addrs, routes, src, dst):
    """The path from src to dst (IPv4 addresses): PathTrace(addrs, routes).trace(src, dst)."""
    return PathTrace(addrs, routes).trace(src, dst)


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
    _neighbor_rows(api, hosts, hids, kind, value, name_ips, out)
    return out


def _address_rows(api, hosts, hits, arp, out):
    """The rows of the addresses found (hits of _listing_ports()) in out['results'], by IP address
    (EndpointFinder::addressRows())."""
    ports = {hid: {int(p['ifindex']): p for p in hosts[hid]['ports']}
             for hid in {h for places in hits.values() for h, _, _ in places}}
    ip_hosts = _hosts_of_addresses(api, sorted({arp[m] for m in hits if arp.get(m)}))
    for mac, places in hits.items():
        ip = arp.get(mac, '')
        row = {'mac': fmt_mac(mac), 'ip': ip, 'host': ip_hosts.get(ip)}
        row.update(_places_row(mac, places, ports, hosts))
        out['results'].append(row)
    out['results'].sort(key=lambda r: (r['ip'] == '', ip_num(r['ip']) or 0, r['mac']))


def _neighbor_rows(api, hosts, hids, kind, value, name_ips, out):
    """The ports with an LLDP / CDP neighbor that matches the search in out['neighbors'] (at most FIND_RESULT_MAX,
    out['nbr_truncated'] when more), the neighbors gone through in out['nbrs'] (EndpointFinder::neighborRows())."""
    rows = []
    for hid in hids:
        for p in sorted((p for p in hosts[hid].get('ports', []) if p.get('nbrs')), key=lambda p: int(p['ifindex'])):
            for n in p['nbrs']:
                out['nbrs'] += 1
                if not neighbor_matches(n, kind, value, name_ips):
                    continue
                if len(rows) >= FIND_RESULT_MAX:
                    out['nbr_truncated'] = True
                    continue
                rows.append({'hostid': str(hid), 'switch': hosts[hid]['name'], 'ifindex': int(p['ifindex']),
                             'port': str(p.get('name', '')), 'alias': p.get('alias') or '',
                             'name': n.get('sysname') or '', 'chassis_id': n.get('chassis_id') or '',
                             'port_id': n.get('port_id') or '', 'port_desc': n.get('port_desc') or '',
                             'ip': n.get('mgmt_ip') or '', 'proto': n.get('proto') or 'lldp'})
    ip_hosts = _hosts_of_addresses(api, sorted({r['ip'] for r in rows if r['ip']}))
    for r in rows:
        r['host'] = ip_hosts.get(r['ip'])
    out['neighbors'] = rows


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
    for hid in sorted(tables, key=int):
        for ifindex, entry in tables[hid].items():
            f = fdb_entry(entry)
            for mac in (f or {}).get('macs', []):
                if (mac not in wanted) if wanted is not None else not mac_has_part(mac, part):
                    continue
                if mac not in hits and len(hits) >= FIND_RESULT_MAX:
                    out['truncated'] = True
                    continue
                hits.setdefault(mac, []).append((hid, _php_int(ifindex), f['n']))
    return hits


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
            lo = max(1, int(m.group(1)))
            hi = min(int(m.group(2) or m.group(1)), VLAN_MAX)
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
    """A scalar as PHP's (int) reads it (leading digits of a text, else 0); None when it is not a scalar."""
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return int(v) if v == v and abs(v) != float('inf') else 0
    if isinstance(v, str):
        m = re.match(r'\s*([+-]?[0-9]+)', v)
        return int(m.group(1)) if m else 0
    return None


def ip_num(s):
    """An IPv4 address as a number, None when it is not one."""
    m = re.fullmatch(r'(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})', str(s or ''))
    if not m or any(int(x) > 255 for x in m.groups()):
        return None
    a, b, c, d = (int(x) for x in m.groups())
    return (a << 24) | (b << 16) | (c << 8) | d


def num_ip(n):
    return '.'.join(str(n >> sh & 255) for sh in (24, 16, 8, 0))


def interface_vlan(name):
    """VLAN ID in the name of a VLAN interface (Vlan10, Vl10, Vlanif10, Vlan-interface10, irb.10, ve 10, BVI10)."""
    m = re.fullmatch(r'(?:vlan(?:if|-interface)?|vl|irb|ve|bvi)[\s.\-]*(\d{1,4})', str(name or '').strip(), re.I)
    return int(m.group(1)) if m and 1 <= int(m.group(1)) <= 4094 else None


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
            _l3_add_subnet(cidr + place, cidr, e['len'], members, len(groups) > 1, nodes, out_nodes, out_links)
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


def _l3_add_subnet(key, cidr, plen, members, reused, nodes, out_nodes, out_links):
    """The subnet key (cidr of one place) with its members: a line between the two devices of a /30 or /31, else a
    subnet node ("net:<key>", with the VLAN most of its VLAN interfaces are in) and a line from each member to it
    (L3Topology::addSubnet())."""
    def end(i, m):
        return {'hostid': nodes[i].get('hostid'), 'ifindex': m['ifindex'], 'port': m['port'], 'ip': ', '.join(m['ips'])}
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
    """A MAC address (any separators) as 12 lowercase hex digits, '' when it is not one."""
    h = re.sub(r'[^0-9a-f]', '', str(s or '').lower())
    return h if len(h) == 12 else ''


def fdb_entry(e):
    """An entry of linklens.fdb (one address, [n, [addresses]] or n) as {'n': count, 'macs': [...]}, None without."""
    if isinstance(e, str) and mac_hex(e):
        return {'n': 1, 'macs': [mac_hex(e)]}
    if isinstance(e, list) and len(e) == 2 and isinstance(e[1], list):
        macs = [mac_hex(m) for m in e[1] if isinstance(m, str) and mac_hex(m)]
        return {'n': max(len(macs), int(e[0]) if isinstance(e[0], int) else 0), 'macs': macs}
    if isinstance(e, int) and not isinstance(e, bool) and e > 0:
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


def add_mac_devices(places, nodes, links, arp, by_ip, names):
    """Nodes / links of the devices placed by mac_candidates(): one address on a port: the device (a Zabbix host
    when its ARP address is one, else node "m:<address>"); more: a group "g:<hostid>:<ifindex>" of n devices, with
    the Zabbix hosts among them behind it."""
    def device(m):
        ip = arp.get(m, '')
        hid = by_ip.get(ip) if ip else None
        if hid and hid in names:
            nid = 'h:' + hid
            if nid not in nodes:
                nodes[nid] = {'id': nid, 'kind': 'host', 'hostid': hid, 'host': names[hid]['host'],
                              'label': names[hid]['name'], 'ip': ip, 'in_scope': False, 'inferred': True}
            return nid, hid
        nid = 'm:' + m
        if nid not in nodes:
            nodes[nid] = {'id': nid, 'kind': 'mac', 'label': ip or fmt_mac(m), 'ip': ip, 'mac': fmt_mac(m),
                          'inferred': True}
        return nid, None

    def link(a, a_end, b, b_end, h, p, b_hostid):
        """Link between nodes a and b; its id: the two ends ("<node>/<end>"), sorted, as the LLDP links."""
        key = '|'.join(sorted(['%s/%s' % (a, a_end), '%s/%s' % (b, b_end)]))
        if key in links:
            return
        p = p or {}
        utils = [u for u in (p.get('util_in'), p.get('util_out')) if u is not None]
        links[key] = {
            'id': key, 'a': a, 'a_hostid': h['hostid'] if h else None, 'a_ifindex': p.get('ifindex'),
            'a_port': p.get('name', ''), 'b': b, 'b_hostid': b_hostid,
            'b_ifindex': None, 'b_port': '', 'in_bps': p.get('in_bps'), 'out_bps': p.get('out_bps'),
            'util': max(utils) if utils else None, 'speed': p.get('speed'), 'oper': p.get('oper'),
            'problem': p.get('problem'), 'proto': 'mac', 'inferred': True,
            'a_pvid': p.get('pvid'), 'a_tagged': p.get('tagged_vlans'), 'b_pvid': None, 'b_tagged': None,
        }

    for h, p, macs, n in places:
        sw = 'h:' + h['hostid']
        port_end = 'i%s' % p['ifindex']
        if n == 1 and len(macs) == 1:
            nid, hid = device(macs[0])
            if hid != h['hostid']:
                link(sw, port_end, nid, 'm' + macs[0], h, p, hid)
            continue
        gid = 'g:%s:%s' % (h['hostid'], p['ifindex'])
        members = []
        for m in macs:
            ip = arp.get(m, '')
            hid = by_ip.get(ip) if ip else None
            members.append({'mac': fmt_mac(m), 'ip': ip, 'host': names[hid]['name'] if hid in names else ''})
        nodes[gid] = {'id': gid, 'kind': 'macgroup', 'label': '', 'count': n, 'members': members, 'inferred': True}
        link(sw, port_end, gid, 'g', h, p, None)
        for m in macs:  # the Zabbix hosts of the group, behind it
            if by_ip.get(arp.get(m, '')) in names:
                nid, hid = device(m)
                if hid != h['hostid']:
                    link(gid, 'g', nid, 'm' + m, None, None, hid)


# --------------------------------------------------------------------------------------------
# CSV cells (the -o CSV of find / path / discover; the port list CSV of LinkLens Pro: linklens_pro.py)
# --------------------------------------------------------------------------------------------
# Cell values come from SNMP/LLDP (e.g. a neighbor's sysName): a leading = + - @ (also after spaces, and the full-width
# ＝ ＋ － ＠ that Japanese Excel takes as these) or tab / CR would be run as a formula by Excel / LibreOffice, so such
# cells are prefixed with ' ("CSV injection"). So is a cell that starts with ' itself: the prefix is taken away again
# when a CSV is read for a comparison (LinkLens Pro), only before a cell that needs it.
# Numbers joined by - / or : alone (a VLAN range like "10-13", a port name like "1/1", "1/1/1" or "1:1") would become
# a date or a time in Excel: guarded the same way.
CSV_FORMULA_RE = re.compile(r"^(?:[ \u3000]*[=+\-@\uff1d\uff0b\uff0d\uff20]|[\t\r'])")
CSV_NUMBER_RE = re.compile(r'^[+-]?\d+(\.\d+)?$')
CSV_DATELIKE_RE = re.compile(r'^\d{1,4}([-/:])\d{1,4}(?:\1\d{1,4})?$')


def csv_needs_guard(s):
    return bool((CSV_FORMULA_RE.match(s) and not CSV_NUMBER_RE.match(s)) or CSV_DATELIKE_RE.match(s))


def csv_guard(v):
    s = '' if v is None else str(v)
    return "'" + s if csv_needs_guard(s) else s


# --------------------------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------------------------
def resolve_scope(api, groups, hosts):
    gids, hids = [], []
    if groups:
        res = api.call('hostgroup.get', {'output': ['groupid', 'name'], 'filter': {'name': groups}})
        missing = set(groups) - {g['name'] for g in res}
        if missing:
            raise SystemExit('host group not found: %s' % ', '.join(sorted(missing)))
        gids = [g['groupid'] for g in res]
    if hosts:
        res = api.call('host.get', {'output': ['hostid', 'host'], 'filter': {'host': hosts}})
        missing = set(hosts) - {h['host'] for h in res}
        if missing:
            raise SystemExit('host not found: %s' % ', '.join(sorted(missing)))
        hids = [h['hostid'] for h in res]
    return gids, hids


def make_api(args):
    url = args.url or os.environ.get('ZABBIX_URL')
    token = args.token or os.environ.get('ZABBIX_TOKEN')
    if not url or not token:
        raise SystemExit('ZABBIX_URL / ZABBIX_TOKEN (or --url / --token) are required')
    return ZabbixAPI(url, token, verify=not args.insecure)


def warn_truncated(model):
    if model.get('truncated'):
        print('WARNING: more than %d hosts matched; only the first %d were loaded. '
              'Narrow down the scope with --group / --host.' % (model['limit'], model['limit']), file=sys.stderr)


# The commands of LinkLens Pro (linklens_pro.py: their options and code).
PRO_COMMANDS = ('maps', 'csv', 'snapshot', 'diff', 'history', 'unused', 'work', 'netbox')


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


def write_output(args, rows, write):
    """write(fp) to -o (UTF-8 with BOM for Excel) or stdout; rows: the rows written (for the message)."""
    if args.output in (None, '-'):
        write(sys.stdout)
    else:
        with open(args.output, 'w', encoding='utf-8-sig', newline='') as f:
            write(f)
        print(tr('wrote {n} rows to {file}', n=len(rows), file=args.output), file=sys.stderr)
    return 0


FIND_COLUMNS = [('mac', 'MAC'), ('ip', 'IP address'), ('host', 'Zabbix host'), ('switch', 'Switch'), ('port', 'Port'),
                ('alias', 'Description (ifAlias)'), ('pvid', 'PVID'), ('count', 'Addresses on the port'),
                ('others', 'Other ports'), ('nbr', 'Neighbor')]
PATH_COLUMNS = [('n', '#'), ('name', 'Host'), ('in', 'In'), ('out', 'Out'), ('next', 'Next hop'), ('prefix', 'Route'),
                ('proto', 'Protocol')]


def write_table_csv(rows, fp, columns):
    w = csv.writer(fp, lineterminator='\r\n')
    w.writerow([tr(label) for _, label in columns])
    for r in rows:
        w.writerow([csv_guard(r.get(k, '')) for k, _ in columns])


def find_rows(res):
    """The results of find_endpoints() as CSV rows (FIND_COLUMNS): the addresses of the MAC address tables, then the
    ports with a matching LLDP / CDP neighbor (column "Neighbor": its name and port, the MAC address its chassis ID)."""
    return [{'mac': r['mac'], 'ip': r['ip'], 'host': (r['host'] or {}).get('name', ''), 'switch': r['switch'],
             'port': r['port'], 'alias': r['alias'], 'pvid': '' if r['pvid'] is None else r['pvid'],
             'count': r['count'],
             'others': '; '.join('%s %s (%d)' % (o['switch'], o['port'], o['count']) for o in r['others'])
             + (' ...' if r['others_more'] else '')} for r in res['results']] + \
        [{'mac': fmt_mac(mac_hex(n['chassis_id'])) if mac_hex(n['chassis_id']) else '', 'ip': n['ip'],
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
    model = LinkLensRepository(api).load(gids, hids, limit=args.limit)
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


def path_rows(res, hosts):
    """The hops of trace_path() as CSV rows (PATH_COLUMNS), with the names of the devices and interfaces."""
    rows = []
    for k, hop in enumerate(res['hops'], 1):
        h = hosts.get(hop['hostid'], {})
        names = {int(p['ifindex']): p['name'] for p in h.get('ports', [])}

        def end(ifindex, ip):
            name = '' if ifindex is None else str(names.get(ifindex, ''))
            return ('%s (%s)' % (name, ip) if name and ip else name or ip)
        rows.append({'n': k, 'name': h.get('name', hop['hostid']), 'in': end(hop['in_ifindex'], hop['in_ip']),
                     'out': end(hop['out_ifindex'], ''), 'next': hop['next'], 'prefix': hop['prefix'],
                     'proto': hop['proto']})
    return rows


def path_messages(res, hosts, src, dst):
    """What the user is told about a path (the texts of the Find tab of the module): why it ends before the
    destination."""
    out = []
    last = hosts.get(res['hops'][-1]['hostid'], {}).get('name', '') if res['hops'] else ''
    status = res['status']
    if status == 'no_source':
        out.append(tr('No monitored device has an interface in the network of {ip}.', ip=src))
    elif status == 'no_route':
        out.append(tr('{host} has no route to {ip}.', host=last, ip=dst))
    elif status == 'no_table':
        out.append(tr('{host} has no routing table in Zabbix: the path cannot be followed past it.', host=last))
    elif status == 'unmonitored':
        out.append(tr('The next hop {ip} is not a monitored device.', ip=res['next']))
    elif status == 'blackhole':
        out.append(tr('{host} discards the traffic to {ip} (reject / blackhole route).', host=last, ip=dst))
    elif status == 'loop':
        out.append(tr('The path loops.'))
    if res['gateways'] > 1:
        out.append(tr('{n} devices have an interface in the network of the source: the path starts at the one with the lowest address.', n=res['gateways']))  # noqa: E501
    return out


def cmd_path(args, api=None):
    """path: the path between two IPv4 addresses through the monitored routers / L3 switches."""
    if ip_num(args.src) is None or ip_num(args.dst) is None:
        raise SystemExit(tr('Enter two IPv4 addresses.'))
    api = api or make_api(args)
    gids, hids = resolve_scope(api, args.group, args.host)
    repo = LinkLensRepository(api)
    model = repo.load(gids, hids, limit=args.limit)
    warn_truncated(model)
    hosts = {h['hostid']: h for h in model['hosts']}
    ids = sorted(hosts, key=int)
    res = trace_path(repo._ip_addresses(ids) if ids else {}, route_tables(api, ids), args.src, args.dst)
    rows = path_rows(res, hosts)
    write_output(args, rows, lambda fp: write_table_csv(rows, fp, PATH_COLUMNS))
    for message in path_messages(res, hosts, args.src, args.dst):
        print(message, file=sys.stderr)
    return 0 if res['status'] == 'ok' else 3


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
# a bridge or a router, but no phone or station (an IP phone with a PC port announces a bridge too): as Discovery::CAPS
DISCOVER_CAPS = ('bridge', 'router')
DISCOVER_ENDPOINT_CAPS = ('phone', 'station')
# macros copied from the switch: the LinkLens ones that are not secret and hold no credentials (the options of the
# Cisco MAC address table can carry SNMPv3 passphrases)
DISCOVER_MACRO_RE = re.compile(r'^\{\$LINKLENS\.(?!CISCO\.FDB\.OPTIONS[:}])[A-Z0-9_.]*(:.*)?\}$')
DISCOVER_COLUMNS = [('ip', 'Management IP'), ('name', 'Name'), ('chassis_id', 'Chassis ID'),
                    ('caps', 'Capabilities'), ('descr', 'System description'), ('from', 'Host'),
                    ('from_port', 'Port')]


def is_candidate(n):
    return n.get('hostid') is None and ip_num(n.get('mgmt_ip')) is not None \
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
    """Technical host name of a discovered device: its system name with the characters Zabbix allows, at most 128;
    no blank, dot or hyphen at its ends (also after the cut). "device-<address>" without a usable name. As
    Discovery::hostName()."""
    name = re.sub(r'[^0-9A-Za-z._\- ]+', '-', sysname or '').strip('-. ')[:128].rstrip('-. ')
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
    """Creates the candidates as disabled hosts without SNMP credentials; returns (created [{'hostid', 'name', 'ip',
    'from'}], errors [text])."""
    created, errors = [], []
    if not rows:
        return created, errors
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
    return created, errors


def cmd_discover(args, api=None):
    api = api or make_api(args)
    gids, hids = resolve_scope(api, args.group, args.host)
    model = LinkLensRepository(api).load(gids, hids, limit=args.limit)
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
    """argparse type: an integer >= 0 (a negative --keep would delete the oldest snapshots instead of keeping some)."""
    return _int_from(s, 0)


def positive_int(s):
    """argparse type: an integer >= 1 (--limit: a number of hosts)."""
    return _int_from(s, 1)


def build_parser():
    ap = argparse.ArgumentParser(description='LinkLens for Zabbix CLI')
    ap.add_argument('--url', help='Zabbix frontend URL (env ZABBIX_URL)')
    ap.add_argument('--token', help='API token (prefer env ZABBIX_TOKEN: command line arguments are visible in ps)')
    ap.add_argument('--insecure', action='store_true', help='do not verify TLS certificate')
    ap.add_argument('--lang', help='language of CSV headers / messages: any bundled locale (en, ja, de, fr, '
                                   'es, pt_BR, ru, zh_CN, zh_TW, ... - same codes as the Zabbix frontend) '
                                   '(default: $LINKLENS_LANG, then $LANG)')
    ap.add_argument('--locale-dir', help='directory with <lang>.json catalogs (default: auto-detect)')
    sub = ap.add_subparsers(dest='cmd', required=True)
    pro = load_pro()
    _find_parser(sub, '' if pro else ' (LinkLens Pro)')
    _path_parser(sub)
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
    p.add_argument('--limit', type=positive_int, default=1000, help='max hosts to load (default 1000)')
    output_arg(p)
    p.set_defaults(func=cmd_find)


def _path_parser(sub):
    p = sub.add_parser('path', help='path between two IPv4 addresses through the monitored routers / L3 switches '
                                    '(routing tables of template 7.0-11)')
    p.add_argument('src', help='source IPv4 address')
    p.add_argument('dst', help='destination IPv4 address')
    scope_args(p)
    p.add_argument('--limit', type=positive_int, default=1000, help='max hosts to load (default 1000)')
    output_arg(p)
    p.set_defaults(func=cmd_path)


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
    p.add_argument('--limit', type=positive_int, default=1000, help='max hosts to load (default 1000)')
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
