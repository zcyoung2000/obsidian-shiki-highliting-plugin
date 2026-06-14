import type ShikiPlugin from 'src/main';
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { type EditorState, type Range } from '@codemirror/state';
import { type SyntaxNode } from '@lezer/common';
import { syntaxTree } from '@codemirror/language';
import { Cm6_Util } from 'src/codemirror/Cm6_Util';
import { type ThemedToken } from 'shiki';
import { editorLivePreviewField } from 'obsidian';

const SHIKI_INLINE_REGEX = /^\{([^\s]+)\} (.*)/i; // format: `{lang} code`

enum DecorationUpdateType {
	Insert,
	Remove,
}

type DecorationUpdate = InsertDecoration | RemoveDecoration;

interface InsertDecoration {
	type: DecorationUpdateType.Insert;
	from: number;
	to: number;
	lang: string;
	content: string;
	hideLang?: boolean;
	hideTo?: number;
}

interface RemoveDecoration {
	type: DecorationUpdateType.Remove;
	from: number;
	to: number;
}

// Debounce delay for document changes (ms)
const DEBOUNCE_DELAY = 100;

// Pre-render configuration
const PRE_RENDER_BATCH_SIZE = 3; // number of code blocks to pre-render per idle batch

// Cache for processed code blocks: key = content hash, value = decorations
interface CachedBlock {
	contentHash: string;
	decorations: Range<Decoration>[];
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createCm6Plugin(plugin: ShikiPlugin) {
	// Shared cache across plugin instances (persists across view updates)
	const blockCache = new Map<string, CachedBlock>();
	const CACHE_LIMIT = 200; // 增加缓存大小以支持大文档

	return ViewPlugin.fromClass(
		class Cm6ViewPlugin {
			decorations: DecorationSet;
			view: EditorView;
			private debounceTimer: ReturnType<typeof setTimeout> | null = null;
			private pendingChangedRange: { from: number; to: number } | null = null;
			// Track which blocks have been rendered (by content hash)
			private renderedBlocks: Map<string, string> = new Map(); // key: position key, value: content hash
			// Pre-render state
			private preRenderTimer: number | null = null;
			private preRenderAbortController: AbortController | null = null;

			constructor(view: EditorView) {
				this.view = view;
				this.decorations = Decoration.none;
				// 延迟初始化，等待 Shiki 准备好
				void this.delayedInitialRender(view);

				plugin.updateCm6Plugin = (): Promise<void> => {
					// Only do full scan if decorations are empty (first load or theme change)
					if (this.decorations === Decoration.none) {
						return this.updateWidgets(this.view, { fullScan: true });
					}
					// Otherwise just refresh without forcing re-tokenize
					return this.updateWidgets(this.view, { fullScan: false });
				};
			}

			/**
			 * Triggered by codemirror when the view updates.
			 * Depending on the update type, the decorations are either updated or recreated.
			 *
			 * @param update
			 */
			update(update: ViewUpdate): void {
				this.decorations = this.decorations.map(update.changes);

				if (update.docChanged) {
					// Clear rendered blocks tracking since positions have shifted
					this.renderedBlocks.clear();
					
					// Get the range of changes
					let changedFrom = Infinity;
					let changedTo = -Infinity;
					
					update.changes.iterChanges((fromA, toA, fromB, toB) => {
						changedFrom = Math.min(changedFrom, fromB);
						changedTo = Math.max(changedTo, toB);
					});
					
					// Debounce and only update the affected range
					this.scheduleUpdate(update.view, changedFrom, changedTo);
				} else if (update.viewportChanged) {
					// 视口变化时，重新渲染可见区域
					this.view = update.view;
					void this.updateWidgets(update.view, { fullScan: false });

				} else if (update.selectionSet) {
					// Selection changes are handled immediately (for inline code visibility)
					this.view = update.view;
					void this.updateWidgets(update.view, { selectionOnly: true });
				}
			}

			/**
			 * Schedule a debounced update for document changes, tracking the affected range
			 */
			private scheduleUpdate(view: EditorView, changedFrom: number, changedTo: number): void {
				// Merge with pending range if exists
				if (this.pendingChangedRange) {
					this.pendingChangedRange.from = Math.min(this.pendingChangedRange.from, changedFrom);
					this.pendingChangedRange.to = Math.max(this.pendingChangedRange.to, changedTo);
				} else {
					this.pendingChangedRange = { from: changedFrom, to: changedTo };
				}
				
				if (this.debounceTimer) {
					clearTimeout(this.debounceTimer);
				}

				this.debounceTimer = setTimeout(() => {
					const range = this.pendingChangedRange;
					this.pendingChangedRange = null;
					this.view = view;
					
					if (range) {
						void this.updateWidgets(view, { changedRange: range });
					}
				}, DEBOUNCE_DELAY);
			}

			isLivePreview(state: EditorState): boolean {
				// @ts-ignore some strange private field not being assignable
				return state.field(editorLivePreviewField);
			}

			/**
			 * 延迟初始渲染，等待 Shiki 初始化完成
			 */
			private async delayedInitialRender(view: EditorView): Promise<void> {
				// 用 Promise 等待，不轮询
				await plugin.highlighter.waitUntilReady();

				if (!plugin.highlighter.shiki) {
					console.debug('Shiki: Initialization completed but shiki instance not available');
					return;
				}

				console.debug('Shiki: Initialized, starting document render');
				// 渲染所有代码块
				await this.updateWidgets(view, { fullScan: true });
			}

			/**
			 * Simple hash function for content
			 */
			private hashContent(lang: string, content: string): string {
				let hash = 0;
				const str = lang + ':' + content;
				for (let i = 0; i < str.length; i++) {
					const char = str.charCodeAt(i);
					hash = ((hash << 5) - hash) + char;
					hash = hash & hash;
				}
				return hash.toString(36);
			}

			/**
			 * Check if a code block overlaps with the changed range
			 */
			private blockOverlapsRange(blockFrom: number, blockTo: number, rangeFrom: number, rangeTo: number): boolean {
				return blockFrom <= rangeTo && blockTo >= rangeFrom;
			}

			/**
			 * Collect all code blocks from the full document text using regex.
			 * This finds blocks that may be outside the parsed syntax tree range.
			 * Returns blocks sorted by position.
			 */
			private collectAllCodeBlocks(view: EditorView): InsertDecoration[] {
				const doc = view.state.doc;
				const text = doc.toString();
				const blocks: InsertDecoration[] = [];

				// Match fenced code blocks (``` or ~~~)
				const fenceRegex = /^([ \t]*)(```|~~~)\s*(\S+)?.*$/gm;
				let match: RegExpExecArray | null;
				const fences: { pos: number; indent: string; fence: string; lang: string; isOpen: boolean; lineEnd: number }[] = [];

				while ((match = fenceRegex.exec(text)) !== null) {
					fences.push({
						pos: match.index,
						indent: match[1],
						fence: match[2],
						lang: match[3] ?? '',
						isOpen: !!match[3] || fences.length === 0 || !fences[fences.length - 1]?.lang,
						lineEnd: match.index + match[0].length,
					});
				}

				// Pair opening and closing fences
				let i = 0;
				while (i < fences.length) {
					const open = fences[i];
					if (!open.lang) {
						// This is a closing fence without a matching open, skip
						i++;
						continue;
					}

					// Find the matching close fence
					let closeIdx = -1;
					for (let j = i + 1; j < fences.length; j++) {
						const candidate = fences[j];
						// A closing fence must use the same fence character and not have a language
						if (candidate.fence === open.fence && !candidate.lang) {
							closeIdx = j;
							break;
						}
						// If we encounter another opening fence of the same type, stop
						if (candidate.lang) {
							// This is another opening block; the previous one is unclosed
							break;
						}
					}

					if (closeIdx >= 0) {
						// We have a complete block: content is between open.lineEnd and close.pos
						const contentStart = open.lineEnd + 1; // +1 for newline
						const closePos = fences[closeIdx].pos;
						// Content ends at the line before the closing fence
						const contentEnd = closePos > 0 && text[closePos - 1] === '\n'
							? closePos - 1
							: closePos;

						if (contentEnd > contentStart) {
							const content = text.slice(contentStart, contentEnd);
							blocks.push({
								type: DecorationUpdateType.Insert,
								from: contentStart,
								to: contentEnd,
								lang: open.lang,
								content,
							});
						}
						i = closeIdx + 1;
					} else {
						// Unclosed block: content from open.lineEnd to end of parsed range or document
						// We'll handle partial blocks: use whatever content is available after the opening fence
						const contentStart = open.lineEnd + 1;
						const contentEnd = text.length;
						if (contentEnd > contentStart) {
							const content = text.slice(contentStart, contentEnd);
							blocks.push({
								type: DecorationUpdateType.Insert,
								from: contentStart,
								to: contentEnd,
								lang: open.lang,
								content,
							});
						}
						i++;
					}
				}

				return blocks;
			}

			/**
			 * Updates all the widgets by traversing the syntax tree.
			 *
			 * @param view
			 * @param options
			 */
			async updateWidgets(view: EditorView, options: { fullScan?: boolean; selectionOnly?: boolean; changedRange?: { from: number; to: number } } = {}): Promise<void> {
				const { fullScan = false, selectionOnly = false, changedRange } = options;
				
				let lang = '';
				let state: SyntaxNode[] = [];
				const decorationUpdates: DecorationUpdate[] = [];

				syntaxTree(view.state).iterate({
					enter: nodeRef => {
						const node = nodeRef.node;

						const props: Set<string> = new Set<string>(node.type.name?.split('_'));

						if (props.has('formatting')) {
							return;
						}

						if (props.has('inline-code')) {
							const content = Cm6_Util.getContent(view.state, node.from, node.to);

							if (content.startsWith('{') && plugin.settings.inlineHighlighting) {
								const match = content.match(SHIKI_INLINE_REGEX); // format: `{lang} code`
								if (match) {
									const hasSelectionOverlap = Cm6_Util.checkSelectionAndRangeOverlap(view.state.selection, node.from - 1, node.to + 1);

									decorationUpdates.push({
										type: DecorationUpdateType.Insert,
										from: node.from,
										to: node.to,
										lang: match[1],
										content: match[2],
										hideLang: this.isLivePreview(view.state) && !hasSelectionOverlap,
										hideTo: node.from + match[1].length + 3, // hide `{lang} `
									});
								}
							} else {
								// we don't want to highlight normal inline code blocks, thus we remove any of our decorations
								// we could check if we even have any decorations at this node, but it's not necessary
								this.removeDecoration(node.from, node.to);
							}
							return;
						}

						// if selectionOnly, we only care about inline code blocks
						if (selectionOnly) {
							return;
						}

						if (props.has('HyperMD-codeblock') && !props.has('HyperMD-codeblock-begin') && !props.has('HyperMD-codeblock-end')) {
							state.push(node);
							return;
						}

						if (props.has('HyperMD-codeblock-begin')) {
							const content = Cm6_Util.getContent(view.state, node.from, node.to);

							lang = /^\s*(?:```|~~~)\s*(\S+)/.exec(content)?.[1] ?? '';
						}

						if (props.has('HyperMD-codeblock-end')) {
							if (state.length > 0 && lang !== '') {
								const start = state[0].from;
								const end = state[state.length - 1].to;
								
								const content = Cm6_Util.getContent(view.state, start, end);

								decorationUpdates.push({
									type: DecorationUpdateType.Insert,
									from: start,
									to: end,
									lang,
									content,
								});
							}

							if (state.length > 0 && lang === '') {
								const start = state[0].from;
								const end = state[state.length - 1].to;

								decorationUpdates.push({
									type: DecorationUpdateType.Remove,
									from: start,
									to: end,
								});
							}

							lang = '';
							state = [];
						}
					},
				});

