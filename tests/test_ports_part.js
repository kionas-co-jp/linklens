// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Kionas Inc.
// Tests the port discovery rows (template/src/ports_discovery.js) and the split of the port table into parts
// (template/src/ports_part.js) under Node, with ES5 syntax check (Duktape).
const fs = require('fs');
const assert = require('assert');
const acorn = require('acorn');
const read = (f) => fs.readFileSync(__dirname + '/' + f, 'utf8');

function script(file, replace) {
    let body = read('../template/src/' + file);
    for (const k in replace || {}) body = body.split(k).join(replace[k]);
    acorn.parse('function f(value){' + body + '\n}', {ecmaVersion: 5}); // throws on ES6 syntax
    return new Function('value', body);
}
const normalize = script('ports_normalize.js', {'{$LINKLENS.IFNAME.NOT_MATCHES}': '^(Vl|Vlan)'});
const discovery = script('ports_discovery.js');
const part = (k) => script('ports_part.js', {'__PART__': JSON.stringify(k)}); // '' = the parts discovery rule

// --- discovery: OIDs of the per-port items chosen per port ---
const rows = (walk) => Object.fromEntries(JSON.parse(discovery(normalize(walk))).map((r) => [r.name, r]));
const v1 = rows(read('sample_walk_v1.txt'));        // no ifXTable (an old device): 32-bit counters, ifSpeed in bps
for (const r of Object.values(v1)) {
    assert.deepStrictEqual([r.in_oid, r.out_oid, r.speed_oid, r.speed_mult],
        ['1.3.6.1.2.1.2.2.1.10', '1.3.6.1.2.1.2.2.1.16', '1.3.6.1.2.1.2.2.1.5', 1], r.name);
}
const sw1 = rows(read('sample_walk_sw1.txt'));      // ifHighSpeed on some ports, no Counter64 in this sample
assert.strictEqual(sw1['Gi1/0/1'].speed_oid, '1.3.6.1.2.1.31.1.1.1.15');
assert.strictEqual(sw1['Gi1/0/1'].speed_mult, 1000000);
assert.strictEqual(sw1['Gi1/0/3'].speed_oid, '1.3.6.1.2.1.2.2.1.5');      // port without ifHighSpeed
assert.strictEqual(sw1['Gi1/0/1'].in_oid, '1.3.6.1.2.1.2.2.1.10');
const hc = rows(read('sample_walk_sw1.txt') + '\n.1.3.6.1.2.1.31.1.1.1.6.1 = Counter64: 18446744073709551000');
assert.strictEqual(hc['Gi1/0/1'].in_oid, '1.3.6.1.2.1.31.1.1.1.6');        // Counter64 present -> 64-bit
assert.strictEqual(hc['Gi1/0/1'].out_oid, '1.3.6.1.2.1.31.1.1.1.10');
assert.strictEqual(hc['Gi1/0/2'].in_oid, '1.3.6.1.2.1.2.2.1.10');          // only for that port
assert.strictEqual(JSON.parse(discovery(JSON.stringify({ports: [{ifindex: 1, name: 'x'}]})))[0].in_oid,
    '1.3.6.1.2.1.31.1.1.1.6');                                              // older JSON without flags
// highest bits per second of the traffic items: 110 % of the speed (Mbps), no limit without a speed
const maxBps = (speed) => JSON.parse(discovery(JSON.stringify({ports: [{ifindex: 1, name: 'x', speed: speed}]})))[0]
    .max_bps;
assert.strictEqual(maxBps(1000), 1100000000);
assert.strictEqual(maxBps(100000), 110000000000);
assert.strictEqual(maxBps(0), '');
assert.strictEqual(maxBps(undefined), '');
// ifHighSpeed 0 on a port with a speed in ifSpeed: the item reads ifSpeed, as the port table does
const slow = rows(['.1.3.6.1.2.1.2.2.1.2.1 = STRING: "Se0"', '.1.3.6.1.2.1.2.2.1.3.1 = INTEGER: 6',
    '.1.3.6.1.2.1.2.2.1.5.1 = Gauge32: 100000000', '.1.3.6.1.2.1.31.1.1.1.15.1 = Gauge32: 0'].join('\n')).Se0;
