// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of port details -> link aggregation, duplex, spanning tree state, PoE, MTU per port,
// the ports of a built-in switch (Yamaha RTX), the PoE power sources of the device
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Output (stored, read by the LinkLens frontend module and CLI, which add the fields to the ports of the port table):
//   {"v": 1, "ports": {"<ifIndex>": {"lag": "Po1", "dx": 2, "stp": 2, "poe": [3, 4, 6.3]}, ...}, "half": <ports in
//    half duplex>, "trunc": <ports left out for the size>, "mtu": 1500, "pse": [[1, 370, 52, 1]], "poe_used": 52,
//    "poe_pct": 14.1}
//   lag: name of the link aggregation the port is a member of
//        (IEEE8023-LAG-MIB dot3adAggPortAttachedAggID / SelectedAggID, CISCO-PAGP-MIB pagpGroupIfIndex, else
//        IF-MIB ifStackStatus: the ports below an interface of ifType ieee8023adLag). An aggregator that is an
//        Ethernet port not attached to itself is the number of the aggregation (APRESIA: 1 for the first one): the
//        n-th interface of ifType ieee8023adLag, left out without one.
//   dx:  EtherLike-MIB dot3StatsDuplexStatus 2 half, 3 full (unknown: left out)
//   stp: BRIDGE-MIB dot1dStpPortState 2 blocking, 3 listening, 4 learning, 5 forwarding, 6 broken (disabled: left
//        out). The state of a link aggregation is given to its members. Cisco PVST+: the state in VLAN 1 only.
//        dx and stp only on ports that are up (ifOperStatus): devices report half duplex / blocking on ports
//        without a link (FortiGate, Comware).
//   poe: POWER-ETHERNET-MIB [pethPsePortDetectionStatus (1 disabled, 2 searching, 3 delivering, 4 fault, 5 test,
//        6 other fault), class 0..4 or null, watts or null (CISCO-POWER-ETHERNET-EXT-MIB only)]
//        The port of a PoE row (group.port): Cisco by cpeExtPsePortEntPhyIndex -> entAliasMappingIdentifier; else the
//        port number when it is the ifIndex of an Ethernet port, else the one Ethernet port named <group>/.../<port>.
//   mtu: IF-MIB ifMtu of an Ethernet port or link aggregation when it is not the "mtu" of the device (below); 0 when
//        the device reports one outside 64..65535 there (0 on some ports): not known, so not the one of the device
//   hub: the link states of the ports of a built-in switching hub that IF-MIB has as one interface (Yamaha RTX: LAN1
//        and LAN2 of an RTX3510 are 4 ports each), in the order of their numbers: 1 up, 2 down, 0 unknown. From
//        YAMAHA-RT-INTERFACES yrIfPhysicalPortTable (yrIfInterfaceNum, yrIfPortNumber, yrIfPortLinkState), walked by
//        the item linklens.hub (template 7.0-13), which runs this script too; interface number n is the interface of
//        ifIndex n (named "LANn", checked where the walk has the name). Only interfaces with 2 ports or more.
// A field a device does not report is left out; a port without any field too.
// The device (template 7.0-19):
//   "mtu": the ifMtu most of its Ethernet ports and link aggregations have (a port with another one has its own "mtu"),
//          left out without ifMtu. LinkLens compares the MTU of the two ends of a link.
//   "pse": the power sources of PoE (POWER-ETHERNET-MIB pethMainPseTable, one per stack member or module):
//          [[group, rated power (W), power used (W), status: 1 on, 2 off, 3 faulty], ...], those with a rated power
//   "poe_used": the power used by all of them (W), "poe_pct": the highest share of its rated power that one of them uses
//          (%, one decimal): the items "LinkLens: PoE power used" and "LinkLens: PoE budget utilization". Left out
//          without a power source.
var SIZE_MAX = 60000;      // Zabbix keeps at most 65,535 bytes of a text value

