# LinkLens guide

[日本語](guide.md) | **English**

This guide gives the detailed steps and settings that the [README](../README.md) leaves out.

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
  readable over SNMP. On Cisco devices, CDP neighbors (CISCO-CDP-MIB) are read too.
- **SNMP**: v2c or v3.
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

If you give `install.sh` the API token of a Super admin, it does this step and step 5 too (python3 is required):

```bash
read -rs ZABBIX_TOKEN && export ZABBIX_URL=https://zabbix.example.com/ ZABBIX_TOKEN
sudo --preserve-env=ZABBIX_URL,ZABBIX_TOKEN ./install.sh
```

### 5. Import the template

In **Data collection > Templates**, click "Import" and choose `template/linklens_lldp_snmp.yaml`.

If you gave `install.sh` the API token (step 4), it imports the template. If Zabbix has an older version, it updates it:

- Nothing is deleted: items the new version no longer has stay on the template and the hosts, with their history.
- The macros of the template stay: the values you set, the macros you added, secret macros too. A macro that still
  has the default value of an earlier version gets the new default, and the macros new in this version are added.
- The template before the update is exported to `/var/tmp/linklens-template-<time>-*.yaml`; importing that file this
  way puts it back.
- A template of the same or a newer version, and a renamed template, are not changed.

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
- If the template changed, `install.sh` updates it when you give it the API token (step 5); otherwise import it again.
  Importing it in the frontend shows the changes before they are applied. With "Delete missing" checked, the items the
  new version no longer has are deleted from the linked hosts too, with their history.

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

Map layouts are saved as `layout_<hash>.php` files and front panel layouts as `panel_<hash>.php` files in the directory
set by `config.layout_dir` in `manifest.json`, or in
`modules/LinkLens/data/` when that setting is empty. Keep the directory outside the web root (for example
`/var/lib/zabbix-linklens`). The files start with a PHP guard line, but if the web server does not execute `.php` files as
PHP, they can be read without logging in.

### Template macros

