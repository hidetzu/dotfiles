#!/usr/bin/env bash
# 画面の前で直接使うノート PC に要るもの: zram のスワップ、電源の管理
set -euo pipefail

PKGS="zram-generator power-profiles-daemon"

# データベースは取り直さない（-y を付けて -Syu にしないなら partial upgrade にはならない）。
# devhost の役割も一緒なら、その init が先に -Syu している
# shellcheck disable=SC2086
sudo pacman -S --needed --noconfirm $PKGS
