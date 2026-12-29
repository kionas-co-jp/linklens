// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
// Runs the Zabbix preprocessing script under Node, with ES5 syntax check (Duktape compatibility)
const fs = require('fs');
const acorn = require('acorn');
const src = fs.readFileSync(__dirname + '/../template/src/ports_normalize.js', 'utf8');
acorn.parse('function f(value){' + src + '\n}', {ecmaVersion: 5}); // throws on ES6 syntax
const macros = {'{$LINKLENS.IFNAME.NOT_MATCHES}': '^(Vl|Vlan|Lo|Po)'};
let body = src; for (const k in macros) body = body.split(k).join(macros[k]);
const fn = new Function('value', body);
const file = process.argv[2] || __dirname + '/sample_walk_sw1.txt';
const out = JSON.parse(fn(fs.readFileSync(file, 'utf8')));
console.log(JSON.stringify(out, null, 1));
const assert = require('assert');
const byName = Object.fromEntries(out.ports.map(p => [p.name, p]));
assert.strictEqual(out.local.chassis_id, '00:1a:2b:3c:4d:00');
assert.strictEqual(byName['Gi1/0/1'].nbrs[0].sysname, 'sw-access01');
assert.strictEqual(byName['Gi1/0/1'].nbrs[0].mgmt_ip, '192.168.0.11');
assert.strictEqual(byName['Gi1/0/1'].nbrs[0].chassis_id, '00:aa:bb:cc:dd:01');
assert.strictEqual(byName['Gi1/0/2'].nbrs[0].port_id, '00:50:56:aa:bb:cd');
assert.strictEqual(byName['Gi1/0/2'].pvid, 10);
assert.strictEqual(byName['Te1/1/1'].nbrs[0].mgmt_ip, '2001:db8:0:0:0:0:0:1');
assert.deepStrictEqual(byName['Te1/1/1'].nbrs[0].caps, ['bridge', 'router']);
assert.strictEqual(byName['Vl10'].show, 0);
assert.strictEqual(byName['Gi1/0/3'].admin, 2);
assert.strictEqual(out.ports[out.ports.length-1].name, 'Vl10');
assert.ok(byName['Gi1/0/1'].nbrs[0].sys_desc.indexOf('multi line') > 0);
assert.strictEqual(byName['Gi1/0/1'].tagged_vlans, null);  // no static VLAN table in the walk: unknown

// tagged VLANs from the static VLAN table (PortList bitmaps; bridge port 1 = MSB of the first octet)
const vlanWalk = fs.readFileSync(file, 'utf8') + [
    '.1.3.6.1.2.1.17.1.4.1.2.3 = INTEGER: 49',            // bridge port 3 = Te1/1/1
    '.1.3.6.1.2.1.17.7.1.4.5.1.1.3 = Gauge32: 1',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.1 = Hex-STRING: A0 ',     // VLAN 1: ports 1, 3 untagged
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.1 = Hex-STRING: A0 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.10 = Hex-STRING: 60 ',    // VLAN 10: port 2 untagged (PVID), port 3 tagged
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.10 = Hex-STRING: 40 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.11 = Hex-STRING: 20 ',    // VLANs 11-13: port 3 tagged -> range
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.11 = Hex-STRING: 00 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.12 = Hex-STRING: 20 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.12 = Hex-STRING: 00 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.13 = Hex-STRING: 20 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.13 = ""',
    // VLAN 20: port 1 tagged; net-snmp wraps long hex strings over several lines
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.20 = Hex-STRING: 80 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ',
    '00 00 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.20 = Hex-STRING: 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ',
    '00 00 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.30 = STRING: "@"',         // printable PortList (0x40): port 2 tagged
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.99 = Hex-STRING: 80 '      // VLAN 99 without an untagged row: port 1 tagged
].join('\n');
const vout = JSON.parse(fn(vlanWalk));
const vby = Object.fromEntries(vout.ports.map(p => [p.name, p]));
assert.strictEqual(vby['Gi1/0/1'].tagged_vlans, '20,99');
assert.strictEqual(vby['Gi1/0/2'].tagged_vlans, '30');
assert.strictEqual(vby['Te1/1/1'].tagged_vlans, '10-13');
assert.strictEqual(vby['Gi1/0/3'].tagged_vlans, null);     // not a bridge port

// A PVID that the PortLists contradict (template 7.0-17). Cisco Small Business: dot1qPvid 1 on an access port of VLAN
// 120 (no member of VLAN 1) and on a trunk with the native VLAN 99 (VLAN 1 tagged): the VLAN sent untagged. Not a PVID
// of a VLAN the port sends tagged, other than 1 (BUFFALO: PVID 10, VLAN 10 tagged, marked untagged in VLAN 1).
const pvWalk = fs.readFileSync(file, 'utf8') + [
    '.1.3.6.1.2.1.17.1.4.1.2.3 = INTEGER: 49', '.1.3.6.1.2.1.17.7.1.4.5.1.1.3 = Gauge32: 1',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.1 = Hex-STRING: 60 ', '.1.3.6.1.2.1.17.7.1.4.3.1.4.1 = Hex-STRING: 40 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.10 = Hex-STRING: 60 ', '.1.3.6.1.2.1.17.7.1.4.3.1.4.10 = Hex-STRING: 00 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.99 = Hex-STRING: 20 ', '.1.3.6.1.2.1.17.7.1.4.3.1.4.99 = Hex-STRING: 20 ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.120 = Hex-STRING: 80 ', '.1.3.6.1.2.1.17.7.1.4.3.1.4.120 = Hex-STRING: 80 '
].join('\n');
const pvBy = Object.fromEntries(JSON.parse(fn(pvWalk)).ports.map(p => [p.name, p]));
assert.deepStrictEqual([pvBy['Gi1/0/1'].pvid, pvBy['Gi1/0/1'].tagged_vlans], [120, '']);
assert.deepStrictEqual([pvBy['Te1/1/1'].pvid, pvBy['Te1/1/1'].tagged_vlans], [99, '1,10']);
assert.deepStrictEqual([pvBy['Gi1/0/2'].pvid, pvBy['Gi1/0/2'].tagged_vlans], [10, '']);
// Junos (EX with ELS): the port lists are text and the VLAN indexes are its own (template 7.0-17): no tagged VLANs nor
// names from them, the PVID still (dot1qPvid has the VLAN ID)
const jnWalk = fs.readFileSync(file, 'utf8') + [
    '.1.3.6.1.2.1.17.1.4.1.2.3 = INTEGER: 49', '.1.3.6.1.2.1.17.7.1.4.5.1.1.3 = Gauge32: 30',
    '.1.3.6.1.2.1.17.7.1.4.3.1.1.5 = STRING: "OFFICE"',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.5 = STRING: "1,2,3"', '.1.3.6.1.2.1.17.7.1.4.3.1.4.5 = STRING: "1,2"',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.6 = STRING: "3"', '.1.3.6.1.2.1.17.7.1.4.3.1.4.6 = ""'
].join('\n');
const jn = JSON.parse(fn(jnWalk)), jnBy = Object.fromEntries(jn.ports.map(p => [p.name, p]));
assert.deepStrictEqual([jnBy['Te1/1/1'].pvid, jnBy['Te1/1/1'].tagged_vlans], [30, null]);
assert.deepStrictEqual(jn.local.vlans, {});

