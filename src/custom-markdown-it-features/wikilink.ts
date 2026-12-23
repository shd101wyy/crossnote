/**
 * inline [[]]
 * [[...]]
 */

import * as path from 'path';
import type { MarkdownIt } from 'markdown-it';
import { Notebook } from '../notebook';

/**
 * For each index, the next unescaped `]]` a scan starting there would find.
 * `\x` skips the next character, so `\]]` is escaped, `\\]]` is not, and
 * `\]]]` matches at the second and third `]`. Editor mode also stops at a
 * newline or a nested `[[`.
 */
function nextUnescapedCloser(src: string, editor: boolean): number[] {
  const n = src.length;
  const next = new Array<number>(n + 1);
  next[n] = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (editor && (src[i] === '\n' || src.startsWith('[[', i))) {
      next[i] = -1;
    } else if (src[i] === '\\') {
      if (editor && src[i + 1] === '\n') {
        next[i] = -1;
      } else {
        next[i] = i + 2 <= n ? next[i + 2] : -1;
      }
    } else if (src.startsWith(']]', i)) {
      next[i] = i;
    } else {
      next[i] = next[i + 1];
    }
  }
  return next;
}

/** The source reader also needs an opener while the user is typing. */
export function registerWikilinkRule(
  md: MarkdownIt,
  enabled: () => boolean,
  editor: boolean = false,
) {
  const closerByState = new WeakMap<object, number[]>();

  md.inline.ruler.before('autolink', 'wikilink', (state, silent) => {
    if (silent || !enabled() || !state.src.startsWith('[[', state.pos)) {
      return false;
    }

    const tag = ']]';
    let closers = closerByState.get(state);
    if (!closers) {
      closers = nextUnescapedCloser(state.src, editor);
      closerByState.set(state, closers);
    }
    const end = closers[state.pos + tag.length];

    if (end > state.pos + tag.length) {
      const token = state.push('wikilink', 'a', 0);
      token.content = state.src.slice(state.pos + tag.length, end);
      if (editor) token.meta = { offset: state.pos };

      state.pos = end + tag.length;
      return true;
    }
    if (!editor) return false;
    // Only the opening brackets are known. Leave the rest of the line to
    // the parser so an unfinished link does not hide another inline token.
    const opener = state.push('wikilink_start', '', 0);
    opener.meta = { offset: state.pos };
    state.pos += 2;
    return true;
  });
}

export default (md: MarkdownIt, notebook: Notebook) => {
  registerWikilinkRule(md, () => notebook.config.enableWikiLinkSyntax);

  md.renderer.rules.wikilink = (tokens, idx) => {
    const { content } = tokens[idx];
    if (!content) {
      return '';
    }

    const { href, text } = resolveWikilinkTarget(notebook, content);
    return `<a href="${md.utils.escapeHtml(href)}">${md.utils.escapeHtml(
      text,
    )}</a>`;
  };
};

/**
 * What a wikilink stands for: `href`, the target resolved from the path of
 * the file being rendered by the configured `wikiLinkResolution` and made
 * relative to that file's directory, its hash and block reference after it;
 * and `text`, the alias when the link carries one and the target formatted
 * Obsidian-style otherwise. The markdown-it renderer writes it, and the
 * post-processing of markdown-yo's output writes it over the link that
 * parser renders.
 *
 * A wikilink in the lines of a file that is imported is resolved from the
 * note being rendered, as every wikilink is (`inAnImportedFile`); but the
 * page resolves what those lines name from the directory of the imported
 * file (`render-enhancers/resolved-image-paths.ts`), so its `href` is made a
 * path from the root of the project instead, which is resolved the same from
 * either directory: the link leads where it led.
 */
