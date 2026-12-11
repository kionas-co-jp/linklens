// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - port discovery rows (linklens.ports JSON -> LLD rows with the OIDs of the per-port items).
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
// The per-port items read their values natively from the walk (SNMP walk value). The OIDs are chosen here, once per
// discovery, instead of a JavaScript step per item and poll (a 2,304-port switch would run 6,912 scripts per poll,
// each with its own copy in the Zabbix configuration cache).
var d = JSON.parse(value), rows = [];
for (var i = 0; i < d.ports.length; i++) {
    var p = d.ports[i];
    var hc = p.hc !== 0, hs = p.hs !== 0; // older JSON without the flags: 64-bit counters, ifHighSpeed
    rows.push({
        ifindex: p.ifindex, name: p.name, descr: p.descr, alias: p.alias, type: p.type, show: p.show,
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
return JSON.stringify(rows);
