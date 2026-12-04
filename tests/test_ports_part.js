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
const v1 = rows(read('sample_walk_v1.txt'));        // SNMPv1, no ifXTable: 32-bit counters, ifSpeed in bps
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
