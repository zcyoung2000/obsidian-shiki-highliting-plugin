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

		// For custom themes, we would need to load them here
		// For now, we'll use built-in Shiki themes as fallback
		const darkTheme = (this.plugin.loadedSettings.darkTheme as BuiltinTheme) || 'dark-plus';
		const lightTheme = (this.plugin.loadedSettings.lightTheme as BuiltinTheme) || 'light-plus';

		// Return a built-in theme based on current color scheme
		return this.isDarkMode() ? darkTheme : lightTheme;
	}

	async getThemeIdentifier(): Promise<string> {
		const darkTheme = this.plugin.loadedSettings.darkTheme;
		const lightTheme = this.plugin.loadedSettings.lightTheme;

		// If either theme is set to 'obsidian-theme', use it
		if (darkTheme === 'obsidian-theme' || lightTheme === 'obsidian-theme') {
			return 'obsidian-theme';
		}

		// Otherwise use the appropriate built-in theme
		return this.isDarkMode() ? darkTheme || 'dark-plus' : lightTheme || 'light-plus';
	}

	private isDarkMode(): boolean {
		// Check if the document has dark theme class
		return document.body.classList.contains('theme-dark');
	}

	/**
	 * Check if currently using Obsidian's native theme
	 */
	usingObsidianTheme(): boolean {
		const darkTheme = this.plugin.loadedSettings.darkTheme;
		const lightTheme = this.plugin.loadedSettings.lightTheme;
		return darkTheme === 'obsidian-theme' || lightTheme === 'obsidian-theme';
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
