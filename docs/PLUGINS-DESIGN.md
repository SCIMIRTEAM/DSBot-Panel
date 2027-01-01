# DSBot-Panel 插件系统设计草案

本稿描述后续实现。当前静态原型仅模拟数据和交互。

## 包与市场

包根目录放 `manifest.json`。以下示例同时处理消息并提供统计页。纯机器人可省略 pages，纯面板扩展使用 panel。运行时可选 javascript 或 python。入口和页面均为包内相对路径。配置采用 JSON Schema 的受限子集，前后端使用同一份校验规则。

```json
{
  "manifestVersion": 1,
  "id": "example.reply",
  "name": "关键词自动回复",
  "description": "匹配关键词并统计回复次数",
  "version": "2.3.0",
  "author": "示例作者",
  "type": "bot",
  "runtime": "javascript",
  "sdkVersion": 1,
  "entry": "main.js",
  "permissions": ["message.receive", "message.send", "panel.page"],
  "events": ["message.group", "message.private"],
  "pages": [{"id": "hits", "title": "回复统计", "entry": "ui/index.html"}],
  "configSchema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["rules", "mention", "mode"],
    "properties": {
      "rules": {
        "type": "array",
        "title": "回复规则",
        "maxItems": 100,
        "default": [],
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["keyword", "reply"],
          "properties": {
            "keyword": {"type": "string", "title": "关键词", "minLength": 1, "maxLength": 80},
            "reply": {"type": "string", "title": "回复内容", "minLength": 1, "maxLength": 2000}
          }
        }
      },
      "mention": {"type": "boolean", "title": "提醒发送者", "default": false},
      "mode": {"type": "string", "title": "匹配方式", "enum": ["完全一致", "包含"], "default": "完全一致"}
    }
  }
}
```

市场源为管理员配置的 HTTPS JSON 地址，例如 `https://raw.githubusercontent.com/example/dsbot-plugins/main/index.json`。以下地址和摘要仅占位。

```json
{
  "indexVersion": 1,
  "plugins": [{
    "id": "example.reply",
    "name": "关键词自动回复",
    "category": "bot",
    "runtime": "javascript",
    "author": "示例作者",
    "description": "匹配关键词并统计回复次数",
    "repository": "https://github.com/example/reply",
    "readme": "README.md",
    "screenshots": ["docs/preview.png"],
    "versions": [{
      "version": "2.3.0",
      "url": "https://github.com/example/reply/releases/download/v2.3.0/reply.zip",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
      "changes": "增加回复统计页"
    }]
  }]
}
```

## 安装和更新

1. 管理员鉴权与防跨站请求校验后，在隔离暂存区处理上传文件。GitHub 仅接受合法仓库地址，解析为固定提交或发布包。市场源、连接测试、下载和跳转均校验 HTTPS、主机、端口及实际连接 IP，拒绝内网、回环、链路本地和元数据地址，限制重定向、时间和字节数。社区插件可不提供发布签名。提供签名时用受信公钥验证，校验失败或密钥不受信时阻止安装，禁止降级为无签名。市场安装和更新均须核对下载包与索引中的 `sha256`，缺失或不匹配时拒绝。摘要一致仅说明包与索引相符。无签名时注明作者身份未经验证，GitHub 和本地 zip 等其他来源须展示仓库地址与固定提交或上传文件名，提示管理员核实来源后再确认。
2. 限制文件数、解压总量、单文件大小、压缩比和目录深度。拒绝绝对路径、路径穿越、重复规范化路径、链接及设备文件。无特权解压，逐项确认目标在暂存目录内。校验清单、标识、版本、入口、SDK 和权限白名单，忽略包内属主与特权位。禁止安装钩子。依赖使用预审锁定的离线包。
3. 从实际包生成预览，显示来源、版本、权限差异和目标账号。把确认绑定到包摘要、账号和权限集。更新新增权限或扩大网络范围必须重新确认，未同意继续使用旧版。备份数据，原子切换只读版本目录，健康检查失败时回滚版本和数据。卸载先撤销授权、停止进程、移除导航，再按管理员选择保留或清理数据。

## 进程与权限边界

每个插件一个独立非 root 进程和专属 UID。由受限管理服务使用固定 systemd 模板启动，面板只提交已验证的插件标识。插件不可写 unit、运行时和代码。使用最小只读根文件系统，仅挂载运行依赖、自身代码、限额数据目录及专属 IPC 套接字。启用 NoNewPrivileges、ProtectSystem=strict、PrivateTmp、PrivateDevices，清空能力集。禁止读取面板、QQ 数据及其他插件目录。建议初始 MemoryMax=256M、CPUQuota=50%、TasksMax=32，异常退出按退避重启，五分钟三次失败后停机并显示脱敏日志。配置由面板持有，持久数据按插件和账号分区，同进程内账号之间没有强隔离。

