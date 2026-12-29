#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""End-to-end test bench without a real Zabbix:
SNMP walk text (generated) -> template JS preprocessing (node) -> mock Zabbix API -> CLI repository / map builder.
The checks of the Pro edition (map builder, port CSV and its comparison, NetBox, ...) are in tests/mock_env_pro.py,
which is not in the free source tree: they run when cli/linklens_pro.py is present (edition_checks()).
When the folder of the demo page of the browser tests exists (tests/demo/, made by tests/build_demo.py), also writes
the data of the page there: demo_data.json and big_data.json (the 2,304-port scale test switch).
"""
import contextlib
import copy
import errno
import io
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time
import types

HERE = os.path.dirname(os.path.abspath(__file__))
# data files of the demo page: tests/demo/ when the folder exists, else a temporary directory (running the tests
# leaves no files behind)
DEMO = os.path.join(HERE, 'demo')
if not os.path.isdir(DEMO):
    import atexit
    import shutil
    DEMO = tempfile.mkdtemp(prefix='linklens-mock-')
    atexit.register(shutil.rmtree, DEMO, True)
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'cli'))
import linklens_cli as pm  # noqa: E402
if __name__ == '__main__':  # one module also for tests/mock_env_pro.py, which imports it
    sys.modules['mock_env'] = sys.modules[__name__]

random.seed(7)


# ------------------------------------------------------------------ network definition
class Dev:
    def __init__(self, name, mac, ports, ip, zbx=True, templ=True, local_mode='name', lldp='v1', caps_octets=2):
        self.name, self.mac, self.ip, self.zbx, self.templ = name, mac, ip, zbx, templ
        self.lldp = lldp  # 'v1': LLDP-MIB; 'v2': LLDP-V2-MIB only (AlaxalA AX / NEC IP8800)
        self.ports = ports  # list of (ifindex, ifName, ifDescr, speedMbps)
        self.nbrs = {}       # ifindex -> list of dict
        self.admin, self.oper, self.alias = {}, {}, {}
        # LLDP local port: 'name' lldpLocPortNum = ifIndex, port ID its name; 'index' the same, port ID the number;
        # 'number' the port number 1.. (not the ifIndex), port ID its name (Allied Telesis AlliedWare Plus)
        self.local_mode = local_mode
        # lldpRemSysCapEnabled: 2 octets "28 00" (Hex-STRING), or 1 octet as AlliedWare Plus sends it, which net-snmp
        # prints as text when it is printable: STRING: "(" (template 7.0-15)
        self.caps_octets = caps_octets
        # port details, Cisco VLAN MIBs, routing (template 7.0-11): set below for some devices
        self.lags, self.lag_mib, self.half, self.stp_block, self.poe = {}, 'lag', set(), set(), None
        self.dom, self.dom_mib, self.vlan_mib, self.routing = {}, 'cisco', 'q-bridge', None
        self.device = None   # sysDescr and the chassis in ENTITY-MIB (linklens.device): device_walk_text()
        # template 7.0-19: ifMtu of the ports other than 1500 {ifIndex: MTU}; PoE power sources (pethMainPseTable)
        # [(group, rated W, used W)]
        self.mtu, self.pse = {}, []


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
                       local_mode='number', caps_octets=1),                                  # as AlliedWare Plus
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
# AlliedWare Plus: a trunk without a native VLAN has PVID 0 (no PVID; template 7.0-15), on a spare port of the 1F switch
devs['access-sw01'].trunks[pi('access-sw01', 'port1.0.13')] = [10, 20]
devs['access-sw01'].pvid[pi('access-sw01', 'port1.0.13')] = 0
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

# ---- port details, Cisco VLAN MIBs, routing (template 7.0-11). Device attributes (also for the SNMP data of the
# simulated switches, tests/simnet.py); devices without them (scale test, floor switches) have none of it:
#   lags {aggregation ifIndex: (name, [member ifIndex, ...])}, lag_mib 'lag' (IEEE8023-LAG-MIB) | 'stack'
#     (IF-MIB ifStackTable below an interface of ifType ieee8023adLag)
#   half {ifIndex}: ports in half duplex; stp_block {ifIndex}: ports the spanning tree blocks
#   poe None | 'std' (POWER-ETHERNET-MIB) | 'cisco' (+ CISCO-POWER-ETHERNET-EXT-MIB and ENTITY-MIB: watts)
#   mtu {ifIndex: MTU} other than 1500; pse [(group, rated W, used W)] of POWER-ETHERNET-MIB pethMainPseTable
#   dom {ifIndex: (receive dBm, transmit dBm)}, dom_mib 'cisco' (CISCO-ENTITY-SENSOR-MIB in dBm, the port by the
#     entities; the port entity describes the transceiver "SFP-10GBase-SR", template 7.0-12) | 'entity'
#     (ENTITY-SENSOR-MIB in mW, the port by the name in the sensor description; no transceiver in ENTITY-MIB)
#   jacks {ifIndex: ifJackType} (MAU-MIB, template 7.0-12): 14 = fiberLC
#   vlan_mib 'q-bridge' | 'cisco' (as Cisco IOS: no Q-BRIDGE-MIB; CISCO-VTP-MIB / CISCO-VLAN-MEMBERSHIP-MIB, and the
#     MAC address table per VLAN only)
#   routing None | {'rid', 'as', 'ospf': [(address, router ID, state)], 'bgp': [(address, AS, state)]}
LAG_IF = 3001
for dev, mib in (('core-sw01', 'lag'), ('core-sw02', 'stack')):   # the two 10G lines between the cores: Po1
    devs[dev].lags = {LAG_IF: ('Po1', [pi(dev, 'Te1/1/2'), pi(dev, 'Te1/1/3')])}
    devs[dev].lag_mib = mib
devs['access-sw02'].half = {pi('access-sw02', 'Gi1/0/30')}             # the old PC: half duplex
devs['access-sw01'].stp_block = {pi('access-sw01', 'port1.0.18')}      # standby uplink: blocked by the spanning tree
devs['access-sw01'].poe, devs['access-sw02'].poe = 'std', 'cisco'      # APs and IP phones powered by the switch
devs['access-sw01'].pse = [(1, 370, 52)]
devs['access-sw02'].pse = [(1, 740, 703)]                              # 95 %: above {$LINKLENS.POE.WARN}
# jumbo frames between the cores (9216 and 9198); towards the 2F switch core-sw01 has 9216 and access-sw02 1500 (the
# MTUs of the ends are shown for reference, no mismatch). access-sw02 Gi1/0/48 to edge-sw01: half duplex at one end
devs['core-sw01'].mtu = {pi('core-sw01', 'Te1/1/%d' % k): 9216 for k in (2, 3, 4)}
devs['core-sw02'].mtu = {pi('core-sw02', 'Te1/1/%d' % k): 9198 for k in (2, 3)}
devs['access-sw02'].half.add(pi('access-sw02', 'Gi1/0/48'))
devs['core-sw01'].dom = {pi('core-sw01', 'Te1/1/%d' % k): v for k, v in
                         ((1, (-2.1, -1.8)), (2, (-3.4, -2.2)), (3, (-3.6, -2.3)), (4, (-4.0, -2.0)))}
devs['core-sw02'].dom = {pi('core-sw02', 'Te1/1/%d' % k): v for k, v in
                         ((1, (-2.4, -1.9)), (2, (-3.3, -2.1)), (3, (-3.5, -2.2)))}
devs['core-sw02'].dom_mib = 'entity'
devs['core-sw02'].jacks = {pi('core-sw02', 'Te1/1/1'): 14}   # the transceiver: its LC connector (MAU-MIB) only
devs['access-sw02'].dom = {pi('access-sw02', 'Te1/1/1'): (-18.5, -2.0)}  # weak light: a dirty connector
devs['access-sw02'].vlan_mib = 'cisco'
# the device identity (linklens.device): sysDescr and the chassis in ENTITY-MIB (index, class, contained in,
# description, model, serial number, software), matching the ports above: the cores 24 x 1G + a 4 x 10G module
# (core-sw01 the chassis at the top; core-sw02 below a stack, as a Catalyst 9300 reports even a single switch), the
# 2F switch 48 x 1G PoE+ + a 4 x 10G module (the PoE ports in ENTITY-MIB as 1000 + ifIndex, see detail_walk_text()),
# edge-sw01 no ENTITY-MIB and a sysDescr without a model. MODELS: the model LinkLens shows (tests compare it).
IOS_XE = ('Cisco IOS Software [{train}], Catalyst L3 Switch Software ({image}), Version {version}, '
          'RELEASE SOFTWARE (fc{fc})')
C9300 = 'Cisco Catalyst 9300 Series 24-port 1G data'
devs['core-sw01'].device = {
    'descr': IOS_XE.format(train='Cupertino', image='CAT9K_IOSXE', version='17.9.4', fc=5),
    'entities': [(1, 3, 0, C9300, 'C9300-24T', 'FOC2401X1AB', '17.09.04')]}
devs['core-sw02'].device = {
    'descr': devs['core-sw01'].device['descr'],
    'entities': [(1, 11, 0, 'c93xx Stack', '', '', ''), (1000, 3, 1, C9300, 'C9300-24T', 'FOC2401X2CD', '17.09.04')]}
# AlliedWare Plus: no chassis, the container "Base" in the stack member, with the model as its name; the two uplinks
# in SFP slots ("Port Container"), each with a module that names its port: a copper SFP that does not say it is a
# transceiver (its model) and an SX one (its description) (template 7.0-15)
devs['access-sw01'].device = {
    'descr': 'Allied Telesis router/switch, Software (AlliedWare Plus) Version 5.5.2-2.1', 'entities': [
        (1, 11, 0, 'VCStack', '', '', '', 'x230 Stack'), (2, 11, 1, 'Stack Member', '', '', '', 'x230'),
        (3, 5, 2, 'Base', '', 'A04882H183900123', '5.5.2-2.1', 'AT-x230-18GP'),
        (20, 5, 3, 'SFP', '', '', '', 'Port Container'), (21, 5, 3, 'SFP', '', '', '', 'Port Container'),
        (22, 10, 20, '1000BASE-T', 'AT-SPTX', 'A0A1B2C3D4E5F601', '', 'port1.0.17'),
        (23, 10, 21, '1000BASE-SX', 'AT-SPSX', 'A0A1B2C3D4E5F602', '', 'port1.0.18')]}
devs['access-sw02'].device = {
    'descr': IOS_XE.format(train='Gibraltar', image='CAT3K_CAA-UNIVERSALK9-M', version='16.12.10a', fc=1),
    'entities': [(1, 11, 0, 'c38xx Stack', '', '', ''),
                 (1000, 3, 1, 'WS-C3850-48P', 'WS-C3850-48P', 'FCW2231D0XY', '16.12.10a')]}
devs['edge-sw01'].device = {'descr': 'L2 Managed Switch, firmware 2.04'}
MODELS = {'core-sw01': 'C9300-24T', 'core-sw02': 'C9300-24T', 'access-sw01': 'AT-x230-18GP',
          'access-sw02': 'WS-C3850-48P', 'edge-sw01': ''}

# routing: OSPF between the core switches (transit VLAN 900) and with rt01, BGP from core-sw01 to the provider; the
# adjacency of core-sw02 with rt01 is stuck in "init"
devs['core-sw01'].routing = {
    'rid': '10.255.0.1', 'as': 65010,
    'ospf': [('10.0.255.2', '10.255.0.2', 8), ('10.0.0.254', '10.0.0.254', 8)],
    'bgp': [('203.0.113.2', 64500, 6)]}
devs['core-sw02'].routing = {
    'rid': '10.255.0.2', 'as': None,
    'ospf': [('10.0.255.1', '10.255.0.1', 8), ('10.0.0.254', '10.0.0.254', 3)],
    'bgp': []}

# ---- traffic hot spots (high utilization trigger after 15 min) and a port with CRC errors
devs['core-sw01'].util[pi('core-sw01', 'Te1/1/1')] = (86, None)  # uplink to rt01
devs['access-sw02'].util[pi('access-sw02', 'Gi1/0/40')] = (92, 12)  # backups saturate the NAS port
devs['edge-sw01'].util[pi('edge-sw01', 'Gi0/8')] = (35, 88)      # meeting room uplink
devs['access-sw02'].errors[pi('access-sw02', 'Gi1/0/12')] = 3.0  # bad cable: input errors keep growing
# devices that are on but hardly send anything (link up, a few kbps received)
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
    d.device = {   # NX-OS: no software version on the chassis, the one of the supervisor
        'descr': 'Cisco NX-OS(tm) n9000, Software (n9000-dk9), Version 9.3(10), RELEASE SOFTWARE',
        'entities': [(10, 3, 0, 'Nexus9000 C9516 (16 Slot) Chassis', 'N9K-C9516', 'FGE2301A1BC', ''),
                     (22, 9, 10, 'Supervisor Module', 'N9K-SUP-B', 'SAL2301B2CD', '9.3(10)')]}
    d.admin = {p[0]: 1 for p in ports}
    d.oper = {p[0]: 1 if i % 10 else 2 for i, p in enumerate(ports)}
    d.alias = {p[0]: 'rack%02d server%02d %s' % (i // 48 + 1, i % 48 + 1, 'uplink' if i < 100 else 'data')
               for i, p in enumerate(ports)}
    d.vlans = {v: 'VLAN%04d' % v for v in range(1, 201)}
    d.pvid = {p[0]: 10 + i % 150 for i, p in enumerate(ports)}
    d.trunks = {p[0]: list(range(1, 201)) for p in ports[:100]}
    d.util, d.errors, d.nbrs = {}, {}, {}
    servers = [p for i, p in enumerate(ports) if i >= 100 and d.oper[p[0]] == 1][:500]   # on ports with a cable
    for i, p in enumerate(servers):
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
        d.alias[ports[48][0]] = 'TRUNK to distribution'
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


# ------------------------------------------------------------------ port details, Cisco VLANs, routing (7.0-11)
def poe_state(d, idx):
    """PoE of a port: (pethPsePortDetectionStatus, class or None, mW or None). APs and IP phones (LLDP capability)
    are powered; a port shut down is disabled, the others search."""
    if d.admin.get(idx) == 2:
        return 1, None, None
    caps = [n['caps'] for n in d.nbrs.get(idx, [])]
    if d.oper.get(idx) == 1 and any(c & 0x10 for c in caps):
        return 3, 4, 12400
    if d.oper.get(idx) == 1 and any(c & 0x04 for c in caps):
        return 3, 2, 3900
    return 2, None, None


def poe_ports(d):
    """[(ifIndex, port number of POWER-ETHERNET-MIB)] of the PoE ports: the 1G ports that are not uplinks (trunks of
    all VLANs; the trunks to the APs and a spare trunk are PoE ports)."""
    if not getattr(d, 'poe', None):
        return []
    uplinks = {i for i, v in getattr(d, 'trunks', {}).items() if set(v) == set(ALL_VLANS)}
    return [(idx, n) for n, (idx, nm, _d, sp) in enumerate(d.ports, 1)
            if sp <= 1000 and not nm.startswith('Te') and idx not in uplinks]


def detail_walk_text(d):
    """Walk text of linklens.portx: link aggregation, duplex, spanning tree state, PoE."""
    L = []
    lags = getattr(d, 'lags', {})
    for idx, nm, descr, _sp in d.ports:
        L += ['.1.3.6.1.2.1.2.2.1.3.%d = INTEGER: 6' % idx,
              '.1.3.6.1.2.1.2.2.1.8.%d = INTEGER: %d' % (idx, d.oper[idx]),
              '.1.3.6.1.2.1.31.1.1.1.1.%d = STRING: "%s"' % (idx, nm),
              '.1.3.6.1.2.1.2.2.1.2.%d = STRING: "%s"' % (idx, descr),
              '.1.3.6.1.2.1.2.2.1.4.%d = INTEGER: %d' % (idx, getattr(d, 'mtu', {}).get(idx, 1500)),
              # half only where it is so; devices report "unknown" for ports without a link
              '.1.3.6.1.2.1.10.7.2.1.19.%d = INTEGER: %d' % (
                  idx, 1 if d.oper[idx] != 1 else 2 if idx in getattr(d, 'half', ()) else 3)]
    member_of = {m: agg for agg, (_n, members) in lags.items() for m in members}
    for agg, (name, members) in lags.items():
        L += ['.1.3.6.1.2.1.2.2.1.3.%d = INTEGER: 161' % agg, '.1.3.6.1.2.1.2.2.1.8.%d = INTEGER: 1' % agg,
              '.1.3.6.1.2.1.31.1.1.1.1.%d = STRING: "%s"' % (agg, name),
              '.1.3.6.1.2.1.2.2.1.2.%d = STRING: "Port-channel%s"' % (agg, name[2:])]
        for m in members:
            if d.lag_mib == 'lag':
                L.append('.1.2.840.10006.300.43.1.2.1.1.13.%d = INTEGER: %d' % (m, agg))
            else:
                L.append('.1.3.6.1.2.1.31.1.2.1.3.%d.%d = INTEGER: 1' % (agg, m))
    if d.lag_mib == 'lag':   # the ports that are in no aggregation: 0
        L += ['.1.2.840.10006.300.43.1.2.1.1.13.%d = INTEGER: 0' % idx for idx, *_r in d.ports if idx not in member_of]
    # spanning tree: the state of the ports that are in no aggregation, and of the aggregations (the bridge ports of
    # the ports as in walk_text(), those of the aggregations after them)
    for bp, (idx, *_r) in enumerate(d.ports, 1):
        if idx in member_of:
            continue
        state = 1 if d.oper[idx] != 1 else 2 if idx in getattr(d, 'stp_block', ()) else 5
        L += ['.1.3.6.1.2.1.17.1.4.1.2.%d = INTEGER: %d' % (bp, idx),
              '.1.3.6.1.2.1.17.2.15.1.3.%d = INTEGER: %d' % (bp, state)]
    for bp, agg in enumerate(lags, len(d.ports) + 1):
        L += ['.1.3.6.1.2.1.17.1.4.1.2.%d = INTEGER: %d' % (bp, agg), '.1.3.6.1.2.1.17.2.15.1.3.%d = INTEGER: 5' % bp]
    for idx, n in poe_ports(d):
        status, cls, mw = poe_state(d, idx)
        L += ['.1.3.6.1.2.1.105.1.1.1.3.1.%d = INTEGER: %d' % (n, 2 if status == 1 else 1),
              '.1.3.6.1.2.1.105.1.1.1.6.1.%d = INTEGER: %d' % (n, 2 if status == 1 else status),
              '.1.3.6.1.2.1.105.1.1.1.10.1.%d = INTEGER: %d' % (n, (cls or 0) + 1)]
        if d.poe == 'cisco':
            L += ['.1.3.6.1.4.1.9.9.402.1.2.1.9.1.%d = Gauge32: %d' % (n, mw or 0),
                  '.1.3.6.1.4.1.9.9.402.1.2.1.11.1.%d = INTEGER: %d' % (n, 1000 + idx),
                  '.1.3.6.1.2.1.47.1.3.2.1.2.%d.0 = OID: .1.3.6.1.2.1.2.2.1.1.%d' % (1000 + idx, idx)]
    for group, watts, used in getattr(d, 'pse', []):
        L += ['.1.3.6.1.2.1.105.1.3.1.1.2.%d = Gauge32: %d' % (group, watts),
              '.1.3.6.1.2.1.105.1.3.1.1.3.%d = INTEGER: 1' % group,
              '.1.3.6.1.2.1.105.1.3.1.1.4.%d = Gauge32: %d' % (group, used)]
    L.append('.1.3.6.1.2.1.1.3.0 = Timeticks: (123456) 0:20:34.56')
    return '\n'.join(L)


def hub_walk_text(d):
    """Walk text of linklens.hub (template 7.0-13): sysName and the ports of the built-in switching hubs of Yamaha RTX
    (Dev.hub {ifIndex: [link state 1 up / 2 down per port]}, YAMAHA-RT-INTERFACES yrIfPhysicalPortTable)."""
    L, row = ['.1.3.6.1.2.1.1.5.0 = STRING: "%s.example.local"' % d.name], 0
    for idx, states in sorted(getattr(d, 'hub', {}).items()):
        for port, state in enumerate(states, 1):
            row += 1
            L += ['.1.3.6.1.4.1.1182.2.3.13.1.%d.1.%d = INTEGER: %d' % (c, row, v)
                  for c, v in ((4, idx), (5, port), (7, state))]
    return '\n'.join(L)


def device_walk_text(d, roots=None):
    """Walk text of the device identity: sysDescr, sysName and the chassis in ENTITY-MIB (Dev.device). roots: only
    the rows of these OIDs, as an item walks them (linklens.device: DEVICE_ROOTS, linklens.device.serial:
    SERIAL_ROOTS)."""
    dv = getattr(d, 'device', None) or {}
    L = ['.1.3.6.1.2.1.1.1.0 = STRING: "%s"' % dv.get('descr', 'LinkLens test switch'),
         '.1.3.6.1.2.1.1.5.0 = STRING: "%s.example.local"' % d.name]
    for idx, cls, parent, descr, model, serial, sw, *name in dv.get('entities', []):
        L += ['.1.3.6.1.2.1.47.1.1.1.1.7.%d = STRING: "%s"' % (idx, name[0])] if name else []
        L += ['.1.3.6.1.2.1.47.1.1.1.1.2.%d = STRING: "%s"' % (idx, descr),
              '.1.3.6.1.2.1.47.1.1.1.1.4.%d = INTEGER: %d' % (idx, parent),
              '.1.3.6.1.2.1.47.1.1.1.1.5.%d = INTEGER: %d' % (idx, cls),
              '.1.3.6.1.2.1.47.1.1.1.1.10.%d = STRING: "%s"' % (idx, sw),
              '.1.3.6.1.2.1.47.1.1.1.1.11.%d = STRING: "%s"' % (idx, serial),
              '.1.3.6.1.2.1.47.1.1.1.1.13.%d = STRING: "%s"' % (idx, model)]
    if roots is not None:
        L = [x for x in L if x.split(' = ')[0].lstrip('.').rsplit('.', 1)[0] in roots]
    return '\n'.join(L)


# the OIDs of the device items (tools/build_template.py DEVICE_OIDS / SERIAL_OIDS, template 7.0-15)
ENT = '1.3.6.1.2.1.47.1.1.1.1.'
DEVICE_ROOTS = {'1.3.6.1.2.1.1.1', '1.3.6.1.2.1.1.5'} | {ENT + c for c in ('2', '4', '5', '7', '10', '13')}
SERIAL_ROOTS = {'1.3.6.1.2.1.1.5'} | {ENT + c for c in ('4', '5', '11', '13')}
DOM_ROOTS = {ENT + c for c in ('2', '4', '7', '13')}


def dom_walk_text(d):
    """Walk text of linklens.dom: the optical sensors of the transceivers."""
    names = {p[0]: p[1] for p in d.ports}
    L = ['.1.3.6.1.2.1.31.1.1.1.1.%d = STRING: "%s"' % (p[0], p[1]) for p in d.ports]
    for k, (idx, (rx, tx)) in enumerate(sorted(getattr(d, 'dom', {}).items())):
        module = 2000 + 10 * k
        if d.dom_mib == 'cisco':   # transceiver module: its port (with the ifIndex) and its sensors
            L += ['.1.3.6.1.2.1.47.1.1.1.1.4.%d = INTEGER: %d' % (module + j, module) for j in (1, 2, 3)]
            L += ['.1.3.6.1.2.1.47.1.3.2.1.2.%d.0 = OID: .1.3.6.1.2.1.2.2.1.1.%d' % (module + 1, idx),
                  '.1.3.6.1.2.1.47.1.1.1.1.2.%d = STRING: "SFP-10GBase-SR"' % (module + 1)]
            for j, label, dbm in ((2, 'Rx', rx), (3, 'Tx', tx)):
                L += ['.1.3.6.1.2.1.47.1.1.1.1.7.%d = STRING: "subslot 1/1 transceiver %d %s Power Sensor"'
                      % (module + j, k, label),
                      '.1.3.6.1.4.1.9.9.91.1.1.1.1.1.%d = INTEGER: 14' % (module + j),
                      '.1.3.6.1.4.1.9.9.91.1.1.1.1.2.%d = INTEGER: 9' % (module + j),
                      '.1.3.6.1.4.1.9.9.91.1.1.1.1.3.%d = INTEGER: 1' % (module + j),
                      '.1.3.6.1.4.1.9.9.91.1.1.1.1.4.%d = INTEGER: %d' % (module + j, round(dbm * 10)),
                      '.1.3.6.1.4.1.9.9.91.1.1.1.1.5.%d = INTEGER: 1' % (module + j)]
        else:   # ENTITY-SENSOR-MIB: milliwatts with 4 decimals, the port named in the description
            for j, label, dbm in ((2, 'RX', rx), (3, 'TX', tx)):
                L += ['.1.3.6.1.2.1.47.1.1.1.1.2.%d = STRING: "DOM %s Power Sensor for %s"'
                      % (module + j, label, names[idx]),
                      '.1.3.6.1.2.1.99.1.1.1.1.%d = INTEGER: 6' % (module + j),
                      '.1.3.6.1.2.1.99.1.1.1.2.%d = INTEGER: 8' % (module + j),
                      '.1.3.6.1.2.1.99.1.1.1.3.%d = INTEGER: 4' % (module + j),
                      '.1.3.6.1.2.1.99.1.1.1.4.%d = INTEGER: %d' % (module + j, round(10 ** (dbm / 10) * 10000)),
                      '.1.3.6.1.2.1.99.1.1.1.5.%d = INTEGER: 1' % (module + j)]
    L += ['.1.3.6.1.2.1.26.2.2.1.2.%d.1.1 = INTEGER: %d' % (idx, jack)
          for idx, jack in sorted(getattr(d, 'jacks', {}).items())]
    # the entities of the device identity (as the walk of linklens.dom has them: transceivers in their slots)
    L += [x for x in device_walk_text(d).split('\n') if x.split(' = ')[0].lstrip('.').rsplit('.', 1)[0] in DOM_ROOTS]
    L.append('.1.3.6.1.2.1.1.3.0 = Timeticks: (123456) 0:20:34.56')
    return '\n'.join(L)


def vlan_bitmap(vids, base=0):
    """vlanTrunkPortVlansEnabled: 128 octets, one bit per VLAN from base (MSB of the first octet = base)."""
    octets = bytearray(128)
    for v in vids:
        if base <= v < base + 1024:
            octets[(v - base) // 8] |= 0x80 >> ((v - base) % 8)
    return ' '.join('%02X' % b for b in octets)


def cisco_walk_text(d):
    """Walk text of linklens.cisco.walk: empty (sysUpTime only) unless the device has the Cisco VLAN MIBs. A trunk
    that carries every VLAN of the device allows all 4094 (the default of "switchport mode trunk")."""
    L = ['.1.3.6.1.2.1.1.3.0 = Timeticks: (123456) 0:20:34.56']
    if getattr(d, 'vlan_mib', 'q-bridge') != 'cisco':
        return L[0]
    for vid in sorted(d.vlans):
        L += ['.1.3.6.1.4.1.9.9.46.1.3.1.1.2.1.%d = INTEGER: 1' % vid,
              '.1.3.6.1.4.1.9.9.46.1.3.1.1.4.1.%d = STRING: "%s"' % (vid, d.vlans[vid])]
    for vid, name in ((1002, 'fddi-default'), (1003, 'token-ring-default'), (1004, 'fddinet-default'),
                      (1005, 'trnet-default')):
        L += ['.1.3.6.1.4.1.9.9.46.1.3.1.1.2.1.%d = INTEGER: 1' % vid,
              '.1.3.6.1.4.1.9.9.46.1.3.1.1.4.1.%d = STRING: "%s"' % (vid, name)]
    for idx, *_r in d.ports:
        trunk = d.trunks.get(idx)
        L.append('.1.3.6.1.4.1.9.9.46.1.6.1.1.14.%d = INTEGER: %d' % (idx, 1 if trunk else 2))
        L.append('.1.3.6.1.4.1.9.9.46.1.6.1.1.5.%d = INTEGER: %d' % (idx, d.pvid.get(idx, 1)))
        allowed = range(1, 4095) if trunk == sorted(d.vlans) or not trunk else trunk
        L += ['.1.3.6.1.4.1.9.9.46.1.6.1.1.%d.%d = Hex-STRING: %s' % (col, idx, vlan_bitmap(allowed, base))
              for col, base in ((4, 0), (17, 1024), (18, 2048), (19, 3072))]
        if not trunk:
            L.append('.1.3.6.1.4.1.9.9.68.1.2.2.1.2.%d = INTEGER: %d' % (idx, d.pvid.get(idx, 1)))
    return '\n'.join(L)


def l3_walk_text(d):
    """Walk text of linklens.l3.walk: OSPF neighbors, BGP peers."""
    L = ['.1.3.6.1.2.1.1.3.0 = Timeticks: (123456) 0:20:34.56']
    r = getattr(d, 'routing', None)
    if not r:
        return L[0]
    L.append('.1.3.6.1.2.1.14.1.1.0 = IpAddress: %s' % r['rid'])
    for ip, rid, state in r['ospf']:
        L += ['.1.3.6.1.2.1.14.10.1.3.%s.0 = IpAddress: %s' % (ip, rid),
              '.1.3.6.1.2.1.14.10.1.6.%s.0 = INTEGER: %d' % (ip, state)]
    if r['as']:
        L.append('.1.3.6.1.2.1.15.2.0 = INTEGER: %d' % r['as'])
    for ip, asn, state in r['bgp']:
        L += ['.1.3.6.1.2.1.15.3.1.1.%s = IpAddress: %s' % (ip, ip),
              '.1.3.6.1.2.1.15.3.1.2.%s = INTEGER: %d' % (ip, state),
              '.1.3.6.1.2.1.15.3.1.9.%s = INTEGER: %d' % (ip, asn)]
    return '\n'.join(L)


def vlan1_fdb_text(d, text):
    """What a device with the MAC address table per VLAN answers without a VLAN (linklens.fdb): the addresses of
    VLAN 1 in BRIDGE-MIB; text: its whole table in Q-BRIDGE-MIB form (as the external check prints it)."""
    L = []
    for line in text.split('\n'):
        if line.startswith('.1.3.6.1.2.1.17.7.1.2.2.1.2.1.'):
            L.append('.1.3.6.1.2.1.17.4.3.1.2.' + line[len('.1.3.6.1.2.1.17.7.1.2.2.1.2.1.'):])
        elif not line.startswith('.1.3.6.1.2.1.17.7.1.2.2.1.'):
            L.append(line)
    return '\n'.join(L)


# node: runs a preprocessing script as Zabbix does (the script is the body of function (value) {...}), __PART__
# replaced by the part; with "parts", the script of ports_part.js once for its list of parts, then once per part
NODE_RUNNER = ("const i = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
               "const run = (part) => new Function('value', i.src.split('__PART__').join(JSON.stringify(part)))"
               "(i.value);"
               "process.stdout.write(i.parts ? JSON.stringify(JSON.parse(run('')).map((r) => run(r.part)))"
               " : run(i.part));")


def run_template_js(src_name, text, part=None, macros=None, parts=False):
    """Output of a template preprocessing script (template/src/<src_name>) for the walk text, run by node.
    part: the item's part (__PART__ of the script); macros: {user macro: value} put into the script; parts: the
    values of every part (ports_part.js), as a list."""
    with open(os.path.join(ROOT, 'template/src', src_name), encoding='utf-8') as f:
        src = f.read()
    for macro, value in (macros or {}).items():
        src = src.replace(macro, value)
    data = json.dumps({'src': src, 'value': text, 'part': '' if part is None else str(part), 'parts': parts})
    out = subprocess.run(['node', '-e', NODE_RUNNER], input=data, capture_output=True, text=True, check=True).stdout
    return json.loads(out) if parts else out


# ------------------------------------------------------------------ walk text generation
def hexs(mac):
    return ' '.join(x.upper() for x in mac.split(':'))


def portlist_hex(bridge_ports, n_ports):
    """Q-BRIDGE PortList as net-snmp prints it: one bit per bridge port, MSB of the first octet = port 1."""
    octets = bytearray((n_ports + 7) // 8)
    for bp in bridge_ports:
        octets[(bp - 1) // 8] |= 0x80 >> ((bp - 1) % 8)
    return ' '.join('%02X' % b for b in octets)


def caps_text(caps, octets):
    """lldpRemSysCapEnabled as net-snmp prints it: 2 octets (Hex-STRING), or 1 octet, as text when it is printable."""
    if octets == 1:
        return 'STRING: "%s"' % chr(caps) if 32 <= caps < 127 and chr(caps) not in '"\\' else 'Hex-STRING: %02X ' % caps
    return 'Hex-STRING: %02X 00' % caps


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
    qbridge = getattr(d, 'vlan_mib', 'q-bridge') != 'cisco'   # Cisco IOS: no Q-BRIDGE-MIB (VLANs: cisco_walk_text())
    for bp, (idx, *_r) in enumerate(d.ports, 1):
        L += ['.1.3.6.1.2.1.17.1.4.1.2.%d = INTEGER: %d' % (bp, idx)]
        if qbridge:
            L += ['.1.3.6.1.2.1.17.7.1.4.5.1.1.%d = Gauge32: %d' % (bp, d.pvid.get(idx, 1))]
    # static VLAN table (as the SNMP data of tests/simnet.py): trunks carry their VLANs tagged, the PVID untagged
    bps = list(enumerate((p[0] for p in d.ports), 1))
    for vid in sorted(d.vlans) if qbridge else ():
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
    L += ['.1.3.6.1.2.1.2.2.1.2.900 = STRING: "Vlan1"', '.1.3.6.1.2.1.2.2.1.3.900 = INTEGER: 53']
    # the local data of LLDP-V2-MIB is not walked (template 7.0-13: {$LINKLENS.LLDPV2.OID} is the remote data only)
    if not v2:
        L += ['.%s.1.0 = INTEGER: 4' % loc, '.%s.2.0 = Hex-STRING: %s' % (loc, hexs(d.mac)),
              '.%s.3.0 = STRING: "%s.example.local"' % (loc, d.name)]
    for k, (idx, nm, descr, sp) in enumerate(d.ports, 1):
        lp = k if d.local_mode == 'number' else idx
        if v2:
            pass
        elif d.local_mode in ('name', 'number'):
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
                  '.%s.%d.%s = %s' % (rem, col(12), sfx, caps_text(n['caps'], d.caps_octets))]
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
    """The port table (linklens.walk -> JSON) as the template makes it (the default of the interface name filter)."""
    return run_template_js('ports_normalize.js', text, macros={'{$LINKLENS.IFNAME.NOT_MATCHES}': '^(Vl|Vlan)'})


def port_stats(table):
    """linklens.ports.stats value as the template produces it (template/src/ports_stats.js)."""
    return run_template_js('ports_stats.js', table)


def port_parts(table):
    """linklens.ports.part[N] values as the template produces them (template/src/ports_part.js)."""
    return run_template_js('ports_part.js', table, parts=True)


# ------------------------------------------------------------------ mock Zabbix API
OLD_TEMPLATE_HOST = 'edge-sw01'  # served like a host with a template before 7.0-4 (reader fallback)


# the per-port metric items as the template makes them: value type (0 float, 3 unsigned) and update interval (the
# utilization is calculated every {$LINKLENS.INTERVAL}, the others are dependent items of the walk); their last values
# are a few seconds old, so the history of the last interval has them (PortMetrics::withLastValues())
METRIC_ITEM = {m: {'value_type': '0', 'delay': '0'} for m in ('in.bps', 'out.bps', 'in.errors', 'out.errors')}
METRIC_ITEM.update({m: {'value_type': '3', 'delay': '0'} for m in ('oper', 'admin', 'speed')})
METRIC_ITEM['util'] = {'value_type': '0', 'delay': '{$LINKLENS.INTERVAL}'}
METRIC_CLOCK = int(time.time()) - 5


def template_macros():
    """The macros of the template "LinkLens LLDP by SNMP" with their values, as template/linklens_lldp_snmp.yaml has
    them (its list "macros"; read without PyYAML, which the browser tests do not install)."""
    out, block, macro = {}, False, None

    def scalar(s):
        s = s.strip()
        if s[:1] == "'":
            return s[1:-1].replace("''", "'")
        return json.loads(s) if s[:1] == '"' else s
    with open(os.path.join(ROOT, 'template', 'linklens_lldp_snmp.yaml'), encoding='utf-8') as f:
        for line in f:
            if re.match(r'^    [a-z_]+:', line):     # a key of the template: its macros, or another one
                block = line.rstrip() == '    macros:'
            m = re.match(r'^    (?:- |  )(macro|value): (.*)$', line) if block else None
            if m and m.group(1) == 'macro':
                macro = scalar(m.group(2))
            elif m and macro is not None:
                out[macro] = scalar(m.group(2))
    return out


# of the template "LinkLens LLDP by SNMP" (templateid 10001); global macros: none unless a test sets them
TEMPLATE_MACROS = template_macros()
GLOBAL_MACROS = {}
# templates of the hosts (every host with items has 10001), the templates linked to 10001, further templates of a test:
# templateid -> {'macros': {macro: value}, 'linked': [templateid, ...]}
HOST_TEMPLATES = ['10001']
TEMPLATE_LINKED = []
OTHER_TEMPLATES = {}


def template_of(templateid):
    """{'macros', 'linked'} of a template of the mock (10001: TEMPLATE_MACROS, TEMPLATE_LINKED)."""
    if templateid == '10001':
        return {'macros': TEMPLATE_MACROS, 'linked': TEMPLATE_LINKED}
    return dict({'macros': {}, 'linked': []}, **OTHER_TEMPLATES.get(templateid, {}))


class MockAPI:
    """The Zabbix API of the mock network: hosts with the items of the template (their values made by the preprocessing
    scripts of the template from the walk text of tests/mock_env.py), link-down triggers; the calls recorded."""

    def __init__(self, extra=()):
        """extra: further devices besides the network (e.g. [big_device()])."""
        self.hosts, self.items, self.triggers, self.ifaces = {}, [], [], []
        self.groups = {'1': 'Network/Core', '2': 'Network/Access', '3': 'Network/Router', '4': 'Network/DataCenter'}
        self.host_groups = {}
        self.calls = []
        self.host_macros, self.created = {}, []
        self.faults = set()
        for op in FAULTS:
            self.faults.update(apply_op(op))
        mac_texts = mac_walk_texts(devs)
        servers = [Dev(n, '', [], ip, templ=False) for n, ip in SERVERS]
        for hid, d in enumerate(list(devs.values()) + list(extra) + [Dev('rt01', '', [], '10.0.0.254', templ=False)]
                                + servers, 10101):
            h = self._add_host(d, str(hid))
            if d.templ:
                iid = hid * 1000
                js = normalize(walk_text(d))
                self._port_table_items(d, h, iid, js)
                if d.name in mac_texts:
                    self._mac_items(d, h, iid, mac_texts[d.name])
                self._detail_items(d, h, iid)
                self._metric_items(d, h, iid, js)

    def _add_host(self, d, hostid):
        h = {'hostid': hostid, 'host': d.name, 'name': d.name.upper() if d.name == 'rt01' else d.name,
             'maintenance_status': '0', 'interfaces': [{'ip': d.ip, 'dns': '', 'useip': '1', 'main': '1', 'type': '2'}]}
        self.hosts[hostid] = h
        self.host_groups[hostid] = ('1' if 'core' in d.name else '3' if d.name == 'rt01'
                                    else '4' if getattr(d, 'group', None) == 'dc' else '2')
        self.ifaces.append({'hostid': hostid, 'ip': d.ip})
        return h

    def _item(self, h, itemid, key, value, clock='1795412000'):
        self.items.append({'itemid': str(itemid), 'hostid': h['hostid'], 'key_': key, 'lastvalue': value,
                           'lastclock': clock})

    def _port_table_items(self, d, h, iid, js):
        """The port table (js: linklens.walk as JSON): in parts (linklens.ports.part[N]) and their statistics; the
        whole table in linklens.ports for the host served like one with a template before 7.0-4."""
        if d.name == OLD_TEMPLATE_HOST:
            self._item(h, iid, 'linklens.ports', js)
            return
        self._item(h, iid, 'linklens.ports', '', '0')    # not stored any more
        for k, part in enumerate(port_parts(js)):
            self._item(h, iid + 900 + k, 'linklens.ports.part[%d]' % k, part)
        self._item(h, iid + 899, 'linklens.ports.stats', port_stats(js))

    def _mac_items(self, d, h, iid, walk):
        """MAC address table, ARP table (template 7.0-9), IP addresses (7.0-10); Cisco IOS: the whole MAC address
        table by the external check (per VLAN), linklens.fdb has VLAN 1 only."""
        fdb_walk = walk
        if getattr(d, 'vlan_mib', 'q-bridge') == 'cisco':
            self._item(h, iid + 875, 'linklens_ciscofdb.sh["%s","{$SNMP_COMMUNITY}","","vlan"]' % d.ip,
                       run_template_js('fdb.js', walk))
            fdb_walk = vlan1_fdb_text(d, walk)
        self._item(h, iid + 880, 'linklens.fdb', run_template_js('fdb.js', fdb_walk))
        for k in range(4):
            self._item(h, iid + 881 + k, 'linklens.arp[%d]' % k, run_template_js('arp.js', walk, k))
        self._item(h, iid + 885, 'linklens.ipaddr', run_template_js('ipaddr.js', walk))

    def _detail_items(self, d, h, iid):
        """Port details, Cisco VLANs, optical levels, routing, the device identity (template 7.0-11)."""
        for k, (key, value) in enumerate((
                ('linklens.portx', run_template_js('portx.js', detail_walk_text(d))),
                ('linklens.dom', run_template_js('dom.js', dom_walk_text(d))),
                ('linklens.cisco.vlan', run_template_js('cisco_vlan.js', cisco_walk_text(d))),
                ('linklens.l3', run_template_js('l3.js', l3_walk_text(d))))):
            self._item(h, iid + 870 + k, key, value)
        self._item(h, iid + 876, 'linklens.device', run_template_js('device.js', device_walk_text(d, DEVICE_ROOTS)))
        self._item(h, iid + 877, 'linklens.device.serial',
                   run_template_js('device.js', device_walk_text(d, SERIAL_ROOTS)))
        self._item(h, iid + 878, 'linklens.hub', run_template_js('portx.js', hub_walk_text(d)))

    def _metric_items(self, d, h, iid, js):
        """The per-port metric items (random traffic, or the hot spots / quiet devices of the network) and link-down
        triggers (in problem state on the fault ports) of the ports shown."""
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
                                   'lastvalue': str(v), 'lastclock': str(METRIC_CLOCK),
                                   **METRIC_ITEM[k.split('.')[0] if k.startswith('util') else k]})
            fault = (d.name, i) in self.faults
            self.triggers.append({'triggerid': str(iid + 500000), 'value': '1' if fault else '0',
                                  'priority': '3', 'hostid': h['hostid'],
                                  'tags': [{'tag': 'linklens', 'value': 'linkdown'},
                                           {'tag': 'ifindex', 'value': str(i)}]})

    def item(self, host, key):
        """The value of the item of a host (by name)."""
        hid = next(h['hostid'] for h in self.hosts.values() if h['host'] == host)
        return next(i['lastvalue'] for i in self.items if i['hostid'] == hid and i['key_'] == key)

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

    def item_get(self, p):
        ids = self._hosts_in(p)
        res = [i for i in self.items if i['hostid'] in ids]
        if 'itemids' in p:
            res = [i for i in res if i.get('itemid') in set(p['itemids'])]
        as_list = (lambda v: v if isinstance(v, list) else [v])
        if 'filter' in p:
            res = [i for i in res if i['key_'] in as_list(p['filter']['key_'])]
        if 'search' in p:
            assert p.get('startSearch') and (not isinstance(p['search']['key_'], list) or p.get('searchByAny')), p
            res = [i for i in res if i['key_'].startswith(tuple(as_list(p['search']['key_'])))]
        return res

    def host_get(self, p):
        res = [self.hosts[h] for h in sorted(self._hosts_in(p))]
        if 'search' in p and isinstance(p['search'].get('name'), str):  # find: a part of the name
            assert p.get('searchByAny') and not p.get('startSearch'), p
            res = [h for h in res if p['search']['name'].lower() in h['name'].lower()
                   or p['search']['host'].lower() in h['host'].lower()]
        elif 'search' in p:
            # as Zabbix: an empty term is no condition, so a search of empty terms only finds every host
            terms = [t.lower() for t in p['search']['host'] if t != '']
            res = [h for h in res if not terms or any(h['host'].lower().startswith(t) or h['name'].lower().startswith(t)
                                                      for t in terms)]
        if 'filter' in p:
            res = [h for h in res if h['host'] in p['filter']['host']]
        out = []
        for h in res:
            row = {k: v for k, v in h.items() if k in p['output'] or (k == 'interfaces' and 'selectInterfaces' in p)}
            if 'selectParentTemplates' in p:
                row['parentTemplates'] = [{'templateid': t} for t in HOST_TEMPLATES]
            if 'selectHostGroups' in p:   # discover --register
                row['hostgroups'] = [{'groupid': self.host_groups[h['hostid']]}]
                row['macros'] = copy.deepcopy(self.host_macros.get(h['hostid'], []))
                row.update(monitored_by='0', proxyid='0', proxy_groupid='0')
                row['interfaces'] = [dict(i, port='161', details={'version': '2', 'bulk': '1',
                                                                  'community': '{$SNMP_COMMUNITY}'})
                                     for i in h['interfaces']]
            out.append(row)
        return out

    def usermacro_get(self, p):
        """Macros of the hosts (self.host_macros), of the templates (template_of()), global ones (GLOBAL_MACROS)."""
        if p.get('globalmacro'):
            return [{'macro': m, 'value': v} for m, v in GLOBAL_MACROS.items()]
        # as Zabbix: "hostids" are hosts or templates; "templateids" would give the macros of the hosts linked to the
        # templates, not those of the templates
        assert 'templateids' not in p, p
        return [dict(m, hostid=h) for h in p['hostids'] for m in copy.deepcopy(self.host_macros.get(str(h), []))] + [
            {'hostid': t, 'macro': m, 'value': v} for t in p['hostids'] if t == '10001' or t in OTHER_TEMPLATES
            for m, v in template_of(t)['macros'].items()]

    def template_get(self, p):
        if 'templateids' in p:  # the templates linked to them
            return [{'templateid': t, 'parentTemplates': [{'templateid': x} for x in template_of(t)['linked']]}
                    for t in p['templateids'] if t == '10001' or t in OTHER_TEMPLATES]
        return [{'templateid': '10001'}] if p['filter']['host'] == ['LinkLens LLDP by SNMP'] else []

    def host_create(self, p):
        if any(h['host'] == p['host'] for h in self.hosts.values()):
            raise RuntimeError('Host with the same name "%s" already exists.' % p['host'])
        hid = str(max(map(int, self.hosts)) + 1)
        self.created.append(dict(p, hostid=hid))
        self.hosts[hid] = {'hostid': hid, 'host': p['host'], 'name': p['host'], 'maintenance_status': '0',
                           'interfaces': [dict(i, type='2', main='1', useip='1') for i in p['interfaces']]}
        self.host_groups[hid] = p['groups'][0]['groupid']
        self.ifaces.append({'hostid': hid, 'ip': p['interfaces'][0]['ip']})
        return {'hostids': [hid]}

    def history_get(self, p):
        """Float history (0): the last value of the metric items when it is in the time range."""
        assert p['history'] == 0, p
        ids = set(p['itemids'])
        return [{'itemid': i['itemid'], 'clock': i['lastclock'], 'ns': '0', 'value': i['lastvalue']}
                for i in self.items if i['itemid'] in ids and i.get('value_type') == '0'
                and int(i['lastclock']) >= p['time_from']]

    def hostgroup_get(self, p):
        starts = tuple(p.get('search', {}).get('name', ()))
        return [{'groupid': g, 'name': n} for g, n in self.groups.items()
                if (n in p['filter']['name'] if 'filter' in p else n.startswith(starts))]

    def hostinterface_get(self, p):
        return [i for i in self.ifaces if i['ip'] in p['filter']['ip']]

    def trigger_get(self, p):
        ids = self._hosts_in(p)
        return [dict(t, hosts=[{'hostid': t['hostid']}]) for t in self.triggers if t['hostid'] in ids]


def test_metric_last_values():
    """metric_last_values() of the CLI: float items from the history of the host's last two update intervals (the
    interval from the host macro, else the template's, else the global one), in chunks; the others with item.get."""
    now = 1795412000
    hist = {'1': ('5', now - 30), '2': ('7', now - 130), '3': ('9', now - 200), '6': ('8', now - 50)}
    items = [{'itemid': '1', 'hostid': 'a', 'value_type': '0', 'delay': '{$LINKLENS.INTERVAL}'},   # host macro 1m
             {'itemid': '2', 'hostid': 'a', 'value_type': '0', 'delay': '0'},     # 130 s ago: beyond 2 x 1m
             {'itemid': '3', 'hostid': 'b', 'value_type': '0', 'delay': '{$LINKLENS.INTERVAL}'},   # template 5m
             {'itemid': '4', 'hostid': 'b', 'value_type': '3', 'delay': '0'},     # unsigned: item.get
             {'itemid': '5', 'hostid': 'c', 'value_type': '0', 'delay': '1m;50s/1-5,09:00-18:00'},  # flexible
             {'itemid': '6', 'hostid': 'd', 'value_type': '0', 'delay': '{$OTHER}'}]   # global 2m
    calls = []

    class Api:
        def call(self, method, p):
            calls.append((method, p))
            assert method != 'usermacro.get' or 'templateids' not in p, p   # not the macros of the templates
            if method == 'usermacro.get' and p.get('hostids') == ['10001']:
                return [{'hostid': '10001', 'macro': '{$LINKLENS.INTERVAL}', 'value': '5m'}]
            if method == 'usermacro.get' and 'hostids' in p:
                return [{'hostid': 'a', 'macro': '{$LINKLENS.INTERVAL}', 'value': '1m'}]
            if method == 'usermacro.get':
                return [{'macro': '{$OTHER}', 'value': '2m'}]
            if method == 'host.get':
                return [{'hostid': h, 'parentTemplates': [{'templateid': '10001'}]} for h in p['hostids']]
            if method == 'template.get':    # no templates linked to the template
                return [{'templateid': t, 'parentTemplates': []} for t in p['templateids']]
            if method == 'history.get':
                return [{'itemid': i, 'clock': str(hist[i][1]), 'ns': '0', 'value': hist[i][0]} for i in p['itemids']
                        if i in hist and hist[i][1] >= p['time_from']]
            assert method == 'item.get', method
            return [{'itemid': i, 'lastvalue': 'x' + i, 'lastclock': str(now - 3600)} for i in p['itemids']]
    got = {i['itemid']: (i['lastvalue'], int(i['lastclock'])) for i in pm.metric_last_values(Api(), items, now)}
    assert got == {'1': ('5', now - 30), '2': ('x2', now - 3600), '3': ('9', now - 200), '4': ('x4', now - 3600),
                   '5': ('x5', now - 3600), '6': ('8', now - 50)}, got
    windows = sorted(now - p['time_from'] for m, p in calls if m == 'history.get')
    assert windows == [120, 240, 600], windows
    assert [p['itemids'] for m, p in calls if m == 'item.get'] == [['2', '4', '5']], calls


