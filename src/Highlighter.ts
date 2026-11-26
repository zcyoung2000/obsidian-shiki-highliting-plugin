import type ShikiPlugin from 'src/main';
import {
	bundledLanguages,
	createHighlighter,
	type LanguageRegistration,
	type BundledLanguage,
	type ThemedToken,
	type TokensResult,
	type Highlighter,
	type ThemeRegistration,
	type BuiltinTheme,
	type GrammarState,
} from 'shiki';
import { ObsidianTheme } from 'src/themes/ObsidianTheme';
import { normalizePath, Notice } from 'obsidian';

interface CustomTheme {
	name: string;
	displayName: string;
	type: string;
	colors?: Record<string, string>;
	settings?: ThemeRegistration['settings'];
	tokenColors?: ThemeRegistration['settings'];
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

	// 缓存安全语言集合，避免每次 filter + includes 线性查找
	private safeLanguageSet: Map<string, string> | null = null;

	// 已加载语言集合，避免每次 getLoadedLanguages().includes 线性查找
	private loadedLangSet = new Set<string>();
	private languageLoadPromises = new Map<string, Promise<void>>();
	private initializationGeneration = 0;
	private initializationPromise: Promise<void> = Promise.resolve();

	constructor(plugin: ShikiPlugin) {
		this.plugin = plugin;
		this.obsidianTheme = new ObsidianTheme(this.plugin);
		this.shiki = null;
	}

	/**
	 * Returns a promise that resolves when the highlighter is ready.
	 * Much more efficient than polling `shiki` in a loop.
	 */
	waitUntilReady(): Promise<void> {
		return this.initializationPromise;
	}

	async load(): Promise<void> {
		const generation = ++this.initializationGeneration;
		await this.loadCustomThemes();
		if (generation !== this.initializationGeneration) return;
		await this.loadCustomLanguages();
		if (generation !== this.initializationGeneration) return;
		this.supportedLanguages = [...Object.keys(bundledLanguages), ...LANGUAGE_SPECIAL, ...this.customLanguages.map(i => i.name)];
		// supportedLanguages 重建后失效安全语言缓存
		this.safeLanguageSet = null;
		await this.loadShiki();
	}

