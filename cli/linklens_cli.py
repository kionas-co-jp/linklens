#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""
LinkLens for Zabbix - CLI (cron / batch)

  maps      generate / update Zabbix network maps (topology / device front panel)    [LinkLens Pro]
  csv       export the port management table as CSV
  snapshot  save a timestamped CSV (evidence before / after work)
  diff      compare two CSV files (cabling changes)                                  [LinkLens Pro]
  history   cabling change history (LLDP neighbor changes, acknowledgements) as CSV  [LinkLens Pro]
  unused    unused port inventory: link not up / low traffic for N days, as CSV          [LinkLens Pro]
  work      work record: begin / end (before / after, differences, changes, SHA-256 kept in Zabbix), verify, list
                                                                                     [LinkLens Pro]

  csv / snapshot / history --servers FILE: every Zabbix server of a servers file in one CSV  [LinkLens Pro]

LinkLens Pro commands are implemented in linklens_pro.py next to this file (Pro edition only).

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
import io
import json
import os
import re
import sys

PORTS_KEY = 'linklens.ports'
# parts of the port table (a Zabbix text value holds at most 65,535 bytes: about 200 ports); template 7.0-4+
PART_KEY_PREFIX = 'linklens.ports.part['
PART_KEY_RE = re.compile(r'^linklens\.ports\.part\[(\d+)\]$')
METRIC_RE = re.compile(r'^linklens\.if\.([a-z.]+)\[(\d+)\]$')
NBR_KEY_RE = re.compile(r'^linklens\.nbr\[(\d+)\]$')
FDB_KEY = 'linklens.fdb'                     # MAC address table (template 7.0-9)
ARP_KEY_PREFIX = 'linklens.arp['             # ARP table parts
ARP_KEY_RE = re.compile(r'^linklens\.arp\[(\d+)\]$')
IPADDR_KEY = 'linklens.ipaddr'                # IPv4 addresses of the interfaces (template 7.0-10): L3 view
MAC_EDGE_MAX = 8                             # addresses listed per port in linklens.fdb (EDGE_MAX of fdb.js)

# CSV columns: key + English header (msgid). Headers are written in the selected language (--lang);
# CSVs written in any bundled language (and v1.0/1.1 Japanese CSVs) can be read back.
CSV_COLUMNS = [
    ('host', 'Host'), ('port', 'Port'), ('ifindex', 'ifIndex'), ('descr', 'ifDescr'),
    ('alias', 'Description (ifAlias)'), ('speed', 'Speed'), ('admin', 'Admin'), ('oper', 'Oper'), ('pvid', 'PVID'),
    ('tagged_vlans', 'Tagged VLANs'), ('mac', 'MAC'), ('nbr_sysname', 'Neighbor name'),
    ('nbr_port_id', 'Neighbor port ID'), ('nbr_port_desc', 'Neighbor port description'),
    ('nbr_chassis_id', 'Neighbor chassis ID'), ('nbr_mgmt_ip', 'Neighbor management IP'),
    ('nbr_caps', 'Neighbor capabilities'), ('nbr_zabbix_host', 'Neighbor Zabbix host'), ('in_bps', 'In bps'),
    ('out_bps', 'Out bps'), ('util', 'Utilization %'),
]
# first column of CSVs of several Zabbix servers (--servers, LinkLens Pro): the name of the server in the servers file
SERVER_COLUMN = ('server', 'Zabbix server')
DIFF_FIELDS = ['alias', 'speed', 'admin', 'oper', 'pvid', 'tagged_vlans', 'nbr_sysname', 'nbr_port_id',
               'nbr_port_desc', 'nbr_chassis_id', 'nbr_mgmt_ip']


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

    @classmethod
    def all_translations(cls, msgid):
        out = {msgid}
        for c in cls.catalogs.values():
            if msgid in c.get('messages', {}):
                out.add(c['messages'][msgid])
        return out


def tr(msgid, **params):
    """Translate; "{name}" placeholders are replaced by params; when n is 1, the catalog's form for 1 ("one")."""
    cat = I18n.catalogs.get(I18n.lang, {})
    one = cat.get('one', {}).get(msgid) if re.sub(r'<[^>]*>', '', str(params.get('n', ''))).strip() == '1' else None
    text = one if one is not None else cat.get('messages', {}).get(msgid, msgid)
    return re.sub(r'\{([a-z_]+)\}', lambda m: str(params[m.group(1)]) if m.group(1) in params else m.group(0), text)


