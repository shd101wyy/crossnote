/**
 * Markers written into the rendered page for a `<!-- slide -->` and a `[toc]`,
 * and around a file that is imported.
 *
 * A marker is a paragraph of its own, wherever the block before it ends on
 * the line: a fenced block is not followed by a newline, as a paragraph is.
 * One that is not in a paragraph of its own has to start the line.
 *
 * The `<p...>` alternative cannot contain `<`: a page of many `<p` with no
 * `>` is then scanned in linear time. A marker that starts a line has only
 * spaces and tabs before it on that line (`^[ \t]*`), so a page of many
 * line breaks is scanned in linear time too (crossnote#588).
 */

import * as nodeCrypto from 'crypto';

/**
 * The token of one rendering of a note: 16 random bytes as hex, taken from
 * nothing of the note. The rendering puts it into every slide marker it
 * writes — `slideMarker()` — and only a marker that carries it is one
 * (crossnote#589). The number of a slide alone does not do: `0` is always
 * the first slide's, so a marker written as text, wherever its text reaches
 * the page, could start a slide with the class, id, background and source
 * line of another.
 *
 * The bytes come from the global `crypto` where there is one, and else from
 * Node's `crypto` module. The web extension runs this code in a browser
 * worker, where Node's module is a polyfill without `randomBytes`; a sandboxed
 * context can have no global `crypto`, as Jest's `node` environment doesn't.
 */
export function newSlideMarkerToken(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    );
  }
  return nodeCrypto.randomBytes(16).toString('hex');
}

/**
 * The marker the transformer writes for a slide: `<span>[CROSSNOTESLIDE…]</span>`,
 * a paragraph of its own. It names the rendering by its token and the
 * configuration of the slide by its number among the `slideConfigs` of the
 * page.
 *
 * The token comes first, and is 32 hex characters, so that no colon follows
 * the number: `:100:` and `:1234:` are shortcodes to the emoji plugin, which
 * would put the emoji in the place of the number in the marker of the 101st
 * and of the 1235th slide, and the slide would not be cut.
 */
export function slideMarker(
  markerNumber: number,
  slideMarkerToken: string,
): string {
  return `<span>[CROSSNOTESLIDE:${slideMarkerToken}:${markerNumber}]</span>`;
}

/**
 * The slide markers of one rendering: those that carry its token. A marker
 * without it — one written as text — is not matched, and stays the text it
 * is. `slideMarkerToken` is hex, so there is nothing to escape in it.
 *
 * A marker is a paragraph of its own, or starts a line; it comes in a `td`
 * when the table before it has no blank line after it, for markdown-it makes
 * a row of the table of the line of the marker (the cells it has too few are
 * added), and the row is taken along with the marker.
 */
export function slideMarkerRegExp(slideMarkerToken: string): RegExp {
  return new RegExp(
    String.raw`(?:<p[^><]*>|^[ \t]*|<tr[^><]*>\s*)(?:<td[^><]*>)?<span>\[CROSSNOTESLIDE:${slideMarkerToken}:(\d+)\]<\/span>(?:<\/p>|<\/td>(?:\s*<td[^><]*><\/td>)*\s*<\/tr>)?\s*`,
    'gm',
  );
}

export function tocMarkerRegExp(): RegExp {
  return /(?:<p[^><]*>|^[ \t]*)<span>\[CROSSNOTETOC\]<\/span>(?:<\/p>)?\s*/gm;
}

const IMPORT_START = 'crossnote-import:';
const IMPORT_END = 'crossnote-import-end:';

/**
 * The markers the transformer writes around the markdown of a file that is
 * imported, where that is rendered as a document of its own — by markdown-it
 * and markdown-yo, not by pandoc, which reads it in the page: an HTML comment
 * before its first line and one after its last. The page takes both out and,
 * in between, resolves what the file names from the directory the first one
 * carries, which is the directory of the file: `![](img/x.png)` in `sub/a.md`
 * is `sub/img/x.png`, as `@import "img/x.png"` there was already
 * (vscode-mpe#2538). A comment is nothing on the page: no element, no room.
 *
 * Both name the rendering by the token of its slide markers. A comment
 * written in a note carries no token — or that of another rendering, as of a
 * note embedded by `![[…]]` — and is not a marker of the page.
 *
 * The directory is percent-encoded, as the target of an embed is: a
 * directory may hold any character but a slash, and `>` in it would end the
 * comment.
 */
export function importStartMarker(
  directory: string,
  importMarkerToken: string,
): string {
  return `<!--${IMPORT_START}${importMarkerToken}:${encodeURIComponent(directory)}-->`;
}

export function importEndMarker(importMarkerToken: string): string {
  return `<!--${IMPORT_END}${importMarkerToken}-->`;
}

/**
 * Read the markers from a comment: `comment` is what stands between `<!--`
 * and `-->`.
 *
 * With `importMarkerToken`, that of the rendering, only a marker of that
 * rendering is one, so that a comment written in a note is not: this is how
 * the page reads them (`render-enhancers/resolved-image-paths.ts`). Without
 * it a marker of whatever rendering is one: what reads a text the transformer
 * wrote — the lines of an embedding, the HTML a parser made of them — finds
 * a marker there, and no note wrote that text.
 */

/** The directory the marker that opens a file carries; `null` if none. */
export function importMarkerDirectory(
  comment: string,
  importMarkerToken?: string,
): string | null {
  let prefix: string;
  if (importMarkerToken === undefined) {
    // The token of a rendering is 32 hex characters.
    if (!/^crossnote-import:[0-9a-f]{32}:/.test(comment)) {
      return null;
    }
    prefix = comment.slice(0, IMPORT_START.length + 33);
  } else {
    prefix = `${IMPORT_START}${importMarkerToken}:`;
    if (!comment.startsWith(prefix)) {
      return null;
    }
  }
  try {
    return decodeURIComponent(comment.slice(prefix.length));
  } catch {
    // Not what a marker wrote.
    return null;
  }
}

export function isImportEndMarker(
  comment: string,
  importMarkerToken?: string,
): boolean {
  if (!comment.startsWith(IMPORT_END)) {
    return false;
  }
  const token = comment.slice(IMPORT_END.length);
  return importMarkerToken === undefined
    ? /^[0-9a-f]{32}$/.test(token)
    : token === importMarkerToken;
}

/**
 * The directory of the imported file whose lines `text` is, where the
 * transformer put the marker of the file before its first line; `null` where
 * it did not.
 */
export function importedFileDirectoryOf(text: string): string | null {
  const firstLine = /^[^\n]*/.exec(text)![0];
  const comment = /^<!--(.*)-->$/.exec(firstLine);
  return comment ? importMarkerDirectory(comment[1]) : null;
}

/**
 * Where in the HTML of a page the files it imports open and close: for each
 * marker, of whatever rendering, where it stands and the directory in effect
 * from there on — `null` where that is the page's. In the order of the page.
 */
export function importedFileRanges(
  html: string,
): Array<[number, string | null]> {
  const ranges: Array<[number, string | null]> = [];
  const open: string[] = [];
  for (const comment of html.matchAll(/<!--(.*?)-->/g)) {
    const directory = importMarkerDirectory(comment[1]);
    if (directory !== null) {
      open.push(directory);
    } else if (isImportEndMarker(comment[1])) {
      open.pop();
    } else {
      continue;
    }
    ranges.push([comment.index!, open[open.length - 1] ?? null]);
  }
  return ranges;
}
