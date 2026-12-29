#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
"""The template update of install.sh (its Python step that talks to the Zabbix API) with a fake Zabbix API: the
import does not update the template itself (Zabbix would replace its macros: delete those an administrator added
and write over the values set, of secret macros too). A macro keeps the value an administrator gave it, takes the
value of the package when it still had the default of a former package, and a macro new in the package is added.

  python3 tests/test_install.py
"""
import http.server
import json
import os
import re
import subprocess
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..')
NOT_MATCHES = '{$LINKLENS.IFNAME.NOT_MATCHES}'
LLDPV2 = '{$LINKLENS.LLDPV2.OID}'
INTERVAL = '{$LINKLENS.INTERVAL}'
OPTIONS = '{$LINKLENS.CISCO.FDB.OPTIONS}'
TEXT, SECRET = '0', '1'


def api_step():
    """The Python program of setup_zabbix() in install.sh."""
    with open(os.path.join(ROOT, 'install.sh'), encoding='utf-8') as f:
        text = f.read()
    m = re.search(r"python3 -I - \"\$@\" <<'EOF'; then [^\n]*\n(.*?)\nEOF\n", text, re.S)
    assert m, 'the API step of install.sh was not found'
    return m.group(1)


def template_text():
    with open(os.path.join(ROOT, 'template', 'linklens_lldp_snmp.yaml'), encoding='utf-8') as f:
        return f.read()


def package_defaults():
    """macro => value in the template of the package."""
    found = re.findall(r"^    - macro: '(\{\$[^']+\})'\n(?:      value: (.*)\n)?", template_text(), re.M)
    return {name: _yaml_scalar(value) for name, value in found}


def _yaml_scalar(text):
    text = text.strip()
    return text[1:-1].replace("''", "'") if text[:1] == "'" else text


class FakeZabbix:
    """A Zabbix that has the template of the package in an older version, with the macros given."""

    def __init__(self, macros):
        self.macros = [dict({'description': ''}, hostmacroid=str(i + 1), **m) for i, m in enumerate(macros)]
        self.imported = None
        self.version, self.description = '7.0-1', 'of a former package'
        self.defaults = package_defaults()
        self.calls = []
        self.refused = None  # a macro Zabbix does not add

    def call(self, method, params):
        self.calls.append(method)
        if method == 'usermacro.create' and params['macro'] == self.refused:
            raise ValueError('No permissions to referred object or it does not exist!')
        return getattr(self, method.replace('.', '_'))(params)

    def apiinfo_version(self, params):
        return '7.0.0'

    def template_get(self, params):
        return [{'templateid': '10', 'host': 'LinkLens LLDP by SNMP', 'vendor_version': self.version}]

    def template_update(self, params):
        # as Zabbix: the macros of the template stay when the call does not name them
        assert set(params) == {'templateid', 'description', 'vendor_name', 'vendor_version'}, params
        assert params['templateid'] == '10' and params['vendor_name'] == 'Kionas Inc.', params
        assert self.imported, 'the version is set after the import'
        self.version, self.description = params['vendor_version'], params['description']
        return {'templateids': ['10']}

    def configuration_export(self, params):
        return 'zabbix_export: {}\n'

    def configuration_import(self, params):
        # as Zabbix (seen on 7.0.32 and 8.0): an import that updates the template replaces its macros by those of
        # the file (those the file does not have are deleted, all of them when the file has no macros; the others
        # get its values, as text); one that updates only what the template holds leaves them alone
        self.imported = params['source']
        assert params['rules']['items'] == {'createMissing': True, 'updateExisting': True}, params['rules']
        if params['rules']['templates'].get('updateExisting'):
            in_file = self.defaults if '\n    macros:\n' in params['source'] else {}
            self.macros = [{'hostmacroid': 'new%d' % i, 'macro': k, 'value': v, 'type': TEXT, 'description': ''}
                           for i, (k, v) in enumerate(in_file.items())]
        return True

    def usermacro_get(self, params):
        return [{k: v for k, v in m.items() if not (k == 'value' and m['type'] == SECRET)} for m in self.macros]

    def usermacro_update(self, params):
        assert set(params) <= {'hostmacroid', 'value', 'description'}, params
        for m in self.macros:
            if m['hostmacroid'] == params['hostmacroid']:
                m.update(params)
        return {'hostmacroids': [params['hostmacroid']]}

    def usermacro_create(self, params):
        assert params['hostid'] == '10' and not self.has(params['macro']), params
        self.macros.append({'hostmacroid': 'c%d' % len(self.macros), 'macro': params['macro'], 'type': TEXT,
                            'value': params['value'], 'description': params['description']})
        return {'hostmacroids': [self.macros[-1]['hostmacroid']]}

    def has(self, macro):
        return any(m['macro'] == macro for m in self.macros)

    def value(self, macro):
        return next(m['value'] for m in self.macros if m['macro'] == macro)


