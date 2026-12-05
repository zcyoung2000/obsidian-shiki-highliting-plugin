import { afterEach, describe, expect, test } from 'bun:test';
import { createCm6Plugin } from '../src/codemirror/Cm6_ViewPlugin';

const instances: Array<{ destroy: () => void }> = [];

function editorFixture(markdown: string, syntaxNodes: Array<{ from: number; to: number; type: { name: string } }>, tokenGate?: Promise<unknown>) {
	const state: any = {
		doc: { length: markdown.length, toString: () => markdown },
		syntaxNodes,
		selection: { ranges: [{ from: 0, to: 0 }] },
		sliceDoc: (from: number, to: number) => markdown.slice(from, to),
		field: () => true,
		update: () => ({}),
	};
	let dispatchCount = 0;
	const view: any = {
		state,
		viewport: { from: 0, to: markdown.length },
		dispatch: () => dispatchCount++,
	};
	const plugin: any = {
		settings: { inlineHighlighting: true },
		highlighter: {
			tokenizationCount: 0,
			canHighlight: () => true,
			waitUntilReady: () => new Promise<void>(() => {}),
			getHighlightTokens: async (content: string) => {
				plugin.highlighter.tokenizationCount++;
				if (tokenGate) await tokenGate;
				return { tokens: [[{ offset: 0, content, color: '#ff0000', fontStyle: 0 }]] };
			},
			getTokenStyle: (token: { color: string }) => ({ style: `color: ${token.color}`, classes: [] }),
		},
	};
	const extension: any = createCm6Plugin(plugin);
	const instance: any = extension.create(view);
	instances.push(instance);
	return {
		instance,
		plugin,
		state,
		view,
		get dispatchCount() {
			return dispatchCount;
		},
	};
}

function readDecorations(instance: any, length: number): Array<{ from: number; to: number; type: string }> {
	const result: Array<{ from: number; to: number; type: string }> = [];
	instance.decorations.between(0, length, (from: number, to: number, decoration: object) => {
		result.push({ from, to, type: decoration.constructor.name });
	});
	return result;
}

afterEach(() => {
	for (const instance of instances.splice(0)) instance.destroy();
});

