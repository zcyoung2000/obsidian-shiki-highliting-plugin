import { loadPrism, Plugin, TFile, type MarkdownPostProcessor, MarkdownView } from 'obsidian';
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

		// Add event listeners to trigger CodeMirror processing
		this.addCodeBlockEventListeners();
	}

	/**
	 * Add event listeners to trigger CodeMirror code block processing
	 */
	private addCodeBlockEventListeners(): void {
		console.log('🚀 [Shiki] Adding code block event listeners');

		// Trigger on file open
		this.registerEvent(
			this.app.workspace.on('file-open', async (file) => {
				if (file instanceof TFile) {
					console.log('📂 [Shiki] File opened:', file.path);
					// Wait for the editor to be ready
					await sleep(500);
					// Trigger CodeMirror processing like reload does
					if (this.updateCm6Plugin) {
						await this.updateCm6Plugin();
					}
				}
			}),
		);

		// Trigger on layout change (when switching panes, etc.)
		this.registerEvent(
			this.app.workspace.on('layout-change', async () => {
				console.log('🔄 [Shiki] Layout changed');
				await sleep(300);
				// Trigger CodeMirror processing
				if (this.updateCm6Plugin) {
					await this.updateCm6Plugin();
				}
			}),
		);

		// Trigger on active leaf change
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', async () => {
				console.log('🔄 [Shiki] Active leaf changed');
				await sleep(200);
				// Trigger CodeMirror processing
				if (this.updateCm6Plugin) {
					await this.updateCm6Plugin();
				}
			}),
		);

		// Initial processing after plugin loads
		setTimeout(async () => {
			console.log('🚀 [Shiki] Initial CodeMirror processing');
			if (this.updateCm6Plugin) {
				await this.updateCm6Plugin();
			}
		}, 2000);

		// Setup scroll-based progressive loading
		this.setupScrollBasedLoading();
	}

	/**
	 * Setup scroll-based progressive code block loading
	 */
	private setupScrollBasedLoading(): void {
		console.log('📜 [Shiki] Setting up scroll-based loading');

		// Track last scroll position to detect significant scrolling
		let lastScrollY = window.scrollY;
		let scrollTimeout: ReturnType<typeof setTimeout> | null = null;

		const handleScroll = async () => {
			const currentScrollY = window.scrollY;
			const scrollDelta = Math.abs(currentScrollY - lastScrollY);

			// Only trigger if scrolled a significant amount (100px)
			if (scrollDelta < 100) {
				return;
			}

			console.log(`📜 [Shiki] Scroll detected: ${scrollDelta}px delta`);

			// Clear existing timeout
			if (scrollTimeout) {
				clearTimeout(scrollTimeout);
			}

			// Short delay to allow scroll to settle a bit
			scrollTimeout = setTimeout(async () => {
				console.log('🔄 [Shiki] Triggering code block processing after scroll');
				await this.processVisibleCodeBlocks();
				lastScrollY = window.scrollY;
			}, 100); // Reduced from 300ms to 100ms

			// Update last scroll position for next detection
			lastScrollY = currentScrollY;
		};

		// Monitor scroll events with passive listener for performance
		const scrollHandler = () => {
			requestAnimationFrame(handleScroll);
		};

		document.addEventListener('scroll', scrollHandler, { passive: true });

		// Also monitor wheel events for more responsive scrolling
		const wheelHandler = () => {
			// Immediate trigger on wheel events
			if (scrollTimeout) {
				clearTimeout(scrollTimeout);
			}

			scrollTimeout = setTimeout(async () => {
				console.log('🔄 [Shiki] Triggering code block processing after wheel');
				await this.processVisibleCodeBlocks();
			}, 50); // Very short delay for wheel events
		};

		document.addEventListener('wheel', wheelHandler, { passive: true });

		// Clean up on unload
		this.register(() => {
			document.removeEventListener('scroll', scrollHandler);
			document.removeEventListener('wheel', wheelHandler);
			if (scrollTimeout) {
				clearTimeout(scrollTimeout);
			}
		});

		// Also monitor editor scroll events specifically
		this.registerEvent(
			this.app.workspace.on('editor-change', async () => {
				// Trigger processing when editor content changes
				await sleep(100);
				if (this.updateCm6Plugin) {
					await this.updateCm6Plugin();
				}
			})
		);

		// Setup scroll listeners for editor containers after a short delay
		setTimeout(() => {
			const activeLeaf = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (activeLeaf) {
				const containerEl = activeLeaf.containerEl;

				// Look for scroll containers in the editor
				const scrollContainers = [
					containerEl.querySelector('.cm-scroller') as HTMLElement,
					containerEl.querySelector('.markdown-preview-view') as HTMLElement,
					containerEl.querySelector('.markdown-source-view') as HTMLElement
				].filter(el => el);

				console.log(`🔍 [Shiki] Found ${scrollContainers.length} scroll containers to monitor`);

				scrollContainers.forEach((scrollEl, index) => {
					let elementScrollTop = scrollEl.scrollTop;

					const elementScrollHandler = () => {
						const currentScrollTop = scrollEl.scrollTop;
						const scrollDelta = Math.abs(currentScrollTop - elementScrollTop);

						// Only trigger if scrolled a significant amount (smaller threshold for editor)
						if (scrollDelta < 30) {
							return;
						}

						console.log(`📜 [Shiki] Editor-${index} scroll detected: ${scrollDelta}px delta`);

						if (scrollTimeout) {
							clearTimeout(scrollTimeout);
						}

						scrollTimeout = setTimeout(async () => {
							console.log(`🔄 [Shiki] Triggering code block processing after Editor-${index} scroll`);
							await this.processVisibleCodeBlocks();
							elementScrollTop = scrollEl.scrollTop;
						}, 80); // Even shorter delay for editor scrolling

						elementScrollTop = currentScrollTop;
					};

					scrollEl.addEventListener('scroll', elementScrollHandler, { passive: true });

					// Clean up on unload
					this.register(() => {
						scrollEl.removeEventListener('scroll', elementScrollHandler);
					});
				});
			}
		}, 1000);

		// Initial processing of visible code blocks
		setTimeout(async () => {
			await this.processVisibleCodeBlocks();
		}, 2000);
	}

	/**
	 * Process code blocks that are currently visible in the viewport
	 */
	private async processVisibleCodeBlocks(): Promise<void> {
		console.log('👁️ [Shiki] Processing visible code blocks');

		try {
			const activeLeaf = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (!activeLeaf) {
				return;
			}

			// Get the scroll container and viewport info
			const containerEl = activeLeaf.containerEl;
			const scrollEl = containerEl.querySelector('.markdown-preview-view, .markdown-source-view .cm-scroller') as HTMLElement;

			if (!scrollEl) {
				console.log('⚠️ [Shiki] No scroll container found, using window viewport');
				// Fallback to window viewport
				const viewportHeight = window.innerHeight;
				const scrollTop = window.scrollY;
				const viewportTop = scrollTop - viewportHeight;
				const viewportBottom = scrollTop + (viewportHeight * 2);

				console.log('📏 [Shiki] Window Viewport:', {
					top: viewportTop,
					bottom: viewportBottom,
					height: viewportHeight,
					scrollTop
				});

				await this.processCodeBlocksInViewport(viewportTop, viewportBottom);
				return;
			}

			const viewportHeight = scrollEl.clientHeight;
			const scrollTop = scrollEl.scrollTop;

			// Define viewport with some padding (load code blocks that are within 150% of viewport height)
			const viewportTop = Math.max(0, scrollTop - (viewportHeight * 0.5));
			const viewportBottom = scrollTop + (viewportHeight * 1.5);

			console.log('📏 [Shiki] Editor Viewport:', {
				top: viewportTop,
				bottom: viewportBottom,
				height: viewportHeight,
				scrollTop
			});

			await this.processCodeBlocksInViewport(viewportTop, viewportBottom, scrollEl);

		} catch (error) {
			console.warn('❌ [Shiki] Error processing visible code blocks:', error);
		}
	}

	/**
	 * Process code blocks within a specified viewport range
	 */
	private async processCodeBlocksInViewport(viewportTop: number, viewportBottom: number, scrollEl?: HTMLElement): Promise<void> {
		// Find all code blocks in the document
		const allCodeBlocks = Array.from(document.querySelectorAll('.HyperMD-codeblock, .cm-content.cm-lineWrapping, pre code'));
		console.log(`🔍 [Shiki] Found ${allCodeBlocks.length} total code blocks`);

		let processedCount = 0;
		for (const codeBlock of allCodeBlocks) {
			const element = codeBlock as HTMLElement;

			// Skip if already processed
			if (element.hasClass('shiki-processed')) {
				continue;
			}

			// Check if element is in or near viewport
			const rect = element.getBoundingClientRect();
			let elementTop: number;

			if (scrollEl) {
				// For editor scrolling
				const scrollRect = scrollEl.getBoundingClientRect();
				elementTop = rect.top - scrollRect.top + scrollEl.scrollTop;
			} else {
				// For window scrolling
				elementTop = rect.top + window.scrollY;
			}

			// Check if element is within viewport range
			if (elementTop >= viewportTop && elementTop <= viewportBottom) {
				console.log(`✨ [Shiki] Processing code block at position ${Math.round(elementTop)}`);

				// Mark as processing to avoid duplicate processing
				element.addClass('shiki-processed');

				// Trigger CodeMirror processing for this area
				if (this.updateCm6Plugin) {
					await this.updateCm6Plugin();
				}

				processedCount++;

				// Don't process too many at once to prevent blocking
				if (processedCount >= 3) {
					console.log('⏸️ [Shiki] Pausing processing (batch limit reached)');
					setTimeout(() => this.processVisibleCodeBlocks(), 300);
					break;
				}
			}
		}

		console.log(`✅ [Shiki] Processed ${processedCount} visible code blocks`);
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
