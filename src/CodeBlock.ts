// This file is no longer used in the simplified version
// Keeping it as an empty file to avoid import errors

import { type MarkdownPostProcessorContext, MarkdownRenderChild } from 'obsidian';
import type ShikiPlugin from 'src/main';

export class CodeBlock extends MarkdownRenderChild {
	plugin: ShikiPlugin;

	constructor(plugin: ShikiPlugin, containerEl: HTMLElement, source: string, language: string, ctx: MarkdownPostProcessorContext) {
		super(containerEl);
		this.plugin = plugin;
	}

	// Empty methods - functionality moved to CodeMirror plugin
	onload(): void {
		// No-op
	}

	onunload(): void {
		// No-op
	}

	forceRerender(): Promise<void> {
		return Promise.resolve();
	}

	rerenderOnNoteChange(): void {
		// No-op
	}
}