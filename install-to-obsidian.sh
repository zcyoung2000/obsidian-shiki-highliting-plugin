#!/bin/bash

# Obsidian Shiki 插件一键安装脚本
# 将插件从当前目录构建并安装到指定的 Obsidian 配置文件夹

set -e  # 遇到错误时退出

# 配置路径
DEFAULT_OBSIDIAN_CONFIG_DIR="/Users/Henry/Library/Mobile Documents/iCloud~md~obsidian/Documents/HenryNote/.obsidian"
OBSIDIAN_CONFIG_DIR="${1:-${OBSIDIAN_CONFIG_DIR:-$DEFAULT_OBSIDIAN_CONFIG_DIR}}"
CURRENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# 打印带颜色的消息
print_info() {
    echo -e "${BLUE}ℹ️  $1${NC}"
}

print_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠️  $1${NC}"
}

print_error() {
    echo -e "${RED}❌ $1${NC}"
}

print_header() {
    echo -e "${BLUE}================================${NC}"
    echo -e "${BLUE}  Obsidian Shiki 插件一键安装${NC}"
    echo -e "${BLUE}================================${NC}"
    echo
}

# 检查依赖
check_dependencies() {
    print_info "检查构建依赖..."

    if ! command -v bun &> /dev/null; then
        print_error "未找到 bun 包管理器，请先安装 bun"
        echo "安装命令: curl -fsSL https://bun.sh/install | bash"
        exit 1
    fi

    print_success "依赖检查完成"
}

# 清理旧的构建文件
clean_build() {
    print_info "清理旧的构建文件..."

    if [ -d "dist" ]; then
        rm -rf dist
        print_info "已删除旧的 dist 目录"
    fi

    if [ -f "main.js" ]; then
        rm -f main.js
        print_info "已删除旧的 main.js"
    fi

    if [ -f "styles.css" ]; then
        # 保留 styles.css，这是我们的简化版本
        print_info "保留当前的 styles.css 文件"
    fi

    print_success "清理完成"
}

# 安装依赖
install_dependencies() {
    print_info "安装项目依赖..."

    if bun install --frozen-lockfile; then
        print_success "依赖安装完成"
    else
        print_error "依赖安装失败"
        exit 1
    fi
}

# 构建插件
build_plugin() {
    print_info "构建插件..."

    if bun run build; then
        print_success "插件构建完成"
    else
        print_error "插件构建失败"
        exit 1
    fi

    # 检查构建产物
    if [ ! -f "main.js" ]; then
        print_error "构建产物 main.js 不存在"
        exit 1
    fi

    print_info "构建产物大小: $(du -h main.js | cut -f1)"
}

# 检查 Obsidian 配置目录
check_obsidian_config() {
    print_info "检查 Obsidian 配置目录..."

    if [ ! -d "$OBSIDIAN_CONFIG_DIR" ]; then
        print_error "Obsidian 配置目录不存在: $OBSIDIAN_CONFIG_DIR"
        exit 1
    fi

    if [ ! -d "$OBSIDIAN_CONFIG_DIR/plugins" ]; then
        print_info "创建 plugins 目录..."
        mkdir -p "$OBSIDIAN_CONFIG_DIR/plugins"
    fi

    print_success "Obsidian 配置目录检查完成"
}

