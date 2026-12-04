# LinkLens guide

[日本語](guide.md) | **English**

This guide gives the detailed steps and settings that the [README](../README.en.md) leaves out.

- [Requirements](#requirements)
- [Installation](#installation)
- [CLI](#cli)
- [Using LinkLens](#using-linklens)
- [Large environments](#large-environments)
- [Limitations](#limitations)
- [Reporting problems](#reporting-problems)

## Requirements

- **Zabbix**: 7.0 or later (server, proxy, frontend).
- **Devices**: LLDP enabled, with IF-MIB and either LLDP-MIB (`1.0.8802.1.1.2`) or LLDP-V2-MIB (`1.3.111.2.802.1.1.13`)
  readable over SNMP. On Cisco devices, CDP neighbors (CISCO-CDP-MIB) are read too. Devices that provide LLDP data only
  through a vendor-specific MIB are not supported.
- **SNMP**: v2c or v3. v1 requires setting a host macro (see [SNMPv1](#snmpv1-not-recommended)).
- **CLI** (if you use it): Python 3.8 or later and `requests`.
- **Zabbix server**: about 16 KB of configuration cache per monitored port (see
  [Changing the configuration cache (CacheSize)](#changing-the-configuration-cache-cachesize)).

## Installation

1. [Prepare the devices](#1-prepare-the-devices)
2. [Get LinkLens](#2-get-linklens)
3. [Install the module](#3-install-the-module)
4. [Enable the module](#4-enable-the-module)
5. [Import the template](#5-import-the-template)
6. [Link the template to the hosts](#6-link-the-template-to-the-hosts)
7. [Check that it works](#7-check-that-it-works)

### 1. Prepare the devices

Enable LLDP and SNMP on the switches / routers to monitor. Example for Cisco IOS:

```
lldp run
snmp-server community <community> RO
```

- With SNMPv3, include the LLDP MIBs in the view (see [SNMPv3](#snmpv3)).
- Neighboring devices (servers, wireless APs, phones, ...) also appear on the map if LLDP or CDP is enabled on them.

### 2. Get LinkLens

Do this on the server where the Zabbix frontend runs (with Docker, on the Docker host).

```bash
git clone https://github.com/kionas-co-jp/linklens.git
cd linklens
```

You can also extract the zip from [Releases](https://github.com/kionas-co-jp/linklens/releases).

### 3. Install the module

`install.sh` finds the Zabbix frontend and installs the module. To install it manually, see [Manual installation](#manual-installation).

1. Check what it would do (nothing is changed):

   ```bash
   sudo ./install.sh -n
   ```

2. Install it. With Docker, it asks for confirmation before recreating the web container (add `-y` when not running it
   from a terminal).

   ```bash
   sudo ./install.sh
   ```

**Zabbix installed from packages or source**:

- The module is copied into `<frontend>/modules/` (`/usr/share/zabbix/modules/` for the 7.0 packages,
  `/usr/share/zabbix/ui/modules/` for 7.2 and later).
- The map layout directory `/var/lib/zabbix-linklens` is created and made writable by the web server user (apache,
  nginx, ...). If SELinux is enabled, the SELinux label is set too.

**Official Docker images** (`zabbix/zabbix-web-*`): run it on the Docker host.

- The module goes to `/opt/linklens/` and the layouts to `/var/lib/zabbix-linklens` on the host.
- It creates a `docker-compose.override.yml` next to your compose file to mount them into the web container, and
  recreates the container. Your compose file is not changed.
- In the following cases, it does not recreate the container but prints what to add to your compose file and the
  command to run. Make the changes shown and run `docker compose up -d`:
  - you already have your own `docker-compose.override.yml`
  - the project was started with `-f`, or the container with `docker run`
  - the project was started with environment variables such as `${ZBX_VERSION}` (sudo does not pass them on, so the
    container could come back with another image)

**Common options**

| Option | Use when |
|---|---|
| `--frontend DIR` | No frontend is found, or several are (give the directory with `zabbix.php`) |
| `--container NAME` | There are several web containers |
| `--docker` | Both a package install and Docker are found (install into Docker) |
| `--layout-dir DIR` | Use a different layout directory |
| `--web-user USER` | The web server user cannot be detected (`uid:gid` with Docker) |
| `-y` | Do not ask for confirmation |

`./install.sh --help` lists all options.

### 4. Enable the module

Open **Administration > General > Modules**, click "Scan directory" and enable **LinkLens**.
**Port map** appears under **Monitoring**.

If you give `install.sh` the API token of a Super admin, it does this step too (python3 is required):

```bash
read -rs ZABBIX_TOKEN && export ZABBIX_URL=https://zabbix.example.com/ ZABBIX_TOKEN
sudo --preserve-env=ZABBIX_URL,ZABBIX_TOKEN ./install.sh
```

### 5. Import the template

In **Data collection > Templates**, click "Import" and choose `template/linklens_lldp_snmp.yaml`.

### 6. Link the template to the hosts

1. In **Data collection > Hosts**, open the switch / router to monitor (click "Create host" to add a new one).
2. Under **Interfaces**, add an SNMP interface if there is none, with the IP address, the SNMP version and the community
   (the credentials for v3).
3. Under **Templates**, add **LinkLens LLDP by SNMP** and click "Update". It can be linked alongside vendor templates.

### 7. Check that it works

1. After a few minutes, check in **Monitoring > Latest data** that the host's item `LinkLens: port table, part 0 (JSON)`
   has a value.
2. Open **Monitoring > Port map** and look at the front panels and the map.

If no value appears, filter the host's items by the name "LinkLens" and check the error message of each item in the
"Not supported" state (the cause is usually the SNMP settings or a missing SNMPv3 view).

### Updating

Get the new version (`git pull`, or extract the new zip) and run `sudo ./install.sh` again.

- The previous version is copied to `/var/tmp/linklens-backup-<time>/` first; if the update fails, the previous version is restored.
- The map layouts and the layout directory setting are kept.
- If the template changed, import it again (step 5).

### Uninstalling

1. Disable **LinkLens** in **Administration > General > Modules**.
2. Delete the module directory (`<frontend>/modules/LinkLens`; with Docker, `/opt/linklens/LinkLens`). With Docker, also
   remove the mounts from the compose file.
3. If you no longer need them, delete the layout directory `/var/lib/zabbix-linklens` and the template
   **LinkLens LLDP by SNMP**.

### Manual installation

**Zabbix installed from packages or source**

1. Copy the module:

   ```bash
   sudo cp -r module/LinkLens /usr/share/zabbix/modules/      # packages of 7.2 and later: /usr/share/zabbix/ui/modules/
   ```

   For Zabbix installed from source, use `modules/` in the directory that contains `zabbix.php`.
2. Create the layout directory, writable by the web server user (the example uses apache; with nginx and php-fpm, use
   the php-fpm user):

   ```bash
   sudo mkdir -p /var/lib/zabbix-linklens
   sudo chown apache:apache /var/lib/zabbix-linklens && sudo chmod 770 /var/lib/zabbix-linklens
   # if SELinux is enabled
   sudo semanage fcontext -a -t httpd_sys_rw_content_t "/var/lib/zabbix-linklens(/.*)?"
   sudo restorecon -Rv /var/lib/zabbix-linklens
   ```

3. In `modules/LinkLens/manifest.json`, change `"layout_dir": ""` to `"layout_dir": "/var/lib/zabbix-linklens"`.
4. Continue with [4. Enable the module](#4-enable-the-module).

**Official Docker images**

1. Copy the module to the host and create the layout directory (`1997:1995` is the uid:gid of the web server user in
   the official images):

   ```bash
   sudo mkdir -p /opt/linklens && sudo cp -r module/LinkLens /opt/linklens/
   sudo mkdir -p /var/lib/zabbix-linklens
   sudo chown 1997:1995 /var/lib/zabbix-linklens && sudo chmod 770 /var/lib/zabbix-linklens
   ```

2. Mount them into the web container in a `docker-compose.override.yml` next to your compose file (use the name of the
   web service in your compose file):

   ```yaml
   services:
     zabbix-web:
       volumes:
         - /opt/linklens/LinkLens:/usr/share/zabbix/modules/LinkLens:ro
         - /var/lib/zabbix-linklens:/usr/share/zabbix/modules/LinkLens/data
   ```

   If SELinux is enabled on the host, append `z` to the mounts (`:ro,z`, `:z`). With `docker run`, pass the same two mounts with `-v`.
3. Recreate the web container:

   ```bash
   docker compose up -d zabbix-web
   ```

4. Continue with [4. Enable the module](#4-enable-the-module).

To update, run `sudo cp -r module/LinkLens/. /opt/linklens/LinkLens/` in the directory of the new version, then
`docker compose restart zabbix-web`.

### Layout storage

Map layouts are saved as `layout_<hash>.php` files in the directory set by `config.layout_dir` in `manifest.json`, or in
`modules/LinkLens/data/` when that setting is empty. Keep the directory outside the web root (for example
`/var/lib/zabbix-linklens`). The files start with a PHP guard line, but if the web server does not execute `.php` files as
PHP, they can be read without logging in.

### Template macros

| Macro | Default | Description |
|---|---|---|
| `{$LINKLENS.INTERVAL}` | `1m` | Polling interval. Increase it if the load on the devices is a concern |
| `{$LINKLENS.HISTORY}` | `90d` | How long the port / neighbor history (the cabling change log) is kept |
| `{$LINKLENS.IFTYPE.MATCHES}` | `^(6\|62\|69\|117)$` | ifType values treated as physical ports |
| `{$LINKLENS.IFNAME.NOT_MATCHES}` | `^(Vl\|Vlan\|…)` | ifName values to exclude |
| `{$LINKLENS.LLDPV2.OID}` | `1.3.111.2.802.1.1.13.1` | Set it to `1.3.6.1.2.1.1.5` on SNMPv1 hosts |
| `{$LINKLENS.LLDP.LOCALPORT.MODE}` | `auto` | How LLDP port numbers are mapped to interfaces. If the "LLDP unmapped" badge appears, try `name` or `ifindex` |
| `{$LINKLENS.LINKDOWN.ENABLED}` | `1` | Link down trigger (`{$LINKLENS.LINKDOWN.ENABLED:"Gi1/0/5"}=0` turns it off for one port) |
| `{$LINKLENS.NBRCHANGE.ENABLED}` | `1` | Cabling change (LLDP neighbor changed) trigger |
| `{$LINKLENS.UTIL.WARN}` | `80` | Utilization warning threshold (%) |
| `{$LINKLENS.UNUSED.BPS}` / `{$LINKLENS.UNUSED.HISTORY}` | `10000` / `400d` | Received traffic (bps) that counts as use, and how long the days of use are kept; for the unused port inventory (Pro) |
| `{$LINKLENS.MAC.INTERVAL}` / `{$LINKLENS.MAC.HISTORY}` | `10m` / `7d` | Polling interval and retention of the MAC address tables, ARP tables and IP addresses |

Do not use backslashes or quotes in the regular expression macros.

### SNMPv3

Include LLDP-MIB (`1.0.8802.1.1.2`) or LLDP-V2-MIB (`1.3.111.2.802.1.1.13`) and `1.3.6.1.2.1` in the SNMPv3 view of the
device (and `1.3.6.1.4.1.9.9.23` for Cisco CDP); otherwise the ports appear but no neighbors are shown. Example for Cisco
IOS:

```
snmp-server view LINKLENS iso included
snmp-server group LINKLENS-G v3 priv read LINKLENS
snmp-server user zabbix LINKLENS-G v3 auth sha <authpass> priv aes 128 <privpass>
```

### SNMPv1 (not recommended)

Set the host macro `{$LINKLENS.LLDPV2.OID}` to `1.3.6.1.2.1.1.5`; without it the SNMP walk item fails with "noSuchName".

- With v1, no neighbors are shown for devices that support only LLDP-V2-MIB.
- If 64-bit counters are not available, traffic is read from 32-bit counters, which wrap in about 34 seconds at 1 Gbps: set the poll
  interval to `30s` or less.

## CLI

With the CLI, you can save the port list as CSV regularly, for example from cron.

1. Install Python 3.8 or later and `requests`:

   ```bash
   sudo dnf install python3-requests      # RHEL and derivatives
   sudo apt install python3-requests      # Debian / Ubuntu
   ```

2. Copy the CLI and its translations (`locale/`):

   ```bash
   sudo mkdir -p /opt/linklens
   sudo cp cli/*.py /opt/linklens/
   sudo cp -r module/LinkLens/locale /opt/linklens/
   ```

3. Create an API token (**User settings > API tokens** > "Create API token").
4. Try it:

   ```bash
   export ZABBIX_URL=https://zabbix.example.com/
   read -rs ZABBIX_TOKEN && export ZABBIX_TOKEN
   python3 /opt/linklens/linklens_cli.py csv -g "Network/Access" -o ports.csv          # port list CSV
   python3 /opt/linklens/linklens_cli.py snapshot -g "Network/Access" -d ./snapshots   # time-stamped CSV
   ```

5. To run it regularly, copy the cron example and edit the URL, token and host groups. The example runs as the user
   `zabbix`, so create the snapshot directory and the log file so that `zabbix` can write to them:

   ```bash
   sudo cp cli/linklens.cron.example /etc/cron.d/linklens && sudo chmod 600 /etc/cron.d/linklens   # it holds the token
   sudo install -d -o zabbix /var/lib/linklens/snapshots
   sudo install -o zabbix -m 640 /dev/null /var/log/linklens.log
   ```

- Give the API token's user read permission on the target hosts only.
- Pass the API token through the environment, not `--token` (other users see it in `ps`).
- Set the language of the CSV headers with `--lang` (e.g. `--lang de`); by default, the environment variable `LINKLENS_LANG`
  is used, then `LANG`.
- `maps`, `diff`, `history`, `unused`, `work` and `--servers` are LinkLens Pro features.

## Using LinkLens

Open **Monitoring > Port map** and choose host groups and hosts.

- **Front panel**: port colors show utilization (green 0 % to red 100 %); gray means the port is down, a blue dot means it
  has an LLDP neighbor, and a red frame means a link down problem.
- **Map**: line color shows utilization and width shows speed; dotted lines mean a problem or link down, and moving
  dashes show the direction of traffic. The frame color of a device shows the severity of its Zabbix problems.
  Right-click a device to open the Zabbix host menu.
  - **Display menu**: turns port names, traffic labels and devices from the MAC address table (devices without LLDP) on
    or off.
  - **VLAN view**: choose a VLAN to see only the devices and lines that carry it; lines whose two ends disagree are drawn
    as dashed orange lines.
  - **L3 view**: draws the subnets and how they connect, from the IP addresses of the routers and L3 switches (routing tables
    are not read).
- **Change history / Unused ports**: LinkLens Pro features.
- The map loads up to 1,000 hosts and about 20,000 ports at once. If you have more, narrow them down by host group.

### Map editor

Click "Edit" to switch to edit mode (available to users whose role allows "Create and edit maps").

- You can add devices (switches, firewalls, Internet lines and more), draw and bend lines, add areas, notes and
  background images, link to other layouts or URLs, arrange automatically and save the map as PNG.
- Devices found by LLDP can also be renamed, given another icon or hidden. A line drawn by hand and bound to a port shows
  the state and traffic of the port.
- Layouts are saved by name and every user can open them. Only the owner and Super admins can overwrite or delete one.
- Information about hosts a user cannot read is not sent to that user. Notes and area names are shown to everyone: do not
  write confidential information there.
- JSON export / import is a LinkLens Pro feature.

## Large environments

### Changing the configuration cache (CacheSize)

LinkLens uses about 16 KB of configuration cache per port (the Zabbix default is 32 MB). When the cache runs out, the
Zabbix server stops, so size it for the total number of monitored ports.

| Monitored ports in total | Used by LinkLens |
|---|---|
| 960 (48 ports × 20 devices) | about 15 MB |
| 4,800 (48 ports × 100 devices) | about 77 MB |
| one 2,304-port device | about 37 MB |

- As a guide, set it to about twice "current usage + 16 KB × the ports you add".
- Set `CacheSize=128M` (for example) in `/etc/zabbix/zabbix_server.conf` (with Docker, the environment variable
  `ZBX_CACHESIZE`), then restart the Zabbix server. If devices are monitored through a proxy, raise the proxy's
  `CacheSize` as well.
- Check the usage with the internal item `zabbix[rcache,buffer,pused]` (keep it below about 70 %).

## Limitations

- Devices that send no LLDP / CDP are not shown as neighbors. The map can infer them from the MAC address tables. This does
  not work on devices that do not return the table over SNMP, such as Cisco IOS (Catalyst), and only devices with
  traffic at the time of polling appear.
- VLANs are read from Q-BRIDGE-MIB. Devices that do not return it (many Cisco IOS models, for example) have no VLAN data.
- Zabbix's `walk[]` item fails as a whole if the device returns an error for any one of its OIDs; in that case, check the
  error of the item "LinkLens: SNMP walk".
- A device that is not in Zabbix and is seen through both LLDP and CDP may be shown as two devices.
- Devices that return LLDP neighbors in a vendor MIB only (Nokia SR OS, ...) or without local port numbers in the neighbor rows
  (MikroTik RouterOS 7, ...) show no neighbors.

## Reporting problems

Open a GitHub issue with the template "Device data not shown correctly" and attach the SNMP values the device returns:
run the following on the Zabbix server (or on the proxy, if the device is monitored through one) and attach
`linklens-walk.txt` (`snmpwalk` is in the package `net-snmp-utils` on RHEL and derivatives, `snmp` on Debian / Ubuntu).

```bash
TARGET=192.0.2.10               # IP address of the device
SNMP="-v2c -c public"           # SNMPv3 example: SNMP="-v3 -l authPriv -u zabbix -a SHA -A <authpass> -x AES -X <privpass>"
for oid in 1.3.6.1.2.1.1 1.3.6.1.2.1.2.2 1.3.6.1.2.1.31.1.1 \
           1.0.8802.1.1.2.1 1.3.111.2.802.1.1.13.1 1.3.6.1.4.1.9.9.23.1.2.1 \
           1.3.6.1.2.1.17.1.4 1.3.6.1.2.1.17.7.1.4.3 1.3.6.1.2.1.17.7.1.4.5; do
  echo "# $oid"
  snmpwalk $SNMP -m "" -On -Oe "$TARGET" "$oid"
done > linklens-walk.txt 2>&1
```

Issues are public. To hide host names or IP addresses, replace each value consistently, with the same replacement in
every file (do not change the OIDs, the types or the number of bytes in a `Hex-STRING:` value).

## For developers

For issues and pull requests see [CONTRIBUTING.md](../CONTRIBUTING.md); for security vulnerabilities
[SECURITY.md](../SECURITY.md). Before running the tests or building the template, run `npm install --no-save acorn` and
`pip install pyyaml`.

```bash
node tests/test_normalize.js && node tests/test_ports_part.js && node tests/test_fdb_arp.js   # template preprocessing
python3 tests/mock_env.py                                  # preprocessing to CSV with a mock Zabbix API
python3 tools/build_template.py                            # rebuild the template after changing template/src/*.js
python3 tools/build_i18n.py && python3 tools/check_i18n.py # check the translations (tools/i18n/<code>.json), build the catalogs
```

The tests of the user interface drive a demo page with mock data in Chromium. Run `pip install playwright` and
`playwright install chromium` first.

```bash
python3 tests/build_demo.py          # build the demo page
python3 tests/test_editor.py         # map editor
python3 tests/test_map_features.py   # map views (VLAN view, L3 view, problems, links between layouts and more)
python3 tests/test_i18n.py           # languages
python3 tests/test_edition.py        # what the free and the Pro edition show
```

To see it working on a real Zabbix, use the [Docker demo](../demo/README.en.md).

GitHub Actions runs these tests on every push ([.github/workflows/tests.yml](../.github/workflows/tests.yml)). It also
checks the PHP syntax of the module with PHP 8.0 and 8.4, and starts the Docker demo on Zabbix 7.0 and 8.0 to check that
the template is imported, the data is collected, and the CLI and the module return the same ports.
