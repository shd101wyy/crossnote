# Agent Instructions for Crossnote

This file provides context for AI coding agents (GitHub Copilot, Claude, etc.) working in this repository.

## Project Overview

Crossnote is the core markdown rendering engine behind the **Markdown Preview Enhanced** VS Code extension. It parses, transforms, and renders markdown to HTML with support for diagrams, math, code chunks, presentations, and more.

## Architecture

- **`src/notebook/`** — Notebook config, markdown-it initialization, and note management
- **`src/markdown-engine/`** — Core rendering pipeline: `parseMD` transforms markdown → HTML via markdown-it, then enhances with cheerio
- **`src/custom-markdown-it-features/`** — markdown-it plugins (math, emoji, wiki links, widgets, etc.)
- **`src/render-enhancers/`** — Post-render HTML transformations via cheerio (diagrams, code chunks, math, images)
- **`src/renderers/`** — Diagram renderer modules (mermaid, tikz, wavedrom, etc.)
- **`src/webview/`** — React-based preview UI rendered in a VS Code webview (browser context)
- **`src/converters/`** — Export to PDF, ebook, pandoc, etc.

## Key Conventions

### Code Style

- **Single quotes** everywhere (Prettier-enforced)
- **Import order**: Node.js builtins → third-party → relative (alphabetical within groups)
- **Naming**: `camelCase` for functions/variables, `PascalCase` for classes/components/types
- **TypeScript**: `strict: true`, `noUnusedLocals: true` — no `any` types without an ESLint disable comment explaining why

### Testing

- Use **Jest** with `describe`/`test` blocks
- Tests live in `test/` mirroring the `src/` structure
- Data-driven tests use `.expect.md` files in `test/markdown/test-files/`
- Run tests: `pnpm test`

### Build & Lint

