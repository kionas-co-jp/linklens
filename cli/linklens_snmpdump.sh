#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
#
# LinkLens for Zabbix - the SNMP values of a device, for a problem report.
#
# Reads, in one run, every SNMP value LinkLens reads from the device and the private MIB of its maker, and writes them
# to linklens-walk.txt: attach that file to the report. Run it where Zabbix monitors the device from (the Zabbix
# server, or the proxy). Needs snmpbulkwalk (Net-SNMP: net-snmp-utils on RHEL, snmp on Debian / Ubuntu).
#
#   sh linklens_snmpdump.sh -v2c -c public 192.0.2.10
#   sh linklens_snmpdump.sh -v3 -l authPriv -u zabbix -a SHA -A <auth> -x AES -X <priv> 192.0.2.10
#
# The progress is shown while it runs. A table is stopped after 60 seconds or 20000 lines and the run after 5 minutes;
# the file says which tables were stopped. The limits and the file name, in environment variables:
#   LINKLENS_DUMP_SUBTREE_TIME  seconds to read one table (60)
#   LINKLENS_DUMP_TIME          seconds for the run; the tables left are not read (300)
#   LINKLENS_DUMP_MAX           lines of one table (20000)
#   LINKLENS_DUMP_OUT           the file written (linklens-walk.txt)

set -u

