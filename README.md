# Crossnote

Also called as `mume` before.

[![npm](https://img.shields.io/npm/v/crossnote.svg)](https://www.npmjs.com/package/crossnote)
[![npm](https://img.shields.io/npm/dt/crossnote.svg)](https://www.npmjs.com/package/crossnote)
[![npm](https://img.shields.io/npm/l/crossnote.svg)](https://www.npmjs.com/package/crossnote)

This library powers:

- [markdown preview enhanced for vscode](https://github.com/shd101wyy/vscode-markdown-preview-enhanced)

API Documentation: https://shd101wyy.github.io/crossnote/

## Installation

```sh
# If you are using npm
$ npm install --save crossnote

# If you are using pnpm
$ pnpm add crossnote

# If you are using yarn
$ yarn add crossnote
```

## Example

```javascript
// CJS
const { Notebook } = require('crossnote');

// ESM
// import { Notebook } from "crossnote"

async function main() {
  const notebook = await Notebook.init({
    notebookPath: '/absolute/path/to/your/notebook',
    config: {
      previewTheme: 'github-light.css',
      mathRenderingOption: 'KaTeX',
      codeBlockTheme: 'github.css',
      printBackground: true,
      enableScriptExecution: true, // <= For running code chunks.

      chromePath: '/path/to/chrome', // <= For puppeteer export and open in browser locally.
      // Recommended to use the absolute path of Chrome executable.
    },
  });

  // Get the markdown engine for a specific note file in your notebook.
  const engine = notebook.getNoteMarkdownEngine('README.md');

  // open in browser
  await engine.openInBrowser({ runAllCodeChunks: true });

  // html export
  await engine.htmlExport({ offline: false, runAllCodeChunks: true });

  // chrome (puppeteer) export
  await engine.chromeExport({ fileType: 'pdf', runAllCodeChunks: true }); // fileType = 'pdf'|'png'|'jpeg'

  // prince export
  await engine.princeExport({ runAllCodeChunks: true });

  // ebook export
  await engine.eBookExport({ fileType: 'epub' }); // fileType = 'epub'|'pdf'|'mobi'|'html'

  // pandoc export
  await engine.pandocExport({ runAllCodeChunks: true });

  // markdown(gfm) export
  await engine.markdownExport({ runAllCodeChunks: true });

  return process.exit();
}

main();
```

## Notebook Configuration

All notebook configuration options — types, defaults, and per-field documentation — live in the API reference:

👉 [NotebookConfig](https://shd101wyy.github.io/crossnote/interfaces/NotebookConfig.html)

The snippet in the [Example](#example) section above shows the commonly used options (`previewTheme`, `codeBlockTheme`, `mathRenderingOption`, `printBackground`, `enableScriptExecution`, `chromePath`, ...).

## Notebook Local Configuration

If your notebook has `.crossnote` directory, then when you run `await Notebook.init`, it will automatically create several configuration files in `.crossnote` directory and load the configurations.

```
.crossnote
├── config.js
├── head.html
├── parser.js
└── style.less
```

## CLI: `crossnote serve`

Crossnote ships a small CLI that serves a directory of markdown notes as a
standalone preview app in your browser:

```sh
$ npx crossnote serve [directory...]  # defaults to the cwd
$ pnpm crossnote serve ~/notes --port 8080
$ crossnote serve docs wiki           # multiple folders, like a VS Code multi-root workspace
$ crossnote serve . --vscode          # reuse VS Code markdown-preview-enhanced settings
```

Open the printed URL (default `http://127.0.0.1:3000`) and you get a VS
Code–like editor layout running the exact same preview as the extension:

- Press `Ctrl/Cmd+P` for the fuzzy file picker. With multiple directories
  every file keeps its own folder's `.crossnote` config, and picker entries
  are prefixed with the folder name.
- Tabs, split panes, and drag & drop (drag a tab onto a pane edge to split
  there, `Ctrl/Cmd+\` splits right, `Alt+W` closes a tab).
- Files are watched on disk — previews update live as you save, and edits
  from the in-preview editor are written straight back to the file.
- The preview context menu keeps working; changing the preview/code block
  theme persists it (see config resolution below). Host-only features such
  as "Open in Browser" and exports are hidden.

Config resolution mirrors the
[VS Code extension](https://github.com/shd101wyy/vscode-markdown-preview-enhanced):
`defaults ← VS Code user settings (only with --vscode) ← global crossnote
config (~/.crossnote or $XDG_CONFIG_HOME/crossnote) ← <directory>/.crossnote`.
Theme changes are persisted to VS Code `settings.json` (a comment-preserving
surgical edit) in `--vscode` mode, and to the global crossnote `config.js`
otherwise.

Options: `--port <n>` (default 3000, auto-increments when busy), `--host`
(default 127.0.0.1), `--vscode`, `--vscode-settings <path>` (explicit
settings.json, auto-detected otherwise), and `--untrusted` for a directory
you have not vouched for — a clone you have just made: its own `.crossnote`
is not read, and a file of a note that is outside the directory is refused —
one from the web that the engine would fetch too — as in a workspace the VS
Code extension opens in Restricted Mode. An export
you ask for is your own decision and is not held back: it runs as asked, as
in the extension — with the options the note gives its program — and the file
it writes and the images it makes stay inside the directory; a link or a path
that would write outside it is refused, and the export says so.

The server is built for local use: it binds to `127.0.0.1` by default and
only accepts requests whose `Host`/`Origin` name the server itself, so
websites open in the same browser cannot drive its command endpoint (which
runs code chunks and writes files) or read its responses via DNS rebinding.
HTML/SVG/XML files from the served directories are delivered with a
sandboxing CSP, so a document from an untrusted repository can never execute
same-origin script against the app.

## CLI: `crossnote build-wiki`

`crossnote build-wiki` packs the directories' markdown notes into a single
standalone HTML file — a read-only snapshot of the `serve` experience, like a
TiddlyWiki: the file embeds the serve app itself (titlebar, tabs, split panes,
`Ctrl/Cmd+P` fuzzy file picker, zen mode) with every note pre-rendered as a
regular preview page, so it looks and behaves exactly like `crossnote serve`
with the writable parts removed.

```sh
$ npx crossnote build-wiki [directory...]         # default output ./index.html
$ crossnote build-wiki ~/notes -o ~/public/wiki.html
$ crossnote build-wiki docs wiki --vscode         # reuse VS Code settings, too
$ crossnote build-wiki ~/cloned-notes --untrusted # no .crossnote of theirs is read, no file of a note from outside it or from the web, no remote image fetched
```

- Every note is the exact preview page the serve server renders, shown in a
  sandboxed (`allow-scripts`) iframe: diagrams, math, the sidebar TOC and
  zoom all work. Shared assets (the webview bundle, mermaid, themes, …) are
  stored once and inlined when a note is opened; local images **and remote
  `http(s)` images** (fetched once per build, capped at 8 MB with a 10 s
  timeout, best-effort; not from a directory that is not trusted — there
  they keep their addresses) are embedded as data URIs, so the file renders
  offline — CDN-hosted math assets still need the reader to be online.
- The wiki is read-only by construction — nothing in the file can write
  anywhere. Editing UI, code-chunk run buttons and task-list checkboxes are
  hidden or inert, note-to-note links resolve inside the file, external
  links open new tabs, and links to notes that are not part of the wiki
  explain so instead of navigating away. The graph view opens as a pane
  beside the active one and backlinks resolve from data embedded at export
  time — both work offline inside the file. Themes _can_ be changed from
  the preview's right-click menu — every stylesheet ships in the file and
  the selection persists in the browser's localStorage.
- Config resolution is the same as `serve`
  (`defaults ← VS Code settings with --vscode ← global crossnote config ←
<directory>/.crossnote`), per directory.
- The exported file carries no absolute paths of the machine it was built
  on — notes are keyed by root-relative paths (prefixed with the root's
  folder name when several roots are packed).
- The preview context menu (in `serve` and in the VS Code extension) has an
  **Export ▸ Wiki** item that builds the same file: the server writes it
  next to the notes as `crossnote-wiki.html` (never overwriting a previous
  export); the extension asks where to save it.

The file is a full snapshot — for very large note collections (thousands of
notes with big images) it can get large; the build reports its size and any
note that failed to render (failures are skipped, not fatal).

## markdown-yo (Experimental)

Crossnote supports an optional high-performance markdown renderer called [markdown-yo](https://github.com/shd101wyy/markdown-yo), written in the [Yo programming language](https://github.com/shd101wyy/Yo) and compiled to WebAssembly. When enabled, it replaces markdown-it for HTML rendering while markdown-it is still used for token-based operations (backlink extraction, note mention processing, etc.).

To enable it, set `markdownParser: 'markdown-yo'` in your notebook config.

### Performance

By default, crossnote uses the **WASM** build of markdown-yo. The WASM module is initialized once per notebook and reused for all subsequent renders. The table below shows steady-state render times (WASM module already loaded) measured on an x86_64 Linux machine, compared to the native binary invoked as a subprocess:

| Input Size | markdown-it | WASM (pre-init) | Native binary (spawn) |
| ---------- | ----------- | --------------- | --------------------- |
| 60 KB      | ~1.6 ms     | ~1 ms           | ~2 ms                 |
| 256 KB     | ~6.7 ms     | ~4 ms           | ~3 ms                 |
| 1 MB       | ~28.8 ms    | ~83 ms          | ~64 ms                |
| 18 MB      | ~722 ms     | ~344 ms         | ~246 ms               |

_WASM times are measured in-process with a pre-initialized renderer (typical crossnote usage). Native binary times include process spawn + stdin/stdout I/O overhead._

For very large files (≥1 MB), the native binary is ~1.3× faster than WASM because WASM's memory overhead grows with document size. For small files (<256 KB), WASM is comparable or slightly faster since there is no subprocess overhead.

### Native Binary

Pre-built binaries for Linux, macOS, and Windows are available at [github.com/shd101wyy/markdown-yo/releases](https://github.com/shd101wyy/markdown-yo/releases).

To use a native binary instead of WASM, set `markdownYoBinaryPath`:

```yaml
markdownParser: markdown-yo
markdownYoBinaryPath: /path/to/markdown-yo
```

Supports `$HOME` and `~` variable substitution. Every option crossnote gives the WASM module is passed to the binary as a flag, so the binary has to be markdown-yo 0.0.36 or newer: an older one takes a flag it does not know for a file name and fails.

### Supported Features

markdown-yo supports CommonMark, GFM tables, strikethrough, and these extensions: subscript, superscript, mark/highlight, math (with the configured delimiters), emoji shortcodes, wikilinks, CriticMarkup, abbreviations, definition lists, admonitions, callouts, footnotes, source maps, line breaks, HTML5 embeds, tags, `:::` fences, `{…}` attributes, embedded markdown and SVG data URIs. It is meant to render the HTML that crossnote's markdown-it setup renders: `test/markdown-yo-parity.test.ts` renders cases through `parseMD` with both parsers and expects the same.

## Development

1.  Clone this project.
2.  Run `pnpm install` from shell.
3.  Run `pnpm build:watch` to start the watch mode.
4.  Run `pnpm build` to build the project.

Or

If you already have [nix](https://nixos.org/download.html) and [direnv](https://direnv.net/) installed, simply cd to the project directory, then run `direnv allow` once.

## License

[University of Illinois/NCSA Open Source License](LICENSE.md)
