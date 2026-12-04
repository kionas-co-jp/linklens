// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - split the ports JSON (linklens.ports.live) into parts that fit a Zabbix text value.
// Zabbix keeps at most 65,535 bytes of a text value: a switch with more than about 200 ports does not fit into one.
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
// PART is injected by tools/build_template.py: '' in the parts discovery rule (returns one LLD row per part),
// '{#PART}' in the part item prototype (returns that part). Both split the same value the same way.
var PART = __PART__;
var BUDGET = 48000; // UTF-8 bytes of port entries per part: leaves room for the wrapper and the host data

function utf8Len(s) {
    try { return unescape(encodeURIComponent(s)).length; } catch (e) { return s.length * 3; }
}

var d = JSON.parse(value), parts = [[]], size = 0;
for (var i = 0; i < d.ports.length; i++) {
    var s = JSON.stringify(d.ports[i]), n = utf8Len(s) + 1;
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
return out + ',"ports":[' + (k < parts.length ? parts[k].join(',') : '') + ']}';
