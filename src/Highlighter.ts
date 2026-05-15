import type ShikiPlugin from 'src/main';
import {
	bundledLanguages,
	createHighlighter,
	type LanguageRegistration,
	type BundledLanguage,
	type ThemedToken,
	type TokensResult,
	type Highlighter,
} from 'shiki';
import { ObsidianTheme } from 'src/themes/ObsidianTheme';
import { normalizePath, Notice } from 'obsidian';
import { shikiWorkerManager } from 'src/workers/ShikiWorkerManager';
import type { SerializableToken, InitMessage } from 'src/workers/types';
import { WorkerMessageType } from 'src/workers/types';

interface CustomTheme {
	name: string;
	displayName: string;
	type: string;
	colors?: Record<string, unknown>[];
	tokenColors?: Record<string, unknown>[];
}

// some languages break obsidian's `registerMarkdownCodeBlockProcessor`, so we blacklist them
const LANGUAGE_BLACKLIST = new Set(['c++', 'c#', 'f#', 'mermaid']);

// some languages are considered "special" by shiki.isSpecialLang
const LANGUAGE_SPECIAL = new Set(['plaintext', 'txt', 'text', 'plain', 'ansi']);

export class CodeHighlighter {
	plugin: ShikiPlugin;
	obsidianTheme: ObsidianTheme;

	supportedLanguages!: string[];
	shiki!: Highlighter | null;
	customThemes!: CustomTheme[];
	customLanguages!: LanguageRegistration[];

	// Worker 支持（暂时禁用，使用同步模式）
	private useWorker = false;
	private workerAvailable = false;
	private loadedLanguages = new Set<string>();

	// 缓存主题标识符，避免重复查询
	private cachedThemeIdentifier: string | null = null;

	constructor(plugin: ShikiPlugin) {
		this.plugin = plugin;
		this.obsidianTheme = new ObsidianTheme(this.plugin);
		this.shiki = null;
	}

	async load(): Promise<void> {
		// 设置 app 实例给 Worker 管理器
		shikiWorkerManager.setPluginApp(this.plugin.app);

		await this.loadCustomThemes();
		await this.loadCustomLanguages();
		await this.loadShiki();

		this.supportedLanguages = [...Object.keys(bundledLanguages), ...LANGUAGE_SPECIAL, ...this.customLanguages.map(i => i.name)];
	}

	async unload(): Promise<void> {
		if (this.workerAvailable) {
			shikiWorkerManager.dispose();
		}
		if (this.shiki) {
			this.shiki.dispose();
			this.shiki = null;
		}
	}

	async loadCustomLanguages(): Promise<void> {
		this.customLanguages = [];

		if (!this.plugin.loadedSettings.customLanguageFolder) return;

		const languageFolder = normalizePath(this.plugin.loadedSettings.customLanguageFolder);
		if (!(await this.plugin.app.vault.adapter.exists(languageFolder))) {
			new Notice(`${this.plugin.manifest.name}\nUnable to open custom languages folder: ${languageFolder}`, 5000);
			return;
		}

		const languageList = await this.plugin.app.vault.adapter.list(languageFolder);
		const languageFiles = languageList.files.filter(f => f.toLowerCase().endsWith('.json'));

		for (const languageFile of languageFiles) {
			try {
				const language = JSON.parse(await this.plugin.app.vault.adapter.read(languageFile)) as LanguageRegistration;
				// validate that language file JSON can be parsed and contains at a minimum a scopeName
				if (!language.name) {
					throw Error('Invalid JSON language file is missing a name property.');
				}

				this.customLanguages.push(language);
			} catch (e) {
				new Notice(`${this.plugin.manifest.name}\nUnable to load custom language: ${languageFile}`, 5000);
				console.warn(`Unable to load custom language: ${languageFile}`, e);
			}
		}
	}