describe('CodeMirror highlighting updates', () => {
	test('reveals the inline language marker when the cursor enters and hides it again on exit', async () => {
		const markdown = 'before `{js} const answer = 42` after';
		const inlineStart = markdown.indexOf('{');
		const inlineEnd = markdown.indexOf('`', inlineStart);
		const codeStart = inlineStart + '{js} '.length;
		const editor = editorFixture(markdown, [{ from: inlineStart, to: inlineEnd, type: { name: 'inline-code' } }]);

		await editor.instance.updateWidgets(editor.view);
		expect(readDecorations(editor.instance, markdown.length).some(decoration => decoration.type === 'PointDecoration')).toBe(true);

		editor.state.selection = { ranges: [{ from: codeStart + 2, to: codeStart + 2 }] };
		await editor.instance.updateWidgets(editor.view, {
			selectionOnly: true,
			selectionRanges: [
				{ from: 0, to: 0 },
				{ from: codeStart + 2, to: codeStart + 2 },
			],
		});
		const visible = readDecorations(editor.instance, markdown.length);
		expect(visible.some(decoration => decoration.type === 'PointDecoration')).toBe(false);
		expect(visible.some(decoration => decoration.type === 'MarkDecoration' && decoration.from === codeStart)).toBe(true);

		editor.state.selection = { ranges: [{ from: 0, to: 0 }] };
		await editor.instance.updateWidgets(editor.view, {
			selectionOnly: true,
			selectionRanges: [
				{ from: codeStart + 2, to: codeStart + 2 },
				{ from: 0, to: 0 },
			],
		});
		expect(readDecorations(editor.instance, markdown.length).some(decoration => decoration.type === 'PointDecoration')).toBe(true);
	});

	test('does not apply a completed highlight after its editor document changes', async () => {
		let resolveTokens!: () => void;
		const tokenGate = new Promise<void>(resolve => {
			resolveTokens = resolve;
		});
		const markdown = '```js\nconst answer = 42\n```';
		const codeFrom = markdown.indexOf('\n') + 1;
		const codeTo = markdown.lastIndexOf('\n');
		const editor = editorFixture(
			markdown,
			[
				{ from: 0, to: 5, type: { name: 'HyperMD-codeblock-begin' } },
				{ from: codeFrom, to: codeTo, type: { name: 'HyperMD-codeblock' } },
				{ from: codeTo, to: markdown.length, type: { name: 'HyperMD-codeblock-end' } },
			],
			tokenGate,
		);

		const pendingRender = editor.instance.updateWidgets(editor.view, {});
		editor.state.doc = { length: markdown.length + 8, toString: () => `${markdown}\nchanged` };
		resolveTokens();
		await pendingRender;
		expect(editor.instance.decorations.size).toBe(0);
		expect(editor.dispatchCount).toBe(0);
	});

	test('a selection at either inline boundary reveals the language marker even with multiple cursors', async () => {
		const markdown = 'before `{js} answer` after';
		const from = markdown.indexOf('{');
		const to = markdown.indexOf('`', from);
		for (const position of [from - 1, to + 1]) {
			const editor = editorFixture(markdown, [{ from, to, type: { name: 'inline-code' } }]);
			editor.state.selection.ranges.push({ from: position, to: position });
			await editor.instance.updateWidgets(editor.view);
			const decorations = readDecorations(editor.instance, markdown.length);
			expect(decorations.some(decoration => decoration.type === 'PointDecoration')).toBe(false);
			expect(decorations.some(decoration => decoration.type === 'MarkDecoration')).toBe(true);
		}
	});

	test('source mode keeps the inline language marker visible without a selection', async () => {
		const markdown = 'before `{js} answer` after';
		const from = markdown.indexOf('{');
		const to = markdown.indexOf('`', from);
		const editor = editorFixture(markdown, [{ from, to, type: { name: 'inline-code' } }]);
		editor.state.field = () => false;
		await editor.instance.updateWidgets(editor.view);
		const decorations = readDecorations(editor.instance, markdown.length);
		expect(decorations.some(decoration => decoration.type === 'PointDecoration')).toBe(false);
		expect(decorations.some(decoration => decoration.type === 'MarkDecoration')).toBe(true);
	});

	test('inline visibility uses the latest selection when highlighting finishes', async () => {
		let finish!: () => void;
		const gate = new Promise<void>(resolve => {
			finish = resolve;
		});
		const markdown = 'before `{js} answer` after';
		const from = markdown.indexOf('{');
		const to = markdown.indexOf('`', from);
		const editor = editorFixture(markdown, [{ from, to, type: { name: 'inline-code' } }], gate);
		const rendering = editor.instance.updateWidgets(editor.view);
		editor.state.selection = { ranges: [{ from: from + 5, to: from + 5 }] };
		finish();
		await rendering;
		const decorations = readDecorations(editor.instance, markdown.length);
		expect(decorations.some(decoration => decoration.type === 'PointDecoration')).toBe(false);
		expect(decorations.some(decoration => decoration.type === 'MarkDecoration')).toBe(true);
	});

	test('pairs only valid closing fences and excludes following prose from warmed blocks', () => {
		const markdown = '````js\nconst a = 1;\n```\nconst b = 2;\n````\nfollowing prose\n~~~ts\nconst c = 3;\n~~~\nmore prose';
		const editor = editorFixture(markdown, []);
		const blocks = editor.instance.collectAllCodeBlocks(editor.view) as Array<{ lang: string; content: string }>;
		expect(blocks.map(block => block.lang)).toEqual(['js', 'ts']);
		expect(blocks[0].content).toBe('const a = 1;\n```\nconst b = 2;');
		expect(blocks[1].content).toBe('const c = 3;');
	});

	test('an idle pre-render makes a nearby code block immediately available on scroll', async () => {
		const markdown = 'before\n```js\nconst answer = 42;\n```\nafter';
		const editor = editorFixture(markdown, []);
		const blockFrom = markdown.indexOf('const answer');
		const blockTo = markdown.indexOf('\n```', blockFrom);
		editor.view.viewport = { from: 0, to: 1 };
		await editor.instance.preRenderOffscreenBlocks(editor.view);
		expect(editor.plugin.highlighter.tokenizationCount).toBe(1);

		editor.view.viewport = { from: blockFrom, to: blockTo };
		editor.state.syntaxNodes = [
			{ from: 7, to: 12, type: { name: 'HyperMD-codeblock-begin' } },
			{ from: blockFrom, to: blockTo, type: { name: 'HyperMD-codeblock' } },
			{ from: blockTo, to: blockTo + 3, type: { name: 'HyperMD-codeblock-end' } },
		];
		const render = editor.instance.updateWidgets(editor.view);
		// Assert before the first microtask: cached styles must exist in this frame.
		expect(editor.instance.decorations.size).toBeGreaterThan(0);
		await render;
		expect(editor.plugin.highlighter.tokenizationCount).toBe(1);
		expect(editor.instance.decorations.size).toBeGreaterThan(0);
		const tokenClasses: string[] = [];
		editor.instance.decorations.between(0, markdown.length, (_from: number, _to: number, decoration: any) => {
			tokenClasses.push(decoration.spec.attributes.class);
		});
		expect(tokenClasses.every(classes => classes.includes('shiki-token'))).toBe(true);
	});

	test('retains visible colors if a replacement highlight is temporarily unavailable', async () => {
		const markdown = '```js\nconst answer = 42;\n```';
		const blockFrom = markdown.indexOf('\n') + 1;
		const blockTo = markdown.indexOf('\n```', blockFrom);
		const editor = editorFixture(markdown, [
			{ from: 0, to: blockFrom, type: { name: 'HyperMD-codeblock-begin' } },
			{ from: blockFrom, to: blockTo, type: { name: 'HyperMD-codeblock' } },
			{ from: blockTo, to: markdown.length, type: { name: 'HyperMD-codeblock-end' } },
		]);
		await editor.instance.updateWidgets(editor.view);
		const previousSize = editor.instance.decorations.size;
		editor.instance.renderedBlocks.clear();
		editor.plugin.highlighter.getHighlightTokens = async () => undefined;
		await editor.plugin.updateCm6Plugin({ forceFull: true });
		expect(editor.instance.decorations.size).toBe(previousSize);
	});

	test('foreground and idle caches preserve identical token offsets, colors and font classes', async () => {
		const markdown = 'before\n```JS\nconst answer = 42;\n```';
		const from = markdown.indexOf('const');
		const to = markdown.lastIndexOf('\n');
		const nodes = [
			{ from: 7, to: from - 1, type: { name: 'HyperMD-codeblock-begin' } },
			{ from, to, type: { name: 'HyperMD-codeblock' } },
			{ from: to + 1, to: markdown.length, type: { name: 'HyperMD-codeblock-end' } },
		];
		const results: Array<Array<{ from: number; to: number; style: string; class: string }>> = [];
		for (const preRender of [false, true]) {
			const editor = editorFixture(markdown, nodes);
			editor.plugin.highlighter.getHighlightTokens = async () => ({
				tokens: [
					[
						{ offset: 0, content: 'const', color: '#ff0000', classes: ['shiki-bold'] },
						{ offset: 5, content: '', color: '#000000', classes: [] },
						{ offset: 5, content: ' answer = 42;', color: '#0000ff', classes: ['shiki-italic', 'shiki-ul'] },
					],
				],
			});
			editor.plugin.highlighter.getTokenStyle = (token: { color: string; classes: string[] }) => ({
				style: `color: ${token.color}`,
				classes: token.classes,
			});
			if (preRender) {
				editor.view.viewport = { from: 0, to: 1 };
				await editor.instance.preRenderOffscreenBlocks(editor.view);
			}
			editor.view.viewport = { from, to };
			await editor.instance.updateWidgets(editor.view);
			const decorations: (typeof results)[number] = [];
			editor.instance.decorations.between(0, markdown.length, (start: number, end: number, decoration: any) => {
				decorations.push({ from: start, to: end, ...decoration.spec.attributes });
			});
			results.push(decorations);
		}
		expect(results[0]).toEqual([
			{ from, to: from + 5, style: 'color: #ff0000', class: 'shiki-token shiki-bold' },
			{ from: from + 5, to, style: 'color: #0000ff', class: 'shiki-token shiki-italic shiki-ul' },
		]);
		expect(results[1]).toEqual(results[0]);
	});
	test('repeated scroll updates reuse an in-flight visible highlight', async () => {
		let finish!: () => void;
		const gate = new Promise<void>(resolve => {
			finish = resolve;
		});
		const editor = editorFixture(
			'```js\nconst a = 1;\n```',
			[
				{ from: 0, to: 5, type: { name: 'HyperMD-codeblock-begin' } },
				{ from: 6, to: 18, type: { name: 'HyperMD-codeblock' } },
				{ from: 19, to: 22, type: { name: 'HyperMD-codeblock-end' } },
			],
			gate,
		);
		const first = editor.instance.updateWidgets(editor.view);
		const second = editor.instance.updateWidgets(editor.view);
		expect(editor.plugin.highlighter.tokenizationCount).toBe(1);
		finish();
		await Promise.all([first, second]);
		expect(editor.instance.decorations.size).toBeGreaterThan(0);
	});

	test('destroyed views neither apply results nor notify CodeMirror', async () => {
		let finish!: () => void;
		const gate = new Promise<void>(resolve => {
			finish = resolve;
		});
		const editor = editorFixture('`{js} answer`', [{ from: 1, to: 12, type: { name: 'inline-code' } }], gate);
		const render = editor.instance.updateWidgets(editor.view);
		editor.instance.destroy();
		finish();
		await render;
		expect(editor.instance.decorations.size).toBe(0);
		expect(editor.dispatchCount).toBe(0);
	});

	test('a far jump uses the full block when native parsing ends before its closing fence', async () => {
		const markdown = '```js\n' + Array.from({ length: 100 }, (_, i) => `const a${i} = ${i};`).join('\n') + '\n```';
		const editor = editorFixture(markdown, [
			{ from: 0, to: 5, type: { name: 'HyperMD-codeblock-begin' } },
			{ from: 6, to: 30, type: { name: 'HyperMD-codeblock' } },
		]);
		editor.view.viewport = { from: 800, to: 900 };
		await editor.instance.updateWidgets(editor.view);
		const ranges = readDecorations(editor.instance, markdown.length);
		expect(ranges.some(range => range.from <= 800 && range.to >= 900)).toBe(true);
	});
	test('scrolling reuses the syntax index and only tokenizes visible blocks', async () => {
		const markdown = '```js\nconst a = 1;\n```\n\n```js\nconst b = 2;\n```';
		const firstFrom = markdown.indexOf('const a'),
			firstTo = markdown.indexOf('\n```', firstFrom);
		const secondFrom = markdown.indexOf('const b'),
			secondTo = markdown.indexOf('\n```', secondFrom);
		const editor = editorFixture(markdown, [
			{ from: 0, to: 5, type: { name: 'HyperMD-codeblock-begin' } },
			{ from: firstFrom, to: firstTo, type: { name: 'HyperMD-codeblock' } },
			{ from: firstTo + 1, to: firstTo + 4, type: { name: 'HyperMD-codeblock-end' } },
			{ from: secondFrom - 6, to: secondFrom - 1, type: { name: 'HyperMD-codeblock-begin' } },
			{ from: secondFrom, to: secondTo, type: { name: 'HyperMD-codeblock' } },
			{ from: secondTo + 1, to: secondTo + 4, type: { name: 'HyperMD-codeblock-end' } },
		]);
		editor.view.viewport = { from: firstFrom, to: firstTo };
		await editor.instance.updateWidgets(editor.view);
		expect(editor.plugin.highlighter.tokenizationCount).toBe(1);
		const visits = editor.state.syntaxTreeVisits;
		editor.view.viewport = { from: secondFrom, to: secondTo };
		await editor.instance.updateWidgets(editor.view);
		expect(editor.state.syntaxTreeVisits).toBe(visits);
		expect(editor.plugin.highlighter.tokenizationCount).toBe(2);
	});

	test('removes stale color marks when code syntax is removed', async () => {
		const markdown = '`{js} answer`';
		const editor = editorFixture(markdown, [{ from: 1, to: 12, type: { name: 'inline-code' } }]);
		await editor.instance.updateWidgets(editor.view);
		expect(editor.instance.decorations.size).toBeGreaterThan(0);
		editor.state.syntaxNodes = [];
		await editor.instance.updateWidgets(editor.view);
		expect(editor.instance.decorations.size).toBe(0);
	});

	test('progress colors the visible prefix while retaining the rest of an existing block', async () => {
		const markdown = '```js\nconst first = 1;\nconst second = 2;\n```';
		const from = markdown.indexOf('const first'),
			to = markdown.lastIndexOf('\n');
		const editor = editorFixture(markdown, [
			{ from: 0, to: 5, type: { name: 'HyperMD-codeblock-begin' } },
			{ from, to, type: { name: 'HyperMD-codeblock' } },
			{ from: to + 1, to: markdown.length, type: { name: 'HyperMD-codeblock-end' } },
		]);
		let finish!: () => void;
		const gate = new Promise<void>(resolve => {
			finish = resolve;
		});
		editor.plugin.highlighter.getHighlightTokens = async (_content: string, _lang: string, _signal: AbortSignal, progress: any) => {
			const tokens = [[{ offset: 0, content: 'const first = 1;', color: '#00ff00', fontStyle: 0 }]];
			progress?.(tokens, 0, 16);
			await gate;
			return { tokens: [...tokens, [{ offset: 17, content: 'const second = 2;', color: '#00ff00', fontStyle: 0 }]] };
		};
		const pending = editor.instance.updateWidgets(editor.view);
		expect(readDecorations(editor.instance, markdown.length).some(range => range.from === from)).toBe(true);
		finish();
		await pending;
		expect(readDecorations(editor.instance, markdown.length).some(range => range.from === from + 17)).toBe(true);
	});
});
