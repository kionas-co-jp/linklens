// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the optical sensors and transceivers -> receive / transmit power (dBm) and the type
// of the transceiver per port
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Output (stored, read by the LinkLens frontend module and CLI, which add the fields to the ports of the port table):
//   {"v": 1, "ports": {"<ifIndex>": {"rx": -3.2, "tx": -2.1, "x": "1000BaseLX SFP"}, ...},
//    "trunc": <ports left out for the size>}
// Sources:
//   ENTITY-SENSOR-MIB / CISCO-ENTITY-SENSOR-MIB: the sensors of type dBm or watts named "... Rx / Receive ... Power"
//     and "... Tx / Transmit ... Power" (watts are converted). The port of a sensor: the one interface of the entities
//     around it (ENTITY-MIB entPhysicalContainedIn, entAliasMappingIdentifier: Cisco), else the interface named in the
//     name or description of the sensor ("DOM RX Power Sensor for Ethernet1": Arista), else the interface named in the
//     name or description of an entity above it ("GigabitEthernet1/1 Container": Cisco IE). A transceiver with several
//     lanes: the weakest lane.
//   JUNIPER-DOM-MIB jnxDomCurrentRxLaserPower / TxLaserOutputPower (0.01 dBm, by ifIndex); where the port row has no
//     reading (QSFP: 40G / 100G, 0 / 0), jnxDomCurrentLaneRxLaserPower / TxLaserOutputPower (0.01 dBm, by ifIndex and
//     lane)
//   HP-ICF-TRANSCEIVER-MIB hpicfXcvrRxPower / TxPower (0.001 dBm, by ifIndex)
// Left out: sensors that are not operational (entSensorStatus / entPhySensorOperStatus), values below -60 dBm, and
// ports that report exactly 0 dBm in both directions (no reading).
// The transceiver ("x", at most 40 characters):
//   ENTITY-MIB: the description or model of the entity of a port (entAliasMappingIdentifier) or of an entity in it, or
//     of an entity that names the port, when it names a transceiver: "1000BaseLX SFP" (Cisco), "SFP-LX10 @ 0/0/0"
//     (Juniper, without " @ ..."), the model "10G_BASE_SR_SFP" (H3C / HPE Comware), "Xcvr for Ethernet2" with the model
//     "SFP-1G-T" (Arista); some devices describe the slot ("40G QSFP+ port", "SFP+,10G/1G cage"), also when it is
//     empty. Not the modules and chassis with several ports ("PIC: 10x 1GE(LAN) SFP", "52-port SFP+"), the sensors.
//   ENTITY-MIB: else the model or description of the entity of a port in an entity whose description names a
//     transceiver (Allied Telesis: "AT-SP10TM", a 10GBASE-T module in the slot "SFP-PLUS").
//   else HH3C-TRANSCEIVER-INFO-MIB hh3cTransceiverType (by ifIndex): "1000_BASE_LX_SFP" (H3C / HPE Comware without the
//     transceivers in ENTITY-MIB; template 7.0-17)
//   else MAU-MIB ifJackType: a fiber connector ("LC", "SC", ...) or an SFP+ direct attach cable ("SFP+ DA") (HPE,
//     H3C). It may be an empty slot.
var SIZE_MAX = 60000;      // Zabbix keeps at most 65,535 bytes of a text value

