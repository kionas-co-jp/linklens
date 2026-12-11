// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the device identity -> model (product number), serial number, software version
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Items: linklens.device (sysDescr, sysName, ENTITY-MIB without the serial numbers) and linklens.device.serial
// (sysName, the chassis' containment, class, model and serial number; template 7.0-13): the frontend takes the serial number from the
// second one, the rest from the first.
// Output (stored, read by the LinkLens frontend module and CLI: the model next to the host name):
//   {"v": 1, "model": "WS-C2960X-48FPS-L" | "", "name": "<product name>" | "", "members": <stack members>,
//    "serial": "<serial number>" | "", "version": "<software version>" | "", "descr": "<sysDescr, first line>"}
// Sources:
//   ENTITY-MIB: the chassis (entPhysicalClass 3) at the top of the tree or in a stack (class 11): model
//     entPhysicalModelName, name entPhysicalDescr when it says more than the model, serial entPhysicalSerialNum,
//     version entPhysicalSoftwareRev (else the one of the first module that has it). A stack or virtual chassis: the
//     first member's, "members" the number of members (1 without a stack).
//   Without a model there: sysDescr or the chassis description when it starts with a model (after a vendor name):
//     "ECS4110-28T", "Dell Networking N2048, 6.1.0.6, ...", "Juniper Networks, Inc. ex3400-48t Ethernet Switch, ...",
//     "RouterOS CRS317-1G-16S+", "ExtremeXOS (X440-24p) version ...", "... running on an Arista Networks DCS-7050TX-64",
//     "Ruijie 10G Routing Switch(S6150-24VS8CQ-X) By Ruijie Networks"; else a line of sysDescr after the first that
//     starts with one (Comware: "Comware Platform Software, ...", then ", NEC QX-S5628GT-4X2Q" or "H3C S5130-28S-HI").
//     Yamaha RTX / SWX: "RTX3510 Rev.23.01.03 (...)", the version "Rev.23.01.03" when ENTITY-MIB has none.
//   SNMPv2-MIB sysDescr (first line): kept as it is, the frontend shows it too.
// Values that are no model ("N/A", "Unknown", "0", the host name, ...) are left out.

var OID = {
    sysDescr: '1.3.6.1.2.1.1.1.0',
    entDescr: '1.3.6.1.2.1.47.1.1.1.1.2.', entIn: '1.3.6.1.2.1.47.1.1.1.1.4.', entClass: '1.3.6.1.2.1.47.1.1.1.1.5.',
    sysName: '1.3.6.1.2.1.1.5.0', entSw: '1.3.6.1.2.1.47.1.1.1.1.10.', entSerial: '1.3.6.1.2.1.47.1.1.1.1.11.', entModel: '1.3.6.1.2.1.47.1.1.1.1.13.'
};

var vals = {}, types = {}, last = null;
var lines = String(value).split(/\r?\n/);
for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:([A-Za-z0-9\-]+):\s?)?(.*)$/);
    if (m) { vals[m[1]] = m[3]; types[m[1]] = m[2] || 'STRING'; last = m[1]; }
    else if (last !== null) { vals[last] += '\n' + lines[i]; }
}

function intVal(s) {
    if (s === undefined) { return null; }
    var mm = String(s).match(/-?\d+/g);
    return mm ? parseInt(mm[mm.length - 1], 10) : null;
}
// text of a value: quotes removed, Hex-STRING decoded (UTF-8 kept), control characters and NUL padding left out;
// lines: the line breaks kept (sysDescr), else all white space as single spaces
function strVal(oid, lines) {
    var s = vals[oid];
    if (s === undefined) { return ''; }
    if (types[oid] === 'Hex-STRING') {
        var b = s.replace(/^\s+|\s+$/g, '').split(/\s+/), enc = '';
        for (var j = 0; j < b.length; j++) {
            var c = parseInt(b[j], 16);
            if (!isNaN(c) && (c >= 32 || c === 10) && c !== 127) { enc += '%' + (c < 16 ? '0' : '') + c.toString(16); }
        }
        try { s = decodeURIComponent(enc); } catch (e) { s = unescape(enc); }
    }
    else if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') { s = s.substring(1, s.length - 1); }
    s = s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, lines ? '' : ' ');
    return lines ? s.replace(/[ \t]+/g, ' ').replace(/^\s+|\s+$/g, '')
        : s.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
}
function trunc(s, n) { return s.length > n ? s.substring(0, n) : s; }
var JUNK = /^(|n\/?a|none|null|unknown|unspecified|not ?specified|default|0+|-+|\.+|x+|to be filled by o\.e\.m\.?)$/i;
var SYSNAME = strVal(OID.sysName).toLowerCase();
function useful(s) { return !JUNK.test(s); }
// some devices give their host name or a word such as "Chassis"
function aModel(s) { return useful(s) && s.toLowerCase() !== SYSNAME && !/^(chassis|system|switch|stack)$/i.test(s); }

