// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the MAC address table (Q-BRIDGE-MIB / BRIDGE-MIB) -> MAC addresses per port
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Output (stored, read by the LinkLens frontend module and CLI to place devices without LLDP / CDP on the map and to
// find the port a device is connected to):
//   {"v": 1, "ports": {"<ifIndex>": entry, ...}, "macs": <addresses>, "unmapped": <entries without a port>,
//    "trunc": <ports whose addresses were left out for the size>}
//   entry: "001122334455" (one address), [n, ["001122334455", ...]] (2..LIST_MAX addresses) or n (more: only the count)
// Addresses learned, static ones (status mgmt; Allied Telesis AlliedWare Plus reports devices on its ports so too)
// and those of status "other" (some devices report static entries so); not the switch's own ones (self), not invalid
// ones, not those without a port. AlliedWare Plus gives the addresses learned on a link aggregation port 0: they go
// to the link aggregation when the device has one only (IEEE8023-LAG-MIB dot3adAggPortAttachedAggID: the aggregators
// the ports are attached to; an edge switch with its uplink over a link aggregation), else they are left out. A static
// address only on a port that is a bridge port or an ifIndex: not on a port guessed by its number (a CPU port).
// Q-BRIDGE-MIB first (per VLAN: an address counts once per port), BRIDGE-MIB for
// devices without it. The address is the last 6 octets of the index (some devices put its length, 6, before it:
// ZyXEL GS1900, Aruba CX), or, where the index is a row number (FortiSwitch, Netonix), the dot1dTpFdbAddress column.
// Bridge port -> ifIndex: dot1dBasePortIfIndex; a port number that is not a bridge port there is taken as the ifIndex
// when it is one (Ruijie), else as the n-th bridge port (TP-Link JetStream: ports 1.. for bridge ports 49153..);
// without that table, as the ifIndex. Cisco IOS answers BRIDGE-MIB per VLAN only (community@vlan): not readable with
// one walk, the table stays empty there; so do devices with the table in a vendor MIB only, but Huawei VRP (template
// 7.0-17): where neither table of the standard MIBs has a row, HUAWEI-L2MAM-MIB hwDynFdbPort has the ifIndex of the
// learned addresses (index: address, VLAN, VSI name).
// addresses listed per port at most (more: the port leads to further switches). 64: the clients of an access point,
// the virtual machines of a hypervisor and the devices behind a small unmanaged switch are still found by address;
// the map lists the devices of a port up to 8 of them (MAC_EDGE_MAX of the module / CLI)
var LIST_MAX = 64;
var SIZE_MAX = 60000;      // Zabbix keeps at most 65,535 bytes of a text value

var OID = {
    qPort: '1.3.6.1.2.1.17.7.1.2.2.1.2.', qStatus: '1.3.6.1.2.1.17.7.1.2.2.1.3.',
    dAddr: '1.3.6.1.2.1.17.4.3.1.1.', dPort: '1.3.6.1.2.1.17.4.3.1.2.', dStatus: '1.3.6.1.2.1.17.4.3.1.3.',
    basePortIf: '1.3.6.1.2.1.17.1.4.1.2.', ifIndex: '1.3.6.1.2.1.2.2.1.1.',
    aggAttached: '1.2.840.10006.300.43.1.2.1.1.13.', hwPort: '1.3.6.1.4.1.2011.5.25.42.2.1.3.1.4.'
};

var vals = {}, types = {};
var lines = String(value).split(/\r?\n/);
for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:([A-Za-z0-9\-]+):\s?)?([^\n]*)$/);
    if (m) { vals[m[1]] = m[3]; types[m[1]] = m[2] || 'STRING'; }
}

function intVal(s) {
    if (s === undefined) { return null; }
    var m = String(s).match(/-?\d+/g);
    return m ? parseInt(m[m.length - 1], 10) : null;   // "learned(3)" -> 3
}
function hex2(n) { return (n < 16 ? '0' : '') + n.toString(16); }

