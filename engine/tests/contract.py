#!/usr/bin/env python3
"""契约测试：数据模型与错误码是否与 engine/PROTOCOL.md 一致。

不依赖页面内容，跑在任何已连接的通道上。
"""

from __future__ import annotations

import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sdk-python"))

from chrome_control import Engine, ChromeControlError  # noqa: E402

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(f"  {'PASS' if cond else 'FAIL'} {name} {detail}")


def main():
    eng = Engine()
    status = eng.status()
    for key in ("version", "channel", "targets"):
        check(f"engine.status 含 {key}", key in status, f"{key}={status.get(key) if key != 'targets' else len(status.get(key, []))}")

    tabs = eng.tabs()
    check("tabs.list 返回数组", isinstance(tabs, list), f"n={len(tabs)}")
    if tabs:
        for key in ("id", "title", "url"):
            check(f"tab 含 {key}", key in tabs[0], f"{key}={str(tabs[0].get(key))[:40]}")

    tab = eng.tab()
    snap = tab.ax_write(disable_diffing=True)
    for key in ("target", "takenAtMs", "channel", "mode", "nodes", "truncated"):
        check(f"snapshot 含 {key}", key in snap)
    check("snapshot.mode 合法", snap["mode"] in ("ax", "dom", "screenshot"), f"mode={snap['mode']}")
    if snap["nodes"]:
        node = snap["nodes"][0]
        for key in ("index", "role", "name", "states", "actionable"):
            check(f"node 含 {key}", key in node)

    check("snapshot 默认带 text", "text" in snap)

    diffed = tab.ax_write()
    check("默认快照带 diff（第二次起）", "diff" in diffed)

    act = tab.ax_scroll("down", 0)
    for key in ("ok", "effect", "observed", "elapsedMs", "waitedMs"):
        check(f"ActionResult 含 {key}", key in act)

    try:
        tab.cdp("Browser.close")
        check("未在白名单的 CDP 方法被拒", False, "居然通过了")
    except ChromeControlError as err:
        check("未在白名单的 CDP 方法被拒", err.code == "UNAUTHORIZED", f"code={err.code}")

    eng.close()
    print(f"\n契约：{len(PASS)} passed, {len(FAIL)} failed")
    if FAIL:
        print("失败项：" + ", ".join(FAIL))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