assert.deepStrictEqual([slow.speed_oid, slow.speed_mult, slow.max_bps], ['1.3.6.1.2.1.2.2.1.5', 1, 110000000]);
// a name that several front panel ports have (a device without ifName that has the same ifDescr on every port): the
// label, which names the graph, has the ifIndex too, as Zabbix takes one graph of a name per host
const labels = (ports) => JSON.parse(discovery(JSON.stringify({ports: ports}))).map((r) => r.label);
assert.deepStrictEqual(labels([{ifindex: 1, name: 'Ethernet Interface', show: 1},
    {ifindex: 2, name: 'Ethernet Interface', show: 1}, {ifindex: 3, name: 'Gi3', show: 1},
    {ifindex: 4, name: 'Gi3', show: 0}, {ifindex: 5, name: 'constructor', show: 1}]),
    ['Ethernet Interface (1)', 'Ethernet Interface (2)', 'Gi3', 'Gi3', 'constructor']);

// --- parts: a switch with 2,304 ports (multi-byte descriptions) ---
const ports = [];
for (let i = 0; i < 2304; i++) {
    ports.push({ifindex: 436207617 + i, name: 'Ethernet' + (1 + (i >> 7)) + '/' + (1 + (i >> 2) % 32) + '/' + (1 + i % 4),
        alias: 'ラック' + (i >> 5) + ' サーバー' + (i % 32), show: 1, nbrs: i % 4 ? [] : [{sysname: 'esx' + i + '.example.local',
            port_id: '00:50:56:aa:bb:cc', port_desc: 'vmnic0', chassis_id: '00:50:56:aa:bb:01', caps: ['bridge']}]});
}
const table = JSON.stringify({v: 1, local: {sysname: 'n9516'}, lldp_unmapped: 3, ports});
const lld = JSON.parse(part('')(table));
const k = lld.length;
assert.ok(k >= Math.ceil(Buffer.byteLength(table, 'utf8') / 48000), 'parts: ' + k);  // about 48 KB each
assert.deepStrictEqual(lld.map((r) => r.part), Array.from({length: k}, (_, i) => String(i)));
const merged = [];
for (let p = 0; p < k; p++) {
    const text = part(String(p))(table), js = JSON.parse(text);
    assert.ok(Buffer.byteLength(text, 'utf8') < 65535, 'part ' + p + ': ' + Buffer.byteLength(text, 'utf8') + ' bytes');
    assert.strictEqual(js.part, p);
    assert.strictEqual(js.parts, k);
    assert.strictEqual('local' in js, p === 0);
    merged.push(...js.ports);
}
assert.deepStrictEqual(merged, ports, 'parts put together = the whole table, in order');
assert.deepStrictEqual(JSON.parse(part('0')(table)).local, {sysname: 'n9516'});
assert.strictEqual(JSON.parse(part('0')(table)).lldp_unmapped, 3);
const extra = JSON.parse(part(String(k + 2))(table));                       // leftover part of a shrunk switch
assert.deepStrictEqual([extra.parts, extra.ports], [k, []]);
// a normal switch fits into one part
assert.strictEqual(JSON.parse(part('')(normalize(read('sample_walk_sw1.txt')))).length, 1);
// a port with LLDP neighbors too large for a part (escaped control characters): its last neighbors are left out
const big = {ifindex: 7, name: 'Gi0/7', show: 1, nbr_label: 'x'.repeat(5000), nbrs: Array.from({length: 32}, (_, i) =>
    ({sysname: '\u0001'.repeat(255) + i, port_id: '\u0001'.repeat(255), port_desc: '', chassis_id: '', caps: []}))};
