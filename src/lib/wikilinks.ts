import MarkdownIt from 'markdown-it';
import useColonFences from '../custom-markdown-it-features/colon-fenced-code-blocks';
import {
  contentEndsAt,
  findContent,
} from '../custom-markdown-it-features/inline-source';
import { registerWikilinkRule } from '../custom-markdown-it-features/wikilink';

/** Zero-based line and UTF-16 columns in the original Markdown. The
 * half-open range includes the optional embed marker. A null body denotes
 * just an opener for completion, never a link to follow. */
export interface WikilinkOccurrence {
  line: number;
  start: number;
  end: number;
  body: string | null;
  isEmbed: boolean;
}

function sourceParser() {
  const md = new MarkdownIt({ html: true });
  useColonFences(md);
  registerWikilinkRule(md, () => true, true);
  return md;
}

let parser: ReturnType<typeof sourceParser> | undefined;

/**
 * Read single-line wikilinks in an editor buffer without a notebook, file
 * access or rendering. Only inline tokens can contribute a link. In
 * particular a code span with identical text cannot steal its position.
 */
export function parseWikilinks(source: string): WikilinkOccurrence[] {
  if (!source.includes('[[')) return [];
  parser ??= sourceParser();
  const lines = source.split(/\r\n?|\n/);
  const result: WikilinkOccurrence[] = [];
  let row: number | undefined;
  let after = 0;
  for (const token of parser.parse(source, {})) {
    if (token.type === 'tr_open') {
      row = token.map?.[0];
      after = 0;
    }
    if (token.type !== 'inline' || !token.children) continue;
    const cell = token.map === null;
    const first = token.map?.[0] ?? row;
    if (first === undefined) continue;
    const links = token.children.flatMap((child) => {
      const offset = child.meta?.offset;
      if (typeof offset !== 'number') return [];
      if (child.type !== 'wikilink' && child.type !== 'wikilink_start')
        return [];
      return [
        { offset, body: child.type === 'wikilink' ? child.content : null },
      ];
    });
    // Even a cell without links advances the search past its text.
    if (!cell && !links.length) continue;
    let base = 0;
    let next = 0;
    for (const [index, content] of token.content.split('\n').entries()) {
      const line = first + index;
      const raw = lines[line] ?? '';
      const text = content.trimStart();
      const found = text ? findContent(raw, text, cell ? after : 0) : null;
      if (cell && found) after = found[1];
      let column = found?.[0] ?? 0;
      let from = content.length - text.length;
      while (
        next < links.length &&
        links[next].offset < base + content.length
      ) {
        const link = links[next++];
        if (!found) continue;
        const offset = link.offset - base;
        const body = link.body;
        const to = offset + (body === null ? 2 : body.length + 4);
        const open = contentEndsAt(raw, column, content, from, offset);
        if (open === null) continue;
        const end = contentEndsAt(raw, open, content, offset, to);
        if (end === null) continue;
        const isEmbed = content[offset - 1] === '!';
        result.push({
          line,
          start: isEmbed ? open - 1 : open,
          end,
          body,
          isEmbed,
        });
        from = to;
        column = end;
      }
      base += content.length + 1;
    }
  }
  return result;
}
