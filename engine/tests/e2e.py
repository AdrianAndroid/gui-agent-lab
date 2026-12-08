#!/usr/bin/env python3
"""端到端验收：真实 Chrome + 真实点击。全部断言基于观察到的结果，无 mock。

用法：
    python3 engine/tests/e2e.py --channel port|extension [--socket path]
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sdk-python"))

from chrome_control import Engine, ChromeControlError  # noqa: E402

PASS = []
FAIL = []


def check(name, cond, detail=""):
    if cond:
        PASS.append(name)
        print(f"  PASS {name} {detail}")
    else:
        FAIL.append(name)
        print(f"  FAIL {name} {detail}")
    return cond


def find(nodes, name, role=None):
    for node in nodes:
        if role and node["role"] != role:
            continue
        if name in (node.get("name") or ""):
            return node
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--channel", default=os.environ.get("CC_CHANNEL", "port"))
    ap.add_argument("--socket", default=os.environ.get("CHROME_CONTROL_SOCKET"))
    args = ap.parse_args()

    fixture = (ROOT / "tests" / "fixtures" / "local-page.html").resolve().as_uri()
    print(f"fixture: {fixture}")

    eng = Engine(socket_file=args.socket) if args.socket else Engine()
    status = eng.status()
    print(f"engine: {json.dumps({k: status[k] for k in ('version', 'channel', 'tabs')}, ensure_ascii=False)}")
    check("engine.status 通道匹配", status["channel"] == args.channel, f"channel={status['channel']}")

    tab = eng.tab()
    print(f"tab: {tab}")

    nav = tab.navigate(fixture)
    check("导航到夹具页", nav["ok"], f"effect={nav['effect']} waited={nav['waitedMs']}ms")

    # 1) 快照：a11y 主路径 + 元素索引
    snap = tab.ax_write(disable_diffing=True)
    check("快照走 a11y 主路径", snap["mode"] == "ax", f"mode={snap['mode']} nodes={len(snap['nodes'])}")
    btn = find(snap["nodes"], "点我计数", role="button")
    check("找到按钮并带可点击标记", bool(btn and btn["actionable"]),
          f"index={btn and btn['index']} center={btn and btn.get('center')}")
    check("按钮带视口矩形", bool(btn and btn.get("box")), f"box={btn and btn.get('box')}")

    # 2) 点击 → 真实副作用
    before = tab.eval("document.getElementById('counter-out').textContent")
    res = tab.ax_click(btn["index"])
    after = tab.eval("document.getElementById('counter-out').textContent")
    check("点击产生真实 DOM 副作用", before == "0" and after == "1",
          f"before={before} after={after} effect={res['effect']} waited={res['waitedMs']}ms")

    # 3) 输入文本
    snap = tab.ax_write(disable_diffing=True)
    field = find(snap["nodes"], "名字", role="textbox")
    if not field:
        check("找到输入框", False, "textbox 未出现")
    else:
        typed = tab.ax_type("测试文本", field["index"])
        echoed = tab.eval("document.getElementById('echo').textContent")
        check("输入框收到文本", "测试文本" in echoed, f"echo={echoed!r} effect={typed['effect']}")

    # 4) 点击后被遮挡元素：应被标注 occluded 且不可点
    snap = tab.ax_write(disable_diffing=True)
    covered = find(snap["nodes"], "被遮挡的按钮", role="button")
    check("遮挡检测生效", bool(covered and ("occluded" in covered["states"] or not covered["actionable"])),
          f"states={covered and covered['states']}")

    # 5) 延迟出现的元素：动作后重新取快照即可见（不靠 sleep 猜）
    snap = tab.ax_write(disable_diffing=True)
    trigger = find(snap["nodes"], "显示延迟按钮", role="button")
    if trigger:
        tab.ax_click(trigger["index"])
        deadline = time.time() + 5
        lazy = None
        while time.time() < deadline and not lazy:
            snap = tab.ax_write(disable_diffing=True)
            lazy = find(snap["nodes"], "延迟出现的按钮", role="button")
        check("延迟元素在动作后出现", bool(lazy), f"index={lazy and lazy['index']}")
    else:
        check("找到延迟触发器", False)

    # 6) diff：默认快照只回变化
    tab.ax_write(disable_diffing=True)
    diffed = tab.ax_write()
    check("默认快照返回 diff", "diff" in diffed, f"keys={sorted(diffed.keys())}")

    # 7) 截图
    shot = tab.screenshot()
    check("截图返回 PNG 数据", shot["format"] == "png" and shot["bytes"] > 1000, f"bytes={shot['bytes']}")

    # 8) 过期索引必须报错而不是点错目标
    try:
        tab.ax_click(99999)
        check("过期索引被拒绝", False, "居然没报错")
    except ChromeControlError as err:
        check("过期索引被拒绝", err.code == "STALE_INDEX", f"code={err.code}")

    # 9) 鉴权：错误 token 必须被拒
    try:
        Engine(token="0" * 64)
        check("错误 token 被拒绝", False, "居然握手成功")
    except ChromeControlError as err:
        check("错误 token 被拒绝", err.code == "UNAUTHORIZED", f"code={err.code}")

    # 10) 审计日志有记录
    rows = eng.audit(5)
    check("审计日志有记录", len(rows) > 0, f"{len(rows)} 条，最近={rows[-1]['method'] if rows else 'n/a'}")

    eng.close()
    print(f"\n结果：{len(PASS)} passed, {len(FAIL)} failed")
    if FAIL:
        print("失败项：" + ", ".join(FAIL))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
