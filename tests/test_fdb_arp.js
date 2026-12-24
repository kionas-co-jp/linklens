// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
// Runs the MAC address table / ARP table / IP address preprocessing scripts under Node, with ES5 syntax check (Duktape
// compatibility)
const fs = require('fs');
const assert = require('assert');
const acorn = require('acorn');
const fdbSrc = fs.readFileSync(__dirname + '/../template/src/fdb.js', 'utf8');
const arpSrc = fs.readFileSync(__dirname + '/../template/src/arp.js', 'utf8');
const ipSrc = fs.readFileSync(__dirname + '/../template/src/ipaddr.js', 'utf8');
acorn.parse('function f(value){' + ipSrc + '\n}', {ecmaVersion: 5});
acorn.parse('function f(value){' + fdbSrc + '\n}', {ecmaVersion: 5});
acorn.parse('function f(value){' + arpSrc.split('__PART__').join("'0'") + '\n}', {ecmaVersion: 5});
const fdb = (text) => JSON.parse(new Function('value', fdbSrc)(text));
const arp = (text) => {
    const m = {};
    let trunc = 0;
    for (let k = 0; k < 4; k++) {
        const r = JSON.parse(new Function('value', arpSrc.split('__PART__').join(`'${k}'`))(text));
        assert.strictEqual(r.part, k);
        assert.strictEqual(r.parts, 4);
        for (const mac in r.m) {
            assert.strictEqual(parseInt(mac.slice(10), 16) % 4, k, 'address in its part');
            m[mac] = r.m[mac];
        }
        trunc += r.trunc;
    }
    return {m, trunc};
};
const mac = (s) => s.split(':').map((x) => parseInt(x, 16)).join('.');

