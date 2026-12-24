# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""Front panel definitions (how the ports of a model or a host are arranged on the front panel:
module/LinkLens/assets/js/linklens_panel.js) in the page and the PHP module.

  plans, grids  the chassis and groups of the ports, and the cells of a group, as the page makes them
                (linklens_panel.js, run with node): what tests/panel_cases.json expects
  clean, read   what the module keeps of a definition: of one a browser sends (PanelDefinition::fromJson()) and of
                one a file holds (PanelDefinition::clean())
  store         a definition the module saves (PanelStore::save()) is the one it reads again (panelOf()), and its file
                has no text that could form a PHP tag

The PHP module runs with the command "php", or the one in LINKLENS_PHP (tests/php_panel.php), e.g.
"docker run --rm -i -v $PWD:/src -w /src php:8.3-cli php"; without PHP its part is not compared.

  python3 tests/test_panel.py
"""
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PANEL_JS = os.path.join(ROOT, 'module/LinkLens/assets/js/linklens_panel.js')
JS = r'''
const P = require(process.argv[1]);
const inp = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const names = (ports) => ports.map((p) => p.name);
console.log(JSON.stringify({
  plans: inp.plans.map((c) => {
    const plan = P.resolve(c.ports.map((name) => ({name})), c.def);
    return {chassis: plan.chassis.map((ch) => ({unit: ch.unit, blocks: ch.blocks.map((b) => ({key: b.key,
      label: b.label, rows: b.rows, order: b.order, split: b.split, below: b.below, src: b.src,
      ports: names(b.ports)}))})),
      hidden: names(plan.hidden)};
  }),
  grids: inp.grids.map((g) => {
    const r = P.grid(...g);
    return {cells: r.cells, cols: r.cols, gap_every: r.gapEvery};
  })
}));
'''


def full(**fields):
    """A definition as it is kept: every field of the definition itself, with these."""
    return dict({'rows': 2, 'order': 'alt', 'units': False, 'blocks': [], 'hidden': []}, **fields)


MANY = ['p%d' % i for i in range(4000)]
LONG = ['%s%d' % ('p' * 100, i) for i in range(2000)]
# (a definition as a browser could send it: an object, or the text itself; what is kept of it, None: it is refused;
# what is kept of it when a file holds it, where that is not the same)
CLEAN = [
    ({}, full()),
    ({'rows': 1, 'order': 'half', 'units': True, 'more': 1,
      'blocks': [{'match': 'Gi{m}/0/', 'from': 1, 'to': 24, 'label': ' Access\t ', 'rows': 2, 'order': 'half',
                  'split': 12, 'break': True, 'x': 1},
                 {'match': '', 'from': -1, 'to': 1e12, 'label': '', 'rows': 3, 'order': 'up', 'split': 0}],
      'hidden': ['Gi{m}/0/48', '24', 'Gi{m}/0/48']},
     full(rows=1, order='half', units=True,
          blocks=[{'match': 'Gi{m}/0/', 'from': 1, 'to': 24, 'label': 'Access', 'rows': 2, 'order': 'half',
                   'split': 12, 'break': True}, {'match': ''}],
          hidden=['Gi{m}/0/48', '24'])),
    ({'blocks': [{'match': 'A', 'break': True}]}, full(blocks=[{'match': 'A', 'break': True}])),
    # a field of another type is not given: a number as text, a number with a fraction, true for 1
    ({'rows': '1', 'order': 1, 'units': 1,
      'blocks': [{'match': 'A', 'from': '1', 'to': 2.5, 'label': 5, 'rows': True, 'order': None, 'split': 1000,
                  'break': 1},
                 {'match': 'B', 'from': 0, 'to': 999999999, 'rows': 1, 'split': 999, 'label': 'x' * 41},
                 {'match': 'C', 'from': 1000000000, 'label': ' \x01\x7f ', 'break': False}]},
     full(blocks=[{'match': 'A'},
                  {'match': 'B', 'from': 0, 'to': 999999999, 'label': 'x' * 40, 'rows': 1, 'split': 999},
                  {'match': 'C'}])),
    # below: true only
    ({'blocks': [{'match': 'A'}, {'match': 'B', 'below': True}, {'match': 'C', 'below': 1},
                 {'match': 'D', 'below': 'yes'}]},
     full(blocks=[{'match': 'A'}, {'match': 'B', 'below': True}, {'match': 'C'}, {'match': 'D'}])),
    ({'rows': 2, 'blocks': None, 'hidden': None}, full()),
    ({'blocks': {}, 'hidden': {}}, full()),
    # a name prefix and a port name as long as a port name of the port table can be (255 characters)
    ({'blocks': [{'match': 'é' * 255, 'label': 'ラベル'}], 'hidden': ['ポート' * 85]},
     full(blocks=[{'match': 'é' * 255, 'label': 'ラベル'}], hidden=['ポート' * 85])),
    # a group for every four ports of a chassis with 2,304 ports
    ({'blocks': [{'match': 'A'}] * 2000}, full(blocks=[{'match': 'A'}] * 2000)),
    ({'blocks': {'a': {'match': 'A'}}}, None),
    ({'blocks': [{'label': 'no prefix'}]}, None),
    ({'blocks': [{'match': 'x' * 256}]}, None),
    ({'blocks': [{'match': 'Gi\n'}]}, None),
    ({'blocks': [{'match': 5}]}, None),
    ({'blocks': ['Gi0/']}, None),
    ({'blocks': [['match']]}, None),
    ({'blocks': [{'match': 'A'}] * 2001}, None),
    ({'hidden': ['']}, None),
    ({'hidden': [5]}, None),
    ({'hidden': 'Gi0/1'}, None),
    ({'hidden': ['x' * 256]}, None),
    ({'hidden': ['Gi\t1']}, None),
    # not a JSON object (an object without fields is an empty list in PHP: a file may hold either), or too large for
    # a browser to send
    ('[]', None, full()), ('[{"match": "Gi0/"}]', None), ('"Gi0/"', None), ('{"rows": 1', None), ('', None),
    ('null', None), ('5', None),
    (' {"rows": 1} ', full(rows=1)),
    (json.dumps({'hidden': MANY}), full(hidden=MANY)),
    (json.dumps({'hidden': LONG}), None, full(hidden=LONG)),   # PanelDefinition::MAX_JSON_BYTES
]
ANGLES = ['%s%d' % ('<' * 124, i) for i in range(400)]  # "<" is written as six characters: <
# (kind, key, definition, whether it is saved: a file that would be too large to read again is not written)
STORE = [
    ('model', 'C9300-48P', full(rows=1, units=True, hidden=['Gi{m}/0/48'], blocks=[
        {'match': 'Gi{m}/0/', 'split': 12, 'break': True},
        {'match': 'Te{m}/1/', 'label': 'Uplink', 'rows': 2, 'order': 'half'}]), True),
    ('host', '10084', full(blocks=[{'match': 'Te1/1/'}, {'match': 'Gi1/0/', 'from': 1, 'to': 12, 'break': True}]),
     True),
    # text of a definition never forms a PHP tag in its file
    ('model', 'WS-C3850/48 "X" <é> \\ ?>',
     full(blocks=[{'match': '<?php /', 'label': '<Up> & "x" \\ ?>'}], hidden=['<?= 1 ?>', 'a/b\\c']), True),
    ('model', 'angles', full(hidden=ANGLES[:250]), True),
    ('model', 'too large', full(hidden=ANGLES), False),
]


def run(cmd, cases, cwd=None):
    out = subprocess.run(cmd, input=json.dumps(cases), capture_output=True, text=True, cwd=cwd)
    assert out.returncode == 0, out.stderr or out.stdout
    return json.loads(out.stdout)


def as_text(definition):
    """A definition of CLEAN / STORE as JSON text."""
    return definition if isinstance(definition, str) else json.dumps(definition)


def php_command():
    """The command of PHP, None without one."""
    return shlex.split(os.environ.get('LINKLENS_PHP', '')) or ([shutil.which('php')] if shutil.which('php') else None)


def files_with_tag(store_dir):
    """The definition files of store_dir with a "<" after the guard line: text that could form a PHP tag."""
    bad = []
    for name in sorted(os.listdir(store_dir)):
        with open(os.path.join(store_dir, name), 'rb') as f:
            if name.startswith('panel_') and b'<' in f.read().split(b'\n', 1)[1]:
                bad.append(name)
    return bad


def compare(who, got, plans):
    """The number of the answers of one place (the page, the PHP module...) that are not the expected ones (each
    printed). Only the parts it gives are compared."""
    expected = {
        'plans': [(c['name'], c['plan']) for c in plans['plans']],
        'grids': [('grid%s' % (tuple(g['args']),), g['grid']) for g in plans['grids']],
        'clean': [('definition sent: %s' % as_text(c[0]), c[1]) for c in CLEAN],
        'read': [('definition of a file: %s' % as_text(c[0]), c[-1]) for c in CLEAN],
        'store': [('definition saved for the %s %s' % (kind, key), panel if saved else False)
                  for kind, key, panel, saved in STORE],
    }
    bad = 0
    for part, cases in expected.items():
        if part not in got:
            continue
        assert len(got[part]) == len(cases), (who, part, len(got[part]), len(cases))
        for (name, want), have in zip(cases, got[part]):
            if have != want:
                bad += 1
                print('NG %s: %s\n   expected %s\n   got      %s'
                      % (who, name[:300], json.dumps(want)[:400], json.dumps(have)[:400]))
    print('%s: %s' % (who, ', '.join('%d %s' % (len(got[p]), p) for p in expected if p in got)))
    return bad


def load_plans():
    """tests/panel_cases.json: the plans and cells expected of the definitions."""
    with open(os.path.join(HERE, 'panel_cases.json'), encoding='utf-8') as f:
        return json.load(f)


def cases_of(plans):
    """The input of the page and of the PHP module (tests/php_panel.php): the cases of the plans and cells, and the
    definitions of CLEAN as a browser would send them."""
    return {'plans': [{'ports': c['ports'], 'def': c['def']} for c in plans['plans']],
            'grids': [g['args'] for g in plans['grids']], 'clean': [as_text(c[0]) for c in CLEAN]}


def store_dir_for(php):
    """A new directory for the definitions of STORE that the PHP module saves, None without PHP: inside the
    repository, which a PHP in a container (LINKLENS_PHP) sees too."""
    return tempfile.mkdtemp(prefix='.panel_store_', dir=HERE) if php else None


# what a save into a directory that cannot be made answers (UserError of lib/DataDir.php)
DIR_ERROR = 'The layout directory is not writable by the web server. See the web server error log.'
FILE_MODE = 0o660  # the definition files: the web server's user and group only


def directory_faults(store_dir, got):
    """What is wrong with the directory the PHP module made for the definitions (missing when it saved the first
    one): files that could form a PHP tag, not denied to Apache, files others can read; and the answer of a save
    where the directory cannot be made. Each printed: their number."""
    faults = ['"<" in the definition file %s' % name for name in files_with_tag(store_dir)]
    htaccess = os.path.join(store_dir, '.htaccess')
    if not os.path.isfile(htaccess) or open(htaccess, encoding='utf-8').read() != 'Require all denied\n':
        faults.append('no .htaccess that denies the directory')
    faults += ['mode %o of %s' % (os.stat(os.path.join(store_dir, n)).st_mode & 0o777, n)
               for n in sorted(os.listdir(store_dir)) if n.startswith('panel_')
               and os.stat(os.path.join(store_dir, n)).st_mode & 0o777 != FILE_MODE]
    if got.pop('blocked', None) != DIR_ERROR:
        faults.append('a directory that cannot be made is not refused')
    for fault in faults:
        print('NG PHP: %s' % fault)
    return len(faults)


def saved_dir(store_dir):
    """The directory in store_dir that the PHP module makes for the definitions of STORE (from_php())."""
    return os.path.join(store_dir, 'made', 'here')


def from_php(php, cases, store_dir):
    """What the PHP module makes of the definitions of the cases, and of those of STORE it saves in a directory it
    makes in store_dir (saved_dir()); with the number of the faults of that directory (directory_faults())."""
    made = saved_dir(store_dir)
    with open(os.path.join(store_dir, 'a-file'), 'w', encoding='utf-8') as f:
        f.write('not a directory')
    cases = dict(cases, store={'dir': os.path.relpath(made, ROOT),
                               'save': [[kind, key, as_text(panel)] for kind, key, panel, _ in STORE]},
                 blocked=os.path.relpath(os.path.join(store_dir, 'a-file', 'sub'), ROOT))
    got = run(php + ['tests/php_panel.php'], cases, ROOT)
    return got, directory_faults(made, got)


def verdict(results, plans, bad=0):
    """Compares the answers of each place with the expected ones: the exit status."""
    for who, got in results.items():
        if got is None:
            print('%s: not compared' % who)
        else:
            bad += compare(who, got, plans)
    if bad:
        print('NG: %d' % bad)
        return 1
    print('ALL OK')
    return 0


def main():
    plans = load_plans()
    cases = cases_of(plans)
    php = php_command()
    results = {'page (linklens_panel.js)': run(['node', '-e', JS, PANEL_JS], cases), 'PHP': None}
    bad = 0
    store_dir = store_dir_for(php)
    try:
        if php:
            results['PHP'], bad = from_php(php, cases, store_dir)
    finally:
        if store_dir:
            shutil.rmtree(store_dir, ignore_errors=True)
    return verdict(results, plans, bad)


if __name__ == '__main__':
    sys.exit(main())
