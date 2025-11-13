import { type ThemeRegistration } from 'shiki';

export const OBSIDIAN_THEME = {
	displayName: 'Obsidian Theme',
	name: 'obsidian-theme',
	semanticHighlighting: true,
	colors: {
		'editor.background': 'var(--shiki-code-background)',
		'editor.foreground': 'var(--shiki-code-normal)',
	},
	tokenColors: [
		{
			scope: ['emphasis'],
			settings: {
				fontStyle: 'italic',
			},
		},
		{
			scope: ['strong'],
			settings: {
				fontStyle: 'bold',
			},
		},
		{
			scope: ['header'],
			settings: {
				foreground: 'var(--shiki-code-value)',
			},
		},
		{
			scope: ['meta.diff', 'meta.diff.header'],
			settings: {
				foreground: 'var(--shiki-code-comment)',
			},
		},
		{
			scope: ['markup.inserted'],
			settings: {
				foreground: 'var(--shiki-code-function)',
			},
		},
		{
			scope: ['markup.deleted'],
			settings: {
				foreground: 'var(--text-error)',
			},
		},
		{
			scope: ['markup.changed'],
			settings: {
				foreground: 'var(--shiki-code-value)',
			},
		},
		{
			scope: ['constant'],
			settings: {
				foreground: 'var(--shiki-code-value)',
			},
		},
		{
			scope: ['variable', 'support.variable'],
			settings: {
				foreground: 'var(--shiki-code-normal)',
			},
		},
		{
			scope: ['storage.type', 'storage.modifier'],
			settings: {
				foreground: 'var(--shiki-code-keyword)',
			},
		},
		{
			scope: ['entity.name.function', 'support.function'],
			settings: {
				foreground: 'var(--shiki-code-function)',
			},
		},
		{
			scope: ['string', 'support.constant.property-value'],
			settings: {
				foreground: 'var(--shiki-code-string)',
			},
		},
		{
			scope: ['constant.numeric'],
			settings: {
				foreground: 'var(--shiki-code-important)',
			},
		},
		{
			scope: ['entity.name.tag', 'support.type.property-name'],
			settings: {
				foreground: 'var(--shiki-code-property)',
			},
		},
		{
			scope: ['punctuation', 'punctuation.definition', 'punctuation.section', 'punctuation.separator'],
			settings: {
				foreground: 'var(--shiki-code-punctuation)',
			},
		},
		{
			scope: ['comment'],
			settings: {
				foreground: 'var(--shiki-code-comment)',
				fontStyle: 'italic',
			},
		},
		{
			scope: ['keyword'],
			settings: {
				foreground: 'var(--shiki-code-keyword)',
			},
		},
		{
			scope: ['variable.language'],
			settings: {
				foreground: 'var(--shiki-code-keyword)',
				fontStyle: 'italic',
			},
		},
		{
			scope: ['entity.name.class', 'entity.name.type.class', 'support.type'],
			settings: {
				foreground: 'var(--shiki-code-property)',
			},
		},
		{
			scope: ['meta.import', 'meta.export'],
			settings: {
				foreground: 'var(--shiki-code-keyword)',
			},
		},
		{
			scope: ['meta.brace', 'meta.delimiter'],
			settings: {
				foreground: 'var(--shiki-code-punctuation)',
			},
		},
		{
			scope: ['support.constant.json'],
			settings: {
				foreground: 'var(--shiki-code-string)',
			},
		},
	],
	type: 'dark',
} satisfies ThemeRegistration;
