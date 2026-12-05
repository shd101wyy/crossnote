# Untrusted notebooks — the `trusted` flag of `Notebook.init`

Status: **in progress**

## Goal

Let a host say that the user does not vouch for the files of a notebook, as VS
Code does for a workspace in Restricted Mode (`workspace.isTrusted`), and make
that notebook safe to preview: the notebook's own `.crossnote` directory is not
loaded, and a note imports nothing from outside the notebook.

## Why

vscode-markdown-preview-enhanced is disabled in a workspace that is not
trusted (vscode-mpe#2498), because it declares no
`capabilities.untrustedWorkspaces`. Enabling it there (vscode-mpe#2497) turns
on everything a preview does for a repository nobody vouched for. The engine
already treats a note's front matter and every `.crossnote/config.js` as
untrusted content (#642, #644, #646, #647), whatever the host knows about
trust. Two things were still open when this was taken up on 2026-12-05, found
with the real engine, `enableScriptExecution` off and `isForPreview: true`:

- **A note reads files from outside its notebook.** `@import "../secret.txt"`,
  `@import "file:///…/secret.txt"` and `![[../secret.txt]]` put the file's
  content in the page (`loadFile` in `src/markdown-engine/transformer.ts`
  reads what the import names; `absoluteImportPath` accepts a `file://` URL; a
  plain absolute path is taken as relative to the notebook and a leading `/`
  as its root). An inline `![[…]]` embed goes the same way
  (`src/render-enhancers/embedded-wikilinks.ts`). What is in a page is not only
  shown: an import can be made a diagram (`as="…"`), and a diagram goes to the
  server the configuration names (`plantumlServer` and the like — a `window`
  setting that #2497 did not restrict, and not on crossnote's strip list).

In a workspace the user trusts, importing from outside the notebook is a
feature and what the configuration names is the user's choice. In Restricted
Mode both would be the repository's.

## What was checked

- `Notebook.init` → `initConfig` is the only reader of a notebook's
  `.crossnote` directory in crossnote (`loadConfigsInDirectory`: `config.js`,
  `parser.js`, `style.less`, `head.html`; it also writes templates into the
  directory).
- File reads that a note can steer in the preview path: `loadFile` (every
  `@import` and `![[…]]` on a line of its own, images, PDF, less, csv) and the
  inline embed enhancer. The embedded image and SVG enhancers run for an export
  that asks to embed (`embedLocalImages`, `embedSVG`), which the user starts.
  `@import "*.js"` was already confined to the notebook
  (`generateJSAndCssFilesForPreview`). A code chunk's `modifySource` is behind
  `enableScriptExecution`.
- `isPathInsideDirectory` (`src/markdown-engine/index.ts`, module-private)
  resolves symlinks on both sides and is what the script roots are checked
  with.

## Design

- `NotebookConstructorArgs.trusted?: boolean`, default `true` — host-only, like
  `securityPolicy` and `previewScriptsEnabled`, never part of `NotebookConfig`.
  The notebook keeps it as `notebook.trusted`.
- Not trusted: `initConfig` does not call `loadConfigsInDirectory` for the
  notebook's `.crossnote` directory, so nothing of it is read and no template
  is written there. The configuration the host passes is all there is; the
  host's own user-scope configuration is the host's to load, as now.
- Not trusted: an import whose target is not an `http(s)` address and does not
  resolve inside the notebook directory (symlinks resolved) is refused with an
  error where it stands — every kind of import, images included — and so is an
  inline embed.
- `isPathInsideDirectory` moves to `src/lib/paths.ts`; the engine and the
  transformer share it.
- Nothing changes for a notebook that is trusted, which is every notebook of
  every host until one passes `false`. Whether a repository's `config.js`
  should name a diagram server in a trusted workspace stays the open question
  of #656.

## Milestones

- [x] M0 — this plan.
- [ ] M1 — crossnote: the flag; `.crossnote` not loaded. Tests.
- [ ] M2 — crossnote: imports and embeds confined. Tests, each seen failing
      without its fix.
- [ ] M3 — `AGENTS.md`, `CHANGELOG.md`; pull request; independent review;
      merge.
- [ ] M4 — a crossnote release.
- [ ] M5 — vscode-mpe, replacing #2497 after a rebase: `trusted` passed from
      `workspace.isTrusted`; the diagram-server and image-upload settings on
      `restrictedConfigurations`; `enableScriptExecution` off when the
      workspace is not trusted, whatever the user's default; notebooks built
      again when trust is granted; checked with an installed extension.

## Review

_(filled in at M3)_