export function resolveWikilinkTarget(
  notebook: Notebook,
  content: string,
  inAnImportedFile: boolean = notebook.renderingAnImportedFile,
): { href: string; text: string } {
  const { text, link, hash, blockRef } = notebook.processWikilink(content);

  // processWikilink appends hash and blockRef to the link string.
  // Strip them to get the pure file path for resolveWikilink().
  const fragment = (hash || '') + (blockRef || '');
  const filePart = fragment
    ? link.slice(0, link.length - fragment.length)
    : link;

  // Resolve using the configured wikiLinkResolution mode so that
  // wikiLinkResolution:'shortest' (and 'absolute') actually affect
  // the preview <a href>.  (Previously only processWikilink() was
  // called, which never does path resolution.)
  const resolvedPath = notebook.resolveWikilink(
    filePart,
    notebook.currentRenderFilePath,
  );

  // resolveWikilink returns a notebook-root-relative path (e.g. 'test.md',
  // 'sub\dir\note.md' on Windows).  The render-enhancer resolved-image-paths.ts
  // will later call resolveFilePath(href, …, currentFileDir), which treats
  // any bare relative path as relative to the CURRENT FILE's directory — not
  // the notebook root.  We must therefore convert notebook-relative →
  // file-directory-relative so that the final absolute path is correct.
  const currentFileDir = path
    .dirname(notebook.currentRenderFilePath)
    .replace(/\\/g, '/');
  const resolvedNorm = resolvedPath.replace(/\\/g, '/');
  // path.posix.relative('.', 'test.md') === 'test.md'  (root-level file, viewed from root)
  // path.posix.relative('sub/dir', 'test.md') === '../../test.md'  (cross-directory)
  const fileRelativeHref = path.posix.relative(currentFileDir, resolvedNorm);

  const resolvedLink =
    (inAnImportedFile ? '/' + resolvedNorm : fileRelativeHref) + fragment;

  // When the user provided an alias (`[[…|Display]]`) processWikilink
  // already gave us the alias as `text`.  When they didn't, `text`
  // equals the raw content (e.g. "README#^abc"), which is ugly.
  // Format it Obsidian-style: "Note > Heading > ^block".
  const displayText = content.includes('|')
    ? text
    : formatWikilinkDisplay(text);

  return { href: resolvedLink, text: displayText };
}

/**
 * Format a wikilink target like "Note", "Note#Heading", "Note^abc",
 * "Note#Heading^abc", or just "#Heading" / "^abc" into a
 * human-readable display string with " > " separators.
 *
 *   "Note"                  -> "Note"
 *   "Note#Heading"          -> "Note > Heading"
 *   "Note^abc"              -> "Note > ^abc"
 *   "Note#Heading^abc"      -> "Note > Heading > ^abc"
 *   "#Heading"              -> "Heading"  (self-link)
 *   "^abc"                  -> "^abc"     (self-link)
 */
export function formatWikilinkDisplay(raw: string): string {
  const hashIdx = raw.indexOf('#');
  const blockIdx = raw.indexOf('^');

  let parts: string[];
  if (hashIdx === -1 && blockIdx === -1) {
    parts = [raw];
  } else if (hashIdx === -1) {
    // ^block only
    parts = [raw.slice(0, blockIdx), raw.slice(blockIdx)];
  } else if (blockIdx === -1) {
    // # only
    parts = [raw.slice(0, hashIdx), raw.slice(hashIdx + 1)];
  } else if (blockIdx < hashIdx) {
    // Reverse order `Note^abc#Heading` — Obsidian doesn't actually
    // produce this shape, but if a user types it we still split into
    // three readable parts in source order rather than dropping the
    // block ref silently.
    parts = [
      raw.slice(0, blockIdx),
      raw.slice(blockIdx, hashIdx),
      raw.slice(hashIdx + 1),
    ];
  } else {
    // Note#Heading^block
    parts = [
      raw.slice(0, hashIdx),
      raw.slice(hashIdx + 1, blockIdx),
      raw.slice(blockIdx),
    ];
  }

  return parts.filter((p) => p.length > 0).join(' > ');
}