**非 root 进程仍能访问网络。** 默认使用 PrivateNetwork=yes 和 RestrictAddressFamilies=AF_UNIX，禁止创建其他网络命名空间、继承网络描述符或接触宿主代理及管理套接字。授权网络访问后仍只允许经独立代理按域名、协议、地址范围、流量配额出站。代理逐跳校验解析结果并绑定实际目标。隔离能力不可用时拒绝启动。面板默认 8080，账号沿用 3100 起步、步长 10 的 HTTP、WS、Milky 分配规则。插件 IPC 使用 Unix 域套接字，不分配 TCP 监听端口。

| 权限 | 强制检查位置 |
| --- | --- |
| message.receive、member.join | 分发器只投递已订阅且获准的消息、入群事件 |
| message.send | 动作代理校验账号、目标、内容长度和频率 |
| member.read | 只返回授权群的必要成员字段 |
| member.manage | 校验群范围、机器人角色、动作和时长，记录审计 |
| network.request | 出站代理核对授权目的地及请求限额 |
| panel.page | 页面注册器校验入口和启用状态，桥接调用另行鉴权 |

由宿主根据套接字对端身份绑定插件，每次投递与调用均检查总开关、账号授权及当前权限。撤销时清空相应待处理队列。SDK 只封装协议，插件无法直接取得账号连接凭据。

## 事件和 SDK

面板按账号维护 OneBot 11 或 Milky 适配器，按事件类型选择一个主来源。校验连接身份，将消息段、群号、发送者和时间规范化为统一事件，账号取自已认证连接，编号保留为字符串。按账号和事件标识去重，忽略自身回声。过滤后进入每插件有界队列，同账号顺序投递，设超时、背压和丢弃计数。插件通过带请求编号的 IPC 调用回复，代理复核授权后由原账号适配器转换为具体协议动作并返回结果。

```js
import { bot } from '@dsbot/sdk'
bot.on('message.group', async (event, ctx) => {
  if (event.text === '你好') await ctx.reply('你好呀！')
})
await bot.run()
```

```python
from dsbot_sdk import bot

@bot.on("message.group")
async def greet(event, ctx):
    if event.text == "你好":
        await ctx.reply("你好呀！")

bot.run()
```

## 子页面

只为启用的插件注册 `#/extensions/<插件标识>/<页面标识>`。当前部署通过 IP 和纯 HTTP 访问，默认由面板同一 HTTP 服务在 `/plugin-pages/<插件标识>/<版本>/<页面标识>/` 提供审核过的静态页面。仅允许清单列出的页面，拒绝目录遍历、重定向和回退到面板路由。iframe 仅设置 `sandbox="allow-scripts"`，保留不透明源，禁止同源、表单、弹窗、下载和顶层跳转。

- 会话 Cookie 限定为 `Path=/api/`，不设 Domain，设置 `HttpOnly; SameSite=Strict`，迁移时清除旧的根路径 Cookie。纯 HTTP 下不能依赖 Secure，启用 HTTPS 后加上 Secure。沙箱无法阻止初始导航携带匹配的 Cookie，专用路径在进入会话中间件前丢弃 Cookie 和 Authorization，禁止返回 Set-Cookie，页面不含用户数据或令牌。Cookie 路径不能隔离脚本，API 仍须鉴权、校验请求来源和防跨站请求令牌，拒绝向 `Origin: null` 开放跨域访问。
- 面板 CSP 使用 `frame-src 'self'`。插件页面由服务端打包为单页，脚本和样式按审核后的固定内容计算哈希，响应头下发 `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'sha256-脚本摘要'; style-src 'sha256-样式摘要'; img-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`。摘要替换为各内联块的 SHA-256 Base64 值。即使直接打开页面也执行响应头沙箱。另设 `X-Content-Type-Options: nosniff` 和 `Referrer-Policy: no-referrer`。
- 纯 HTTP 无法防止链路窃听或篡改，部署限于可信网络。有独立域名时可选用无会话资源域，将面板的 frame-src 和插件的 frame-ancestors 分别限定为资源域和面板的确切源，保留沙箱和其余限制。

README 过滤 HTML，截图由受控资源服务提供。

沙箱来源可能为 `null`。宿主检查 postMessage 的 source 是否为登记的 contentWindow，握手时绑定一次性随机值和 MessageChannel。必要的通配目标仅用于初始握手，不携带业务数据。随后通过专属通道传递白名单主题变量、语言、受限统计结果和高度变化。双方校验消息类型、大小、会话和请求编号。服务端再次核对管理员权限、插件及账号范围。页面跳转、停用或卸载时销毁通道和 iframe。
