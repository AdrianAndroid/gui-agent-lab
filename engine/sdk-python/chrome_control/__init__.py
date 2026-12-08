"""chrome_control —— 纯标准库的客户端 SDK（无第三方依赖）。

用法：
    from chrome_control import Engine
    eng = Engine()                 # 自动发现 socket 与 token
    tab = eng.tab()                # 活动标签
    snap = tab.ax_write()          # 快照：nodes + text（默认带 diff）
    tab.ax_click(42)               # 按 element_index 点击
    tab.ax_type(7, "你好")
    tab.ax_press_key(None, "super+c")
    tab.screenshot()["bytes"]

命令行：
    python -m chrome_control status
    python -m chrome_control write --tab
    python -m chrome_control click 12
"""

from .client import Engine, Tab, ChromeControlError, SNAPSHOT_MODES  # noqa: F401
from .client import __version__  # noqa: F401
