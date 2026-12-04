# Changelog

## 1.2.0 (template 7.0-10)

First public release.

- Template "LinkLens LLDP by SNMP" for Zabbix 7.0 and later: collects IF-MIB, LLDP-MIB / LLDP-V2-MIB, CISCO-CDP-MIB and
  Q-BRIDGE-MIB with a single `walk[]` item and creates per-port items and triggers (link down, high utilization, LLDP
  neighbor changed); also collects MAC address tables, ARP tables and interface IP addresses. Supports SNMPv2c / v3
  (v1 with a host macro).
- Frontend module (Monitoring > Port map): front panels; a port list with CSV export; a map drawn from LLDP / CDP with
  Zabbix problems, maintenance, device search, the Zabbix host menu, a VLAN view, an L3 view and devices inferred from
  the MAC address tables; a map editor with shared layouts, links between layouts, background images and PNG export.
- CLI: port list CSV export (`csv`) and time-stamped snapshots (`snapshot`).
- `install.sh`: installs or updates the module on Zabbix installed from packages or source, and on the official Docker
  images.
- Available in all 35 languages of the Zabbix frontend (following the user's language setting) and in the four Zabbix
  themes.
