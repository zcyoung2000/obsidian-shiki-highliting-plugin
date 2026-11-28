import { describe, expect, test } from 'bun:test';
import ShikiPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/settings/Settings';

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>(finish => {
		resolve = finish;
	});
	return { promise, resolve };
}

function fixture() {
	const plugin = Object.create(ShikiPlugin.prototype) as ShikiPlugin;
	plugin.settings = structuredClone(DEFAULT_SETTINGS);
	plugin.loadedSettings = structuredClone(DEFAULT_SETTINGS);
	let refreshes = 0;
	plugin.updateCm6Plugin = async () => {
		refreshes++;
	};
	(plugin as any).app = { workspace: { getLeavesOfType: () => [] } };
	return {
		plugin,
		get refreshes() {
			return refreshes;
		},
	};
}

describe('highlighter reload coordination', () => {
	test('loadSettings removes the obsolete theme color preference', async () => {
		const plugin = Object.create(ShikiPlugin.prototype) as ShikiPlugin;
		(plugin as any).loadData = async () => ({ preferThemeColors: false, inlineHighlighting: false });
		await plugin.loadSettings();
		expect(Object.hasOwn(plugin.settings, 'preferThemeColors')).toBe(false);
		expect(plugin.settings.inlineHighlighting).toBe(false);
	});

	test('changes received during initialization are applied by the next serialized reload', async () => {
		const editor = fixture();
		const gate = deferred();
		const themes: string[] = [];
		let waits = 0;
		editor.plugin.highlighter = {
			unload: async () => {},
			load: async () => {
				themes.push(editor.plugin.loadedSettings.lightTheme);
			},
			waitUntilReady: () => (++waits === 1 ? gate.promise : Promise.resolve()),
		} as any;
		const first = editor.plugin.reloadHighlighter();
		// Let the first snapshot enter its readiness wait.
		await Promise.resolve();
		await Promise.resolve();
		editor.plugin.settings.lightTheme = 'dark-plus';
		const second = editor.plugin.reloadHighlighter();
		gate.resolve();
		await Promise.all([first, second]);
		expect(themes).toEqual([DEFAULT_SETTINGS.lightTheme, 'dark-plus']);
		expect(editor.plugin.loadedSettings.lightTheme).toBe('dark-plus');
		expect(editor.refreshes).toBe(1);
	});

	test('unloading during initialization prevents a later editor refresh', async () => {
		const editor = fixture();
		const gate = deferred();
		editor.plugin.highlighter = {
			unload: async () => {},
			load: async () => {},
			waitUntilReady: () => gate.promise,
		} as any;
		const reload = editor.plugin.reloadHighlighter();
		await Promise.resolve();
		await Promise.resolve();
		editor.plugin.onunload();
		gate.resolve();
		await reload;
		expect(editor.refreshes).toBe(0);
	});
});