var OID = {
    entDescr: '1.3.6.1.2.1.47.1.1.1.1.2.', entIn: '1.3.6.1.2.1.47.1.1.1.1.4.', entName: '1.3.6.1.2.1.47.1.1.1.1.7.',
    entAlias: '1.3.6.1.2.1.47.1.3.2.1.2.', entModel: '1.3.6.1.2.1.47.1.1.1.1.13.', jack: '1.3.6.1.2.1.26.2.2.1.2.',
    std: '1.3.6.1.2.1.99.1.1.1.', cisco: '1.3.6.1.4.1.9.9.91.1.1.1.1.',      // + column (1 type, 2 scale, 3 precision, 4 value, 5 status)
    jnxRx: '1.3.6.1.4.1.2636.3.60.1.1.1.1.5.', jnxTx: '1.3.6.1.4.1.2636.3.60.1.1.1.1.7.',
    jnxLaneRx: '1.3.6.1.4.1.2636.3.60.1.2.1.1.6.', jnxLaneTx: '1.3.6.1.4.1.2636.3.60.1.2.1.1.8.',
    hpTx: '1.3.6.1.4.1.11.2.14.11.5.1.82.1.1.1.1.14.', hpRx: '1.3.6.1.4.1.11.2.14.11.5.1.82.1.1.1.1.15.',
    ifName: '1.3.6.1.2.1.31.1.1.1.1.', ifDescr: '1.3.6.1.2.1.2.2.1.2.', h3cType: '1.3.6.1.4.1.25506.2.70.1.1.1.2.'
};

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
// The texts read: names and descriptions of the device itself, at most 255 characters in their MIBs. Longer ones are
// cut, so that no regular expression below has to go through a text of any length (a device may send anything).
var TEXT_MAX = 255;
// the first n characters of a text; a character above U+FFFF is two (a surrogate pair), never cut in the middle
function head(s, n) {
    var c = s.charCodeAt(n - 1);
    return s.substring(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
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
    return (s.length > TEXT_MAX ? head(s, TEXT_MAX) : s).trim();
}

var out = {};
function put(x, field, dbm) {
    if (dbm === null || isNaN(dbm) || dbm < -60 || dbm > 30) { return; }
    var p = out[x] || (out[x] = {}), v = Math.round(dbm * 10) / 10;
    if (p[field] === undefined || v < p[field]) { p[field] = v; }     // several lanes: the weakest
}

// ---------- entities: children, the interface of an entity, the interfaces by name ----------
var children = {}, aliasIf = {}, byName = Object.create(null), k;     // byName: by the names of the device
for (k in vals) {
    if (k.indexOf(OID.entIn) === 0) {
        var parent = String(intVal(vals[k]));
        (children[parent] = children[parent] || []).push(k.substring(OID.entIn.length));
    }
    else if (k.indexOf(OID.entAlias) === 0) {
        var am = String(vals[k]).match(/1\.3\.6\.1\.2\.1\.2\.2\.1\.1\.(\d+)\s*$/);
        if (am) { aliasIf[k.substring(OID.entAlias.length).split('.')[0]] = am[1]; }
    }
    else if (k.indexOf(OID.ifName) === 0) { byName[strVal(k).toLowerCase()] = k.substring(OID.ifName.length); }
}
for (k in vals) {
    if (k.indexOf(OID.ifDescr) === 0) {
        var dn = strVal(k).toLowerCase();
        if (dn !== '' && byName[dn] === undefined) { byName[dn] = k.substring(OID.ifDescr.length); }
    }
}
delete byName[''];
// the interface of the entities around a sensor: the entity above it or one of that entity's children, when it is
// the only one with an interface (a transceiver holds its port and its sensors); up to 3 levels up
function portByEntity(ent) {
    var a = ent;
    for (var level = 0; level < 3; level++) {
        a = String(intVal(vals[OID.entIn + a]));
        if (a === 'null' || a === '0') { return null; }
        var found = aliasIf[a] !== undefined ? [aliasIf[a]] : [], ch = children[a] || [];
        // (until a second interface: a chassis that holds every port and sensor itself has thousands of children)
        for (var j = 0; j < ch.length && found.length < 2; j++) {
            if (aliasIf[ch[j]] !== undefined && found.indexOf(aliasIf[ch[j]]) < 0) { found.push(aliasIf[ch[j]]); }
        }
        if (found.length === 1) { return found[0]; }
        if (found.length > 1) { return null; }
    }
    return null;
}
// strict: only names with a letter and a digit (an entity named "Slot 1" is not the port named "1")
function portByName(text, strict) {
    var words = text.toLowerCase().split(/[\s,;()\[\]"']+/), best = null;
    for (var j = 0; j < words.length; j++) {
        var w = words[j].replace(/[:.]+$/, '');
        if (strict && !(/[a-z]/.test(w) && /\d/.test(w))) { continue; }
        if (w !== '' && byName[w] !== undefined && (best === null || w.length > best.length)) { best = w; }
    }
    return best === null ? null : byName[best];
}
// the interface named by an entity above a sensor (the transceiver, its container), up to 3 levels up
function portByParentName(ent) {
    var a = ent;
    for (var level = 0; level < 3; level++) {
        a = String(intVal(vals[OID.entIn + a]));
        if (a === 'null' || a === '0') { return null; }
        var x = portByName(strVal(OID.entName + a) + ' ' + strVal(OID.entDescr + a), true);
        if (x !== null) { return x; }
    }
    return null;
}

// ---------- ENTITY-SENSOR-MIB / CISCO-ENTITY-SENSOR-MIB ----------
function sensors(prefix) {
    var typePrefix = prefix + '1.';
    for (var s in vals) {
        if (s.indexOf(typePrefix) !== 0) { continue; }
        var type = intVal(vals[s]);
        if (type !== 14 && type !== 6) { continue; }
        var ent = s.substring(typePrefix.length);
        var label = strVal(OID.entName + ent) + ' ' + strVal(OID.entDescr + ent);
        if (!/power/i.test(label) || /bias|volt|temp|supply/i.test(label)) { continue; }
        var field = /(^|[^a-z])(rx|receive[a-z]*|input)([^a-z]|$)/i.test(label) ? 'rx'
            : /(^|[^a-z])(tx|transmit[a-z]*|output)([^a-z]|$)/i.test(label) ? 'tx' : null;
        if (field === null) { continue; }
        var raw = intVal(vals[prefix + '4.' + ent]), scale = intVal(vals[prefix + '2.' + ent]);
        var prec = intVal(vals[prefix + '3.' + ent]);
        var status = intVal(vals[prefix + '5.' + ent]);
        if (raw === null || scale === null || (status !== null && status !== 1)) { continue; }
        var v = raw * Math.pow(10, (scale - 9) * 3 - (prec || 0));
        if (type === 6) {
            if (v <= 0) { continue; }
            v = 10 * Math.log(v * 1000) / Math.LN10;      // watts -> dBm
        }
        var x = portByEntity(ent);
        if (x === null) { x = portByName(label); }
        if (x === null) { x = portByParentName(ent); }
        if (x !== null) { put(x, field, v); }
    }
}
sensors(OID.std);
sensors(OID.cisco);

// ---------- by ifIndex: Juniper (0.01 dBm; 0 / 0: a port without a reading), HPE / Aruba (0.001 dBm) ----------
var jnxRead = {};
for (k in vals) {
    if (k.indexOf(OID.jnxRx) === 0) {
        var jx = k.substring(OID.jnxRx.length), jr = intVal(vals[k]), jt = intVal(vals[OID.jnxTx + jx]);
        if (jr === null || (jr === 0 && !jt)) { continue; }
        jnxRead[jx] = true;
        put(jx, 'rx', jr / 100);
        if (jt !== null) { put(jx, 'tx', jt / 100); }
    }
    else if (k.indexOf(OID.hpRx) === 0) {
        var hx = k.substring(OID.hpRx.length), ht = intVal(vals[OID.hpTx + hx]);
        put(hx, 'rx', intVal(vals[k]) / 1000);
        if (ht !== null) { put(hx, 'tx', ht / 1000); }
    }
}
// Juniper lanes (ifIndex.lane), for the ports whose port row has no reading (a QSFP: 0 / 0); an SFP may have a lane
// row too (MX), read at another time: its port row is the reading
for (k in vals) {
    if (k.indexOf(OID.jnxLaneRx) === 0) {
        var li = k.substring(OID.jnxLaneRx.length), lx = li.split('.')[0];
        var lr = intVal(vals[k]), lt = intVal(vals[OID.jnxLaneTx + li]);
        if (jnxRead[lx] || li.split('.').length !== 2 || lr === null || (lr === 0 && !lt)) { continue; }
        put(lx, 'rx', lr / 100);
        if (lt !== null) { put(lx, 'tx', lt / 100); }
    }
}

for (k in out) { if (out[k].rx === 0 && out[k].tx === 0) { delete out[k]; } }

// ---------- transceivers ----------
// Also the Cisco part numbers GLC-... (SFP) and QDD-... (QSFP-DD), and the types Cisco IOS XE gives a transceiver: "GE T",
// "GE LX", "10GE SR", "10GE CU3M" (a direct attach cable), "10G AOC2M" (an active optical cable)
var RE_XCVR = new RegExp('(^|[^a-z])(q?sfp(\\+|28|56|-?dd)?|xfp|gbic|cfp[248]?|osfp)([^a-z]|$)' +
    '|\\d+g?[-_ ]?base[-_]?(sx|lx|lh|zx|ex|bx|sr|lr|er|zr|lrm|fx)(\\d|[^a-z]|$)|(^|[^a-z])(glc|qdd)-' +
    '|(^|\\s)(\\d+(/\\d+)?)?g(b|be|e)? (t|sx|lx|lh|zx|ex|bx[du]?|[sledzf]r\\d*|lrm|cu\\d+(\\.\\d+)?m|aoc\\d+(\\.\\d+)?m)' +
    '(-s)?(\\s|$)', 'i');
var RE_NOT = /(^|\D)\d+\s*x\s*\d|(^|\D)\d+[- ]?ports?([^a-z]|$)|sensor|temperature|voltage|bias/i;
// a part number (the model, one word) may hold "4X10G": a breakout cable ("QSFP-4X10G-AOC3M"), no module with ports
var RE_NOT_MODEL = /(^|\D)\d+[- ]?ports?([^a-z]|$)|sensor|temperature|voltage|bias/i;
function xcvrText(s, model) {
    s = s.replace(/\s+(@|for\s).*$/i, '').replace(/\s+/g, ' ').trim();
    var not = model && !/\s/.test(s) ? RE_NOT_MODEL : RE_NOT;
    return RE_XCVR.test(s) && !not.test(s) ? cut40(s) : '';
}
var NONE = /^(|n\/?a|none|unknown|unspecified)$/i;
// at most 40 characters, cut at a comma or a space ("1000BASE-LX/LH SFP transceiver module, MMF/SMF, 1310nm, DOM":
// "1000BASE-LX/LH SFP transceiver module")
function cut40(s) {
    if (s.length <= 40) { return s; }
    var c = s.substring(0, 41), at = c.lastIndexOf(',');
    if (at < 10) { at = c.lastIndexOf(' '); }
    return (at >= 10 ? c.substring(0, at) : head(c, 40)).replace(/[\s,;:(\-]+$/, '');
}
// the text of a transceiver entity: its description or model when one names a transceiver, else the model of an entity
// that calls itself a transceiver ("Transceiver(slot:1-port:25)" with the model "LTF8501-BC+": Cisco NX-OS)
function entXcvr(e) {
    var t = xcvrText(strVal(OID.entDescr + e)) || xcvrText(strVal(OID.entModel + e), true);
    if (t !== '' || !/^transceiver\b/i.test(strVal(OID.entDescr + e))) { return t; }
    var md = strVal(OID.entModel + e).replace(/\s+/g, ' ').trim();
    return NONE.test(md) ? '' : cut40(md);
}
// the interface of the entity of a transceiver: its own, the one of the entity it is in or of the entity above that
// (Cisco IOS XR: port > "slot mau" > "module mau"), else the one entity in it with an interface when it has a model,
// a transceiver (Cisco IOS XE routers: "GE LX" with the model "GLC-LH-SMD" holds the port "GigabitEthernet0/0/0"), not
// a slot (Allied Telesis: the container "QSFP" holds the port of the module in it)
function xcvrPort(e) {
    var a = e;
    for (var level = 0; level < 3 && a !== 'null' && a !== '0'; level++) {
        if (aliasIf[a] !== undefined) { return aliasIf[a]; }
        a = String(intVal(vals[OID.entIn + a]));
    }
    if (NONE.test(strVal(OID.entModel + e))) { return undefined; }
    var ch = children[e] || [], found = null;
    for (var j = 0; j < ch.length; j++) {
        if (aliasIf[ch[j]] === undefined || aliasIf[ch[j]] === found) { continue; }
        if (found !== null) { return undefined; }
        found = aliasIf[ch[j]];
    }
    return found === null ? undefined : found;
}
var xcvr = {}, e;
for (k in vals) {
    if (k.indexOf(OID.entIn) !== 0) { continue; }
    e = k.substring(OID.entIn.length);
    if (vals[OID.std + '1.' + e] !== undefined || vals[OID.cisco + '1.' + e] !== undefined) { continue; }  // a sensor
    var text = entXcvr(e);
    if (text === '') { continue; }
    var px = xcvrPort(e);
    if (px === undefined) { px = portByName(strVal(OID.entName + e) + ' ' + strVal(OID.entDescr + e), true); }
    if (px !== null && px !== undefined && xcvr[px] === undefined) { xcvr[px] = text; }
}
// entities without entPhysicalContainedIn: a port entity with its own entAliasMappingIdentifier
for (e in aliasIf) {
    if (xcvr[aliasIf[e]] === undefined && vals[OID.entIn + e] === undefined) {
        var own = entXcvr(e);
        if (own !== '') { xcvr[aliasIf[e]] = own; }
    }
}
// a transceiver that does not say it is one, in a slot that does: the entity of a port (entAliasMappingIdentifier, or
// it names the port) in an entity whose description names a transceiver (Allied Telesis AlliedWare Plus: "port1.0.25"
// with the description "10GBASE-TM" and the model "AT-SP10TM", in the container "SFP-PLUS"; template 7.0-15): its
// model, else its description
for (k in vals) {
    if (k.indexOf(OID.entIn) !== 0) { continue; }
    e = k.substring(OID.entIn.length);
    if (vals[OID.std + '1.' + e] !== undefined || vals[OID.cisco + '1.' + e] !== undefined) { continue; }  // a sensor
    if (xcvrText(strVal(OID.entDescr + String(intVal(vals[k])))) === '') { continue; }
    var pe = aliasIf[e] !== undefined ? aliasIf[e] : portByName(strVal(OID.entName + e), true);
    if (pe === null || pe === undefined || xcvr[pe] !== undefined) { continue; }
    var mt = strVal(OID.entModel + e).replace(/\s+/g, ' ').trim(), dt = strVal(OID.entDescr + e).replace(/\s+/g, ' ').trim();
    var it = !NONE.test(mt) ? mt : dt;
    if (!NONE.test(it) && !RE_NOT.test(it)) { xcvr[pe] = cut40(it); }
}
for (k in vals) {
    if (k.indexOf(OID.h3cType) === 0) {
        var hx = k.substring(OID.h3cType.length), ht = strVal(k).replace(/\s+/g, ' ').trim();
        if (/^\d+$/.test(hx) && xcvr[hx] === undefined && !NONE.test(ht) && /\d/.test(ht)) { xcvr[hx] = cut40(ht); }
    }
}
var JACK = {8: 'SC', 9: 'MIC', 10: 'ST', 12: 'MT-RJ', 14: 'LC', 16: 'SFP+ DA'};
for (k in vals) {
    if (k.indexOf(OID.jack) === 0) {
        var jx = k.substring(OID.jack.length).split('.')[0], jt = JACK[intVal(vals[k])];
        if (jt !== undefined && xcvr[jx] === undefined) { xcvr[jx] = jt; }
    }
}
for (k in xcvr) { (out[k] = out[k] || {}).x = xcvr[k]; }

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
var res = { v: 1, ports: out, trunc: 0 };
var json = JSON.stringify(res), size = utf8Len(json);
if (size > SIZE_MAX) {
    var keys = [];
    for (var p in out) { keys.push(p); }
    keys.sort(function (a, b) { return parseInt(b, 10) - parseInt(a, 10); });
    for (var z = 0; z < keys.length && size > SIZE_MAX; z++) {
        size -= utf8Len(JSON.stringify(out[keys[z]])) + keys[z].length + 4;
        delete out[keys[z]];
        res.trunc++;
    }
    json = JSON.stringify(res);
}
return zbxText(json);
