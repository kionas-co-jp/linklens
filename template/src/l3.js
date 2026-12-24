// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of OSPF-MIB / BGP4-MIB -> routing neighbors of a router / L3 switch
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Output (stored, read by the LinkLens frontend module and CLI: the routing neighbors in the L3 view of the map):
//   {"v": 1, "rid": "<OSPF router ID>" | null, "as": <local AS> | null,
//    "ospf": [["<neighbor address>", "<neighbor router ID>", <state>], ...],
//    "bgp": [["<peer address>", <peer AS>, <state>, "<peer BGP identifier>"], ...], "trunc": <neighbors left out>}
//   OSPF state (ospfNbrState): 1 down, 2 attempt, 3 init, 4 two-way, 5 exchange start, 6 exchange, 7 loading, 8 full
//   BGP state (bgpPeerState): 1 idle, 2 connect, 3 active, 4 open sent, 5 open confirm, 6 established
// IPv4 only (the tables of these MIBs). Neighbors in a VRF other than the default one are not in them on most devices.
var NBR_MAX = 500;         // neighbors kept per protocol

var OID = {
    rid: '1.3.6.1.2.1.14.1.1.0', ospfRtr: '1.3.6.1.2.1.14.10.1.3.', ospfState: '1.3.6.1.2.1.14.10.1.6.',
    as: '1.3.6.1.2.1.15.2.0', bgpId: '1.3.6.1.2.1.15.3.1.1.', bgpState: '1.3.6.1.2.1.15.3.1.2.',
    bgpAs: '1.3.6.1.2.1.15.3.1.9.'
};

var vals = {};
var lines = String(value).split(/\r?\n/);
for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:([A-Za-z0-9\-]+):\s?)?([^\n]*)$/);
    if (m) { vals[m[1]] = m[3]; }
}
function intVal(s) {
    if (s === undefined) { return null; }
    var m = String(s).match(/-?\d+/g);
    return m ? parseInt(m[m.length - 1], 10) : null;   // "full(8)" -> 8
}
// an AS number: some agents give a 4-byte one as a signed INTEGER (4200000001 as -94967295)
function asVal(s) {
    var n = intVal(s);
    return n !== null && n < 0 ? n + 4294967296 : n;
}
function ipVal(s) {
    var m = s === undefined ? null : String(s).match(/(\d+\.\d+\.\d+\.\d+)/);
    return m ? m[1] : '';
}
function ipCmp(a, b) {
    var x = a[0].split('.'), y = b[0].split('.');
    for (var j = 0; j < 4; j++) { if (x[j] !== y[j]) { return parseInt(x[j], 10) - parseInt(y[j], 10); } }
    return 0;
}

var ospf = [], bgp = [], trunc = 0, k;
for (k in vals) {
    if (k.indexOf(OID.ospfState) === 0) {
        var idx = k.substring(OID.ospfState.length), o = idx.split('.');      // address (4) . addressless index
        if (o.length >= 4) { ospf.push([o.slice(0, 4).join('.'), ipVal(vals[OID.ospfRtr + idx]), intVal(vals[k])]); }
    }
    else if (k.indexOf(OID.bgpState) === 0) {
        var peer = k.substring(OID.bgpState.length);
        if (peer.split('.').length === 4) {
            bgp.push([peer, asVal(vals[OID.bgpAs + peer]), intVal(vals[k]), ipVal(vals[OID.bgpId + peer])]);
        }
    }
}
ospf.sort(ipCmp);
bgp.sort(ipCmp);
if (ospf.length > NBR_MAX) { trunc += ospf.length - NBR_MAX; ospf = ospf.slice(0, NBR_MAX); }
if (bgp.length > NBR_MAX) { trunc += bgp.length - NBR_MAX; bgp = bgp.slice(0, NBR_MAX); }
var rid = ipVal(vals[OID.rid]);
return JSON.stringify({
    v: 1, rid: rid === '' || rid === '0.0.0.0' ? null : rid, as: asVal(vals[OID.as]) || null,
    ospf: ospf, bgp: bgp, trunc: trunc
});