def demo_tables(api, model):
    """What the search of the demo page searches besides the model (the page has no Zabbix: find of
    tests/demo_server.js): the ARP table, the Zabbix hosts by address, the vendors of the MAC addresses."""
    repo = pm.LinkLensRepository(api)
    hids = [h['hostid'] for h in model['hosts']]
    by_host = {}
    for i in api.ifaces:
        by_host.setdefault(i['hostid'], []).append(i['ip'])
    # the vendors of the addresses (oui.txt: Oui::label() of the PHP module): of the MAC address tables and of the
    # chassis IDs of the neighbors
    macs = {m for h in model['hosts'] for p in h['ports'] for m in (p.get('fdb') or {}).get('macs', [])}
    macs |= {pm.mac_hex(n.get('chassis_id') or '')
             for h in model['hosts'] for p in h['ports'] for n in p.get('nbrs', [])}
    vendors = {m: pm.Oui.label(m) for m in sorted(macs) if m and pm.Oui.label(m)}
    return {
        'arp': repo._arp_table(hids), 'vendors': vendors,
        'zbx_hosts': [{'hostid': hid, 'name': api.hosts[hid]['name'], 'host': api.hosts[hid]['host'], 'ips': ips}
                      for hid, ips in sorted(by_host.items(), key=lambda x: int(x[0]))]}


