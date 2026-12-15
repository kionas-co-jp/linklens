# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""The Find tab of the demo page gives what the CLI gives (the PHP module mirrors both): where a device is connected
(find of tests/demo_server.js / find_endpoints()), the path between two addresses (tracePath() / trace_path(), also on
routing tables made for the test: equal routes, a routing table cut off, a discarding route, a loop, no route, a
device without a routing table), what a search text is (classifyQuery() / classify_query()) and the network
devices not in Zabbix (discover / discover()). The page gets the data of
the mock network of tests/mock_env.py (writes no files). With PHP also the model of a device and the port details as
the module reads them (PortDetails::device() / device_fields(), PortDetails::fields() / detail_fields()).

With PHP (the command "php", or the one in LINKLENS_PHP, e.g. "docker run --rm -i -v $PWD:/src -w /src php:8.3-cli php")
the same cases also go through the PHP module (tests/php_logic.php: EndpointFinder::classify(), PathTrace::trace(),
LinkLensViews::fmtNumber(), PortDetails::device(), PortDetails::fields(), EndpointFinder::macHasPart()).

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

# routing tables made for the test: hostid => [[ifIndex, address, prefix length], ...] and
# hostid => {'r': [[next hop, ifIndex, protocol, type, [prefix, ...]], ...], 'trunc': routes left out}
ADDRS = {
    '1': [[1, '10.1.0.1', 24], [2, '10.0.0.1', 30], [3, '10.0.0.5', 30], [4, '10.0.9.1', 24]],
    '2': [[1, '10.0.0.2', 30], [2, '10.2.0.1', 24], [3, '10.0.1.1', 30], [4, '10.0.9.2', 24]],
    '3': [[1, '10.0.0.6', 30], [2, '10.3.0.1', 24], [3, '10.0.1.2', 30]],
    '4': [[1, '10.0.9.4', 24], [2, '10.4.0.1', 24], [3, '10.0.2.1', 30]],
    '5': [[1, '10.0.2.2', 30], [2, '10.5.0.1', 24]],
}
ROUTES = {
    '1': {'r': [['10.0.0.2', 2, 13, 4, ['10.2.0.0/24', '10.3.0.0/24', '10.6.0.0/16']],
                ['10.0.0.6', 3, 13, 4, ['10.3.0.0/24', '10.7.0.0/24']], ['10.0.0.2', 0, 3, 4, ['10.8.0.0/24']],
                ['', 0, 3, 2, ['10.66.0.0/16']], ['172.16.0.1', 2, 14, 4, ['0.0.0.0/0']],
                ['10.0.9.4', 4, 3, 4, ['10.5.0.0/24']]], 'trunc': 0},
    '2': {'r': [['10.0.0.1', 1, 13, 4, ['10.1.0.0/24', '10.7.0.0/24']], ['10.0.1.2', 3, 13, 4, ['10.3.0.0/24']],
                ['10.0.0.1', 1, 8, 4, ['10.6.6.0/24']]], 'trunc': 12},
    '3': {'r': [['10.0.0.5', 1, 13, 4, ['10.1.0.0/24']], ['10.0.1.1', 3, 13, 4, ['10.2.0.0/24', '10.7.0.0/24']],
                ['', 2, 2, 3, ['10.3.0.0/24']]], 'trunc': 0},
    '5': {'r': [['10.0.2.1', 1, 3, 4, ['0.0.0.0/0']]], 'trunc': 0},
}
PATHS = [
    ('10.1.0.9', '10.2.0.9'), ('10.1.0.9', '10.3.0.9'), ('10.2.0.9', '10.1.0.9'), ('10.1.0.9', '10.7.0.1'),
    ('10.1.0.9', '10.66.1.1'), ('10.1.0.9', '8.8.8.8'), ('10.2.0.9', '8.8.8.8'), ('10.1.0.9', '10.8.0.1'),
    ('10.1.0.9', '10.5.0.9'), ('10.5.0.9', '10.1.0.9'), ('10.4.0.9', '10.5.0.9'), ('10.4.0.9', '10.3.0.9'),
    ('10.0.9.9', '10.3.0.9'), ('10.1.0.1', '10.0.0.6'), ('10.1.0.9', '10.1.0.10'), ('10.2.0.9', '10.6.6.6'),
    ('9.9.9.9', '10.1.0.9'), ('10.1.0.9', '10.6.1.1'), ('10.3.0.1', '10.3.0.1'), ('10.5.0.9', '10.9.9.9'),
]


