# DSBot Python SDK

使用 Python 3.12 标准库。把以下文件放在同一插件目录，运行时将 SDK 目录加入 `PYTHONPATH`。

**manifest.json**

```json
{
  "id": "hello-python", "name": "问候", "version": "1.0.0", "author": "示例",
  "runtime": "python", "entry": "main.py", "types": ["bot"],
  "events": ["message.group"], "permissions": ["message.send"]
}
```

**main.py**

```python
from dsbot_plugin import DSBotPlugin

plugin = DSBotPlugin()

@plugin.on("message.group")
def greet(event):
    if event["userId"] != event["selfId"] and event["text"] == "你好":
        plugin.send_group_message(event["selfId"], event["groupId"], "你好！")

plugin.run()
```

在面板授权账号并启用插件。面板注入连接参数，请勿记录令牌。`plugin.get_config()` 返回包含 `config` 和 `accounts` 的字典。用 `@plugin.on_config_change` 注册接收配置字典的函数，用 `@plugin.on_page_query` 注册接收 `action, params` 并返回可序列化数据的函数。

回调按顺序执行，可同步调用 `plugin.call(method, params, timeout=15)`，超时单位为秒。长时间等待请移到后台线程。用 `plugin.log("info", msg)` 写日志，持久化文件放在 `plugin.state_dir`。
