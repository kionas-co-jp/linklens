// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the routing table (IP-FORWARD-MIB) -> IPv4 routes by next hop
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Output (stored, read by the LinkLens frontend module and CLI for the path between two addresses):
//   {"v": 1, "r": [["<next hop>", <ifIndex>, <protocol>, <type>, ["10.1.0.0/16", ...]], ...], "n": <routes>,
//    "trunc": <routes left out for the size>}
//   next hop: "" for a directly connected network
//   protocol (IANAipRouteProtocol): 2 local, 3 static (netmgmt), 8 RIP, 9 IS-IS, 13 OSPF, 14 BGP, 16 EIGRP, ...
//   type: 2 reject, 3 local (directly connected), 4 remote, 5 blackhole
// ipCidrRouteTable (index: destination, mask, TOS, next hop) or inetCidrRouteTable (index: destination type, length,
// destination, prefix length, policy, next hop type, length, next hop): the item walks one of them (the discovery
// chooses). Left out: IPv6, loopback and multicast destinations, and the host routes of the device's own addresses.
var SIZE_MAX = 60000;      // Zabbix keeps at most 65,535 bytes of a text value

var IP = '1.3.6.1.2.1.4.24.4.1.', INET = '1.3.6.1.2.1.4.24.7.1.';
var vals = {};
var lines = String(value).split(/\r?\n/);
for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:([A-Za-z0-9\-]+):\s?)?(.*)$/);
    if (m) { vals[m[1]] = m[3]; }
}
function intVal(s) {
    if (s === undefined) { return null; }
    var m = String(s).match(/-?\d+/g);
    return m ? parseInt(m[m.length - 1], 10) : null;   // "remote(4)" -> 4
}
// prefix length of a mask, -1 when its bits are not contiguous (such a route is left out)
function maskLen(o) {
    var n = 0, end = false;
    for (var j = 0; j < 4; j++) {
        var b = parseInt(o[j], 10), c = 0;
        if (end) {
            if (b !== 0) { return -1; }
            continue;
        }
        while (b & 128) { c++; b = (b << 1) & 255; }
        if (b !== 0) { return -1; }
        n += c;
        end = c < 8;
    }
    return n;
}

var groups = {}, seen = {}, count = 0;
function add(dest, len, hop, ifIndex, type, proto) {
    var first = parseInt(dest[0], 10);
    if (first === 127 || first >= 224 || len < 0 || len > 32) { return; }
    if (len === 32 && type === 3 && (proto === 2 || proto === null)) { return; }      // own address
    var nh = hop === '0.0.0.0' || type === 3 ? '' : hop;
    var key = nh + '|' + (ifIndex || 0) + '|' + (proto || 0) + '|' + (type || 0);
    var g = groups[key] || (groups[key] = [nh, ifIndex || 0, proto || 0, type || 0, []]);
    var prefix = dest.join('.') + '/' + len;
    if (seen[key + '|' + prefix]) { return; }
    seen[key + '|' + prefix] = true;
    g[4].push(prefix);
    count++;
}
for (var k in vals) {
    var o;
    if (k.indexOf(IP + '5.') === 0) {
        var idx = k.substring(IP.length + 2);
        o = idx.split('.');
        if (o.length !== 13) { continue; }
        add(o.slice(0, 4), maskLen(o.slice(4, 8)), o.slice(9, 13).join('.'), intVal(vals[k]),
            intVal(vals[IP + '6.' + idx]), intVal(vals[IP + '7.' + idx]));
    }
    else if (k.indexOf(INET + '7.') === 0) {
        var ix = k.substring(INET.length + 2);
        o = ix.split('.');
        if (o[0] !== '1' || o[1] !== '4' || o.length < 9) { continue; }       // IPv4 destinations only
        var policy = parseInt(o[7], 10), at = 8 + policy;                     // the policy: an OID (length, sub-IDs)
        var hop = o[at] === '1' && o[at + 1] === '4' ? o.slice(at + 2, at + 6).join('.') : '0.0.0.0';
        add(o.slice(2, 6), parseInt(o[6], 10), hop, intVal(vals[k]), intVal(vals[INET + '8.' + ix]),
            intVal(vals[INET + '9.' + ix]));
    }
}

function prefixCmp(a, b) {
    var x = a.split(/[./]/), y = b.split(/[./]/);
    for (var j = 0; j < 5; j++) { if (x[j] !== y[j]) { return parseInt(x[j], 10) - parseInt(y[j], 10); } }
    return 0;
}
var keys = [], list = [], size = 60, trunc = 0;
for (var g in groups) { keys.push(g); }
keys.sort();
// the default route and the short prefixes first: when the table does not fit, the most specific routes are left out
var all = [];
for (var a = 0; a < keys.length; a++) {
    var grp = groups[keys[a]];
    grp[4].sort(prefixCmp);
    for (var b = 0; b < grp[4].length; b++) { all.push([parseInt(grp[4][b].split('/')[1], 10), a, grp[4][b]]); }
    size += JSON.stringify([grp[0], grp[1], grp[2], grp[3], []]).length + 1;
}
var kept = {};
if (size + count * 21 > SIZE_MAX) {
    all.sort(function (x, y) { return x[0] - y[0] || x[1] - y[1] || prefixCmp(x[2], y[2]); });
    for (var c = 0; c < all.length; c++) {
        size += all[c][2].length + 3;
        if (size > SIZE_MAX) { trunc = all.length - c; break; }
        (kept[all[c][1]] = kept[all[c][1]] || {})[all[c][2]] = true;
    }
}
for (var d = 0; d < keys.length; d++) {
    var e = groups[keys[d]], prefixes = e[4];
    if (trunc > 0) {
        prefixes = [];
        for (var f = 0; f < e[4].length; f++) { if (kept[d] && kept[d][e[4][f]]) { prefixes.push(e[4][f]); } }
        if (prefixes.length === 0) { continue; }
    }
    list.push([e[0], e[1], e[2], e[3], prefixes]);
}
return JSON.stringify({ v: 1, r: list, n: count, trunc: trunc });
