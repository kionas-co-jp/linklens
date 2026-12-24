// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
// Runs the preprocessing scripts of the port details (link aggregation, duplex, spanning tree, PoE, optical levels),
// the Cisco VLAN MIBs, the routing neighbors and the device (model) under Node, with ES5 syntax
// check (Duktape compatibility). Every script of template/src is checked for ES5.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const acorn = require('acorn');
const SRC = path.join(__dirname, '..', 'template', 'src');
const read = (name) => fs.readFileSync(path.join(SRC, name), 'utf8');
for (const name of fs.readdirSync(SRC).filter((f) => f.endsWith('.js'))) {
    acorn.parse('function f(value){' + read(name).split('__PART__').join("'0'") + '\n}', {ecmaVersion: 5});
}
const run = (name, text, macros) => {
    let src = read(name);
    for (const m in macros || {}) src = src.split(m).join(macros[m]);
    return JSON.parse(new Function('value', src)(text));
};
const UPTIME = '.1.3.6.1.2.1.1.3.0 = Timeticks: (123456) 0:20:34.56';

// ------------------------------------------------------------------ port details
// ifType, ifOperStatus, ifName, ifDescr, dot3StatsDuplexStatus of an Ethernet port
const eth = (i, name, oper, duplex) => [
    `.1.3.6.1.2.1.2.2.1.3.${i} = INTEGER: 6`, `.1.3.6.1.2.1.2.2.1.8.${i} = INTEGER: ${oper}`,
    `.1.3.6.1.2.1.31.1.1.1.1.${i} = STRING: "${name}"`, `.1.3.6.1.2.1.2.2.1.2.${i} = STRING: "${name}"`,
    `.1.3.6.1.2.1.10.7.2.1.19.${i} = INTEGER: ${duplex}`];
const lagIf = (i, name) => [
    `.1.3.6.1.2.1.2.2.1.3.${i} = INTEGER: 161`, `.1.3.6.1.2.1.2.2.1.8.${i} = INTEGER: 1`,
    `.1.3.6.1.2.1.31.1.1.1.1.${i} = STRING: "${name}"`, `.1.3.6.1.2.1.2.2.1.2.${i} = STRING: "${name}"`];
// dot1dBasePortIfIndex, dot1dStpPortState
const stp = (bp, i, state) => [`.1.3.6.1.2.1.17.1.4.1.2.${bp} = INTEGER: ${i}`, `.1.3.6.1.2.1.17.2.15.1.3.${bp} = INTEGER: ${state}`];
// pethPsePortAdminEnable, DetectionStatus, PowerClassifications
const poe = (g, n, status, cls) => [
    `.1.3.6.1.2.1.105.1.1.1.3.${g}.${n} = INTEGER: 1`, `.1.3.6.1.2.1.105.1.1.1.6.${g}.${n} = INTEGER: ${status}`,
    `.1.3.6.1.2.1.105.1.1.1.10.${g}.${n} = INTEGER: ${cls}`];

// ---- IEEE8023-LAG-MIB; half duplex and blocking only on ports that are up; the state of the aggregation for its
// members; POWER-ETHERNET-MIB by the port number that is the ifIndex
let r = run('portx.js', [].concat(
    eth(1, 'Gi0/1', 1, 3), eth(2, 'Gi0/2', 1, 2), eth(3, 'Gi0/3', 2, 2), eth(4, 'Gi0/4', 1, 3), eth(5, 'Gi0/5', 1, 3),
    eth(6, 'Gi0/6', 1, 1), lagIf(100, 'Po1'),
    ['.1.2.840.10006.300.43.1.2.1.1.13.4 = INTEGER: 100', '.1.2.840.10006.300.43.1.2.1.1.13.5 = INTEGER: 100',
        '.1.2.840.10006.300.43.1.2.1.1.13.1 = INTEGER: 0'],
    stp(1, 1, 5), stp(2, 2, 2), stp(3, 3, 2), stp(4, 100, 5), stp(6, 6, 1),
    poe(1, 1, 3, 5), poe(1, 2, 2, 1), poe(1, 3, 1, 1), poe(1, 6, 4, 1), [UPTIME]).join('\n'));
assert.strictEqual(r.v, 1);
assert.deepStrictEqual(r.ports['1'], {dx: 3, stp: 5, poe: [3, 4, null]});
assert.deepStrictEqual(r.ports['2'], {dx: 2, stp: 2, poe: [2, null, null]}, 'half duplex, blocking, searching');
assert.deepStrictEqual(r.ports['3'], {poe: [1, null, null]}, 'no duplex / state on a port without a link');
assert.deepStrictEqual(r.ports['4'], {lag: 'Po1', dx: 3, stp: 5}, 'member: the state of the aggregation');
assert.deepStrictEqual(r.ports['5'], {lag: 'Po1', dx: 3, stp: 5});
assert.deepStrictEqual(r.ports['6'], {poe: [4, null, null]}, 'duplex unknown and the disabled state are left out; PoE fault');
assert.strictEqual(r.ports['100'], undefined, 'the aggregation itself has no fields of its own');
assert.strictEqual(r.half, 1);
assert.strictEqual(r.trunc, 0);

// ---- MTU (template 7.0-19): the one of most Ethernet ports / link aggregations for the device, the others per port;
// other interfaces left out, junk values 0 (not known). PoE power sources: the rated power and the power used per source, the
// sum and the highest share
const mtu = (i, v) => `.1.3.6.1.2.1.2.2.1.4.${i} = INTEGER: ${v}`;
const pse = (g, watts, status, used) => [`.1.3.6.1.2.1.105.1.3.1.1.2.${g} = Gauge32: ${watts}`,
    `.1.3.6.1.2.1.105.1.3.1.1.3.${g} = INTEGER: ${status}`, `.1.3.6.1.2.1.105.1.3.1.1.4.${g} = Gauge32: ${used}`];
r = run('portx.js', [].concat(
    eth(1, 'Gi1/0/1', 1, 3), eth(2, 'Gi1/0/2', 1, 3), eth(3, 'Gi1/0/3', 1, 3), eth(4, 'Te1/1/1', 1, 3), lagIf(100, 'Po1'),
    ['.1.3.6.1.2.1.2.2.1.3.900 = INTEGER: 53', '.1.3.6.1.2.1.2.2.1.3.5 = INTEGER: 6'],
    mtu(1, 1500), mtu(2, 1500), mtu(3, 1500), mtu(4, 9216), mtu(100, 9216), mtu(900, 1400), mtu(5, 0),
    pse(1, 370, 1, 52), pse(2, 740, 1, 703), pse(3, 0, 2, 0), [UPTIME]).join('\n'));
assert.strictEqual(r.mtu, 1500, 'the MTU of most ports');
assert.deepStrictEqual(r.ports['4'], {dx: 3, mtu: 9216}, 'another MTU: on the port');
assert.deepStrictEqual(r.ports['100'], {mtu: 9216}, 'link aggregation');
assert.strictEqual(r.ports['900'], undefined, 'not an Ethernet port or link aggregation');
assert.deepStrictEqual(r.ports['5'], {mtu: 0}, 'ifMtu 0: not known (not the MTU of the device)');
assert.deepStrictEqual(r.pse, [[1, 370, 52, 1], [2, 740, 703, 1]], 'a source without rated power left out');
assert.strictEqual(r.poe_used, 755);
assert.strictEqual(r.poe_pct, 95, 'the highest share: 703 of 740 W');
// a tie: the smaller MTU; no ifMtu and no power source: the fields are left out
r = run('portx.js', [].concat(eth(1, 'ge-0/0/0', 1, 3), eth(2, 'ge-0/0/1', 1, 3), mtu(1, 1514), mtu(2, 9192), [UPTIME]).join('\n'));
assert.strictEqual(r.mtu, 1514);
assert.deepStrictEqual(r.ports['2'], {dx: 3, mtu: 9192});
r = run('portx.js', [].concat(eth(1, 'Gi0/1', 1, 3), [UPTIME]).join('\n'));
assert.deepStrictEqual([r.mtu, r.pse, r.poe_used, r.poe_pct], [undefined, undefined, undefined, undefined]);

