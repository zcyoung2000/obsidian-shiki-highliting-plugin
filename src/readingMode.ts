import type { ThemedToken } from 'shiki';

interface ReadingModeHighlighter {
	canHighlight(language: string): boolean;
	getHighlightTokens(code: string, language: string): Promise<{ tokens: ThemedToken[][] } | undefined>;
	getTokenStyle(token: ThemedToken): { style: string; classes: string[] };
}

const LANGUAGE_CLASS = /(?:^|\s)language-([^\s]+)/i;

function getLanguage(pre: HTMLElement, code: HTMLElement): string | undefined {
	const dataLanguage = pre.dataset.lang ?? code.dataset.lang;
	if (dataLanguage) return dataLanguage.toLowerCase();
	const candidates = [pre.dataset.lang, code.dataset.lang, pre.className, code.className];
	for (const candidate of candidates) {
		if (!candidate) continue;
		const match = LANGUAGE_CLASS.exec(candidate);
		if (match) return match[1].toLowerCase();
	}
	return undefined;
}

function createHighlightedContent(source: string, tokens: ThemedToken[][], highlighter: ReadingModeHighlighter): DocumentFragment {
	const fragment = document.createDocumentFragment();
	let position = 0;
	const orderedTokens = tokens.flat().sort((left, right) => left.offset - right.offset);

	for (const token of orderedTokens) {
		const start = Math.max(position, Math.min(source.length, token.offset));
		if (start > position) fragment.append(document.createTextNode(source.slice(position, start)));
		const end = Math.min(source.length, Math.max(start, token.offset + token.content.length));
		if (end <= start) continue;

		const span = document.createElement('span');
		const tokenStyle = highlighter.getTokenStyle(token);
		span.className = ['shiki-token', ...tokenStyle.classes].join(' ');
		span.setAttribute('style', tokenStyle.style);
		span.textContent = source.slice(start, end);
		fragment.append(span);
		position = end;
	}

	if (position < source.length) fragment.append(document.createTextNode(source.slice(position)));
	return fragment;
}

export async function highlightReadingModeCodeBlocks(root: HTMLElement, highlighter: ReadingModeHighlighter): Promise<void> {
	const codeBlocks = Array.from(root.querySelectorAll<HTMLElement>('pre > code'));
	for (const code of codeBlocks) {
		const pre = code.parentElement;
		if (!pre || pre.classList.contains('shiki-processed')) continue;

		const language = getLanguage(pre, code);
		if (!language || !highlighter.canHighlight(language)) continue;

		const source = code.textContent ?? '';
		try {
			const highlighted = await highlighter.getHighlightTokens(source, language);
			if (!highlighted) continue;
			code.replaceChildren(createHighlightedContent(source, highlighted.tokens, highlighter));
			code.classList.add('shiki-reading-mode');
			pre.classList.add('shiki-processed');
		} catch (error) {
			console.error(`Shiki: Unable to highlight reading mode ${language} block`, error);
		}
	}
}
