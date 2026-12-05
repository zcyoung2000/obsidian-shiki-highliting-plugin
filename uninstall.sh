#!/bin/bash

# 卸载 Shiki Highlighter 插件

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OBSIDIAN_CONFIG_DIR="${1:-${OBSIDIAN_CONFIG_DIR:-/Users/Henry/Library/Mobile Documents/iCloud~md~obsidian/Documents/HenryNote/.obsidian}}"
cd "$SCRIPT_DIR"
PLUGIN_NAME="$(bun -p 'require("./manifest.json").id')"
[[ "$PLUGIN_NAME" =~ ^[a-z][a-z-]*$ ]] && [ "$PLUGIN_NAME" != "shiki-highlighter" ] || exit 1

echo "🗑️  卸载 Shiki Highlighter 插件..."

TARGET_DIR="$OBSIDIAN_CONFIG_DIR/plugins/$PLUGIN_NAME"

if [ -d "$TARGET_DIR" ]; then
    echo "📁 找到插件目录: $TARGET_DIR"

    # 创建备份
    BACKUP_DIR="$(mktemp -d "$OBSIDIAN_CONFIG_DIR/plugin-backup-$PLUGIN_NAME-XXXXXXXX")/$PLUGIN_NAME"
    echo "💾 备份到: $BACKUP_DIR"
    mv "$TARGET_DIR" "$BACKUP_DIR"

    echo "✅ 插件已卸载"
    echo "💡 备份文件保留在: $BACKUP_DIR"
else
    echo "❌ 未找到插件目录: $TARGET_DIR"
fi

echo "🔄 请重启 Obsidian"
