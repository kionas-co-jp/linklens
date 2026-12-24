#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""The simulated network of tests/mock_env.py, served over SNMP, and a Zabbix set up to poll it: used by the Docker
demo (demo/demo.py).

The network is converted to SNMP simulator data files (snmpsim, one SNMP community per switch); cable changes
(unplug / move, kept in a state file) are applied to the network before. Traffic counters increase over time, so the
traffic / utilization items get real values. The Zabbix setup imports the template, enables the module, registers
the hosts and creates an API token for the CLI.

Call configure() first: the directory of the data files and the URL of the Zabbix frontend.
"""
import hashlib
import importlib.util
import json
import os
import random
import subprocess
import sys
import time
import urllib.error
import urllib.request

TESTS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(TESTS)
TEMPLATE = os.path.join(ROOT, 'template', 'linklens_lldp_snmp.yaml')
TEMPLATE_NAME = 'LinkLens LLDP by SNMP'
MODULE_ID, MODULE_PATH = 'linklens', 'modules/LinkLens'
ADMIN_USER, ADMIN_PASS = 'Admin', 'zabbix'
INTERVAL = '30s'  # {$LINKLENS.INTERVAL} of the simulated switches (template default 1m)
GROUPS = {'core': 'Network/Core', 'access': 'Network/Access', 'router': 'Network/Router'}

# set by configure()
DATA = SNMPREC = STATE = TOKEN_FILE = COUNTERS = URL = API_URL = None
# data files of other simulated devices, written by other tools in the same directory: kept by generate()
KEEP_SNMPREC = ('disc-',)
# time the SNMP simulator sees (the counters are computed for it)
clock = time.time
# extra_devices(mock_env): devices added to the network of mock_env (None: none)
extra_devices = None


def configure(data, url):
    """The directory of the data files (SNMP data, cable changes, counters, API token) and the frontend URL."""
    global DATA, SNMPREC, STATE, TOKEN_FILE, COUNTERS, URL, API_URL
    DATA = data
    SNMPREC = os.path.join(data, 'snmprec')
    STATE = os.path.join(data, 'state.json')
    TOKEN_FILE = os.path.join(data, 'zabbix_token')
    COUNTERS = os.path.join(data, 'counters.json')
    URL = url
    API_URL = url + 'api_jsonrpc.php'


# ============================================================================ network model -> snmprec
def load_network():
    """Fresh copy of the mock_env network with the scenario operations of state.json applied."""
    sys.path.insert(0, TESTS)
    sys.modules.pop('mock_env', None)  # always start from the pristine network
    import mock_env  # module level code only defines the network (seeded, deterministic)
    devs = mock_env.devs
    for op in read_state():
        try:
            mock_env.apply_op(op, devs)
        except ValueError as e:
            raise SystemExit(str(e))
    devs = dict(devs)
    for d in (extra_devices(mock_env) if extra_devices else ()):
        devs[d.name] = d
    return devs


def mock_faults():
    sys.path.insert(0, TESTS)
    import mock_env
    return mock_env.FAULTS


def mock_models():
    """{host: the model LinkLens shows} of the switches of the mock network."""
    sys.path.insert(0, TESTS)
    import mock_env
    return mock_env.MODELS


def walk_to_snmprec(text):
    """'.1.3... = TYPE: value' lines (net-snmp / Zabbix walk format) -> {oid: 'tag|value'}"""
    out = {}
    for line in text.splitlines():
        oid, _, rest = line.partition(' = ')
        typ, _, val = rest.partition(': ')
        oid = oid.lstrip('.')
        if typ == 'STRING':
            val = val[1:-1] if val.startswith('"') else val
            # (as hex also a text with spaces at either end: snmpsim would drop them, " " is an LLDP capability)
            if val and (not val.isprintable() or '|' in val or not val.isascii() or val != val.strip()):
                out[oid] = '4x|' + val.encode().hex()
            else:
                out[oid] = '4|' + val
        elif typ == 'Hex-STRING':
            out[oid] = '4x|' + val.replace(' ', '').lower()
        elif typ == 'INTEGER':
            out[oid] = '2|' + val
        elif typ == 'Gauge32':
            out[oid] = '66|' + val
        elif typ == 'IpAddress':
            out[oid] = '64|' + val
        elif typ == 'OID':
            out[oid] = '6|' + val.lstrip('.')
        elif typ == 'Timeticks':   # sysUpTime: build_snmprec() gives a running one
            continue
        else:
            raise ValueError('unsupported type in walk line: ' + line)
    return out


class Counters:
    """Counters that stay continuous across scenario changes and snmpsim restarts.

    Each counter is value(t) = offset + rate * t (t = Unix time), served with the snmpsim "numeric" variation
    (atime=1). When a scenario changes the rate (port up/down), the offset is recomputed so that the value at that
    moment is unchanged; offsets are kept in data/counters.json. Without this every scenario would make the
    counters jump and Zabbix would compute bogus traffic spikes (and fire utilization triggers).
    """

    def __init__(self):
        self.now = clock()
        try:
            with open(COUNTERS) as f:
                self.prev = json.load(f)
        except (OSError, ValueError):
            self.prev = {}
        self.cur = {}

    def get(self, key, tag, rate, base):
        # use exactly what snmpsim reads back from the file: an error in the rate is multiplied by the Unix time
        rate = float('%.3f' % rate)
        if key in self.prev:
            off, old_rate = self.prev[key]
            off += (old_rate - rate) * self.now
        else:
            off = base - rate * self.now  # first run: value now = base
        off = float(int(off))  # written with %d
        self.cur[key] = [off, rate]
        mod = 2 ** 32 if tag == '65' else 2 ** 64
        if rate <= 0:
            return '%s|%d' % (tag, int(off) % mod)
        # (settings are cached per snmpsim process: restart snmpsim after changing them)
        rate = ('%.3f' % rate).rstrip('0').rstrip('.')
        return '%s:numeric|atime=1,rate=%s,initial=%d%s' % (tag, rate, off, ',wrap=1' if tag == '65' else '')

    def save(self):
        with open(COUNTERS, 'w') as f:
            json.dump(self.cur, f)


def port_rates(dev, idx, speed_mbps):
    """Deterministic per-port traffic profile: (in Bytes/s, out Bytes/s, in err/s, out err/s)."""
    r = random.Random('%s:%d' % (dev.name, idx))
    bps_max = speed_mbps * 1e6 / 8
    # random load from 0.01 %: far above the few kbps of the devices of mock_env meant to be quiet, so no port is
    # as quiet as they are by chance
    util_in, util_out = 0.01 + r.random() ** 2 * 45, 0.01 + r.random() ** 2 * 30
    fix_in, fix_out = getattr(dev, 'util', {}).get(idx, (None, None))  # hot spots of mock_env (None: random)
    util_in = util_in if fix_in is None else fix_in
    util_out = util_out if fix_out is None else fix_out
    err = 0.05 if r.random() < 0.04 else 0
    err = getattr(dev, 'errors', {}).get(idx, err)
    return bps_max * util_in / 100, bps_max * util_out / 100, err, err / 2


def portlist(bridge_ports, n_ports):
    """Q-BRIDGE PortList: one bit per bridge port, first octet = ports 1-8, most significant bit first."""
    octets = bytearray((n_ports + 7) // 8)
    for bp in bridge_ports:
        octets[(bp - 1) // 8] |= 0x80 >> ((bp - 1) % 8)
    return octets.hex()


def vlan_records(dev):
    """dot1qPvid per bridge port and the static VLAN table (name / egress / untagged ports): trunks carry their
    VLANs tagged and the native VLAN (PVID) untagged; access ports are untagged members of their PVID."""
    rec = {}
    pvid, trunks = getattr(dev, 'pvid', {}), getattr(dev, 'trunks', {})
    bps = list(enumerate((p[0] for p in dev.ports), 1))  # (bridge port, ifIndex), as mock_env.walk_text
    for bp, idx in bps:
        if idx in pvid:
            rec['1.3.6.1.2.1.17.7.1.4.5.1.1.%d' % bp] = '66|%d' % pvid[idx]
    for vid, name in sorted(getattr(dev, 'vlans', {}).items()):
        egress = [bp for bp, idx in bps if vid in trunks.get(idx, ()) or pvid.get(idx, 1) == vid]
        untagged = [bp for bp, idx in bps if pvid.get(idx, 1) == vid]
        base = '1.3.6.1.2.1.17.7.1.4.3.1.'
        rec[base + '1.%d' % vid] = '4|' + name                                   # dot1qVlanStaticName
        rec[base + '2.%d' % vid] = '4x|' + portlist(egress, len(bps))            # dot1qVlanStaticEgressPorts
        rec[base + '4.%d' % vid] = '4x|' + portlist(untagged, len(bps))          # dot1qVlanStaticUntaggedPorts
        rec[base + '5.%d' % vid] = '2|1'                                         # dot1qVlanStaticRowStatus active
    return rec


def vlan_snmprecs(dev, mac_text):
    """{VLAN: data file} of a device that answers BRIDGE-MIB per VLAN: the bridge ports and the addresses of the VLAN,
    from its whole MAC address table in Q-BRIDGE-MIB form (mock_env.mac_walk_texts())."""
    fdb = '.1.3.6.1.2.1.17.7.1.2.2.1.2.'
    by_vlan = {vid: {} for vid in dev.vlans}
    for line in mac_text.split('\n'):
        if line.startswith(fdb):
            vid, _, mac = line[len(fdb):].partition(' = ')[0].partition('.')
            port = line.rpartition(': ')[2]
            rec = by_vlan.setdefault(int(vid), {})
            rec['1.3.6.1.2.1.17.4.3.1.2.' + mac] = '2|' + port      # dot1dTpFdbPort
            rec['1.3.6.1.2.1.17.4.3.1.3.' + mac] = '2|3'            # dot1dTpFdbStatus learned
    out = {}
    for vid, rec in by_vlan.items():
        rec['1.3.6.1.2.1.1.3.0'] = '67|123456'
        for bp, (idx, *_r) in enumerate(dev.ports, 1):
            rec['1.3.6.1.2.1.17.1.4.1.2.%d' % bp] = '2|%d' % idx    # dot1dBasePortIfIndex
        rec['1.3.6.1.6.3.10.2.1.3.0'] = '2|1'
        oids = sorted(rec, key=lambda o: [int(x) for x in o.split('.')])
        out[vid] = ''.join('%s|%s\n' % (oid, rec[oid]) for oid in oids)
    return out


def build_snmprec(dev, walk_text, ctr):
    rec = walk_to_snmprec(walk_text)
    r = random.Random(dev.name)
    if not (getattr(dev, 'device', None) or {}).get('descr'):   # else the one of the device (mock_env Dev.device)
        rec['1.3.6.1.2.1.1.1.0'] = '4|LinkLens simulated switch %s (snmpsim)' % dev.name
    rec['1.3.6.1.2.1.1.2.0'] = '6|1.3.6.1.4.1.8072.3.2.10'
    # sysUpTime (1/100 s) restarts with snmpsim, like a rebooted switch
    rec['1.3.6.1.2.1.1.3.0'] = '67:numeric|rate=100,initial=%d' % r.randint(10 ** 6, 10 ** 9)
    rec['1.3.6.1.2.1.1.4.0'] = '4|noc@example.local'
    rec['1.3.6.1.2.1.1.6.0'] = '4|LinkLens simulated network'
    for idx, _nm, _descr, sp in dev.ports:
        up = dev.oper.get(idx) == 1 and dev.admin.get(idx) == 1
        rin, rout, ein, eout = port_rates(dev, idx, sp) if up else (0, 0, 0, 0)
        pr = random.Random('%s:%d:base' % (dev.name, idx))  # per port: independent of other ports' state
        base_in, base_out, base_err = pr.randint(0, 10 ** 12), pr.randint(0, 10 ** 12), pr.randint(0, 50)

        def c(oid, tag, rate, base):
            rec['%s.%d' % (oid, idx)] = ctr.get('%s:%s.%d' % (dev.name, oid, idx), tag, rate, base)
        rec['1.3.6.1.2.1.2.2.1.5.%d' % idx] = '66|%d' % min(sp * 10 ** 6, 4294967295)   # ifSpeed
        c('1.3.6.1.2.1.2.2.1.10', '65', rin, base_in)             # ifInOctets (32-bit)
        c('1.3.6.1.2.1.2.2.1.16', '65', rout, base_out)           # ifOutOctets
        c('1.3.6.1.2.1.2.2.1.14', '65', ein, base_err)            # ifInErrors
        c('1.3.6.1.2.1.2.2.1.20', '65', eout, 0)                  # ifOutErrors
        c('1.3.6.1.2.1.31.1.1.1.6', '70', rin, base_in)           # ifHCInOctets (64-bit)
        c('1.3.6.1.2.1.31.1.1.1.10', '70', rout, base_out)        # ifHCOutOctets
    if getattr(dev, 'vlan_mib', 'q-bridge') != 'cisco':   # as Cisco IOS: no Q-BRIDGE-MIB
        rec.update(vlan_records(dev))
    # snmpEngineTime: real agents have OIDs after IF-MIB
    rec['1.3.6.1.6.3.10.2.1.3.0'] = '2|%d' % r.randint(10 ** 5, 10 ** 7)
    oids = sorted(rec, key=lambda o: [int(x) for x in o.split('.')])
    return ''.join('%s|%s\n' % (oid, rec[oid]) for oid in oids)


def generate():
    sys.path.insert(0, TESTS)
    devs = load_network()
    import mock_env
    os.makedirs(SNMPREC, exist_ok=True)
    ctr = Counters()
    # MAC address tables, ARP tables of the L3 switches (template 7.0-9), IP addresses (7.0-10)
    mac_texts = mock_env.mac_walk_texts(devs)
    names = set()

    def write(name, content):
        # written next to it, then renamed over it: a running snmpsim never finds the file missing
        path = os.path.join(SNMPREC, name)
        with open(path + '.tmp', 'w') as f:
            f.write(content)
        os.replace(path + '.tmp', path)
        names.add(name)
    for d in devs.values():
        mac_text = mac_texts.get(d.name, '')
        cisco = getattr(d, 'vlan_mib', 'q-bridge') == 'cisco'
        # port details, optical levels, Cisco VLAN MIBs, routing neighbors, the model (template 7.0-11); the walk of
        # the ports last: the same interfaces, and the bridge ports of every port
        texts = [mock_env.detail_walk_text(d), mock_env.dom_walk_text(d), mock_env.cisco_walk_text(d),
                 mock_env.l3_walk_text(d), mock_env.device_walk_text(d)]
        if getattr(d, 'hub', None):   # the ports of the switching hubs of a Yamaha RTX (linklens.hub)
            texts.append(mock_env.hub_walk_text(d))
        texts.append(mock_env.walk_text(d))
        if mac_text:
            texts.append(mock_env.vlan1_fdb_text(d, mac_text) if cisco else mac_text)
        write(d.name + '.snmprec', build_snmprec(d, '\n'.join(texts), ctr))
        if cisco:
            # as Cisco IOS: the MAC address table of a VLAN under the community "<community>@<VLAN>" (BRIDGE-MIB);
            # read by the external check template/externalscripts/linklens_ciscofdb.sh
            for vid, content in vlan_snmprecs(d, mac_text).items():
                write('%s@%d.snmprec' % (d.name, vid), content)
    for f in os.listdir(SNMPREC):  # devices no longer in the network (not those of the lab's test beds)
        if f.endswith('.snmprec') and f not in names and not f.startswith(KEEP_SNMPREC):
            os.remove(os.path.join(SNMPREC, f))
    ctr.save()
    return devs


# ============================================================================ cable changes
def read_state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def write_state(ops):
    os.makedirs(DATA, exist_ok=True)
    with open(STATE, 'w') as f:
        json.dump(ops, f, indent=1)


def has_faults(ops):
    return any(op[3:4] == ['fault'] for op in ops)


def load_network_check(ops):
    old = read_state()
    write_state(ops)
    try:
        load_network()
    except SystemExit:
        write_state(old)
        raise
    finally:
        sys.modules.pop('mock_env', None)


# ============================================================================ Zabbix API and setup
class Api:
    def __init__(self, token=None):
        self.token = token

    def call(self, method, params=None, timeout=60):
        body = json.dumps({'jsonrpc': '2.0', 'method': method, 'params': params if params is not None else {},
                           'id': 1}).encode()
        headers = {'Content-Type': 'application/json-rpc'}
        # Zabbix refuses these methods with an authorization header (as ZabbixAPI of cli/linklens_cli.py)
        if self.token and method not in ('apiinfo.version', 'user.login', 'user.checkAuthentication'):
            headers['Authorization'] = 'Bearer ' + self.token
        req = urllib.request.Request(API_URL, data=body, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            res = json.loads(r.read().decode())
        if 'error' in res:
            raise RuntimeError('%s: %s %s' % (method, res['error'].get('message'), res['error'].get('data')))
        return res['result']


def wait_for_zabbix(timeout=300):
    api = Api()
    t0 = time.time()
    last = ''
    while time.time() - t0 < timeout:
        try:
            api.token = api.call('user.login', {'username': ADMIN_USER, 'password': ADMIN_PASS}, timeout=10)
            return api
        except (urllib.error.URLError, OSError, RuntimeError, ValueError) as e:
            msg = str(e)
            if msg != last:
                print('  waiting for Zabbix frontend/DB ... (%s)' % msg[:100])
                last = msg
            time.sleep(3)
    raise SystemExit('Zabbix did not become ready in %ds (%s)' % (timeout, last))


def import_template(api):
    with open(TEMPLATE, encoding='utf-8') as f:
        src = f.read()
    full = {'createMissing': True, 'updateExisting': True, 'deleteMissing': True}
    api.call('configuration.import', {'format': 'yaml', 'source': src, 'rules': {
        'template_groups': {'createMissing': True, 'updateExisting': True},
        'templates': {'createMissing': True, 'updateExisting': True},
        'items': full, 'discoveryRules': full, 'triggers': full, 'graphs': full,
        'valueMaps': full, 'templateDashboards': full, 'templateLinkage': {'createMissing': True}}})
    t = api.call('template.get', {'output': ['templateid'], 'filter': {'host': TEMPLATE_NAME}})
    return t[0]['templateid']


def enable_module(api, module_id=MODULE_ID, path=MODULE_PATH):
    # same as Administration > General > Modules > Scan directory + Enable
    # (relative_path is "<modules|widgets>/<dir>" relative to the frontend root)
    mods = api.call('module.get', {'output': ['moduleid', 'id', 'status', 'relative_path'],
                                   'filter': {'id': module_id}})
    wrong = [m['moduleid'] for m in mods if m['relative_path'] != path]
    if wrong:
        api.call('module.delete', wrong)
        mods = [m for m in mods if m['moduleid'] not in wrong]
    if not mods:
        api.call('module.create', [{'id': module_id, 'relative_path': path, 'status': 1}])
        return 'registered + enabled'
    if str(mods[0]['status']) != '1':
        api.call('module.update', [{'moduleid': mods[0]['moduleid'], 'status': 1}])
        return 'enabled'
    return 'already enabled'


def group_ids(api):
    ids = {}
    for key, name in GROUPS.items():
        g = api.call('hostgroup.get', {'output': ['groupid'], 'filter': {'name': name}})
        ids[key] = g[0]['groupid'] if g else api.call('hostgroup.create', {'name': name})['groupids'][0]
    return ids


def port_signature(d):
    """Identity of a simulated switch: its ports. A changed signature means the host must be re-created."""
    return hashlib.md5(';'.join('%s:%s:%s' % (i, n, sp) for i, n, _ds, sp in d.ports).encode()).hexdigest()[:16]


def ensure_hosts(api, devs, templateid):
    """Sync the hosts with the network of mock_env: create missing ones, delete hosts that are no longer in it,
    re-create hosts whose ports changed (old LLD items would linger otherwise). Maps, layouts, users stay."""
    gids = group_ids(api)
    created, removed = [], []
    # the tag "lab: linklens" marks the hosts set up here
    existing = {h['host']: h for h in api.call('host.get', {
        'output': ['hostid', 'host'], 'tags': [{'tag': 'lab', 'value': 'linklens'}],
        'selectMacros': ['macro', 'value']})}
    servers = dict(mock_env_servers())
    for name, h in existing.items():
        if name != 'rt01' and name not in devs and name not in servers:
            api.call('host.delete', [h['hostid']], timeout=900)  # dc-n9516: 23,000 items
            removed.append(name)
    for d in devs.values():
        sig = port_signature(d)
        h = existing.get(d.name)
        cisco = getattr(d, 'vlan_mib', 'q-bridge') == 'cisco'
        macros = [{'macro': '{$SNMP_COMMUNITY}', 'value': d.name,
                   'description': 'LinkLens: snmpsim selects the device data file by community'},
                  {'macro': '{$LINKLENS.INTERVAL}', 'value': getattr(d, 'interval', None) or INTERVAL},
                  {'macro': '{$LAB.PORTS}', 'value': sig,
                   'description': 'LinkLens: port signature, the host is re-created when it changes'},
                  {'macro': '{$LINKLENS.MAC.INTERVAL}', 'value': '1m',
                   'description': 'LinkLens: MAC address table / ARP table every minute (template default 10m)'},
                  {'macro': '{$LINKLENS.DETAIL.INTERVAL}', 'value': '1m',
                   'description': 'LinkLens: port details, Cisco VLANs, routing every minute (template default 10m)'}]
        if cisco:   # the MAC address table per VLAN (external check; the simulator listens on port 1161)
            macros += [{'macro': '{$LINKLENS.CISCO.FDB}', 'value': '1'},
                       {'macro': '{$LINKLENS.CISCO.FDB.OPTIONS}', 'value': 'port=1161'}]
        if h and any(m['macro'] == '{$LAB.PORTS}' and m['value'] == sig for m in h.get('macros', [])):
            have = {m['macro']: m['value'] for m in h['macros']}
            if any(have.get(m['macro']) != m['value'] for m in macros):
                api.call('host.update', {'hostid': h['hostid'], 'macros': macros})
            continue
        if h:  # ports changed (or created by an older version): start over with a clean host
            api.call('host.delete', [h['hostid']], timeout=900)  # dc-n9516: 23,000 items
        group = getattr(d, 'group', None) or ('core' if d.name.startswith('core') else 'access')
        api.call('host.create', {
            'host': d.name, 'groups': [{'groupid': gids[group]}],
            'templates': [{'templateid': templateid}],
            'interfaces': [{'type': 2, 'main': 1, 'useip': 0, 'ip': '', 'dns': 'snmpsim', 'port': '1161',
                            'details': {'version': 2, 'bulk': 1, 'community': '{$SNMP_COMMUNITY}'}}],
            'macros': macros,
            'tags': [{'tag': 'lab', 'value': 'linklens'}]})
        created.append(d.name + (' (re-created)' if h else ''))
    # router: plain Zabbix host without the template; LinkLens resolves it from LLDP (name / management IP)
    if not api.call('host.get', {'output': ['hostid'], 'filter': {'host': 'rt01'}}):
        api.call('host.create', {
            'host': 'rt01', 'name': 'RT01', 'groups': [{'groupid': gids['router']}],
            'interfaces': [{'type': 2, 'main': 1, 'useip': 1, 'ip': '10.0.0.254', 'dns': '', 'port': '161',
                            'details': {'version': 2, 'bulk': 1, 'community': 'public'}}],
            'tags': [{'tag': 'lab', 'value': 'linklens'}]})
        created.append('rt01')
    # servers without LLDP (Zabbix agent interface, no template): found on the map by the MAC address / ARP tables
    for name, ip in servers.items():
        if not api.call('host.get', {'output': ['hostid'], 'filter': {'host': name}}):
            api.call('host.create', {
                'host': name, 'groups': [{'groupid': gids['router']}],
                'interfaces': [{'type': 1, 'main': 1, 'useip': 1, 'ip': ip, 'dns': '', 'port': '10050'}],
                'tags': [{'tag': 'lab', 'value': 'linklens'}]})
            created.append(name)
    return created, removed


def mock_env_servers():
    """(host, IP address) of the servers of mock_env (Zabbix hosts without LLDP, found by the MAC address table)."""
    sys.path.insert(0, TESTS)
    import mock_env
    return mock_env.SERVERS


def ensure_token(api):
    uid = api.call('user.get', {'output': ['userid'], 'filter': {'username': ADMIN_USER}})[0]['userid']
    old = api.call('token.get', {'output': ['tokenid'], 'filter': {'name': 'linklens-lab', 'userid': uid}})
    if old:
        api.call('token.delete', [t['tokenid'] for t in old])
    tid = api.call('token.create', {'name': 'linklens-lab', 'userid': uid})['tokenids'][0]
    token = api.call('token.generate', [tid])[0]['token']
    fd = os.open(TOKEN_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(token)
    return token


# ============================================================================ data collection
def lab_hostids(api):
    hosts = api.call('host.get', {'output': ['hostid'], 'tags': [{'tag': 'lab', 'value': 'linklens'}]})
    return [h['hostid'] for h in hosts]


def check_now(api):
    items = api.call('item.get', {'output': ['itemid'], 'hostids': lab_hostids(api),
                                  'filter': {'key_': ['linklens.walk', 'linklens.device', 'linklens.device.serial']}})
    if items:
        try:
            api.call('task.create', [{'type': 6, 'request': {'itemid': i['itemid']}} for i in items])
        except RuntimeError as e:  # e.g. configuration cache not synced yet
            print('  (execute now skipped: %s)' % e)
    return len(items)


def collection_state(api):
    hids = lab_hostids(api)
    ports = api.call('item.get', {'output': ['hostid', 'lastclock', 'state', 'error'], 'hostids': hids,
                                  'filter': {'key_': 'linklens.ports'}, 'selectHosts': ['host']})
    # port table: stored in parts (template 7.0-4+); linklens.ports itself is stored only by older templates
    parts = per_host_items(api, hids, 'linklens.ports.part[')
    walk = {i['hostid']: i for i in api.call('item.get', {'output': ['hostid', 'state', 'error'], 'hostids': hids,
                                                          'filter': {'key_': 'linklens.walk'}})}

    per, nbr = per_host_items(api, hids, 'linklens.if.in.bps['), per_host_items(api, hids, 'linklens.nbr[')
    rows = []
    for p in ports:
        w = walk.get(p['hostid'], {})
        n, v = per.get(p['hostid'], [0, 0])
        nn, nv = nbr.get(p['hostid'], [0, 0])
        pn, pv = parts.get(p['hostid'], [0, 0])
        rows.append({'host': p['hosts'][0]['host'], 'ports_json': (pn > 0 and pv == pn) or int(p['lastclock']) > 0,
                     'parts': pn,
                     'error': w.get('error') if str(w.get('state')) == '1' else '',
                     'traffic_items': n, 'traffic_values': v, 'nbr_items': nn, 'nbr_values': nv})
    return sorted(rows, key=lambda r: r['host'])


def per_host_items(api, hids, prefix):
    """hostid -> [items whose key starts with prefix, items of them with a value]"""
    out = {}
    for i in api.call('item.get', {'output': ['hostid', 'lastclock'], 'hostids': hids,
                                   'search': {'key_': prefix}, 'startSearch': True}):
        s = out.setdefault(i['hostid'], [0, 0])
        s[0] += 1
        s[1] += int(i['lastclock']) > 0
    return out


def print_state(rows):
    print('  %-12s %-10s %-14s %-15s %s' % ('host', 'ports JSON', 'traffic items', 'neighbor items', 'error'))
    for r in rows:
        print('  %-12s %-10s %-14s %-15s %s' % (r['host'], 'ok' if r['ports_json'] else '-',
                                                '%d/%d' % (r['traffic_values'], r['traffic_items']),
                                                '%d/%d' % (r['nbr_values'], r['nbr_items']), r['error'] or ''))


def collection_complete(rows):
    return bool(rows) and all(r['ports_json'] and r['traffic_items'] and r['traffic_values'] == r['traffic_items']
                              and r['nbr_items'] and r['nbr_values'] == r['nbr_items'] for r in rows)


def wait_collection(api, timeout):
    t0, kicked = time.time(), set()
    while time.time() - t0 < timeout:
        rows = collection_state(api)
        if collection_complete(rows):
            return rows
        errs = [r for r in rows if r['error']]
        if errs and time.time() - t0 > 90:
            print_state(rows)
            raise SystemExit('SNMP collection errors (see above)')
        stage = sum(r['ports_json'] for r in rows), sum(r['traffic_values'] for r in rows)
        print('  %3ds: ports JSON %d/%d hosts, traffic values %d' % (time.time() - t0, stage[0], len(rows), stage[1]))
        if int(time.time() - t0) // 40 not in kicked:  # nudge the walk (also re-runs LLD -> per-port items)
            kicked.add(int(time.time() - t0) // 40)
            check_now(api)
        time.sleep(10)
    rows = collection_state(api)
    print_state(rows)
    print('  (not complete yet: Zabbix keeps collecting)')
    return rows


# ============================================================================ CLI
def cli_python():
    """Python with "requests" for the CLI: this one if it has it, else a private venv in the data directory."""
    if importlib.util.find_spec('requests'):
        return sys.executable
    venv = os.path.join(DATA, 'venv')
    py = os.path.join(venv, 'bin', 'python')
    if not os.path.exists(py):
        print('creating %s (requests for the CLI)' % os.path.relpath(venv, ROOT), file=sys.stderr)
        subprocess.run([sys.executable, '-m', 'venv', venv], check=True)
        subprocess.run([py, '-m', 'pip', 'install', '-q', '--disable-pip-version-check', 'requests', 'urllib3<2'],
                       check=True)
    return py


def run_cli(argv, root=ROOT):
    """cli/linklens_cli.py of root with argv, against the Zabbix set up (its URL and API token): the exit code."""
    if not os.path.exists(TOKEN_FILE):
        raise SystemExit('no API token yet: the Zabbix setup has not finished')
    with open(TOKEN_FILE) as f:
        env = dict(os.environ, ZABBIX_URL=URL, ZABBIX_TOKEN=f.read().strip())
    return subprocess.call([cli_python(), os.path.join(root, 'cli', 'linklens_cli.py')] + list(argv), env=env)
