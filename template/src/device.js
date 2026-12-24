// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - SNMP walk of the device identity -> model (product number), serial number, software version
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
//
// Items: linklens.device (sysDescr, sysName, ENTITY-MIB without the serial numbers, the vendors' scalars) and
// linklens.device.serial (sysName, sysDescr, the chassis' containment, class, model and serial number, the vendors'
// serial numbers; template 7.0-13): the frontend takes the serial number from the second one, the rest from the first.
// Output (stored, read by the LinkLens frontend module and CLI: the model next to the host name):
//   {"v": 1, "model": "WS-C2960X-48FPS-L" | "", "name": "<product name>" | "", "members": <stack members>,
//    "serial": "<serial number>" | "", "version": "<software version>" | "", "descr": "<sysDescr, first line>"}
//
// The chassis (chassisOf()): in ENTITY-MIB, the chassis (entPhysicalClass 3) at the top of the tree or in a stack
// (class 11), else any chassis. A chassis without model and serial number that holds chassis: the ones it holds (Allied
// Telesis SwitchBlade x8100: "SBx8100" holds "AT-SBx8112"). No chassis at all: the containers (class 5) in a stack
// member or in the module at the top (Allied Telesis AlliedWare Plus: "Base", named with the model "AT-x530L-28GTX",
// with the serial number and version of the member; the module "Unit" without a stack). "first": the first of them
// with a model. "members" (1 without a stack): those with a model, those named with one (AlliedWare Plus), or the stack
// members that have any text (not the empty places for members of Cisco Small Business and Eltex).
// Each value, the first source that has it:
//   model (modelOf()): entPhysicalModelName of the first chassis; sysDescr where a few systems put it
//     (modelInSysDescr(): "Juniper Networks, Inc. JNP204 [MX204] ...", "... running on an Arista Networks DCS-7050TX-64",
//     "RouterOS CRS317-1G-16S+", "ExtremeXOS (X440-24p) version ...", "Ruijie 10G Routing Switch(S6150-24VS8CQ-X) By
//     ...", "(MODEL: Aruba7005)", the product number of HPE OfficeConnect / Aruba Instant On, Ubiquiti "USW-Flex
//     6.6.65.15248"), or at its start after a vendor name (modelIn(): "ECS4110-28T", "Dell Networking N2048, 6.1.0.6,
//     ...", "Hitachi Cable Ethernet Switch Apresia3424GT-SS Ver.7.18.01", "BUFFALO BS-GS2016P"); the chassis
//     description when it extends that (OmniStack); the vendors' scalars (Juniper jnxBoxDescr, TP-Link, Zyxel); a line of
//     sysDescr after the first (Comware: ", NEC QX-S5628GT-4X2Q", "H3C S5130-28S-HI"); "Series: S4048-ON" (Dell); the
//     model at the start of entPhysicalName of the chassis (AlliedWare Plus, SwitchBlade x8100). Not a version
//     (Cumulus), a hash, the host name or a word such as "Chassis".
//   serial (serialOf(), item linklens.device.serial): entPhysicalSerialNum of the chassis (all members of a stack,
//     "A1, A2"); the vendors' scalars (Juniper, MikroTik, TP-Link, Zyxel, Brocade / Ruckus FastIron, D-Link, Extreme
//     VOSS, NETGEAR, HPE ProCurve, Dell Force10, OcNOS, Moxa MX-NOS); "Serial No.: ..." in sysDescr (DCN, SNR, QTech).
//   version (versionOf()): RMON2 probeSoftwareRev (D-Link: the software revision of ENTITY-MIB is the boot loader's;
//     TP-Link); the vendors' scalars (Zyxel, TP-Link, MikroTik RouterOS, Moxa MX-NOS); for ISS (Eltex MES24xx, Siemens
//     SCALANCE: the chassis "Network Element") the firmware revision, not the software revision "6.2.0" of ISS;
//     entPhysicalSoftwareRev of the first chassis, else of the first module or chassis that has it (Cisco: the
//     supervisor); "Rev.23.01.03" / "Ver.7.18.01" after the model (Yamaha RTX / SWX, APRESIA); in sysDescr, all lines
//     (versionIn(): "kernel JUNOS 21.4R3", "TiMOS-B-21.10.R1", "Application Software Version: 9.14(2.4)" (Dell), Huawei
//     VRP "Version 5.170 (S5720 V200R019C10SPC500)" as "5.170 V200R019C10SPC500", "SoftWare Version ..." (DCN, SNR,
//     QTech, ZTE, SONiC, OcNOS), "... version 4.30.1F" (not of the hardware, the boot ROM, ...), "firmware x",
//     "revision YA.16.10.0010" (HPE ProCurve), "Rev 06.81.06.0004", "SW:v5.9.2.011" (Extreme), "VSP-8404 (8.1.0.0)",
//     "<model> 6.6.65.15248", "Aruba JL659A ... FL.10.13.1040", a field of its own ("Dell Networking N2048, 6.1.1.7,
//     Linux ..."), "SwOS v2.17"); the firmware revision of a chassis or module (Edgecore, FS). Without the code name of
//     a release (Cisco IOS XE "Everest 16.6.7") or the words around the one of Huawei NetEngine.
//   name (nameOf()): entPhysicalDescr of the first chassis when it says more than the model (not a word such as
//     "Chassis", not the model with the software version: NEC QX "QX-S5628GT-4X2Q Software Version 7.3.24").
//   descr: the first line of sysDescr, as it is (the frontend shows it too).
// Values that are no model or serial number ("N/A", "Unknown", "0", the host name, ...) are left out.