def check_network(model):
    """The map of the mock network: switches and ports, links and their VLANs, the L3 view, fault ports, rt01 seen by
    CDP and LLDP, the devices from the MAC address tables."""
    nodes = {n['id']: n for n in model['nodes']}
    links = model['links']
    hosts = {h['host']: h for h in model['hosts']}

    def between(x, y):
        return [lk for lk in links if {nodes[lk['a']]['label'], nodes[lk['b']]['label']} == {x, y}]
    # 5 switches: 24-port x 2, 16-port, 48-port, 8-port (+ uplinks)
    assert sorted(hosts) == ['access-sw01', 'access-sw02', 'core-sw01', 'core-sw02', 'edge-sw01'], sorted(hosts)
    shown = {h: len([p for p in hosts[h]['ports'] if p['show']]) for h in hosts}
    assert shown == {'core-sw01': 28, 'core-sw02': 28, 'access-sw01': 18, 'access-sw02': 52, 'edge-sw01': 8}, shown
    # the model next to the host name: from ENTITY-MIB (a single switch below a stack counts as one), none for edge-sw01
    models = {h: (hosts[h]['device'] or {}).get('model', '') for h in hosts}
    assert models == MODELS, models
    assert {h: hosts[h]['device']['members'] for h in hosts if hosts[h]['device']} == dict.fromkeys(MODELS, 1)
    assert hosts['edge-sw01']['device']['descr'] == 'L2 Managed Switch, firmware 2.04', hosts['edge-sw01']['device']
    # the serial number from its own item (template 7.0-13), of the chassis with the model; none without ENTITY-MIB
    serials = {h: (hosts[h]['device'] or {}).get('serial', '') for h in hosts}
    assert serials == {'core-sw01': 'FOC2401X1AB', 'core-sw02': 'FOC2401X2CD', 'access-sw01': 'A04882H183900123',
                       'access-sw02': 'FCW2231D0XY', 'edge-sw01': ''}, serials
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
    # AlliedWare Plus (template 7.0-15): a trunk without a native VLAN (PVID 0) has no PVID, its tagged VLANs stay;
    # the LLDP local ports are port numbers (not ifIndexes), the capabilities of the neighbors one octet
    assert (a1['port1.0.13']['pvid'], a1['port1.0.13']['tagged_vlans']) == (None, '10,20'), a1['port1.0.13']
    caps = {n['sysname']: n['caps'] for p in a1.values() for n in p['nbrs']}
    assert (caps['ap-1f-01'], caps['SEP00AABB0102'], caps['prn-1f-01'], caps['core-sw01.example.local']) == (
        ['wlan'], ['bridge', 'phone'], ['station'], ['bridge']), caps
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
    # L3Topology::graph())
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
    # Vlans::spans() / hostVlans()
    assert pm.vlan_spans('3,1,2,2,0-3,4093-5000,5-1,x') == [[1, 3], [4093, 4094]]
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
    assert all(lk['speed'] and lk['a_ifindex'] for lk in inferred), 'inferred lines carry the metrics of the port'
    print('graph: %d nodes, %d links (%d from the MAC address tables)' % (len(nodes), len(links), len(inferred)))


