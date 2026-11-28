import { type ThemeRegistration, type BuiltinTheme } from 'shiki';
import type ShikiPlugin from 'src/main';
import { OBSIDIAN_THEME } from 'src/themes/OBSIDIAN_THEME';

export class ObsidianTheme {
	plugin: ShikiPlugin;

	constructor(plugin: ShikiPlugin) {
		this.plugin = plugin;
	}

	getTheme(): ThemeRegistration | BuiltinTheme {
		const themeName = this.getThemeIdentifier();

		// If using Obsidian theme, return the OBSIDIAN_THEME constant
		if (themeName === 'obsidian-theme') {
			return OBSIDIAN_THEME;
		}
		const customTheme = this.plugin.highlighter.getCustomTheme(themeName);
		if (customTheme) return customTheme;

		return themeName as BuiltinTheme;
	}

	getThemeIdentifier(): string {
		const darkTheme = this.plugin.loadedSettings.darkTheme;
		const lightTheme = this.plugin.loadedSettings.lightTheme;

		return this.isDarkMode() ? darkTheme || 'dark-plus' : lightTheme || 'light-plus';
	}

	isDarkMode(): boolean {
		// Check if the document has dark theme class
		return document.body.classList.contains('theme-dark');
	}
}
