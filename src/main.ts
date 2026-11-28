import { Plugin, type MarkdownView } from 'obsidian';
import { createCm6Plugin } from 'src/codemirror/Cm6_ViewPlugin';
import { DEFAULT_SETTINGS, type Settings } from 'src/settings/Settings';
import { ShikiSettingsTab } from 'src/settings/SettingsTab';
import { CodeHighlighter } from 'src/Highlighter';
import { highlightReadingModeCodeBlocks } from 'src/readingMode';

export default class ShikiPlugin extends Plugin {
	highlighter!: CodeHighlighter;
	settings!: Settings;
	loadedSettings!: Settings;
	updateCm6Plugin!: (opts?: { forceFull?: boolean }) => Promise<void>;
	private reloadPromise: Promise<void> | null = null;
	private reloadRequested = false;
	private unloaded = false;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.loadedSettings = structuredClone(this.settings);
		this.addSettingTab(new ShikiSettingsTab(this));

		this.highlighter = new CodeHighlighter(this);
		await this.highlighter.load();

		this.registerCodeBlockProcessors();
		this.registerEditorExtension([createCm6Plugin(this)]);

		this.registerEvent(
			this.app.workspace.on('css-change', () => {
				void this.reloadHighlighter();
			}),
		);
	}

	async reloadHighlighter(): Promise<void> {
		if (this.unloaded) return;
		this.reloadRequested = true;
		if (this.reloadPromise) return this.reloadPromise;
		this.reloadPromise = this.runReloads();
		try {
			await this.reloadPromise;
		} finally {
			this.reloadPromise = null;
		}
	}

	private async runReloads(): Promise<void> {
		while (this.reloadRequested && !this.unloaded) {
			this.reloadRequested = false;
			await this.highlighter.unload();
			if (this.unloaded) return;
			this.loadedSettings = structuredClone(this.settings);
			await this.highlighter.load();
			await this.highlighter.waitUntilReady();
			if (this.unloaded) return;
			// Keep existing colors until the latest engine is ready.
			if (!this.reloadRequested) {
				await this.updateCm6Plugin({ forceFull: true });
				this.refreshReadingModeViews();
			}
		}
	}

	registerCodeBlockProcessors(): void {
		this.registerMarkdownPostProcessor(el => highlightReadingModeCodeBlocks(el, this.highlighter));
		// 滚动 / 编辑的渲染由 CodeMirror 的 viewportChanged / docChanged 驱动，
		// 无需在 document 上额外监听 scroll/wheel/editor-change（避免重复全文档刷新）。
		// 屏幕外块的预渲染由 Cm6ViewPlugin 在空闲时主动完成，实现“滑动到哪已渲染好”。
	}

	private refreshReadingModeViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			(leaf.view as MarkdownView).previewMode.rerender();
		}
	}

	onunload(): void {
		this.unloaded = true;
		this.reloadRequested = false;
		void this.highlighter.unload();
	}

	async loadSettings(): Promise<void> {
		const savedSettings = (await this.loadData()) as (Partial<Settings> & { preferThemeColors?: boolean }) | null;
		if (savedSettings) delete savedSettings.preferThemeColors;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, savedSettings) as Settings;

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
