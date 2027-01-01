import json
import os
import signal
import socket
import sys
import threading
import time
import uuid


class DSBotPlugin:
    def __init__(self):
        self._events = {}
        self._config_handler = self._query_handler = None
        self._lock = threading.Lock()
        self._pending = {}
        self._socket = None
        self._stop = threading.Event()

    @property
    def state_dir(self):
        return os.getenv("STATE_DIRECTORY") or "/tmp"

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

    def call(self, method, params=None, timeout=15):
        key = str(uuid.uuid4())
        done, reply = threading.Event(), {}
        with self._lock:
            self._pending[key] = done, reply
        try:
            self._send(dict(type="call", id=key, method=method, params=params or {}))
            if not done.wait(timeout):
                raise TimeoutError(method)
            if not reply.get("ok"):
                raise RuntimeError(reply.get("error", "插件连接断开"))
            return reply.get("result")
        finally:
            with self._lock:
                self._pending.pop(key, None)

    def get_config(self):
        return self.call("get_config")

    def get_accounts(self):
        return self.call("get_accounts")

    def send_group_message(self, qq, group_id, message):
        return self.call("send_group_msg", dict(qq=qq, group_id=group_id, message=message))

    def send_private_message(self, qq, user_id, message):
        return self.call("send_private_msg", dict(qq=qq, user_id=user_id, message=message))

    def get_group_list(self, qq, timeout=15):
        return self.call("get_group_list", dict(qq=qq), timeout)

    def get_group_member_list(self, qq, group_id):
        return self.call("get_group_member_list", dict(qq=qq, group_id=group_id))

    def get_friend_list(self, qq):
        return self.call("get_friend_list", dict(qq=qq))

    def _dispatch(self, msg):
        if msg["type"] == "event":
            event = msg["event"]
            if event["type"] == "config.updated":
                if self._config_handler:
                    self._config_handler(event["config"])
            elif handler := self._events.get(event["type"]):
                handler(event)
        elif msg["type"] == "request":
            try:
                if msg["method"] != "page.query" or not self._query_handler:
                    raise ValueError("不支持的请求")
                params = msg["params"]
                result = self._query_handler(params["action"], params.get("params", {}))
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
