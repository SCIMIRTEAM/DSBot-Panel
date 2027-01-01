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

仓库根目录必须包含 `manifest.json`。安装后可在插件设置中选择允许使用该插件的 QQ 账号。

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
