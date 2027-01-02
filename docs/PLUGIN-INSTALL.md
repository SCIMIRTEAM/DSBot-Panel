# 插件安装与市场

[返回首页](../README.md)

DSBot-Panel 默认不安装任何插件，也不随面板分发插件源码。插件由管理员按需安装。升级面板会删除旧版留下的 `/opt/dsbot-panel/bundled-plugins` 源码目录，但会保留管理员已经安装到 `/opt/dsbot-panel/plugins` 的插件及其数据。

<p align="center">
  <img src="images/plugin-install.svg" alt="插件安装流程：从 ZIP、GitHub 或插件市场获取插件，校验清单和权限，安装后按 QQ 账号启用">
</p>

[流程图 Mermaid 源码](diagrams/plugin-install.mmd)

## 上传 ZIP

在「插件管理」点击「安装插件」，选择「上传 zip」。压缩包根目录（或唯一的顶层目录）必须包含 `manifest.json`。面板会显示插件来源和权限，管理员确认后才会安装。

## 通过 GitHub 地址安装

在「安装插件」中选择「GitHub 地址」，填写公开仓库地址：

- `https://github.com/owner/repo`：使用默认分支 `main`，不存在时尝试 `master`。
- `https://github.com/owner/repo/tree/分支或标签`
- `https://github.com/owner/repo/releases/tag/标签`

也可以填写以 .git 结尾的地址或 owner/repo，或直接粘贴仓库文件页面的地址。地址有问题时，面板会说明具体原因。

仓库根目录必须包含 `manifest.json`。安装后可在插件设置中选择允许使用该插件的 QQ 账号。

### 国内镜像加速

面板下载插件时依次尝试以下地址，前一个失败后自动换下一个：

1. GitHub 直连：`https://codeload.github.com/owner/repo/zip/...`
2. `https://gh-proxy.com/` 加上述 codeload 地址
3. `https://ghproxy.net/` 加上述 codeload 地址。ghproxy.net 目前不支持 codeload 地址，因此如果这一步失败，面板会再通过 ghproxy.net 下载同一个仓库的 `github.com/owner/repo/archive/....zip`

以下地址也可以直接填入「GitHub 地址」，面板会从中识别出仓库和版本：

- `https://gh-proxy.com/https://github.com/owner/repo`
- `https://ghproxy.net/https://github.com/owner/repo`
- 上述镜像前缀加 ZIP 地址，例如 `https://gh-proxy.com/https://github.com/owner/repo/archive/refs/heads/main.zip`
- `https://cdn.jsdelivr.net/gh/owner/repo` 或 `https://cdn.jsdelivr.net/gh/owner/repo@version/manifest.json`

除 GitHub 原有域名外，面板只允许 gh-proxy.com、ghproxy.net 和 cdn.jsdelivr.net，重定向也受同样限制。镜像由第三方提供，安装前请检查插件内容和权限。

配置方式：在 `/etc/dsbot-panel/panel.env` 中设置 `DSBOT_PLUGIN_GITHUB_MIRRORS`，然后运行 `sudo systemctl restart dsbot-panel`。

| 值 | 下载顺序 |
| --- | --- |
| 未设置 | GitHub 直连、gh-proxy.com、ghproxy.net |
| `ghproxy.net` | GitHub 直连、ghproxy.net |
| `gh-proxy.com,ghproxy.net,direct` | gh-proxy.com、ghproxy.net、GitHub 直连（国内服务器优先使用镜像） |
| `none` | 只使用 GitHub 直连 |

填写其他镜像地址会被拒绝。升级面板时会保留此设置。

## Python 插件依赖

Python 插件在根目录的 `requirements.txt` 中列出依赖，例如：

```text
pydantic>=2,<3
httpx[socks]
Pillow
```

也可以在 `manifest.json` 中使用 `pythonDependencies` 数组声明，例如 `"pythonDependencies": ["pydantic>=2,<3"]`。两处都声明时会合并安装。只支持 PyPI 包名、可选功能和版本范围，不支持本地路径、下载地址或 pip 选项。

安装或升级插件时，面板会以低权限用户运行 pip，把依赖安装到 `/opt/dsbot-panel/plugin-deps/插件ID`。优先使用 `/etc/pip.conf` 中配置的 pip 镜像，失败时依次尝试清华、阿里云和腾讯云镜像。没有预编译包的依赖需要编译工具。future-bot 的 pilk 仅用于 SILK 语音转换；面板会在需要时尝试安装编译环境。如果 pilk 仍无法安装，面板会安装其余依赖并显示提示，插件可以正常启动。卸载插件会同时删除它的依赖目录。

如果所有镜像都安装失败，而服务器的系统 Python 已经安装了所需依赖，面板会继续使用系统中的依赖；否则安装失败，并保留原来已安装的插件版本。

## 插件市场

默认没有配置市场源，市场页面为空。管理员可以在「设置」的「插件市场源」中填写自己的 HTTPS JSON 索引地址；清空并保存即可恢复为空市场。旧版本保存的 `builtin` 设置也会显示为空市场。

市场索引最大 1 MB，格式如下：

```json
{
  "version": 1,
  "plugins": [
    {
      "id": "example-plugin",
      "version": "1.0.0",
      "name": "示例插件",
      "author": "作者",
      "description": "插件说明",
      "downloadUrl": "https://example.com/example-plugin-1.0.0.zip",
      "sha256": "下载文件的 SHA-256（64 位十六进制）"
    }
  ]
}
```

每个条目的 `id`、`version` 必须与压缩包内的 `manifest.json` 一致。面板下载后会校验 SHA-256，校验失败则拒绝安装。市场地址必须使用 HTTPS，不能指向本机或内网地址。

ZIP 上传、GitHub 下载和市场下载的压缩包最大 10 MB，解压后最大 20 MB。插件格式见[插件开发文档](PLUGINS-DESIGN.md)。
