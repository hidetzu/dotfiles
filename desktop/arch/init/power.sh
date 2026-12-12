#!/usr/bin/env bash
# 電源のプロファイル（省電力 / バランス / パフォーマンス）を切り替えられるようにする。
# KDE のバッテリーのアプレットから選べる
set -euo pipefail

if [ ! -d /run/systemd/system ]; then
    echo "==> systemd not running; skip enabling power-profiles-daemon"
    exit 0
fi
sudo systemctl enable --now power-profiles-daemon.service
