#!/usr/bin/env python3
"""按 AXTitle 定位按钮并用 AXPress 语义动作点击（默认只找不点）。

对应文档：docs/01-desktop-ax.md（第 3 节属性、第 5 节「语义动作 vs 事件注入」）
对应源码：third_party/atomacos/atomacos/_a11y.py（_perform_ax_actions → AXUIElementPerformAction）
         third_party/atomacos/atomacos/_mixin/_search.py（findFirstR 递归搜索谓词）

平台：macOS
前提：与 read_ax_tree.py 相同（辅助功能授权 + 重启宿主程序）。

安全默认：不加 --yes 时只做「定位 + 打印坐标」，绝不触发控件。
           真实点击会改变系统状态，务必先看清输出再决定。

用法：
  python3 click_by_axtitle.py --app Finder --title Go              # 只定位（dry-run）
  python3 click_by_axtitle.py --app Finder --title Go --yes        # 真按下去
  python3 click_by_axtitle.py --app Safari --title Reload --role AXButton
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
except ImportError as exc:  # pragma: no cover
    sys.stderr.write(
        "[!] 无法导入 atomacos：%s\n"
        "    git submodule update --init third_party/atomacos，或 pip install atomacos\n" % exc
    )
    raise SystemExit(2)


def safe_attr(element, name):
    """控件不支持的属性，atomacos 抛 AttributeError（不是 atomacos.Error）。"""
    try:
        return getattr(element, name)
    except (atomacos.Error, AttributeError):
        return None


def safe_actions(element):
    try:
        return element.getActions() or []
    except (atomacos.Error, AttributeError):
        return []


def rect_center(element):
    """AXPosition / AXSize 已被 atomacos 转成 namedtuple(CGPoint / CGSize)。

    注意：这是**屏幕坐标、单位是点（point）不是像素**。Retina 截图上做题要除以
    NSScreen.backingScaleFactor，否则坐标会整体偏移一倍。
    """
    pos = safe_attr(element, "AXPosition")
    size = safe_attr(element, "AXSize")
    if pos is None or size is None:
        return None
    return (pos.x + size.width / 2, pos.y + size.height / 2)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Locate a control by AXTitle and optionally AXPress it")
    parser.add_argument("--app", required=True, help="应用本地化名称，例如 Finder / Safari")
    parser.add_argument("--title", required=True, help="目标控件 AXTitle（支持 * ? 通配）")
    parser.add_argument("--role", default="AXButton", help="目标控件 AXRole，默认 AXButton")
    parser.add_argument("--index", type=int, default=0, help="匹配到多个时的序号")
    parser.add_argument("--yes", action="store_true", help="真的执行 Press；缺省为 dry-run")
    args = parser.parse_args(argv)

    if not axenabled():
        sys.stderr.write(
            "[!] 前提不满足：当前进程未获辅助功能授权。\n"
            "    系统设置 → 隐私与安全性 → 辅助功能 → 勾选宿主程序 → 重启宿主程序。\n"
        )
        return 1

    try:
        app = atomacos.getAppRefByLocalizedName(args.app)
    except ValueError:
        sys.stderr.write(
            f"[!] 应用不在运行列表里：{args.app}\n"
            "    先启动它；--app 用的是「本地化名称」而不是包名。\n"
        )
        return 1

    # findAllR：递归搜索，谓词直接就是 AX 属性名
    matches = app.findAllR(AXRole=args.role, AXTitle=args.title)
    if not matches:
        sys.stderr.write(f"[!] 未匹配到 AXRole={args.role} AXTitle={args.title!r}\n")
        return 1

    print(f"matched: {len(matches)}")
    for i, element in enumerate(matches):
        actions = safe_actions(element)
        center = rect_center(element)
        where = f"center=({center[0]:.0f},{center[1]:.0f})" if center else "center=<unknown>"
        print(f"  [{i}] {args.role} {args.title!r} {where} actions={actions}")

    target = matches[args.index]
    if "Press" not in safe_actions(target):
        sys.stderr.write("[!] 目标元素不支持 Press 动作，可能不是按钮；检查 --role 或换视觉/事件通道\n")
        return 1

    if not args.yes:
        print("\ndry-run: 未执行 Press。确认无误后追加 --yes 真正点击。")
        return 0

    print(f"\nPress() -> {args.title!r}")
    target.Press()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
