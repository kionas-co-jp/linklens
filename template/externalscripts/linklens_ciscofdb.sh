#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Kionas Inc.
# LinkLens for Zabbix - MAC address table of Cisco IOS / IOS XE, read VLAN by VLAN
#
# Zabbix external check of the template "LinkLens LLDP by SNMP" (item prototype of the discovery rule "LinkLens: Cisco
# MAC address table (per VLAN)", created when {$LINKLENS.CISCO.FDB} is 1):
#   linklens_ciscofdb.sh["{HOST.CONN}","{$SNMP_COMMUNITY}","{$LINKLENS.CISCO.FDB.OPTIONS}","{#FDBMODE}"]
#
# Cisco IOS answers BRIDGE-MIB for one VLAN at a time: with SNMPv2c under the community "<community>@<VLAN>", with
# SNMPv3 under the context "vlan-<VLAN>". A Zabbix SNMP item cannot change the community or the context per request,
# so this script walks the VLANs (CISCO-VTP-MIB vtpVlanState) one after the other with snmpbulkwalk and prints the
# rows as one walk, the MAC addresses in the form of Q-BRIDGE-MIB (dot1qTpFdbPort.<VLAN>.<MAC>). The preprocessing of
# the item (the script of linklens.fdb) makes the JSON of it.
#
# Install: copy to the ExternalScripts directory of the Zabbix server (and of each proxy that monitors Cisco
# devices; default /usr/lib/zabbix/externalscripts), chmod 755; the Net-SNMP tools (snmpbulkwalk) must be there.
#
# Arguments:
#   1  address of the device
#   2  SNMPv2c community (not used with SNMPv3 options)
#   3  optional: Net-SNMP options used instead of "-v2c -c <community>", e.g.
#      "-v3 -l authPriv -u user -a SHA -A authpass -x AES -X privpass" (values without spaces), or
#      "profile=<name>": SNMPv3 with the settings of the file /etc/zabbix/linklens/snmp/<name>/snmp.conf
#      (Net-SNMP snmp.conf: defSecurityName, defSecurityLevel, defAuthType, defAuthPassphrase, defPrivType,
#      defPrivPassphrase), so that the pass phrases are on no command line (ps, /proc, the debug log of Zabbix);
#      the word "port=<number>" for a port other than 161, with either. SNMPv3 on the device: the group needs access
#      to the contexts, e.g. "snmp-server group <group> v3 priv context vlan- match prefix".
#      Only the options of the SNMP version and the SNMPv3 security are accepted (-v -l -u -a -A -x -X -e -E; those
#      of the security only after -v3 or -v 3: without it they are refused):
#      the macro is set by users who may edit hosts, and other options of Net-SNMP write files (-L) or load
#      configuration and MIB files. A profile is not combined with them.
#   4  ignored (the discovery macro of the item)
# Exit status 1 with a message on stderr (the item becomes unsupported) when nothing can be read.
set -f
host=$1
community=$2
options=$3
# the directory of the profiles (another one only for tests)
profiles=${LINKLENS_SNMP_PROFILES:-/etc/zabbix/linklens/snmp}

fail() { echo "linklens_ciscofdb.sh: $1" >&2; exit 1; }
[ -n "$host" ] || fail "usage: linklens_ciscofdb.sh <host> <community> [<Net-SNMP options>]"
# an address or a DNS name: never something snmpbulkwalk would take for an option
case $host in
    -* | *[!0-9A-Za-z.:_-]*) fail "not an address or a DNS name: $host" ;;
esac
command -v snmpbulkwalk >/dev/null 2>&1 || fail "snmpbulkwalk not found (install the Net-SNMP tools)"

port=161
args=""
profile=""
expect=""  # the option whose value comes next
secure=""  # 1 with an option of the SNMPv3 security
for word in $options; do
    if [ -n "$expect" ]; then
        if [ "$expect" = -v ]; then  # (SNMPv1 has no GETBULK: snmpbulkwalk cannot use it)
            case $word in 2c | 3) ;; *) fail "-v: 2c or 3" ;; esac
        fi
        args="$args $word"
        expect=""
        continue
    fi
    case $word in
        port=*)
            port=${word#port=}
            case $port in '' | *[!0-9]*) fail "port=: a port number" ;; esac
            [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || fail "port=: a port number" ;;
        profile=*)
            [ -z "$profile" ] || fail "{\$LINKLENS.CISCO.FDB.OPTIONS}: one profile="
            profile=${word#profile=}
            # a name, never a path
            case $profile in
                '' | [!0-9A-Za-z]* | *[!0-9A-Za-z_.-]*) fail "profile=: a name of letters, digits and _ . -" ;;
            esac ;;
        -v) args="$args $word" expect=$word ;;
        -l | -u | -a | -A | -x | -X | -e | -E) args="$args $word" expect=$word secure=1 ;;
        -v2c | -v3) args="$args $word" ;;
        -v?*) fail "-v: 2c or 3" ;;
        -l?* | -u?* | -a?* | -A?* | -x?* | -X?* | -e?* | -E?*) args="$args $word" secure=1 ;;  # the value attached
        # (the word itself is not shown: it may be a passphrase put in the wrong place)
        *) fail "{\$LINKLENS.CISCO.FDB.OPTIONS}: only -v -l -u -a -A -x -X -e -E, profile=<name> and port=<number> are accepted" ;;
    esac
