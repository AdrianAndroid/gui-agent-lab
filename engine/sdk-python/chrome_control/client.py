"""客户端实现：Unix socket + HMAC 握手 + 换行分隔 JSON-RPC。"""

from __future__ import annotations

import hmac
import hashlib
import json
import os
import socket
import time
import uuid
from typing import Any, Dict, List, Optional

__version__ = "0.1.0"

SNAPSHOT_MODES = ("ax", "dom", "screenshot")

DEFAULT_HOME = os.environ.get("CHROME_CONTROL_HOME") or os.path.join(os.path.expanduser("~"), ".chrome-control")


class ChromeControlError(Exception):
    """引擎返回的结构化错误（code/hint/detail 都保留）。"""

    def __init__(self, payload: Dict[str, Any]):
        self.payload = payload or {}
        self.code = self.payload.get("code", "INTERNAL")
        self.hint = self.payload.get("hint")
        super().__init__(f"{self.code}: {self.payload.get('message', '')}")


def socket_path() -> str:
    env = os.environ.get("CHROME_CONTROL_SOCKET")
    if env:
        return env
    return os.path.join(DEFAULT_HOME, "run", "engine.sock")


def token_path() -> str:
    return os.path.join(DEFAULT_HOME, "token")


class Engine:
    """一个到本机引擎的连接。"""

    def __init__(self, socket_file: Optional[str] = None, token: Optional[str] = None,
                 client_id: Optional[str] = None, timeout: float = 30.0):
        self.socket_file = socket_file or socket_path()
        self.token = token or self._read_token()
        self.client_id = client_id or f"sdk-{uuid.uuid4().hex[:8]}"
        self.timeout = timeout
        self._sock: Optional[socket.socket] = None
        self._buf = b""
        self._rpc_id = 0
        self.connect()

    def _read_token(self) -> str:
        path = token_path()
        if not os.path.exists(path):
            raise ChromeControlError({
                "code": "UNAUTHORIZED",
                "message": f"token not found at {path}",
                "hint": "Run engine/install/install.sh first.",
            })
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read().strip()

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        try:
            sock.connect(self.socket_file)
        except OSError as err:
            raise ChromeControlError({
                "code": "NOT_CONNECTED",
                "message": f"cannot connect to {self.socket_file}: {err}",
                "hint": "Start the engine: node engine/host/main.js --channel port",
            }) from err
        self._sock = sock
        nonce = uuid.uuid4().hex
        mac = hmac.new(self.token.encode(), f"{self.client_id}:{nonce}".encode(), hashlib.sha256).hexdigest()
        self._send_raw({"handshake": {"clientId": self.client_id, "nonce": nonce, "mac": mac}})
        reply = self._read_message()
        if "error" in reply:
            self.close()
            raise ChromeControlError(reply["error"])

    def _send_raw(self, payload: Dict[str, Any]) -> None:
        assert self._sock is not None
        self._sock.sendall((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))

    def _read_message(self) -> Dict[str, Any]:
        assert self._sock is not None
        while b"\n" not in self._buf:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise ChromeControlError({"code": "NOT_CONNECTED", "message": "engine closed the socket"})
            self._buf += chunk
        line, self._buf = self._buf.split(b"\n", 1)
        return json.loads(line.decode("utf-8"))

    def request(self, method: str, **params: Any) -> Any:
        self._rpc_id += 1
        req_id = self._rpc_id
        self._send_raw({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params})
        while True:
            msg = self._read_message()
            if msg.get("id") != req_id:
                continue  # 不是本次请求的响应（例如通知）
            if "error" in msg:
                raise ChromeControlError(msg["error"])
            return msg.get("result")

    def status(self) -> Dict[str, Any]:
        return self.request("engine.status")

    def audit(self, limit: int = 20) -> List[Dict[str, Any]]:
        return self.request("engine.audit.recent", limit=limit)

    def tabs(self) -> List[Dict[str, Any]]:
        return self.request("tabs.list")

    def tab(self, tab_id: Optional[str] = None) -> "Tab":
        info = self.request("tabs.get", tabId=tab_id)
        return Tab(self, info)

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            finally:
                self._sock = None

    def __enter__(self) -> "Engine":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()


class Tab:
    """一个标签页上的操作。所有动作返回带证据的 ActionResult 字典。"""

    def __init__(self, engine: Engine, info: Dict[str, Any]):
        self.engine = engine
        self.info = info
        self.tab_id = info.get("id")

    # —— 观察 ——
    def ax_write(self, **opts: Any) -> Dict[str, Any]:
        """快照。默认返回相对上一次的 diff；传 disable_diffing=True 取全量。"""
        params = {"tabId": self.tab_id}
        if opts.get("disable_diffing") or opts.get("disableDiffing"):
            params["disableDiffing"] = True
        for key in ("maxNodes", "text"):
            if key in opts:
                params[key] = opts[key]
        return self.engine.request("tab.ax.write", **params)

    def screenshot(self, **opts: Any) -> Dict[str, Any]:
        return self.engine.request("tab.screenshot", tabId=self.tab_id, **opts)

    def eval(self, expression: str, **opts: Any) -> Any:
        return self.engine.request("tab.eval", tabId=self.tab_id, expression=expression, **opts)

    def cdp(self, method: str, params: Optional[Dict[str, Any]] = None) -> Any:
        return self.engine.request("tab.cdp.send", tabId=self.tab_id, cdpMethod=method, cdpParams=params or {})

    # —— 动作 ——
    def ax_click(self, index: int, **opts: Any) -> Dict[str, Any]:
        return self.engine.request("tab.ax.click", tabId=self.tab_id, index=index, opts=opts)

    def ax_type(self, text: str, index: Optional[int] = None, **opts: Any) -> Dict[str, Any]:
        params: Dict[str, Any] = {"tabId": self.tab_id, "text": text, "opts": opts}
        if index is not None:
            params["index"] = index
        return self.engine.request("tab.ax.type", **params)

    def ax_set_value(self, index: int, value: str) -> Dict[str, Any]:
        return self.engine.request("tab.ax.setValue", tabId=self.tab_id, index=index, value=value)

    def ax_press_key(self, index: Optional[int], keys: str, **opts: Any) -> Dict[str, Any]:
        params: Dict[str, Any] = {"tabId": self.tab_id, "keys": keys, "opts": opts}
        if index is not None:
            params["index"] = index
        return self.engine.request("tab.ax.pressKey", **params)

    def ax_scroll(self, direction: str = "down", amount: int = 1, **opts: Any) -> Dict[str, Any]:
        return self.engine.request("tab.ax.scroll", tabId=self.tab_id,
                                    direction=direction, amount=amount, opts=opts)

    def navigate(self, url: str, **opts: Any) -> Dict[str, Any]:
        return self.engine.request("tab.navigate", tabId=self.tab_id, url=url, opts=opts)

    # —— 便捷查询 ——
    def find(self, snapshot: Dict[str, Any], name: str, role: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """在快照 nodes 里按 name（子串）与 role 找第一个节点。"""
        for node in snapshot.get("nodes", []):
            if role and node.get("role") != role:
                continue
            if name in (node.get("name") or ""):
                return node
        return None

    def __repr__(self) -> str:
        return f"<Tab {self.tab_id} {self.info.get('url', '')}>"


def wait_until(predicate, timeout: float = 10.0, interval: float = 0.2) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False
