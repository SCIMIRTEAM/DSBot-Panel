<div align="center">

# DSBot-Panel

**在自己的服务器上，用一个网页管理多个 QQ 机器人账号。**

<a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="License: MIT"></a> <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.4-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.4"></a> <img src="https://img.shields.io/badge/Python-3.12%2B-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.12+"> <img src="https://img.shields.io/badge/OneBot-11-0ea5e9?style=for-the-badge" alt="OneBot 11">

<a href="#快速开始">快速开始</a> · <a href="#插件">插件</a> · <a href="#运行原理">运行原理</a> · <a href="#文档">文档</a> · <a href="#english">English</a>

</div>

---

## 这是什么？

**DSBot-Panel 是一个免费开源的 QQ 机器人管理后台。** 把它装在 Linux 服务器上，打开浏览器就能扫码登录 QQ、查看消息、管理账号，电脑和手机都可以用。

适合需要同时管理多个 QQ 机器人账号的团队和开发者。

- **一个网页管多个 QQ**：扫码登录、启动和停止账号、查看日志，还能在网页上直接收发消息。
- **插件扩展**：支持 JavaScript 和 Python 插件，可以按 QQ 账号单独启用，插件之间相互隔离运行。
- **自己掌控数据**：面板和消息记录都保存在你自己的服务器上。

## 快速开始

**中文一键安装（推荐，国内镜像）：** 在服务器上以 root 或 sudo 运行下面这一条命令。脚本会用中文一步步引导你选择，并默认装好面板运行所需的全部底层：Node.js 24、Napuketto、开源 stub、入站图片补丁和最新 Linux QQ，同时配置好 systemd 服务。安装完成后打开面板，添加 QQ 号并扫码登录即可。不会安装任何插件。

```bash
( curl -fsSL -o /tmp/dsbot-install-cn.sh https://gh-proxy.com/https://raw.githubusercontent.com/SCIMIRTEAM/DSBot-Panel/main/install-cn.sh || curl -fsSL -o /tmp/dsbot-install-cn.sh https://ghproxy.net/https://raw.githubusercontent.com/SCIMIRTEAM/DSBot-Panel/main/install-cn.sh || curl -fsSL -o /tmp/dsbot-install-cn.sh https://cdn.jsdelivr.net/gh/SCIMIRTEAM/DSBot-Panel@main/install-cn.sh ) && sudo bash /tmp/dsbot-install-cn.sh
```

支持 Ubuntu 20.04 至 24.04、Debian 11 至 12，以及 Rocky Linux、AlmaLinux、CentOS Stream 9 等 RHEL 系系统，x86-64 和 arm64。选项、升级和卸载方法见[中文一键安装说明](docs/INSTALL-CN.md)。

**手动安装：** 如果你已经自行装好底层，也可以按下面的步骤只安装面板。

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

5. **按需安装插件：** 在「插件管理」中上传 ZIP 插件包或填写 GitHub 仓库地址，安装后选择要使用该插件的 QQ 账号。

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

## 插件

面板默认不安装任何插件，插件需要单独安装；开发方法见[插件开发文档](docs/PLUGINS-DESIGN.md)。

## 运行原理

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

## 文档

| 文档 | 内容 |
| --- | --- |
| [中文一键安装](docs/INSTALL-CN.md) | 国内镜像一键安装、升级、卸载和选项说明 |
| [配置、运维与安全](docs/CONFIGURATION.md) | 环境变量、HTTPS、使用步骤和安全注意事项 |
| [环境变量示例](.env.example) | 面板环境变量模板 |
| [插件系统与接口](docs/PLUGINS-DESIGN.md) | 插件清单、权限、事件和 RPC 接口 |
| [插件安装与市场](docs/PLUGIN-INSTALL.md) | ZIP、GitHub 地址安装和市场源配置 |
| [Napuketto 相关组件](napuketto/README.md) | 开源 stub 和图片补丁 |

## 开发与测试

面板只使用 Node.js 内置模块，不需要为面板安装 npm 依赖。开发时需要 Node.js 22.4 以上或 Node.js 24。

```bash
find public server tests -name '*.js' -exec node --check {} \;
python3 -m py_compile helper/dsbot-panel-helper
bash -n install.sh
bash -n install-cn.sh
node --test tests/*.test.js
python3 tests/helper_checks.py
```

测试使用临时目录和模拟接口，不需要真实 QQ 账号、服务器或密钥。

<details>
<summary>目录结构</summary>

```text
server/            面板后端（Node.js）
public/            面板网页
sdk/               插件 SDK（JavaScript / Python）
helper/            特权辅助脚本（由 sudo 调用）
systemd/           systemd 服务配置
sudoers/           面板用户的 sudo 规则
tests/             测试
napuketto/         开源 stub 与图片补丁
docs/              文档与流程图
```

</details>

## 参与贡献

欢迎提交 [Issue](https://github.com/SCIMIRTEAM/DSBot-Panel/issues) 反馈问题或提出建议，也欢迎提交 [Pull Request](https://github.com/SCIMIRTEAM/DSBot-Panel/pulls)。提交前请运行上面的测试。如果这个项目对你有帮助，点个 Star 就是最大的支持。

## 许可

[MIT](LICENSE)。`napuketto/` 中的补丁基于 MIT 许可的 Napuketto，详见 [`napuketto/LICENSE.napuketto`](napuketto/LICENSE.napuketto)。

> 本项目与腾讯 QQ 官方无关。使用第三方方式接入 QQ 存在账号风控风险，请自行评估并遵守相关服务条款。

---

## English

**DSBot-Panel** is a free, open-source, self-hosted web panel for managing multiple QQ bots on a Linux server. It connects to QQ through Napuketto (OneBot 11) and supports JavaScript and Python plugins, which can be installed from a ZIP file, a GitHub repository or a plugin market and enabled per QQ account. No plugins are installed by default; each plugin is installed separately.

Quick start on Ubuntu 24.04 with Node.js 24 and Napuketto already installed:

```bash
git clone https://github.com/SCIMIRTEAM/DSBot-Panel.git
cd DSBot-Panel
make -C napuketto/stub
sudo install -D -m 0755 napuketto/stub/libnapuketto_stub.so /opt/napuketto/stub/libnapuketto_stub.so
sudo ./install.sh --bind 127.0.0.1 --port 8080
sudo cat /root/dsbot-panel.initial   # initial admin password
```
