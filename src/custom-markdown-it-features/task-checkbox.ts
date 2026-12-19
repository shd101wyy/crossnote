/**
 * `[ ]`, `[x]` and `[X]` anywhere in a line are task checkboxes when
 * `enableTaskCheckboxSyntax` is on: in prose, in a table cell, after the
 * bullet of a quoted list item. The parser says where a marker is not one —
 * code, a formula, a link, the alt text of an image. The task lists of GFM
 * are made by the transformer as before.
 */

import type { MarkdownIt, StateCore, Token } from 'markdown-it';
import type { ExtendedMarkdownItOptions, Notebook } from '../notebook';

const MARKER = /^\[[ xX]\]/;
const CODE_ELEMENT = /^<\/?(code|pre)(?=[\s/>])/i;

/** The tokens of an inline content, read as far as the last marker found them. */
interface OpenElements {
  read: number;
  code: number;
  pre: number;
}

/**
 * Where `content` — a line of an inline content, from its first non-space
 * character — stands in the line of the note at or after `from`: the index of
 * its first character and the index after its last, or null where it does not
 * stand.
 */
function findContent(
  line: string,
  content: string,
  from: number,
): [number, number] | null {
  for (let start = from; start + content.length <= line.length; start += 1) {
    const end = contentEndsAt(line, start, content);
    if (end !== null) {
      return [start, end];
    }
  }
  return null;
}

/**
 * The index in `line` after the characters `from`…`to` of `content` that
 * stand at `at`, or null where they do not stand. A backslash the line has
 * and the content does not is stepped over: a cell of a table has `\|`
 * unescaped.
 */
function contentEndsAt(
  line: string,
  at: number,
  content: string,
  from: number = 0,
  to: number = content.length,
): number | null {
  let i = at;
  for (let j = from; j < to; j += 1, i += 1) {
    let code = line.charCodeAt(i);
    if (
      code === 0x5c /* '\' */ &&
      line.charCodeAt(i + 1) === content.charCodeAt(j)
    ) {
      i += 1;
      code = line.charCodeAt(i);
    }
    if (code !== content.charCodeAt(j)) {
      return null;
    }
  }
  return i;
}

/**
 * How the columns of a line as it is parsed carry over to the line of the
 * note it was made of. The transformer may have rewritten one stretch of it:
 * before the stretch a column is the note's, after it it is shifted by what
 * the stretch grew or shrank, and inside it there is no saying (null).
 */
function columnMap(
  parsedLine: string,
  noteLine: string | undefined,
): (column: number) => number | null {
  if (noteLine === undefined) {
    return (column) => column;
  }
  let before = 0;
  while (
    before < parsedLine.length &&
    before < noteLine.length &&
    parsedLine.charCodeAt(before) === noteLine.charCodeAt(before)
  ) {
    before += 1;
  }
  let after = 0;
  while (
    after < parsedLine.length - before &&
    after < noteLine.length - before &&
    parsedLine.charCodeAt(parsedLine.length - 1 - after) ===
      noteLine.charCodeAt(noteLine.length - 1 - after)
  ) {
    after += 1;
  }
  const shift = noteLine.length - parsedLine.length;
  return (column) =>
    column < before
      ? column
      : column >= parsedLine.length - after
        ? column + shift
        : null;
}

/**
 * How many lines of what is parsed stand before the first line of the note
 * (`sourceLinesBefore` of the environment) — a front matter shown as code.
 * Anything that is not a count is none.
 */