# 安装插件到 Obsidian
install_to_obsidian() {
    print_info "安装插件到 Obsidian..."

    TARGET_DIR="$OBSIDIAN_CONFIG_DIR/plugins/$PLUGIN_NAME"

    # 如果目标目录已存在，先备份
    if [ -d "$TARGET_DIR" ]; then
        BACKUP_DIR="$(mktemp -d "$OBSIDIAN_CONFIG_DIR/plugin-backup-$PLUGIN_NAME-XXXXXXXX")/$PLUGIN_NAME"
        print_warning "发现已安装的插件，备份到: $BACKUP_DIR"
        cp -R "$TARGET_DIR" "$BACKUP_DIR"
    fi

    # 创建目标目录
    mkdir -p "$TARGET_DIR"

    if [ ! -e "$TARGET_DIR/data.json" ] && [ -f "$OBSIDIAN_CONFIG_DIR/plugins/shiki-highlighter/data.json" ]; then
        cp "$OBSIDIAN_CONFIG_DIR/plugins/shiki-highlighter/data.json" "$TARGET_DIR/data.json"
        print_info "已迁移原版插件设置"
    fi

    # 复制必要文件
    print_info "复制插件文件..."

    # 主要文件
    cp main.js "$TARGET_DIR/"
    cp styles.css "$TARGET_DIR/"
    cp manifest.json "$TARGET_DIR/"

    # 检查文件是否复制成功
    for file in "main.js" "styles.css" "manifest.json"; do
        if ! cmp -s "$file" "$TARGET_DIR/$file"; then
            print_error "文件复制失败: $file"
            exit 1
        fi
    done

    print_success "插件文件复制完成"

    # 显示安装目录
    print_info "插件安装目录: $TARGET_DIR"
}

# 验证安装
verify_installation() {
    print_info "验证安装..."

    TARGET_DIR="$OBSIDIAN_CONFIG_DIR/plugins/$PLUGIN_NAME"

    # 检查必要文件是否存在
    local missing_files=()

    for file in "main.js" "styles.css" "manifest.json"; do
        if [ ! -f "$TARGET_DIR/$file" ]; then
            missing_files+=("$file")
        fi
    done

    if [ ${#missing_files[@]} -eq 0 ]; then
        print_success "所有必要文件已正确安装"

        # 显示插件信息
        echo
        print_info "插件信息:"
        echo "  📦 插件名称: $PLUGIN_NAME"
        echo "  📁 安装目录: $TARGET_DIR"
        echo "  📄 main.js: $(du -h "$TARGET_DIR/main.js" | cut -f1)"
        echo "  🎨 styles.css: $(du -h "$TARGET_DIR/styles.css" | cut -f1)"
        echo "  📋 manifest.json: $(du -h "$TARGET_DIR/manifest.json" | cut -f1)"

    else
        print_error "安装验证失败，缺少文件: ${missing_files[*]}"
        exit 1
    fi
}

# 显示后续步骤
show_next_steps() {
    echo
    print_header
    print_success "🎉 插件安装完成！"
    echo
    print_info "后续步骤:"
    echo "1. 🔧 重启 Obsidian 应用"
    echo "2. ⚙️  在设置中禁用原版，仅启用 'Shiki Highlighter Local' 插件"
    echo "3. 🎨 根据需要配置主题和语言设置"
    echo
    print_warning "注意事项:"
    echo "- 如果插件未显示在设置中，请检查 Obsidian 版本是否 >= 1.5.0"
    echo "- 如有问题，可以查看 Obsidian 开发者工具的控制台"
    echo "- 备份文件位于配置目录的 plugin-backup-* 文件夹中（在 plugins 外）"
    echo
    print_info "插件特性:"
    echo "- ✨ 纯净的语法高亮，无装饰性元素"
    echo "- 🎨 支持 100+ 编程语言"
    echo "- 🌙 自动适配深色/浅色主题"
    echo "- 📦 轻量级，性能优化"
}

# 主函数
main() {
    cd "$CURRENT_DIR"
    check_dependencies
    PLUGIN_NAME="$(bun -p 'require("./manifest.json").id')"
    [[ "$PLUGIN_NAME" =~ ^[a-z][a-z-]*$ ]] || { print_error "插件 ID 无效"; exit 1; }
    [ "$PLUGIN_NAME" != "shiki-highlighter" ] || { print_error "拒绝覆盖原版插件：请保留独立的本地插件 ID"; exit 1; }
    print_header

    # 确认安装
    read -p "确认安装到 Obsidian 配置目录 $OBSIDIAN_CONFIG_DIR ? (y/N): " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        print_info "安装已取消"
        exit 0
    fi

    # 执行安装步骤
    check_dependencies
    clean_build
    install_dependencies
    build_plugin
    check_obsidian_config
    install_to_obsidian
    verify_installation
    show_next_steps

    print_success "🎊 所有操作完成！"
}

# 运行主函数
main "$@"
