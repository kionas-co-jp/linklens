// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - port discovery rows (linklens.ports.live JSON -> LLD rows with the OIDs of the per-port items).
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
// The per-port items read their values natively from the walk (SNMP walk value). The OIDs are chosen here, by one
// script per host and poll, instead of a JavaScript step per item and poll (a 2,304-port switch would run 6,912
// scripts per poll, each with its own copy in the Zabbix configuration cache).
// The result as Zabbix takes it: a character above U+FFFF as a surrogate pair (Duktape has the 4-byte character of a
// value as one character, and Zabbix refuses that one from U+40000 on), no surrogate without its other half
function zbxText(s) {
    return s.replace(/[^\u0000-\uffff]/g, function (ch) {
        var c = ch.charCodeAt(0) - 0x10000;
        return String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 0x3ff));
    }).replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, function (m) {
        return m.length === 2 ? m : '\ufffd';
    });
}
var d = JSON.parse(value), rows = [];
// front panel ports per name (names of the device: none of Object.prototype)
var named = Object.create(null);
for (var n = 0; n < d.ports.length; n++) {
    if (d.ports[n].show) { named[d.ports[n].name] = (named[d.ports[n].name] || 0) + 1; }
}
for (var i = 0; i < d.ports.length; i++) {
    var p = d.ports[i];
    var hc = p.hc !== 0, hs = p.hs !== 0; // older JSON without the flags: 64-bit counters, ifHighSpeed
    rows.push({
        ifindex: p.ifindex, name: p.name, descr: p.descr, alias: p.alias, type: p.type, show: p.show,
        // the name of the graph, one of a name per host in Zabbix: with the ifIndex when several front panel ports
        // have the name (a device without ifName that has the same ifDescr on every port)
        label: p.show && named[p.name] > 1 ? p.name + ' (' + p.ifindex + ')' : p.name,
        in_oid: hc ? '1.3.6.1.2.1.31.1.1.1.6' : '1.3.6.1.2.1.2.2.1.10',    // ifHCInOctets / ifInOctets
        out_oid: hc ? '1.3.6.1.2.1.31.1.1.1.10' : '1.3.6.1.2.1.2.2.1.16',  // ifHCOutOctets / ifOutOctets
        speed_oid: hs ? '1.3.6.1.2.1.31.1.1.1.15' : '1.3.6.1.2.1.2.2.1.5', // ifHighSpeed (Mbps) / ifSpeed (bps)
        speed_mult: hs ? 1000000 : 1,
        // highest bits per second kept by the traffic items (110 % of the speed, as timing can push a full link a bit
        // above it): a rate far above the speed comes from a counter jump or two polls close together. Empty without
        // a speed (no limit).
        max_bps: p.speed > 0 ? p.speed * 1100000 : ''
    });
}
return zbxText(JSON.stringify(rows));