if [ $# -lt 2 ]; then
    echo "使い方: sh $0 <snmpwalk のオプション> <機器のアドレス>    例: sh $0 -v2c -c public 192.0.2.10" >&2
    echo "usage:  sh $0 <snmpwalk options> <device address>         e.g. sh $0 -v2c -c public 192.0.2.10" >&2
    exit 2
fi
command -v snmpbulkwalk >/dev/null 2>&1 || {
    echo "snmpbulkwalk がありません(net-snmp-utils / snmp のパッケージ) / snmpbulkwalk not found (package net-snmp-utils / snmp)" >&2
    exit 2
}

OUT=${LINKLENS_DUMP_OUT:-linklens-walk.txt}
MAX=${LINKLENS_DUMP_MAX:-20000}
PER=${LINKLENS_DUMP_SUBTREE_TIME:-60}
TOTAL=${LINKLENS_DUMP_TIME:-300}
for v in "LINKLENS_DUMP_MAX=$MAX" "LINKLENS_DUMP_SUBTREE_TIME=$PER" "LINKLENS_DUMP_TIME=$TOTAL"; do
    case ${v#*=} in
        '' | *[!0-9]*) echo "${v%%=*}: 数を指定してください / a number: ${v#*=}" >&2; exit 2 ;;
    esac
done
START=$(date +%s)
# the end of a walk and its exit status, in the output read by awk: with numbers of this run, so that no text of the
# device (a description of several lines) is taken for it
MARK="#rc-$$-$START="

# The file is for its owner only (the private MIB of a maker can hold passwords, SNMP communities and keys). It is
# written under another name in the same directory and renamed at the end: a file or a symbolic link that is already
# there is replaced, not written through.
umask 077
TMP=$(mktemp "$OUT.XXXXXX") || exit 1
trap 'rm -f "$TMP"' EXIT
trap 'exit 1' INT TERM

# timeout(1) of coreutils, or of BusyBox (older ones: timeout -t SECONDS); without it, the line limit only
if timeout 1 true 2>/dev/null; then LIMIT="timeout $PER"
elif timeout -t 1 true 2>/dev/null; then LIMIT="timeout -t $PER"
else LIMIT=""
fi

# BEGIN OIDS (the OIDs the template reads)
OIDS="
1.0.8802.1.1.2.1.3
1.0.8802.1.1.2.1.4
1.2.840.10006.300.43.1.2.1.1.12
1.2.840.10006.300.43.1.2.1.1.13
1.3.6.1.2.1.1
1.3.6.1.2.1.2.2.1
1.3.6.1.2.1.4.20.1.2
1.3.6.1.2.1.4.20.1.3
1.3.6.1.2.1.4.22.1.2
1.3.6.1.2.1.4.22.1.4
1.3.6.1.2.1.4.35.1.4
1.3.6.1.2.1.10.7.2.1.19
1.3.6.1.2.1.14.1.1
1.3.6.1.2.1.14.10.1.3
1.3.6.1.2.1.14.10.1.6
1.3.6.1.2.1.15.2
1.3.6.1.2.1.15.3.1.1
1.3.6.1.2.1.15.3.1.2
1.3.6.1.2.1.15.3.1.9
1.3.6.1.2.1.16.19.2
1.3.6.1.2.1.17.1.4.1.2
1.3.6.1.2.1.17.2.15.1.3
1.3.6.1.2.1.17.4.3.1
1.3.6.1.2.1.17.7.1.2.2.1.2
1.3.6.1.2.1.17.7.1.2.2.1.3
1.3.6.1.2.1.17.7.1.4.3.1
1.3.6.1.2.1.17.7.1.4.5.1.1
1.3.6.1.2.1.26.2.2.1.2
1.3.6.1.2.1.31.1.1.1
1.3.6.1.2.1.31.1.2.1.3
1.3.6.1.2.1.47.1.1.1.1
1.3.6.1.2.1.47.1.3.2.1.2
1.3.6.1.2.1.99.1.1.1
1.3.6.1.2.1.105.1
1.3.6.1.4.1.9.9.23.1.2.1.1
1.3.6.1.4.1.9.9.46.1.3.1.1.2
1.3.6.1.4.1.9.9.46.1.3.1.1.4
1.3.6.1.4.1.9.9.46.1.6.1.1.4
1.3.6.1.4.1.9.9.46.1.6.1.1.5
1.3.6.1.4.1.9.9.46.1.6.1.1.14
1.3.6.1.4.1.9.9.46.1.6.1.1.17
1.3.6.1.4.1.9.9.46.1.6.1.1.18
1.3.6.1.4.1.9.9.46.1.6.1.1.19
1.3.6.1.4.1.9.9.68.1.2.2.1.2
1.3.6.1.4.1.9.9.68.1.5.1.1.1
1.3.6.1.4.1.9.9.91.1.1.1.1
1.3.6.1.4.1.9.9.98.1.1.1.1.8
1.3.6.1.4.1.9.9.402.1.2.1.9
1.3.6.1.4.1.9.9.402.1.2.1.11
1.3.6.1.4.1.11.2.14.11.5.1.82.1.1.1.1.14
1.3.6.1.4.1.11.2.14.11.5.1.82.1.1.1.1.15
1.3.6.1.4.1.11.2.36.1.1.2.9
1.3.6.1.4.1.171.12.1.1.12
1.3.6.1.4.1.171.12.11.1.9.4.1.17
1.3.6.1.4.1.890.1.15.3.1.6
1.3.6.1.4.1.890.1.15.3.1.11
1.3.6.1.4.1.890.1.15.3.1.12
1.3.6.1.4.1.1182.2.3.13.1.4
1.3.6.1.4.1.1182.2.3.13.1.5
1.3.6.1.4.1.1182.2.3.13.1.7
1.3.6.1.4.1.1991.1.1.1.1.2
1.3.6.1.4.1.2011.5.25.42.2.1.3.1.4
1.3.6.1.4.1.2272.1.4.2
1.3.6.1.4.1.2636.3.1.2
1.3.6.1.4.1.2636.3.1.3
1.3.6.1.4.1.2636.3.60.1.1.1.1.5
1.3.6.1.4.1.2636.3.60.1.1.1.1.7
1.3.6.1.4.1.2636.3.60.1.2.1.1.6
1.3.6.1.4.1.2636.3.60.1.2.1.1.8
1.3.6.1.4.1.4526.10.1.1.1.4
1.3.6.1.4.1.6027.3.10.1.2.2.1.12
1.3.6.1.4.1.8691.602.1.1.2.2.1
1.3.6.1.4.1.8691.602.1.1.2.2.3
1.3.6.1.4.1.11863.6.1.1.5
1.3.6.1.4.1.11863.6.1.1.6
1.3.6.1.4.1.11863.6.1.1.8
1.3.6.1.4.1.14988.1.1.4.4
1.3.6.1.4.1.14988.1.1.7.3
1.3.6.1.4.1.25506.2.70.1.1.1.2
1.3.6.1.4.1.36673.100.1.2.1.1.3
1.3.111.2.802.1.1.13.1
"
# END OIDS

# the address: the last argument; the options of Net-SNMP: the others, left in "$@"
TARGET=
for a in "$@"; do TARGET=$a; done
n=$# i=0
for a in "$@"; do
    i=$((i + 1))
    [ "$i" -eq 1 ] && set --
    [ "$i" -lt "$n" ] && set -- "$@" "$a"
done

# Progress on stderr: on a terminal one line, rewritten (with the lines read so far of a long walk); otherwise a
# line a subtree.
if [ -t 2 ]; then TTY=1; else TTY=0; fi
STEPS=1
for oid in $OIDS; do STEPS=$((STEPS + 1)); done
STEP=0
progress() {  # progress <text>
    if [ "$TTY" = 1 ]; then printf '\r\033[K%s' "$1" >&2; else printf '%s\n' "$1" >&2; fi
}
endline() {  # the progress line cleared, for what comes after it
    if [ "$TTY" = 1 ]; then printf '\r\033[K' >&2; fi
}

walk() {  # walk <oid> <options...>: the subtree with numeric OIDs, at most MAX lines and PER seconds
    oid=$1
    shift
    STEP=$((STEP + 1))
    at="[$STEP/$STEPS] $oid  ($(($(date +%s) - START)) s)"
    progress "$at"
    echo "# $oid"
    if [ $(($(date +%s) - START)) -ge "$TOTAL" ]; then
        echo "# skipped: the run took $TOTAL s (LINKLENS_DUMP_TIME)"
        return
    fi
    # The exit status of the walk comes last (MARK, 124 / 143: stopped by timeout). A line is printed once the next
    # one has come: the last one of a walk stopped can be cut (stdout of the walk is written in blocks) and followed
    # by "Terminated" of the shell, so it is left out.
    { $LIMIT snmpbulkwalk "$@" -m '' -On -Oe "$TARGET" "$oid" 2>&1; echo "$MARK$?"; } 2>&1 | awk -v max="$MAX" -v per="$PER" -v tty="$TTY" -v at="$at" -v mark="$MARK" '
        function out(l) {
            if (++n > max) { print "# cut after " max " lines (LINKLENS_DUMP_MAX)"; exit }
            print l
            if (tty && n % 500 == 0) { printf "\r\033[K%s  %d lines", at, n > "/dev/stderr"; fflush("/dev/stderr") }
        }
        {
            line = $0; rc = ""
            i = index(line, mark)
            if (i && substr(line, i + length(mark)) ~ /^[0-9]+$/) { rc = substr(line, i + length(mark)); line = substr(line, 1, i - 1) }
            if (rc == "124" || rc == "143") { print "# stopped after " per " s (LINKLENS_DUMP_SUBTREE_TIME)"; exit }
            if (held) out(last)
            if (rc != "") { if (line != "") out(line); exit }
            last = line; held = 1
        }'
}

# the large tables, walked last: MAC address table, ARP / IP-MIB neighbors
large() {
    case "$1" in
        1.3.6.1.2.1.17.4.3*|1.3.6.1.2.1.17.7.1.2.2*|1.3.6.1.2.1.4.22*|1.3.6.1.2.1.4.35*) return 0 ;;
    esac
    return 1
}

