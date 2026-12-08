#!/usr/bin/env bash
# 一条命令验收：起 Chrome（隔离 profile）→ 起引擎 → 跑契约+e2e+Node SDK → 收尾。
#
#   engine/tests/run-all.sh --channel=port         # 调试端口通道（无需装扩展）
#   engine/tests/run-all.sh --channel=extension    # 扩展通道（桩件按真实 NM 协议冒充扩展）
#
# 说明：Google Chrome 品牌版禁止 --load-extension，无人值守环境无法自动加载 MV3 扩展，
# 因此扩展通道由 engine/tests/stub-extension.mjs 走真实的 native messaging 帧格式，
# 只把 chrome.debugger.sendCommand 换成调试端口 CDP。真扩展需人工在 chrome://extensions 加载。
set -uo pipefail

CHANNEL="port"
for arg in "$@"; do
  case "$arg" in
    --channel=*) CHANNEL="${arg#*=}" ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHROME="${CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE="${CC_PROFILE:-/tmp/chrome-control-e2e}"
PORT="${CC_PORT:-9333}"
SOCK="${CC_SOCKET:-/tmp/chrome-control-e2e.sock}"
export CHROME_CONTROL_HOME="${CHROME_CONTROL_HOME:-$HOME/.chrome-control}"
export CHROME_CONTROL_SOCKET="$SOCK"
export CC_CHANNEL="$CHANNEL"

log() { printf '\n=== %s\n' "$*"; }
fail=0
cleanup() {
  [[ -n "${STUB_PID:-}" ]] && kill "$STUB_PID" 2>/dev/null
  [[ -n "${HOST_PID:-}" ]] && kill "$HOST_PID" 2>/dev/null
  [[ -n "${CHROME_PID:-}" ]] && kill "$CHROME_PID" 2>/dev/null
}
trap cleanup EXIT

log "运行时"
node -v; python3 -V

log "起 Chrome（隔离 profile, headless=new, port=${PORT}）"
rm -rf "$PROFILE"
"$CHROME" --headless=new --remote-debugging-port="$PORT" --user-data-dir="$PROFILE" \
  --no-first-run --no-default-browser-check --disable-gpu about:blank \
  >/tmp/chrome-control-chrome.log 2>&1 &
CHROME_PID=$!
for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1 && break
  sleep 0.25
done
if ! curl -sf "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
  echo "Chrome 未在 ${PORT} 上暴露 CDP"; tail -20 /tmp/chrome-control-chrome.log; exit 1
fi
echo "Chrome CDP 就绪"

rm -f "$SOCK"
if [[ "$CHANNEL" == "port" ]]; then
  log "起引擎（channel=port socket=${SOCK}）"
  node "$ROOT/engine/host/main.js" --channel port --port "$PORT" --socket "$SOCK" \
    >/tmp/chrome-control-host.log 2>&1 &
  HOST_PID=$!
else
  log "起 native messaging 桩件（它会拉起扩展通道宿主）"
  node "$ROOT/engine/tests/stub-extension.mjs" --port "$PORT" \
    --host-main "$ROOT/engine/host/main.js" --socket "$SOCK" \
    >/tmp/chrome-control-stub.log 2>&1 &
  STUB_PID=$!
fi
for _ in $(seq 1 40); do
  [[ -S "$SOCK" ]] && break
  sleep 0.25
done
if [[ ! -S "$SOCK" ]]; then
  echo "引擎没有建出 socket"
  tail -20 /tmp/chrome-control-host.log /tmp/chrome-control-stub.log 2>/dev/null
  exit 1
fi
echo "引擎 socket 就绪：$SOCK"

log "契约测试"
python3 "$ROOT/engine/tests/contract.py" || fail=1

log "端到端测试"
python3 "$ROOT/engine/tests/e2e.py" --channel "$CHANNEL" || fail=1

log "故障注入"
python3 "$ROOT/engine/tests/fault.py" || fail=1

log "Node SDK 冒烟"
node "$ROOT/engine/tests/sdk-smoke.mjs" || fail=1

if [[ "$fail" -ne 0 ]]; then log "验收失败"; exit 1; fi
log "验收通过"
