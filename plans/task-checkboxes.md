# Checkboxes anywhere in a line — `enableTaskCheckboxSyntax`

Status: **implemented** (crossnote PR #717; the extension's half follows a release)

## Goal

Let `[ ]`, `[x]` and `[X]` anywhere in prose — not only after the bullet of a
list item — be checkboxes in the page crossnote renders, opt-in, with a click
naming the line and the column of its marker so that a host edits the note
there.

## Why

vscode-markdown-preview-enhanced does this in the extension (vscode-mpe#2459),
by rewriting the markdown before crossnote renders it: a second reader of the
note set in front of the parser. Every fix of it in the extension's 0.8.43
(vscode-mpe#2526, #2528, #2531) was that reader disagreeing with the parser —
a marker inside a formula, inside a code span, after an unfinished comment, on
the line after a lone `\r`. The reading of a note belongs to the one parser
that has it, and the extension's `AGENTS.md` says so since #2533.

## What was checked

On crossnote 0.9.50 with markdown-it 15.0.3, by probes:

- **The inline rules run in this order:** `text, linkify, newline, math,
escape, backticks, critic-markup, strikethrough, mark, emphasis, sup, sub,
link, image, footnote_inline, footnote_ref, wikilink, tag, autolink,
html_inline, entity`. A rule registered after `image` is reached only after
  an escape (`\[ ]`), a code span (over a line break too), a formula, a
  critic-markup span and a link with a destination have taken their text.
- **The block layer reads first.** Fenced and indented code, raw HTML blocks,
  `:::` fences, formula blocks and reference definitions never reach the
  inline parser; quote and list markers are stripped before the inline content
  is built; a comment that closes in its paragraph is one `html_inline`
  token, and one that does not close is text.
- **What the rule has to decide itself:** `[ ](` with a destination that does
  not parse; `![ ]` without one; `[[ ]]`; `[x]:` on a continuation line (a
  definition only at the start of a block); an unclosed inline `<code>` or
  `<pre>` — markdown-it parses the text inside them (`<code>*x*</code>` makes
  an `em`); the alt text of an image (parsed in a state of its own).
- **A bracket in the text of a link is not a link**: markdown-it's `parseLinkLabel`
  with `disableNested` takes `[a [ ] b](url)` for a text that is no link, so a
  marker there is prose (pinned in the tests). The rule needs no guard for
  the text of a link.
- **No column exists in the engine.** `Token.map` is `[firstLine, lastLine]`
  of a block token; `inline` tokens have none, and a table cell's `inline`
  token has `map === null`; `StateInline.pos` counts in the content of the
  `inline` token.
- **How that content is made** (`StateBlock.getLines`): each line is the
  source line from its first non-space character on, verbatim, except that the
  indentation a list or a quote leaves is converted to spaces, a cell of a
  table is trimmed with `\|` unescaped, and the block rules trim the ends of
  the whole content.
- **The lines the parser numbers are VS Code's.** markdown-it 15 normalizes
  `\r\n` and a lone `\r` to `\n` in its core `normalize` rule, so a lone `\r`
  is a line break to it, as to VS Code. The transformer's loop did not count
  it — fixed in the same PR.
- **What the parser reads is the transformed text.** `state.src` is what the
  transformer made of the note: a line keeps its number, but not always its
  text — the leading marker of a task list becomes an `<input>` element and
  an inline embed an element, both of another length. A column read in that
  line is carried over to the line of the note (`columnMap`): before the
  rewritten stretch it is the note's, after it it is shifted, inside it there
  is no saying and the checkbox is shown, not clicked. The lines of the note
  reach the parser as `env.sourceLines` (`Notebook.renderMarkdown`).
- **What is rendered apart from the page:** an imported file by a markdown-it
  of `sourceMap: false` (`widget.ts`), an embedded note by an engine of its
  own (`embedded-wikilinks.ts`, whose lines are the embedded file's), exports
  with `sourceMap: false`.
- **The sanitizers** keep `<input>`, `type`, `class`, `checked`, `disabled`
  and `data-*`: `sanitizeRenderedHTML` strips `on*` and dangerous addresses;
  the webview's DOMPurify allows `input` and data attributes.
- **The other parsers:** `markdown-yo` has no token API and no such option;
  pandoc reads the note itself. The feature is markdown-it's.

## Design

1. **The option.** `enableTaskCheckboxSyntax` in `NotebookConfig`, default
   `false`. The rule reads it at parse time, as the math rules do, so
   `updateConfig` takes effect at once.
2. **The rule** (`src/custom-markdown-it-features/task-checkbox.ts`), after
   `image`. It takes `[`, `]` and a space, `x` or `X` between, and leaves the
   marker as text: after `!`, `[` and `]`; when `(` or `]` follows; when `:`
   follows a marker that is not blank; inside an open inline `<code>`/`<pre>`
   (looked up in the tokens pushed so far, `<code/>` opening its element,
   read once per content so that a paragraph of markers costs what the
   paragraph costs). A marker in the alt text of an image is pushed and turned
   back into text by the core pass, which leaves markdown-it's image rule
   untouched.
3. **The line and the column**, by a core rule after `inline`, when the
   instance renders a source map: the line is the `map` of the `inline` token
   plus the newlines before the offset — the row's `map` for a table cell —
   and the column is where the content line stands in the line that was
   parsed, found from the start of the line and, in a table row, from where
   the cell before ended (`findContent`, `contentEndsAt`: a backslash the
   line has and the content does not is stepped over), then carried over to
   the line of the note (`columnMap`). A line whose content is not found
   names no line: its checkboxes are shown, not clicked. The attributes are
   `data-source-line` (as every block has it) and `data-checkbox-offset`.
   With no source map — an import, an export — there are none.
4. **The transformer's own checkbox names its column too**
   (`data-checkbox-offset`, the quote marker of the line included), so that a
   host edits the marker that was clicked on a line with more than one.
5. **The page.** `<input type="checkbox" class="task-list-item-checkbox"
… checked?>`. The pass that gives a list item the class `task-list-item`
   does so only for a checkbox that leads its item — the first thing in it,
   its own or in its first paragraph — and marks that checkbox
   `task-list-item-leading`. In the preview the webview marks the page the
   same way (the engine's pass is the export's). The style of the themes pulls
   every `.task-list-item-checkbox` into the place of the bullet, so
   `styles/preview.less` gives one that does not lead a margin of its own.
6. **The click.** The webview binds every checkbox that has a `data-source-line`
   — not only one inside an `li` — and posts `clickTaskListCheckbox` with the
   line and, when there is one, the offset: the message the extension takes
   already. A checkbox inside an embedded note is not bound: its lines are
   another file's. In the wiki, in a page that shows a translation (whose
   text is not the note's) and in an embed a click does nothing.
7. **The toggle** (`toggleTaskCheckboxLine` in `src/lib/task-checkbox.ts`,
   exported): the marker at the offset, or without one the first on the line
   — the reading of the extension, which the serve app uses now and the
   extension imports once it takes the new crossnote.
8. **The lines of a note with a lone `\r`.** The transformer normalizes
   `\r\n?` to `\n`, as the parser and VS Code count lines; the lines it names
   were off by one per such line before.
9. **What stays the same.** GFM task lists are made by the transformer as
   before; the two agree on `- [ ] task`, and the rule takes `- [ ]` at the
   end of a line, which the transformer leaves. `markdown-yo` and pandoc do
   not get the feature.

## Milestones

1. The option, the rule, the attributes, and tests on the shapes above — done.
2. The renderer, the classes, the style, the list pass — done.
3. The click in the webview — done; to be tried in a real VS Code with the
   extension's half, in the PR of the extension.
4. The changelog — written in #717.
5. In the extension: the setting turned on, the scan and its script deleted,
   `toggleTaskCheckbox` and `parseLineFragment` imported — after a release
   of crossnote.

## Review

The security review of the first head found no vulnerability and four ways a
click reached another line than the one clicked, each fixed with a test:

1. A front matter shown as code is parsed before the lines of the note, as
   more lines than it has. The engine passes how many (`sourceLinesBefore`),
   and a checkbox names the line of the note.
2. The server split the note on `\n` to toggle a marker. `toggleTaskCheckbox`
   splits as the transformer counts lines and keeps every break as written.
3. `modifySource` split the note the same way, so the output of a code chunk
   went after another chunk. It splits and joins the same way now
   (`splitLinesKeepingBreaks`, `joinLinesKeepingBreaks` in `src/lib/lines.ts`).
4. The title of a callout is parsed on its own, from its first line: its
   checkboxes named line 1. The rule passes over what is parsed inline.

Also: a checkbox is given a line only where the lines of the note are given,
and a line of them that is not a string is passed over.

Left as it was: the `data-source-line` of a block token (a heading, a
paragraph) is still off by the lines of a front matter shown as code — it
was so before, and markdown-it 15 gives its renderer no environment to
know them by; its own change.

The correctness review of the first head found four ways the option changed
what a note rendered with it off, and two ways the page and the export
disagreed — each fixed with a test:

1. A link whose text holds a marker was no link any more: the rule consumed
   the marker while markdown-it scanned the label of the link. The rule
   passes in a scan (`silent`) and inside the text of a link
   (`state.linkLevel`), so `[a [ ] b](c.md)` is what it is with the option
   off.
2. An escaped backslash (`\\`) before a marker made the rule lose the line:
   a backslash the line has is stepped over only where the content does not
   have it.
3. A marker in the `{…}` of attributes (`{title="[x]"}`) was a checkbox in
   the attribute's value. It is turned back into text where the attribute
   block is, before `curly_bracket_attributes` reads it.
4. A marker at the end of a bare address (`www.example.com/[x]`) cut the
   address, and one in the raw text of `<style>` or `<textarea>` became
   markup. A marker glued to a word character or a slash is theirs, and the
   raw-text elements are read as written, as `<code>` and `<pre>` were.
5. A task list that was imported kept its bullet in the preview (the page
   pass only looked at checkboxes that name a line) and lost it in the
   export. Every checkbox is marked in the preview again; only one that
   names a line is clicked.
6. An export had no style for a checkbox in the middle of an item: the
   themes pulled it into the place of the bullet. The export page has the
   rule the preview has (`styles/preview.less`).

Shown and not clicked, by design: a checkbox of an inline footnote
(`^[fn [ ] here]`) — the section of the footnotes is made after the lines of
the note are read.
