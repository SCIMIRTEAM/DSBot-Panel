<div align="center">

# 🐧 DSBot-Panel

**在自己的服务器上，用一个网页管理多个 QQ 机器人，装上插件就能让机器人自动聊天、回复和管理群消息。**

<a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="License: MIT"></a> <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.4-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.4"></a> <img src="https://img.shields.io/badge/Python-3.12%2B-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.12+"> <img src="https://img.shields.io/badge/OneBot-11-0ea5e9?style=for-the-badge" alt="OneBot 11"> <a href="https://github.com/NapukettoDev/Napuketto"><img src="https://img.shields.io/badge/Napuketto-QQ-6366f1?style=for-the-badge" alt="Napuketto"></a> <img src="https://img.shields.io/badge/Platform-Linux%20%2F%20Ubuntu-E95420?style=for-the-badge&logo=ubuntu&logoColor=white" alt="Platform: Linux / Ubuntu">

<a href="https://github.com/SCIMIRTEAM/DSBot-Panel/stargazers"><img src="https://img.shields.io/github/stars/SCIMIRTEAM/DSBot-Panel?style=for-the-badge&color=f59e0b" alt="GitHub stars"></a> <a href="https://github.com/SCIMIRTEAM/DSBot-Panel/commits/main"><img src="https://img.shields.io/github/last-commit/SCIMIRTEAM/DSBot-Panel?style=for-the-badge&color=14b8a6" alt="Last commit"></a> <a href="#-参与贡献"><img src="https://img.shields.io/badge/PRs-welcome-8b5cf6?style=for-the-badge" alt="PRs welcome"></a>

<a href="#-快速开始">快速开始</a> · <a href="#-插件">插件</a> · <a href="#-运行原理">运行原理</a> · <a href="#-文档">文档</a> · <a href="#english">English</a>

</div>

---

## ✨ 这是什么？

**DSBot-Panel 是一个免费开源的 QQ 机器人管理后台。** 把它装在 Linux 服务器上，打开浏览器就能扫码登录 QQ、查看消息、开关各种功能，电脑和手机都可以用。

适合想做自动客服的小团队、需要管理 QQ 群的群主，以及想自己写 QQ 机器人的开发者。

- 👥 **一个网页管多个 QQ**：扫码登录、启动和停止账号、查看日志，还能在网页上直接收发消息。
- 🤖 **AI 自动聊天**：可以接任何兼容 OpenAI 格式的 AI 模型，让机器人根据你提供的资料回答问题，还能看懂图片。
- 🧩 **想要什么功能就装插件**：比如关键词回复、新人进群欢迎、群消息统计，每个 QQ 账号可以单独选择启用哪些插件。
- 🛠️ **支持自己写插件**：用 JavaScript 或 Python 都能写，插件之间相互隔离运行。
- 🔒 **自己掌控数据**：面板和消息记录都保存在你自己的服务器上；使用 AI 功能时，相关消息会发送给你配置的 AI 服务。

## 🚀 快速开始

