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
  (`src/render-enhancers/embedded-wikilinks.ts`). What a page holds is not only
  shown: it is handed to the renderers and exporters the configuration names.

In a workspace the user trusts, importing from outside the notebook is a
feature. In Restricted Mode it would be the repository's to decide.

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
  The notebook keeps it as `notebook.trusted`, which a host that learns of
  trust while the notebook is open sets again.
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
- [x] M1 — crossnote: the flag; `.crossnote` not loaded. Tests.
- [x] M2 — crossnote: imports and embeds confined. Tests, each seen failing
      without its fix.
- [ ] M3 — `AGENTS.md`, `CHANGELOG.md`; pull request; independent review;
      merge. (docs written; review pending)
- [ ] M4 — a crossnote release.
- [ ] M5 — vscode-mpe, replacing #2497 after a rebase: `trusted` passed from
      `workspace.isTrusted`; the diagram-server and image-upload settings on
      `restrictedConfigurations`; `enableScriptExecution` off when the
      workspace is not trusted, whatever the user's default; the workspace's
      `.crossnote` not loaded by the extension either; notebooks told when
      trust is granted; checked with an installed extension.

## Review

_(filled in at M3)_

## Found while implementing

- The eight confinement tests were red before their fix, the trusted control
  green: the outside file was in the page, its image was linked, and a diagram
  of it was POSTed to the server.
- `isPathInsideDirectory` had two faults its own tests showed once it moved:
  a file of the directory whose name begins with two dots (`..drafts.md`) was
  taken for outside, and a path that does not exist was compared as written
  against a resolved directory, so a directory reached through a link took its
  own missing files for outside ones.
- Five mutants of the fix are killed by the tests meant for them; one survived
  first — nothing pinned that a trusted notebook still embeds from outside in
  a line of text — and has its control test now.
- The flag was read-only at first ("recreate the notebook to change it").
  VS Code grants trust to a workspace without restarting its extensions, so
  the extension would have had to throw away every notebook and its note
  index to pick that up; the flag has a setter instead. What the notebook's
  `.crossnote` directory says is still read when the notebook is initialized,
  and not again — the extension loads that directory itself and hands it over
  in `updateConfig`, as it does for every other configuration change.
