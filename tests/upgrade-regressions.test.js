
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const dir = fs.mkdtempSync('/tmp/dsbot-regression-')
const journal = dir + '/journalctl'
fs.writeFileSync(journal, '#!/bin/sh\ncat ' + dir + '/journal.json\n', { mode: 0o755 })
fs.writeFileSync(dir + '/journal.json', JSON.stringify({
  MESSAGE: "ModuleNotFoundError: No module named 'pydantic'", PRIORITY: '6', __REALTIME_TIMESTAMP: '1000000',
}) + '\n')
Object.assign(process.env, {
  DSBOT_DATA_DIR: dir,
  DSBOT_JOURNALCTL: journal,
  DSBOT_PLUGIN_RUN_DIR: dir + '/run',
  DSBOT_HELPER_BIN: new URL('./helper-mock', import.meta.url).pathname,
})
const { parseGitHubUrl } = await import('../server/plugin-installer.js')
const { validateManifest } = await import('../server/plugin-manifest.js')
const manager = await import('../server/plugin-manager.js')


test('future-bot repository addresses accept common copy formats', () => {
  const base = 'https://github.com/SCIMIRTEAM/future-bot'
  for (const value of [
    base, base + '/', base + '.git', '  ' + base + '\n', '\u200b' + base,
    'SCIMIRTEAM/future-bot', 'github.com/SCIMIRTEAM/future-bot',
    'https://www.github.com/SCIMIRTEAM/future-bot',
    'git@github.com:SCIMIRTEAM/future-bot.git',
    'git clone ' + base + '.git',
    '[' + base + '](' + base + ')',
    'https://gh-proxy.com/' + base,
    'https://ghproxy.net/' + base + '.git',
    'https://cdn.jsdelivr.net/gh/SCIMIRTEAM/future-bot',
    base + '#readme',
  ]) {
    const parsed = parseGitHubUrl(value)
    assert.equal(parsed.owner, 'SCIMIRTEAM', value)
    assert.equal(parsed.repo, 'future-bot', value)
  }
  assert.equal(parseGitHubUrl(base + '/tree/main').ref, 'main')
  assert.equal(parseGitHubUrl(base + '/blob/main/README.md').ref, 'main')
})

test('invalid GitHub addresses explain the specific problem', () => {
  for (const [value, message] of [
    ['', /不能为空/],
    ['https://gitlab.com/SCIMIRTEAM/future-bot', /不支持网站/],
    ['http://github.com/SCIMIRTEAM/future-bot', /只支持 HTTPS/],
    ['https://github.com/SCIMIRTEAM', /缺少仓库名/],
    ['https://user:pass@github.com/SCIMIRTEAM/future-bot', /用户名或密码/],
    ['https://github.com/SCIMIRTEAM/future-bot?x=1', /后面的内容/],
    ['https://gh-proxy.com/https://evil.com/a/b', /镜像地址/],
  ]) {
    assert.throws(() => parseGitHubUrl(value), e => e.status === 400 && message.test(e.message), value)
  }
})


test('manifest validates declared Python dependencies', () => {
  const manifest = {
    id: 'sample', name: 'Sample', version: '1.0.0', author: 'test',
    runtime: 'python', entry: 'main.py', types: ['bot'],
    events: [], permissions: [], pages: [], configSchema: { type: 'object', properties: {} },
  }
  assert.deepEqual(validateManifest({ ...manifest, pythonDependencies: ['pydantic>=2,<3'] }).pythonDependencies,
    ['pydantic>=2,<3'])
  assert.throws(() => validateManifest({ ...manifest, pythonDependencies: 'pydantic' }))
})

test('plugin page shows the actual startup error from the plugin log', async t => {
  t.after(() => {
    manager.shutdownPlugins()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const manifest = validateManifest({
    id: 'future-bot', name: 'Future', version: '1.0.0', author: 'test',
    runtime: 'python', entry: 'main.py', types: ['panel'],
    permissions: ['panel.page'], pages: [{ id: 'main', title: 'Main', entry: 'p.html' }],
    configSchema: { type: 'object', properties: {} },
  })
  await manager.registerInstalled(manifest, { accounts: [], enable: true })
  await assert.rejects(manager.queryPluginPage('future-bot', 'overview', {}),
    e => e.status === 502 && e.message.includes("ModuleNotFoundError: No module named 'pydantic'"))
})