var OID = {
    aggSel: '1.2.840.10006.300.43.1.2.1.1.12.', aggAtt: '1.2.840.10006.300.43.1.2.1.1.13.',
    stack: '1.3.6.1.2.1.31.1.2.1.3.', ifType: '1.3.6.1.2.1.2.2.1.3.', ifName: '1.3.6.1.2.1.31.1.1.1.1.',
    ifDescr: '1.3.6.1.2.1.2.2.1.2.', oper: '1.3.6.1.2.1.2.2.1.8.', duplex: '1.3.6.1.2.1.10.7.2.1.19.', stp: '1.3.6.1.2.1.17.2.15.1.3.',
    basePortIf: '1.3.6.1.2.1.17.1.4.1.2.', pagp: '1.3.6.1.4.1.9.9.98.1.1.1.1.8.',
    poeAdmin: '1.3.6.1.2.1.105.1.1.1.3.', poeStatus: '1.3.6.1.2.1.105.1.1.1.6.', poeClass: '1.3.6.1.2.1.105.1.1.1.10.',
    cpePower: '1.3.6.1.4.1.9.9.402.1.2.1.9.', cpeEnt: '1.3.6.1.4.1.9.9.402.1.2.1.11.',
    entAlias: '1.3.6.1.2.1.47.1.3.2.1.2.', mtu: '1.3.6.1.2.1.2.2.1.4.',
    psePower: '1.3.6.1.2.1.105.1.3.1.1.2.', pseStatus: '1.3.6.1.2.1.105.1.3.1.1.3.', pseUsed: '1.3.6.1.2.1.105.1.3.1.1.4.',
    yrIfNum: '1.3.6.1.4.1.1182.2.3.13.1.4.', yrPortNum: '1.3.6.1.4.1.1182.2.3.13.1.5.',
    yrLink: '1.3.6.1.4.1.1182.2.3.13.1.7.'
};
var HUB_MAX = 64;          // ports of one switching hub
var LAG_TYPE = 161;        // ieee8023adLag
var ETHERNET = { 6: true, 62: true, 69: true, 117: true };
var MTU_MIN = 64, MTU_MAX = 65535;  // ifMtu taken: a device reports 0 or junk on some interfaces

var vals = {}, types = {}, last = null;
// a quoted text (walk[] of Zabbix escapes " and \ in it) is open until a line ends with an unescaped quote: its next
// lines belong to it, also when they look like rows
function quoteOpen(s) {
    if (s.charAt(0) !== '"') { return false; }
    if (s.length < 2 || s.charAt(s.length - 1) !== '"') { return true; }
    var n = 0;
    for (var q = s.length - 2; q > 0 && s.charAt(q) === '\\'; q--) { n++; }
    return n % 2 === 1;
}
var lines = String(value).split(/\r?\n/);
for (var i = 0; i < lines.length; i++) {
    var m = last !== null && quoteOpen(vals[last]) ? null
        : lines[i].match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:([A-Za-z0-9\-]+):\s?)?([^\n]*)$/);
    if (m) { vals[m[1]] = m[3]; types[m[1]] = m[2] || 'STRING'; last = m[1]; }
    else if (last !== null) { vals[last] += '\n' + lines[i]; }
}

