#!/bin/bash

# 快速安装脚本 - 开发版
# 直接构建并安装到 Obsidian，跳过一些检查步骤

set -e

OBSIDIAN_CONFIG_DIR="/Users/Henry/Library/Mobile Documents/iCloud~md~obsidian/Documents/HenryNote/.obsidian"
PLUGIN_NAME="shiki-highlighter"

echo "🚀 快速安装 Shiki Highlighter 插件..."

# 构建插件
echo "📦 构建插件..."
bun run build

# 检查目标目录
TARGET_DIR="$OBSIDIAN_CONFIG_DIR/plugins/$PLUGIN_NAME"
mkdir -p "$TARGET_DIR"

# 备份现有版本（如果存在）
if [ -d "$TARGET_DIR" ]; then
    echo "💾 备份现有版本..."
    cp -r "$TARGET_DIR" "${TARGET_DIR}.backup.$(date +%H%M%S)"
fi

# 复制文件
echo "📋 复制插件文件..."
cp main.js "$TARGET_DIR/"
cp styles.css "$TARGET_DIR/"
cp manifest.json "$TARGET_DIR/"

echo "✅ 安装完成！"
echo "📁 安装位置: $TARGET_DIR"
echo "🔄 请重启 Obsidian 并在设置中启用插件"