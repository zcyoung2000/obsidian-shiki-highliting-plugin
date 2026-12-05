# Editor performance and rendering validation

This change preserves existing code colors while replacement highlights are computed. Warm code blocks apply cached styles synchronously during CodeMirror's viewport update. Cold multiline blocks yield between 16-line batches and publish completed visible batches without waiting for the entire block.

## Changes

- Reuse the native syntax-tree index while scrolling; tokenize only blocks intersecting the viewport. Selection changes examine the previous and current selections for inline marker visibility.
- Preserve full fenced-block context when the native parser stops before the closing fence. Nearby idle warm-up recognizes matching backtick/tilde fence lengths and excludes following prose.
- Keep relative token metadata in an LRU shared by split views, bounded by 200 blocks, 120,000 tokens, and 2,000,000 code characters. Validate cached source content before reuse.
- Cancel background warm-up when foreground work starts. Cancel visible work on document changes, forced refresh, and destruction. Reject stale document/theme results and avoid duplicate visible work during repeated scrolling.
- Initialize one engine per load, deduplicate concurrent language loads, load custom languages/themes normally, and serialize reloads so the latest settings win.
- Highlight reading-mode fenced code blocks through the Markdown postprocessor, keeping source text intact and using text nodes for token content. Unsupported languages and failed highlights remain untouched; theme reloads rerender open reading views.
- Apply the same `shiki-token` marker in CodeMirror and reading view. Nested native CodeMirror syntax spans inherit the Shiki token color instead of replacing it with Obsidian's editor syntax color.
- Preserve grammar state, offsets, and CRLF boundaries across batches. Do not shorten long lines or reduce Shiki's grammar time budget.

## Automated checks

`bun run check` passes formatting, TypeScript, ESLint with zero warnings, and 44 tests. `bun run build` produces the release `main.js`.

Regression coverage includes synchronous warm-cache application, viewport-only tokenization, syntax-index reuse, incremental visible colors, repeated scrolls while a highlight is pending, stale document results, destroyed views, removed code syntax, inline marker selection behavior, four-backtick fences, far jumps into partially parsed blocks, retained colors during refresh, queued settings changes, unloading during reload, and reading-mode language detection, safe token rendering, failure fallback, and repeat processing.

Real Shiki comparisons check token content, offsets, colors, and font styles against whole-block highlighting for JavaScript, multiline comments, Python multiline strings, HTML with embedded scripts, template literals, and CRLF documents. Cancellation and incremental batch delivery are also tested.

## Obsidian runtime smoke test

Validation used an isolated, temporary plugin and in-memory editors with Obsidian's native HyperMD language and CodeMirror modules. Personal notes and the installed Shiki plugin were not replaced. The temporary plugin and editors were removed afterwards.

- An 80-block synthetic document retained code colors at all 10 tested scroll/jump destinations, including repeated visits and distant blocks.
- A warmed block returned decorations synchronously, before awaiting a promise.
- A 1,000-line JavaScript sample produced the same token content, offsets, colors, and styles as whole-block highlighting.
- For the final semantic comparison only, Shiki's wall-clock grammar timeout was disabled in both paths to eliminate OS scheduling noise. Production retains Shiki's default timeout. Earlier comparisons with the default timeout also passed, but became inconsistent under background load; those timings are not used as performance acceptance criteria.

Runtime timings varied substantially with other processes and background-window scheduling. These checks establish rendering behavior and grammar consistency; they do not establish a universal frame-rate guarantee. Individual very long lines and first-time language loading can still take time. Native syntax highlighting and previously installed colors remain available while Shiki computes replacements.

## Cleanup regression validation

The interactive installer now delegates to the quick installer. Twelve isolated installation tests passed before and after this change, covering both entry points, locked dependency installation, settings migration and preservation, backup placement, upstream ID rejection, failed builds, cancellation, destination precedence, and local-only uninstallation. The tests use temporary vaults and a stub build command; the real release build is checked separately.

Four additional editor tests cover multiple cursors at inline boundaries, source-mode marker visibility, selection changes during pending highlighting, and identical cached token offsets, colors, and font classes between foreground and idle rendering. Existing reload, cancellation, scrolling, custom grammar/theme, reading-mode, and multiline tokenization tests remain in place. Type checks also pass with unused locals and parameters enabled, and for the automation project.

A temporary Obsidian fixture compared the previous committed editor implementation with the cleanup in native HyperMD editors. Both implementations received the same real Shiki token results to isolate decoration and cache behavior from tokenizer timing variation. Decoration ranges, styles, classes, selection behavior, and source text matched in Live Preview and source mode. Renderer screenshots of both comparisons were visually inspected. The fixture was removed afterwards; personal notes and the installed local plugin build were not replaced.

## Delivery

Install the built `main.js` together with this repository's `manifest.json` and `styles.css` in the vault's `.obsidian/plugins/shiki-highlighter-local` directory, then reload the plugin. Preserve `data.json` to keep existing settings. The independent local ID prevents upstream community updates from replacing this installation. A release build bundles its languages and themes; this change does not reduce bundle size or add reading-view rendering features.