def check_port_table_parts():
    """The port table read back from its parts (linklens.ports.part[N]) and from linklens.ports (older templates)."""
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


def check_cli(api, model, checks):
    """The CLI commands against the mock: Zabbix maps and the port CSV (checks of the edition), CSV cells, languages."""
    class A:
        pass
    a = A()
    a.group, a.host, a.type, a.label, a.name, a.face_prefix, a.private = ['Network/Core', 'Network/Access'], None, \
        'both', 'traffic', None, 'LinkLens: ', False
    checks.maps(api, model, a)
    pm.I18n.load()
    pm.I18n.set_lang('ja')
    a.output = os.path.join(DEMO, 'before.csv')
    a.all_interfaces = False
    checks.port_csv(api, a)
    # CSV cells (also the -o CSV of find / discover): formulas, lone ranges, dates and times guarded with '
    for s in ('10-13', '1/1', '1/1/1', '12/31', '1:1', '1:01:30', '2024-01-31', '=1+1'):
        assert pm.csv_guard(s) == "'" + s, s
    for s in ('10, 20', '99', 'Gi1/0/1', '1/1:2', '1/2/3/4', '10.0.0.1', '1.5', '12345/1', '-5'):
        assert pm.csv_guard(s) == s, s
    for locale, lang in (('ja_JP.UTF-8', 'ja'), ('zh_TW', 'zh_TW'), ('zh_HK', 'zh_TW'), ('pt_BR', 'pt_BR'),
                         ('nb_NO', 'nb'), ('de_DE', 'de'), ('ko_KR', 'ko')):
        assert pm.I18n.normalize(locale) == lang, (locale, pm.I18n.normalize(locale))
    pm.I18n.set_lang('ja')


