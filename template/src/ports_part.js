// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - split the ports JSON (linklens.ports.live) into parts that fit a Zabbix text value.
// Zabbix keeps at most 65,535 bytes of a text value: a switch with more than about 200 ports does not fit into one.
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
// PART is injected by tools/build_template.py: '' in the parts discovery rule (returns one LLD row per part),
// '{#PART}' in the part item prototype (returns that part). Both split the same value the same way.
var PART = __PART__;
var BUDGET = 48000; // UTF-8 bytes of port entries per part: leaves room for the wrapper and the host data
var LABEL_MAX = 1000; // characters of the neighbor label of a port that does not fit into a part (then "...")

function utf8Len(s) {
    try { return unescape(encodeURIComponent(s)).length; } catch (e) { return s.length * 3; }
}

// the first n characters of a text; a character above U+FFFF is two (a surrogate pair), never cut in the middle
function head(s, n) {
    var c = s.charCodeAt(n - 1);
    return s.substring(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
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

// a port that does not fit into a part by itself (many or long LLDP / CDP neighbors): its last neighbors are left out
// (counted in nbrs_more) until it fits, so that the part can still be stored
function fitted(p) {
    var s = JSON.stringify(p);
    if (utf8Len(s) + 1 <= BUDGET) { return s; }
    if (typeof p.nbr_label === 'string' && p.nbr_label.length > LABEL_MAX) {
        p.nbr_label = head(p.nbr_label, LABEL_MAX) + '...';
    }
    while (p.nbrs && p.nbrs.length > 0 && utf8Len(s = JSON.stringify(p)) + 1 > BUDGET) {
        p.nbrs.pop();
        p.nbrs_more = (p.nbrs_more || 0) + 1;
    }
    return JSON.stringify(p);
}

var d = JSON.parse(value), parts = [[]], size = 0;
for (var i = 0; i < d.ports.length; i++) {
    var s = fitted(d.ports[i]), n = utf8Len(s) + 1;
    if (size + n > BUDGET && parts[parts.length - 1].length > 0) {
        parts.push([]);
        size = 0;
    }
    parts[parts.length - 1].push(s);
    size += n;
}

if (PART === '') {
    var rows = [];
    for (var r = 0; r < parts.length; r++) { rows.push({ part: String(r) }); }
    return JSON.stringify(rows);
}
// part 0 also carries the host data; a part beyond the current count (the switch got smaller) is empty until
// the discovery rule removes it. "parts" lets the reader ignore such leftovers.
var k = parseInt(PART, 10);
var out = '{"v":1,"part":' + k + ',"parts":' + parts.length;
if (k === 0) {
    out += ',"local":' + JSON.stringify(d.local || {}) + ',"lldp_unmapped":' + (d.lldp_unmapped || 0);
}
return zbxText(out + ',"ports":[' + (k < parts.length ? parts[k].join(',') : '') + ']}');
