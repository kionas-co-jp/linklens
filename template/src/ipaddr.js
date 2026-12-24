// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the IP address table (IP-MIB ipAddrTable) -> IPv4 addresses per interface
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Output (stored, read by the LinkLens frontend module and CLI for the L3 view of the map: the subnets of the routers /
// L3 switches and the devices in them):
//   {"v": 1, "a": [[ifIndex, "10.0.0.1", 24], ...], "trunc": <addresses left out for the size>}
// ipAdEntIfIndex (index = the address) and ipAdEntNetMask; sorted by ifIndex, then address. Addresses without an
// interface or with a mask that is not contiguous are left out; loopback (127/8), 0.0.0.0 and link-local (169.254/16)
// too. The rows of the same walk (ARP table) are ignored.
var SIZE_MAX = 60000;

var OID = { ifIndex: '1.3.6.1.2.1.4.20.1.2.', mask: '1.3.6.1.2.1.4.20.1.3.' };

var vals = {};
var lines = String(value).split(/\r?\n/);
for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:[A-Za-z0-9\-]+:\s?)?([^\n]*)$/);
    if (m) { vals[m[1]] = m[2]; }
}

// "255.255.255.0" (IpAddress, with or without MIB), "FF FF FF 00" (Hex-STRING) -> prefix length, null when invalid
function prefixOf(raw) {
    var s = String(raw || '').replace(/"/g, '').replace(/^\s+|\s+$/g, ''), b;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) { b = s.split('.'); }
    else if (/^[0-9A-Fa-f]{2}( [0-9A-Fa-f]{2}){3}$/.test(s)) {
        b = s.split(' ');
        for (var h = 0; h < 4; h++) { b[h] = parseInt(b[h], 16); }
    }
    else { return null; }
    var bits = '';
    for (var j = 0; j < 4; j++) {
        var n = parseInt(b[j], 10);
        if (n > 255) { return null; }
        bits += ('00000000' + n.toString(2)).slice(-8);
    }
    return /^1*0*$/.test(bits) ? bits.indexOf('0') < 0 ? 32 : bits.indexOf('0') : null;
}
function intOf(raw) {
    var d = String(raw || '').match(/-?\d+/g);
    return d ? parseInt(d[d.length - 1], 10) : null;
}

var rows = [];
for (var k in vals) {
    if (k.indexOf(OID.ifIndex) !== 0) { continue; }
    var ip = k.substring(OID.ifIndex.length), o = ip.split('.');
    if (o.length !== 4 || o[0] === '127' || o[0] === '0' || (o[0] === '169' && o[1] === '254')) { continue; }
    var idx = intOf(vals[k]), len = prefixOf(vals[OID.mask + ip]);
    if (idx === null || idx <= 0 || len === null) { continue; }
    rows.push([idx, ip, len]);
}
function ipNum(s) {
    var p = s.split('.');
    return ((+p[0]) * 16777216) + ((+p[1]) * 65536) + ((+p[2]) * 256) + (+p[3]);
}
rows.sort(function (x, y) { return x[0] - y[0] || ipNum(x[1]) - ipNum(y[1]); });

var out = [], size = 30, trunc = 0;
for (var r = 0; r < rows.length; r++) {
    var add = String(rows[r][0]).length + rows[r][1].length + 10;
    if (size + add > SIZE_MAX) { trunc++; continue; }
    out.push(rows[r]);
    size += add;
}
return JSON.stringify({ v: 1, a: out, trunc: trunc });