const bigTable = JSON.stringify({v: 1, local: {}, ports: [{ifindex: 1, name: 'Gi0/1', show: 1, nbrs: []}, big]});
const bigParts = JSON.parse(part('')(bigTable)).length;
for (let p = 0; p < bigParts; p++) {
    const text = part(String(p))(bigTable);
    assert.ok(Buffer.byteLength(text, 'utf8') < 65535, 'part ' + p + ': ' + Buffer.byteLength(text, 'utf8') + ' bytes');
}
const bigPort = JSON.parse(part(String(bigParts - 1))(bigTable)).ports.pop();
assert.ok(bigPort.nbrs.length > 0 && bigPort.nbrs.length + bigPort.nbrs_more === 32 && bigPort.nbr_label.length === 1003,
    JSON.stringify([bigPort.nbrs.length, bigPort.nbrs_more]));
// its label cut where a character above U+FFFF (a surrogate pair) is: without that character, not with half of it
const pairTable = JSON.stringify({v: 1, local: {sysname: 'sw\u{E0100}'}, ports: [Object.assign({}, big,
    {nbr_label: 'x'.repeat(999) + '\u{1F600}' + 'y'.repeat(4000)})]});
const pairPart = JSON.parse(part('0')(pairTable));
assert.strictEqual(pairPart.ports[0].nbr_label, 'x'.repeat(999) + '...');
assert.strictEqual(pairPart.local.sysname, 'sw\u{E0100}');

// --- neighbors announced by other devices: at most 32 per port, texts of at most 255 characters ---
let flood = read('sample_walk_sw1.txt');
for (let i = 1; i <= 40; i++) {
    const key = '0.1.' + (1000 + i);
    flood += '\n.1.0.8802.1.1.2.1.4.1.1.4.' + key + ' = INTEGER: 7' +
        '\n.1.0.8802.1.1.2.1.4.1.1.7.' + key + ' = STRING: "p' + i + '"' +
        '\n.1.0.8802.1.1.2.1.4.1.1.9.' + key + ' = STRING: "' + 'n'.repeat(300) + i + '"';
}
const floodPort = JSON.parse(normalize(flood)).ports.find((p) => p.nbrs_more);
assert.ok(floodPort && floodPort.nbrs.length === 32 && floodPort.nbrs_more >= 8, JSON.stringify(floodPort && floodPort.nbrs_more));
assert.ok(floodPort.nbrs.every((n) => n.sysname.length <= 255));

// --- statistics (template/src/ports_stats.js): summary counts, port list rows, own chassis ID ---
const stats = script('ports_stats.js');
for (const t of [normalize(read('sample_walk_sw1.txt')), table]) {
    const d = JSON.parse(t), st = JSON.parse(stats(t)), shown = d.ports.filter((p) => p.show);
    const state = (p) => (p.admin === 2 ? 'admin' : p.oper === 1 ? 'up' : [2, 6, 7].includes(p.oper) ? 'down' : 'x');
    assert.deepStrictEqual(st, {
        v: 1, ports: shown.length, up: shown.filter((p) => state(p) === 'up').length,
        down: shown.filter((p) => state(p) === 'down').length, admin_down: shown.filter((p) => state(p) === 'admin').length,
        nbr_ports: shown.filter((p) => p.nbrs.length).length, nbrs: shown.reduce((s, p) => s + p.nbrs.length, 0),
        rows: shown.reduce((s, p) => s + Math.max(1, p.nbrs.length), 0),
        rows_all: d.ports.reduce((s, p) => s + Math.max(1, p.nbrs.length), 0),
        chassis_id: (d.local || {}).chassis_id || '', sysname: (d.local || {}).sysname || ''});
}
const st1 = JSON.parse(stats(normalize(read('sample_walk_sw1.txt'))));
assert.strictEqual(st1.chassis_id, '00:1a:2b:3c:4d:00');
assert.ok(st1.rows_all > st1.rows && st1.admin_down === 1, JSON.stringify(st1));   // Vl10 not physical; Gi1/0/3 shut

console.error('ALL ASSERTIONS PASSED (' + k + ' parts for 2,304 ports)');