**准备环境：** Ubuntu 24.04（x86-64），安装 Node.js 24 到 `/opt/node24`、Python 3.12 或更高版本，并预先装好 [Napuketto](https://github.com/NapukettoDev/Napuketto) 和 Linux QQ。完整路径要求见下方「准备工作的详细要求」。

1. **下载并编译 stub**（面板要求的 QQ 辅助组件）：

   ```bash
   git clone https://github.com/SCIMIRTEAM/DSBot-Panel.git
   cd DSBot-Panel
   make -C napuketto/stub
   sudo install -D -m 0755 napuketto/stub/libnapuketto_stub.so /opt/napuketto/stub/libnapuketto_stub.so
   ```

2. **安装面板：**

   ```bash
   sudo ./install.sh --bind 127.0.0.1 --port 8080
   sudo cat /root/dsbot-panel.initial
   ```

3. **打开网页：** 在自己的电脑上建立 SSH 隧道，然后用浏览器访问 `http://127.0.0.1:8080`：

   ```bash
   ssh -L 8080:127.0.0.1:8080 用户名@你的服务器地址
   ```

   输入上一步看到的初始密码，登录后立即修改密码，并删除初始密码文件。

4. **登录 QQ：** 在「账号总览」添加 QQ 号，启动账号后用手机 QQ 扫码。

5. **启用插件：** 打开「插件市场」或「插件管理」，安装并启用插件，再选择要给哪个 QQ 账号使用。使用 AI 对话时，还需要在插件页面填写 AI 接口地址、模型名和密钥。

<sup>面板默认监听所有网络地址，所以上面的命令指定了 `127.0.0.1`。不要把未加密的 HTTP 面板直接开放到公网；需要外部访问时请使用 HTTPS 反向代理，见[配置文档](docs/CONFIGURATION.md)。</sup>

<details>
<summary>准备工作的详细要求</summary>

<a id="准备工作的详细要求"></a>

| 组件 | 要求 |
| --- | --- |
| 系统 | Ubuntu 24.04 x86-64、systemd |
| 运行环境 | Node.js 24，路径为 `/opt/node24/bin/node` 和 `/opt/node24/bin/npm`；Python 3.12 以上 |
| 工具 | sudo、curl、binutils、util-linux；编译 stub 需要 gcc 和 make |
| Napuketto | 安装在 `/opt/napuketto`，包含 `package.json`、`package-lock.json` 和 `@napuketto/cli` |
| QQ 文件 | `/etc/napuketto/qq.env` 中设置 `NAPUKETTO_QQ_FILES`，指向 Linux QQ 文件目录 |
| 用户 | 已有 `napuketto` 用户和同名组，拥有 `/var/lib/napuketto` |

安装脚本不分发 QQ 和 Napuketto。`/opt/napuketto` 和 `/opt/node24` 必须归 root 所有，其他用户不能写入。安装完成后可运行以下命令检查面板是否正常：

```bash
curl -fsS http://127.0.0.1:8080/api/health
```

</details>

## 🧩 插件

### 内置插件

| 插件 | 语言 | 作用 |
| --- | --- | --- |
| 🤖 [AI 对话](bundled-plugins/ai-chat/README.md) | Python | 用 AI 自动回复私聊和群聊，支持知识库、聊天记忆和图片识别 |
| 💬 [关键词自动回复](bundled-plugins/keyword-reply/README.md) | JavaScript | 消息命中关键词时自动回复 |
| 👋 [入群欢迎](bundled-plugins/group-welcome/README.md) | Python | 新成员加入群聊时自动发送欢迎语 |
| 📊 [群消息统计](bundled-plugins/group-stats/README.md) | Python | 统计群消息数量和活跃成员 |

### 扩展插件

| 插件 | 说明 |
| --- | --- |
| 🌟 [Future Bot](https://github.com/SCIMIRTEAM/future-bot) | 功能更丰富的 QQ 聊天插件，支持长期记忆、知识库、识图、画图、语音和定时提醒。在面板中通过 GitHub 地址安装。 |

### 自己开发插件

插件可以处理 QQ 消息，也可以给面板添加新页面。每个插件可以**按 QQ 账号**单独启用。插件支持文字、图片、语音、@、引用回复和表情等消息段，Python SDK 同时支持同步和异步回调。

- 📘 [插件系统说明：清单、权限、事件与接口](docs/PLUGINS-DESIGN.md)
- 🟨 [JavaScript SDK](sdk/js/README.md)
- 🟦 [Python SDK](sdk/python/README.md)

### 插件是怎样安装的

<p align="center">
  <img src="docs/images/plugin-install.svg" alt="插件安装流程：从 ZIP、GitHub 或插件市场获取插件，校验清单和权限，安装后按 QQ 账号启用">
</p>

<p align="center"><sub><a href="docs/diagrams/plugin-install.mmd">查看此图的 Mermaid 源码</a></sub></p>

## 🔄 运行原理

### 整体架构

QQ 通过 Napuketto 接入，面板负责把消息转给各个独立运行的插件，管理员在浏览器里管理一切。

<p align="center">
  <img src="docs/images/architecture.svg" alt="整体架构：QQ、Napuketto、DSBot-Panel 服务端、JS/Python 插件和管理员浏览器">
</p>

<p align="center"><sub><a href="docs/diagrams/architecture.mmd">查看此图的 Mermaid 源码</a></sub></p>

### 一条消息是怎样处理的

<p align="center">
  <img src="docs/images/message-flow.svg" alt="消息处理流程：QQ 消息转换为带消息段和引用消息的事件，分发给已启用插件，回复经过限流后发回 QQ">
</p>

<p align="center"><sub><a href="docs/diagrams/message-flow.mmd">查看此图的 Mermaid 源码</a></sub></p>

### AI 对话是怎样生成回复的

AI 对话插件会先把用户连续发送的几条消息合在一起，再由 AI 决定要不要回复，并参考知识库和之前的聊天内容生成回答。私聊和群聊可以分别设置，群聊默认关闭。

<p align="center">
  <img src="docs/images/ai-chat.svg" alt="AI 对话流程：合并消息、检索知识库、判断是否回复、生成回复、分段发送">
</p>

<p align="center"><sub><a href="docs/diagrams/ai-chat.mmd">查看此图的 Mermaid 源码</a></sub></p>

识别 QQ 发来的图片时，原版 Napuketto 1.0.1 需要加上可选的 [图片补丁](napuketto/README.md)。更多设置见 [AI 对话说明](bundled-plugins/ai-chat/README.md)、[示例提示词](examples/prompt-example.md) 和 [示例知识库](examples/kb/)。

## 📚 文档

| 文档 | 内容 |
| --- | --- |
| [配置、运维与安全](docs/CONFIGURATION.md) | 环境变量、HTTPS、使用步骤和安全注意事项 |
| [环境变量示例](.env.example) | 面板环境变量模板 |
| [插件系统与接口](docs/PLUGINS-DESIGN.md) | 插件清单、权限、事件和 RPC 接口 |
| [Napuketto 相关组件](napuketto/README.md) | 开源 stub 和图片补丁 |
| [AI 配置示例](examples/ai-chat-config.example.json) | AI 对话插件的配置字段示例 |

## 🧪 开发与测试

面板只使用 Node.js 内置模块，不需要为面板安装 npm 依赖。开发时需要 Node.js 22.4 以上或 Node.js 24。

```bash
find public server tests -name '*.js' -exec node --check {} \;
python3 -m py_compile helper/dsbot-panel-helper
bash -n install.sh
node --test tests/*.test.js
python3 -m unittest discover -s tests -p 'test_*.py' -v
python3 tests/helper_checks.py
```

测试使用临时目录和模拟接口，不需要真实 QQ 账号、服务器或密钥。

<details>
<summary>目录结构</summary>

```text
server/            面板后端（Node.js）
public/            面板网页
sdk/               插件 SDK（JavaScript / Python）
bundled-plugins/   内置插件
helper/            特权辅助脚本（由 sudo 调用）
systemd/           systemd 服务配置
sudoers/           面板用户的 sudo 规则
tests/             测试
examples/          示例提示词、知识库和配置
napuketto/         开源 stub 与图片补丁
docs/              文档与流程图
```

</details>

## 🤝 参与贡献

欢迎提交 [Issue](https://github.com/SCIMIRTEAM/DSBot-Panel/issues) 反馈问题或提出建议，也欢迎提交 [Pull Request](https://github.com/SCIMIRTEAM/DSBot-Panel/pulls)。提交前请运行上面的测试。如果这个项目对你有帮助，点个 ⭐ Star 就是最大的支持。

## 📄 许可

[MIT](LICENSE)。`napuketto/` 中的补丁基于 MIT 许可的 Napuketto，详见 [`napuketto/LICENSE.napuketto`](napuketto/LICENSE.napuketto)。

> 本项目与腾讯 QQ 官方无关。使用第三方方式接入 QQ 存在账号风控风险，请自行评估并遵守相关服务条款。

---

## English

**DSBot-Panel** is a free, open-source, self-hosted web panel for managing multiple QQ bots on a Linux server. It connects to QQ through Napuketto (OneBot 11) and supports JavaScript and Python plugins, which can be installed from a ZIP file, a GitHub repository or a plugin market and enabled per QQ account. The bundled AI chat plugin works with any OpenAI-compatible API.

Quick start on Ubuntu 24.04 with Node.js 24 and Napuketto already installed:

```bash
git clone https://github.com/SCIMIRTEAM/DSBot-Panel.git
cd DSBot-Panel
make -C napuketto/stub
sudo install -D -m 0755 napuketto/stub/libnapuketto_stub.so /opt/napuketto/stub/libnapuketto_stub.so
sudo ./install.sh --bind 127.0.0.1 --port 8080
sudo cat /root/dsbot-panel.initial   # initial admin password
```