				// **Fix for Problem 1**: Handle partial/incomplete code blocks.
				// If we have accumulated state nodes but never encountered HyperMD-codeblock-end,
				// it means the closing fence is outside the parsed syntax tree range (common for
				// very long code blocks where only the top is visible). Process whatever we have.
				if (state.length > 0 && lang !== '') {
					const start = state[0].from;
					const end = state[state.length - 1].to;
					const content = Cm6_Util.getContent(view.state, start, end);

					decorationUpdates.push({
						type: DecorationUpdateType.Insert,
						from: start,
						to: end,
						lang,
						content,
					});

					lang = '';
					state = [];
				}

				// Process updates concurrently for better performance
				const operations = await Promise.all(decorationUpdates.map(async (node) => {
					try {
						if (node.type === DecorationUpdateType.Remove) {
							return { type: 'remove', from: node.from, to: node.to } as const;
						} else if (node.type === DecorationUpdateType.Insert) {
							const decorations = await this.buildDecorations(node.hideTo ?? node.from, node.to, node.lang, node.content);
							if (decorations === null) {
								// Block already rendered, skip
								return { type: 'skip' } as const;
							}
							return { 
								type: 'insert', 
								from: node.from, 
								to: node.to, 
								decorations,
								hideLang: node.hideLang,
								hideTo: node.hideTo
							} as const;
						}
						return null;
					} catch (e) {
						console.error(e);
						return null;
					}
				}));

