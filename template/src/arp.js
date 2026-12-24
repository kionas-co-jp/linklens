// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the ARP table (IP-MIB) -> IPv4 address per MAC address, one part of it
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// The table of a router can be large: the addresses are split by MAC address into PARTS items
// (linklens.arp[0..PARTS-1], __PART__ is replaced by the part number), each at most SIZE_MAX bytes:
//   {"v": 1, "part": k, "parts": PARTS, "m": {"001122334455": "10.0.0.1", ...}, "trunc": <left out for the size>}
// ipNetToPhysicalTable (RFC 4293; index ifIndex.type.length.address, IPv4 only) and the older ipNetToMediaTable
// (index ifIndex.a.b.c.d; its entries of type invalid left out: the type of the newer table is not in the walk);
// multicast / broadcast / empty MAC addresses left out.
var PART = parseInt(__PART__, 10);
var PARTS = 4;
var SIZE_MAX = 60000;

var OID = {
    phys: '1.3.6.1.2.1.4.35.1.4.', media: '1.3.6.1.2.1.4.22.1.2.', mediaType: '1.3.6.1.2.1.4.22.1.4.'
};

var vals = {}, types = {};
var lines = String(value).split(/\r?\n/);
for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*\.?((?:\d+\.)+\d+)\s*=\s*(?:([A-Za-z0-9\-]+):\s?)?([^\n]*)$/);
    if (m) { vals[m[1]] = m[3]; types[m[1]] = m[2] || 'STRING'; }
}

// the 6 characters of a STRING value that are the octets of a MAC address: net-snmp prints an address whose octets are
// all printable as text ("*ABCDE" = 2a:41:42:43:44:45), with " and \ escaped; else null
function textOctets(oid) {
    var raw = String(vals[oid]);
    if (types[oid] !== 'STRING' || !/^".*"$/.test(raw)) { return null; }
    var t = raw.substring(1, raw.length - 1).replace(/\\(["\\])/g, '$1');
    if (t.length !== 6 || /[^\x20-\x7e]/.test(t)) { return null; }
    var b = [];
    for (var j = 0; j < 6; j++) { b.push(t.charCodeAt(j).toString(16)); }
    return b;
}

// a MAC address as 12 hex digits: Hex-STRING "00 50 56 AA BB CC", or "0:50:56:aa:bb:cc" (PhysAddress display hint
// with the MIB loaded), or the octets as text (textOctets()), else null
function macOf(oid) {
    var s = String(vals[oid]).replace(/"/g, ''), b;
    if (types[oid] === 'Hex-STRING' || /^\s*[0-9A-Fa-f]{2}( [0-9A-Fa-f]{2}){5}\s*$/.test(s)) {
        b = s.replace(/^\s+|\s+$/g, '').split(/\s+/);
    }
    else if (/^[0-9A-Fa-f]{1,2}(:[0-9A-Fa-f]{1,2}){5}$/.test(s.replace(/^\s+|\s+$/g, ''))) {
        b = s.replace(/^\s+|\s+$/g, '').split(':');
    }
    else if (!(b = textOctets(oid))) { return null; }
    if (b.length !== 6) { return null; }
    var mac = '';
    for (var j = 0; j < 6; j++) { mac += (b[j].length === 1 ? '0' : '') + b[j].toLowerCase(); }
    if (mac === '000000000000' || (parseInt(mac.substring(0, 2), 16) & 1)) { return null; }
    return mac;
}

var map = {}, count = 0, trunc = 0, size = 60;
function put(mac, ip) {
    if (mac === null || parseInt(mac.substring(10), 16) % PARTS !== PART || map[mac] !== undefined) { return; }
    var add = mac.length + ip.length + 6;
    if (size + add > SIZE_MAX) { trunc++; return; }
    map[mac] = ip;
    size += add;
    count++;
}
for (var k in vals) {
    var parts;
    if (k.indexOf(OID.phys) === 0) {
        parts = k.substring(OID.phys.length).split('.');   // ifIndex.type.len.a.b.c.d
        if (parts.length === 7 && parts[1] === '1' && parts[2] === '4') {
            put(macOf(k), parts.slice(3).join('.'));
        }
    }
    else if (k.indexOf(OID.media) === 0) {
        parts = k.substring(OID.media.length).split('.');  // ifIndex.a.b.c.d
        var type = String(vals[OID.mediaType + parts.join('.')] || '').match(/\d+/g);   // "invalid(2)" / "2"
        if (parts.length === 5 && !(type && parseInt(type[type.length - 1], 10) === 2)) {
            put(macOf(k), parts.slice(1).join('.'));
        }
    }
}
return JSON.stringify({ v: 1, part: PART, parts: PARTS, m: map, trunc: trunc });