// ---- Q-BRIDGE-MIB: bridge ports -> ifIndex, one address once per port (several VLANs), status filter
let r = fdb([
    '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 10101', '.1.3.6.1.2.1.17.1.4.1.2.2 = INTEGER: 10102',
    '.1.3.6.1.2.1.17.1.4.1.2.3 = INTEGER: 10103',
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.10.${mac('00:50:56:aa:00:01')} = INTEGER: 1`,     // PC on port 1
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.20.${mac('00:50:56:aa:00:01')} = INTEGER: 1`,     // same address, other VLAN
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.10.${mac('00:50:56:aa:00:01')} = INTEGER: learned(3)`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.10.${mac('00:50:56:aa:00:02')} = INTEGER: 2`,     // two on port 2
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.10.${mac('00:50:56:aa:00:03')} = INTEGER: 2`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.10.${mac('00:1a:00:00:01:00')} = INTEGER: 0`,     // own address: port 0
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.10.${mac('00:1a:00:00:01:01')} = INTEGER: 3`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.10.${mac('00:1a:00:00:01:01')} = INTEGER: 4`,     // self
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.10.${mac('01:00:5e:00:00:01')} = INTEGER: 3`,     // multicast
    // BRIDGE-MIB rows are not read when Q-BRIDGE-MIB answered
    `.1.3.6.1.2.1.17.4.3.1.2.${mac('00:50:56:aa:00:09')} = INTEGER: 3`,
].join('\n'));
assert.deepStrictEqual(r.ports, {'10101': '005056aa0001', '10102': [2, ['005056aa0002', '005056aa0003']]});
assert.strictEqual(r.macs, 3);

// ---- Allied Telesis AlliedWare Plus: devices on its ports with status mgmt(5) (kept), the addresses learned on a
// link aggregation with port 0 (left out); a static address on a port that is no bridge port nor ifIndex is left out
r = fdb([
    '.1.3.6.1.2.1.2.2.1.1.5001 = INTEGER: 5001', '.1.3.6.1.2.1.2.2.1.1.5002 = INTEGER: 5002',
    '.1.3.6.1.2.1.2.2.1.1.4601 = INTEGER: 4601',
    '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 5001', '.1.3.6.1.2.1.17.1.4.1.2.2 = INTEGER: 5002',
    '.1.3.6.1.2.1.17.1.4.1.2.3 = INTEGER: 4601',
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.78.${mac('00:1a:00:00:02:01')} = INTEGER: 2`,     // neighbor switch on port1.0.2
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.78.${mac('00:1a:00:00:02:01')} = INTEGER: 5`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.78.${mac('00:50:56:cc:00:01')} = INTEGER: 1`,     // PC on port1.0.1
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.78.${mac('00:50:56:cc:00:01')} = INTEGER: 5`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.78.${mac('00:50:56:cc:00:02')} = INTEGER: 0`,     // behind the aggregation
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.78.${mac('00:50:56:cc:00:02')} = INTEGER: 3`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.78.${mac('00:50:56:cc:00:03')} = INTEGER: 3`,     // learned on bridge port 3
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.78.${mac('00:50:56:cc:00:03')} = INTEGER: 3`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.78.${mac('00:1a:00:00:02:99')} = INTEGER: 9`,     // static on port 9: not a port
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.78.${mac('00:1a:00:00:02:99')} = INTEGER: 5`,
].join('\n'));
assert.deepStrictEqual(r.ports, {'5001': '005056cc0001', '5002': '001a00000201', '4601': '005056cc0003'});
// with IEEE8023-LAG-MIB: the device has one link aggregation (4601, bridge port 3): the addresses of port 0 learned
// there (not its own static ones); a port attached to itself (Buffalo) is no aggregation
const AWP_LAG = ['.1.2.840.10006.300.43.1.2.1.1.13.5001 = INTEGER: 0', '.1.2.840.10006.300.43.1.2.1.1.13.5003 = INTEGER: 4601',
    '.1.2.840.10006.300.43.1.2.1.1.13.5004 = INTEGER: 4601', '.1.2.840.10006.300.43.1.2.1.1.13.5005 = INTEGER: 5005'];
const awp0 = [
    '.1.3.6.1.2.1.2.2.1.1.5001 = INTEGER: 5001', '.1.3.6.1.2.1.2.2.1.1.4601 = INTEGER: 4601',
    '.1.3.6.1.2.1.2.2.1.1.4602 = INTEGER: 4602',
    '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 5001', '.1.3.6.1.2.1.17.1.4.1.2.3 = INTEGER: 4601',
    '.1.3.6.1.2.1.17.1.4.1.2.4 = INTEGER: 4602',
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.1.${mac('00:50:56:cc:00:02')} = INTEGER: 0`,      // learned on the aggregation
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.1.${mac('00:50:56:cc:00:02')} = INTEGER: 3`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.78.${mac('00:50:56:cc:00:02')} = INTEGER: 0`,     // the same in another VLAN
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.78.${mac('00:50:56:cc:00:02')} = INTEGER: 3`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.1.${mac('00:50:56:cc:00:04')} = INTEGER: 0`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.1.${mac('00:50:56:cc:00:04')} = INTEGER: 3`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.1.${mac('00:1a:00:00:02:00')} = INTEGER: 0`,      // its own: status self
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.1.${mac('00:1a:00:00:02:00')} = INTEGER: 4`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.1.${mac('00:1a:00:00:02:02')} = INTEGER: 0`,      // static: not learned there
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.1.${mac('00:1a:00:00:02:02')} = INTEGER: 5`,
];
r = fdb(awp0.concat(AWP_LAG).join('\n'));
assert.deepStrictEqual(r.ports, {'4601': [2, ['005056cc0002', '005056cc0004']]});
assert.strictEqual(r.macs, 2);
// two link aggregations: port 0 says nothing
r = fdb(awp0.concat(AWP_LAG, ['.1.2.840.10006.300.43.1.2.1.1.13.5006 = INTEGER: 4602']).join('\n'));
assert.deepStrictEqual(r.ports, {});
// the aggregation is no bridge port: left out
r = fdb(awp0.filter((l) => !l.startsWith('.1.3.6.1.2.1.17.1.4.1.2.3 ')).concat(AWP_LAG).join('\n'));
assert.deepStrictEqual(r.ports, {});

// ---- Huawei VRP (template 7.0-17): no table of Q-BRIDGE-MIB / BRIDGE-MIB, HUAWEI-L2MAM-MIB hwDynFdbPort has the ifIndex
// (index: address, VLAN, VSI name); not used where Q-BRIDGE-MIB or BRIDGE-MIB has the table
const hw = (m, vlan, ifx) => `.1.3.6.1.4.1.2011.5.25.42.2.1.3.1.4.${mac(m)}.${vlan}.1.48 = INTEGER: ${ifx}`;
r = fdb([hw('00:50:56:dd:00:01', 10, 6), hw('00:50:56:dd:00:01', 20, 6), hw('00:50:56:dd:00:02', 10, 7),
    hw('01:00:5e:00:00:01', 10, 7), '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 6'].join('\n'));
assert.deepStrictEqual(r.ports, {'6': '005056dd0001', '7': '005056dd0002'});
assert.strictEqual(r.macs, 2);
r = fdb([hw('00:50:56:dd:00:01', 10, 6), `.1.3.6.1.2.1.17.7.1.2.2.1.2.10.${mac('00:50:56:dd:00:09')} = INTEGER: 1`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.3.10.${mac('00:50:56:dd:00:09')} = INTEGER: 3`, '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 8'].join('\n'));
assert.deepStrictEqual(r.ports, {'8': '005056dd0009'});
r = fdb([hw('00:50:56:dd:00:01', 10, 6), `.1.3.6.1.2.1.17.4.3.1.2.${mac('00:50:56:dd:00:08')} = INTEGER: 1`,
    `.1.3.6.1.2.1.17.4.3.1.3.${mac('00:50:56:dd:00:08')} = INTEGER: 3`, '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 8'].join('\n'));