def check_mismatch_poe(model, H, mport):
    """Template 7.0-19: the MTU of the ports (the device's most common one where a port has none of its own) and of
    the ends of the links (for reference), the links whose ends differ (speed, duplex) and the PoE power of the
    devices (pethMainPseTable)."""
    assert [mport('core-sw01', n).get('mtu') for n in ('Gi1/0/1', 'Te1/1/2')] == [1500, 9216]
    assert mport('core-sw02', 'Te1/1/2')['mtu'] == 9198 and mport('access-sw02', 'Te1/1/1')['mtu'] == 1500
    names = {n['id']: n['label'] for n in model['nodes']}

    def ends(key):
        return {tuple(sorted([(names[lk['a']], lk['a_port'], 0), (names[lk['b']], lk['b_port'], 1)])): lk[key]
                for lk in model['links'] if lk.get(key)}
    mis = {tuple(e[:2] for e in k): v for k, v in ends('mismatch').items()}
    assert mis == {(('access-sw02', 'Gi1/0/48'), ('edge-sw01', 'Gi0/8')): {'duplex': ['half', 'full']}}, mis
    mtus = {tuple(e[:2] for e in k): v if k[0][2] == 0 else v[::-1] for k, v in ends('mtu').items()}
    assert mtus[(('access-sw02', 'Te1/1/1'), ('core-sw01', 'Te1/1/4'))] == [1500, 9216], mtus
    assert mtus[(('core-sw01', 'Te1/1/2'), ('core-sw02', 'Te1/1/2'))] == [9216, 9198], mtus
    assert mtus[(('access-sw01', 'port1.0.17'), ('core-sw01', 'Gi1/0/1'))] == [1500, 1500], mtus
    assert H['access-sw02']['poe'] == {'sources': [{'group': 1, 'power': 740, 'used': 703, 'status': 'on',
                                                    'pct': 95}], 'power': 740, 'used': 703, 'pct': 95}
    assert H['access-sw01']['poe']['pct'] == 14.1 and H['core-sw01']['poe'] is None
    assert pm.mismatch({'oper': 1, 'speed': 1e9, 'mtu': 1500}, {'oper': 1, 'speed': 1e8, 'mtu': 1518}) == {
        'speed': [1e9, 1e8]}
    assert pm.mismatch({'oper': 1, 'speed': 1e9}, {'oper': 2, 'speed': 1e8}) == {}


def check_port_details(api, model, checks):
    """Port details and Cisco VLAN MIBs (template 7.0-11): LAG, duplex, spanning tree, PoE, optical levels, the VLANs
    of Cisco IOS (their CSV columns: checks of the edition)."""
    H = {h['name']: h for h in model['hosts']}

    def mport(host, name):
        return next(p for p in H[host]['ports'] if p['name'] == name)

    def extras(host, name):
        return {k: mport(host, name)[k] for k in ('lag', 'duplex', 'stp', 'poe', 'rx_dbm', 'tx_dbm', 'xcvr')
                if mport(host, name).get(k) is not None}
    # link aggregation by IEEE8023-LAG-MIB (core-sw01) and by ifStackTable (core-sw02); the state of the spanning
    # tree of the aggregation goes to its members; optical levels by the entities (Cisco, dBm) and by the name (mW)
    assert extras('core-sw01', 'Te1/1/2') == {'lag': 'Po1', 'duplex': 'full', 'stp': 'forwarding', 'rx_dbm': -3.4,
                                              'tx_dbm': -2.2, 'xcvr': 'SFP-10GBase-SR'}, extras('core-sw01', 'Te1/1/2')
    assert extras('core-sw02', 'Te1/1/3') == {'lag': 'Po1', 'duplex': 'full', 'stp': 'forwarding', 'rx_dbm': -3.5,
                                              'tx_dbm': -2.2}, extras('core-sw02', 'Te1/1/3')
    # the transceiver (template 7.0-12): from ENTITY-MIB (core-sw01), else the fiber connector of MAU-MIB (core-sw02)
    assert extras('core-sw02', 'Te1/1/1')['xcvr'] == 'LC' and 'xcvr' not in extras('core-sw01', 'Gi1/0/1')
    # AlliedWare Plus (template 7.0-15): modules in SFP slots, a copper one by its model, an SX one by its description
    assert [extras('access-sw01', n).get('xcvr') for n in ('port1.0.16', 'port1.0.17', 'port1.0.18')] == [
        None, 'AT-SPTX', '1000BASE-SX']
    assert 'lag' not in extras('core-sw01', 'Te1/1/1') and extras('core-sw01', 'Te1/1/1')['rx_dbm'] == -2.1
    # half duplex, blocked port, weak light; a port without a link has neither duplex nor a spanning tree state
    assert extras('access-sw02', 'Gi1/0/30')['duplex'] == 'half'
    assert extras('access-sw01', 'port1.0.18')['stp'] == 'blocking'
    assert extras('access-sw02', 'Te1/1/1') == {'duplex': 'full', 'stp': 'forwarding', 'rx_dbm': -18.5,
                                                'tx_dbm': -2.0, 'xcvr': 'SFP-10GBase-SR'}
    assert extras('access-sw01', 'port1.0.4') == {'poe': {'status': 'searching', 'class': None, 'watts': None}}
    # PoE: POWER-ETHERNET-MIB (the port by its name: ifIndex 5001..), Cisco with the power drawn; a port shut down
    assert extras('access-sw01', 'port1.0.1')['poe'] == {'status': 'delivering', 'class': 4, 'watts': None}
    assert extras('access-sw02', 'Gi1/0/1')['poe'] == {'status': 'delivering', 'class': 4, 'watts': 12.4}
    assert extras('access-sw02', 'Gi1/0/3')['poe'] == {'status': 'delivering', 'class': 2, 'watts': 3.9}
    assert extras('access-sw02', 'Gi1/0/41') == {'poe': {'status': 'disabled', 'class': None, 'watts': None}}
    assert 'poe' not in extras('access-sw02', 'Te1/1/1') and 'poe' not in extras('core-sw01', 'Gi1/0/1')
    assert json.loads(api.item('access-sw02', 'linklens.portx'))['half'] == 2
    check_mismatch_poe(model, H, mport)
    # Cisco IOS (no Q-BRIDGE-MIB): the VLANs of the ports and their names from the Cisco MIBs; the MAC address
    # table from the item read per VLAN (linklens.fdb alone has the addresses of VLAN 1 only)
    raw = pm.LinkLensRepository(api)._port_tables([H['access-sw02']['hostid']])[H['access-sw02']['hostid']]
    assert all(p.get('pvid') is None and p.get('tagged_vlans') is None for p in raw['ports']), raw['ports'][0]
    assert (mport('access-sw02', 'Gi1/0/1')['pvid'], mport('access-sw02', 'Gi1/0/1')['tagged_vlans']) == (99, '10,20')
    assert (mport('access-sw02', 'Gi1/0/31')['pvid'], mport('access-sw02', 'Gi1/0/31')['tagged_vlans']) == (30, '')
    assert mport('access-sw02', 'Te1/1/1')['tagged_vlans'] == '10,20,30,40,99'
    assert H['access-sw02']['local']['vlans'] == H['access-sw01']['local']['vlans'] \
        and H['access-sw02']['vlans'] == H['access-sw01']['vlans'], H['access-sw02']['local']['vlans']
    assert json.loads(api.item('access-sw02', 'linklens.fdb'))['macs'] < 30 \
        and mport('access-sw02', 'Gi1/0/3')['fdb'] == {'n': 1, 'macs': ['00aabb000203']}
    # the devices without these MIBs have the items, empty: nothing is added to their ports
    assert json.loads(api.item('edge-sw01', 'linklens.cisco.vlan')) == \
        {'v': 1, 'ports': {}, 'vlans': {}, 'n': 0, 'trunc': 0}
    assert json.loads(api.item('edge-sw01', 'linklens.dom'))['ports'] == {}
    # links: the aggregation of the two lines between the cores, the blocked uplink
    marks = {ln['id']: (ln.get('lag'), ln.get('stp')) for ln in model['links'] if ln.get('lag') or ln.get('stp')}
    assert marks == {'h:10102/i1|h:10103/i5018': (None, 'blocking'), 'h:10101/i26|h:10102/i26': ('Po1', None),
                     'h:10101/i27|h:10102/i27': ('Po1', None)}, marks
    checks.port_details(api, model)


