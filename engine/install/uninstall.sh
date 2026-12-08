#!/usr/bin/env bash
# 反安装：移除 native messaging 清单与启动器；--purge 时连 token/日志一起删。
set -uo pipefail
HOST_NAME="com.chromecontrol.host"
HOME_DIR="${CHROME_CONTROL_HOME:-$HOME/.chrome-control}"
PURGE=0
[[ "${1:-}" == "--purge" ]] && PURGE=1

for dir in \
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Google/Chrome Beta/NativeMessagingHosts" \
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts" \
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"; do
  if [[ -f "$dir/$HOST_NAME.json" ]]; then
    rm -f "$dir/$HOST_NAME.json"
    echo "removed $dir/$HOST_NAME.json"
  fi
done

rm -f "$HOME_DIR/bin/nm-host" "$HOME_DIR/run/engine.sock"
echo "removed launcher and socket"

if [[ "$PURGE" -eq 1 ]]; then
  rm -rf "$HOME_DIR"
  echo "purged $HOME_DIR"
else
  echo "保留 token 与日志（$HOME_DIR）；彻底清理用 --purge"
fi