assert.deepStrictEqual(r.ports, {'8': '005056dd0008'});

// ---- more than 64 addresses: only their number; up to 64: listed (the search finds a device by its address also
// behind an access point or a small switch); the index with the length 6 before the address (ZyXEL, Aruba CX)
const many = (count) => {
    const out = [];
    for (let i = 1; i <= count; i++) out.push(`.1.3.6.1.2.1.17.7.1.2.2.1.2.1.6.${mac('00:50:56:bb:00:' + i.toString(16).padStart(2, '0'))} = INTEGER: 5`);
    return out.join('\n');
};
r = fdb(many(12));
assert.strictEqual(r.ports['5'][0], 12, 'no bridge port table: the bridge port is the ifIndex');
assert.deepStrictEqual(r.ports['5'][1].slice(0, 2).concat(r.ports['5'][1].slice(-1)),
    ['005056bb0001', '005056bb0002', '005056bb000c']);
r = fdb(many(64));
assert.ok(r.ports['5'][0] === 64 && r.ports['5'][1].length === 64, '64 addresses: still listed');
r = fdb(many(65));
assert.deepStrictEqual(r.ports, {'5': 65}, '65 addresses: only the count');
assert.strictEqual(r.macs, 65);

// ---- BRIDGE-MIB indexed by row number, the address in dot1dTpFdbAddress (FortiSwitch, Netonix)
r = fdb([
    '.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 1', '.1.3.6.1.2.1.17.1.4.1.2.2 = INTEGER: 2',
    '.1.3.6.1.2.1.17.4.3.1.1.1 = Hex-STRING: 74 83 C2 58 13 29', '.1.3.6.1.2.1.17.4.3.1.2.1 = INTEGER: 2',
    '.1.3.6.1.2.1.17.4.3.1.1.2 = STRING: 0:4:18:d6:2a:47', '.1.3.6.1.2.1.17.4.3.1.2.2 = INTEGER: 1',
    '.1.3.6.1.2.1.17.4.3.1.1.3 = Hex-STRING: 80 2A A8 D3 0B 1C', '.1.3.6.1.2.1.17.4.3.1.2.3 = INTEGER: 32768',
].join('\n'));
assert.deepStrictEqual(r.ports, {'1': '000418d62a47', '2': '7483c2581329'});
assert.strictEqual(r.unmapped, 1, 'port 32768: no bridge port, no ifIndex');
r = fdb(['.1.3.6.1.2.1.17.1.4.1.2.1 = INTEGER: 1', '.1.3.6.1.2.1.17.4.3.1.1.1 = STRING: "*ABCDE"',
    '.1.3.6.1.2.1.17.4.3.1.2.1 = INTEGER: 1'].join('\n'));
assert.deepStrictEqual(r.ports, {'1': '2a4142434445'}, 'the address as text');

