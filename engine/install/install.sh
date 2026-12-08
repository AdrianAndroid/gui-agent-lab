#!/usr/bin/env bash
# Chrome Control Engine 安装：注册 native messaging 宿主 + 生成 token + 自检。
# 用法：
#   engine/install/install.sh --extension-id <chrome 扩展 id>
#   （先在 chrome://extensions 用「加载已解压的扩展程序」选中 engine/extension，
#     再把它显示的 ID 传进来；扩展加载前 Chrome 不会告诉我们这个 ID。）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOST_NAME="com.chromecontrol.host"
HOME_DIR="${CHROME_CONTROL_HOME:-$HOME/.chrome-control}"
CHROME_DIRS=(
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
  "$HOME/Library/Application Support/Google/Chrome Beta/NativeMessagingHosts"
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
)

EXT_ID=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --extension-id) EXT_ID="${2:-}"; shift 2 ;;
    --extension-id=*) EXT_ID="${1#*=}"; shift ;;
    *) echo "未知参数：$1"; exit 2 ;;
  esac
done

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then echo "需要 Node 18+（内置 fetch/WebSocket）；当前未找到 node"; exit 1; fi
NODE_VERSION="$("$NODE_BIN" -v)"

echo "== 1/5 目录与 token"
mkdir -p "$HOME_DIR"/{bin,run,logs}
chmod 700 "$HOME_DIR" "$HOME_DIR/run"
if [[ ! -f "$HOME_DIR/token" ]]; then
  "$NODE_BIN" -e "require('crypto').randomBytes(32).toString('hex')" > "$HOME_DIR/token"
  chmod 600 "$HOME_DIR/token"
  echo "   已生成 $HOME_DIR/token"
else
  echo "   token 已存在，保留"
fi

echo "== 2/5 宿主启动器"
cat > "$HOME_DIR/bin/nm-host" <<LAUNCH
#!/bin/sh
exec "$NODE_BIN" "$ROOT/engine/host/main.js" --channel extension "\$@" 2>>"$HOME_DIR/logs/nm-host.log"
LAUNCH
chmod 755 "$HOME_DIR/bin/nm-host"

echo "== 3/5 native messaging 清单（Chrome 家族 5 个浏览器目录）"
if [[ -z "$EXT_ID" ]]; then
  echo "   ! 未提供 --extension-id，清单里的 allowed_origins 会留占位符"
  echo "     先加载扩展，再重跑：engine/install/install.sh --extension-id <id>"
  ORIGIN="chrome-extension://REPLACE_WITH_YOUR_EXTENSION_ID/"
else
  ORIGIN="chrome-extension://$EXT_ID/"
fi
for dir in "${CHROME_DIRS[@]}"; do
  case "$dir" in
    *Chrome/NativeMessagingHosts|*Chromium/NativeMessagingHosts|*Chrome\ Beta/NativeMessagingHosts|*Brave-Browser/NativeMessagingHosts|*Edge/NativeMessagingHosts)
      [[ -d "$(dirname "$dir")" ]] || continue ;;
  esac
  mkdir -p "$dir"
  cat > "$dir/$HOST_NAME.json" <<JSON
{
  "name": "$HOST_NAME",
  "description": "Chrome Control Engine native host",
  "path": "$HOME_DIR/bin/nm-host",
  "type": "stdio",
  "allowed_origins": ["$ORIGIN"]
}
JSON
  echo "   written $dir/$HOST_NAME.json"
done

echo "== 4/5 自检"
"$NODE_BIN" "$ROOT/engine/host/main.js" --channel port --port 9222 --socket "$HOME_DIR/run/selfcheck.sock" >/tmp/cc-install-selfcheck.log 2>&1 &
SELF_PID=$!
sleep 0.8
if kill -0 "$SELF_PID" 2>/dev/null; then
  echo "   引擎可启动（socket: $HOME_DIR/run/selfcheck.sock）"
  kill "$SELF_PID" 2>/dev/null || true
  rm -f "$HOME_DIR/run/selfcheck.sock"
else
  echo "   ! 引擎启动失败"; cat /tmp/cc-install-selfcheck.log; exit 1
fi

echo "== 5/5 完成。接下来："
cat <<NEXT
   1) Chrome 打开 chrome://extensions → 打开「开发者模式」→「加载已解压的扩展程序」→ 选择：
        $ROOT/engine/extension
   2) 复制该扩展显示的 ID，重跑：
        engine/install/install.sh --extension-id <ID>
   3) 起引擎（扩展通道）：
        node engine/host/main.js --channel extension
      或者只想要调试端口通道（不装扩展）：
        node engine/host/main.js --channel port --port 9222
   4) 验收：
        engine/tests/run-all.sh --channel=port
   Node：$NODE_VERSION · token：$HOME_DIR/token · 日志：$HOME_DIR/logs
NEXT
