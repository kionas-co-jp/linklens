// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
// Runs the preprocessing scripts of the port details (link aggregation, duplex, spanning tree, PoE, optical levels),
// the Cisco VLAN MIBs, the routing neighbors, the routing table and the device (model) under Node, with ES5 syntax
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

// ------------------------------------------------------------------ routing table
// ipCidrRouteTable: ifIndex, type, protocol by destination.mask.TOS.next hop
const ipRoute = (dest, mask, hop, ifIndex, type, proto) => [5, 6, 7].map((c, k) =>
    `.1.3.6.1.2.1.4.24.4.1.${c}.${dest}.${mask}.0.${hop} = INTEGER: ${[ifIndex, type, proto][k]}`);
const groups = (res) => res.r.map((g) => [g[0], g[1], g[2], g[3], g[4].slice().sort()])
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
r = run('routes.js', [].concat(
    ipRoute('0.0.0.0', '0.0.0.0', '203.0.113.2', 21, 4, 14), ipRoute('192.168.60.0', '255.255.255.0', '10.0.255.2', 1900, 4, 13),
    ipRoute('192.168.61.0', '255.255.255.128', '10.0.255.2', 1900, 4, 13), ipRoute('10.0.10.0', '255.255.255.0', '0.0.0.0', 910, 3, 2),
    ipRoute('10.0.10.1', '255.255.255.255', '0.0.0.0', 910, 3, 2), ipRoute('10.66.0.0', '255.255.0.0', '0.0.0.0', 0, 2, 3),
    ipRoute('127.0.0.0', '255.0.0.0', '0.0.0.0', 1, 3, 2), ipRoute('224.0.0.0', '240.0.0.0', '0.0.0.0', 0, 3, 2),
    ipRoute('10.9.0.0', '255.0.255.0', '10.0.255.2', 1900, 4, 3), [UPTIME]).join('\n'));
assert.deepStrictEqual(groups(r), [
    ['', 0, 3, 2, ['10.66.0.0/16']], ['', 910, 2, 3, ['10.0.10.0/24']],
    ['10.0.255.2', 1900, 13, 4, ['192.168.60.0/24', '192.168.61.0/25']], ['203.0.113.2', 21, 14, 4, ['0.0.0.0/0']]],
'loopback, multicast, the own address and a mask with a gap are left out');
assert.strictEqual(r.n, 4 + 1);
assert.strictEqual(r.trunc, 0);

// inetCidrRouteTable: destination type, length, destination, prefix length, policy (an OID), next hop type, length,
// next hop; IPv6 rows are left out
const inetRoute = (dest, len, hop, ifIndex, type, proto) => [7, 8, 9].map((c, k) =>
    `.1.3.6.1.2.1.4.24.7.1.${c}.1.4.${dest}.${len}.2.0.0.1.4.${hop} = INTEGER: ${[ifIndex, type, proto][k]}`);
r = run('routes.js', [].concat(
    inetRoute('0.0.0.0', 0, '10.0.255.1', 1900, 4, 3), inetRoute('192.168.50.0', 24, '10.0.255.1', 1900, 4, 13),
    inetRoute('192.168.60.0', 24, '0.0.0.0', 22, 3, 2), inetRoute('192.168.60.1', 32, '0.0.0.0', 22, 3, 2),
    ['.1.3.6.1.2.1.4.24.7.1.7.2.16.32.1.13.184.0.0.0.0.0.0.0.0.0.0.0.0.32.2.0.0.2.16.254.128.0.0.0.0.0.0.0.0.0.0.0.0.0.1 = INTEGER: 5',
        UPTIME]).join('\n'));
assert.deepStrictEqual(groups(r), [
    ['', 22, 2, 3, ['192.168.60.0/24']], ['10.0.255.1', 1900, 13, 4, ['192.168.50.0/24']], ['10.0.255.1', 1900, 3, 4, ['0.0.0.0/0']]]);

