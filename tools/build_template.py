#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Build template/linklens_lldp_snmp.yaml (Zabbix 7.0 export format).

UUIDs are derived deterministically from names so re-imports update instead of duplicating.
"""
import hashlib
import os
import re
import yaml

try:  # the items and macros of the Pro features (LinkLens Pro: not in the free source tree)
    import template_pro
except ModuleNotFoundError:
    template_pro = None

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
PORTX_JS = read_js('portx.js')
CISCO_VLAN_JS = read_js('cisco_vlan.js')
CISCO_FDB_DISCOVERY_JS = read_js('cisco_fdb_discovery.js')
DOM_JS = read_js('dom.js')
L3_JS = read_js('l3.js')
DEVICE_JS = read_js('device.js')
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

LLDPV2_MACRO, LLDPV2_OID = '{$LINKLENS.LLDPV2.OID}', '1.3.111.2.802.1.1.13.1.4'
WALK_OIDS = [
    '1.3.6.1.2.1.1.5',               # sysName
    '1.3.6.1.2.1.2.2.1.2',           # ifDescr
    '1.3.6.1.2.1.2.2.1.3',           # ifType
    '1.3.6.1.2.1.2.2.1.5',           # ifSpeed
    '1.3.6.1.2.1.2.2.1.6',           # ifPhysAddress
    '1.3.6.1.2.1.2.2.1.7',           # ifAdminStatus
    '1.3.6.1.2.1.2.2.1.8',           # ifOperStatus
    '1.3.6.1.2.1.2.2.1.10',          # ifInOctets (32-bit, fallback for ports without Counter64)
    '1.3.6.1.2.1.2.2.1.14',          # ifInErrors
    '1.3.6.1.2.1.2.2.1.16',          # ifOutOctets (32-bit, fallback for ports without Counter64)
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
    # LLDP-V2-MIB (IEEE 802.1AB-2009): devices without LLDP-MIB (AlaxalA AX, NEC IP8800). lldpV2RemoteSystemsData only
    # (remote table, management addresses; template 7.0-13): not lldpV2Objects, whose lldpV2Extensions can be huge
    # (Comware / NEC QX: lldpV2Xdot1ConfigVlanNameTable has a row per port and VLAN 1-4094, a walk of more than 20
    # minutes), and the local data does not fit in the 512 characters: the own chassis ID of an LLDP-V2-only device is
    # unknown (its neighbors still resolve it by name or address), its system name is sysName.
    # A macro: a host where the walk of LLDP-V2-MIB is slow sets it to an OID already walked (sysName): walk[] drops
    # duplicates. (SNMPv1, not supported since template 7.0-13, needed it too.)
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
                       'SNMPv2c / v3 (SNMPv1 is not supported).',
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
                       'linklens.ports (passed on when changed), the port discovery, the parts of the port table '
                       'and the per-port LLDP neighbor items.',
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
                       'the statistics and the neighbor counters. Not stored: Zabbix keeps at most 65,535 '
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
    '1.2.840.10006.300.43.1.2.1.1.13',   # dot3adAggPortAttachedAggID: the link aggregation of port 0 (AlliedWare Plus)
    '1.3.6.1.4.1.2011.5.25.42.2.1.3.1.4',  # Huawei hwDynFdbPort: VRP without the table of Q-BRIDGE-MIB (7.0-17)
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
        'description': 'MAC addresses learned per port (Q-BRIDGE-MIB / BRIDGE-MIB): the addresses on ports with at '
                       'most 64, else their number. The LinkLens map shows devices without LLDP / CDP from it (display '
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

# Port details, Cisco VLANs, optical levels, routing neighbors (template 7.0-11): walks of their own (the main walk
# is at the 512 characters of snmp_oid), every {$LINKLENS.DETAIL.INTERVAL}. One JSON value per source instead of items
# per port: no growth of the configuration cache. sysUpTime in each: the walk is not an error on devices without
# these tables.
SYSUPTIME = '1.3.6.1.2.1.1.3'
PORTX_OIDS = [
    '1.2.840.10006.300.43.1.2.1.1.12',   # dot3adAggPortSelectedAggID (NX-OS)
    '1.2.840.10006.300.43.1.2.1.1.13',   # dot3adAggPortAttachedAggID
    '1.3.6.1.2.1.31.1.2.1.3',            # ifStackStatus: the ports below a link aggregation
    '1.3.6.1.2.1.2.2.1.3',               # ifType
    '1.3.6.1.2.1.2.2.1.8',               # ifOperStatus
    '1.3.6.1.2.1.31.1.1.1.1',            # ifName
    '1.3.6.1.2.1.2.2.1.2',               # ifDescr
    '1.3.6.1.2.1.10.7.2.1.19',           # dot3StatsDuplexStatus
    '1.3.6.1.2.1.17.2.15.1.3',           # dot1dStpPortState
    '1.3.6.1.2.1.17.1.4.1.2',            # dot1dBasePortIfIndex
    # POWER-ETHERNET-MIB pethObjects: pethPsePortTable (PoE per port) and pethMainPseTable (the power sources: rated
    # power, power used; template 7.0-19)
    '1.3.6.1.2.1.105.1',
    '1.3.6.1.4.1.9.9.98.1.1.1.1.8',      # pagpGroupIfIndex (Cisco EtherChannel)
    '1.3.6.1.4.1.9.9.402.1.2.1.9',       # cpeExtPsePortPwrConsumption (Cisco PoE, mW)
    '1.3.6.1.4.1.9.9.402.1.2.1.11',      # cpeExtPsePortEntPhyIndex
    '1.3.6.1.2.1.47.1.3.2.1.2',          # entAliasMappingIdentifier: entity -> ifIndex
    '1.3.6.1.2.1.2.2.1.4',               # ifMtu: compared at the two ends of a link (template 7.0-19)
    SYSUPTIME,
]
# The ports of the built-in switching hubs of Yamaha RTX (template 7.0-13), in an item of their own: polled as often as
# the port table (their link states). sysName: a device without them answers the walk (an empty walk fails).
HUB_OIDS = [
    '1.3.6.1.2.1.1.5',                   # sysName
    '1.3.6.1.4.1.1182.2.3.13.1.4',       # yrIfInterfaceNum
    '1.3.6.1.4.1.1182.2.3.13.1.5',       # yrIfPortNumber
    '1.3.6.1.4.1.1182.2.3.13.1.7',       # yrIfPortLinkState
]
CISCO_OIDS = [
    '1.3.6.1.4.1.9.9.46.1.3.1.1.2',      # vtpVlanState
    '1.3.6.1.4.1.9.9.46.1.3.1.1.4',      # vtpVlanName
    '1.3.6.1.4.1.9.9.68.1.2.2.1.2',      # vmVlan (access VLAN)
    '1.3.6.1.4.1.9.9.68.1.5.1.1.1',      # vmVoiceVlanId
    '1.3.6.1.4.1.9.9.46.1.6.1.1.4',      # vlanTrunkPortVlansEnabled
    '1.3.6.1.4.1.9.9.46.1.6.1.1.5',      # vlanTrunkPortNativeVlan
    '1.3.6.1.4.1.9.9.46.1.6.1.1.14',     # vlanTrunkPortDynamicStatus
    '1.3.6.1.4.1.9.9.46.1.6.1.1.17',     # vlanTrunkPortVlansEnabled2k
    '1.3.6.1.4.1.9.9.46.1.6.1.1.18',     # vlanTrunkPortVlansEnabled3k
    '1.3.6.1.4.1.9.9.46.1.6.1.1.19',     # vlanTrunkPortVlansEnabled4k
    SYSUPTIME,
]
DOM_OIDS = [
    '1.3.6.1.2.1.47.1.1.1.1.2',          # entPhysicalDescr
    '1.3.6.1.2.1.47.1.1.1.1.4',          # entPhysicalContainedIn
    '1.3.6.1.2.1.47.1.1.1.1.7',          # entPhysicalName
    '1.3.6.1.2.1.47.1.1.1.1.13',         # entPhysicalModelName: the transceiver (H3C, Arista; template 7.0-12)
    '1.3.6.1.2.1.47.1.3.2.1.2',          # entAliasMappingIdentifier
    '1.3.6.1.2.1.26.2.2.1.2',            # ifJackType (MAU-MIB): fiber connectors (HPE; template 7.0-12)
    '1.3.6.1.4.1.25506.2.70.1.1.1.2',    # hh3cTransceiverType: Comware without ENTITY-MIB transceivers (7.0-17)
    '1.3.6.1.2.1.99.1.1.1',              # entPhySensorEntry
    '1.3.6.1.4.1.9.9.91.1.1.1.1',        # entSensorValueEntry (Cisco)
    '1.3.6.1.4.1.2636.3.60.1.1.1.1.5',   # jnxDomCurrentRxLaserPower
    '1.3.6.1.4.1.2636.3.60.1.1.1.1.7',   # jnxDomCurrentTxLaserOutputPower
    '1.3.6.1.4.1.2636.3.60.1.2.1.1.6',   # jnxDomCurrentLaneRxLaserPower (QSFP: per lane)
    '1.3.6.1.4.1.2636.3.60.1.2.1.1.8',   # jnxDomCurrentLaneTxLaserOutputPower
    '1.3.6.1.4.1.11.2.14.11.5.1.82.1.1.1.1.14',   # hpicfXcvrTxPower
    '1.3.6.1.4.1.11.2.14.11.5.1.82.1.1.1.1.15',   # hpicfXcvrRxPower
    '1.3.6.1.2.1.31.1.1.1.1',            # ifName
    '1.3.6.1.2.1.2.2.1.2',               # ifDescr
    SYSUPTIME,
]
L3_OIDS = [
    '1.3.6.1.2.1.14.1.1',                # ospfRouterId
    '1.3.6.1.2.1.14.10.1.3',             # ospfNbrRtrId
    '1.3.6.1.2.1.14.10.1.6',             # ospfNbrState
    '1.3.6.1.2.1.15.2',                  # bgpLocalAs
    '1.3.6.1.2.1.15.3.1.1',              # bgpPeerIdentifier
    '1.3.6.1.2.1.15.3.1.2',              # bgpPeerState
    '1.3.6.1.2.1.15.3.1.9',              # bgpPeerRemoteAs
    SYSUPTIME,
]
# The model, serial number and software version of the device (template 7.0-11), every hour: they change only when
# the device is replaced or updated.
DEVICE_OIDS = [
    '1.3.6.1.2.1.1.1',                   # sysDescr
    '1.3.6.1.2.1.1.5',                   # sysName: a model that is the host name is none
    '1.3.6.1.2.1.47.1.1.1.1.2',          # entPhysicalDescr
    '1.3.6.1.2.1.47.1.1.1.1.4',          # entPhysicalContainedIn
    '1.3.6.1.2.1.47.1.1.1.1.5',          # entPhysicalClass
    '1.3.6.1.2.1.47.1.1.1.1.7',          # entPhysicalName: the model of AlliedWare Plus (template 7.0-15)
    '1.3.6.1.2.1.47.1.1.1.1.9',          # entPhysicalFirmwareRev: the version of Edgecore, FS, Eltex MES (7.0-17)
    '1.3.6.1.2.1.47.1.1.1.1.10',         # entPhysicalSoftwareRev
    '1.3.6.1.2.1.47.1.1.1.1.13',         # entPhysicalModelName
    # without ENTITY-MIB, or a better version than its own (template 7.0-17):
    '1.3.6.1.2.1.16.19.2',               # probeSoftwareRev (RMON2): the firmware of D-Link and TP-Link
    '1.3.6.1.4.1.2636.3.1.2',            # Juniper jnxBoxDescr: "Juniper EX3400-48T Switch"
    '1.3.6.1.4.1.14988.1.1.4.4',         # MikroTik mtxrLicVersion: the RouterOS version
    '1.3.6.1.4.1.11863.6.1.1.5',         # TP-Link: the model and hardware version ("T2600G-28TS 3.0")
    '1.3.6.1.4.1.11863.6.1.1.6',         # TP-Link: the software version
    '1.3.6.1.4.1.890.1.15.3.1.6',        # Zyxel: the firmware version ("V4.70(ABBI.2) | 12/17/2021")
    '1.3.6.1.4.1.890.1.15.3.1.11',       # Zyxel: the model
    '1.3.6.1.4.1.8691.602.1.1.2.2.1',    # Moxa MX-NOS: the firmware version ("v4.1 Build 2024_0513_0921")
]
# The serial number in an item of its own (template 7.0-13): entPhysicalSerialNum has a row for every entity, and some
# devices answer the ones of the transceivers slowly or not at all (NEC QX stack: no answer for the ports of the other
# members), which failed the whole walk, the model too. The same script (device.js) finds the chassis.
SERIAL_OIDS = [
    '1.3.6.1.2.1.1.5',                   # sysName: a device without ENTITY-MIB answers it (an empty walk fails)
    '1.3.6.1.2.1.47.1.1.1.1.4',          # entPhysicalContainedIn
    '1.3.6.1.2.1.47.1.1.1.1.5',          # entPhysicalClass
    '1.3.6.1.2.1.47.1.1.1.1.11',         # entPhysicalSerialNum
    '1.3.6.1.2.1.47.1.1.1.1.13',         # entPhysicalModelName: the chassis with a model first, as for the model
    # without a serial number in ENTITY-MIB (template 7.0-17): sysDescr ("Serial No.:SW0849...": DCN, SNR, QTech) and
    # the scalars of the vendors
    '1.3.6.1.2.1.1.1',                   # sysDescr
    '1.3.6.1.4.1.2636.3.1.3',            # Juniper jnxBoxSerialNo
    '1.3.6.1.4.1.14988.1.1.7.3',         # MikroTik mtxrSerialNumber
    '1.3.6.1.4.1.11863.6.1.1.8',         # TP-Link
    '1.3.6.1.4.1.890.1.15.3.1.12',       # Zyxel
    '1.3.6.1.4.1.1991.1.1.1.1.2',        # Brocade / Ruckus FastIron snChasSerNum
    '1.3.6.1.4.1.171.12.1.1.12',         # D-Link agentSerialNumber
    '1.3.6.1.4.1.171.12.11.1.9.4.1.17',  # D-Link: the serial number of each unit
    '1.3.6.1.4.1.2272.1.4.2',            # Extreme VOSS rcChasSerialNumber
    '1.3.6.1.4.1.4526.10.1.1.1.4',       # NETGEAR agentInventorySerialNumber
    '1.3.6.1.4.1.11.2.36.1.1.2.9',       # HPE ProCurve hpHttpMgSerialNumber
    '1.3.6.1.4.1.6027.3.10.1.2.2.1.12',  # Dell Force10 chStackUnitSerialNumber
    '1.3.6.1.4.1.36673.100.1.2.1.1.3',   # IP Infusion OcNOS
    '1.3.6.1.4.1.8691.602.1.1.2.2.3',    # Moxa MX-NOS
]
assert all(len('walk[' + ','.join(o) + ']') <= 512
           for o in (PORTX_OIDS, HUB_OIDS, CISCO_OIDS, DOM_OIDS, L3_OIDS, DEVICE_OIDS, SERIAL_OIDS))
DETAIL = '{$LINKLENS.DETAIL.INTERVAL}'
UNCHANGED_1H = {'type': 'DISCARD_UNCHANGED_HEARTBEAT', 'parameters': ['1h']}


def json_item(uuid, name, key, js, description, tag, oids=None, master=None):
    """A stored JSON item: an SNMP walk of its own (oids) or a dependent item (master), stored when changed."""
    item = {'uuid': uid(uuid), 'name': name, 'key': key, 'history': '{$LINKLENS.MAC.HISTORY}', 'value_type': 'TEXT',
            'trends': '0', 'description': description,
            'preprocessing': [{'type': 'JAVASCRIPT', 'parameters': [Lit(js)]}, dict(UNCHANGED_1H)],
            'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': tag}]}
    if oids:
        item.update({'type': 'SNMP_AGENT', 'snmp_oid': 'walk[' + ','.join(oids) + ']', 'delay': DETAIL})
    else:
        item.update({'type': 'DEPENDENT', 'delay': '0', 'master_item': {'key': master}})
    return item


def walk_item(uuid, name, key, oids, description):
    return {'uuid': uid(uuid), 'name': name, 'type': 'SNMP_AGENT', 'snmp_oid': 'walk[' + ','.join(oids) + ']',
            'key': key, 'delay': DETAIL, 'history': '0', 'value_type': 'TEXT', 'trends': '0',
            'description': description, 'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'raw'}]}


items += [
    json_item('item:portx', 'LinkLens: port details (JSON)', 'linklens.portx', PORTX_JS,
              'Link aggregation, duplex, spanning tree state, PoE and MTU per port (IEEE8023-LAG-MIB, IF-MIB '
              'ifStackTable / ifMtu, EtherLike-MIB, BRIDGE-MIB, POWER-ETHERNET-MIB; Cisco: CISCO-PAGP-MIB, '
              'CISCO-POWER-ETHERNET-EXT-MIB) and the PoE power sources of the device (pethMainPseTable). Shown in the '
              'port details, the port list and on the map of LinkLens.', 'detail', oids=PORTX_OIDS),
    dict(json_item('item:hub', 'LinkLens: switching hub ports (JSON)', 'linklens.hub', PORTX_JS,
                   'Link state of the ports of the built-in switching hubs of Yamaha RTX routers (YAMAHA-RT-INTERFACES '
                   'yrIfPhysicalPortTable), which IF-MIB has as one interface each (LAN1). The front panel of LinkLens '
                   'shows the ports of the hub.',
                   'detail', oids=HUB_OIDS), delay='{$LINKLENS.INTERVAL}'),
    {
        'uuid': uid('item:halfduplex'), 'name': 'LinkLens: ports in half duplex',
        'type': 'DEPENDENT', 'key': 'linklens.duplex.half', 'delay': '0', 'history': '30d',
        'description': 'Ethernet ports that are up in half duplex (EtherLike-MIB dot3StatsDuplexStatus): usually a '
                       'duplex mismatch or a failed auto-negotiation.',
        'preprocessing': [{'type': 'JSONPATH', 'parameters': ['$.half']}, dict(UNCHANGED_1H)],
        'master_item': {'key': 'linklens.portx'},
        'tags': [dict(TAG_PM)],
        'triggers': [{
            'uuid': uid('trg:halfduplex'),
            'expression': '{$LINKLENS.HALFDUPLEX.ENABLED}=1 and last(' + T('linklens.duplex.half') + ')>0',
            'name': 'LinkLens: {ITEM.LASTVALUE1} port(s) in half duplex',
            'priority': 'INFO',
            'description': 'A port that is up runs in half duplex: usually a duplex mismatch with the device on the '
                           'other end or a failed auto-negotiation. The LinkLens port list shows which '
                           '(search "half"). Disable with {$LINKLENS.HALFDUPLEX.ENABLED}=0.',
            'tags': [{'tag': 'scope', 'value': 'notice'}],
        }],
    },
    {
        'uuid': uid('item:poeused'), 'name': 'LinkLens: PoE power used',
        'type': 'DEPENDENT', 'key': 'linklens.poe.used', 'delay': '0', 'history': '30d', 'value_type': 'FLOAT',
        'units': 'W',
        'description': 'Power that the PoE power sources of the device supply (POWER-ETHERNET-MIB '
                       'pethMainPseConsumptionPower, all of them). No value on devices without PoE.',
        'preprocessing': [{'type': 'JSONPATH', 'parameters': ['$.poe_used'], 'error_handler': 'DISCARD_VALUE',
                           'error_handler_params': ''}, dict(UNCHANGED_1H)],
        'master_item': {'key': 'linklens.portx'},
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'poe'}],
    },
    {
        'uuid': uid('item:poepct'), 'name': 'LinkLens: PoE budget utilization',
        'type': 'DEPENDENT', 'key': 'linklens.poe.util', 'delay': '0', 'history': '30d', 'value_type': 'FLOAT',
        'units': '%',
        'description': 'Share of its rated power (pethMainPsePower) that a PoE power source of the device uses: the '
                       'highest one (a stack has one per member). Devices refuse power to new ports near 100 %. No '
                       'value on devices without PoE.',
        'preprocessing': [{'type': 'JSONPATH', 'parameters': ['$.poe_pct'], 'error_handler': 'DISCARD_VALUE',
                           'error_handler_params': ''}, dict(UNCHANGED_1H)],
        'master_item': {'key': 'linklens.portx'},
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'poe'}],
        'triggers': [{
            'uuid': uid('trg:poebudget'),
            'expression': '{$LINKLENS.POE.ENABLED}=1 and last(' + T('linklens.poe.util') + ')>{$LINKLENS.POE.WARN}',
            'recovery_mode': 'RECOVERY_EXPRESSION',
            'recovery_expression': 'last(' + T('linklens.poe.util') + ')<{$LINKLENS.POE.WARN}-5 or '
                                   '{$LINKLENS.POE.ENABLED}=0',
            'name': 'LinkLens: PoE budget above {$LINKLENS.POE.WARN}% ({ITEM.LASTVALUE1})',
            'priority': 'WARNING', 'manual_close': 'YES',
            'description': 'A PoE power source of the device uses more than {$LINKLENS.POE.WARN} % of its rated '
                           'power: a device plugged in next may get no power. Resolves below '
                           '{$LINKLENS.POE.WARN} % - 5. Disable with {$LINKLENS.POE.ENABLED}=0.',
            'tags': [{'tag': 'scope', 'value': 'capacity'}],
        }],
    },
    walk_item('item:ciscowalk', 'LinkLens: SNMP walk (Cisco VLANs)', 'linklens.cisco.walk', CISCO_OIDS,
              'Master item: CISCO-VTP-MIB / CISCO-VLAN-MEMBERSHIP-MIB (Cisco IOS has no Q-BRIDGE-MIB). Not stored. '
              'Empty on other devices.'),
    json_item('item:ciscovlan', 'LinkLens: Cisco VLANs per port (JSON)', 'linklens.cisco.vlan', CISCO_VLAN_JS,
              'Access VLAN, native VLAN and allowed VLANs of the trunks, and the VLAN names of Cisco IOS / IOS XE / '
              'NX-OS. LinkLens uses them where the port table has no VLANs (no Q-BRIDGE-MIB).', 'vlan',
              master='linklens.cisco.walk'),
    json_item('item:dom', 'LinkLens: optical levels (JSON)', 'linklens.dom', DOM_JS,
              'Receive / transmit power (dBm) of the transceivers per port (ENTITY-SENSOR-MIB, '
              'CISCO-ENTITY-SENSOR-MIB, JUNIPER-DOM-MIB, HP-ICF-TRANSCEIVER-MIB) and the type of the transceiver '
              '(ENTITY-MIB; else the fiber connector in MAU-MIB). Disable the item on devices where the walk of the '
              'entity tables is too heavy.', 'detail', oids=DOM_OIDS),
    walk_item('item:l3walk', 'LinkLens: SNMP walk (routing neighbors)', 'linklens.l3.walk', L3_OIDS,
              'Master item: OSPF neighbors and BGP peers (OSPF-MIB, BGP4-MIB). '
              'Not stored.'),
    json_item('item:l3', 'LinkLens: routing neighbors (JSON)', 'linklens.l3', L3_JS,
              'OSPF neighbors and BGP peers with their state. The L3 view of the LinkLens map draws them between the '
              'routers / L3 switches.', 'l3', master='linklens.l3.walk'),
    dict(json_item('item:device', 'LinkLens: device model (JSON)', 'linklens.device', DEVICE_JS,
                   'Model and software version of the device (ENTITY-MIB: the chassis; else the model at the start of '
                   'sysDescr) and the system description. LinkLens shows the model next to the host name.', 'device',
                   oids=DEVICE_OIDS), delay='1h'),
    dict(json_item('item:serial', 'LinkLens: device serial number (JSON)', 'linklens.device.serial', DEVICE_JS,
                   'Serial number of the device (ENTITY-MIB: the chassis), in an item of its own: some devices answer '
                   'the serial numbers of their transceivers slowly or not at all, and then only this item fails, '
                   'not the model. LinkLens shows it with the model.', 'device', oids=SERIAL_OIDS), delay='1h'),
]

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
        'description': 'ifHighSpeed (Mbps); ifSpeed when the port has no ifHighSpeed (no ifXTable, old '
                       'devices), or has 0 there and a speed in ifSpeed. '
                       'Chosen per port by the discovery ({#SPEEDOID}, {#SPEEDMULT}); 0 when missing, and '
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
        'description': 'ifHC%sOctets (64-bit); if%sOctets (32-bit) when the port has no Counter64 (old devices), '
                       'chosen per port by the discovery. 32-bit counters wrap in ~34 s at 1 Gbps: lower '
                       '{$LINKLENS.INTERVAL} on such hosts. A rate above 110 %% of the port speed ({#MAXBPS}, set by '
                       'the discovery) is discarded: it comes from a counter jump or two polls close together.'
                       % (mib, mib),
        'preprocessing': [walkval(macro),
                          {'type': 'CHANGE_PER_SECOND', 'parameters': ['']},
                          {'type': 'MULTIPLIER', 'parameters': ['8']},
                          {'type': 'IN_RANGE', 'parameters': ['0', '{#MAXBPS}'], 'error_handler': 'DISCARD_VALUE',
                           'error_handler_params': ''}],
        'master_item': {'key': 'linklens.walk'}, 'tags': ptags([{'tag': 'linklens', 'value': 'traffic'}]),
    })
    sp = 'last(//linklens.if.speed[{#IFINDEX}])'
    item_prototypes.append({
        'uuid': uid('ip:util:' + d), 'name': 'Port {#IFNAME}: Bandwidth utilization (%s)' % d,
        'type': 'CALCULATED', 'key': 'linklens.if.util.%s[{#IFINDEX}]' % d, 'delay': '{$LINKLENS.INTERVAL}',
        'history': '7d', 'value_type': 'FLOAT', 'units': '%',
        # 0 without a speed (ifHighSpeed 0: management ports, bonds): (sp=0) only keeps the division away from 0
        'params': '100*last(//linklens.if.%s.bps[{#IFINDEX}])*(%s>0)/(%s+(%s=0))' % (d, sp, sp, sp),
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
if template_pro:
    item_prototypes += template_pro.port_item_prototypes(uid, ptags, walkval)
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
admin_up = 'last(' + T('linklens.if.admin[{#IFINDEX}]') + ')'
ctrl = '{$LINKLENS.LINKDOWN.ENABLED:"{#IFNAME}"}'
# ifOperStatus without a link: down(2), notPresent(6: the module or transceiver was taken out), lowerLayerDown(7)
NO_LINK = '2,6,7'
# seconds a status counts as new: the triggers are evaluated when the value arrives. Shorter than any poll interval
NEW_VALUE = '5s'
trigger_prototypes = [
    {
        'uuid': uid('tp:linkdown'),
        # a port that had a link (the value before was none of the three) and has none: a change among the three (a
        # transceiver put into a port without a cable: notPresent -> down) is no new loss of the link. Only a status
        # that has just arrived counts: an unchanged one is stored once an hour, so after "no shutdown" of a port whose
        # cable was taken out the value before is still "up", and the admin status alone would raise the trigger
        'expression': (ctrl + '=1 and in(last(' + oper + '),' + NO_LINK + ')=1 and ' + admin_up + '=1'
                       ' and in(last(' + oper + ',#2),' + NO_LINK + ')=0'
                       ' and count(' + oper + ',' + NEW_VALUE + ')>0'),
        'recovery_mode': 'RECOVERY_EXPRESSION',
        # also when the port was shut down: its status then stays "down", and the shutdown can reach Zabbix one value
        # after the status
        'recovery_expression': 'in(last(' + oper + '),' + NO_LINK + ')=0 or ' + admin_up + '<>1 or ' + ctrl + '=0',
        'name': 'Port {#IFNAME}: Link down',
        'priority': 'AVERAGE', 'manual_close': 'YES',
        'description': 'The port lost its link (down, notPresent or lowerLayerDown) while its admin status is up. '
                       'Resolved when the link is back or the port is shut down. Disable per port with '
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
    # {#IFLABEL}: the name of the port, with its ifIndex when several ports have the name (Zabbix takes one graph of a
    # name per host, and would make none for the second such port)
    'uuid': uid('gp:traffic'), 'name': 'Port {#IFLABEL}: Traffic',
    'graph_items': [
        {'color': '1A7C11', 'item': {'host': TPL, 'key': 'linklens.if.in.bps[{#IFINDEX}]'}},
        {'sortorder': '1', 'color': '2774A4', 'item': {'host': TPL, 'key': 'linklens.if.out.bps[{#IFINDEX}]'}},
    ],
}]

discovery = [{
    'uuid': uid('lld:ports'), 'name': 'LinkLens: physical port discovery', 'type': 'DEPENDENT',
    'key': 'linklens.port.discovery', 'delay': '0', 'lifetime': '7d',
    'description': 'Ports of the port table (linklens.ports.live) filtered by {$LINKLENS.IFTYPE.MATCHES} / '
                   '{$LINKLENS.IFNAME.*}. Runs when the rows change (a port added, renamed or of another speed), '
                   'else once an hour.',
    'filter': {'conditions': [{'macro': '{#SHOW}', 'value': '^1$', 'formulaid': 'A'}]},
    'item_prototypes': item_prototypes,
    'trigger_prototypes': trigger_prototypes,
    'graph_prototypes': graph_prototypes,
    # The table of every poll, not linklens.ports: that item passes the table on only when it changes, and would keep
    # the rows of a new rule script from this rule for up to an hour after a template update. A discovery that ran
    # with the rows of the former script and the prototypes of the new template (an LLD macro they do not have yet)
    # is put right at the next poll.
    'master_item': {'key': 'linklens.ports.live'},
    'lld_macro_paths': [
        {'lld_macro': '{#IFINDEX}', 'path': '$.ifindex'},
        {'lld_macro': '{#IFNAME}', 'path': '$.name'},
        {'lld_macro': '{#IFLABEL}', 'path': '$.label'},
        {'lld_macro': '{#IFDESCR}', 'path': '$.descr'},
        {'lld_macro': '{#IFALIAS}', 'path': '$.alias'},
        {'lld_macro': '{#IFTYPE}', 'path': '$.type'},
        {'lld_macro': '{#SHOW}', 'path': '$.show'},
        {'lld_macro': '{#INOID}', 'path': '$.in_oid'},
        {'lld_macro': '{#OUTOID}', 'path': '$.out_oid'},
        {'lld_macro': '{#SPEEDOID}', 'path': '$.speed_oid'},
        {'lld_macro': '{#SPEEDMULT}', 'path': '$.speed_mult'},
        {'lld_macro': '{#MAXBPS}', 'path': '$.max_bps'},
    ],
    # rows with the OIDs of the per-port items (see the script); the script runs on every poll, the discovery only
    # when the rows change (a port added, renamed or of another speed) or once an hour, not on every link up / down
    'preprocessing': [{'type': 'JAVASCRIPT', 'parameters': [Lit(DISCOVERY_JS)]}, dict(UNCHANGED_1H)],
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
}, {
    'uuid': uid('lld:ciscofdb'), 'name': 'LinkLens: Cisco MAC address table (per VLAN)', 'type': 'DEPENDENT',
    'key': 'linklens.cisco.fdb.discovery', 'delay': '0', 'lifetime': '1d',
    'description': 'The MAC address table item of Cisco IOS / IOS XE, which answer BRIDGE-MIB per VLAN only '
                   '(community@VLAN): an external check, created on devices with VLANs in CISCO-VTP-MIB when '
                   '{$LINKLENS.CISCO.FDB} is 1. Needs linklens_ciscofdb.sh in the ExternalScripts directory of the '
                   'Zabbix server / proxy, and the Net-SNMP tools (snmpbulkwalk) there.',
    'master_item': {'key': 'linklens.cisco.walk'},
    'lld_macro_paths': [{'lld_macro': '{#FDBMODE}', 'path': "$['{#FDBMODE}']"}],
    'preprocessing': [{'type': 'JAVASCRIPT', 'parameters': [Lit(CISCO_FDB_DISCOVERY_JS)]}, dict(UNCHANGED_1H)],
    'item_prototypes': [{
        'uuid': uid('ip:ciscofdb'), 'name': 'LinkLens: MAC address table, per {#FDBMODE} (JSON)', 'type': 'EXTERNAL',
        'key': 'linklens_ciscofdb.sh["{HOST.CONN}","{$SNMP_COMMUNITY}","{$LINKLENS.CISCO.FDB.OPTIONS}","{#FDBMODE}"]',
        'delay': '{$LINKLENS.MAC.INTERVAL}', 'history': '{$LINKLENS.MAC.HISTORY}', 'value_type': 'TEXT', 'trends': '0',
        'timeout': '{$LINKLENS.CISCO.FDB.TIMEOUT}',
        'description': 'MAC addresses learned per port, read VLAN by VLAN (community@VLAN with SNMPv2c, the context '
                       'vlan-<ID> with SNMPv3). The same value as linklens.fdb, which is empty on these devices.',
        'preprocessing': [{'type': 'JAVASCRIPT', 'parameters': [Lit(FDB_JS)]}, dict(UNCHANGED_1H)],
        'tags': [dict(TAG_PM), {'tag': 'linklens', 'value': 'mac'}],
    }],
}]

# Every SNMP walk of the template (template 7.0-12): Zabbix 7.0 and 8.0 apply the item timeout to the whole walk[]
# (all its OIDs, every GetBulk request), not to each request, and the default SNMP timeout of 3 s is too short for the
# tables of slow devices or devices with many ports ("only partial data received, cannot retrieve OID ... timed out").
SNMP_TIMEOUT = '{$LINKLENS.SNMP.TIMEOUT}'
for it in items + discovery + [p for d in discovery for p in d.get('item_prototypes', [])]:
    if it['type'] == 'SNMP_AGENT':
        it['timeout'] = SNMP_TIMEOUT

macros = [
    ('{$LINKLENS.INTERVAL}', '1m', 'SNMP walk interval (traffic resolution). Larger = less device load.'),
    ('{$LINKLENS.HISTORY}', '90d', 'History of port/neighbor JSON (wiring change log).'),
    ('{$LINKLENS.IFTYPE.MATCHES}', '^(6|62|69|117)$', 'ifType regex of physical ports. No backslashes.'),
    ('{$LINKLENS.IFNAME.MATCHES}', '.*', 'ifName regex to include. No backslashes or quotes.'),
    # When this value changes, add the value it had to FORMER_DEFAULTS of install.sh: an installation that still has a
    # former default then gets the new one at the update, and one with a value of its own keeps it.
    ('{$LINKLENS.IFNAME.NOT_MATCHES}',
     '^(Vl[0-9]|Vlan|vlan|VLAN|Lo[0-9]|Loop|lo[0-9]|lo$|loop|Null|Nu[0-9]|Po[0-9]|Port-channel|Port-Channel'
     '|port-channel|Tunnel|Tu[0-9]|StackPort|StackSub|CPU|Bluetooth|bridge|Bridge|BRIDGE|cmif[0-9]|enif[0-9]'
     '|swif[0-9])',
     'ifName regex to exclude (Vl / Lo / lo / Nu / Tu / Po with a number: Vl10, Lo0, Nu0, Tu1, Po1, not ports named '
     '"Lobby-AP" or "Port 1"; cmif / enif / swif: internal interfaces of ZyXEL ZyNOS; BRIDGE: bridge interfaces of '
     'Yamaha RTX). No backslashes or quotes.'),
    (LLDPV2_MACRO, LLDPV2_OID,
     'LLDP-V2-MIB subtree walked by linklens.walk (lldpV2RemoteSystemsData). 1.3.6.1.2.1.1.5 (sysName, walked '
     'anyway): no LLDP-V2-MIB, for a host where its walk is slow.'),
    ('{$LINKLENS.LLDP.LOCALPORT.MODE}', 'auto',
     'lldpLocPortNum mapping: auto (name, then ifIndex) | name | ifindex'),
    ('{$LINKLENS.LINKDOWN.ENABLED}', '1', 'Link down trigger. Context per ifName is supported.'),
    ('{$LINKLENS.NBRCHANGE.ENABLED}', '1', 'LLDP neighbor change trigger.'),
    ('{$LINKLENS.UTIL.WARN}', '80', 'Bandwidth utilization warning threshold (%).'),
] + (template_pro.MACROS if template_pro else []) + [
    ('{$LINKLENS.MAC.INTERVAL}', '10m',
     'MAC address table / ARP table / IP address walk interval (devices without LLDP and the L3 view on the map).'),
    ('{$LINKLENS.MAC.HISTORY}', '7d',
     'History of the MAC address table / ARP table / IP address / port detail / routing neighbor JSON.'),
    ('{$LINKLENS.DETAIL.INTERVAL}', '10m',
     'Walk interval of the port details (link aggregation, duplex, spanning tree, PoE, MTU), optical levels, Cisco '
     'VLANs and routing neighbors.'),
    (SNMP_TIMEOUT, '15s',
     'Timeout of the SNMP walks of LinkLens (1s-600s): the time for the whole walk of an item, not for each request. '
     'Raise it on a host whose walks fail with "only partial data received ... timed out" (slow devices, many ports).'),
    ('{$LINKLENS.HALFDUPLEX.ENABLED}', '1', 'Half duplex trigger.'),
    ('{$LINKLENS.POE.ENABLED}', '1', 'PoE budget trigger.'),
    ('{$LINKLENS.POE.WARN}', '90', 'PoE budget trigger: utilization of a power source above this (%).'),
    ('{$LINKLENS.CISCO.FDB}', '0',
     'Cisco IOS / IOS XE: 1 = read the MAC address table per VLAN with the external check linklens_ciscofdb.sh '
     '(install it in ExternalScripts first).'),
    ('{$LINKLENS.CISCO.FDB.OPTIONS}', '',
     'Cisco MAC address table: Net-SNMP options instead of SNMPv2c with {$SNMP_COMMUNITY}, e.g. '
     '"-v3 -l authPriv -u user -a SHA -A pass -x AES -X pass" (no spaces inside a value), or "profile=<name>": '
     'SNMPv3 with the settings in /etc/zabbix/linklens/snmp/<name>/snmp.conf on the Zabbix server or proxy (the pass '
     'phrases are then in no macro and on no command line); "port=1161" for another port.'),
    ('{$LINKLENS.CISCO.FDB.TIMEOUT}', '60s', 'Cisco MAC address table: timeout of the external check.'),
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
                       '(SNMPv2c/v3) and builds the port management table / front-panel map / topology. '
                       'MAC address table and ARP table: devices without LLDP / CDP on the map. '
                       'IP addresses of the interfaces: L3 view (subnets and routers) of the map. '
                       'Port details (link aggregation, duplex, spanning tree, PoE, MTU, optical levels), the PoE '
                       'budget, Cisco VLANs, '
                       'OSPF / BGP neighbors with walks of their own. '
                       'Requires Zabbix 7.0+ (walk[] item).',
        'vendor': {'name': 'Kionas Inc.', 'version': '7.0-21'},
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


def dump_oids():
    """The subtrees cli/linklens_snmpdump.sh walks for a report: every OID of the SNMP items of the template, whole
    entries where the template reads some of their columns (system, ifEntry, ifXEntry, entPhysicalEntry,
    LLDP-V2-MIB), none inside another."""
    oids = set()

    def collect(node):
        if isinstance(node, dict):
            m = re.match(r'walk\[(.*)\]$', str(node.get('snmp_oid', '')))
            if m:
                oids.update(o for o in m.group(1).split(',') if not o.startswith('{#'))
            for v in node.values():
                collect(v)
        elif isinstance(node, list):
            for v in node:
                collect(v)
    collect(export)
    oids.discard(LLDPV2_MACRO)
    oids.add(LLDPV2_OID)  # (the default of the macro; walked whole below)
    whole = ['1.3.6.1.2.1.1', '1.3.6.1.2.1.2.2.1', '1.3.6.1.2.1.31.1.1.1', '1.3.6.1.2.1.47.1.1.1.1',
             '1.3.111.2.802.1.1.13.1']
    oids = {next((w for w in whole if o == w or o.startswith(w + '.')), o) for o in oids}
    inside = {o for o in oids for p in oids if o != p and o.startswith(p + '.')}
    return sorted(oids - inside, key=lambda o: [int(p) for p in o.split('.')])


dump = os.path.join(ROOT, 'cli/linklens_snmpdump.sh')
with open(dump, encoding='utf-8') as f:
    text = f.read()
begin, end = '# BEGIN OIDS (the OIDs the template reads)\nOIDS="\n', '"\n# END OIDS'
assert text.count(begin) == 1 and text.count(end) == 1, 'markers of the OID list in ' + dump
text = text[:text.index(begin) + len(begin)] + ''.join(o + '\n' for o in dump_oids()) + text[text.index(end):]
with open(dump, 'w', encoding='utf-8') as f:
    f.write(text)
print('written', dump)