def check_l3(api, model):
    """OSPF / BGP neighbors as lines of the L3 view, the routing neighbor item."""
    H = {h['name']: h for h in model['hosts']}
    l3 = model['l3']
    rt = {ln['id']: (ln['proto'], ln['state'], ln['up'], ln['a_ip'], ln['b_ip']) for ln in l3['links']
          if ln['id'].startswith('rt|')}
    isp = next(n['id'] for n in model['nodes'] if n['label'] == 'isp-gw01')
    assert rt == {'rt|ospf|h:10101|h:10102': ('ospf', 'full', True, '10.0.255.1', '10.0.255.2'),
                  'rt|ospf|h:10101|h:10106': ('ospf', 'full', True, '', '10.0.0.254'),
                  'rt|ospf|h:10102|h:10106': ('ospf', 'init', False, '', '10.0.0.254'),
                  'rt|bgp|h:10101|' + isp: ('bgp', 'established', True, '', '203.0.113.2')}, rt
    n1 = next(n for n in l3['nodes'] if n['id'] == 'h:10101')
    assert (n1['rid'], n1['as']) == ('10.255.0.1', 65010) and not n1.get('peers'), n1
    # a neighbor that is not on the map: listed with the device
    solo = pm.l3_graph({'1': dict(H['core-sw01'], hostid='1')}, {'h:1': {'id': 'h:1', 'kind': 'host', 'label': 'a'}},
                       [], {'1': [[1900, '10.0.255.1', 30]]},
                       {'1': {'rid': None, 'as': 65010, 'ospf': [['10.0.255.2', '10.255.0.2', 8]],
                              'bgp': [['203.0.113.2', 64500, 3, '']] * 30}})
    sn = solo['nodes'][0]
    assert sn['peers'][0] == {'proto': 'ospf', 'ip': '10.0.255.2', 'state': 'full', 'up': True, 'rid': '10.255.0.2'} \
        and len(sn['peers']) == pm.PEERS_MAX and sn['peers_more'] == 31 - pm.PEERS_MAX \
        and sn['peers'][1]['state'] == 'active' and not sn['peers'][1]['up'], sn
    assert json.loads(api.item('core-sw01', 'linklens.l3')) == {
        'v': 1, 'rid': '10.255.0.1', 'as': 65010,
        'ospf': [['10.0.0.254', '10.0.0.254', 8], ['10.0.255.2', '10.255.0.2', 8]],
        'bgp': [['203.0.113.2', 64500, 6, '203.0.113.2']], 'trunc': 0}, api.item('core-sw01', 'linklens.l3')


def check_find(api, model):
    """Find: where a device is connected (MAC / IP address, host name), the CSV of the search."""
    by_id = {h['hostid']: h for h in model['hosts']}
    assert [pm.classify_query(q) for q in ('00:AA:bb-00.01.02', '00aa.bb00', '10.0.10.21', '10.0.', 'file-srv', '')] \
        == [('mac', '00aabb000102'), ('mac', '00aabb00'), ('ip', '10.0.10.21'), ('ipprefix', '10.0.'),
            ('name', 'file-srv'), ('name', '')], [pm.classify_query(q) for q in ('00aa.bb00', '10.0.')]
    res = pm.find_endpoints(api, by_id, '00:AA:BB:00:01:02')    # the IP phone on access-sw01: its own port
    assert len(res['results']) == 1 and res['kind'] == 'mac' and res['tables'] == 5, res
    f = res['results'][0]
    assert (f['mac'], f['switch'], f['port'], f['pvid'], f['count'], f['uplink']) == \
        ('00:aa:bb:00:01:02', 'access-sw01', 'port1.0.2', 10, 1, False), f
    # the other switches see it on their uplinks (ports with up to 64 addresses list them): the fewest addresses first
    assert [(o['switch'], o['port'], o['count'], o['uplink']) for o in f['others']] == [
        ('core-sw01', 'Gi1/0/1', 10, True), ('core-sw02', 'Gi1/0/1', 10, True), ('access-sw02', 'Te1/1/1', 17, True),
        ('edge-sw01', 'Gi0/8', 52, True)] and f['others_more'] == 0, f
    res_phone = res
    assert [(n['switch'], n['port'], n['name'], n['host']) for n in res['neighbors']] == \
        [('access-sw01', 'port1.0.2', 'SEP00AABB0102', None)] and res['nbrs'] > 40, res['neighbors']
    # LLDP / CDP neighbors not in Zabbix: by system name (a part of it, case ignored), management address, chassis ID;
    # found also where no MAC address table or ARP table has them
    res = pm.find_endpoints(api, by_id, 'AP-1F')
    assert res['results'] == [] and [(n['switch'], n['port'], n['name'], n['ip'], n['proto'], n['host'])
                                     for n in res['neighbors']] == \
        [('access-sw01', 'port1.0.1', 'ap-1f-01', '10.0.99.11', 'lldp', None)], res
    assert [n['name'] for n in pm.find_endpoints(api, by_id, '10.0.99.11')['neighbors']] == ['ap-1f-01']
    assert [n['name'] for n in pm.find_endpoints(api, by_id, '00:11:22:33:01')['neighbors']] == ['ap-1f-01']
    assert [n['name'] for n in pm.find_endpoints(api, by_id, '10.0.99.')['neighbors']] == \
        ['ap-1f-01', 'ap-2f-01', 'ap-2f-02', 'ap-mtg-01']
    # a Zabbix host seen as a neighbor of the other switches (by its system name and its Zabbix host name)
    res = pm.find_endpoints(api, by_id, 'core-sw02')
    assert {(n['switch'], n['host']['name']) for n in res['neighbors']} == \
        {('core-sw01', 'core-sw02'), ('access-sw01', 'core-sw02')}, res['neighbors']
    res = pm.find_endpoints(api, by_id, 'file-srv')             # a Zabbix host: by its address in the ARP tables
    f = res['results'][0]
    assert (res['kind'], f['ip'], f['host'], f['switch'], f['port']) == \
        ('name', '10.0.2.50', {'hostid': f['host']['hostid'], 'name': 'file-srv01'}, 'core-sw01', 'Gi1/0/20'), res
    res = pm.find_endpoints(api, by_id, '10.0.2.50')
    assert [x['mac'] for x in res['results']] == ['00:25:90:00:00:50'] and res['kind'] == 'ip', res
    # the vendor of the address (IEEE OUI of oui.txt), of the chassis ID of a neighbor
    assert res['results'][0]['vendor'] == 'Super Micro Computer', res['results'][0]
    assert [n['vendor'] for n in pm.find_endpoints(api, by_id, 'esxi01')['neighbors']] == ['VMware'] * 2
    res = pm.find_endpoints(api, by_id, '00aabb0002')           # a part of the address: the phones of access-sw02,
    assert len(res['results']) >= 5 and {x['switch'] for x in res['results']} == {'access-sw02'}, res  # read per VLAN
    # an address behind another switch: the port with the fewest addresses first, the uplinks as "other ports"
    res = pm.find_endpoints(api, by_id, '00aabb000501')
    f = res['results'][0]
    assert (f['switch'], f['port'], f['uplink']) == ('edge-sw01', 'Gi0/1', False) \
        and [(o['switch'], o['port'], o['count'], o['uplink']) for o in f['others']] == \
        [('access-sw02', 'Gi1/0/48', 5, True), ('core-sw01', 'Te1/1/4', 40, True),
         ('access-sw01', 'port1.0.17', 43, True), ('core-sw02', 'Te1/1/2', 46, True)], f
    res = pm.find_endpoints(api, by_id, '10.0.')
    assert res['kind'] == 'ip' and len(res['results']) > 10 and not res['truncated'] \
        and [x['ip'] for x in res['results']] == sorted((x['ip'] for x in res['results']), key=pm.ip_num), res
    assert pm.find_endpoints(api, by_id, 'ff:ff:ff:00:00:01')['results'] == []
    assert pm.find_endpoints(api, by_id, 'ff:ff:ff:00:00:01')['neighbors'] == []
    assert pm.find_endpoints(api, by_id, '')['results'] == [] and pm.find_endpoints(api, by_id, '')['nbrs'] == 0
    fa = pm.build_parser().parse_args(['find', '00aabb000102', '-o', os.path.join(DEMO, 'find.csv')])
    assert pm.cmd_find(fa, api) == 0
    with open(fa.output, encoding='utf-8-sig') as fcsv:
        lines = fcsv.read().splitlines()
    assert lines[0] == 'MAC,Vendor,IP address,Zabbix host,Switch,Port,Description (ifAlias),PVID,' \
        'Addresses on the port,Other ports,Neighbor' \
        and lines[1].startswith('00:aa:bb:00:01:02,,,,access-sw01,port1.0.2,'), lines[:2]
    # the phone is also the LLDP neighbor of its port: a row of its own, with its name and port in "Neighbor"
    assert len(lines) == 3 and lines[2].startswith('00:aa:bb:00:01:02,,,,access-sw01,port1.0.2,') \
        and lines[2].endswith(',SEP00AABB0102 (' + res_phone['neighbors'][0]['port_id'] + ')'), lines
    fa = pm.build_parser().parse_args(['find', 'ff:ff:ff:00:00:01'])
    assert pm.cmd_find(fa, api) == 3
    os.remove(os.path.join(DEMO, 'find.csv'))


def check_nested_template_macros(api, hostid):
    """User macros on templates linked to templates, as Zabbix resolves them (user_macro_values(): the delay macros of
    the items): level by level from the templates of the host, in a level the lowest template ID, then the global
    value."""
    m = '{$LINKLENS.TEST.MACRO}'

    def value():
        return pm.user_macro_values(api, {hostid: m}).get(hostid)
    try:
        GLOBAL_MACROS[m] = 'global'
        assert value() == 'global'
        # a template linked to the template of the host, before the global value
        OTHER_TEMPLATES['20001'] = {'macros': {m: 'nested'}}
        TEMPLATE_LINKED.append('20001')
        assert value() == 'nested'
        # a template linked to the host itself comes first, even with an empty value
        OTHER_TEMPLATES['9'] = {'macros': {m: ''}}
        HOST_TEMPLATES.append('9')
        assert value() == ''
        # in a level, the lowest template ID (9 before 10001: as numbers, not as text)
        TEMPLATE_MACROS[m] = 'template'
        assert value() == ''
        del TEMPLATE_MACROS[m], OTHER_TEMPLATES['9']
        HOST_TEMPLATES.remove('9')
        # templates linked in a loop, without the macro: the global value
        OTHER_TEMPLATES['20001'] = {'linked': ['20002']}
        OTHER_TEMPLATES['20002'] = {'linked': ['10001', '20001']}
        assert value() == 'global'
    finally:
        GLOBAL_MACROS.clear()
        OTHER_TEMPLATES.clear()
        TEMPLATE_LINKED.clear()
        HOST_TEMPLATES[:] = ['10001']
        TEMPLATE_MACROS.pop(m, None)