// Comware (NEC QX-S5628GT-4X2Q): dot1qPvid indexed by the ifIndex, the link aggregations' bridge ports are not their
// ifIndexes (ifIndex 637 = bridge port 633); the PortLists stay by bridge port
const portList = (bps) => {   // PortList as net-snmp prints it: hex octets, 16 a line
    const b = new Array(Math.ceil(Math.max(...bps) / 8)).fill(0);
    for (const p of bps) b[(p - 1) >> 3] |= 0x80 >> ((p - 1) & 7);
    return b.map((x, i) => x.toString(16).padStart(2, '0').toUpperCase() + (i % 16 === 15 ? ' \n' : ' ')).join('');
};
const cwIf = (i, name, type) => [`.1.3.6.1.2.1.2.2.1.2.${i} = STRING: "${name}"`, `.1.3.6.1.2.1.2.2.1.3.${i} = INTEGER: ${type}`,
    `.1.3.6.1.2.1.31.1.1.1.1.${i} = STRING: "${name}"`];
const cwWalk = [].concat(cwIf(1, 'GigabitEthernet1/0/1', 6), cwIf(637, 'Bridge-Aggregation1', 161),
    cwIf(640, 'Bridge-Aggregation4', 161), cwIf(670, 'Bridge-Aggregation21', 161), [
    '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 1', '.1.3.6.1.2.1.17.1.4.1.2.633 = INTEGER: 637',
    '.1.3.6.1.2.1.17.1.4.1.2.637 = INTEGER: 640', '.1.3.6.1.2.1.17.1.4.1.2.654 = INTEGER: 670',
    '.1.3.6.1.2.1.17.7.1.4.5.1.1.1 = Gauge32: 50', '.1.3.6.1.2.1.17.7.1.4.5.1.1.637 = Gauge32: 1',
    '.1.3.6.1.2.1.17.7.1.4.5.1.1.640 = Gauge32: 1', '.1.3.6.1.2.1.17.7.1.4.5.1.1.670 = Gauge32: 50',
    // VLAN 50: egress bridge ports 1, 633, 637, 654, untagged 1, 654; VLAN 51: egress 633
    `.1.3.6.1.2.1.17.7.1.4.3.1.2.50 = Hex-STRING: ${portList([1, 633, 637, 654])}`,
    `.1.3.6.1.2.1.17.7.1.4.3.1.4.50 = Hex-STRING: ${portList([1, 654])}`,
    `.1.3.6.1.2.1.17.7.1.4.3.1.2.51 = Hex-STRING: ${portList([633])}`,
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.51 = Hex-STRING: 00 ']).join('\n');
const cwBy = Object.fromEntries(JSON.parse(fn(cwWalk)).ports.map(p => [p.name, p]));
assert.deepStrictEqual(['GigabitEthernet1/0/1', 'Bridge-Aggregation1', 'Bridge-Aggregation4', 'Bridge-Aggregation21']
    .map(n => [cwBy[n].pvid, cwBy[n].tagged_vlans]), [[50, ''], [1, '50-51'], [1, '50'], [50, '']]);

// quirks of real devices (LibreNMS recordings walked by Zabbix 8.0 in the test lab)
const quirkWalk = [
    '.1.3.6.1.2.1.1.5.0 = STRING: "jp-sw01"',
    '.1.3.6.1.2.1.2.2.1.2.1 = STRING: "GigabitEthernet1/0/1"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.2.2 = STRING: "GigabitEthernet1/0/2"', '.1.3.6.1.2.1.2.2.1.3.2 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.2.3 = STRING: "GigabitEthernet1/0/3"', '.1.3.6.1.2.1.2.2.1.3.3 = INTEGER: 6',
    '.1.3.6.1.2.1.31.1.1.1.1.1 = STRING: "Gi1/0/1"', '.1.3.6.1.2.1.31.1.1.1.1.2 = STRING: "Gi1/0/2"',
    '.1.3.6.1.2.1.31.1.1.1.1.3 = STRING: "Gi1/0/3"',
    // UTF-8 port description printed as Hex-STRING ("本社1F 会議室"), a description of NULs only
    '.1.3.6.1.2.1.31.1.1.1.18.1 = Hex-STRING: E6 9C AC E7 A4 BE 31 46 20 E4 BC 9A E8 AD B0 E5 ',
    'AE A4 ',
    '.1.3.6.1.2.1.31.1.1.1.18.2 = Hex-STRING: 00 00 ',
    // Alcatel-Lucent OmniSwitch: lldpLocPortNum is not an ifIndex, the locally assigned port ID is
    '.1.0.8802.1.1.2.1.3.7.1.2.2089 = INTEGER: 7', '.1.0.8802.1.1.2.1.3.7.1.3.2089 = STRING: "2"',
    '.1.0.8802.1.1.2.1.4.1.1.4.1.2089.696 = INTEGER: 4',
    '.1.0.8802.1.1.2.1.4.1.1.5.1.2089.696 = Hex-STRING: 98 DA C4 73 3A 62 ',
    '.1.0.8802.1.1.2.1.4.1.1.6.1.2089.696 = INTEGER: 5',
    '.1.0.8802.1.1.2.1.4.1.1.7.1.2089.696 = STRING: "gi1/0/6"',
    // TP-Link JetStream pads lldpRemSysName with NULs
    '.1.0.8802.1.1.2.1.4.1.1.9.1.2089.696 = Hex-STRING: 74 70 6C 69 6E 6B 2D 73 77 30 37 00 00 00 00 00 ',
    // LLDP port number 3 = ifIndex 3 (and a port ID "1" that is not used: the ifIndex match comes first)
    '.1.0.8802.1.1.2.1.3.7.1.2.3 = INTEGER: 7', '.1.0.8802.1.1.2.1.3.7.1.3.3 = STRING: "1"',
    '.1.0.8802.1.1.2.1.4.1.1.4.0.3.1 = INTEGER: 4',
    '.1.0.8802.1.1.2.1.4.1.1.5.0.3.1 = Hex-STRING: 00 11 22 33 44 55 ',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.3.1 = STRING: "受付AP-01"'
].join('\n');
const qout = JSON.parse(fn(quirkWalk));
const qby = Object.fromEntries(qout.ports.map(p => [p.name, p]));
assert.strictEqual(qby['Gi1/0/1'].alias, '本社1F 会議室');
assert.strictEqual(qby['Gi1/0/2'].alias, '');
assert.strictEqual(qout.lldp_unmapped, 0);
assert.strictEqual(qby['Gi1/0/2'].nbrs.length, 1);

// LLDP texts are chosen by whoever plugs a device in: lines of a quoted text (walk[] of Zabbix escapes " and \ in it)
// that look like rows are part of the text, never rows (no port, no neighbor, no state of another port from them)
const injWalk = [
    '.1.0.8802.1.1.2.1.4.1.1.4.0.1.1 = INTEGER: 4',
    '.1.0.8802.1.1.2.1.4.1.1.5.0.1.1 = Hex-STRING: 00 AA BB 00 01 02 ',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.1.1 = STRING: "phone \\\\"',                // text ending with a backslash: closed
    '.1.0.8802.1.1.2.1.4.1.1.10.0.1.1 = STRING: "Cisco IP Phone',
    '.1.3.6.1.2.1.31.1.1.1.18.1 = STRING: \\"INJECTED\\"',
    '.1.3.6.1.2.1.2.2.1.7.1 = INTEGER: 2',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.3.7 = Hex-STRING: 66 61 6B 65',
    '.1.0.8802.1.1.2.1.4.1.1.4.0.3.7 = INTEGER: 4',
    '.1.0.8802.1.1.2.1.4.1.1.5.0.3.7 = Hex-STRING: 00 DE AD 00 00 01',
    '.1.3.6.1.2.1.2.2.1.2.900001 = STRING: \\"ghost\\"',
    '.1.3.6.1.2.1.2.2.1.3.900001 = INTEGER: 6',
    'end \\"',                                                               // an escaped quote: still open
    '.1.0.8802.1.1.2.1.4.1.1.9.0.3.8 = STRING: "fake2"',
    'end"'
].join('\n');
const iout = JSON.parse(fn(quirkWalk + '\n' + injWalk));
const iby = Object.fromEntries(iout.ports.map(p => [p.name, p]));
assert.deepStrictEqual(iout.ports.map(p => p.ifindex), qout.ports.map(p => p.ifindex));
assert.strictEqual(iby['Gi1/0/1'].alias, '本社1F 会議室');
assert.strictEqual(iby['Gi1/0/1'].admin, qby['Gi1/0/1'].admin);
assert.deepStrictEqual(iby['Gi1/0/1'].nbrs.map(x => x.sysname), ['phone \\']);
assert.ok(iby['Gi1/0/1'].nbrs[0].sys_desc.indexOf('INJECTED') > 0);
assert.deepStrictEqual(iby['Gi1/0/3'].nbrs.map(x => x.chassis_id), qby['Gi1/0/3'].nbrs.map(x => x.chassis_id));
// UTF-8 cut inside its last character, or with a line break: the text without it, not the bytes
const cutWalk = quirkWalk + '\n' + [
    '.1.3.6.1.2.1.31.1.1.1.18.3 = Hex-STRING: E6 97 A5 E6 9C AC E8 AA ',          // 日本 + 2 bytes of 語
    '.1.0.8802.1.1.2.1.4.1.1.10.1.2089.696 = Hex-STRING: E6 97 A5 0D 0A E6 9C AC ',
    '.1.0.8802.1.1.2.1.4.1.1.8.1.2089.696 = Hex-STRING: 41 42 E8 AA ',             // no whole character: bytes
    // the same neighbor under two time marks: once
    '.1.0.8802.1.1.2.1.4.1.1.4.900.3.1 = INTEGER: 4',
    '.1.0.8802.1.1.2.1.4.1.1.5.900.3.1 = Hex-STRING: 00 11 22 33 44 55 ',
    '.1.0.8802.1.1.2.1.4.1.1.9.900.3.1 = STRING: "受付AP-01"'
].join('\n');
const uout = JSON.parse(fn(cutWalk));
const uby = Object.fromEntries(uout.ports.map(p => [p.name, p]));
assert.strictEqual(uby['Gi1/0/3'].alias, '日本');
assert.strictEqual(uby['Gi1/0/2'].nbrs[0].sys_desc, '日 本');
assert.strictEqual(uby['Gi1/0/2'].nbrs[0].port_desc, '41:42:e8:aa');
assert.strictEqual(uby['Gi1/0/3'].nbrs.length, 1);
assert.strictEqual(qby['Gi1/0/2'].nbrs[0].sysname, 'tplink-sw07');
assert.strictEqual(qby['Gi1/0/2'].nbrs[0].chassis_id, '98:da:c4:73:3a:62');
assert.strictEqual(qby['Gi1/0/3'].nbrs[0].sysname, '受付AP-01');
assert.strictEqual(qby['Gi1/0/1'].nbrs.length, 0);

// NX-OS: MAC port ID shared by a port-channel and its member; Cisco IE1000: LLDP port 1 is not ifIndex 1 (VLAN 1)
const macWalk = [
    '.1.3.6.1.2.1.2.2.1.2.1 = STRING: "VLAN    1"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 135',
    '.1.3.6.1.2.1.2.2.1.2.369098752 = STRING: "port-channel1"', '.1.3.6.1.2.1.2.2.1.3.369098752 = INTEGER: 53',
    '.1.3.6.1.2.1.2.2.1.6.369098752 = Hex-STRING: 8C 60 4F 19 16 28 ',
    '.1.3.6.1.2.1.2.2.1.2.436207616 = STRING: "Ethernet1/1"', '.1.3.6.1.2.1.2.2.1.3.436207616 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.6.436207616 = Hex-STRING: 8C 60 4F 19 16 28 ',
    '.1.0.8802.1.1.2.1.3.7.1.2.436207616 = INTEGER: 3',
    '.1.0.8802.1.1.2.1.3.7.1.3.436207616 = STRING: "8c:60:4f:19:16:28"',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.436207616.1 = STRING: "h3c-1"',
    '.1.0.8802.1.1.2.1.3.7.1.2.1 = INTEGER: 7', '.1.0.8802.1.1.2.1.3.7.1.3.1 = STRING: "front1"',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.1.1 = STRING: "plc-01"'
].join('\n');
const mout = JSON.parse(fn(macWalk));
const mby = Object.fromEntries(mout.ports.map(p => [p.name, p]));
assert.deepStrictEqual(mby['Ethernet1/1'].nbrs.map(n => n.sysname), ['h3c-1']);
assert.strictEqual(mby['port-channel1'].nbrs.length, 0);
assert.strictEqual(mby['VLAN    1'].nbrs.length, 0);
assert.strictEqual(mout.lldp_unmapped, 1);

// LLDP-V2-MIB only (AlaxalA AX2300S / NEC IP8800): remote table indexed by timeMark.ifIndex.destMacIndex.remIndex
const v2Base = [
    '.1.3.6.1.2.1.1.5.0 = STRING: "ax-sw01"',
    '.1.3.6.1.2.1.2.2.1.2.1 = STRING: "gigabitethernet 1/0/1"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.2.2 = STRING: "gigabitethernet 1/0/2"', '.1.3.6.1.2.1.2.2.1.3.2 = INTEGER: 6',
    '.1.3.111.2.802.1.1.13.1.3.1.0 = INTEGER: 4',
    '.1.3.111.2.802.1.1.13.1.3.2.0 = Hex-STRING: 00 12 E2 00 00 01 ',
    '.1.3.111.2.802.1.1.13.1.3.3.0 = STRING: "ax-sw01.example.jp"',
    // neighbor on ifIndex 2, seen by the nearest bridge agent (1) and the nearest customer bridge agent (3)
    '.1.3.111.2.802.1.1.13.1.4.1.1.5.0.2.1.1 = INTEGER: 4',
    '.1.3.111.2.802.1.1.13.1.4.1.1.6.0.2.1.1 = Hex-STRING: 00 1A 00 00 01 00 ',
    '.1.3.111.2.802.1.1.13.1.4.1.1.7.0.2.1.1 = INTEGER: 5',
    '.1.3.111.2.802.1.1.13.1.4.1.1.8.0.2.1.1 = STRING: "Gi1/0/5"',
    '.1.3.111.2.802.1.1.13.1.4.1.1.9.0.2.1.1 = STRING: "GigabitEthernet1/0/5"',
    '.1.3.111.2.802.1.1.13.1.4.1.1.10.0.2.1.1 = STRING: "core-sw01"',
    '.1.3.111.2.802.1.1.13.1.4.1.1.13.0.2.1.1 = Hex-STRING: 28 00 ',
    '.1.3.111.2.802.1.1.13.1.4.1.1.5.0.2.3.2 = INTEGER: 4',
    '.1.3.111.2.802.1.1.13.1.4.1.1.6.0.2.3.2 = Hex-STRING: 00 1A 00 00 01 00 ',
    '.1.3.111.2.802.1.1.13.1.4.1.1.7.0.2.3.2 = INTEGER: 5',
    '.1.3.111.2.802.1.1.13.1.4.1.1.8.0.2.3.2 = STRING: "Gi1/0/5"',
    '.1.3.111.2.802.1.1.13.1.4.1.1.10.0.2.3.2 = STRING: "core-sw01"',
    '.1.3.111.2.802.1.1.13.1.4.2.1.3.0.2.1.1.1.4.10.0.0.1 = INTEGER: 2',
    // neighbor on an ifIndex the device does not list
    '.1.3.111.2.802.1.1.13.1.4.1.1.10.0.9.1.1 = STRING: "ghost"'
];
const v2out = JSON.parse(fn(v2Base.join('\n')));
const v2by = Object.fromEntries(v2out.ports.map(p => [p.ifindex, p]));
assert.strictEqual(v2out.local.chassis_id, '00:12:e2:00:00:01');
assert.strictEqual(v2out.local.sysname, 'ax-sw01.example.jp');
assert.strictEqual(v2by[2].nbrs.length, 1);
assert.deepStrictEqual([v2by[2].nbrs[0].sysname, v2by[2].nbrs[0].port_id, v2by[2].nbrs[0].port_desc,
    v2by[2].nbrs[0].chassis_id, v2by[2].nbrs[0].mgmt_ip], ['core-sw01', 'Gi1/0/5', 'GigabitEthernet1/0/5',
    '00:1a:00:00:01:00', '10.0.0.1']);
assert.deepStrictEqual(v2by[2].nbrs[0].caps, ['bridge', 'router']);
assert.strictEqual(v2by[1].nbrs.length, 0);
assert.strictEqual(v2out.lldp_unmapped, 1);
// management address 0.0.0.0 (a server's network card, NEC QX: LLDP-MIB and LLDP-V2-MIB): none, another one first
const MGMT = '.1.3.111.2.802.1.1.13.1.4.2.1.3.0.2.1.1.1.4.10.0.0.1 = INTEGER: 2';
const v2Zero = (rows) => JSON.parse(fn(v2Base.filter((l) => l !== MGMT).concat(rows).join('\n'))).ports
    .find((p) => p.ifindex === 2).nbrs[0].mgmt_ip;
assert.strictEqual(v2Zero(['.1.3.111.2.802.1.1.13.1.4.2.1.3.0.2.1.1.1.4.0.0.0.0 = INTEGER: 2']), '');
assert.strictEqual(v2Zero(['.1.3.111.2.802.1.1.13.1.4.2.1.3.0.2.1.1.1.4.0.0.0.0 = INTEGER: 2',
    '.1.3.111.2.802.1.1.13.1.4.2.1.3.0.2.1.1.1.4.10.0.0.2 = INTEGER: 2']), '10.0.0.2');
// a device with both MIBs: LLDP-MIB wins, the LLDP-V2-MIB rows add nothing
const both = JSON.parse(fn(v2Base.concat([
    '.1.0.8802.1.1.2.1.3.2.0 = Hex-STRING: 00 12 E2 00 00 02 ', '.1.0.8802.1.1.2.1.3.1.0 = INTEGER: 4',
    '.1.0.8802.1.1.2.1.3.7.1.2.1 = INTEGER: 7', '.1.0.8802.1.1.2.1.3.7.1.3.1 = STRING: "1"',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.1.1 = STRING: "v1-neighbor"'
]).join('\n')));
const bby = Object.fromEntries(both.ports.map(p => [p.ifindex, p]));
assert.deepStrictEqual(bby[1].nbrs.map(n => n.sysname), ['v1-neighbor']);
assert.strictEqual(bby[2].nbrs.length, 0);
assert.strictEqual(both.local.chassis_id, '00:12:e2:00:00:02');

// CDP (CISCO-CDP-MIB cdpCacheTable, index ifIndex.deviceIndex): Cisco IOS with LLDP off
const cdpWalk = [
    '.1.3.6.1.2.1.1.5.0 = STRING: "c2960-01"',
    '.1.3.6.1.2.1.2.2.1.2.10101 = STRING: "GigabitEthernet0/1"', '.1.3.6.1.2.1.2.2.1.3.10101 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.2.10102 = STRING: "GigabitEthernet0/2"', '.1.3.6.1.2.1.2.2.1.3.10102 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.2.10103 = STRING: "GigabitEthernet0/3"', '.1.3.6.1.2.1.2.2.1.3.10103 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.2.10104 = STRING: "GigabitEthernet0/4"', '.1.3.6.1.2.1.2.2.1.3.10104 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.2.1 = STRING: "Vlan1"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 53',
    '.1.3.6.1.2.1.31.1.1.1.1.10101 = STRING: "Gi0/1"', '.1.3.6.1.2.1.31.1.1.1.1.10102 = STRING: "Gi0/2"',
    '.1.3.6.1.2.1.31.1.1.1.1.10103 = STRING: "Gi0/3"', '.1.3.6.1.2.1.31.1.1.1.1.10104 = STRING: "Gi0/4"',
    // Gi0/1: an L3 switch (NX-OS device ID with the serial number), IPv4 address as Hex-STRING
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.3.10101.1 = INTEGER: 1',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.4.10101.1 = Hex-STRING: 0A 00 00 01 ',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.5.10101.1 = STRING: "Cisco Nexus Operating System (NX-OS) Software, Version 9.3(8)',
    'TAC support: http://www.cisco.com/tac"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.6.10101.1 = STRING: "core-sw01.example.local(FDO21120U8N)"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.7.10101.1 = STRING: "Ethernet1/12"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.8.10101.1 = STRING: "N9K-C93180YC-EX"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.9.10101.1 = Hex-STRING: 00 00 02 29 ',
    // Gi0/2: IP phone (Host + Phone), address with a MIB display hint
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.3.10102.3 = INTEGER: ip(1)',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.4.10102.3 = STRING: a:0:14:33',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.6.10102.3 = STRING: "SEP001122334455"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.7.10102.3 = STRING: "Port 1"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.8.10102.3 = STRING: "Cisco IP Phone 8841"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.9.10102.3 = Hex-STRING: 00 00 04 90 ',
    // Gi0/3: an AP seen by LLDP and CDP: once
    '.1.0.8802.1.1.2.1.3.7.1.2.10103 = INTEGER: 5', '.1.0.8802.1.1.2.1.3.7.1.3.10103 = STRING: "Gi0/3"',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.10103.1 = STRING: "ap-1f-01.example.local"',
    '.1.0.8802.1.1.2.1.4.1.1.7.0.10103.1 = STRING: "Gi0"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.6.10103.2 = STRING: "ap-1f-01"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.7.10103.2 = STRING: "GigabitEthernet0"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.8.10103.2 = STRING: "cisco AIR-AP2802I-Q-K9"',
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.9.10103.2 = Hex-STRING: 00 00 00 03 ',  // Router, Trans-Bridge
    // a CDP neighbor on an ifIndex the device does not list: left out
    '.1.3.6.1.4.1.9.9.23.1.2.1.1.6.99999.1 = STRING: "ghost"'
].join('\n');
const cout = JSON.parse(fn(cdpWalk));
const cby = Object.fromEntries(cout.ports.map(p => [p.name, p]));
const c1 = cby['Gi0/1'].nbrs[0];
assert.deepStrictEqual([c1.sysname, c1.port_id, c1.mgmt_ip, c1.sys_desc, c1.proto, c1.chassis_id],
    ['core-sw01.example.local', 'Ethernet1/12', '10.0.0.1', 'N9K-C93180YC-EX', 'cdp', '']);
assert.deepStrictEqual(c1.caps, ['router', 'bridge']);
assert.strictEqual(cby['Gi0/1'].nbr_label, 'core-sw01.example.local (Ethernet1/12)');
const c2 = cby['Gi0/2'].nbrs[0];
assert.deepStrictEqual([c2.sysname, c2.port_id, c2.mgmt_ip], ['SEP001122334455', 'Port 1', '10.0.20.51']);
assert.deepStrictEqual(c2.caps, ['phone']);
assert.deepStrictEqual(cby['Gi0/3'].nbrs.map(n => [n.sysname, n.proto || 'lldp']), [['ap-1f-01.example.local', 'lldp']]);
assert.strictEqual(cby['Gi0/4'].nbrs.length, 0);
assert.strictEqual(cout.lldp_unmapped, 0);
// the AP by CDP alone: wireless AP from its platform
const ap = JSON.parse(fn(cdpWalk.split('\n').filter(l => !/1\.0\.8802/.test(l)).join('\n')));
const apn = ap.ports.find(p => p.name === 'Gi0/3').nbrs[0];
assert.deepStrictEqual([apn.sysname, apn.caps], ['ap-1f-01', ['router', 'bridge', 'wlan']]);

// ifSpeed at its maximum (4294967295 = "see ifHighSpeed") on a device without ifXTable: speed unknown (Ubiquiti UniFi)
const spWalk = [
    '.1.3.6.1.2.1.2.2.1.2.1 = STRING: "eth0"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.5.1 = Gauge32: 4294967295',
    '.1.3.6.1.2.1.2.2.1.2.2 = STRING: "eth1"', '.1.3.6.1.2.1.2.2.1.3.2 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.5.2 = Gauge32: 100000000',
    '.1.3.6.1.2.1.2.2.1.2.3 = STRING: "eth2"', '.1.3.6.1.2.1.2.2.1.3.3 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.5.3 = Gauge32: 4294967295', '.1.3.6.1.2.1.31.1.1.1.15.3 = Gauge32: 10000'
].join('\n');
const sby = Object.fromEntries(JSON.parse(fn(spWalk)).ports.map(p => [p.name, p]));
assert.deepStrictEqual([sby.eth0.speed, sby.eth0.hs], [0, 0]);
assert.deepStrictEqual([sby.eth1.speed, sby.eth1.hs], [100, 0]);
assert.deepStrictEqual([sby.eth2.speed, sby.eth2.hs], [10000, 1]);

// Aruba CX: a neighbor on the separate management port (lldpLocPortNum 4000, port ID "mgmt", not in IF-MIB) is not
// counted as unmapped; another port LLDP knows but IF-MIB does not still is
const oobWalk = [
    '.1.3.6.1.2.1.2.2.1.2.1 = STRING: "1/1/1"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 6',
    '.1.0.8802.1.1.2.1.3.7.1.2.4000 = INTEGER: 5', '.1.0.8802.1.1.2.1.3.7.1.3.4000 = STRING: "mgmt"',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.4000.1 = STRING: "oob-sw01"',
    '.1.0.8802.1.1.2.1.3.7.1.2.1 = INTEGER: 5', '.1.0.8802.1.1.2.1.3.7.1.3.1 = STRING: "1/1/1"',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.1.1 = STRING: "core-sw01"'
];
const oout = JSON.parse(fn(oobWalk.join('\n')));
assert.strictEqual(oout.lldp_unmapped, 0);
assert.deepStrictEqual(oout.ports.map(p => p.nbrs.map(n => n.sysname)), [['core-sw01']]);
assert.strictEqual(JSON.parse(fn(oobWalk.concat([
    '.1.0.8802.1.1.2.1.3.7.1.2.77 = INTEGER: 5', '.1.0.8802.1.1.2.1.3.7.1.3.77 = STRING: "1/1/9"',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.77.1 = STRING: "lost"']).join('\n'))).lldp_unmapped, 1);

// Allied Telesis AlliedWare Plus (x530L, as net-snmp / Zabbix print it): the LLDP capabilities in one octet, printed as
// text when it is printable (" " 0x20 bridge, "(" 0x28 bridge and router); PVID 0 on a trunk without a native VLAN
// is none, its tagged VLANs stay
const awIf = (i, name) => [`.1.3.6.1.2.1.2.2.1.2.${i} = STRING: "${name}"`, `.1.3.6.1.2.1.2.2.1.3.${i} = INTEGER: 6`,
    `.1.3.6.1.2.1.31.1.1.1.1.${i} = STRING: "${name}"`];
const awRem = (port, rem, name, caps) => [`.1.0.8802.1.1.2.1.4.1.1.9.8294.${port}.${rem} = STRING: "${name}"`,
    `.1.0.8802.1.1.2.1.4.1.1.12.8294.${port}.${rem} = ${caps}`];
const awWalk = [].concat(awIf(5006, 'port1.0.6'), awIf(5025, 'port1.0.25'), awIf(5026, 'port1.0.26'),
    ['.1.0.8802.1.1.2.1.3.7.1.2.6 = INTEGER: 5', '.1.0.8802.1.1.2.1.3.7.1.3.6 = STRING: "port1.0.6"',
        '.1.0.8802.1.1.2.1.3.7.1.2.25 = INTEGER: 5', '.1.0.8802.1.1.2.1.3.7.1.3.25 = STRING: "port1.0.25"',
        '.1.0.8802.1.1.2.1.3.7.1.2.26 = INTEGER: 5', '.1.0.8802.1.1.2.1.3.7.1.3.26 = STRING: "port1.0.26"'],
    awRem(6, 1, 'edge-sw81', 'STRING: " "'), awRem(25, 2, 'core-sw00', 'STRING: "("'), awRem(26, 3, 'core-sw00', 'STRING: ""'),
    ['.1.3.6.1.2.1.17.1.4.1.2.6 = INTEGER: 5006', '.1.3.6.1.2.1.17.1.4.1.2.25 = INTEGER: 5025',
        '.1.3.6.1.2.1.17.7.1.4.5.1.1.6 = Gauge32: 78', '.1.3.6.1.2.1.17.7.1.4.5.1.1.25 = Gauge32: 0',
        '.1.3.6.1.2.1.17.7.1.4.3.1.2.57 = Hex-STRING: 00 00 00 80', '.1.3.6.1.2.1.17.7.1.4.3.1.4.57 = Hex-STRING: 00 00 00 00',
        '.1.3.6.1.2.1.17.7.1.4.3.1.2.78 = Hex-STRING: 04 00 00 80', '.1.3.6.1.2.1.17.7.1.4.3.1.4.78 = Hex-STRING: 04 00 00 00']);
const awBy = Object.fromEntries(JSON.parse(fn(awWalk.join('\n'))).ports.map(p => [p.name, p]));
assert.deepStrictEqual(['port1.0.6', 'port1.0.25', 'port1.0.26'].map(n => awBy[n].nbrs.map(x => x.caps)),
    [[['bridge']], [['bridge', 'router']], [[]]]);
assert.deepStrictEqual([awBy['port1.0.6'].pvid, awBy['port1.0.6'].tagged_vlans], [78, '']);
assert.deepStrictEqual([awBy['port1.0.25'].pvid, awBy['port1.0.25'].tagged_vlans], [null, '57,78']);

// the template's default {$LINKLENS.IFNAME.NOT_MATCHES}: ZyXEL ZyNOS internal interfaces are not front panel ports
// (enet0 is: the management port of MGS3712, enet1.. the uplinks of IES-5000), nor the bridge interfaces of Yamaha RTX
// (BRIDGE1, ifType 6; LAN1.. are), nor port channels (Po1, Port-Channel1), but ports named "Port 1" (Buffalo) are
const tpl = fs.readFileSync(__dirname + '/../template/linklens_lldp_snmp.yaml', 'utf8');
const notDefault = tpl.match(/macro: '\{\$LINKLENS\.IFNAME\.NOT_MATCHES\}'\n\s+value: '?([^'\n]+)/)[1];
const fnDefault = new Function('value', src.split('{$LINKLENS.IFNAME.NOT_MATCHES}').join(notDefault));
const zyn = ['cmif0', 'enif0', 'swif0', 'enet0', 'swp00', 'GigabitEthernet1', 'Vlan1', 'BRIDGE1', 'LAN1',
    'Po1', 'Port-Channel1', 'Port-channel2', 'Port 1'].map((n, i) =>
    '.1.3.6.1.2.1.2.2.1.2.' + (i + 1) + ' = STRING: "' + n + '"\n.1.3.6.1.2.1.2.2.1.3.' + (i + 1) + ' = INTEGER: 6').join('\n');
assert.deepStrictEqual(JSON.parse(fnDefault(zyn)).ports.filter(p => p.show).map(p => p.name).sort(), ['GigabitEthernet1', 'LAN1', 'Port 1', 'enet0', 'swp00']);
// the short names of virtual interfaces (Lo0, Nu0, Tu1, Vl10, lo) only with a number or alone: a port named by its
// place ("Lobby-AP", "Local Area Connection - eth0") is a front panel port
const shownOf = (names) => {
    const walk = names.map((n, i) => '.1.3.6.1.2.1.2.2.1.2.' + (i + 1) + ' = STRING: "' + n + '"\n.1.3.6.1.2.1.2.2.1.3.'
        + (i + 1) + ' = INTEGER: 6').join('\n');
    return JSON.parse(fnDefault(walk)).ports.filter(p => p.show).map(p => p.name).sort();
};
assert.deepStrictEqual(shownOf(['Lo0', 'Loopback0', 'LoopBack0', 'lo', 'lo0', 'loopback0', 'Nu0', 'Null0', 'Tu1',
    'Tunnel1', 'Vl10', 'Vlan10', 'vlan10', 'VLAN-IF1']), []);
assert.deepStrictEqual(shownOf(['Lobby-AP', 'Local Area Connection - eth0', 'lobby', 'Nurse-station', 'Tuesday', 'Vl-x']),
    ['Lobby-AP', 'Local Area Connection - eth0', 'Nurse-station', 'Tuesday', 'Vl-x', 'lobby']);

// the "Link down" trigger: a port that was not down goes to down, notPresent or lowerLayerDown; closed when the port is
// no longer in one of the three, or was shut down. Only a value that has just come in raises it: after "no shutdown" of
// a port without a cable, the value before may be the "up" of the time before the shutdown
const linkDown = tpl.match(/- uuid: [0-9a-f]+\n\s+expression: '([^\n]+)'\n\s+recovery_mode: RECOVERY_EXPRESSION\n\s+recovery_expression: '?([^\n]+?)'?\n\s+name: 'Port \{#IFNAME\}: Link down'/);
const OPER = 'last(/LinkLens LLDP by SNMP/linklens.if.oper[{#IFINDEX}]';
const ADMIN = 'last(/LinkLens LLDP by SNMP/linklens.if.admin[{#IFINDEX}])';
assert.strictEqual(linkDown[1].replace(/''/g, "'"), '{$LINKLENS.LINKDOWN.ENABLED:"{#IFNAME}"}=1 and in(' + OPER + '),2,6,7)=1 and '
    + ADMIN + '=1 and in(' + OPER + ',#2),2,6,7)=0 and count(/LinkLens LLDP by SNMP/linklens.if.oper[{#IFINDEX}],5s)>0');
assert.strictEqual(linkDown[2].replace(/''/g, "'"), 'in(' + OPER + '),2,6,7)=0 or ' + ADMIN + '<>1 or {$LINKLENS.LINKDOWN.ENABLED:"{#IFNAME}"}=0');

// Buffalo BS series (BS-MS2008P): ifName is the name set on the port ("Port N" until changed), the SFP+ port is
// fibreChannel(56): shown as "Port N" in order, with the name set as description
const bufIf = [['Port 1', '2.5 Gigabit Ethernet Interface 1', 117], ['CCTV', '2.5 Gigabit Ethernet Interface 2', 117],
    ['LAB-SW-01', '10 Gigabit Ethernet Interface 3', 117], ['Port 4', '10 Gigabit Fibre Channel Interface 4', 56]];
const bufWalk = (rows) => rows.map(([n, d, t], i) => ['.1.3.6.1.2.1.31.1.1.1.1.' + (i + 1) + ' = STRING: "' + n + '"',
    '.1.3.6.1.2.1.2.2.1.2.' + (i + 1) + ' = STRING: "' + d + '"', '.1.3.6.1.2.1.2.2.1.3.' + (i + 1) + ' = INTEGER: ' + t].join('\n')).join('\n');
const buf = JSON.parse(fnDefault(bufWalk(bufIf))).ports;
assert.deepStrictEqual(buf.map(p => [p.name, p.alias, p.show]),
    [['Port 1', '', 1], ['Port 2', 'CCTV', 1], ['Port 3', 'LAB-SW-01', 1], ['Port 4', '', 1]]);
// not without a port named "Port N": ifName kept, fibreChannel not a front panel port
const other = JSON.parse(fnDefault(bufWalk(bufIf.slice(1, 3).concat([['SFP', bufIf[3][1], 56]])))).ports;
assert.deepStrictEqual(other.map(p => [p.name, p.show]), [['CCTV', 1], ['LAB-SW-01', 1], ['SFP', 0]]);

// a local port named after a property of every object ("constructor", "__proto__"): not taken for a port of its own
const protoWalk = ['.1.3.6.1.2.1.31.1.1.1.1.1 = STRING: "Gi1"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 6',
    '.1.0.8802.1.1.2.1.3.7.1.4.5 = STRING: "Constructor"', '.1.0.8802.1.1.2.1.3.7.1.3.5 = STRING: "__proto__"',
    '.1.0.8802.1.1.2.1.4.1.1.4.0.5.1 = INTEGER: 4', '.1.0.8802.1.1.2.1.4.1.1.5.0.5.1 = Hex-STRING: 00 11 22 33 44 55',
    '.1.0.8802.1.1.2.1.4.1.1.9.0.5.1 = STRING: "nbr"'].join('\n');
const proto = JSON.parse(fnDefault(protoWalk));
assert.deepStrictEqual(proto.ports.map(p => [p.name, p.nbrs.length]), [['Gi1', 0]]);

// ---- texts and octets as Zabbix gives them
const ifRows = (i, extra) => [`.1.3.6.1.2.1.2.2.1.2.${i} = STRING: "Gi${i}"`, `.1.3.6.1.2.1.2.2.1.3.${i} = INTEGER: 6`,
    `.1.3.6.1.2.1.2.2.1.8.${i} = INTEGER: 1`].concat(extra || []);
const REM = '.1.0.8802.1.1.2.1.4.1.1.', CDPC = '.1.3.6.1.4.1.9.9.23.1.2.1.1.';
const portsOf = (rows) => Object.fromEntries(JSON.parse(fn(rows.join('\n'))).ports.map(p => [p.name, p]));
// a text cut where a character above U+FFFF (a surrogate pair) is: the character is left out whole (Zabbix refuses a
// result with half of one). Hex-STRING: 159 x "A", U+1F600, "abc", NUL
const pairHex = 'Hex-STRING: ' + Array(159).fill('41').concat(['F0', '9F', '98', '80', '61', '62', '63', '00']).join(' ');
const cutBy = portsOf(ifRows(1).concat(ifRows(2), [REM + '9.0.1.1 = STRING: "a"', REM + '7.0.1.1 = STRING: "p"',
    REM + '10.0.1.1 = ' + pairHex, CDPC + '6.2.1 = STRING: "b"', CDPC + '7.2.1 = STRING: "p"', CDPC + '8.2.1 = ' + pairHex]));
for (const p of [cutBy.Gi1, cutBy.Gi2]) assert.strictEqual(p.nbrs[0].sys_desc, 'A'.repeat(159) + '...');
// a character above U+FFFF in a neighbor's name is kept (in Duktape one character, given to Zabbix as a pair)
const wide = portsOf(ifRows(1).concat([REM + '9.0.1.1 = STRING: "pc\u{E0100}"', REM + '7.0.1.1 = STRING: "p\u{1F600}"']));
assert.deepStrictEqual([wide.Gi1.nbrs[0].sysname, wide.Gi1.nbrs[0].port_id, wide.Gi1.nbr_label],
    ['pc\u{E0100}', 'p\u{1F600}', 'pc\u{E0100} (p\u{1F600})']);
// a CR alone or U+2028 in a text is no line end: the row is read, the rows before it stay as they are
const crBy = portsOf(ifRows(1).concat(ifRows(2, ['.1.3.6.1.2.1.31.1.1.1.18.2 = STRING: "a\rb 2"']),
    [REM + '9.0.1.1 = STRING: "core-sw01"', REM + '7.0.1.1 = STRING: "Te1"', REM + '9.0.2.1 = STRING: "x\ry 999"',
        REM + '7.0.2.1 = STRING: "p\u2028 7"']));
assert.deepStrictEqual([crBy.Gi1.nbrs[0].sysname, crBy.Gi2.nbrs[0].sysname, crBy.Gi2.nbrs[0].port_id],
    ['core-sw01', 'x\ry 999', 'p\u2028 7']);
assert.deepStrictEqual([crBy.Gi2.oper, crBy.Gi2.alias], [1, 'a\rb 2']);
// octets that are valid UTF-8 come as text from Zabbix 7.0: the CDP address 10.200.130.50 (0A C8 82 32) as three
// characters, the PortList C2 80 (bridge ports 1, 2, 7, 9) as one; an address of printable octets as Hex-STRING
const cdpIp = (addr) => portsOf(ifRows(1).concat([CDPC + '3.1.1 = INTEGER: 1', CDPC + '6.1.1 = STRING: "ap01"',
    CDPC + '7.1.1 = STRING: "Gi0"', CDPC + '4.1.1 = ' + addr])).Gi1.nbrs[0].mgmt_ip;
assert.strictEqual(cdpIp('Hex-STRING: 0A C8 82 32 '), '10.200.130.50');
assert.strictEqual(cdpIp('STRING: "\n\u02022"'), '10.200.130.50');
assert.strictEqual(cdpIp('Hex-STRING: 41 42 43 44 '), '65.66.67.68');
assert.strictEqual(cdpIp('STRING: "ABCD"'), '65.66.67.68');
// a device that LLDP and CDP both show on a port is one neighbor: the same name without what follows in parentheses
// on its last line (NX-OS adds the serial number to the CDP device ID), the domain, case and spaces
const bothRows = (lldpName, cdpId) => ifRows(1).concat([REM + '9.0.1.1 = STRING: "' + lldpName + '"',
    REM + '7.0.1.1 = STRING: "p"', CDPC + '6.1.1 = STRING: "' + cdpId + '"', CDPC + '7.1.1 = STRING: "q"']);
for (const [lldpName, cdpId, names] of [
    ['core-sw01', 'core-sw01.example.local(FDO21120U8N)', 1], ['Core-SW01.example.local', 'core-sw01', 1],
    ['Core SW01 (rack 3)', 'coresw01', 1], ['sw(a)(b)', 'sw', 1], ['sw(a(b)', 'sw', 1], ['sw(a) ', 'sw', 1],
    ['sw', 'sw(a)(b)', 1], ['sw', 'sw (FDO1) ', 1], ['sw(a', 'sw', 2], ['sw(a)x', 'sw', 2], ['sw(a\nb)', 'sw', 2],
    ['sw2', 'sw', 2], ['sw', 'sw2(FDO1)', 2]]) {
    assert.strictEqual(portsOf(bothRows(lldpName, cdpId)).Gi1.nbrs.length, names, JSON.stringify([lldpName, cdpId]));
}
assert.deepStrictEqual(['sw(a)(b)', 'sw (FDO1) ', 'sw(a(b)', 'sw(a', 'a)(b'].map((id) => portsOf(bothRows('other', id)).Gi1.nbrs.find((n) => n.proto === 'cdp').sysname),
    ['sw(a)', 'sw', 'sw', 'sw(a', 'a)(b']);
// or the same management address, whatever the names
const addrRows = bothRows('ap-1f-01', 'AP70F3.5A12.3456').concat([REM.replace('4.1.1.', '4.2.1.3.') + '0.1.1.1.4.10.0.0.9 = INTEGER: 2',
    CDPC + '3.1.1 = INTEGER: 1', CDPC + '4.1.1 = Hex-STRING: 0A 00 00 09 ']);
assert.deepStrictEqual(portsOf(addrRows).Gi1.nbrs.map((n) => [n.sysname, n.mgmt_ip]), [['ap-1f-01', '10.0.0.9']]);
// A port that many device IDs were sent to (the switch keeps a CDP entry for each): the first 32 are kept, the others
// counted, and 1,000 IDs of 255 characters are read in a small part of the 10 seconds Zabbix gives a script, whatever
// they are made of (FLOOD_MS_MAX: the script takes about 5 ms here and 40 ms in Duktape; comparing every entry with
// every neighbor kept, with an expression that starts again at every "(", took 2.7 s here and 22 s in Duktape)
const FLOOD_MS_MAX = 500;
for (const tail of ['('.repeat(251), '()'.repeat(125) + 'x', '('.repeat(250) + ')']) {
    const floodRows = ifRows(1).concat(...Array.from({length: 1000}, (_, i) => [
        `${CDPC}6.1.${i + 1} = STRING: "${String(i).padStart(4, '0')}${tail}"`, `${CDPC}7.1.${i + 1} = STRING: "Gi0/1"`]));
    const floodStart = process.hrtime.bigint();
    const flood = portsOf(floodRows).Gi1;
    const floodMs = Number(process.hrtime.bigint() - floodStart) / 1e6;
    assert.deepStrictEqual([flood.nbrs.length, flood.nbrs_more, flood.nbrs[31].sysname.substring(0, 4)], [32, 968, '0031']);
    assert.ok(floodMs < FLOOD_MS_MAX, '1,000 CDP entries on a port: ' + Math.round(floodMs) + ' ms');
}
// the entries above the 32 that are a neighbor already kept are not counted
const again = ifRows(1).concat(...Array.from({length: 40}, (_, i) => [`${CDPC}6.1.${i + 1} = STRING: "sw${i}"`,
    `${CDPC}7.1.${i + 1} = STRING: "p"`]), [CDPC + '6.1.41 = STRING: "SW5.example.com(FDO1)"', CDPC + '7.1.41 = STRING: "p"']);
assert.deepStrictEqual([portsOf(again).Gi1.nbrs.length, portsOf(again).Gi1.nbrs_more], [32, 8]);
const plRows = (egress) => [].concat(...[1, 2, 7, 9, 10].map((i) => ifRows(i, [`.1.3.6.1.2.1.17.1.4.1.2.${i} = INTEGER: ${i}`,
    `.1.3.6.1.2.1.17.7.1.4.5.1.1.${i} = Gauge32: 1`])), ['.1.3.6.1.2.1.17.7.1.4.3.1.2.1 = Hex-STRING: FF FF ',
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.1 = Hex-STRING: FF FF ', '.1.3.6.1.2.1.17.7.1.4.3.1.2.10 = ' + egress,
    '.1.3.6.1.2.1.17.7.1.4.3.1.4.10 = Hex-STRING: 00 00 ']);
for (const egress of ['Hex-STRING: C2 80 ', 'STRING: "\u0080"']) {
    assert.deepStrictEqual(Object.values(portsOf(plRows(egress))).filter(p => p.tagged_vlans === '10').map(p => p.name),
        ['Gi1', 'Gi2', 'Gi7', 'Gi9'], egress);
}
// the speed: ifHighSpeed 0 or at its maximum is none (ifSpeed then); "hs" (the per-port item reads ifHighSpeed) not
// where only ifSpeed has a speed, still on a port that reports none (its item must not change with the link)
const speedOf = (hs, sp) => {
    const p = portsOf(ifRows(1, [`.1.3.6.1.2.1.31.1.1.1.15.1 = Gauge32: ${hs}`].concat(
        sp === null ? [] : [`.1.3.6.1.2.1.2.2.1.5.1 = Gauge32: ${sp}`]))).Gi1;
    return [p.speed, p.hs];
};
assert.deepStrictEqual(speedOf(1000, 1000000000), [1000, 1]);
assert.deepStrictEqual(speedOf(0, 100000000), [100, 0]);
assert.deepStrictEqual(speedOf(4294967295, 100000000), [100, 0]);
assert.deepStrictEqual(speedOf(0, 0), [0, 1]);
assert.deepStrictEqual(speedOf(0, null), [0, 1]);
assert.deepStrictEqual(speedOf(4294967295, 4294967295), [0, 1]);
// an IPv6 management address of LLDP is 16 octets (with or without the length before it): no other length is one
const MAN6 = '.1.0.8802.1.1.2.1.4.2.1.3.0.1.1.2.', V6 = '32.1.13.184.0.0.0.0.0.0.0.0.0.0.0.1';
const man6 = (index) => portsOf(ifRows(1).concat([REM + '9.0.1.1 = STRING: "n"', REM + '7.0.1.1 = STRING: "p"',
    MAN6 + index + ' = INTEGER: 2'])).Gi1.nbrs[0].mgmt_ip;
assert.deepStrictEqual([man6('16.' + V6), man6(V6), man6('4.10.0.0.1'), man6(V6 + '.1.1')],
    ['2001:db8:0:0:0:0:0:1', '2001:db8:0:0:0:0:0:1', '', '']);
// the VLAN names (part 0 of the port table carries them): at most 6,000 bytes of the value, whatever the letters
// (UTF-8, " and \ escaped); 285 plain names of 12 letters
const vlanNamesOf = (name) => JSON.parse(fn(ifRows(1).concat(Array.from({length: 1000}, (_, i) =>
    `.1.3.6.1.2.1.17.7.1.4.3.1.1.${100 + i} = STRING: "${name}"`)).join('\n'))).local.vlans;
for (const name of ['OFFICE-FLOOR', '営業部フロア第二会議室', 'a\\"b\\\\c \\"d\\"', '\u{1F600}\u{1F600}\u{1F600}\u{1F600}']) {
    const size = Buffer.byteLength(JSON.stringify(vlanNamesOf(name)));
    assert.ok(size > 5900 && size <= 6001, 'VLAN names "' + name + '": ' + size + ' bytes');
}
assert.strictEqual(Object.keys(vlanNamesOf('OFFICE-FLOOR')).length, 285);
// the device's own name and chassis ID: cut as those of a neighbor (255 characters), part 0 carries them too
const ownOf = (name) => JSON.parse(fn(ifRows(1).concat([`.1.3.6.1.2.1.1.5.0 = STRING: "${name}"`,
    `.1.0.8802.1.1.2.1.3.1.0 = INTEGER: 7`, `.1.0.8802.1.1.2.1.3.2.0 = STRING: "${name}"`]).join('\n'))).local;
assert.deepStrictEqual([ownOf('core-sw').sysname, ownOf('core-sw').chassis_id], ['core-sw', 'core-sw']);
assert.deepStrictEqual([ownOf('n'.repeat(3000)).sysname.length, ownOf('c'.repeat(3000)).chassis_id.length], [255, 255]);

// the item "Neighbor" holds 255 characters: a longer label is cut to them, and a change after the cut still changes it
const manyNbrs = (last) => portsOf(ifRows(1).concat(...Array.from({length: 20}, (_, i) => [
    REM + `9.0.1.${i + 1} = STRING: "${i === 19 ? last : 'access-switch-' + (10 + i)}"`,
    REM + `7.0.1.${i + 1} = STRING: "GigabitEthernet1/0/${i + 1}"`]))).Gi1.nbr_label;
assert.deepStrictEqual([manyNbrs('z-old').length, manyNbrs('z-old').slice(0, 14)], [255, 'access-switch-']);
assert.ok(manyNbrs('z-old') === manyNbrs('z-old') && manyNbrs('z-old') !== manyNbrs('z-new'));
// a port without a dot1qPvid: the one VLAN it sends untagged is its PVID; without an untagged VLAN there is none
const NO_PVID = ['.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 1', '.1.3.6.1.2.1.17.1.4.1.2.2 = INTEGER: 2',
    '.1.3.6.1.2.1.17.7.1.4.3.1.2.20 = Hex-STRING: C0 ', '.1.3.6.1.2.1.17.7.1.4.3.1.4.20 = Hex-STRING: 80 '];
const noPvid = portsOf(ifRows(1).concat(ifRows(2), NO_PVID));
assert.deepStrictEqual([noPvid.Gi1.pvid, noPvid.Gi1.tagged_vlans, noPvid.Gi2.pvid, noPvid.Gi2.tagged_vlans],
    [20, '', null, '20']);

console.error('ALL ASSERTIONS PASSED');
