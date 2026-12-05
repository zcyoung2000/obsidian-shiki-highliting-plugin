#!/bin/bash

# 快速安装脚本 - 开发版
# 构建并直接安装到 Obsidian，跳过确认 / 依赖安装等步骤（install-to-obsidian.sh 的精简版）。
#
# 用法:
#   ./quick-install.sh                              # 使用默认配置目录
#   ./quick-install.sh /path/to/vault/.obsidian     # 通过参数指定配置目录
#   OBSIDIAN_CONFIG_DIR=/path/.obsidian ./quick-install.sh   # 通过环境变量指定

set -e  # 遇到错误即退出

# 配置（优先级：命令行参数 > 环境变量 > 默认值）
DEFAULT_OBSIDIAN_CONFIG_DIR="/Users/Henry/Library/Mobile Documents/iCloud~md~obsidian/Documents/HenryNote/.obsidian"
OBSIDIAN_CONFIG_DIR="${1:-${OBSIDIAN_CONFIG_DIR:-$DEFAULT_OBSIDIAN_CONFIG_DIR}}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 颜色输出
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

ok()   { echo -e "${GREEN}✅ $1${NC}"; }
warn() { echo -e "${YELLOW}⚠️  $1${NC}"; }
fail() { echo -e "${RED}❌ $1${NC}" >&2; exit 1; }

cd "$SCRIPT_DIR"
command -v bun > /dev/null || fail "未找到 bun，请先安装构建依赖"
PLUGIN_NAME="$(bun -p 'require("./manifest.json").id')"
[[ "$PLUGIN_NAME" =~ ^[a-z][a-z-]*$ ]] || fail "manifest.json 中的插件 ID 无效"
[ "$PLUGIN_NAME" != "shiki-highlighter" ] || fail "拒绝覆盖原版插件：请保留独立的本地插件 ID"

echo "🚀 快速安装 $PLUGIN_NAME..."
echo "📁 目标: $OBSIDIAN_CONFIG_DIR/plugins/$PLUGIN_NAME"
echo

# 1. 检查 Obsidian 配置目录（路径错误时及时失败，避免创建无用的目录树）
[ -d "$OBSIDIAN_CONFIG_DIR" ] || fail "Obsidian 配置目录不存在: $OBSIDIAN_CONFIG_DIR"
mkdir -p "$OBSIDIAN_CONFIG_DIR/plugins"

# 2. 构建插件
echo "📦 构建插件..."
bun run build || fail "插件构建失败"

# 3. 校验构建产物（当前插件为同步高亮，无 worker 文件，仅需 main.js / styles.css / manifest.json）
for f in main.js styles.css manifest.json; do
	[ -f "$f" ] || fail "构建产物缺失: $f"
done

# 4. 复制到 Obsidian 插件目录
TARGET_DIR="$OBSIDIAN_CONFIG_DIR/plugins/$PLUGIN_NAME"
LEGACY_DIR="$OBSIDIAN_CONFIG_DIR/plugins/shiki-highlighter"
if [ -d "$TARGET_DIR" ]; then
	BACKUP_DIR="$(mktemp -d "$OBSIDIAN_CONFIG_DIR/plugin-backup-$PLUGIN_NAME-XXXXXXXX")"
	cp -R "$TARGET_DIR" "$BACKUP_DIR/"
	echo "💾 安装前备份: $BACKUP_DIR/$PLUGIN_NAME"
fi
mkdir -p "$TARGET_DIR"
if [ ! -e "$TARGET_DIR/data.json" ] && [ -f "$LEGACY_DIR/data.json" ]; then
	cp "$LEGACY_DIR/data.json" "$TARGET_DIR/data.json"
	echo "⚙️ 已迁移原版插件设置"
fi
cp main.js styles.css manifest.json "$TARGET_DIR/"

# 5. 复制后再次确认（cp 在某些情况下静默失败）
for f in main.js styles.css manifest.json; do
	cmp -s "$f" "$TARGET_DIR/$f" || fail "文件复制校验失败: $f"
done

echo
ok "安装完成！"
echo "📁 安装位置: $TARGET_DIR"
echo "📄 main.js: $(du -h "$TARGET_DIR/main.js" | cut -f1)"
echo "🔄 请重启 Obsidian（或在设置中禁用→重新启用插件）以加载新版本"
if [ -d "$LEGACY_DIR" ]; then
	warn "请禁用原版 Shiki Highlighter，仅启用 Shiki Highlighter Local，避免重复高亮"
fi