# sysObjectID: the maker of the device (1.3.6.1.4.1.<maker>...); no answer: nothing more to ask
progress "$TARGET: sysObjectID"
# ("Created directory: ...": what Net-SNMP writes at its first run by a user)
OBJ=$(snmpbulkwalk "$@" -m '' -On -Ov "$TARGET" 1.3.6.1.2.1.1.2 2>&1 |
    grep -v '^Created directory' | head -n 1)
case "$OBJ" in
    *OID:*) ;;
    *)
        endline
        echo "$TARGET: $OBJ" >&2
        echo "機器が応答しません。アドレスとSNMPの設定を確認してください / no answer: check the address and the SNMP settings" >&2
        exit 1 ;;
esac

{
    echo "# This file can hold passwords, SNMP communities and keys (the private MIB of the maker is in it): read it before you pass it on."
    echo "# LinkLens SNMP dump of $TARGET, $(date '+%Y-%m-%d %H:%M:%S %z'), $(snmpbulkwalk -V 2>&1 | head -n 1)"
    echo "# sysObjectID: $OBJ"
    for oid in $OIDS; do
        large "$oid" || walk "$oid" "$@"
    done
    MAKER=$(printf '%s\n' "$OBJ" | sed -n 's/.*\.1\.3\.6\.1\.4\.1\.\([0-9][0-9]*\).*/\1/p')
    if [ -n "$MAKER" ]; then
        walk "1.3.6.1.4.1.$MAKER" "$@"
    else
        echo "# no private MIB: sysObjectID not under 1.3.6.1.4.1"
    fi
    for oid in $OIDS; do
        if large "$oid"; then walk "$oid" "$@"; fi
    done
    echo "# done in $(($(date +%s) - START)) s"
} > "$TMP"
mv -f "$TMP" "$OUT" || exit 1

endline
# subtrees not read whole: "2 stopped, 1 cut" (the lines "# stopped / cut / skipped ..." in the file)
NOTE=$(grep -E '^# (stopped|cut|skipped)' "$OUT" | awk '{ c[$2]++ } END { for (k in c) printf ", %d %s", c[k], k }')
echo "$OUT ($(wc -l < "$OUT" | tr -d ' ') lines, $(($(date +%s) - START)) s$NOTE)"
