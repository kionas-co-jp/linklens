# LinkLens for Zabbix

**English** | [日本語](README.jp.md)

[![Tests](https://github.com/kionas-co-jp/linklens/actions/workflows/tests.yml/badge.svg)](https://github.com/kionas-co-jp/linklens/actions/workflows/tests.yml)

A Zabbix extension that builds **front panels, network maps and port lists** from the port and LLDP / CDP data that
Zabbix collects over SNMP. It works with Zabbix 7.0 and later: just import a template and install a frontend module.

> This is the **free edition**. Zabbix map generation, the dashboard widget, the audit trail of cabling changes and more are features of the paid **LinkLens Pro** (see [LinkLens Pro](#linklens-pro)).

| Front panel | Map |
|---|---|
| ![Front panel](docs/screenshot_face_en_free.png) | ![Map](docs/screenshot_map_en_free.png) |

## Features

- **Front panel**: shows each port colored by its state and utilization; click a port to see its neighbor, VLANs,
  traffic and errors. Link aggregation, duplex, spanning tree state, PoE, the type of the transceiver and its receive /
  transmit levels are shown per port too, and the model and the PoE power (drawn / rated) of the device next to its name
  (serial number and software version on hover). How the ports are arranged (one row or two, a chassis per stack member or slot, hidden ports) can
  be changed per model or per host.
- **Map**: draws the network automatically from LLDP / CDP and shows Zabbix problems and utilization on it. Add devices
  and lines, arrange them freely and share the result as named layouts. Lines whose two ends differ in speed or duplex
  are marked "⚠".
  - **VLAN view**: choose a VLAN to see only the devices and lines that carry it. Lines whose two ends disagree on that
    VLAN (a VLAN missing from the allowed list of a trunk, a native VLAN mismatch, ...) are drawn as dashed orange lines.
  - **L3 view**: draws the subnets and how they connect, from the IP addresses of the routers and L3 switches, with
    lines between OSPF / BGP neighbors.
- **Port list**: search all ports in one table (the CSV export is a LinkLens Pro feature).
- **Search box**: finds the switch port a device is connected to, from any tab, from its MAC address, IP address or
  host name, with the vendor of each MAC address.
- **Network devices not in Zabbix**: lists the LLDP / CDP neighbors that work as a switch or router but are not hosts
  in Zabbix, and adds them as disabled hosts with the template of the switch that found them.
- **Cabling change detection**: when the neighbor on a port changes, the trigger "LLDP neighbor changed" raises a
  problem in Zabbix.
- **Devices without LLDP** (PCs, printers, ...) can be shown too, inferred from the MAC address tables of the switches.
- **Cisco IOS / IOS XE**: VLANs and the MAC address table (read per VLAN) are supported.

## Screenshots

| Port list | Devices from the MAC address tables |
|---|---|
| ![Port list](docs/screenshot_list_en_free.png) | ![Devices from the MAC address tables](docs/screenshot_mac_en_free.png) |
| **VLAN view** (the devices and lines that carry VLAN 40; dashed orange: the two ends disagree) | **L3 view** (subnets and routers) |
| ![VLAN view](docs/screenshot_vlan_en_free.png) | ![L3 view](docs/screenshot_l3_en_free.png) |

## Try it with Docker

Before installing, you can try LinkLens in a demo environment with Docker. It starts simulated switches and Zabbix,
and sets everything up automatically.

Requirements: Docker Desktop (Windows / Mac), or Docker Engine with Compose v2 (Linux), and at least 2 GB of free memory.

1. Clone the repository and start the demo (the first start takes a few minutes).

   ```bash
   git clone https://github.com/kionas-co-jp/linklens.git
   cd linklens/demo
   docker compose up -d --wait
   ```

2. Open http://localhost:8080/ in your browser and log in as `Admin` with the password `zabbix`.
3. Open **Monitoring > Port map**.
4. Unplug a simulated cable and watch the screens and problems change (it takes about a minute):

   ```bash
   docker compose exec switches demo unplug core-sw01 Gi1/0/1     # unplug a cable
   docker compose exec switches demo reset --all                   # put everything back
   ```

5. When you are done, remove the demo:

   ```bash
   docker compose down -v
   ```

For the other commands and settings (port, Zabbix version), see [demo/README.md](demo/README.md).

## Requirements

- Zabbix 7.0 or later.
- Switches / routers with LLDP enabled that return LLDP-MIB (or LLDP-V2-MIB) over SNMPv2c / v3. On Cisco devices, CDP
  neighbors are read too.
- If you monitor more than about 1,000 ports in total, check the `CacheSize` of the Zabbix server (32 MB by default) and
  raise it if needed. LinkLens uses about 16 KB of the cache per port (see the [guide](docs/guide.en.md#changing-the-configuration-cache-cachesize)).

## Installation

1. **Get LinkLens** on the server where the Zabbix frontend runs (with Docker, on the Docker host):

   ```bash
   git clone https://github.com/kionas-co-jp/linklens.git
   cd linklens
   ```

   You can also extract the zip from [Releases](https://github.com/kionas-co-jp/linklens/releases).

2. **Install the module**:

   ```bash
   sudo ./install.sh -n    # show what it would do (changes nothing)
   sudo ./install.sh       # install
   ```

   install.sh finds a Zabbix frontend installed from packages or source, or the web container of the official Docker images,
   and installs the module there. Given the API token of a Super admin, it also does steps 3 and 4, and updates an older
   version of the template (see the [guide](docs/guide.en.md#4-enable-the-module)).
3. **Enable the module**: in Zabbix, open **Administration > General > Modules**, click "Scan directory" and enable **LinkLens**.
4. **Import the template**: in **Data collection > Templates**, click "Import" and choose
   [template/linklens_lldp_snmp.yaml](template/linklens_lldp_snmp.yaml).
5. **Link the template to your switches / routers**: give the hosts an SNMP interface and link the template
   **LinkLens LLDP by SNMP**. The first data arrives within a few minutes.
6. Open **Monitoring > Port map**.

For manual installation, SNMPv3, macros, the CLI, how to use the screens and the limitations, see the
[guide](docs/guide.en.md).

## LinkLens Pro

The paid LinkLens Pro adds the features below. Extract the Pro zip you purchased and run its `install.sh`: the
module is replaced with the Pro version, and the collected data and the map layouts are kept. The template gets the
items the Pro features use. With the API token of a Super admin, `install.sh` updates the template too; without it,
import the template of the Pro zip in **Data collection > Templates**. Enable
the dashboard widget in **Administration > General > Modules**.

- Zabbix map generation (UI and cron) and the dashboard widget
- Cabling change history, with who acknowledged each change and with which message (for audits)
- Unused port inventory
- Detection of new devices (MAC addresses that no switch had listed before), with who acknowledged them
- CSV export of the port list (on the page, and from the CLI or cron)
- Port list differences before and after work, and tamper-evident work records
- Port lists and change histories of several Zabbix servers in one CSV
- Location history of a device (when and on which port a MAC address was seen)
- Comparison of the cables documented in NetBox with the real cabling (LLDP / CDP)
- Export of the map for draw.io (edit it there, or convert it to Visio)
- Excel workbook of the network: diagram, device list, cabling table and a port management table per device in one file
- Updates and support for one year from purchase

For pricing and purchase, see the [product page](https://kionas.co.jp/en/linklens/).

## Reporting problems

If device data is not shown correctly, open a GitHub issue with the template "Device data not shown correctly".
The [guide](docs/guide.en.md#reporting-problems) explains how to get the SNMP values of the device.

## License

The template (`template/`) is under the [MIT License](template/LICENSE), everything else under [AGPL-3.0-only](LICENSE).
Copyright (c) 2026 Kionas Inc.

"LinkLens" and the LinkLens logo are trademarks of Kionas Inc. As section 7(e) of the AGPL allows, no right to use
them is granted: a modified version, or a product or service based on LinkLens, must not use them as its name or in a
way that suggests it is made or endorsed by Kionas Inc. Stating, to show its origin, that it is based on LinkLens is fine.
