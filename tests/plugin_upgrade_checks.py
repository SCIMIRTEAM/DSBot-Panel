
"""Offline checks for Python plugin dependencies, plugin launching and panel downloads."""
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tarfile
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[1]


class Checks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.m = runpy.run_path(str(REPO / 'helper/dsbot-panel-helper'))['main'].__globals__
        self.plugins = self.root / 'app/plugins'
        self.plugins.mkdir(parents=True)
        self.staging = self.root / 'staging'
        self.staging.mkdir()
        self.systemd = self.root / 'systemd'
        self.systemd.mkdir()
        self.pip = self.root / 'pip.conf'
        self.pip.write_text('[global]\nindex-url = https://mirror.example/simple\n')
        self.calls = []
        self.fail = False
        self.m.update(
            PLUGINS_DIR=self.plugins, STAGING_DIR=self.staging, SYSTEMD_DIR=self.systemd,
            PIP_CONFIG=self.pip, UPGRADE_LOG=self.root / 'upgrade.log',
            PANEL_ENV=self.root / 'panel.env', ROOT=self.root,
            command=lambda *a, **kw: self.calls.append(a) or '',
            ensure_pip=lambda: sys.executable,
            install_dependency_packages=self.install,
            system_dependencies_available=lambda req: False,
        )
        self.installed = []

    def tearDown(self):
        self.temp.cleanup()

    def install(self, python, index, reqfile, dest):
        self.installed.append((index, Path(reqfile).read_text()))
        if self.fail or index == 'https://mirror.example/simple':
            return subprocess.CompletedProcess([], 1, 'ERROR: unavailable')
        (dest / 'dependency.py').write_text('value = ' + repr(self.version))
        return subprocess.CompletedProcess([], 0, '')

    def plugin(self, name='future-bot', requirements=None, extra=None, staged=True):
        self.version = getattr(self, 'version', 'one')
        tree = self.staging / 'stage-one' if staged else self.plugins / name
        tree.mkdir(parents=True, exist_ok=True)
        (tree / 'main.py').write_text('print("ok")')
        manifest = dict(id=name, runtime='python', entry='main.py', permissions=[])
        manifest.update(extra or {})
        (tree / 'manifest.json').write_text(json.dumps(manifest))
        if requirements is not None:
            (tree / 'requirements.txt').write_text(requirements)
        return tree

    def quiet(self, fn, *args):
        with contextlib.redirect_stdout(io.StringIO()):
            return fn(*args)

    def test_install_upgrade_failure_and_uninstall(self):
        m = self.m
        self.version = 'one'
        self.plugin(requirements='# dependencies\npydantic>=2,<3\nhttpx[socks] # voice\n')
        self.quiet(m['plugin_command'], 'plugin-install', ['future-bot', 'stage-one'])
        deps = self.plugins.parent / 'plugin-deps/future-bot'
        self.assertEqual((deps / 'dependency.py').read_text(), "value = 'one'")
        self.assertEqual([x[0] for x in self.installed],
                         ['https://mirror.example/simple', 'https://pypi.tuna.tsinghua.edu.cn/simple'])
        conf = (self.systemd / 'dsbot-plugin@future-bot.service.d/override.conf').read_text()
        self.assertIn('PYTHONPATH=' + str(deps), conf)
        self.assertIn('dsbot_launch.py', conf)
        self.assertNotIn(' -I ', conf)
        self.assertEqual((deps / 'dependency.py').stat().st_mode & 0o777, 0o644)

        self.fail = True
        self.plugin(requirements='segno')
        with self.assertRaisesRegex(m['UpgradeError'], 'Python 依赖安装失败'):
            self.quiet(m['plugin_command'], 'plugin-install', ['future-bot', 'stage-one'])
        self.assertEqual((deps / 'dependency.py').read_text(), "value = 'one'")
        self.assertEqual((self.plugins / 'future-bot/requirements.txt').read_text(),
                         '# dependencies\npydantic>=2,<3\nhttpx[socks] # voice\n')

        self.m['system_dependencies_available'] = lambda req: True
        self.quiet(m['plugin_command'], 'plugin-install', ['future-bot', 'stage-one'])
        self.assertEqual((deps / 'dependency.py').read_text(), "value = 'one'")

        self.fail = False
        self.version = 'two'
        self.plugin(extra={'pythonDependencies': ['Pillow']})
        self.quiet(m['plugin_command'], 'plugin-install', ['future-bot', 'stage-one'])
        self.assertEqual((deps / 'dependency.py').read_text(), "value = 'two'")

        self.quiet(m['plugin_command'], 'plugin-uninstall', ['future-bot'])
        self.assertFalse(deps.exists())
        self.assertFalse((self.plugins / 'future-bot').exists())

    def test_requirements_validation_and_legacy_repair(self):
        m = self.m
        tree = self.plugin(staged=False)
        self.assertIn('pydantic>=2,<3', m['plugin_requirements']('future-bot', tree))
        for bad in ['-r other.txt', './local', 'https://example.com/a.whl', '--index-url=https://example.com']:
            (tree / 'requirements.txt').write_text(bad + '\n')
            with self.assertRaises(m['UpgradeError']):
                m['plugin_requirements']('future-bot', tree)
        (tree / 'requirements.txt').unlink()
        self.version = 'one'
        self.assertEqual(self.quiet(m['repair_plugin_services']), [])
        first = len(self.installed)
        self.assertTrue((self.plugins.parent / 'plugin-deps/future-bot/dependency.py').is_file())
        self.assertEqual(self.quiet(m['repair_plugin_services']), [])
        self.assertEqual(len(self.installed), first)

    def archive(self, unsafe=None):
        output = io.BytesIO()
        files = {name: b'' for name in (
            'server/index.js', 'helper/dsbot-panel-helper', 'public/index.html',
            'systemd/napuketto-run', 'systemd/dsbot-panel.service',
            'sudoers/dsbot-panel', 'sdk/python/dsbot_plugin.py')}
        files['package.json'] = json.dumps({'name': 'dsbot-panel', 'version': '0.1.0'}).encode()
        with tarfile.open(fileobj=output, mode='w:gz') as tar:
            for name, data in files.items():
                info = tarfile.TarInfo('DSBot-Panel-main/' + name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            if unsafe:
                info = tarfile.TarInfo(unsafe)
                tar.addfile(info, io.BytesIO(b''))
        return output.getvalue()

    def test_panel_download_falls_back_and_rejects_unsafe_archives(self):
        m = self.m
        sources = m['panel_sources']()
        self.assertTrue(sources[0].startswith('https://gh-proxy.com/'))
        seen = []

        def fetch(url, **kw):
            seen.append(url)
            if len(seen) == 1:
                raise OSError('blocked')
            if len(seen) == 2:
                return b'<html>not an archive</html>'
            return self.archive()

        m['fetch_bytes'] = fetch
        with tempfile.TemporaryDirectory(dir=self.root) as tmp:
            src, url = m['download_panel'](tmp)
            self.assertEqual(url, sources[2])
            self.assertTrue((src / 'server/index.js').is_file())

        with tempfile.TemporaryDirectory(dir=self.root) as tmp:
            with self.assertRaisesRegex(m['UpgradeError'], '不安全'):
                m['extract_panel'](self.archive('DSBot-Panel-main/../../escape'), tmp)

        m['PANEL_ENV'].write_text('DSBOT_PLUGIN_GITHUB_MIRRORS=none\n')
        self.assertEqual(m['panel_sources'](), [m['PANEL_ARCHIVE'], m['PANEL_CODELOAD']])

        def unavailable(url, **kw):
            raise OSError('blocked')
        m['fetch_bytes'] = unavailable
        with tempfile.TemporaryDirectory(dir=self.root) as tmp:
            with self.assertRaisesRegex(m['UpgradeError'], '无法下载面板'):
                m['download_panel'](tmp)

    def test_npm_fallback(self):
        m = self.m
        stage = self.root / 'stage'
        backup = self.root / 'backup'
        stage.mkdir()
        backup.mkdir()
        (backup / 'package.json').write_text('{}')
        attempts = []

        def command(*args, **kw):
            attempts.append(next(x for x in args if str(x).startswith('--registry=')))
            if len(attempts) == 1:
                raise subprocess.CalledProcessError(1, args)
            return ''
        m['command'] = command
        self.quiet(m['install_napuketto_upgrade'], stage, backup, ['package.json'], '1.0.4')
        self.assertEqual(len(attempts), 2)
        self.assertNotEqual(attempts[0], attempts[1])

    def test_launcher_restores_default_exception_hook(self):
        plugin = self.root / 'launcher'
        plugin.mkdir()
        (plugin / 'local_module.py').write_text('VALUE = 42\n')
        (plugin / 'main.py').write_text(
            'import sys, local_module\n'
            'print(sys.excepthook is sys.__excepthook__, local_module.VALUE, __name__)\n'
            'raise RuntimeError("original error")\n')
        (plugin / 'sitecustomize.py').write_text(
            'import sys\n'
            'def custom(*args):\n'
            '    print("custom hook ran", file=sys.stderr)\n'
            'sys.excepthook = custom\n')
        env = dict(os.environ, PYTHONPATH=str(plugin))
        result = subprocess.run([sys.executable, '-s', '-B', str(REPO / 'sdk/python/dsbot_launch.py'),
                                 str(plugin / 'main.py')], env=env, text=True, capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), 'True 42 __main__')
        self.assertIn('RuntimeError: original error', result.stderr)
        self.assertNotIn('custom hook ran', result.stderr)


if __name__ == '__main__':
    os.chdir(REPO)
    unittest.main()
