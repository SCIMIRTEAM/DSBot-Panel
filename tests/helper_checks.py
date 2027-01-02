"""Run the real helper functions against a private filesystem, without privilege."""
import json
import os
from pathlib import Path
import runpy
import tempfile

m = runpy.run_path('helper/dsbot-panel-helper')['main'].__globals__
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    env = root / 'qq.env'
    m.update(ROOT=root, DATA=root, ENV=env, STUB=root / 'stub', CONFIG=root / 'accounts')
    m['STUB'].touch()
    target = root / '12345.toml'
    target.write_bytes(b'original')

    def reject(*args, **kwargs):
        assert args[3:6] == (root, 'config', 'validate')
        assert args[-2] == '--config'
        assert Path(args[-1]).read_bytes() == b'candidate'
        raise ValueError()

    m['command'] = reject
    try:
        m['atomic'](target, b'candidate', '12345')
        raise AssertionError()
    except ValueError:
        pass
    assert target.read_bytes() == b'original'
    assert list(root.glob('*.toml')) == [target]
    m['command'] = lambda *a, **kw: ''
    m['atomic'](target, b'candidate', '12345')
    assert target.stat().st_mode & 0o777 == 0o600
    qr = root / '12345/cache/qr'
    qr.mkdir(parents=True)
    image = qr / 'qrcode.png'
    image.symlink_to(target)
    assert not m['qr']('12345')['exists']
    image.unlink()
    image.write_bytes(b'\x89PNG\r\n\x1a\n' + os.urandom(16))
    assert m['qr']('12345')['size'] == 24

    old = '1.2.3-4'
    new = '1.2.3-5'
    env.write_text(f'NAPUKETTO_QQ_FILES={root}/qq-files/linux-x64/{old}\n')
    assert m['current']() == old
    loader = root / 'node_modules/@napuketto/loader'
    loader.mkdir(parents=True)
    (loader / 'releases.json').write_text(json.dumps({'linux-x64': [old, new]}))
    assert m['latest_qq'](root) == new
    for name in ['package.json', 'package-lock.json']:
        (root / name).write_text('{}')
    m['check'] = lambda: dict(qq=old, cli='1.0.1', latestCli='1.0.2', available=True)
    m['cli_version'] = lambda root: '1.0.2'
    m['inspect_stub'] = lambda v: dict(symbols=True)
    m['latest_qq'] = lambda root: new
    def stage(*args, **opts):
        if args[1] == 'install':
            p = opts['cwd']
            (p / 'node_modules').mkdir()
            (p / 'package.json').write_text('changed')
            # A missing lockfile forces a failure after activation starts.
            (p / 'package-lock.json').unlink()
    m['command'] = stage
    m.update(PANEL_DIR=root / 'panel', UPGRADE_LOG=root / 'upgrade.log')
    m['apply_upgrade_image_patch'] = lambda root: None
    m['verify_qq_libraries'] = lambda version: None
    assert m['upgrade']() == 1
    assert m['current']() == old and loader.exists()
    assert (root / 'package.json').read_text() == '{}'
    assert (root / 'package-lock.json').read_text() == '{}'

    staging = root / 'staging'
    plugins = root / 'plugins'
    m.update(STAGING_DIR=staging, PLUGINS_DIR=plugins, SYSTEMD_DIR=root)
    calls = []
    m['command'] = lambda *args: calls.append(args)
    src = staging / 'test'
    conf = root / 'dsbot-plugin@sample.service.d/override.conf'
    for runtime in ('js', 'python'):
        src.mkdir(parents=True)
        (src / 'main').write_text(runtime)
        (src / 'manifest.json').write_text(json.dumps(dict(
            id='sample', runtime=runtime, entry='main',
            permissions=['network'] if runtime == 'js' else [])))
        link = src / 'link'
        link.symlink_to(target)
        try:
            m['plugin_command']('plugin-install', ['sample', 'test'])
            raise AssertionError()
        except ValueError:
            pass
        link.unlink()
        m['plugin_command']('plugin-install', ['sample', 'test'])
        assert not src.exists()
        assert (plugins / 'sample/main').read_text() == runtime
        assert (plugins / 'sample/main').stat().st_mode & 0o777 == 0o644
        assert ('AF_INET' in conf.read_text()) == (runtime == 'js')
        for setting in ('ExecStart=/usr/bin/python3 -s -B ',
                        'Environment=PYTHONPATH=' + str(plugins.parent / 'plugin-deps' / 'sample') + ':/opt/dsbot-panel/sdk/python',
                        'Environment=PYTHONUNBUFFERED=1'):
            assert (setting in conf.read_text()) == (runtime == 'python')
    m['plugin_command']('plugin-uninstall', ['sample'])
    assert not conf.exists() and not (plugins / 'sample').exists()
    assert calls[-1] == ('systemctl', 'daemon-reload')
