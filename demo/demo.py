#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""LinkLens demo: simulated switches and the setup of the demo Zabbix (runs in the "switches" container).

The network and the Zabbix setup are those of tests/simnet.py (the network of tests/mock_env.py): 5 switches
(core-sw01/02, access-sw01/02, edge-sw01) and the router rt01. snmpsim runs as a child process of this container,
so cable changes restart it directly (no Docker on the host side).

  demo run                     (container command) start snmpsim, configure Zabbix, unplug the fault cables,
                               keep serving the switches
  demo status                  data collection per host, cable changes
  demo unplug HOST PORT        unplug a cable, e.g. unplug core-sw01 Gi1/0/1
  demo move HOST FROM TO       move a cable to another port, e.g. move access-sw01 port1.0.1 port1.0.14
  demo undo | reset [--all]    undo the last change / undo all changes (--all: plug the fault cables back in too)
  demo cli ARGS...             cli/linklens_cli.py against the demo Zabbix, e.g. cli find 00:aa:bb:00:02:03

From the host: docker compose -f demo/docker-compose.yml exec switches demo status
"""
import argparse
import os
import signal
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tests'))
import simnet as net  # noqa: E402

DATA = os.environ.get('DEMO_DATA', '/data')
READY = os.path.join(DATA, 'ready')
PIDFILE = os.path.join(DATA, 'demo.pid')
FAULTS_DONE = os.path.join(DATA, 'faults-done')  # the fault cables were unplugged once: not again at a restart
HTTP_PORT = os.environ.get('LINKLENS_HTTP_PORT', '8080')

# the Zabbix of the demo and its data volume (the repository is mounted read-only)
net.configure(DATA, os.environ.get('ZABBIX_URL', 'http://zabbix-web:8080/'))


def edition():
    try:
        with open(os.path.join(ROOT, 'module', 'LinkLens', 'lib', 'Edition.php'), encoding='utf-8') as f:
            src = f.read()
    except OSError:
        return 'unknown'
    return 'free' if 'PRO = false' in src else 'pro' if 'PRO = true' in src else 'unknown'


# ============================================================================ simulator (container main process)
class Simulator:
    CMD = ['snmpsim-command-responder', '--data-dir=' + net.SNMPREC, '--cache-dir=/tmp/snmpsim',
           '--agent-udpv4-endpoint=0.0.0.0:1161', '--log-level=error',
           '--variation-modules-dir=/opt/snmpsim-variation']  # numeric only (demo/Dockerfile)

    def __init__(self):
        self.proc = None

    def start(self):
        self.proc = subprocess.Popen(self.CMD)

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()

    def restart(self):  # reloads the data files (snmpsim caches the counter settings per process)
        self.stop()
        self.start()


def mark_faults_done():
    open(FAULTS_DONE, 'w').close()


def forget_faults():
    if os.path.exists(FAULTS_DONE):
        os.remove(FAULTS_DONE)


def unplug_faults(api, sim, rows):
    """Unplugs the fault cables, once: after "reset --all" they stay plugged in when the container restarts."""
    ops = net.read_state()
    if net.has_faults(ops):
        mark_faults_done()
    if os.path.exists(FAULTS_DONE) or not net.collection_complete(rows):
        return
    # link down triggers fire on an up -> down change: unplug the cables only after the first values
    faults = net.mock_faults()
    net.write_state(faults + ops)
    net.generate()
    sim.restart()
    net.check_now(api)
    mark_faults_done()
    print('       cables unplugged: %s' % ', '.join('%s %s' % (o[1], o[2]) for o in faults))


def cmd_run(args):
    sim, reload = Simulator(), []
    for p in (READY, PIDFILE):
        if os.path.exists(p):
            os.remove(p)
    with open(PIDFILE, 'w') as f:
        f.write(str(os.getpid()))
    signal.signal(signal.SIGHUP, lambda *_: reload.append(1))  # sent by unplug / move / undo / reset

    def stop(*_):
        sim.stop()
        sys.exit(0)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    ed = edition()
    print('LinkLens demo (%s edition)' % ed)
    if ed == 'pro':
        print('  NOTE: this tree has the Pro module. For the free edition, run the demo of the free edition tree.')
    try:
        net.load_network()
    except SystemExit as e:  # cable changes of an older network definition
        print('the saved cable changes no longer match the network (%s): cleared' % e)
        net.write_state([])
        forget_faults()
    devs = net.generate()
    sim.start()
    print('[1/4] simulated switches: %s (+ router rt01)' % ', '.join(devs))
    print('[2/4] waiting for Zabbix (first start: creating the database, 1-2 min)')
    api = net.wait_for_zabbix(timeout=900)
    print('       Zabbix %s' % api.call('apiinfo.version'))
    print('[3/4] configuring Zabbix')
    templateid = net.import_template(api)
    print('       template "%s" imported' % net.TEMPLATE_NAME)
    print('       module LinkLens: %s' % net.enable_module(api))
    created, removed = net.ensure_hosts(api, devs, templateid)
    print('       hosts created: %s' % (', '.join(created) or 'none (all exist already)'))
    if disable_zabbix_server_host(api):
        print('       host "Zabbix server" disabled (the demo has no Zabbix agent, so its problem would only be noise)')
    if created:  # faults must start from ports Zabbix has seen up
        forget_faults()
        if net.read_state():
            net.write_state([])
            net.generate()
            sim.restart()
    net.ensure_token(api)
    print('[4/4] waiting for the first SNMP walks and port discovery (1-3 min)')
    rows = net.wait_collection(api, 900)
    net.print_state(rows)
    unplug_faults(api, sim, rows)
    open(READY, 'w').close()
    print('\nReady: http://localhost:%s/  (Admin / zabbix)  ->  Monitoring > Port map' % HTTP_PORT)

    while True:
        time.sleep(1)
        if reload:
            reload.clear()
            sim.restart()
        elif sim.proc.poll() is not None:
            print('snmpsim exited (%s): restarting' % sim.proc.returncode)
            sim.restart()


def disable_zabbix_server_host(api):
    """The host every new Zabbix DB has; its agent check (127.0.0.1) always fails in these containers."""
    hosts = api.call('host.get', {'output': ['hostid'], 'filter': {'host': 'Zabbix server', 'status': 0}})
    if hosts:
        api.call('host.update', [{'hostid': h['hostid'], 'status': 1} for h in hosts])
    return bool(hosts)


# ============================================================================ commands (docker compose exec)
def token_api():
    if not os.path.exists(READY):
        raise SystemExit('the demo is not ready yet (progress: docker compose -f demo/docker-compose.yml logs -f '
                         'switches)')
    with open(net.TOKEN_FILE) as f:
        return net.Api(f.read().strip())


def apply(ops, msg):
    api = token_api()
    net.write_state(ops)
    net.generate()
    with open(PIDFILE) as f:
        os.kill(int(f.read()), signal.SIGHUP)  # the main process restarts snmpsim with the new data
    time.sleep(3)
    net.check_now(api)
    print(msg)
    print('SNMP walk requested: the port map shows the change within about a minute.')


def cmd_status(args):
    api = token_api()
    net.print_state(net.collection_state(api))
    ops = net.read_state()
    print('cable changes: %s' % ('; '.join(' '.join(o) for o in ops) or 'none'))


def cmd_unplug(args):
    token_api()
    ops = net.read_state() + [['unplug', args.host, args.port]]
    net.load_network_check(ops)
    apply(ops, 'unplugged %s %s' % (args.host, args.port))


def cmd_move(args):
    token_api()
    ops = net.read_state() + [['move', args.host, args.src, args.dst]]
    net.load_network_check(ops)
    apply(ops, 'moved the cable on %s: %s -> %s' % (args.host, args.src, args.dst))


def cmd_undo(args):
    ops = net.read_state()
    if not ops or ops[-1][3:4] == ['fault']:
        raise SystemExit('no cable change to undo (to plug the fault cables back in: reset --all)')
    apply(ops[:-1], 'undone: %s' % ' '.join(ops[-1]))


def cmd_reset(args):
    if args.all:
        apply([], 'all cables plugged back in')
        mark_faults_done()
    else:
        apply([o for o in net.read_state() if o[3:4] == ['fault']],
              'cable changes undone (the fault cables stay unplugged)')


def cmd_cli(args):
    token_api()
    return net.run_cli(args.args)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('run', help='the container command (starts the demo)').set_defaults(fn=cmd_run)
    sub.add_parser('status', help='data collection and cable changes').set_defaults(fn=cmd_status)
    p = sub.add_parser('unplug', help='unplug the cable of HOST PORT (e.g. core-sw01 Gi1/0/1)')
    p.add_argument('host')
    p.add_argument('port')
    p.set_defaults(fn=cmd_unplug)
    p = sub.add_parser('move', help='move a cable of HOST from port FROM to TO (e.g. access-sw01 port1.0.1 port1.0.14)')
    p.add_argument('host')
    p.add_argument('src')
    p.add_argument('dst')
    p.set_defaults(fn=cmd_move)
    sub.add_parser('undo', help='undo the last cable change').set_defaults(fn=cmd_undo)
    p = sub.add_parser('reset', help='undo the cable changes (the fault cables stay unplugged)')
    p.add_argument('--all', action='store_true', help='also plug the fault cables back in')
    p.set_defaults(fn=cmd_reset)
    sub.add_parser('cli', help='run cli/linklens_cli.py against the demo Zabbix')
    if sys.argv[1:2] == ['cli']:  # everything after "cli" goes to the CLI unchanged
        args = argparse.Namespace(fn=cmd_cli, args=sys.argv[2:])
    else:
        args = ap.parse_args()
    sys.exit(args.fn(args) or 0)


if __name__ == '__main__':
    main()
