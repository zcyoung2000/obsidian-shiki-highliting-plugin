import type ShikiPlugin from 'src/main';
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { type EditorState, type Range } from '@codemirror/state';
import { type SyntaxNode, type Tree } from '@lezer/common';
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
const CACHE_TOKEN_LIMIT = 120_000;
const CACHE_CHARACTER_LIMIT = 2_000_000;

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
	content: string;
	language: string;
	tokens: CachedToken[];
}

interface BuiltDecorations {
	decorations: Range<Decoration>[];
	renderKey: string;
}

// 视图实例的公共接口（用于多视图协调：分屏 / 多标签）
interface ViewPluginInstance {
	refresh(opts?: { forceFull?: boolean }): Promise<void>;
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createCm6Plugin(plugin: ShikiPlugin) {
	// 跨视图共享的缓存（相同内容只 tokenize 一次，所有视图复用）
	const blockCache = new Map<string, CachedBlock>();
	let cachedTokenCount = 0;
	let cachedCharacterCount = 0;
	let cacheGeneration = 0;
	// 所有活跃视图实例（支持分屏 / 多标签，刷新时遍历全部）
	const activeViews = new Set<ViewPluginInstance>();

	// 暴露给 plugin 的刷新入口：刷新所有视图。
	// forceFull = true 时清空缓存全量重建（用于主题切换 / reload）。
	plugin.updateCm6Plugin = async (opts?: { forceFull?: boolean }): Promise<void> => {
		if (opts?.forceFull) {
			cacheGeneration++;
			blockCache.clear();
			cachedTokenCount = 0;
			cachedCharacterCount = 0;
		}
		await Promise.all([...activeViews].map(instance => instance.refresh(opts)));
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
			private renderGeneration = 0;
			private destroyed = false;
			private indexedTree: Tree | null = null;
			private indexedUpdates: DecorationUpdate[] = [];
			private visibleAbortController = new AbortController();
			private notificationPending = false;
			private pendingBlocks = new Map<string, Promise<CachedBlock | null>>();

			constructor(view: EditorView) {
				this.view = view;
				this.decorations = Decoration.none;
				activeViews.add(this);
				// 延迟初始化，等待 Shiki 准备好
				void this.delayedInitialRender();
			}

			/**
			 * 刷新入口（由 plugin.updateCm6Plugin 调用，遍历所有视图）。
			 */
			async refresh(opts: { forceFull?: boolean } = {}): Promise<void> {
				this.cancelPreRender();
				if (opts.forceFull) {
					this.indexedTree = null;
					this.renderGeneration++;
					this.visibleAbortController.abort();
					this.pendingBlocks.clear();
					this.visibleAbortController = new AbortController();
				}
				if (opts.forceFull || this.decorations === Decoration.none) {
					// 全量重建：清空所有缓存，重新 tokenize。
					// 先渲染视口内（即时可见），视口外由预渲染在空闲时补齐，避免 reload 卡顿。
					this.renderedBlocks.clear();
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
				this.view = update.view;
				this.decorations = this.decorations.map(update.changes);

				if (update.docChanged) {
					this.renderGeneration++;
					this.visibleAbortController.abort();
					this.pendingBlocks.clear();
					this.visibleAbortController = new AbortController();
					this.cancelPreRender();
					this.indexedTree = null;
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
					void this.updateWidgets(update.view, { inViewUpdate: true });
				} else if (this.indexedTree?.length !== syntaxTree(update.state).length) {
					void this.updateWidgets(update.view, { inViewUpdate: true });
				} else if (update.selectionSet) {
					// 光标变化：只处理 inline code 的可见性
					void this.updateWidgets(update.view, {
						selectionOnly: true,
						inViewUpdate: true,
						selectionRanges: [...update.startState.selection.ranges, ...update.state.selection.ranges],
					});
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
					if (range) {
						void this.updateWidgets(this.view, { changedRange: range });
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
			private async delayedInitialRender(): Promise<void> {
				await plugin.highlighter.waitUntilReady();

				if (this.destroyed || !plugin.highlighter.shiki) {
					console.debug('Shiki: Initialization completed but shiki instance not available');
					return;
				}

				console.debug('Shiki: Initialized, starting document render');
				await this.updateWidgets(this.view, {});
			}

			/**
			 * Simple hash function for content
			 */
			private hashContent(lang: string, content: string): string {
				let hash = 2166136261;
				const str = lang.toLowerCase() + ':' + content;
				for (let i = 0; i < str.length; i++) {
					hash ^= str.charCodeAt(i);
					hash = Math.imul(hash, 16777619);
				}
				return `${str.length.toString(36)}-${(hash >>> 0).toString(36)}`;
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

				const fenceRegex = /^ {0,3}(`{3,}|~{3,})(.*)$/gm;
				let match: RegExpExecArray | null;
				let openFence: { marker: string; lang: string; contentStart: number } | null = null;
				while ((match = fenceRegex.exec(text)) !== null) {
					const marker = match[1];
					const rest = match[2].trim();
					const lineEnd = match.index + match[0].length;
					if (openFence) {
						if (!marker.startsWith(openFence.marker[0]) || marker.length < openFence.marker.length || rest !== '') continue;
						let contentEnd = match.index;
						if (contentEnd > 0 && text[contentEnd - 1] === '\n') contentEnd--;
						if (contentEnd > 0 && text[contentEnd - 1] === '\r') contentEnd--;
						if (openFence.lang && contentEnd > openFence.contentStart) {
							blocks.push({
								type: DecorationUpdateType.Insert,
								from: openFence.contentStart,
								to: contentEnd,
								lang: openFence.lang,
								content: text.slice(openFence.contentStart, contentEnd),
							});
						}
						openFence = null;
						continue;
					}
					if (marker.startsWith('`') && rest.includes('`')) continue;
					const lang = rest.split(/\s+/, 1)[0] ?? '';
					openFence = { marker, lang, contentStart: lineEnd + 1 };
				}
				if (openFence?.lang && text.length > openFence.contentStart) {
					blocks.push({
						type: DecorationUpdateType.Insert,
						from: openFence.contentStart,
						to: text.length,
						lang: openFence.lang,
						content: text.slice(openFence.contentStart),
					});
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
			async updateWidgets(
				view: EditorView,
				options: {
					selectionOnly?: boolean;
					selectionRanges?: { from: number; to: number }[];
					changedRange?: { from: number; to: number };
					inViewUpdate?: boolean;
				} = {},
			): Promise<void> {
				const { selectionOnly = false, changedRange } = options;
				if (this.destroyed) return;
				if (!selectionOnly) this.cancelPreRender();
				const renderGeneration = this.renderGeneration;
				const generation = cacheGeneration;
				const doc = view.state.doc;

				let lang = '';
				let state: SyntaxNode[] = [];
				const decorationUpdates: DecorationUpdate[] = [];
				const visitedInlineNodes = new Set<string>();

				const visitNode = (nodeRef: { node: SyntaxNode }): void => {
					const node = nodeRef.node;

					const props: Set<string> = new Set<string>(node.type.name?.split('_'));

					if (props.has('formatting')) {
						return;
					}

					if (props.has('inline-code')) {
						const nodeKey = `${node.from}-${node.to}`;
						if (selectionOnly && visitedInlineNodes.has(nodeKey)) return;
						visitedInlineNodes.add(nodeKey);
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
									hideTo: node.from + match[0].length - match[2].length,
								});
							} else {
								decorationUpdates.push({ type: DecorationUpdateType.Remove, from: node.from, to: node.to });
							}
						} else {
							// we don't want to highlight normal inline code blocks, thus we remove any of our decorations
							decorationUpdates.push({ type: DecorationUpdateType.Remove, from: node.from, to: node.to });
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

						lang = /^\s*(?:`{3,}|~{3,})[^\S\r\n]*(\S+)/.exec(content)?.[1] ?? '';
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
				};

				let reconciledChanges = false;
				const tree = syntaxTree(view.state);
				if (selectionOnly) {
					const ranges = options.selectionRanges ?? view.state.selection.ranges;
					for (const range of ranges) {
						tree.iterate({
							from: Math.max(0, range.from - 1),
							to: Math.min(view.state.doc.length, range.to + 1),
							enter: visitNode,
						});
					}
				} else if (this.indexedTree === tree) {
					decorationUpdates.push(...this.indexedUpdates);
				} else {
					tree.iterate({ enter: visitNode });
				}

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

				if (!selectionOnly && this.indexedTree !== tree) {
					// The native parser may stop in the middle of a long fence. Use the
					// complete block for grammar context, never tokenize a partial prefix.
					const fullBlocks = this.collectAllCodeBlocks(view);
					const byStart = new Map(fullBlocks.map(block => [block.from, block]));
					for (let i = 0; i < decorationUpdates.length; i++) {
						const update = decorationUpdates[i];
						const full = byStart.get(update.from);
						if (update.type === DecorationUpdateType.Insert && !update.hideTo && full?.lang === update.lang) {
							decorationUpdates[i] = full;
						}
					}
					this.indexedTree = tree;
					this.indexedUpdates = decorationUpdates.slice();
					// Remove marks whose fences/inline syntax were deleted, preserving
					// still-valid code colors while their replacements are being computed.
					const validRanges = decorationUpdates.filter(node => node.type === DecorationUpdateType.Insert).sort((a, b) => a.from - b.from);
					const previousSize = this.decorations.size;
					this.decorations = this.decorations.update({
						filter: (from, to) => {
							if (from >= tree.length) return true;
							let lo = 0,
								hi = validRanges.length;
							while (lo < hi) {
								const mid = (lo + hi) >>> 1;
								if (validRanges[mid].from <= from) lo = mid + 1;
								else hi = mid;
							}
							return lo > 0 && validRanges[lo - 1].to >= to;
						},
					});
					reconciledChanges = previousSize !== this.decorations.size;
				}

				const isCurrent = (): boolean =>
					!this.destroyed && renderGeneration === this.renderGeneration && generation === cacheGeneration && view.state.doc === doc;
				const apply = (node: DecorationUpdate, built?: BuiltDecorations | null): boolean => {
					if (!isCurrent() || (node.type === DecorationUpdateType.Insert && !built)) return false;
					this.removeDecoration(node.from, node.to);
					if (node.type === DecorationUpdateType.Insert && built) {
						// Selection can change while tokenization yields. Read it at commit time.
						const hidden =
							node.hideTo !== undefined &&
							plugin.settings.inlineHighlighting &&
							this.isLivePreview(view.state) &&
							!Cm6_Util.checkSelectionAndRangeOverlap(view.state.selection, node.from - 1, node.to + 1);
						if (hidden) built.decorations.unshift(Decoration.replace({}).range(node.from, node.hideTo));
						this.addDecoration(node.from, node.to, built.decorations);
						this.renderedBlocks.set(
							`${node.hideTo ?? node.from}-${node.to}`,
							built.renderKey.replace(/:(hidden|shown)$/, hidden ? ':hidden' : ':shown'),
						);
					}
					return true;
				};
				let synchronousChanges = reconciledChanges;
				const pending: Promise<void>[] = [];
				for (const node of decorationUpdates) {
					if (!selectionOnly && (node.from > view.viewport.to || node.to < view.viewport.from)) continue;
					if (node.type === DecorationUpdateType.Remove) {
						synchronousChanges = apply(node) || synchronousChanges;
						continue;
					}
					const hidden =
						node.hideTo !== undefined &&
						this.isLivePreview(view.state) &&
						!Cm6_Util.checkSelectionAndRangeOverlap(view.state.selection, node.from - 1, node.to + 1);
					const result = this.buildDecorations(node.hideTo ?? node.from, node.to, node.lang, node.content, hidden, (tokens, start, end) => {
						const base = node.hideTo ?? node.from;
						const from = base + start,
							to = Math.min(node.to, base + end);
						if (!isCurrent() || from >= to || from > view.viewport.to || to < view.viewport.from) return;
						const decorations: Range<Decoration>[] = [];
						for (const row of tokens)
							for (const token of row) {
								if (!token.content.length) continue;
								const style = plugin.highlighter.getTokenStyle(token);
								decorations.push(
									Decoration.mark({ attributes: { style: style.style, class: style.classes.join(' ') } }).range(
										base + token.offset,
										Math.min(to, base + token.offset + token.content.length),
									),
								);
							}
						this.removeDecoration(from, to);
						this.addDecoration(from, to, decorations);
						this.notifyView();
					});
					if (result instanceof Promise) {
						pending.push(
							result
								.then(built => {
									if (apply(node, built)) this.notifyView();
								})
								.catch(error => console.error('Shiki: Highlight failed', error)),
						);
					} else {
						synchronousChanges = apply(node, result) || synchronousChanges;
					}
				}
				// Cached colors are installed before CodeMirror paints the new viewport.
				// A dispatch is only needed when called outside its update lifecycle.
				if (synchronousChanges && !options.inViewUpdate) this.notifyView();
				await Promise.all(pending);
				if (!isCurrent()) return;

				// 编辑时（changedRange）不调度预渲染，避免抢占输入响应；
				// 其余情况（首次 / 视口变化）调度屏幕外块的预渲染。
				if (!selectionOnly && !changedRange) {
					this.schedulePreRender(view);
				}
			}

			private notifyView(): void {
				if (this.notificationPending || this.destroyed) return;
				this.notificationPending = true;
				queueMicrotask(() => {
					this.notificationPending = false;
					if (!this.destroyed) this.view.dispatch({});
				});
			}

			/**
			 * Schedule idle-time pre-rendering of code blocks that are not yet in the viewport.
			 * Uses requestIdleCallback to only run when the browser is genuinely idle.
			 */
			private schedulePreRender(view: EditorView): void {
				this.cancelPreRender();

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

			private cancelPreRender(): void {
				if (this.preRenderTimer !== null) {
					if (typeof cancelIdleCallback === 'function') cancelIdleCallback(this.preRenderTimer);
					else clearTimeout(this.preRenderTimer);
					this.preRenderTimer = null;
				}
				this.preRenderAbortController?.abort();
				this.preRenderAbortController = null;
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
					const generation = cacheGeneration;
					const allBlocks = this.collectAllCodeBlocks(view);

					// 计算每个块的 hash（每块只算一次），过滤出需要预渲染的候选块
					const candidates = allBlocks
						.filter(block => {
							if (block.from > viewport.to + PRE_RENDER_MARGIN || block.to < viewport.from - PRE_RENDER_MARGIN) return false;
							if (block.from <= viewport.to && block.to >= viewport.from) return false;
							return true;
						})
						.map(block => ({ block, hash: this.hashContent(block.lang, block.content) }))
						.filter(({ block, hash }) => {
							const posKey = `${block.from}-${block.to}`;
							// 已渲染 / 已缓存 → 跳过
							if (this.renderedBlocks.get(posKey)?.startsWith(`${hash}:`)) return false;
							if (blockCache.has(hash)) return false;
							// 视口内 → 已由 updateWidgets 处理，跳过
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
							const highlight = await plugin.highlighter.getHighlightTokens(block.content, block.lang.toLowerCase(), abortController.signal);
							if (!highlight || abortController.signal.aborted || generation !== cacheGeneration) continue;

							const tokens = highlight.tokens.flat(1);
							const cachedTokens: CachedToken[] = [];
							for (const token of tokens) {
								const tokenStyle = plugin.highlighter.getTokenStyle(token);
								// 相对块起始的位置，应用时按 from 重建
								const offset = token.offset;
								const length = token.content.length;
								if (length <= 0) continue;
								cachedTokens.push({
									offset,
									length,
									style: tokenStyle.style,
									classes: tokenStyle.classes.join(' '),
								});
							}

							touchCache(contentHash, { contentHash, content: block.content, language: block.lang.toLowerCase(), tokens: cachedTokens });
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
			buildDecorations(
				from: number,
				to: number,
				language: string,
				content: string,
				hideLang = false,
				onProgress?: (tokens: ThemedToken[][], from: number, to: number) => void,
			): BuiltDecorations | null | Promise<BuiltDecorations | null> {
				if (language === '' || !plugin.highlighter.canHighlight(language)) {
					return { decorations: [], renderKey: '' };
				}

				const contentHash = this.hashContent(language, content);
				const posKey = `${from}-${to}`;
				const renderKey = `${contentHash}:${hideLang ? 'hidden' : 'shown'}`;

				// 同位置同内容已渲染 → 跳过
				if (this.renderedBlocks.get(posKey) === renderKey) {
					return null;
				}

				// 命中共享缓存：用相对 token 信息快速重建（无 tokenize）
				const cached = blockCache.get(contentHash);
				if (cached?.content === content && cached.language === language.toLowerCase()) {
					touchCache(contentHash, cached);
					return {
						renderKey,
						decorations: cached.tokens.map(t =>
							Decoration.mark({
								attributes: { style: t.style, class: t.classes },
							}).range(from + t.offset, from + t.offset + t.length),
						),
					};
				}

				const pendingKey = `${posKey}:${contentHash}`;
				let pending = this.pendingBlocks.get(pendingKey);
				if (!pending) {
					const generation = cacheGeneration;
					const signal = this.visibleAbortController.signal;
					pending = plugin.highlighter.getHighlightTokens(content, language.toLowerCase(), signal, onProgress).then(highlight => {
						if (!highlight || signal.aborted || generation !== cacheGeneration || this.destroyed) return null;
						const cachedTokens: CachedToken[] = [];
						for (const row of highlight.tokens) {
							for (const token of row) {
								if (!token.content.length) continue;
								const tokenStyle = plugin.highlighter.getTokenStyle(token);
								cachedTokens.push({
									offset: token.offset,
									length: token.content.length,
									style: tokenStyle.style,
									classes: tokenStyle.classes.join(' '),
								});
							}
						}
						const cachedBlock = { contentHash, content, language: language.toLowerCase(), tokens: cachedTokens };
						touchCache(contentHash, cachedBlock);
						return cachedBlock;
					});
					this.pendingBlocks.set(pendingKey, pending);
					const task = pending;
					void task
						.finally(() => {
							if (this.pendingBlocks.get(pendingKey) === task) this.pendingBlocks.delete(pendingKey);
						})
						.catch(() => {});
				}
				return pending.then(
					block =>
						block && {
							renderKey,
							decorations: block.tokens.map(token =>
								Decoration.mark({ attributes: { style: token.style, class: token.classes } }).range(
									from + token.offset,
									Math.min(to, from + token.offset + token.length),
								),
							),
						},
				);
			}

			/**
			 * Triggered by codemirror when the view plugin is destroyed.
			 */
			destroy(): void {
				this.destroyed = true;
				this.visibleAbortController.abort();
				this.pendingBlocks.clear();
				this.indexedTree = null;
				this.indexedUpdates = [];
				this.renderGeneration++;
				activeViews.delete(this);
				if (this.debounceTimer) {
					clearTimeout(this.debounceTimer);
				}
				this.cancelPreRender();
				this.renderedBlocks.clear();
				this.allBlocksCache = null;
				this.decorations = Decoration.none;
			}
		},
		{
			decorations: v => v.decorations,
		},
	);

	function touchCache(key: string, value: CachedBlock): void {
		const existing = blockCache.get(key);
		if (existing) {
			cachedTokenCount -= existing.tokens.length;
			cachedCharacterCount -= existing.content.length;
		}
		blockCache.delete(key);
		if (value.tokens.length > CACHE_TOKEN_LIMIT || value.content.length > CACHE_CHARACTER_LIMIT) return;
		blockCache.set(key, value);
		cachedTokenCount += value.tokens.length;
		cachedCharacterCount += value.content.length;
		while (blockCache.size > CACHE_LIMIT || cachedTokenCount > CACHE_TOKEN_LIMIT || cachedCharacterCount > CACHE_CHARACTER_LIMIT) {
			const leastRecentlyUsed = blockCache.keys().next().value;
			if (leastRecentlyUsed === undefined) break;
			cachedTokenCount -= blockCache.get(leastRecentlyUsed)?.tokens.length ?? 0;
			cachedCharacterCount -= blockCache.get(leastRecentlyUsed)?.content.length ?? 0;
			blockCache.delete(leastRecentlyUsed);
		}
	}
}