- Package manager: **pnpm** (not npm or yarn)
- Dev environment: **use the nix shell** — `shell.nix` provides node and pnpm. If direnv isn't active, prefix commands with `nix develop -c` (e.g. `nix develop -c pnpm check`). Do **not** fall back to `corepack pnpm` or install global pnpm wrappers; the corepack shim invokes `pnpm` differently and is not the supported path here.
- **Node.js is pinned to 18** — the VS Code extension host runs Node 18, which lacks newer globals such as `File`; see [Runtime Support](#runtime-support-nodejs--vs-code) below for the version mapping and the cheerio/engines decisions. The dev shell pins `nodejs_18` via a nixpkgs-24.11 import (the rolling channel dropped Node 18), and all GitHub workflows install the version in [`.tool-versions`](.tool-versions) — keep the two on the same major version. Do not run the suite on Node 20+ and call it green. Dev tooling must stay Node-18-clean too: `lint-staged` is held at 15.x because 16.x requires Node ≥ 20.17 and crashes the pre-commit hook with `SyntaxError: Invalid regular expression flags` (the `/v` RegExp flag is Node 20+).
- Build: `pnpm build` (esbuild + TypeScript declarations)
- Lint: `pnpm check` (ESLint + Prettier + tsc)
- Fix: `pnpm fix` (auto-fix ESLint + Prettier)
- Always run `pnpm check && pnpm test` before committing

### Runtime Support (Node.js / VS Code)

The extension host of the VS Code versions Markdown Preview Enhanced supports runs Node 18, and crossnote must stay loadable there. Verified mapping (VS Code `package.json` pinned Electron versions + the Electron releases dataset, checked 2026-09):

| VS Code     | Electron | Extension-host Node      |
| ----------- | -------- | ------------------------ |
| ≤ 1.81      | 22.x     | 16.17.1                  |
| 1.82 – 1.85 | 25.x     | 18.15.0                  |
| 1.86 – 1.87 | 27.x     | 18.17.1                  |
| newer       | 28.x+    | ≥ 18.18, later 20.x/22.x |

Decisions made after [#493](https://github.com/shd101wyy/crossnote/issues/493) / [#494](https://github.com/shd101wyy/crossnote/pull/494), each verified on the exact Node runtimes above:

- **cheerio is pinned to exactly `1.0.0`** — never widen it back to a `^` range. It is the newest cheerio that loads on Node 18: 1.1+ pulls undici 7 (requires Node ≥ 20.18) and crashes extension activation with `ReferenceError: File is not defined`. cheerio 1.0.0 was verified working on Node 18.15.0 and 18.17.1, and shipped without activation reports from extension 0.8.20 (2025-03) until the yarn→pnpm migration (extension 0.8.32, 2026-08-31) let the old `^1.0.0-rc.12` range float to 1.2.0.
- **`1.0.0-rc.12` was considered and rejected** — its only extra reach is Node 16 (VS Code ≤ 1.81), which crossnote has never claimed (`engines.node >= 18`) and which cheerio 1.0.0 itself cannot serve (`ReadableStream is not defined` on Node 16).
- **The supported `engines.vscode` floor (in vscode-markdown-preview-enhanced) is `^1.82.0`** — the first VS Code whose extension host runs Node 18 (Electron 25 → Node 18.15.0). VS Code 1.82–1.85 sit below cheerio's declared floor (Node 18.17) but are verified working, and the full crossnote test suite passes on Node 18.15.0.
- Node globals newer than 18 (`File`, …) must not be assumed; `test/runtime-compat.test.ts` guards this. **sharp is held to the 0.34.x line** (`^0.34.3`): sharp 0.35's prebuilt platform packages (`@img/sharp-*`) declare Node ≥ 20.9, and installers skip engines-incompatible optional dependencies — so a fresh install on Node 18 produces a sharp with no platform binaries that fails at import with `Could not load the "sharp" module`. 0.34 is the newest line whose prebuilds declare `^18.17.0`. (0.35 appeared to work on Node 18 only because a warm `node_modules` had been installed under a newer Node — verify such things with fresh installs, not warm ones.)
- **`markdown-it` and `linkify-it` are pinned to exact versions too** (15.1.1 and 6.1.2). `src/custom-markdown-it-features/linkify.ts` subclasses linkify-it's `REBuilder`, whose methods are not a stable API: 6.1.2 renamed one and finds a host without its scheme another way, and markdown-it 15.1.0 froze `md.utils` (#705, #704). A consumer's `npm install crossnote` takes the versions as declared, so a `^` range would let a new minor break every `Notebook.init` of a fresh install. To move them: port the overrides to the new `REBuilder`, run `test/linkify.test.ts` against both versions, compare `parseMD` over a corpus, and check a fresh install on Node 18.15.0.

## Release Process

Releases are automated via [`.github/workflows/release.yml`](.github/workflows/release.yml), triggered manually (**workflow_dispatch**) with a `bump` level of `patch` / `minor` / `major` / `prerelease`. Do **not** bump `package.json` or cut tags by hand.

What the workflow does, in order:

1. Runs `pnpm check`, `pnpm test`, `pnpm build`
2. Bumps `package.json` (`npm version <level>`)
3. Rewrites `CHANGELOG.md`: renames `## [Unreleased]` to `## [X.Y.Z] - <today>` and prepends a fresh empty `## [Unreleased]` section — **write changelog entries under `[Unreleased]` before dispatching a release**
   - **Crediting contributors**: every entry that references a PR must credit its author (e.g. `([#455](…) by @author)`); for entries that reference an issue report, use `Reported by @author`.
   - **One entry per change, kept short**: an entry is a bold lead that says what changed, a sentence or two on what was wrong and what is different now (a behavior change a user has to know about included), and its links — how something was found, verified or implemented belongs in the pull request. A PR that continues a change that is still under `[Unreleased]` extends that change's entry instead of adding one, and its entry is written once the PR is open, with its number. Before dispatching a release, go through `[Unreleased]` and fold what describes one change into one entry — two steps of one dependency upgrade become one entry from the version of the previous release to the newest, a fix and its follow-up become one — keeping every link and credit of the entries folded.
4. Publishes to npm (`prerelease` bumps go to the `next` dist-tag, never `latest`)
5. Commits the bump, tags it, pushes the `release/vX.Y.Z` branch + tag (no direct push to `master` — it is branch-protected and deprecated), creates the GitHub Release from the tag with the changelog entry
6. Opens a `release/vX.Y.Z` → `develop` PR, approves it via the `RELEASE_TOKEN` secret, and auto-merges it

### Branch protection on `develop`

- Classic branch protection: requires a PR + **1 approving review** before merging; admins (the maintainer) may merge without waiting via "Merge without waiting for requirements"
- No force pushes or deletions; conversation resolution required
- The release PR satisfies the review requirement through the `RELEASE_TOKEN` secret — a fine-grained PAT of the maintainer (Contents + Pull requests: read/write on this repo only). If the token expires, the release PR will stall at the approval step; rotate it and re-run the failed job.

### Notes

- Releases run their own full check/test/build inside the release workflow; workflow pushes use the default `GITHUB_TOKEN`, which does not re-trigger push-based workflows (no recursion)

## Security Requirements

This project processes untrusted markdown content that may contain malicious HTML. **All HTML output must be sanitized before DOM insertion.**

Only the embedding host may supply `securityPolicy.additionalLinkSchemes` to `Notebook.init`.
Keep note content and workspace settings out of this list.
The host must validate the final URI before opening it.

### Server-side (Node.js context)

- HTML rendered by `md.render()` in `parseMD` is sanitized via `sanitizeRenderedHTML()` in `src/markdown-engine/sanitize.ts`
- Uses cheerio (already loaded for post-processing) to strip dangerous elements/attributes
- **Never bypass this sanitization** — it covers all output paths (preview, export, etc.)
- All render enhancers must run **before** `sanitizeRenderedHTML($)` in `parseMD`
- Nothing may be written into the rendered HTML after that pass without being sanitized: `parseSlides` writes the attributes of the slides (`<!-- slide … -->`) and of list items (`<!-- .element: … -->`) afterwards and therefore calls `sanitizeRenderedHTML($)` again on the markup it builds, and judges the addresses of it as the page before was judged (`leaveNoAddressFromOutside`); the sidebar table of contents, built from the headings of the note, goes through `sanitizeStableHTML()`; the `onDidParseMarkdown` of a notebook's `parser.js` runs after the sanitizer, so what it changes goes through `sanitizeStableHTML()` too. Follow the same pattern when adding post-pass markup
- **The browser reads the page once more than the sanitizer.** An HTML export is opened as a document and the preview is written into an element, and in MathML and SVG that reading can differ from cheerio's: text the sanitizer saw can be an element with an event handler in the browser (a "mutation"). So the last tree of a page is handed over through `settledHTML($, html)` — `parseMD` for a document, `parseSlides` for a presentation — which reads and sanitizes the page again where a browser can read it differently: where it has MathML or SVG _and_ an element whose text is taken as it is written (`style`, `script`, `iframe`, …) with a `<` in that text (`canBeReadDifferently`). Markup that a script of the page writes back into the page as HTML — reveal.js's `data-notes` — goes through `sanitizeStableHTML()` inside `sanitizeRenderedHTML`. Do the same for any new path that returns rendered HTML
- Configuration values do not pass through the sanitizer either: whatever a template takes from one is escaped for where it is written — `escape()` in HTML text and attribute values (a URL host in an attribute too), `jsonForScript()` inside a `<script>` (a `</script>` in a value ends the script, quoted or not), `cssForStyle()` in the text of a `<style>` element (a `</style>` in a value ends the element)
- Front matter is note content too, and it does not pass through the sanitizer: whatever a template takes from it is escaped for where it is written — `escape()` in HTML text and attribute values, `jsonForScript()` inside a `<script>` (a `</script>` in a value ends the script, quoted or not)
- The notebook's `head.html` include is workspace content too, and it is written into every `<head>`: `resolvePathsInHeader` sanitizes it with `sanitizeRenderedHTML`, keeping only the scripts the host explicitly allowed (`previewScriptsEnabled`; file-based, inside the notebook or a trusted root)
- The workspace's `.crossnote/config.js` is workspace content too: it is evaluated in a sandbox, and the keys that would let it run code or load script are taken out of its result (`SECURITY_SENSITIVE_CONFIG_KEYS` in `src/notebook/config-helper.ts`). A key that names a program, the arguments of one, the source of a script — or a value that makes a program run a file, as a pandoc format that names a Lua reader (`pandocMarkdownFlavor` is pandoc's `--from`) — belongs on that list; a note decides when `d2`, PlantUML and pandoc run. A configuration object handed to a library's loader is a route of its own: MathJax fetches a component from where its configuration says, so `mathjaxConfig` keeps only what chooses how math is drawn (`mathJaxConfigOfAConfigFile` in `src/markdown-engine/mathjax-config.ts`)

- A host that knows the user does not vouch for the files of a notebook — VS Code for a workspace in Restricted Mode — passes `trusted: false` to `Notebook.init`, and sets `trusted` again when that changes while the notebook is open. It is host-only, like `previewScriptsEnabled`, never part of `NotebookConfig`. While it is `false`, the notebook's own `.crossnote` directory is not loaded (neither read nor created), and a note gets no file of the user's from outside the notebook: an `@import`, an embed or an image import whose target is on the user's disk and does not resolve inside the notebook (symlinks resolved) is refused where it stands, before anything is read, and nothing is fetched from the web for it either: a Markdown `@import` of an `http://` or `https://` address is refused alike — the engine would request the address a note names, the machine's own included — while an image of the web is left for the browser to load; no `.less` file is compiled, as Less follows the imports of the file itself; no address of a local file from outside is left in the page: an image's `src` or `srcset` and the background of a slide are judged where they are resolved, and everything else is judged once more on the page as it stands last (`src/render-enhancers/untrusted-addresses.ts`: before the sanitizer in `parseMD`, and again in `parseSlides` for the attributes of the slides and of list items) — the `src` of an iframe or a video, a stylesheet link, a style whose CSS is read as a browser reads it, strings, comments and escapes included, the text of a `noscript`, what reveal.js loads for a slide late or writes into the speaker view — while a link is left alone. No file is given to a browser to read on in, as what it names inside is judged nowhere: a frame shows no file, only a page of the web, and a stylesheet — a `link` or an `@import` — is applied from the web alone, for a browser reads the addresses of a `data:` one against the page; a resource, an image, a video or a font, points no further and is left alone. Every address is judged as the page wrote it and as a browser reads it (`file:`, a path written after a space, a backslash taken for a slash), and one left as written is read against the page too, where a leading `/` is the root of the file system (`mayLoadFile`, `mayKeepAddress` and `namesALocalFile` in `src/markdown-engine/index.ts`); a Vega spec reads no data file from outside, and no address of an image of its SVG is left in it, as an export draws the SVG into a PNG by no enhancer of a page; an interactive diagram is drawn by crossnote, not by the page, which reads what the spec names; d2 and the PlantUML jar do not run, as they read whatever a diagram names — a jar task a directory keeps from a render before is stopped, the renders waiting for it answered; an export reads no image from outside into a page, whatever page reaches it, and an eBook follows no link of its table of contents out of the notebook and takes no cover from outside; preview scripts stay off whatever the host said; and no code chunk runs, whatever `enableScriptExecution` says. An export, asked for or begun by a save, writes no file of its own outside the notebook either: the file of the note, which a link inside the notebook may lead out of, a path that the note or a setting names, each image written into the folder of images and the `_output.yaml` a pandoc export reads are judged before anything is written, and the export says where it did not write — the arguments a note gives pandoc or ebook-convert on an export asked for are the note's own. When trust is taken back while the notebook is open, its configuration is what the host handed over — a host that hands over what a `.crossnote` directory says hands it over again without it, or opens the notebook again —, its parser is made anew, and its engines forget what they read and drew; once trust is granted, the host hands its configuration over again. One predicate and one message serve every refusal (`isOutsideUntrustedNotebook` and `untrustedNotebookRefusal` in `src/lib/paths.ts`). A new way for a note to name a local file — one the engine reads, one it writes into a page for a browser to load, or one it hands to a renderer that reads — goes through the same check, and what a page keeps as it was written is judged on the page as it stands last: an enhancer that writes an address into the page afterwards leaves it unjudged. A file of the notebook is handed to a browser as a resource alone, never as a document or a stylesheet: what that file names inside is judged nowhere, and a page of the web can name no file of the disk, which a `data:` address can; a renderer that reads what a diagram names, with nothing checking where, is not run while the notebook is not trusted. A notebook that is trusted — every notebook until a host passes `false` — reads from outside as before. The check and the read are two steps: a file swapped for a link between them would be read, which takes a program of the repository's, and none runs for a note while the notebook is not trusted

### Client-side (webview/browser context)

- All `innerHTML` assignments use `sanitizeHtml()` from `src/webview/lib/sanitize.ts` (DOMPurify wrapper)
- **Never use `innerHTML = unsanitizedString`** or `dangerouslySetInnerHTML={{ __html: unsanitizedString }}`
- Third-party SVG output (mermaid, wavedrom, tikz) must also be sanitized before DOM insertion

### What the sanitizer strips

- `<script>`, `<object>`, `<embed>`, `<applet>` tags
- All `on*` event handler attributes
- `javascript:`, `vbscript:`, `data:text/html` URLs, read as a browser reads an address — a tab or a newline in a scheme is left out. A backslash is a slash only where a file is named (`addressAsAPath`), not in a scheme: `data:text\html,` stays
- The `srcset`, `imagesrcset`, `poster` and `ping` attributes when an address in them has such a scheme — every address of a `srcset`, of an `imagesrcset` and of a `ping` is read; a comma ends the descriptor of a candidate, as it does for a browser (`hasDangerousAddress` in `src/lib/dangerous-urls.ts`)
- `srcdoc` on iframes; forces `sandbox=""` on all iframes
- A `<base>` with an address and a `<meta http-equiv="refresh">` — neither runs script, both send the page to another address (a `<base>` with a `target` only stays)
- The address of a `<use>` element unless it is a fragment of the page (`#…`): the file it names was never sanitized
- An SVG `animate`/`set` of an address (`href`, `xlink:href`, `src`, … — any attribute of one address): it would give the element its address after the sanitizer has looked at it
- A `plaintext` element, kept as the text of a `pre` element: it has no end tag, and a second reading of the page would make it swallow all that follows

## Important Context

- `markdown-it` is configured with `html: true` (intentional — users need raw HTML in markdown)
- `enableScriptExecution` controls code chunk execution, **not** HTML sanitization — and it is the only thing that lets a note run a program: a note's `pandoc_args`, the pandoc export a save starts, LaTeX, the JavaScript files it imports. It guards the one way a note can still say where a file is written too: the `args` of the eBook export a save starts (`--debug-pipeline` writes files where it is told). Every other way is closed, whatever the switch: the file of an export is the file of the note — its type is a plain name (`assertFileType`), and the `path` of a Chrome export is not read from the note. What a note still names — where the markdown and the pandoc export write (`markdown: path`, `output: path`), the folder of their images and each image in it, the `_output.yaml` they read — a notebook that is not trusted keeps inside itself: every export judges each of those files before anything is written (`assertExportMayWrite` and `assertExportMayFill` in `src/lib/paths.ts`; a page of a PDF imported into a preview is kept in a folder of crossnote's own and is not judged); the arguments a note gives pandoc or ebook-convert on an export asked for are still the note's. Less is compiled through `renderLess` in `src/lib/render-less.ts` alone, with a Less of its own whose loader of plugins refuses: `@plugin` makes Less load a Node module and run it, and a note chooses which `.less` file is compiled — Less parses every sheet a compiled one imports anew, so a parser option is not where that is stopped
- The webview build (`build.js` → `webviewConfig`) bundles all deps for `platform: 'browser'`
- The library build marks all `package.json` dependencies as `external`
- After making changes, run `pnpm build` so the downstream `vscode-markdown-preview-enhanced` repo can pick up the updated `out/` artifacts via `yarn add ../crossnote`

