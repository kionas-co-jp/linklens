// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk (IF-MIB / LLDP-MIB or LLDP-V2-MIB / CISCO-CDP-MIB / Q-BRIDGE-MIB) -> normalized ports JSON
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
var IFTYPE_MATCHES = '{$LINKLENS.IFTYPE.MATCHES}';
var IFNAME_MATCHES = '{$LINKLENS.IFNAME.MATCHES}';
var IFNAME_NOT_MATCHES = '{$LINKLENS.IFNAME.NOT_MATCHES}';
var LOCALPORT_MODE = '{$LINKLENS.LLDP.LOCALPORT.MODE}'; // auto | ifindex | name

function isUnresolved(m) { return m.charAt(0) === '{' && m.charAt(1) === '$'; }
if (isUnresolved(IFTYPE_MATCHES)) { IFTYPE_MATCHES = '^(6|62|69|117)$'; }
if (isUnresolved(IFNAME_MATCHES)) { IFNAME_MATCHES = '.*'; }
if (isUnresolved(IFNAME_NOT_MATCHES)) { IFNAME_NOT_MATCHES = '^$'; }
if (isUnresolved(LOCALPORT_MODE)) { LOCALPORT_MODE = 'auto'; }

var OID = {
    ifDescr: '1.3.6.1.2.1.2.2.1.2.', ifType: '1.3.6.1.2.1.2.2.1.3.', ifSpeed: '1.3.6.1.2.1.2.2.1.5.',
    ifPhys: '1.3.6.1.2.1.2.2.1.6.', ifAdmin: '1.3.6.1.2.1.2.2.1.7.', ifOper: '1.3.6.1.2.1.2.2.1.8.',
    ifName: '1.3.6.1.2.1.31.1.1.1.1.', ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15.', ifAlias: '1.3.6.1.2.1.31.1.1.1.18.',
    ifHCInOctets: '1.3.6.1.2.1.31.1.1.1.6.',
    sysName: '1.3.6.1.2.1.1.5.0',
    locChassisSub: '1.0.8802.1.1.2.1.3.1.0', locChassis: '1.0.8802.1.1.2.1.3.2.0', locSysName: '1.0.8802.1.1.2.1.3.3.0',
    locPort: '1.0.8802.1.1.2.1.3.7.1.', rem: '1.0.8802.1.1.2.1.4.1.1.', remMan: '1.0.8802.1.1.2.1.4.2.1.3.',
    locChassisSubV2: '1.3.111.2.802.1.1.13.1.3.1.0', locChassisV2: '1.3.111.2.802.1.1.13.1.3.2.0',
    locSysNameV2: '1.3.111.2.802.1.1.13.1.3.3.0',
    remV2: '1.3.111.2.802.1.1.13.1.4.1.1.', remManV2: '1.3.111.2.802.1.1.13.1.4.2.1.3.',
    cdp: '1.3.6.1.4.1.9.9.23.1.2.1.1.',
    basePortIf: '1.3.6.1.2.1.17.1.4.1.2.', pvid: '1.3.6.1.2.1.17.7.1.4.5.1.1.',
    vlanName: '1.3.6.1.2.1.17.7.1.4.3.1.1.', vlanEgress: '1.3.6.1.2.1.17.7.1.4.3.1.2.',
    vlanUntagged: '1.3.6.1.2.1.17.7.1.4.3.1.4.'
};

// ---------- walk parser ----------
// walk[] of Zabbix quotes every text and escapes " and \ in it; a text with line breaks goes on over the next lines.
// A quoted text is open until a line ends with an unescaped quote: its lines are never rows, also when they look like
// ones (the LLDP / CDP texts of a neighbor are chosen by whoever plugs a device in: a system description with
// ".1.3.6.1.2.1.2.2.1.3.900001 = INTEGER: 6" on a line of its own must not add a port)
// A CR alone is no line end (net-snmp prints it as it is), nor is U+2028: the value of a row is all that follows.
// "." would stop there and the row would be read as more of the row before; "[\s\S]" does not match the
// characters above U+FFFF in Duktape.
function quoteOpen(s) {
    if (s.charAt(0) !== '"') { return false; }
    if (s.length < 2 || s.charAt(s.length - 1) !== '"') { return true; }
    var n = 0;
    for (var q = s.length - 2; q > 0 && s.charAt(q) === '\\'; q--) { n++; }
    return n % 2 === 1;
}
var vals = {};
var lines = String(value).split(/\r?\n/);
var last = null;
for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    var m = last !== null && quoteOpen(last.raw) ? null
        : ln.match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:([A-Za-z0-9\-]+):\s?)?([^\n]*)$/);
    if (m) {
        last = { type: m[2] || 'STRING', raw: m[3] };
        vals[m[1]] = last;
    }
    else if (last !== null) {
        last.raw += '\n' + ln;
    }
}