	async loadCustomThemes(): Promise<void> {
		this.customThemes = [];

		// custom themes are disabled unless users specify a folder for them in plugin settings
		if (!this.plugin.loadedSettings.customThemeFolder) return;

		const themeFolder = normalizePath(this.plugin.loadedSettings.customThemeFolder);
		if (!(await this.plugin.app.vault.adapter.exists(themeFolder))) {
			new Notice(`${this.plugin.manifest.name}\nUnable to open custom themes folder: ${themeFolder}`, 5000);
			return;
		}

		const themeList = await this.plugin.app.vault.adapter.list(themeFolder);
		const themeFiles = themeList.files.filter(f => f.toLowerCase().endsWith('.json'));

		for (const themeFile of themeFiles) {
			const baseName = themeFile.substring(`${themeFolder}/`.length);
			try {
				const theme = JSON.parse(await this.plugin.app.vault.adapter.read(themeFile)) as CustomTheme;
				// validate that theme file JSON can be parsed and contains colors at a minimum
				if (!theme.colors && !theme.tokenColors) {
					throw Error('Invalid JSON theme file.');
				}
				// what metadata is available in the theme file depends on how it was created
				theme.displayName = theme.displayName ?? theme.name ?? baseName;
				theme.name = baseName.toLowerCase();
				theme.type = theme.type ?? 'both';

				this.customThemes.push(theme);
			} catch (e) {
				new Notice(`${this.plugin.manifest.name}\nUnable to load custom theme: ${themeFile}`, 5000);
				console.warn(`Unable to load custom theme: ${themeFile}`, e);
			}
		}

		this.customThemes.sort((a, b) => a.displayName.localeCompare(b.displayName));
	}

