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
- The review found what that list missed. A `.less` file is compiled by Less,
  which follows the file's own `@import`s and, where a sheet says `@plugin`,
  loads a module. An inline `![[x.png]]` becomes an image before the check,
  and an image, a `srcset` and the background of a slide are resolved to
  absolute local paths. A Vega spec loads the data file it names. d2 and the
  PlantUML jar read what a diagram names, relative to the note. `@import
"x.js"` runs in the webview when preview scripts are on. Each was seen with
  the real engine, `enableScriptExecution` off, `isForPreview: true`, before
  it was closed.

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
  transformer share it. With it come the one predicate of every refusal
  (`isOutsideUntrustedNotebook`) and the one message
  (`untrustedNotebookRefusal`).
- Not trusted: no `.less` file is compiled, from inside or outside the
  notebook — Less would follow the imports of the file itself. (`@plugin`,
  which let any notebook's note run a program, is closed for every notebook
  in #674.)
- Not trusted: an image whose source is a local file outside the notebook is
  left without its source — `src`, the candidates of a `srcset`, the
  background of a slide, an inline `![[x.png]]` turned into an image. A link
  is left alone: following it is the user's own doing.
- Not trusted: Vega's file loader refuses a file outside the notebook, in the
  preview and in an export. d2 and the PlantUML jar do not run: they read
  whatever a diagram names, and nothing checks where. A PlantUML server is
  used as before.
- Not trusted: `previewScriptsEnabled` reads `false`, whatever the host set.
- Not trusted: `enableScriptExecution` reads `false` in the notebook's
  configuration, whatever the host passed — the host is not relied on to
  turn it off itself. Once trust is granted the host hands its
  configuration over again (`updateConfig`).
- Nothing changes for a notebook that is trusted, which is every notebook of
  every host until one passes `false`. Whether a repository's `config.js`
  should name a diagram server in a trusted workspace stays the open question
  of #656.
- The check and the read are two steps. A file swapped for a link between
  them would be read — that takes a program of the repository's, and none
  runs for a note while the notebook is not trusted.

## Milestones

- [x] M0 — this plan.
- [x] M1 — crossnote: the flag; `.crossnote` not loaded. Tests.
- [x] M2 — crossnote: imports and embeds confined. Tests, each seen failing
      without its fix.
- [ ] M3 — `AGENTS.md`, `CHANGELOG.md`; pull request; independent review;
      merge. (first review: changes requested, see below; the changes are
      made, the second review is pending)
- [ ] M4 — a crossnote release.
- [ ] M5 — vscode-mpe, replacing #2497 after a rebase: `trusted` passed from
      `workspace.isTrusted`; the diagram-server and image-upload settings on
      `restrictedConfigurations`; `enableScriptExecution` off when the
      workspace is not trusted, whatever the user's default; the workspace's
      `.crossnote` not loaded by the extension either; notebooks told when
      trust is granted; checked with an installed extension. (written and
      tested with stubs; it waits for M4, since it pins the released crossnote)

## Review

The first review of the pull request asked for changes. Every finding was
reproduced with the real engine before anything was changed, and each is
closed by a test that fails without its fix:

- **A `.less` file was not confined.** A notebook-local `.less` with
  `@import (inline) "../secret.txt"` put the outside file in the page, and
  `@plugin "plugin.js"` ran Node code — in a trusted notebook too. No
  `.less` file is compiled for a notebook that is not trusted; `@plugin` is
  disabled for every notebook in #674.
- **An inline `![[../x.png]]` was never checked**: it is turned into an
  image before the embed check runs. An image from outside is left without
  its source now, whatever wrote it.
- **`![](../x.png)`, raw `<img src>`, `srcset` and a slide background**
  were resolved to absolute `file://` paths outside the notebook. The engine
  does not read them, but a host that loads `file://` would; they are dropped
  now. An export of such a notebook no longer embeds them either.
- **A Vega-Lite `data.url`** read a CSV from outside the notebook into the
  diagram. Vega's file loader is guarded, in the preview and in an export.
- **d2 and the PlantUML jar** (unverified by the review) read what a
  diagram names, relative to the note, with nothing checking where: they do
  not run for a notebook that is not trusted. Whether a TikZ diagram can
  name a file of the host's was not checked.
- **`previewScriptsEnabled` was independent of `trusted`**: it reads `false`
  now while the notebook is not trusted, whatever the host set.
- **VS Code takes trust back without reloading the window too** (seen in
  1.149: "Don't Trust" reloads nothing, and the API has an event for the
  grant only). A notebook that was open while trusted kept the workspace's
  configuration, `enableScriptExecution` included. The notebook turns script
  execution off itself now, whatever a host passes later, and the extension
  opens its notebooks again when it sees trust gone (M5). Checked after, in
  real VS Code and in the workbench's own bundle: VS Code stops and starts
  the extension hosts when trust is taken back, so its own notebooks start
  over — the extension's part is for a host that keeps them running. A
  grant restarts nothing: that is the change the extension has to apply
  itself.
- The refusal message was written twice; it comes from one function now. The
  check and the read are two steps (TOCTOU): documented, not closed. The
  VS Code host loads the workspace's `.crossnote` itself: M5 makes it skip
  that while the workspace is not trusted.

## The second review

Two reviewers looked at `927fa87e` — one for correctness, one for security —
and both asked for changes. Every finding is closed by a test that fails
without its fix:

- **`file://` was never taken for a path.** It is on the whitelist of the
  protocols, so the engine handed it to the host as it was: an image, a
  `srcset` candidate and a slide background by a `file://` address passed
  every check, and the HTML export read the file and embedded its bytes —
  from a save, with `export_on_save: html` and `html.embed_local_images`.
  `mayLoadFile` reads a `file:` address as the path it is now.
- **Wider than `file://`** (a probe of what the page keeps): a browser reads
  an address with less in it than the page wrote. `file:/…` with one slash
  and `file://localhost/…` stayed in the page as written; so did, in an
  export that keeps relative paths, ` ../outside.png`, `fi\nle:///…` and
  `..\outside.png` on a Mac. The address is judged as the page wrote it and
  as a browser reads it (`addressAsBrowserReads`, which the sanitizer's
  scheme check uses too).
- **Nothing else in the page was looked at.** An iframe, a video, a poster, a
  stylesheet link, an image of an SVG, what a link preloads and a style kept
  any address. They are held to what an image is now: none names a local file
  from outside the notebook. A style is judged by its `url()` addresses and,
  where it takes one by a bare word (`@import`, `image-set(…)`), by every word
  of it; one that names a file from outside is taken out whole. A link is
  left alone, as before.
- **The two readers of an export** (`embedded-local-images`,
  `embedded-svgs`) read a file by its address with no check of their own.
  They refuse one from outside the notebook themselves, whatever page reaches
  them.
- **The eBook read any file a link of its table of contents named**, and gave
  calibre a cover from anywhere. The first is refused where it stands and the
  second is left out, for a notebook that is not trusted.
- **The PlantUML jar was used after trust was gone.** The task of a directory
  is kept from one render to the next and was checked only when it was made:
  a jar task made while trusted — or by another notebook of the same
  directory in the process — drew every diagram after, `!include` and all. A
  task is used only while it is the one the configuration asks for and the
  notebook is trusted, and the one dropped is stopped. That closes a second
  fault: a server configured after the jar was used was never used.
- **An interactive Vega diagram** was handed to the page verbatim, and the
  page reads what the spec names with nothing to check. It is drawn by
  crossnote for a notebook that is not trusted, where the loader is guarded.
- **The configuration of the time before stayed**: after `trusted = false` a
  notebook kept the hooks of its `parser.js`, its stylesheet and its header.
  The configuration is what the host handed over alone again now.

Trusted behaviour is unchanged. The sweep runs only when the engine hands a
predicate over, which it does not for a trusted notebook: a first version
applied its rules to every notebook, which a control test caught.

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
- The setter only set the flag. A notebook opened while trusted kept the
  configuration it was handed — `enableScriptExecution` on — and what its
  engines had cached, so a code chunk still ran after the host took trust
  back, and the output and the diagrams of the time before stayed on the
  page. From the moment the host sets `trusted` to `false`, script execution
  is off and the engines forget what they read and drew. Real VS Code hid
  it: it stops and starts its extension hosts when trust is taken back, so
  its notebooks start over.
- Checked in real VS Code 1.149, with the extension installed and workspace
  trust enabled: a grant in place applies the workspace's configuration with
  no reload of the window and no restart of the extension hosts (VS Code's
  trust transition participant only evaluates extension enablement again),
  and taking trust back stops and starts the extension hosts, again with no
  reload. One check failed after a grant in place: a PlantUML diagram kept
  going to the server the task of its directory had been made for. That task
  is made anew when the configured server changes now
  (`test/plantuml-server.test.ts`).
- The first rule for a style dropped every style with an `@import`, an
  `image-set(…)` or an `attr(…)`, whatever it named; a control test showed it
  would take the stylesheet of a repository that imports a web font. Its
  addresses are judged one by one now — only `attr(… url)`, and a `file:` left
  in a form that is not read, are refused as they are.
- An empty address resolved to the notebook's directory, which is not inside
  it: `<iframe src="">` and a style ending in a newline were refused. Nothing
  is named by an empty address.
- A test that writes a stylesheet on several lines meets crossnote's own
  import syntax: a line that begins with `@import "…"` is an import.
