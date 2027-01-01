# Napuketto 相关组件

本目录包含 DSBot-Panel 配合 [Napuketto](https://github.com/NapukettoDev/Napuketto) 使用的两个可选组件。

Napuketto 的 npm 包（`@napuketto/cli`、`@napuketto/adapter` 等）声明为 **MIT** 许可，允许修改和再分发，条件是保留版权声明和许可声明。因此这里附上 Napuketto 的 MIT 许可证副本 [`LICENSE.napuketto`](LICENSE.napuketto)。本目录不包含 Napuketto 的完整源码或 QQ 本体。

## stub/：开源的 libnapuketto_stub.so

Napuketto 在 Linux 上通过 `native/prebuilt/linux-x64/libnapuketto_stub.so` 加载官方 QQ。`stub/` 是这个库的干净、可审计的开源替代实现，用 C 编写，只导出 QQ 同样导出的 3 个符号。构建方法和说明见 [`stub/README.md`](stub/README.md)。

```bash
cd napuketto/stub
make && make check
sudo install -m 0755 libnapuketto_stub.so /opt/napuketto/stub/libnapuketto_stub.so
```

## patches/：OneBot 11 入站图片补丁

`patches/napuketto-adapter-1.0.1-inbound-images.patch` 针对 `@napuketto/adapter` 1.0.1 的 `dist/onebot11-60ff15a7.mjs`。

原版适配器在收到图片消息时不会主动下载图片，插件只能看到没有地址的图片。补丁在转发消息事件之前，对没有本地文件的图片调用 QQ 的下载接口，等待下载完成后把图片复制到共享目录 `/var/lib/dsbot-shared/qq-images`，并把该路径写入图片元素，供 ai-chat 插件读取。共享目录中的图片 6 小时后清理，单张上限 20 MB。

应用方法（在 Napuketto 安装目录，例如 `/opt/napuketto`）：

```bash
cd /opt/napuketto
patch -p1 --dry-run < /path/to/DSBot-Panel/napuketto/patches/napuketto-adapter-1.0.1-inbound-images.patch
patch -p1 < /path/to/DSBot-Panel/napuketto/patches/napuketto-adapter-1.0.1-inbound-images.patch
sudo mkdir -p /var/lib/dsbot-shared/qq-images
sudo chown napuketto /var/lib/dsbot-shared/qq-images
sudo chmod 0755 /var/lib/dsbot-shared /var/lib/dsbot-shared/qq-images
# 然后重启各个 napuketto@<QQ> 服务
```

注意：
- 补丁只适用于 `@napuketto/adapter` 1.0.1 的这个构建文件，升级 Napuketto 会覆盖它，需要重新应用或确认新版本已支持。
- 应用前请备份原文件。
- 确认运行 Napuketto 的用户（默认 `napuketto`）能写入共享目录，并且运行插件的用户能读取其中的图片。
