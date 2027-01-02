# 中文一键安装

install-cn.sh 是 DSBot-Panel 的中文安装脚本。它用中文一步步引导选择，所有下载优先使用国内镜像，并默认装好面板运行所需的全部底层。安装完成后，只需要打开面板、添加 QQ 号并扫码登录。脚本不会安装任何插件。

## 一键安装

```bash
curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/SCIMIRTEAM/DSBot-Panel/main/install-cn.sh | sudo bash
```

如果上面的地址下载失败，可以换用备用地址：

```bash
curl -fsSL https://cdn.jsdelivr.net/gh/SCIMIRTEAM/DSBot-Panel@main/install-cn.sh | sudo bash
```

命令会依次尝试 gh-proxy.com、ghproxy.net 和 jsDelivr 下载脚本，然后以交互方式运行。请不要用管道把脚本直接交给 bash，否则无法读取你的选择。

## 默认安装的内容

| 内容 | 说明 |
| --- | --- |
| 系统依赖 | curl、编译工具、binutils，以及 Linux QQ 需要的图形和系统运行库 |
| Python | 系统 Python 低于 3.11 时，从 npmmirror 安装独立的 Python 3.12 到 /opt/dsbot-python，供面板辅助程序使用 |
| Node.js 24 | 从 npmmirror 下载二进制包到 /opt/node24，npm 源设为 npmmirror |
| 面板代码 | 优先通过 GitHub 加速镜像下载，失败时自动换下一个地址 |
| Napuketto | 安装最新的 @napuketto/cli。npmmirror 缺少对应版本时，自动改用腾讯云或华为云的 npm 镜像 |
| 开源 stub | 用仓库中的 stub 源码编译 libnapuketto_stub.so |
| 入站图片补丁 | 自动应用到 Napuketto |
| Linux QQ | 从腾讯 CDN 下载最新的 Linux QQ，校验后放到 Napuketto 需要的目录，并写入 /etc/napuketto/qq.env |
| 服务 | 面板服务 dsbot-panel，以及每个 QQ 账号使用的 napuketto@ 服务 |
| 共享目录 | /var/lib/dsbot-shared，用于面板和账号之间传递图片 |

已经自行安装 Napuketto 的用户，可以在交互过程中选择跳过，或使用 --skip-napuketto。

## 安装步骤

1. 检查系统、架构、权限、磁盘、内存和端口。
2. 测试国内软件源速度，选择镜像。修改前会备份原有软件源。
3. 安装系统依赖和 QQ 运行库。
4. 安装 Node.js 24。
5. 获取面板代码。
6. 安装 Napuketto、编译 stub、应用图片补丁、下载最新 Linux QQ。
7. 设置面板端口、监听地址、管理员密码和防火墙。
8. 安装面板并启动服务。
9. 检查面板和组件，显示结果。

每一步都会先说明要做什么。直接按回车表示接受方括号中的默认选项。

## 支持的系统

- Ubuntu 20.04、22.04、24.04
- Debian 11、12
- Rocky Linux、AlmaLinux、CentOS Stream 9，以及其他使用 dnf 的 RHEL 系系统
- 架构：x86-64 和 arm64
- 需要 systemd。Ubuntu 20.04 的 systemd 245 不支持 LoadCredential，脚本会自动安装兼容处理，扫码登录不受影响。

不支持的系统会给出提示。

## 常用选项

```bash
sudo bash install-cn.sh                 # 交互式安装
sudo bash install-cn.sh -y              # 非交互安装，使用默认值
sudo bash install-cn.sh --upgrade       # 升级，保留数据和配置
sudo bash install-cn.sh --reinstall     # 重新安装程序文件，保留数据和配置
sudo bash install-cn.sh --uninstall     # 卸载，默认保留数据
sudo bash install-cn.sh --uninstall --purge   # 卸载并删除数据
```

| 选项 | 说明 |
| --- | --- |
| --port 端口 | 面板端口，默认 8080 |
| --bind 地址 | 监听地址，默认 0.0.0.0 |
| --password-file 文件 | 从文件读取管理员密码，默认自动生成 |
| --mirror 镜像 | 系统软件源：aliyun、tuna、ustc、huawei 或 keep（保留现有软件源） |
| --pip-mirror 镜像 | pip 镜像：tuna 或 aliyun |
| --source 来源 | 面板代码来源：auto、local、proxy 或 github |
| --source-dir 目录 | 使用本地目录中的面板代码 |
| --github-proxy 前缀 | 指定 GitHub 加速前缀 |
| --skip-napuketto | 不安装 Napuketto 和 Linux QQ |
| --no-image-patch | 不应用入站图片补丁 |
| --open-firewall | 放行面板端口 |
| --no-firewall | 不修改防火墙 |

同样的设置也可以用环境变量指定：DSBOT_YES、DSBOT_MODE、DSBOT_PORT、DSBOT_BIND、DSBOT_ADMIN_PASSWORD、DSBOT_APT_MIRROR、DSBOT_PIP_MIRROR、DSBOT_SOURCE、DSBOT_REF、DSBOT_GITHUB_PROXY、DSBOT_INSTALL_NAPUKETTO、DSBOT_OPEN_FIREWALL、DSBOT_PURGE。

## 安装完成后

- 自动生成的管理员密码保存在 /root/dsbot-panel.initial。运行 sudo cat /root/dsbot-panel.initial 查看，登录后请立即修改密码并删除该文件。
- 安装日志在 /var/log/dsbot-panel-install.log。
- 修改过的软件源备份在 /var/backups/dsbot-panel-installer。
- 查看面板状态：systemctl status dsbot-panel
- 查看账号日志：journalctl -u napuketto@QQ号 -f

面板默认监听所有网络地址。不要把未加密的 HTTP 面板直接开放到公网，远程访问请使用 SSH 隧道或 HTTPS 反向代理，见[配置、运维与安全](CONFIGURATION.md)。

## 升级

### 从旧版本升级

旧版面板的「版本升级」只能更新 Napuketto 和 Linux QQ，不能更新面板本身。已经安装旧版本的服务器需要以 root 身份重新运行一次一键安装脚本：

```bash
curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/SCIMIRTEAM/DSBot-Panel/main/install-cn.sh -o /tmp/install-cn.sh && sudo bash /tmp/install-cn.sh -y --upgrade
```

升级会保留账号、配置和插件，并为已经安装的 Python 插件补装依赖、更新插件服务配置。

### 在面板中升级

更新到新版后，打开「版本升级」：

- 「检查面板更新」会优先从 gh-proxy.com 和 ghproxy.net 下载面板，失败时再尝试 GitHub。也可以通过 `DSBOT_PLUGIN_GITHUB_MIRRORS` 指定下载顺序。
- 面板升级前会备份程序文件，升级后自动重启。如果面板无法正常启动，会自动恢复旧版本。
- QQ 和 Napuketto 组件仍使用「检查更新」。npm 会在国内镜像之间自动切换，Linux QQ 直接从腾讯 CDN 下载并校验。
- 升级失败时，页面会显示失败步骤和原因。详细日志在 `/var/log/dsbot-panel-upgrade.log`。
