#!/usr/bin/env bash
# メモリを使い切ったときにすぐ OOM にならないよう、zram をスワップにする。
# 設定を変えたときだけ置き直し、zram0 を作り直す
set -euo pipefail

src="$DOTPATH/desktop/arch/system/zram-generator.conf"
dest=/etc/systemd/zram-generator.conf

changed=0
if ! cmp -s "$src" "$dest"; then
    sudo install -m 0644 "$src" "$dest"
    echo "==> install $dest"
    changed=1
fi

if [ ! -d /run/systemd/system ]; then
    echo "==> systemd not running; skip starting zram"
    exit 0
fi

sudo systemctl daemon-reload
# zram0 を作るのは systemd-zram-setup@zram0、スワップに使い始めるのは dev-zram0.swap。
# setup を作り直すとスワップは外れたままになるので、最後に必ず swap を start する
if [ "$changed" = 1 ]; then
    # 使っているスワップを一度外すので、使用量が多いと少し待つ
    sudo systemctl restart systemd-zram-setup@zram0.service
fi
sudo systemctl start dev-zram0.swap
swapon --show
