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

// 最大缓存块数
const CACHE_LIMIT = 200;

// 预渲染覆盖范围：视口前后各预渲染的字符数。
// 用户快速滚动 1~2 秒内能到达的区域都提前 tokenize 入缓存，
// 这样滑过去时 buildDecorations 命中缓存即时重建，不再“等一会”。
const PRE_RENDER_MARGIN = 8000;

// 缓存的 token 元信息（相对块起始的位置）。与文档位置无关，
// 应用时按块的 from 一次性重建带绝对位置的 decorations。
interface CachedToken {
	offset: number;
	length: number;
	style: string;
	classes: string;
}

interface CachedBlock {
	contentHash: string;
	tokens: CachedToken[];
}

// 视图实例的公共接口（用于多视图协调：分屏 / 多标签）
interface ViewPluginInstance {
	refresh(opts?: { forceFull?: boolean }): Promise<void>;
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createCm6Plugin(plugin: ShikiPlugin) {
	// 跨视图共享的缓存（相同内容只 tokenize 一次，所有视图复用）
	const blockCache = new Map<string, CachedBlock>();
	// 所有活跃视图实例（支持分屏 / 多标签，刷新时遍历全部）
	const activeViews = new Set<ViewPluginInstance>();

	// 暴露给 plugin 的刷新入口：刷新所有视图。
	// forceFull = true 时清空缓存全量重建（用于主题切换 / reload）。
	plugin.updateCm6Plugin = async (opts?: { forceFull?: boolean }): Promise<void> => {
		for (const instance of activeViews) {
			await instance.refresh(opts);
		}
	};

	return ViewPlugin.fromClass(
		class Cm6ViewPlugin {
			decorations: DecorationSet;
			view: EditorView;
			private debounceTimer: ReturnType<typeof setTimeout> | null = null;
			private pendingChangedRange: { from: number; to: number } | null = null;
			// 已渲染块追踪（位置 key → content hash），避免对同一位置重复 tokenize
			private renderedBlocks = new Map<string, string>();
			// 全文档代码块列表缓存（docChanged 时失效），预渲染复用避免重复正则扫描
			private allBlocksCache: InsertDecoration[] | null = null;
			// 预渲染状态
			private preRenderTimer: number | null = null;
			private preRenderAbortController: AbortController | null = null;

			constructor(view: EditorView) {
				this.view = view;
				this.decorations = Decoration.none;
				activeViews.add(this);
				// 延迟初始化，等待 Shiki 准备好
				void this.delayedInitialRender(view);
			}

			/**
			 * 刷新入口（由 plugin.updateCm6Plugin 调用，遍历所有视图）。
			 */
			async refresh(opts: { forceFull?: boolean } = {}): Promise<void> {
				if (opts.forceFull || this.decorations === Decoration.none) {
					// 全量重建：清空所有缓存，重新 tokenize。
					// 先渲染视口内（即时可见），视口外由预渲染在空闲时补齐，避免 reload 卡顿。
					this.decorations = Decoration.none;
					this.renderedBlocks.clear();
					blockCache.clear();
					this.allBlocksCache = null;
					await this.updateWidgets(this.view, {});
				} else {
					// 已有装饰：刷新视口内（主题色变化等需要重新应用装饰）
					await this.updateWidgets(this.view, {});
				}
			}

			/**
			 * Triggered by codemirror when the view updates.
			 */
			update(update: ViewUpdate): void {
				this.decorations = this.decorations.map(update.changes);

				if (update.docChanged) {
					// 文档变化导致位置全部偏移，位置相关缓存全部失效
					this.renderedBlocks.clear();
					this.allBlocksCache = null;

					let changedFrom = Infinity;
					let changedTo = -Infinity;

					update.changes.iterChanges((_fromA, _toA, fromB, toB) => {
						changedFrom = Math.min(changedFrom, fromB);
						changedTo = Math.max(changedTo, toB);
					});

					this.scheduleUpdate(update.view, changedFrom, changedTo);
				} else if (update.viewportChanged) {
					// 视口变化：渲染新进入视口的块（已渲染块命中 renderedBlocks 跳过，无 tokenize 成本）
					this.view = update.view;
					void this.updateWidgets(update.view, {});
				} else if (update.selectionSet) {
					// 光标变化：只处理 inline code 的可见性
					this.view = update.view;
					void this.updateWidgets(update.view, { selectionOnly: true });
				}
			}

			/**
			 * Schedule a debounced update for document changes, tracking the affected range
			 */
			private scheduleUpdate(view: EditorView, changedFrom: number, changedTo: number): void {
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
				await plugin.highlighter.waitUntilReady();

				if (!plugin.highlighter.shiki) {
					console.debug('Shiki: Initialization completed but shiki instance not available');
					return;
				}

				console.debug('Shiki: Initialized, starting document render');
				await this.updateWidgets(view, {});
			}

			/**
			 * Simple hash function for content
			 */
			private hashContent(lang: string, content: string): string {
				let hash = 0;
				const str = lang + ':' + content;
				for (let i = 0; i < str.length; i++) {
					const char = str.charCodeAt(i);
					hash = (hash << 5) - hash + char;
					hash = hash & hash;
				}
				return hash.toString(36);
			}

			/**
			 * Collect all code blocks from the full document text using regex.
			 * 结果按文档内容缓存，docChanged 时失效，避免预渲染时重复全文档正则扫描。
			 */
			private collectAllCodeBlocks(view: EditorView): InsertDecoration[] {
				if (this.allBlocksCache) return this.allBlocksCache;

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
						i++;
						continue;
					}

					let closeIdx = -1;
					for (let j = i + 1; j < fences.length; j++) {
						const candidate = fences[j];
						if (candidate.fence === open.fence && !candidate.lang) {
							closeIdx = j;
							break;
						}
						if (candidate.lang) {
							break;
						}
					}

					if (closeIdx >= 0) {
						const contentStart = open.lineEnd + 1;
						const closePos = fences[closeIdx].pos;
						const contentEnd = closePos > 0 && text[closePos - 1] === '\n' ? closePos - 1 : closePos;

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
						// Unclosed block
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

				this.allBlocksCache = blocks;
				return blocks;
			}

			/**
			 * 遍历语法树，构建/更新装饰。
			 *
			 * @param view
			 * @param options
			 */
			async updateWidgets(view: EditorView, options: { selectionOnly?: boolean; changedRange?: { from: number; to: number } } = {}): Promise<void> {
				const { selectionOnly = false, changedRange } = options;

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
								const match = SHIKI_INLINE_REGEX.exec(content); // format: `{lang} code`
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

				// Handle partial/incomplete code blocks: 语法树只解析到视口附近时，
				// 累积的 state 可能没有遇到 codeblock-end，用已有内容触发渲染。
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

				// 并发处理各块的装饰构建（命中缓存时 O(1) 重建）
				const operations = await Promise.all(
					decorationUpdates.map(async node => {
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
									hideTo: node.hideTo,
								} as const;
							}
							return null;
						} catch (e) {
							console.error(e);
							return null;
						}
					}),
				);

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

				// 编辑时（changedRange）不调度预渲染，避免抢占输入响应；
				// 其余情况（首次 / 视口变化）调度屏幕外块的预渲染。
				if (!selectionOnly && !changedRange) {
					this.schedulePreRender(view);
				}
			}

