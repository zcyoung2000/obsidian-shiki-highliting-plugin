#!/bin/bash

set -e

DEFAULT_OBSIDIAN_CONFIG_DIR="/Users/Henry/Library/Mobile Documents/iCloud~md~obsidian/Documents/HenryNote/.obsidian"
OBSIDIAN_CONFIG_DIR="${1:-${OBSIDIAN_CONFIG_DIR:-$DEFAULT_OBSIDIAN_CONFIG_DIR}}"
CURRENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$CURRENT_DIR"

if ! command -v bun > /dev/null; then
    echo "未找到 bun 包管理器，请先安装 bun" >&2
    exit 1
fi

PLUGIN_NAME="$(bun -p 'require("./manifest.json").id')"
[[ "$PLUGIN_NAME" =~ ^[a-z][a-z-]*$ ]] || { echo "插件 ID 无效" >&2; exit 1; }
[ "$PLUGIN_NAME" != "shiki-highlighter" ] || { echo "拒绝覆盖原版插件：请保留独立的本地插件 ID" >&2; exit 1; }

read -p "确认安装到 Obsidian 配置目录 $OBSIDIAN_CONFIG_DIR ? (y/N): " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "安装已取消"
    exit 0
fi

bun install --frozen-lockfile
exec bash "$CURRENT_DIR/quick-install.sh" "$OBSIDIAN_CONFIG_DIR"
