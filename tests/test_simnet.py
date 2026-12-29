#!/usr/bin/env python3
"""The SNMP data of the simulated switches (tests/simnet.py generate(), used by the Docker demo and the test lab):
written for every device of the network of tests/mock_env.py, without Docker or Zabbix.

  python3 tests/test_simnet.py
"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'demo'))
import simnet  # noqa: E402
import demo  # noqa: E402

# what every device answers: its name (SNMPv2-MIB sysName), the names of its ports (IF-MIB ifName)
SYS_NAME, IF_NAME = '1.3.6.1.2.1.1.5.0|', '1.3.6.1.2.1.31.1.1.1.1.'


class Quiet:
    """The simulator and the API as far as unplug_faults() needs them."""
    def restart(self):
        pass


def check_demo_faults(data):
    """The demo unplugs its fault cables once: after "demo reset --all" a restart leaves them plugged in."""
    demo.DATA, demo.FAULTS_DONE = data, os.path.join(data, 'faults-done')
    simnet.check_now, simnet.collection_complete = lambda api: None, lambda rows: True
    demo.unplug_faults(None, Quiet(), [])
    assert simnet.has_faults(simnet.read_state())
    simnet.write_state([])  # demo reset --all
    demo.unplug_faults(None, Quiet(), [])
    assert simnet.read_state() == []
    demo.forget_faults()    # new hosts (a new Zabbix database): once more
    demo.unplug_faults(None, Quiet(), [])
    assert simnet.has_faults(simnet.read_state())


def main():
    with tempfile.TemporaryDirectory() as data:
        simnet.configure(data, 'http://127.0.0.1:9/')
        devs = simnet.generate()
        assert len(devs) >= 5, sorted(devs)
        for name, dev in devs.items():
            path = os.path.join(simnet.SNMPREC, name + '.snmprec')
            assert os.path.exists(path), 'no SNMP data of %s' % name
            with open(path, encoding='utf-8') as f:
                lines = f.read().splitlines()
            assert any(line.startswith(SYS_NAME) for line in lines), 'no sysName of %s' % name
            ports = sum(1 for line in lines if line.startswith(IF_NAME))
            assert ports >= len(dev.ports), '%s: %d of %d port names' % (name, ports, len(dev.ports))
        # a second run (the lab and the demo write the data again after a cable change) leaves the same files
        files = sorted(os.listdir(simnet.SNMPREC))
        assert sorted(simnet.generate()) == sorted(devs) and sorted(os.listdir(simnet.SNMPREC)) == files
        check_demo_faults(data)
    print('SIMNET TESTS PASSED (%d devices)' % len(devs))


if __name__ == '__main__':
    main()
