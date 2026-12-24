// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - per-host statistics of the port table (linklens.ports JSON -> small JSON).
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
// The frontend module reads these instead of every port: summary counts, row counts of the port list (paging
// without loading the hosts before the requested page), and the switch's own chassis ID / sysName (neighbor
// matching for hosts that are not loaded).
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
var d = JSON.parse(value), local = d.local || {};
var s = {
    v: 1, ports: 0, up: 0, down: 0, admin_down: 0, nbr_ports: 0, nbrs: 0, rows: 0, rows_all: 0,
    chassis_id: local.chassis_id || '', sysname: local.sysname || ''
};
for (var i = 0; i < d.ports.length; i++) {
    var p = d.ports[i], n = (p.nbrs || []).length;
    s.rows_all += n || 1; // port list rows: one per neighbor, at least one per port
    if (!p.show) { continue; }
    s.ports++;
    s.rows += n || 1;
    s.nbrs += n;
    if (n) { s.nbr_ports++; }
    if (p.admin === 2) { s.admin_down++; }
    else if (p.oper === 1) { s.up++; }
    else if (p.oper === 2 || p.oper === 6 || p.oper === 7) { s.down++; }
}
return zbxText(JSON.stringify(s));
