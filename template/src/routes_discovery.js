// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - routing table item of a router / L3 switch: one row when the device has a routing table of
// at most {$LINKLENS.ROUTE.MAX} routes (a full BGP table is not walked), none else
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// ipCidrRouteTable when the device fills it (ipCidrRouteNumber), else inetCidrRouteTable (inetCidrRouteNumber; its
// number counts IPv6 routes too). The row carries the three columns the item walks: ifIndex, type, protocol.
var MAX = parseInt('{$LINKLENS.ROUTE.MAX}', 10);
function number(oid) {
    var m = String(value).match(new RegExp('(?:^|\\n)\\s*\\.?' + oid.replace(/\./g, '\\.') + '\\s*=\\s*[A-Za-z0-9\\-]*:?\\s*(\\d+)'));
    return m ? parseInt(m[1], 10) : null;
}
var ip = number('1.3.6.1.2.1.4.24.3.0'), inet = number('1.3.6.1.2.1.4.24.6.0'), rows = [];
function row(name, prefix, cols) {
    rows.push({ '{#RT}': name, '{#RTIF}': prefix + cols[0], '{#RTTYPE}': prefix + cols[1], '{#RTPROTO}': prefix + cols[2] });
}
if (!isNaN(MAX) && MAX > 0) {
    if (ip !== null && ip > 0) { if (ip <= MAX) { row('ip', '1.3.6.1.2.1.4.24.4.1.', [5, 6, 7]); } }
    else if (inet !== null && inet > 0 && inet <= MAX) { row('inet', '1.3.6.1.2.1.4.24.7.1.', [7, 8, 9]); }
}
return JSON.stringify(rows);