done
[ -z "$expect" ] || fail "{\$LINKLENS.CISCO.FDB.OPTIONS}: no value after $expect"
v3=0
if [ -n "$profile" ]; then
    [ -z "$args" ] || fail "{\$LINKLENS.CISCO.FDB.OPTIONS}: profile= with other options: the SNMPv3 settings go in the profile"
    conf="$profiles/$profile/snmp.conf"
    [ -r "$conf" ] || fail "profile $profile: $conf not found or not readable by $(id -un)"
    grep -qi '^[[:space:]]*defSecurityName[[:space:]]' "$conf" || fail "profile $profile: no defSecurityName in $conf"
    # Net-SNMP reads its configuration from this directory only (not /etc/snmp, ~/.snmp)
    SNMPCONFPATH="$profiles/$profile"
    export SNMPCONFPATH
    args="-v3"
fi
case " $args " in
    *" -v3 "* | *" -v 3 "*) v3=1 ;;
esac
# The SNMPv3 options without the version: the walks would get the community and no context, and Net-SNMP, which
# takes SNMPv3 by default, would read the same table (that of no context) for every VLAN.
[ "$v3" = 1 ] || [ -z "$secure" ] || fail "{\$LINKLENS.CISCO.FDB.OPTIONS}: -v3 is needed with the SNMPv3 options (-l -u -a -A -x -X -e -E)"
[ "$v3" = 1 ] || [ -n "$community" ] || fail "no community"
case $host in
    *:*) target="udp6:[$host]:$port" ;;
    *) target="$host:$port" ;;
esac

# walk <VLAN or ""> <OID>: numeric OIDs and values, 3 s timeout, 1 retry
walk() {
    if [ "$v3" = 1 ]; then
        if [ -n "$1" ]; then
            snmpbulkwalk -On -Oe -t 3 -r 1 -Cr50 $args -n "vlan-$1" "$target" "$2" 2>/dev/null
        else
            snmpbulkwalk -On -Oe -t 3 -r 1 -Cr50 $args "$target" "$2" 2>/dev/null
        fi
    elif [ -n "$args" ]; then
        snmpbulkwalk -On -Oe -t 3 -r 1 -Cr50 $args -c "$community${1:+@$1}" "$target" "$2" 2>/dev/null
    else
        snmpbulkwalk -On -Oe -t 3 -r 1 -Cr50 -v2c -c "$community${1:+@$1}" "$target" "$2" 2>/dev/null
    fi
}

# the VLANs of the device: vtpVlanState.<domain>.<VLAN> = operational(1); not the FDDI / Token Ring defaults
vlans=$(walk "" 1.3.6.1.4.1.9.9.46.1.3.1.1.2 | awk '
    /^\.1\.3\.6\.1\.4\.1\.9\.9\.46\.1\.3\.1\.1\.2\./ {
        n = split($1, oid, ".")
        vlan = oid[n] + 0
        if ($NF == 1 && vlan >= 1 && vlan <= 4094 && (vlan < 1002 || vlan > 1005) && !seen[vlan]++) print vlan
    }' | sort -n)
[ -n "$vlans" ] || fail "no VLANs in CISCO-VTP-MIB of $host (address, community / SNMPv3 options${profile:+ of profile $profile}, or not a Cisco IOS device)"

# the rows of one VLAN
vlan_rows() {
    # bridge port -> ifIndex of the ports in this VLAN
    walk "$1" 1.3.6.1.2.1.17.1.4.1.2 | grep '^\.1\.3\.6\.1\.2\.1\.17\.1\.4\.1\.2\.'
    # dot1dTpFdbPort / Status .<MAC> -> dot1qTpFdbPort / Status .<VLAN>.<MAC>
    walk "$1" 1.3.6.1.2.1.17.4.3.1 | sed -n \
        -e "s/^\.1\.3\.6\.1\.2\.1\.17\.4\.3\.1\.2\./.1.3.6.1.2.1.17.7.1.2.2.1.2.$1./p" \
        -e "s/^\.1\.3\.6\.1\.2\.1\.17\.4\.3\.1\.3\./.1.3.6.1.2.1.17.7.1.2.2.1.3.$1./p"
}

# A device that refuses the VLANs (the community <community>@<VLAN>, the contexts vlan-<VLAN>) does not answer: each
# VLAN waits for the timeouts. When the first two VLANs end so (nothing after 3 s or more) and nothing was read yet,
# the others are not tried: the item fails with the message below before the timeout of the item.
rows=''
silent=0
for vlan in $vlans; do
    start=$(date +%s)
    part=$(vlan_rows "$vlan")
    if [ -n "$part" ]; then
        rows="$rows$part
"
    elif [ $(($(date +%s) - start)) -ge 3 ]; then
        silent=$((silent + 1))
        [ -n "$rows" ] || [ "$silent" -lt 2 ] || break
    fi
done
rows=$(printf '%s' "$rows" | awk '!seen[$0]++')
# nothing from any VLAN: no access to them (the module would otherwise take the empty table for the device's own and
# no longer show the addresses of linklens.fdb)
[ -n "$rows" ] || fail "nothing read from the VLANs of $host: SNMPv2c needs the community <community>@<VLAN>, SNMPv3 access to the contexts vlan-<VLAN>"
printf '%s\n' "$rows"
echo "# linklens_ciscofdb.sh: VLANs of $host read: $(echo $vlans | wc -w | tr -d ' ')"