def serve(zabbix):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            try:
                answer = {'result': zabbix.call(req['method'], req['params'])}
            except ValueError as e:
                answer = {'error': {'code': -32500, 'message': 'Application error.', 'data': str(e)}}
            body = json.dumps(dict(answer, jsonrpc='2.0', id=req['id'])).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def update(macros, refused=None):
    """Runs the template update against a Zabbix with these macros on the template: (the fake Zabbix, the output).
    refused: a macro this Zabbix does not add; the update then fails (exit code 2)."""
    zabbix = FakeZabbix(macros)
    zabbix.refused = refused
    server = serve(zabbix)
    env = dict(os.environ, ZABBIX_URL='http://127.0.0.1:%d' % server.server_address[1], ZABBIX_TOKEN='token',
               LL_TEMPLATE=os.path.join(ROOT, 'template', 'linklens_lldp_snmp.yaml'), LL_JA='0', LL_INSECURE='0',
               TMPDIR=tempfile.gettempdir())
    try:
        res = subprocess.run([sys.executable, '-I', '-'], input=api_step(), env=env, universal_newlines=True,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
    finally:
        server.shutdown()
        server.server_close()
    assert res.returncode == (2 if refused else 0), res.stdout
    for line in res.stdout.splitlines():  # the copy of the template as it was
        if line.strip().startswith('the template before the update: '):
            os.remove(line.split(': ', 1)[1])
    return zabbix, res.stdout


def test_macro_values():
    defaults = package_defaults()
    former = ('^(Vl|Vlan|vlan|VLAN|Lo|lo|Null|Nu|Po[0-9]|Port-channel|Port-Channel|port-channel|Tunnel|Tu|StackPort'
              '|StackSub|CPU|Bluetooth|bridge|Bridge|BRIDGE|cmif[0-9]|enif[0-9]|swif[0-9])')
    assert defaults[NOT_MATCHES] != former and defaults[LLDPV2] != '1.3.111.2.802.1.1.13.1'

    # the defaults of former packages: the template takes the values of this package; a macro the template does not
    # have yet is added with the value and the description of the package
    zabbix, out = update([{'macro': NOT_MATCHES, 'value': former, 'type': TEXT},
                          {'macro': LLDPV2, 'value': '1.3.111.2.802.1.1.13.1', 'type': TEXT},
                          {'macro': INTERVAL, 'value': defaults[INTERVAL], 'type': TEXT}])
    assert zabbix.imported == template_text(), 'the file of the package is imported as it is'
    assert zabbix.version != '7.0-1' and zabbix.description.startswith('LinkLens for Zabbix: '), zabbix.version
    assert zabbix.value(NOT_MATCHES) == defaults[NOT_MATCHES], zabbix.value(NOT_MATCHES)
    assert zabbix.value(LLDPV2) == defaults[LLDPV2]
    assert {m['macro']: m['value'] for m in zabbix.macros} == defaults, 'every macro of the package'
    assert all(m['description'] for m in zabbix.macros), 'the descriptions of the package'
    assert zabbix.calls.count('usermacro.create') == len(defaults) - 3, zabbix.calls
    assert 'macro %s has its new default value' % NOT_MATCHES in out, out
    assert 'macro %s added' % OPTIONS in out and 'macro %s added' % INTERVAL not in out, out
    assert ' updated from 7.0-1 to ' in out, out

    # what an administrator set stays, and the output does not show it (a macro can hold pass phrases): values,
    # a secret macro (as secret, with its value), and the macros added to the template (the SNMP community, a
    # macro with a context)
    own = {NOT_MATCHES: '^(Vl|Mgmt)', LLDPV2: '1.3.6.1.2.1.1.5', INTERVAL: '5m',
           '{$SNMP_COMMUNITY}': 'our-community', '{$LINKLENS.LINKDOWN.ENABLED:"Gi1/0/48"}': '0'}
    zabbix, out = update([{'macro': k, 'value': v, 'type': TEXT} for k, v in own.items()]
                         + [{'macro': OPTIONS, 'value': '-v3 -u user -A pass-phrase', 'type': SECRET}])
    assert {k: zabbix.value(k) for k in own} == own
    secret = next(m for m in zabbix.macros if m['macro'] == OPTIONS)
    assert (secret['type'], secret['value']) == (SECRET, '-v3 -u user -A pass-phrase'), secret
    assert secret['description'], 'the description of the package, without the value being touched'
    assert 'new default' not in out, out
    assert not [word for word in ('Mgmt', 'pass-phrase', 'our-community') if word in out], out


def test_macro_refused():
    """A macro Zabbix does not add: the template is not imported (its version stays, so that the next run of
    install.sh does the update again), and the installer says that the update was not done."""
    zabbix, out = update([{'macro': INTERVAL, 'value': '5m', 'type': TEXT}], refused=OPTIONS)
    assert zabbix.imported is None and 'configuration.import' not in zabbix.calls, zabbix.calls
    assert zabbix.version == '7.0-1' and 'template.update' not in zabbix.calls, zabbix.calls
    assert zabbix.value(INTERVAL) == '5m'
    assert 'the template was not imported or updated' in out and 'No permissions' in out, out
    assert 'the template before the update: ' in out and ' updated from ' not in out, out
    assert 'may show an error' not in out, out


def test_package_file():
    """What install.sh reads of the template file is what a YAML parser reads (PyYAML, where it is installed), and
    macros it cannot read are refused, not taken in part."""
    scope = {'re': re, 'ja': False}
    step = api_step()
    for name in ('MACROS_RE = ', 'def yaml_scalar(', 'def package_macros(', 'def package_template('):
        start = step.index(name)
        exec(step[start:step.index('\n\n\n', start)], scope)
    path = os.path.join(ROOT, 'template', 'linklens_lldp_snmp.yaml')
    text = template_text()
    package = scope['package_template'](path)
    macros = scope['package_macros'](text)
    assert {m['macro']: m['value'] for m in macros} == package_defaults() and all(m['description'] for m in macros)
    try:
        import yaml
    except ImportError:
        print('PyYAML not installed: what install.sh reads is not compared with a YAML parser')
    else:
        template = yaml.safe_load(text)['zabbix_export']['templates'][0]
        assert macros == template['macros'], 'the macros as YAML has them'
        assert package == {'text': text, 'uuid': template['uuid'], 'name': template['template'],
                           'description': template['description'], 'vendor': template['vendor']['name'],
                           'version': template['vendor']['version']}, 'the template as YAML has it'
    # a template file whose first lines are not as the build writes them is refused, not read in part (the
    # description of an item taken for that of the template)
    for odd in (text.replace("\n    description: 'LinkLens for Zabbix", "\n    description: >-\n      'LinkLens", 1),
                re.sub(r"\n    description: '.*\n    vendor:", '\n    vendor:', text, count=1)):
        assert odd != text
        with tempfile.NamedTemporaryFile('w', suffix='.yaml', encoding='utf-8') as f:
            f.write(odd)
            f.flush()
            try:
                scope['package_template'](f.name)
                raise AssertionError('a template file read that is not as the build writes it')
            except ValueError:
                pass
    quoted = text.replace("      value: 1m\n", '      value: "1m"\n', 1)
    folded = text.replace("      value: 1m\n", '      value: >-\n        1m\n', 1)
    assert quoted != text and folded != text
    for odd in (quoted, folded, text.replace('\n    macros:\n', '\n    macro_list:\n')):
        try:
            scope['package_macros'](odd)
            raise AssertionError('macros read from a file that is not as the build writes it')
        except ValueError:
            pass


def write_mounts(lines, volumes):
    """write_mounts() of install.sh, appending these volumes to an override file that a run before this one wrote with
    these lines: (the exit code, the output, the lines of the file after it)."""
    with open(os.path.join(ROOT, 'install.sh'), encoding='utf-8') as f:
        text = f.read()
    parts = [re.search(r'^%s\(\) \{.*\}$' % name, text, re.M).group(0) for name in ('m', 'info', 'note', 'warn', 'die')]
    parts.append(re.search(r'^MARKER=.*$', text, re.M).group(0))
    parts.append(re.search(r'^write_mounts\(\) \{.*?^\}$', text, re.M | re.S).group(0))
    script = 'set -eu\nJA=0 DRY=0 service=zabbix-web\n%s\nwrite_mounts "$1" 1\n' % '\n'.join(parts)
    with tempfile.NamedTemporaryFile('w', suffix='.yml', encoding='utf-8') as f:
        f.write(''.join(line + '\n' for line in lines))
        f.flush()
        res = subprocess.run(['sh', '-c', script, 'sh', f.name], universal_newlines=True, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, timeout=60,
                             env=dict(os.environ, volumes='\n'.join('      - "%s"' % v for v in volumes)))
        with open(f.name, encoding='utf-8') as g:
            return res.returncode, res.stdout, g.read().splitlines()


def test_docker_mounts():
    """Docker: the mounts written to the override file of a run before this one. A mount it has is not written twice,
    a new one is appended, and a second mount for a directory of the container that the file mounts already (another
    --host-dir or --layout-dir than in that run) is refused: Compose takes no two volumes for one target."""
    module, data = '/usr/share/zabbix/modules/LinkLens', '/usr/share/zabbix/modules/LinkLens/data'
    have = ['/opt/linklens/LinkLens:%s:ro' % module, '/var/lib/zabbix-linklens:' + data]
    lines = ['# LinkLens (written by install.sh)', 'services:', '  zabbix-web:', '    volumes:'] + \
        ['      - "%s"' % v for v in have]
    code, out, after = write_mounts(lines, have)
    assert code == 0 and after == lines and 'has the mounts already' in out, out
    widget = '/opt/linklens/LinkLensMapWidget:/usr/share/zabbix/modules/LinkLensMapWidget:ro'
    code, out, after = write_mounts(lines, have + [widget])
    assert code == 0 and after == lines + ['      - "%s"' % widget], out
    for other in ('/srv/linklens/LinkLens:%s:ro' % module, '/data/layouts:' + data,
                  '/opt/linklens/LinkLens:%s:ro,z' % module):
        code, out, after = write_mounts(lines, [other, widget])
        assert code == 1 and after == lines, (other, out, after)
        target = data if other.endswith(data) else module
        assert 'ERROR: ' in out and '"%s"' % next(v for v in have if v.split(':')[1] == target) in out, out


def test_web_containers():
    """The containers with a Zabbix frontend: the web service (scheduled reports) has none."""
    src = open(os.path.join(ROOT, 'install.sh'), encoding='utf-8').read()
    function = re.search(r'^web_containers\(\) \{.*?^\}', src, re.S | re.M).group(0)
    names = ('web zabbix/zabbix-web-nginx-pgsql:7.0-alpine-latest',
             'reports zabbix/zabbix-web-service:alpine-7.0-latest',
             'server zabbix/zabbix-server-pgsql:7.0-alpine-latest', 'own registry.local/zabbix-web-apache-mysql:8.0')
    docker = "docker() { printf '%s\\n' " + ' '.join("'%s'" % n for n in names) + '; }\n'
    res = subprocess.run(['sh', '-c', docker + function + '\nweb_containers'], capture_output=True, text=True)
    assert res.stdout.split() == ['web', 'own'], (res.stdout, res.stderr)


def test_path_refused():
    """--layout-dir / --host-dir: a path with a character that a Compose file (a variable with "$"), the YAML, sed
    or manifest.json would take for something else is refused before anything is done."""
    for path in ('/a b', '/a$b', '/a${X}', '/a`b`', "/a'b", '/a\nb', '/a\tb', '/a\x7fb', '/a"b', '/a\\b', '/a:b',
                 'relative/dir'):
        for option in ('--layout-dir', '--host-dir'):
            res = subprocess.run(['sh', os.path.join(ROOT, 'install.sh'), option, path, '--dry-run'],
                                 capture_output=True, text=True, env=dict(os.environ, LANG='C'))
            assert res.returncode == 1 and ' path' in res.stderr and path in res.stderr, (option, path, res.stderr)


def test_former_defaults_are_former():
    """No default of this package is listed as a former one (the template would never keep a value set back to it)."""
    scope = {}
    exec(re.search(r'^FORMER_DEFAULTS = \{.*?^\}', api_step(), re.S | re.M).group(0), scope)
    defaults = package_defaults()
    for macro, values in scope['FORMER_DEFAULTS'].items():
        assert macro in defaults, macro
        assert defaults[macro] not in values, macro


if __name__ == '__main__':
    test_macro_values()
    test_macro_refused()
    test_package_file()
    test_docker_mounts()
    test_web_containers()
    test_path_refused()
    test_former_defaults_are_former()
    print('INSTALL TESTS PASSED')
