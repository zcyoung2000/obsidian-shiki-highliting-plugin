import { type ThemeRegistration, type BuiltinTheme } from 'shiki';
import type ShikiPlugin from 'src/main';
import { OBSIDIAN_THEME } from 'src/themes/OBSIDIAN_THEME';

export class ObsidianTheme {
	plugin: ShikiPlugin;

	constructor(plugin: ShikiPlugin) {
		this.plugin = plugin;
	}

	async getTheme(): Promise<ThemeRegistration | BuiltinTheme> {
		const themeName = await this.getThemeIdentifier();

		// If using Obsidian theme, return the OBSIDIAN_THEME constant
		if (themeName === 'obsidian-theme') {
			return OBSIDIAN_THEME;
		}
		const customTheme = this.plugin.highlighter.getCustomTheme(themeName);
		if (customTheme) return customTheme;

		return themeName as BuiltinTheme;
	}

	async getThemeIdentifier(): Promise<string> {
		const darkTheme = this.plugin.loadedSettings.darkTheme;
		const lightTheme = this.plugin.loadedSettings.lightTheme;

		return this.isDarkMode() ? darkTheme || 'dark-plus' : lightTheme || 'light-plus';
	}

	isDarkMode(): boolean {
		// Check if the document has dark theme class
		return document.body.classList.contains('theme-dark');
	}

	/**
	 * Check if currently using Obsidian's native theme
	 */
	usingObsidianTheme(): boolean {
		const darkTheme = this.plugin.loadedSettings.darkTheme;
		const lightTheme = this.plugin.loadedSettings.lightTheme;
		return (this.isDarkMode() ? darkTheme : lightTheme) === 'obsidian-theme';
	}

	/**
	 * Get available theme options for settings
	 */
	getAvailableThemes(): string[] {
		// Return basic built-in themes for now
		return [
			'obsidian-theme',
			'dark-plus',
			'light-plus',
			'material-theme-darker',
			'material-theme-ocean',
			'material-theme-lighter',
			'github-dark',
			'github-light',
			'one-dark-pro',
			'monokai',
			'solarized-dark',
			'solarized-light',
		];
	}
}
