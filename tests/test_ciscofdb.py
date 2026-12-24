#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""The external check template/externalscripts/linklens_ciscofdb.sh (the MAC address table of Cisco IOS, VLAN by
VLAN) with a fake snmpbulkwalk that records its command line and SNMPCONFPATH: the options of
{$LINKLENS.CISCO.FDB.OPTIONS} (SNMPv2c, SNMPv3 written in the macro, SNMPv3 from a profile file, port=), what is
refused, and that the pass phrases of a profile are on no command line.

  python3 tests/test_ciscofdb.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, '..', 'template', 'externalscripts', 'linklens_ciscofdb.sh')

# the fake snmpbulkwalk: one JSON line per call (arguments, SNMPCONFPATH) in $FAKE_LOG; the VLANs 10 and 20 in
# CISCO-VTP-MIB, one MAC address in each VLAN
FAKE = r'''#!/bin/sh
python3 -c 'import json, os, sys; print(json.dumps({"args": sys.argv[1:], "conf": os.environ.get("SNMPCONFPATH")}))' \
    "$@" >> "$FAKE_LOG"
for last; do :; done
vlan=""
prev=""
for a; do
    [ "$prev" = -n ] && vlan=${a#vlan-}
    [ "$prev" = -c ] && case $a in *@*) vlan=${a#*@} ;; esac
    prev=$a
done
case $last in
    1.3.6.1.4.1.9.9.46.1.3.1.1.2)
        [ -z "$vlan" ] || exit 0
        echo ".1.3.6.1.4.1.9.9.46.1.3.1.1.2.1.10 = INTEGER: 1"
        echo ".1.3.6.1.4.1.9.9.46.1.3.1.1.2.1.20 = INTEGER: 1" ;;
    1.3.6.1.2.1.17.1.4.1.2)
        [ -n "$vlan" ] && echo ".1.3.6.1.2.1.17.1.4.1.2.$vlan = INTEGER: 1$vlan" ;;
    1.3.6.1.2.1.17.4.3.1)
        [ -n "$vlan" ] && echo ".1.3.6.1.2.1.17.4.3.1.2.0.17.34.51.68.$vlan = INTEGER: $vlan" ;;
esac
exit 0
'''

PASS_AUTH = 'Auth-s3cret'
PASS_PRIV = 'Priv-s3cret'