	async loadShiki(): Promise<void> {
		const theme = await this.obsidianTheme.getTheme();

		// 如果已经决定使用同步模式，直接初始化 shiki
		if (!this.useWorker) {
			console.debug('Shiki: Using synchronous mode (skipping Worker)');
			// 不等待初始化完成，立即返回
			// 初始化在后台进行
			this.initializeShikiInBackground(theme);
			return;
		}

		// 尝试使用 Web Worker
		try {
			console.debug('Shiki: Initializing Worker (this may take a while due to large file size)...');
			const initMsg: InitMessage = {
				type: WorkerMessageType.INIT,
				theme,
				customLanguages: this.customLanguages,
			};

			// Worker 文件很大（9MB），需要更长的超时时间
			const initPromise = shikiWorkerManager.init(initMsg);
			const timeoutPromise = new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('Worker init timeout')), 25000)
			);

			await Promise.race([initPromise, timeoutPromise]);
			this.workerAvailable = true;
			console.debug('Shiki: Worker initialized successfully, using Worker mode');
			return;
		} catch (error) {
			console.warn('Shiki: Worker initialization failed, falling back to sync mode:', error);
			this.useWorker = false;
			this.workerAvailable = false;
		}

		// 回退到同步模式
		console.debug('Shiki: Initializing synchronous Shiki...');
		this.initializeShikiInBackground(theme);
	}

	/**
	 * 在后台初始化 Shiki，不阻塞插件加载
	 */
	private async initializeShikiInBackground(theme: any): Promise<void> {
		try {
			console.debug('Shiki: Starting background initialization...');
			const startTime = performance.now();
			this.shiki = await createHighlighter({
				themes: [theme],
				langs: [], // 先不加载语言，按需加载
			});
			console.debug(`Shiki: Background initialization took ${(performance.now() - startTime).toFixed(0)}ms`);
		} catch (e) {
			console.error('Shiki: Background initialization failed:', e);
		}
	}

	/**
	 * All languages that are safe to use with Obsidian's `registerMarkdownCodeBlockProcessor`.
	 */
	obsidianSafeLanguageNames(): string[] {
		return this.supportedLanguages.filter(lang => !LANGUAGE_BLACKLIST.has(lang) && !this.plugin.loadedSettings.disabledLanguages.includes(lang));
	}

	/**
	 * Get base language names without case variations
	 */
	getBaseLanguageNames(): string[] {
		const baseLanguages = this.supportedLanguages.filter(lang => !LANGUAGE_BLACKLIST.has(lang) && !this.plugin.loadedSettings.disabledLanguages.includes(lang));

		// Return only lowercase versions to avoid duplicates
		return [...new Set(baseLanguages.map(lang => lang.toLowerCase()))];
	}

	/**
	 * Highlights code using Shiki and returns HTML string.
	 */
	async highlightToHtml(code: string, language: string): Promise<string> {
		if (!this.obsidianSafeLanguageNames().includes(language)) {
			return `<pre><code>${this.escapeHtml(code)}</code></pre>`;
		}

		// 如果使用 Worker 模式，不需要 highlightToHtml
		// 因为 Worker 主要用于 tokens，而不是 HTML
		if (this.workerAvailable) {
			return `<pre><code>${this.escapeHtml(code)}</code></pre>`;
		}

		// 同步模式
		if (!this.shiki) {
			return `<pre><code>${this.escapeHtml(code)}</code></pre>`;
		}

		// load bundled language when needed
		if (!this.shiki.getLoadedLanguages().includes(language)) {
			await this.shiki.loadLanguage(language as BundledLanguage);
		}

		const theme = await this.obsidianTheme.getThemeIdentifier();
		return this.shiki.codeToHtml(code, {
			lang: language as BundledLanguage,
			theme,
		});
	}

	async getHighlightTokens(code: string, lang: string): Promise<TokensResult | undefined> {
		if (!this.obsidianSafeLanguageNames().includes(lang)) {
			return undefined;
		}

		// 使用缓存的主题标识符，避免重复查询
		if (!this.cachedThemeIdentifier) {
			this.cachedThemeIdentifier = await this.obsidianTheme.getThemeIdentifier();
		}
		const theme = this.cachedThemeIdentifier;

		// Worker 模式
		if (this.workerAvailable) {
			try {
				// 按需加载语言
				if (!this.loadedLanguages.has(lang)) {
					await shikiWorkerManager.loadLanguage(lang);
					this.loadedLanguages.add(lang);
				}

				// 从 Worker 获取 tokens
				const tokens = await shikiWorkerManager.highlightTokens(code, lang, theme);
				return this.convertToTokensResult(tokens);
			} catch (error) {
				console.error('Shiki: Worker highlight failed, falling back to sync:', error);
				// 回退到同步模式
				this.workerAvailable = false;
				this.useWorker = false;
			}
		}

		// 同步模式（回退）
		if (!this.shiki) {
			// 如果 shiki 还没有初始化，需要先初始化
			console.warn('Shiki: Sync mode not initialized, initializing now...');
			try {
				const theme = await this.obsidianTheme.getTheme();
				this.shiki = await createHighlighter({
					themes: [theme],
					langs: this.customLanguages,
				});
			} catch (e) {
				console.error('Shiki: Failed to initialize sync mode:', e);
				return undefined;
			}
		}

		if (!this.shiki) {
			return undefined;
		}

		// load bundled language when needed
		if (!this.shiki.getLoadedLanguages().includes(lang)) {
			await this.shiki.loadLanguage(lang as BundledLanguage);
		}

		// 直接处理，Shiki 已经足够快
		return this.shiki.codeToTokens(code, {
			lang: lang as BundledLanguage,
			theme,
		});
	}

	/**
	 * 将 SerializableToken[][] 转换为 TokensResult 格式
	 */
	private convertToTokensResult(tokens: SerializableToken[][]): TokensResult {
		return {
			tokens,
		} as TokensResult;
	}

	renderTokens(tokens: ThemedToken[], parent: HTMLElement): void {
		for (const token of tokens) {
			this.tokenToSpan(token, parent);
		}
	}

	tokenToSpan(token: ThemedToken, parent: HTMLElement): void {
		const tokenStyle = this.getTokenStyle(token);
		parent.createSpan({
			text: token.content,
			cls: tokenStyle.classes.join(' '),
			attr: { style: tokenStyle.style },
		});
	}

	getTokenStyle(token: ThemedToken): { style: string; classes: string[] } {
		const fontStyle = token.fontStyle ?? 0;

		return {
			style: `color: ${token.color}`,
			classes: [
				(fontStyle & 1) !== 0 ? 'shiki-italic' : undefined,
				(fontStyle & 2) !== 0 ? 'shiki-bold' : undefined,
				(fontStyle & 4) !== 0 ? 'shiki-ul' : undefined,
			].filter(Boolean) as string[],
		};
	}

	/**
	 * 清除主题缓存（主题变更时调用）
	 */
	clearThemeCache(): void {
		this.cachedThemeIdentifier = null;
	}

	/**
	 * Escape HTML to prevent XSS attacks.
	 */
	private escapeHtml(text: string): string {
		const div = document.createElement('div');
		div.textContent = text;
		return div.innerHTML;
	}
}