## Adding a New Diagram Renderer

1. Create `src/renderers/<name>.ts` with a `render<Name>()` export
2. Add a case in `src/render-enhancers/fenced-diagrams.ts`
3. Add tests in `test/<name>.test.ts`
4. Document options in CHANGELOG.md under `[Unreleased]`

## Updating Mermaid

`dependencies/mermaid/mermaid.min.js` is mermaid's **official dist bundle downloaded from jsDelivr** (`https://cdn.jsdelivr.net/npm/mermaid@<version>/dist/mermaid.min.js`) — never re-bundle mermaid locally with esbuild. Run `pnpm add mermaid@<version>` then `node scripts/update-mermaid-bundle.mjs`, keep the CDN fallback URL in `src/markdown-engine/index.ts` on the same version, and update `dependencies/README.md` + `CHANGELOG.md`. See "Updating the vendored mermaid bundle" in `dependencies/README.md` for the full checklist.

## TikZ Renderer Notes

The TikZ renderer (`src/renderers/tikz.ts`) uses `node-tikzjax` which requires:

- WASM data files (`tex.wasm.gz`, `core.dump.gz`, `tex_files.tar.gz`) present adjacent to the bundle
- `jsdom`'s `xhr-sync-worker.js` resolvable at load time (used by node-tikzjax's DOM manipulation layer)

In development with vscode-markdown-preview-enhanced, `build.js` handles copying these files. If adding new native dependencies with similar WASM or file-path requirements, follow the same pattern in vscode-mpe's `build.js`.

Base TeX packages (`amsmath`, `amssymb`, `amsfonts`, `amstext`, `array`) are loaded for every TikZ render. Specialized packages (`tikz-cd`, `pgfplots`, `circuitikz`, `chemfig`, `tikz-3dplot`) are auto-detected from the source code. Users can override via the `texPackages` fence attribute.