// ---- port numbers that are not bridge ports: the ifIndex itself (Ruijie), else the n-th bridge port (JetStream)
r = fdb([
    '.1.3.6.1.2.1.2.2.1.1.4097 = INTEGER: 4097', '.1.3.6.1.2.1.2.2.1.1.49153 = INTEGER: 49153',
    '.1.3.6.1.2.1.2.2.1.1.49154 = INTEGER: 49154',
    '.1.3.6.1.2.1.17.1.4.1.2.49153 = INTEGER: 49153', '.1.3.6.1.2.1.17.1.4.1.2.49154 = INTEGER: 49154',
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.1.${mac('00:d0:f8:11:33:ff')} = INTEGER: 4097`,
    `.1.3.6.1.2.1.17.7.1.2.2.1.2.1.${mac('24:32:ae:a3:5f:17')} = INTEGER: 2`,
].join('\n'));
assert.deepStrictEqual(r.ports, {'4097': '00d0f81133ff', '49154': '2432aea35f17'});

// ---- empty walk (Cisco IOS: per VLAN only): an empty table
assert.deepStrictEqual(fdb(''), {v: 1, ports: {}, macs: 0, unmapped: 0, trunc: 0});

// ---- size: lists of the ports with the most addresses left out first, under 60,000 bytes
const big = [];
for (let p = 1; p <= 3000; p++) {
    for (let k = 0; k < (p % 3) + 1; k++) {
        big.push(`.1.3.6.1.2.1.17.7.1.2.2.1.2.1.0.80.${p >> 8}.${p & 255}.${k}.1 = INTEGER: ${p}`);
    }
}
const bigText = big.join('\n');
const bigOut = new Function('value', fdbSrc)(bigText);
r = JSON.parse(bigOut);
assert.ok(bigOut.length <= 60000 && r.trunc > 0, 'truncated: ' + bigOut.length);
assert.strictEqual(Object.keys(r.ports).length, 3000, 'every port still counted');
assert.strictEqual(r.ports['3'].length, 12, 'one address: kept');
assert.strictEqual(r.ports['2'], 3, 'three addresses: only the count');
// of the ports with as many addresses the lower ifIndex first: the same ports at every poll, whatever order the
// sort of the engine leaves equal elements in (here: handed the keys in reverse) and whatever the order of the rows
const cutOfTwo = Object.keys(r.ports).filter((p) => p % 3 === 1 && typeof r.ports[p] === 'number').map(Number);
assert.deepStrictEqual([cutOfTwo.length, Math.max(...cutOfTwo)], [381, 1141], 'two addresses: the first 381 ports');
const engineSort = Array.prototype.sort;
let reversedOut;
Array.prototype.sort = function (compare) { return engineSort.call(this.reverse(), compare); };
try { reversedOut = new Function('value', fdbSrc)(bigText); }
finally { Array.prototype.sort = engineSort; }
assert.strictEqual(reversedOut, bigOut, 'equal elements in another order: the same value');
assert.strictEqual(new Function('value', fdbSrc)(big.slice().reverse().join('\n')), bigOut, 'rows in another order');

// ---- ARP: ipNetToPhysicalTable (IPv4 only) and ipNetToMediaTable, invalid entries and broadcast left out,
// the address as Hex-STRING or with the MIB loaded ("0:50:56:..."), split into 4 parts by address
const a = arp([
    '.1.3.6.1.2.1.4.35.1.4.5.1.4.10.0.10.21 = Hex-STRING: 00 50 56 AA 00 01 ',
    '.1.3.6.1.2.1.4.35.1.4.5.2.16.32.1.13.184.0.0.0.0.0.0.0.0.0.0.0.1 = Hex-STRING: 00 50 56 AA 00 05',   // IPv6
    '.1.3.6.1.2.1.4.22.1.2.5.10.0.10.22 = STRING: 0:50:56:aa:0:2',
    '.1.3.6.1.2.1.4.22.1.4.5.10.0.10.22 = INTEGER: dynamic(3)',
    '.1.3.6.1.2.1.4.22.1.2.5.10.0.10.23 = Hex-STRING: 00 50 56 AA 00 03',
    '.1.3.6.1.2.1.4.22.1.4.5.10.0.10.23 = INTEGER: invalid(2)',
    '.1.3.6.1.2.1.4.22.1.2.5.10.0.10.255 = Hex-STRING: FF FF FF FF FF FF',
    '.1.3.6.1.2.1.4.22.1.2.5.10.0.10.24 = Hex-STRING: 00 50 56 AA 00 04',
].join('\n'));
assert.deepStrictEqual(a.m, {'005056aa0001': '10.0.10.21', '005056aa0002': '10.0.10.22', '005056aa0004': '10.0.10.24'});
assert.strictEqual(a.trunc, 0);
// an address whose octets are all printable is printed as text, " and \ escaped ("*ABCDE" = 2a:41:42:43:44:45)
assert.deepStrictEqual(arp(['.1.3.6.1.2.1.4.22.1.2.5.10.0.10.30 = STRING: "*ABCDE"',
    '.1.3.6.1.2.1.4.22.1.2.5.10.0.10.31 = STRING: "*A\\"B\\\\C"'].join('\n')).m,
{'2a4142434445': '10.0.10.30', '2a4122425c43': '10.0.10.31'});

// ---- IP addresses (ipAddrTable): mask as IpAddress (with / without MIB) or Hex-STRING, sorted by ifIndex and address;
// loopback 127/8, 0.0.0.0, link-local and non-contiguous masks left out; /32 kept (the frontend leaves it out); the
// ARP rows of the same walk ignored
const ip = (text) => JSON.parse(new Function('value', ipSrc)(text));
const i3 = ip([
    '.1.3.6.1.2.1.4.20.1.2.10.0.10.2 = INTEGER: 1010',
    '.1.3.6.1.2.1.4.20.1.3.10.0.10.2 = IpAddress: 255.255.255.0',
    '.1.3.6.1.2.1.4.20.1.2.10.0.10.1 = INTEGER: 1010',
    '.1.3.6.1.2.1.4.20.1.3.10.0.10.1 = IpAddress: 255.255.255.0',
    '.1.3.6.1.2.1.4.20.1.2.10.0.255.1 = INTEGER: 5',
    '.1.3.6.1.2.1.4.20.1.3.10.0.255.1 = Hex-STRING: FF FF FF FC',
    '.1.3.6.1.2.1.4.20.1.2.10.255.0.1 = INTEGER: 2000',
    '.1.3.6.1.2.1.4.20.1.3.10.255.0.1 = IpAddress: 255.255.255.255',
    '.1.3.6.1.2.1.4.20.1.2.172.16.0.1 = INTEGER: 7',
    '.1.3.6.1.2.1.4.20.1.3.172.16.0.1 = "255.255.0.0"',
    '.1.3.6.1.2.1.4.20.1.2.127.0.0.1 = INTEGER: 1',
    '.1.3.6.1.2.1.4.20.1.3.127.0.0.1 = IpAddress: 255.0.0.0',
    '.1.3.6.1.2.1.4.20.1.2.169.254.1.1 = INTEGER: 8',
    '.1.3.6.1.2.1.4.20.1.3.169.254.1.1 = IpAddress: 255.255.0.0',
    '.1.3.6.1.2.1.4.20.1.2.10.9.9.9 = INTEGER: 9',
    '.1.3.6.1.2.1.4.20.1.3.10.9.9.9 = IpAddress: 255.0.255.0',
    '.1.3.6.1.2.1.4.20.1.2.10.8.8.8 = INTEGER: 0',
    '.1.3.6.1.2.1.4.20.1.3.10.8.8.8 = IpAddress: 255.255.255.0',
    '.1.3.6.1.2.1.4.22.1.2.5.10.0.10.22 = Hex-STRING: 00 50 56 AA 00 02',
    '.1.3.6.1.2.1.1.3.0 = Timeticks: (123) 0:00:01.23',
].join('\n'));
assert.deepStrictEqual(i3, {v: 1, a: [[5, '10.0.255.1', 30], [7, '172.16.0.1', 16], [1010, '10.0.10.1', 24],
    [1010, '10.0.10.2', 24], [2000, '10.255.0.1', 32]], trunc: 0});
assert.deepStrictEqual(ip('.1.3.6.1.2.1.1.3.0 = Timeticks: (1) 0:00:00.01'), {v: 1, a: [], trunc: 0}, 'L2 switch without addresses');
console.log('FDB / ARP / IP ADDRESS TESTS PASSED');