def check_discovery(api, model):
    """Both editions: the network devices not in Zabbix (neighbors that work as a switch / router), registered."""
    core1 = next(h['hostid'] for h in model['hosts'] if h['name'] == 'core-sw01')
    cand = pm.discover(model)
    # switches and routers first, then the hosts that announce a MAC address as port ID (ESXi) and access points
    assert [(c['ip'], c['name'], c['from'], c['from_port'], c['seen']) for c in cand] == [
        ('203.0.113.2', 'isp-gw01', 'core-sw01', 'Gi1/0/21', 1),
        ('10.0.2.21', 'esxi01', 'core-sw01', 'Gi1/0/11', 2), ('10.0.2.22', 'esxi02', 'core-sw01', 'Gi1/0/12', 2),
        ('10.0.2.23', 'esxi03', 'core-sw01', 'Gi1/0/13', 2)], cand
    assert pm.discover_later({'caps': ['bridge', 'wlan'], 'port_subtype': 5}) \
        and pm.discover_later({'caps': ['bridge', 'router'], 'port_subtype': 3}) \
        and not pm.discover_later({'caps': ['bridge', 'router'], 'port_subtype': 5}) \
        and not pm.discover_later({'caps': ['router'], 'port_subtype': 7}) \
        and not pm.discover_later({'caps': ['bridge'], 'proto': 'cdp'})
    assert pm.is_candidate({'hostid': None, 'mgmt_ip': '10.0.0.9', 'caps': ['bridge', 'wlan']}) \
        and not pm.is_candidate({'hostid': None, 'mgmt_ip': '10.0.0.9', 'caps': ['bridge', 'phone']}) \
        and not pm.is_candidate({'hostid': None, 'mgmt_ip': '10.0.0.9', 'caps': ['router', 'station']})
    assert not pm.is_candidate({'hostid': None, 'mgmt_ip': '10.0.0.9', 'caps': ['telephone', 'wlan']}) \
        and not pm.is_candidate({'hostid': '5', 'mgmt_ip': '10.0.0.9', 'caps': ['bridge']}) \
        and not pm.is_candidate({'hostid': None, 'mgmt_ip': 'fe80::1', 'caps': ['router']}) \
        and not pm.is_candidate({'hostid': None, 'mgmt_ip': None, 'caps': ['router']})
    assert (pm.discovered_host_name('sw 3F/東 (new)', '10.0.0.9'), pm.discovered_host_name('', '10.0.0.9'),
            pm.discovered_host_name('日本語', '10.0.0.9')) == \
        ('sw 3F- -new', 'device-10.0.0.9', 'device-10.0.0.9')
    # a name cut at 128 characters does not end with a blank, a dot or a hyphen either (host.create refuses it)
    assert pm.discovered_host_name('a' * 126 + ' . b', '10.0.0.9') == 'a' * 126
    check_nested_template_macros(api, core1)
    api.host_macros[core1] = [
        {'macro': '{$SNMP_COMMUNITY}', 'value': 'n3t', 'type': '0', 'description': ''},
        {'macro': '{$LINKLENS.MAC.TABLE}', 'value': '1', 'type': '0', 'description': 'x'},
        {'macro': '{$SNMP_AUTH}', 'type': '1', 'description': ''},          # secret: no value from the API
        {'macro': '{$OTHER}', 'value': 'y', 'type': '0', 'description': ''},
        {'macro': '{$LINKLENS.CISCO.FDB.OPTIONS}', 'value': '-l authPriv -u lab -A s3cret', 'type': '0',
         'description': ''},
        {'macro': '{$LINKLENS.CISCO.FDB.OPTIONS:"x"}', 'value': '-A s3cret', 'type': '0', 'description': ''}]
    created, errors = pm.register(api, cand[:1], dry_run=True)
    assert [c['name'] for c in created] == ['isp-gw01'] and not errors and not api.created, created
    da = pm.build_parser().parse_args(['discover', '--register', '--match', '^(isp|esxi0[12])',
                                       '-o', os.path.join(DEMO, 'discover.csv')])
    assert pm.cmd_discover(da, api) == 0 and [h['host'] for h in api.created] == ['isp-gw01', 'esxi01', 'esxi02']
    with open(da.output, encoding='utf-8-sig') as fcsv:
        lines = fcsv.read().splitlines()
    os.remove(da.output)
    assert lines[0] == 'Management IP,Name,Chassis ID,Capabilities,System description,Host,Port' \
        and lines[1] == '203.0.113.2,isp-gw01,isp-gw01-chassis,router,demo device isp-gw01,core-sw01,Gi1/0/21', \
        lines
    # disabled, the groups / template / proxy of the switch, its SNMP version and port without the community (the
    # macro {$SNMP_COMMUNITY} of the switch is not copied either), no macro that can hold credentials
    nh = api.created[0]
    assert nh['host'] == 'isp-gw01' and nh['status'] == 1 and nh['groups'] == [{'groupid': '1'}] \
        and nh['templates'] == [{'templateid': '10001'}] \
        and nh['tags'] == [{'tag': 'linklens', 'value': 'discovered'}] \
        and nh['interfaces'] == [{'type': 2, 'main': 1, 'useip': 1, 'ip': '203.0.113.2', 'dns': '', 'port': '161',
                                  'details': {'version': '2', 'bulk': '1', 'community': '{$SNMP_COMMUNITY}'}}] \
        and nh['macros'] == [{'macro': '{$LINKLENS.MAC.TABLE}', 'value': '1', 'description': 'x'}] \
        and 'proxyid' not in nh and nh['description'] == 'LinkLens: lldp neighbor of core-sw01 (Gi1/0/21).', nh
    # SNMPv3: no security name, noAuthNoPriv; a switch without an SNMP interface: SNMPv2c, port 161
    assert pm.discovered_interface({'interfaces': [
        {'type': '2', 'main': '1', 'port': '1161', 'details': {
            'version': '3', 'bulk': '1', 'securityname': 'lab', 'securitylevel': '2', 'authpassphrase': 'x',
            'privpassphrase': 'y', 'contextname': 'c'}}]}) == \
        ('1161', {'version': '3', 'bulk': '1', 'securitylevel': 0})
    assert pm.discovered_interface({}) == ('161', {'version': 2, 'bulk': 1, 'community': '{$SNMP_COMMUNITY}'})
    # once they are hosts they are no candidates (the neighbors resolve by address, disabled hosts too); a name that
    # is taken
    assert [c['name'] for c in pm.discover(pm.LinkLensRepository(api).load())] == ['esxi03']
    created, errors = pm.register(api, [dict(cand[1], ip='10.0.2.21', name='isp-gw01')])
    assert not created and len(errors) == 1 and errors[0].startswith('10.0.2.21: '), errors


class FreeChecks:
    """The checks of the free edition: the names of the Pro commands are there and report the Pro feature (exit code
    2), whatever their arguments. Those of the Pro edition: ProChecks of tests/mock_env_pro.py (not in the free source
    tree), with the same methods."""
    note = ' (free edition)'
    api = MockAPI  # the mock of the Zabbix API the checks run on

    def demo_data(self, model):
        """Data of the demo page besides the model: (keys of the page data, keys of its "demo" tables)."""
        return {}, {}

    def maps(self, api, model, a):
        assert pm.pro_notice(a, api) == 2

    def port_csv(self, api, a):
        assert pm.pro_notice(a, api) == 2

    def port_details(self, api, model):
        pass

    def features(self, api, model):
        for argv in (['csv', '-g', 'Network/Core', '-o', 'ports.csv'], ['snapshot', '-d', '.', '--keep', '90'],
                     ['maps', '--type', 'both', '--label', 'traffic'], ['work', 'begin', '--id', 'W1'], ['netbox'],
                     ['history', '--help']):
            a, unknown = pm.build_parser().parse_known_args(argv)
            assert a.func is pm.pro_notice and unknown == argv[1:] and a.func(a, api) == 2, argv
        fa = pm.build_parser().parse_args(['find', '00aabb000102', '--history'])
        assert pm.cmd_find(fa, api) == 2

    def scale(self, bapi, bmodel, nparts):
        bh = bmodel['hosts'][0]
        print('%s: %d ports in %d parts' % (BIG_NAME, len(bh['ports']), nparts))


def edition_checks():
    """The checks of the edition: those of the Pro edition when the Pro CLI (cli/linklens_pro.py) is there."""
    if pm.load_pro():
        import mock_env_pro
        return mock_env_pro.ProChecks()
    return FreeChecks()


def check_scale(checks):
    """The scale test switch dc-n9516 (2,304 ports): port table stored in parts and read back; data of the large demo
    page; its front panel map within the Zabbix limits (checks of the edition)."""
    bapi = checks.api(extra=[big_device()])
    bmodel = pm.LinkLensRepository(bapi).load(groupids=['4'])
    bh = bmodel['hosts'][0]
    nparts = sum(1 for i in bapi.items if i['hostid'] == bh['hostid'] and i['key_'].startswith('linklens.ports.part['))
    nshown = sum(1 for p in bh['ports'] if p['show'])
    assert (bh['host'], nshown) == (BIG_NAME, 2304) and nparts > 10, (bh['host'], nshown, nparts)
    assert sum(len(p['nbrs']) for p in bh['ports']) == 500 and len(bmodel['nodes']) == 501
    assert not [p for p in bh['ports'] if p['nbrs'] and p['oper'] != 1], 'LLDP neighbors on ports with a cable only'
    assert (bh['device']['model'], bh['device']['version']) == ('N9K-C9516', '9.3(10)'), bh['device']
    t1 = bh['ports'][0]
    assert (t1['name'], t1['tagged_vlans'], t1['alias']) == \
        ('Ethernet1/1/1', '1-9,11-200', 'rack01 server01 uplink'), t1
    with open(os.path.join(DEMO, 'big_data.json'), 'w') as f:
        json.dump(bmodel, f, ensure_ascii=False)
    checks.scale(bapi, bmodel, nparts)


def check_subgroups(api):
    """-g takes the subgroups along, as the host group filter of the page."""
    groups = api.groups
    api.groups = dict(groups, **{'8': 'Network', '9': 'Networks'})
    try:
        gids, _ = pm.resolve_scope(api, ['Network'], None)
    finally:
        api.groups = groups
    assert gids == ['8', '1', '2', '3', '4'], gids


def check_hosts_by_name(api):
    """The neighbors are found by name; an empty name (the short name of a sysName of blanks or dots only, such as
    ".") is not searched: Zabbix ignores an empty search, so it would find every host."""
    repo = pm.LinkLensRepository(api)
    before = len(api.calls)
    assert repo._hosts_by_name([pm.short_name('.'), pm.short_name(' ')]) == ({}, {})
    assert len(api.calls) == before, 'no host.get for empty names'
    by_name, hosts = repo._hosts_by_name(['', 'core-sw01'])
    assert list(by_name) == ['core-sw01', '.core-sw01'] and len(hosts) == 1, (by_name, hosts)


def check_device_serial():
    """The serial number of linklens.device.serial (template 7.0-13) over the one of linklens.device; the device of a
    template before 7.0-13 keeps its own; no device from the serial number alone. As PortDetails::tables()."""
    class API:
        def __init__(self, items):
            self.items = items

        def call(self, method, params):
            return [dict(i, lastclock='1') for i in self.items if i['key_'] in params['filter']['key_']]

    def item(hostid, key, **js):
        return {'hostid': hostid, 'key_': key, 'lastvalue': json.dumps(dict(v=1, **js))}
    got = pm.port_details(API([
        item('1', 'linklens.device', model='M1', descr='d', serial=''),
        item('1', 'linklens.device.serial', model='M1', serial=' S1 '),
        item('2', 'linklens.device', model='M2', descr='d', serial='OLD'),        # template 7.0-12
        item('3', 'linklens.device', model='M3', descr='d', serial=''),            # the serial walk failed: no value
        item('4', 'linklens.device.serial', model='M4', serial='S4')]), ['1', '2', '3', '4'])
    assert {h: (v.get('device') or {}).get('serial') for h, v in got.items()} == \
        {'1': 'S1', '2': 'OLD', '3': ''}, got