// the routing table item: the table the device fills, only up to {$LINKLENS.ROUTE.MAX} routes
const disc = (text, max) => run('routes_discovery.js', text + '\n' + UPTIME, {'{$LINKLENS.ROUTE.MAX}': String(max)});
assert.deepStrictEqual(disc('.1.3.6.1.2.1.4.24.3.0 = Gauge32: 120', 5000), [{'{#RT}': 'ip', '{#RTIF}': '1.3.6.1.2.1.4.24.4.1.5',
    '{#RTTYPE}': '1.3.6.1.2.1.4.24.4.1.6', '{#RTPROTO}': '1.3.6.1.2.1.4.24.4.1.7'}]);
assert.deepStrictEqual(disc('.1.3.6.1.2.1.4.24.3.0 = Gauge32: 0\n.1.3.6.1.2.1.4.24.6.0 = Gauge32: 40', 5000).map((x) => x['{#RT}']), ['inet']);
assert.deepStrictEqual(disc('.1.3.6.1.2.1.4.24.3.0 = Gauge32: 900000\n.1.3.6.1.2.1.4.24.6.0 = Gauge32: 40', 5000), [], 'a full table is not walked');
assert.deepStrictEqual(disc('.1.3.6.1.2.1.4.24.6.0 = Gauge32: 5001', 5000), []);
assert.deepStrictEqual(disc('.1.3.6.1.2.1.4.24.3.0 = Gauge32: 120', 0), [], 'macro 0: off');
assert.deepStrictEqual(disc('', 5000), []);

// ------------------------------------------------------------------ the device: model, serial number, software version
const sys = (descr, name) => [`.1.3.6.1.2.1.1.1.0 = STRING: "${descr}"`, `.1.3.6.1.2.1.1.5.0 = STRING: "${name || 'sw1'}"`];
const ent = (i, cls, parent, descr, model, serial, sw) => [[2, `STRING: "${descr}"`], [4, `INTEGER: ${parent}`],
    [5, `INTEGER: ${cls}`], [10, `STRING: "${sw || ''}"`], [11, `STRING: "${serial || ''}"`], [13, `STRING: "${model || ''}"`]]
    .map(([c, v]) => `.1.3.6.1.2.1.47.1.1.1.1.${c}.${i} = ${v}`);
const device = (lines) => run('device.js', [].concat(...lines).join('\n'));
const model = (descr) => device([sys(descr)]).model;

// ---- a stack of two: the model of the first member, the members counted; the version of a module (class 9)
r = device([sys('Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.12.4'),
    ent(1, 11, 0, 'c93xx Stack'), ent(1000, 3, 1, 'Cisco Catalyst 9300 Series 48-port PoE+', 'C9300-48P', 'FOC1111A1AA'),
    ent(1001, 9, 1000, 'Switch 1 - Supervisor', '', '', '17.12.04'),
    ent(2000, 3, 1, 'Cisco Catalyst 9300 Series 48-port PoE+', 'C9300-48P', 'FOC2222B2BB'),
    ent(1010, 10, 1000, 'Switch 1 - Power Supply A', 'PWR-C1-715WAC-P', 'ART1')]);
assert.deepStrictEqual(r, {v: 1, model: 'C9300-48P', name: 'Cisco Catalyst 9300 Series 48-port PoE+', members: 2,
    serial: 'FOC1111A1AA', version: '17.12.04',
    descr: 'Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.12.4'});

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
// sysDescr: its first line, as it is
r = device([['.1.3.6.1.2.1.1.1.0 = STRING: "S5720-28X-LI-AC', 'Huawei Versatile Routing Platform Software"']]);
assert.deepStrictEqual([r.model, r.descr], ['S5720-28X-LI-AC', 'S5720-28X-LI-AC']);
// the model on a later line of sysDescr (Comware): the first line stays the description
const lines = (...l) => device([[`.1.3.6.1.2.1.1.1.0 = STRING: "${l.join('\n')}"`, '.1.3.6.1.2.1.1.5.0 = STRING: "Core-L3SW"']]);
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

console.log('PORT DETAIL / CISCO VLAN / ROUTING / DEVICE TESTS PASSED');
