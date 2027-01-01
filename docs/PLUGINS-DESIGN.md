# DSBot-Panel 插件系统规范

本文档与当前 `server/`、`sdk/`、`helper/` 及 `systemd/` 实现保持同步。

## 1. 架构与进程隔离
- 每个插件作为独立 systemd 模板服务 `dsbot-plugin@<plugin-id>.service` 运行，使用 `DynamicUser=yes`、`ProtectSystem=strict`、`PrivateTmp=yes`、`NoNewPrivileges=yes`。
- 插件专属持久化目录由 systemd `StateDirectory=dsbot-plugin-<plugin-id>` 提供，通过环境变量 `STATE_DIRECTORY` 暴露（Python SDK: `plugin.state_dir`；JS SDK: `ctx.stateDir`）。
- 默认资源上限：`MemoryMax=128M`、`CPUQuota=30%`、`TasksMax=32`，默认仅允许 `AF_UNIX`。
- `helper/dsbot-panel-helper` 在安装插件时根据 `manifest.json` 生成 `/etc/systemd/system/dsbot-plugin@<id>.service.d/override.conf`：
  - 声明 `network` 权限时开放 `AF_UNIX AF_INET AF_INET6`（支持 HTTP/HTTPS 与 SOCKS5 代理出站）。
  - 声明 `limits` 时覆写 `MemoryMax`（64–2048 MB）、`CPUQuota`（10–400%）、`TasksMax`（16–512）。
  - Python 运行时自动将 `/opt/dsbot-panel/sdk/python` 和 `/opt/dsbot-panel/plugin-libs` 注入 `PYTHONPATH`。为兼容旧部署，仍会加入 `/opt/dsbot-panel/ai-chat-libs`；新的依赖请安装到 `/opt/dsbot-panel/plugin-libs`。

## 2. Manifest (`manifest.json`)
必填字段：`id`（`^[a-z0-9][a-z0-9-]{1,39}$`）、`name`、`version`（semver）、`author`、`runtime`（`python` | `js` | `javascript`）、`entry`、`types`（`bot` / `panel`）、`configSchema`。

安装方式见[插件安装与市场](PLUGIN-INSTALL.md)。

可选字段：`description`、`events`、`permissions`、`pages`、`minPanelVersion`、`limits`、`syncPanelConfig`。

`syncPanelConfig` 可将插件页面的保存结果同步到面板的插件配置。插件页面调用指定的 `action` 后，面板从返回结果中读取 `fields` 指定的路径，校验后更新对应的配置项。例如：

```json
"syncPanelConfig": {
  "action": "save_config",
  "fields": { "showDetails": "display.showDetails" }
}
```

其中 `showDetails` 必须是 `configSchema.properties` 中声明的配置项。

### 权限（`permissions`）
| 权限 | 说明 | 敏感 |
|---|---|---|
| `message.send` | 发送群聊/私聊消息（纯文本或富媒体消息段）及 `set_input_status` | 是 |
| `group.read` | `get_group_list`、`get_group_member_list` | 否 |
| `friend.read` | `get_friend_list` | 否 |
| `media.read` | `get_image`、`get_record`、`get_msg` | 否 |
| `friend.manage` | `set_friend_add_request` | 是 |
| `network` | 开放 `AF_INET` / `AF_INET6` 网络访问（含 SOCKS 代理） | 是 |
| `panel.page` | 在面板侧边栏注册沙箱 iframe 子页面 | 否 |
| `storage` | 声明使用 `STATE_DIRECTORY` 本地持久化存储 | 否 |

### 资源与限流声明（`limits`）
```json
"limits": {
  "memoryMB": 512,
  "cpuQuota": 80,
  "tasksMax": 64,
  "rateLimit": { "burst": 10, "refillMs": 1000 }
}
```
- 未声明 `rateLimit` 时，默认每插件每账号突发 3 条、每 2000ms 补充 1 条。

## 3. 事件（`events`）
支持订阅的事件类型：
- `message.group` / `message.private`：包含 `selfId`, `time`, `groupId`, `userId`, `messageId`, `text`, `rawMessage`, `sender`，以及结构化消息段 `segments`（含 `text` / `image` / `record` / `at` / `reply` / `face` / `mface` 等）与解析后的引用消息 `reply`（含 `id`, `userId`, `sender`, `text`, `segments`）。
- `notice.group_increase` / `notice.group_decrease` / `notice.group_recall` / `notice.poke` / `notice.friend_add`。
- `request.friend`：包含 `selfId`, `time`, `userId`, `flag`, `comment`。
- `config.updated`：插件配置变更时自动下发。

## 4. IPC 协议与 RPC 方法
- 面板与插件通过 Unix Domain Socket（`/run/dsbot-panel/plugins/<id>.sock`）使用 NDJSON 通信，单条上限 16MB，首帧 `hello` 校验 `DSBOT_PLUGIN_TOKEN`。
- `page.query` 默认超时 30 秒。
- 可用 RPC：
  - `get_config` / `get_accounts`
  - `send_group_msg` / `send_private_msg`：`message` 支持 1–4000 字符纯文本或 1–50 个消息段数组（`text`、`image`、`record`、`at`、`reply`、`face`，媒体支持 `base64://`、`http(s)://`、`file://`）
  - `get_group_list` / `get_group_member_list` / `get_friend_list`
  - `get_record`（`file`, 可选 `out_format`）/ `get_image`（`file`）/ `get_msg`（`message_id`）
  - `set_input_status`（`user_id`, `event_type`，底层不支持时优雅降级返回 `{ ok: false, unsupported: true }`）
  - `set_friend_add_request`（`flag`, `approve`, 可选 `remark`）

## 5. SDK
- **Python SDK**（`sdk/python/dsbot_plugin.py`）：`DSBotPlugin(default_timeout=15)` 同时支持同步与异步（`async def`）事件/页面回调；提供 `acall` 与 `asend_group_message` 等全套异步包装方法及后台 `asyncio` 事件循环（`plugin.loop`）。
- **JS SDK**（`sdk/js/index.js`）：`createPlugin({ onStart, onEvent, onConfigChange, onPageQuery })`，`ctx` 暴露所有 RPC 方法并支持自定义超时。

## 6. 面板子页面（`panel.page`）
- 通过 `/plugin-pages/<plugin-id>/<page-id>` 提供，CSP 为 `sandbox allow-scripts; connect-src 'none'; img-src data:`（按内联 `<script>`/`<style>` SHA-256 哈希放行）。
- 页面通过 `postMessage({ type: 'dsbot:ready' })` 建立 `MessageChannel`，使用 `{ type: 'query', id, action, params }` 调用插件 `on_page_query`，并支持 `{ type: 'resize', height }` 自适应高度。