function strVal(v) {
    if (!v) { return ''; }
    var s = v.raw;
    if (v.type === 'Hex-STRING') { return trimNul(hexBytes(s)).length ? hexToText(s) : ''; }
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
        s = s.substring(1, s.length - 1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return s;
}
function intVal(v) {
    if (!v) { return null; }
    var m = String(v.raw).match(/-?\d+/g);
    if (!m) { return null; }
    // "up(1)" style -> take number in parentheses (last number)
    return parseInt(m[m.length - 1], 10);
}
// The octets of a hex text ("0A C8 82 32", "0:1a:2b"): the words of one or two hex digits between white space and
// colons, quotes left out. Read character by character: a PortList is 512 octets on a chassis, one per VLAN.
function hexBytes(s) {
    s = String(s);
    var out = [], v = 0, n = 0;     // the word read so far: its value, its length (-1: no octet)
    for (var i = 0; i <= s.length; i++) {
        var c = i < s.length ? s.charCodeAt(i) : 32;
        if (c === 34) { continue; }
        var d = c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1;
        if (d >= 0) {
            if (n >= 0) { v = v * 16 + d; n = n < 2 ? n + 1 : -1; }
        }
        else if (c === 32 || c === 58 || (c >= 9 && c <= 13) || (c > 127 && /\s/.test(s.charAt(i)))) {
            if (n > 0) { out.push(v); }
            v = 0;
            n = 0;
        }
        else { n = -1; }
    }
    return out;
}
// bytes without the NULs some devices pad strings with (TP-Link JetStream: lldpRemSysName "sw07\0\0\0\0\0\0")
function trimNul(b) {
    var n = b.length;
    while (n > 0 && b[n - 1] === 0) { n--; }
    return n === b.length ? b : b.slice(0, n);
}
function bytesPrintable(b) {
    b = trimNul(b);
    if (b.length === 0) { return false; }
    for (var i = 0; i < b.length; i++) {
        if (b[i] < 0x20 || b[i] > 0x7e) { return false; }
    }
    return true;
}
function bytesToText(b) {
    var s = '';
    for (var i = 0; i < b.length; i++) { if (b[i] !== 0) { s += String.fromCharCode(b[i]); } }
    return s;
}
// UTF-8 text (e.g. Japanese port descriptions printed as Hex-STRING), null when the bytes are not printable UTF-8.
// A tab or line break is a space; a character cut at the end is left out, after a whole one (devices cut a text to
// its length in bytes: an ifAlias of 64, an LLDP text of 255)
function utf8Text(b) {
    b = trimNul(b);
    var s = '', wide = false;
    for (var i = 0; i < b.length; i++) {
        var c = b[i], n = 0, cp;
        if (c >= 0x20 && c <= 0x7e) { s += String.fromCharCode(c); continue; }
        if (c === 0x09 || c === 0x0a || c === 0x0d) { s += ' '; continue; }
        if (c >= 0xc2 && c <= 0xdf) { n = 1; cp = c & 0x1f; }
        else if (c >= 0xe0 && c <= 0xef) { n = 2; cp = c & 0x0f; }
        else if (c >= 0xf0 && c <= 0xf4) { n = 3; cp = c & 0x07; }
        else { return null; }
        if (i + n >= b.length) {
            for (var t = i + 1; t < b.length; t++) { if ((b[t] & 0xc0) !== 0x80) { return null; } }
            return wide ? s : null;
        }
        for (var k = 1; k <= n; k++) {
            if ((b[i + k] & 0xc0) !== 0x80) { return null; }
            cp = (cp << 6) | (b[i + k] & 0x3f);
        }
        if ((n === 2 && cp < 0x800) || (n === 3 && (cp < 0x10000 || cp > 0x10ffff)) || (cp >= 0xd800 && cp <= 0xdfff)) {
            return null;
        }
        if (cp >= 0x10000) {
            cp -= 0x10000;
            s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        }
        else { s += String.fromCharCode(cp); }
        wide = true;
        i += n;
    }
    return wide ? s : null;
}
function bytesToMac(b) {
    var o = [];
    for (var i = 0; i < b.length; i++) { o.push((b[i] < 16 ? '0' : '') + b[i].toString(16)); }
    return o.join(':');
}
function bytesText(b) {
    if (bytesPrintable(b)) { return bytesToText(b); }
    var u = utf8Text(b);
    return u !== null ? u : bytesToMac(b);
}
function hexToText(s) {
    return bytesText(hexBytes(s));
}
// The octets of a text value. Zabbix gives octets that are valid UTF-8 as text (a PortList "C2 80" as the one
// character U+0080, the address 10.200.130.50 as three characters): the bytes of its UTF-8.
function utf8Bytes(s) {
    var b = [];
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i), d = s.charCodeAt(i + 1);
        if (c >= 0xd800 && c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
            c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
            i++;
        }
        if (c < 0x80) { b.push(c); }
        else if (c < 0x800) { b.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
        else if (c < 0x10000) { b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
        else { b.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
    }
    return b;
}
function rawBytes(v) {
    if (!v) { return []; }
    if (v.type === 'Hex-STRING') { return hexBytes(v.raw); }
    var s = strVal(v);
    // MAC already formatted like 0:1a:2b:... or 00-1A-...
    if (/^([0-9A-Fa-f]{1,2}[:\- ]){5}[0-9A-Fa-f]{1,2}$/.test(s)) { return hexBytes(s.replace(/-/g, ':')); }
    return utf8Bytes(s);
}
// LLDP ID decoding by subtype (chassis: 4=mac,5=netaddr ; port: 3=mac,4=netaddr)
function decodeId(v, subtype, macSub, addrSub) {
    if (!v) { return ''; }
    var b = rawBytes(v);
    if (subtype === macSub && b.length === 6) { return bytesToMac(b); }
    if (subtype === addrSub && b.length === 5 && b[0] === 1) { return b[1] + '.' + b[2] + '.' + b[3] + '.' + b[4]; }
    if (v.type !== 'Hex-STRING') { return strVal(v); }
    return bytesText(b);
}
function suffixes(prefix) {
    var out = [];
    for (var k in vals) {
        if (vals.hasOwnProperty(k) && k.indexOf(prefix) === 0) { out.push(k.substring(prefix.length)); }
    }
    return out;
}
function norm(s) { return String(s || '').toLowerCase().replace(/\s+/g, ''); }
// the first n characters of a text; a character above U+FFFF is two (a surrogate pair), never cut in the middle
function head(s, n) {
    var c = s.charCodeAt(n - 1);
    return s.substring(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
function trunc(s, n) { s = String(s || ''); return s.length > n ? head(s, n) + '...' : s; }
// The neighbors are what other devices announce: at most NBR_MAX per port (the others counted in nbrs_more), their
// texts cut at TEXT_MAX characters (the longest LLDP allows). A device sending many LLDP / CDP frames, or long ones,
// must not make the port table too large to be stored (Zabbix keeps at most 65,535 bytes of a text value).
var NBR_MAX = 32, TEXT_MAX = 255;
function cut(s) { s = String(s || ''); return s.length > TEXT_MAX ? head(s, TEXT_MAX) : s; }
// The item "Neighbor" (linklens.nbr) holds TEXT_MAX characters: a longer label ends with a number made from the whole
// of it, so that a change after the cut is still a change of the value (template 7.0-21)
function nbrLabel(labels) {
    var s = labels.join(', '), h = 0;
    if (s.length <= TEXT_MAX) { return s; }
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) % 4294967296; }
    var tail = '... #' + ('0000000' + h.toString(16)).slice(-8);
    return head(s, TEXT_MAX - tail.length) + tail;
}
// Where the text in parentheses at the end of s starts ("core-sw01(FDO21120U8N)", white space may follow it): the
// first "(" with no character of `stops` between it and the ")" at the end; -1 when s does not end so. Read once from
// the end: a regular expression starts again at every "(" of a device ID made of them.
function parenTail(s, stops) {
    var end = s.length - 1, open = -1;
    while (end >= 0 && /\s/.test(s.charAt(end))) { end--; }
    if (end < 0 || s.charAt(end) !== ')') { return -1; }
    for (var i = end - 1; i >= 0 && stops.indexOf(s.charAt(i)) < 0; i--) {
        if (s.charAt(i) === '(') { open = i; }
    }
    return open;
}
// a name as two protocols give it: without what follows in parentheses on its last line, the domain, case and spaces
var LINE_ENDS = '\n\r\u2028\u2029';
function shortName(s) {
    s = String(s);
    var open = parenTail(s, LINE_ENDS);
    return norm(open < 0 ? s : s.substring(0, open)).split('.')[0];
}
// What a CDP entry is compared with, to leave out a device that LLDP or another entry already shows on the port: the
// names without domain and the management addresses of the neighbors kept, by "<ifIndex>|<name or address>". Looked
// up, not compared with each neighbor: a port has as many CDP entries as device IDs were sent to it.
var nbrNames = Object.create(null), nbrAddrs = Object.create(null);
function addNeighbor(p, n) {
    if (p.nbrs.length >= NBR_MAX) {
        p.nbrs_more = (p.nbrs_more || 0) + 1;
        return;
    }
    n.sysname = cut(n.sysname);
    n.chassis_id = cut(n.chassis_id);
    n.port_id = cut(n.port_id);
    n.port_desc = cut(n.port_desc);
    p.nbrs.push(n);
    nbrNames[p.ifindex + '|' + shortName(n.sysname)] = true;
    nbrAddrs[p.ifindex + '|' + n.mgmt_ip] = true;
}

// ---------- interfaces ----------
var IFSPEED_MAX = 4294967295;
// byName: by names the device gives, without the names of Object.prototype (a port named "constructor")
var ports = {}, byName = Object.create(null), byMac = {}, macCount = {};
var reType = new RegExp(IFTYPE_MATCHES), reName = new RegExp(IFNAME_MATCHES), reNot = new RegExp(IFNAME_NOT_MATCHES);
var idxs = suffixes(OID.ifDescr).concat(suffixes(OID.ifName));
// Buffalo BS series: ifName is the port name set on the switch ("Port 8" until it is changed, e.g. to "CCTV"), ifDescr
// "2.5 Gigabit Ethernet Interface 8"; the SFP+ port is reported as fibreChannel(56). On a device where a port still
// has its name "Port N", the ports named otherwise are shown as "Port N" with their name as description, and the
// fibreChannel ports as gigabitEthernet(117).
var BUF_DESCR = /^[\w. ]*(?:Ethernet|Fibre Channel) Interface (\d+)$/, bufNum = {}, bufDev = false;
for (var a = 0; a < idxs.length; a++) {
    var bm = strVal(vals[OID.ifDescr + idxs[a]]).match(BUF_DESCR);
    if (!bm) { continue; }
    bufNum[idxs[a]] = bm[1];
    if (strVal(vals[OID.ifName + idxs[a]]) === 'Port ' + bm[1]) { bufDev = true; }
}
for (a = 0; a < idxs.length; a++) {
    var idx = idxs[a];
    if (!/^\d+$/.test(idx) || ports[idx]) { continue; }
    var hs = intVal(vals[OID.ifHighSpeed + idx]), sp = intVal(vals[OID.ifSpeed + idx]);
    // ifSpeed at its maximum means "see ifHighSpeed": unknown without it (Ubiquiti UniFi reports it on every port);
    // ifHighSpeed 0 or at its maximum is none
    var hsOk = hs !== null && hs > 0 && hs < IFSPEED_MAX, spOk = sp !== null && sp < IFSPEED_MAX;
    var speed = hsOk ? hs : (spOk ? Math.round(sp / 1000000) : 0);
    var p = {
        ifindex: parseInt(idx, 10),
        name: strVal(vals[OID.ifName + idx]) || strVal(vals[OID.ifDescr + idx]),
        descr: strVal(vals[OID.ifDescr + idx]),
        alias: strVal(vals[OID.ifAlias + idx]),
        type: intVal(vals[OID.ifType + idx]),
        mac: vals[OID.ifPhys + idx] ? bytesToMac(rawBytes(vals[OID.ifPhys + idx])) : '',
        admin: intVal(vals[OID.ifAdmin + idx]),
        oper: intVal(vals[OID.ifOper + idx]),
        speed: speed,
        // counters / speed available for this port: the port discovery picks the OIDs of the per-port items
        // (64-bit counters, else 32-bit; ifHighSpeed, else ifSpeed). ifSpeed also where ifHighSpeed has no speed and
        // ifSpeed has one; not for a port that reports no speed at all (a port without a link on many devices): the
        // OID of its item would change with the link
        hc: vals[OID.ifHCInOctets + idx] ? 1 : 0,
        hs: hs !== null && (hsOk || !(spOk && sp > 0)) ? 1 : 0,
        pvid: null,
        tagged_vlans: null,
        nbrs: []
    };
    var showType = p.type;
    if (bufDev && bufNum.hasOwnProperty(idx)) {
        if (p.name !== 'Port ' + bufNum[idx]) {
            byName[norm(p.name)] = p;  // the LLDP local port ID may be the name set on the switch
            p.alias = p.alias || p.name;
            p.name = 'Port ' + bufNum[idx];
        }
        if (showType === 56) { showType = 117; }
    }
    p.show = (reType.test(String(showType)) && reName.test(p.name) && !reNot.test(p.name)) ? 1 : 0;
    ports[idx] = p;
    byName[norm(p.name)] = p;
    if (p.descr) { byName[norm(p.descr)] = byName[norm(p.descr)] || p; }
    if (p.mac) { byMac[p.mac] = byMac[p.mac] || p; macCount[p.mac] = (macCount[p.mac] || 0) + 1; }
}

// ---------- VLAN (PVID) ----------
// dot1qPvid is indexed by the bridge port. Comware (H3C, HPE FlexNetwork, NEC QX) and Alcatel-Lucent AOS6 index it by
// the ifIndex, where a bridge port is not its ifIndex (on NEC QX only the link aggregations': Bridge-Aggregation1 is
// bridge port 633, ifIndex 637). The table is read by the ifIndex when more of its rows are the ifIndex of a bridge
// port than a bridge port.
var bps = suffixes(OID.basePortIf), pvIdx = suffixes(OID.pvid), isBp = {}, isBpIf = {}, onBp = 0, onIf = 0;
for (var c = 0; c < bps.length; c++) {
    isBp[bps[c]] = true;
    isBpIf[String(intVal(vals[OID.basePortIf + bps[c]]))] = true;
}
for (c = 0; c < pvIdx.length; c++) {
    if (isBp[pvIdx[c]]) { onBp++; }
    if (isBpIf[pvIdx[c]]) { onIf++; }
}
// A PVID that is no VLAN ID (0: a trunk without a native VLAN, Allied Telesis) is none (template 7.0-15).
function vlanId(v) {
    var n = intVal(v);
    return n !== null && n >= 1 && n <= 4094 ? n : null;
}
if (onIf > onBp) {
    for (c = 0; c < pvIdx.length; c++) {
        var pvi = vlanId(vals[OID.pvid + pvIdx[c]]);
        if (pvi !== null && ports[pvIdx[c]]) { ports[pvIdx[c]].pvid = pvi; }
    }
}
else {
    for (c = 0; c < bps.length; c++) {
        var ifi = intVal(vals[OID.basePortIf + bps[c]]);
        var pv = vlanId(vals[OID.pvid + bps[c]]);
        if (ifi !== null && ports[ifi] && pv !== null) { ports[ifi].pvid = pv; }
    }
}

// ---------- VLAN membership: tagged VLANs per port from the static VLAN table ----------
// dot1qVlanStaticEgressPorts / UntaggedPorts are PortLists (one bit per bridge port, MSB of the first octet =
// port 1). Tagged = egress and not untagged (and not the PVID). Stored as ranges ("10,20,30-40") to keep the
// JSON small on trunks carrying many VLANs; "" = no tagged VLAN, null = the device has no static VLAN table.
function bitPorts(v) {
    // (a list without a port is not decoded: most lists of a chassis, 4094 VLANs x 512 octets)
    if (v && v.type === 'Hex-STRING' && !/[1-9A-Fa-f]/.test(v.raw)) { return []; }
    var b = rawBytes(v), out = [];
    for (var i = 0; i < b.length; i++) {
        if (!b[i]) { continue; }        // most octets of a long list (4094 VLANs x 512 octets on a chassis)
        for (var j = 0; j < 8; j++) { if (b[i] & (0x80 >> j)) { out.push(i * 8 + j + 1); } }
    }
    return out;
}
function vlanRanges(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var j = i;
        while (j + 1 < list.length && list[j + 1] === list[j] + 1) { j++; }
        out.push(j > i ? list[i] + '-' + list[j] : String(list[i]));
        i = j;
    }
    return out.join(',');
}
// the bridge ports of each VLAN (OID suffix = VLAN ID), decoded once, in the order of the VLAN IDs:
// [{vid, egress: [bridge port, ...], untagged: [...]}]
function vlanPorts() {
    var out = [];
    for (var v = 0; v < vids.length; v++) {
        out.push({vid: parseInt(vids[v], 10), egress: bitPorts(vals[OID.vlanEgress + vids[v]]),
            untagged: bitPorts(vals[OID.vlanUntagged + vids[v]])});
    }
    return out;
}
// a VLAN as tagged on the ports that send it, not untagged and not as their PVID
function addTaggedVlan(vl) {
    var untag = {};
    for (var u = 0; u < vl.untagged.length; u++) { untag[vl.untagged[u]] = true; }
    for (var e = 0; e < vl.egress.length; e++) {
        var tp = bpPort[vl.egress[e]];
        if (tp && !untag[vl.egress[e]] && tp.pvid !== vl.vid) { tagged[tp.ifindex].push(vl.vid); }
    }
}
// A PVID that is no VLAN of the port, or 1 on a port that sends VLAN 1 tagged, on a port that sends one VLAN untagged:
// that VLAN (Cisco Small Business, Catalyst 1200 / 1300: dot1qPvid 1 on the access ports of other VLANs and on the
// trunks with another native VLAN; template 7.0-17). Not a PVID of a VLAN the port sends tagged, other than 1 (BUFFALO
// BS-MS2008P: the PVID 300 of a port in VLAN 300 that is marked untagged in VLAN 1). A port without a dot1qPvid: the one
// VLAN it sends untagged (template 7.0-21).
function fixPvid(lists) {
    var egress = {}, untagged = {}, v, j;
    for (v = 0; v < lists.length; v++) {
        var ut = lists[v].untagged, vid = lists[v].vid;
        (egress[vid] = egress[vid] || []).push(lists[v].egress);
        for (j = 0; j < ut.length; j++) { (untagged[ut[j]] = untagged[ut[j]] || []).push(vid); }
    }
    // whether the bridge port sends the VLAN: looked up in the lists (a table of every port and VLAN is too large on
    // a chassis)
    function sends(bp, vid) {
        var n = parseInt(bp, 10), eg = egress[vid] || [];
        if (String(n) !== bp) { return false; }
        for (var e = 0; e < eg.length; e++) { if (eg[e].indexOf(n) >= 0) { return true; } }
        return false;
    }
    for (var bp in bpPort) {
        var p = bpPort[bp], u = untagged[bp] || [];
        if (u.length === 1 && u[0] !== p.pvid && (p.pvid === null || p.pvid === 1 || !sends(bp, p.pvid))) {
            p.pvid = u[0];
        }
    }
}
var vids = suffixes(OID.vlanEgress), bpPort = {}, tagged = {};
// Junos (EX with ELS, QFX): the port lists are text ("3,4434,4443") and the VLAN indexes are its own, not the VLAN IDs
// (template 7.0-17): no VLAN lists and names from this table there, only the PVID (dot1qPvid has the VLAN ID)
var ownIndex = false;
for (var jv = 0; jv < vids.length && !ownIndex; jv++) {
    var lv = vals[OID.vlanEgress + vids[jv]];
    ownIndex = lv && lv.type !== 'Hex-STRING' && /^\d+(,\d+)+$/.test(strVal(lv));
}
if (vids.length > 0 && !ownIndex) {
    for (var c2 = 0; c2 < bps.length; c2++) {
        var ifb = intVal(vals[OID.basePortIf + bps[c2]]);
        if (ifb !== null && ports[ifb]) { bpPort[bps[c2]] = ports[ifb]; tagged[ifb] = []; }
    }
    vids.sort(function (x, y) { return parseInt(x, 10) - parseInt(y, 10); });
    var lists = vlanPorts();
    fixPvid(lists);
    for (var t = 0; t < lists.length; t++) { addTaggedVlan(lists[t]); }
    for (var ti in tagged) {
        if (tagged.hasOwnProperty(ti)) { ports[ti].tagged_vlans = vlanRanges(tagged[ti]); }
    }
}

// ---------- VLAN names (dot1qVlanStaticName): {"10": "DATA", ...} ----------
// For the VLAN choice of the map. Names that only repeat the number ("VLAN0010", "vlan10", "10") are left out, and
// the names stop at VLAN_NAMES_MAX bytes in all: what they take in the value, as UTF-8 with their numbers, quotes and
// escapes (part 0 of the port table carries them next to its ports, and Zabbix keeps at most 65,535 bytes of it).
var VLAN_NAMES_MAX = 6000;
var vlanNames = {}, vnSize = 0, vnIds = ownIndex ? [] : suffixes(OID.vlanName);
vnIds.sort(function (x, y) { return parseInt(x, 10) - parseInt(y, 10); });
for (var vn = 0; vn < vnIds.length; vn++) {
    if (!/^\d+$/.test(vnIds[vn])) { continue; }
    var vname = trunc(cut(strVal(vals[OID.vlanName + vnIds[vn]])).trim(), 32);
    var vnum = parseInt(vnIds[vn], 10);
    if (vname === '' || new RegExp('^(vlan)?\\s*0*' + vnum + '$', 'i').test(vname)) { continue; }
    vnSize += utf8Bytes(JSON.stringify(vname)).length + String(vnum).length + 4;
    if (vnSize > VLAN_NAMES_MAX) { break; }
    vlanNames[String(vnum)] = vname;
}

// ---------- LLDP local port number -> ifIndex ----------
var locMap = {};
// interfaces LLDP never runs on: softwareLoopback(24), l2vlan(135), l3ipvlan(136). Not by type list of the front
// panel: Junos reports neighbors on logical units (ge-0/0/0.0, propVirtual), RouterOS on wlan / EoIP interfaces
var NOT_LLDP_TYPES = { 24: 1, 135: 1, 136: 1 };
function lldpCapable(p) { return p && !NOT_LLDP_TYPES[p.type] ? p : null; }
function mapLocalPort(num) {
    if (locMap.hasOwnProperty(num)) { return locMap[num]; }
    var res = null, sub = null, pid = '';
    if (LOCALPORT_MODE !== 'ifindex') {
        sub = intVal(vals[OID.locPort + '2.' + num]);
        var idv = vals[OID.locPort + '3.' + num];
        pid = (sub === 3) ? decodeId(idv, sub, 3, 4) : strVal(idv);
        var pdesc = strVal(vals[OID.locPort + '4.' + num]);
        // MAC port ID: a port-channel has the MAC of a member (NX-OS), so only the port with that MAC alone, or the
        // port numbered so when its MAC agrees
        if (sub === 3 && ports[num] && ports[num].mac === pid) { res = ports[num]; }
        if (!res && sub === 3 && byMac[pid] && macCount[pid] === 1) { res = byMac[pid]; }
        if (!res && pid && byName[norm(pid)]) { res = byName[norm(pid)]; }
        if (!res && pdesc && byName[norm(pdesc)]) { res = byName[norm(pdesc)]; }
    }
    // by number: not a VLAN interface or loopback (Cisco IE1000: lldpLocPortNum 1 = front port 1, ifIndex 1 = "VLAN 1")
    if (!res && LOCALPORT_MODE !== 'name' && lldpCapable(ports[num])) { res = ports[num]; }
    // last resort: a locally assigned port ID that is the ifIndex (Alcatel-Lucent OmniSwitch: lldpLocPortNum 2089,
    // port ID "101041" = ifIndex of 2/1/41; Junos sends its ifIndex as port ID too)
    if (!res && sub === 7 && /^\d+$/.test(pid) && lldpCapable(ports[pid])) { res = ports[pid]; }
    locMap[num] = res;
    return res;
}
// a local LLDP port that is a separate management port, not an interface of IF-MIB (Aruba CX "mgmt", lldpLocPortNum
// 4000): its neighbor has no port to be shown on and is not counted as unmapped
var OOB_PORT = /^(mgmt|oobm|management)[0-9]*$/i;
function oobPort(num) {
    return OOB_PORT.test(strVal(vals[OID.locPort + '3.' + num])) || OOB_PORT.test(strVal(vals[OID.locPort + '4.' + num]));
}

// The bytes of an LLDP capabilities value (BITS, two octets): "28 00", with the names of the bits after them in some
// formats ("28 00 bridge(2) router(4)"), cut first (a value can be any length: the expression is not linear); or the
// octets as text when they are all printable, STRING: "(" for 0x28 (Allied Telesis sends one octet; template 7.0-15)
function capBytes(v) {
    if (v.type === 'STRING') {
        var t = strVal(v).substring(0, 2), b = [];
        for (var i = 0; i < t.length; i++) { b.push(t.charCodeAt(i) & 0xff); }
        return b;
    }
    return hexBytes(String(v.raw).substring(0, 256).replace(/[a-z\-]+\(\d+\)/gi, ''));
}

// ---------- LLDP remote table: LLDP-MIB, else LLDP-V2-MIB ----------
// LLDP-MIB    lldpRemEntry   <column>.<timeMark>.<lldpLocPortNum>.<remIndex>, local port by mapLocalPort()
// LLDP-V2-MIB lldpV2RemEntry <column>.<timeMark>.<ifIndex>.<destMacAddressIndex>.<remIndex> (IEEE 802.1AB-2009;
//             AlaxalA AX / NEC IP8800 have no LLDP-MIB), local port = ifIndex; columns one higher than in LLDP-MIB
var LLDP_V1 = { rem: OID.rem, man: OID.remMan, keyLen: 3, cols: [4, 5, 6, 7, 8, 9, 10, 12] };
var LLDP_V2 = { rem: OID.remV2, man: OID.remManV2, keyLen: 4, cols: [5, 6, 7, 8, 9, 10, 11, 13], v2: true };
var remKeys = suffixes(OID.rem), lldp = LLDP_V1;
if (remKeys.length === 0) {
    var remKeysV2 = suffixes(OID.remV2);
    if (remKeysV2.length > 0) { lldp = LLDP_V2; remKeys = remKeysV2; }
}
var remotes = {};
for (var r = 0; r < remKeys.length; r++) {
    var parts = remKeys[r].split('.');
    if (parts.length < lldp.keyLen + 1) { continue; }
    var key = parts.slice(1).join('.');
    // id: the entry without its time mark (the management address table may carry another one)
    if (!remotes[key]) { remotes[key] = { lport: parts[2], id: parts.slice(2, lldp.keyLen + 1).join('.'), prefix: key }; }
}
// management addresses: <column>.<entry index>.<address family>.<length>.<address> (IPv4, IPv6), the first of each
var manAddr = {};
var manKeys = suffixes(lldp.man);
for (var q = 0; q < manKeys.length; q++) {
    var mp = manKeys[q].split('.');
    if (mp.length < lldp.keyLen + 2) { continue; }
    var mid = mp.slice(1, lldp.keyLen).join('.');
    var st = parseInt(mp[lldp.keyLen], 10), rest = mp.slice(lldp.keyLen + 1);
    var ma = manAddr[mid] || (manAddr[mid] = { v4: '', v6: '' });
    if (st === 1 && !ma.v4) {
        var ip4 = (rest.length === 5 && rest[0] === '4') ? rest.slice(1) : (rest.length === 4 ? rest : null);
        if (ip4 && ip4.join('.') !== '0.0.0.0') { ma.v4 = ip4.join('.'); }   // 0.0.0.0: none (a server's NIC)
    }
    else if (st === 2 && !ma.v6) {
        var b6 = rest.length === 17 ? rest.slice(1) : rest, h = [];
        for (var z = 0; z + 1 < b6.length; z += 2) {
            h.push(((parseInt(b6[z], 10) << 8) | parseInt(b6[z + 1], 10)).toString(16));
        }
        if (b6.length === 16 && /[1-9a-f]/.test(h.join(''))) { ma.v6 = h.join(':'); }
    }
}
// capabilities (BITS): bit0 other,1 repeater,2 bridge,3 wlan-ap,4 router,5 phone,6 docsis,7 station
function capabilityNames(bytes) {
    var names = ['other', 'repeater', 'bridge', 'wlan', 'router', 'phone', 'docsis', 'station'], out = [];
    if (bytes.length === 0) { return out; }
    for (var cb = 0; cb < 8; cb++) { if (bytes[0] & (0x80 >> cb)) { out.push(names[cb]); } }
    return out;
}
// management address of a remote entry: its IPv4 address, else its IPv6 address ('' when it has none)
function mgmtAddress(rem) {
    var a = manAddr[rem.id];
    return a ? (a.v4 || a.v6) : '';
}
var unmapped = 0, seen = {};
for (var rkey in remotes) {
    if (!remotes.hasOwnProperty(rkey)) { continue; }
    var R = remotes[rkey], cols = lldp.cols;
    var findCol = function (col) { return vals[lldp.rem + col + '.' + R.prefix]; };
    var csub = intVal(findCol(cols[0])), psub = intVal(findCol(cols[2]));
    var n = {
        sysname: strVal(findCol(cols[5])),
        chassis_id: decodeId(findCol(cols[1]), csub, 4, 5),
        chassis_subtype: csub,
        port_id: decodeId(findCol(cols[3]), psub, 3, 4),
        port_subtype: psub,
        port_desc: strVal(findCol(cols[4])),
        sys_desc: trunc(strVal(findCol(cols[6])).replace(/\s+/g, ' '), 160),
        caps: findCol(cols[7]) ? capBytes(findCol(cols[7])) : [],
        mgmt_ip: ''
    };
    n.caps = capabilityNames(n.caps);
    n.mgmt_ip = mgmtAddress(R);
    var lp = lldp.v2 ? (ports[R.lport] || null) : mapLocalPort(R.lport);
    if (!lp) {
        if (lldp.v2 || !oobPort(R.lport)) { unmapped++; }
        continue;
    }
    // the same neighbor once per port, also when it is seen by several agents (LLDP-V2-MIB: destination MACs) or kept
    // under two time marks (LLDP-MIB: an agent that keeps the entry from before a change)
    var sk = lp.ifindex + '|' + n.chassis_id + '|' + n.port_id;
    if (seen[sk]) { continue; }
    seen[sk] = true;
    addNeighbor(lp, n);
}

// ---------- CDP (CISCO-CDP-MIB cdpCacheTable) ----------
// cdpCacheEntry <column>.<ifIndex>.<deviceIndex>: 3 address type (1 = IPv4, 20 = IPv6), 4 address, 6 device ID,
// 7 device port, 8 platform, 9 capabilities. Added as neighbors with proto "cdp", except where LLDP already shows the
// same device on that port (devices that run both).
// the device ID without the serial number NX-OS adds ("core-sw01.example.local(FDO21120U8N)")
function cdpName(devId) {
    var open = parenTail(devId, ')');
    if (open < 0) { return devId; }
    while (open > 0 && /\s/.test(devId.charAt(open - 1))) { open--; }
    return devId.substring(0, open);
}
function cdpAddress(type, v) {
    if (!v) { return ''; }
    var s = strVal(v), b;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) { return s === '0.0.0.0' ? '' : s; }
    // (the octets of a Hex-STRING as they are: strVal() reads them as a text when they are one)
    b = v.type === 'Hex-STRING' ? hexBytes(v.raw)
        : (/^([0-9A-Fa-f]{1,2}[: ]){3,15}[0-9A-Fa-f]{1,2}$/.test(s) ? hexBytes(s) : rawBytes(v));
    if (type === 1 && b.length === 4) { return b.join('.') === '0.0.0.0' ? '' : b.join('.'); }
    if (type === 20 && b.length === 16) {
        var h = [];
        for (var i = 0; i < 16; i += 2) { h.push(((b[i] << 8) | b[i + 1]).toString(16)); }
        return h.join(':');
    }
    return '';
}
// capabilities (4 octets, big endian): 0x01 router, 0x02 / 0x04 bridge, 0x08 switch, 0x10 host, 0x40 repeater, 0x80 phone
function cdpCaps(v, platform) {
    var b = rawBytes(v), c = 0, out = [];
    for (var i = 0; i < b.length; i++) { c = (c * 256 + b[i]) % 4294967296; }
    if (c & 0x01) { out.push('router'); }
    if (c & 0x0e) { out.push('bridge'); }
    if (/\bAIR-|Aironet|C9[12]\d\dAX|Access ?Point/i.test(platform)) { out.push('wlan'); }
    if (c & 0x80) { out.push('phone'); }
    if ((c & 0x10) && !(c & 0x80)) { out.push('station'); }
    if (c & 0x40) { out.push('repeater'); }
    return out;
}
var cdpKeys = suffixes(OID.cdp + '6.');
for (var ck = 0; ck < cdpKeys.length; ck++) {
    var cix = cdpKeys[ck].split('.');
    var cp = cix.length === 2 ? lldpCapable(ports[cix[0]]) : null;
    if (!cp) { continue; }
    var cdpCol = function (col) { return vals[OID.cdp + col + '.' + cdpKeys[ck]]; };
    // cut first, as every text of a neighbor (cut()): no regular expression goes through a text of any length
    var devId = cut(strVal(cdpCol(6))), platform = cut(strVal(cdpCol(8)));
    var cn = {
        sysname: cdpName(devId),
        chassis_id: '',
        chassis_subtype: null,
        port_id: strVal(cdpCol(7)),
        port_subtype: 5,
        port_desc: '',
        sys_desc: trunc(platform.replace(/\s+/g, ' '), 160),
        caps: cdpCaps(cdpCol(9), platform),
        mgmt_ip: cdpAddress(intVal(cdpCol(3)), cdpCol(4)),
        proto: 'cdp'
    };
    var dup = (cn.sysname && nbrNames[cp.ifindex + '|' + shortName(cn.sysname)])
        || (cn.mgmt_ip && nbrAddrs[cp.ifindex + '|' + cn.mgmt_ip]);
    if (!dup && (cn.sysname || cn.port_id)) { addNeighbor(cp, cn); }
}

