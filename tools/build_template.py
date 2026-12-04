#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Build template/linklens_lldp_snmp.yaml (Zabbix 7.0 export format).

UUIDs are derived deterministically from names so re-imports update instead of duplicating.
"""
import hashlib
import os
import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TPL = 'LinkLens LLDP by SNMP'


def read_js(name):
    """template/src/<name> without its license header (SPDX and copyright comment lines at the top): the template keeps
    the scripts as they were, and template/LICENSE covers them."""
    with open(os.path.join(ROOT, 'template/src', name), encoding='utf-8') as f:
        lines = f.read().split('\n')
    while lines and lines[0].startswith(('// SPDX-License-Identifier:', '// Copyright (c)')):
        lines.pop(0)
    return '\n'.join(lines)


JS = read_js('ports_normalize.js')
PART_JS = read_js('ports_part.js')
DISCOVERY_JS = read_js('ports_discovery.js')
STATS_JS = read_js('ports_stats.js')
FDB_JS = read_js('fdb.js')
ARP_JS = read_js('arp.js')
IPADDR_JS = read_js('ipaddr.js')
ARP_PARTS = 4  # PARTS of arp.js


def uid(s):
    # md5 of the name, formatted as UUIDv4 (version nibble = 4, RFC 4122 variant) as required by Zabbix import
    h = list(hashlib.md5(('linklens:' + s).encode()).hexdigest())
    h[12] = '4'
    h[16] = '%x' % ((int(h[16], 16) & 0x3) | 0x8)
    return ''.join(h)


class Lit(str):
    pass


yaml.add_representer(Lit, lambda d, v: d.represent_scalar('tag:yaml.org,2002:str', v, style='|'))


def quoted_str(dumper, v):
    """Strings YAML would read as something else (a flow / alias / tag, a number, ...) in single quotes."""
    quote = v[:1] in '{$[*&!|>%@`#,' or v in ('0', '1') or v.replace('.', '').isdigit()
    return dumper.represent_scalar('tag:yaml.org,2002:str', v, style="'" if quote else None)


yaml.add_representer(str, quoted_str)

LLDPV2_MACRO, LLDPV2_OID = '{$LINKLENS.LLDPV2.OID}', '1.3.111.2.802.1.1.13.1'
WALK_OIDS = [
    '1.3.6.1.2.1.1.5',               # sysName
    '1.3.6.1.2.1.2.2.1.2',           # ifDescr
    '1.3.6.1.2.1.2.2.1.3',           # ifType
    '1.3.6.1.2.1.2.2.1.5',           # ifSpeed
    '1.3.6.1.2.1.2.2.1.6',           # ifPhysAddress
    '1.3.6.1.2.1.2.2.1.7',           # ifAdminStatus
    '1.3.6.1.2.1.2.2.1.8',           # ifOperStatus
    '1.3.6.1.2.1.2.2.1.10',          # ifInOctets (32-bit, fallback for SNMPv1)
    '1.3.6.1.2.1.2.2.1.14',          # ifInErrors
    '1.3.6.1.2.1.2.2.1.16',          # ifOutOctets (32-bit, fallback for SNMPv1)
    '1.3.6.1.2.1.2.2.1.20',          # ifOutErrors
    '1.3.6.1.2.1.31.1.1.1.1',        # ifName
    '1.3.6.1.2.1.31.1.1.1.6',        # ifHCInOctets
    '1.3.6.1.2.1.31.1.1.1.10',       # ifHCOutOctets
    '1.3.6.1.2.1.31.1.1.1.15',       # ifHighSpeed
    '1.3.6.1.2.1.31.1.1.1.18',       # ifAlias
    '1.0.8802.1.1.2.1.3',            # lldpLocalSystemData
    # lldpRemoteSystemsData: lldpRemTable, lldpRemManAddrTable (the index carries the management address) and the
    # small unknown / organizationally defined TLV tables, one subtree to stay within the 512 characters
    '1.0.8802.1.1.2.1.4',
    # LLDP-V2-MIB (IEEE 802.1AB-2009): devices without LLDP-MIB (AlaxalA AX, NEC IP8800). lldpV2Objects as one subtree
    # (local and remote data; also configuration and statistics, only on these devices) for the 512 characters.
    # A macro: with SNMPv1 an agent answers noSuchName past its last OID (usually below 1.3.111), and Zabbix fails the
    # whole walk[] item on it. SNMPv1 hosts set the macro to an OID already walked (sysName): walk[] drops duplicates.
    LLDPV2_MACRO,
    # CISCO-CDP-MIB cdpCacheEntry: CDP neighbors (Cisco IOS has CDP on and LLDP off by default)
    '1.3.6.1.4.1.9.9.23.1.2.1.1',
    '1.3.6.1.2.1.17.1.4.1.2',        # dot1dBasePortIfIndex
    '1.3.6.1.2.1.17.7.1.4.5.1.1',    # dot1qPvid
    # dot1qVlanStaticEntry: EgressPorts / UntaggedPorts give the tagged VLANs per port. The whole entry is walked
    # (also name, forbidden ports, row status: small) because snmp_oid is limited to 512 characters.
    '1.3.6.1.2.1.17.7.1.4.3.1',
]

# 512 characters: the stored field, and the expanded OIDs too (a host may set the macro to a longer OID)
assert len('walk[' + ','.join(WALK_OIDS).replace(LLDPV2_MACRO, LLDPV2_OID) + ']') <= 512, \
    'walk[] OID list exceeds the 512 characters of snmp_oid'

TAG_PM = {'tag': 'component', 'value': 'linklens'}


def ptags(extra=None):
    t = [dict(TAG_PM), {'tag': 'port', 'value': '{#IFNAME}'}, {'tag': 'ifindex', 'value': '{#IFINDEX}'}]
    return t + (extra or [])


def walkval(oid, fmt='0'):
    return {'type': 'SNMP_WALK_VALUE', 'parameters': [oid + '.{#IFINDEX}', fmt]}


def T(key):
    return '/' + TPL + '/' + key


items = [
    {
        'uuid': uid('item:walk'),
        'name': 'LinkLens: SNMP walk (IF-MIB/LLDP-MIB/LLDP-V2-MIB/CISCO-CDP-MIB/Q-BRIDGE-MIB)',
        'type': 'SNMP_AGENT', 'snmp_oid': 'walk[' + ','.join(WALK_OIDS) + ']',
        'key': 'linklens.walk', 'delay': '{$LINKLENS.INTERVAL}', 'history': '0', 'value_type': 'TEXT', 'trends': '0',
        'description': 'Master item. Bulk SNMP walk of interface, LLDP / CDP and VLAN tables. Not stored. '
                       'SNMPv1 hosts: set {$LINKLENS.LLDPV2.OID} to 1.3.6.1.2.1.1.5, else the walk fails (noSuchName).',
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'raw'}],
    },
    {
        # Normalized every poll and never discarded: per-port neighbor items depend on this one, so a port
        # discovered by LLD gets its first neighbor value on the next poll. If they depended on linklens.ports
        # (discard unchanged, heartbeat 1h) they would stay empty for up to 1h, and the first wiring change
        # would leave change() without a previous value -> the neighbor change trigger could not fire.
        'uuid': uid('item:portslive'), 'name': 'LinkLens: ports and LLDP neighbors (JSON, every poll)',
        'type': 'DEPENDENT', 'key': 'linklens.ports.live', 'delay': '0', 'history': '0',
        'value_type': 'TEXT', 'trends': '0',
        'description': 'Normalized port / LLDP neighbor table, produced on every poll. Not stored: feeds '
                       'linklens.ports (stored when changed) and the per-port LLDP neighbor items.',
        'preprocessing': [
            {'type': 'JAVASCRIPT', 'parameters': [Lit(JS)]},
        ],
        'master_item': {'key': 'linklens.walk'},
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'raw'}],
    },
    {
        'uuid': uid('item:ports'), 'name': 'LinkLens: ports and LLDP neighbors (JSON)',
        'type': 'DEPENDENT', 'key': 'linklens.ports', 'delay': '0', 'history': '0',
        'value_type': 'TEXT', 'trends': '0',
        'description': 'Normalized port / LLDP neighbor table, passed on only when changed (heartbeat 1h): feeds '
                       'the port discovery and the neighbor counters. Not stored: Zabbix keeps at most 65,535 '
                       'bytes of a text value (about 200 ports), so the table is stored in parts '
                       '(linklens.ports.part[*]), which the LinkLens frontend module and CLI read.',
        'preprocessing': [
            {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
        ],
        'master_item': {'key': 'linklens.ports.live'},
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'ports'}],
    },
    {
        'uuid': uid('item:stats'), 'name': 'LinkLens: port table statistics (JSON)',
        'type': 'DEPENDENT', 'key': 'linklens.ports.stats', 'delay': '0', 'history': '7d',
        'value_type': 'TEXT', 'trends': '0',
        'description': 'Counts of the port table (ports, up / down, LLDP neighbors, port list rows) and the chassis ID '
                       'of the switch. Read by the LinkLens frontend module for the summary and for paging, so that '
                       'only the hosts of the requested page are loaded.',
        'preprocessing': [
            {'type': 'JAVASCRIPT', 'parameters': [Lit(STATS_JS)]},
            {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
        ],
        'master_item': {'key': 'linklens.ports'},
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'ports'}],
    },
    {
        'uuid': uid('item:nbrcount'), 'name': 'LinkLens: LLDP neighbor count',
        'type': 'DEPENDENT', 'key': 'linklens.lldp.neighbors', 'delay': '0', 'history': '30d',
        'preprocessing': [
            {'type': 'JAVASCRIPT', 'parameters': [Lit(
                'var d = JSON.parse(value), c = 0;\n'
                'for (var i = 0; i < d.ports.length; i++) { c += d.ports[i].nbrs.length; }\n'
                'return c;')]},
            {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
        ],
        'master_item': {'key': 'linklens.ports'},
        'tags': [dict(TAG_PM)],
    },
    {
        'uuid': uid('item:unmapped'), 'name': 'LinkLens: LLDP entries not mapped to ifIndex',
        'type': 'DEPENDENT', 'key': 'linklens.lldp.unmapped', 'delay': '0', 'history': '7d',
        'preprocessing': [
            {'type': 'JSONPATH', 'parameters': ['$.lldp_unmapped']},
            {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
        ],
        'master_item': {'key': 'linklens.ports'},
        'tags': [dict(TAG_PM)],
        'triggers': [{
            'uuid': uid('trg:unmapped'),
            'expression': 'last(' + T('linklens.lldp.unmapped') + ')>0',
            'name': 'LinkLens: {ITEM.LASTVALUE1} LLDP neighbor(s) cannot be mapped to a local port',
            'priority': 'INFO',
            'description': 'lldpRemLocalPortNum could not be matched to ifIndex/ifName. '
                           'Try {$LINKLENS.LLDP.LOCALPORT.MODE}=ifindex or name on this host.',
            'tags': [{'tag': 'scope', 'value': 'notice'}],
        }],
    },
]

# MAC address table and ARP table: the frontend module and CLI place devices without LLDP / CDP on the map by them
# (the port where a device's MAC address is learned; its IP address from the ARP table of a router / L3 switch)
FDB_OIDS = [
    '1.3.6.1.2.1.17.7.1.2.2.1.2',    # dot1qTpFdbPort
    '1.3.6.1.2.1.17.7.1.2.2.1.3',    # dot1qTpFdbStatus
    '1.3.6.1.2.1.17.4.3.1',          # dot1dTpFdbEntry (address, port, status): devices without Q-BRIDGE-MIB
    '1.3.6.1.2.1.17.1.4.1.2',        # dot1dBasePortIfIndex
    '1.3.6.1.2.1.2.2.1.1',           # ifIndex (port numbers that are ifIndexes)
    # sysUpTime: always there, so that the walk is not an error ("No Such Instance") on devices without the table
    # (Cisco IOS: per VLAN only) and the item stays supported
    '1.3.6.1.2.1.1.3',
]
ARP_OIDS = [
    '1.3.6.1.2.1.4.35.1.4',          # ipNetToPhysicalPhysAddress
    '1.3.6.1.2.1.4.22.1.2',          # ipNetToMediaPhysAddress
    '1.3.6.1.2.1.4.22.1.4',          # ipNetToMediaType
    # ipAdEntIfIndex / ipAdEntNetMask: the IPv4 addresses of the device's interfaces (L3 view of the map,
    # template 7.0-10)
    '1.3.6.1.2.1.4.20.1.2',
    '1.3.6.1.2.1.4.20.1.3',
    '1.3.6.1.2.1.1.3',               # sysUpTime: the walk is not an error on L2 switches without an ARP table
]
items += [
    {
        'uuid': uid('item:fdb'), 'name': 'LinkLens: MAC address table (JSON)',
        'type': 'SNMP_AGENT', 'snmp_oid': 'walk[' + ','.join(FDB_OIDS) + ']',
        'key': 'linklens.fdb', 'delay': '{$LINKLENS.MAC.INTERVAL}', 'history': '{$LINKLENS.MAC.HISTORY}',
        'value_type': 'TEXT', 'trends': '0',
        'description': 'MAC addresses learned per port (Q-BRIDGE-MIB / BRIDGE-MIB): the address on ports with at most '
                       '8, else their number. The LinkLens map shows devices without LLDP / CDP from it (display '
                       'setting). Empty on Cisco IOS (MAC address table per VLAN only) and devices with the table in '
                       'a vendor MIB only.',
        'preprocessing': [
            {'type': 'JAVASCRIPT', 'parameters': [Lit(FDB_JS)]},
            {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
        ],
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'mac'}],
    },
    {
        'uuid': uid('item:arpwalk'), 'name': 'LinkLens: SNMP walk (ARP table, IP addresses)',
        'type': 'SNMP_AGENT', 'snmp_oid': 'walk[' + ','.join(ARP_OIDS) + ']',
        'key': 'linklens.arp.walk', 'delay': '{$LINKLENS.MAC.INTERVAL}', 'history': '0', 'value_type': 'TEXT',
        'trends': '0',
        'description': 'Master item: ARP table of routers / L3 switches and the IPv4 addresses of the interfaces '
                       '(IP-MIB). Not stored.',
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'raw'}],
    },
    {
        'uuid': uid('item:ipaddr'), 'name': 'LinkLens: IP addresses (JSON)',
        'type': 'DEPENDENT', 'key': 'linklens.ipaddr', 'delay': '0', 'history': '{$LINKLENS.MAC.HISTORY}',
        'value_type': 'TEXT', 'trends': '0',
        'description': 'IPv4 addresses and prefix lengths of the interfaces (IP-MIB ipAddrTable). The L3 view of the '
                       'LinkLens map draws the subnets and the routers / L3 switches between them from it.',
        'preprocessing': [
            {'type': 'JAVASCRIPT', 'parameters': [Lit(IPADDR_JS)]},
            {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
        ],
        'master_item': {'key': 'linklens.arp.walk'},
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'l3'}],
    },
] + [{
    'uuid': uid('item:arp:%d' % k), 'name': 'LinkLens: ARP table, part %d (JSON)' % k,
    'type': 'DEPENDENT', 'key': 'linklens.arp[%d]' % k, 'delay': '0', 'history': '{$LINKLENS.MAC.HISTORY}',
    'value_type': 'TEXT', 'trends': '0',
    'description': 'IPv4 address per MAC address, the part of the MAC addresses ending in %d modulo %d (a router '
                   'can have more addresses than one text value holds). Names the devices found in the MAC '
                   'address tables on the LinkLens map.' % (k, ARP_PARTS),
    'preprocessing': [
        {'type': 'JAVASCRIPT', 'parameters': [Lit(ARP_JS.replace('__PART__', "'%d'" % k))]},
        {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
    ],
    'master_item': {'key': 'linklens.arp.walk'},
    'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'mac'}],
} for k in range(ARP_PARTS)]
assert all(len('walk[' + ','.join(o) + ']') <= 512 for o in (FDB_OIDS, ARP_OIDS))

item_prototypes = [
    {
        'uuid': uid('ip:oper'), 'name': 'Port {#IFNAME}: Operational status', 'type': 'DEPENDENT',
        'key': 'linklens.if.oper[{#IFINDEX}]', 'delay': '0', 'history': '30d', 'trends': '0',
        'valuemap': {'name': 'IF-MIB::ifOperStatus'},
        'preprocessing': [walkval('1.3.6.1.2.1.2.2.1.8'),
                          {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']}],
        'master_item': {'key': 'linklens.walk'}, 'tags': ptags([{'tag': 'linklens', 'value': 'status'}]),
    },
    {
        'uuid': uid('ip:admin'), 'name': 'Port {#IFNAME}: Admin status', 'type': 'DEPENDENT',
        'key': 'linklens.if.admin[{#IFINDEX}]', 'delay': '0', 'history': '30d', 'trends': '0',
        'valuemap': {'name': 'IF-MIB::ifAdminStatus'},
        'preprocessing': [walkval('1.3.6.1.2.1.2.2.1.7'),
                          {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']}],
        'master_item': {'key': 'linklens.walk'}, 'tags': ptags([{'tag': 'linklens', 'value': 'status'}]),
    },
    {
        'uuid': uid('ip:speed'), 'name': 'Port {#IFNAME}: Speed', 'type': 'DEPENDENT',
        'key': 'linklens.if.speed[{#IFINDEX}]', 'delay': '0', 'history': '7d', 'units': 'bps',
        'description': 'ifHighSpeed (Mbps); ifSpeed when the port has no ifHighSpeed (no ifXTable, old SNMPv1 '
                       'devices). Chosen per port by the discovery ({#SPEEDOID}, {#SPEEDMULT}); 0 when missing, and '
                       'when ifSpeed is at its maximum 4294967295 ("see ifHighSpeed") on a port without ifHighSpeed.',
        'preprocessing': [dict(walkval('{#SPEEDOID}'), error_handler='CUSTOM_VALUE', error_handler_params='0'),
                          {'type': 'IN_RANGE', 'parameters': ['0', '4294967294'], 'error_handler': 'CUSTOM_VALUE',
                           'error_handler_params': '0'},
                          {'type': 'MULTIPLIER', 'parameters': ['{#SPEEDMULT}']},
                          {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']}],
        'master_item': {'key': 'linklens.walk'}, 'tags': ptags([{'tag': 'linklens', 'value': 'speed'}]),
    },
]
for d, macro, label, mib in (('in', '{#INOID}', 'received', 'In'), ('out', '{#OUTOID}', 'sent', 'Out')):
    item_prototypes.append({
        'uuid': uid('ip:bps:' + d), 'name': 'Port {#IFNAME}: Bits ' + label, 'type': 'DEPENDENT',
        'key': 'linklens.if.%s.bps[{#IFINDEX}]' % d, 'delay': '0', 'history': '7d', 'value_type': 'FLOAT',
        'units': 'bps',
        'description': 'ifHC%sOctets (64-bit); if%sOctets (32-bit) when the port has no Counter64 (SNMPv1), chosen '
                       'per port by the discovery. 32-bit counters wrap in ~34 s at 1 Gbps: lower '
                       '{$LINKLENS.INTERVAL} on such hosts.' % (mib, mib),
        'preprocessing': [walkval(macro),
                          {'type': 'CHANGE_PER_SECOND', 'parameters': ['']},
                          {'type': 'MULTIPLIER', 'parameters': ['8']}],
        'master_item': {'key': 'linklens.walk'}, 'tags': ptags([{'tag': 'linklens', 'value': 'traffic'}]),
    })
    sp = 'last(//linklens.if.speed[{#IFINDEX}])'
    item_prototypes.append({
        'uuid': uid('ip:util:' + d), 'name': 'Port {#IFNAME}: Bandwidth utilization (%s)' % d,
        'type': 'CALCULATED', 'key': 'linklens.if.util.%s[{#IFINDEX}]' % d, 'delay': '{$LINKLENS.INTERVAL}',
        'history': '7d', 'value_type': 'FLOAT', 'units': '%',
        'params': '100*last(//linklens.if.%s.bps[{#IFINDEX}])/(%s+(%s=0))' % (d, sp, sp),
        'tags': ptags([{'tag': 'linklens', 'value': 'util'}]),
    })
for d, oid in (('in', '1.3.6.1.2.1.2.2.1.14'), ('out', '1.3.6.1.2.1.2.2.1.20')):
    item_prototypes.append({
        'uuid': uid('ip:err:' + d), 'name': 'Port {#IFNAME}: %s errors' % ('Inbound' if d == 'in' else 'Outbound'),
        'type': 'DEPENDENT', 'key': 'linklens.if.%s.errors[{#IFINDEX}]' % d, 'delay': '0', 'history': '7d',
        'value_type': 'FLOAT',
        'preprocessing': [dict(walkval(oid), error_handler='DISCARD_VALUE', error_handler_params=''),
                          {'type': 'CHANGE_PER_SECOND', 'parameters': ['']}],
        'units': 'errors/s',
        'master_item': {'key': 'linklens.walk'}, 'tags': ptags([{'tag': 'linklens', 'value': 'errors'}]),
    })
# Days a port was used, for the unused port inventory (LinkLens Pro): at most one value a day (the day as a Unix time,
# 00:00 UTC; the clock of the value is the first use that day), kept {$LINKLENS.UNUSED.HISTORY}. The last value of
# such an item is when the port was last used; an item without values in N days: unused for N days.
DAY_JS = 'return Math.floor(Date.now() / 86400000) * 86400;'
# The link from the walk itself (every poll: linklens.if.oper passes a value only on a change or once an hour).
for key, name, master, first, low, high, what in (
        ('lastup', 'Last day link up', 'linklens.walk', [walkval('1.3.6.1.2.1.2.2.1.8')], '1', '1.5',
         'the link was up (ifOperStatus up)'),
        ('lastused', 'Last day with traffic', 'linklens.if.in.bps[{#IFINDEX}]', [], '{$LINKLENS.UNUSED.BPS}', '',
         'the port received at least {$LINKLENS.UNUSED.BPS} bps (one poll)')):
    item_prototypes.append({
        'uuid': uid('ip:' + key), 'name': 'Port {#IFNAME}: ' + name, 'type': 'DEPENDENT',
        'key': 'linklens.if.%s[{#IFINDEX}]' % key, 'delay': '0', 'history': '{$LINKLENS.UNUSED.HISTORY}',
        'trends': '0', 'units': 'unixtime',
        'description': 'A value on each day %s: the day (00:00 UTC), stored once a day. For the unused port inventory '
                       'of LinkLens Pro.' % what,
        'preprocessing': first + [
            {'type': 'IN_RANGE', 'parameters': [low, high], 'error_handler': 'DISCARD_VALUE',
             'error_handler_params': ''},
            {'type': 'JAVASCRIPT', 'parameters': [DAY_JS]},
            {'type': 'DISCARD_UNCHANGED', 'parameters': ['']},
        ],
        'master_item': {'key': master}, 'tags': ptags([{'tag': 'linklens', 'value': 'usage'}]),
    })
item_prototypes.append({
    'uuid': uid('ip:nbr'), 'name': 'Port {#IFNAME}: LLDP neighbor', 'type': 'DEPENDENT',
    'key': 'linklens.nbr[{#IFINDEX}]', 'delay': '0', 'history': '{$LINKLENS.HISTORY}', 'value_type': 'CHAR',
    'trends': '0',
    'description': 'Neighbor "sysname (port)" learned via LLDP (or CDP) on this port. Empty when nothing is connected.',
    'preprocessing': [
        {'type': 'JSONPATH', 'parameters': ['$.ports[?(@.ifindex=={#IFINDEX})].nbr_label.first()'],
         'error_handler': 'DISCARD_VALUE', 'error_handler_params': ''},
        {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']},
    ],
    'master_item': {'key': 'linklens.ports.live'}, 'tags': ptags([{'tag': 'linklens', 'value': 'neighbor'}]),
})

oper = T('linklens.if.oper[{#IFINDEX}]')
ctrl = '{$LINKLENS.LINKDOWN.ENABLED:"{#IFNAME}"}'
trigger_prototypes = [
    {
        'uuid': uid('tp:linkdown'),
        'expression': (ctrl + '=1 and last(' + oper + ')=2 and last(' + T('linklens.if.admin[{#IFINDEX}]') + ')=1'
                       ' and (last(' + oper + ',#1)<>last(' + oper + ',#2))'),
        'recovery_mode': 'RECOVERY_EXPRESSION',
        'recovery_expression': 'last(' + oper + ')<>2 or ' + ctrl + '=0',
        'name': 'Port {#IFNAME}: Link down',
        'priority': 'AVERAGE', 'manual_close': 'YES',
        'description': 'Port went down while admin status is up. Disable per port with '
                       '{$LINKLENS.LINKDOWN.ENABLED:"<ifName>"}=0.',
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'linkdown'}, {'tag': 'ifindex', 'value': '{#IFINDEX}'},
                 {'tag': 'port', 'value': '{#IFNAME}'}],
    },
    {
        'uuid': uid('tp:nbrchange'),
        'expression': '{$LINKLENS.NBRCHANGE.ENABLED}=1 and change(' + T('linklens.nbr[{#IFINDEX}]') + ')=1',
        'name': 'Port {#IFNAME}: LLDP neighbor changed to "{ITEM.LASTVALUE1}"',
        # one event per change: values only arrive on a change (or the 1h heartbeat, which resolves them),
        # and in single mode a second change within that hour would raise nothing while the first is open
        'type': 'MULTIPLE',
        'priority': 'INFO', 'manual_close': 'YES',
        'description': 'Wiring change detected (one event per change). Resolves automatically on the next '
                       'unchanged value (<=1h).',
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'nbrchange'}, {'tag': 'ifindex', 'value': '{#IFINDEX}'},
                 {'tag': 'port', 'value': '{#IFNAME}'}],
    },
    {
        'uuid': uid('tp:util'),
        'expression': '(min(' + T('linklens.if.util.in[{#IFINDEX}]') + ',15m)>{$LINKLENS.UTIL.WARN} or min('
                      + T('linklens.if.util.out[{#IFINDEX}]') + ',15m)>{$LINKLENS.UTIL.WARN})',
        'name': 'Port {#IFNAME}: High bandwidth usage (>{$LINKLENS.UTIL.WARN}%)',
        'priority': 'WARNING', 'manual_close': 'YES',
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'util'}, {'tag': 'ifindex', 'value': '{#IFINDEX}'},
                 {'tag': 'port', 'value': '{#IFNAME}'}],
    },
]

graph_prototypes = [{
    'uuid': uid('gp:traffic'), 'name': 'Port {#IFNAME}: Traffic',
    'graph_items': [
        {'color': '1A7C11', 'item': {'host': TPL, 'key': 'linklens.if.in.bps[{#IFINDEX}]'}},
        {'sortorder': '1', 'color': '2774A4', 'item': {'host': TPL, 'key': 'linklens.if.out.bps[{#IFINDEX}]'}},
    ],
}]

discovery = [{
    'uuid': uid('lld:ports'), 'name': 'LinkLens: physical port discovery', 'type': 'DEPENDENT',
    'key': 'linklens.port.discovery', 'delay': '0', 'lifetime': '7d',
    'description': 'Ports from linklens.ports filtered by {$LINKLENS.IFTYPE.MATCHES} / {$LINKLENS.IFNAME.*}.',
    'filter': {'conditions': [{'macro': '{#SHOW}', 'value': '^1$', 'formulaid': 'A'}]},
    'item_prototypes': item_prototypes,
    'trigger_prototypes': trigger_prototypes,
    'graph_prototypes': graph_prototypes,
    'master_item': {'key': 'linklens.ports'},
    'lld_macro_paths': [
        {'lld_macro': '{#IFINDEX}', 'path': '$.ifindex'},
        {'lld_macro': '{#IFNAME}', 'path': '$.name'},
        {'lld_macro': '{#IFDESCR}', 'path': '$.descr'},
        {'lld_macro': '{#IFALIAS}', 'path': '$.alias'},
        {'lld_macro': '{#IFTYPE}', 'path': '$.type'},
        {'lld_macro': '{#SHOW}', 'path': '$.show'},
        {'lld_macro': '{#INOID}', 'path': '$.in_oid'},
        {'lld_macro': '{#OUTOID}', 'path': '$.out_oid'},
        {'lld_macro': '{#SPEEDOID}', 'path': '$.speed_oid'},
        {'lld_macro': '{#SPEEDMULT}', 'path': '$.speed_mult'},
    ],
    # rows with the OIDs of the per-port items (see the script)
    'preprocessing': [{'type': 'JAVASCRIPT', 'parameters': [Lit(DISCOVERY_JS)]}],
}, {
    'uuid': uid('lld:parts'), 'name': 'LinkLens: port table parts', 'type': 'DEPENDENT',
    'key': 'linklens.ports.parts', 'delay': '0', 'lifetime': '1d',
    'description': 'One item per part of the port table: Zabbix keeps at most 65,535 bytes of a text value, so the '
                   'table of a large switch is stored in parts of about 48 KB (one part up to about 150 ports).',
    'master_item': {'key': 'linklens.ports.live'},
    'lld_macro_paths': [{'lld_macro': '{#PART}', 'path': '$.part'}],
    'preprocessing': [{'type': 'JAVASCRIPT', 'parameters': [Lit(PART_JS.replace('__PART__', "''"))]},
                      {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']}],
    'item_prototypes': [{
        'uuid': uid('ip:part'), 'name': 'LinkLens: port table, part {#PART} (JSON)', 'type': 'DEPENDENT',
        'key': 'linklens.ports.part[{#PART}]', 'delay': '0', 'history': '{$LINKLENS.HISTORY}',
        'value_type': 'TEXT', 'trends': '0',
        'description': 'Part of the normalized port / LLDP neighbor table, read by the LinkLens frontend module and '
                       'CLI. Stored only when changed (heartbeat 1h), so history doubles as a wiring change log.',
        'preprocessing': [{'type': 'JAVASCRIPT', 'parameters': [Lit(PART_JS.replace('__PART__', "'{#PART}'"))]},
                          {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']}],
        'master_item': {'key': 'linklens.ports.live'},
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'ports'}],
    }],
}]

macros = [
    ('{$LINKLENS.INTERVAL}', '1m', 'SNMP walk interval (traffic resolution). Larger = less device load.'),
    ('{$LINKLENS.HISTORY}', '90d', 'History of port/neighbor JSON (wiring change log).'),
    ('{$LINKLENS.IFTYPE.MATCHES}', '^(6|62|69|117)$', 'ifType regex of physical ports. No backslashes.'),
    ('{$LINKLENS.IFNAME.MATCHES}', '.*', 'ifName regex to include. No backslashes or quotes.'),
    ('{$LINKLENS.IFNAME.NOT_MATCHES}',
     '^(Vl|Vlan|vlan|VLAN|Lo|lo|Null|Nu|Po|Port-channel|port-channel|Tunnel|Tu|StackPort|StackSub|CPU|Bluetooth'
     '|bridge|Bridge|cmif[0-9]|enif[0-9]|swif[0-9])',
     'ifName regex to exclude (cmif / enif / swif: internal interfaces of ZyXEL ZyNOS). No backslashes or quotes.'),
    (LLDPV2_MACRO, LLDPV2_OID,
     'LLDP-V2-MIB subtree walked by linklens.walk. SNMPv1 hosts: set to 1.3.6.1.2.1.1.5 (sysName, walked anyway): with '
     'SNMPv1 the device answers noSuchName past its last OID and the whole walk fails. SNMPv1 is not recommended.'),
    ('{$LINKLENS.LLDP.LOCALPORT.MODE}', 'auto',
     'lldpLocPortNum mapping: auto (name, then ifIndex) | name | ifindex'),
    ('{$LINKLENS.LINKDOWN.ENABLED}', '1', 'Link down trigger. Context per ifName is supported.'),
    ('{$LINKLENS.NBRCHANGE.ENABLED}', '1', 'LLDP neighbor change trigger.'),
    ('{$LINKLENS.UTIL.WARN}', '80', 'Bandwidth utilization warning threshold (%).'),
    ('{$LINKLENS.UNUSED.BPS}', '10000',
     'Unused port inventory: received bps (one poll) that count as a day with traffic.'),
    ('{$LINKLENS.UNUSED.HISTORY}', '400d', 'Unused port inventory: how long the days of use are kept.'),
    ('{$LINKLENS.MAC.INTERVAL}', '10m',
     'MAC address table / ARP table / IP address walk interval (devices without LLDP and the L3 view on the map).'),
    ('{$LINKLENS.MAC.HISTORY}', '7d', 'History of the MAC address table / ARP table / IP address JSON.'),
]

valuemaps = [
    {'uuid': uid('vm:oper'), 'name': 'IF-MIB::ifOperStatus', 'mappings': [
        {'value': str(k), 'newvalue': v} for k, v in
        [(1, 'up'), (2, 'down'), (3, 'testing'), (4, 'unknown'), (5, 'dormant'), (6, 'notPresent'),
         (7, 'lowerLayerDown')]]},
    {'uuid': uid('vm:admin'), 'name': 'IF-MIB::ifAdminStatus', 'mappings': [
        {'value': '1', 'newvalue': 'up'}, {'value': '2', 'newvalue': 'down'}, {'value': '3', 'newvalue': 'testing'}]},
]

export = {'zabbix_export': {
    'version': '7.0',
    'template_groups': [{'uuid': uid('group'), 'name': 'Templates/LinkLens'}],
    'templates': [{
        'uuid': uid('template'), 'template': TPL, 'name': TPL,
        'description': 'LinkLens for Zabbix: collects IF-MIB + LLDP-MIB or LLDP-V2-MIB + CISCO-CDP-MIB '
                       '(+ Q-BRIDGE PVID and VLAN membership) with one SNMP walk '
                       '(SNMPv1/v2c/v3) and builds the port management table / front-panel map / topology. '
                       'MAC address table and ARP table: devices without LLDP / CDP on the map. '
                       'IP addresses of the interfaces: L3 view (subnets and routers) of the map. '
                       'Requires Zabbix 7.0+ (walk[] item).',
        'vendor': {'name': 'Kionas Inc.', 'version': '7.0-10'},
        'groups': [{'name': 'Templates/LinkLens'}],
        'items': items,
        'discovery_rules': discovery,
        'tags': [dict(TAG_PM)],
        'macros': [{'macro': m, 'value': v, 'description': d} for m, v, d in macros],
        'valuemaps': valuemaps,
    }],
}}

out = os.path.join(ROOT, 'template/linklens_lldp_snmp.yaml')
with open(out, 'w', encoding='utf-8') as f:
    yaml.dump(export, f, allow_unicode=True, sort_keys=False, width=1000)
print('written', out)