			/**
			 * Schedule idle-time pre-rendering of code blocks that are not yet in the viewport.
			 * Uses requestIdleCallback to only run when the browser is genuinely idle.
			 */
			private schedulePreRender(view: EditorView): void {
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

				if (typeof requestIdleCallback === 'function') {
					this.preRenderTimer = requestIdleCallback(
						() => {
							this.preRenderTimer = null;
							void this.preRenderOffscreenBlocks(view);
						},
						{ timeout: 2000 },
					);
				} else {
					this.preRenderTimer = window.setTimeout(() => {
						this.preRenderTimer = null;
						void this.preRenderOffscreenBlocks(view);
					}, 300);
				}
			}

			/**
			 * Wait for the next idle period or setTimeout fallback.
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
			 * 预渲染视口外的代码块，让用户滑过去时已经渲染好（实现“滑动即就绪”）。
			 *
			 * 策略：
			 * - 只预渲染视口前后 PRE_RENDER_MARGIN 范围内的块（快速滚动可达区域）
			 * - 按距视口中心由近到远排序，有限的空闲时间优先服务“下一步会看到的块”
			 * - 逐块 tokenize 入共享缓存，块间让出主线程避免掉帧
			 * - 已缓存 / 已渲染 / 视口内的块跳过
			 */
			private async preRenderOffscreenBlocks(view: EditorView): Promise<void> {
				const abortController = new AbortController();
				this.preRenderAbortController = abortController;

				try {
					const viewport = view.viewport;
					const allBlocks = this.collectAllCodeBlocks(view);

					// 计算每个块的 hash（每块只算一次），过滤出需要预渲染的候选块
					const candidates = allBlocks
						.map(block => ({ block, hash: this.hashContent(block.lang, block.content) }))
						.filter(({ block, hash }) => {
							const posKey = `${block.from}-${block.to}`;
							// 已渲染 / 已缓存 → 跳过
							if (this.renderedBlocks.get(posKey) === hash) return false;
							if (blockCache.has(hash)) return false;
							// 视口内 → 已由 updateWidgets 处理，跳过
							if (block.from <= viewport.to && block.to >= viewport.from) return false;
							// 超出预渲染覆盖范围 → 跳过，等用户滚近了再渲染
							if (block.to < viewport.from - PRE_RENDER_MARGIN) return false;
							if (block.from > viewport.to + PRE_RENDER_MARGIN) return false;
							return true;
						});

					if (candidates.length === 0) return;

					// 按距视口中心由近到远排序
					const viewportCenter = (viewport.from + viewport.to) / 2;
					candidates.sort((a, b) => {
						const distA = Math.min(Math.abs(a.block.from - viewportCenter), Math.abs(a.block.to - viewportCenter));
						const distB = Math.min(Math.abs(b.block.from - viewportCenter), Math.abs(b.block.to - viewportCenter));
						return distA - distB;
					});

					console.debug(`Shiki: Pre-rendering ${candidates.length} off-screen code blocks`);

					for (let i = 0; i < candidates.length; i++) {
						if (abortController.signal.aborted) return;

						const { block, hash: contentHash } = candidates[i];

						// Double-check cache hasn't been filled by another path
						if (blockCache.has(contentHash)) continue;

						try {
							const highlight = await plugin.highlighter.getHighlightTokens(block.content, block.lang.toLowerCase());
							if (!highlight || abortController.signal.aborted) continue;

							const tokens = highlight.tokens.flat(1);
							const cachedTokens: CachedToken[] = [];
							for (let j = 0; j < tokens.length; j++) {
								const token = tokens[j];
								const nextToken: ThemedToken | undefined = tokens[j + 1];
								const tokenStyle = plugin.highlighter.getTokenStyle(token);
								// 相对块起始的位置，应用时按 from 重建
								const offset = token.offset;
								const length = nextToken ? nextToken.offset - token.offset : token.content.length;
								cachedTokens.push({
									offset,
									length,
									style: tokenStyle.style,
									classes: tokenStyle.classes.join(' '),
								});
							}

							if (blockCache.size >= CACHE_LIMIT) {
								const firstKey = blockCache.keys().next().value;
								if (firstKey) blockCache.delete(firstKey);
							}
							blockCache.set(contentHash, { contentHash, tokens: cachedTokens });
						} catch {
							// Silently skip failed pre-renders
						}

						// 每块后让出主线程：codeToTokens 是同步 CPU 密集，不让出会掉帧
						if (i + 1 < candidates.length) {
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
			 */
			removeDecoration(from: number, to: number): void {
				this.decorations = this.decorations.update({
					filterFrom: from,
					filterTo: to,
					filter: () => false,
				});
			}

			/**
			 * Adds decorations at a given node. 调用方已先 removeDecoration，故无需重复存在性检查。
			 */
			addDecoration(_from: number, _to: number, newDecorations: Range<Decoration>[]): void {
				if (newDecorations.length === 0) {
					return;
				}

				this.decorations = this.decorations.update({
					add: newDecorations,
				});
			}

			/**
			 * 构建块的装饰。命中缓存时用相对 token 信息 O(n) 重建带绝对位置的 decorations，
			 * 避免重复 tokenize（tokenize 是性能瓶颈，重建 Range 是轻量操作）。
			 */
			async buildDecorations(from: number, to: number, language: string, content: string): Promise<Range<Decoration>[] | null> {
				if (language === '') {
					return [];
				}

				const contentHash = this.hashContent(language, content);
				const posKey = `${from}-${to}`;

				// 同位置同内容已渲染 → 跳过
				if (this.renderedBlocks.get(posKey) === contentHash) {
					return null;
				}

				// 命中共享缓存：用相对 token 信息快速重建（无 tokenize）
				const cached = blockCache.get(contentHash);
				if (cached) {
					this.renderedBlocks.set(posKey, contentHash);
					return cached.tokens.map(t =>
						Decoration.mark({
							attributes: { style: t.style, class: t.classes },
						}).range(from + t.offset, from + t.offset + t.length),
					);
				}

				const highlight = await plugin.highlighter.getHighlightTokens(content, language.toLowerCase());

				if (!highlight) {
					return [];
				}

				const tokens = highlight.tokens.flat(1);
				const cachedTokens: CachedToken[] = [];
				const decorations: Range<Decoration>[] = [];

				for (let i = 0; i < tokens.length; i++) {
					const token = tokens[i];
					const nextToken: ThemedToken | undefined = tokens[i + 1];
					const tokenStyle = plugin.highlighter.getTokenStyle(token);

					const offset = token.offset;
					const length = nextToken ? nextToken.offset - token.offset : token.content.length;

					cachedTokens.push({
						offset,
						length,
						style: tokenStyle.style,
						classes: tokenStyle.classes.join(' '),
					});
					decorations.push(
						Decoration.mark({
							attributes: { style: tokenStyle.style, class: tokenStyle.classes.join(' ') },
						}).range(from + offset, from + offset + length),
					);
				}

				// 缓存相对 token 信息（与位置无关，可跨视图 / 跨位置复用）
				if (blockCache.size >= CACHE_LIMIT) {
					const firstKey = blockCache.keys().next().value;
					if (firstKey) blockCache.delete(firstKey);
				}
				blockCache.set(contentHash, { contentHash, tokens: cachedTokens });
				this.renderedBlocks.set(posKey, contentHash);

				return decorations;
			}

			/**
			 * Triggered by codemirror when the view plugin is destroyed.
			 */
			destroy(): void {
				activeViews.delete(this);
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
				this.allBlocksCache = null;
				this.decorations = Decoration.none;
			}
		},
		{
			decorations: v => v.decorations,
		},
	);
}
