# 配置、运维与安全

[← 返回首页](../README.md)

## 安装注意事项

目标环境为 Ubuntu 24.04 x86-64、systemd、Python 3.12 以上（AI 对话插件）和 Node.js 24（`/opt/node24/bin/node`）。开发与测试可使用 Node.js 22.4 以上。面板通过 Napuketto 连接 QQ，Napuketto 需要另外安装。

每个账号一个 systemd 实例（`napuketto@<QQ>.service`）。面板通过 OneBot 11（HTTP + 正向 WebSocket）和 Milky 与账号通信。插件运行在独立的非 root 进程中（`dsbot-plugin@<id>.service`）。

省略参数时监听 `0.0.0.0:8080`。不要把明文 HTTP 直接暴露到公网，建议只监听回环地址，通过 SSH 隧道或 HTTPS 反向代理访问。HTTPS 部署可在 `sudo systemctl edit dsbot-panel` 中加入：

```ini
[Service]
Environment=DSBOT_SECURE_COOKIE=1
```

## 配置

面板通过环境变量配置，安装脚本会把监听地址和端口写入 `/etc/dsbot-panel/panel.env`。可用变量见 [`.env.example`](../.env.example)。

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
4. 配置 AI 对话：在插件页面「API 与模型」填写接口地址、模型名和密钥；在「人设与防风控」填写提示词，可参考 [`examples/prompt-example.md`](../examples/prompt-example.md)；在「知识库」导入文档，可参考 [`examples/kb/`](../examples/kb/)。

AI 对话的接口地址、密钥和提示词都在面板中配置并保存在插件状态目录，不通过环境变量设置。

## 安全说明
- 仅管理员登录。密码使用随机盐和 scrypt 保存，登录失败按来源 IP 限流。
- 面板数据目录保存管理员信息、含接口令牌的账号配置和消息缓存；AI 对话插件的状态目录以明文保存模型密钥。请限制目录权限并加密备份。
- 日志和登录二维码可能包含敏感信息，请勿公开分享。


## 更多文档

- [插件系统、事件与 RPC 接口](PLUGINS-DESIGN.md)
- [JavaScript SDK](../sdk/js/README.md)
- [Python SDK](../sdk/python/README.md)
- [AI 对话插件说明](../bundled-plugins/ai-chat/README.md)
- [Napuketto 开源 stub 与图片补丁](../napuketto/README.md)
