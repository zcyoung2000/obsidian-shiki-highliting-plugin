import { mock } from 'bun:test';
import { StateField } from '@codemirror/state';

mock.module('obsidian', () => ({
	Plugin: class {},
	Setting: class {},
	Platform: { isDesktopApp: true },
	PluginSettingTab: class {},
	FuzzySuggestModal: class {},
	editorLivePreviewField: StateField.define({ create: () => true, update: value => value }),
	normalizePath: (path: string) => path.replace(/\\/g, '/'),
	Notice: class {
		constructor(public message: string) {}
	},
}));

const trees = new WeakMap<object, { nodes: unknown; tree: unknown }>();
mock.module('@codemirror/language', () => ({
	syntaxTree: (state: any) => {
		const existing = trees.get(state.doc);
		if (existing && existing.nodes === state.syntaxNodes) return existing.tree;
		const tree = {
			length: state.doc.length,
			iterate: ({ from = 0, to = Infinity, enter }: any) => {
				state.syntaxTreeVisits = (state.syntaxTreeVisits ?? 0) + 1;
				for (const node of state.syntaxNodes ?? []) {
					if (node.from <= to && node.to >= from) enter({ node });
				}
			},
		};
		trees.set(state.doc, { nodes: state.syntaxNodes, tree });
		return tree;
	},
}));
