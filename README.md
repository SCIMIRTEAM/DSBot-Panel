# DSBot-Panel

DSBot-Panel 是一个自托管的 QQ 机器人管理面板，用来在一台 Linux 服务器上管理多个 QQ 账号，并通过插件扩展机器人功能和面板页面。面板后端使用 Node.js 内置模块，插件 SDK 使用 Node.js 和 Python 标准库，面板本身不需要安装 npm 依赖。

> 本项目与腾讯 QQ 官方无关。使用第三方 QQ 协议实现存在账号风控风险，请自行评估并遵守相关服务条款。

## 功能

### 多 QQ 账号管理
- 通过 [Napuketto](https://github.com/NapukettoDev/Napuketto) 接入 QQ，每个账号一个 systemd 实例（`napuketto@<QQ>.service`），面板通过 OneBot 11（HTTP + 正向 WebSocket）和 Milky 与账号通信。
- 扫码登录、启动 / 停止 / 重启、日志查看（journalctl）、接口配置（监听地址、令牌、上报地址）、联系人、消息收发、备注。
- 版本页检查 Napuketto 与 Linux QQ 的可用版本，支持升级、加载校验和失败回滚。
- 自带一个干净、可审计的开源 stub 替代 Napuketto 随包分发的闭源 stub，见 [`napuketto/`](napuketto/README.md)。

### 插件系统
- 支持 **JavaScript（Node.js）** 和 **Python** 两种运行时插件。
- 插件分为机器人功能插件（处理消息 / 通知）和面板扩展（在面板中提供页面），一个插件可以同时是两者。
- 安装来源：**上传 zip**、**GitHub 仓库地址**、**插件市场**（管理员配置的 HTTPS JSON 索引）。安装前展示清单、权限和来源，需管理员确认。
- 每个插件独立的非 root 进程（systemd 模板 `dsbot-plugin@<id>.service`，DynamicUser），通过本地套接字与面板通信。
- 插件可**按 QQ 账号**单独启用。
- 内置插件：
  - `ai-chat`：AI 对话（见下）
  - `keyword-reply`：关键词自动回复（JavaScript）
  - `group-welcome`：入群欢迎（Python）
  - `group-stats`：群消息统计与面板统计页（Python）
- 插件开发文档见 [`docs/PLUGINS-DESIGN.md`](docs/PLUGINS-DESIGN.md)、[`sdk/js`](sdk/js/README.md) 和 [`sdk/python`](sdk/python/README.md)。

### AI 对话插件（ai-chat）
- 兼容所有 **OpenAI 格式**（Chat Completions）的接口，可配置多个提供商按顺序容灾；若某提供商返回的输入 token 异常偏高（疑似被注入隐藏提示词），自动切换到下一个。
- **由 AI 自己判断**是否需要回复，以及回复是否符合人设；可选用单独的便宜判断模型，否则使用主模型。
- **私聊与群聊分开设置**：开关、冷却、限流、记忆条数、分段等。群聊触发方式可按群配置：所有消息都交给 AI 判断 / 被 @ 或叫到名字必回、其余按概率抽样 / 只在被 @ 或叫到名字时回复。
- **全局提示词（人设）**、**知识库**和**记忆**（默认约 30 条）。群聊记忆为群内最近的共享消息加上该发言人最近的几条消息。
- 知识库默认使用中文关键词检索（BM25），配置了 embeddings 接口后可使用**向量检索**。
- **连续消息合并**：同一用户短时间内连发多条消息时，等待短暂静默后合并为一次判断和回复。
- **分段发送**：由 AI 决定把回复拆成几条消息发送，私聊和群聊可分别设置上限。
- **图片识别**：把收到的图片压缩后交给支持图片的模型。需要 Pillow（可选），并且 QQ 接入端需要能把图片交给插件；原版 Napuketto 1.0.1 的 OneBot 11 适配器不会主动下载收到的图片，可选用 [`napuketto/patches`](napuketto/README.md) 中的补丁。
- 防风控：回复延迟、模拟打字间隔、刷屏检测、黑白名单、每分钟回复上限。
- 面板内提供在线测试、决策日志和记忆清理。

## 目录结构

```
server/            面板后端（Node.js）
public/            面板前端
sdk/               插件 SDK（js / python）
bundled-plugins/   内置插件
helper/            特权辅助脚本（由 sudo 调用）
systemd/           systemd 单元与账号启动脚本
sudoers/           面板用户的 sudo 规则
tests/             测试
examples/          示例提示词、示例知识库和配置示例
napuketto/         开源 stub 与 OneBot 11 图片补丁（可选）
docs/              设计文档
```

## 安装

### 环境要求
- Ubuntu 24.04 x86-64、systemd
- Node.js 24（默认路径 `/opt/node24/bin/node`）
- Python 3.12 以上（AI 对话插件）
- sudo、curl、binutils、util-linux
- 已安装的 Napuketto（`/opt/napuketto`，@napuketto/cli）和 Linux QQ 文件，以及 stub（`/opt/napuketto/stub/libnapuketto_stub.so`）

安装脚本不分发 QQ、Napuketto 或 stub。Napuketto 的安装请参考其官方文档；stub 可以自行构建 [`napuketto/stub`](napuketto/README.md)。

### 快速开始

```bash
git clone https://github.com/SCIMIRTEAM/DSBot-Panel.git
cd DSBot-Panel
sudo ./install.sh --bind 127.0.0.1 --port 8080 --init-password-file /root/dsbot-panel.initial
sudo cat /root/dsbot-panel.initial
curl -fsS http://127.0.0.1:8080/api/health
```

然后通过 SSH 隧道访问 `http://127.0.0.1:8080`，用初始密码登录并立即修改密码，之后删除初始密码文件。

省略参数时监听 `0.0.0.0:8080`。不要把明文 HTTP 直接暴露到公网，建议只监听回环地址，通过 SSH 隧道或 HTTPS 反向代理访问。HTTPS 部署可在 `sudo systemctl edit dsbot-panel` 中加入：

```ini
[Service]
Environment=DSBOT_SECURE_COOKIE=1
```

## 配置

面板通过环境变量配置，安装脚本会把监听地址和端口写入 `/etc/dsbot-panel/panel.env`。可用变量见 [`.env.example`](.env.example)。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DSBOT_PORT` | `8080` | 监听端口 |
| `DSBOT_BIND` | `0.0.0.0` | 监听地址 |
| `DSBOT_DATA_DIR` | `/var/lib/dsbot-panel` | 面板数据目录 |
| `DSBOT_NAPUKETTO_DATA_DIR` | `/var/lib/napuketto` | Napuketto 数据目录 |
| `DSBOT_SECURE_COOKIE` | 未设置 | 设为 `1` 时 Cookie 仅通过 HTTPS 发送 |

使用步骤：
1. 在「账号」中添加 QQ 号，启动后扫码登录。
2. 在「接口配置」确认 OneBot 11 / Milky 的监听地址和令牌。
3. 在「插件」中安装或启用插件，并选择允许使用该插件的 QQ 账号。
4. 配置 AI 对话：在插件页面「API 与模型」填写接口地址、模型名和密钥；在「人设与防风控」填写提示词，可参考 [`examples/prompt-example.md`](examples/prompt-example.md)；在「知识库」导入文档，可参考 [`examples/kb/`](examples/kb/)。

AI 对话的接口地址、密钥和提示词都在面板中配置并保存在插件状态目录，不通过环境变量设置。

## 安全说明
- 仅管理员登录。密码使用随机盐和 scrypt 保存，登录失败按来源 IP 限流。
- 面板数据目录保存管理员信息、含接口令牌的账号配置和消息缓存；AI 对话插件的状态目录以明文保存模型密钥。请限制目录权限并加密备份。
- 日志和登录二维码可能包含敏感信息，请勿公开分享。

## 开发与测试

```bash
find public server tests -name '*.js' -exec node --check {} \;
python3 -m py_compile helper/dsbot-panel-helper
bash -n install.sh
node --test tests/*.test.js
python3 -m unittest discover -s tests -p 'test_*.py' -v
python3 tests/helper_checks.py
```

测试使用临时目录、模拟的 OpenAI 接口和替身 helper，不需要真实 QQ 账号、服务器或密钥。真实的 systemd 安装、扫码登录和组件升级需要在测试主机上人工验证。

## English

DSBot-Panel is a self-hosted web panel for managing multiple QQ bot accounts on one Linux server. It connects to QQ through Napuketto (OneBot 11 and Milky) and provides QR-code login, service control, logs, API settings, contacts, messaging and version checks.

It includes a plugin system for JavaScript and Python plugins, covering both bot functions and panel pages. Plugins can be installed from a zip upload, a GitHub URL or a plugin market, and enabled per QQ account. The bundled `ai-chat` plugin works with any OpenAI-compatible API, lets the model decide whether to reply and whether a reply fits the persona, and has separate private/group settings, a global prompt, a keyword or vector knowledge base, conversation memory, merging of consecutive messages, AI-decided message splitting and image recognition.

Quick start (Ubuntu 24.04, Node.js 24, Napuketto preinstalled):

```bash
sudo ./install.sh --bind 127.0.0.1 --port 8080
sudo cat /root/dsbot-panel.initial   # initial admin password
```

Tests: `node --test tests/*.test.js` and `python3 -m unittest discover -s tests -p 'test_*.py'`.

## 许可

[MIT](LICENSE)。`napuketto/` 中的补丁基于 MIT 许可的 Napuketto，版权归 Napuketto 作者所有，详见 [`napuketto/LICENSE.napuketto`](napuketto/LICENSE.napuketto)。
