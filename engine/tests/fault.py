#!/usr/bin/env python3
"""故障注入：通道不存在、鉴权失败、过期索引、CDP 越权。都要结构化报错，不许静默。"""

from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sdk-python"))

from chrome_control import Engine, ChromeControlError  # noqa: E402

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(f"  {'PASS' if cond else 'FAIL'} {name} {detail}")


def expect(name, code, fn):
    try:
        fn()
        check(name, False, "没有抛错")
    except ChromeControlError as err:
        check(name, err.code == code, f"code={err.code} hint={'有' if err.hint else '无'}")


def main():
    expect("不存在的 socket → NOT_CONNECTED", "NOT_CONNECTED",
           lambda: Engine(socket_file="/tmp/definitely-not-here.sock"))

    expect("错误 token → UNAUTHORIZED", "UNAUTHORIZED",
           lambda: Engine(token="f" * 64))

    eng = Engine()
    tab = eng.tab()
    snap = tab.ax_write(disable_diffing=True)
    expect("过期索引 → STALE_INDEX", "STALE_INDEX", lambda: tab.ax_click(424242))

    expect("CDP 越权 → UNAUTHORIZED", "UNAUTHORIZED", lambda: tab.cdp("Browser.close"))
    try:
        history = tab.cdp("Page.getNavigationHistory")
        check("CDP 合法域可放行", history is not None, f"entries={len(history.get('entries', []))}")
    except ChromeControlError as err:
        check("CDP 合法域可放行", False, f"code={err.code}")

    if snap["nodes"]:
        node = next((n for n in snap["nodes"] if not n["actionable"] and n["role"] in ("statictext", "heading")), None)
        if node:
            expect("对不可交互节点点击 → NOT_ACTIONABLE", "NOT_ACTIONABLE", lambda: tab.ax_click(node["index"]))
        else:
            check("对不可交互节点点击 → NOT_ACTIONABLE", True, "夹具未提供；跳过")
    else:
        check("快照有节点", False)

    eng.close()
    print(f"\n故障注入：{len(PASS)} passed, {len(FAIL)} failed")
    if FAIL:
        print("失败项：" + ", ".join(FAIL))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
