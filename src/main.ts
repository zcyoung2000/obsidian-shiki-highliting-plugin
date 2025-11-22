import { Plugin } from 'obsidian';
import { createCm6Plugin } from 'src/codemirror/Cm6_ViewPlugin';
import { DEFAULT_SETTINGS, type Settings } from 'src/settings/Settings';
import { ShikiSettingsTab } from 'src/settings/SettingsTab';
import { CodeHighlighter } from 'src/Highlighter';


export default class ShikiPlugin extends Plugin {
	highlighter!: CodeHighlighter;
	settings!: Settings;
	loadedSettings!: Settings;
	updateCm6Plugin!: () => Promise<void>;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.loadedSettings = structuredClone(this.settings);
		this.addSettingTab(new ShikiSettingsTab(this));

		this.highlighter = new CodeHighlighter(this);
		await this.highlighter.load();

		this.registerCodeBlockProcessors();
		this.registerEditorExtension([createCm6Plugin(this)]);

		// 简化的事件监听
		this.registerEvent(
			this.app.workspace.on('css-change', () => {
				void this.reloadHighlighter();
			}),
		);
	}

	async reloadHighlighter(): Promise<void> {
		await this.highlighter.unload();
		this.loadedSettings = structuredClone(this.settings);
		await this.highlighter.load();
		await this.updateCm6Plugin();
	}

	registerCodeBlockProcessors(): void {
		// 极简处理器：只标记已处理，主要工作交给 CodeMirror
		this.registerMarkdownPostProcessor((el) => {
			const codeBlocks = el.querySelectorAll('pre:not(.shiki-processed) code');
			codeBlocks.forEach(codeElement => {
				const preElement = codeElement.parentElement;
				if (preElement) {
					preElement.addClass('shiki-processed');
				}
			});
		});

		// 设置滚动监听
		this.setupScrollBasedLoading();
	}

	
	/**
	 * Setup scroll-based progressive code block loading
	 */
	private setupScrollBasedLoading(): void {
		// 极简滚动处理：只在滚动结束后触发一次
		let scrollTimeout: ReturnType<typeof setTimeout> | null = null;

		const handleScroll = () => {
			if (scrollTimeout) {
				clearTimeout(scrollTimeout);
			}

			scrollTimeout = setTimeout(() => {
				if (this.updateCm6Plugin) {
					this.updateCm6Plugin();
				}
			}, 200); // 减少到200ms，更快响应
		};

		// 简单监听主要滚动容器
		this.registerDomEvent(document, 'scroll', handleScroll, { passive: true });
		this.registerDomEvent(document, 'wheel', handleScroll, { passive: true });

		// 编辑器变化时立即处理
		this.registerEvent(
			this.app.workspace.on('editor-change', () => {
				if (this.updateCm6Plugin) {
					this.updateCm6Plugin();
				}
			})
		);

		// 清理
		this.register(() => {
			if (scrollTimeout) {
				clearTimeout(scrollTimeout);
			}
		});
	}

	/**
	 * Process code blocks that are currently visible in the viewport
	 */
	private async processVisibleCodeBlocks(): Promise<void> {
		try {
			// 极简处理：只让 CodeMirror 处理，不手动干预
			if (this.updateCm6Plugin) {
				await this.updateCm6Plugin();
			}
		} catch (error) {
			// 静默处理，避免影响用户体验
		}
	}

	
	
	onunload(): void {
		this.highlighter.unload();
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData()) as Settings;

		// migrate the theme to darkTheme and lightTheme
		if (this.settings.theme !== undefined) {
			this.settings.darkTheme = this.settings.theme;
			this.settings.lightTheme = this.settings.theme;
			this.settings.theme = undefined;
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}
