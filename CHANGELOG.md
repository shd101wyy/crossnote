# Changelog

Please visit https://github.com/shd101wyy/vscode-markdown-preview-enhanced/releases for the more changelog

## [Unreleased]

### Added

- **Editors can locate wikilinks in Markdown source** — `parseWikilinks` returns the positions of links and unfinished openers in prose, leaving examples in code alone ([#732](https://github.com/shd101wyy/crossnote/pull/732) by @xftxyz2001).

### Improvements

- **Preview and inline diff usability improvements (`enhancedSelectionStyle`, `reportPreviewSelection`, programmatic reveal/selection, viewport position queries)** — adds opt-in `WebviewConfig.enhancedSelectionStyle` (default `false`) to blend the selection tint with inline diff background colors and draw merged frames around selected blocks, opt-in `WebviewConfig.reportPreviewSelection` (default `false`) for diff-aware `previewSelectionChanged`, keyboard-focus `previewFocusChanged`, and post-render `previewRendered` reporting independent of `clickToRevealSource`, programmatic `revealAndSelectPosition` / `clearPreviewSelection` across modified and removed diff sides (with a zero-layout-shift `(blank)` overlay when selecting unrendered blank-only ranges), selection preservation (or stale-selection clearing) across `updateHtml` re-renders, plain-click clearing of mirrored editor selection highlights, and viewport-aware `requestViewportSourcePosition` / `openExternalEditor` positioning ([#733](https://github.com/shd101wyy/crossnote/pull/733) by @tallavi).
- **`@shd101wyy/markdown-yo` updated from 0.0.38 to 0.0.39** — the JS API is unchanged. Upstream reads a file's size as a 64-bit integer — the native binary's own file reading, which the WASM path a preview renders through does not do — and wraps every raw operation in `unsafe(…)`. What a note renders is the same: 1,755 inputs (this repository's and the docs' Markdown files, and the CommonMark and GFM examples) came out byte-identical through both versions ([#735](https://github.com/shd101wyy/crossnote/pull/735) by @shd101wyy; upstream [markdown-yo#50](https://github.com/shd101wyy/markdown-yo/pull/50) and [markdown-yo#51](https://github.com/shd101wyy/markdown-yo/pull/51)).
- **markdown-it updated from 15.0.3 to 15.1.1 and linkify-it from 6.1.0 to 6.1.2** — the two were pinned to the versions the suite ran on because 15.1.0 froze `md.utils` and 6.1.2 finds a host without its scheme another way; both are ported now and the pins have moved. 15.1 bounds what a note can make the parser do — the time its HTML tags take, the length a reference expands to, the cells a table autocomplete adds — and follows the spec's whitespace rules in HTML blocks and reference labels. What changes in a preview: a host written without its scheme is looked for in the 64 characters before its top-level domain, so a longer one is text where it was a link; with a scheme it is a link as before, and a link without its scheme keeps its port and a host any number of labels, as before. Both stay pinned to exact versions, as cheerio is: the linkify plugin subclasses a builder of linkify-it that a minor version renamed ([#724](https://github.com/shd101wyy/crossnote/pull/724) by @shd101wyy; the update was mapped in [#704](https://github.com/shd101wyy/crossnote/issues/704)).

### Bug fixes

- **Inline diff preview ignores shifted heading `id`s and code-block line attributes** — inserting a repeated heading or block above unchanged content shifted later auto-deduplicated heading `id`s (`features` → `features-1`) and `data-source-line` tokens inside fenced code blocks' `data-info` attributes, causing unchanged sections and code blocks below to render as spurious removals and additions. Block signatures now strip both while keeping the modified document's anchor IDs, line numbers, and non-line fence options intact ([#729](https://github.com/shd101wyy/crossnote/pull/729) by @tallavi).
- **A file that is imported resolves its own relative paths** — an image, a link or a player written relative in an imported file (`![](img/x.png)`, `[a link](other.md)`, `<video src="v.mp4">`) was resolved from the directory of the file that imports it, so it broke when the two were not in the same directory, while `@import "img/x.png"` in the same file was not. Everything a Markdown file names relatively is resolved from its own directory now, in the preview and in the exports, whatever the parser; in a notebook that is not trusted it is judged from there too. What the page itself names is as before, and a `[[wikilink]]` of an imported file is still resolved from the page ([#727](https://github.com/shd101wyy/crossnote/pull/727) by @shd101wyy; Reported by @piscesvivian in [vscode-mpe#2538](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2538)).
- **The eBook export answers when the images it downloaded are gone** — it removed them without waiting for the removal, so a file of the export could stay next to the note for a moment after the export had answered. Each is removed as the page of the conversion is, awaited ([#726](https://github.com/shd101wyy/crossnote/pull/726) by @pritpatel2412; the finding is [#725](https://github.com/shd101wyy/crossnote/issues/725)).

### Security

- **papaparse updated from 5.5.3 to 5.7.2** — the manual update behind closing the Dependabot PR [#730](https://github.com/shd101wyy/crossnote/pull/730). A ` ```csv ` code block or an imported `.csv` file of one quoted column has no delimiter to find, and papaparse searched from each row to the end of the file for one after every row, so the time grew with the square of the file: 200,000 rows blocked the extension host for four seconds. A test holds that block under two seconds ([CVE-2026-127056](https://nvd.nist.gov/vuln/detail/CVE-2026-127056)). What else changes in a preview: a file separated by semicolons whose numbers hold commas (`1,5;2,5`) is a table of two columns now — it was one of three.
- **A wiki of a directory that is not trusted fetches no remote image** — building a wiki embeds the remote images of every note, the ones never opened too, and requested whatever address a note named, an address of the machine or of the intranet included: the `trusted` option of [#713](https://github.com/shd101wyy/crossnote/pull/713) did not reach that step. While the directory is not trusted the images keep their addresses and the wiki needs the network for them; a directory that is trusted embeds them as before ([#722](https://github.com/shd101wyy/crossnote/pull/722) by @shd101wyy; the finding is [#718](https://github.com/shd101wyy/crossnote/issues/718)).

## [0.9.51] - 2026-12-19

### Features

- **A task checkbox anywhere in a line, `enableTaskCheckboxSyntax`** — `[ ]`, `[x]` and `[X]` were checkboxes at the start of a list item only; the VS Code extension made them anywhere by rewriting the note in front of the parser. With the option on (it is off by default) the parser makes them anywhere in prose, and a click hands a host the line and the column of the marker (`data-source-line`, `data-checkbox-offset`; `toggleTaskCheckbox` toggles it in the text of a note, `toggleTaskCheckboxLine` in a line). Exports show the checkboxes; `markdown-yo` and pandoc do not get the feature ([#717](https://github.com/shd101wyy/crossnote/pull/717) by @shd101wyy).

### Improvements

- **Tables are diffed by rows in the inline diff preview** — `diffRenderedHtml` treated every `<table>` as one block, so the edit of one cell showed the whole table twice. A table at the top level of a note whose columns did not change is diffed row by row now, and two rows of it whose first cells are the same and not empty, and at least half of whose cells are equal, are diffed cell by cell. A table of more than 300 rows or 10,000 cells (its header row included), one with merged cells or an unusual structure, and one inside a list item or a quote is diffed as one block, as before ([#712](https://github.com/shd101wyy/crossnote/pull/712) by @tallavi).

### Bug fixes

- **`[[#Heading]]` links to the note it is written in** — a wikilink that named no file resolved to one named `.md.md`, so a click on it looked for that file instead of the heading of the note. It leads to the note itself now and is no mention of another note; `![[#Heading]]`, a part of the note that is not embedded, says so in the page ([#715](https://github.com/shd101wyy/crossnote/pull/715) by @shd101wyy).
- **A heading is found as it reads in a wikilink** — `[[note#Setup guide]]` kept the fragment as written while the anchor's id is `setup-guide`, and the line of such a heading was not found on a click; it is looked for once more by its id ([#715](https://github.com/shd101wyy/crossnote/pull/715) by @shd101wyy).
- **A backlink lands on its paragraph** — the Backlinks panel wrote `#L<n>` with a zero-based line, and a click landed one line above it. `lineFragment` and `parseLineFragment` are exported, so that a host writes and reads the line the same way ([#715](https://github.com/shd101wyy/crossnote/pull/715) by @shd101wyy).
- **A note that writes the element of an embed itself renders** — a `<wikilink-embed>` whose value is not percent-encoded made the decoding of it throw, and the rendering of the whole note failed; the value is taken as it is now, and the embed says that its file is not found ([#715](https://github.com/shd101wyy/crossnote/pull/715) by @shd101wyy).
- **An unclosed `\[` or `$$` at the start of a line is prose** — a line starting with a block delimiter was taken for the start of display math and every line after it was passed over as written when no closer followed, so block ids, embeds and imports in the rest of the note were not processed. A block is seen where a closer follows, as the parser reads one ([#716](https://github.com/shd101wyy/crossnote/pull/716) by @shd101wyy).
- **An inline formula with a space before its closing `$` renders again** — `$a $` stayed text while `$ a$` and `$ x $` were formulas, since the currency dollar signs were kept out of inline math (#545). A space before the closing `$` leaves a pair as text when what is between are words, as in `$HOME or $PATH`, or when a word follows that `$`, as in `$HOME $PATH`; otherwise a formula of one word or with TeX in it (`$x $`, `$a + b $`) renders ([#714](https://github.com/shd101wyy/crossnote/pull/714) by @shd101wyy; Reported by @MZMTab in [vscode-mpe#2534](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2534)).
- **`crossnote serve` closes at once** — on Node 18 the server waited five seconds for a connection a browser keeps alive to time out on its own before it stopped; the connections are ended when it closes ([#720](https://github.com/shd101wyy/crossnote/pull/720) by @shd101wyy).
- **The line of a block after a line that ends with a lone `\r` is right** — the transformer did not count a lone `\r` as a line break, as the parser and VS Code do, so every `data-source-line` after one was one too small, and the server and the output of a code chunk went to another line than the one named ([#717](https://github.com/shd101wyy/crossnote/pull/717) by @shd101wyy).

### Changes

- **`\(...\)` and `\[...\]` are math and HTML5 players have a size by default** — these were the defaults of the VS Code extension alone: in `crossnote serve`, in the CLI and in an export made without the extension, `\(x\)` was text and an embedded audio or video had no width. They are crossnote's defaults now, so that every host renders the same page; a configuration that names its own delimiters or attributes is as before ([#716](https://github.com/shd101wyy/crossnote/pull/716) by @shd101wyy).

### Security

- **The wiki export and the server refuse what a notebook that is not trusted refuses** — `buildWiki`, `crossnote serve` and `crossnote build-wiki` read the directory's own `.crossnote` and followed a note to a file outside the directory with no notion of trust, so the wiki the VS Code extension built from a workspace in Restricted Mode showed what its preview refused. They take a `trusted` option now, and the commands a `--untrusted` flag: while it is false the directory's `.crossnote` is not read and a file of a note from outside the directory is refused, as in the preview — an image the wiki embeds, a script or a stylesheet it inlines and what that stylesheet names, a file the server gives and a file it writes, through a link inside the directory to one outside it too, a link to a file that is not there yet included ([#713](https://github.com/shd101wyy/crossnote/pull/713) by @shd101wyy).
- **An export of a notebook that is not trusted writes no file of its own outside it** — the HTML, Chrome, Prince and eBook exports wrote through a link committed in the notebook (`note.html` pointing outside it), on a save too when `export_on_save` is set, and the markdown and the pandoc export wrote wherever the front matter of the note said. The file, the folder of images and each image in it are judged before anything is written. What a note still gives a program on an export asked for — the arguments of pandoc, the `args` of the eBook — is its own, as before ([#719](https://github.com/shd101wyy/crossnote/pull/719) by @shd101wyy).

## [0.9.50] - 2026-12-18

### Bug fixes

- **The Image Helper copies an image again in the preview** — "Browse file" and the drop area of the Image Helper did nothing in VS Code 1.95 and later: the preview gave the extension the file's `path`, which the page of a webview no longer has (Electron 32 took `File.path` away), so no image was copied, no link was inserted and no error was shown. A file goes as its bytes now, and the extension writes them into the folder of the images — in VS Code for the Web as well, where the box never worked ([#710](https://github.com/shd101wyy/crossnote/pull/710) by @shd101wyy; fixes [#709](https://github.com/shd101wyy/crossnote/issues/709)).

## [0.9.49] - 2026-12-18

### Security

- **Every scheme of VS Code is reserved in `securityPolicy.additionalLinkSchemes`** — a host could approve `vscode-remote`, `vscode-vfs` or `vscode-webview-resource`, which the reserved list did not name, and a link of a note kept in the preview with `vscode-remote://…` would have VS Code connect to the host the link names once opened. A scheme that begins with `vscode` is refused with a `TypeError` now, as `javascript`, `file` and `vscode` were; no other application has such a scheme ([#706](https://github.com/shd101wyy/crossnote/pull/706) by @shd101wyy).

### Bug fixes

- **A fresh install opens a notebook again** — since markdown-it 15.1.0 (2026-12-15), `npm install crossnote` failed every `Notebook.init` with `TypeError: Cannot add property assign, object is not extensible`: crossnote wrote a helper back onto `md.utils` for `markdown-it-emoji` and `markdown-it-html5-embed`, and 15.1 freezes that object, while a lockfile still held 15.0.3. The two plugins get the instance with a copy of `utils` now, and `markdown-it` (15.0.3) and `linkify-it` (6.1.0) are pinned to the versions the suite runs on — with 6.1.2 two links that crossnote makes were lost — until the move to 15.1.0 is made ([#704](https://github.com/shd101wyy/crossnote/issues/704)) ([#705](https://github.com/shd101wyy/crossnote/pull/705) by @shd101wyy).

## [0.9.48] - 2026-12-18

### Features

- **Chrome PDF export now includes document outline (bookmarks) by default** — Puppeteer PDF exports pass `outline: true` so headings are emitted as PDF bookmarks without per-file front matter; notes can still opt out via `puppeteer: { outline: false }` or `chrome: { outline: false }`, and notes that set `tagged: false` keep untagged output ([#682](https://github.com/shd101wyy/crossnote/pull/682) by @shd101wyy; [#681](https://github.com/shd101wyy/crossnote/issues/681) reported by @lengjingzju).
- **Inline Markdown diff rendering via `MarkdownEngine.parseDiffMD`** — hosts can now render a sanitized inline HTML diff between an original and modified Markdown document (with `.mpe-diff-*` preview styles, `WebviewConfig.isDiff`, diff-safe DOM text indexing, removed-block `id` deduplication and inert controls, and clean fallback with `diffFallbackReason: 'presentation'` for Reveal.js presentations) while leaving existing `parseMD` rendering unchanged ([#680](https://github.com/shd101wyy/crossnote/pull/680), [#687](https://github.com/shd101wyy/crossnote/pull/687), [#691](https://github.com/shd101wyy/crossnote/pull/691) by @tallavi).
- **Click a Mermaid diagram to zoom it** — a wide diagram is shrunk to the width of the page, where its labels can be too small to read, and zooming the page does not help. In the preview and in HTML exports, a click on a diagram now opens it fitted to the window: wheel, trackpad pinch or two fingers zoom, dragging pans, `0` fits it again, `1` shows its own size, `+` / `-` zoom, and a click or `Escape` closes it. Ctrl/Cmd+click and the links of a diagram are left to the page as before; a plain click on a diagram no longer reaches an interaction the diagram binds itself (`click … call`), and in the preview it no longer reveals its block in the editor (`clickPreviewToRevealSource`). Not in presentations or on paper; `enableMermaidZoom: false` turns it off ([#696](https://github.com/shd101wyy/crossnote/pull/696) by @xxjapp; [vscode-mpe#2521](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2521) reported by @xxjapp).

### Improvements

- **`isDollarMathSpan` is exported** — whether two `$` delimit a formula or are currency signs (`R$ 10 … R$11`), for a host that scans a note's text before the engine renders it: the checkbox scan of the extension uses it to leave a formula alone ([#701](https://github.com/shd101wyy/crossnote/pull/701) by @shd101wyy).
- **`@shd101wyy/markdown-yo` updated from 0.0.27 to 0.0.38, and the `markdown-yo` parser is handed what crossnote hands markdown-it** — the WASM module and the JS API of 0.0.38 are those of 0.0.37; what changed since 0.0.27 are upstream parser fixes, and two more executables of the native binary (Linux arm64 and Windows arm64) for `markdownYoBinaryPath`, whose command line no longer reads an empty math delimiter as the name of a file, which failed the render. HTML5 embeds, the typographer, critic markup, tags, `enableLinkify`, `breakOnSingleNewLine`, GitHub-style piped wikilinks and the custom math delimiters reach markdown-yo now, and so do `codeBlockRole`, `attributes`, `embedding` and `svgDataUri`, and the `:::` fences and tags the transformer used to rewrite ahead of the parser — the two normalizers that patched these into its HTML afterwards are gone. A test renders one of each through `parseMD` with both parsers and compares the HTML. `markdownYoBinaryPath` needs markdown-yo 0.0.36 or newer: every option is passed to the binary as a flag, and an older binary takes a flag it does not know for a file name and fails ([#684](https://github.com/shd101wyy/crossnote/pull/684), [#697](https://github.com/shd101wyy/crossnote/pull/697), [#699](https://github.com/shd101wyy/crossnote/pull/699), [#700](https://github.com/shd101wyy/crossnote/pull/700) by @shd101wyy).
- **Wikilinks and math from markdown-yo come out as they do from markdown-it** — `postProcessMarkdownYo` resolves a wikilink through the wikilink rule's own code instead of appending `.md` to the address as written, so the link no longer carries `class="wikilink"`, which markdown-it's renderer does not write either; a formula written between a custom pair of `mathInlineDelimiters`/`mathBlockDelimiters` is rendered with KaTeX as well, where its placeholder stayed ([#699](https://github.com/shd101wyy/crossnote/pull/699) by @shd101wyy).

### Bug fixes

- **An added SVG or MathML copy in an inline diff no longer draws the removed copy's parts** — a removed block kept the ids of its `<svg>`/`<math>` tree as written, so when the added copy kept them too, its references resolved to the removed copy's elements, the first in the page: an added `<use>` drew the removed shape. The ids of a removed tree get a prefix now and what refers to them inside the tree follows (`href`, `url(#…)` in an attribute, a selector in a `<style>`), so each copy draws its own parts ([#695](https://github.com/shd101wyy/crossnote/pull/695) by @shd101wyy; [#692](https://github.com/shd101wyy/crossnote/issues/692) reported by @shd101wyy).
- **An inline formula written with a space on either side of it (`$ x $`) renders again** — the rule that keeps currency dollar signs out of inline math took any `$` after a space for the close of prose (`$HOME or $PATH`), so no such formula rendered. A space before the closing `$` now ends prose only when the opening `$` has no space after it: `$ x $` is a formula again, as in VS Code's built-in preview, while `$x $` and `use $HOME or $PATH` stay text, and so does an amount (`$ 5 $`). As in that preview and as before 0.9.43, two lone `$` in a paragraph are read as a formula between them ([#694](https://github.com/shd101wyy/crossnote/pull/694) by @shd101wyy; [#693](https://github.com/shd101wyy/crossnote/issues/693) reported by @lengjingzju).
- **A `run_on_save` code chunk no longer stays on "running..." when script execution is off** — the preview renders again on every save, and with `enableScriptExecution` off (the default) such a chunk was marked as running just before the check that skips it, so the flag was never cleared: the chunk showed "running..." on every later render and could not be run again. It is skipped without the flag now ([#690](https://github.com/shd101wyy/crossnote/pull/690) by @rome-xi; [#689](https://github.com/shd101wyy/crossnote/issues/689) reported by @shd101wyy).
- **Official MathJax 4 fonts in `config.js` (`mathjaxConfig.output.font`) are honored again** — stripping `font` and `fontExtensions` from `config.js` to block arbitrary script URLs also prevented choosing MathJax 4's built-in fonts such as `mathjax-fira`. Bare official MathJax 4 font names and font extensions on `output`, `chtml`, and `svg` are now kept (resolved strictly under `@mathjax/` while `loader` and `fontPath` remain stripped); URLs, bracketed prefixes, path traversals, and non-official values are still dropped ([#683](https://github.com/shd101wyy/crossnote/pull/683) by @shd101wyy; [vscode-mpe#2514](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2514) reported by @DeruiZhao).
- **The editor no longer scrolls away from the line being edited when a refresh leaves the preview shorter** — a refresh replaces the page of the preview, and when the new page is shorter than the window's place in the old one the browser moves the window to its end and sends a scroll event; the scroll that puts the window back afterwards is one too. Taken for scrolls of the user's, they had the editor follow the middle of what the preview showed. Both are known for the preview's own now, and the editor is still told of the window being put back when the user scrolled during the refresh ([#686](https://github.com/shd101wyy/crossnote/pull/686) by @shd101wyy; [#685](https://github.com/shd101wyy/crossnote/issues/685) reported by @Matrix-Aetheris).
- **A formula written right after a word of Chinese, Japanese, Korean, Thai, Lao, Khmer or Myanmar renders again** — the rule that keeps currency dollar signs out of inline math took a `$` glued to any letter for a currency prefix like `R$`, and those scripts write a formula glued to the words around it (`公式$x$`): none rendered, and the `$` before the next formula paired with the one after it, so the text between two formulas could come out as math. Such a `$` opens a formula again, as it does in VS Code's built-in preview. An amount stays prose when a word of the script is inside the signs and no TeX markup is, as prose there is written with the other TeX signs too and has no space to tell it by (`价格$5/份，运费$另计`); a formula has no word of the script inside (`解$2x+1=0$，得`). Every other `$` is decided as before — `R$ 10` and `café$x$` are text — except one after a word that ends in a Latin letter right next to a character of those scripts (`第n$2^n$项`), which opens a formula too ([#688](https://github.com/shd101wyy/crossnote/pull/688) by @shd101wyy; [vscode-mpe#2516](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2516) reported by @azurezhc).
- **A media link the HTML5 embed plugin throws on no longer fails the render** — `markdown-it-html5-embed` clears the tokens from a media link to the end of its paragraph and throws on anything but a text token and the link's close, so emphasis in the link's text, or an image or a second link after it, failed the whole note; the link stays a link ([#699](https://github.com/shd101wyy/crossnote/pull/699) by @shd101wyy).
- **With the embed's link syntax on, a plain image keeps its alt text** — the plugin keeps one fallback renderer for the two rules it overrides, so an image the plugin does not embed was rendered without its alt (markdown-it-html5-embed 1.0.0) ([#699](https://github.com/shd101wyy/crossnote/pull/699) by @shd101wyy).
- **`nix develop` gives macOS and arm64 Linux a Node they can run** — the shell imported Node 18 for `x86_64-linux` whenever Nix evaluated purely, as `nix develop` does, and those machines got `Exec format error` ([#699](https://github.com/shd101wyy/crossnote/pull/699) by @shd101wyy).

## [0.9.47] - 2026-12-06

### Security

- **cross-spawn updated from 7.0.6 to 7.1.2** — the manual update behind closing the Dependabot PR [#676](https://github.com/shd101wyy/crossnote/pull/676). crossnote runs `npx` through it for the mermaid-cli and wavedrom-cli exports, which on Windows is a batch file, and an argument of a batch file could start a second command in `cmd.exe`, or come out cut where backslashes met a double quote ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh), [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f)): the new version runs `npx` by the batch file it found, quotes every argument, and refuses a line break instead of running anything. Nothing else in crossnote goes through cross-spawn, so nothing else changes ([#677](https://github.com/shd101wyy/crossnote/pull/677) by @shd101wyy).

### Bug fixes

- **crossnote can be loaded in VS Code for the Web again, and a `.less` file runs no plugin there** — 0.9.46 made a Less of crossnote's own with `less.createFromEnvironment`, which only the module of Node has, so an extension bundling it for the web could not be activated. Less is compiled by the bundle's own Less now, with crossnote's loader of plugins in place for the moment a parse begins and the bundle's again once the compile has begun; `@plugin` is refused in VS Code for the Web as well, where none was refused before ([#678](https://github.com/shd101wyy/crossnote/pull/678) by @shd101wyy; found before pinning 0.9.46 for the extension half of [#672](https://github.com/shd101wyy/crossnote/pull/672)).

## [0.9.46] - 2026-12-06

### Features

- **Host-approved links in previews** — links to desktop apps such as Zotero and Obsidian could be treated as file paths or lose their `href`. Hosts can now preserve them in the preview body, outline, and backlinks with `securityPolicy.additionalLinkSchemes` in `Notebook.init`, which throws `TypeError` for invalid or reserved scheme names ([#658](https://github.com/shd101wyy/crossnote/pull/658) by @mirinae3145).
- **A host can hand crossnote a notebook the user does not vouch for** — `Notebook.init({ trusted: false })`, for a workspace VS Code reports as not trusted ([vscode-mpe#2498](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2498)). While it is `false`, none of the notebook's own `.crossnote` directory is loaded, and a note gets no file of the user's from outside the notebook: an import, an embed, an image, a slide background, a style, a stylesheet, an iframe, a `.less` file, a data file of a Vega diagram, a link an eBook follows and whatever d2 or the PlantUML jar would read are refused where they stand, a PlantUML server being left to use; script execution stays off whatever the configuration says, preview scripts too. When a host takes trust back while the notebook is open, the notebook has the host's configuration alone again. Nothing changes for a notebook that is trusted, which is every notebook until a host passes `false` ([#672](https://github.com/shd101wyy/crossnote/pull/672) by @shd101wyy).

### Improvements

- **DOMPurify updated from 3.4.18 to 3.5.1** — the manual update behind closing the Dependabot PR [#661](https://github.com/shd101wyy/crossnote/pull/661). 3.5.0 and 3.5.1 fix further bypasses of `SAFE_FOR_TEMPLATES` and gaps in the fail-closed handling of `IN_PLACE`; the preview's sanitizer uses neither, and what it lets through is unchanged ([#664](https://github.com/shd101wyy/crossnote/pull/664) by @shd101wyy).
- **The npm package no longer carries the declarations of the tests and the build cache** — `build:typings` compiled the tests along with the library, which published 131 empty declarations under `out/types/test` and `out/types/tsconfig.tsbuildinfo` with every release. The declarations are built from the library's sources now, and are unchanged ([#667](https://github.com/shd101wyy/crossnote/pull/667) by @shd101wyy; [#656](https://github.com/shd101wyy/crossnote/issues/656) reported by @shd101wyy).
- **`pnpm test:coverage` passes again** — under coverage, 18 tests of the Chrome and Pele exports failed: istanbul inserts its counters into the sources, among them the text of the functions those tests run in a context of their own, where nothing defines them. Coverage is collected by V8 now, which leaves the sources as they are; its numbers run higher than istanbul's, and the two do not compare ([#667](https://github.com/shd101wyy/crossnote/pull/667) by @shd101wyy; [#656](https://github.com/shd101wyy/crossnote/issues/656) reported by @shd101wyy).
- **`linkify-it` 2.2.0 is no longer installed** — it came with the markdown-it 8 that `markdown-it-html5-embed` names as a dependency and never loads, and two advisories name it ([GHSA-22p9-wv53-3rq4](https://github.com/advisories/GHSA-22p9-wv53-3rq4), [GHSA-v245-v573-v5vm](https://github.com/advisories/GHSA-v245-v573-v5vm)); nothing of crossnote ran that copy. The plugin is given the markdown-it crossnote uses, 15.0.3, by a pnpm override, and nothing that runs changes ([#669](https://github.com/shd101wyy/crossnote/pull/669) by @shd101wyy).

### Bug fixes

- **A `.less` file a note imports can no longer run code** — where a sheet says `@plugin`, Less loads a Node module and runs it, and a note chooses which `.less` file is compiled: a note could run a program while `enableScriptExecution` was off, in any notebook. The file a plugin names is no longer read — in a sheet the compiled one imports, and in one fetched from the web, too — and the sheet shows an error instead, where the import stands and for the `style.less` of a configuration directory ([#674](https://github.com/shd101wyy/crossnote/pull/674) by @shd101wyy; found in the review of [#672](https://github.com/shd101wyy/crossnote/pull/672)).
- **Less is compiled by the ESM build of crossnote** — `import` from `@shd101wyy/crossnote` answered a `.less` file a note imports, and the `style.less` of a configuration directory, with `TypeError: …render is not a function` ([#674](https://github.com/shd101wyy/crossnote/pull/674) by @shd101wyy).
- **A PlantUML diagram follows a change between a server and the jar without a reload** — the task that draws a diagram is kept for the directory of the note with what it was made for, so a changed `plantumlServer` setting was not used until a reload, nor the server a workspace names in its own settings once the user comes to trust it, and a server set after the jar was used was not used either. The task is made anew when the configuration changes, and the one dropped is stopped ([#672](https://github.com/shd101wyy/crossnote/pull/672) by @shd101wyy).
- **The sidebar table of contents is no longer shown over a presentation** — the sidebar remembers that it is open, and a presentation shown next took that state: laid out for the whole window, its slides were covered on the right by an outline that could only say "(empty)". A presentation never shows the sidebar now; its top-bar button stays the overview toggle, and the saved state is kept for the documents shown next ([#663](https://github.com/shd101wyy/crossnote/pull/663) by @shd101wyy; [#662](https://github.com/shd101wyy/crossnote/issues/662) reported by @shd101wyy).
- **A sync's scroll animation no longer stops halfway when its scroll events come late** — the preview left the scroll events of its own animation alone for one animation frame, and VS Code's webview can deliver such an event a frame later: taken for a scroll of the user, it stopped the animation where it was and had the editor follow that place, which showed when the preview's timers ran slow. An event that finds the window where the animation put it is left alone, however late; a scroll of the user still wins ([#665](https://github.com/shd101wyy/crossnote/pull/665) by @shd101wyy; [#657](https://github.com/shd101wyy/crossnote/issues/657) reported by @shd101wyy).
- **A note whose files import or embed one another no longer runs the preview out of memory** — a file that imported itself, directly or through other files, was imported without end until the process ran out of memory, and so was an `![[note]]` embed inside a line of text. What is already being imported is not imported again, and an error is shown where it stands. An import is refused also when its files are nested more than ten deep or when the page has imported a thousand files in all, an embed in a line included. Importing a section of a note into that note by `@import "note.md#section"` works, where it ran out of memory too ([#666](https://github.com/shd101wyy/crossnote/pull/666) by @shd101wyy; [#656](https://github.com/shd101wyy/crossnote/issues/656) reported by @shd101wyy).
- **Scroll sync is right after MathJax's web font arrives** — a line with a formula is taller until the font is in, and a scroll map built before it landed stayed the map of that taller page: a sync then put a line several pixels off for every formula above it. The map is dropped when a web font lands, and the next sync measures the page as it is ([#670](https://github.com/shd101wyy/crossnote/pull/670) by @shd101wyy; [#656](https://github.com/shd101wyy/crossnote/issues/656) reported by @shd101wyy).
- **A repository's `config.js` can no longer name the format pandoc reads** — `pandocMarkdownFlavor` is given to pandoc as `--from` on every render of a note, and where a format names a file pandoc runs the file as a Lua reader, which can run programs of its own: a `.crossnote/config.js` could therefore start a program while `enableScriptExecution` is off. The key is on the list of those a `config.js` cannot set: it is honoured from the settings of VS Code only, and a standalone `crossnote serve` has nowhere to set it, as for the other keys of that list ([#673](https://github.com/shd101wyy/crossnote/pull/673) by @shd101wyy).

## [0.9.45] - 2026-12-04

### Features

- **Pele diagrams: the `pele` fenced code block** — a `pele` code block holds Mermaid syntax and is drawn by [pele](https://pele.run) instead of mermaid.js, in the preview, `crossnote serve`, the wiki, presentations, the HTML export, the PDF export through Chrome and the pandoc and markdown exports (as an image); the export through Prince has not been tried. A colon fence (`:::pele`) and an import (`@import "x.pele";`) work too, and `{code_block=true}` shows the source, as for a mermaid block. Pele draws synchronously, so a diagram is there with the rest of the page; it takes its colors from the page, light or dark, and any `--pele-*` variable set in global CSS restyles it. The bundle is vendored like mermaid's (`dependencies/pele/pele.global.js`, pinned by SHA-256). A diagram that cannot be drawn shows its error as text, naming the line; in the pandoc and markdown exports that error is written behind a fence longer than any run of backticks in it, so it can no longer close its own code block ([#581](https://github.com/shd101wyy/crossnote/pull/581) by @shd101wyy).

### Improvements

- **Mermaid updated from 12.3.0 to 12.4.1** — the vendored bundle (`dependencies/mermaid/mermaid.min.js`, the official jsDelivr dist), the npm dependency and the CDN fallback URL move together. 12.4 is a minor feature release (the `agentflow` keyword, a grid layout, the beta `layered` layout with line hops); 12.4.1 fixes hangs in state, flowchart, ER and class diagrams. No breaking change for the API crossnote uses. The bundle calls `URL.canParse`, which VS Code 1.82–1.87 lack: a shim loaded before the bundle defines it, so a diagram with a link is drawn there too ([#624](https://github.com/shd101wyy/crossnote/pull/624), [#625](https://github.com/shd101wyy/crossnote/pull/625) and [#650](https://github.com/shd101wyy/crossnote/pull/650) by @shd101wyy).
- **`Ctrl`/`Cmd` + mouse wheel zoom in the preview can be turned off** — the new `mouseWheelZoom` option (default: `true`) disables it when set to `false`; the other zoom controls keep working. In the VS Code extension it is the setting `markdown-preview-enhanced.mouseWheelZoom` ([#648](https://github.com/shd101wyy/crossnote/pull/648) by @shd101wyy; [vscode-mpe#2499](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2499) reported by @allguitars).
- **markdown-it updated from 14.3.3 to 15.0.3** — the first major release since 14. It brings its own TypeScript declarations and loads on Node 18 as before; on the CommonMark spec and on markdown-it's own fixtures it gives the same HTML as 14.3.3. What changes in a preview: a link ends where punctuation of the text begins (`https://example.com/path。后面的文字` no longer takes the Chinese text into the link), its parentheses are balanced (`…/(a(b)c)` is one link), an IPv6 address is a link, and an address without a scheme inside a highlight, a superscript, a subscript or a strikethrough is a link now (`==example.com==`). A definition list is loose only when a blank line stands before its first definition or after its last one. The `alt` of an image is the plain text of its description, a link to an IPv6 host keeps its brackets, a code span of spaces only keeps its spaces, and a code span is made after an unclosed `[`, `~` or `^`. What crossnote asks linkify-it for does not change: `example.com` is still a link, `crossnote@0.9.44` is not, and a link written without its scheme keeps its port ([#630](https://github.com/shd101wyy/crossnote/pull/630) by @shd101wyy).
- **The fade of the preview's context menu can be turned off** — the new `enablePreviewContextMenuAnimation` option (default: `true`) takes the fade off the right-click menu of the preview and its submenus when set to `false`. In the VS Code extension it is the setting of the same name ([#621](https://github.com/shd101wyy/crossnote/pull/621) by @shd101wyy; [vscode-mpe#2341](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2341) reported by @silv3rarr0w).
- **reveal.js updated from 4.6.0 to 6.0.2** — the vendored dist files (`dependencies/reveal/`) and the CDN fallback URLs move together. The `black` and `white` themes, with their new `-contrast` variants, carry their fonts and render offline; `dracula`, `black-contrast` and `white-contrast` join the bundled themes. Presentations keep the paginated layout in narrow preview panes, where reveal.js 5+ would switch to its scroll view (`presentation.scrollActivationWidth` or `view: 'scroll'` opts in). Speaker notes load the way reveal.js 6 requires, which also starts the notes plugin in HTML exports, and printing follows the theme a little further than before ([#579](https://github.com/shd101wyy/crossnote/pull/579) by @shd101wyy).

### Bug fixes

- **Scroll sync reaches the right text in a note where the same words repeat often** — to land inside a paragraph, the preview matched the text around the position, keeping only the first 200 matches from the top of the note: where a sentence repeated more often than that, scrolling the preview moved the editor to an earlier copy of it. The text is looked for where the block that has the line leads to expect it now — in a list and in a block of raw HTML too, and on every line of a paragraph written across several ([#655](https://github.com/shd101wyy/crossnote/pull/655) by @shd101wyy).
- **The preview waits for MathJax to be ready, goes on without it, and follows a late one** — the preview called MathJax while it was still only its config object, so the first preview came out as raw `$…$` source. It waits until MathJax is ready now; after four seconds it goes on without it, so a blocked or missing MathJax no longer leaves the first rendering waiting forever; and a MathJax that arrives after that typesets the page in place. The scroll map is dropped with that change of the page, so a sync after it lands on its line ([#654](https://github.com/shd101wyy/crossnote/pull/654) by @shd101wyy; [#570](https://github.com/shd101wyy/crossnote/pull/570) and [#577](https://github.com/shd101wyy/crossnote/pull/577) by @rome-xi).
- **"Sync Preview" reaches the cursor's line again when that line is out of the editor's view** — without a column the preview ignored a request for the line it had last revealed, forced or not, so after the preview was scrolled away from the cursor `Sync Preview` did nothing, and opening the preview in the side panel again did not bring it back. A forced request is answered for that line too; one that is not forced is still ignored for it, as before ([#653](https://github.com/shd101wyy/crossnote/pull/653) by @shd101wyy; [#652](https://github.com/shd101wyy/crossnote/issues/652) reported by @shd101wyy).
- **The reading position is kept when the sidebar table of contents opens or closes** — the sidebar changes the width of the preview, and the text reflowed under the scroll offset that was kept: the heading or paragraph being read moved out of view. The preview keeps what is being read where it was now ([#649](https://github.com/shd101wyy/crossnote/pull/649) by @shenxuanci; [vscode-mpe#2501](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2501) reported by @shenxuanci).
- **What the `onDidParseMarkdown` of a `parser.js` adds is sanitized** — the hook of a notebook runs after the sanitizer, so what it added reached every export of its notes as written: a workspace's `.crossnote/parser.js` could put an event handler and a script into them. What it changes is read and sanitized again; what it does not change costs nothing ([#647](https://github.com/shd101wyy/crossnote/pull/647) by @shd101wyy; found while fixing [#642](https://github.com/shd101wyy/crossnote/issues/642), reported by @shd101wyy).
- **A `.crossnote/config.js` no longer decides which programs run, or where a page loads its scripts from** — the file is evaluated in a sandbox, but only five keys were taken out of its result: `pandocArguments` made rendering a note run a `--filter` of the workspace, `d2Path` and `plantumlJarPath` named programs to run, and `puppeteerArgs`, `latexEngine`, `mathjaxScriptSrc` and `jsdelivrCdnHost` chose what Chrome, pandoc and a preview were given. All of them are taken out now, with a warning on the console that names each; they are honoured from the settings of VS Code only. Of the file's `mathjaxConfig` only what chooses how math is drawn is read. The `config.js` in the config directory of the user is read the same way ([#646](https://github.com/shd101wyy/crossnote/pull/646) by @shd101wyy; [#642](https://github.com/shd101wyy/crossnote/issues/642) reported by @shd101wyy).
- **`srcset`, `imagesrcset`, `poster` and `ping` are checked for a dangerous address** — the sanitizer took `javascript:`, `vbscript:` and `data:text/html` out of `href`, `src` and the like, but not out of these: `<img srcset="javascript:alert(1) 1x">` came out as written. Every address in them is read now, and an attribute that holds such a scheme is taken out; the sanitizer of WaveDrom data does the same ([#645](https://github.com/shd101wyy/crossnote/pull/645) by @shd101wyy; [#643](https://github.com/shd101wyy/crossnote/issues/643) reported by @shd101wyy).
- **A note runs no program and chooses no file to write while `enableScriptExecution` is off** — it is off by default, and four ways were open: the `pandoc_args` of a note ran a program of pandoc's (`--filter`, `--pdf-engine`), a save started a pandoc export that takes its options from the note, the `args` of an eBook export went to calibre, and a note said where a Chrome or an eBook export was written. The `pandoc_args` are given to pandoc only with the switch on, a save starts the pandoc export and gives the `args` to calibre only with it on, the file of a Chrome export is the file of the note, and a file type that is not a plain name is refused; a pandoc or eBook export asked for in the command palette takes the options of the note as before. A note named `n.p$df` no longer has its export written over itself, and an exporter of a save that is set to `false` is not run ([#644](https://github.com/shd101wyy/crossnote/pull/644) by @shd101wyy; [#642](https://github.com/shd101wyy/crossnote/issues/642) reported by @shd101wyy).
- **The speaker notes of a slide that are markdown are rendered by crossnote, and sanitized** — they were rendered by reveal.js itself, whose markdown keeps a `javascript:` link, and written into its speaker view as they were made: one click ran script. The notes are rendered before the page is sanitized now, and printed rendered in a PDF export with notes ([#636](https://github.com/shd101wyy/crossnote/pull/636) by @shd101wyy; [#600](https://github.com/shd101wyy/crossnote/issues/600) reported by @shd101wyy).
- **Configuration values are escaped for where the templates write them** — `jsdelivrCdnHost`, `mathjaxScriptSrc`, `mermaidConfig`, `mathjaxConfig`, `mermaidTheme` and `globalCss` were written as configured, so a value with a quote or `</script>` in it could end the attribute, the script or the style element of a preview or an export. Each is escaped for its place now; ordinary values are unchanged ([#641](https://github.com/shd101wyy/crossnote/pull/641) by @shd101wyy; [#613](https://github.com/shd101wyy/crossnote/issues/613) reported by @shd101wyy).
- **A slide marker written as text no longer starts a slide** — the marker named its slide by a plain number (`[CROSSNOTESLIDE:n]`), so wherever that text reached the page — in the note, in an imported or an embedded file — it cut the page there and gave the new slide the attributes of slide `n`. Every rendering has a token of its own in its markers now, and only a marker that carries it counts; one written as text stays in the page as written. A slide comment right after a table, with no blank line between, starts a slide as well. A note renders on the web too: the token is made there from the global `crypto`, as Node's `crypto` module has no `randomBytes` in the bundle of the web extension ([#640](https://github.com/shd101wyy/crossnote/pull/640) and [#659](https://github.com/shd101wyy/crossnote/pull/659) by @shd101wyy; [#589](https://github.com/shd101wyy/crossnote/issues/589) reported by @shd101wyy).
- **An image of the web that an eBook downloads is saved under a name every file system takes, a failed download names the image, and an export begun by a save reports a failure** — the name of such an image came from the whole address, so a query string or a fragment stayed in it and stopped the export on Windows, and a long last segment was too long for any file system; it comes from the last segment of the path now. A network failure said only `fetch failed`: it is reported as `Failed to download image from …`, with the original error as the cause. And a failed export on a save was an unhandled rejection: it is written to the console, naming the exporter and the note, and the other exporters of the save still start ([#639](https://github.com/shd101wyy/crossnote/pull/639) by @shd101wyy; [#614](https://github.com/shd101wyy/crossnote/issues/614) reported by @shd101wyy).
- **`presentation.dependencies` and `presentation.url` of a note take effect only with `enableScriptExecution` on** — reveal.js loads every entry of `dependencies` into the page as a script and builds the frames of its speaker view from `url`, and nothing gated the two: a `javascript:` address there ran script when the view was opened. They are left out unless the switch is on, as the JavaScript and CSS files a note names are; a presentation that loads a plugin or a script this way needs the switch from now on ([#638](https://github.com/shd101wyy/crossnote/pull/638) by @shd101wyy; [#602](https://github.com/shd101wyy/crossnote/issues/602) reported by @shd101wyy).
- **A section imported with a fragment is cut by the headings of its own file** — `@import "file.md#Heading"` came out empty, or as the wrong lines, when the file imported another with a heading of the same name or level. A fragment is resolved among the headings of the file itself now ([#637](https://github.com/shd101wyy/crossnote/pull/637) by @shd101wyy; [#629](https://github.com/shd101wyy/crossnote/issues/629) reported by @shd101wyy).
- **A PDF export with speaker notes on sheets of their own no longer ends with a blank sheet** — with `showNotes: separate-page`, the notes of the last slide ended the deck on a page break, and Chrome printed one more, empty sheet ([#635](https://github.com/shd101wyy/crossnote/pull/635) by @shd101wyy; [#634](https://github.com/shd101wyy/crossnote/issues/634) reported by @shd101wyy).
- **A slide taller than one page is printed as reveal.js lays it out** — in a PDF export through Chrome, reveal.js gives such a slide a page two or more sheets high, and Chrome broke that page into sheets itself, moving a Mermaid diagram or a list whole to the next sheet: the heading was printed alone and the block was cut off at the edge of the page. The page of every slide has its size contained now, so Chrome prints it as it is laid out; a slide that fits on one page is printed as before ([#632](https://github.com/shd101wyy/crossnote/pull/632) by @fstandhartinger; [#595](https://github.com/shd101wyy/crossnote/issues/595) reported by @shd101wyy).
- **The ESM output loads on Node 18.15–18.19** — `emoji.ts` imported the markdown-it-emoji JSON table with `with { type: 'json' }`, which Node understands from 18.20 only, so `import('crossnote')` failed on the VS Code 1.82–1.87 extension host. The library build inlines that one JSON file now ([#633](https://github.com/shd101wyy/crossnote/pull/633) by @rome-xi; [#631](https://github.com/shd101wyy/crossnote/issues/631) reported by @shd101wyy).
- **The eBook export keeps the images of the book with calibre 6.19 and later** — the page handed to `ebook-convert` was written to the temporary folder, outside of which calibre adds no local file, so every local image was left out of the book. It is written at the root of the notebook now, and removed after the conversion ([#618](https://github.com/shd101wyy/crossnote/pull/618) by @Kiddo4993).
- **Finding the slides of a presentation, and a `[toc]`, no longer takes quadratic time** — `parseSlides` looked for each marker with a pattern that scanned on from every `<p` with no `>`, and through all the line breaks that followed a line start, so a rendered page with many of either stalled the preview for seconds. Those pages are scanned in linear time now ([#620](https://github.com/shd101wyy/crossnote/pull/620) by @rome-xi; [#588](https://github.com/shd101wyy/crossnote/issues/588) reported by @shd101wyy).
- **The SVG Mermaid drew goes through the sanitizer before it is written into the preview** — Mermaid's own sanitizer at its default security level was the only thing between the text of a diagram and the page; with `securityLevel: 'loose'`, a `click` with a `javascript:` address was a live link. The SVG goes through the same sanitizer as the rest of the preview now, set to keep the labels of a diagram; at the default level a diagram comes out as Mermaid drew it. The HTML export, `crossnote serve` and the wiki draw in the page itself and are as before ([#628](https://github.com/shd101wyy/crossnote/pull/628) by @shd101wyy).
- **A section or a block of a file is imported from the lines of the output, not of the file** — under the pandoc parser a line of a file is not always one line of the output, so the lines after it lay lower than their numbers said: the end of an import came out in the section before its heading, and a block after it came out as its tail or empty. The cut begins where the line does in the output now; this reaches the pandoc and the markdown export ([#627](https://github.com/shd101wyy/crossnote/pull/627) by @shd101wyy; [#593](https://github.com/shd101wyy/crossnote/issues/593) reported by @shd101wyy).
- **A `--pele-*` variable set in global CSS restyles a Pele diagram on a dark page too** — the dark palette was declared on the diagram itself, where it won over a rule of the user's; it is declared on the root element with no weight of its own now, and a rule of the user's wins on a dark page as on a light one. When the font of the page cannot be read for a diagram, the diagram shows that error instead of being left as its source ([#623](https://github.com/shd101wyy/crossnote/pull/623) by @shd101wyy; [#603](https://github.com/shd101wyy/crossnote/issues/603) reported by @shd101wyy).
- **A pandoc export of a note with `<!-- slide -->` comments no longer has the marker of each slide written into the document** — the markers the page of a presentation is split on reached pandoc, which printed `[CROSSNOTESLIDE:0]` where a slide began. The comments are left out of the markdown pandoc is given, in the note and in the files it imports ([#622](https://github.com/shd101wyy/crossnote/pull/622) by @shd101wyy; [#591](https://github.com/shd101wyy/crossnote/issues/591) reported by @shd101wyy).
- **An `@import` or image in an indented code block is no longer rewritten** — a line is a code block to markdown-it only where it cannot continue a paragraph, and the transformer still treated `@import "part.md"` and `![](x.txt)` as imports there, so the preview showed `![@embedding](...)` instead of the source. Those lines are left as typed. Pandoc is not covered: a pandoc or markdown export still inlines an indented import ([#619](https://github.com/shd101wyy/crossnote/pull/619) by @rome-xi; [#594](https://github.com/shd101wyy/crossnote/issues/594) reported by @shd101wyy).
- **What a notebook includes in its head is sanitized, and a page can no longer be sent to, or pull in, what it names** — the notebook's `head.html` is written into every page, and nothing was taken out of it but `<script>`: an event handler on a `<link>` in it ran in an export, and a `<base>` in it moved every relative address to another site. The rest of the file is sanitized as a page is now; the scripts a host explicitly allows are kept. The sanitizer also takes out a `<base>` with an address and a `<meta http-equiv="refresh">`, which send the page to another address, and the address of a `<use>` element unless it is a fragment of the page ([#612](https://github.com/shd101wyy/crossnote/pull/612) by @shd101wyy; [#611](https://github.com/shd101wyy/crossnote/issues/611) reported by @shd101wyy).
- **A MOBI eBook downloads the images of the note that are on the web, as an EPUB does** — a typo made that happen for an EPUB only. As for an EPUB, an image that cannot be fetched stops the export now, and when one fails, the files the others wrote are removed again ([#615](https://github.com/shd101wyy/crossnote/pull/615) by @shd101wyy; [#614](https://github.com/shd101wyy/crossnote/issues/614) reported by @shd101wyy).
- **The eBook export writes the text of a link as text, reads no file but a theme, and takes a class of any kind** — the inner HTML of each link of the table of contents was written into the `heading` attribute of an entry as it was, so a link whose text held a quote gave it an event handler; the text is written escaped now, as the cover is. `ebook.theme` named a file that was read with no check on its name: it is checked now, as the theme of a presentation was. And a `class` of the front matter that is neither a name nor a list no longer fails every export of the note ([#610](https://github.com/shd101wyy/crossnote/pull/610) by @shd101wyy; [#609](https://github.com/shd101wyy/crossnote/issues/609) reported by @shd101wyy).
- **The sidebar table of contents of an HTML export is sanitized** — it was built from the headings of the note and written into the page outside the sanitizer, so a heading that held an event handler or a `javascript:` link put a live one into the export. It is sanitized where it is built now, and the id of a heading is written into its link escaped ([#607](https://github.com/shd101wyy/crossnote/pull/607) by @shd101wyy; [#606](https://github.com/shd101wyy/crossnote/issues/606) reported by @shd101wyy).
- **An SVG animation in the page can no longer give a link its address** — `<animate attributeName="href" values="javascript:…">` (or `set`, or `xlink:href`) put a `javascript:` address on a link once the page was read, and a click ran the script in an exported page. An `animate` or `set` whose attribute is an address is taken out; an animation of anything else stays ([#608](https://github.com/shd101wyy/crossnote/pull/608) by @shd101wyy; [#601](https://github.com/shd101wyy/crossnote/issues/601) reported by @shd101wyy).
- **The front matter can no longer end the title, the attributes of the page, or the script it is written into** — the `title`, `id` and `class` of the front matter were written into the export as they were, and its `presentation` into the script that starts reveal.js: a `title` with `</title>`, an `id` with a quote or a `presentation` value with `</script>` put markup of its own into the page. Each is escaped where it is HTML, and written as JSON without a `<` where it is script ([#598](https://github.com/shd101wyy/crossnote/pull/598) by @shd101wyy).
- **MathJax no longer typesets the source of a Mermaid, Pele or interactive Vega diagram** — the preview is typeset before the diagrams are drawn, and what stood between two `$` of their source was taken for a formula: `$$\frac{1}{2}$$` in a Mermaid label was garbled. MathJax leaves the elements of those diagrams alone now ([#605](https://github.com/shd101wyy/crossnote/pull/605) by @shd101wyy; [#599](https://github.com/shd101wyy/crossnote/issues/599) reported by @shd101wyy; [vscode-mpe#2116](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2116) reported by @yarakos95).
- **A page is read once more before the browser gets it** — the sanitizer reads the page with cheerio and the browser reads it again; in MathML and SVG the two readings can differ, and a note with such markup as raw HTML ran script when its HTML export was opened. The last page the engine hands back is read and sanitized again, as a browser reads it, until one reading more changes nothing — only where a page can be read differently. Where it keeps changing, its MathML and SVG are taken out ([#604](https://github.com/shd101wyy/crossnote/pull/604) by @shd101wyy).
- **The attributes of a slide and of a list item are sanitized** — the attributes that a `<!-- slide … -->` comment and an `<!-- .element: … -->` put on their element were written after the page had been sanitized, so an event handler reached the exported page as written. The markup of a presentation is sanitized again once it is built. The attributes are written as elements too, so a value with quotes in it is no longer cut, a class given to a slide no longer replaces the `slide` class, and a background written without an address is no background instead of failing the page; the notes reveal.js writes into its speaker view are sanitized again as well ([#597](https://github.com/shd101wyy/crossnote/pull/597) by @shd101wyy; [#587](https://github.com/shd101wyy/crossnote/issues/587), [#592](https://github.com/shd101wyy/crossnote/issues/592) and [#590](https://github.com/shd101wyy/crossnote/issues/590) reported by @shd101wyy).
- **An address that hides its scheme behind control characters is recognized** — with a tab or a newline inside it, or a control character in front of it, a `javascript:` address was left where it was, and a browser leaves those characters out: an anchor to `java` + a tab + `script:alert(1)` ran its script when it was followed. They are left out before the scheme is read now ([#597](https://github.com/shd101wyy/crossnote/pull/597) by @shd101wyy).
- **A PDF export of a presentation is taken from pages that are laid out, with every Mermaid diagram in place** — the export through Chrome printed while reveal.js was still building the pages of its print view, so the PDF came out with blank pages and no diagram, or the export stopped on an error thrown inside Mermaid. The export waits for reveal.js to report that the pages are laid out, and the diagrams are drawn before reveal.js starts. An HTML export printed at `?print-pdf` gets the same ([#596](https://github.com/shd101wyy/crossnote/pull/596) by @shd101wyy; [#582](https://github.com/shd101wyy/crossnote/issues/582) reported by @shd101wyy).
- **The slides of a file imported as a code block are no longer carried over to the importing file** — an import indented by four spaces is a code block to markdown-it, so nothing of the file reaches the page, but its slide configurations were brought along all the same and each took the place of a slide of the importing file. Every slide marker names its own configuration now, and a configuration whose marker is not in the page is not a slide ([#586](https://github.com/shd101wyy/crossnote/pull/586) by @shd101wyy; [#585](https://github.com/shd101wyy/crossnote/issues/585) reported by @shd101wyy).
- **A `<!-- slide -->` or a `[toc]` right after a code block, a math block or a diagram is recognised** — the marker did not start a line of the rendered page, so the rest of the document stayed on the slide and the page showed `[CROSSNOTESLIDE]` where the slide was to begin. It is recognised now; the slide marker written as HTML no longer makes the preview fail either ([#576](https://github.com/shd101wyy/crossnote/pull/576) by @shd101wyy; [#574](https://github.com/shd101wyy/crossnote/issues/574) reported by @shd101wyy).
- **Mermaid node labels no longer lose their last line under the `vue` preview theme** — Mermaid measured the labels of a diagram under `<body>`, where the styles of the preview do not apply, so a label that wrapped to three or more lines was taller than its box and was cut off at the bottom. It measures inside the diagram's own node now, under the styles the diagram is displayed with ([#565](https://github.com/shd101wyy/crossnote/pull/565) by @shd101wyy; [vscode-mpe#2454](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2454) reported by @nanzhi84).
- **Mermaid labels wrap again when the preview is zoomed, and in an exported presentation** — Mermaid measured every label in the scale of the zoom of the preview, and in the scale reveal.js puts on the slides, so no label was ever wrapped and a long one ran out of its node. The element Mermaid measures in undoes the zoom with a zoom of its own now, and is shown in the top layer while the diagram renders, where a `transform` on an ancestor does not reach it. A slide reveal.js does not display yet is displayed, invisibly, meanwhile, so that its diagrams are laid out as well ([#571](https://github.com/shd101wyy/crossnote/pull/571) and [#584](https://github.com/shd101wyy/crossnote/pull/584) by @shd101wyy; [#566](https://github.com/shd101wyy/crossnote/issues/566) and [#575](https://github.com/shd101wyy/crossnote/issues/575) reported by @shd101wyy).
- **Presentations use the configured `transition`, and the Mermaid diagrams of every slide render** — the preview switched Reveal's transition off to put the slide it opens on in place, and set `slide` back on rather than the configured transition; the diagrams of a slide were rendered at the end of the slide transition, an event Reveal does not emit when nothing animates, so with `transition: fade` they never rendered. The preview renders the diagrams of a slide when the slide becomes the current one now, and lays the slide out again once they are in ([#573](https://github.com/shd101wyy/crossnote/pull/573) by @shd101wyy; [#568](https://github.com/shd101wyy/crossnote/issues/568) reported by @shd101wyy).
- **Scroll sync holds when the preview is zoomed** — the scroll map was built from `offsetTop` and `scrollHeight`, which the zoom does not scale, so at any zoom but 1 moving the cursor in the editor scrolled the preview thousands of pixels off its line. Every position comes from the element's rectangle now, in the pixels the window scrolls in, and the map is built again when the zoom changes ([#583](https://github.com/shd101wyy/crossnote/pull/583) by @shd101wyy; [vscode-mpe#2455](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2455) reported by @liut14).
- **The slides of an imported file are kept** — a `<!-- slide -->` in a file imported with `![](part.md)` or embedded with `![[part.md]]` now starts its own slide in the importing deck. A file imported as a section or as a block brings only the slides of that part, and the backgrounds of its slides are found from that file's directory ([#580](https://github.com/shd101wyy/crossnote/pull/580) by @tlq5l; [#578](https://github.com/shd101wyy/crossnote/issues/578) reported by @shd101wyy).

## [0.9.44] - 2026-11-21

### Bug fixes

- **`Notebook.init` no longer drops the drive letter of a native Windows path** — `notebookPath` was always run through `URI.parse`, which reads a native `C:\notes` as scheme `C` with path `\notes`: the drive silently vanishes and the drive-relative remainder only worked while the process cwd happened to share the drive, so `crossnote serve D:\notes` from a `C:` cwd failed (vscode-mpe's editor-side wikilink tests surfaced it). A drive-path `notebookPath` is now parsed with `URI.file` semantics; inputs that already carry a scheme (`file:///…`, `untitled:…`) and POSIX paths parse exactly as before.

## [0.9.43] - 2026-11-21

### Features

- **Scroll sync lands on the exact text, not the start of its block** — the preview used to scroll to where the enclosing block starts, so inside a long paragraph or a raw-HTML table (which has no `data-source-line` markers inside it) it drifted from the editor. The webview now matches the visible text around a source position against the rendered text (letters and digits only, with markdown syntax, HTML tags, comments, link destinations and entities dropped from the source) and measures the matched character with `Range.getBoundingClientRect()`. When a host also sends the editor column in `changeTextEditorSelection` (`character`), the preview puts that text at `topRatio` of its height; without it, the block-level scroll map is used as before. Repeated phrases resolve to the match nearest where the scroll map expects the line, and text that cannot be matched (diagrams, generated content) falls back to the scroll map. Scrolling the preview now reports the text at its middle to the host as a `revealSourcePosition` message, in place of `revealLine` ([#538](https://github.com/shd101wyy/crossnote/pull/538) by @theoryshaw; [vscode-mpe#745](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/745)).
- **Click the preview to reveal the source, and sync selections both ways** — with the new `clickToRevealSource` webview config, clicking text in the preview posts `revealSourcePosition` with the clicked text's source position and its height in the window, and selecting text in the preview posts `selectSourceRange`. Drags, double clicks, modified clicks and clicks on links, buttons, form controls and code-chunk controls keep their own behavior. A `highlightSourceSelection` message from the host highlights the editor's selection in the preview through the CSS Custom Highlight API, which paints without changing the DOM ([#538](https://github.com/shd101wyy/crossnote/pull/538) by @theoryshaw; [vscode-mpe#588](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/588)).

### Improvements

- **Mermaid updated from 12.0.0 to 12.3.0** — the vendored bundle (`dependencies/mermaid/mermaid.min.js`, the official jsDelivr dist), the npm dependency and the CDN fallback URL move together. 12.1–12.3 are minor feature releases (new `o|`/open-arrow and hollow-circle edge markers, opt-in mindmap coloring by hierarchy depth via `mindmap.useColoredNodes`, the `elk.orientFeedbackEdges` option); no breaking changes for the `mermaid.render`/`mermaid.parse` API crossnote uses. Mermaid ≥ 12.1 (through its chevrotain parser) calls `Object.groupBy`, which the oldest supported webview (VS Code 1.82 / Electron 25 / Chromium 114) lacks — the calls currently sit in grammar-analysis code common diagrams don't reach, but to keep the bundle-level guard meaningful a small spec-conformant shim is now emitted immediately before the mermaid bundle at every load site (preview, presentation, HTML export / Open in Browser, offline and CDN), a no-op wherever `Object.groupBy` already exists. Verified in a real browser with `Object.groupBy` deleted: a flowchart renders through the shim with no errors. The mermaid-bundle guard test now enforces that any Chromium-116+ API the bundle uses is either absent or defined by the shim. (The mermaid npm package declares `engines.node >= 22` on recent lines — harmless here, as it is used for its types only and never imported at runtime; noted in `dependencies/README.md`.) ([#553](https://github.com/shd101wyy/crossnote/pull/553) by @shd101wyy)
- **Security refresh of the parsing and sanitizing dependencies: markdown-it 14.2.0 → 14.3.3, DOMPurify 3.4.14 → 3.4.18, undici 6.28.1 → 6.29.1** — the manual update behind closing the dependabot PRs [#540](https://github.com/shd101wyy/crossnote/pull/540) and [#541](https://github.com/shd101wyy/crossnote/pull/541). markdown-it 14.3.3 fixes two quadratic-time denial-of-service paths — inline HTML parsing with `html` enabled, and rendering a single multi-line link-reference definition (a regression since 14.0) — and both sit exactly on crossnote's attack surface, since the engine parses untrusted markdown with `html: true` on every preview, export and serve request. DOMPurify 3.4.16–3.4.18 fix three bypass scenarios (a hook removing a parent or sibling in `IN_PLACE` mode leaving the detached subtree's event handlers armed, the `attributeName=href` SMIL guard skipped under `PARSER_MEDIA_TYPE: application/xhtml+xml`, and split template expressions surviving in attached shadow-root content under `SAFE_FOR_TEMPLATES`); none of the three matches the webview sanitizer's configuration today (string-output mode, default media type, no templates), so this is defense-in-depth for the node-removing hooks the sanitizer relies on. undici — cheerio 1.0.0's transitive, resolved but never exercised because crossnote never calls `cheerio.fromURL` — moves to 6.29.1 for five security fixes (TLS renegotiation DoS, TLS certificate-validation bypass, Content-Encoding / EventSource / WebSocket buffering DoS); the cheerio pin itself is untouched. Engine floors are unchanged (markdown-it and DOMPurify declare none; undici stays at `node >= 18.17`), and `test/runtime-compat.test.ts` still guards Node 18.
- **KaTeX updated from 0.16.47 to 0.19.1** — the npm dependency, the vendored CSS + fonts (`dependencies/katex/`) and both CDN fallback URLs move together. Crossnote's own code and styles touch none of KaTeX's breaking changes across 0.17–0.19 (the internal `__defineFunction` API; the 0.18 prefixing of internal structural classes — `.base` → `.katex-base`, `.strut` → `.katex-strut`, …, which matters only to custom user CSS targeting KaTeX internals; the 0.19 `strict`-callback semantics — a callback returning `undefined` now warns instead of ignoring, relevant only to configs that pass a `strict` function). Default rendering is unchanged: mhchem (`\ce{}`) and macros verified, and a new `test/katex-vendor.test.ts` guards future bumps (vendored CSS version marker and CDN URLs must match the installed package, every emitted `katex-*` structural class must exist in the vendored CSS, mhchem must still render). The redundant `@types/katex` devDependency is dropped — KaTeX ships its own types. Verified in a real browser with the vendored CSS + fonts: KaTeX webfonts load and apply, fractions and the mhchem equation render with no errors ([#554](https://github.com/shd101wyy/crossnote/pull/554) by @shd101wyy).
- **markdown_yo is now markdown-yo (`@shd101wyy/markdown-yo`)** — the upstream project renamed [markdown_yo](https://github.com/shd101wyy/markdown-yo) to markdown-yo and its npm package moved from `markdown_yo` to `@shd101wyy/markdown-yo`; crossnote now depends on `@shd101wyy/markdown-yo@0.0.27` (up from `markdown_yo@0.0.5`). The renderer API (`createRenderer`, `RenderOptions`) is unchanged and the WASM module still loads on Node 18. The notebook-config value moves from `markdownParser: 'markdown_yo'` to `'markdown-yo'`; the old spelling stays accepted as a deprecated alias (normalized at every config merge), so existing notebook configs keep selecting the markdown-yo renderer instead of silently falling back to markdown-it — hosts that expose the setting (such as the VS Code extension's `markdownParser` enum) can still rename in lockstep. `markdownYoBinaryPath` keeps its name and behavior, and native binaries are now downloaded from [github.com/shd101wyy/markdown-yo/releases](https://github.com/shd101wyy/markdown-yo/releases) ([#546](https://github.com/shd101wyy/crossnote/pull/546) by @shd101wyy).

### Bug fixes

- **A `#word` in link text no longer turns into a tag** — with the default markdown-it parser and `enableTagSyntax` on, the inline tag rule also ran inside link labels, so `[#irssi](https://irssi.org/support/irc/)`, the usual way to link an IRC or Matrix room, put a tag anchor inside the link: the preview showed an empty link followed by a `#irssi` tag link, the note was indexed as tagging `#irssi`, and a note link such as `[#ideas](ideas.md)` was missing from the target note's backlinks. The rule now skips link text, as markdown-it's own linkify rule does and as the transformer already did for the pandoc and markdown-yo parsers. Tags next to a link and inside plain brackets (`[#todo]`) are unchanged ([#559](https://github.com/shd101wyy/crossnote/pull/559) by @0z5a; [#558](https://github.com/shd101wyy/crossnote/issues/558)).
- **Chrome PDF, PNG and JPEG exports wait for Mermaid diagrams to finish rendering** — page load can finish while Mermaid is still laying out diagrams, leaving partial SVGs or raw diagram source in the exported file. Export now waits for the asynchronous Mermaid render to finish, reports rendering failures, and closes Chrome on failed exports as well ([#537](https://github.com/shd101wyy/crossnote/pull/537) by @MonsterXia).
- **Inline code `^` and `>` in a table cell are no longer taken for merge markers** — with `enableExtendedTableSyntax` on, a cell counted as a rowspan (`^`) or colspan (`>`) marker whenever its text was `^` or `>`, and the text of `` `^` `` or `**>**` is exactly that once the markup is stripped, so the cell vanished and its neighbour gained a span. A cell is now a marker only when it holds bare text, or a single bare-text paragraph (pandoc grid cells). Plain, padded and paragraph-wrapped markers merge as before; a cell that mixes `^` with an element such as `<br>` no longer merges. An escaped `\^` renders as plain `^` and still merges ([#539](https://github.com/shd101wyy/crossnote/pull/539) by @mohsensc; [vscode-mpe#2163](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2163) reported by @Build101Wsy).
- **Currency dollar signs no longer turn the text between them into a formula** — with the default markdown-it parser, the `$…$` inline rule paired any two dollar signs in a paragraph, so `R$ 10 … R$11`, `$5 to $10` or `use $HOME or $PATH` rendered everything between them as math, swallowing inline code and emphasis on the way. A `$…$` pair is no longer math when the opener is glued to a letter or digit (`R$`, `US$`), as in VS Code's built-in preview, unless it starts a TeX sub- or superscript or command — `H$_2$O` and `cm$^{-3}$` still render; when the span reads as prose about an amount — it starts with one, has a space and no TeX (`$5 to $10`), while `$5$`, `$2x$` and `$1+1=2$` still render; or when the closer follows a space, as in Pandoc, or precedes an amount (`$0.204 … US$ 0,0017`). As in Pandoc, `$ x $` with spaces inside is therefore no longer a formula. The same check applies inside HTML blocks such as `<table>`. Unchanged: the pandoc and markdown_yo parsers, the Markdown export, and MathJax's client-side typesetting, which still scans the rendered text of a note that contains math ([#545](https://github.com/shd101wyy/crossnote/pull/545) by @xlordz).
- **`mermaidConfig.theme` from the config script is no longer overwritten** — the mermaid init scripts (preview webview, HTML export, Open in Browser) unconditionally assigned the `mermaidTheme` setting on top of the user's `mermaidConfig`, so `theme: "dark"` in the config script never took effect while every other key did; per-diagram `%%{init:…}%%` directives worked because mermaid applies them after the global initialize ([#548](https://github.com/shd101wyy/crossnote/pull/548) by @shd101wyy; [vscode-mpe#2457](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2457) reported by @MZMTab). `mermaidTheme` is now a fallback used only when `mermaidConfig.theme` is unset, and the mermaid-CLI PNG path (Pandoc export) resolves the theme the same way.
- **No more console windows popping up on Windows for every diagram, code chunk or pandoc run** — since 0.9.40 the mermaid and wavedrom CLI wrappers spawn through `cross-spawn`, which routes `npx` through a visible `cmd.exe` window on Windows, and pandoc, PlantUML (java), LaTeX, ImageMagick and code-chunk processes were spawned without `windowsHide` too — so a Pandoc export with N mermaid diagrams stole focus N times with flashing console windows ([#547](https://github.com/shd101wyy/crossnote/pull/547) by @shd101wyy; [vscode-mpe#2465](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2465) reported by @daujyungx). Every child process crossnote starts itself now passes `windowsHide: true` (CREATE_NO_WINDOW) — the mermaid/wavedrom/pandoc/PlantUML/LaTeX/ImageMagick/code-chunk paths plus the markdown-yo binary, d2, pdf2svg, ebook-convert and prince — which is a no-op on macOS/Linux and does not affect piped stdio. (One exception: the no-`imageMagickPath` fallback runs through the `imagemagick-cli` package, which shells out internally; set `imageMagickPath` to a real binary to avoid it.)
- **Open in Browser renders correctly in Safari (and Firefox)** — the temp document was written to the OS temp directory but linked the preview's CSS/JS (and images) as `file://` URLs into the crossnote build directory, and Safari and Firefox refuse to load `file://` subresources from outside the document's own directory tree: the page rendered unstyled, and KaTeX equations appeared **twice** — once as the MathML copy and once as the raw spans, because the KaTeX CSS that hides the duplicate never loaded ([#549](https://github.com/shd101wyy/crossnote/pull/549) by @shd101wyy; [vscode-mpe#2452](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2452) reported by @Yue-Zhengyuan). Open in Browser now embeds the assets and images into the temp document, like offline HTML export; Chromium is unaffected either way, and Chrome PDF/PNG export keeps its `file://` links.
- **WaveDrom waveforms render again** — the post-render sanitization added in [#518](https://github.com/shd101wyy/crossnote/pull/518) ran the rendered SVG through DOMPurify, whose default SVG disallow list strips `<use>` — and WaveDrom draws every waveform mark as a `<use xlink:href="#…">` into the skin's `<defs>`, so diagrams rendered as empty boxes with only the text labels ([#550](https://github.com/shd101wyy/crossnote/pull/550) by @shd101wyy; [vscode-mpe#2463](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2463) reported by @Zhu-ZiXuan). `<use>` is now allowlisted in the webview sanitizer — restricted to same-document fragment references (WaveDrom's only pattern), so `javascript:`/`data:` targets and external references are stripped. The sanitizer test now imports the real shipped config instead of a replica that had already drifted.
- **Pandoc export embeds diagram images again** — the intermediate markdown handed to pandoc referenced each rendered diagram PNG with a cache-busting `?0.5319…` query suffix (a webview device that `processGraphs` adds by default); pandoc resolves image paths literally, so `assets/x.png?0.5319…` was a missing file and the docx/PDF shipped without the image while the PNG sat unused in the assets folder — Save as Markdown worked because that path already passed `cacheBust: false` ([#551](https://github.com/shd101wyy/crossnote/pull/551) by @shd101wyy; [vscode-mpe#2350](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2350) reported by @notstrings). The Pandoc converter now passes `cacheBust: false` too.
- **A code fence left open at the end of a list item no longer swallows the rest of the document** — the transformer's own fence tracker accepted a fence _with_ an info string (such as `bash`) as a closing fence, unlike markdown-it; when markdown-it auto-closed a fence because its list item ended (CommonMark container rules the transformer does not model), the tracker was left holding a stale open fence and treated the next fence _with an info string_ as its closer. Every later bare fence was then misread as an opener and received the injected `{data-source-line=…}` attribute — which made it invalid as a closing fence — so everything below collapsed into one giant code block that read as "everything from line N is one formula" ([#552](https://github.com/shd101wyy/crossnote/pull/552) by @shd101wyy; [vscode-mpe#2337](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2337) reported by @LWshu0). A closing fence must now be bare, as in CommonMark, and the tracker resynchronizes at the next real closer.

## [0.9.42] - 2026-10-08

### Bug fixes

- **Pandoc math rendering no longer trips the pandoc 3.11 deprecation warning** — pandoc 3.11 deprecated the bare `--mathjax` and `--katex` flags in favour of `--math-method=…`, and crossnote passed the old flags on every pandoc-parser render — worse than a log line, pandocRender turns any stderr into a visible error block above the document, so every preview of a note with MathJax or KaTeX showed `[WARNING] Deprecated: --mathjax…`. The flags are now chosen per pandoc binary: `--math-method=mathjax/katex` when the configured pandoc understands it (probed once per binary), the legacy flags otherwise — older pandoc rejects the new option outright, so an unconditional switch would have broken every pandoc before 3.11. Output is byte-identical between the two spellings; the probe caches its promise so concurrent parses share one `pandoc --version` run ([#531](https://github.com/shd101wyy/crossnote/pull/531) by @shd101wyy; [#529](https://github.com/shd101wyy/crossnote/issues/529) reported by @nredick).

### Features

- **` ```csv ` code blocks render as tables** — a fenced `csv` block is now parsed with papaparse (the same parser `@import "file.csv"` uses) and shown as an HTML table, with the first row as the header. Quoted cells may contain commas, the delimiter is auto-detected (so `;`-separated data works too), and every cell is HTML-escaped. Add `{code_block=true}` to show the CSV source instead, as with the other diagram blocks. A malformed block shows the parse error in place of the table ([#527](https://github.com/shd101wyy/crossnote/pull/527) by @iryansa; [vscode-mpe#1534](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1534) reported by @8).

### Improvements

- **Large notebooks index meaningfully faster** — profiling the full index build on a 1,850-note notebook (`~/Workspace/Yo`) showed the walk calling stat on every file and then `loadNoteFromDisk` stat'ing each one again to decide whether it was indexable markdown, so every non-markdown file in the tree paid two stats to be rejected, and files within one directory were stat'd and read strictly sequentially. The walk now applies the markdown-extension and `maxNoteFileSize` gates itself (one stat per entry, results handed to the loader) and processes a directory's entries concurrently; subdirectory recursion, `.gitignore` handling, symlink refusal and the runaway-walk warning are unchanged. Measured on the profile notebook: the load phase drops from ~2.6 s to ~2.0 s warm-cache (the gap widens on a cold cache, where the removed stats and parallel reads are more expensive), stat calls fall from ~15,300 to ~8,300 for 1,849 notes, and the index contents are byte-identical. The remaining cost is the per-note markdown-it tokenization (~2.8 s of pure CPU on that notebook), which is sequential single-threaded work; making it cheaper would require either a second, leaner parser instance whose token stream would subtly diverge from the renderer's, or worker threads — both deliberately left out ([#532](https://github.com/shd101wyy/crossnote/pull/532) by @shd101wyy).

### Bug fixes

- **GitHub-style light/dark `<picture>` images show in the preview, and follow the preview theme** — READMEs mark theme variants with `<picture><source media="(prefers-color-scheme: dark)" srcset="…-dark.svg"><img src="…-light.svg"></picture>`. The preview resolved `<img src>` to a loadable URL but left `srcset` relative, so it resolved against the webview document (`vscode-webview://<uuid>/`): whenever the dark `<source>` matched, the browser committed to it and showed a broken image instead of falling back to the `<img>`. `srcset` on `<img>` and `<source>` is now resolved exactly like `src`, one candidate URL at a time, keeping `1x`/`480w` descriptors. This also fixes Open in Browser and Chrome (PDF/PNG) export, which render with absolute `file://` URLs; HTML export keeps relative paths and is unchanged. Inside the preview, `prefers-color-scheme` reports the system scheme, which can differ from the preview theme, so a `<source>` whose `media` is exactly a `prefers-color-scheme` query is now matched against the preview's rendered background (the same test that sets `data-preview-theme`) and re-evaluated when the theme changes — as on GitHub, the image follows the page it is drawn on. Other media queries, and exported HTML (see `exportColorScheme`), keep standard browser behavior ([#521](https://github.com/shd101wyy/crossnote/pull/521) by @eneskemalergin; [vscode-mpe#2271](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2271) reported by @garysassano).

- **`@import` of files without an extension, and data URI images, work again** — since the Obsidian-style link resolution ([#429](https://github.com/shd101wyy/crossnote/pull/429)), `@import "x"` and a lone `![](x)` resolve `x` through `resolveWikilink()`, which appends `.md` when there is no extension. `@import "Caddyfile"` therefore failed with `ENOENT … Caddyfile.md` (before #429 it was shown as a broken image), contrary to the documented "all other files will be rendered as code block" ([vscode-mpe#2236](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2236) reported by @traits); and a `![](data:image/…)` alone on a line was treated as a file import of `data:image/….md` ([vscode-mpe#2241](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2241) reported by @piknockyou). A lone data URI image is now an ordinary image; an extensionless name that exists as written next to the note is imported as that file (and shown as a code block), while `@import "note"` still finds `note.md`; and a target without an extension is treated as an image only for remote URLs and `![](…)` image syntax. markdown-it also accepts `data:image/svg+xml` in `![](…)` now — it already allowed PNG, GIF, JPEG and WebP, and raw HTML `<img src="data:image/svg+xml,…">` already rendered, so this allows nothing new. `javascript:` and `data:text/html` links are still rejected ([#523](https://github.com/shd101wyy/crossnote/pull/523) by @eneskemalergin).

- **`@import` by absolute location works again: Windows paths and `file://` URLs** — since the Obsidian-style link resolution ([#429](https://github.com/shd101wyy/crossnote/pull/429)), an import target that does not start with `/` goes through `resolveWikilink()`, which in the default `relative` mode joins it under the note's folder (`D:\notes\C:\folder\my-style.less`), so `<!-- @import "C:/folder/my-style.less" -->` (which worked up to MPE 0.8.20) no longer found the file. A `file:///C:/folder/my-style.less` URL was handed to the file reader as-is and failed with `ENOENT` ([vscode-mpe#2349](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2349) reported by @suminosin). Windows drive and UNC paths are now used as written, and `file://` URLs are read from the file they name. A `file://` `.css` import is still linked by its `file://` URL, which the VS Code preview cannot load; `.less` is compiled inline and works. A leading `/` still means the project root. `.js` imports keep their notebook-directory-only rule, and a `file://` `.js` import still emits no script ([#524](https://github.com/shd101wyy/crossnote/pull/524) by @eneskemalergin).

- **Local image and link URLs are no longer double-encoded, and `@import` images load again outside the preview** — since `addFileProtocol()` switched to `pathToFileURL()` ([#468](https://github.com/shd101wyy/crossnote/pull/468)), `resolveFilePath()` fed it link text that was already a URL: markdown-it percent-encodes `![](图.png)` to `%E5%9B%BE.png`, so Open in Browser and Chrome (PDF/PNG) export, which render with absolute `file://` URLs, got `%25E5%259B%25BE.png` and the image was missing ([vscode-mpe#2441](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2441) reported by @NarrowWoodBridge); and the `?cache-buster` that `@import "image.png"` appends became part of the file name (`image.png%3F0.55`), which broke imported images in Open in Browser and Chrome export and in hosts that map file paths to URLs themselves (such as `crossnote serve`). HTML export keeps relative paths and was not affected ([vscode-mpe#2328](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2328) reported by @ahoy123). `resolveFilePath()` now splits the `?query#fragment` off the link, decodes the path once, resolves it, and re-attaches the suffix to the URL the host built, so hosts always receive a real file path. `@import` images now write their path as a URL (`#`, `?`, `%`, spaces and parentheses escaped) instead of only replacing spaces. A file whose name contains a literal `%xx` sequence is now read the way a browser reads the link (`a%20b.png` means `a b.png`). Notebook-root-relative destinations in relative renders (/img.png with useRelativeFilePath) are now written as URL paths (forward slashes, %, #, ? and spaces escaped) with the query/fragment preserved, instead of raw OS paths. As a side effect `![](dark.png#gh-dark-mode-only)` and `[x](other.md#section)` keep their fragment instead of having it encoded into the file name ([#522](https://github.com/shd101wyy/crossnote/pull/522) by @eneskemalergin).

## [0.9.41] - 2026-09-27

### Security

- **WaveDrom diagram labels can no longer inject live SVG event handlers (XSS bypass of the #2315 eval fix)** — the [0.9.29 fix](#0929---2026-06-05) neutralized `eval` by normalizing `<script type="WaveDrom">` bodies to inert strict JSON, but valid-but-malicious _data_ passed through untouched: WaveDrom's `tspan.parse()` hands non-string label values to the renderer verbatim, so an array-valued `name` like `["image", {href: "missing.png", onerror: "alert(1)"}]` is interpreted as an SVG element description. The bundled client-side renderer builds that element (and its event handler) when the document is opened — _after_ server-side HTML sanitization has finished — so opening an exported HTML file executed the handler with code chunks disabled, and a hosted export ran the script in the page's origin. The normalization step now also scrubs the parsed diagram data: `on*` keys and `javascript:`/`vbscript:`/`data:text/html` URLs are stripped from every nested object; SVG element arrays that execute script, embed an HTML document (`script`, `handler`, `foreignObject`, `iframe`, `embed`, `object`, `applet`), or retarget attributes via SMIL (`animate`, `set`, `animateMotion`, `animateTransform`) are dropped; and because WaveDrom's markup library (onml) stringifies attribute names/values and text children into SVG _without XML escaping_, any `"`/`<`/`&` in those positions is XML-escaped so it can no longer break out of the generated markup and inject new attributes or elements. Safe element labels (e.g. `["image", {href: "icon.png"}]`) and ordinary label data render exactly as before — escaping round-trips through the renderer's XML parser, which also fixes image-label hrefs containing `&` (previously they made the whole diagram fail to parse). The fix covers every consumer — preview, presentation mode, and HTML export — since they all read the same sanitized script body, and the preview additionally sanitizes the rendered SVG output before inserting it into the DOM (defense in depth, matching the mermaid/tikz rule). Verified in real Chromium: the unsanitized payloads demonstrably execute, the sanitized ones render inert. Reported by @avrlab233 as a bypass of CVE-2026-11422.

## [0.9.40] - 2026-09-25

### Security

- **Refuse to index a notebook rooted at the user's home directory** — the [#2376 containment fix](#0933---2026-09-01) refused filesystem roots (`/`, `C:`) but not the home directory, and hosts can legitimately produce `~` as a notebook root: vscode-markdown-preview-enhanced resolves a markdown file that lives outside every workspace folder to its parent directory, so a loose file opened directly from `~` made the note-index walk (wikilinks, backlinks, tags, graph) recursively stat and read everything under the home directory. On macOS that walks `~/Library` — Mail, Messages, iCloud data, thousands of TCC-denied paths — producing sustained CPU and a wall of permission errors, the same symptom the original fix closed. Home-directory notebooks are now refused exactly like filesystem-root notebooks (one-time warning, indexing skipped). The comparison is case-insensitive on Windows, where the vscode-uri round-trip lowercases the drive letter (`C:\Users\…` → `c:\Users\…`) and an exact match would silently no-op ([vscode-mpe#2376](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2376) reported by @prawnsalad).
- **A runaway note-index walk now announces itself** — when a single refresh stats more than 10,000 filesystem entries, crossnote logs one warning naming the notebook root, once per notebook. The original #2376 report had to be diagnosed from 1,200 `EACCES` log lines with nothing pointing at who produced them; this makes the next such report actionable on its own.
- **The mermaid and wavedrom CLI wrappers no longer run through a shell (CVE-2022-45026)** — `tools/mermaid.ts` spawned `@mermaid-js/mermaid-cli` with `shell: true`, so the PNG output path it was handed reached cmd.exe/sh as part of a command line rather than as an argument. That path is built from the diagram's `filename` attribute — untrusted markdown — plus the notebook's `imageFolderPath` and project directory, and only the basename passes `sanitizeImageFilename()`; the directory part was never checked, so a project or image folder whose name contains a shell metacharacter was enough to inject a command on export. `tools/wavedrom.ts` had the identical pattern. Both now spawn through `cross-spawn` with no shell of our own, matching the shell-free spawning of `tools/pdf.ts` and `tools/latex.ts`, which were hardened in [0.9.29](#0929---2026-06-05). Windows still resolves the launcher correctly: `cross-spawn` routes `npx` through `cmd.exe` itself with cmd metacharacters escaped — plain `spawnSync('npx.cmd', …)` cannot work there at all, since Node ≥ 18.20.2 (CVE-2024-27980 hardening) refuses to launch `.cmd`/`.bat` files without a shell and throws `EINVAL` ([#512](https://github.com/shd101wyy/crossnote/pull/512) by @Waynting; [#274](https://github.com/shd101wyy/crossnote/issues/274) reported by @yuriisanin).

  This also fixes a long-standing non-security failure: `shell: true` joins argv with plain spaces and quotes nothing, so exporting a mermaid or wavedrom diagram from any project whose path contains a space produced a broken command. Those paths are now passed as single literal arguments.

  `tools/magick.ts` still shells out — `imagemagick-cli` builds a command string for `child_process.exec` — so `sanitizeImageFilename()` remains in place as defense in depth.

### Bug fixes

- **Local fonts and images in `.crossnote/style.less` load again** — a relative `url(...)` in the user stylesheet (`@font-face { src: url('fonts/MyFont.woff2') }`, `background-image: url(./bg.png)`) never resolved: the compiled CSS is inlined into a `<style>` tag, so the browser resolved those references against the _preview document_ rather than against style.less — inside a VS Code webview that is `vscode-webview://<uuid>/`, where nothing exists. Local fonts silently fell back to the default while remote ones (Google Fonts, any `https://` URL) kept working, which is what made the failure look arbitrary ([vscode-mpe#2424](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2424) reported by @patriknusszer). Relative references are now resolved when style.less is loaded — the last point at which its own directory is known, since a host may concatenate the global and workspace stylesheets into one `globalCss` afterwards — and turned into loadable URLs at render time (`vscode-webview://…` in the preview, `file://…` for exports and `crossnote serve`) ([#513](https://github.com/shd101wyy/crossnote/pull/513) by @Waynting). Absolute URLs, `url(#fragment)` paint-server references, paths that escape the stylesheet's directory, and references to files that do not exist are all left exactly as they were. Root-relative `url(/x)` is left alone at load time but — being textually identical to an already-resolved POSIX path — is treated as a filesystem-absolute path at render time. On Windows the load-time resolution also survives drive-relative notebook roots (`crossnote serve`/`build-wiki` round-trip plain `C:\…` paths through `URI.parse`, which drops the drive letter): the stylesheet directory is normalized through `path.resolve` before the containment comparison, and the CSS string escapes are undone before the path is mapped, so hosts receive real filesystem paths.
- **`crossnote serve` keeps root-relative `url(...)` in style.less working** — a follow-up to the entry above: treating root-relative references (`url(/files/bg.png)`) as filesystem-absolute paths at render time sent them through serve's URL mapper, which recognized none of its own routes and fell back to `file:///files/bg.png` — a URL a browser refuses to load from an `http://127.0.0.1` page, so a reference that had loaded before the rewriting landed silently broke. Serve's mapper now recognizes its own route prefixes (`/files/`, `/assets/`) and passes them through unchanged, letting the page resolve them against the origin; genuinely absolute paths outside every served root keep the `file://` fallback ([#516](https://github.com/shd101wyy/crossnote/pull/516) by @shd101wyy).

### Improvements

- **Vendored mermaid upgraded from 11.17.2 to 12.0.0** — the preview and the offline/CDN HTML export now render diagrams with mermaid 12 (the CDN fallback URL and `package.json` follow along; the bundle stays mermaid's official jsDelivr dist build, now ~5.5 MB). mermaid 12 declares `engines.node >= 22.12.0` and its sources target ES2024, which would clash with crossnote's Node 18 runtime floor — but crossnote never executes the mermaid npm package in Node (the `MermaidConfig` import is type-only), and the shipped IIFE bundle still parses on Node 18 and contains no ES2024 runtime APIs newer than the VS Code webview floor of Electron 25 / Chromium 114 (no `Promise.withResolvers`, `Object.groupBy`/`Map.groupBy`, or `Array.fromAsync`). Two guard tests lock those properties in — the bundle must keep parsing under the CI Node 18 and must not reference Chromium 116+ APIs — so a future mermaid bump cannot silently break older webviews.

## [0.9.39] - 2026-09-20

### Features

- **Every export format works in `crossnote serve`** — the preview's Export submenu there offered only "Wiki"; it now carries the full set the VS Code extension has (HTML offline/CDN, Chrome (Puppeteer) PDF/PNG/JPEG, Prince PDF, ePub/Mobi/PDF/HTML eBooks, Pandoc, and save-as-Markdown). The serve server runs the same engine exporters the extension host does and reports the destination through a notification toast (presentation-mode Prince returns the print-it-yourself link, as in the extension). Exporters needing external binaries follow their config as usual — Chrome auto-detects when `chromePath` is empty, and a missing binary surfaces as an error toast. The read-only standalone wiki keeps the submenu hidden (it has no host process). The server also no longer dies over a third-party library leaking a promise rejection — puppeteer's launch-failure cleanup on Windows does exactly that (EBUSY unlinking its temp profile), so the serve process now logs unhandled rejections and keeps serving, and Chrome's browser shutdown errors after a successful export are swallowed.

### Bug fixes

- **`--vscode` serve no longer corrupts `settings.json` with a trailing `//` comment** — inserting a new `markdown-preview-enhanced.*` key appended its separator comma directly after the last entry, but when that entry is a commented-out setting the comma lands _inside_ the comment: the new key ends up without a separator and the whole file stops parsing. The damage then cascaded silently — the VS Code settings layer failed to load (so the preview fell back to the default light theme and the zen toggle appeared dead) and every later theme/zen change refused to edit the "unparseable" file, so switching themes stopped working entirely. The writer now tries each separator placement and keeps the first whose result still parses (never writing a file the lenient reader cannot load), and a failed persist surfaces as an error toast in the app instead of only in the server console.

- **Zen mode toggles the preview, not the shell** — the context menu's "Zen Mode" item in `crossnote serve` and the standalone wiki hid the app shell's title bar while leaving the preview untouched: the preview's `enablePreviewZenMode` config was never flipped, so the item always left the preview in zen mode and could never turn it off — which also made "Open In-preview Editor" (hidden while zen is on) unusable. The item now flips `enablePreviewZenMode` exactly like the extension's setting toggle: the serve server persists the flipped value and reloads every preview with it (the same `configChanged` reload a theme switch triggers), and a wiki file stores the override in `localStorage` (keyed per wiki, defaulting to the value the file was built with, which now ships in the payload) and re-assembles its open tabs. The shell-level zen mode introduced with it — the hidden title bar, the "Exit zen mode" button, the `__serverAppZenMode` message and its Esc forwarding, and the welcome card's "Esc — exit zen mode" hint — is removed; Esc inside a preview keeps its preview meaning (toggling the outline).

### Improvements

- **The preview notice stays readable** — the transient alert (e.g. "The in-preview editor is unavailable in Zen Mode…") auto-dismissed after 4 s and sat at the bottom of the preview; it now renders at the top, keeps itself on screen for 10 s, and gains a close button for dismissing it early. The close label is localized in all eleven languages.
- **`About ▸ Crossnote` shows the logo on the right** — the logo moved from the left of the label to after it (now 20px, up from 15px — the menu's other icons render at ~19px), lining up with the trailing 😊 of "Sponsor This Project 😊" below.
- **Typedoc on GitHub Pages deploys again, and the README drops `[WIP]`** — the Pages deployment workflow only triggered on pushes to `master`, which has been dormant since 0.9.31 (2026-06) while every release lands on `develop`, so https://shd101wyy.github.io/crossnote/ went months without current API docs. The workflow now deploys on pushes to `develop` too (manual dispatch defaults to `develop`), and the README heading no longer says `[WIP]`.

## [0.9.38] - 2026-09-20

### Features

- **Graph view follows the shell theme and the focused note** — the graph pane was stuck in light mode outside VS Code (it only sniffed VS Code's vscode-dark body class) and never highlighted the focused note. The shell now pushes its light/dark mode to every frame (`__serverAppShellTheme`, alongside the zen-mode signal), which the graph view applies immediately — including live re-toning when the title-bar toggle flips; outside VS Code it initializes from the OS color scheme until the shell's mode arrives. The active node now follows the focused preview like VS Code's sendActiveFile: whenever the active tab changes, the shell tells each graph pane the focused note's graph-relative path (the last focused note stays highlighted while the graph tab itself is focused). Node ids are also posix-normalized on receipt, so notes in subdirectories match on Windows (ids may carry backslashes there).
- **Light/dark shell theme matching the preview theme** — the serve app and the standalone wiki chrome (title bar, tabs, panes, welcome card, file picker) was dark-only; it now follows the tone of the first workspace's preview theme (light themes like `github-light.css` → light chrome, dark themes → dark chrome; previews themselves keep their own per-workspace themes, and multi-root setups follow the first root's config — the one that anchors the shell). Themes without an opinion (`none.css`, unknown names) follow the OS color scheme. A sun/moon toggle on the title bar flips the chrome and persists the choice in `localStorage`, overriding the theme-derived mode until cleared. In serve, switching the preview theme from the context menu re-tones the chrome live; in the wiki, the chrome follows the stored theme selection.
- **Graph view opens as a pane, and works in the standalone wiki** — the preview footer's graph view button no longer opens a separate browser tab: the graph view now opens beside the active pane (like VS Code's `ViewColumn.Beside`), as a "Graph" tab in the tab strip; clicking it again refreshes its anchor note in place, and exactly one graph tab exists at a time. The wiki supports it too: the graph data (built from the note index at export time) and the graph-view bundle are embedded in the file, the pane's sandboxed frame reads them through a shim, and node clicks resolve back into the wiki by note key.
- **Backlinks work in the standalone wiki** — every note's backlinks are computed at export time and embedded in the payload (paths scrubbed to note keys; the reference snippets' link hrefs rewritten to `file:///<key>` so they navigate inside the wiki), and the shell answers the preview's `showBacklinks` request directly — same message the extension and the serve server send. The footer's "Toggle backlinks" and "Open graph view" buttons are no longer hidden in the wiki.
- **Theme switching works in the standalone wiki** — the preview's right-click menu (Preview Theme / Code Block Theme / Reveal.js Theme) now switches themes in a wiki file, persisting the choice in `localStorage` (keyed per wiki) and re-rendering the open tabs with it — same reload semantics as the serve server's theme change. Every available stylesheet (~300 KB) ships in the file once: the three theme slots use stable `crossnote-wiki-theme:<slot>` tokens that the shell resolves against the stored selection when assembling a note, `auto.css` code-block themes follow the (possibly just switched) preview theme via the embedded resolution map, and the page's config meta is rewritten so the menu marks the active theme. Unknown stored names (an older build of the file, or a different wiki sharing the origin's storage) fall back to the build-time themes per slot.
- **Graph view and backlinks work in `crossnote serve`** — the preview footer's graph view button now opens the graph view as a browser tab of the serve server: the page runs the unmodified graph-view webview bundle behind an injected shim that fetches the graph from the new `/api/graph` endpoint (first call walks the vault, later ones hit the note cache) and relays node clicks back to the app tab, opening the note there; view settings persist in the page's localStorage. The backlinks toggle computes real backlinks server-side from the note index and delivers them into the preview over a new `iframeMessage` SSE event — no more eternal loading spinner. Both buttons are hidden in the read-only wiki, which has no note index behind it.
- **Empty panes can be closed** — after splitting, a pane showing only its welcome card had no way to be dismissed. Empty panes now have a close button in their tab strip (`removePane` removes the pane and collapses single-child splits; the last pane stays). The welcome card of a wiki also describes the snapshot ("a read-only snapshot of N notes from <folder name>") instead of a markdown preview server, and shows no absolute paths.
- **Wiki notes are keyed by root-relative paths** — the standalone wiki file no longer carries the exporting machine's absolute paths anywhere (payload keys, `sourceUri` in the embedded pages' config, recents, tab titles); multi-root keys are prefixed with the root's folder name. The "Open file" buttons also use a search icon instead of the download-style arrow.
- **`Esc` exits zen mode from inside previews** — the welcome card advertised "Esc — exit zen mode", but with focus inside a preview (the common case) Esc toggled the sidebar TOC and never reached the app, so zen mode could only be left by clicking its button. The injected frame shim now learns from the shell whether zen mode is active (`__serverAppZenMode`) and forwards Esc to it in that case — the TOC toggle keeps Esc when zen is off, the promise on the welcome card becomes true, and both the serve server and wiki files get the behavior.
- **The crossnote app uses the real crossnote logo** — the titlebar and welcome card showed a placeholder "c" glyph; both now show the crossnote logo (vendored from [crossnote-app](https://github.com/0xGG/crossnote-app)'s `public/logo.svg`, inlined as a data URI so it travels inside standalone wiki files too).
- **`About ▸ Crossnote` context-menu item** — the preview's About submenu gains a "Crossnote" entry (the logo on its left) opening https://github.com/shd101wyy/crossnote — in the VS Code extension (via the new `openCrossnote` message and host command), the serve server and standalone wiki alike.

### Bug fixes

- **Previews opened from links showed only "Something is wrong" (serve)** — tabs are keyed by whatever string opened them, and the three producers disagree: the file picker and the watcher hand out native paths (`c:\…\x.md`), link resolution produces posix-style ones (`c:/…/x.md`), and the server echoes `path.resolve`d native paths. The app routed SSE updates (`updateHtml`, `iframeMessage`) and file deletions by exact string match, so an update for `c:\…\ASYNC_AWAIT.md` never reached the tab keyed `c:/…/ASYNC_AWAIT.md` — the preview hung on its loading screen while the same file opened fine from the picker. Routing now compares spellings tolerantly (`sameServeFile`: separator-insensitive always, case-insensitive for windows drive paths, posix stays case-sensitive), and opening a file that is already open under another spelling activates the existing tab instead of duplicating it.
- **Serve previews and wiki exports from the extension showed dead `file:///` image links on Windows** — VS Code hands hosts workspace paths with a lowercase drive letter (`c:\…` from `fsPath`) while the engine normalizes paths to `C:\…` (through vscode-uri), and the serve URL mapper's root-containment check compared case-sensitively — so every workspace file fell through to the `file:///` fallback: preview images 404'd in the browser and wiki exports embedded `file:///` srcs instead of data URIs (the request gate also 400'd URLs whose drive-letter case differed from the spawn). `isPathWithinRoot` now compares case-insensitively on Windows (posix stays case-sensitive; the name-prefix sibling still fails), covering the serve mapper, the `/files` mount resolver, the request gate and the wiki builder's asset/image mapping alike.
- **Preview images display again in `crossnote serve` (and load reliably in the wiki)** — the preview app appends a `<base href={sourceUri}>` on load so interactive vega can read local data files, but in the serve server that base pointed at a local filesystem path, hijacking every root-relative URL: preview images resolved to `file:///C:/files/…` and rendered blank although the server served them fine. The base is now only injected in the VS Code webview (the one context where it is meaningful). Wiki image embedding also resolves percent-encoded srcs (`./my%20image.png`) against the decoded filename, and remote `http(s)` images are fetched once per build and embedded as data URIs (10s timeout, 8 MB cap, best-effort — a URL that fails keeps its remote reference), making the wiki a truly self-contained file in the TiddlyWiki sense.

## [0.9.37] - 2026-09-19

### Features

- **The standalone wiki is now a read-only `crossnote serve`** — `crossnote build-wiki` no longer packs the notes into a custom shell with its own file-list sidebar: the single file now embeds the _serve app itself_ (titlebar, tabs, split panes, `Ctrl/Cmd+P` fuzzy picker, zen mode) and every note as a regular preview page — the exact page the serve server renders at `/preview?file=…` — shown in sandboxed (`allow-scripts`) iframes. The shell replays each note's `updateHtml` payload when its frame finishes loading, the same message the serve server broadcasts, so previews initialize identically (live-bound links, TOC sidebar, diagrams, math). Shared assets (preview.js, mermaid, KaTeX/MathJax, themes, `@import`ed workspace js/css) are stored once and referenced by `crossnote-wiki-asset:<id>` tokens that the shell inlines when a note is opened; stylesheet `url(…)` references (KaTeX and Font Awesome fonts) are rewritten to data URIs at build time so inlined styles keep working without a base URL; local images travel as data URIs in both the first-paint `data-html` and the update payload. Note-to-note links resolve against the embedded payload (opening a tab), non-note targets get an explanatory toast, and external links open new browser tabs. Everything writable is hidden or inert via the new `WebviewConfig.isWiki` flag (`wiki-readonly` body class): the Edit Markdown submenu, the in-preview editor, code-chunk run buttons, task-list checkbox toggles and every export — the file is read-only by construction. The old `src/wiki-app` client is gone. `MarkdownEngine.generateHTMLTemplateForPreview` accepts an optional `parsedOutput` so callers that need the parse result anyway (the wiki builder, which also ships it as the update payload) don't render every note twice.
- **`Export ▸ Wiki` replaces the top-level "Export standalone HTML (wiki)" context-menu item** — the wiki export moved under the existing Export submenu and is now called simply **Wiki** (like **Pandoc** next to it). The Export submenu is also shown in the standalone serve app — where it contains just the Wiki item, since the other exports need a VS Code host — and is hidden entirely in the read-only wiki.

### Bug fixes

- **Inter-note links work again in `crossnote serve`** — the serve server rewrites local link hrefs to its `/files/…` mount, but the browser app resolved clicked hrefs as if they were bare root-relative paths, producing `<root>/files/notes/other.md` — a path that doesn't exist — so clicking a wikilink or a markdown link to another note opened a "Failed to render" tab. The app now undoes the mount prefix (honoring the `?root=` hint the mapper adds for multi-root setups) before resolving, so clicked links open the actual target note.

### Tests

- **NUL bytes in a document don't truncate the preview** — regression tests for [vscode-mpe#2394](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2394), where a document containing a `\0` byte reportedly rendered only up to that byte. The pipeline was audited end-to-end (file read → front matter → parser → render enhancers → sanitizer → the `data-html` attribute the preview template embeds in `<body>` → the VS Code webview transport) and is NUL-safe: markdown-it's normalize rule — and markdown_yo likewise — replaces `\0` with U+FFFD before tokenization, so no raw NUL reaches the output and everything after the byte keeps rendering. The new tests lock that in for both parsers, for NULs in paragraphs, code blocks, inline code, headings, inline raw HTML and at the document start, and assert the preview template never contains a raw NUL, so a future parser or transformer change cannot silently reintroduce truncation.

## [0.9.36] - 2026-09-14

### Features

- **`crossnote build-wiki` CLI — single-file read-only wiki (a la TiddlyWiki)** — `npx crossnote build-wiki [directory…] [-o index.html]` packs the directories' markdown notes into one standalone HTML file: every note is rendered through the regular HTML export pipeline (CDN-hosted KaTeX/MathJax/mermaid/wavedrom/vega assets, local images and SVGs embedded as data URIs so the file travels on its own) and the documents are embedded into a shell with a small client-side app — a fuzzy-filtered file list and a `sandbox="allow-scripts"` iframe showing one pre-rendered note at a time, with note-to-note links resolving inside the wiki, external links opening new tabs, and task-list checkboxes disabled. Read-only by construction: nothing in the file can write anywhere. Config resolution matches `serve` (`defaults ← VS Code settings with --vscode ← global crossnote config ← <directory>/.crossnote`, per directory); notes that fail to render are reported and skipped, and the build prints the output size. The engine method behind it is factored out of `htmlExport` as `MarkdownEngine.htmlExportDocument()` (renders the exact export document without touching the filesystem; `htmlExport` now calls it), the per-directory Notebook bootstrap is shared with `serve` (`createNotebooksForDirectories`), and `buildWiki` is exported from the library for host applications. The preview context menu gains an **Export standalone HTML (wiki)** item — hidden in the web extension — which builds the same file: `crossnote serve` writes it next to the notes as `crossnote-wiki.html` (timestamped if that exists, so re-exports never clobber) and reports the path via a new `notification` SSE event that the server app shows as a toast.
- **`crossnote serve` CLI — standalone markdown preview server with a browser app** — `npx crossnote serve [directory…]` starts an HTTP server (default `http://127.0.0.1:3000`) that renders the directories' markdown — multiple directories are supported like a VS Code multi-root workspace (each folder keeps its own `.crossnote` config; `/files` URLs carry a root hint so same-named files never collide) with the same preview as the VS Code extension. The browser app (`/`) provides a VS Code–like layout: a `Ctrl/Cmd+P` fuzzy file picker, tabs, resizable split panes, tab drag & drop (drop on a pane edge to split there), zen mode, and a welcome page. Previews run the unmodified webview bundle in same-origin iframes behind an injected `acquireVsCodeApi` shim; the webview↔host protocol is relayed over HTTP/SSE, so disk changes re-render previews live, the in-preview editor writes back to the file, task-checkbox clicks toggle the source, and code chunks run when `enableScriptExecution` is on. Config follows the extension's merge order (`defaults ← VS Code settings with --vscode ← global crossnote config ← workspace .crossnote`); theme changes persist to VS Code `settings.json` (comment-preserving) or the global `config.js`. Host-only context-menu items (open-in-browser, exports, image helper, …) are hidden via the new `WebviewConfig.isServerApp` flag. The HTTP server is hardened for its loopback context: requests are gated on `Host`/`Origin` naming the server itself (websites open in the same browser cannot drive `/api/command` — which runs code chunks and writes files — and DNS rebinding cannot read responses), and HTML/SVG/XML files served from the directories are delivered with a `CSP: sandbox` header so a document from an untrusted repository never executes same-origin script against the app. The CLI is also embeddable by host applications: it is importable as `crossnote/cli`, `--json` emits a machine-readable startup line, and `--build-dir` points it at a host-provided build directory — the surface used by vscode-markdown-preview-enhanced's server command.
- **`notebook.trustedScriptRoots` — head.html scripts can load from host-named directories** — The 0.9.35 opt-in (`notebook.previewScriptsEnabled`) re-enabled `<script src>` tags in `.crossnote/head.html`, but only for files inside the notebook directory, so the _global_ config directory's head.html (whose whole point is behaviour the user wants in every preview) could not load the scripts sitting next to it — those files live outside every workspace. Host applications can now set `Notebook.trustedScriptRoots: string[]` (absolute paths, default `[]`) to name extra roots — e.g. the `markdown-preview-enhanced.configPath` directory, taken from its user-scope value only, so a repository's `.vscode/settings.json` cannot redirect the "global" directory at itself. When opted in, a relative `src` that doesn't resolve inside the notebook directory is tried against each trusted root; the first candidate that is an existing file and contained (realpath, symlinks included) in the notebook directory or a root is kept and rewritten to a file URL. Inline scripts, URL-scheme sources, the `@import "*.js"` channel (still notebook-directory-only — it is untrusted note content, unlike the host-passed head.html), and the script-stripping export paths are unchanged. Like `previewScriptsEnabled`, the field is deliberately not part of `NotebookConfig`: repository files can never name a trusted root ([#446](https://github.com/shd101wyy/crossnote/issues/446), proposal by @brian-mann).

### Security

- **Fix script smuggling through body-leading head.html content** — `resolvePathsInHeader` stripped `<script>` tags from the parsed head.html tree but returned `$('head').html() || header`: when the fragment's content landed in `<body>` instead of `<head>` (any leading text, `<div>`, `<p>`, … — the parser routes body elements there), the stripped head came back as the empty string, the `||` fell back to the _raw_ header, and the very scripts that had just been removed were shipped into the preview `<head>` unstripped — partially defeating the [0.9.31](#0931---2026-06-08) hardening (GHSA-mcwg-4j78-qwv3) for such head.html files. A script-only head.html with no trailing newline hits the same empty-head path. The fallback now only triggers when there is no `<head>` at all; an emptied head correctly returns `''`. Found while testing the trusted-script-roots feature above, whose script-only global head.html hits the same empty-head path whenever a tag is removed, and separately reported by @brian-mann ([GHSA-hjgv-rx62-wgjj](https://github.com/shd101wyy/crossnote/security/advisories/GHSA-hjgv-rx62-wgjj)) — including the comment-leading variant, which was verified vulnerable the same way.

### Bug fixes

- **Code text is selectable again in blocks using `{highlight=...}`** — the band wrapper is an absolutely positioned overlay whose box covers the full width of every line preceding a band, and its only content is the invisible newlines that push the band down. Mousedown landed on the wrapper instead of the code, so dragging selected its newlines and no code text — in the lines above a highlight nothing could be selected at all ([vscode-mpe#2409](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2409) reported by @chz-cn). `pointer-events: none` now lives on the wrapper (inherited by the band, which previously declared it redundantly), so the whole overlay stays out of hit-testing in every theme and export path.
- **`{highlight=...}` bands no longer paint over the code text** — the absolutely positioned highlight bands rendered above the code, so with the github-dark code theme (opaque band) the highlighted lines were completely hidden, and with the vscode code theme (translucent band) the token colors were washed out by the overlay ([vscode-mpe#2403](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2403), [vscode-mpe#2404](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2404), follow-ups to #2378, reported by @chz-cn). The shared `style-template.css` now raises the `code` element — and the line-number gutter — above the bands, turning them into an underlay in every theme and export path; github-dark's dead `pre[class*='language-'] > code[class*='language-']` guard (its `code` never carries a `language-` class, so the selector never matched crossnote markup) is removed.

## [0.9.35] - 2026-09-08

### Improvements

- **Pin development and CI to Node.js 18** — the VS Code extension host runs Node 18, which lacks globals such as `File` that Node-20-only dependency releases require, so a green test run on Node 20+ proves nothing for real users. All GitHub workflows now install Node 18.17.1 from `.tool-versions` (previously Node 20), and the Nix dev shell brings `nodejs_18` via a pinned nixpkgs-24.11 import, since the rolling nixpkgs channel no longer packages EOL Node 18. The pre-commit toolchain moves with it: lint-staged is held to 15.x, the last line that loads on Node 18 (16.x requires Node ≥ 20.17), and sharp moves to the 0.34.x line — 0.35's prebuilt platform binaries declare Node ≥ 20.9 and get skipped entirely by installs on Node 18, which made graph rasterization fail with `Could not load the "sharp" module` ([#493](https://github.com/shd101wyy/crossnote/issues/493) reported by @qiyu-lu).

### Bug fixes

- **Keep Crossnote loadable on its supported Node.js 18 runtime** — pin Cheerio to 1.0.0 instead of allowing its prerelease range to resolve to Node.js 20-only releases that fail with `ReferenceError: File is not defined`. The declared minimum is now Node.js 18.17, matching Cheerio's runtime requirement ([#493](https://github.com/shd101wyy/crossnote/issues/493) reported by @qiyu-lu).
- **The hover "…" action button no longer flashes at the preview's top-right corner while moving the pointer between blocks** — the button is anchored to the hovered block through a class that the un-hover listener stripped a frame before the button unmounted, so for that frame it re-anchored to the preview container. The highlight and the button now stay on the last hovered block until another block is hovered or the pointer leaves the preview, so scanning the document no longer makes the button strobe on and off.
- **"Open In-preview Editor" stays in the context menu in Zen mode** — the item was hidden there, so users in Zen mode had no discoverable path to the feature. Clicking it in Zen mode now shows a notice explaining that the editor is unavailable until Zen mode is disabled (translated in all supported preview languages). Presentation mode still hides the item, as before.

### Improvements

- **Azerbaijani (az) localization for the preview UI** — the context menu, footer, top bar, backlinks panel, image helper, in-preview editor strings and notices now ship in Azerbaijani (`vscode.env.language: az`), joining the existing ten languages.

## [0.9.34] - 2026-09-05

### Improvements

- **Cheaper preview updates while editing** — Every preview refresh (each debounced keystroke with live update) copied the full rendered HTML into a React state variable, re-rendering the entire webview component tree with a multi-MB string on large documents. The state was write-only — no component ever read it — so it is removed; the post-update light/dark background re-detection now keys off the existing `markdown` state instead.
- **In-preview editor: stop accumulating line decorations and trim default editor chrome** — The jump-to-line effect re-ran after every preview update while the editor was open and called `createDecorationsCollection` each time, accumulating a new decoration collection per update; it now reuses a single collection and replaces its content. The minimap (pure render cost in a small inline editor) is disabled and the editor no longer scrolls past the last line.
- **Cache Prism highlighting and KaTeX rendering across preview updates** — Every preview refresh re-highlighted every code block with Prism and re-rendered every formula with KaTeX from scratch, so editing a code- or math-heavy note re-processed all of its unchanged blocks on each keystroke. Both renderers now keep a bounded, content-keyed LRU cache (Prism: 200 entries, blocks ≤ 64 KB; KaTeX: 1000 entries, formulas ≤ 16 KB, keyed on the KaTeX config fingerprint so config changes miss the cache). Rendered output is byte-identical. On a 195 KB document with 240 code blocks and 360 formulas this cuts a typical edit-keystroke render from ~540 ms to ~460 ms, with the full re-parse pipeline (dominated by the cheerio enhancement passes) remaining as the next bottleneck.
- **Reuse the sidebar TOC markdown-it instance** — `parseMD` built a fresh markdown-it instance with the full plugin chain (18 plugins) on every render just to generate the sidebar TOC HTML. The instance is now created lazily once per notebook and reused (`this.md.options` never change after construction).

### Bug fixes

- **In-preview editor no longer fetches monaco from a CDN — "Open In-preview Editor" works offline** — Right-clicking the preview and choosing _Edit Markdown → Open In-preview Editor_ mounted the editor shell but loaded the actual monaco editor at runtime from `cdn.jsdelivr.net` (`@monaco-editor/loader`'s default). When that CDN was unreachable — offline, firewalled, or jsdelivr blocked — the editor stayed on "Loading editor..." forever, so the menu item looked like it did nothing ([vscode-mpe#2164](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2164) reported by @CVStratACGrant). The webview now calls `loader.config({ monaco })` with the locally bundled monaco-editor, so the editor opens instantly with zero network requests. monaco-editor is upgraded from 0.43.0 to 0.55.0 (the newest version whose `exports` map still allows the `esm/vs/editor/editor.api.js` import this repo's CommonJS TypeScript resolution requires; 0.56 rewrote its subpaths and would need a repo-wide `moduleResolution` switch).
- **"Open In-preview Editor" no longer silently does nothing when the preview has no visible end-of-document anchor** — The menu item attached the editor to the first `.final-line` element in the page and gave up when none existed. Two visible failures: while a render was in flight the _hidden_ preview element also holds a `.final-line` copy, so a click there portaled the editor into an invisible element (and the next render pass deleted it), and in zen mode (or when a file has no source map at all) no usable anchor existed. The item now scopes its lookup to the real preview container, skips invisible elements, and — when none is found — appends a fresh anchor at the end of the preview so the editor always opens. The item is now hidden in zen mode, where the in-preview editor cannot be shown at all (like presentation mode).
- **`deleteNote(path, true)` no longer deletes a file that exists at the path** — the `alreadyDeleted` flag was wired backwards: passing `true` (which Markdown Preview Enhanced's file watcher does for every deletion event) guaranteed the `unlink()` branch ran instead of skipping it. When Git removed and then recreated a Markdown file during a branch checkout, the watcher's delayed deletion notification deleted the freshly recreated replacement — data loss that surfaced as unstaged deletions in `git status`. In the common case where the file really was gone, `unlink()` also rejected with ENOENT before the note's relations and search entry were cleaned up. `deleteNote` now only unlinks when asked to perform the deletion itself (`alreadyDeleted: false` and the file still exists); the internal bookkeeping always runs ([#481](https://github.com/shd101wyy/crossnote/issues/481) reported by @Josh-Cena).

## [0.9.33] - 2026-09-01

### Features

- **HTML (offline) export inlines local JS/CSS into a portable single file** — `htmlExport({ offline: true })` used to emit `file://` `<link>` / `<script src>` tags pointing at the host's `crossnote/dependencies/` directory (KaTeX CSS, Mermaid, WaveDrom, Vega, Reveal, Font Awesome). Those paths break when the HTML is copied to another machine. Offline HTML export now inlines those files (and rewrites CSS `url()` font references to `data:` URIs, preferring woff2). Open in Browser / Chrome PDF / Prince still use `file://` so temporary documents are not bloated with mermaid.min.js (~3.5MB). CDN export is unchanged. An unreadable asset falls back to its `file://` link instead of failing the whole export (a stale build directory no longer breaks offline export); `url()` references with `?query`/`#fragment` suffixes resolve correctly, references escaping the CSS file's own directory are dropped, and inlined CSS escapes `</style` the same way inlined JS escapes `</script`. The reveal.js `presentation.theme` front-matter value is validated to a bare `<name>.css` filename before any file is read — a traversal value falls back to the default theme (`white.css`) rather than inlining an arbitrary file into the export.
- **`frontMatterRenderingOption: 'vertical table'`** — a second table layout for front matter: instead of one column per key (which overflows the preview pane when there are many keys or long values), the table renders one key/value pair per row, matching the layout VS Code's built-in preview uses. Nested objects recurse vertically; array values stay a single row of cells. The existing `'table'` (one column per key), `'none'` and `'code'`/`'code block'` options are unchanged ([vscode-mpe#2371](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2371) reported by @JaeyeongYang).

### Security

- **Reject `IMGUR_API_URL` overrides pointing at local or reserved addresses** — the imgur image uploader sent its POST (upload payload + client id) to whatever host the `IMGUR_API_URL` env override named, with no validation; the override exists for self-hosted proxies, but nothing stopped it from naming `localhost`, `169.254.169.254` (cloud metadata), or any private address, which would turn the uploader into an inadvertent SSRF probe of the local network. The URL is now validated before any request is made: http/https only, and localhost/`*.local`/`*.internal`/`*.home.arpa` hostnames plus loopback/private/link-local/CGNAT/documentation/multicast/reserved IP ranges (including their IPv6 and IPv4-mapped forms) are rejected with a clear error. Found by a Mimosa security scan.
- **Contain the note-index walk to the notebook root** — the walk behind `refreshNotes` / `refreshNotesIncremental` (wikilink resolution, backlinks, tags, graph view) could scan far beyond the workspace: a notebook rooted at a filesystem root (`/`, a Windows drive root — e.g. VS Code opened on `/`, a standalone file directly under it, or an untitled document whose fallback root is the `/.` spelling of `/`) recursively stat'ed and read files across the whole machine, and a symbolic link inside the workspace let the walk escape it entirely (followed links also risk cycles). Filesystem-root notebooks are now refused by all refresh entry points (a one-time warning explains that indexing is skipped), and the walk never follows symbolic links (Obsidian-style containment: link entries are not indexed). Walk-time `readdir`/`stat` failures such as `EACCES`/`EPERM` are also no longer `console.error`'d per directory — they are the normal cost of walking restricted trees, and logging each one is what made the scan visible as 1000+ error entries ([vscode-mpe#2376](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2376) reported by @prawnsalad). `wrapNodeFSAsApi().stat` now reports `isSymbolicLink()` truthfully (lstat first, follow for metadata), matching the VS Code host adapter.

### Bug fixes

- **Browser/HTML exports render in the configured theme again; following the reader's OS is now opt-in (`exportColorScheme`)** — [0.9.32](#0932---2026-08-29) made every screen export (Open in Browser, HTML export) follow the reader's system color scheme: the configured preview/code-block theme only selected which light/dark pair to embed, and the reader's OS picked the variant — so a document explicitly themed light rendered dark on a dark-OS machine, and one explicitly themed dark rendered **light** on a light-OS machine. Screen exports are deterministic again: by default they render exactly in the configured themes on every machine (this also keeps the 0.9.32 fix of no longer forcing `github-light` when `printBackground` is off). Following the reader's system color scheme — light/dark pairs under `@media (prefers-color-scheme: dark)` plus `<meta name="color-scheme" content="light dark">` — is now opt-in via the new `exportColorScheme: 'auto'` notebook config, or per document with front matter `html: { export_color_scheme: auto }`. Paper output (Chrome PDF / Prince) keeps its forced-light behavior ([vscode-mpe#2382](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2382) reported by @dada-xiv).
- **Fix preview crash on callouts whose marker line is its own paragraph** — the callout renderer stripped the `[!NOTE]` marker line by nulling the paragraph's inline-token `children` and hiding the paragraph tokens, but markdown-it's `Renderer.render()` dispatches inline tokens without honoring `hidden` (only `renderToken` checks it, for block tokens), so `renderInline(null)` crashed with `TypeError: Cannot read properties of null (reading 'length')`. Any callout written with the marker line standing alone or followed by a blank quoted line — `> [!NOTE]`, blank `>`, then the body — killed the entire preview. Regression from [#463](https://github.com/shd101wyy/crossnote/pull/463) in [0.9.32](#0932---2026-08-29); the children are now emptied to an array instead ([vscode-mpe#2375](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2375) reported by @GodExious).
- **Fix footnotes rendered inside a callout title** — the callout title was rendered with `md.renderInline(title, env)`, and `renderInline`'s parse re-runs core rules with the document env; markdown-it-footnote's `footnote_tail` then re-emitted an empty copy of the document's footnotes section inside the callout title, in addition to the real one at the bottom. The title is now rendered with a fresh env, so footnotes appear exactly once, at the document bottom ([vscode-mpe#2377](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2377) reported by @chz-cn).
- **Fix `{highlight=...}` band rendering below the code block in most code themes** — only the `vue` and `vscode` code themes carried the structural CSS (`position: relative` on `pre[data-line]`, absolutely positioned wrapper/band); `github-dark` had it partially (no wrapper positioning) and every other prism theme not at all, so the appended highlight divs rendered in flow _below_ the code. The structural rules now live in the shared `style-template.css` (included by the preview and every export path) as the single source of structure, with a translucent default band; themes override the band color via the `--line-highlight-background` custom property (`vscode` blends VS Code's selection color, `github-dark` keeps its tuned tone), so the previously duplicated structural rules were removed from those themes ([vscode-mpe#2379](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2379) reported by @chz-cn).
- **Fix `{highlight=...}` band covering code text with the `vscode` code theme** — the band used `--prism-selection` (VS Code's `editor.selectionBackground`, opaque in most themes) as its background, painted over the text. It is now blended to 35% opacity via `color-mix` (the opaque color remains as a fallback for engines without `color-mix` support), and the variable's fallback default was normalized from an out-of-range `rgba(264,264,264,…)`, which only worked through clamping, to `rgba(128,128,128,0.25)` ([vscode-mpe#2378](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2378) reported by @chz-cn).

## [0.9.32] - 2026-08-29

### Features

- **i18n for the preview webview UI** — The webview's user-facing widgets (context menu, footer, topbar, backlinks, in-preview markdown editor, image helper, floating actions) are now translated. Hosts pass the UI language via the new `WebviewConfig.locale` field (e.g. from `vscode.env.language`); shipped locales: `en`, `zh-cn`, `zh-tw`, `ja`, `ko`, `es`, `fr`, `nl`, `pt-br`, `tr` — matching vscode-markdown-preview-enhanced's setting localizations. Unknown locales and unknown keys fall back to English (then to the key), so a missing translation can never break the UI. Locale packs live in `src/webview/locales/` and their key parity is enforced by tests. Universal terms (HTML, ePub, Pandoc, theme file names, `VS Code`) stay untranslated.
- **Preview context menu: Copy item, Escape to close, and an opt-out** — The custom right-click menu now shows a **Copy** item at the top when text is selected (the selection is captured as it changes, so clicking the item copies what was selected when the menu opened), and closes on **Escape** like native menus. Hosts can also turn the custom menu off entirely via the new `enablePreviewContextMenu` config (default `true`): when disabled, right-clicks fall through to the browser's native context menu with its usual copy/paste entries. Fixes [vscode-mpe#2356](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2356) and [vscode-mpe#2363](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2363). Reported by @andy-clapham and @miblooming.
- **Browser/HTML exports follow the reader's system color scheme** — `generateHTMLTemplateForExport` used to hardcode `github-light.css` + `prism_theme/github.css` for every export path whenever `printBackground` was off. That forced-light behavior is now scoped to paper output (Chrome PDF / Prince), while screen output (Open in Browser, HTML export) embeds the configured theme together with its dark counterpart under `@media (prefers-color-scheme: dark)` — plus `<meta name="color-scheme" content="light dark">` so the page background and GitHub-style `<picture>` images resolve correctly on dark-OS readers. Pairing covers every shipped light/dark family (atom, github, one, solarized) for both page and code-block themes; unpaired themes (e.g. `night.css`, `monokai.css`) are embedded as-is. Ported from @TaurusWood's extension-side PR [vscode-mpe#2327](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/pull/2327) ([vscode-mpe#2271](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2271)).
- **Explicit opt-in channel for user preview scripts (`notebook.previewScriptsEnabled`)** — Host applications can now set `Notebook.previewScriptsEnabled = true` to re-enable custom preview JavaScript that [0.9.31](#0931---2026-06-08) disabled ([#446](https://github.com/shd101wyy/crossnote/issues/446)). When opted in, `<script src="./copy-buttons.js">` tags in `.crossnote/head.html` are kept and rewritten to file URLs, and `@import "*.js"` file imports are emitted again. The channel is file-based and workspace-scoped: inline scripts, URL-scheme sources (`https://`, `file://`, `data:`, …), and paths resolving outside the notebook directory (symlinks included) are always removed. The flag is deliberately **not** part of `NotebookConfig` — `.crossnote/config.js` is untrusted repository content and can never turn it on; only the host (e.g. an application-scope VS Code setting) can. HTML/eBook exports continue to strip all scripts unconditionally.
- **Add a translation toggle to the preview context menu** — The webview now reads an `isShowingTranslation` flag from `WebviewConfig` (passed by the host via `initPreview`'s `<meta data-config>`, so it survives webview reloads) and renders a context-menu item that switches between "Translate" and "Show Original". Clicking it posts `translateDocument` or `restoreOriginal` back to the host, which drives the AI translation feature in the `vscode-markdown-preview-enhanced` extension ([#459](https://github.com/shd101wyy/crossnote/pull/459) by @loorr).

### Security

- **Harden `@import "*.js"` script emission in the preview webview** — `generateJSAndCssFilesForPreview()` used to emit `<script src>` tags for any collected path, including remote `https?://` URLs written in note content (reachable when `enableScriptExecution` was on). Script emission now additionally requires `notebook.previewScriptsEnabled`, rejects URL-scheme and protocol-relative sources, and confines resolved paths to the notebook directory (via `realpath`, so symlinks cannot escape). Stylesheet imports are unaffected.

### Updates

- Update `mermaid` to `11.17.2`, including the vendored offline preview bundle (now downloaded from the official jsDelivr dist via `scripts/update-mermaid-bundle.mjs`) and the CDN fallback.

### Bug fixes

- **Restore the vendored `dependencies/mermaid/mermaid.min.js` that an unrelated PR had committed as a 0-byte file** — #468 accidentally swept a truncated bundle (a failed `wget -O` empties its output file) into its diff, so every mermaid diagram rendered blank from the offline bundle on `develop` since then. The file is restored byte-identical to the official jsDelivr dist of 11.17.2, and a new `test/mermaid-bundle.test.ts` guards the size + IIFE signature so an empty or truncated bundle fails CI instead of shipping. `scripts/update-mermaid-bundle.mjs` itself was sound — its sanity checks reject empty downloads. Reported by @shd101wyy.
- **Fix "Open in Browser" doing nothing on WSL distros without xdg-utils** — `openFile()` unconditionally ran `xdg-open` on Linux, but WSL has no Linux browser by default and plain Ubuntu images don't even ship xdg-utils, so the spawn failed with ENOENT and nothing opened (NixOS-WSL only worked because it patches `xdg-open` to dispatch to Windows). On WSL, `openFile()` now tries `wslview` (wslu) first, then `xdg-open` (WSLg setups with a real Linux browser), and finally falls back to `wslpath -w` + `explorer.exe` — opening the Windows default browser, which matches the Windows-consumable `file:////wsl.localhost/…` URLs the browser export already generates. This also fixes clicked links in the preview opening nothing on the same setups. All spawns remain shell-free (`execFile`), preserving the injection hardening.
- **Fix blockquote/list markers leaking into `$$…$$` display math** — The block-level math rule scanned the raw document source for the closing `$$`, so a display-math block inside a blockquote absorbed the `>` quote markers of its continuation lines and rendered them as greater-than signs inside the formula (`> $$` / `> x` / `> $$` became a formula containing `> x >`). The rule now reconstructs the block's logical text line by line via markdown-it's marker-stripped `bMarks`/`tShift`/`eMarks`, which also stops list-item indentation from leaking into math. Fixes [vscode-mpe#2361](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2361). Reported by @calculus1437.
- **Fix `#` in project path breaking image loading in preview** — `file://` URLs were built by string concatenation without percent-encoding, so a `#` in a directory name (e.g. `2026-06-10#1-AI-platform-arch/`) was parsed as a fragment separator by the browser and every image (and `@import`ed script/stylesheet) under it 404'd. `addFileProtocol()` and `toFileURL()` now build URLs via Node's `pathToFileURL()` (also normalizing Windows backslashes), and `removeFileProtocol()` percent-decodes back to a filesystem path so ebook/`@import` file reads keep working. Fixes [#453](https://github.com/shd101wyy/crossnote/issues/453). Reported by @Hubbitus.
- **Fix `toc: ordered: true` front matter option having no effect** — `generateSidebarToCHTML()` accepted the `ordered` option but never read it, so both the `[TOC]` block and the sidebar TOC always rendered as the default collapsible `<details>` tree. When `toc.ordered: true` is set in the front matter, the TOC now renders as a nested ordered list (`<ol>`/`<li>`) with browser-provided numbering, in both the document body `[TOC]` and the sidebar TOC. Fixes [#451](https://github.com/shd101wyy/crossnote/issues/451). Reported by @KarlYao-SystemDesign.
- **Fix embedded `d2` diagrams failing to render when they reference relative images** — ` ```d2 ` fences using local assets (e.g. `icon: ./icons/x.svg`) rendered blank because `renderD2` wrote its temp input to `os.tmpdir()`, and d2 resolves relative image paths against the input file's own directory. The temp input is now written beside the source document (falling back to the temp dir when it is missing or not writable), and `fileDirectoryPath` is included in the render checksum to avoid cross-folder cache collisions.
- **Fix `d2` image/render errors and a missing `d2` binary both rendering blank** — d2's own "failed to bundle local images … no such file or directory" error was misclassified as a missing binary (the `not found` heuristic was too broad), so a missing icon silently hid the whole diagram; the heuristic is now limited to a genuine `ENOENT`/"not recognized as an internal or external command". Separately, when the `d2` binary is not installed the ` ```d2 ` fence now falls back to a plain-text code block instead of being removed entirely.
- **Fix slow rendering of documents with long lines.**
  The `^block-id` transform's cost grew quadratically with line length, so large documents written one sentence per line could take seconds per preview refresh.
  It now runs in linear time, including on lines ending in long whitespace runs.
  ([#455](https://github.com/shd101wyy/crossnote/pull/455) by @zeyutang)

## [0.9.31] - 2026-06-08

### Bug fixes

- **Fix `^block-id` being incorrectly injected inside `$$...$$` display math blocks** — When a display math block contained a line ending with ` ^<single-char>` (e.g. `a ^n` for superscript), the transformer's `^block-id` regex would match it and inject `<span id="n" class="block-id"></span>`, corrupting the LaTeX before it reached either the KaTeX or MathJax renderer. The transformer now tracks display math block boundaries (using the configured `mathBlockDelimiters`) and passes content inside them through verbatim. Fixes [vscode-mpe#2321](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2321). Reported by @MZMTab.
- **Fix invisible scrollbar thumb in dark mode** — The preview scrollbar thumb used a fixed `rgba(150, 150, 150, 0.66)` color that blended into dark backgrounds, making it invisible unless hovered. Now uses VS Code's `--vscode-scrollbarSlider-background` and `--vscode-scrollbarSlider-hoverBackground` CSS variables which adapt to the active color theme, with the original gray as a fallback for non-VSCode contexts. Fixes [vscode-mpe#2322](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2322). Reported by @deviesoft.

### Security

- **Strip `<script>` tags from `.crossnote/head.html` content injected into webview templates** — `.crossnote/head.html` was read raw and injected into the webview's `<head>` without sanitization, executing before the React app and any DOMPurify or CSP defenses. A malicious repository could include scripts in `head.html` that traverse React internals to reach `acquireVsCodeApi()` and send arbitrary messages to the extension host. `resolvePathsInHeader()` now removes all `<script>` tags from the header content before injection. `<style>`, `<meta>`, and `<link>` tags continue to work as before. Fixes [GHSA-mcwg-4j78-qwv3](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/security/advisories/GHSA-mcwg-4j78-qwv3). Thanks to @ritikchaddha for reporting the issue.

## [0.9.30] - 2026-06-06

### Security

- **Fix a remote code execution vulnerability in `.crossnote/config.js` and `.crossnote/parser.js` evaluation**. These workspace files are now evaluated inside a [QuickJS](https://github.com/justjake/quickjs-emscripten) WebAssembly sandbox so untrusted code from a repository can no longer reach the host environment. Thanks to @ritikchaddha for reporting the issue.

### Bug fixes

- **Fix heading auto-ID generation for underscore-based italic/bold** — When a heading used underscore-based emphasis at the beginning or end (e.g., `_Toy Story_` or `__Bold Title__`), the generated heading ID would retain the underscores (e.g., `_toy-story_`), which markdown-it would interpret as emphasis markers, splitting the `{#id data-source-line="N"}` attribute block across multiple tokens and leaving it visible in the rendered output. Heading IDs now strip underscore emphasis markers following CommonMark rules — boundaries include punctuation (`# x _foo bar_! end` → `x-foo-bar-end`), adjacent runs both match (`_a_ _b_` → `a-b`), and intraword underscores are kept (`foo_bar_` → `foo_bar_`) — matching the anchors GitHub generates for the same headings. Additionally, ids embedded in the internal `{#id}` attribute block are now backslash-escaped so that any id still containing `_`/`*` survives inline parsing intact and rendered heading ids always match TOC anchors. Fixes [vscode-mpe#2319](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2319). Reported by @skycommand.
- **Fix `@import` / `![[wikilink]]` file resolution when the file path contains `#`** — When a project directory name contains `#` (e.g., `[#11111111]`), the `@import` and wikilink-based file imports would fail because the `#` in the directory name was incorrectly treated as a heading anchor fragment separator during post-resolution path splitting. The `#fragment` is now extracted from the original import syntax before path resolution, so literal `#` characters in directory paths are preserved (and `%23` can be used to write a literal `#` in import paths). Also fixed line-level `![[note^block-id]]` embeds (bare block reference without `#`), which previously failed to resolve the target block. Fixes [vscode-mpe#2317](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2317). Reported by @LY1806620741.

## [0.9.29] - 2026-06-05

### Bug fixes

- **Harden external file/link opening against command injection** — Opening links and files from the preview no longer goes through a shell, and untrusted inputs (the diagram `filename` attribute, imported file paths, and the `latex_engine` code-chunk attribute) are passed as literal arguments or validated before use. This closes a security issue affecting Windows. Thanks to @byte16384 for the responsible disclosure.
- **Eliminate arbitrary code execution in WaveDrom rendering** — WaveDrom diagrams were parsed by evaluating untrusted markdown content with `eval()`, enabling arbitrary JavaScript execution. This affected every render path: the live preview (`window.eval`), and presentation mode plus HTML export (the bundled `WaveDrom.ProcessAll()`/`eva()` helpers). The live preview now parses with `JSON5.parse()`, and — because a malicious `<script type="WaveDrom">` can also be injected via raw HTML in markdown — the HTML sanitizer now validates and normalizes every WaveDrom data script to inert strict JSON, so no downstream `eval`/`ProcessAll` can execute attacker-controlled code. Fixes the security vulnerability reported in [vscode-mpe#2315](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2315).
- **Replace `interpretJS` with `JSON5.parse` in Bitfield renderer** — Bitfield fenced code blocks were parsed using `interpretJS()` which evaluates user input via `vm.runInNewContext`, enabling arbitrary code execution on the server side. Replaced with `JSON5.parse()` since bitfield register definitions are purely data (arrays of objects).
- **Improve MathJax 4 rendering performance** — MathJax 4's combined `tex-mml-chtml` component runs accessibility _semantic enrichment_ (the speech-rule-engine) on every typeset, which dominates per-formula cost and made formula-heavy previews re-render slowly on each edit (measured ~890 ms vs ~42 ms for 127 formulas in Chrome — a ~21× difference). Semantic enrichment is now disabled by default (`options.enableEnrichment: false`), restoring MathJax-3-like performance. Because MathJax ignores this flag when set in the config block, the engine re-applies the configured a11y toggles onto the live `MathDocument` via a `startup.ready` hook; users who need screen-reader speech output can set `enableEnrichment: true` in their `mathjaxConfig`. Addresses [vscode-mpe#2312](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2312).

## [0.9.28] - 2026-05-24

### Bug fixes

- Fix ESM build error when bundling for browser — replace `crypto.randomBytes` in `src/lib/temp.ts` with `Math.random()`-based hex generation so the `randomBytes` import from `node:crypto` is no longer present in the ESM output, allowing browser polyfills to resolve cleanly.

## [0.9.27] - 2026-05-24

### Bug fixes

- Fix colon fence `{data-source-line}` attribute injection leaking into `:::` lines inside both backtick and indented code blocks — the transformer now skips colon fence matching when inside a backtick fenced code block or when the `:::` line has leading whitespace (indented code block, 4+ spaces).

## [0.9.26] - 2026-05-24

### New features

- **Graph View link direction filter** — Add All/Direct/Front/Back filter buttons in local Graph View mode. "Direct" shows only links connected to the current file, "Front" shows outgoing links, "Back" shows incoming links. ([#434](https://github.com/shd101wyy/crossnote/pull/434), thanks @substitute5)

### Bug fixes

- **Wikilink preview respects `wikiLinkResolution` config** — The markdown-it wikilink renderer now calls `resolveWikilink()` so `shortest` and `absolute` modes actually affect the preview `<a href>`. Also fixes notebook-relative path resolution in preview, empty `currentNoteFilePath` escaping the notebook root, empty note index on first render in `shortest` mode, and Windows path separator tie-breaking. Fixes [#424](https://github.com/shd101wyy/crossnote/issues/424). ([#434](https://github.com/shd101wyy/crossnote/pull/434), thanks @substitute5)
- **ESM `bit-field/lib/render` import fix** — Add missing `.js` extension so Node ESM resolver no longer throws `ERR_MODULE_NOT_FOUND`. ([#436](https://github.com/shd101wyy/crossnote/pull/436), thanks @dougborg)
- **`#heading` and `^block-id` transclusion slicing** — Fix `^block-id` transclusion not working in `@import`/markdown-link syntaxes. Fix `#heading` lookup falling through to full-file render on slug/case mismatch. Fix wikilink embed heading-section and block extraction missing auto-generated slugs. Fix recursive imports sharing `HeadingIdGenerator` state. Fix URL-encoded paths (`my%20origin.md`) and fragments (`#Filenaming%20conventions`) not being decoded. ([#438](https://github.com/shd101wyy/crossnote/pull/438), thanks @marcpbailey)
- Fix markdown export generating image URLs with `?Math.random()` query strings — `processGraphs()` now accepts a `cacheBust` option (default `true`). Markdown-to-markdown export passes `cacheBust: false` so image references like `![](assets/diagram.png)` are clean paths without query strings. Also skip the query string on `@import` image paths when `forMarkdownExport` is true. Fixes [#435](https://github.com/shd101wyy/crossnote/issues/435).
- Fix MathJax block math (`$$...$$`) inside HTML table cells losing the `$$` delimiters — the `html_block` post-process was replacing `$$...$$` with a MathJax placeholder that the inline `$` scanner subsequently re-scanned, consuming the `$$` delimiters because `$$` starts with `$`. The placeholder is now protected from inline re-scanning. Fixes [vscode-mpe#2302](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2302).
- Fix colon fences (`:::name`) being recognized when indented or inside list items — colon fences are now only recognized at the current block indentation level with no additional leading spaces and only at the top level (not inside lists/blockquotes). An indented `:::text` is treated as regular text, matching Pandoc's fenced-div behavior. Fixes [vscode-mpe#2275](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2275).

### Improvements

- **Suffix-matching in `shortest` wiki link resolution** — `[[summary/report]]` now resolves to notes whose path ends with that sub-path, disambiguating same-named files in different directories. ([#434](https://github.com/shd101wyy/crossnote/pull/434), thanks @substitute5)
- **Replace deprecated `temp` package with Node built-ins** — A minimal drop-in `src/lib/temp.ts` using `node:fs/os/crypto` eliminates the `temp` → `rimraf@2` → `glob@7` → `inflight` deprecation chain, removing four deprecation warnings on every install. ([#437](https://github.com/shd101wyy/crossnote/pull/437), thanks @dougborg)

## [0.9.25] - 2026-05-16

### Breaking changes

- Rename `mathjaxV3ScriptSrc` to `mathjaxScriptSrc`. The default MathJax script source now loads MathJax 4 (`https://cdn.jsdelivr.net/npm/mathjax@4/tex-mml-chtml.js`) instead of MathJax 3. Users who have a custom `mathjaxV3ScriptSrc` in their `.crossnote/config.js` must rename the key. The MathJax v4 configuration API is backward-compatible with v3 configurations.

### New features

- **MathJax v4 support** — Upgrade the default MathJax CDN URL from `mathjax@3` to `mathjax@4`. The script loading attribute is changed from `async` to `defer` (per MathJax v4 recommendation). The `MathJax.startup.document.state(0)` call is removed from the client-side typesetting pipeline — `MathJax.typesetPromise()` already resets state internally. Fixes [vscode-mpe#2298](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2298).
- **Block-level `$$` math parsing** — Add a `math_block` block rule (before markdown-it's `lheading` Setext parser) to prevent multi-line `$$…$$` blocks from being split by Setext heading detection. Previously, a `$$` block containing `=` on its own line (e.g. matrix multiplication `\end{pmatrix} = \begin{pmatrix}`) would be split into an `<h1>` heading and a dangling paragraph. The new block rule consumes the full `$$…$$` block before the Setext or paragraph parsers see it. Works for both KaTeX and MathJax renderers, and respects user-configured `mathBlockDelimiters`.
- **Obsidian-style wiki link resolution** — New `wikiLinkResolution` config option (`'shortest'` | `'relative'` | `'absolute'`, default `'relative'`) controls how bare-filename wiki links like `[[Note]]` are resolved. `'shortest'` searches all notes globally by filename, preferring the shortest unique path (with same-directory tiebreaking). `'absolute'` resolves from the notebook root. `'relative'` preserves the existing behavior (resolve relative to the current note's directory). Links starting with `/` always resolve from the notebook root regardless of this setting. The resolution logic is exposed as `notebook.resolveWikilink()` and used consistently by both index-time mention tracking and render-time `![[note]]` embed resolution. Fixes [#424](https://github.com/shd101wyy/crossnote/issues/424).

### Bug fixes

- Fix multi-line `$$` math blocks (matrices, aligned equations, etc.) being split by markdown-it's Setext heading parser when the block contains `=` on its own line.
- Fix `#tag` CSS pill styling overriding Prism syntax highlighting for XML/HTML tags in code blocks. The `.markdown-preview span.tag` selector now uses `span.tag:not(.token)` so it no longer matches `<span class="token tag">` elements inside `<code>` blocks. Fixes [vscode-mpe#2295](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2295).
- Fix Pandoc-style fenced div attributes (`::: {.class1 .class2 #id}`) not being parsed. The colon fence parser and transformer now properly extract classes, ids, and key=value attributes from `{...}` blocks so `::: {.test .vertical}` renders as `<div class="test vertical">` instead of raw `:::`. Fixes [vscode-mpe#2275](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2275).

### Performance

- **Parallel mermaid rendering with client-side cache** — Fix the `forEach(async)` fire-and-forget bug that caused mermaid rendering promises to be silently lost. Parse all mermaid diagrams in parallel (`Promise.all`) instead of sequential `for` loop. Add a client-side SVG cache keyed by source code so unchanged diagrams are not re-parsed or re-rendered on preview refresh. Add a 30-second per-diagram timeout to prevent a single malformed or extremely large diagram from hanging the entire preview.
- Fix PlantUML server rendering returning raw binary image data in the output when the server responds with `Content-Type: image/*` instead of SVG text. The renderer now detects image responses and converts them to base64 `<img>` data URIs instead of treating binary data as text. Fixes [#416](https://github.com/shd101wyy/crossnote/issues/416).

### Updates

- Update `mermaid` version to the latest `11.15.0`.
- Update `katex` version to the latest `0.16.47`.

## [0.9.24] - 2026-05-05

### Bug fixes

- Fix math formulas not rendering inside HTML blocks (e.g. `$a^2+b^2=c^2$` inside `<table><tr><td>…</td></tr></table>`). Markdown-it treats a top-level HTML block as verbatim content, so the inline math rule never saw the formula. The math plugin now also hooks `md.renderer.rules.html_block` and post-processes the rendered HTML for math delimiters, skipping content inside `<code>`, `<pre>`, `<script>`, and `<style>` tags so embedded code samples that legitimately contain `$x$` literals aren't rewritten. Inline HTML wrappers (`<span>$x$</span>`) already worked because markdown-it's inline parser splits around the tag — this fix only touches the block path. Works for both `mathRenderingOption: 'KaTeX'` (server-rendered) and `'MathJax'` (emits `<span class="mathjax-exps">` placeholders the client-side script picks up), and respects user-configured `mathInlineDelimiters` / `mathBlockDelimiters` (e.g. `\(…\)` / `\[…\]` instead of the default `$…$` / `$$…$$`). Fixes [vscode-mpe#2280](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2280).

### Internal

- Added 15 new math-rendering tests in `test/math.test.ts` covering: inline / block math, the vscode-mpe#2280 reproducer (table + `<td>$x$</td>`), block math inside `<div>`, multiple formulas in one HTML block, code/pre skip behaviour, `mathRenderingOption: 'None'` no-op, unmatched delimiter handling, the inline-HTML-wrapper path that previously worked, MathJax placeholder shape (span + div forms), and custom `\(…\)` / `\[…\]` delimiter configurations (including a no-fallback assertion that a literal `$5 to $10` doesn't trigger math when only custom delimiters are configured).

## [0.9.23] - 2026-05-04

### New features

- **Note embedding via `![[note]]`** — Inline wikilink embed syntax renders referenced note content directly in preview. Works with all three parsers (markdown-it, pandoc, markdown_yo). Supports heading hash fragments (`![[note#section]]`), alias syntax (`![[note|Title]]`), and recursion depth limit (3). Image wikilinks (`![[image.png]]`) continue to render as standard images.
- **Block references via `^block-id`** — Add `^block-id` suffix at end of paragraphs/list items to assign explicit block IDs. Reference them with `[[note^block-id]]` or `![[note^block-id]]` to embed just that block. Combined `#heading^block-id` extracts a block within a heading section. `processWikilink` extended to handle block ref fragments alongside hash fragments.
- **Tag parsing via `#tag`** — New `enableTagSyntax` config (default `true`) with markdown-it plugin and transformer pre-processing for pandoc/markdown_yo. Renders `#tag-name` as `<a class="tag" data-tag="…" href="tag://…">` so tags are clickable like wikilinks: clicking dispatches a `clickTag` postMessage (`{ uri, tag, scheme }`) that the host extension can route to tag search/backlinks. Supports nested tags (`#parent/child`), excludes URL fragments and numbers-only patterns, and integrates with the existing note mention tracking system for backlinks. Tag styling resets per-theme anchor decorations (underline, text-shadow, box-shadow) for a consistent pill shape across preview themes.
- **Preview zoom controls** — Add zoom in / zoom out / reset zoom commands accessible via the context menu (with current zoom level shown), the footer toolbar (magnifier icons), and `Ctrl/Cmd + mouse wheel`. Zoom level is clamped to 20%–500% and applied via `document.body.style.zoom`; fixed-position elements (`.fixed`, `.contexify`) are counter-zoomed so toolbars and menus stay at their original size. Fixes a typo in the existing `zommIn` host command (now accepts both `zoomIn` and `zommIn` for backward compatibility) ([#418](https://github.com/shd101wyy/crossnote/pull/418), thanks @nielsvdc)
- **VS Code-themed context menu** — New `useVSCodeThemeForContextMenu` config (default `false`). When enabled inside a VS Code webview, the right-click context menu inherits VS Code's menu colors, font, and border via `--vscode-menu-*` CSS variables instead of using the bundled Contexify light/dark theme ([#419](https://github.com/shd101wyy/crossnote/pull/419), thanks @nielsvdc)
- **Global `#tag` index** — Tags are now indexed as notebook-wide metadata in a separate `tagReferenceMap` (case-folded, location-independent) instead of being routed through the file `referenceMap` with synthetic per-directory paths. Adds `Notebook.getAllTags()`, `getNotesReferringToTag(tag)`, and `getTagBacklinks(tag)` (parallel to `getNoteBacklinks`). Fixes the pre-existing bug where the same `#mytag` mentioned from `notes/foo.md` and `docs/bar.md` indexed under different phantom paths and never unified.
- **`maxNoteFileSize` config (default `5 MiB`)** — Markdown files larger than the cap are skipped during `refreshNotes` so a checked-in 50 MB log/data dump with a `.md` extension can't pin its full content (plus a markdown-it token tree several × that size) in the in-memory index. Set to `0` to disable. Files above the cap are still openable by wikilink click — they're just not indexed for autocomplete, backlinks, or the tag panel. Note that this means an oversized note's _outgoing_ wikilinks won't appear as backlinks on the notes it links to, and any `#tag` mentions in it won't show up in the tag index — symmetric with not appearing in autocomplete.

### Bug fixes

- Fix sidebar TOC inserting huge vertical gaps for headings that start with `<digits>. ` (e.g. `# 1. Introduction`) — `generateSidebarToCHTML` was passing heading text through `md.render()` which interpreted the leading digit-dot-space as an ordered list, wrapping each TOC entry in `<ol><li>` and stacking the list margins. Switched to `md.renderInline()` so only inline rules run on heading content. Fixes [vscode-mpe#2276](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2276) and [#2277](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2277)
- Fix `:::name … :::` Pandoc-style fenced divs being rendered as `<pre>` code blocks (markdown-it) or as literal `:::name {data-source-line="…"}` text (pandoc / markdown_yo) since 0.9.21. The colon-fenced code-block plugin now distinguishes a small whitelist of diagram languages (mermaid, plantuml, wavedrom, graphviz, vega/vega-lite, d2, tikz, …) from arbitrary div-class names; only the former takes the `<pre>` path, everything else renders as `<div class="name">` with the inner content parsed as markdown. The transformer rewrites the markers as raw HTML for non-markdown-it parsers so Pandoc/markdown_yo also produce a real `<div>`. Fixes [vscode-mpe#2275](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2275)
- Fix note titles keeping the file extension on non-`.md` notebooks — `path.basename(absFilePath).replace(/\.md$/, '')` only stripped literal `.md`, so a notebook configured with `.markdown` / `.mdx` / `.qmd` produced titles like `readme.markdown`. Now strips whichever configured extension matches.
- Add a `Mutex` around `Notebook.refreshNotes` (alongside the existing `refreshNotesIfNotLoadedMutex`) so two concurrent callers can't interleave the wipe-and-rebuild cycle and leave the indices half-rebuilt.

### Improvements

- `processWikilink` return type expanded with optional `hash` and `blockRef` fields for callers that need them separately from the link
- Added CSS styling in `style-template.less` for `.tag` (pill-shaped background), `.wikilink-embed-content` (left-border accent), and `.block-id` (hidden marker) elements
- **Lazy markdown bodies** — `Note.markdown` is no longer part of the in-memory cache (the field is removed from the `Note` type entirely). `Notebook.getNoteMarkdown(filePath)` is the canonical way to fetch a body — reads from disk on demand, applies the same `markdownFileExtensions` / `maxNoteFileSize` gates as `getNote`. For prose-heavy notebooks this drops cache RSS by roughly the total markdown size — a 1 000-note notebook averaging a few KB per note saves several MB. As a side benefit, on-disk edits are picked up by `getNoteMarkdown` without needing a `refreshNotes` round-trip first. **Breaking change** for any external code reading `note.markdown` — switch to `await notebook.getNoteMarkdown(filePath)`.
- **Token-free `Reference`** — the public `Reference` shape no longer carries markdown-it `Token` objects; instead each reference holds a pre-rendered `html: string` (the surrounding inline context the Backlinks panel renders) plus an optional `sourceLine?: number` (used for `#L<n>` click-through). HTML is computed once at index time inside `processNoteMentionsAndMentionedBy` so the cache holds strings instead of nested Token trees. **Breaking change** for any external code reading `reference.parentToken` / `reference.token` — switch to `reference.html` and `reference.sourceLine`.
- **Incremental refresh** — new `Notebook.refreshNotesIncremental(args)` API. Walks the workspace, diffs each file's on-disk mtime against an internal `processedMtimes` map, and only re-processes files whose mtime advanced (plus newly-added files); files that disappeared from disk get their cache + reference / tag entries removed. Designed for file-system watcher callbacks where one file changed and you don't want to re-tokenise the other 999. The full-rebuild `refreshNotes` is unchanged and still the right call for first-load. Both share the `refreshNotesMutex` so they can't race each other.
- **`getBacklinkedNotes` / `getNotesReferringToTag` / `getTagBacklinks` now read from the in-memory `notes` map directly** instead of `await getNote(filePath)` per referrer. Same observable behaviour, eliminates N async fs round-trips per call (felt on the Backlinks panel and the tag click quick-pick).
- New public helpers exposed from crossnote: `extractBlockIds`, `extractHeadings`, `findFragmentTargetLine`, `matter` re-export, plus `Note` / `Notes` / `NoteConfig` type re-exports — host extensions can navigate fragments and front-matter without re-implementing the parsing rules.

### Memory model

The eager in-memory note cache is now slim: it holds metadata (title, aliases, front-matter-derived `NoteConfig`), the search index, and the reference / tag graph. Per-reference, only the rendered HTML and an integer source line are retained — no markdown-it `Token` trees, no raw markdown bodies. Both the body strings and the token trees are lazy-loaded / re-rendered on demand: `Notebook.getNoteMarkdown(filePath)` re-reads the body from disk; the Backlinks panel reads `reference.html` directly, no re-render at panel time. The `maxNoteFileSize` cap continues to mitigate the worst pathological case (a single huge committed file). Remaining future-release consideration: an mtime-keyed parse cache that survives Notebook restarts (currently `processedMtimes` is process-local).

### Internal

- Added 44 new tests across 5 test suites for wikilink embedding, block references, tag parsing, lazy markdown loading, reference HTML pre-rendering, incremental refresh, explicit `{#id}` heading-fragment resolution, ATX-cap regex consistency, and per-extension title stripping
- Plan doc at `plans/obsidian-compatibility.md` tracking Obsidian feature parity gaps

## [0.9.22] - 2026-04-21

### Bug fixes

- Fix KaTeX fonts corrupted during build — Gulp 5's default `encoding: 'utf8'` was mangling binary font files (`.woff2`, `.woff`, `.ttf`), causing "Failed to decode downloaded font" errors and broken math rendering in VS Code preview ([vscode-mpe#2263](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2263))
- Fix KaTeX MathML stripped by DOMPurify 3.4.0 — `<semantics>`, `<annotation>`, `<annotation-xml>` elements and the `encoding` attribute are now preserved in the client-side sanitizer, restoring accessibility and copy-paste of math expressions

### Improvements

- Modernize sidebar TOC panel — resizable via drag handle, persistent width, subtle border, hover states, and left accent bar for active heading
- Fix TOC alignment — replace mixed `<details>`/`<div list-item>` rendering with consistent `data-level`-based indentation so headings at the same level always align ([vscode-mpe#2204](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2204))
- TOC sections with sub-headings are now collapsible via disclosure triangles (both sidebar and inline `[TOC]`)
- Add "VS Code" theme options for Preview Theme, Code Block Theme, and Reveal.js Theme that automatically match the editor's current color theme (light, dark, or high-contrast). Code Block theme uses VS Code's Default Light+/Dark+ syntax colors. Only shown in the context menu when running inside VS Code.

### Internal

- Fix `jest.config.js` `transformIgnorePatterns` (was empty array causing babel-jest to transform all node_modules)
- TikZ tests now verify actual SVG rendering instead of testing the fallback path
- Add `webview-sanitize.test.ts` with 13 tests for the client-side DOMPurify sanitizer (KaTeX preservation, security, regression)

## [0.9.21] - 2026-04-19

### Breaking changes

- **`usePandocParser` and `useMarkdownYoParser` config fields have been removed.** Use the new unified `markdownParser` field instead:
  - `usePandocParser: true` → `markdownParser: 'pandoc'`
  - `useMarkdownYoParser: true` → `markdownParser: 'markdown_yo'`
  - Default (markdown-it) → `markdownParser: 'markdown-it'` (or omit the field)

### New features

- Add experimental support for [markdown_yo](https://github.com/shd101wyy/markdown_yo), a high-performance Markdown-to-HTML renderer written in the [Yo programming language](https://github.com/shd101wyy/Yo) and compiled to WebAssembly.
  - Enable with `markdownParser: 'markdown_yo'` in notebook config (previously `useMarkdownYoParser: true`).
  - Replaces markdown-it for HTML rendering; markdown-it is still used for token-based operations (backlink extraction, note mention processing, etc.).
  - Supports CommonMark, GFM tables, strikethrough, subscript, superscript, mark/highlight, math, emoji, wikilinks, CriticMarkup, abbreviations, definition lists, admonitions, callouts, footnotes, source maps, and line breaks.
  - KaTeX and MathJax math rendering are both supported via post-processing.
  - Wikilink href post-processing applies the same file extension rules as markdown-it.
  - Performance comparison (median of 10 runs, Apple M4):

    | Input Size | markdown-it (JS) | Native  | Speedup | WASM     | Speedup |
    | ---------- | ---------------- | ------- | ------- | -------- | ------- |
    | 64 KB      | 1.6 ms           | 0.4 ms  | 4.5×    | 12.9 ms  | 0.1×    |
    | 256 KB     | 6.7 ms           | 1.2 ms  | 5.3×    | 13.1 ms  | 0.5×    |
    | 1 MB       | 28.8 ms          | 4.8 ms  | 6.0×    | 13.5 ms  | 2.1×    |
    | 5 MB       | 158.9 ms         | 23.3 ms | 6.8×    | 32.6 ms  | 4.9×    |
    | 20 MB      | 722.8 ms         | 95.4 ms | 7.6×    | 121.5 ms | 6.0×    |

    _Native: clang -O3 -flto. WASM: Emscripten, Node.js, -O3 -flto. WASM overhead at small sizes is dominated by one-time WASM compilation startup (~12ms). Crossnote uses the WASM version for cross-platform compatibility._

  - Pre-built binaries for Linux, macOS, and Windows are available at [github.com/shd101wyy/markdown_yo/releases](https://github.com/shd101wyy/markdown_yo/releases). To use them, set `markdownYoBinaryPath` in your notebook config.

- Support rendering [D2](https://d2lang.com) diagrams via the `d2` CLI. D2 fenced code blocks are rendered as SVG diagrams in the preview. If the `d2` executable is not installed, blocks are silently rendered as plain code blocks. https://github.com/shd101wyy/crossnote/pull/405 by @kvdogan
  - New settings: `markdown-preview-enhanced.d2Path`, `d2Layout`, `d2Theme`, `d2Sketch`
  - Per-block overrides supported in the fence info string: ` ```d2 layout=elk theme=200 sketch `

- Support colon-fenced code blocks. https://github.com/shd101wyy/crossnote/pull/409 by @hryktrd

  Exampe:

  ```
  :::mermaid
  graph TD
  A --> B
  :::
  ```

- Support rendering [TikZ](https://tikz.dev/) diagrams via ` ```tikz ` fenced code blocks. https://github.com/shd101wyy/crossnote/issues/380
  - In Node.js (desktop VS Code): renders TikZ to SVG server-side using [node-tikzjax](https://github.com/prinsss/node-tikzjax), with caching.
  - In web (VS Code web extension) and HTML export: falls back to client-side rendering via [tikzjax.com](https://tikzjax.com).
  - Per-block options supported in the fence info string: `texPackages` / `tex_packages`, `tikzLibraries` / `tikz_libraries`, `addToPreamble` / `add_to_preamble`, `showConsole` / `show_console`, `embedFontCss` / `embed_font_css`, `fontCssUrl` / `font_css_url` (both camelCase and snake_case accepted).
  - Automatically wraps code in `\begin{document}...\end{document}` if not present.
  - Automatically loads base TeX packages for every render: `amsmath`, `amssymb`, `amsfonts`, `amstext`, `array`.
  - Auto-detects and loads specialized packages from the code: `tikz-cd` (for `\begin{tikzcd}`), `pgfplots` (for `\begin{axis}`), `circuitikz` (for `\begin{circuitikz}`), `chemfig` (for `\chemfig`), `tikz-3dplot` (for `\tdplotsetmaincoords`). Additional packages can be specified via `texPackages`.

- **Graph view** — Obsidian-style interactive note graph, accessible via "Markdown Preview Enhanced: Open Graph View" in the command palette, the editor right-click context menu, or the button in the preview bottom bar.
  - Force-directed D3 canvas layout; supports pan and zoom.
  - **Global / Local** toggle: Global shows all notes; Local shows only the current file and its connected neighbors (configurable depth 1–5 via a slider).
  - Node sizing by connection count (more links → larger node).
  - **By Folder** toggle: color nodes by their parent directory using stable HSL hues.
  - Search/filter input to highlight matching nodes.
  - Click a node to open the corresponding file in the editor.
  - Hover highlights direct neighbors and dims the rest.
  - Directional arrowheads on edges (scales with zoom).
  - Adapts to the VS Code light/dark/high-contrast theme.
  - Last-used Global/Local mode and By Folder preference are persisted across sessions.
  - Refreshes automatically when any markdown file in the workspace is saved.

### Fixes

- Fix preview scroll fighting the user: when a file opened with the cursor at line 0, the scroll-to-cursor animation kept overriding the user's manual scrolling for ~620ms. User scroll now cancels any in-progress programmatic scroll animation immediately. https://github.com/shd101wyy/crossnote/pull/412 by @giftcharles
- Fix SVG file path by removing random parameter. https://github.com/shd101wyy/crossnote/pull/404 by @fs570714
- Fix a bug exporting files in WSL on Windows. https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/2246
- Fix `gulp-less` failing to compile during `pnpm build` when Google Fonts URLs in theme `.less` files were unreachable (e.g., in offline/CI environments). Remote `@import url(...)` directives are now passed through as plain CSS without being fetched at compile time.

### Updates

- Update `mermaid` version to the latest `11.14.0`.
- Update `katex` version to the latest `0.16.45`.

## [0.9.20] - 2026-03-22

### Security

- Fix RCE vulnerability in `.crossnote/parser.js` hooks, by @0079522-Z461.

### Updates

- Update `sval` javascript interpreter to the latest `0.6.9`.

## [0.9.19] - 2026-03-15

### Bug fixes

- Fix sanitizer for mermaid and wavedrom diagrams.
- Fix `code_block=true` not preventing mermaid diagram rendering.
- Fix "Open in Browser" file paths on WSL.

## [0.9.18] - 2026-03-15

### Bug fixes

- Fix callout block rendering in file export

## [0.9.17] - 2026-03-15

### New features

- Add markdown-it callout feature with styling https://github.com/shd101wyy/crossnote/pull/387 by @EmmetZ.
- Add WebSequenceDiagrams support in `wsd` code blocks https://github.com/shd101wyy/vscode-markdown-preview-enhanced/pull/2228 by @smhanov.

### Bug fixes

- Remove the wrapper of custom head in HTML page https://github.com/shd101wyy/crossnote/pull/386 by @TanShun.

### Security

- Fix CVE-2025-65716: Sanitize rendered HTML to prevent arbitrary JavaScript execution via malicious markdown files. Added two-layer defense: server-side sanitization using cheerio (strips `<script>`, `<object>`, `<embed>`, `<applet>` tags, `on*` event handlers, dangerous URL schemes, and sandboxes all `<iframe>` elements) and client-side sanitization using DOMPurify as defense-in-depth at all `innerHTML` injection points https://github.com/shd101wyy/crossnote/pull/394

### Updates

- Update `mermaid` version to the latest `11.13.0`.
- Update `katex` version to the latest `0.16.38`.

## [0.9.16] - 2025-11-01

### Updates

- Update `mermaid` version to the latest `11.12.1`.
- Update `katex` version to the latest `0.16.25`.

### Changes

- Improve Prettier and CI config [PR#383](https://github.com/shd101wyy/crossnote/pull/383) by [kachkaev](https://github.com/kachkaev).
- Replace `yarn` with `pnpm` for package management and scripts.

## [0.9.15] - 2025-08-15

### Bug fixes

- Fixed splitting logic to handle diagrams starting with `<svg>` correctly [crossnote#376](https://github.com/shd101wyy/crossnote/issues/376) by @shiftdownet.

### Updates

- Updated `katex` version to the latest `0.16.22`.
- Updated `mermaid` version to the latest `11.9.0`.

## [0.9.14] - 2025-03-16

### Bug fixes

- Fixed the build for vscode-web caused by prismjs.

## [0.9.13] - 2025-03-16

### Bug fixes

- Fixed a bug of bundling caused by importing the [sharp](https://www.npmjs.com/package/sharp) package.

## [0.9.12] - 2025-03-16

### Changes

- Use [sharp](https://www.npmjs.com/package/sharp) to convert svg element to png file if `imageMagickPath` is empty. [crossnote#366](https://github.com/shd101wyy/crossnote/issues/366)

### Updates

- Updated `mermaid` version to the latest `11.5.0`.
- Updated `katex` version to the latest `0.16.21`.
- Updated `prismjs` version to the latest `1.30.0`.
- Updated `bit-field` version to the latest `1.9.0`.

### Bug fixes

- Fixed the import the crossnote as nodejs esm module. [crossnote#357](https://github.com/shd101wyy/crossnote/issues/357)
- Fixed a bug of using `enableExtendedTableSyntax`. [crossnote#369](https://github.com/shd101wyy/crossnote/issues/369)

## [0.9.11] - 2024-11-08

### Updates

- Updated `mermaid` version to the latest `11.4.0`.

## [0.9.10] - 2024-09-07

### Changes

- Added `.mdx` to the default `markdownFileExtensions`.

### Updates

- Updated `mermaid` version to the latest `11.1.1`.
- Updated `katex` version to the latest `v0.16.11`.

### Bug fixes

- Fixed a scroll sync bug.

## [0.9.9] - 2024-03-11

### Bug fixes

- Fixed [Long sidebarToc does not display completely](https://github.com/shd101wyy/crossnote/pull/354) by @moonlitusun
- Removed the `text` as the default language selector for code block.

### Chore

- Updated [flake.nix](./flake.nix) and node.js to 20.

## [0.9.8] - 2024-03-10

### New features

- @moonlitusun sidebarToc supports local caching

### Updates

- @oneWaveAdrian updated the `mermaid` version to the latest `10.9.0`.

### Bug fixes

- Fixed [[BUG] #tag is treated as Header 1](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1937)
- Fixed [[BUG] toml code block support is not very good](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1920)
- Fixed [[BUG] If URL encoding is used, the preview cannot be displayed.](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1934)

## [0.9.7] - 2023-12-10

### New features

- Added `enablePreviewZenMode` option and reorganized the right-click context menu.

  ![image](https://github.com/shd101wyy/crossnote/assets/1908863/26e2237e-c6e2-433e-a063-6de2c01a64bb)

### Bug fixes

- Fixed rendering `vega-lite` in `Reveal.js` slide: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1880
- Removed one github-dark background css attribute: https://github.com/shd101wyy/crossnote/issues/344

## [0.9.6] - 2023-10-24

### Changes

- Updated mermaid.js to the latest version 10.6.0.

### Bug fixes

- Fixed importing file with spaces in the path: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1857

## [0.9.5] - 2023-10-23

### Bug fixes

- Fixed of bug of rendering the KaTeX math expression: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1853

## [0.9.4] - 2023-10-21

### New features

- Updated [fontawesome](https://fontawesome.com/) from version 4.7 to version 6.4.2 (Free).  
  A list of available icons can be found at: https://kapeli.com/cheat_sheets/Font_Awesome.docset/Contents/Resources/Documents/index
- Updated WaveDrom to the latest version 3.3.0.

### Changes

- Changed the markdown parser process to be like below. We removed the `onWillTransformMarkdown` and `onDidTransformMarkdown` hooks as these two caused the confusion.

  ```markdown
  markdown
  ↓
  `onWillParseMarkdown(markdown)`
  ↓
  markdown
  ↓
  **crossnote markdown transformer**
  ↓
  markdown
  ↓
  **markdown-it or pandoc renderer**
  ↓
  html
  ↓
  `onDidParseMarkdown(html)`
  ↓
  html, and then rendered in the preview
  ```

- (Beta) Supported to export the selected element in preview to .png file and copy the blob to the clipboard:

  ![image](https://github.com/shd101wyy/vscode-markdown-preview-enhanced/assets/1908863/046759d8-6d89-4f41-8420-b863d2094fe7)

### Bug fixes

- Fixed a bug of importing files that contains empty heading: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1840
- Fixed a bug of rendering inline math in image name: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1846
- Fixed a bug of parsing inline code: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1848

## [0.9.3] - 2023-10-15

### Bug fixes

- Better handling of source map for importing files.

## [0.9.2] - 2023-10-15

### New features

- Added `ID` button to copy the element id to clipboard:

  ![Screenshot from 2023-10-15 15-34-27](https://github.com/shd101wyy/crossnote/assets/1908863/ede91390-3cca-4b83-8e30-33027bf0a363)

- Supported to import section of markdown by header id:

  ```markdown
  @import "test.md#header-id"

  or

  ![](test.md#header-id)

  or

  ![[test#header-id]]
  ```

### Bug fixes

- URL fragments on image links do not load: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1837
- Supported matplotlib-type preview for other Python tools like `pipenv`: https://github.com/shd101wyy/crossnote/issues/332

## [0.9.1] - 2023-10-14

### Buf fixes

- Fixed rendering vega and vega-lite. Also fixed `interactive=true` attribute for vega.

## [0.9.0] - 2023-10-13

### New features

- Added two more syntaxes to import files in addition to the `@import` syntax. Please note that these syntaxes only work on new lines. For example, they won't work within list items.
  - Use the image syntax but with other file extensions:
    ```markdown
    ![](path/to/file.md)
    ![](path/to/test.py){.line-numbers}
    ![](path/to/test.js){code_block=true}
    ```
  - Use the wikilink syntax but with other file extensions:
    ```markdown
    ![[file]]
    ![[path/to/test.py]]{.line-numbers}
    ![[path/to/test.js]]{code_block=true}
    ```

### Bug fixes

- Fixed a header id generation bug https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1833
- Fixed parsing block attributes from curly bracket when `enableTypographer` is enabled https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1823
- Fixed the bug of not rendering the `@import` file:
  - https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1832
  - https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1834
- Fixed rendering the vega and vega-lite diagrams.

## [0.8.24] - 2023-10-10

### Bug fixes

- Improved the handling of `[toc]`: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1825
- Supported to set env variables in paths of configuration: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1826
- Fixed the footer style: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1822
- Fixed the bug of generating the header id: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1827
- Fixed the bug of `@import` files that contains unicode characters: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1823
- Now use node.js 18 for the project.

## [0.8.23] - 2023-10-10

### Bug fixes

- Fixed exporting reveal.js presentation.

## [0.8.22] - 2023-10-10

### Bug fixes

- Fixed a bug of loading image https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1819
- Fixed a bug of parsing slides https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1818

## [0.8.21] - 2023-10-09

### Bug fixes

- Fixed a bug of rendering front-matter that caused the failure of rendering slides: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1814

## [0.8.20] - 2023-10-09

### New features

- Supported prefix in front of Kroki diagram types https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1785.  
  So now all diagrams below will get rendered using Kroki:

  ````markdown
  ```kroki-plantuml
  @startuml
  A -> B
  @enduml
  ```

  ```plantuml {kroki=true}
  @startuml
  A -> B
  @enduml
  ```
  ````

- Improved the source map handling for `@import "..."` syntax.

### Bug fixes

- Now exporting files won't include the source map.
- Fixed some Reveal.js presentation related bugs:
  - https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1815
  - https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1814

## [0.8.19] - 2023-10-06

### Changes

- Deprecated the `processWikiLink` in `parser.js`. Now `crossnote` handles how we process the wiki link.  
  We also added two more options:
  - `wikiLinkTargetFileExtension`: The file extension of the target file. Default is `md`. For example:
    - `[[test]]` will be transformed to `[test](test.md)`
    - `[[test.md]]` will be transformed to `[test](test.md)`
    - `[[test.pdf]]` will be transformed to `[test](test.pdf)` because it has a file extension.
  - `wikiLinkTargetFileNameChangeCase`: How we transform the file name. Default is `none` so we won't change the file name.  
    A list of available options can be found at: https://shd101wyy.github.io/crossnote/interfaces/NotebookConfig.html#wikiLinkTargetFileNameChangeCase

### Bug fixes

- Reverted the markdown transformer and deleted the logic of inserting anchor elements as it's causing a lot of problems.  
  The in-preview editor is not working as expected. So we now hide its highlight lines and elements feature if the markdown file failed to generate the correct source map.

## [0.8.18] - 2023-10-05

### New features

- Updated the `katex` version to `0.16.9`.

### Improvements

- Added `end-of-document` class name to the element of the last line of the preview.
- Exported the `KatexOptions` and `MermaidConfig` interfaces.

## [0.8.17] - 2023-10-04

### New features

- 📝 Supported in-preview editor that allows you to edit the markdown file directly in the preview 🎉.  
  This feature is currently in beta.  
  When the editor is open, you can press `ctrl+s` or `cmd+s` to save the markdown file. You can also press `esc` to close the editor.
- Deprecated the VS Code setting `markdown-preview-enhanced.singlePreview`.  
  Now replaced by `markdown-preview-enhanced.previewMode`:
  - **Single Preview** (_default_)  
    Only one preview will be shown for all editors.
  - **Multiple Previews**  
    Multiple previews will be shown. Each editor has its own preview.
  - **Previews Only** 🆕  
    No editor will be shown. Only previews will be shown. You can use the in-preview editor to edit the markdown.
- Supported to set attribute to image and link, e.g.:

  ```markdown
  ![](path/to/image.png){width=100 height=100}
  ```

- Improved the markdown transformer to better insert anchors for scroll sync and highlight lines and elements.  
  Added more tests for the markdown transformer to make sure it works as expected.
- Added the reading time estimation in the preview footer ⏲️.
- Added `Edit Markdown` menu item to the context menu of the preview, which offers two options:
  - **Open VS Code Editor**
    Open the markdown file in VS Code editor.
  - **Open In-preview Editor**
    Open the markdown file in the in-preview editor.
- Updated the mermaid version to the latest `10.5.0`
- Added the API website: https://shd101wyy.github.io/crossnote/

### Bug fixes

- Fixed the font size of the `github-dark.css` code block theme.
- Fixed the anchor jump bugs: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1790
- Fixed list item style bug: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1789
- Fixed a data race bug that caused the preview to hang.

## [0.8.16] - 2023-09-24

### New features

- Added `head.html` config file to allow you to include custom HTML in the `<head>` of the preview.
  This could be useful for adding custom CSS or JavaScript to the preview.

### Bug fixes

- Fixed the `none.css` preview theme bug https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1778.
- Fixed the bug of copying texts in preview https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1775.
- Added `<code>` in `<pre>` while rendering code blocks in preview.

## [0.8.15] - 2023-09-17

### New features

- Added the `includeInHeader` option, which allows you to include custom HTML in the `<head>` of the preview.
  This could be useful for adding custom CSS or JavaScript to the preview.

### Bug fixes

- Fixed the bug of missing the backlinks on the `vue.css` theme.
- Fixed the back to top button. https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1769

## [0.8.14] - 2023-09-15

### New features

- (Beta) Added the [bitfield](https://github.com/wavedrom/bitfield) diagram support. Supported both `bitfield` and `bit-field` code fences. https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1749
  ````
  ```bitfield {vspace=100}
  [
    {name: 'IPO',   bits: 8},
    {               bits: 7},
    {name: 'BRK',   bits: 5, type: 4},
    {name: 'CPK',   bits: 1},
    {name: 'Clear', bits: 3, type: 5},
    {               bits: 8}
  ]
  ```
  ````

### Bug fixes

- Fixed the `vue.css` theme bug that caused the missing scroll bar in the preview. Also fixed a context menu bug for selecting the `vue.css` theme.

## [0.8.13] - 2023-09-15

### Bug fixes

- Fixed rendering MathJax in preview https://github.com/shd101wyy/crossnote/pull/311.
- Fixed the preview background color https://github.com/shd101wyy/crossnote/pull/312.
- Added error message when failed to parse the YAML front-matter. Also escaped the HTML rendered in the front-matter table in preview. https://github.com/shd101wyy/crossnote/pull/312.

## [0.8.12] - 2023-09-15