function linesBefore(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

/** A checkbox back to the text it is written as. */
function asText(tokens: Token[]): void {
  for (const token of tokens) {
    if (token.type === 'image' && token.children) {
      asText(token.children);
    } else if (token.type === 'task_checkbox') {
      token.type = 'text';
      token.tag = '';
      token.attrs = null;
      token.meta = null;
    }
  }
}

export default (md: MarkdownIt, notebook: Notebook) => {
  const openElements = new WeakMap<Token[], OpenElements>();

  /**
   * Whether the marker stands inside a `<code>` or `<pre>` element that is
   * still open: its text is shown as written. The tokens pushed so far are
   * read once, so a paragraph of markers costs what the paragraph costs.
   */
  const inOpenCodeElement = (tokens: Token[]): boolean => {
    let open = openElements.get(tokens);
    if (!open) {
      open = { read: 0, code: 0, pre: 0 };
      openElements.set(tokens, open);
    }
    for (; open.read < tokens.length; open.read += 1) {
      const token = tokens[open.read];
      if (token.type !== 'html_inline') {
        continue;
      }
      const element = CODE_ELEMENT.exec(token.content);
      if (!element) {
        continue;
      }
      const name = element[1].toLowerCase() as 'code' | 'pre';
      open[name] =
        token.content[1] === '/' ? Math.max(open[name] - 1, 0) : open[name] + 1;
    }
    return open.code > 0 || open.pre > 0;
  };

  md.inline.ruler.after('image', 'task_checkbox', (state, silent) => {
    if (
      !notebook.config.enableTaskCheckboxSyntax ||
      state.src.charCodeAt(state.pos) !== 0x5b /* '[' */
    ) {
      return false;
    }
    const marker = state.src.slice(state.pos, state.pos + 3);
    if (!MARKER.test(marker)) {
      return false;
    }
    const next = state.src.charAt(state.pos + 3);
    const prev = state.pos > 0 ? state.src.charAt(state.pos - 1) : '';
    // After `!` and `[` (`![ ]`, `[[x]]`) and `]`, and before `(` and `]`.
    // `[x]:` may be a link reference definition; a space is no label.
    if (
      next === '(' ||
      next === ']' ||
      (next === ':' && marker[1] !== ' ') ||
      prev === '!' ||
      prev === '[' ||
      prev === ']' ||
      inOpenCodeElement(state.tokens)
    ) {
      return false;
    }

    if (!silent) {
      const token = state.push('task_checkbox', 'input', 0);
      token.content = marker;
      token.meta = { offset: state.pos };
    }
    state.pos += 3;
    return true;
  });

  md.renderer.rules.task_checkbox = (tokens, idx, _options, _env, self) => {
    const token = tokens[idx];
    return `<input type="checkbox" class="task-list-item-checkbox"${self.renderAttrs(
      token,
    )}${token.content[1] === ' ' ? '' : ' checked'}>`;
  };

  /**
   * A checkbox names its line and the column of `[` in it, for a click to
   * edit the marker — only where the instance renders a source map. The
   * column is read in the line as it is parsed and carried over to the line
   * of the note (`sourceLines` of the environment): the transformer may have
   * rewritten a stretch of the line before the marker — the marker of a task
   * list became an `<input>`, an embed an element — and inside such a
   * stretch there is no saying where a marker is: that checkbox is shown,
   * not clicked. A cell of a table has the line of its row, and a column
   * after where the cell before ended.
   *
   * The line is the line of the note. What is parsed has a line for each
   * line of the note, as a rule, and the lines of a front matter shown as
   * code (`sourceLinesBefore` of the environment) before the first of them.
   * A fragment parsed on its own — the title of a callout — is numbered from
   * its own first line: its checkboxes are shown, not clicked.
   */
  md.core.ruler.after('inline', 'task_checkbox', (state: StateCore) => {
    if (state.inlineMode) {
      return;
    }
    const parsedLines = (state.md.options as ExtendedMarkdownItOptions)
      .sourceMap
      ? state.src.split('\n')
      : null;
    const env: { sourceLines?: unknown; sourceLinesBefore?: unknown } =
      state.env;
    const noteLines: unknown[] | undefined = Array.isArray(env.sourceLines)
      ? env.sourceLines
      : undefined;
    const before = linesBefore(env.sourceLinesBefore);
    let row: number | null = null; // the line of the table row being read
    let after = 0; // where in it the cell before ended

    for (const token of state.tokens) {
      if (token.type === 'tr_open' && token.map) {
        row = token.map[0];
        after = 0;
      }
      if (token.type !== 'inline' || !token.children) {
        continue;
      }
      const { children } = token;
      for (const child of children) {
        // The alt text of an image is parsed in a state of its own.
        if (child.type === 'image' && child.children) {
          asText(child.children);
        }
      }
      if (!parsedLines) {
        continue;
      }
      const cell = token.map === null;
      const first = cell ? row : token.map?.[0];
      if (first === null || first === undefined) {
        continue;
      }

      const checkboxes = children
        .filter((child) => child.type === 'task_checkbox')
        .map((token) => ({ token, offset: token.meta?.offset as number }));
      const contentLines = token.content.split('\n');
      let startsAt = 0; // where the content line starts in the content
      let read = 0; // how many checkboxes stand in the lines read
      for (let k = 0; k < contentLines.length; k += 1) {
        const contentLine = contentLines[k];
        const parsedLine = parsedLines[first + k] ?? '';
        const firstChar = Math.max(contentLine.search(/\S/), 0);
        const text = contentLine.slice(firstChar);
        // A line whose content is not found in the line that was parsed
        // names no line: its checkboxes are shown, not clicked.
        const found = text
          ? findContent(parsedLine, text, cell ? after : 0)
          : null;
        // Without the line of the note there is no saying where the
        // marker stands in it.
        const noteLine = noteLines?.[first + k - before];
        const toNote =
          found && typeof noteLine === 'string'
            ? columnMap(parsedLine, noteLine)
            : null;
        if (cell && found) {
          after = found[1];
        }
        let inLine = found ? found[0] : 0; // where the content line stands in the line parsed
        let inContent = firstChar; // and in the content
        while (
          read < checkboxes.length &&
          checkboxes[read].offset < startsAt + contentLine.length
        ) {
          const { token: checkbox, offset } = checkboxes[read];
          if (toNote) {
            // Read on from the checkbox before, so that a line of markers
            // costs what the line costs.
            const columnInLine = contentEndsAt(
              parsedLine,
              inLine,
              contentLine,
              inContent,
              offset - startsAt,
            );
            const column = toNote(
              columnInLine ?? inLine + (offset - startsAt - inContent),
            );
            // Inside a stretch the transformer rewrote there is no saying.
            if (column !== null) {
              checkbox.attrSet('data-source-line', `${first + k + 1 - before}`);
              checkbox.attrSet('data-checkbox-offset', `${column}`);
            }
            inLine = columnInLine ?? inLine;
            inContent = offset - startsAt + 3;
            inLine += 3;
          }
          read += 1;
        }
        startsAt += contentLine.length + 1;
      }
    }
  });
};
