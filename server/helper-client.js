import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { helper } from './config.js'
export async function run(args, input = '', onStep) {
  const failure = Object.assign(
    new Error('辅助程序执行失败，请检查服务、配置与 sudo 权限'),
    { status: 502 },
  )
  const child = spawn(
    ...(process.env.DSBOT_HELPER_BIN
      ? [helper, args]
      : ['/usr/bin/sudo', ['-n', helper, ...args]]),
    { timeout: onStep ? 1200000 : 120000, stdio: ['pipe', 'pipe', 'ignore'] },
  )
  const done = new Promise((resolve) => {
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  let result
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      result = JSON.parse(line)
      onStep?.(result)
    }
  } catch {
    child.kill()
    throw failure
  }
  if (!(await done) || !result || result.error || result.status === 'failed')
    throw failure
  return result
}