	async unload(): Promise<void> {
		this.initializationGeneration++;
		if (this.shiki) {
			this.shiki.dispose();
			this.shiki = null;
		}
		this.safeLanguageSet = null;
		this.loadedLangSet.clear();
		this.languageLoadPromises.clear();
		this.initializationPromise = Promise.resolve();
		this.clearThemeCache();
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
				if (!theme.colors && !theme.tokenColors && !theme.settings) {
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
		const generation = this.initializationGeneration;
		const theme = await this.obsidianTheme.getTheme();
		if (generation !== this.initializationGeneration) return;
		this.cachedThemeIdentifier = typeof theme === 'string' ? theme : theme.name!;
		this.loadedLangSet.clear();
		this.languageLoadPromises.clear();
		this.initializationPromise = this.initializeShikiInBackground(theme, generation);
	}

	/**
	 * 在后台初始化 Shiki，不阻塞插件加载
	 */
	private async initializeShikiInBackground(theme: ThemeRegistration | BuiltinTheme, generation: number): Promise<void> {
		try {
			console.debug('Shiki: Starting background initialization...');
			const startTime = performance.now();
			const highlighter = await createHighlighter({
				themes: [theme],
				langs: this.customLanguages,
			});
			if (generation !== this.initializationGeneration) {
				highlighter.dispose();
				return;
			}
			this.shiki = highlighter;
			this.loadedLangSet = new Set(highlighter.getLoadedLanguages().map(lang => lang.toLowerCase()));
			console.debug(`Shiki: Background initialization took ${(performance.now() - startTime).toFixed(0)}ms`);
		} catch (e) {
			if (generation === this.initializationGeneration) {
				console.error('Shiki: Background initialization failed:', e);
			}
		}
	}

	/**
	 * All languages that are safe to use with Obsidian's `registerMarkdownCodeBlockProcessor`.
	 */
	obsidianSafeLanguageNames(): string[] {
		return this.supportedLanguages.filter(lang => !LANGUAGE_BLACKLIST.has(lang) && !this.plugin.loadedSettings.disabledLanguages.includes(lang));
	}

	/**
	 * 带缓存的安全语言集合，用于 O(1) 查找。
	 * supportedLanguages / disabledLanguages 变化时通过 load/unload 失效。
	 */
	private getSafeLanguageSet(): Map<string, string> {
		this.safeLanguageSet ??= new Map(this.obsidianSafeLanguageNames().map(lang => [lang.toLowerCase(), lang]));
		return this.safeLanguageSet;
	}

	/**
	 * 失效安全语言集合缓存（disabledLanguages 变化时调用）。
	 */
	invalidateLanguageCache(): void {
		this.safeLanguageSet = null;
	}

	/**
	 * Get base language names without case variations
	 */
	getBaseLanguageNames(): string[] {
		const baseLanguages = this.supportedLanguages.filter(
			lang => !LANGUAGE_BLACKLIST.has(lang) && !this.plugin.loadedSettings.disabledLanguages.includes(lang),
		);

		// Return only lowercase versions to avoid duplicates
		return [...new Set(baseLanguages.map(lang => lang.toLowerCase()))];
	}

	getCustomTheme(themeName: string): ThemeRegistration | undefined {
		const customTheme = this.customThemes?.find(theme => theme.name.toLowerCase() === themeName.toLowerCase());
		if (!customTheme) return undefined;

		return {
			name: customTheme.name,
			displayName: customTheme.displayName,
			type: this.obsidianTheme.isDarkMode() ? 'dark' : 'light',
			colors: customTheme.colors ?? {},
			settings: customTheme.settings ?? customTheme.tokenColors ?? [],
		};
	}

	canHighlight(lang: string): boolean {
		return this.getSafeLanguageSet().has(lang.toLowerCase());
	}

	async getHighlightTokens(
		code: string,
		lang: string,
		signal?: AbortSignal,
		onProgress?: (tokens: ThemedToken[][], from: number, to: number) => void,
	): Promise<TokensResult | undefined> {
		if (signal?.aborted) return undefined;
		const normalizedLang = lang.toLowerCase();
		const canonicalLang = this.getSafeLanguageSet().get(normalizedLang);
		if (!canonicalLang) {
			return undefined;
		}

		const generation = this.initializationGeneration;
		await this.waitUntilReady();
		if (!this.shiki || generation !== this.initializationGeneration || signal?.aborted) return undefined;

		this.cachedThemeIdentifier ??= await this.obsidianTheme.getThemeIdentifier();
		const theme = this.cachedThemeIdentifier;

		const engine = this.shiki;
		const languageKey = canonicalLang.toLowerCase();
		if (!this.loadedLangSet.has(languageKey)) {
			let loading = this.languageLoadPromises.get(languageKey);
			if (!loading) {
				const loadPromise = engine.loadLanguage(canonicalLang as BundledLanguage).then(() => {
					if (this.shiki === engine) this.loadedLangSet.add(languageKey);
				});
				loading = loadPromise.finally(() => {
					if (this.languageLoadPromises.get(languageKey) === loading) {
						this.languageLoadPromises.delete(languageKey);
					}
				});
				this.languageLoadPromises.set(languageKey, loading);
			}
			await loading;
		}

		if (this.shiki !== engine || signal?.aborted) return undefined;
		const options = {
			lang: canonicalLang as BundledLanguage,
			theme,
		};

		const lines = code.split('\n');
		const batchLines = 16;
		if (lines.length <= batchLines) {
			return engine.codeToTokens(code, options);
		}

		const result: ThemedToken[][] = [];
		let metadata: TokensResult | undefined;
		let grammarState: GrammarState | undefined;
		let lineOffset = 0;
		for (let i = 0; i < lines.length; i += batchLines) {
			if (this.shiki !== engine || signal?.aborted) return undefined;
			const rawBatch = lines.slice(i, i + batchLines).join('\n');
			// A CRLF boundary must not become a bare CR at the end of a batch.
			const batch = i + batchLines < lines.length && rawBatch.endsWith('\r') ? rawBatch.slice(0, -1) : rawBatch;
			const highlighted = engine.codeToTokens(batch, {
				...options,
				...(grammarState ? { grammarState } : {}),
			});
			metadata ??= highlighted;
			for (const tokenLine of highlighted.tokens) {
				for (const token of tokenLine) token.offset += lineOffset;
				result.push(tokenLine);
			}
			grammarState = engine.getLastGrammarState(highlighted.tokens);
			onProgress?.(highlighted.tokens, lineOffset, lineOffset + batch.length);
			lineOffset += rawBatch.length + (i + batchLines < lines.length ? 1 : 0);
			if (i + batchLines < lines.length) {
				const scheduler = (globalThis as typeof globalThis & { scheduler?: { yield?: () => Promise<void> } }).scheduler;
				if (scheduler?.yield) await scheduler.yield();
				else await new Promise<void>(resolve => setTimeout(resolve, 0));
			}
		}

		return { ...metadata, tokens: result };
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
}
