import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dir } from './config.js'
fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
export function read(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(dir + '/' + name + '.json', 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
}
export function save(name, value) {
  const file = dir + '/' + name + '.json',
    tmp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
export const accounts = read('accounts', [])
export function commit(next) {
  save('accounts', next)
  accounts.splice(0, accounts.length, ...next)
}
const sqlite = await import('node:sqlite').catch((e) => {
  if (e.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw e
})
const db = sqlite && new sqlite.DatabaseSync(dir + '/messages.db')
db?.exec(`CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY,qq TEXT,body TEXT);
CREATE INDEX IF NOT EXISTS by_account ON messages(qq,id);
CREATE TRIGGER IF NOT EXISTS trim_messages AFTER INSERT ON messages BEGIN
DELETE FROM messages WHERE qq=NEW.qq AND id <= (SELECT id FROM messages WHERE qq=NEW.qq ORDER BY id DESC LIMIT 1 OFFSET 500);
END;`)
export function history(qq) {
  if (!db) return read('messages-' + qq, [])
  return db
    .prepare('SELECT body FROM messages WHERE qq=? ORDER BY id')
    .all(qq)
    .map((r) => JSON.parse(r.body))
}
export function append(qq, msg) {
  if (db)
    db.prepare('INSERT INTO messages(qq,body) VALUES(?,?)').run(
      qq,
      JSON.stringify(msg),
    )
  else save('messages-' + qq, [...history(qq).slice(-499), msg])
}
export function clear(qq) {
  if (db) db.prepare('DELETE FROM messages WHERE qq=?').run(qq)
  else save('messages-' + qq, [])
}
export const settings = () => read('settings', { marketUrl: '' })
