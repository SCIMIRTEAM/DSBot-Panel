# DSBot JavaScript SDK

使用 Node.js 24 和 ES 模块，无需安装依赖。把以下两个文件放在同一插件目录。

**manifest.json**

```json
{
  "id": "hello-js", "name": "问候", "version": "1.0.0", "author": "示例",
  "runtime": "js", "entry": "index.js", "types": ["bot"],
  "events": ["message.group"], "permissions": ["message.send"]
}
```

**index.js**

```js
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = process.env.DSBOT_SDK_DIR || '/opt/dsbot-panel/sdk/js'
const { createPlugin } = await import(pathToFileURL(join(dir, 'index.js')).href)
createPlugin({
  async onEvent(event, ctx) {
    if (event.userId !== event.selfId && event.text === '你好') {
      await ctx.sendGroupMessage(event.selfId, event.groupId, '你好！')
    }
  }
})
```

在面板授权账号并启用插件。面板注入连接参数，请勿记录令牌。每次连接成功都会调用 `onStart(ctx)`，可在此调用 `await ctx.getConfig()` 获取 `{ config, accounts }`。配置更新时 SDK 刷新 `ctx.config` 并调用 `onConfigChange(config, ctx)`。

页面查询由 `onPageQuery(action, params, ctx)` 返回可序列化数据。用 `ctx.log('info', msg)` 写日志，持久化文件放在 `ctx.stateDir`。通用调用 `ctx.call(method, params, timeoutMs)` 默认超时 15000 毫秒。