var OID = {
    sysDescr: '1.3.6.1.2.1.1.1.0',
    entDescr: '1.3.6.1.2.1.47.1.1.1.1.2.', entIn: '1.3.6.1.2.1.47.1.1.1.1.4.', entClass: '1.3.6.1.2.1.47.1.1.1.1.5.',
    sysName: '1.3.6.1.2.1.1.5.0', entSw: '1.3.6.1.2.1.47.1.1.1.1.10.', entSerial: '1.3.6.1.2.1.47.1.1.1.1.11.', entModel: '1.3.6.1.2.1.47.1.1.1.1.13.',
    entName: '1.3.6.1.2.1.47.1.1.1.1.7.', entFw: '1.3.6.1.2.1.47.1.1.1.1.9.',
    probeSw: '1.3.6.1.2.1.16.19.2.0'
};
// the scalars of the vendors, for a device without these in ENTITY-MIB (template 7.0-17)
var VENDOR_MODEL = ['1.3.6.1.4.1.2636.3.1.2.0', '1.3.6.1.4.1.11863.6.1.1.5.0', '1.3.6.1.4.1.890.1.15.3.1.11.0'];
var VENDOR_VERSION = ['1.3.6.1.4.1.890.1.15.3.1.6.0', '1.3.6.1.4.1.11863.6.1.1.6.0', '1.3.6.1.4.1.14988.1.1.4.4.0',
    '1.3.6.1.4.1.8691.602.1.1.2.2.1.0'];
