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

	// 缓存主题标识符，避免重复查询
	private cachedThemeIdentifier: string | null = null;

	// Promise-based readiness: resolves when shiki is ready
	private readyPromise: Promise<void>;
	private readyResolve!: () => void;

	constructor(plugin: ShikiPlugin) {
		this.plugin = plugin;
		this.obsidianTheme = new ObsidianTheme(this.plugin);
		this.shiki = null;
		this.readyPromise = new Promise<void>(resolve => {
			this.readyResolve = resolve;
		});
	}

	/**
	 * Returns a promise that resolves when the highlighter is ready.
	 * Much more efficient than polling `shiki` in a loop.
	 */
	waitUntilReady(): Promise<void> {
		return this.readyPromise;
	}

	async load(): Promise<void> {
		await this.loadCustomThemes();
		await this.loadCustomLanguages();
		await this.loadShiki();

		this.supportedLanguages = [...Object.keys(bundledLanguages), ...LANGUAGE_SPECIAL, ...this.customLanguages.map(i => i.name)];
	}

	async unload(): Promise<void> {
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

		// 不等待初始化完成，立即返回
		// 初始化在后台进行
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
			this.readyResolve();
		} catch (e) {
			console.error('Shiki: Background initialization failed:', e);
			// Resolve anyway so waiters don't hang forever
			this.readyResolve();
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

		if (!this.shiki) {
			// 如果 shiki 还没有初始化，需要先初始化
			console.warn('Shiki: Not initialized, initializing now...');
			try {
				const themeObj = await this.obsidianTheme.getTheme();
				this.shiki = await createHighlighter({
					themes: [themeObj],
					langs: this.customLanguages,
				});
			} catch (e) {
				console.error('Shiki: Failed to initialize:', e);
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

		return this.shiki.codeToTokens(code, {
			lang: lang as BundledLanguage,
			theme,
		});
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
