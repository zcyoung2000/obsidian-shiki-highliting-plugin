import { describe, expect, test } from 'bun:test';
import { highlightReadingModeCodeBlocks } from '../src/readingMode';

function createHighlighter(overrides: Record<string, unknown> = {}): any {
	return {
		canHighlight: () => true,
		getHighlightTokens: async (code: string) => ({
			tokens: [[{ content: code.slice(0, 5), offset: 0, color: '#123456', fontStyle: 2 }]],
		}),
		getTokenStyle: () => ({ style: 'color: #123456', classes: ['shiki-bold'] }),
		...overrides,
	};
}

function createRoot(preAttributes: string, codeAttributes = ''): { root: HTMLElement; pre: HTMLElement; code: HTMLElement; source: string } {
	const root = document.createElement('div');
	root.innerHTML = `<pre ${preAttributes}><code ${codeAttributes}>const value = "<safe>";\n</code></pre>`;
	const pre = root.querySelector('pre')!;
	const code = root.querySelector('code')!;
	return { root, pre, code, source: code.textContent! };
}

describe('reading mode syntax highlighting', () => {
	test('renders safe token spans and preserves the exact source text', async () => {
		const fixture = createRoot('class="language-js"');
		await highlightReadingModeCodeBlocks(fixture.root, createHighlighter());
		expect(fixture.pre.classList.contains('shiki-processed')).toBe(true);
		expect(fixture.code.classList.contains('shiki-reading-mode')).toBe(true);
		expect(fixture.code.textContent).toBe(fixture.source);
		expect(fixture.code.querySelector('span.shiki-token.shiki-bold')?.textContent).toBe('const');
		expect(fixture.code.innerHTML).not.toContain('<safe>');
	});

	test('recognizes language metadata on code and pre elements', async () => {
		const codeClass = createRoot('', 'class="language-typescript"');
		const preData = createRoot('data-lang="python"');
		const languages: string[] = [];
		const highlighter = createHighlighter({
			canHighlight: (language: string) => {
				languages.push(language);
				return true;
			},
		});
		await highlightReadingModeCodeBlocks(codeClass.root, highlighter);
		await highlightReadingModeCodeBlocks(preData.root, highlighter);
		expect(languages).toEqual(['typescript', 'python']);
	});

	test('leaves unsupported languages and failed blocks untouched', async () => {
		const unsupported = createRoot('class="language-mermaid"');
		await highlightReadingModeCodeBlocks(unsupported.root, createHighlighter({ canHighlight: () => false }));
		expect(unsupported.pre.classList.contains('shiki-processed')).toBe(false);
		expect(unsupported.code.textContent).toBe(unsupported.source);

		const failed = createRoot('class="language-js"');
		await highlightReadingModeCodeBlocks(failed.root, createHighlighter({ getHighlightTokens: async () => undefined }));
		expect(failed.pre.classList.contains('shiki-processed')).toBe(false);
		expect(failed.code.textContent).toBe(failed.source);
	});

	test('does not wrap already processed blocks twice', async () => {
		const fixture = createRoot('class="language-js shiki-processed"');
		const highlighter = createHighlighter({
			getHighlightTokens: async () => {
				throw new Error('must not run');
			},
		});
		await highlightReadingModeCodeBlocks(fixture.root, highlighter);
		expect(fixture.code.querySelectorAll('span')).toHaveLength(0);
	});
});
