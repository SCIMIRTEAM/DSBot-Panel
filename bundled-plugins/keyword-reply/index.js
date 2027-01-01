import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const { createPlugin } = await import(pathToFileURL(join(process.env.DSBOT_SDK_DIR || '/opt/dsbot-panel/sdk/js', 'index.js')).href)
const cooldowns = new Map()

createPlugin({
  onStart: ctx => ctx.getConfig(),
  onConfigChange() {
    cooldowns.clear()
  },
  async onEvent(event, ctx) {
    const { type, selfId: qq, groupId, userId, text = '' } = event
    const group = type === 'message.group'
    if (!group && type !== 'message.private') return
    const target = group ? groupId : userId
    ctx.log('info', `收到${group ? '群' : '私聊'}消息 qq=${qq} ${group ? 'group' : 'user'}=${target} len=${text.length}`)
    const { rules = [], ignoreSelf = true, cooldownSec = 5 } = ctx.config
    if (ignoreSelf && userId === qq) return
    const rule = rules.find(r => r.enabled !== false && r.keyword?.trim() && r.reply &&
      (r.matchType === 'contains' ? text.includes(r.keyword) : text.trim() === r.keyword))
    if (!rule) return
    const key = `${qq}:${type}:${target}`
    const now = Date.now()
    if (cooldowns.get(key) > now) return
    if (cooldownSec) {
      const until = now + cooldownSec * 1000
      cooldowns.set(key, until)
      setTimeout(() => {
        if (cooldowns.get(key) === until) cooldowns.delete(key)
      }, cooldownSec * 1000).unref()
    }
    if (group) await ctx.sendGroupMessage(qq, target, rule.reply)
    else await ctx.sendPrivateMessage(qq, target, rule.reply)
    ctx.log('info', `命中规则 "${rule.keyword.slice(0, 80)}" 已回复`)
  },
})