var VENDOR_SERIAL = ['1.3.6.1.4.1.2636.3.1.3.0', '1.3.6.1.4.1.14988.1.1.7.3.0', '1.3.6.1.4.1.11863.6.1.1.8.0',
    '1.3.6.1.4.1.890.1.15.3.1.12.0', '1.3.6.1.4.1.1991.1.1.1.1.2.0', '1.3.6.1.4.1.171.12.1.1.12.0',
    '1.3.6.1.4.1.171.12.11.1.9.4.1.17.', '1.3.6.1.4.1.2272.1.4.2.0', '1.3.6.1.4.1.4526.10.1.1.1.4.0',
    '1.3.6.1.4.1.11.2.36.1.1.2.9.0', '1.3.6.1.4.1.6027.3.10.1.2.2.1.12.', '1.3.6.1.4.1.36673.100.1.2.1.1.3.',
    '1.3.6.1.4.1.8691.602.1.1.2.2.3.0'];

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
    else if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
        s = s.substring(1, s.length - 1).replace(/\\(["\\])/g, '$1');     // (walk[] escapes " and \)
    }
    s = s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, lines ? '' : ' ');
    return lines ? s.replace(/[ \t]+/g, ' ').replace(/^\s+|\s+$/g, '')
        : s.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
}
// the first n characters of a text; a character above U+FFFF is two (a surrogate pair), never cut in the middle
function head(s, n) {
    var c = s.charCodeAt(n - 1);
    return s.substring(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
function trunc(s, n) { return s.length > n ? head(s, n) : s; }
var JUNK = /^(|n\/?a|none|null|unknown|unspecified|not ?specified|default|0+|-+|\.+|x+|to be filled by o\.e\.m\.?)$/i;
var SYSNAME = strVal(OID.sysName).toLowerCase();
function useful(s) { return !JUNK.test(s); }
// some devices give their host name or a word such as "Chassis"
function aModel(s) {
    return useful(s) && s.toLowerCase() !== SYSNAME && !/^(chassis|system|switch|stack)$/i.test(s) && !/^v?\d+(\.\d+)+$/i.test(s) &&
        !/^(?=.*\d)[0-9a-f]{4,}$/.test(s);
}
// the first useful value of these OIDs: a scalar ("...0") or the first row of a column ("...")
function firstOf(list) {
    for (var j = 0; j < list.length; j++) {
        var o = list[j];
        if (o.charAt(o.length - 1) !== '.') {
            if (useful(strVal(o))) { return strVal(o); }
            continue;
        }
        var rows = [];
        for (var kk in vals) { if (kk.indexOf(o) === 0) { rows.push(kk); } }
        rows.sort(function (a, b) { return parseInt(a.substring(o.length), 10) - parseInt(b.substring(o.length), 10); });
        for (var r = 0; r < rows.length; r++) { if (useful(strVal(rows[r]))) { return strVal(rows[r]); } }
    }
    return '';
}

// the model at the start of a description: "<vendor> <model> ..." or "<model>" alone, or followed by a comma, a version or
// a word that describes a switch ("SG350-10 10-Port Gigabit ...", "DES-3526 Fast-Ethernet Switch"); else ''
var VENDOR = /^(?:Juniper Networks,? Inc\.|Juniper|Foundry Networks,? Inc\.|Extreme Networks,? Inc\.|Enterasys Networks,? Inc\.|Siemens, SIMATIC NET, SCALANCE|BDCOM\(tm\)|ZXA10|Hitachi Cable(?: Ethernet Switch)?|APRESIA Systems,?(?: Ltd\.)?|BUFFALO|Buffalo|Ruckus Wireless,? Inc\.(?: Stacking System)?|Dell(?: EMC)? Networking|HPE? ANW|HPE?|ProCurve|PROCURVE|Aruba|Huawei|HUAWEI|CloudEngine|NETGEAR|Netgear|D-Link|Zyxel|ZyXEL|Cisco|Allied Telesis|Edgecore|Edge-Core|Extreme(?: Networks)?|MikroTik|RouterOS|Ubiquiti|Brocade|Fortinet|TP-Link|Planet|PLANET|QTECH|SNR|Eltex|Moxa|NEC|H3C|EnGenius|FS),?\s+/;
// a model that is a family name and a number ("NetEngine 8000 M8", "Ethernet Routing Switch 5530-24TFD" of Extreme BOSS)
var FAMILY = /^(PowerConnect|Powerconnect|EdgeSwitch|NetEngine|OmniStack LS|Ethernet Routing Switch)\s+(\d[A-Za-z0-9+\/-]*)(?=[\s,]|$)/;
// words of a description that look like a model but are none: a layer, a speed ("L2 Managed Switch", "10G Ethernet ...")
var NOT_MODEL = /^(?:L[1-7]|(?:1|2\.5|5|10|25|40|50|100|200|400|800)G(?:b|bE|bps)?|(?:10|100|1000)M(?:b|bps)?|\d+[MG]?BASE-?\S*)$/i;
// ("GS324TP S350 Series ...", "MES2424B AC 28-port ...": the series, the power supply; "SNR-S2985G-8T Device, ...";
// Yamaha: "RTX3510 Rev.23.01.03 (Wed Jun 19 10:28:57 2024)"; APRESIA: "Apresia3424GT-SS Ver.7.18.01")
var NEXT = /^(?:,|\(|v?\d+(?:\.\d+)+|\d+-?ports?\b|\S+ Series\b|(?:AC|DC)\b|(?:Fast|Gigabit|GbE|10G|Ethernet|Switch|Managed|Smart|Stackable|ProSafe|Industrial|Routing|Router|L2|L3|Layer|Intelligent|Web|PoE|Version|Series|Device|SwOS)\b|(?:Rev|Ver)\.\d|Rev \d)/i;
function modelIn(text) {
    var t = String(text).replace(/^\s+/, '').replace(/^HUAWEI(?=CE\d)/, 'HUAWEI '), m = t.match(FAMILY);
    if (m) { return m[1] + ' ' + m[2]; }
    var vendor = t.match(VENDOR), rest = vendor ? t.substring(vendor[0].length) : t;
    m = rest.match(FAMILY);
    if (m) { return m[1] + ' ' + m[2]; }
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
        d.match(/^RouterOS ([A-Za-z0-9][\w+-]*)(?: \d|$)/) ||
        d.match(/^ExtremeXOS \((.+?)\) version/) || d.match(/^Hardware Model:\s*([^,\s]+)/) || d.match(/HwSku: (\S+)/) ||
        d.match(/\(([A-Za-z0-9][A-Za-z0-9+\/_.-]{2,47})\)\s*By /) ||   // Ruijie, FS: "...Switch(S6150-24VS8CQ-X) By ..."
        d.match(/\(MODEL: ([^)\s]+)\)/) ||                                // ArubaOS
        d.match(/^([A-Za-z0-9][\w+\/-]*) [^()]*\(DmOS version /);          // Datacom DmOS
    if (m && aModel(m[1]) && m[1] !== 'Stack') { return m[1]; }
    // the product number of HPE OfficeConnect and Aruba Instant On ("... 1920S 24G 2SFP JL381A, PD.01.05, ...")
    m = d.match(/^(?:HPE?|Aruba) (?:OfficeConnect|Instant On)\b[^,]*?\b(J[A-Z]?\d{3,4}[A-Z])\b/);
    if (m) { return m[1]; }
    // a model without a digit followed by the version alone (Ubiquiti: "USW-Flex 5.76.7.13442", "USP-RPS 6.6.61.15179")
    m = d.match(/^([A-Z][A-Za-z]*-[A-Za-z0-9+-]+),? \d+(?:\.\d+){2,}\S*$/);
    if (m && aModel(m[1])) { return m[1]; }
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

// the software version in sysDescr (all lines; line: the first one), else ''
function trimVer(v) {
    v = v.replace(/[.,;:]+$/, '');
    while (/\)$/.test(v) && v.split(')').length > v.split('(').length) { v = v.substring(0, v.length - 1); }
    return v;
}
var NOT_SW = /^(?:hardware|hw:?|bootrom|boot|rom|loader|bios|cpld|fpga|pcb|kernel|linux|mib|snmp|protocol)$/i;
function versionIn(all, line) {
    var m = all.match(/\bkernel JUNOS (\S+?)(?:[,\s]|$)/) ||          // Juniper: "..., kernel JUNOS 15.1X53-D59.4, ..."
        all.match(/^TiMOS-[A-Z]-(\S+)/) ||                         // Nokia: "TiMOS-C-23.10.R1 cpm/hops64 ..."
        all.match(/\bApplication Software Version: ([\w.()\-]+)/);       // Dell Networking OS: not "Operating System Version"
    if (m) { return trimVer(m[1]); }
    // Huawei VRP: "Version 5.170 (S5720 V200R010C00SPC600)", as in ENTITY-MIB
    m = all.match(/\bVersion (\d+\.\d+) \((?:[^()\s]+ )+(V\d{3}R\d{3}\w*)\)/);
    if (m) { return m[1] + ' ' + m[2]; }
    // "SoftWare Version 7.5.3.2(R0004.0325)", "SoftWare Version QSW-3500-24-AC_6.0.220.41", "Software version: OcNOS,6.0.1.11",
    // "SONiC Software Version: SONiC.4.5.1-Enterprise_Standard", "ZTE ZXA10 Software Version: V1.2.2"
    m = all.match(/\bSoftware,? Version:?\s+(?:(?!V?\d)[A-Za-z][A-Za-z0-9-]*[_.,])?(V?\d[\w.()\-]*)/i);
    if (m) { return trimVer(m[1]); }
    // "... Version 15.2(2)E7, ...", "EOS version 4.15.3F", "IronWare Version V4.0.0eT163", Cisco IOS XR "Version 5.3.4[Default]";
    // not the one of the hardware, the boot loader, ... ("HW: Version 3, FW: Version V04.02.00")
    var re = /(\S+)?\s*\bversion:?\s+(V?\d+(?:\.\d+)+[0-9A-Za-z.()\-]*?)(?=[,;\[\s]|$)/gi;
    while ((m = re.exec(all)) !== null) {
        if (!NOT_SW.test(m[1] || '')) { return trimVer(m[2]); }
    }
    m = all.match(/\bfirmware(?: rev(?:ision)?)?:?\s+v?(\d+(?:\.\d+)+[\w.\-]*)/i) ||   // Ubiquiti "firmware 5.76.7.13442"
        all.match(/\brevision ([A-Z]{1,3}\.\d+(?:\.\d+)+)/i) ||       // HPE ProCurve: "..., revision K.15.04.0007, ROM ..."
        all.match(/\bRev (\d+(?:\.\d+){2,})/) ||                       // Extreme (Enterasys): "B5G124-48P2 Rev 06.81.05.0003"
        all.match(/\bSW:\s*v?(\d+(?:\.\d+)+)/) ||                     // Extreme BOSS: "HW:32 FW:6.0.0.18 SW:v6.3.2.011"
        line.match(/^\S+ \((\d+(?:\.\d+){2,})\)/) ||                   // Extreme VOSS: "VSP-8404 (5.1.1.1)"
        line.match(/^(?:RouterOS )?(?=\S*[\d-])\S+,? (\d+\.\d+(?:\.[A-Z]?\d+)+[\w\-]*)(?: \([a-z]+\))?$/) ||   // "US-8, 5.76.7.13442"
        line.match(/\s((?:[A-Z]{2}|Virtual)\.\d+\.\d+\.\d+)$/);          // Aruba AOS-CX: "Aruba JL635A 8325 GL.10.04.2000"
    if (m) { return trimVer(m[1]); }
    // a field of its own: "Dell Networking N2048, 6.1.1.7, Linux ...", "HP V1810-48G, PK.1.38, eCos-2.0",
    // "PROCURVE J9029A - PA.03.10", "Aruba Instant On 1930 ... JL686A, InstantOn_1930_1.0.5.0 (139), Linux ..."
    var f = line.split(/\s*,\s*|\s+-\s+/);
    for (var j = 1; j < f.length; j++) {
        m = f[j].match(/^(?:[A-Za-z0-9]+_)*v?((?:[A-Z]{1,3}\.)?\d+(?:\.\d+)+[A-Za-z0-9.\-]*)(?:\s*\(\d+\))?$/);
        if (m && (m[1].split('.').length > 2 || /^v/i.test(f[j]) || /^[A-Z]/.test(m[1]))) { return m[1]; }
    }
    // "<name> v<version>": "CSS326-24G-2S+ SwOS v2.18", "Allied Telesis router/switch, AW+ v5.4.7-2.1"
    m = all.match(/(?:^|\s)v(\d+(?:\.\d+)+[\w.\-]*)(?=[\s,]|$)/);
    return m ? trimVer(m[1]) : '';
}

// ---------- ENTITY-MIB: the chassis ----------
// the tree: class and parent of each entity, the entities in order
function entityTree() {
    var t = {cls: {}, parent: {}, idx: []};
    for (var o in vals) {
        if (o.indexOf(OID.entClass) === 0) {
            var x = o.substring(OID.entClass.length);
            t.cls[x] = intVal(vals[o]);
            t.idx.push(x);
        }
    }
    t.idx.sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
    for (var j = 0; j < t.idx.length; j++) { t.parent[t.idx[j]] = String(intVal(vals[OID.entIn + t.idx[j]])); }
    return t;
}
function atTop(t, x) { var p = t.parent[x]; return p === '0' || p === 'null' || t.cls[p] === undefined; }
// the entities of a class (and a test of the entity) in order
function entities(t, cl, test) {
    var out = [];
    for (var j = 0; j < t.idx.length; j++) { if (t.cls[t.idx[j]] === cl && (!test || test(t.idx[j]))) { out.push(t.idx[j]); } }
    return out;
}
// the chassis of the device (see the head of this file): {list, first, members, bases (containers), held (by a chassis)}
function chassisOf(t) {
    var list = entities(t, 3, function (x) { return atTop(t, x) || t.cls[t.parent[x]] === 11; });
    if (!list.length) { list = entities(t, 3); }        // some devices put the chassis under a container
    var held = false;
    for (var c = 0; c < list.length; c++) {
        if (useful(strVal(OID.entModel + list[c])) || useful(strVal(OID.entSerial + list[c]))) { continue; }
        var inner = entities(t, 3, function (x) { return t.parent[x] === list[c]; });
        if (inner.length) {
            list.splice.apply(list, [c, 1].concat(inner));
            c += inner.length - 1;
            held = true;
        }
    }
    var bases = !list.length;
    if (bases) {
        list = entities(t, 5, function (x) {
            var up = t.parent[x];
            return t.cls[up] === 11 || (t.cls[up] === 9 && atTop(t, up));
        });
    }
    var withModel = [], named = 0, stacked = 0;
    for (var j = 0; j < list.length; j++) {
        var x = list[j], any = useful(strVal(OID.entModel + x)) || useful(strVal(OID.entSerial + x)) ||
            useful(strVal(OID.entDescr + x)) || useful(strVal(OID.entName + x));
        if (useful(strVal(OID.entModel + x))) { withModel.push(x); }
        if ((bases || held) && modelIn(strVal(OID.entName + x))) { named++; }
        if (t.cls[t.parent[x]] === 11 && any) { stacked++; }
    }
    return {list: list, first: withModel.length ? withModel[0] : (list.length ? list[0] : null), bases: bases,
        held: held, members: Math.max(withModel.length, named, stacked, 1)};
}

// ---------- the values ----------
function modelOf(ch, descr, descrLines) {
    var model = ch.first !== null ? strVal(OID.entModel + ch.first) : '';
    if (!aModel(model)) {
        model = modelInSysDescr(descr);
        // the chassis description when it extends a family name of sysDescr ("OmniStack LS 6224" / "... 6224P")
        var byName = modelIn(ch.first !== null ? strVal(OID.entDescr + ch.first) : '');
        if (!model || (byName.length > model.length && byName.indexOf(model.replace(/\d+$/, '')) === 0 && /\s/.test(model))) {
            model = byName;
        }
        for (var j = 0; j < VENDOR_MODEL.length && !model; j++) { model = modelIn(strVal(VENDOR_MODEL[j])); }
        model = model || modelInLines(descrLines);
        var series = descrLines.join(' ').match(/\bSeries: ([A-Za-z0-9][\w+\/-]*)/);     // Dell Networking OS (Force10)
        if (!model && series && aModel(series[1])) { model = series[1]; }
    }
    if (!aModel(model) && (ch.bases || ch.held) && ch.first !== null) { model = modelIn(strVal(OID.entName + ch.first)); }
    return aModel(model) ? model : '';
}

function serialOf(ch) {
    var serials = [], seen = Object.create(null);
    for (var j = 0; j < ch.list.length; j++) {
        var sn = strVal(OID.entSerial + ch.list[j]);
        if (useful(sn) && !seen[sn] && (ch.list[j] === ch.first || ch.list.length > 1)) { seen[sn] = true; serials.push(sn); }
    }
    var serial = serials.join(', ') || firstOf(VENDOR_SERIAL);
    var sd = trunc(strVal(OID.sysDescr, true), 1000).match(/\bSerial (?:No\.?|Number):?\s*([A-Za-z0-9][A-Za-z0-9\-]{3,})/i);
    return serial === '' && sd && useful(sd[1]) ? sd[1] : serial;
}

// the version of a module or chassis (class 9 or 3) in this column that passes the test, else ''
function moduleVersion(t, column, test) {
    for (var j = 0; j < t.idx.length; j++) {
        var v = strVal(column + t.idx[j]);
        if ((t.cls[t.idx[j]] === 9 || t.cls[t.idx[j]] === 3) && test(v)) { return v; }
    }
    return '';
}
function versionOf(t, ch, descr, descrLines) {
    var version = ch.first !== null ? strVal(OID.entSw + ch.first) : '';
    // ISS: the version of the device is the firmware revision ("10.3.5", "V04.02.00.00_06.01.56")
    if (ch.first !== null && strVal(OID.entDescr + ch.first) === 'Network Element' && /\d\.\d/.test(strVal(OID.entFw + ch.first))) {
        version = strVal(OID.entFw + ch.first).replace(/_[\d.]+$/, '');
    }
    var probe = strVal(OID.probeSw).replace(/^Build\s+/i, ''), own = firstOf(VENDOR_VERSION).replace(/\s*\|.*$/, '');
    if (useful(probe) && /\d/.test(probe)) { version = probe; }
    else if (/\d/.test(own)) { version = own; }          // Zyxel: "V4.70(ABBI.2) | 12/17/2021"
    if (!useful(version)) { version = moduleVersion(t, OID.entSw, useful); }
    var rev = descr.match(/^[A-Za-z0-9][A-Za-z0-9+\/_-]* ((?:Rev|Ver)\.\d+(?:\.\d+)+)(?:\s|$)/) ||
        descr.match(/ [A-Za-z0-9][A-Za-z0-9+\/_-]* (Ver\.\d+(?:\.\d+)+)\s*$/);
    if (version === '' && rev) { version = rev[1]; }
    // the SwitchBlade x8100 has it on a container of the controller card only: "... (AlliedWare Plus) Version 5.5.6-0.1"
    if (version === '') { version = versionIn(descrLines.join('\n'), descr); }
    if (version === '') {       // Edgecore, FS: "Primary Stack Management Card"
        version = moduleVersion(t, OID.entFw, function (fw) { return /^v?\d+(\.\d+)+\S*$/i.test(fw); });
    }
    version = version.replace(/^[A-Z][a-z]+ (?=\d+\.\d)/, '');      // "Everest 16.6.7", "Gibraltar 16.12.4"
    var vrp = version.match(/^VRP \(R\) software, Version (\S+?)(?:,|\s|$)/);    // Huawei NetEngine
    return vrp ? vrp[1] : version;
}

function nameOf(ch, model, version) {
    var name = ch.first !== null ? strVal(OID.entDescr + ch.first) : '';
    if (!aModel(name) || /^(chassis|network element|system|switch|stack|shelf)$/i.test(name) ||
        name.toLowerCase() === model.toLowerCase() || name.length > 80 || (model !== '' && !/\s/.test(name)) ||
        /\bsoftware version\b/i.test(name) || (version !== '' && name.indexOf(' ' + version) >= 0)) { return ''; }
    return name;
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
var tree = entityTree(), ch = chassisOf(tree);
// (the first 1,000 characters: 255 in the MIB; the version patterns would take very long on a much longer text)
var descrLines = trunc(strVal(OID.sysDescr, true), 1000).replace(/^(?:\\?")+|(?:\\?")+$/g, '').split('\n');
var descr = descrLines[0].replace(/^\s+|\s+$/g, '');
var model = modelOf(ch, descr, descrLines), version = versionOf(tree, ch, descr, descrLines);
return zbxText(JSON.stringify({
    v: 1,
    model: trunc(model, 64),
    name: trunc(nameOf(ch, model, version), 80),
    members: ch.members,
    serial: trunc(serialOf(ch), 200),
    version: trunc(version, 64),
    descr: trunc(descr, 200)
}));
