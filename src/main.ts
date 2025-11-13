import { loadPrism, Plugin, TFile, type MarkdownPostProcessor } from 'obsidian';
import { CodeBlock } from 'src/CodeBlock';
import { createCm6Plugin } from 'src/codemirror/Cm6_ViewPlugin';
import { DEFAULT_SETTINGS, type Settings } from 'src/settings/Settings';
import { ShikiSettingsTab } from 'src/settings/SettingsTab';
import { filterHighlightAllPlugin } from 'src/PrismPlugin';
import { CodeHighlighter } from 'src/Highlighter';
import { InlineCodeBlock } from 'src/InlineCodeBlock';

export const SHIKI_INLINE_REGEX = /^\{([^\s]+)\} (.*)/i; // format: `{lang} code`

export default class ShikiPlugin extends Plugin {
	highlighter!: CodeHighlighter;
	activeCodeBlocks!: Map<string, (CodeBlock | InlineCodeBlock)[]>;
	settings!: Settings;
	loadedSettings!: Settings;
	updateCm6Plugin!: () => Promise<void>;

	codeBlockProcessors: MarkdownPostProcessor[] = [];

	async onload(): Promise<void> {
		await this.loadSettings();
		this.loadedSettings = structuredClone(this.settings);
		this.addSettingTab(new ShikiSettingsTab(this));

		this.highlighter = new CodeHighlighter(this);
		await this.highlighter.load();

		this.activeCodeBlocks = new Map();

		this.registerInlineCodeProcessor();
		this.registerCodeBlockProcessors();

		this.registerEditorExtension([createCm6Plugin(this)]);

		// this is a workaround for the fact that obsidian does not rerender the code block
		// when the start line with the language changes, and we need that for the EC meta string
		this.registerEvent(
			this.app.vault.on('modify', async file => {
				// sleep 0 so that the code block context is updated before we rerender
				await sleep(100);

				if (file instanceof TFile) {
					if (this.activeCodeBlocks.has(file.path)) {
						for (const codeBlock of this.activeCodeBlocks.get(file.path)!) {
							void codeBlock.rerenderOnNoteChange();
						}
					}
				}
			}),
		);

		this.registerEvent(
			this.app.workspace.on('css-change', () => {
				void this.reloadHighlighter();
			}),
		);

		this.addCommand({
			id: 'reload-highlighter',
			name: 'Reload highlighter',
			callback: () => {
				void this.reloadHighlighter();
			},
		});

		await this.registerPrismPlugin();
	}

	async reloadHighlighter(): Promise<void> {
		await this.highlighter.unload();

		this.loadedSettings = structuredClone(this.settings);

		await this.highlighter.load();

		for (const [_, codeBlocks] of this.activeCodeBlocks) {
			for (const codeBlock of codeBlocks) {
				await codeBlock.forceRerender();
			}
		}

		await this.updateCm6Plugin();
	}

	async registerPrismPlugin(): Promise<void> {
		/* eslint-disable */

		await loadPrism();

		const prism = await loadPrism();
		filterHighlightAllPlugin(prism);
		prism.plugins.filterHighlightAll.reject.addSelector('div.expressive-code pre code');
	}

