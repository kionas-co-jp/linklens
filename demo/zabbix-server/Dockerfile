# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
# Zabbix server of the demo: the official image with the Net-SNMP tools (snmpbulkwalk), which the external check of
# the template needs (template/externalscripts/linklens_ciscofdb.sh: the MAC address table of Cisco IOS, read VLAN by
# VLAN). The script itself is mounted into /usr/lib/zabbix/externalscripts (docker-compose.yml).
ARG ZBX_VERSION=7.0
FROM zabbix/zabbix-server-pgsql:alpine-${ZBX_VERSION}-latest
USER root
RUN apk add --no-cache net-snmp-tools
USER 1997
