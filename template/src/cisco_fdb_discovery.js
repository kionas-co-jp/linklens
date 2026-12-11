// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kionas Inc.
// LinkLens for Zabbix - MAC address table item of Cisco IOS / IOS XE (external check linklens_ciscofdb.sh): one row
// when the device has VLANs in CISCO-VTP-MIB and {$LINKLENS.CISCO.FDB} is 1, none else
// Runs inside Zabbix preprocessing (Duktape, ES5). Do NOT use ES6 syntax here.
var ENABLED = '{$LINKLENS.CISCO.FDB}' === '1';
var vtp = /(?:^|\n)\s*\.?1\.3\.6\.1\.4\.1\.9\.9\.46\.1\.3\.1\.1\.2\.\d+\.\d+\s*=/.test(String(value));
return JSON.stringify(ENABLED && vtp ? [{ '{#FDBMODE}': 'vlan' }] : []);