# the template gives one decimal: no values half way between two of them (the languages round those differently)
# LLDP / CDP capabilities of a neighbor -> a candidate of the network devices not in Zabbix (both editions): a bridge or
# a router, but no phone (an IP phone with a PC port announces a bridge too) or station; access points and hypervisors
# stay
CAPS = [(['bridge'], True), (['router'], True), (['bridge', 'router'], True), (['bridge', 'wlan'], True),
        (['bridge', 'phone'], False), (['router', 'station'], False), (['phone'], False), (['wlan'], False), ([], False)]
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
]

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

        # the path between two addresses: the routing tables of the mock network, then the tables above
        demo = data['demo']
        real = [('192.168.50.10', '192.168.60.20'), ('192.168.60.20', '192.168.50.10'), ('10.0.10.5', '8.8.8.8'),
                ('10.0.10.5', '10.0.40.21'), ('10.0.0.1', '10.0.0.2'), ('1.2.3.4', '10.0.0.1'), ('10.0.1.11', '192.168.60.1')]
        statuses = set()
        php = []
        for addrs, routes, pairs in ((demo['addrs'], demo['routes'], real), (ADDRS, ROUTES, PATHS)):
            for src, dst in pairs:
                got = await pg.evaluate(f"([a, r, s, d]) => {D}.tracePath(a, r, s, d)", [addrs, routes, src, dst])
                want = norm(pm.trace_path(addrs, routes, src, dst))
                assert got == want, (src, dst, got, want)
                statuses.add(got['status'])
            # the PHP module: the same paths, what a search text is, numbers as text
            res = php_logic({'texts': TEXTS, 'addrs': addrs, 'routes': routes, 'paths': pairs, 'numbers': NUMBERS,
                             'devices': DEVICES, 'fields': PORT_FIELDS,
                             'mac_parts': [[m, part] for m, part, _ in MAC_PARTS],
                             'hub_counts': [c for c, _ in HUB_COUNTS], 'nbr_matches': nbr_cases})
            if res is not None:
                want = [norm(pm.trace_path(addrs, routes, src, dst)) for src, dst in pairs]
                assert res['paths'] == want, [(p, g, w) for p, g, w in zip(pairs, res['paths'], want) if g != w]
                assert res['classify'] == [list(pm.classify_query(q)) for q in TEXTS], res['classify']
                assert res['numbers'] == NUMBER_TEXTS, res['numbers']
                assert res['devices'] == [pm.device_fields(d) for d in DEVICES], res['devices']
                assert res['fields'] == [pm.detail_fields(f) for f in PORT_FIELDS], res['fields']
                assert res['mac_parts'] == [x for _, _, x in MAC_PARTS], res['mac_parts']
                assert res['hub_counts'] == [w for _, w in HUB_COUNTS], res['hub_counts']
                assert res['nbr_matches'] == nbr_want, [c[:3] for c, g, w in zip(nbr_cases, res['nbr_matches'], nbr_want)
                                                        if g != w][:5]
                php.append(len(pairs))
        assert statuses >= {'ok', 'no_source', 'no_route', 'no_table', 'unmonitored', 'blackhole', 'loop'}, statuses
        print('PHP module: %s' % ('%d paths compared' % sum(php) if php else 'not compared (no php command)'))
        numbers = await pg.evaluate(f"(vs) => vs.map((v) => {T}.fmtNum1(v))", NUMBERS)
        assert numbers == NUMBER_TEXTS, numbers

        # network devices not in Zabbix (both editions)
        got = (await pg.evaluate(f"{T}.demo().discover()"))['rows']
        want = norm(pm.discover(model))
        want = want['rows'] if isinstance(want, dict) else want
        assert got == want and len(got) == 4, (got, want)
        nbrs = [{'hostid': None, 'mgmt_ip': '10.0.0.%d' % i, 'caps': caps} for i, (caps, _) in enumerate(CAPS)]
        assert [pm.is_candidate(n) for n in nbrs] == [x for _, x in CAPS]
        got = await pg.evaluate(f"""(nbrs) => {{
            const S = {T}.S, model = S.model;
            S.model = {{hosts: [{{hostid: 1, name: 'h', ports: [{{name: 'p', nbrs}}]}}]}};
            try {{ return {T}.demo().discover().rows.map((r) => r.ip); }} finally {{ S.model = model; }}
        }}""", nbrs)
        assert got == [n['mgmt_ip'] for n, (_, x) in zip(nbrs, CAPS) if x], got
        res = php_logic({'texts': [], 'addrs': {}, 'routes': {}, 'paths': [], 'numbers': [], 'neighbors': nbrs})
        if res is not None:
            assert res['candidates'] == [x for _, x in CAPS], res['candidates']
        assert not errs, errs
        await b.close()
    print('FIND TESTS PASSED')


asyncio.run(main())