// the 6 octets of a MAC address value (Hex-STRING "00 50 56 AA BB CC", "0:50:56:aa:bb:cc", or text when all of them
// are printable: "*ABCDE", with " and \ escaped) as decimal strings
function macOctets(oid) {
    var raw = String(vals[oid] || ''), s = raw.replace(/"/g, '').replace(/^\s+|\s+$/g, ''), b = null;
    if (types[oid] === 'Hex-STRING' || /^[0-9A-Fa-f]{2}( [0-9A-Fa-f]{2}){5}$/.test(s)) { b = s.split(/\s+/); }
    else if (/^[0-9A-Fa-f]{1,2}(:[0-9A-Fa-f]{1,2}){5}$/.test(s)) { b = s.split(':'); }
    else if (types[oid] === 'STRING' && /^".*"$/.test(raw)) {
        var t = raw.substring(1, raw.length - 1).replace(/\\(["\\])/g, '$1');
        if (t.length === 6 && !/[^\x20-\x7e]/.test(t)) {
            b = [];
            for (var c = 0; c < 6; c++) { b.push(t.charCodeAt(c).toString(16)); }
        }
    }
    if (!b || b.length !== 6) { return null; }
    for (var j = 0; j < 6; j++) { b[j] = String(parseInt(b[j], 16)); }
    return b;
}

// bridge port -> ifIndex; the ifIndexes of the device
var bp = {}, bpKeys = [], hasBp = false, ifx = {};
for (var k in vals) {
    if (k.indexOf(OID.basePortIf) === 0) {
        bp[k.substring(OID.basePortIf.length)] = intVal(vals[k]);
        bpKeys.push(parseInt(k.substring(OID.basePortIf.length), 10));
        hasBp = true;
    }
    else if (k.indexOf(OID.ifIndex) === 0) { ifx[k.substring(OID.ifIndex.length)] = true; }
}
bpKeys.sort(function (a, b) { return a - b; });
// the only link aggregation of the device (an aggregator other than the port itself, a bridge port): the ifIndex of
// the addresses of port 0; null when there is none or more than one
var aggs = {}, aggN = 0, lag0 = null;
for (var ag in vals) {
    if (ag.indexOf(OID.aggAttached) !== 0) { continue; }
    var av = intVal(vals[ag]);
    if (av !== null && av > 0 && String(av) !== ag.substring(OID.aggAttached.length) && !aggs[av]) { aggs[av] = true; aggN++; lag0 = av; }
}
if (aggN !== 1 || !ifx[String(lag0)]) { lag0 = null; }
else {
    var isBp = false;
    for (var b0 in bp) { if (bp[b0] === lag0) { isBp = true; } }
    if (hasBp && !isBp) { lag0 = null; }
}
function ifIndexOf(port) {
    if (!hasBp) { return port; }
    if (bp[String(port)] !== undefined) { return bp[String(port)]; }
    if (ifx[String(port)]) { return port; }
    return port <= bpKeys.length ? bp[String(bpKeys[port - 1])] : null;
}

// MAC address (6 decimal index octets) -> bridge port
var seen = {};          // "ifIndex|mac" -> true
var ports = {};         // ifIndex -> [mac, ...]
var unmapped = 0, total = {};
function add(port, status, octets, isIf) {
    if (port === 0 && lag0 !== null && status === 3) { port = -1; }    // learned on the link aggregation
    else if (port === null || port <= 0 || status === 2 || status === 4) { return; }
    if (status === 5 && hasBp && bp[String(port)] === undefined && !ifx[String(port)]) { return; }
    var mac = '';
    for (var j = 0; j < 6; j++) { mac += hex2(parseInt(octets[j], 10) & 255); }
    if (mac === '000000000000' || (parseInt(mac.substring(0, 2), 16) & 1)) { return; }  // multicast / broadcast
    var x = port === -1 ? lag0 : isIf ? port : ifIndexOf(port);
    if (x === undefined || x === null) { unmapped++; return; }
    var key = x + '|' + mac;
    if (seen[key]) { return; }
    seen[key] = true;
    total[mac] = true;
    (ports[x] = ports[x] || []).push(mac);
}
var hasQ = false;
for (var q in vals) {
    if (q.indexOf(OID.qPort) === 0) {
        hasQ = true;
        var idx = q.substring(OID.qPort.length), parts = idx.split('.');   // fdbId.m1..m6 (fdbId.6.m1..m6)
        if (parts.length >= 7) { add(intVal(vals[q]), intVal(vals[OID.qStatus + idx]), parts.slice(-6)); }
    }
}
var hasD = false;
if (!hasQ) {
    for (var d in vals) {
        if (d.indexOf(OID.dPort) === 0) {
            hasD = true;
            var didx = d.substring(OID.dPort.length), dparts = didx.split('.');   // m1..m6 (6.m1..m6, or a row number)
            var octets = dparts.length >= 6 ? dparts.slice(-6) : macOctets(OID.dAddr + didx);
            if (octets) { add(intVal(vals[d]), intVal(vals[OID.dStatus + didx]), octets); }
        }
    }
}
if (!hasQ && !hasD) {
    for (var h in vals) {
        if (h.indexOf(OID.hwPort) === 0) {
            var hparts = h.substring(OID.hwPort.length).split('.');      // m1..m6.VLAN.VSI name
            if (hparts.length >= 7) { add(intVal(vals[h]), 3, hparts.slice(0, 6), true); }
        }
    }
}

var out = {}, n = 0, keys = [];
for (var p in ports) {
    var list = ports[p].sort();
    out[p] = list.length === 1 ? list[0] : list.length <= LIST_MAX ? [list.length, list] : list.length;
    keys.push(p);
}
for (var t in total) { n++; }
var res = { v: 1, ports: out, macs: n, unmapped: unmapped, trunc: 0 };
var json = JSON.stringify(res);
if (json.length > SIZE_MAX) {
    // too large (a switch with very many end devices): the lists of the ports with the most addresses go first, of
    // ports with as many the lower ifIndex first (the same ports at every poll: the sort of Duktape is not stable)
    keys.sort(function (a, b) { return ports[b].length - ports[a].length || parseInt(a, 10) - parseInt(b, 10); });
    var size = json.length;
    for (var x = 0; x < keys.length && size > SIZE_MAX; x++) {
        var e = out[keys[x]];
        if (typeof e === 'number') { continue; }
        size -= JSON.stringify(e).length - String(ports[keys[x]].length).length;
        out[keys[x]] = ports[keys[x]].length;
        res.trunc++;
    }
    json = JSON.stringify(res);
}
return json;