def check_hub_ports():
    """The ports of the switching hubs of a Yamaha RTX3510 (linklens.hub, template 7.0-13: LAN1 and LAN2 of 4 ports,
    LAN3 one port) as port details, next to those of linklens.portx. As PortDetails::tables()."""
    class API:
        def call(self, method, params):
            return [dict(i, lastclock='1') for i in items if i['key_'] in params['filter']['key_']]

    rtx = types.SimpleNamespace(name='rtx01', hub={1: [1, 2, 2, 2], 2: [2, 2, 2, 1], 3: [1]})
    items = [{'hostid': '1', 'key_': 'linklens.hub', 'lastvalue': run_template_js('portx.js', hub_walk_text(rtx))},
             {'hostid': '1', 'key_': 'linklens.portx', 'lastvalue': json.dumps({'v': 1, 'ports': {'1': {'dx': 3}}})}]
    got = pm.port_details(API(), ['1'])['1']['ports']
    assert got == {1: {'duplex': 'full', 'hub': ['up', 'down', 'down', 'down']},
                   2: {'hub': ['down', 'down', 'down', 'up']}}, got
    # a device without the table: no ports
    none = types.SimpleNamespace(name='sw01')
    assert json.loads(run_template_js('portx.js', hub_walk_text(none)))['ports'] == {}


def check_clean_input():
    """What an item value or a file cannot do to the CLI: an ARP address that is no address finds no host (a host
    with a DNS name only has the address ''), the keys the loader sets on a port are not taken from the item value,
    no control character stays in a text of a port or a neighbor and no NUL in a CSV cell, the protocol of a neighbor
    is "lldp" or "cdp", a broken catalog is skipped with a warning."""
    class API:
        def call(self, method, params):
            return [{'hostid': '1', 'key_': 'linklens.arp[1]', 'lastvalue': json.dumps({'m': {
                '0000000000a1': '', '0000000000a2': '010.0.0.2', '0000000000a3': 5, '0000000000a4': '10.0.0.4',
                '0000000000a5': '10.0.0.4 ', '0000000000a6': '10.0.0.256'}})}]
    assert pm.LinkLensRepository(API())._arp_table(['1']) == {'0000000000a4': '10.0.0.4'}
    # a group of two devices on a port: neither is a host of Zabbix (one has no ARP address)
    sw = {'hostid': '1', 'name': 'sw'}
    port = {'ifindex': 3, 'name': 'Gi3'}
    places = [(sw, port, ['0000000000b1', '0000000000b2'], 2)]
    owners = pm.mac_owners(places, {'0000000000b2': '10.0.0.9'}, {'': '7', '10.0.0.8': '7'}, {'7': {
        'hostid': '7', 'host': 'dns-only', 'name': 'dns-only'}})
    nodes, links = {}, {}
    pm.add_mac_devices(places, nodes, links, owners)
    assert sorted(nodes) == ['g:1:3'] and [m['host'] for m in nodes['g:1:3']['members']] == ['', ''], nodes
    table = pm.clean_table({'ports': [{
        'ifindex': '1e3', 'name': 'Gi\t1/0/1\r\n', 'alias': 'a\x00b', 'note': 'x\x1fy', 'num': ' 12 ', 'big': '1e400',
        'triggerid': '99', 'itemids': {'in.bps': '1'}, 'problem': True, 'fdb': {'n': 1}, 'in_bps': 5, 'poe': [1, 0, 1],
        'lag': 'Po1', 'hub': [1, 2],
        'nbrs': [{'sysname': 's\x00w' + 'x' * 300, 'proto': 'CDP', 'caps': ['bridge\x01'], 'n': '1e3', 'b': True,
                  'w': 'word', 'hostid': '5'},
                 {'proto': 'cdp', 'sys_desc': None}, {}]}]})
    p = table['ports'][0]
    assert {k: p[k] for k in ('ifindex', 'name', 'alias', 'note', 'num', 'big')} == {
        'ifindex': 1000, 'name': 'Gi1/0/1', 'alias': 'ab', 'note': 'xy', 'num': 12, 'big': None}, p
    assert not set(p) & set(pm.PORT_LOADED), p
    n = p['nbrs'][0]
    assert n == {'sysname': 'sw' + 'x' * 253, 'proto': 'lldp', 'caps': ['bridge'], 'n': 1000}, n
    assert [x.get('proto') for x in p['nbrs']] == ['lldp', 'cdp', None], p['nbrs']
    assert pm._php_int('1e3') == 1000 and pm._php_int(' 12abc') == 12 and pm._php_int('-1e400') == 0
    assert pm.csv_guard('a\x00b') == 'ab' and pm.csv_guard('\x00=1') == "'=1"
    with tempfile.TemporaryDirectory() as tmp:
        for name, raw in (('aa.json', b'{"lang": "aa", "messages": {'), ('ab.json', b'\xff\xfe{}'),
                          ('ac.json', b'[1]'), ('ad.json', b'{"messages": []}'),
                          ('ae.json', b'{"lang": "ae", "messages": {"Port": "P"}}')):
            with open(os.path.join(tmp, name), 'wb') as f:
                f.write(raw)
        saved, err = pm.I18n.catalogs, io.StringIO()
        pm.I18n.catalogs = {}
        try:
            with contextlib.redirect_stderr(err):
                pm.I18n._load_dir(tmp)
            assert list(pm.I18n.catalogs) == ['ae'], pm.I18n.catalogs
        finally:
            pm.I18n.catalogs = saved
        assert err.getvalue().count('skipped') == 4, err.getvalue()


def check_insecure():
    """--insecure is said with every request: requests does not look at Session.verify when REQUESTS_CA_BUNDLE or
    CURL_CA_BUNDLE is set."""
    try:
        import requests
    except ImportError:
        return
    sent = []

    class Answer:
        status_code, headers = 200, {}

        def raise_for_status(self):
            pass

        def json(self):
            return {'jsonrpc': '2.0', 'result': [], 'id': 1}

    class Session:
        def __init__(self):
            self.verify = True

        def post(self, url, **kw):
            sent.append(kw.get('verify'))
            return Answer()
    real = requests.Session
    requests.Session = Session
    try:
        for verify in (True, False):
            pm.ZabbixAPI('https://zabbix.example.com', 't', verify=verify).call('host.get', {})
    finally:
        requests.Session = real
    assert sent == [True, False], sent


def check_free_load():
    """find and discover load only what they read: no metric items, history, triggers, MAC address tables for the
    map, ARP tables or addresses for the map; the same answers as from a whole model."""
    api = MockAPI()
    whole = {h['hostid']: h for h in pm.LinkLensRepository(api).load()['hosts']}
    api.calls = []
    model = pm.LinkLensRepository(api).load(metrics=False, neighbors=False, graph=False)
    assert not {'history.get', 'trigger.get', 'usermacro.get', 'hostinterface.get'} & set(api.calls), api.calls
    assert set(model) == {'generated', 'hosts', 'truncated', 'limit'}, set(model)
    hosts = {h['hostid']: h for h in model['hosts']}
    for q in ('00:AA:BB:00:01:02', '10.0.2.21', 'esxi', 'core'):
        assert pm.find_endpoints(api, hosts, q) == pm.find_endpoints(api, whole, q), q
    model = pm.LinkLensRepository(api).load(metrics=False, graph=False)
    assert pm.discover(model) == pm.discover({'hosts': list(whole.values())})


def check_output_files():
    """The mode of a file the CLI writes (write_text_file): a new one is for its owner and group, less by the umask;
    a file that exists keeps the mode and the group it was given; a link is replaced by a new file, what it points
    at stays. Written in place: only what the system has in /dev for the open files, a device and a pipe."""
    if os.name != 'posix':
        return
    def mode(path):  # noqa: E306
        return os.stat(path).st_mode & 0o777
    def write(path, text):  # noqa: E306
        pm.write_text_file(path, lambda f: f.write(text))
    with tempfile.TemporaryDirectory() as tmp:
        out, kept, target, link = (os.path.join(tmp, n) for n in ('new.csv', 'kept.csv', 'target', 'link.csv'))
        for umask, expected in ((0o022, 0o640), (0o077, 0o600), (0o002, 0o640)):
            old = os.umask(umask)
            try:
                write(out, 'a')
            finally:
                os.umask(old)
            assert mode(out) == expected, (oct(umask), oct(mode(out)))
            os.remove(out)
        for given in (0o644, 0o600):
            with open(kept, 'w') as f:
                f.write('old')
            os.chmod(kept, given)
            write(kept, 'new')
            assert mode(kept) == given, oct(mode(kept))
            with open(kept, encoding='utf-8-sig') as f:
                assert f.read() == 'new'
        # the group an administrator gave the file for its readers (root:www-data 0640 written by a job of root)
        for group in [g for g in os.getgroups() if g != os.stat(kept).st_gid][:1]:
            os.chown(kept, -1, group)
            write(kept, 'newer')
            assert os.stat(kept).st_gid == group, 'group of the file not kept'
            assert mode(kept) == 0o600, oct(mode(kept))
        with open(target, 'w') as f:
            f.write('theirs')
        os.chmod(target, 0o666)
        os.symlink(target, link)
        write(link, 'mine')
        with open(target) as f:
            assert f.read() == 'theirs' and not os.path.islink(link)
        assert mode(link) & 0o007 == 0, oct(mode(link))
        fifo = os.path.join(tmp, 'fifo')
        os.mkfifo(fifo)
        in_place = {p: pm._is_device(p) for p in ('/dev/stdout', '/dev/stderr', '/dev/null', '/dev/fd/1', fifo,
                                                  '/dev//stdout', '/dev/./fd/2', '/proc/self/fd/1',
                                                  '/dev/shm/ports.csv', '/dev/fd/x', '/dev/stdout/x', out, link)}
        assert [p for p, device in in_place.items() if device] == [
            '/dev/stdout', '/dev/stderr', '/dev/null', '/dev/fd/1', fifo, '/dev//stdout', '/dev/./fd/2',
            '/proc/self/fd/1'], in_place
        # an open file of the process is written as it was opened: "-o /dev/stdout >> log" appends to the log
        log = os.path.join(tmp, 'log')
        with open(log, 'w') as f:
            f.write('before\n')
        with open(log, 'a') as f:
            write('/dev/fd/%d' % f.fileno(), 'after\n')
        with open(log, encoding='utf-8') as f:
            assert f.read() == 'before\nafter\n', 'log emptied'  # (no BOM in the middle of a file)
        check_output_odd(tmp, write)


def check_output_odd(tmp, write):
    """Writing a file where the system is not as expected: a link put where a pipe was seen a moment before is not
    followed; a system without os.fchown (Windows) writes a file a second time; a file that cannot be replaced (a
    file mounted alone into a container) is written in place."""
    target, raced, again, mounted = (os.path.join(tmp, n) for n in ('theirs', 'raced.csv', 'again.csv', 'mounted'))
    with open(target, 'w') as f:
        f.write('theirs')
    os.symlink(target, raced)
    lstat, fifo_stat = os.lstat, os.lstat(os.path.join(tmp, 'fifo'))
    os.lstat = lambda path, **kw: fifo_stat if path == raced else lstat(path, **kw)
    try:
        try:
            write(raced, 'mine')
            followed = True
        except OSError:
            followed = False
    finally:
        os.lstat = lstat
    with open(target) as f:
        assert f.read() == 'theirs' and not followed, 'written through a link put in place of a pipe'
    fchown = os.fchown
    del os.fchown
    try:
        write(again, 'one')
        write(again, 'two')
    finally:
        os.fchown = fchown
    with open(again, encoding='utf-8-sig') as f:
        assert f.read() == 'two'
    with open(mounted, 'w') as f:
        f.write('old')
    os.chmod(mounted, 0o644)
    replace = os.replace

    def busy(src, dst):
        raise OSError(errno.EBUSY, 'Device or resource busy', dst)
    os.replace = busy
    try:
        write(mounted, 'new')
    finally:
        os.replace = replace
    with open(mounted, encoding='utf-8-sig') as f:
        assert f.read() == 'new'
    assert sorted(n for n in os.listdir(tmp) if n.startswith('.')) == [], 'temporary file left'


def main(checks=None):
    checks = checks or edition_checks()
    test_metric_last_values()
    check_device_serial()
    check_hub_ports()
    check_output_files()
    check_clean_input()
    check_insecure()
    api = checks.api()
    model = pm.LinkLensRepository(api).load()
    assert 'history.get' in api.calls and api.calls.count('item.get') < 30, 'metric values from the history'
    data, tables = checks.demo_data(model)
    with open(os.path.join(DEMO, 'demo_data.json'), 'w') as f:
        json.dump(dict(model, **data, demo=dict(demo_tables(api, model), **tables)), f, ensure_ascii=False)
    check_network(model)
    check_subgroups(api)
    check_hosts_by_name(api)
    check_port_table_parts()
    check_cli(api, model, checks)
    # the checks below on a new mock (the CLI commands above changed it), in English
    pm.I18n.set_lang('en')
    api = checks.api()
    model = pm.LinkLensRepository(api).load()
    check_port_details(api, model, checks)
    check_l3(api, model)
    check_find(api, model)
    check_discovery(api, model)
    check_free_load()
    checks.features(api, model)
    pm.I18n.set_lang('ja')
    check_scale(checks)
    print('ALL MOCK TESTS PASSED' + checks.note)


if __name__ == '__main__':
    main()