	registerCodeBlockProcessors(): void {
		// Use a single universal processor that handles all case variations
		this.registerMarkdownPostProcessor(async (el, ctx) => {
			// Find all pre code blocks that haven't been processed yet
			const codeBlocks = el.querySelectorAll('pre:not(.shiki-processed) code');

			for (let i = 0; i < codeBlocks.length; i++) {
				const codeElement = codeBlocks[i] as HTMLElement;
				const preElement = codeElement.parentElement as HTMLElement;

				if (!preElement || preElement.hasClass('shiki-processed')) {
					continue;
				}

				// Get the language from the section info
				const sectionInfo = ctx.getSectionInfo(preElement);
				if (!sectionInfo) {
					continue;
				}

				const lines = sectionInfo.text.split('\n');
				const startLine = lines[sectionInfo.lineStart];

				// Extract language from code block marker (``` or ~~~)
				const langMatch = startLine.match(/^```\s*(\w+)/i);
				if (!langMatch) {
					continue;
				}

				const detectedLang = langMatch[1];
				const normalizedLang = this.normalizeLanguageName(detectedLang);

				// Check if this is a supported language
				if (this.highlighter.obsidianSafeLanguageNames().includes(normalizedLang)) {
					// Get the source code content
					const sourceLines = lines.slice(sectionInfo.lineStart + 1, sectionInfo.lineEnd);
					const source = sourceLines.join('\n');

					// Apply syntax highlighting by adding CSS classes only
					await this.applySyntaxHighlighting(codeElement, source, normalizedLang);
				}

				// Mark as processed to avoid re-processing
				preElement.addClass('shiki-processed');
			}
		});
	}

	/**
	 * Normalize language name to a consistent format
	 */
	private normalizeLanguageName(language: string): string {
		const lowerLang = language.toLowerCase();

		// Handle common variations
		if (lowerLang === 'yaml' || lowerLang === 'yml') {
			return 'yaml';
		}
		if (lowerLang === 'javascript' || lowerLang === 'js') {
			return 'javascript';
		}
		if (lowerLang === 'typescript' || lowerLang === 'ts') {
			return 'typescript';
		}

		return lowerLang;
	}

	private async applySyntaxHighlighting(codeElement: HTMLElement, source: string, language: string): Promise<void> {
		try {
			// Get syntax highlighting tokens from Shiki
			const highlight = await this.highlighter.getHighlightTokens(source, language.toLowerCase());

			if (!highlight) {
				// If no highlighting available, just add a basic class
				codeElement.addClass('shiki-code');
				codeElement.addClass(`shiki-${language.toLowerCase()}`);
				return;
			}

			// Apply syntax highlighting by wrapping text nodes in spans with appropriate classes
			const tokens = highlight.tokens.flat(1);
			const fragment = document.createDocumentFragment();

			let currentIndex = 0;
			for (const token of tokens) {
				// Add any text before this token
				if (token.offset > currentIndex) {
					const textNode = document.createTextNode(source.substring(currentIndex, token.offset));
					fragment.appendChild(textNode);
				}

				// Create a span for this token with appropriate styling
				const tokenStyle = this.highlighter.getTokenStyle(token);
				const span = document.createElement('span');
				span.textContent = token.content;

				// Add CSS classes and styles
				if (tokenStyle.classes.length > 0) {
					span.className = tokenStyle.classes.join(' ');
				}
				if (tokenStyle.style) {
					span.setAttribute('style', tokenStyle.style);
				}

				fragment.appendChild(span);
				currentIndex = token.offset + token.content.length;
			}

			// Add any remaining text
			if (currentIndex < source.length) {
				const textNode = document.createTextNode(source.substring(currentIndex));
				fragment.appendChild(textNode);
			}

			// Clear the original content and replace with highlighted version
			codeElement.innerHTML = '';
			codeElement.appendChild(fragment);
			codeElement.addClass('shiki-code');
			codeElement.addClass(`shiki-${language.toLowerCase()}`);

		} catch (error) {
			console.warn(`Failed to apply syntax highlighting for ${language}:`, error);
			// If highlighting fails, just add basic classes
			codeElement.addClass('shiki-code');
			codeElement.addClass(`shiki-${language.toLowerCase()}`);
		}
	}

	registerInlineCodeProcessor(): void {
		this.registerMarkdownPostProcessor(async (el, ctx) => {
			const inlineCodes = el.findAll(':not(pre) > code');
			for (let codeElm of inlineCodes) {
				let match = codeElm.textContent?.match(SHIKI_INLINE_REGEX); // format: `{lang} code`
				if (!match) {
					continue;
				}

				const codeBlock = new InlineCodeBlock(this, codeElm, match[2], match[1], ctx);

				ctx.addChild(codeBlock);
			}
		});
	}

	onunload(): void {
		this.highlighter.unload();
	}

	addActiveCodeBlock(codeBlock: CodeBlock | InlineCodeBlock): void {
		const filePath = codeBlock.ctx.sourcePath;

		if (!this.activeCodeBlocks.has(filePath)) {
			this.activeCodeBlocks.set(filePath, [codeBlock]);
		} else {
			this.activeCodeBlocks.get(filePath)!.push(codeBlock);
		}
	}

	removeActiveCodeBlock(codeBlock: CodeBlock | InlineCodeBlock): void {
		const filePath = codeBlock.ctx.sourcePath;

		if (this.activeCodeBlocks.has(filePath)) {
			const index = this.activeCodeBlocks.get(filePath)!.indexOf(codeBlock);
			if (index !== -1) {
				this.activeCodeBlocks.get(filePath)!.splice(index, 1);
			}
		}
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
