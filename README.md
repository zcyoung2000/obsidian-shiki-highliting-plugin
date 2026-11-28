# Shiki Highlighter

Shiki syntax highlighting for fenced code blocks in Obsidian reading view, Live Preview, and source mode. Code blocks use the selected light or dark Shiki theme; the built-in Obsidian theme follows the active vault theme.

## Features

- Syntax highlighting for Shiki's bundled languages and custom TextMate grammars.
- Built-in Shiki themes, Obsidian theme colors, and custom VS Code theme JSON files.
- Optional inline highlighting with the `{language} code` format.
- Lazy language loading, bounded token caching, and idle-time highlighting of nearby code blocks.

## Settings

Choose separate themes for dark and light mode. Custom theme and language folders are paths relative to the vault. Add language exclusions to keep selected languages under Obsidian's native renderer. Settings that affect highlighting are applied with **Reload Highlighter**.

Inline code highlighting can be turned off in the plugin settings. When enabled, write inline code in this form:

```md
An inline example: `{jsx} <button>Save</button>`.
```

## Installation

Install **Shiki Highlighter** from Obsidian's Community Plugins, or install a compatible release through BRAT. For a manual installation, copy `main.js`, `manifest.json`, and `styles.css` into `.obsidian/plugins/shiki-highlighter/`, then enable the plugin in Obsidian.

## Development

Install dependencies with `bun install`, run `bun run check` for formatting, type checks, lint, and tests, and run `bun run build` to create `main.js`.

## License

MIT. See [LICENSE](LICENSE).
