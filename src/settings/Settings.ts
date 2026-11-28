export interface Settings {
	disabledLanguages: string[];
	customThemeFolder: string;
	customLanguageFolder: string;
	/**
	 * @deprecated use darkTheme and lightTheme instead
	 */
	theme: string | undefined;
	darkTheme: string;
	lightTheme: string;
	inlineHighlighting: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
	disabledLanguages: [],
	customThemeFolder: '',
	customLanguageFolder: '',
	theme: undefined,
	darkTheme: 'obsidian-theme',
	lightTheme: 'obsidian-theme',
	inlineHighlighting: true,
};