STATUS = {1: 'up', 2: 'down', 3: 'testing', 4: 'unknown', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown'}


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
        if 'error' in body:
            e = body['error']
            raise RuntimeError('%s: %s %s' % (method, e.get('message'), e.get('data')))
        return body['result']


# --------------------------------------------------------------------------------------------
# helpers (kept identical in PHP: lib/LinkLensRepository.php)
# --------------------------------------------------------------------------------------------
def norm(s):
    return re.sub(r'\s+', '', str(s or '')).lower()


def short_name(s):
    s = str(s or '').strip().lower()
    if re.match(r'^\d+\.\d+\.\d+\.\d+$', s):
        return s
    return s.split('.')[0]


def nat_key(s):
    return [(0, int(t), '') if t.isdigit() else (1, 0, t) for t in re.findall(r'\d+|\D+', str(s))]


def fnum(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def port_group(name):
    """'Gi1/0/12' -> 'Gi1/0/' (front panel block)."""
    m = re.match(r'^(.*?)(\d+)$', str(name))
    return m.group(1) if m else str(name)


def port_number(name):
    m = re.search(r'(\d+)$', str(name))
    return m.group(1) if m else str(name)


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

        out_hosts = {}
        for it in sorted(port_items, key=lambda i: hosts.get(i['hostid'], {}).get('name', '').lower()):
            h = hosts.get(it['hostid'])
            if h:
                out_hosts[h['hostid']] = self._host_entry(h, tables.get(h['hostid']), mindex.get(h['hostid'], {}),
                                                          tindex.get(h['hostid'], {}))

        self._attach_fdb(out_hosts)
        for h in out_hosts.values():
            h['vlans'] = host_vlans(h['ports'])
        self._resolve_neighbors(out_hosts)
        nodes, links = self._build_graph(out_hosts)
        self._mac_devices(out_hosts, nodes, links, self._arp_table(hids))
        return {'generated': int(dt.datetime.now().timestamp()), 'hosts': list(out_hosts.values()),
                'nodes': list(nodes.values()), 'links': list(links.values()),
                'l3': l3_graph(out_hosts, nodes, links.values(), self._ip_addresses(hids)),
                'truncated': truncated, 'limit': limit}

    def _metric_index(self, hids):
        """Metric items of the hosts by host and port: {hostid: {ifindex: {metric: item}}}."""
        index = {}
        for it in self.api.call('item.get', {
                'output': ['itemid', 'hostid', 'key_', 'lastvalue', 'lastclock'], 'hostids': hids,
                'search': {'key_': 'linklens.if.'}, 'startSearch': True, 'monitored': True}):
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
    def _host_entry(cls, h, table, metrics, triggers):
        """Entry of a host with the ports of its port table (None when it has none), their metrics
        ({ifindex: {metric: item}}) and link-down triggers ({ifindex: trigger})."""
        main_if = next((i for i in h.get('interfaces', []) if str(i.get('main')) == '1' and str(i.get('type')) == '2'),
                       (h.get('interfaces') or [{}])[0])
        entry = {'hostid': h['hostid'], 'host': h['host'], 'name': h['name'],
                 'ip': main_if.get('ip') if str(main_if.get('useip', '1')) == '1' else main_if.get('dns'),
                 'maintenance': str(h.get('maintenance_status')) == '1',
                 'lastclock': (table or {}).get('lastclock', 0), 'local': {}, 'lldp_unmapped': 0,
                 'ports': [], 'error': None}
        if table is None:
            entry['error'] = 'no data'
            return entry
        entry['local'] = table.get('local') or {}
        entry['lldp_unmapped'] = table.get('lldp_unmapped', 0)
        entry['ports'] = [cls._entry_port(p, metrics.get(int(p['ifindex']), {}), triggers.get(int(p['ifindex'])))
                          for p in table['ports']]
        return entry

    @staticmethod
    def _entry_port(p, items, trig):
        """Port of the port table with its metrics: state and speed from the metric items when they have a value,
        else from the port table."""
        def mv(k):
            return fnum(items[k]['lastvalue']) if k in items and int(items[k].get('lastclock') or 0) > 0 else None

        speed = mv('speed')
        port = dict(p)
        port.update({
            'speed': speed if speed else (p.get('speed') or 0) * 1000000,
            'oper': int(mv('oper')) if mv('oper') is not None else p.get('oper'),
            'admin': int(mv('admin')) if mv('admin') is not None else p.get('admin'),
            'in_bps': mv('in.bps'), 'out_bps': mv('out.bps'),
            'util_in': mv('util.in'), 'util_out': mv('util.out'),
            'in_err': mv('in.errors'), 'out_err': mv('out.errors'),
            'itemids': {k: v['itemid'] for k, v in items.items()},
            'triggerid': trig['triggerid'] if trig else None,
            'problem': bool(trig and str(trig['value']) == '1'),
        })
        return port

    # ---- MAC address table / ARP table: devices without LLDP / CDP ----
    def _attach_fdb(self, out_hosts):
        """The MAC addresses learned on each port (linklens.fdb): port['fdb'] = {'n': count, 'macs': [address, ...]}
        (the addresses on ports with at most MAC_EDGE_MAX of them), None without. Mirrors
        LinkLensRepository::attachFdb()."""
        tables = {}
        hids = [h for h, e in out_hosts.items() if e['ports']]
        if hids:
            for it in self.api.call('item.get', {'output': ['hostid', 'lastvalue', 'lastclock'], 'hostids': hids,
                                                 'filter': {'key_': FDB_KEY}, 'monitored': True}):
                try:
                    js = json.loads(it.get('lastvalue') or '')
                except ValueError:
                    continue
                if isinstance(js, dict) and isinstance(js.get('ports'), dict) and int(it.get('lastclock') or 0) > 0:
                    tables[it['hostid']] = js['ports']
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
            if not ARP_KEY_RE.match(it['key_']):
                continue
            try:
                js = json.loads(it.get('lastvalue') or '')
            except ValueError:
                continue
            for mac, ip in ((js or {}).get('m') or {}).items() if isinstance(js, dict) else ():
                if isinstance(mac, str) and isinstance(ip, str):
                    out.setdefault(mac.lower(), ip)
        return out

    def _ip_addresses(self, hids):
        """IPv4 addresses of the hosts' interfaces (linklens.ipaddr): {hostid: [[ifIndex, address, prefix length]]}.
        As LinkLensRepository::ipAddresses()."""
        out = {}
        for it in self.api.call('item.get', {'output': ['hostid', 'lastvalue', 'lastclock'], 'hostids': hids,
                                             'filter': {'key_': IPADDR_KEY}, 'monitored': True}):
            try:
                js = json.loads(it.get('lastvalue') or '')
            except ValueError:
                continue
            if not isinstance(js, dict) or not isinstance(js.get('a'), list) or int(it.get('lastclock') or 0) <= 0:
                continue
            for row in js['a']:
                if isinstance(row, list) and len(row) == 3 and _is_int(row[0]) and isinstance(row[1], str) \
                        and _is_int(row[2]) and ip_num(row[1]) is not None and 0 <= row[2] <= 32:
                    out.setdefault(it['hostid'], []).append(row)
        return out

    def _mac_devices(self, out_hosts, nodes, links, arp):
        """Devices without LLDP / CDP from the MAC address tables (nodes / links marked "inferred"), as
        LinkLensRepository::macDevices(): see mac_candidates()."""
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
            try:
                js = json.loads(text or '')
            except ValueError:
                return None
            return js if isinstance(js, dict) and isinstance(js.get('ports'), list) else None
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
        """Hosts whose host name / visible name starts with one of names: ({name: hostid}, {hostid: host})."""
        by_name, hosts = {}, {}
        if not names:
            return by_name, hosts
        for f in self.api.call('host.get', {
                'output': ['hostid', 'host', 'name'], 'search': {'host': sorted(names), 'name': sorted(names)},
                'startSearch': True, 'searchByAny': True, 'limit': 5000}):
            hosts[f['hostid']] = f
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
        links = {}
        for h, p, n in _neighbors(out_hosts):
            if n['node'] not in nodes:
                nodes[n['node']] = _neighbor_node(n)
            rp = self._find_remote_port(out_hosts, h, p, n)
            key = _link_key(h, p, n, rp)
            if key not in links:
                links[key] = _link(key, h, p, n, rp)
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
        'id': key, 'a': 'h:' + h['hostid'], 'a_hostid': h['hostid'], 'a_host': h['host'], 'a_ifindex': p['ifindex'],
        'a_port': p['name'], 'b': n['node'], 'b_hostid': n.get('hostid'),
        'b_ifindex': rp['ifindex'] if rp else None,
        'b_port': rp['name'] if rp else (n.get('port_id') or n.get('port_desc') or ''),
        'in_bps': p.get('in_bps'), 'out_bps': p.get('out_bps'),
        'util': max(utils) if utils else None, 'speed': p.get('speed'),
        'oper': p.get('oper'), 'problem': p.get('problem'), 'triggerid': p.get('triggerid'),
        'a_has_items': 'in.bps' in p.get('itemids', {}),
        'proto': n.get('proto') or 'lldp',  # neighbor protocol: lldp / cdp
        # VLANs of the ends: PVID and tagged VLANs ("10,20-30"), None when not known
        'a_pvid': p.get('pvid'), 'a_tagged': p.get('tagged_vlans'),
        'b_pvid': rp.get('pvid') if rp else None, 'b_tagged': rp.get('tagged_vlans') if rp else None,
    }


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
    device: its size must not decide the memory used). As LinkLensRepository::vlanSpans()."""
    spans = []
    for r in str(ranges or '').split(',', VLAN_MAX)[:VLAN_MAX]:
        m = re.fullmatch(r'\s*([0-9]+)\s*(?:-\s*([0-9]+)\s*)?', r)
        if m:
            lo = max(1, int(m.group(1)))
            hi = min(int(m.group(2) or m.group(1)), VLAN_MAX)
            if lo <= hi:
                spans.append([lo, hi])
    return _merge_spans(spans)


def vlan_list(ranges):
    """VLAN IDs of ranges as the template writes them ("10,20,30-40"): each once, ascending, from 1 to VLAN_MAX."""
    return [v for lo, hi in vlan_spans(ranges) for v in range(lo, hi + 1)]


def host_vlans(ports):
    """VLANs of the shown ports of a host (PVID and tagged VLANs) as ranges ("1,10-20,99"), None without VLAN data.
    VLAN IDs from 1 to VLAN_MAX; the ranges are merged, not listed ID by ID. As LinkLensRepository::hostVlans()."""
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
    As LinkLensRepository::islands()."""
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
    addresses are one subnet (a line between two sites joins two islands). As LinkLensRepository::subnetGroups()."""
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


def l3_graph(hosts, nodes, links, addrs):
    """L3 view of the map: the subnets of the hosts' interface addresses and the devices in them
    ({'nodes': [...], 'links': [...]}), as LinkLensRepository::l3Graph(): subnets /8 to /31 ("net:<network>/<length>",
    the VLAN of the VLAN interfaces in them), /32 left out; devices without interface addresses (the other hosts and
    the LLDP / CDP neighbors) by their address in the longest matching subnet; a /30 or /31 with two devices drawn as a
    line between them; "routes": addresses in two subnets or more. A subnet used in several places is one subnet per
    place ("net:<network>/<length>|<device>", "reused"), told apart by the LLDP / CDP links of the map (links:
    l3_subnet_groups())."""
    nets = {}
    for hid, h in hosts.items():
        names = {p['ifindex']: p.get('name', '') for p in h['ports']}
        for ifindex, ip, plen in addrs.get(hid, []):
            if plen < 8 or plen > 31:
                continue
            net = ip_num(ip) & ((0xffffffff << (32 - plen)) & 0xffffffff)
            cidr = '%s/%d' % (num_ip(net), plen)
            e = nets.setdefault(cidr, {'net': net, 'len': plen, 'members': {}})
            m = e['members'].setdefault('h:' + hid, {'ifindex': ifindex, 'port': str(names.get(ifindex, '')),
                                                     'ips': [], 'own': True})
            m['ips'].append(ip)
    nets = dict(sorted(nets.items(), key=lambda kv: (kv[1]['net'], kv[1]['len'])))
    by_len = sorted(nets.items(), key=lambda kv: -kv[1]['len'])  # stable: same order as PHP's uasort
    placed = {i for e in nets.values() for i in e['members']}
    for nid, n in nodes.items():
        ip = ip_num(n.get('ip'))
        if ip is None or n.get('inferred') or n.get('kind') not in ('host', 'ext') or nid in placed:
            continue
        for cidr, e in by_len:
            if ip & ((0xffffffff << (32 - e['len'])) & 0xffffffff) == e['net']:
                e['members'][nid] = {'ifindex': None, 'port': '', 'ips': [n['ip']], 'own': False}
                break
    count = {}
    for e in nets.values():
        for i, m in e['members'].items():
            count[i] = count.get(i, 0) + (1 if m['own'] else 0)
    out_nodes, out_links = {}, []

    def end(i, m):
        return {'hostid': nodes[i].get('hostid'), 'ifindex': m['ifindex'], 'port': m['port'], 'ip': ', '.join(m['ips'])}
    islands = l3_islands(links)
    for cidr, e in nets.items():
        groups = l3_subnet_groups(e['members'], islands)
        for place, members in groups.items():
            key = cidr + place  # the subnet of one place: with "|<device>" when it is used in several places
            ids = list(members)
            for i in ids:
                if i not in out_nodes:
                    out_nodes[i] = dict(nodes[i], routes=count.get(i, 0) >= 2)
            if e['len'] >= 30 and len(members) == 2:
                a, b = end(ids[0], members[ids[0]]), end(ids[1], members[ids[1]])
                out_links.append({'id': 'l3:' + key, 'a': ids[0], 'b': ids[1], 'cidr': cidr,
                                  'a_hostid': a['hostid'], 'a_ifindex': a['ifindex'], 'a_port': a['port'],
                                  'a_ip': a['ip'], 'b_hostid': b['hostid'], 'b_ifindex': b['ifindex'],
                                  'b_port': b['port'], 'b_ip': b['ip'], 'proto': 'ip'})
                continue
            vlans = {}
            for m in members.values():
                v = interface_vlan(m['port']) if m['own'] else None
                if v is not None:
                    vlans[v] = vlans.get(v, 0) + 1
            best = max(vlans.items(), key=lambda kv: kv[1])[0] if vlans else None  # the first of the most common
            out_nodes['net:' + key] = {'id': 'net:' + key, 'kind': 'net', 'label': cidr, 'cidr': cidr, 'vlan': best,
                                       'count': len(members)}
            if len(groups) > 1:
                out_nodes['net:' + key]['reused'] = True
            for i, m in members.items():
                a = end(i, m)
                out_links.append({'id': 'l3:%s|%s' % (i, cidr), 'a': i, 'b': 'net:' + key, 'cidr': cidr,
                                  'a_hostid': a['hostid'], 'a_ifindex': a['ifindex'], 'a_port': a['port'],
                                  'a_ip': a['ip'], 'b_hostid': None, 'b_ifindex': None, 'b_port': '', 'b_ip': '',
                                  'proto': 'ip'})
    return {'nodes': list(out_nodes.values()), 'links': out_links}


def mac_hex(s):
    """A MAC address (any separators) as 12 lowercase hex digits, '' when it is not one."""
    h = re.sub(r'[^0-9a-f]', '', str(s or '').lower())
    return h if len(h) == 12 else ''


def fdb_entry(e):
    """An entry of linklens.fdb (one address, [n, [addresses]] or n) as {'n': count, 'macs': [...]}, None without."""
    if isinstance(e, str) and mac_hex(e):
        return {'n': 1, 'macs': [mac_hex(e)]}
    if isinstance(e, list) and len(e) == 2 and isinstance(e[1], list):
        macs = [mac_hex(m) for m in e[1] if mac_hex(m)]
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
            macs = [m for m in f['macs'] if m not in own]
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
            'id': key, 'a': a, 'a_hostid': h['hostid'] if h else None, 'a_host': h['host'] if h else None,
            'a_ifindex': p.get('ifindex'), 'a_port': p.get('name', ''), 'b': b, 'b_hostid': b_hostid,
            'b_ifindex': None, 'b_port': '', 'in_bps': p.get('in_bps'), 'out_bps': p.get('out_bps'),
            'util': max(utils) if utils else None, 'speed': p.get('speed'), 'oper': p.get('oper'),
            'problem': p.get('problem'), 'triggerid': p.get('triggerid'),
            'a_has_items': 'in.bps' in p.get('itemids', {}), 'proto': 'mac', 'inferred': True,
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
# Port table rows (CSV)
# --------------------------------------------------------------------------------------------
def fmt_speed(bps):
    if not bps:
        return ''
    for div, unit in ((1e9, 'G'), (1e6, 'M'), (1e3, 'K')):
        if bps >= div:
            v = bps / div
            return ('%d' % v if v == int(v) else '%.1f' % v) + unit
    return '%d' % bps


def port_rows(model, physical_only=True):
    rows = []
    for h in model['hosts']:
        for p in sorted(h['ports'], key=lambda x: nat_key(x['name'])):
            if physical_only and not p.get('show', 1):
                continue
            utils = [u for u in (p.get('util_in'), p.get('util_out')) if u is not None]
            base = {
                'host': h['name'], 'port': p['name'], 'ifindex': p['ifindex'], 'descr': p.get('descr', ''),
                'alias': p.get('alias', ''), 'speed': fmt_speed(p.get('speed')),
                'admin': STATUS.get(p.get('admin'), p.get('admin') or ''),
                'oper': STATUS.get(p.get('oper'), p.get('oper') or ''),
                'pvid': '' if p.get('pvid') is None else p['pvid'],
                # tagged VLANs from the template ("10,20,30-40"), shown as on the screen ("10, 20, 30-40")
                'tagged_vlans': (p.get('tagged_vlans') or '').replace(',', ', '), 'mac': p.get('mac', ''),
                'in_bps': '' if p.get('in_bps') is None else round(p['in_bps']),
                'out_bps': '' if p.get('out_bps') is None else round(p['out_bps']),
                'util': '%.2f' % max(utils) if utils else '',
            }
            nbrs = p.get('nbrs') or [{}]
            for n in nbrs:
                r = dict(base)
                r.update({'nbr_sysname': n.get('sysname', ''), 'nbr_port_id': n.get('port_id', ''),
                          'nbr_port_desc': n.get('port_desc', ''), 'nbr_chassis_id': n.get('chassis_id', ''),
                          'nbr_mgmt_ip': n.get('mgmt_ip', ''), 'nbr_caps': ' '.join(n.get('caps', []) or []),
                          'nbr_zabbix_host': n.get('host_name', '')})
                rows.append(r)
    return rows


# Cell values come from SNMP/LLDP (e.g. a neighbor's sysName): a leading = + - @ (or tab / CR) would be run as a
# formula by Excel / LibreOffice, so such cells are prefixed with ' ("CSV injection"); csv_unguard() reverts it.
# A lone VLAN range like "2-5" or "10-13" would become a date in Excel: guarded the same way.
CSV_FORMULA_RE = re.compile(r'^[=+\-@\t\r]')
CSV_NUMBER_RE = re.compile(r'^[+-]?\d+(\.\d+)?$')
CSV_DATELIKE_RE = re.compile(r'^\d{1,4}-\d{1,4}$')


def _csv_needs_guard(s):
    return bool((CSV_FORMULA_RE.match(s) and not CSV_NUMBER_RE.match(s)) or CSV_DATELIKE_RE.match(s))


def csv_guard(v):
    s = '' if v is None else str(v)
    return "'" + s if _csv_needs_guard(s) else s


def csv_unguard(s):
    return s[1:] if len(s) > 1 and s[0] == "'" and _csv_needs_guard(s[1:]) else s


def write_csv(rows, fp, server=False):
    """Port list CSV; server: with the Server column first (rows of several Zabbix servers)."""
    cols = ([SERVER_COLUMN] if server else []) + CSV_COLUMNS
    w = csv.writer(fp, lineterminator='\r\n')
    w.writerow([tr(label) for _, label in cols])
    for r in rows:
        w.writerow([csv_guard(r.get(k, '')) for k, _ in cols])


def read_csv(path):
    with open(path, encoding='utf-8-sig', newline='') as f:
        return read_csv_text(f.read())


def read_csv_text(text):
    data = list(csv.reader(io.StringIO(text.lstrip('\ufeff'))))
    if not data:
        return []
    label_to_key = {t: key for key, label in CSV_COLUMNS + [SERVER_COLUMN] for t in I18n.all_translations(label)}
    keys = [label_to_key.get(c, c) for c in data[0]]
    return [dict(zip(keys, (csv_unguard(c) for c in row))) for row in data[1:]]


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


def load_pro():
    """linklens_pro.py (Pro edition), or None when it is not installed next to this file (free edition)."""
    try:
        import linklens_pro
    except ModuleNotFoundError as e:
        if e.name != 'linklens_pro':
            raise  # a module that linklens_pro.py itself needs is missing
        return None
    return linklens_pro


def pro_command(name):
    """Command implemented in linklens_pro.py; exits with 2 when it is not installed."""
    def run(args, api=None):
        pro = load_pro()
        if pro is None:
            print(tr('This feature is available in LinkLens Pro.'), file=sys.stderr)
            return 2
        return getattr(pro, name)(args, api)
    return run


def write_output(args, rows, write):
    """write(fp) to -o (UTF-8 with BOM for Excel) or stdout; rows: the rows written (for the message)."""
    if args.output in (None, '-'):
        write(sys.stdout)
    else:
        with open(args.output, 'w', encoding='utf-8-sig', newline='') as f:
            write(f)
        print(tr('wrote {n} rows to {file}', n=len(rows), file=args.output), file=sys.stderr)
    return 0


def cmd_csv(args, api=None):
    if getattr(args, 'servers', None):  # several Zabbix servers: LinkLens Pro
        return pro_command('cmd_csv_servers')(args, api)
    api = api or make_api(args)
    gids, hids = resolve_scope(api, args.group, args.host)
    model = LinkLensRepository(api).load(gids, hids)
    warn_truncated(model)
    rows = port_rows(model, physical_only=not args.all_interfaces)
    return write_output(args, rows, lambda fp: write_csv(rows, fp))


def cmd_snapshot(args, api=None):
    os.makedirs(args.dir, exist_ok=True)
    args.output = os.path.join(args.dir, 'linklens_%s.csv' % dt.datetime.now().strftime('%Y%m%d_%H%M%S'))
    args.all_interfaces = False
    rc = cmd_csv(args, api)
    if args.keep and rc == 0:  # no snapshot written (e.g. --servers in the free edition): keep the old ones
        snaps = sorted(f for f in os.listdir(args.dir) if re.match(r'^linklens_\d{8}_\d{6}\.csv$', f))
        for old in snaps[:-args.keep]:
            os.remove(os.path.join(args.dir, old))
    return rc


def non_negative_int(s):
    """argparse type: an integer >= 0 (a negative --keep would delete the oldest snapshots instead of keeping some)."""
    try:
        n = int(s)
    except ValueError:
        raise argparse.ArgumentTypeError('%r is not an integer' % s)
    if n < 0:
        raise argparse.ArgumentTypeError('must be 0 or more, not %d' % n)
    return n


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
    # Pro commands keep their options in the free edition (an existing cron line gets the message, not a usage error)
    pro = '' if load_pro() else ' (LinkLens Pro)'
    for add in (_maps_parser, _csv_parser, _snapshot_parser, _diff_parser, _history_parser, _unused_parser,
                _work_parser):
        add(sub, pro)
    return ap


# ---- options shared by the commands
def _scope_args(p):
    p.add_argument('-g', '--group', action='append', help='host group name (repeatable)')
    p.add_argument('-H', '--host', action='append', help='host technical name (repeatable)')


def _servers_arg(p, pro):
    p.add_argument('--servers', metavar='FILE',
                   help='several Zabbix servers (INI file: [name] url = ..., token_env = VAR or token_file = PATH), '
                        'in one CSV with a Server column; -g / -H apply to each server' + pro)


def _output_arg(p):
    p.add_argument('-o', '--output', help='file (default stdout)')


def _work_dir_arg(p):
    p.add_argument('-d', '--dir', default='./linklens_work', help='directory of the work records (default '
                                                                  './linklens_work; one directory per work)')


# ---- the commands (pro: " (LinkLens Pro)" after the help of a Pro command in the free edition)
def _maps_parser(sub, pro):
    p = sub.add_parser('maps', help='generate/update Zabbix maps' + pro)
    _scope_args(p)
    p.add_argument('--type', choices=['topology', 'face', 'both'], default='both')
    p.add_argument('--label', choices=['traffic', 'util', 'none'], default='traffic',
                   help='link label: traffic (bps, unit scaled by Zabbix) or bandwidth utilization (%%)')
    p.add_argument('--name', help='topology map name')
    p.add_argument('--face-prefix', default='LinkLens: ', help='prefix of device face map names')
    p.add_argument('--layout', metavar='NAME|FILE',
                   help='topology map as a layout of the map editor draws it: name of a saved (shared) layout, '
                        'or a file exported from the Map tab (default: automatic arrangement)')
    p.add_argument('--layout-dir', help='directory of the saved layouts (default: $LINKLENS_LAYOUT_DIR, then '
                                        'config.layout_dir of the module manifest.json, then <module>/data)')
    p.add_argument('--public', action='store_true', help='create new maps as public (default: private)')
    # private is the default now; kept for old crons
    p.add_argument('--private', action='store_true', help=argparse.SUPPRESS)
    p.set_defaults(func=pro_command('cmd_maps'))


def _csv_parser(sub, pro):
    p = sub.add_parser('csv', help='export port management table')
    _scope_args(p)
    _servers_arg(p, pro)
    _output_arg(p)
    p.add_argument('--all-interfaces', action='store_true', help='include non-physical interfaces')
    p.set_defaults(func=cmd_csv)


def _snapshot_parser(sub, pro):
    p = sub.add_parser('snapshot', help='save timestamped CSV (evidence)')
    _scope_args(p)
    _servers_arg(p, pro)
    p.add_argument('-d', '--dir', default='./linklens_snapshots')
    p.add_argument('--keep', type=non_negative_int, default=0, help='keep newest N snapshots (0 = all)')
    p.set_defaults(func=cmd_snapshot)


def _diff_parser(sub, pro):
    p = sub.add_parser('diff', help='compare two CSV files' + pro)
    p.add_argument('old')
    p.add_argument('new')
    p.add_argument('-o', '--output')
    p.add_argument('--exit-code', action='store_true', help='exit 3 when differences exist')
    p.set_defaults(func=pro_command('cmd_diff'))


def _history_parser(sub, pro):
    p = sub.add_parser('history', help='cabling change history: LLDP neighbor changes with who acknowledged them' + pro)
    _scope_args(p)
    _servers_arg(p, pro)
    p.add_argument('--from', dest='from_', metavar='TIME',
                   help='start: YYYY-MM-DD, "YYYY-MM-DD HH:MM" or a Unix time (default: --days before --to)')
    p.add_argument('--to', metavar='TIME', help='end: YYYY-MM-DD (the end of that day), "YYYY-MM-DD HH:MM" or a Unix '
                                                'time (default: now)')
    p.add_argument('--days', type=non_negative_int, default=7, help='period without --from, in days (default 7)')
    p.add_argument('-q', '--search', help='only changes with this text in host, port, neighbors or acknowledgements')
    p.add_argument('--unacknowledged', action='store_true', help='only changes whose event is not acknowledged')
    _output_arg(p)
    p.add_argument('--exit-code', action='store_true', help='exit 3 when a change is not acknowledged')
    p.set_defaults(func=pro_command('cmd_history'))


def _unused_parser(sub, pro):
    p = sub.add_parser('unused', help='unused port inventory: physical ports whose link was not up, or that had no '
                                      'traffic, for N days (template 7.0-7+)' + pro)
    _scope_args(p)
    _servers_arg(p, pro)
    p.add_argument('--days', type=non_negative_int, default=90, help='unused for at least this many days (default 90)')
    p.add_argument('--kind', choices=['all', 'down', 'idle'], default='all',
                   help='down: link not up; idle: link up but received below {$LINKLENS.UNUSED.BPS} (low traffic); '
                        'default all')
    _output_arg(p)
    p.set_defaults(func=pro_command('cmd_unused'))


def _work_parser(sub, pro):
    p = sub.add_parser('work', help='work record: port lists before / after a work, differences, cabling changes, '
                                    'SHA-256 kept in Zabbix' + pro)
    wsub = p.add_subparsers(dest='action', required=True)
    w = wsub.add_parser('begin', help='before the work: save the port list of the scope')
    w.add_argument('--id', required=True, help='work ID, e.g. a work order number (the name of its directory)')
    w.add_argument('--operator', required=True, help='who does the work')
    w.add_argument('--memo', help='what the work is')
    _scope_args(w)
    _work_dir_arg(w)
    w = wsub.add_parser('end', help='after the work (once its changes are polled): save the port list again, the '
                                    'differences and cabling changes, the record and SHA256SUMS; acknowledge the '
                                    'cabling changes in Zabbix with the SHA-256')
    w.add_argument('--id', required=True)
    w.add_argument('--memo', help='added to the memo of "work begin"')
    w.add_argument('--no-ack', action='store_true', help='do not acknowledge the cabling changes in Zabbix')
    _work_dir_arg(w)
    w = wsub.add_parser('verify', help='check the files of a recorded work against SHA256SUMS and the SHA-256 kept '
                                       'in Zabbix (exit 1 when something differs)')
    w.add_argument('--id', required=True)
    w.add_argument('--no-zabbix', action='store_true', help='check the files against SHA256SUMS only')
    _work_dir_arg(w)
    w = wsub.add_parser('list', help='works in the directory')
    _work_dir_arg(w)
    p.set_defaults(func=pro_command('cmd_work'))


def main(argv=None):
    args = build_parser().parse_args(argv)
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