				// Apply updates synchronously
				let hasChanges = false;
				for (const op of operations) {
					if (!op || op.type === 'skip') continue;

					if (op.type === 'remove') {
						this.removeDecoration(op.from, op.to);
						hasChanges = true;
					} else if (op.type === 'insert') {
						this.removeDecoration(op.from, op.to);
						const decorations = op.decorations;
						
						if (op.hideLang && op.hideTo) {
							decorations.unshift(Decoration.replace({}).range(op.from, op.hideTo));
						}
						this.addDecoration(op.from, op.to, decorations);
						hasChanges = true;
					}
				}

				if (hasChanges) {
					this.view.dispatch(this.view.state.update({}));
				}

				// **Fix for Problem 2**: Schedule pre-rendering of off-screen code blocks
				// Only trigger after visible rendering is done and not during rapid edits
				if (!selectionOnly && !changedRange) {
					this.schedulePreRender(view);
				}
			}

			/**
			 * Schedule idle-time pre-rendering of code blocks that are not yet in the viewport.
			 * Uses requestIdleCallback to only run when the browser is genuinely idle.
			 */
			private schedulePreRender(view: EditorView): void {
				// Cancel any pending pre-render
				if (this.preRenderTimer !== null) {
					if (typeof cancelIdleCallback === 'function') {
						cancelIdleCallback(this.preRenderTimer);
					} else {
						clearTimeout(this.preRenderTimer);
					}
					this.preRenderTimer = null;
				}
				if (this.preRenderAbortController) {
					this.preRenderAbortController.abort();
					this.preRenderAbortController = null;
				}

				// Use requestIdleCallback if available, otherwise fall back to setTimeout
				if (typeof requestIdleCallback === 'function') {
					this.preRenderTimer = requestIdleCallback(() => {
						this.preRenderTimer = null;
						void this.preRenderOffscreenBlocks(view);
					}, { timeout: 2000 });
				} else {
					this.preRenderTimer = window.setTimeout(() => {
						this.preRenderTimer = null;
						void this.preRenderOffscreenBlocks(view);
					}, 300);
				}
			}

			/**
			 * Wait for the next idle period or setTimeout fallback.
			 * Yields control to the browser so user interactions are not blocked.
			 */
			private yieldToMain(): Promise<void> {
				return new Promise(resolve => {
					if (typeof requestIdleCallback === 'function') {
						requestIdleCallback(() => resolve(), { timeout: 100 });
					} else {
						setTimeout(resolve, 0);
					}
				});
			}

			/**
			 * Pre-render code blocks that are outside the current viewport.
			 * Tokenizes one block at a time, yielding to the main thread after each
			 * to prevent Shiki's synchronous codeToTokens() from causing frame drops.
			 */
			private async preRenderOffscreenBlocks(view: EditorView): Promise<void> {
				const abortController = new AbortController();
				this.preRenderAbortController = abortController;

				try {
					// Get visible range from viewport
					const viewport = view.viewport;

					// Collect all code blocks from the full document
					const allBlocks = this.collectAllCodeBlocks(view);

					// Filter to only blocks not already in cache and not in viewport
					const offscreenBlocks = allBlocks.filter(block => {
						const contentHash = this.hashContent(block.lang, block.content);
						const posKey = `${block.from}-${block.to}`;
						// Skip blocks already rendered or cached
						if (this.renderedBlocks.get(posKey) === contentHash) return false;
						if (blockCache.has(contentHash)) return false;
						// Skip blocks in viewport (they were already handled by updateWidgets)
						if (block.from <= viewport.to && block.to >= viewport.from) return false;
						return true;
					});

					if (offscreenBlocks.length === 0) return;

					// Sort by proximity to viewport (closer blocks first)
					const viewportCenter = (viewport.from + viewport.to) / 2;
					offscreenBlocks.sort((a, b) => {
						const distA = Math.min(Math.abs(a.from - viewportCenter), Math.abs(a.to - viewportCenter));
						const distB = Math.min(Math.abs(b.from - viewportCenter), Math.abs(b.to - viewportCenter));
						return distA - distB;
					});

					console.debug(`Shiki: Pre-rendering ${offscreenBlocks.length} off-screen code blocks`);

					// Process ONE block at a time, yielding to main thread after each.
					// This is critical because codeToTokens() is synchronous and CPU-intensive.
					// Without yielding, tokenizing multiple blocks back-to-back would freeze the UI.
					for (let i = 0; i < offscreenBlocks.length; i++) {
						if (abortController.signal.aborted) return;

						const block = offscreenBlocks[i];
						const contentHash = this.hashContent(block.lang, block.content);

						// Double-check cache hasn't been filled by another path
						if (blockCache.has(contentHash)) continue;

						try {
							const highlight = await plugin.highlighter.getHighlightTokens(block.content, block.lang.toLowerCase());
							if (!highlight || abortController.signal.aborted) continue;

							const tokens = highlight.tokens.flat(1);
							const decorations: Range<Decoration>[] = [];
							// Use 0-based positions for cache (will be rebased when applied)
							const offset = 0;
							for (let j = 0; j < tokens.length; j++) {
								const token = tokens[j];
								const nextToken: ThemedToken | undefined = tokens[j + 1];
								const tokenStyle = plugin.highlighter.getTokenStyle(token);
								decorations.push(
									Decoration.mark({
										attributes: {
											style: tokenStyle.style,
											class: tokenStyle.classes.join(' '),
										},
									}).range(offset + token.offset, nextToken ? offset + nextToken.offset : offset + token.offset + token.content.length),
								);
							}

							// Store in cache with position-independent keys
							if (blockCache.size >= CACHE_LIMIT) {
								const firstKey = blockCache.keys().next().value;
								if (firstKey) blockCache.delete(firstKey);
							}
							blockCache.set(contentHash, { contentHash, decorations: decorations.slice() });
						} catch {
							// Silently skip failed pre-renders
						}

						// **Key optimization**: Yield to main thread after EACH block.
						// codeToTokens() is sync CPU work; without yielding here, the browser
						// can't process user input or repaint between blocks.
						if (i + 1 < offscreenBlocks.length) {
							await this.yieldToMain();
						}
					}

					if (!abortController.signal.aborted) {
						console.debug('Shiki: Pre-rendering complete');
					}
				} catch {
					// Silently handle errors in pre-rendering
				}
			}

			/**
			 * Removes all decorations at a given node.
			 *
			 * @param from
			 * @param to
			 */
			removeDecoration(from: number, to: number): void {
				this.decorations = this.decorations.update({
					filterFrom: from,
					filterTo: to,
					filter: (_from3, _to3, _decoration) => {
						return false;
					},
				});
			}

			/**
			 * Adds a widget at a given node if it does not exist yet.
			 *
			 * @param from
			 * @param to
			 * @param newDecorations
			 */
			addDecoration(from: number, to: number, newDecorations: Range<Decoration>[]): void {
				// check if the decoration already exists and only add it if it does not exist
				if (Cm6_Util.existsDecorationBetween(this.decorations, from, to)) {
					return;
				}

				if (newDecorations.length === 0) {
					return;
				}

				this.decorations = this.decorations.update({
					add: newDecorations,
				});
			}

			/**
			 * Builds mark decorations for a given range, language and content.
			 * Uses cache to avoid re-tokenizing unchanged content.
			 *
			 * @param from
			 * @param to
			 * @param language
			 * @param content
			 */
			async buildDecorations(from: number, to: number, language: string, content: string): Promise<Range<Decoration>[] | null> {
				if (language === '') {
					return [];
				}

				const contentHash = this.hashContent(language, content);
				const posKey = `${from}-${to}`;
				
				// Check if this exact block (same position, same content) was already rendered
				if (this.renderedBlocks.get(posKey) === contentHash) {
					return null; // Signal to skip this block
				}

				// Check cache for this content
				const cached = blockCache.get(contentHash);
				if (cached) {
					// Rebuild decorations with correct positions from cached tokens
					this.renderedBlocks.set(posKey, contentHash);
					// Clone and adjust positions
					return cached.decorations.map(d => {
						const spec = (d as unknown as { value: { spec: { attributes: { style: string; class: string } } } }).value.spec;
						return Decoration.mark({
							attributes: spec.attributes,
						}).range(from + (d.from - cached.decorations[0].from), from + (d.to - cached.decorations[0].from));
					});
				}

				const highlight = await plugin.highlighter.getHighlightTokens(content, language.toLowerCase());

				if (!highlight) {
					return [];
				}

				const tokens = highlight.tokens.flat(1);

				const decorations: Range<Decoration>[] = [];

				for (let i = 0; i < tokens.length; i++) {
					const token = tokens[i];
					const nextToken: ThemedToken | undefined = tokens[i + 1];

					const tokenStyle = plugin.highlighter.getTokenStyle(token);

					decorations.push(
						Decoration.mark({
							attributes: {
								style: tokenStyle.style,
								class: tokenStyle.classes.join(' '),
							},
						}).range(from + token.offset, nextToken ? from + nextToken.offset : to),
					);
				}

				// Cache the result
				if (blockCache.size >= CACHE_LIMIT) {
					const firstKey = blockCache.keys().next().value;
					if (firstKey) blockCache.delete(firstKey);
				}
				blockCache.set(contentHash, { contentHash, decorations: decorations.slice() });
				this.renderedBlocks.set(posKey, contentHash);

				return decorations;
			}

			/**
			 * Triggered by codemirror when the view plugin is destroyed.
			 */
			destroy(): void {
				if (this.debounceTimer) {
					clearTimeout(this.debounceTimer);
				}
				if (this.preRenderTimer !== null) {
					if (typeof cancelIdleCallback === 'function') {
						cancelIdleCallback(this.preRenderTimer);
					} else {
						clearTimeout(this.preRenderTimer);
					}
				}
				if (this.preRenderAbortController) {
					this.preRenderAbortController.abort();
				}
				this.renderedBlocks.clear();
				this.decorations = Decoration.none;
			}
		},
		{
			decorations: v => v.decorations,
		},
	);
}
