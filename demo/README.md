# Try it with Docker

**English** | [日本語](README.jp.md)

This demo starts Zabbix 7.0 and simulated switches in Docker, and automatically imports the template, enables the
module and registers the hosts.

Requirements: Docker Desktop (Windows / Mac), or Docker Engine with Compose v2 (Linux), and at least 2 GB of free memory.

## Start the demo

```bash
cd demo
docker compose up -d --wait     # takes a few minutes the first time
```

Open http://localhost:8080/ in your browser, log in as `Admin` with the password `zabbix` and open **Monitoring > Port map**.

`docker compose logs -f switches` shows the progress; the demo is ready when `Ready:` appears.

## What's in the demo

| Device | Ports | Description |
|---|---|---|
| core-sw01/02 | 24 x 1G + 4 x 10G | Core switches: 2 links between them, and links to rt01, ESXi x3 and access-sw01/02 |
| access-sw01 | 16 x 1G + 2 x 1G uplinks | 1st floor: AP, IP phones, PCs, printer |
| access-sw02 | 48 x 1G + 4 x 10G | 2nd floor: AP x2, IP phones x12, PCs x16, printers x2, camera, NAS |
| edge-sw01 | 8 x 1G | 2nd floor meeting room (connected to access-sw02) |

- **Problems**: after the first data collection, 6 cables are unplugged automatically (PCs, IP phones, the redundant uplink of access-sw02).
  The problems "Link down" and "LLDP neighbor changed" appear in **Monitoring > Problems**. Ports with high utilization (core-sw01 Te1/1/1 and
  others) raise the problem "High bandwidth usage" after 15 minutes.
- **Find**: on the "Find" tab, look up the port a device is connected to by MAC address (`00:aa:bb:00:02:03`, for example) or
  IP address. Enter `192.168.50.10` and `192.168.60.20` under "Path between two addresses" to see the path that follows the routing tables.
- access-sw02 answers like Cisco IOS (VLANs in the Cisco MIBs, the MAC address table per VLAN).
- Features marked "Pro" (Zabbix map generation, the CSV export of the port list, change history, unused ports, location history, ...) are part of **LinkLens Pro**.

## Change the cabling

Run these commands in the `demo` directory:

```bash
docker compose exec switches demo unplug core-sw01 Gi1/0/1              # unplug a cable (both ends go down)
docker compose exec switches demo move access-sw01 port1.0.1 port1.0.14 # move a cable to another port
docker compose exec switches demo status                                # polling status and the current cabling changes
docker compose exec switches demo undo                                  # undo the last change
docker compose exec switches demo reset --all                           # undo everything, including the cables unplugged at the start
```

Changes appear on the screens after about a minute.

## Try the CLI

```bash
docker compose exec -T switches demo cli find 00:aa:bb:00:02:03           # the port a device is connected to
docker compose exec -T switches demo cli path 192.168.50.10 192.168.60.20 # path between two addresses
docker compose exec -T switches demo cli discover > discovered.csv        # network devices not in Zabbix (LLDP / CDP)
```

## Stop and remove

```bash
docker compose stop        # stop (the data stays; docker compose up -d --wait starts it again)
docker compose down -v     # remove the containers and the data (Zabbix database, cabling changes, map layouts)
```

## Settings

| Environment variable | Default | Description |
|---|---|---|
| `LINKLENS_HTTP_PORT` | 8080 | Port to open in the browser (reachable only from this computer) |
| `ZBX_VERSION` | 7.0 | Zabbix version (e.g. `7.4`, `8.0`) |
| `LINKLENS_TZ` | Asia/Tokyo | Time zone shown in the UI |

Example: `LINKLENS_HTTP_PORT=8090 ZBX_VERSION=8.0 docker compose up -d --wait`

Changing the Zabbix version of an existing environment upgrades its database, and you cannot go back to the earlier
version. To try another version, remove the data first with `docker compose down -v`.

To install LinkLens on your own Zabbix, see "Installation" in the [README](../README.md).