class Env:
    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix='linklens-ciscofdb-')
        self.bin = os.path.join(self.dir, 'bin')
        self.profiles = os.path.join(self.dir, 'profiles')
        self.log = os.path.join(self.dir, 'calls.log')
        os.makedirs(self.bin)
        os.makedirs(self.profiles)
        fake = os.path.join(self.bin, 'snmpbulkwalk')
        with open(fake, 'w') as f:
            f.write(FAKE)
        os.chmod(fake, 0o755)

    def profile(self, name, text):
        os.makedirs(os.path.join(self.profiles, name), exist_ok=True)
        path = os.path.join(self.profiles, name, 'snmp.conf')
        with open(path, 'w') as f:
            f.write(text)
        return path

    def run(self, options, community='public', host='192.0.2.1'):
        """(exit code, stdout, stderr, calls of snmpbulkwalk)"""
        if os.path.exists(self.log):
            os.remove(self.log)
        env = dict(os.environ, PATH=self.bin + os.pathsep + os.environ['PATH'], FAKE_LOG=self.log,
                   LINKLENS_SNMP_PROFILES=self.profiles)
        env.pop('SNMPCONFPATH', None)
        p = subprocess.run(['sh', SCRIPT, host, community, options, 'vlan'], env=env,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        calls = []
        if os.path.exists(self.log):
            with open(self.log) as f:
                calls = [json.loads(ln) for ln in f if ln.strip()]
        return p.returncode, p.stdout, p.stderr, calls


FAILED = []


def check(ok, what):
    print(('OK   ' if ok else 'NG   ') + what)
    if not ok:
        FAILED.append(what)


def rows_ok(out):
    return ('.1.3.6.1.2.1.17.7.1.2.2.1.2.10.0.17.34.51.68.10 = INTEGER: 10' in out
            and '.1.3.6.1.2.1.17.7.1.2.2.1.2.20.0.17.34.51.68.20 = INTEGER: 20' in out
            and '.1.3.6.1.2.1.17.1.4.1.2.20 = INTEGER: 120' in out)


def main():
    e = Env()
    try:
        # SNMPv2c: the community, <community>@<VLAN> for the VLANs; Net-SNMP's own configuration untouched
        code, out, err, calls = e.run('')
        check(code == 0 and rows_ok(out), 'SNMPv2c: the MAC addresses of both VLANs')
        check([c['args'][c['args'].index('-c') + 1] for c in calls] == ['public'] + ['public@10'] * 2
              + ['public@20'] * 2, 'SNMPv2c: community, then community@VLAN')
        check(calls and all(c['conf'] is None for c in calls), 'SNMPv2c: SNMPCONFPATH not set')

        code, out, err, calls = e.run('port=1161')
        check(code == 0 and all(c['args'][-2] == '192.0.2.1:1161' for c in calls), 'port=1161')

        # SNMPv3 in the macro (as before)
        inline = '-v3 -l authPriv -u zbx -a SHA -A %s -x AES -X %s' % (PASS_AUTH, PASS_PRIV)
        code, out, err, calls = e.run(inline, community='')
        check(code == 0 and rows_ok(out), 'SNMPv3 in the macro: the MAC addresses of both VLANs')
        check(all(PASS_AUTH in c['args'] and '-c' not in c['args'] for c in calls),
              'SNMPv3 in the macro: the options on the command line, no community')
        check([c['args'][c['args'].index('-n') + 1] for c in calls if '-n' in c['args']] == ['vlan-10'] * 2
              + ['vlan-20'] * 2, 'SNMPv3 in the macro: the contexts vlan-<VLAN>')

        # SNMPv3 from a profile: no pass phrase on any command line, Net-SNMP reads the profile's directory only
        e.profile('core', 'defSecurityName zbx\ndefSecurityLevel authPriv\ndefAuthType SHA\n'
                  'defAuthPassphrase %s\ndefPrivType AES\ndefPrivPassphrase %s\n' % (PASS_AUTH, PASS_PRIV))
        code, out, err, calls = e.run('profile=core', community='')
        check(code == 0 and rows_ok(out), 'profile: the MAC addresses of both VLANs')
        check(len(calls) == 5 and all(PASS_AUTH not in ' '.join(c['args']) and PASS_PRIV not in ' '.join(c['args'])
                                      for c in calls), 'profile: no pass phrase on the command line')
        check(calls and all(c['conf'] == os.path.join(e.profiles, 'core') for c in calls),
              'profile: SNMPCONFPATH is the directory of the profile')
        check(calls and all('-v3' in c['args'] and '-c' not in c['args'] for c in calls),
              'profile: SNMPv3, no community')
        check([c['args'][c['args'].index('-n') + 1] for c in calls if '-n' in c['args']] == ['vlan-10'] * 2
              + ['vlan-20'] * 2, 'profile: the contexts vlan-<VLAN>')
        code, out, err, calls = e.run('profile=core port=1161', community='public')
        check(code == 0 and all(c['args'][-2] == '192.0.2.1:1161' and '-c' not in c['args'] for c in calls),
              'profile with port=1161 (the community is not used)')
        e.profile('Edge_2.a-b', 'defsecurityname zbx\n')
        code, out, err, calls = e.run('profile=Edge_2.a-b')
        check(code == 0, 'profile: name of letters, digits and _ . -; tokens in any case')

        # refused: nothing is run, the message names no pass phrase
        for options, message in [
                ('profile=core -A %s' % PASS_AUTH, 'profile= with other options'),
                ('-v3 -u zbx profile=core', 'profile= with other options'),
                ('profile=core profile=core', 'one profile='),
                ('profile=', 'profile=: a name'),
                ('profile=../etc', 'profile=: a name'),
                ('profile=a/b', 'profile=: a name'),
                ('profile=.hidden', 'profile=: a name'),
                ('profile=-x', 'profile=: a name'),
                ('profile=none', 'not found or not readable'),
                ('-L %s' % PASS_AUTH, 'only -v -l -u -a -A -x -X -e -E, profile=<name> and port=<number>'),
                # SNMPv3 options without the version: they would be sent with the community, without the contexts
                ('-l authPriv -u zbx -a SHA -A %s' % PASS_AUTH, '-v3 is needed'),
                ('-v 2c -uzbx', '-v3 is needed'),
                ('-v1', '-v: 2c or 3')]:
            code, out, err, calls = e.run(options)
            check(code == 1 and message in err and not calls and PASS_AUTH not in err,
                  'refused: %r (%s)' % (options, err.strip()))
        e.profile('nouser', 'defSecurityLevel noAuthNoPriv\n# defSecurityName zbx\n')
        code, out, err, calls = e.run('profile=nouser')
        check(code == 1 and 'no defSecurityName' in err and not calls, 'refused: a profile without defSecurityName')
        if os.geteuid() != 0:   # (root reads any file)
            path = e.profile('locked', 'defSecurityName zbx\n')
            os.chmod(path, 0)
            code, out, err, calls = e.run('profile=locked')
            check(code == 1 and 'not found or not readable' in err and not calls, 'refused: a profile not readable')
    finally:
        shutil.rmtree(e.dir, ignore_errors=True)
    if FAILED:
        print('%d NG' % len(FAILED))
        sys.exit(1)
    print('ALL OK')


if __name__ == '__main__':
    main()