function intVal(s) {
    if (s === undefined) { return null; }
    var m = String(s).match(/-?\d+/g);
    return m ? parseInt(m[m.length - 1], 10) : null;   // "full(3)" -> 3
}
function strVal(oid) {
    var s = vals[oid];
    if (s === undefined) { return ''; }
    if (types[oid] === 'Hex-STRING') {
        var b = s.split(/\s+/), t = '';
        for (var j = 0; j < b.length; j++) {
            var c = parseInt(b[j], 16);
            if (c >= 32 && c < 127) { t += String.fromCharCode(c); }
        }
        return t;
    }
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
        s = s.substring(1, s.length - 1).replace(/\\(["\\])/g, '$1');     // (walk[] escapes " and \)
    }
    return s.replace(/^\s+|\s+$/g, '');
}
// the rows of a column: [[index, value], ...]
function column(prefix) {
    var out = [];
    for (var k in vals) {
        if (k.indexOf(prefix) === 0) { out.push([k.substring(prefix.length), vals[k]]); }
    }
    return out;
}

var out = {};
function port(x) { return out[x] || (out[x] = {}); }
function isUp(x) { return intVal(vals[OID.oper + x]) === 1; }
function nameOf(x) { return strVal(OID.ifName + x) || strVal(OID.ifDescr + x) || String(x); }

// ---------- link aggregation: member ifIndex -> aggregation ifIndex ----------
var lagOf = {}, members = {}, lagTypes = [], selfAgg = {};
for (var kt in vals) {
    if (kt.indexOf(OID.ifType) === 0 && intVal(vals[kt]) === LAG_TYPE) { lagTypes.push(parseInt(kt.substring(OID.ifType.length), 10)); }
    else if (kt.indexOf(OID.aggAtt) === 0 && kt.substring(OID.aggAtt.length) === String(intVal(vals[kt]))) {
        selfAgg[kt.substring(OID.aggAtt.length)] = true;
    }
}
lagTypes.sort(function (a, b) { return a - b; });
// the aggregator of IEEE8023-LAG-MIB as an ifIndex: an Ethernet port that is not an aggregator of its own is a number
function aggIfIndex(agg) {
    if (agg === null || !ETHERNET[intVal(vals[OID.ifType + agg])] || selfAgg[String(agg)]) { return agg; }
    return agg >= 1 && agg <= lagTypes.length ? lagTypes[agg - 1] : null;
}
function setLag(member, agg) {
    if (agg === null || agg <= 0 || String(agg) === String(member) || lagOf[member] !== undefined) { return; }
    lagOf[member] = agg;
    (members[agg] = members[agg] || []).push(String(member));
}
var c, r;
c = column(OID.aggAtt);
for (r = 0; r < c.length; r++) { setLag(c[r][0], aggIfIndex(intVal(c[r][1]))); }
c = column(OID.aggSel);
for (r = 0; r < c.length; r++) { setLag(c[r][0], aggIfIndex(intVal(c[r][1]))); }
c = column(OID.pagp);
for (r = 0; r < c.length; r++) { setLag(c[r][0], intVal(c[r][1])); }
// ifStackStatus <higher>.<lower>: the interfaces below a link aggregation (and the ports below these: Junos puts
// the logical unit ge-0/0/0.0 between them)
var lower = {};
c = column(OID.stack);
for (r = 0; r < c.length; r++) {
    var hl = c[r][0].split('.');
    if (hl.length === 2 && hl[0] !== '0' && hl[1] !== '0') { (lower[hl[0]] = lower[hl[0]] || []).push(hl[1]); }
}
for (var h in lower) {
    if (intVal(vals[OID.ifType + h]) !== LAG_TYPE) { continue; }
    for (r = 0; r < lower[h].length; r++) {
        var lo = lower[h][r], below = lower[lo] || [];
        if (intVal(vals[OID.ifType + lo]) === LAG_TYPE) { continue; }
        setLag(lo, parseInt(h, 10));
        for (var b2 = 0; b2 < below.length; b2++) { setLag(below[b2], parseInt(h, 10)); }
    }
}
for (var mb in lagOf) { port(mb).lag = nameOf(lagOf[mb]); }

// ---------- duplex ----------
var half = 0;
c = column(OID.duplex);
for (r = 0; r < c.length; r++) {
    var dx = intVal(c[r][1]);
    if ((dx !== 2 && dx !== 3) || !isUp(c[r][0])) { continue; }
    port(c[r][0]).dx = dx;
    if (dx === 2 && ETHERNET[intVal(vals[OID.ifType + c[r][0]])]) { half++; }
}

// ---------- spanning tree state (bridge port -> ifIndex; a link aggregation: its members) ----------
var hasBp = false;
for (var bk in vals) { if (bk.indexOf(OID.basePortIf) === 0) { hasBp = true; break; } }
c = column(OID.stp);
for (r = 0; r < c.length; r++) {
    var st = intVal(c[r][1]);
    if (st === null || st < 2 || st > 6) { continue; }
    var bx = hasBp ? intVal(vals[OID.basePortIf + c[r][0]]) : parseInt(c[r][0], 10);
    if (bx === null || isNaN(bx)) { continue; }
    var targets = members[bx] || [String(bx)];
    for (var tg = 0; tg < targets.length; tg++) { if (isUp(targets[tg])) { port(targets[tg]).stp = st; } }
}

// ---------- PoE ----------
var ethNames = null;        // [[ifIndex, [numbers of the name]], ...] of the Ethernet ports
function poePort(index) {
    // Cisco: the entity of the port -> its ifIndex ("OID: .1.3.6.1.2.1.2.2.1.1.10101")
    var ent = intVal(vals[OID.cpeEnt + index]);
    if (ent !== null && ent > 0) {
        var alias = vals[OID.entAlias + ent + '.0'];
        var am = alias === undefined ? null : String(alias).match(/1\.3\.6\.1\.2\.1\.2\.2\.1\.1\.(\d+)\s*$/);
        if (am) { return am[1]; }
    }
    var gp = index.split('.');
    if (gp.length !== 2) { return null; }
    if (ETHERNET[intVal(vals[OID.ifType + gp[1]])] && (gp[0] === '1' || groups === 1)) { return gp[1]; }
    if (ethNames === null) {
        ethNames = [];
        var tcol = column(OID.ifType);
        for (var q = 0; q < tcol.length; q++) {
            if (!ETHERNET[intVal(tcol[q][1])]) { continue; }
            var nums = nameOf(tcol[q][0]).match(/\d+/g);
            if (nums && nums.length >= 2) { ethNames.push([tcol[q][0], nums]); }
        }
    }
    var found = null;
    for (var e = 0; e < ethNames.length; e++) {
        var n = ethNames[e][1];
        if (n[n.length - 1] === gp[1] && n[0] === gp[0]) {
            if (found !== null) { return null; }      // two ports named so (Gi1/0/1 and Te1/1/1): not known
            found = ethNames[e][0];
        }
    }
    return found;
}
var poe = column(OID.poeStatus), groupSeen = {}, groups = 0;
for (r = 0; r < poe.length; r++) {
    var g = poe[r][0].split('.')[0];
    if (!groupSeen[g]) { groupSeen[g] = true; groups++; }
}
for (r = 0; r < poe.length; r++) {
    var status = intVal(poe[r][1]), px = poePort(poe[r][0]);
    if (status === null || px === null) { continue; }
    if (intVal(vals[OID.poeAdmin + poe[r][0]]) === 2) { status = 1; }
    var cls = intVal(vals[OID.poeClass + poe[r][0]]);
    var mw = intVal(vals[OID.cpePower + poe[r][0]]);
    port(px).poe = [status, status === 3 && cls !== null && cls >= 1 && cls <= 5 ? cls - 1 : null,
        status === 3 && mw !== null && mw > 0 ? Math.round(mw / 100) / 10 : null];
}

// ---------- the ports of a built-in switching hub (Yamaha RTX) ----------
var hubs = {};
c = column(OID.yrIfNum);
for (r = 0; r < c.length; r++) {
    var ifn = intVal(c[r][1]), pn = intVal(vals[OID.yrPortNum + c[r][0]]), ls = intVal(vals[OID.yrLink + c[r][0]]);
    if (ifn === null || ifn <= 0 || pn === null || pn <= 0) { continue; }
    var named = strVal(OID.ifName + ifn) || strVal(OID.ifDescr + ifn);
    if (named !== '' && named.toUpperCase() !== 'LAN' + ifn) { continue; }
    (hubs[ifn] = hubs[ifn] || []).push([pn, ls === 1 || ls === 2 ? ls : 0]);
}
for (var hx in hubs) {
    var hp = hubs[hx];
    if (hp.length < 2 || hp.length > HUB_MAX) { continue; }
    hp.sort(function (a, b) { return a[0] - b[0]; });
    port(hx).hub = [];
    for (r = 0; r < hp.length; r++) { port(hx).hub.push(hp[r][1]); }
}

// ---------- MTU: the one of most Ethernet ports and link aggregations, the others per port ----------
var mtus = {}, mtuCount = {}, mtuDefault = null;
c = column(OID.mtu);
for (r = 0; r < c.length; r++) {
    var mt = intVal(c[r][1]), ty = intVal(vals[OID.ifType + c[r][0]]);
    if (mt === null || (!ETHERNET[ty] && ty !== LAG_TYPE)) { continue; }
    if (mt < MTU_MIN || mt > MTU_MAX) { port(c[r][0]).mtu = 0; continue; }
    mtus[c[r][0]] = mt;
    mtuCount[mt] = (mtuCount[mt] || 0) + 1;
    if (mtuDefault === null || mtuCount[mt] > mtuCount[mtuDefault] || (mtuCount[mt] === mtuCount[mtuDefault] && mt < mtuDefault)) {
        mtuDefault = mt;
    }
}
for (var mx in mtus) { if (mtus[mx] !== mtuDefault) { port(mx).mtu = mtus[mx]; } }

// ---------- PoE power sources ----------
var pse = [], poeUsed = 0, poePct = null;
c = column(OID.psePower);
for (r = 0; r < c.length; r++) {
    var watts = intVal(c[r][1]), used = intVal(vals[OID.pseUsed + c[r][0]]), pst = intVal(vals[OID.pseStatus + c[r][0]]);
    if (watts === null || watts <= 0 || !/^\d+$/.test(c[r][0])) { continue; }
    used = used !== null && used >= 0 ? used : 0;
    pse.push([parseInt(c[r][0], 10), watts, used, pst === 1 || pst === 2 || pst === 3 ? pst : 0]);
    poeUsed += used;
    var pct = Math.round(used * 1000 / watts) / 10;
    if (poePct === null || pct > poePct) { poePct = pct; }
}
pse.sort(function (a, b) { return a[0] - b[0]; });

// the size of a text as Zabbix stores it: its bytes in UTF-8
function utf8Len(s) {
    try { return unescape(encodeURIComponent(s)).length; } catch (e) { return s.length * 3; }
}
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
var res = { v: 1, ports: out, half: half, trunc: 0 };
if (mtuDefault !== null) { res.mtu = mtuDefault; }
if (pse.length) { res.pse = pse; res.poe_used = poeUsed; res.poe_pct = poePct; }
var json = JSON.stringify(res), size = utf8Len(json);
if (size > SIZE_MAX) {
    // too large (a chassis with thousands of ports): the ports with the highest ifIndex are left out
    var keys = [];
    for (var p in out) { keys.push(p); }
    keys.sort(function (a, b) { return parseInt(b, 10) - parseInt(a, 10); });
    for (var x = 0; x < keys.length && size > SIZE_MAX; x++) {
        size -= utf8Len(JSON.stringify(out[keys[x]])) + keys[x].length + 4;
        delete out[keys[x]];
        res.trunc++;
    }
    json = JSON.stringify(res);
}
return zbxText(json);