| Macro | Default | Description |
|---|---|---|
| `{$LINKLENS.INTERVAL}` | `1m` | Polling interval. Increase it if the load on the devices is a concern |
| `{$LINKLENS.HISTORY}` | `90d` | How long the port / neighbor history (the cabling change log) is kept |
| `{$LINKLENS.IFTYPE.MATCHES}` | `^(6\|62\|69\|117)$` | ifType values treated as physical ports |
| `{$LINKLENS.IFNAME.NOT_MATCHES}` | `^(Vl[0-9]\|Vlan\|…)` | ifName values to exclude |
| `{$LINKLENS.LLDPV2.OID}` | `1.3.111.2.802.1.1.13.1.4` | The part of LLDP-V2-MIB walked (`1.3.6.1.2.1.1.5`: none) |
| `{$LINKLENS.LLDP.LOCALPORT.MODE}` | `auto` | How LLDP port numbers are mapped to interfaces. If the "LLDP unmapped" badge appears, try `name` or `ifindex` |
| `{$LINKLENS.LINKDOWN.ENABLED}` | `1` | Link down trigger (`{$LINKLENS.LINKDOWN.ENABLED:"Gi1/0/5"}=0` turns it off for one port) |
| `{$LINKLENS.NBRCHANGE.ENABLED}` | `1` | Cabling change (LLDP neighbor changed) trigger |
| `{$LINKLENS.UTIL.WARN}` | `80` | Utilization warning threshold (%) |
| `{$LINKLENS.MAC.INTERVAL}` / `{$LINKLENS.MAC.HISTORY}` | `10m` / `7d` | Polling interval of the MAC address tables, ARP tables and IP addresses, and their retention (also of the port details and the OSPF / BGP neighbors). The location history (Pro) goes back as far as this retention |
| `{$LINKLENS.DETAIL.INTERVAL}` | `10m` | Polling interval of the port details (link aggregation, duplex, spanning tree, PoE, MTU), the PoE power sources, the optical levels, the Cisco VLANs and the OSPF / BGP neighbors |
| `{$LINKLENS.SNMP.TIMEOUT}` | `15s` | Timeout of the SNMP walks: the time for the whole walk of an item, not for each request. Raise it when items fail with `only partial data received ... timed out` (see [Walk timeout](#walk-timeout)) |
| `{$LINKLENS.HALFDUPLEX.ENABLED}` | `1` | Trigger for ports that are up in half duplex |
| `{$LINKLENS.POE.ENABLED}` / `{$LINKLENS.POE.WARN}` | `1` / `90` | Trigger for a PoE power source that delivers much of its rated power, and its threshold (%). It resolves 5 points below the threshold |
| `{$LINKLENS.CISCO.FDB}` | `0` | `1` reads the MAC address table of Cisco IOS / IOS XE VLAN by VLAN (see [MAC address table of Cisco IOS / IOS XE](#mac-address-table-of-cisco-ios--ios-xe)) |
| `{$LINKLENS.CISCO.FDB.OPTIONS}` / `{$LINKLENS.CISCO.FDB.TIMEOUT}` | empty / `60s` | Net-SNMP options (SNMPv3, port number) and timeout for reading the Cisco MAC address table |

Do not use backslashes or quotes in the regular expression macros.

### Walk timeout

When items fail with `only partial data received, cannot retrieve OID ... timed out`, raise the macro
`{$LINKLENS.SNMP.TIMEOUT}` (default `15s`) on that host. The timeout of Zabbix's `walk[]` is for the whole walk of an
item, not for each request, so the default may not be enough for slow devices or devices with many ports.

1. In **Data collection > Hosts**, open the host, go to the "Macros" tab and select "Inherited and host macros".
2. Click "Change" next to `{$LINKLENS.SNMP.TIMEOUT}`, enter a value such as `30s` and click "Update" (at most `600s`).
3. Check that the items become supported again at their next poll; if not, raise the value further. The items have
   different intervals: the device model and serial number are read every hour. When only the serial number item
   (`linklens.device.serial`) stays unsupported, the model and the other values are still shown (some devices do
   not answer for the serial numbers of their transceivers).

When it happens on many devices, you can also change the value of the macro on the template; importing the template
again sets it back to the default. On a device that returns its neighbors in LLDP-MIB, setting
`{$LINKLENS.LLDPV2.OID}` to `1.3.6.1.2.1.1.5` on the host also makes the walk faster (LLDP-V2-MIB is not read).

When one walk takes close to a minute (a slow device, such as a large stack), also check these:

- Set `{$LINKLENS.INTERVAL}` (default `1m`) on the host to `2m` or so, so that a walk does not run into the next one.
- Raise "Max repetition count" (default `10`) of the host's SNMP interface to `30` or so: each response carries more
  rows, so fewer requests are needed.

### SNMPv3

Include LLDP-MIB (`1.0.8802.1.1.2`) or LLDP-V2-MIB (`1.3.111.2.802.1.1.13`) and `1.3.6.1.2.1` in the SNMPv3 view of the
device (and `1.3.6.1.4.1.9.9.23` for Cisco CDP); otherwise the ports appear but no neighbors are shown. Example for Cisco
IOS:

```
snmp-server view LINKLENS iso included
snmp-server group LINKLENS-G v3 priv read LINKLENS
snmp-server user zabbix LINKLENS-G v3 auth sha <authpass> priv aes 128 <privpass>
```

### MAC address table of Cisco IOS / IOS XE

The VLANs of Cisco IOS / IOS XE (access VLAN, VLANs allowed on a trunk, voice VLAN) are shown without any extra setup.

The MAC address table needs the setup below. Cisco IOS returns it for one VLAN at a time only (with SNMPv2c under the
community `<community>@<VLAN ID>`, with SNMPv3 under the context `vlan-<VLAN ID>`). A Zabbix SNMP item cannot do that, so
the template reads the VLANs one after the other with an external check, the script `linklens_ciscofdb.sh`.

1. Install the Net-SNMP tools (`snmpbulkwalk`) on the Zabbix server; if the devices are monitored through a proxy, on that
   proxy (step 2 too).

   ```bash
   sudo dnf install net-snmp-utils      # RHEL and derivatives
   sudo apt install snmp                # Debian / Ubuntu
   ```

2. Copy the script to the external check directory (`ExternalScripts` in `zabbix_server.conf`):

   ```bash
   sudo ./install.sh --external-scripts /usr/lib/zabbix/externalscripts
   ```

3. Set the macro `{$LINKLENS.CISCO.FDB}` to `1` on the Cisco hosts. The community is taken from the host macro
   `{$SNMP_COMMUNITY}`. After about 10 minutes the item "LinkLens: MAC address table, per vlan (JSON)" is created and gets a value.
4. With SNMPv3, give the credentials in one of the two ways below; each host can use either. In both cases, give the
   group access to the per-VLAN contexts on the device:

   ```
   snmp-server group LINKLENS-G v3 priv context vlan- match prefix read LINKLENS
   ```

   - **In a profile (a file on the Zabbix server)**: the passphrases are neither in a Zabbix macro nor on a command line
     of the server (what `ps` shows). On the Zabbix server (or on the proxy that monitors the devices), create the
     Net-SNMP configuration file `/etc/zabbix/linklens/snmp/<profile name>/snmp.conf` and set the macro
     `{$LINKLENS.CISCO.FDB.OPTIONS}` to `profile=<profile name>` (`profile=core` in the example below). A profile name
     consists of letters, digits and `_` `.` `-`.

     ```bash
     sudo mkdir -p /etc/zabbix/linklens/snmp/core
     sudo tee /etc/zabbix/linklens/snmp/core/snmp.conf > /dev/null <<'EOF'
     defSecurityName zabbix
     defSecurityLevel authPriv
     defAuthType SHA
     defAuthPassphrase <authpass>
     defPrivType AES
     defPrivPassphrase <privpass>
     EOF
     sudo chown -R root:zabbix /etc/zabbix/linklens
     sudo chmod -R u=rwX,g=rX,o= /etc/zabbix/linklens
     ```

     `profile=` can be combined with `port=` only. When the file cannot be read or has no `defSecurityName`, the item
     becomes unsupported with a message "profile core: ...".
   - **In the macro**: put the Net-SNMP options into the macro `{$LINKLENS.CISCO.FDB.OPTIONS}` (for example
     `-v3 -l authPriv -u zabbix -a SHA -A <authpass> -x AES -X <privpass>`; the values must not contain spaces). It
     holds the passphrases, so make it a "Secret text" macro. Only the options of the SNMP version and the SNMPv3
     security (`-v` `-l` `-u` `-a` `-A` `-x` `-X` `-e` `-E`) and `port=` are accepted: users who can edit hosts can set
     this macro, so options that write files, for example, are refused.

- If SNMP does not use port 161, add `port=1161` (for example) to `{$LINKLENS.CISCO.FDB.OPTIONS}`.
- The official Docker images (`zabbix/zabbix-server-*`) have no Net-SNMP tools. Build an image that adds them
  (`apk add net-snmp-tools` on the Alpine images) and mount the script at `/usr/lib/zabbix/externalscripts`. For
  profiles, mount their directory read-only at `/etc/zabbix/linklens/snmp`, with the files readable by the zabbix user
  of the container (UID 1997, GID 1995).
- If reading times out on a device with many VLANs, increase `{$LINKLENS.CISCO.FDB.TIMEOUT}` (at most `600s`).
- When the VLANs can be read but none of their MAC address tables (no access to `<community>@<VLAN>` or to the
  contexts `vlan-<VLAN>`), the item becomes unsupported with the message "nothing read from the VLANs": check the
  community or the SNMPv3 group above.

### Adding network devices not in Zabbix

"Network devices not in Zabbix" on the Changes & inventory tab and the CLI command `discover --register` register a host at the
management address an LLDP / CDP neighbor announces, with the template, host groups and proxy of the switch that found
it.

The devices are those that announce a switch or router (LLDP: Bridge / Router, CDP: Switch / Router). Access points
and virtualization hosts with a virtual switch (such as ESXi) are included. Devices that announce a telephone or a
station are not, even when they announce a bridge too (an IP phone with a PC port).

The list has the switches and routers first, then the access points (devices that announce a WLAN access point) and the
virtualization hosts (devices that announce a MAC address as port ID), each in the order of their management addresses.

The host is added to **Data collection > Hosts** with the status "Disabled", and the SNMP credentials (community, SNMPv3
credentials) of the switch are not copied.

- The SNMP version and port are those of the switch. The community is `{$SNMP_COMMUNITY}` (the value of the template or
  the global macro); with SNMPv3, the security name and the authentication are empty.
- Only the `{$LINKLENS.…}` macros are copied (not `{$LINKLENS.CISCO.FDB.OPTIONS}`, which can hold credentials, and no
  secret macro).
- To monitor one, set its SNMP credentials or other settings if needed and enable the host.

## CLI

With the CLI, you can find devices, and list and add the network devices that are not in Zabbix, from the command line
or cron.
Saving the port list as CSV (`csv`, `snapshot`) is a LinkLens Pro feature.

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
   sudo cp module/LinkLens/oui/oui.txt /opt/linklens/    # vendors of MAC addresses (not needed on the frontend server: the module's list is used)
   ```

3. Create an API token (**User settings > API tokens** > "Create API token").
4. Try it:

   ```bash
   export ZABBIX_URL=https://zabbix.example.com/
   read -rs ZABBIX_TOKEN && export ZABBIX_TOKEN
   python3 /opt/linklens/linklens_cli.py find 00:aa:bb:00:01:02                        # the port a device is connected to (MAC, IP, host name)
   python3 /opt/linklens/linklens_cli.py discover -g "Network/Core" -o new.csv         # network devices that are not in Zabbix
   python3 /opt/linklens/linklens_cli.py discover -g "Network/Core" --match "^sw-" --register --dry-run   # the hosts it would add (without --dry-run: adds them)
   ```

5. To run it regularly, copy the cron example and edit the URL, token and host groups. The example runs as the user
   `zabbix`, so create the output directories and the log file so that `zabbix` can write to them:

   ```bash
   sudo cp cli/linklens.cron.example /etc/cron.d/linklens && sudo chmod 600 /etc/cron.d/linklens   # it holds the token
   sudo install -d -o zabbix /var/lib/linklens
   sudo install -o zabbix -m 640 /dev/null /var/log/linklens.log
   ```

- Give the API token's user read permission on the target hosts only.
- Pass the API token through the environment, not `--token` (other users see it in `ps`).
- Set the language of the CSV headers with `--lang` (e.g. `--lang de`); by default, the environment variable `LINKLENS_LANG`
  is used, then `LANG`.
- `discover`: lists the devices found by LLDP / CDP that are not in Zabbix and work as a switch or router (only those
  with a management address). With `--register`, it registers each as a host with the status "Disabled", with the
  template, host groups and proxy of the switch that found it (`--dry-run` only shows the hosts it would register).
  The API token's user needs write permission on the host groups. A registered host is no candidate any more, even
  while disabled (see [Adding network devices not in Zabbix](#adding-network-devices-not-in-zabbix)).
- `find`: also gives the vendor of each MAC address found (from the IEEE OUI listing).
- `csv`, `snapshot`, `maps`, `diff`, `history`, `unused`, `work`, `netbox`, `newmac`, `find --history` and `--servers` are LinkLens Pro features.

## Using LinkLens

Open **Monitoring > Port map** and choose host groups and hosts. The bar below the tabs has the host groups, the hosts and the search box. A host group or host chosen applies at once, and "×" removes it; what is chosen is kept for the next visit.

- **Front panel**: port colors show utilization (green 0 % to red 100 %); gray means the port is down, a blue dot means it
  has an LLDP neighbor, and a red frame means a link down problem. A yellow dot marks a port that delivers PoE, a white
  bar a member of a link aggregation, a light blue diamond a port with a transceiver, and a dashed frame a port in half
  duplex or blocked by spanning tree. Hover over a port to see its link aggregation, duplex, spanning tree state, PoE,
  transceiver and optical levels.
  A device with PoE power sources shows the power next to the host name ("PoE 703 / 740 W (95%)": the power drawn of
  the rated power, and the share). It is yellow when a power source uses 90 % of its rated power or more, and when one
  is off or faulty; hover over it to see each power source.
  The model of the device is shown next to the host name (with the number of members of a stack, e.g. "C9300-48P ×2").
  Hover over it to see the serial number (of every member of a stack), the software version and the system description (sysDescr). Click it to keep
  this open and select and copy its text (click elsewhere or press Escape to close it). On the map, the tooltip of a
  device shows its model.
  The button "Collapse all" (or "Expand all") at the right of the legend opens or closes the
  connection list of every device on the page at once: it closes them all while one is open, else opens them all (the state is kept for the next visit).
- **Front panel layout**: the pencil button at the top right of a device changes how its ports are arranged (users
  whose role allows "Create and edit maps" and who have write permission to the host). The tooltip of the button
  says which layout is used: "Layout of the model" or "Layout of this host" (nothing for the automatic one). The top of the editor shows the
  panel as it will be drawn; for a device without a layout it starts as the panel is drawn now.
  The ports are in groups of the same name prefix (`Gi1/0/`, `Te1/1/`, ...). They are rearranged in the panel itself:
  - **Drag a port**: the ports from it to the end of its group go to the left or right of another group, where they
    are a group of their own. Next to a group of the same name whose numbers continue theirs, they become ports of
    that group.
  - **Drag a group name**: the group goes to the left or right of another group.
  - **Click a port**: hide it, or start a new group from it ("Merge with the group before" joins two groups again).
  - **Click a group**: the settings below the panel are those of that group only ("All groups" of "Applies to" brings
    those of all groups back).

  The settings below the panel apply to what "Applies to" shows: all groups, or the group selected.
  - **Rows**: how the ports are placed: two rows alternating, two rows with the first half on top, or one row. For the
    group selected, "Place this group below the group before" makes the group before the top row and this group the
    bottom row, one row each (devices whose rows are different groups, as LAN1 and LAN2 of a Yamaha RTX3510). It can
    be set on any device, for a group that has a group before it on its chassis.
  - **Gap every N ports**: a gap after every so many ports.
  - **Chassis**: for all groups, a stack or a chassis with slots has one chassis, or one per stack member or slot (the
    first number of the port names, 2 in `Gi2/0/1`). With one per member the arrangement of one member is used for all
    of them, so that the layout fits stacks of any size. For the group selected: "Start a new chassis with this
    group".
  - **Label**: the name of the group selected (only with a group selected).

  With one chassis per stack member or slot, what is moved within its member is moved the same way in every member.
  Dropped onto a group of another member or slot, only the group or the ports dragged go there, and each member has
  an arrangement of its own from then on.
  "Save for model ..." applies the layout to every device of that model, "Save for this host only" to this device (the
  layout of a host comes first). "Delete this layout" brings the automatic arrangement back.
  Ports the layout does not name (those of a module added later, for example) follow in the automatic arrangement.
  A layout is used for every user's front panels.
- **Port list**: the "Details" column shows the link aggregation, half duplex (half), ports blocked by spanning tree,
  PoE (with the power on Cisco) and the receive level of the optical transceiver (dBm).
- **Port list**: the CSV export and the comparison with an earlier CSV (menu of the "CSV" button) are LinkLens Pro features.
- **Map**: line color shows utilization and width shows speed; dotted lines mean a problem or link down, and moving
  dashes show the direction of traffic. The frame color of a device shows the severity of its Zabbix problems.
  Right-click a device to open the Zabbix host menu.
  Hover over a device to see its details; click it to keep them open and select and copy their text (click elsewhere or
  press Escape to close them). "Open front panel" in them, or a double-click on the device, opens its front panel ("Open
  link" for a device with a link; a click on the link badge of a device or the title of an area opens the link at
  once).
  - **Display menu**: turns port names, traffic labels and devices from the MAC address table (devices without LLDP) on
    or off.
  - **VLAN view**: choose a VLAN to see only the devices and lines that carry it; lines whose two ends disagree are drawn
    as dashed orange lines.
  - **Ends that differ**: a line whose two ports differ in speed or duplex says what differs in its label, as in
    "⚠ Duplex" (hover over the line to see the values of both ends). A device between them that does not send LLDP or
    auto-negotiation at one end only causes it. Lines found by LLDP / CDP with both ends up are compared. The number
    is in the counts above the Map tab ("mismatched links").
    Hovering over a line also shows the MTU of both ports. What devices report as the MTU (the largest frame or packet
    they take) is 1500 to 10000 by default depending on the model, so different values get no "⚠"; use them to check
    a path that carries jumbo frames.
  - **L3 view**: draws the subnets and how they connect, from the IP addresses of the routers and L3 switches. Dotted
    lines join OSPF / BGP neighbors, in red when the session is not up.
- **Search box**: the search box at the top is one box for every tab. What you type narrows the tab shown: the host
  names and IP addresses of the front panel, the hosts, ports, descriptions, neighbors and IP addresses of the port
  list, the device names and IP addresses of the map (how many match is shown next to the box), and the lists of the
  tab Changes & inventory. The box says what it narrows on each tab, and the text stays when you switch tabs.
  While you type, "Where is a device connected?" appears below the box. A click on it, or Enter, looks up the MAC
  address (or a part of one), IP address or host name typed: the switch port the device is connected to is shown below
  the search box. On the tab Map, Enter goes to the next device that matches, and looks up when no device matches.
  When nothing of the tab matches, the tab also shows "Where is a device connected?" (the address of a PC or phone
  matches no switch's name).
  A port link opens that port on the front panel, and "×" or Esc closes the results.
  LinkLens searches the MAC address tables and the ARP tables and shows the port with the fewest addresses
  (the one closest to the device); the other ports where the MAC address was seen (ports between switches, ...) are in
  the "Other ports" column. MAC addresses show their vendor (from the IEEE OUI listing); the random addresses that
  phones and PCs use for privacy show "Locally administered". A device that sends LLDP / CDP is also shown on the ports that see it as a neighbor: it is
  found by its system name (or a part of it), management address or chassis ID (MAC address), also when it is not a
  host in Zabbix.
  - **Location history**: a LinkLens Pro feature.
- **Changes & inventory**: lists over the whole network. Choose one with the tabs above the list (what the list shown has is at their right).
  - **Change history**: a LinkLens Pro feature: what changed in the network lately (cabling changes, new devices).
  - **Unused ports**: a LinkLens Pro feature.
  - **Network devices not in Zabbix**: the devices found by LLDP / CDP that are not in Zabbix and work as a switch or router (only those with a management address). The search box at the top narrows them by name, IP address and so on; "Refresh" at the top right reads them again.
    Select some and click "Add to Zabbix" to register them as hosts with the status "Disabled", with the template, host groups and proxy of the switch that found them (users of type Admin or above with access to **Data collection > Hosts**; see [Adding network devices not in Zabbix](#adding-network-devices-not-in-zabbix)).
- The map loads up to 1,000 hosts and about 20,000 ports at once. If you have more, narrow them down by host group.

### Map editor

Click "Edit" to switch to edit mode (available to users whose role allows "Create and edit maps").

- You can add devices (switches, firewalls, Internet lines and more), draw and bend lines, add areas, notes and
  background images, link to other layouts or URLs, arrange automatically and save the map as PNG.
- The automatic arrangements "top to bottom" and "left to right" put the routers, firewalls and Internet lines next
  to the core (by their icon) above it (left of it), unless switches or other devices hang under them. Give a device
  the router or firewall icon and arrange again to put it there.
- Shift+click selects several devices. The devices selected move together (drag one of them, or the arrow keys), and
  Delete removes them all (devices found by LLDP are hidden).
- Devices found by LLDP can also be renamed, given another icon or hidden. A line drawn by hand and bound to a port shows
  the state and traffic of the port.
- A line is curved (straight, or bent by dragging the handle in its middle) or has right angles (horizontal and vertical
  segments): select it and choose its "Line shape". "Right-angle lines" in the edit bar gives right angles to every line
  whose shape was not chosen. The handle of a right-angle line moves where it turns; "Straighten" makes it straight
  again. Zabbix map generation draws straight lines: Zabbix maps cannot bend a line.
- Layouts are saved by name and every user can open them. Only the owner and Super admins can overwrite or delete one.
- Information about hosts a user cannot read is not sent to that user. Notes and area names are shown to everyone: do not
  write confidential information there.
- The export for draw.io and as an Excel workbook, Zabbix map generation, and JSON export / import (all in the "Export" menu) are LinkLens Pro features.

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

- Devices that send no LLDP / CDP are not shown as neighbors. The map can infer them from the MAC address tables, but only
  devices with traffic at the time of polling appear. The MAC address table of Cisco IOS / IOS XE is read only after the
  setup in [MAC address table of Cisco IOS / IOS XE](#mac-address-table-of-cisco-ios--ios-xe).
- VLANs are read from Q-BRIDGE-MIB and from Cisco's CISCO-VTP-MIB / CISCO-VLAN-MEMBERSHIP-MIB. Devices that return
  neither have no VLAN data. On Juniper (Junos) only the PVID is shown.
- The front panel is a diagram of the ports the device returns over SNMP. Their arrangement can be changed ("Front
  panel layout"); the kind of port (RJ45, SFP, ...) is not shown. A combo port, used either as RJ45 or as SFP, is one
  port: the device returns it as one.
  A built-in switching hub that is one interface, as LAN1 of a Yamaha RTX, is shown as the ports of the hub, "LAN1.1",
  "LAN1.2", ... (from Yamaha's own MIB), on the front panel and in its connection list, and the number of ports counts
  them one by one. Only the link state is known per port of the hub: the traffic, the utilization and the rows of the
  port list are those of the interface (LAN1).
- The transceiver mark (light blue diamond) is shown only on ports for which the device returns the type of the
  transceiver (ENTITY-MIB; H3C / HPE Comware: HH3C-TRANSCEIVER-INFO-MIB), the fiber connector (MAU-MIB) or the optical levels. A port without it is not necessarily
  an RJ45 port (an empty SFP slot, or a device that returns none of these), and on some devices empty SFP slots have
  it too.
- The port details show what the device returns. The PoE power (W) is available on Cisco only. On Cisco (PVST+), the
  spanning tree state is the one in VLAN 1. Optical levels are shown for devices that return ENTITY-SENSOR-MIB (Cisco,
  Arista, ...), JUNIPER-DOM-MIB or HP-ICF-TRANSCEIVER-MIB.
- The model is read from the chassis in ENTITY-MIB (entPhysicalModelName). On devices without it, the model in the vendor's
  own MIB (Juniper, TP-Link, Zyxel) or at the start of sysDescr or elsewhere in it is shown (Arista, Dell,
  Edgecore, MikroTik, NEC QX, Yamaha, APRESIA, Buffalo, ...); Allied Telesis (AlliedWare Plus): the name of its base or chassis in ENTITY-MIB (entPhysicalName). Devices with neither show no model. The model is read every hour: it can take up to an hour after linking the template until it
  is shown.
- The search looks in the MAC address tables and the LLDP / CDP neighbors of the switches and the ARP tables of the routers /
  L3 switches monitored in Zabbix. Up to 64 MAC addresses are recorded per port. For a port with 65 or more (a port between switches, for
  example) only the number is recorded, so the addresses are not found on that port. On the map, up to 8 devices per
  port are shown one by one. On Huawei (VRP) devices that return the table neither in Q-BRIDGE-MIB nor in BRIDGE-MIB it is read from HUAWEI-L2MAM-MIB. The addresses Allied Telesis (AlliedWare Plus) learns on a link aggregation are recorded
  on the link aggregation when the device has one only.
- The OSPF / BGP neighbors are IPv4 only.
- The list of network devices not in Zabbix has up to 500 rows.
- Zabbix's `walk[]` item fails as a whole if the device returns an error for any one of its OIDs; in that case, check the
  error of the item "LinkLens: SNMP walk".
- The timeout of Zabbix's `walk[]` is for the whole walk, not for each request. When items fail with
  `only partial data received ... timed out`, see [Walk timeout](#walk-timeout).
- Ports of devices that return no 64-bit counters use the 32-bit counters, which wrap in about 34 seconds at 1 Gbps:
  set the poll interval of such a host to `30s` or less.
- A device that is not in Zabbix and is seen through both LLDP and CDP may be shown as two devices.
- Devices that return LLDP neighbors in a vendor MIB only (Nokia SR OS, ...) or without local port numbers in the neighbor rows
  (MikroTik RouterOS 7, ...) show no neighbors.

## Reporting problems

Open a GitHub issue with the template "Device data not shown correctly" and attach the SNMP values the device returns.
Report security vulnerabilities as described in [SECURITY.md](../SECURITY.md), not in a public issue.

### Getting the SNMP values

`cli/linklens_snmpdump.sh` reads, in one run, every value LinkLens reads and the private MIB of the maker of the
device.

1. Copy `cli/linklens_snmpdump.sh` to where Zabbix monitors the device from (the Zabbix server, or the proxy if the
   device is monitored through one). It needs `snmpbulkwalk` of Net-SNMP (package `net-snmp-utils` on RHEL and
   derivatives, `snmp` on Debian / Ubuntu), which the official Docker images of Zabbix do not have: there, run it on
   the Docker host.
2. Run it with the SNMP options and the address of the device. The options are those of `snmpwalk`, with the values set
   on the host in Zabbix.

   ```bash
   sh linklens_snmpdump.sh -v2c -c public 192.0.2.10
   sh linklens_snmpdump.sh -v3 -l authPriv -u zabbix -a SHA -A <authpass> -x AES -X <privpass> 192.0.2.10
   ```

3. While it runs, it shows which table it is reading, the seconds since the start and the lines read. This can take
   a few minutes. At the end it shows the lines of the file it wrote and the time it took.

   ```text
   [24/67] 1.3.6.1.2.1.31.1.1.1  (9 s)  11000 lines
   linklens-walk.txt (60403 lines, 15 s)
   ```

4. Attach `linklens-walk.txt`, written in the directory you ran it in. The file can hold passwords, SNMP communities
   and keys (the private MIB of the maker is in it): read it first and remove the lines that hold them.

If the device does not answer, it shows "no answer: check the address and the SNMP settings" and writes no file.

It stops reading a table after 60 seconds or 20,000 lines, and the run after 5 minutes. The file says which tables
were stopped, and the last line shows how many (`1 stopped` and so on). If a slow device reaches these limits, run it
again with higher limits:

| Environment variable | Default | Meaning |
|---|---|---|
| `LINKLENS_DUMP_SUBTREE_TIME` | `60` | Seconds to read one table |
| `LINKLENS_DUMP_TIME` | `300` | Seconds for the run; the tables left are not read |
| `LINKLENS_DUMP_MAX` | `20000` | Lines of one table |
| `LINKLENS_DUMP_OUT` | `linklens-walk.txt` | The file written |

```bash
LINKLENS_DUMP_SUBTREE_TIME=300 LINKLENS_DUMP_TIME=1800 sh linklens_snmpdump.sh -v2c -c public 192.0.2.10
```

Issues are public. To hide host names, IP addresses or MAC addresses, replace each value consistently, with the same
replacement in every file (do not change the OIDs, the types or the number of bytes in a `Hex-STRING:` value).
