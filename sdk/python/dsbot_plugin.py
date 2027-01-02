import asyncio
import inspect
import json
import os
import signal
import socket
import sys
import threading
import time
import uuid

# Ubuntu apport adds errors for systemd DynamicUser processes.
sys.excepthook = sys.__excepthook__


class DSBotPlugin:
    def __init__(self, default_timeout=15):
        self._events = {}
        self._config_handler = self._query_handler = None
        self._lock = threading.Lock()
        self._pending = {}
        self._socket = None
        self._stop = threading.Event()
        self.default_timeout = float(default_timeout)
        self._loop = None
        self._loop_thread = None

    @property
    def state_dir(self):
        return os.getenv("STATE_DIRECTORY") or "/tmp"

    @property
    def loop(self):
        if self._loop is None:
            with self._lock:
                if self._loop is None:
                    loop = asyncio.new_event_loop()
                    ready = threading.Event()

                    def _runner():
                        asyncio.set_event_loop(loop)
                        ready.set()
                        loop.run_forever()

                    t = threading.Thread(target=_runner, name="dsbot-asyncio", daemon=True)
                    t.start()
                    ready.wait()
                    self._loop = loop
                    self._loop_thread = t
        return self._loop

    def run_coro(self, coro, timeout=None):
        fut = asyncio.run_coroutine_threadsafe(coro, self.loop)
        return fut.result(timeout=timeout)

    def submit_coro(self, coro):
        fut = asyncio.run_coroutine_threadsafe(coro, self.loop)

        def _done(f):
            try:
                f.result()
            except Exception as exc:
                self.log("error", exc)

        fut.add_done_callback(_done)
        return fut

    def on(self, event_type):
        def register(fn):
            self._events[event_type] = fn
            return fn
        return register

    def on_config_change(self, fn):
        self._config_handler = fn
        return fn

    def on_page_query(self, fn):
        self._query_handler = fn
        return fn

    def log(self, level, msg):
        level = str(level).upper()
        stream = sys.stderr if level in ("WARN", "ERROR") else sys.stdout
        print(time.strftime("%Y-%m-%dT%H:%M:%S%z"), f"[{level}]",
              " ".join(str(msg).splitlines()), file=stream, flush=True)

    def _send(self, msg):
        data = (json.dumps(msg, ensure_ascii=False, allow_nan=False) + "\n").encode()
        with self._lock:
            if self._socket is None:
                raise ConnectionError("插件未连接")
            self._socket.sendall(data)

    def call(self, method, params=None, timeout=None):
        wait_s = self.default_timeout if timeout is None else timeout
        key = str(uuid.uuid4())
        done, reply = threading.Event(), {}
        with self._lock:
            self._pending[key] = done, reply
        try:
            self._send(dict(type="call", id=key, method=method, params=params or {}))
            if not done.wait(wait_s):
                raise TimeoutError(method)
            if not reply.get("ok"):
                raise RuntimeError(reply.get("error", "插件连接断开"))
            return reply.get("result")
        finally:
            with self._lock:
                self._pending.pop(key, None)

    async def acall(self, method, params=None, timeout=None):
        return await asyncio.to_thread(self.call, method, params, timeout)

    def get_config(self, timeout=None):
        return self.call("get_config", timeout=timeout)

    def get_accounts(self, timeout=None):
        return self.call("get_accounts", timeout=timeout)

    def send_group_message(self, qq, group_id, message, timeout=None):
        return self.call("send_group_msg", dict(qq=qq, group_id=group_id, message=message), timeout=timeout)

    def send_private_message(self, qq, user_id, message, timeout=None):
        return self.call("send_private_msg", dict(qq=qq, user_id=user_id, message=message), timeout=timeout)

    def get_group_list(self, qq, timeout=None):
        return self.call("get_group_list", dict(qq=qq), timeout=timeout)

    def get_group_member_list(self, qq, group_id, timeout=None):
        return self.call("get_group_member_list", dict(qq=qq, group_id=group_id), timeout=timeout)

    def get_friend_list(self, qq, timeout=None):
        return self.call("get_friend_list", dict(qq=qq), timeout=timeout)

    def get_record(self, qq, file, out_format=None, timeout=None):
        params = dict(qq=qq, file=file)
        if out_format:
            params["out_format"] = out_format
        return self.call("get_record", params, timeout=timeout)

    def get_image(self, qq, file, timeout=None):
        return self.call("get_image", dict(qq=qq, file=file), timeout=timeout)

    def get_msg(self, qq, message_id, timeout=None):
        return self.call("get_msg", dict(qq=qq, message_id=message_id), timeout=timeout)

    def set_input_status(self, qq, user_id, event_type=1, timeout=None):
        return self.call("set_input_status", dict(qq=qq, user_id=user_id, event_type=event_type), timeout=timeout)

    def set_friend_add_request(self, qq, flag, approve=True, remark="", timeout=None):
        params = dict(qq=qq, flag=flag, approve=bool(approve))
        if remark:
            params["remark"] = remark
        return self.call("set_friend_add_request", params, timeout=timeout)

    # Async convenience wrappers
    async def aget_config(self, timeout=None):
        return await self.acall("get_config", timeout=timeout)

    async def aget_accounts(self, timeout=None):
        return await self.acall("get_accounts", timeout=timeout)

    async def asend_group_message(self, qq, group_id, message, timeout=None):
        return await self.acall("send_group_msg", dict(qq=qq, group_id=group_id, message=message), timeout=timeout)

    async def asend_private_message(self, qq, user_id, message, timeout=None):
        return await self.acall("send_private_msg", dict(qq=qq, user_id=user_id, message=message), timeout=timeout)

    async def aget_group_list(self, qq, timeout=None):
        return await self.acall("get_group_list", dict(qq=qq), timeout=timeout)

    async def aget_group_member_list(self, qq, group_id, timeout=None):
        return await self.acall("get_group_member_list", dict(qq=qq, group_id=group_id), timeout=timeout)

    async def aget_friend_list(self, qq, timeout=None):
        return await self.acall("get_friend_list", dict(qq=qq), timeout=timeout)

    async def aget_record(self, qq, file, out_format=None, timeout=None):
        params = dict(qq=qq, file=file)
        if out_format:
            params["out_format"] = out_format
        return await self.acall("get_record", params, timeout=timeout)

    async def aget_image(self, qq, file, timeout=None):
        return await self.acall("get_image", dict(qq=qq, file=file), timeout=timeout)

    async def aget_msg(self, qq, message_id, timeout=None):
        return await self.acall("get_msg", dict(qq=qq, message_id=message_id), timeout=timeout)

    async def aset_input_status(self, qq, user_id, event_type=1, timeout=None):
        return await self.acall("set_input_status", dict(qq=qq, user_id=user_id, event_type=event_type), timeout=timeout)

    async def aset_friend_add_request(self, qq, flag, approve=True, remark="", timeout=None):
        params = dict(qq=qq, flag=flag, approve=bool(approve))
        if remark:
            params["remark"] = remark
        return await self.acall("set_friend_add_request", params, timeout=timeout)

    def _invoke(self, fn, *args, block=False):
        if inspect.iscoroutinefunction(fn):
            if block:
                return self.run_coro(fn(*args))
            self.submit_coro(fn(*args))
            return None
        res = fn(*args)
        if inspect.isawaitable(res):
            if block:
                return self.run_coro(res)
            self.submit_coro(res)
            return None
        return res

    def _dispatch(self, msg):
        if msg["type"] == "event":
            event = msg["event"]
            if event["type"] == "config.updated":
                if self._config_handler:
                    self._invoke(self._config_handler, event["config"])
            elif handler := self._events.get(event["type"]):
                self._invoke(handler, event)
        elif msg["type"] == "request":
            try:
                if msg["method"] != "page.query" or not self._query_handler:
                    raise ValueError("不支持的请求")
                params = msg["params"]
                result = self._invoke(self._query_handler, params["action"], params.get("params", {}), block=True)
                self._send(dict(type="reply", id=msg["id"], ok=True, result=result))
            except Exception as exc:
                self._send(dict(type="reply", id=msg["id"], ok=False, error=str(exc)))

    def _session(self, stream, sock):
        # Preserve event order while the reader completes nested RPCs.
        condition = threading.Condition()
        queue = []
        with self._lock:
            self._socket = sock

        def read():
            try:
                for line in stream:
                    msg = json.loads(line)
                    if msg["type"] == "reply":
                        with self._lock:
                            pending = self._pending.get(msg["id"])
                            if pending:
                                done, reply = pending
                                reply.update(msg)
                                done.set()
                    else:
                        with condition:
                            queue.append(msg)
                            condition.notify()
            except (OSError, ValueError, KeyError) as exc:
                self.log("warn", exc)
            finally:
                with self._lock:
                    self._socket = None
                    for done, _ in self._pending.values():
                        done.set()
                with condition:
                    queue.append(None)
                    condition.notify()

        threading.Thread(target=read, daemon=True).start()
        while not self._stop.is_set():
            with condition:
                condition.wait_for(lambda: queue)
                batch = queue[:]
                queue.clear()
            for msg in batch:
                if msg is None or self._stop.is_set():
                    return
                try:
                    self._dispatch(msg)
                except Exception as exc:
                    self.log("error", exc)

    def run(self):
        path = os.environ["DSBOT_PLUGIN_SOCK"]
        hello = dict(type="hello", token=os.environ["DSBOT_PLUGIN_TOKEN"])

        def stop(*_):
            self._stop.set()
            if self._loop is not None:
                try:
                    self._loop.call_soon_threadsafe(self._loop.stop)
                except Exception:
                    pass
            if sock is None:
                return
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        sock = None
        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGINT, stop)
            signal.signal(signal.SIGTERM, stop)
        delay = 1
        while not self._stop.is_set():
            try:
                with socket.socket(socket.AF_UNIX) as sock:
                    sock.connect(path)
                    sock.sendall((json.dumps(hello) + "\n").encode())
                    with sock.makefile("rb") as stream:
                        if json.loads(stream.readline())["type"] != "welcome":
                            raise ConnectionError("认证失败")
                        delay = 1
                        self._session(stream, sock)
            except (OSError, ValueError, KeyError) as exc:
                self.log("warn", exc)
            self._stop.wait(delay)
            delay = min(10, delay * 2)
