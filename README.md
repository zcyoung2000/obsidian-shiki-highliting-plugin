# Shiki Highlighter Local

This repository contains a locally customized build, installed as **Shiki Highlighter Local** with the independent ID `shiki-highlighter-local`. The upstream community plugin uses `shiki-highlighter`; keeping the IDs and installation directories separate prevents upstream community updates from replacing this build. The local build is updated manually from this repository.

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

Run `./quick-install.sh` to build and install into the configured HenryNote vault, or pass a different configuration directory: `./quick-install.sh /path/to/vault/.obsidian`. The interactive `./install-to-obsidian.sh` supports the same destination argument, confirms the installation, installs locked dependencies, and delegates to the quick installer.

The installers read the ID from `manifest.json`, refuse the upstream ID, back up an existing local installation outside the `plugins` directory, and preserve its settings and custom files. On the first installation, they copy `data.json` from the upstream installation when available. They verify the installed build files byte for byte.

Disable the upstream **Shiki Highlighter**, reload Obsidian, and enable **Shiki Highlighter Local**. Only one of the two should be enabled. Once the local build is verified, move the upstream directory out of `.obsidian/plugins/` if it is no longer needed. Keep backups outside `plugins` so Obsidian cannot discover them as additional plugins. Do not reinstall the upstream plugin or add this build to an upstream BRAT subscription.

For manual installation, copy `main.js`, `manifest.json`, and `styles.css` into `.obsidian/plugins/shiki-highlighter-local/`. Keep this repository's manifest ID; changing only the displayed name or version does not isolate the installation from upstream updates. Other devices sharing the vault should also enable the local ID and disable the upstream ID.

## Development

Install dependencies with `bun install`, run `bun run check` for formatting, type checks, lint, and tests, and run `bun run build` to create `main.js`.

## License

MIT. See [LICENSE](LICENSE).
