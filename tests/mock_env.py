#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""End-to-end test bench without a real Zabbix:
SNMP walk text (generated) -> template JS preprocessing (node) -> mock Zabbix API -> CLI repository / map builder.
The map builder and the CSV diff (cli/linklens_pro.py) are tested only when it is present (Pro edition).
When the folder of the demo page of the browser tests exists (tests/demo/, made by tests/build_demo.py), also writes
the data of the page there: demo_data.json and big_data.json (the 2,304-port scale test switch).
"""
import copy
import io
import json
import os
import random
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# data files of the demo page: tests/demo/ when the folder exists, else a temporary directory (running the tests
# leaves no files behind)
DEMO = os.path.join(HERE, 'demo')
if not os.path.isdir(DEMO):
    import atexit
    import shutil
    import tempfile
    DEMO = tempfile.mkdtemp(prefix='linklens-mock-')
    atexit.register(shutil.rmtree, DEMO, True)
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'cli'))
import linklens_cli as pm  # noqa: E402
pro = pm.load_pro()  # linklens_pro.py: Zabbix map generation and CSV diff (Pro edition only)

random.seed(7)


# ------------------------------------------------------------------ network definition
class Dev:
    def __init__(self, name, mac, ports, ip, zbx=True, templ=True, local_mode='name', lldp='v1'):
        self.name, self.mac, self.ip, self.zbx, self.templ = name, mac, ip, zbx, templ
        self.lldp = lldp  # 'v1': LLDP-MIB; 'v2': LLDP-V2-MIB only (AlaxalA AX / NEC IP8800)
        self.ports = ports  # list of (ifindex, ifName, ifDescr, speedMbps)
        self.nbrs = {}       # ifindex -> list of dict
        self.admin, self.oper, self.alias = {}, {}, {}
        self.local_mode = local_mode


def cisco_ports(n, te=4):
    p = [(i, 'Gi1/0/%d' % i, 'GigabitEthernet1/0/%d' % i, 1000) for i in range(1, n + 1)]
    p += [(n + i, 'Te1/1/%d' % i, 'TenGigabitEthernet1/1/%d' % i, 10000) for i in range(1, te + 1)]
    return p


def at_ports(n, uplinks=2):
    """Allied Telesis style: port1.0.1 .. port1.0.<n + uplinks>, ifIndex 5001..; all 1G."""
    return [(5000 + i, 'port1.0.%d' % i, 'port1.0.%d' % i, 1000) for i in range(1, n + uplinks + 1)]


_p48 = cisco_ports(48)
_p48[29] = (30, 'Gi1/0/30', 'GigabitEthernet1/0/30', 100)  # old PC negotiated 100 Mbps

# 5 switches: 24-port x 2 (core), 16-port (1F), 48-port (2F), 8-port (meeting room behind the 48-port one)
devs = {
    'core-sw01': Dev('core-sw01', '00:1a:00:00:01:00', cisco_ports(24), '10.0.0.1'),        # 24 x 1G + 4 x 10G
    'core-sw02': Dev('core-sw02', '00:1a:00:00:02:00', cisco_ports(24), '10.0.0.2'),        # 24 x 1G + 4 x 10G
    'access-sw01': Dev('access-sw01', '00:0a:00:00:11:00', at_ports(16), '10.0.1.11',       # 16 x 1G + 2 uplinks,
                       local_mode='index'),                                                  # LLDP local port = ifIndex
    'access-sw02': Dev('access-sw02', '00:0a:00:00:12:00', _p48, '10.0.1.12'),              # 48 x 1G + 4 x 10G
    'edge-sw01': Dev('edge-sw01', '00:1b:00:00:21:00',                                      # 8 x 1G,
                     [(i, 'Gi0/%d' % i, 'GigabitEthernet0/%d' % i, 1000) for i in range(1, 9)], '10.0.1.21',
                     lldp='v2'),                                                             # LLDP-V2-MIB only
}
ext = {}


def port(dev, name):
    return next(p for p in devs[dev].ports if p[1] == name)


def connect(d1, p1, d2, p2):
    a, b = port(d1, p1), port(d2, p2)
    devs[d1].nbrs.setdefault(a[0], []).append({'sysname': d2 + '.example.local', 'chassis': devs[d2].mac,
                                               'port_sub': 5, 'port_id': p2, 'port_desc': b[2],
                                               'ip': devs[d2].ip, 'caps': 0x20})
    devs[d2].nbrs.setdefault(b[0], []).append({'sysname': d1 + '.example.local', 'chassis': devs[d1].mac,
                                               'port_sub': 5, 'port_id': p1, 'port_desc': a[2],
                                               'ip': devs[d1].ip, 'caps': 0x20})
    for d, p in ((d1, a[0]), (d2, b[0])):
        devs[d].oper[p] = 1


def attach(dev, pname, sysname, chassis, port_id, port_sub, caps, ip='', port_desc='', proto='lldp'):
    """A neighbor seen by LLDP (caps: LLDP capability bits of the first octet), or by CDP only (proto 'cdp')."""
    p = port(dev, pname)
    devs[dev].nbrs.setdefault(p[0], []).append({'sysname': sysname, 'chassis': chassis, 'port_sub': port_sub,
                                                'port_id': port_id, 'port_desc': port_desc, 'ip': ip,
                                                'caps': caps, 'proto': proto})
    devs[dev].oper[p[0]] = 1


def link_up(dev, *names):  # link up without LLDP (PCs)
    for n in names:
        devs[dev].oper[port(dev, n)[0]] = 1


def pi(dev, name):
    return port(dev, name)[0]


# ---- switch to switch
connect('core-sw01', 'Te1/1/2', 'core-sw02', 'Te1/1/2')
connect('core-sw01', 'Te1/1/3', 'core-sw02', 'Te1/1/3')
connect('core-sw01', 'Gi1/0/1', 'access-sw01', 'port1.0.17')
connect('core-sw02', 'Gi1/0/1', 'access-sw01', 'port1.0.18')
connect('access-sw02', 'Te1/1/1', 'core-sw01', 'Te1/1/4')
connect('access-sw02', 'Te1/1/2', 'core-sw02', 'Te1/1/4')
connect('access-sw02', 'Gi1/0/48', 'edge-sw01', 'Gi0/8')
# ---- core: router (Zabbix host without template, matched by name) and ESXi hosts
attach('core-sw01', 'Te1/1/1', 'rt01', 'rt01-chassis', 'ge-0/0/0', 5, 0x28, '10.0.0.254', proto='cdp')  # CDP only
attach('core-sw02', 'Te1/1/1', 'rt01', 'rt01-chassis', 'ge-0/0/1', 5, 0x28, '10.0.0.254')
# ---- core: routed ports (subnets of their own, see "L3" below): an Internet line to the provider's router (/30,
# not in Zabbix) and a server segment
attach('core-sw01', 'Gi1/0/21', 'isp-gw01', 'isp-gw01-chassis', 'ge-0/0/3', 5, 0x08, '203.0.113.2', 'to customer')
attach('core-sw01', 'Gi1/0/22', 'lab-srv01', '00:25:90:00:00:60', 'eth0', 5, 0x80, '192.168.50.10', 'eth0')
for i in range(1, 4):
    mac = '00:50:56:00:00:%02x' % i
    attach('core-sw01', 'Gi1/0/%d' % (10 + i), 'esxi%02d' % i, mac, '00:50:56:00:01:%02x' % i, 3, 0x20,
           '10.0.2.%d' % (20 + i), 'vmnic0')
    attach('core-sw02', 'Gi1/0/%d' % (10 + i), 'esxi%02d' % i, mac, '00:50:56:00:02:%02x' % i, 3, 0x20,
           '10.0.2.%d' % (20 + i), 'vmnic1')
# ---- 1F (16-port): AP, IP phones, PCs, printer
attach('access-sw01', 'port1.0.1', 'ap-1f-01', '00:11:22:33:01:01', 'eth0', 5, 0x10, '10.0.99.11', 'eth0')
for j in range(2, 7):
    attach('access-sw01', 'port1.0.%d' % j, 'SEP00AABB01%02d' % j, '00:aa:bb:00:01:%02x' % j, 'Port 1', 5, 0x24)
link_up('access-sw01', 'port1.0.8', 'port1.0.9', 'port1.0.10', 'port1.0.11')
attach('access-sw01', 'port1.0.12', 'prn-1f-01', '00:80:77:00:01:0c', '1', 7, 0x01, '10.0.30.11', 'Ethernet')
# ---- 2F (48-port): APs, IP phones, PCs, printers, camera, NAS
for k in (1, 2):
    attach('access-sw02', 'Gi1/0/%d' % k, 'ap-2f-%02d' % k, '00:11:22:33:02:%02x' % k, 'eth0', 5, 0x10,
           '10.0.99.2%d' % k, 'eth0')
for j in range(3, 15):
    attach('access-sw02', 'Gi1/0/%d' % j, 'SEP00AABB02%02d' % j, '00:aa:bb:00:02:%02x' % j, 'Port 1', 5, 0x24)
link_up('access-sw02', *['Gi1/0/%d' % j for j in range(15, 31)])
for j in (31, 32):
    attach('access-sw02', 'Gi1/0/%d' % j, 'prn-2f-%02d' % (j - 30), '00:80:77:00:02:%02x' % j, '1', 7, 0x01,
           '10.0.30.2%d' % (j - 30), 'Ethernet')
attach('access-sw02', 'Gi1/0/37', 'cam-2f-01', '00:40:8c:00:02:37', 'eth0', 5, 0x01, '10.0.40.21')
attach('access-sw02', 'Gi1/0/40', 'nas-2f-01', '00:11:32:00:02:40', 'eth0', 5, 0x01, '10.0.30.50', 'LAN 1')
# ---- meeting room (8-port)
attach('edge-sw01', 'Gi0/1', 'SEP00AABB0501', '00:aa:bb:00:05:01', 'Port 1', 5, 0x24)
link_up('edge-sw01', 'Gi0/2', 'Gi0/3')
attach('edge-sw01', 'Gi0/4', 'prn-mtg-01', '00:80:77:00:05:04', '1', 7, 0x01, '10.0.30.61', 'Ethernet')
attach('edge-sw01', 'Gi0/5', 'ap-mtg-01', '00:11:22:33:05:05', 'eth0', 5, 0x10, '10.0.99.51', 'eth0')

# ---- devices without LLDP, found by the MAC address table (template 7.0-9): a PC on every port that is up without
# LLDP neighbor; a hub with 3 PCs on access-sw02 Gi1/0/29; a file server (Zabbix host with an agent, no LLDP) on
# core-sw01 Gi1/0/20, named by its IP address from the ARP table of the core switches
link_up('core-sw01', 'Gi1/0/20')
END_DEVICES = {
    ('core-sw01', 'Gi1/0/20'): [('00:25:90:00:00:50', '10.0.2.50')],                       # file-srv01
    ('access-sw02', 'Gi1/0/29'): [('3c:52:82:00:29:%02x' % k, '10.0.10.%d' % (200 + k)) for k in (1, 2, 3)],
}
SERVERS = [('file-srv01', '10.0.2.50')]  # Zabbix hosts without the template (agent interface)
L3_SWITCHES = ('core-sw01', 'core-sw02')  # ARP tables
BASE = tuple(devs)  # the switches above: end devices only there (not on the scale test / floor switches of the lab)

# ---- admin / oper state: everything else is down; spare ports shut down
SHUTDOWN = {'core-sw01': ['Gi1/0/23', 'Gi1/0/24'], 'core-sw02': ['Gi1/0/23', 'Gi1/0/24'],
            'access-sw01': ['port1.0.15', 'port1.0.16'], 'access-sw02': ['Gi1/0/%d' % j for j in range(41, 45)],
            'edge-sw01': ['Gi0/6']}
for d in devs.values():
    for idx, *_r in d.ports:
        d.oper.setdefault(idx, 2)
        d.admin[idx] = 1
    for n in SHUTDOWN.get(d.name, []):
        d.admin[pi(d.name, n)] = 2

# ---- VLANs: access ports in DATA (10) / PRINT (30) / CAMERA (40); trunks on uplinks and APs.
# Device attributes (also used for the SNMP data of the simulated switches, tests/simnet.py):
#   pvid {ifindex: VLAN} (native VLAN on trunks), trunks {ifindex: [VLAN, ...]} (tagged), vlans {VLAN: name},
#   util {ifindex: (in %, out %)} (None: random), errors {ifindex: input errors / s}
VLANS = {1: 'default', 10: 'DATA', 20: 'VOICE', 30: 'PRINT', 40: 'CAMERA', 99: 'MGMT'}
ALL_VLANS = sorted(VLANS)
for d in devs.values():
    d.vlans = dict(VLANS)
    d.pvid = {idx: (1 if d.name.startswith('core') else 10) for idx, *_r in d.ports}
    d.trunks, d.util, d.errors = {}, {}, {}
CORE_TRUNKS = ['Gi1/0/1', 'Gi1/0/11', 'Gi1/0/12', 'Gi1/0/13', 'Te1/1/1', 'Te1/1/2', 'Te1/1/3', 'Te1/1/4']
for dev, names in (('core-sw01', CORE_TRUNKS),
                   ('core-sw02', CORE_TRUNKS),
                   ('access-sw01', ['port1.0.17', 'port1.0.18']),
                   ('access-sw02', ['Gi1/0/48', 'Te1/1/1', 'Te1/1/2']),
                   ('edge-sw01', ['Gi0/8'])):
    for n in names:   # uplinks / servers: all VLANs, native VLAN 1
        devs[dev].trunks[pi(dev, n)] = ALL_VLANS
        devs[dev].pvid[pi(dev, n)] = 1
# a configuration mistake for the VLAN view of the map: VLAN 40 not allowed on core-sw02's trunk to access-sw01 (the
# other end carries it: "VLAN mismatch")
devs['core-sw02'].trunks[pi('core-sw02', 'Gi1/0/1')] = [v for v in ALL_VLANS if v != 40]
for dev, n in (('access-sw01', 'port1.0.1'), ('access-sw02', 'Gi1/0/1'), ('access-sw02', 'Gi1/0/2'),
               ('edge-sw01', 'Gi0/5')):
    devs[dev].trunks[pi(dev, n)] = [10, 20, 99]  # APs: SSID VLANs, management VLAN 99 native
    devs[dev].pvid[pi(dev, n)] = 99
for dev, n, vlan in (('access-sw01', 'port1.0.12', 30), ('access-sw02', 'Gi1/0/31', 30),
                     ('access-sw02', 'Gi1/0/32', 30), ('access-sw02', 'Gi1/0/40', 30),
                     ('access-sw02', 'Gi1/0/37', 40), ('edge-sw01', 'Gi0/4', 30)):
    devs[dev].pvid[pi(dev, n)] = vlan

# ---- L3 (template 7.0-10): IPv4 addresses of the interfaces (IP-MIB ipAddrTable), l3ifs [(ifIndex, name, [(address,
# prefix length), ...])]. The core switches route between the VLANs (SVIs; a VRRP address on core-sw01, the switch
# management subnet as a secondary address of Vlan1), have a /30 transit VLAN between them and a loopback; the others
# only their management address (ifIndex 900 "Vlan1" exists on every device). Routed ports (addresses on a physical
# port, ifIndex of the port): core-sw01 Gi1/0/21 /30 to isp-gw01 (LLDP neighbor not in Zabbix, placed by its
# address), Gi1/0/22 192.168.50.0/24 with lab-srv01; core-sw02 Gi1/0/22 192.168.60.0/24 (port down, nobody else in it)
for d in devs.values():
    d.l3ifs = [(900, 'Vlan1', [(d.ip, 24)])]
for k, dev in ((2, 'core-sw01'), (3, 'core-sw02')):
    devs[dev].l3ifs = [(900, 'Vlan1', [(devs[dev].ip, 24), ('10.0.1.%d' % k, 24)]),
                       (902, 'Vlan2', [('10.0.2.%d' % k, 24)])] + \
        [(900 + v, 'Vlan%d' % v, [('10.0.%d.%d' % (v, k), 24)] + ([('10.0.%d.1' % v, 24)] if k == 2 else []))
         for v in (10, 20, 30, 40, 99)] + \
        [(1900, 'Vlan900', [('10.0.255.%d' % (k - 1), 30)]), (2000, 'Loopback0', [('10.255.0.%d' % (k - 1), 32)])]
devs['core-sw01'].l3ifs += [(pi('core-sw01', 'Gi1/0/21'), 'Gi1/0/21', [('203.0.113.1', 30)]),
                            (pi('core-sw01', 'Gi1/0/22'), 'Gi1/0/22', [('192.168.50.1', 24)])]
devs['core-sw02'].l3ifs += [(pi('core-sw02', 'Gi1/0/22'), 'Gi1/0/22', [('192.168.60.1', 24)])]

# ---- descriptions (ifAlias)
for dev, n, text in (
        ('core-sw01', 'Gi1/0/1', 'TRUNK to access-sw01'), ('core-sw01', 'Te1/1/1', 'uplink rt01'),
        ('core-sw01', 'Te1/1/4', 'TRUNK to access-sw02'), ('core-sw02', 'Gi1/0/1', 'TRUNK to access-sw01 (standby)'),
        ('core-sw02', 'Te1/1/1', 'uplink rt01'), ('core-sw02', 'Te1/1/4', 'TRUNK to access-sw02 (standby)'),
        ('access-sw01', 'port1.0.17', 'TRUNK to core-sw01 Gi1/0/1'),
        ('access-sw01', 'port1.0.18', 'TRUNK to core-sw02 Gi1/0/1'), ('access-sw01', 'port1.0.1', 'AP 1F'),
        ('access-sw02', 'Te1/1/1', 'TRUNK to core-sw01 Te1/1/4'),
        ('access-sw02', 'Te1/1/2', 'TRUNK to core-sw02 Te1/1/4'),
        ('access-sw02', 'Gi1/0/48', 'TRUNK to edge-sw01 (meeting room)'), ('access-sw02', 'Gi1/0/1', 'AP 2F-east'),
        ('access-sw02', 'Gi1/0/2', 'AP 2F-west'), ('access-sw02', 'Gi1/0/40', 'NAS backup target'),
        ('access-sw02', 'Gi1/0/30', 'old PC (100M)'),
        ('edge-sw01', 'Gi0/8', 'TRUNK to access-sw02 Gi1/0/48'), ('edge-sw01', 'Gi0/5', 'AP meeting room')):
    devs[dev].alias[pi(dev, n)] = text
for dev, names in SHUTDOWN.items():
    for n in names:
        devs[dev].alias[pi(dev, n)] = 'unused (shutdown)'

# ---- traffic hot spots (high utilization trigger after 15 min) and a port with CRC errors
devs['core-sw01'].util[pi('core-sw01', 'Te1/1/1')] = (86, None)  # uplink to rt01
devs['access-sw02'].util[pi('access-sw02', 'Gi1/0/40')] = (92, 12)  # backups saturate the NAS port
devs['edge-sw01'].util[pi('edge-sw01', 'Gi0/8')] = (35, 88)      # meeting room uplink
devs['access-sw02'].errors[pi('access-sw02', 'Gi1/0/12')] = 3.0  # bad cable: input errors keep growing
# devices that are on but hardly send anything (link up, received below {$LINKLENS.UNUSED.BPS} = 10 kbps): "Low traffic"
# in the unused port inventory (LinkLens Pro)
devs['access-sw02'].util[pi('access-sw02', 'Gi1/0/30')] = (0.002, 0.01)   # old PC left on: 2 kbps of 100M
devs['edge-sw01'].util[pi('edge-sw01', 'Gi0/4')] = (0.0004, 0.001)      # meeting room printer: 4 kbps of 1G

# cable pulls that give the network ports with problems: Link down (+ LLDP neighbor changed where LLDP was seen).
# The mock applies them directly; the simulated switches (tests/simnet.py) after Zabbix has seen the ports up.
FAULTS = [
    ['unplug', 'access-sw01', 'port1.0.9', 'fault'],   # 1F PC cable cut
    ['unplug', 'access-sw01', 'port1.0.4', 'fault'],   # 1F IP phone removed
    ['unplug', 'access-sw02', 'Gi1/0/22', 'fault'],    # 2F PC cable cut
    ['unplug', 'access-sw02', 'Gi1/0/5', 'fault'],     # 2F IP phone removed
    ['unplug', 'edge-sw01', 'Gi0/3', 'fault'],         # meeting room PC
    ['unplug', 'core-sw02', 'Te1/1/4', 'fault'],       # redundant uplink of access-sw02 down (both ends)
]


# ------------------------------------------------------------------ wiring changes (faults, lab scenarios)
def find_port(d, name):
    for p in d.ports:
        if p[1] == name or p[2] == name:
            return p
    raise ValueError('port %s not found on %s (e.g. %s)' % (name, d.name, ', '.join(p[1] for p in d.ports[:4])))


def apply_op(op, network=None):
    """['unplug', host, port] or ['move', host, from, to] on the network (default: devs).
    Returns the (host, ifindex) ports that went down."""
    network = devs if network is None else network
    kind, host = op[0], op[1]
    if host not in network:
        raise ValueError('unknown host %s (hosts: %s)' % (host, ', '.join(network)))
    if kind == 'unplug':
        return _unplug(network, host, op[2])
    if kind == 'move':
        return _move(network, host, op[2], op[3])
    raise ValueError('unknown scenario %r' % kind)


def _far_end(network, n):
    """Device of the network an LLDP neighbor entry is about (None: not in the network)."""
    return network.get(n['sysname'].split('.')[0])


def _unplug(network, host, port):
    """Cable of host port pulled: the port and the far end lose link (and their LLDP entries)."""
    d, down = network[host], []
    p = find_port(d, port)
    for n in d.nbrs.pop(p[0], []):
        rd = _far_end(network, n)
        if not rd:
            continue
        rp = find_port(rd, n['port_id'])
        rd.nbrs[rp[0]] = [x for x in rd.nbrs.get(rp[0], []) if x['sysname'].split('.')[0] != host]
        if not rd.nbrs[rp[0]]:
            rd.oper[rp[0]] = 2
            down.append((rd.name, rp[0]))
    d.oper[p[0]] = 2
    down.append((host, p[0]))
    return down


def _move(network, host, src, dst):
    """Cable of host moved from port src to port dst: the far end now sees host on the new port."""
    d = network[host]
    pf, pt = find_port(d, src), find_port(d, dst)
    if d.nbrs.get(pt[0]):
        raise ValueError('%s %s already has an LLDP neighbor' % (host, pt[1]))
    d.nbrs[pt[0]] = d.nbrs.pop(pf[0], [])
    d.oper[pt[0]], d.oper[pf[0]] = d.oper.get(pf[0], 2), 2
    d.admin[pt[0]] = 1
    for n in d.nbrs[pt[0]]:
        rd = _far_end(network, n)
        far = rd.nbrs.get(find_port(rd, n['port_id'])[0], []) if rd else []
        for x in (x for x in far if x['sysname'].split('.')[0] == host):
            x['port_id'], x['port_desc'] = pt[1], pt[2]
    return [(host, pf[0])]


# ------------------------------------------------------------------ scale test switch
# Not part of the network above (demo, screenshots, expected values): the mock tests check it with a separate
# MockAPI.
BIG_NAME = 'dc-n9516'


def big_device():
    """A chassis switch at the size of a Cisco Nexus 9516: 16 slots x 36 ports x 4 breakout = 2,304 ports (25G,
    NX-OS names Ethernet<slot>/<port>/<lane>), 500 servers seen via LLDP, 200 VLANs (trunks on the first 100 ports),
    every 10th port without a cable, port descriptions on every port. About 23,000 per-port items in Zabbix."""
    ports, n = [], 0
    for slot in range(1, 17):
        for port in range(1, 37):
            for lane in range(1, 5):
                n += 1
                name = 'Ethernet%d/%d/%d' % (slot, port, lane)
                ports.append((436207616 + n, name, name, 25000))
    d = Dev(BIG_NAME, '00:3a:9c:16:00:00', ports, '10.9.0.1', local_mode='name')
    d.group = 'dc'
    d.admin = {p[0]: 1 for p in ports}
    d.oper = {p[0]: 1 if i % 10 else 2 for i, p in enumerate(ports)}
    d.alias = {p[0]: 'rack%02d server%02d %s' % (i // 48 + 1, i % 48 + 1, 'uplink' if i < 100 else 'data')
               for i, p in enumerate(ports)}
    d.vlans = {v: 'VLAN%04d' % v for v in range(1, 201)}
    d.pvid = {p[0]: 10 + i % 150 for i, p in enumerate(ports)}
    d.trunks = {p[0]: list(range(1, 201)) for p in ports[:100]}
    d.util, d.errors, d.nbrs = {}, {}, {}
    for i, p in enumerate(ports[100:600]):
        d.nbrs[p[0]] = [{'chassis': '00:50:56:%02x:%02x:01' % (i // 256, i % 256), 'port_sub': 3,
                         'port_id': '00:50:56:%02x:%02x:02' % (i // 256, i % 256), 'port_desc': 'vmnic0',
                         'sysname': 'esx%04d.dc.example.local' % (i + 1), 'caps': 0x28,
                         'ip': '10.20.%d.%d' % (i // 250, i % 250 + 1)}]
    return d


FLOOR_PREFIX = 'floor-'


def floor_devices(n):
    """n floor switches at the size most networks have many of: 48 x 1G + 4 x 10G (Cisco names), 40 ports up, IP
    phones seen via LLDP on the first 8, the uplink Te1/1/1 up without LLDP. Hosts floor-001 .. (group
    Network/Floor), walked every minute; for the scale test of pages with many hosts."""
    out = []
    for k in range(1, n + 1):
        ports = cisco_ports(48)
        d = Dev('%s%03d' % (FLOOR_PREFIX, k), '00:2f:%02x:%02x:00:00' % (k // 256, k % 256), ports,
                '10.1.%d.%d' % (k // 250, k % 250 + 1))
        d.group = 'floor'
        d.interval = '1m'  # {$LINKLENS.INTERVAL}: the template default (the other simulated switches: 30s)
        d.admin = {p[0]: 1 for p in ports}
        d.oper = {p[0]: 1 if i < 40 or p[1] == 'Te1/1/1' else 2 for i, p in enumerate(ports)}
        d.alias = {p[0]: 'desk %02d' % (i + 1) for i, p in enumerate(ports[:40])}
        d.alias[ports[48][0]] = 'TRUNK to access-sw02'
        d.vlans = dict(VLANS)
        d.pvid = {p[0]: 10 for p in ports}
        d.trunks = {ports[48][0]: [v for v in ALL_VLANS if v != 1]}
        d.pvid[ports[48][0]] = 1
        d.util, d.errors, d.nbrs = {}, {}, {}
        for i, p in enumerate(ports[:8]):
            mac = '00:04:f2:%02x:%02x:%02x' % (k // 256, k % 256, i)
            d.nbrs[p[0]] = [{'chassis': mac, 'port_sub': 3, 'port_id': mac, 'port_desc': 'WAN Port',
                             'sysname': 'SEP%s' % mac.replace(':', '').upper(), 'caps': 0x24, 'ip': ''}]
        out.append(d)
    return out


# ------------------------------------------------------------------ MAC address tables / ARP tables
def end_devices(network):
    """(switch, ifIndex) -> [(MAC address, IP address)] of the devices without LLDP on ports that are up."""
    out, k = {}, 0
    for name in BASE:
        d = network.get(name)
        if not d:
            continue
        for idx, nm, *_r in d.ports:
            if d.oper.get(idx) != 1 or d.admin.get(idx) != 1 or d.nbrs.get(idx):
                continue
            k += 1
            out[(name, idx)] = END_DEVICES.get((name, nm)) or [
                ('3c:52:82:%02x:%02x:%02x' % (BASE.index(name), idx >> 8, idx & 255), '10.0.10.%d' % k)]
    return out


def mac_tables(network):
    """MAC address table of every switch ({name: {ifIndex: {MAC address}}}: the end devices and LLDP neighbors on
    their ports, everything behind a neighbor switch on the port towards it, as the switches would learn them) and
    the ARP table of the L3 switches ({MAC address: IP address})."""
    adj = {}
    for d in network.values():
        for idx, nbrs in sorted(d.nbrs.items()):
            for n in nbrs:
                rd = _far_end(network, n)
                if rd and d.oper.get(idx) == 1:
                    adj.setdefault(d.name, []).append((idx, rd.name))
    local = {}   # switch -> [(ifIndex, MAC address)] of the devices on its ports
    arp = {}
    for (name, idx), devices in end_devices(network).items():
        for mac, ip in devices:
            local.setdefault(name, []).append((idx, mac))
            arp[mac] = ip
    for d in network.values():
        local.setdefault(d.name, []).append((0, d.mac))  # the switch itself (on the port towards it elsewhere)
        for idx, nbrs in d.nbrs.items():
            for n in nbrs:
                if not _far_end(network, n) and ':' in n['chassis'] and d.oper.get(idx) == 1:
                    local[d.name].append((idx, n['chassis']))
                    if n.get('ip'):
                        arp[n['chassis']] = n['ip']
    tables = {}
    for name in network:
        t = tables.setdefault(name, {})
        for idx, mac in local.get(name, []):
            if idx:
                t.setdefault(idx, set()).add(mac)
        # first hop port towards every other switch (breadth first, ports in order)
        hop, queue = {name: None}, [name]
        while queue:
            cur = queue.pop(0)
            for idx, nxt in adj.get(cur, []):
                if nxt not in hop:
                    hop[nxt] = hop[cur] if hop[cur] is not None else idx
                    queue.append(nxt)
        for other, port in hop.items():
            if port is not None:
                for _idx, mac in local.get(other, []):
                    t.setdefault(port, set()).add(mac)
    return tables, arp


def mac_walk_texts(network):
    """Walk text of the MAC address table (Q-BRIDGE-MIB, the PVID as the FDB id) per switch, with the ARP table
    (IP-MIB ipNetToPhysicalTable) on the L3 switches: {name: text}."""
    tables, arp = mac_tables(network)
    out = {}
    for name, d in network.items():
        bps = {idx: bp for bp, (idx, *_r) in enumerate(d.ports, 1)}
        L = ['.1.3.6.1.2.1.2.2.1.1.%d = INTEGER: %d' % (idx, idx) for idx, *_r in d.ports]
        L += ['.1.3.6.1.2.1.17.1.4.1.2.%d = INTEGER: %d' % (bp, idx) for idx, bp in bps.items()]
        for idx in sorted(tables.get(name, {})):
            for mac in sorted(tables[name][idx]):
                L.append('.1.3.6.1.2.1.17.7.1.2.2.1.2.%d.%s = INTEGER: %d' % (
                    getattr(d, 'pvid', {}).get(idx, 1), '.'.join(str(int(x, 16)) for x in mac.split(':')), bps[idx]))
        if name in L3_SWITCHES:
            for mac in sorted(arp):
                L.append('.1.3.6.1.2.1.4.35.1.4.900.1.4.%s = Hex-STRING: %s' % (arp[mac], hexs(mac)))
        for idx, _nm, addrs in getattr(d, 'l3ifs', ()):   # ipAddrTable (same walk as the ARP table, template 7.0-10)
            for ip, plen in addrs:
                mask = (0xffffffff << (32 - plen)) & 0xffffffff
                mask = '.'.join(str(mask >> sh & 255) for sh in (24, 16, 8, 0))
                L += ['.1.3.6.1.2.1.4.20.1.2.%s = INTEGER: %d' % (ip, idx),
                      '.1.3.6.1.2.1.4.20.1.3.%s = IpAddress: %s' % (ip, mask)]
        out[name] = '\n'.join(L)
    return out


def run_template_js(src_name, text, part=None):
    """Output of a template preprocessing script (template/src/<src_name>) for the walk text, run by node."""
    runner = os.path.join(HERE, '_run_js.js')
    with open(os.path.join(ROOT, 'template/src', src_name), encoding='utf-8') as f:
        src = f.read()
    if part is not None:
        src = src.replace('__PART__', repr(str(part)))
    script = os.path.join(HERE, '_run_src.js')
    with open(script, 'w') as f:
        f.write(src)
    with open(runner, 'w') as f:
        f.write("const fs=require('fs');process.stdout.write(new Function('value',"
                "fs.readFileSync(process.argv[2],'utf8'))(fs.readFileSync(0,'utf8')));")
    out = subprocess.run(['node', runner, script], input=text, capture_output=True, text=True, check=True).stdout
    os.remove(script)
    return out


# ------------------------------------------------------------------ walk text generation
def hexs(mac):
    return ' '.join(x.upper() for x in mac.split(':'))


def portlist_hex(bridge_ports, n_ports):
    """Q-BRIDGE PortList as net-snmp prints it: one bit per bridge port, MSB of the first octet = port 1."""
    octets = bytearray((n_ports + 7) // 8)
    for bp in bridge_ports:
        octets[(bp - 1) // 8] |= 0x80 >> ((bp - 1) % 8)
    return ' '.join('%02X' % b for b in octets)


def walk_text(d):
    L = ['.1.3.6.1.2.1.1.5.0 = STRING: "%s.example.local"' % d.name]
    for idx, nm, descr, sp in d.ports:
        L += ['.1.3.6.1.2.1.2.2.1.2.%d = STRING: "%s"' % (idx, descr), '.1.3.6.1.2.1.2.2.1.3.%d = INTEGER: 6' % idx,
              '.1.3.6.1.2.1.2.2.1.7.%d = INTEGER: %d' % (idx, d.admin[idx]),
              '.1.3.6.1.2.1.2.2.1.8.%d = INTEGER: %d' % (idx, d.oper[idx]),
              '.1.3.6.1.2.1.31.1.1.1.1.%d = STRING: "%s"' % (idx, nm),
              '.1.3.6.1.2.1.31.1.1.1.15.%d = Gauge32: %d' % (idx, sp),
              '.1.3.6.1.2.1.31.1.1.1.18.%d = STRING: "%s"' % (idx, d.alias.get(idx, '')),
              '.1.3.6.1.2.1.2.2.1.6.%d = Hex-STRING: %s' % (idx, hexs(d.mac[:-2] + '%02x' % (idx % 256)))]
    for bp, (idx, *_r) in enumerate(d.ports, 1):
        L += ['.1.3.6.1.2.1.17.1.4.1.2.%d = INTEGER: %d' % (bp, idx),
              '.1.3.6.1.2.1.17.7.1.4.5.1.1.%d = Gauge32: %d' % (bp, d.pvid.get(idx, 1))]
    # static VLAN table (as the SNMP data of tests/simnet.py): trunks carry their VLANs tagged, the PVID untagged
    bps = list(enumerate((p[0] for p in d.ports), 1))
    for vid in sorted(d.vlans):
        egress = [bp for bp, idx in bps if vid in d.trunks.get(idx, ()) or d.pvid.get(idx, 1) == vid]
        untagged = [bp for bp, idx in bps if d.pvid.get(idx, 1) == vid]
        L += ['.1.3.6.1.2.1.17.7.1.4.3.1.1.%d = STRING: "%s"' % (vid, d.vlans[vid]),
              '.1.3.6.1.2.1.17.7.1.4.3.1.2.%d = Hex-STRING: %s' % (vid, portlist_hex(egress, len(bps))),
              '.1.3.6.1.2.1.17.7.1.4.3.1.4.%d = Hex-STRING: %s' % (vid, portlist_hex(untagged, len(bps)))]
    # LLDP-MIB (1.0.8802.1.1.2), or LLDP-V2-MIB (1.3.111.2.802.1.1.13) only, as AlaxalA AX / NEC IP8800: the remote
    # table is indexed by the ifIndex and a destination MAC address index (1: nearest bridge), its columns are one
    # higher than in LLDP-MIB
    v2 = d.lldp == 'v2'
    loc, rem, man = (('1.3.111.2.802.1.1.13.1.3', '1.3.111.2.802.1.1.13.1.4.1.1',
                      '1.3.111.2.802.1.1.13.1.4.2.1.3') if v2
                     else ('1.0.8802.1.1.2.1.3', '1.0.8802.1.1.2.1.4.1.1', '1.0.8802.1.1.2.1.4.2.1.3'))
    col = (lambda c: c + 1) if v2 else (lambda c: c)
    phys = {p[0] for p in d.ports}
    for idx, nm, _a in getattr(d, 'l3ifs', ()):   # SVIs (l3ipvlan) and loopbacks of the L3 switches (not routed ports)
        if idx != 900 and idx not in phys:
            L += ['.1.3.6.1.2.1.2.2.1.2.%d = STRING: "%s"' % (idx, nm),
                  '.1.3.6.1.2.1.2.2.1.3.%d = INTEGER: %d' % (idx, 24 if nm.startswith('Loopback') else 136),
                  '.1.3.6.1.2.1.31.1.1.1.1.%d = STRING: "%s"' % (idx, nm)]
    L += ['.1.3.6.1.2.1.2.2.1.2.900 = STRING: "Vlan1"', '.1.3.6.1.2.1.2.2.1.3.900 = INTEGER: 53',
          '.%s.1.0 = INTEGER: 4' % loc, '.%s.2.0 = Hex-STRING: %s' % (loc, hexs(d.mac)),
          '.%s.3.0 = STRING: "%s.example.local"' % (loc, d.name)]
    for idx, nm, descr, sp in d.ports:
        lp = idx
        if d.local_mode == 'name':
            L += ['.%s.7.1.2.%d = INTEGER: 5' % (loc, lp), '.%s.7.1.3.%d = STRING: "%s"' % (loc, lp, nm)]
        else:
            L += ['.%s.7.1.2.%d = INTEGER: 7' % (loc, lp), '.%s.7.1.3.%d = STRING: "%d"' % (loc, lp, lp)]
        for ri, n in enumerate(d.nbrs.get(idx, []), 1):
            if n.get('proto') == 'cdp':
                L += cdp_rows(idx, ri, n)
                continue
            sfx = ('0.%d.1.%d' if v2 else '0.%d.%d') % (lp, ri)
            L += ['.%s.%d.%s = INTEGER: %d' % (rem, col(4), sfx, 4 if ':' in n['chassis'] else 7)]
            L += ['.%s.%d.%s = %s' % (rem, col(5), sfx, ('Hex-STRING: ' + hexs(n['chassis'])) if ':' in n['chassis']
                                      else 'STRING: "%s"' % n['chassis'])]
            L += ['.%s.%d.%s = INTEGER: %d' % (rem, col(6), sfx, n['port_sub'])]
            L += ['.%s.%d.%s = %s' % (rem, col(7), sfx, ('Hex-STRING: ' + hexs(n['port_id'])) if n['port_sub'] == 3
                                      else 'STRING: "%s"' % n['port_id'])]
            L += ['.%s.%d.%s = STRING: "%s"' % (rem, col(8), sfx, n['port_desc']),
                  '.%s.%d.%s = STRING: "%s"' % (rem, col(9), sfx, n['sysname']),
                  '.%s.%d.%s = STRING: "demo device %s"' % (rem, col(10), sfx, n['sysname']),
                  '.%s.%d.%s = Hex-STRING: %02X 00' % (rem, col(12), sfx, n['caps'])]
            if n['ip']:
                L += ['.%s.%s.1.4.%s = INTEGER: 2' % (man, sfx, n['ip'])]
    return '\n'.join(L)


def hex_octets(octets):
    return ' '.join('%02X' % b for b in octets)


def cdp_rows(ifindex, devindex, n):
    """cdpCacheEntry (CISCO-CDP-MIB) of a neighbor seen by CDP: index ifIndex.deviceIndex."""
    oid = '.1.3.6.1.4.1.9.9.23.1.2.1.1.%d.%d.%d'
    # LLDP capability bits -> CDP: router 0x08 -> 0x01, bridge 0x20 -> 0x08 (switch), phone 0x04 -> 0x90,
    # station 0x01 -> 0x10
    caps = sum(c for b, c in ((0x08, 0x01), (0x20, 0x08), (0x04, 0x90), (0x01, 0x10)) if n['caps'] & b)
    rows = ['%s = INTEGER: 1' % (oid % (3, ifindex, devindex)),
            '%s = STRING: "%s"' % (oid % (6, ifindex, devindex), n['sysname']),
            '%s = STRING: "%s"' % (oid % (7, ifindex, devindex), n['port_id']),
            '%s = STRING: "demo device %s"' % (oid % (8, ifindex, devindex), n['sysname']),
            '%s = Hex-STRING: %s' % (oid % (9, ifindex, devindex), hex_octets(caps.to_bytes(4, 'big')))]
    if n['ip']:
        ip = hex_octets(int(x) for x in n['ip'].split('.'))
        rows.append('%s = Hex-STRING: %s' % (oid % (4, ifindex, devindex), ip))
    return rows


def normalize(text):
    runner = os.path.join(HERE, '_run_js.js')
    with open(runner, 'w') as f:
        f.write("const fs=require('fs');let s=fs.readFileSync(process.argv[2],'utf8');"
                "s=s.split('{$LINKLENS.IFNAME.NOT_MATCHES}').join('^(Vl|Vlan)');"
                "process.stdout.write(new Function('value',s)(fs.readFileSync(0,'utf8')));")
    return subprocess.run(['node', runner, os.path.join(ROOT, 'template/src/ports_normalize.js')], input=text,
                          capture_output=True, text=True, check=True).stdout


def port_stats(table):
    """linklens.ports.stats value as the template produces it (template/src/ports_stats.js run by node)."""
    runner = os.path.join(HERE, '_run_js.js')
    with open(runner, 'w') as f:
        f.write("const fs=require('fs');process.stdout.write(new Function('value',"
                "fs.readFileSync(process.argv[2],'utf8'))(fs.readFileSync(0,'utf8')));")
    return subprocess.run(['node', runner, os.path.join(ROOT, 'template/src/ports_stats.js')], input=table,
                          capture_output=True, text=True, check=True).stdout


def port_parts(table):
    """linklens.ports.part[N] values as the template produces them (template/src/ports_part.js run by node)."""
    runner = os.path.join(HERE, '_run_js.js')
    with open(runner, 'w') as f:
        f.write("const fs=require('fs');const src=fs.readFileSync(process.argv[2],'utf8');"
                "const v=fs.readFileSync(0,'utf8');"
                "const run=(k)=>new Function('value',src.split('__PART__').join(JSON.stringify(k)))(v);"
                "const rows=JSON.parse(run(''));process.stdout.write(JSON.stringify(rows.map((r)=>run(r.part))));")
    return json.loads(subprocess.run(['node', runner, os.path.join(ROOT, 'template/src/ports_part.js')], input=table,
                                     capture_output=True, text=True, check=True).stdout)


# ------------------------------------------------------------------ mock Zabbix API
OLD_TEMPLATE_HOST = 'edge-sw01'  # served like a host with a template before 7.0-4 (reader fallback)


class MockAPI:
    def __init__(self, extra=()):
        """extra: further devices besides the network (e.g. [big_device()])."""
        self.hosts, self.items, self.triggers, self.ifaces, self.maps = {}, [], [], [], {}
        self.groups = {'1': 'Network/Core', '2': 'Network/Access', '3': 'Network/Router', '4': 'Network/DataCenter'}
        self.host_groups = {}
        self.images = [{'imageid': str(i), 'name': n} for i, n in enumerate(
            ['Cloud_(64)', 'Hub_(48)', 'Network_adapter_(24)', 'Phone_(64)', 'Router_(64)', 'Server_(64)',
             'Switch_(48)', 'Switch_(64)', 'Workstation_(64)', 'Wireless_(64)'], 1)]
        self.calls = []
        self.faults = set()
        for op in FAULTS:
            self.faults.update(apply_op(op))
        hid = 10100
        mac_texts = mac_walk_texts(devs)
        servers = [Dev(n, '', [], ip, templ=False) for n, ip in SERVERS]
        for d in list(devs.values()) + list(extra) + [Dev('rt01', '', [], '10.0.0.254', templ=False)] + servers:
            hid += 1
            h = {'hostid': str(hid), 'host': d.name, 'name': d.name.upper() if d.name == 'rt01' else d.name,
                 'maintenance_status': '0',
                 'interfaces': [{'ip': d.ip, 'dns': '', 'useip': '1', 'main': '1', 'type': '2'}]}
            self.hosts[h['hostid']] = h
            self.host_groups[h['hostid']] = ('1' if 'core' in d.name else '3' if d.name == 'rt01'
                                             else '4' if getattr(d, 'group', None) == 'dc' else '2')
            self.ifaces.append({'hostid': h['hostid'], 'ip': d.ip})
            if not d.templ:
                continue
            js = normalize(walk_text(d))
            iid = int(h['hostid']) * 1000
            if d.name == OLD_TEMPLATE_HOST:  # template before 7.0-4: the whole table stored in linklens.ports
                self.items.append({'itemid': str(iid), 'hostid': h['hostid'], 'key_': 'linklens.ports',
                                   'lastvalue': js, 'lastclock': '1795412000'})
            else:  # linklens.ports is not stored any more: the table is in linklens.ports.part[N]
                self.items.append({'itemid': str(iid), 'hostid': h['hostid'], 'key_': 'linklens.ports',
                                   'lastvalue': '', 'lastclock': '0'})
                for k, part in enumerate(port_parts(js)):
                    self.items.append({'itemid': str(iid + 900 + k), 'hostid': h['hostid'],
                                       'key_': 'linklens.ports.part[%d]' % k, 'lastvalue': part,
                                       'lastclock': '1795412000'})
                self.items.append({'itemid': str(iid + 899), 'hostid': h['hostid'], 'key_': 'linklens.ports.stats',
                                   'lastvalue': port_stats(js), 'lastclock': '1795412000'})
            if d.name in mac_texts:  # MAC address table, ARP table (template 7.0-9), IP addresses (7.0-10)
                walk = mac_texts[d.name]
                self.items.append({'itemid': str(iid + 880), 'hostid': h['hostid'], 'key_': 'linklens.fdb',
                                   'lastvalue': run_template_js('fdb.js', walk), 'lastclock': '1795412000'})
                for k in range(4):
                    self.items.append({'itemid': str(iid + 881 + k), 'hostid': h['hostid'],
                                       'key_': 'linklens.arp[%d]' % k, 'lastvalue': run_template_js('arp.js', walk, k),
                                       'lastclock': '1795412000'})
                self.items.append({'itemid': str(iid + 885), 'hostid': h['hostid'], 'key_': 'linklens.ipaddr',
                                   'lastvalue': run_template_js('ipaddr.js', walk), 'lastclock': '1795412000'})
            for p in json.loads(js)['ports']:
                if not p['show']:
                    continue
                i = p['ifindex']
                sp = p['speed'] * 1e6
                up = p['oper'] == 1
                inb = random.uniform(0.001, 0.9) ** 2 * sp if up else 0
                outb = random.uniform(0.001, 0.6) ** 2 * sp if up else 0
                fix_in, fix_out = getattr(d, 'util', {}).get(i, (None, None))
                inb = sp * fix_in / 100 if up and fix_in is not None else inb
                outb = sp * fix_out / 100 if up and fix_out is not None else outb
                err = getattr(d, 'errors', {}).get(i, 0) if up else 0
                vals = {'oper': p['oper'], 'admin': p['admin'], 'speed': sp, 'in.bps': inb, 'out.bps': outb,
                        'util.in': 100 * inb / sp, 'util.out': 100 * outb / sp, 'in.errors': err, 'out.errors': 0}
                for k, v in vals.items():
                    iid += 1
                    self.items.append({'itemid': str(iid), 'hostid': h['hostid'], 'key_': 'linklens.if.%s[%d]' % (k, i),
                                       'lastvalue': str(v), 'lastclock': '1795412000'})
                fault = (d.name, i) in self.faults
                self.triggers.append({'triggerid': str(iid + 500000), 'value': '1' if fault else '0',
                                      'priority': '3', 'hostid': h['hostid'],
                                      'tags': [{'tag': 'linklens', 'value': 'linkdown'},
                                               {'tag': 'ifindex', 'value': str(i)}]})

    def call(self, method, params):
        self.calls.append(method)
        return getattr(self, method.replace('.', '_'))(copy.deepcopy(params))

    def _hosts_in(self, p):
        ids = set(self.hosts)
        if p.get('hostids'):
            ids &= set(map(str, p['hostids']))
        if p.get('groupids'):
            ids &= {h for h, g in self.host_groups.items() if g in set(map(str, p['groupids']))}
        return ids

    def apiinfo_version(self, p):  # the map builder: link triggers with an indicator type on 7.4+
        return '7.0.0'

    def item_get(self, p):
        ids = self._hosts_in(p)
        res = [i for i in self.items if i['hostid'] in ids]
        if 'filter' in p:
            res = [i for i in res if i['key_'] == p['filter']['key_']]
        if 'search' in p:
            res = [i for i in res if i['key_'].startswith(p['search']['key_'])]
        return res

    def host_get(self, p):
        res = [self.hosts[h] for h in sorted(self._hosts_in(p))]
        if 'search' in p:
            terms = [t.lower() for t in p['search']['host']]
            res = [h for h in res if any(h['host'].lower().startswith(t) or h['name'].lower().startswith(t)
                                         for t in terms)]
        if 'filter' in p:
            res = [h for h in res if h['host'] in p['filter']['host']]
        return [{k: v for k, v in h.items() if k in p['output'] or (k == 'interfaces' and 'selectInterfaces' in p)}
                for h in res]

    def hostgroup_get(self, p):
        return [{'groupid': g, 'name': n} for g, n in self.groups.items() if n in p['filter']['name']]

    def hostinterface_get(self, p):
        return [i for i in self.ifaces if i['ip'] in p['filter']['ip']]

    def trigger_get(self, p):
        ids = self._hosts_in(p)
        return [dict(t, hosts=[{'hostid': t['hostid']}]) for t in self.triggers if t['hostid'] in ids]

    def image_get(self, p):
        return self.images

    def map_get(self, p):
        res = list(self.maps.values())
        if 'filter' in p:
            res = [m for m in res if m['name'] == p['filter']['name']]
        if 'sysmapids' in p:
            res = [m for m in res if m['sysmapid'] in p['sysmapids']]
        return copy.deepcopy(res)

    def _validate(self, m):
        img = {i['imageid'] for i in self.images}
        xy = set()
        for s in m.get('selements', []):
            assert s['elementtype'] in (0, 2, 4), s
            assert s['iconid_off'] in img
            if s['elementtype'] == 0:
                assert s['elements'][0]['hostid'] in self.hosts, s
            if s['elementtype'] == 2:
                assert any(t['triggerid'] == s['elements'][0]['triggerid'] for t in self.triggers)
            assert 0 <= s['x'] <= m.get('width', 99999) and 0 <= s['y'] <= m.get('height', 99999), (s, m['width'])
            assert (s['x'], s['y']) not in xy, 'duplicate position %s' % ((s['x'], s['y']),)
            xy.add((s['x'], s['y']))

    def map_create(self, p):
        self._validate(p)
        sid = str(len(self.maps) + 1)
        for n, s in enumerate(p['selements'], 1):
            s['selementid'] = '%s%03d' % (sid, n)
        self.maps[sid] = dict(p, sysmapid=sid)
        return {'sysmapids': [sid]}

    def map_update(self, p):
        m = self.maps[p['sysmapid']]
        if 'selements' in p:
            self._validate(dict(m, **p))
            for n, s in enumerate(p['selements'], 1):
                s['selementid'] = '%s9%03d' % (p['sysmapid'], n)
        if 'links' in p:
            ids = {s['selementid'] for s in p.get('selements', m['selements'])}
            for lk in p['links']:
                assert lk['selementid1'] in ids and lk['selementid2'] in ids
        m.update(p)
        return {'sysmapids': [p['sysmapid']]}


def test_layout_map(api, model, a):
    """maps --layout: a saved layout (file of the frontend's layout store) or an exported one -> topology map."""
    import hashlib
    import re
    import tempfile
    # the devices from the MAC address tables are not in the map: the layout does not show them (settings.mac)
    nodes = [n for n in model['nodes'] if not n.get('inferred')]
    hosts = [n for n in nodes if n['kind'] == 'host' and n.get('in_scope')]
    ext = [n for n in nodes if n['kind'] == 'ext']
    h0, h1 = hosts[0], hosts[1]
    port = next(p for h in model['hosts'] if h['hostid'] == h0['hostid'] for p in h['ports'] if p.get('triggerid'))
    uplink = next(lk for lk in model['links'] if ext[0]['id'] not in (lk['a'], lk['b']))
    layout = {
        'nodes': {n['id']: {'x': 200 * (i % 6), 'y': 160 * (i // 6)} for i, n in enumerate(nodes[:-3])},
        'links': {uplink['id']: {'label': 'uplink', 'color': '#4aa3f0', 'style': 'dotted'}},
        'custom_nodes': [{'id': 'c:1', 'type': 'cloud', 'label': 'ISP {$SECRET}', 'x': -300, 'y': -200},
                         {'id': 'c:2', 'type': 'evil', 'x': 'abc', 'y': 0},                 # dropped: no valid x
                         {'id': 'c:3', 'type': 'server', 'x': 0, 'y': -200, 'hostid': '42424242'}],
        'custom_links': [{'id': 'l:1', 'a': 'c:1', 'b': h0['id'], 'label': 'WAN', 'style': 'dashed', 'color': 'red',
                          'bind': {'hostid': h0['hostid'], 'ifindex': str(port['ifindex'])}},
                         {'id': 'l:2', 'a': 'c:3', 'b': 'c:1'}],                           # removed with c:3
        'areas': [{'id': 'a:1', 'x': -400, 'y': -300, 'w': 600, 'h': 250, 'title': 'Edge', 'color': '#ffd27a'}],
        'notes': [{'id': 'm:1', 'x': 900, 'y': -280, 'text': 'Maintenance 12/1'}],
        'settings': {'ports': True, 'evil': 1}, 'name': 'Lab layout'}
    layout['nodes'][h1['id']] = {'x': 600, 'y': 0, 'label': 'Renamed', 'icon': 'firewall'}
    layout['nodes'][ext[0]['id']] = {'x': 0, 'y': 0, 'hidden': True}

    L = pro.sanitize_layout(layout)
    assert [c['id'] for c in L['custom_nodes']] == ['c:1', 'c:3'] and 'evil' not in L['settings']
    assert 'color' not in L['custom_links'][0] and L['custom_nodes'][0].get('type') == 'cloud'
    assert pro.layout_hosts(L) == sorted({h0['hostid'], h1['hostid'], '42424242'} |
                                         {h for i in L['nodes'] for h in re.findall(r'^h:(\d+)$', i)} |
                                         set(re.findall(r'h:(\d+)', uplink['id'])))
    R = pro.redact_layout(copy.deepcopy(L), set(pro.layout_hosts(L)) - {'42424242'})
    assert [c['id'] for c in R['custom_nodes']] == ['c:1'] and [lk['id'] for lk in R['custom_links']] == ['l:1']

    d = tempfile.mkdtemp()
    # file as LayoutStore writes it: guard line, metadata line, JSON
    path = os.path.join(d, 'layout_%s.php' % hashlib.sha1(b'Lab layout').hexdigest()[:20])
    with open(path, 'w', encoding='utf-8') as f:
        f.write('<?php http_response_code(404); exit; ?>\n' + json.dumps({'linklens_meta': 1, 'name': 'Lab layout'}) +
                '\n' + json.dumps(layout).replace('<', '\\u003C'))
    exported = os.path.join(d, 'linklens_layout_export.json')
    with open(exported, 'w', encoding='utf-8') as f:
        json.dump(layout, f)
    assert pro.load_layout('Lab layout', d)['custom_links'][0]['label'] == 'WAN'
    assert pro.load_layout(exported)['areas'][0]['title'] == 'Edge'

    b = copy.copy(a)
    b.type, b.layout, b.layout_dir, b.name = 'topology', 'Lab layout', d, 'LinkLens Topology: layout'
    assert pro.cmd_maps(b, api) == 0
    m = next(x for x in api.maps.values() if x['name'] == b.name)
    labels = [s['label'] for s in m['selements']]
    visible = [n for n in nodes if n['id'] != ext[0]['id']]
    assert len(m['selements']) == len(visible) + 1, (len(m['selements']), len(visible))  # + ISP (c:3: unreadable)
    assert 'ISP ｛$SECRET｝' in labels and 'Renamed\n{HOST.CONN}' in labels
    # a layout that shows the devices from the MAC address tables: they are in the Zabbix map too
    layout_mac = dict(layout, settings={'ports': True, 'mac': True})
    with open(exported, 'w') as f:
        json.dump(layout_mac, f)
    b.layout, b.layout_dir, b.name = exported, None, 'LinkLens Topology: layout with MAC'
    assert pro.cmd_maps(b, api) == 0
    mm = next(x for x in api.maps.values() if x['name'] == b.name)
    n_inferred = sum(1 for n in model['nodes'] if n.get('inferred'))
    assert len(mm['selements']) == len(m['selements']) + n_inferred, \
        (len(mm['selements']), len(m['selements']), n_inferred)
    assert any(s['label'] == pm.tr('{n} devices', n=3) for s in mm['selements']), 'the hub as "3 devices"'
    assert not any(ext[0]['label'] in lk for lk in labels if ext[0]['label'])
    assert [s['text'] for s in m['shapes']] == ['Edge', 'Maintenance 12/1'] and m['shapes'][0]['border_type'] == 3
    wan = [lk for lk in m['links'] if lk['label'].startswith('WAN')]
    assert wan and wan[0]['drawtype'] == 4 and wan[0]['color'] == '00AA00' and wan[0]['linktriggers'], wan
    assert port['name'] in wan[0]['label'] and 'linklens.if.in.bps[%s]' % port['ifindex'] in wan[0]['label']
    up = [lk for lk in m['links'] if 'uplink' in lk['label']]
    assert len(up) == 1 and up[0]['drawtype'] == 3 and up[0]['color'] == '4AA3F0', up
    # positions keep the layout's order (devices of one row left to right)
    xy = {s['elements'][0]['hostid']: (s['x'], s['y']) for s in m['selements'] if s['elementtype'] == 0}
    row = [n for i, n in enumerate(nodes[:6]) if n['kind'] == 'host' and n['id'] != h1['id'] and n['hostid'] in xy]
    assert [xy[n['hostid']][0] for n in row] == sorted(xy[n['hostid']][0] for n in row)
    assert len({(s['x'], s['y']) for s in m['selements']}) == len(m['selements'])

    b.layout = 'No such layout'
    assert pro.cmd_maps(b, api) == 1
    print('layout map: %d elements, %d links, %d shapes' % (len(m['selements']), len(m['links']), len(m['shapes'])))


def demo_history(model):
    """Cabling changes of the demo page (Change history tab, LinkLens Pro), as ChangeHistory::changes() returns them:
    over the 6 days before the data, some acknowledged with a work order (one by two users), some not."""
    t = int(model['generated'])
    ports = [(h, p) for h in model['hosts']
             for p in sorted(h['ports'], key=lambda x: pm.nat_key(x['name'])) if p['show']]
    linked = [(h, p) for h, p in ports if p.get('nbr_label')]
    free = [(h, p) for h, p in ports if not p.get('nbrs') and p.get('oper') != 1]
    tanaka = {'user': 'tanaka (Taro Tanaka)'}
    suzuki = {'user': 'suzuki (Hanako Suzuki)'}

    def row(n, hours, hp, kind, before, after, acks=()):
        h, p = hp
        return {'clock': t - int(hours * 3600), 'eventid': str(91000 + n), 'triggerid': str(81000 + n),
                'hostid': h['hostid'], 'host': h['name'], 'port': p['name'], 'ifindex': p['ifindex'], 'kind': kind,
                'before': before, 'after': after, 'acknowledged': bool(acks),
                'acks': [dict(a, clock=t - int(hours * 3600) + int(mins * 60), message=msg) for a, mins, msg in acks]}
    moved = linked[7]
    return [
        row(1, 1.5, linked[3], 'connected', '', linked[3][1]['nbr_label'],
            [(tanaka, 20, 'WO-2481: IP phone for the new desk')]),
        row(2, 5.2, free[2], 'disconnected', 'printer-2f-02 (Port 1)', ''),
        row(3, 26.4, free[0], 'disconnected', moved[1]['nbr_label'], '',
            [(suzuki, 35, 'WO-2477: AP moved to the meeting room')]),
        row(4, 26.3, moved, 'connected', '', moved[1]['nbr_label'],
            [(suzuki, 30, 'WO-2477: AP moved to the meeting room')]),
        row(5, 74.0, linked[12], 'changed', 'sw-old-3f (Gi0/24)', linked[12][1]['nbr_label'],
            [(suzuki, 50, 'WO-2466: floor switch replaced'), (tanaka, 1440, 'Checked on site')]),
        row(6, 121.7, linked[20], 'connected', '', linked[20][1]['nbr_label']),
    ]


if __name__ == '__main__':
    api = MockAPI()
    model = pm.LinkLensRepository(api).load()
    with open(os.path.join(DEMO, 'demo_data.json'), 'w') as f:
        json.dump(dict(model, history=demo_history(model)), f, ensure_ascii=False)
    # --- assertions on graph ---
    nodes = {n['id']: n for n in model['nodes']}
    links = model['links']
    hosts = {h['host']: h for h in model['hosts']}

    def between(x, y):
        return [lk for lk in links if {nodes[lk['a']]['label'], nodes[lk['b']]['label']} == {x, y}]
    # 5 switches: 24-port x 2, 16-port, 48-port, 8-port (+ uplinks)
    assert sorted(hosts) == ['access-sw01', 'access-sw02', 'core-sw01', 'core-sw02', 'edge-sw01'], sorted(hosts)
    shown = {h: len([p for p in hosts[h]['ports'] if p['show']]) for h in hosts}
    assert shown == {'core-sw01': 28, 'core-sw02': 28, 'access-sw01': 18, 'access-sw02': 52, 'edge-sw01': 8}, shown
    # trunks / PVIDs, shutdown and 100M ports
    a1 = {p['name']: p for p in hosts['access-sw01']['ports']}
    a2 = {p['name']: p for p in hosts['access-sw02']['ports']}
    assert [a2[n]['pvid'] for n in ('Gi1/0/1', 'Gi1/0/48', 'Gi1/0/31', 'Gi1/0/37')] == [99, 1, 30, 40]
    assert [a1[n]['pvid'] for n in ('port1.0.1', 'port1.0.2', 'port1.0.12', 'port1.0.17')] == [99, 10, 30, 1]
    # tagged VLANs (static VLAN table): AP trunks 10/20 (native 99), uplinks all but the native VLAN 1
    assert (a2['Gi1/0/1']['tagged_vlans'], a2['Te1/1/1']['tagged_vlans'], a2['Gi1/0/31']['tagged_vlans'],
            a1['port1.0.17']['tagged_vlans']) == ('10,20', '10,20,30,40,99', '', '10,20,30,40,99'), \
        (a2['Gi1/0/1']['tagged_vlans'], a2['Te1/1/1']['tagged_vlans'], a2['Gi1/0/31']['tagged_vlans'])
    assert a2['Gi1/0/41']['admin'] == 2 and a1['port1.0.16']['admin'] == 2 and a2['Gi1/0/30']['speed'] == 100e6
    assert a2['Te1/1/1']['alias'] == 'TRUNK to core-sw01 Te1/1/4'
    # topology: core pair, both cores to the 16-port, core-sw01 to the 48-port, 8-port behind the 48-port
    assert len(between('core-sw01', 'core-sw02')) == 2, 'core<->core must be deduplicated to 2 links'
    for x, y in (('core-sw01', 'access-sw01'), ('core-sw02', 'access-sw01'), ('access-sw02', 'core-sw01'),
                 ('edge-sw01', 'access-sw02')):
        ls = between(x, y)
        assert len(ls) == 1 and ls[0]['b_ifindex'] is not None, (x, y, ls)
    assert a1['port1.0.17']['nbrs'][0]['host_name'] == 'core-sw01', 'access ifindex-mode LLDP mapping'
    # VLAN view of the map (template 7.0-10): the VLANs of both ends of a line, the VLANs and names of a switch
    up = between('core-sw02', 'access-sw01')[0]
    ends = {nodes[up['a']]['label']: (up['a_pvid'], up['a_tagged']),
            nodes[up['b']]['label']: (up['b_pvid'], up['b_tagged'])}
    assert ends == {'core-sw02': (1, '10,20,30,99'), 'access-sw01': (1, '10,20,30,40,99')}, ends   # VLAN 40 mismatch
    ap = between('access-sw01', 'ap-1f-01')[0]
    assert (ap['a_pvid'], ap['a_tagged'], ap['b_pvid'], ap['b_tagged']) == (99, '10,20', None, None), ap
    assert hosts['core-sw01']['vlans'] == '1,10,20,30,40,99' and hosts['core-sw01']['local']['vlans']['30'] == 'PRINT'
    # a subnet used in several places (the same address space at two sites): one subnet per place, told apart by the
    # LLDP / CDP links; the line between two sites stays one (tests/l3_places.json, as
    # LinkLensRepository::l3Graph())
    with open(os.path.join(HERE, 'l3_places.json'), encoding='utf-8') as f:
        case = json.load(f)
    g = pm.l3_graph({i: dict(h, hostid=i) for i, h in case['hosts'].items()}, case['nodes'], case['links'],
                    case['addrs'])
    subnets = {n['id']: [lk['a'] for lk in g['links'] if lk['b'] == n['id']] for n in g['nodes'] if n['kind'] == 'net'}
    got = {'subnets': subnets, 'reused': sorted(n['id'] for n in g['nodes'] if n.get('reused')),
           'lines': {lk['id']: [lk['a'], lk['b']] for lk in g['links'] if lk['b'] not in subnets},
           'vlans': {n['id']: n['vlan'] for n in g['nodes'] if n['kind'] == 'net' and n['vlan'] is not None}}
    assert got == case['expect'] and list(got['subnets']) == list(case['expect']['subnets']), got
    assert len({lk['id'] for lk in g['links']}) == len(g['links']) == 15
    # lists of VLANs (data of the devices) as merged ranges within 1..4094, whatever their size: as
    # LinkLensRepository::vlanSpans() / hostVlans()
    assert pm.vlan_list('3,1,2,2,0-3,4093-5000,5-1,x') == [1, 2, 3, 4093, 4094]
    assert pm.vlan_spans('5,3-4,1,10-12,11-20,22') == [[1, 1], [3, 5], [10, 20], [22, 22]]
    assert pm.host_vlans([{'show': 1, 'pvid': 1, 'tagged_vlans': '10,20,30-40'},
                          {'show': 1, 'pvid': 99, 'tagged_vlans': '41,2'},
                          {'show': 0, 'pvid': 500}]) == '1-2,10,20,30-41,99'
    assert pm.host_vlans([{'show': 1, 'pvid': 0}, {'show': 1, 'pvid': 70000}, {'show': 1, 'pvid': '12'},
                          {'show': 1, 'pvid': [1], 'tagged_vlans': ['a']}]) == '12'
    assert pm.host_vlans([{'show': 1, 'tagged_vlans': ','.join(['1-4094'] * 9000)}]) == '1-4094'
    assert pm.host_vlans([{'show': 1}]) is None and pm.host_vlans([{'show': 1, 'tagged_vlans': ''}]) == ''
    # L3 view: subnets of the interface addresses (/32 left out), the routers between them, a /30 as one line, the
    # devices without addresses by their IP address (rt01: Zabbix host, ap-1f-01: LLDP neighbor)
    l3n = {n['id']: n for n in model['l3']['nodes']}
    nets = sorted(n['cidr'] for n in l3n.values() if n['kind'] == 'net')
    assert nets == ['10.0.0.0/24', '10.0.1.0/24', '10.0.10.0/24', '10.0.2.0/24', '10.0.20.0/24', '10.0.30.0/24',
                    '10.0.40.0/24', '10.0.99.0/24', '192.168.50.0/24', '192.168.60.0/24'], nets
    assert l3n['net:10.0.10.0/24']['vlan'] == 10 and l3n['net:10.0.1.0/24']['vlan'] == 1
    routers = sorted(n['label'] for n in l3n.values() if n.get('routes'))
    assert routers == ['core-sw01', 'core-sw02'], routers
    by = {(l3n[lk['a']]['label'], lk['cidr']): lk for lk in model['l3']['links']}
    vlan10 = by[('core-sw01', '10.0.10.0/24')]
    assert (vlan10['a_ip'], vlan10['a_port']) == ('10.0.10.1, 10.0.10.2', 'Vlan10'), vlan10
    p2p = [lk for lk in model['l3']['links'] if lk['cidr'] == '10.0.255.0/30']
    assert len(p2p) == 1 and {l3n[p2p[0]['a']]['label'], l3n[p2p[0]['b']]['label']} == {'core-sw01', 'core-sw02'}, p2p
    assert ('RT01', '10.0.0.0/24') in by and by[('RT01', '10.0.0.0/24')]['a_ifindex'] is None
    # routed ports: the subnet of a physical port (its name on the line, no VLAN), the /30 to a neighbor not in
    # Zabbix as one line (the neighbor placed by its address, not a router itself), a subnet with nobody else
    srv = by[('core-sw01', '192.168.50.0/24')]
    assert (srv['a_port'], srv['a_ip']) == ('Gi1/0/22', '192.168.50.1') and l3n['net:192.168.50.0/24']['vlan'] is None
    assert ('lab-srv01', '192.168.50.0/24') in by and l3n['net:192.168.50.0/24']['count'] == 2
    isp = by[('core-sw01', '203.0.113.0/30')]
    assert (isp['a_port'], isp['a_ip'], l3n[isp['b']]['label'], isp['b_ifindex'], isp['b_ip']) == \
        ('Gi1/0/21', '203.0.113.1', 'isp-gw01', None, '203.0.113.2'), isp
    assert not l3n[isp['b']].get('routes') and 'net:203.0.113.0/30' not in l3n
    assert l3n['net:192.168.60.0/24']['count'] == 1 and by[('core-sw02', '192.168.60.0/24')]['a_port'] == 'Gi1/0/22'
    assert ('ap-1f-01', '10.0.99.0/24') in by and ('access-sw01', '10.0.1.0/24') in by
    assert not any(n.get('routes') for n in l3n.values() if n['label'] == 'access-sw01')
    # fault ports: down with a problem (the core-sw02 uplink on both ends), LLDP neighbor gone; nothing else
    probs = {(h['host'], p['name']) for h in model['hosts'] for p in h['ports'] if p.get('problem')}
    assert probs == {(f[1], f[2]) for f in FAULTS} | {('access-sw02', 'Te1/1/2')}, probs
    assert not a2['Te1/1/2']['nbrs'] and a2['Gi1/0/5']['oper'] == 2 and not a1['port1.0.4']['nbrs']
    assert not between('core-sw02', 'access-sw02')
    assert a2['Gi1/0/40']['util_in'] == 92 and a2['Gi1/0/12']['in_err'] == 3.0
    rt = [n for n in nodes.values() if n.get('label') == 'RT01']
    assert rt and rt[0]['kind'] == 'host' and not rt[0]['in_scope'], 'rt01 must resolve to Zabbix host by name'
    # rt01: CDP from core-sw01, LLDP from core-sw02, one node
    assert len(rt) == 1 and sorted(lk['proto'] for lk in links if rt[0]['id'] in (lk['a'], lk['b'])) == ['cdp', 'lldp']
    c1 = {p['name']: p for p in hosts['core-sw01']['ports']}
    assert [(n['sysname'], n['port_id'], n['mgmt_ip'], n['proto'], n['caps']) for n in c1['Te1/1/1']['nbrs']] == \
        [('rt01', 'ge-0/0/0', '10.0.0.254', 'cdp', ['router', 'bridge'])], c1['Te1/1/1']['nbrs']
    esx = [n for n in nodes.values() if n['kind'] == 'ext' and n['label'] == 'esxi01']
    assert len(esx) == 1, 'esxi01 seen from 2 switches must be one node'
    # devices without LLDP from the MAC address tables: a PC on each port up without LLDP neighbor (named by the ARP
    # table of the core switches), a hub of 3 PCs, the file server as its Zabbix host; not on uplinks (many addresses,
    # or LLDP), the switches' own addresses left out; each address on exactly one port
    inferred = [lk for lk in links if lk.get('inferred')]
    ends = end_devices(devs)
    assert len(inferred) == len(ends), (len(inferred), len(ends))
    hub = next(n for n in nodes.values() if n['kind'] == 'macgroup')
    assert (hub['count'], [m['ip'] for m in hub['members']]) == (3, ['10.0.10.201', '10.0.10.202', '10.0.10.203']), hub
    srv = next(n for n in nodes.values() if n.get('inferred') and n['kind'] == 'host')
    srv_link = next(lk for lk in inferred if lk['b'] == srv['id'])
    assert (srv['label'], srv['ip'], srv_link['a_port'], srv_link['proto']) == \
        ('file-srv01', '10.0.2.50', 'Gi1/0/20', 'mac')
    pcs = [n for n in nodes.values() if n['kind'] == 'mac']
    assert all(n['label'].startswith('10.0.10.') and n['mac'].startswith('3c:52:82:') for n in pcs), pcs[:2]
    placed = {(lk['a'], lk['a_port']) for lk in inferred}
    assert placed == {('h:' + next(h['hostid'] for h in model['hosts'] if h['host'] == sw), next(
        p[1] for p in devs[sw].ports if p[0] == idx)) for sw, idx in ends}, 'each device on its own port'
    assert all(lk['speed'] and lk['a_has_items'] for lk in inferred), 'inferred lines carry the metrics of the port'
    print('graph: %d nodes, %d links (%d from the MAC address tables)' % (len(nodes), len(links), len(inferred)))

    # --- reader: port table parts (linklens.ports.part[N]) of a large switch ---
    class PartsAPI:
        def __init__(self, items):
            self.items = items

        def call(self, method, p):
            mine = [i for i in self.items if i['hostid'] in p['hostids']]
            if 'search' in p:
                return [i for i in mine if i['key_'].startswith(p['search']['key_'])]
            return [i for i in mine if i['key_'] == p['filter']['key_']]
    big = json.dumps({'v': 1, 'local': {'sysname': 'big'}, 'lldp_unmapped': 2,
                      'ports': [{'ifindex': i, 'name': 'Ethernet1/%d' % i, 'alias': 'x' * 60, 'nbrs': []}
                                for i in range(1, 1201)]})
    parts = port_parts(big)
    assert len(parts) > 1 and all(len(x.encode()) < 65535 for x in parts), [len(x) for x in parts]

    def item(hid, k, v, c=1795412000):
        return {'hostid': hid, 'key_': 'linklens.ports.part[%d]' % k, 'lastvalue': v, 'lastclock': str(c)}
    leftover = json.dumps({'v': 1, 'part': len(parts), 'parts': len(parts), 'ports': []})
    items = [item('1', k, v, 1795412000 + k) for k, v in reversed(list(enumerate(parts)))]
    items += [item('1', len(parts), leftover)]
    items += [item('2', k, v) for k, v in enumerate(parts) if k != 1]  # one part not collected yet
    items += [{'hostid': '3', 'key_': 'linklens.ports', 'lastvalue': big, 'lastclock': '1795412000'}]  # older template
    t = pm.LinkLensRepository(PartsAPI(items))._port_tables(['1', '2', '3'])
    assert [p['ifindex'] for p in t['1']['ports']] == list(range(1, 1201)), 'parts put together in order'
    assert (t['1']['local'], t['1']['lldp_unmapped'], t['1']['lastclock']) == \
        ({'sysname': 'big'}, 2, 1795412000 + len(parts) - 1)
    assert '2' not in t, 'an incomplete table is not shown half empty'
    assert len(t['3']['ports']) == 1200, 'hosts with an older template: linklens.ports'
    print('parts: %d for 1200 ports' % len(parts))

    # --- CLI commands against mock ---
    class A:
        pass
    a = A()
    a.group, a.host, a.type, a.label, a.name, a.face_prefix, a.private = ['Network/Core', 'Network/Access'], None, \
        'both', 'traffic', None, 'LinkLens: ', False
    if pro:
        assert pro.cmd_maps(a, api) == 0
        assert pro.cmd_maps(a, api) == 0  # second run = update path
        topo = next(m for m in api.maps.values() if m['name'].startswith('LinkLens Topology'))
        # parallel links (e.g. the 2 core<->core links) become one Zabbix link with all their labels and triggers
        # (the lines inferred from the MAC address tables are not in it: the layout does not show them)
        lldp_links = [lk for lk in links if not lk.get('inferred')]
        pairs = {frozenset((lk['a'], lk['b'])) for lk in lldp_links}
        assert len(topo['links']) == len(pairs) < len(lldp_links), (len(topo['links']), len(pairs), len(lldp_links))
        core_link = [lk for lk in topo['links'] if lk['label'].count('⇔') == 2]
        assert len(core_link) == 1 and len(core_link[0].get('linktriggers', [])) <= 2, core_link
        print('maps:', len(api.maps), 'topology links:', len(topo['links']))
        print('sample link label:', topo['links'][0]['label'].replace('\n', ' | '))
        # generated maps are private by default and marked; a hand-made map with the same name is never overwritten
        assert all(m['private'] == 1 and m['urls'][0]['url'] == pro.SysmapBuilder.MARKER_URL for m in api.maps.values())
        api.maps['99'] = {'sysmapid': '99', 'name': 'Hand made', 'selements': [], 'links': []}
        try:
            pro.SysmapBuilder(api, label_mode='none', log=lambda *x: None).topology_map(model, 'Hand made')
            raise AssertionError('hand-made map was overwritten')
        except RuntimeError as e:
            assert 'not created by LinkLens' in str(e)
        assert api.maps['99']['selements'] == []
        del api.maps['99']
        test_layout_map(api, model, a)
    else:  # free edition: the command is there and reports the Pro feature
        assert pm.pro_command('cmd_maps')(a, api) == 2 and not api.maps
    pm.I18n.load()
    pm.I18n.set_lang('ja')
    a.output = os.path.join(DEMO, 'before.csv')
    a.all_interfaces = False
    pm.cmd_csv(a, api)
    # simulate a wiring change and diff
    rows = pm.read_csv(a.output)
    for r in rows:
        if r['host'] == 'access-sw02' and r['port'] == 'Gi1/0/1':
            r['nbr_sysname'], r['nbr_port_id'] = 'ap-2f-99', 'eth1'
    with open(os.path.join(DEMO, 'after.csv'), 'w', encoding='utf-8-sig', newline='') as f:
        pm.write_csv([r for r in rows if not (r['host'] == 'access-sw01' and r['port'] == 'port1.0.2')], f)
    if pro:
        d = pro.diff_rows(pm.read_csv(a.output), pm.read_csv(os.path.join(DEMO, 'after.csv')))
        for x in d:
            print('diff:', x)
        assert any(x[0] == '変更' for x in d) and any(x[0] == '削除' for x in d)
    # i18n: English CSV header, and reading a Japanese CSV while running in English
    pm.I18n.set_lang('en')
    buf = io.StringIO()
    pm.write_csv(rows[:1], buf)
    assert buf.getvalue().startswith('Host,Port,ifIndex'), buf.getvalue()[:40]
    if pro:
        d2 = pro.diff_rows(pm.read_csv(a.output), pm.read_csv(os.path.join(DEMO, 'after.csv')))
        assert sorted(x[0] for x in d2) == ['Changed', 'Changed', 'Removed'], d2
        assert [x[2] for x in d2 if x[0] == 'Changed'][0] == 'Neighbor name', d2
    # tagged VLANs column: in the CSV, compared, and skipped for CSVs written before the column existed
    cur = pm.read_csv(a.output)
    ap = next(r for r in cur if r['host'] == 'access-sw02' and r['port'] == 'Gi1/0/1')
    assert ap['tagged_vlans'] == '10, 20' and ap['pvid'] == '99', ap
    if pro:
        old_fmt = [{k: v for k, v in r.items() if k != 'tagged_vlans'} for r in cur]
        assert pro.diff_rows(old_fmt, cur) == [], 'old CSV without the tagged VLAN column must not show changes'
        chg = [dict(r, tagged_vlans='10, 20, 30') if r is ap else r for r in cur]
        d3 = pro.diff_rows(cur, chg)
        assert d3 == [('Changed', 'access-sw02|Gi1/0/1|1', 'Tagged VLANs', '10, 20', '10, 20, 30')], d3
    # a lone range would become a date in Excel: guarded with ' like formulas, and read back unchanged
    assert pm.csv_guard('10-13') == "'10-13" and pm.csv_guard('10, 20') == '10, 20' and pm.csv_guard('99') == '99'
    buf = io.StringIO()
    pm.write_csv([dict(ap, tagged_vlans='10-13')], buf)
    assert "'10-13" in buf.getvalue() and pm.read_csv_text(buf.getvalue())[0]['tagged_vlans'] == '10-13'
    for lang, word in (('zh_CN', '主机'), ('ko', '호스트')):
        pm.I18n.set_lang(lang)
        buf = io.StringIO()
        pm.write_csv(rows[:1], buf)
        assert buf.getvalue().startswith(word), buf.getvalue()[:20]
        assert pm.read_csv_text(buf.getvalue())[0]['host'] == rows[0]['host']
    for locale, lang in (('ja_JP.UTF-8', 'ja'), ('zh_TW', 'zh_TW'), ('zh_HK', 'zh_TW'), ('pt_BR', 'pt_BR'),
                         ('nb_NO', 'nb'), ('de_DE', 'de'), ('ko_KR', 'ko')):
        assert pm.I18n.normalize(locale) == lang, (locale, pm.I18n.normalize(locale))
    pm.I18n.set_lang('ja')
    # --- scale test switch dc-n9516 (2,304 ports): port table stored in parts and read back; front panel map within
    # the Zabbix limits; data of the large demo page
    bapi = MockAPI(extra=[big_device()])
    bmodel = pm.LinkLensRepository(bapi).load(groupids=['4'])
    bh = bmodel['hosts'][0]
    nparts = sum(1 for i in bapi.items if i['hostid'] == bh['hostid'] and i['key_'].startswith('linklens.ports.part['))
    nshown = sum(1 for p in bh['ports'] if p['show'])
    assert (bh['host'], nshown) == (BIG_NAME, 2304) and nparts > 10, (bh['host'], nshown, nparts)
    assert sum(len(p['nbrs']) for p in bh['ports']) == 500 and len(bmodel['nodes']) == 501
    t1 = bh['ports'][0]
    assert (t1['name'], t1['tagged_vlans'], t1['alias']) == \
        ('Ethernet1/1/1', '1-9,11-200', 'rack01 server01 uplink'), t1
    with open(os.path.join(DEMO, 'big_data.json'), 'w') as f:
        json.dump(bmodel, f, ensure_ascii=False)
    if pro:
        res = pro.SysmapBuilder(bapi, log=lambda *x: None).face_map(bh, bmodel, 'LinkLens: ' + BIG_NAME)
        bm = bapi.maps[res['sysmapid']]
        assert bm['width'] <= 65535 and bm['height'] <= 65535 and len(bm['selements']) == 1 + 2304 + 500, \
            (bm['width'], bm['height'], len(bm['selements']))
        print('%s: %d ports in %d parts, front panel map %d x %d px'
              % (BIG_NAME, len(bh['ports']), nparts, bm['width'], bm['height']))
    else:
        print('%s: %d ports in %d parts' % (BIG_NAME, len(bh['ports']), nparts))
    print('ALL MOCK TESTS PASSED' + ('' if pro else ' (free edition: no map builder / diff)'))