// ---------- output ----------
function natCmp(x, y) {
    var ax = String(x.name).match(/(\d+|\D+)/g) || [], ay = String(y.name).match(/(\d+|\D+)/g) || [];
    for (var i = 0; i < Math.min(ax.length, ay.length); i++) {
        var nx = /^\d/.test(ax[i]), ny = /^\d/.test(ay[i]);
        if (nx && ny) { var d = parseInt(ax[i], 10) - parseInt(ay[i], 10); if (d !== 0) { return d; } }
        else if (ax[i] !== ay[i]) { return ax[i] < ay[i] ? -1 : 1; }
    }
    return ax.length - ay.length || x.ifindex - y.ifindex;     // the same name twice: by ifIndex
}
// neighbors by name and port; the same ones (several agents of a device) by chassis ID and port description: one order
// on every engine, else a new order would show as a change of the neighbors
function nbrKey(n) { return [n.sysname + n.port_id, n.chassis_id, n.port_desc]; }
function nbrCmp(u, v) {
    var a = nbrKey(u), b = nbrKey(v);
    for (var i = 0; i < a.length; i++) { if (a[i] !== b[i]) { return a[i] < b[i] ? -1 : 1; } }
    return 0;
}
var list = [];
for (var pk in ports) {
    if (!ports.hasOwnProperty(pk)) { continue; }
    var P = ports[pk];
    P.nbrs.sort(nbrCmp);
    var labels = [];
    for (var w = 0; w < P.nbrs.length; w++) {
        var nb = P.nbrs[w];
        labels.push((nb.sysname || nb.chassis_id) + ' (' + (nb.port_desc && nb.port_subtype === 3 ? nb.port_desc : nb.port_id) + ')');
    }
    P.nbr_label = nbrLabel(labels);
    list.push(P);
}
list.sort(natCmp);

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
// own chassis ID / LLDP system name: LLDP-MIB, else LLDP-V2-MIB; cut as those of a neighbor (a device may send more than
// the 255 octets it is allowed, and part 0 of the port table carries them)
var v1loc = vals.hasOwnProperty(OID.locChassis);
var lcsub = intVal(vals[v1loc ? OID.locChassisSub : OID.locChassisSubV2]);
return zbxText(JSON.stringify({
    v: 1,
    local: {
        chassis_id: cut(decodeId(vals[v1loc ? OID.locChassis : OID.locChassisV2], lcsub, 4, 5)),
        sysname: cut(strVal(vals[OID.locSysName]) || strVal(vals[OID.locSysNameV2]) || strVal(vals[OID.sysName])),
        vlans: vlanNames
    },
    lldp_unmapped: unmapped,
    ports: list
}));
