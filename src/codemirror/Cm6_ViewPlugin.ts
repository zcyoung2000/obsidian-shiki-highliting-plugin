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

// Cache for processed code blocks: key = content hash, value = decorations
interface CachedBlock {
	contentHash: string;
	decorations: Range<Decoration>[];
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createCm6Plugin(plugin: ShikiPlugin) {
	// Shared cache across plugin instances (persists across view updates)
	const blockCache = new Map<string, CachedBlock>();
	const CACHE_LIMIT = 50;

	return ViewPlugin.fromClass(
		class Cm6ViewPlugin {
			decorations: DecorationSet;
			view: EditorView;
			private debounceTimer: ReturnType<typeof setTimeout> | null = null;
			private pendingChangedRange: { from: number; to: number } | null = null;
			// Track which blocks have been rendered (by content hash)
			private renderedBlocks: Map<string, string> = new Map(); // key: position key, value: content hash

			constructor(view: EditorView) {
				this.view = view;
				this.decorations = Decoration.none;
				void this.updateWidgets(view, { fullScan: true });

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
								
								// Skip blocks that don't overlap with the changed range (unless fullScan)
								if (!fullScan && changedRange && !this.blockOverlapsRange(start, end, changedRange.from, changedRange.to)) {
									lang = '';
									state = [];
									return;
								}
								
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
				this.renderedBlocks.clear();
				this.decorations = Decoration.none;
			}
		},
		{
			decorations: v => v.decorations,
		},
	);
}
