#!/usr/bin/env python3
"""读 macOS 无障碍树（AXUIElement）：限深打印当前应用 / 指定应用的控件树。

对应文档：docs/01-desktop-ax.md（第 2 节 TCC 授权、第 3 节 AXUIElement 属性）
对应源码：third_party/atomacos/atomacos/_a11y.py（__getattr__ 分发属性与动作）

平台：macOS
前提：
  1. 系统设置 → 隐私与安全性 → 辅助功能，把「运行本脚本的宿主程序」
     （终端 / iTerm / 你打包出的 .app，不是 python 本身）加进去并勾选。
  2. 授权后通常需要重启宿主程序，因为 TCC 结果在进程内被缓存。
  3. 本脚本只读不写，不会触发任何控件动作。

用法：
  python3 read_ax_tree.py                       # 打印前台应用的树
  python3 read_ax_tree.py --app Finder          # 指定应用（本地化名称）
  python3 read_ax_tree.py --max-depth 5 --max-children 30
"""

from __future__ import annotations

import argparse
import pathlib
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
ATOMACOS_SRC = REPO_ROOT / "third_party" / "atomacos"
if ATOMACOS_SRC.is_dir():
    sys.path.insert(0, str(ATOMACOS_SRC))

try:
    import atomacos
    from atomacos._a11y import axenabled
except ImportError as exc:  # pragma: no cover - 环境缺失时的可读提示
    sys.stderr.write(
        "[!] 无法导入 atomacos：%s\n"
        "    两种解法：\n"
        "      A) git submodule update --init third_party/atomacos 后直接运行本脚本（走 sys.path）\n"
        "      B) pip install atomacos\n"
        % exc
    )
    raise SystemExit(2)


def safe_attr(element, name):
    """逐个属性取值：每次取值都是一次跨进程 IPC，所以只在需要时拉。

    注意：控件不支持某属性时，atomacos 抛的是 AttributeError（不是 atomacos.Error），
    因为它的 __getattr__ 会先比对该元素实际支持的 ax_attributes 列表。
    """
    try:
        return getattr(element, name)
    except (atomacos.Error, AttributeError):
        return None


def describe(element):
    role = safe_attr(element, "AXRole")
    subrole = safe_attr(element, "AXSubrole")
    title = safe_attr(element, "AXTitle")
    desc = safe_attr(element, "AXDescription")
    value = safe_attr(element, "AXValue")
    pos = safe_attr(element, "AXPosition")
    size = safe_attr(element, "AXSize")

    label = role or "?"
    if subrole:
        label += f"/{subrole}"
    detail = title or desc or ""
    if value not in (None, "", 0):
        detail = f"{detail} value={value!r}" if detail else f"value={value!r}"
    if pos is not None and size is not None:
        detail = f"{detail} @({pos.x:.0f},{pos.y:.0f}) {size.width:.0f}x{size.height:.0f}"
    return f"{label} {detail}".rstrip()


def walk(element, depth, args, counter):
    if depth > args.max_depth:
        return
    counter[0] += 1
    if counter[0] > args.max_nodes:
        return
    print("  " * depth + describe(element))

    children = safe_attr(element, "AXChildren") or []
    for child in children[: args.max_children]:
        walk(child, depth + 1, args, counter)
    if len(children) > args.max_children:
        print("  " * (depth + 1) + f"... {len(children) - args.max_children} more children")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Dump macOS accessibility tree via atomacos")
    parser.add_argument("--app", default=None, help="应用本地化名称，默认取前台应用")
    parser.add_argument("--max-depth", type=int, default=4)
    parser.add_argument("--max-children", type=int, default=20, help="每个节点最多展开几个子节点")
    parser.add_argument("--max-nodes", type=int, default=400, help="总节点上限，防止复杂应用卡死")
    args = parser.parse_args(argv)

    if not axenabled():
        sys.stderr.write(
            "[!] 当前进程没有辅助功能授权（AXIsProcessTrusted() == False）。\n"
            "    系统设置 → 隐私与安全性 → 辅助功能 → 加入并勾选运行本脚本的宿主程序，然后重启它。\n"
            "    未授权时读 AX 通常返回空树，不要误判为「该应用没有控件」。\n"
        )
        return 1

    app = None
    if args.app:
        try:
            app = atomacos.getAppRefByLocalizedName(args.app)
        except ValueError:
            sys.stderr.write(
                f"[!] 应用不在运行列表里：{args.app}\n"
                "    先用 open -a Finder 之类启动它；--app 用的是「本地化名称」而不是包名。\n"
            )
            return 1
    else:
        app = atomacos.getFrontmostApp()
    print(f"app    : {safe_attr(app, 'AXTitle') or args.app or '<frontmost>'}")
    print(f"bundle : {bundle_id_of(app)}")
    print(f"policy : max_depth={args.max_depth} max_children={args.max_children} max_nodes={args.max_nodes}")
    print("-" * 60)

    counter = [0]
    walk(app, 0, args, counter)
    print("-" * 60)
    print(f"nodes  : {counter[0]} (limit {args.max_nodes})")
    return 0


def bundle_id_of(app):
    try:
        return app.bundle_id
    except Exception:
        return "<unknown>"


if __name__ == "__main__":
    raise SystemExit(main())
