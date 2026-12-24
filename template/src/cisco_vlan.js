// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the Cisco VLAN MIBs -> VLANs per port of Cisco IOS / IOS XE / NX-OS
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Cisco IOS has no Q-BRIDGE-MIB: the port table (linklens.ports) has no VLANs there. The LinkLens frontend module and
// CLI take them from this value where the port table has none.
// Output:
//   {"v": 1, "ports": {"<ifIndex>": {"pvid": 10, "tag": "20,30-40"}, ...}, "vlans": {"10": "DATA", ...},
//    "n": <VLANs of the device>, "trunc": <ports left out for the size>}
//   pvid: the access VLAN (CISCO-VLAN-MEMBERSHIP-MIB vmVlan), on a trunk the native VLAN
//         (CISCO-VTP-MIB vlanTrunkPortNativeVlan)
//   tag:  on a trunk (vlanTrunkPortDynamicStatus trunking) the allowed VLANs (vlanTrunkPortVlansEnabled, 2k, 3k, 4k)
//         that exist on the device (vtpVlanState), without the native one; on an access port the voice VLAN
//         (vmVoiceVlanId). The same form as tagged_vlans of the port table: "10,20,30-40", "" = none.
//   vlans: the VLAN names (vtpVlanName), without the names that only repeat the number
// VLANs 1002-1005 (FDDI / Token Ring defaults) are left out.
var SIZE_MAX = 60000;      // Zabbix keeps at most 65,535 bytes of a text value
var VLAN_NAMES_MAX = 6000;

var OID = {
    vtpState: '1.3.6.1.4.1.9.9.46.1.3.1.1.2.', vtpName: '1.3.6.1.4.1.9.9.46.1.3.1.1.4.',
    vmVlan: '1.3.6.1.4.1.9.9.68.1.2.2.1.2.', voice: '1.3.6.1.4.1.9.9.68.1.5.1.1.1.',
    trunk: '1.3.6.1.4.1.9.9.46.1.6.1.1.'       // + column . ifIndex
};
var COL = { enabled: 4, native: 5, status: 14, enabled2k: 17, enabled3k: 18, enabled4k: 19 };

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
    return m ? parseInt(m[m.length - 1], 10) : null;
}
// The octets of a text value. Zabbix gives octets that are valid UTF-8 as text (the allowed VLANs "C2 80" as the one
// character U+0080): the bytes of its UTF-8.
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
// the octets of a value: Hex-STRING "7F FF ..." (also over several lines); a STRING holds the octets as text
function bytes(oid) {
    var s = vals[oid], out = [], j;
    if (s === undefined) { return out; }
    if (types[oid] === 'Hex-STRING') {
        var b = s.split(/\s+/);
        for (j = 0; j < b.length; j++) { if (/^[0-9A-Fa-f]{2}$/.test(b[j])) { out.push(parseInt(b[j], 16)); } }
        return out;
    }
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
        s = s.substring(1, s.length - 1).replace(/\\(["\\])/g, '$1');     // (walk[] escapes " and \)
    }
    return utf8Bytes(s);
}
function text(oid) {
    var b = bytes(oid), t = '';
    for (var j = 0; j < b.length; j++) { if (b[j] >= 32 && b[j] < 127) { t += String.fromCharCode(b[j]); } }
    return t.replace(/^\s+|\s+$/g, '');
}
function vlanRanges(list) {
    var out = [];
    for (var a = 0; a < list.length; a++) {
        var j = a;
        while (j + 1 < list.length && list[j + 1] === list[j] + 1) { j++; }
        out.push(j > a ? list[a] + '-' + list[j] : String(list[a]));
        a = j;
    }
    return out.join(',');
}
function usable(vid) { return vid !== null && vid >= 1 && vid <= 4094 && (vid < 1002 || vid > 1005); }

// ---------- VLANs of the device (vtpVlanState <domain>.<vlan> = operational) and their names ----------
var exists = {}, vids = [], names = {}, nameSize = 0;
for (var k in vals) {
    if (k.indexOf(OID.vtpState) !== 0) { continue; }
    var idx = k.substring(OID.vtpState.length), vid = parseInt(idx.split('.').pop(), 10);
    if (!usable(vid) || intVal(vals[k]) !== 1 || exists[vid]) { continue; }
    exists[vid] = idx;
    vids.push(vid);
}
vids.sort(function (a, b) { return a - b; });
for (var v = 0; v < vids.length; v++) {
    var name = text(OID.vtpName + exists[vids[v]]);
    if (name.length > 32) { name = name.substring(0, 32) + '...'; }
    if (name === '' || new RegExp('^(vlan)?\\s*0*' + vids[v] + '$', 'i').test(name)) { continue; }
    nameSize += name.length + String(vids[v]).length + 6;
    if (nameSize > VLAN_NAMES_MAX) { break; }
    names[String(vids[v])] = name;
}

// ---------- access ports ----------
var out = {};
for (var a in vals) {
    if (a.indexOf(OID.vmVlan) !== 0) { continue; }
    var av = intVal(vals[a]);
    if (!usable(av)) { continue; }
    var ax = a.substring(OID.vmVlan.length), voice = intVal(vals[OID.voice + ax]);
    out[ax] = { pvid: av, tag: usable(voice) && voice !== av ? String(voice) : '' };
}

// ---------- trunks: the allowed VLANs that exist, without the native one ----------
function allowed(x) {
    var maps = [COL.enabled, COL.enabled2k, COL.enabled3k, COL.enabled4k], set = {};
    for (var mi = 0; mi < maps.length; mi++) {
        var b = bytes(OID.trunk + maps[mi] + '.' + x);
        for (var o = 0; o < b.length; o++) {
            if (b[o] === 0) { continue; }
            for (var bit = 0; bit < 8; bit++) {
                if (b[o] & (0x80 >> bit)) { set[mi * 1024 + o * 8 + bit] = true; }
            }
        }
    }
    return set;
}
var statusPrefix = OID.trunk + COL.status + '.';
for (var t in vals) {
    if (t.indexOf(statusPrefix) !== 0 || intVal(vals[t]) !== 1) { continue; }
    var tx = t.substring(statusPrefix.length), native = intVal(vals[OID.trunk + COL.native + '.' + tx]);
    var set = allowed(tx), list = [];
    for (var e = 0; e < vids.length; e++) {
        if (set[vids[e]] && vids[e] !== native) { list.push(vids[e]); }
    }
    out[tx] = { pvid: usable(native) ? native : null, tag: vlanRanges(list) };
}

var res = { v: 1, ports: out, vlans: names, n: vids.length, trunc: 0 };
var json = JSON.stringify(res);
if (json.length > SIZE_MAX) {
    var keys = [];
    for (var p in out) { keys.push(p); }
    keys.sort(function (x, y) { return parseInt(y, 10) - parseInt(x, 10); });
    var size = json.length;
    for (var z = 0; z < keys.length && size > SIZE_MAX; z++) {
        size -= JSON.stringify(out[keys[z]]).length + keys[z].length + 4;
        delete out[keys[z]];
        res.trunc++;
    }
    json = JSON.stringify(res);
}
return json;