// the model at the start of a description: "<vendor> <model> ..." or "<model>" alone, or followed by a comma, a version or
// a word that describes a switch ("SG350-10 10-Port Gigabit ...", "DES-3526 Fast-Ethernet Switch"); else ''
var VENDOR = /^(?:Juniper Networks,? Inc\.|Ruckus Wireless,? Inc\.(?: Stacking System)?|Dell(?: EMC)? Networking|HPE? ANW|HPE?|ProCurve|PROCURVE|Aruba|Huawei|HUAWEI|CloudEngine|NETGEAR|Netgear|D-Link|Zyxel|ZyXEL|Cisco|Allied Telesis|Edgecore|Edge-Core|Extreme(?: Networks)?|MikroTik|RouterOS|Ubiquiti|Brocade|Fortinet|TP-Link|Planet|PLANET|QTECH|SNR|Eltex|Moxa|NEC|H3C|EnGenius|FS)\s+/;
var FAMILY = /^(PowerConnect|Powerconnect|EdgeSwitch)\s+(\d[A-Za-z0-9+\/-]*)(?=[\s,]|$)/;
// words of a description that look like a model but are none: a layer, a speed ("L2 Managed Switch", "10G Ethernet ...")
var NOT_MODEL = /^(?:L[1-7]|(?:1|2\.5|5|10|25|40|50|100|200|400|800)G(?:b|bE|bps)?|(?:10|100|1000)M(?:b|bps)?|\d+[MG]?BASE-?\S*)$/i;
// ("GS324TP S350 Series ...", "MES2424B AC 28-port ...": the series, the power supply; "SNR-S2985G-8T Device, ...";
// Yamaha: "RTX3510 Rev.23.01.03 (Wed Jun 19 10:28:57 2024)")
var NEXT = /^(?:,|\(|v?\d+(?:\.\d+)+|\d+-?ports?\b|\S+ Series\b|(?:AC|DC)\b|(?:Fast|Gigabit|GbE|10G|Ethernet|Switch|Managed|Smart|Stackable|ProSafe|Industrial|Routing|Router|L2|L3|Layer|Intelligent|Web|PoE|Version|Series|Device)\b|Rev\.\d)/i;
function modelIn(text) {
    var t = String(text).replace(/^\s+/, ''), m = t.match(FAMILY);
    if (m) { return m[1] + ' ' + m[2]; }
    var vendor = t.match(VENDOR), rest = vendor ? t.substring(vendor[0].length) : t;
    m = rest.match(/^([A-Za-z0-9][A-Za-z0-9+\/_.()-]{1,47})(.*)$/);
    if (!m || !/\d/.test(m[1]) || !/[A-Za-z]/.test(m[1]) || /^v?\d+(\.\d+)+/i.test(m[1]) ||
        /\.\d/.test(m[1]) || /^\d+-?ports?$/i.test(m[1]) || NOT_MODEL.test(m[1]) || !aModel(m[1])) { return ''; }
    var tok = m[1].replace(/[.)]+$/, ''), after = m[2].replace(/^\s+/, '');
    if (/^,\s*Inc\b/.test(m[2]) || (!vendor && after !== '' && !NEXT.test(after) && m[2].charAt(0) !== ',')) { return ''; }
    return /^Juniper/.test(t) ? tok.toUpperCase() : tok;
}
// the model a few systems put in another place of sysDescr
function modelInSysDescr(d) {
    var m = d.match(/^Juniper Networks,? Inc\. (\S+) (?:\[([^\]\s]+)\] )?/);     // "JNP204 [MX204]": the one in brackets
    if (m) { return /\d/.test(m[2] || m[1]) ? (m[2] || m[1]).toUpperCase() : ''; }
    m = d.match(/ running on an? (?:Arista Networks )?(.+?)\s*$/) || d.match(/^RouterOS .* on (\S+)\s*$/) ||
        d.match(/^ExtremeXOS \((.+?)\) version/) || d.match(/^Hardware Model:\s*([^,\s]+)/) || d.match(/HwSku: (\S+)/) ||
        d.match(/\(([A-Za-z0-9][A-Za-z0-9+\/_.-]{2,47})\)\s*By /);    // Ruijie, FS: "...Switch(S6150-24VS8CQ-X) By ..."
    if (m && aModel(m[1]) && m[1] !== 'Stack') { return m[1]; }
    return modelIn(d);
}
// the model at the start of a line of sysDescr after the first (a few lines: not the copyright and the like)
function modelInLines(lines) {
    for (var j = 1; j < lines.length && j < 6; j++) {
        var md = modelIn(lines[j].replace(/^[\s,;:]+/, ''));
        if (md) { return md; }
    }
    return '';
}