// ---- no LAG MIB: the ports below an interface of type ieee8023adLag (ifStackStatus); Cisco PoE: the port by
// cpeExtPsePortEntPhyIndex -> entAliasMappingIdentifier, the power in milliwatts
r = run('portx.js', [].concat(
    eth(10101, 'Gi1/0/1', 1, 3), eth(10102, 'Gi1/0/2', 1, 3), eth(10103, 'Gi1/0/3', 1, 3), lagIf(5001, 'Po1'),
    ['.1.3.6.1.2.1.31.1.2.1.3.5001.10102 = INTEGER: 1', '.1.3.6.1.2.1.31.1.2.1.3.5001.10103 = INTEGER: 1',
        '.1.3.6.1.2.1.31.1.2.1.3.0.5001 = INTEGER: 1', '.1.3.6.1.2.1.31.1.2.1.3.10101.0 = INTEGER: 1'],
    poe(1, 1, 3, 3), poe(1, 2, 2, 1),
    ['.1.3.6.1.4.1.9.9.402.1.2.1.9.1.1 = Gauge32: 6300', '.1.3.6.1.4.1.9.9.402.1.2.1.11.1.1 = INTEGER: 1008',
        '.1.3.6.1.2.1.47.1.3.2.1.2.1008.0 = OID: .1.3.6.1.2.1.2.2.1.1.10101',
        '.1.3.6.1.4.1.9.9.402.1.2.1.9.1.2 = Gauge32: 0', '.1.3.6.1.4.1.9.9.402.1.2.1.11.1.2 = INTEGER: 1009',
        '.1.3.6.1.2.1.47.1.3.2.1.2.1009.0 = OID: .1.3.6.1.2.1.2.2.1.1.10102', UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports['10101'], {dx: 3, poe: [3, 2, 6.3]}, 'Cisco: port by the entity, watts');
assert.deepStrictEqual(r.ports['10102'], {lag: 'Po1', dx: 3, poe: [2, null, null]});
assert.deepStrictEqual(r.ports['10103'], {lag: 'Po1', dx: 3});

// ---- APRESIA: the aggregator is the number of the aggregation (1), not the ifIndex 1 (an Ethernet port not attached
// to itself): the first interface of type ieee8023adLag; without one, no aggregation. A port of Buffalo attached to
// itself is no member
const apresia = (lags) => run('portx.js', [].concat(eth(1, 'Fastether-1', 1, 3), eth(27, 'Gigaether-3', 1, 3),
    eth(28, 'Gigaether-4', 1, 3), lags, ['.1.2.840.10006.300.43.1.2.1.1.13.27 = INTEGER: 1',
        '.1.2.840.10006.300.43.1.2.1.1.13.28 = INTEGER: 1', '.1.2.840.10006.300.43.1.2.1.1.12.27 = INTEGER: 1', UPTIME]).join('\n'));
r = apresia(lagIf(41001, 'LA-1'));
assert.deepStrictEqual([r.ports['27'].lag, r.ports['28'].lag, r.ports['1'].lag], ['LA-1', 'LA-1', undefined]);
r = apresia([]);
assert.deepStrictEqual([r.ports['27'].lag, r.ports['28'].lag], [undefined, undefined]);
r = run('portx.js', [].concat(eth(15, 'eth14', 1, 3), eth(16, 'eth15', 1, 3),
    ['.1.2.840.10006.300.43.1.2.1.1.13.15 = INTEGER: 15', '.1.2.840.10006.300.43.1.2.1.1.13.16 = INTEGER: 15', UPTIME]).join('\n'));
assert.deepStrictEqual([r.ports['15'].lag, r.ports['16'].lag], [undefined, 'eth14'], 'an aggregator attached to itself');

// ---- PoE port numbers that are no ifIndex: the one Ethernet port named <group>/.../<port>
r = run('portx.js', [].concat(
    eth(1001, 'ge-0/0/0', 1, 3), eth(1002, 'ge-0/0/1', 1, 3), eth(1003, 'ge-1/0/1', 1, 3),
    poe(0, 1, 3, 1), [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports['1002'].poe, [3, 0, null], 'group 0, port 1: ge-0/0/1 (class 0)');
assert.strictEqual(r.ports['1001'].poe, undefined);
assert.strictEqual(r.ports['1003'].poe, undefined);

// ---- Yamaha RTX3510 (YAMAHA-RT-INTERFACES yrIfPhysicalPortTable, as the device reports it): LAN1 and LAN2 are
// built-in switching hubs of 4 ports each, LAN3 / LAN4 one port; interface 5 has no LANn in IF-MIB; port order by
// yrIfPortNumber, a state that is neither up nor down unknown (0)
const lanIf = (i, name, oper) => [`.1.3.6.1.2.1.2.2.1.3.${i} = INTEGER: 6`, `.1.3.6.1.2.1.2.2.1.8.${i} = INTEGER: ${oper}`,
    `.1.3.6.1.2.1.2.2.1.2.${i} = STRING: "${name}"`];
const yr = (row, ifn, port, link) => [`.1.3.6.1.4.1.1182.2.3.13.1.4.1.${row} = INTEGER: ${ifn}`,
    `.1.3.6.1.4.1.1182.2.3.13.1.5.1.${row} = INTEGER: ${port}`, `.1.3.6.1.4.1.1182.2.3.13.1.7.1.${row} = INTEGER: ${link}`];
r = run('portx.js', [].concat(lanIf(1, 'LAN1', 1), lanIf(2, 'LAN2', 1), lanIf(3, 'LAN3', 1), lanIf(4, 'LAN4', 1),
    lanIf(91, 'WAN1', 2), lanIf(1001, 'BRIDGE1', 2),
    yr(1, 1, 1, 1), yr(2, 1, 2, 2), yr(3, 1, 3, 2), yr(4, 1, 4, 2), yr(5, 2, 4, 1), yr(6, 2, 2, 2), yr(7, 2, 3, 9),
    yr(8, 2, 1, 2), yr(9, 3, 1, 1), yr(10, 4, 1, 1), yr(11, 5, 1, 2), [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {1: {hub: [1, 2, 2, 2]}, 2: {hub: [2, 2, 0, 1]}});
// an interface number whose ifIndex is another interface: not a hub of it
r = run('portx.js', [].concat(lanIf(1, 'GigabitEthernet1', 1), yr(1, 1, 1, 1), yr(2, 1, 2, 1), [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {});

// ---- nothing reported: no ports
r = run('portx.js', UPTIME);
assert.deepStrictEqual(r, {v: 1, ports: {}, half: 0, trunc: 0});

// ------------------------------------------------------------------ optical levels
// CISCO-ENTITY-SENSOR-MIB: the sensors (type dBm, scale units, precision 1) of a transceiver whose port has the ifIndex
const ciscoSensor = (e, module, label, tenths, status) => [
    `.1.3.6.1.2.1.47.1.1.1.1.4.${e} = INTEGER: ${module}`,
    `.1.3.6.1.2.1.47.1.1.1.1.7.${e} = STRING: "Te1/1/1 ${label} Power Sensor"`,
    `.1.3.6.1.4.1.9.9.91.1.1.1.1.1.${e} = INTEGER: 14`, `.1.3.6.1.4.1.9.9.91.1.1.1.1.2.${e} = INTEGER: 9`,
    `.1.3.6.1.4.1.9.9.91.1.1.1.1.3.${e} = INTEGER: 1`, `.1.3.6.1.4.1.9.9.91.1.1.1.1.4.${e} = INTEGER: ${tenths}`,
    `.1.3.6.1.4.1.9.9.91.1.1.1.1.5.${e} = INTEGER: ${status}`];
r = run('dom.js', [].concat(
    ['.1.3.6.1.2.1.31.1.1.1.1.49 = STRING: "Te1/1/1"', '.1.3.6.1.2.1.31.1.1.1.1.50 = STRING: "Te1/1/2"',
        '.1.3.6.1.2.1.47.1.1.1.1.4.2001 = INTEGER: 2000', '.1.3.6.1.2.1.47.1.3.2.1.2.2001.0 = OID: .1.3.6.1.2.1.2.2.1.1.49',
        '.1.3.6.1.2.1.47.1.1.1.1.4.2011 = INTEGER: 2010', '.1.3.6.1.2.1.47.1.3.2.1.2.2011.0 = OID: .1.3.6.1.2.1.2.2.1.1.50'],
    ciscoSensor(2002, 2000, 'Receive', -32, 1), ciscoSensor(2003, 2000, 'Transmit', -21, 1),
    ciscoSensor(2012, 2010, 'Rx', -45, 2), ciscoSensor(2013, 2010, 'Tx', -19, 1), [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports['49'], {rx: -3.2, tx: -2.1});
assert.deepStrictEqual(r.ports['50'], {tx: -1.9}, 'a sensor that is not operational is left out');

// ENTITY-SENSOR-MIB in milliwatts (type watts, scale milli, precision 4), the port named in the description; the
// weakest lane of a transceiver with several; no light (below -60 dBm) left out
const mwSensor = (e, descr, mw) => [
    `.1.3.6.1.2.1.47.1.1.1.1.2.${e} = STRING: "${descr}"`,
    `.1.3.6.1.2.1.99.1.1.1.1.${e} = INTEGER: 6`, `.1.3.6.1.2.1.99.1.1.1.2.${e} = INTEGER: 8`,
    `.1.3.6.1.2.1.99.1.1.1.3.${e} = INTEGER: 4`, `.1.3.6.1.2.1.99.1.1.1.4.${e} = INTEGER: ${Math.round(mw * 10000)}`,
    `.1.3.6.1.2.1.99.1.1.1.5.${e} = INTEGER: 1`];
r = run('dom.js', [].concat(
    ['.1.3.6.1.2.1.31.1.1.1.1.1 = STRING: "Ethernet1"', '.1.3.6.1.2.1.31.1.1.1.1.2 = STRING: "Ethernet2"',
        '.1.3.6.1.2.1.31.1.1.1.1.11 = STRING: "Ethernet11"'],
    mwSensor(100, 'DOM RX Power Sensor for Ethernet1', 0.5), mwSensor(101, 'DOM TX Power Sensor for Ethernet1', 1),
    mwSensor(110, 'DOM RX Power Sensor for Ethernet11', 0.25), mwSensor(120, 'DOM RX Power Sensor for Ethernet2', 0),
    [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports['1'], {rx: -3, tx: 0}, '0.5 mW = -3.0 dBm, 1 mW = 0 dBm');
assert.deepStrictEqual(r.ports['11'], {rx: -6}, '"Ethernet1" is not "Ethernet11"');
assert.strictEqual(r.ports['2'], undefined, 'no light');

// JUNIPER-DOM-MIB (0.01 dBm by ifIndex); exactly 0 dBm in both directions is no reading
r = run('dom.js', ['.1.3.6.1.4.1.2636.3.60.1.1.1.1.5.531 = INTEGER: -412', '.1.3.6.1.4.1.2636.3.60.1.1.1.1.7.531 = INTEGER: -230',
    '.1.3.6.1.4.1.2636.3.60.1.1.1.1.5.532 = INTEGER: 0', '.1.3.6.1.4.1.2636.3.60.1.1.1.1.7.532 = INTEGER: 0', UPTIME].join('\n'));
assert.deepStrictEqual(r.ports, {531: {rx: -4.1, tx: -2.3}});
assert.deepStrictEqual(run('dom.js', UPTIME), {v: 1, ports: {}, trunc: 0});

// JUNIPER-DOM-MIB lanes (QSFP, as an EX4600 answers): the port row is 0 / 0, the lanes (ifIndex.lane) have the
// levels: the weakest lane; a port row with a reading wins (an SFP of an MX has a lane row too, read at another
// time); a lane without a reading (0 / 0) is left out
const lane = (x, l, rx, tx) => [`.1.3.6.1.4.1.2636.3.60.1.2.1.1.6.${x}.${l} = INTEGER: ${rx}`,
    `.1.3.6.1.4.1.2636.3.60.1.2.1.1.8.${x}.${l} = INTEGER: ${tx}`];
r = run('dom.js', [].concat(
    ['.1.3.6.1.4.1.2636.3.60.1.1.1.1.5.994 = INTEGER: 0', '.1.3.6.1.4.1.2636.3.60.1.1.1.1.7.994 = INTEGER: 0',
        '.1.3.6.1.4.1.2636.3.60.1.1.1.1.5.996 = INTEGER: -500', '.1.3.6.1.4.1.2636.3.60.1.1.1.1.7.996 = INTEGER: -500',
        '.1.3.6.1.4.1.2636.3.60.1.1.1.1.5.531 = INTEGER: -412', '.1.3.6.1.4.1.2636.3.60.1.1.1.1.7.531 = INTEGER: -230'],
    lane(994, 0, -1329, 108), lane(994, 1, -1339, 95), lane(994, 2, -1258, 120), lane(994, 3, -1219, 101),
    lane(996, 0, 35, 77), lane(996, 1, 64, 81), lane(997, 0, 0, 0), [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {994: {rx: -13.4, tx: 1}, 996: {rx: -5, tx: -5}, 531: {rx: -4.1, tx: -2.3}});

// a transceiver without entAliasMappingIdentifier and a sensor without the port name (Cisco IE3200: "FS Rx Power 1/1"):
// the port named by the transceiver or its container; an entity "Slot 1" is not the port named "1"
const ieSensor = (e, parent, label, tenths) => [
    `.1.3.6.1.2.1.47.1.1.1.1.4.${e} = INTEGER: ${parent}`, `.1.3.6.1.2.1.47.1.1.1.1.7.${e} = STRING: "FS ${label} Power 1/1"`,
    `.1.3.6.1.4.1.9.9.91.1.1.1.1.1.${e} = INTEGER: 14`, `.1.3.6.1.4.1.9.9.91.1.1.1.1.2.${e} = INTEGER: 9`,
    `.1.3.6.1.4.1.9.9.91.1.1.1.1.3.${e} = INTEGER: 1`, `.1.3.6.1.4.1.9.9.91.1.1.1.1.4.${e} = INTEGER: ${tenths}`,
    `.1.3.6.1.4.1.9.9.91.1.1.1.1.5.${e} = INTEGER: 1`];
r = run('dom.js', [].concat(
    ['.1.3.6.1.2.1.31.1.1.1.1.1 = STRING: "Gi1/1"', '.1.3.6.1.2.1.2.2.1.2.1 = STRING: "GigabitEthernet1/1"',
        '.1.3.6.1.2.1.31.1.1.1.1.2 = STRING: "Gi1/2"', '.1.3.6.1.2.1.2.2.1.2.2 = STRING: "GigabitEthernet1/2"',
        '.1.3.6.1.2.1.47.1.1.1.1.4.1060 = INTEGER: 1000', '.1.3.6.1.2.1.47.1.1.1.1.7.1060 = STRING: "GigabitEthernet1/1 Container"',
        '.1.3.6.1.2.1.47.1.1.1.1.4.1121 = INTEGER: 1060', '.1.3.6.1.2.1.47.1.1.1.1.7.1121 = STRING: "GigabitEthernet1/1"',
        '.1.3.6.1.2.1.47.1.1.1.1.2.1121 = STRING: "1000BaseSX SFP"',
        '.1.3.6.1.2.1.47.1.1.1.1.4.1061 = INTEGER: 1000', '.1.3.6.1.2.1.47.1.1.1.1.7.1061 = STRING: "GigabitEthernet1/2 Container"',
        '.1.3.6.1.2.1.47.1.1.1.1.4.1131 = INTEGER: 1061', '.1.3.6.1.2.1.47.1.1.1.1.7.1131 = STRING: "SFP"'],
    ieSensor(1125, 1121, 'Tx', -56), ieSensor(1126, 1121, 'Rx', -62), ieSensor(1135, 1131, 'Rx', -71), [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {1: {tx: -5.6, rx: -6.2, x: '1000BaseSX SFP'}, 2: {rx: -7.1}},
    'the transceiver of port 1 named by its entity (template 7.0-12)');
r = run('dom.js', [].concat(
    ['.1.3.6.1.2.1.31.1.1.1.1.1 = STRING: "1"', '.1.3.6.1.2.1.47.1.1.1.1.4.500 = INTEGER: 1',
        '.1.3.6.1.2.1.47.1.1.1.1.7.500 = STRING: "Slot 1"'],
    ieSensor(501, 500, 'Rx', -30), [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {}, 'not the port named "1"');

// ---- transceivers (template 7.0-12), as real devices report them (snmpsim-data / LibreNMS recordings)
const xent = (e, parent, descr, model, alias, name) => [].concat(
    [`.1.3.6.1.2.1.47.1.1.1.1.4.${e} = INTEGER: ${parent}`],
    descr ? [`.1.3.6.1.2.1.47.1.1.1.1.2.${e} = STRING: "${descr}"`] : [],
    model ? [`.1.3.6.1.2.1.47.1.1.1.1.13.${e} = STRING: "${model}"`] : [],
    name ? [`.1.3.6.1.2.1.47.1.1.1.1.7.${e} = STRING: "${name}"`] : [],
    alias ? [`.1.3.6.1.2.1.47.1.3.2.1.2.${e}.0 = OID: .1.3.6.1.2.1.2.2.1.1.${alias}`] : []);
r = run('dom.js', [].concat(
    ['.1.3.6.1.2.1.31.1.1.1.1.2 = STRING: "Ethernet2"', '.1.3.6.1.2.1.31.1.1.1.1.9 = STRING: "Gi1/0/9"'],
    // Cisco: the port entity describes the transceiver; a copper port does not
    xent(1058, 1054, '1000BaseLX SFP', 'Unspecified', 10149), xent(1006, 1002, '10/100/1000BaseT', '', 10101),
    // Juniper: without " @ <slot>"; H3C: the model of the port entity
    xent(106, 44, 'SFP-T @ 0/0/5', 'NON-JNPR', 556), xent(60016, 19693, 'Ten-GigabitEthernet1/0/0/4', '10G_BASE_LR_SFP', 4),
    // Arista: the transceiver entity names its port, without entAliasMappingIdentifier; Edgecore: without " for ..."
    xent(100302100, 100302000, 'Xcvr for Ethernet2', 'SFP-1G-T'),
    xent(7001, 7000, 'SFP/SFP+/SFP28 for Eth6/3(Port1)', '', 63),
    // a transceiver in the port entity (the parent has the interface)
    xent(8001, 8000, '', '', 80), xent(8002, 8001, '1000BaseSX SFP', '', null),
    // not a transceiver: modules and chassis with several ports, sensors
    xent(44, 20, 'PIC: 10x 1GE(LAN) SFP @ 0/0/*', 'BUILTIN', 90), xent(1, 0, '52-port SFP+ 10GigE 1RU', '', 91),
    xent(9001, 9000, 'SFP Temperature Sensor', '', 92), ['.1.3.6.1.2.1.99.1.1.1.1.9001 = INTEGER: 8'],
    // MAU-MIB ifJackType: a fiber connector (HPE); copper is no transceiver; ENTITY-MIB comes first
    ['.1.3.6.1.2.1.26.2.2.1.2.17.1.1 = INTEGER: 14', '.1.3.6.1.2.1.26.2.2.1.2.1.1.1 = INTEGER: 2',
        '.1.3.6.1.2.1.26.2.2.1.2.4.1.1 = INTEGER: 8', '.1.3.6.1.2.1.26.2.2.1.2.25.1.1 = INTEGER: 16'],
    [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {10149: {x: '1000BaseLX SFP'}, 556: {x: 'SFP-T'}, 4: {x: '10G_BASE_LR_SFP'},
    2: {x: 'SFP-1G-T'}, 63: {x: 'SFP/SFP+/SFP28'}, 80: {x: '1000BaseSX SFP'}, 17: {x: 'LC'}, 25: {x: 'SFP+ DA'}});
// Allied Telesis AlliedWare Plus (x530L): the transceiver names its port, in the slot "SFP-PLUS" ("Port Container");
// a 10GBASE-T module that does not say it is one: its model. The fixed ports are no transceivers; nor an empty slot
r = run('dom.js', [].concat(
    ['.1.3.6.1.2.1.31.1.1.1.1.5001 = STRING: "port1.0.1"', '.1.3.6.1.2.1.31.1.1.1.1.5025 = STRING: "port1.0.25"',
        '.1.3.6.1.2.1.31.1.1.1.1.5026 = STRING: "port1.0.26"', '.1.3.6.1.2.1.31.1.1.1.1.5027 = STRING: "port1.0.27"'],
    xent(3, 2, 'Base', '', null, 'AT-x530L-28GTX'), xent(4, 3, '1000BASE-T', '', null, 'port1.0.1'),
    xent(28, 3, 'SFP-PLUS', '', null, 'Port Container'), xent(29, 3, 'SFP-PLUS', '', null, 'Port Container'),
    xent(30, 3, 'SFP-PLUS', '', null, 'Port Container'),
    xent(32, 28, '10GBASE-TM', 'AT-SP10TM', null, 'port1.0.25'), xent(33, 29, '10GBASE-LR', 'AT-SP10LR', null, 'port1.0.26'),
    ['.1.3.6.1.2.1.26.2.2.1.2.5001.1.1 = INTEGER: 2', '.1.3.6.1.2.1.26.2.2.1.2.5025.1.1 = INTEGER: 2', UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {5025: {x: 'AT-SP10TM'}, 5026: {x: '10GBASE-LR'}});
// H3C / HPE Comware without the transceivers in ENTITY-MIB: hh3cTransceiverType by ifIndex (template 7.0-17); ENTITY-MIB
// first; an empty type is none
r = run('dom.js', [].concat(xent(60016, 19693, 'Ten-GigabitEthernet1/0/0/4', '10G_BASE_LR_SFP', 4),
    ['.1.3.6.1.4.1.25506.2.70.1.1.1.2.4 = STRING: "10G_BASE_SR_SFP"', '.1.3.6.1.4.1.25506.2.70.1.1.1.2.26 = STRING: "1000_BASE_LX_SFP"',
        '.1.3.6.1.4.1.25506.2.70.1.1.1.2.27 = STRING: ""', UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {4: {x: '10G_BASE_LR_SFP'}, 26: {x: '1000_BASE_LX_SFP'}});
// Cisco (template 7.0-17). IOS XE switches: the port entity gives the type of its transceiver ("GE T", a direct attach
// cable "10GE CU3M", an active optical cable "10G AOC3M"; the model of a breakout cable "QSFP-4X10G-AOC3M"). IOS XE routers: the transceiver holds the port
// entity. IOS XR: port > "slot mau" > "module mau" (the transceiver), a long description cut at a comma. NX-OS: the
// entity "Transceiver(...)" in the port, its model. A Cisco part number GLC-...
r = run('dom.js', [].concat(
    xent(2001, 2000, 'GE T', 'ABCD-1234', 51), xent(2002, 2000, '10GE CU3M', 'SFP-H10GB-CU3M', 52),
    xent(2003, 2000, '10G AOC3M', 'QSFP-4X10G-AOC3M', 53), xent(2004, 2000, 'GigabitEthernet1/0/4', '', 54),
    xent(2005, 2000, '', 'QSFP-4X10G-AOC3M', 55),
    xent(3001, 3000, 'GE LX', 'GLC-LH-SMD', null), xent(3002, 3001, 'ISR-2x1GE', '', 61),
    xent(4001, 4000, 'Ten GigabitEthernet Port', 'N/A', 71), xent(4002, 4001, 'Native Port Slot', 'N/A', null),
    xent(4003, 4002, '1000BASE-LX/LH SFP transceiver module, MMF/SMF, 1310nm, DOM', 'GLC-LH-SMD', null),
    xent(5001, 5000, 'Linecard-1 Port-25', 'Linecard-Port', 81), xent(5002, 5001, 'Transceiver(slot:1-port:25)', 'ABC123-X+', null),
    xent(6001, 6000, 'Port 1', 'GLC-TE', 91),
    // not a transceiver: a port entity of a router module ("2x1G-2xSFP"), a modem, NX-OS ports without one
    xent(7001, 7000, '2x1G-2xSFP', '', 92), xent(7002, 7000, 'Sierra Wireless MC0000 4G LTE', 'MC0000', 93),
    xent(5003, 5000, 'Linecard-1 Port-26', 'Linecard-Port', 82),
    // Allied Telesis x930: the slot "QSFP" (no model) holds the port of a cable that does not say it is a transceiver
    xent(65, 4, 'QSFP', '', null, 'Port Container'), xent(121, 65, '4xCOPPER PAS', 'DM-000-100', 95, 'port1.1.1'),
    [UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {51: {x: 'GE T'}, 52: {x: '10GE CU3M'}, 53: {x: '10G AOC3M'}, 55: {x: 'QSFP-4X10G-AOC3M'},
    61: {x: 'GE LX'},
    71: {x: '1000BASE-LX/LH SFP transceiver module'}, 81: {x: 'ABC123-X+'}, 91: {x: 'GLC-TE'}, 95: {x: 'DM-000-100'}});
// with the optical levels of the same port
r = run('dom.js', [].concat(xent(1058, 1054, '1000BaseLX SFP', '', 49),
    ['.1.3.6.1.4.1.2636.3.60.1.1.1.1.5.49 = INTEGER: -412', '.1.3.6.1.4.1.2636.3.60.1.1.1.1.7.49 = INTEGER: -230', UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports, {49: {rx: -4.1, tx: -2.3, x: '1000BaseLX SFP'}});

// ------------------------------------------------------------------ Cisco VLAN MIBs
// vlanTrunkPortVlansEnabled: 128 octets, one bit per VLAN (the first bit of the first octet: VLAN 0 of the range)
const bitmap = (vids, base) => {
    const o = new Array(128).fill(0);
    vids.filter((v) => v >= base && v < base + 1024).forEach((v) => { o[(v - base) >> 3] |= 0x80 >> ((v - base) & 7); });
    return o.map((b) => ('0' + b.toString(16)).slice(-2).toUpperCase()).join(' ');
};
const all = Array.from({length: 4094}, (_, k) => k + 1);
const trunkPort = (i, trunking, native, allowed) => [
    `.1.3.6.1.4.1.9.9.46.1.6.1.1.14.${i} = INTEGER: ${trunking ? 1 : 2}`, `.1.3.6.1.4.1.9.9.46.1.6.1.1.5.${i} = INTEGER: ${native}`,
    `.1.3.6.1.4.1.9.9.46.1.6.1.1.4.${i} = Hex-STRING: ${bitmap(allowed, 0)}`,
    `.1.3.6.1.4.1.9.9.46.1.6.1.1.17.${i} = Hex-STRING: ${bitmap(allowed, 1024)}`,
    `.1.3.6.1.4.1.9.9.46.1.6.1.1.18.${i} = Hex-STRING: ${bitmap(allowed, 2048)}`,
    `.1.3.6.1.4.1.9.9.46.1.6.1.1.19.${i} = Hex-STRING: ${bitmap(allowed, 3072)}`];
const vlan = (vid, name) => [`.1.3.6.1.4.1.9.9.46.1.3.1.1.2.1.${vid} = INTEGER: 1`, `.1.3.6.1.4.1.9.9.46.1.3.1.1.4.1.${vid} = STRING: "${name}"`];
r = run('cisco_vlan.js', [].concat(
    vlan(1, 'default'), vlan(10, 'DATA'), vlan(20, 'VOICE'), vlan(30, 'VLAN0030'), vlan(31, 'PRINT'), vlan(32, 'LAB'),
    vlan(2000, 'FAR'), vlan(1002, 'fddi-default'), vlan(1005, 'trnet-default'),
    trunkPort(1, true, 1, all), trunkPort(2, true, 10, [10, 20, 30, 31, 32, 99, 2000, 3999]), trunkPort(3, false, 1, all),
    trunkPort(4, false, 1, all),
    ['.1.3.6.1.4.1.9.9.68.1.2.2.1.2.3 = INTEGER: 10', '.1.3.6.1.4.1.9.9.68.1.5.1.1.1.3 = INTEGER: 20',
        '.1.3.6.1.4.1.9.9.68.1.2.2.1.2.4 = INTEGER: 31', '.1.3.6.1.4.1.9.9.68.1.5.1.1.1.4 = INTEGER: 4096', UPTIME]).join('\n'));
assert.deepStrictEqual(r.ports['1'], {pvid: 1, tag: '10,20,30-32,2000'}, 'trunk with every VLAN allowed: those that exist');
assert.deepStrictEqual(r.ports['2'], {pvid: 10, tag: '20,30-32,2000'}, 'without the native VLAN and the VLANs that do not exist');
assert.deepStrictEqual(r.ports['3'], {pvid: 10, tag: '20'}, 'access port with a voice VLAN');
assert.deepStrictEqual(r.ports['4'], {pvid: 31, tag: ''}, 'voice VLAN 4096: none');
assert.deepStrictEqual(r.vlans, {1: 'default', 10: 'DATA', 20: 'VOICE', 31: 'PRINT', 32: 'LAB', 2000: 'FAR'}, 'no name that repeats the number');
assert.strictEqual(r.n, 7);
r = run('cisco_vlan.js', UPTIME);
assert.deepStrictEqual(r.ports, {});
assert.strictEqual(r.n, 0);
// octets that are valid UTF-8 come as text from Zabbix 7.0: the allowed VLANs C2 80 (VLANs 0, 1, 6 and 8) as the one
// character U+0080, a VLAN name with other letters than ASCII as those letters (left out, as from a Hex-STRING)
const utf8Trunk = (enabled, name) => run('cisco_vlan.js', [].concat(vlan(1, 'default'), vlan(6, name), vlan(8, 'LAB'),
    ['.1.3.6.1.4.1.9.9.46.1.6.1.1.14.1 = INTEGER: 1', '.1.3.6.1.4.1.9.9.46.1.6.1.1.5.1 = INTEGER: 1',
        '.1.3.6.1.4.1.9.9.46.1.6.1.1.4.1 = ' + enabled, UPTIME]).join('\n'));
assert.deepStrictEqual(utf8Trunk('Hex-STRING: C2 80 ', 'DATA').ports['1'], {pvid: 1, tag: '6,8'});
assert.deepStrictEqual(utf8Trunk('STRING: "\u0080"', 'DATA').ports['1'], {pvid: 1, tag: '6,8'});
assert.strictEqual(utf8Trunk('STRING: "\u0080"', '\u55b6\u696d-LAN').vlans['6'], '-LAN');
r = run('cisco_vlan.js', [].concat(vlan(6, 'x'), ['.1.3.6.1.4.1.9.9.46.1.3.1.1.4.1.6 = Hex-STRING: E5 96 B6 E6 A5 AD 2D 4C 41 4E ', UPTIME]).join('\n'));
assert.strictEqual(r.vlans['6'], '-LAN');

// the MAC address table per VLAN (external check): only with the VLANs of CISCO-VTP-MIB and the macro set to 1
const vtp = vlan(1, 'default').concat([UPTIME]).join('\n');
assert.deepStrictEqual(run('cisco_fdb_discovery.js', vtp, {'{$LINKLENS.CISCO.FDB}': '1'}), [{'{#FDBMODE}': 'vlan'}]);
assert.deepStrictEqual(run('cisco_fdb_discovery.js', vtp, {'{$LINKLENS.CISCO.FDB}': '0'}), []);
assert.deepStrictEqual(run('cisco_fdb_discovery.js', UPTIME, {'{$LINKLENS.CISCO.FDB}': '1'}), []);

// ------------------------------------------------------------------ routing neighbors
r = run('l3.js', ['.1.3.6.1.2.1.14.1.1.0 = IpAddress: 10.255.0.1',
    '.1.3.6.1.2.1.14.10.1.3.10.0.255.2.0 = IpAddress: 10.255.0.2', '.1.3.6.1.2.1.14.10.1.6.10.0.255.2.0 = INTEGER: 8',
    '.1.3.6.1.2.1.14.10.1.3.10.0.0.254.0 = IpAddress: 10.255.0.9', '.1.3.6.1.2.1.14.10.1.6.10.0.0.254.0 = INTEGER: init(3)',
    '.1.3.6.1.2.1.15.2.0 = INTEGER: 65010',
    '.1.3.6.1.2.1.15.3.1.1.203.0.113.2 = IpAddress: 198.51.100.1', '.1.3.6.1.2.1.15.3.1.2.203.0.113.2 = INTEGER: 6',
    '.1.3.6.1.2.1.15.3.1.9.203.0.113.2 = INTEGER: 64500',
    '.1.3.6.1.2.1.15.3.1.1.203.0.113.6 = IpAddress: 0.0.0.0', '.1.3.6.1.2.1.15.3.1.2.203.0.113.6 = INTEGER: 3',
    '.1.3.6.1.2.1.15.3.1.9.203.0.113.6 = Gauge32: 4200000001', UPTIME].join('\n'));
assert.strictEqual(r.rid, '10.255.0.1');
assert.strictEqual(r.as, 65010);
assert.deepStrictEqual(r.ospf.slice().sort(), [['10.0.0.254', '10.255.0.9', 3], ['10.0.255.2', '10.255.0.2', 8]]);
assert.deepStrictEqual(r.bgp.slice().sort(), [['203.0.113.2', 64500, 6, '198.51.100.1'], ['203.0.113.6', 4200000001, 3, '0.0.0.0']]);
r = run('l3.js', UPTIME);
assert.deepStrictEqual([r.rid, r.as, r.ospf, r.bgp, r.trunc], [null, null, [], [], 0]);
// a 4-byte AS number given as a signed INTEGER
r = run('l3.js', ['.1.3.6.1.2.1.15.2.0 = INTEGER: -94967295', '.1.3.6.1.2.1.15.3.1.2.203.0.113.6 = INTEGER: 6',
    '.1.3.6.1.2.1.15.3.1.9.203.0.113.6 = INTEGER: -94967294', UPTIME].join('\n'));
assert.deepStrictEqual([r.as, r.bgp], [4200000001, [['203.0.113.6', 4200000002, 6, '']]]);

// ------------------------------------------------------------------ the device: model, serial number, software version
const sys = (descr, name) => [`.1.3.6.1.2.1.1.1.0 = STRING: "${descr}"`, `.1.3.6.1.2.1.1.5.0 = STRING: "${name || 'sw1'}"`];
const ent = (i, cls, parent, descr, model, serial, sw) => [[2, `STRING: "${descr}"`], [4, `INTEGER: ${parent}`],
    [5, `INTEGER: ${cls}`], [10, `STRING: "${sw || ''}"`], [11, `STRING: "${serial || ''}"`], [13, `STRING: "${model || ''}"`]]
    .map(([c, v]) => `.1.3.6.1.2.1.47.1.1.1.1.${c}.${i} = ${v}`);
const device = (lines) => run('device.js', [].concat(...lines).join('\n'));
const model = (descr) => device([sys(descr)]).model;

// ---- a stack of two: the model of the first member, the members counted, the serial numbers of both; the version
// of a module (class 9)
r = device([sys('Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.12.4'),
    ent(1, 11, 0, 'c93xx Stack'), ent(1000, 3, 1, 'Cisco Catalyst 9300 Series 48-port PoE+', 'C9300-48P', 'FOC1111A1AA'),
    ent(1001, 9, 1000, 'Switch 1 - Supervisor', '', '', '17.12.04'),
    ent(2000, 3, 1, 'Cisco Catalyst 9300 Series 48-port PoE+', 'C9300-48P', 'FOC2222B2BB'),
    ent(1010, 10, 1000, 'Switch 1 - Power Supply A', 'PWR-C1-715WAC-P', 'ART1')]);
assert.deepStrictEqual(r, {v: 1, model: 'C9300-48P', name: 'Cisco Catalyst 9300 Series 48-port PoE+', members: 2,
    serial: 'FOC1111A1AA, FOC2222B2BB', version: '17.12.04',
    descr: 'Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.12.4'});

// ---- Allied Telesis AlliedWare Plus: no chassis; in the stack member the container "Base", named with the model, with
// the serial number and the version (x530L, x930); two members counted. Without its name (the serial number item):
// the same entity, for the serial number
const entName = (i, name) => [`.1.3.6.1.2.1.47.1.1.1.1.7.${i} = STRING: "${name}"`];
const AWP = 'Allied Telesis router/switch, Software (AlliedWare Plus) Version 5.5.6-0.1';
r = device([sys(AWP, ''), ent(1, 11, 0, 'VCStack'), entName(1, 'x530L Stack'), ent(2, 11, 1, 'Stack Member'),
    entName(2, 'x530L'), ent(3, 5, 2, 'Base', '', 'A10000X000000001', '5.5.6-0.1'), entName(3, 'AT-x530L-28GTX'),
    ent(4, 10, 3, '1000BASE-T'), entName(4, 'port1.0.1'), ent(28, 5, 3, 'SFP-PLUS'), entName(28, 'Port Container'),
    ent(32, 10, 28, '10GBASE-TM', 'AT-SP10TM', 'A10000X000000002'), entName(32, 'port1.0.25')]);
assert.deepStrictEqual(r, {v: 1, model: 'AT-x530L-28GTX', name: '', members: 1, serial: 'A10000X000000001',
    version: '5.5.6-0.1', descr: AWP});
r = device([sys('Allied Telesis router/switch, Software (AlliedWare Plus) Version 5.4.8-2.1'), ent(1, 11, 0, 'VCStack'),
    ent(2, 11, 1, 'Stack Member'), ent(3, 5, 2, 'Base', '', 'A04881A151300018', '5.4.8-2.1'), entName(3, 'AT-x930-28GSTX'),
    ent(4, 9, 2, 'Bay1', '', 'A04882A143100104X4'), entName(4, 'AT-StackQS'),
    ent(5, 11, 1, 'Stack Member'), ent(6, 5, 5, 'Base', '', 'A04881A151300019', '5.4.8-2.1'), entName(6, 'AT-x930-28GSTX')]);
assert.deepStrictEqual([r.model, r.members, r.serial, r.version],
    ['AT-x930-28GSTX', 2, 'A04881A151300018, A04881A151300019', '5.4.8-2.1']);
r = device([sys('', 'sw1'), ent(1, 11, 0, 'VCStack'), ent(2, 11, 1, 'Stack Member'),
    ent(3, 5, 2, 'Base', '', 'A10000X000000001', '5.5.6-0.1'), ent(28, 5, 3, 'SFP-PLUS')]);
assert.deepStrictEqual([r.model, r.serial], ['', 'A10000X000000001']);
// without a stack (AlliedWare Plus x330, x530L): the container "Base" in the module "Unit" at the top
r = device([sys(AWP, ''), ent(1, 9, 0, 'Unit'), entName(1, 'x330'), ent(2, 5, 1, 'Base', '', 'A10000X000000003', '5.5.6-0.1'),
    entName(2, 'AT-x330-20GTX'), ent(3, 10, 2, '1000BASE-T'), entName(3, 'port1.0.1')]);
assert.deepStrictEqual([r.model, r.members, r.serial, r.version], ['AT-x330-20GTX', 1, 'A10000X000000003', '5.5.6-0.1']);
// SwitchBlade x8100: the chassis "SBx8100" without model and serial number holds the chassis "AT-SBx8112"; the version
// on the controller card (class 9)
r = device([sys(AWP, ''), ent(1, 3, 0, 'Chassis'), entName(1, 'SBx8100'), ent(2, 3, 1, 'Chassis', '', 'R000N000C'),
    entName(2, 'AT-SBx8112'), ent(3, 9, 1, 'Bay1', '', 'A10000X000000004'), entName(3, 'AT-SBx81XLEM'),
    ent(12, 9, 1, 'Bay6', '', 'A10000X000000005', '5.5.6-0.1'), entName(12, 'AT-SBx81CFC960 v2')]);
assert.deepStrictEqual([r.model, r.members, r.serial, r.version], ['AT-SBx8112', 1, 'R000N000C', '5.5.6-0.1']);
// the version on a container of the controller card only: the one of sysDescr
r = device([sys(AWP, ''), ent(1, 3, 0, 'Chassis'), entName(1, 'SBx8100'), ent(2, 3, 1, 'Chassis', '', 'R000N000C'),
    entName(2, 'AT-SBx8112'), ent(11, 9, 1, 'Bay5'), ent(12, 5, 11, 'Bay5.0', '', '', '5.5.6-0.1')]);
assert.deepStrictEqual([r.model, r.version], ['AT-SBx8112', '5.5.6-0.1']);
assert.strictEqual(device([sys('Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E8, RELEASE')]).version,
    '15.2(7)E8');
// Cisco (template 7.0-17): IOS XR without ENTITY-MIB ("Version 5.3.4[Default]"); IOS XE gives the code name of the
// release with the version ("Everest 16.6.7"); Cisco Small Business: a stack with empty places for members (chassis
// without any text) is one switch
assert.strictEqual(device([sys('Cisco IOS XR Software (Cisco ASR9K Series),  Version 5.3.4[Default] Copyright (c) 2017')])
    .version, '5.3.4');
r = device([sys('Cisco IOS Software [Everest], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 16.6.7, RELEASE'),
    ent(1, 11, 0, 'c93xx Stack'), ent(1000, 3, 1, 'C9300-48P', 'C9300-48P', 'FOC3333C3CC', 'Everest 16.6.7')]);
assert.deepStrictEqual([r.model, r.members, r.version], ['C9300-48P', 1, '16.6.7']);
r = device([sys('SG350X-24P 24-Port Gigabit PoE Stackable Managed Switch'), ent(128, 11, 0, 'Stack'),
    ent(67109120, 3, 128, 'SG350X-24P 24-Port Gigabit PoE Stackable Managed Switch', 'SG350X-24P-K9', 'DNI00000AAA', '2.5.9.13'),
    ent(134217984, 3, 128, ''), ent(201326848, 3, 128, ''), ent(268435712, 3, 128, '')]);
assert.deepStrictEqual([r.model, r.members, r.serial, r.version], ['SG350X-24P-K9', 1, 'DNI00000AAA', '2.5.9.13']);
// NEC QX stack: chassis without a model (the model is in sysDescr), all members counted; their description, the
// model with the software version, is no name
r = device([[`.1.3.6.1.2.1.1.1.0 = STRING: "Comware Platform Software, Software Version 7.3.24\n, NEC QX-S5628GT-4X2Q"`],
    ent(1, 11, 0, 'NEC'), ent(2, 3, 1, 'QX-S5628GT-4X2Q Software Version 7.3.24', '', '210000A0000000000001', '7.3.24'),
    ent(3, 3, 1, 'QX-S5628GT-4X2Q Software Version 7.3.24', '', '210000A0000000000002', '7.3.24'),
    ent(4, 3, 1, 'QX-S5628GT-4X2Q Software Version 7.3.24', '', '210000A0000000000003', '7.3.24')]);
assert.deepStrictEqual([r.model, r.name, r.members, r.serial, r.version], ['QX-S5628GT-4X2Q', '', 3,
    '210000A0000000000001, 210000A0000000000002, 210000A0000000000003', '7.3.24']);
// a container elsewhere (not in a stack member) is no chassis; the name of a chassis is no model
assert.strictEqual(device([sys('Switch OS'), ent(1, 5, 0, 'Slot'), entName(1, 'AB-1234')]).model, '');
assert.strictEqual(device([sys('Switch OS'), ent(1, 3, 0, 'Chassis'), entName(1, 'Unit1')]).model, '');

// ---- one chassis: the name left out when it says nothing more; Hex-STRING with NUL padding; values that are none
r = device([sys('Switch software 5.1'), ['.1.3.6.1.2.1.47.1.1.1.1.2.1 = STRING: "GS-24T"',
    '.1.3.6.1.2.1.47.1.1.1.1.4.1 = INTEGER: 0', '.1.3.6.1.2.1.47.1.1.1.1.5.1 = INTEGER: chassis(3)',
    '.1.3.6.1.2.1.47.1.1.1.1.10.1 = STRING: "N/A"', '.1.3.6.1.2.1.47.1.1.1.1.11.1 = STRING: "  SN123 "',
    '.1.3.6.1.2.1.47.1.1.1.1.13.1 = Hex-STRING: 47 53 2D 32 34 54 00 00']]);
assert.deepStrictEqual([r.model, r.name, r.members, r.serial, r.version], ['GS-24T', '', 1, 'SN123', '']);

// ---- no model in ENTITY-MIB: the model at the start of sysDescr or of the chassis description; the host name and
// words such as "Chassis" are none
assert.strictEqual(device([sys('Dell EMC Networking N1524P, 6.6.0.13, Linux 3.6.5'), ent(1, 3, 0, 'Chassis', 'N/A')]).model,
    'N1524P');
r = device([sys('Network OS', 'core-a1'), ent(1, 3, 0, 'core-a1', 'Chassis', 'X1')]);
assert.deepStrictEqual([r.model, r.name, r.serial], ['', '', 'X1']);
assert.strictEqual(device([sys('Network OS'), ent(1, 3, 0, 'HUAWEI S5735-L48T4S-A Routing Switch')]).model, 'S5735-L48T4S-A');
const MODELS = [
    ['ECS4120-28Fv2', 'ECS4120-28Fv2'],
    ['DGS-1210-28 Gigabit Ethernet Smart Switch', 'DGS-1210-28'],
    ['SG350-10 10-Port Gigabit Managed Switch', 'SG350-10'],
    ['GS1900-24E, V2.60(AAHK.1)', 'GS1900-24E'],
    ['VSP-8404 (8.1.0.0)', 'VSP-8404'],
    ['PowerConnect 5524, 4.1.0.3', 'PowerConnect 5524'],
    ['NETGEAR M4300-52G 48x1G 2x10GBASE-T 2xSFP+ Managed Switch, 12.0.17.8', 'M4300-52G'],
    ['HP J9775A 2530-48G Switch, revision YA.16.10.0010', 'J9775A'],
    ['Juniper Networks, Inc. ex4300-48t Ethernet Switch, kernel JUNOS 21.4R3-S4.9', 'EX4300-48T'],
    ['Juniper Networks, Inc. JNP204 [MX204] internet router, kernel JUNOS 22.4R3', 'MX204'],
    ['Juniper Networks, Inc. vmx internet router, kernel JUNOS 18.2R1.9', ''],
    ['Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8', 'DCS-7050SX3-48YC8'],
    ['RouterOS CRS326-24G-2S+', 'CRS326-24G-2S+'],
    ['ExtremeXOS (X440G2-48p-10G4) version 30.7.1.1', 'X440G2-48p-10G4'],
    ['ExtremeXOS (Stack) version 30.7.1.1', ''],
    ['Ruckus Wireless, Inc. ICX7150-48P, IronWare Version 08.0.95', 'ICX7150-48P'],
    ['Huawei AR1220 Huawei Versatile Routing Platform Software', 'AR1220'],
    ['Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E8', ''],
    // after the model: the series, the power supply, "Device"; vendor names; the model in parentheses before "By"
    ['GS324TP S350 Series 24-Port Gigabit Ethernet PoE+ Smart Managed Pro Switch with 2 SFP Port', 'GS324TP'],
    ['MES2424B AC 28-port 1G/10G Managed Switch', 'MES2424B'],
    ['SNR-S2985G-8T Device, Compiled Aug 17 13:43:32 2021', 'SNR-S2985G-8T'],
    ['EnGenius ECS1528P', 'ECS1528P'],
    ['PLANET IGS-10020MT Managed Switch', 'IGS-10020MT'],
    // Yamaha: the revision after the model
    ['RTX3510 Rev.23.01.03 (Wed Jun 19 10:28:57 2024)', 'RTX3510'],
    ['SWX2310P-28GT Rev.2.02.33 (Mon Dec  2 10:00:00 2024)', 'SWX2310P-28GT'],
    ['Ruijie 10G Routing Switch(S6150-24VS8CQ-X) By Ruijie Networks', 'S6150-24VS8CQ-X'],
    ['FS Campus Switch PoE (S3270-10TM-P) By FS.COM Inc', 'S3270-10TM-P'],
    ['APLGM118GTSS Gigabit Ethernet Switch', 'APLGM118GTSS'],
    ['Hitachi Cable Ethernet Switch Apresia3424GT-SS Ver.7.18.01', 'Apresia3424GT-SS'],
    ['BUFFALO BS-GS2016P', 'BS-GS2016P'],
    ['BUFFALO BS-MS2008P', 'BS-MS2008P'],
    ['Palo Alto Networks PA-400 series firewall', ''],
    ['24-port 10/100/1000 Gigabit Switch', ''],
    ['L2 Managed Switch, firmware 2.04', ''],                    // a layer, a speed: no model
    ['10G Ethernet Switch', ''],
    ['1000BASE-T Switch', ''],
    ['24G Ethernet Switch', '24G'],                               // an old Dell PowerConnect: its only name
    ['TiMOS-B-21.10.R1 both/sar Nokia 7705 SAR', ''],
    ['OneOS-pCPE-ARM_pi1-6.6.1m6', ''],
    ['Linux sw1 5.10.0-21-amd64 #1 SMP x86_64', ''],
    ['sw1', ''],
    ['', ''],
];
for (const [descr, want] of MODELS) assert.strictEqual(model(descr), want, descr);
// Yamaha: the version "Rev.x.y.z" of sysDescr when ENTITY-MIB has none
assert.strictEqual(device([sys('RTX3510 Rev.23.01.03 (Wed Jun 19 10:28:57 2024)')]).version, 'Rev.23.01.03');
assert.strictEqual(device([sys('ECS4120-28Fv2')]).version, '');
assert.strictEqual(device([sys('Hitachi Cable Ethernet Switch Apresia3424GT-SS Ver.7.18.01')]).version, 'Ver.7.18.01');
// sysDescr: its first line, as it is
r = device([['.1.3.6.1.2.1.1.1.0 = STRING: "S5720-28X-LI-AC', 'Huawei Versatile Routing Platform Software"']]);
assert.deepStrictEqual([r.model, r.descr], ['S5720-28X-LI-AC', 'S5720-28X-LI-AC']);
// the model on a later line of sysDescr (Comware): the first line stays the description
const lines = (...l) => device([[`.1.3.6.1.2.1.1.1.0 = STRING: "${l.join('\n')}"`, '.1.3.6.1.2.1.1.5.0 = STRING: "sw-core01"']]);
r = lines('Comware Platform Software, Software Version 7.3.24', ', NEC QX-S5628GT-4X2Q', '');
assert.deepStrictEqual([r.model, r.descr], ['QX-S5628GT-4X2Q', 'Comware Platform Software, Software Version 7.3.24']);
assert.strictEqual(lines('H3C Comware Platform Software, Software Version 7.1.070, Release 6616', 'H3C S5130-28S-HI',
    'Copyright (c) 2004-2021 New H3C Technologies Co., Ltd. All rights reserved.').model, 'S5130-28S-HI');
// ENTITY-MIB first; lines that are no model
assert.strictEqual(device([[`.1.3.6.1.2.1.1.1.0 = STRING: "Comware Platform Software\nH3C S5130-28S-HI"`],
    ent(1, 3, 0, 'H3C S5130-28S-HI', 'LS-5130-28S-HI')]).model, 'LS-5130-28S-HI');
assert.strictEqual(lines('Cisco IOS Software, C3560 Software (C3560-IPSERVICESK9-M), Version 15.0(2)SE11, RELEASE SOFTWARE (fc3)',
    'Technical Support: http://www.cisco.com/techsupport', 'Copyright (c) 1986-2017 by Cisco Systems, Inc.',
    'Compiled Wed 06-Sep-17 05:00 by prod_rel_team').model, '');
assert.strictEqual(lines('Huawei Versatile Routing Platform Software',
    ' VRP (R) software,Version 5.170 (S5720 V200R019C10SPC500)', ' Copyright (C) 2007 Huawei Technologies Co., Ltd.').model, '');


// ---- other vendors (template 7.0-17): the version in sysDescr, the model in other places of it
const VERSIONS = [
    ['Juniper Networks, Inc. ex4300-48t Ethernet Switch, kernel JUNOS 21.4R3-S4.9, Build date: 2023-01-01', '21.4R3-S4.9'],
    ['Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8', '4.30.1F'],
    ['ExtremeXOS (X440G2-48p-10G4) version 30.7.1.1 30.7.1.1-patch1-5 by release-manager', '30.7.1.1'],
    ['Extreme SLX9250-32C Switch, SLX Operating System Version 20.4.1a.', '20.4.1a'],
    ['Ruckus Wireless, Inc. ICX7150-48P, IronWare Version 08.0.95dT211 Compiled on Jan 1 2023', '08.0.95dT211'],
    ['HP J9775A 2530-48G Switch, revision YA.16.10.0010, ROM YA.15.19 (/ws/swbuildm)', 'YA.16.10.0010'],
    ['HPE OfficeConnect Switch 1820 24G J9980A, PT.02.09, Linux 3.6.5, U-Boot 2012.10', 'PT.02.09'],
    ['PROCURVE J9028A - PB.03.10', 'PB.03.10'],
    ['Aruba JL659A 6300M 48SR5 CL6 PoE 4SFP56 Swch FL.10.13.1040', 'FL.10.13.1040'],
    ['Dell EMC Networking N1524P, 6.6.0.13, Linux 3.6.5', '6.6.0.13'],
    ['NETGEAR M4300-52G 48x1G 2x10GBASE-T 2xSFP+ Managed Switch, 12.0.17.8, B1.0.0.17', '12.0.17.8'],
    ['USW-Lite-8-PoE, 7.1.66.15890, Linux 3.6.5', '7.1.66.15890'],
    ['USW-Flex 6.6.65.15248', '6.6.65.15248'],
    ['US-8-60W, firmware 4.3.21.11325', '4.3.21.11325'],
    ['WS6-DGS-1210-28/F1 6.20.B007', '6.20.B007'],
    ['VSP-8404 (8.1.0.0)', '8.1.0.0'],
    ['Ethernet Routing Switch 4850GTS  HW:12  FW:5.8.0.1  SW:v5.9.2.011 BN:11 (c) Extreme Networks', '5.9.2.011'],
    ['Extreme Networks, Inc. B5G124-24 Rev 06.81.06.0004', '06.81.06.0004'],
    ['CSS610-8G-2S+ SwOS v2.17', '2.17'],
    ['RouterOS CCR2116-12G-4S+ 7.15.3 (stable)', '7.15.3'],
    ['Allied Telesis router/switch, AW+ v5.4.7-2.1', '5.4.7-2.1'],
    ['TiMOS-B-21.10.R1 both/sar Nokia 7705 SAR', '21.10.R1'],
    ['Siemens, SIMATIC NET, SCALANCE XC208, 6GK5 208-0BA00-2AC2, HW: Version 2, FW: Version V04.03.00, SVPN0000000', 'V04.03.00'],
    ['SONiC Software Version: SONiC.4.2.0-Enterprise_Base - HwSku: DellEMC-S5248f-P-25G - Distribution: Debian 10.13', '4.2.0-Enterprise_Base'],
    ['Hardware Model:EC_AS7326-56X, Software version: OcNOS,6.3.4.42', '6.3.4.42'],
    ['ZXA10 C620, ZTE ZXA10 Software Version: V2.1.0', 'V2.1.0'],
    ['DM4610 8GPON+8GX+4GT+2XS (DmOS version 9.4.0-100-1-gabcdef0123)', '9.4.0-100-1-gabcdef0123'],
    ['XYZ-24 Switch, Hardware Version 1.0.2', ''],               // the hardware's: no software version
    ['Linux sw1 5.10.0-21-amd64 #1 SMP x86_64', ''],
    ['24-port 10/100/1000 Gigabit Switch', ''],
];
for (const [descr, want] of VERSIONS) assert.strictEqual(device([sys(descr)]).version, want, descr);
const MODELS2 = [
    ['HPE OfficeConnect Switch 1820 24G J9980A, PT.02.09, Linux 3.6.5', 'J9980A'],
    ['Aruba Instant On 1930 24G 4SFP/SFP+ Switch JL682A, InstantOn_1930_2.9.0.0 (55), Linux 4.4.120', 'JL682A'],
    ['Ethernet Routing Switch 4850GTS  HW:12  FW:5.8.0.1  SW:v5.9.2.011', 'Ethernet Routing Switch 4850GTS'],
    ['Extreme Networks, Inc. B5G124-24 Rev 06.81.06.0004', 'B5G124-24'],
    ['Foundry Networks, Inc. FWS624G-POE, IronWare Version 04.3.00b', 'FWS624G-POE'],
    ['CSS610-8G-2S+ SwOS v2.17', 'CSS610-8G-2S+'],
    ['RouterOS RBDISC', 'RBDISC'],
    ['USW-Flex 6.6.65.15248', 'USW-Flex'],
    ['Juniper SRX320 gsm-fw', 'SRX320'],
    ['Siemens, SIMATIC NET, SCALANCE XC208, 6GK5 208-0BA00-2AC2, HW: Version 2', 'XC208'],
    ['ArubaOS (MODEL: Aruba7005), Version 8.10.0.1', 'Aruba7005'],
    ['DM4610 8GPON+8GX+4GT+2XS (DmOS version 9.4.0-100-1-gabcdef0123)', 'DM4610'],
    ['ZXA10 C620, ZTE ZXA10 Software Version: V2.1.0', 'C620'],
    ['BDCOM(tm) S2900-24S8C4X Software, Version 2.2.0F Build 100000', 'S2900-24S8C4X'],
    ['1d3f', ''],                                                 // a hash as sysDescr
];
for (const [descr, want] of MODELS2) assert.strictEqual(model(descr), want, descr);
// on later lines of sysDescr: the model and version (Dell Networking OS: not "Operating System Version"), the serial
// number (DCN, SNR, QTech: "Serial No.:..."); Huawei VRP: the version as in ENTITY-MIB; HUAWEI NetEngine
r = lines('Dell Networking OS', 'Operating System Version: 2.0', 'Application Software Version: 9.14(2.4)', 'Series: S4048-ON');
assert.deepStrictEqual([r.model, r.version], ['S4048-ON', '9.14(2.4)']);
r = lines('S5750E-28X-SI Device, Compiled Jan 01 10:00:00 2022', ' SoftWare Version 7.5.3.2(R0004.0300)',
    ' BootRom Version 7.5.25', ' HardWare Version 1.0.1', ' Serial No.:SW000000000000000001', ' All rights reserved');
assert.deepStrictEqual([r.model, r.version, r.serial], ['S5750E-28X-SI', '7.5.3.2(R0004.0300)', 'SW000000000000000001']);
assert.strictEqual(lines('QSW-3400-28T-AC Device, Compiled Jan 01 10:00:00 2020', ' SoftWare Version QSW-3400-28T-AC_6.2.201.20',
    ' BootRom Version QSW-3400-28T-AC_4.30.8').version, '6.2.201.20');
r = lines('S5720-28X-LI-AC', 'Huawei Versatile Routing Platform Software', ' VRP (R) software,Version 5.170 (S5720 V200R019C10SPC500)');
assert.deepStrictEqual([r.model, r.version], ['S5720-28X-LI-AC', '5.170 V200R019C10SPC500']);
assert.strictEqual(lines('Huawei Versatile Routing Platform Software', 'VRP (R) software, Version 8.200 (NetEngine 8000 V800R012C10SPC300)',
    'HUAWEI NetEngine 8000 M14').model, 'NetEngine 8000');
assert.strictEqual(lines('Huawei Versatile Routing Platform Software', 'HUAWEICE6881-48S6CQ').model, 'CE6881-48S6CQ');

// ---- the scalars of the vendors, where ENTITY-MIB has none: Juniper (jnxBoxDescr, jnxBoxSerialNo), TP-Link (model with
// the hardware version, version, serial number), Zyxel, MikroTik, Moxa MX-NOS
const scal = (oid, v) => [`.${oid}.0 = STRING: "${v}"`];
r = device([sys('hostname-without-model'), scal('1.3.6.1.4.1.2636.3.1.2', 'Juniper EX4100-48P Switch'),
    scal('1.3.6.1.4.1.2636.3.1.3', 'AB0000000001')]);
assert.deepStrictEqual([r.model, r.serial], ['EX4100-48P', 'AB0000000001']);
r = device([sys('JetStream 24-Port Gigabit L2+ Managed Switch with 4 10GE SFP+ Slots'),
    scal('1.3.6.1.4.1.11863.6.1.1.5', 'T2600G-28SQ 4.0'), scal('1.3.6.1.4.1.11863.6.1.1.6', '4.0.2 Build 20230101 Rel.12345'),
    scal('1.3.6.1.4.1.11863.6.1.1.8', '2000000000001')]);
assert.deepStrictEqual([r.model, r.version, r.serial], ['T2600G-28SQ', '4.0.2 Build 20230101 Rel.12345', '2000000000001']);
r = device([sys('XGS2220-30'), scal('1.3.6.1.4.1.890.1.15.3.1.6', 'V4.80(ABCD.1) | 01/01/2024'),
    scal('1.3.6.1.4.1.890.1.15.3.1.12', 'S000L00000001'),
    ent(1, 3, 0, 'XGS2220-30', 'XGS2220-30', '', '4.80.12345')]);
assert.deepStrictEqual([r.model, r.version, r.serial], ['XGS2220-30', 'V4.80(ABCD.1)', 'S000L00000001']);
r = device([sys('RouterOS CRS326-24G-2S+'), scal('1.3.6.1.4.1.14988.1.1.4.4', '7.16.2'),
    scal('1.3.6.1.4.1.14988.1.1.7.3', 'HE0000000AB')]);
assert.deepStrictEqual([r.model, r.version, r.serial], ['CRS326-24G-2S+', '7.16.2', 'HE0000000AB']);
r = device([sys('EDS-G4008'), scal('1.3.6.1.4.1.8691.602.1.1.2.2.1', 'v4.0 Build 2023_0101_0000'),
    scal('1.3.6.1.4.1.8691.602.1.1.2.2.3', 'TAAAA0000001')]);
assert.deepStrictEqual([r.model, r.version, r.serial], ['EDS-G4008', 'v4.0 Build 2023_0101_0000', 'TAAAA0000001']);
// a serial number of each unit (D-Link): the first one
r = device([sys('DES-3200-28 Fast Ethernet Switch'), ['.1.3.6.1.4.1.171.12.11.1.9.4.1.17.1 = STRING: "R00000000001"',
    '.1.3.6.1.4.1.171.12.11.1.9.4.1.17.2 = STRING: ""']]);
assert.strictEqual(r.serial, 'R00000000001');
// D-Link: RMON2 probeSoftwareRev, not the software revision of ENTITY-MIB (the boot loader's)
const fw = (i, v) => [`.1.3.6.1.2.1.47.1.1.1.1.9.${i} = STRING: "${v}"`];
r = device([sys('DGS-3000-28X Gigabit Ethernet Switch'), ent(1, 3, 0, 'DGS-3000-28X Gigabit Ethernet Switch', 'DGS-3000-28X',
    'SY00000000001', '4.00.001'), fw(1, '4.04.B005'), ['.1.3.6.1.2.1.16.19.2.0 = STRING: "Build 4.04.B005"']]);
assert.deepStrictEqual([r.model, r.version], ['DGS-3000-28X', '4.04.B005']);
// ISS (Eltex MES24xx, Siemens SCALANCE): the chassis "Network Element", the version of ISS as software revision
r = device([sys('MES2424 28-port 1G/10G Managed Switch'), ent(1, 3, 0, 'Network Element', '', '', '6.2.0'), fw(1, '10.3.6')]);
assert.deepStrictEqual([r.model, r.version], ['MES2424', '10.3.6']);
// Edgecore, FS: the version is the firmware revision of the stack management card only
r = device([sys('ECS4100-28T'), ent(201, 9, 0, 'Primary Stack Management Card', '', 'EC0000000001'), fw(201, '1.2.40.200')]);
assert.deepStrictEqual([r.model, r.version], ['ECS4100-28T', '1.2.40.200']);
// a version is no model (Cumulus); the chassis' model over the series in sysDescr (Alcatel-Lucent OmniStack)
assert.strictEqual(device([sys('Cumulus Linux 5.9.1 (Linux Kernel 6.1.94)'), ent(1, 3, 0, 'Cumulus Networks  VX Chassis', '5.9.1')]).model, '');
assert.strictEqual(device([sys('OmniStack LS 6200'), ent(1, 3, 0, 'OmniStack LS 6224P')]).model, 'OmniStack LS 6224P');

// ------------------------------------------------------------------ texts as Zabbix gives them
// walk[] escapes " and \ in a text
r = device([sys('ACME \\"FastSwitch\\" FS-2400 C:\\\\fw v1.2.3')]);
assert.strictEqual(r.descr, 'ACME "FastSwitch" FS-2400 C:\\fw v1.2.3');
r = run('portx.js', [].concat(eth(1, 'Gi0/1', 1, 3), lagIf(100, 'LAG \\"core\\" a\\\\b'),
    ['.1.2.840.10006.300.43.1.2.1.1.13.1 = INTEGER: 100']).join('\n'));
assert.strictEqual(r.ports['1'].lag, 'LAG "core" a\\b');
const xcvrOf = (descr) => run('dom.js', [`.1.3.6.1.2.1.47.1.1.1.1.2.5 = STRING: "${descr}"`,
    '.1.3.6.1.2.1.47.1.1.1.1.4.5 = INTEGER: 0', '.1.3.6.1.2.1.47.1.3.2.1.2.5.0 = OID: .1.3.6.1.2.1.2.2.1.1.7'].join('\n')).ports['7'].x;
assert.strictEqual(xcvrOf('1000BaseLX \\"SFP\\"'), '1000BaseLX "SFP"');
// a CR alone in a text is no line end: the row is read (the control character left out), the rows after it too
r = device([sys('RTX3510 Rev.23.01.03\rbuild 7', 'rt1')]);
assert.deepStrictEqual([r.model, r.descr], ['RTX3510', 'RTX3510 Rev.23.01.03build 7']);
// a text cut where a character above U+FFFF (a surrogate pair) is: without that character, not with half of it
const cutHex = Array(199).fill('41').concat(['F0', '9F', '98', '80', '61', '00']).join(' ');   // 199 x "A", U+1F600, "a"
r = device([['.1.3.6.1.2.1.1.1.0 = Hex-STRING: ' + cutHex]]);
assert.strictEqual(r.descr, 'A'.repeat(199));
assert.strictEqual(xcvrOf('1000BaseLX-SFP-' + 'x'.repeat(24) + '\u{1F600}yyyy'), '1000BaseLX-SFP-' + 'x'.repeat(24));
// the size of the value in bytes: names that are not ASCII (3 bytes a character) take the place of more ports
const manyLag = [];
for (let i = 1; i <= 3000; i++) {
    manyLag.push(`.1.3.6.1.2.1.2.2.1.3.${i} = INTEGER: 6`,
        `.1.2.840.10006.300.43.1.2.1.1.13.${i} = INTEGER: ${5000 + i % 50}`);
}
for (let a = 0; a < 50; a++) manyLag.push(...lagIf(5000 + a, '集約リンク'.repeat(4) + a));
const lagText = new Function('value', read('portx.js'))(manyLag.join('\n'));
r = JSON.parse(lagText);
assert.ok(Buffer.byteLength(lagText, 'utf8') <= 60000 && r.trunc > 0 && r.trunc + Object.keys(r.ports).length === 3000,
    Buffer.byteLength(lagText, 'utf8') + ' bytes');

console.log('PORT DETAIL / CISCO VLAN / ROUTING / DEVICE TESTS PASSED');
