import { afterEach, describe, expect, test } from 'bun:test';
import type { BundledLanguage } from 'shiki';
import { CodeHighlighter } from '../src/Highlighter';
import { DEFAULT_SETTINGS } from '../src/settings/Settings';
import type ShikiPlugin from '../src/main';

const instances: CodeHighlighter[] = [];

function fixture(files: Record<string, string> = {}): { plugin: ShikiPlugin; highlighter: CodeHighlighter } {
	const plugin = {
		loadedSettings: { ...structuredClone(DEFAULT_SETTINGS), darkTheme: 'github-dark', lightTheme: 'github-light' },
		manifest: { name: 'Shiki test' },
		app: {
			vault: {
				adapter: {
					exists: async () => true,
					list: async (folder: string) => ({ files: Object.keys(files).filter(path => path.startsWith(`${folder}/`)) }),
					read: async (path: string) => files[path],
				},
			},
		},
	} as unknown as ShikiPlugin;
	const highlighter = new CodeHighlighter(plugin);
	plugin.highlighter = highlighter;
	instances.push(highlighter);
	return { plugin, highlighter };
}

afterEach(async () => {
	await Promise.all(instances.splice(0).map(instance => instance.unload()));
	document.body.classList.remove('theme-dark');
});

describe('highlighter lifecycle and theme selection', () => {
	test('the inactive color scheme does not override the active theme', async () => {
		const { plugin, highlighter } = fixture();
		plugin.loadedSettings.lightTheme = 'obsidian-theme';
		document.body.classList.add('theme-dark');
		expect(await highlighter.obsidianTheme.getThemeIdentifier()).toBe('github-dark');
	});

	test('reload waits for a fresh engine and cannot reuse the previous theme', async () => {
		const { plugin, highlighter } = fixture();
		await highlighter.load();
		await highlighter.waitUntilReady();
		await highlighter.getHighlightTokens('const value = 1', 'js');
		const previous = highlighter.shiki;
		await highlighter.unload();
		plugin.loadedSettings.lightTheme = 'dark-plus';
		await highlighter.load();
		const result = await highlighter.getHighlightTokens('const value = 1', 'js');
		expect(highlighter.shiki).not.toBe(previous);
		expect(result?.themeName).toBe('dark-plus');
	});

	test('custom language JSON is available after normal background initialization', async () => {
		const { plugin, highlighter } = fixture({
			'languages/demo.json': JSON.stringify({ name: 'demo', scopeName: 'source.demo', patterns: [{ match: 'HELLO', name: 'keyword' }] }),
		});
		plugin.loadedSettings.customLanguageFolder = 'languages';
		await highlighter.load();
		await highlighter.waitUntilReady();
		expect((await highlighter.getHighlightTokens('HELLO', 'demo'))?.tokens[0][0].content).toBe('HELLO');
	});

	test('custom themes resolve to their JSON instead of a nonexistent bundled theme', async () => {
		const { plugin, highlighter } = fixture({
			'themes/demo.json': JSON.stringify({ name: 'Demo', colors: { 'editor.foreground': '#eeeeee', 'editor.background': '#111111' }, tokenColors: [] }),
		});
		plugin.loadedSettings.customThemeFolder = 'themes';
		plugin.loadedSettings.lightTheme = 'demo.json';
		await highlighter.load();
		expect((await highlighter.getHighlightTokens('hello', 'text'))?.themeName).toBe('demo.json');
	});

	test('direct Shiki highlighting supports languages formerly blocked for code-block processors', async () => {
		const { highlighter } = fixture();
		await highlighter.load();
		await highlighter.waitUntilReady();
		for (const language of ['c++', 'c#', 'f#', 'mermaid']) {
			expect(highlighter.canHighlight(language)).toBe(true);
			expect(await highlighter.getHighlightTokens('const value = 1;', language)).toBeDefined();
		}
	});

	test('configured language exclusions remain inactive in direct renderers', async () => {
		const { plugin, highlighter } = fixture();
		plugin.loadedSettings.disabledLanguages = ['mermaid'];
		await highlighter.load();
		expect(highlighter.canHighlight('mermaid')).toBe(false);
		expect(await highlighter.getHighlightTokens('graph TD; A-->B;', 'mermaid')).toBeUndefined();
	});

	test('large code blocks preserve token styles and absolute offsets across yield boundaries', async () => {
		const { highlighter } = fixture();
		await highlighter.load();
		await highlighter.waitUntilReady();
		const code = Array.from({ length: 96 }, (_, index) => {
			if (index === 30) return '/* comment spanning batches';
			if (index === 38) return 'comment end */ const value = "string";';
			return `const value${index} = ${index};`;
		}).join('\n');
		const chunked = await highlighter.getHighlightTokens(code, 'js');
		const direct = highlighter.shiki!.codeToTokens(code, {
			lang: 'js',
			theme: 'github-light',
		});
		const normalize = (tokens: typeof direct.tokens) =>
			tokens.map(row => row.map(({ content, offset, color, fontStyle }) => ({ content, offset, color, fontStyle })));
		expect(normalize(chunked!.tokens)).toEqual(normalize(direct.tokens));
	});
	test('multiline embedded grammars and CRLF preserve exact colors across batches', async () => {
		const { highlighter } = fixture();
		await highlighter.load();
		for (const [lang, lines] of [
			['python', ['value = """', ...Array(40).fill('inside a string'), '"""', 'print(value)']],
			['html', ['<script>', 'const template = `', ...Array(40).fill('hello ${1 + 2}'), '`;', '</script>', '<div>hello</div>']],
			['js', ['const template = `', ...Array(40).fill('value ${1 + 2}'), '`;', 'const done = true;']],
		] as Array<[string, string[]]>) {
			const code = lines.join('\r\n');
			const chunked = await highlighter.getHighlightTokens(code, lang);
			const direct = highlighter.shiki!.codeToTokens(code, { lang: lang as BundledLanguage, theme: 'github-light' });
			const normalize = (tokens: typeof direct.tokens) =>
				tokens.map(row => row.map(({ content, offset, color, fontStyle }) => ({ content, offset, color, fontStyle })));
			expect(normalize(chunked!.tokens)).toEqual(normalize(direct.tokens));
		}
	});

	test('cancellation stops work between batches', async () => {
		const { highlighter } = fixture();
		await highlighter.load();
		const abort = new AbortController();
		const pending = highlighter.getHighlightTokens(Array(200).fill('const a = 1;').join('\n'), 'js', abort.signal);
		setTimeout(() => abort.abort(), 0);
		expect(await pending).toBeUndefined();
	});
	test('visible batches are available before a large block finishes', async () => {
		const { highlighter } = fixture();
		await highlighter.load();
		const code = Array(96).fill('const answer = "ready";').join('\n');
		const batches: Array<{ from: number; to: number; tokens: unknown }> = [];
		let finished = false;
		const result = await highlighter.getHighlightTokens(code, 'js', undefined, (tokens, from, to) => {
			expect(finished).toBe(false);
			expect(tokens[0][0].offset).toBe(from);
			batches.push({ from, to, tokens });
		});
		finished = true;
		expect(batches).toHaveLength(6);
		expect(batches[0].from).toBe(0);
		expect(batches.at(-1)!.to).toBe(code.length);
		expect(result!.tokens).toHaveLength(96);
	});
});
