#!/bin/bash

# 卸载 Shiki Highlighter 插件

OBSIDIAN_CONFIG_DIR="/Users/Henry/Library/Mobile Documents/iCloud~md~obsidian/Documents/HenryNote/.obsidian"
PLUGIN_NAME="shiki-highlighter"

echo "🗑️  卸载 Shiki Highlighter 插件..."

TARGET_DIR="$OBSIDIAN_CONFIG_DIR/plugins/$PLUGIN_NAME"

if [ -d "$TARGET_DIR" ]; then
    echo "📁 找到插件目录: $TARGET_DIR"

    # 创建备份
    BACKUP_DIR="${TARGET_DIR}_uninstalled_$(date +%Y%m%d_%H%M%S)"
    echo "💾 备份到: $BACKUP_DIR"
    mv "$TARGET_DIR" "$BACKUP_DIR"

    echo "✅ 插件已卸载"
    echo "💡 备份文件保留在: $BACKUP_DIR"
else
    echo "❌ 未找到插件目录: $TARGET_DIR"
fi

echo "🔄 请重启 Obsidian"