// ---------- ENTITY-MIB: the chassis at the top or in a stack ----------
var cls = {}, parent = {}, idx = [], k;
for (k in vals) {
    if (k.indexOf(OID.entClass) === 0) {
        var x = k.substring(OID.entClass.length);
        cls[x] = intVal(vals[k]);
        idx.push(x);
    }
}
idx.sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
for (i = 0; i < idx.length; i++) { parent[idx[i]] = String(intVal(vals[OID.entIn + idx[i]])); }
var chassis = [];
for (i = 0; i < idx.length; i++) {
    var p = parent[idx[i]];
    if (cls[idx[i]] === 3 && (p === '0' || p === 'null' || cls[p] === 11 || cls[p] === undefined)) { chassis.push(idx[i]); }
}
if (!chassis.length) {      // no chassis at the top: any chassis (some devices put it under a container)
    for (i = 0; i < idx.length; i++) { if (cls[idx[i]] === 3) { chassis.push(idx[i]); } }
}
var withModel = [];
for (i = 0; i < chassis.length; i++) {
    if (useful(strVal(OID.entModel + chassis[i]))) { withModel.push(chassis[i]); }
}
var first = withModel.length ? withModel[0] : (chassis.length ? chassis[0] : null);
var model = '', name = '', serial = '', version = '';
if (first !== null) {
    model = strVal(OID.entModel + first);
    name = strVal(OID.entDescr + first);
    serial = strVal(OID.entSerial + first);
    version = strVal(OID.entSw + first);
}
if (!useful(version)) {     // the version on a module of the device (Cisco: the supervisor / the switch module)
    version = '';
    for (i = 0; i < idx.length && version === ''; i++) {
        var v = strVal(OID.entSw + idx[i]);
        if (useful(v) && (cls[idx[i]] === 9 || cls[idx[i]] === 3)) { version = v; }
    }
}

// ---------- no model there: sysDescr, the chassis description ----------
var descrLines = strVal(OID.sysDescr, true).split('\n');
var descr = descrLines[0].replace(/^\s+|\s+$/g, '');
if (!aModel(model)) { model = modelInSysDescr(descr) || modelIn(name) || modelInLines(descrLines); }
var rev = descr.match(/^[A-Za-z0-9][A-Za-z0-9+\/_-]* (Rev\.\d+(?:\.\d+)+)(?:\s|$)/);
if (version === '' && rev) { version = rev[1]; }

if (!aModel(model)) { model = ''; }
if (!aModel(name) || /^(chassis|network element|system|switch|stack|shelf)$/i.test(name) ||
    name.toLowerCase() === model.toLowerCase() || name.length > 80 || (model !== '' && !/\s/.test(name))) { name = ''; }
if (!useful(serial)) { serial = ''; }

return JSON.stringify({
    v: 1,
    model: trunc(model, 64),
    name: trunc(name, 80),
    members: withModel.length > 1 ? withModel.length : 1,
    serial: trunc(serial, 64),
    version: trunc(version, 64),
    descr: trunc(descr, 200)
});
