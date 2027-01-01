import test from 'node:test'
import assert from 'node:assert/strict'
import { accounts, load, saveRemark } from '../public/js/api.js'
import { picker } from '../public/js/ui.js'
import { lines } from '../public/js/pages/logs.js'

test('late polling cannot undo a saved remark or nickname fallback', async (t) => {
  const qq = '12345'
  const snapshot = { accounts: [{ qq, remark: '旧名称', nickname: '昵称' }] }
  const pending = Promise.withResolvers()
  let polls = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'PATCH')
      return Response.json({ ok: true, qq, remark: JSON.parse(options.body).remark.trim() })
    return polls++ ? pending.promise : Response.json(snapshot)
  })
  await load()
  const stale = load()
  await saveRemark(qq, ' <新名称> ')
  pending.resolve(Response.json(snapshot))
  await stale
  assert.equal(accounts[0].name, '<新名称>')
  assert.match(picker(qq), /&lt;新名称> · 12345/)
  assert.match(lines([{ id: qq, level: 'INFO' }]), /&lt;新名称> · 12345/)
  await saveRemark(qq, '')
  assert.equal(accounts[0].name, '昵称')
})
