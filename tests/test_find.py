# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""The search of the demo page gives what the CLI gives (the PHP module mirrors both): where a device is connected
(find of tests/demo_server.js / find_endpoints()), what a search text is (classifyQuery() / classify_query()) and the
network devices not in Zabbix (discover / discover()). The page gets the data of
the mock network of tests/mock_env.py (writes no files). Also the links of the map of the CLI and the PHP module: one
per cable (GRAPHS). With PHP also the model of a device and the port details as
the module reads them (PortDetails::device() / device_fields(), PortDetails::fields() / detail_fields()).

With PHP (the command "php", or the one in LINKLENS_PHP, e.g. "docker run --rm -i -v $PWD:/src -w /src php:8.3-cli php")
the same cases also go through the PHP module (tests/php_logic.php: EndpointFinder::classify(), LinkLensViews::fmtNumber(), PortDetails::device(), PortDetails::fields(), EndpointFinder::macHasPart()).

  python3 tests/build_demo.py && python3 tests/test_find.py
"""
import asyncio
import json
import os
import shlex
import shutil
import subprocess
import sys
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mock_env  # noqa: E402

pm = mock_env.pm
T = 'LinkLens._test'
D = 'LinkLensDemoServer'  # tests/demo_server.js: the server of the demo page

QUERIES = [
    '10.0.10.5', '10.0.10', '10.0.10.', '10.0', '10.0.2.50', '192.168.50.10', '203.0.113.2', '10.9.9.9',
    '00:aa:bb:00:01:02', '00aa.bb00.0102', '00-AA-BB-00-01-02', '00aabb', '3c:52:82', '3c5282030', 'aa:bb', '0102',
    '00:50:56', 'ffff.ffff.ffff', 'core-sw01', 'CORE', 'file-srv', 'access', 'zz-none', '', '  10.0.10.5  ', '10', 'ap',
    # LLDP / CDP neighbors: by system name, management address, chassis ID (a part of it), not in Zabbix
    'ap-1f-01', 'PRN-', 'esxi', '10.0.99.', '10.0.99.11', '00:11:22:33', 'isp-gw01', 'SEP00AABB01',
]
TEXTS = QUERIES + ['1.2.3.4.5', '256.1.1.1', '10.0.0.300', '1.2', '1.', 'abcd', 'ab:cd', 'abc', 'abcdef', 'beef',
                   'dead.beef', 'g0:11:22', '0123456789abc', '00:aa:bb:00:01:02:03', '0011.2233.4455', '192.168', 'x.y']
# a part of a MAC address in an address: from the start of an octet only ([address, part, expected])
MAC_PARTS = [['001122334455', '0011', True], ['001122334455', '1122', True], ['001122334455', '334455', True],
             ['a0011f223344', '0011', False], ['001122334455', '0112', False], ['0a0a0a0a0a0a', 'a0a0', False],
             ['0a0a0a0a0a0a', '0a0a', True], ['00112233aabb', '00112', True], ['000112233aab', '0011', False]]


# the template gives one decimal: no values half way between two of them (the languages round those differently)
# LLDP / CDP capabilities of a neighbor -> a candidate of the network devices not in Zabbix (both editions): a bridge or
# a router, but no phone (an IP phone with a PC port announces a bridge too) or station; access points and hypervisors
# stay
CAPS = [(['bridge'], True), (['router'], True), (['bridge', 'router'], True), (['bridge', 'wlan'], True),
        (['bridge', 'phone'], False), (['router', 'station'], False), (['phone'], False), (['wlan'], False), ([], False)]
# management addresses of neighbors: a candidate for a new host or not (Discovery::hostAddress())
HOST_ADDRESSES = [('192.168.1.1', True), ('172.16.0.254', True), ('223.255.255.1', True), ('0.0.0.0', False),
                  ('0.1.2.3', False), ('127.0.0.1', False), ('169.254.169.254', False), ('169.253.1.1', True),
                  ('224.0.0.1', False), ('240.0.0.1', False), ('255.255.255.255', False), ('010.0.0.1', False),
                  ('10.0.0.256', False), ('\u0661\u0660.0.0.1', False), ('10.0.0', False), (' 10.0.0.1', False)]
NUMBERS = [0, 1, -1, 6.3, -3.2, -18.5, 12.44, 12.46, -0.04, 0.04, 100, '7.0', -2.0, 15.4, None, '']
# ... as text: one decimal at most, without a trailing ".0" (fmtNum1() of the page, LinkLensViews::fmtNumber())
NUMBER_TEXTS = ['0', '1', '-1', '6.3', '-3.2', '-18.5', '12.4', '12.5', '0', '0', '100', '7', '-2', '15.4', '', '']

# linklens.device values (template/src/device.js), also broken ones
DEVICES = [
    {'v': 1, 'model': 'C9300-48P', 'name': 'Cisco Catalyst 9300 Series', 'members': 2, 'serial': 'FOC1', 'version':
     '17.12.04', 'descr': 'Cisco IOS Software'},
    {'v': 1, 'model': '', 'name': '', 'members': 1, 'serial': '', 'version': '', 'descr': 'Linux sw1'},
    {'v': 1, 'model': '', 'descr': ''}, {}, {'model': ' X1 ', 'members': '3', 'serial': 5, 'descr': None},
    {'model': 'M' * 70, 'name': 'ü' * 90, 'members': 5000, 'version': 'v' * 65, 'descr': 'd' * 210},
    {'model': '型番テスト', 'members': 1.5},
]
# ports of the port detail items as PortDetails::fields() / detail_fields() read them; hub: the ports of a built-in
# switching hub (Yamaha RTX, template 7.0-13)
PORT_FIELDS = [
    {'lag': 'Po1', 'dx': 3, 'stp': 5, 'poe': [3, 4, 6.3], 'rx': -3.4, 'tx': -2.2, 'x': 'SFP-10GBase-SR', 'pvid': 10,
     'tag': '10,20-30'},
    {'hub': [1, 2, 2, 2]}, {'hub': [2, 0, 1, 9, True, 'x']}, {'hub': [1]}, {'hub': [1] * 65}, {'hub': 'up'},
    {'dx': 1, 'stp': 1, 'poe': [9], 'rx': -70, 'x': ' \x01 ', 'pvid': 5000, 'tag': '1;2'}, {},
    # the MTU of a port (template 7.0-19): 64..65535
    {'mtu': 9216}, {'mtu': 64}, {'mtu': 63}, {'mtu': 65536}, {'mtu': 1500.5}, {'mtu': '1500'}, {'mtu': 0},
    {'mtu': -1},
]

# the ends of a link (LinkLensRepository::mismatch() / mismatch()): speed, duplex (an MTU is no mismatch: devices
# report different things as it); only when both are up
UP = {'oper': 1}
MISMATCHES = [
    [dict(UP, speed=1000000000), dict(UP, speed=100000000)], [dict(UP, speed=1e9), dict(UP, speed=1000000000)],
    [dict(UP, speed=0), dict(UP, speed=1e8)], [dict(UP, speed=None), dict(UP, speed=1e8)],
    [dict(UP, duplex='half'), dict(UP, duplex='full')], [dict(UP, duplex='full'), dict(UP)],
    [dict(UP, mtu=1500), dict(UP, mtu=1522)], [dict(UP, mtu=1500), dict(UP, mtu=1523)],
    [dict(UP, mtu=9000), dict(UP, mtu=9216)], [dict(UP, mtu=8999), dict(UP, mtu=9216)],
    [dict(UP, mtu=0), dict(UP, mtu=9216)],
    [dict(UP, speed=1e9, duplex='full', mtu=1500), dict(UP, speed=1e8, duplex='half', mtu=9216)],
    [{'oper': 2, 'speed': 1e9}, dict(UP, speed=1e8)], [{'speed': 1e9}, {'speed': 1e8}],
]
# the PoE power sources of linklens.portx (PortDetails::poe() / poe_fields())
POES = [
    {'pse': [[1, 370, 52, 1], [2, 740, 703, 1]]}, {'pse': [[1, 3, 1, 3]]}, {'pse': [[1, 0, 0, 1], [2, 'x', 1]]},
    {'pse': [[1, 1000, 1001, 9]]}, {'pse': [[1, 1000001, 1]]}, {'pse': 'x'}, {}, {'pse': [[1, 300, 1]]},
]
# MAC addresses in any notation: listed (MA-L, MA-M, MA-S / IAB), locally administered, group, not an address
VENDOR_MACS = ['00:50:56:00:00:01', '0050.c200.1234', '3C-52-82-00-00-01', '02:42:ac:11:00:02', '01:00:5e:00:00:01',
               'ff:ff:ff:ff:ff:ff', 'rt01-chassis', '', '70:b3:d5:00:10:01', 'fc:ff:ff:ff:ff:ff']

# the counts of the summary with the ports of the switching hubs one by one (PortDetails::hubCounts()): LAN1 and LAN2
# hubs of 4 ports, LAN5 a hub administratively down, WAN1 a hub not shown, LAN6 a "hub" of one port (the interface)
HUB_PORTS = [
    {'ifindex': 1, 'name': 'LAN1', 'show': True, 'admin': 1, 'oper': 1},
    {'ifindex': 2, 'name': 'LAN2', 'show': True, 'admin': 1, 'oper': 1},
    {'ifindex': 3, 'name': 'LAN3', 'show': True, 'admin': 1, 'oper': 1},
    {'ifindex': 4, 'name': 'LAN4', 'show': True, 'admin': 1, 'oper': 2},
    {'ifindex': 5, 'name': 'LAN5', 'show': True, 'admin': 2, 'oper': 2},
    {'ifindex': 6, 'name': 'LAN6', 'show': True, 'admin': 1, 'oper': 1},
    {'ifindex': 91, 'name': 'WAN1', 'show': False, 'admin': 1, 'oper': 1}]
HUB_COUNTS = [
    ({'ports': HUB_PORTS, 'hubs': {'1': ['up', 'down', 'down', 'down'], '2': ['down', 'up', 'unknown', 'up'],
                                   '5': ['up', 'down'], '6': ['up'], '91': ['up', 'up']}},
     {'ports': 13, 'up': 5, 'down': 5, 'admin_down': 2}),
    ({'ports': HUB_PORTS, 'hubs': {}}, {'ports': 6, 'up': 4, 'down': 1, 'admin_down': 1})]

# port tables as an item value may hold them (a trapper item, history.push, another template): what the CLI and the
# module keep of them (clean_table() / LinkLensRepository::cleanTable())
TABLE_PORTS = [
    {'ifindex': '1e3', 'name': 'Gi\t1/0/1\r\n', 'alias': 'a\x00b', 'descr': True, 'mac': 5, 'tagged_vlans': '1-5\x7f',
     'speed': '100', 'oper': True, 'note': 'x\x1fy' + 'z' * 300, 'num': ' 12 ', 'big': '1e400', 'f': 1.5, 'flag': False,
     'list': [1], 'triggerid': '99', 'itemids': {'in.bps': '1'}, 'problem': True, 'fdb': {'n': 1}, 'in_bps': 5,
     'util_in': 50, 'poe': [1, 0, 1], 'lag': 'Po1', 'stp': 'blocking', 'hub': [1, 2], 'xcvr': 'SFP', 'rx_dbm': -3,
     'nbrs': [{'sysname': 's\x00w' + 'x' * 300, 'sys_desc': 'd' * 20000, 'proto': 'CDP', 'caps': ['bridge\x01', 5],
               'n': '1e3', 'b': True, 'w': 'word', 'hostid': '5', 'node': 'h:5', 'f': 2.5},
              {'proto': 'cdp', 'sys_desc': None}, {'proto': None}, {}]},
    {'ifindex': 2, 'descr': None, 'tagged_vlans': None, 'nbrs': []},
    {'ifindex': -1, 'name': 'gone'}, {'ifindex': '12abc'}, {'name': 'no ifindex'}]
TABLES = [{'v': 1, 'lldp_unmapped': '3', 'ports': TABLE_PORTS,
           'local': {'chassis_id': 'aa\x00bb', 'sysname': 'sw\t01', 'vlans': {'10': 'v\n10', '20': 7}}}]
# the hosts of a map (LinkLensRepository::mapScope()): [hosts in name order, their port rows, the host limit], the
# hosts kept: a host whose rows do not fit (its statistics are an item value) hides no host after it
MAP_SCOPES = [
    ([['1', 30000], ['2', 100], ['3', 100]], 10, ['2', '3']),
    ([['1', 100], ['2', 1000000], ['3', 100]], 10, ['1', '3']),
    ([['1', 15000], ['2', 10000], ['3', 5000]], 10, ['1', '3']),
    ([['1', 30000], ['2', 30000]], 10, ['1']),
    ([['1', 1], ['2', 1], ['3', 1]], 2, ['1', '2'])]
# the addresses of a request to register (Discovery::requested()): the first 100 different texts, the number of the
# others
REQUESTED = ['a', 'b', 'a', 5, None] + ['10.0.0.%d' % i for i in range(105)]


def graph_port(ifindex, name, descr='', nbr=None):
    """A port of a host of GRAPHS; nbr: (hostid, port ID, port description) of its LLDP neighbor."""
    nbrs = [{'hostid': nbr[0], 'node': 'h:' + nbr[0], 'host_name': 'sw' + nbr[0], 'host_tech': 'sw' + nbr[0],
             'port_id': nbr[1], 'port_desc': nbr[2], 'port_subtype': 5}] if nbr else []
    return {'ifindex': ifindex, 'name': name, 'descr': descr or name, 'mac': '', 'oper': 1, 'speed': 1e10, 'nbrs': nbrs,
            'in_bps': None, 'out_bps': None, 'util_in': None, 'util_out': None, 'problem': None}


# the links of the map between two hosts (sw1, sw2), one per cable: (what, ports of sw1, ports of sw2, the ends of the
# links). A description can be on several ports (both members of a stack, a link aggregation and its port): the port ID
# counts first, the description only where no port has that ID
GRAPHS = [
    ('one description on the ports of both members of a stack',
     [graph_port(25, 'port1.0.25', nbr=('2', 'port1.0.1', 'to sw1')),
      graph_port(26, 'port1.0.26', nbr=('2', 'port2.0.1', 'to sw1'))],
     [graph_port(5001, 'port1.0.1', 'to sw1', ('1', 'port1.0.25', 'port1.0.25')),
      graph_port(6001, 'port2.0.1', 'to sw1', ('1', 'port1.0.26', 'port1.0.26'))],
     [('port1.0.25', 'port1.0.1'), ('port1.0.26', 'port2.0.1')]),
    ('one description on a link aggregation and its port',
     [graph_port(28, 'port1.0.28', nbr=('2', 'port1.1.18', 'to sw1'))],
     [graph_port(4518, 'po18', 'to sw1'), graph_port(5018, 'port1.1.18', 'to sw1', ('1', 'port1.0.28', 'port1.0.28'))],
     [('port1.0.28', 'port1.1.18')]),
    ('a port ID that no port has: the port that sees us, by our port ID before our description',
     [graph_port(25, 'port1.0.25', nbr=('2', 'port1.0.1', 'to sw1')),
      graph_port(26, 'port1.0.26', nbr=('2', 'port2.0.1', 'to sw1'))],
     [graph_port(5001, 'port1.0.1', 'to sw1', ('1', 'slot 25', '')),
      graph_port(6001, 'port2.0.1', 'to sw1', ('1', 'slot 26', ''))],
     [('port1.0.25', 'port1.0.1'), ('port1.0.26', 'port2.0.1')]),
    ('a port ID that no port has, seen from one end only: the port with the description',
     [graph_port(1, 'Gi1/0/1', nbr=('2', 'slot 7', 'uplink'))],
     [graph_port(7, 'eth7', 'uplink')],
     [('Gi1/0/1', 'eth7')]),
]


def graph_hosts(case, order):
    """The hosts of a case of GRAPHS as the repository has them (hostid: entry), in the order given."""
    ports = {'1': case[1], '2': case[2]}
    return {h: {'hostid': h, 'host': 'sw' + h, 'name': 'sw' + h, 'ip': '', 'ports': ports[h]} for h in order}


def link_ends(links):
    """The ends of the links as in GRAPHS: (port of sw1, port of sw2), sorted; every link is listed."""
    return sorted((k['a_port'], k['b_port']) if k['a'] == 'h:1' else (k['b_port'], k['a_port']) for k in links)


def php_logic(cases):
    """The results of tests/php_logic.php for the cases, None without PHP."""
    cmd = shlex.split(os.environ.get('LINKLENS_PHP', '')) or ([shutil.which('php')] if shutil.which('php') else None)
    if not cmd:
        return None
    out = subprocess.run(cmd + ['tests/php_logic.php'], input=json.dumps(cases), capture_output=True, text=True,
                         cwd=os.path.dirname(HERE))
    assert out.returncode == 0, out.stderr or out.stdout
    return json.loads(out.stdout)


def norm(x):
    """As the JSON of the page gives it (hostids are text there too)."""
    return json.loads(json.dumps(x))


async def main():
    api = mock_env.MockAPI()
    model = pm.LinkLensRepository(api).load()
    data = dict(model, history=[], demo=mock_env.demo_tables(api, model))
    hosts = {h['hostid']: h for h in model['hosts']}
    async with async_playwright() as p:
        exe = os.environ.get('LINKLENS_CHROMIUM')
        b = await p.chromium.launch(**({'executable_path': exe} if exe else {}))
        pg = await b.new_page(viewport={'width': 1400, 'height': 900})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        await pg.goto('file://' + os.path.join(HERE, 'demo/index.html') + '?zbxlang=en_US')
        await pg.evaluate("(d) => LinkLens.init(document.getElementById('app'), {demoData: d, i18n: I18N, lang: 'en_US'})",
                          data)
        await pg.wait_for_timeout(400)

        # what a search text is; a part of a MAC address in an address
        assert [pm.mac_has_part(m, part) for m, part, _ in MAC_PARTS] == [x for _, _, x in MAC_PARTS]
        got = await pg.evaluate(f"(ps) => ps.map(([m, part]) => {D}.macHasPart(m, part))", MAC_PARTS)
        assert got == [x for _, _, x in MAC_PARTS], got
        got = await pg.evaluate(f"(qs) => qs.map((q) => {D}.classifyQuery(q))", TEXTS)
        want = [list(pm.classify_query(q)) for q in TEXTS]
        assert got == want, [(q, g, w) for q, g, w in zip(TEXTS, got, want) if g != w]

        # the ends of a link, the PoE power, the vendors (also of the PHP module below)
        assert [bool(pm.mismatch(a, b)) for a, b in MISMATCHES] == [True, False, False, False, True, False, False,
                                                                    False, False, False, False, True, False, False]
        assert pm.mismatch(*MISMATCHES[11]) == {'speed': [1e9, 1e8], 'duplex': ['full', 'half']}
        assert pm.poe_fields(POES[0])['pct'] == 95 and [pm.poe_fields(x) is None for x in POES] == [
            False, False, True, False, True, True, True, False], [pm.poe_fields(x) for x in POES]
        assert [bool(pm.Oui.vendor(m)) for m in VENDOR_MACS] == [True, True, True, False, False, False, False, False,
                                                                 True, False], [pm.Oui.vendor(m) for m in VENDOR_MACS]

        # one link per cable on the map, whichever host comes first (also of the PHP module below)
        graphs = [(case, graph_hosts(case, order)) for case in GRAPHS for order in ('12', '21')]
        for case, out_hosts in graphs:
            got = link_ends(pm.LinkLensRepository(api)._build_graph(out_hosts)[1].values())
            assert got == sorted(case[3]), (case[0], list(out_hosts), got)

        # where a device is connected
        found = nbrs = 0
        for q in QUERIES:
            got = await pg.evaluate(f"(q) => {T}.demo().find({{q}})", q)
            want = norm(pm.find_endpoints(api, hosts, q))
            assert got == want, (q, got, want)
            found += len(got['results'])
            nbrs += len(got['neighbors'])
        assert found > 60 and nbrs > 40, (found, nbrs)
        # the PHP module: which LLDP / CDP neighbors match a search (the addresses of the Zabbix hosts of a name: those
        # of core-sw01 and file-srv01)
        name_ips = ['10.0.0.1', '10.0.2.50']
        seen = {json.dumps(n, sort_keys=True): n for h in model['hosts'] for p in h['ports'] for n in p.get('nbrs', [])}
        nbr_cases = [[n, kind, value, name_ips] for n in seen.values() for kind, value in map(pm.classify_query, QUERIES)
                     if value != '']
        nbr_want = [pm.neighbor_matches(n, kind, value, set(ips)) for n, kind, value, ips in nbr_cases]
        assert sum(nbr_want) > 40, sum(nbr_want)

        # the PHP module: what a search text is, numbers as text, ...
        res = php_logic({'texts': TEXTS, 'numbers': NUMBERS, 'devices': DEVICES, 'fields': PORT_FIELDS,
                         'mac_parts': [[m, part] for m, part, _ in MAC_PARTS],
                         'hub_counts': [c for c, _ in HUB_COUNTS], 'nbr_matches': nbr_cases,
                         'mismatches': MISMATCHES, 'poes': POES, 'vendors': VENDOR_MACS, 'tables': TABLES,
                         'map_scopes': [[{h: {'name': h} for h, _ in rows}, {h: {'rows_all': n} for h, n in rows}, limit]
                                        for rows, limit, _ in MAP_SCOPES], 'requested': [REQUESTED],
                         'graphs': [list(out_hosts.values()) for _, out_hosts in graphs]})
        if res is not None:
            assert res['tables'] == norm([pm.clean_table(t) for t in TABLES]), (res['tables'], [
                pm.clean_table(t) for t in TABLES])
            assert res['map_scopes'] == [w for _, _, w in MAP_SCOPES], res['map_scopes']
            texts = list(dict.fromkeys(a for a in REQUESTED if isinstance(a, str)))
            assert res['requested'] == [[texts[:100], len(texts) - 100]], res['requested']
            for (case, out_hosts), links in zip(graphs, res['graphs']):
                assert link_ends(links) == sorted(case[3]), ('PHP', case[0], list(out_hosts), link_ends(links))
            assert res['classify'] == [list(pm.classify_query(q)) for q in TEXTS], res['classify']
            assert res['numbers'] == NUMBER_TEXTS, res['numbers']
            assert res['devices'] == [pm.device_fields(d) for d in DEVICES], res['devices']
            assert res['fields'] == [pm.detail_fields(f) for f in PORT_FIELDS], res['fields']
            assert res['mac_parts'] == [x for _, _, x in MAC_PARTS], res['mac_parts']
            assert res['hub_counts'] == [w for _, w in HUB_COUNTS], res['hub_counts']
            assert res['mismatches'] == norm([pm.mismatch(a, b) for a, b in MISMATCHES]), res['mismatches']
            assert res['poes'] == norm([pm.poe_fields(x) for x in POES]), res['poes']
            assert res['vendors'] == [pm.Oui.vendor(m) for m in VENDOR_MACS], res['vendors']
            assert res['nbr_matches'] == nbr_want, [c[:3] for c, g, w in zip(nbr_cases, res['nbr_matches'], nbr_want)
                                                    if g != w][:5]
        print('PHP module: %s' % ('compared' if res is not None else 'not compared (no php command)'))
        numbers = await pg.evaluate(f"(vs) => vs.map((v) => {T}.fmtNum1(v))", NUMBERS)
        assert numbers == NUMBER_TEXTS, numbers

        # network devices not in Zabbix (both editions)
        got = (await pg.evaluate(f"{T}.demo().discover()"))['rows']
        want = norm(pm.discover(model))
        want = want['rows'] if isinstance(want, dict) else want
        assert got == want and len(got) == 4, (got, want)
        nbrs = [{'hostid': None, 'mgmt_ip': '10.0.0.%d' % i, 'caps': caps} for i, (caps, _) in enumerate(CAPS)]
        # management addresses a host is not made with (any device can announce any address)
        nbrs += [{'hostid': None, 'mgmt_ip': ip, 'caps': ['bridge']} for ip, _ in HOST_ADDRESSES]
        want_cand = [x for _, x in CAPS] + [x for _, x in HOST_ADDRESSES]
        assert [pm.is_candidate(n) for n in nbrs] == want_cand
        got = await pg.evaluate(f"""(nbrs) => {{
            const S = {T}.S, model = S.model;
            S.model = {{hosts: [{{hostid: 1, name: 'h', ports: [{{name: 'p', nbrs}}]}}]}};
            try {{ return {T}.demo().discover().rows.map((r) => r.ip); }} finally {{ S.model = model; }}
        }}""", nbrs)
        assert got == [n['mgmt_ip'] for n in sorted((n for n, x in zip(nbrs, want_cand) if x),
                                                    key=lambda n: ('wlan' in n['caps'], pm.ip_num(n['mgmt_ip'])))], got
        res = php_logic({'texts': [], 'numbers': [], 'neighbors': nbrs})
        if res is not None:
            assert res['candidates'] == want_cand, res['candidates']
        assert not errs, errs
        await b.close()
    print('FIND TESTS PASSED')


asyncio.run(main())
