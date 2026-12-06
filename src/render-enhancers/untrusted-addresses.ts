import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import { mapSrcsetUrls } from './resolved-image-paths';

/**
 * The attributes an element loads by itself, or that a script of the page
 * loads for it, besides those of an image: the document of an iframe, a
 * video, the image a video shows before it is played, a stylesheet, an
 * image of an SVG — whose `xlink:href` is `href` in the tree —, the
 * background of a table, what reveal.js loads for a slide late, and the
 * markdown of another file it is given. What the sanitizer takes out whole,
 * an `object` or a `script`, is not looked at.
 */
const ADDRESS_ATTRIBUTES = new Set([
  'src',
  'poster',
  'href',
  'background',
  'data-src',
  'data-markdown',
]);

/**
 * The addresses in the text of a style, as it is read below: every `url(…)`
 * — quoted, or bare up to the parenthesis that ends it.
 */
const URLS_OF_A_STYLE = /\burl\(\s*(?:(["'])(.*?)\1|([^"'\s()]*))\s*\)/gi;

/**
 * What takes an address in a style by a bare word, not as the `url()` it is
 * written in: the stylesheet an `@import` names, the font a `@font-face`
 * loads, and an image that `image-set(…)`, `image(…)`, `cross-fade(…)` or
 * `src(…)` takes.
 */
const ADDRESS_BY_A_WORD =
  /@import|@font-face|\b(?:image-set|-webkit-image-set|cross-fade|image|src)\(/i;

/**
 * A backslash at the end of a line of a string: what follows the line
 * carries the string on.
 */
const LINE_CONTINUATION = /^\\(?:\r\n|[\n\r\f])/;

/** `\\66` and `\\2e `: the character it writes, and the space that ends it. */
const HEX_ESCAPE = /^\\([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\r\f ])?/;

/** What ends a string and an address in a style, and what begins a string. */
const DELIMITERS = '\'"()';

/**
 * An escaped quote or parenthesis is read as a character of its own, one no
 * style writes: it neither ends a string nor an address, as the escaped one
 * does not for a browser.
 */
const AS_ESCAPED = (char: string) =>
  DELIMITERS.includes(char)
    ? String.fromCodePoint(0xe000 + DELIMITERS.indexOf(char))
    : char;

/**
 * The CSS as a browser reads it: `\\66` and `\\(` are the characters they
 * write — `\\75rl(\\2e \\2e /a.png)` is `url(../a.png)` —, a backslash at
 * the end of a line of a string is nothing, and a comment is nothing, while
 * `/*` inside a string is the two characters. A string ends at its quote
 * and at a line of its own.
 */
function cssAsBrowserReads(css: string): string {
  let read = '';
  let quote = '';
  for (let i = 0; i < css.length; i++) {
    const char = css[i];
    if (quote) {
      // A newline ends a string as well — a bad one.
      if (char === quote || char === '\n' || char === '\r' || char === '\f') {
        quote = '';
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 1;
      continue;
    }
    if (char !== '\\') {
      read += char;
      continue;
    }
    const lineEnd = LINE_CONTINUATION.exec(css.slice(i, i + 3));
    if (lineEnd) {
      i += lineEnd[0].length - 1;
      continue;
    }
    const hex = HEX_ESCAPE.exec(css.slice(i, i + 8));
    const code = hex ? parseInt(hex[1], 16) : css.charCodeAt(i + 1);
    const written =
      code > 0x10ffff || Number.isNaN(code)
        ? '\uFFFD'
        : String.fromCodePoint(code);
    read += AS_ESCAPED(written);
    i += (hex ? hex[0].length : 2) - 1;
  }
  return read;
}

/**
 * Take out of the page every address of a local file that `mayKeep` refuses.
 *
 * This runs on the page as it stands last, after every enhancer wrote into
 * it — a fragment of another note embedded in a line, the attributes of the
 * slides — and what it takes out is what a browser loads by itself: a link
 * is left alone, as following it is the user's own doing, and an image and
 * a `srcset` are judged where they are resolved. An address is judged as the
 * page wrote it and as a browser reads it. A style that names one is taken
 * out whole: which of its declarations would bring the file into the page is
 * not told here.
 */
export default function enhance(
  $: CheerioAPI,
  mayKeep: (address: string) => boolean,
): void {
  const refused = (address: string) => !mayKeep(address.trim());

  /** Whether a style names a local file that may not be shown. */
  const styleRefused = (css: string): boolean => {
    let namesOne = false;
    const judge = (address: string) => {
      // Nothing is named by an empty word.
      if (address.trim()) {
        namesOne ||= !mayKeep(address.trim());
      }
    };
    const rest = cssAsBrowserReads(css).replace(
      URLS_OF_A_STYLE,
      (_url, _quote, quoted: string | undefined, bare: string | undefined) => {
        judge(quoted ?? bare ?? '');
        return '';
      },
    );
    if (ADDRESS_BY_A_WORD.test(rest)) {
      for (const word of rest.split(/[\s,;"'()]+/)) {
        judge(word);
      }
    }
    // An address read from an attribute, a `file:` one left in a form that
    // is not read here, and a `url(` that is not read as one are refused
    // whatever they are.
    return namesOne || /attr\([^)]*\burl\b|\burl\(|file:/i.test(rest);
  };

  /**
   * The markup a script of the page, or a reader that runs none, takes as
   * markup from the text of the page — the notes of a slide, in the window
   * of the speaker view; a `noscript` — with the same taken out of it. It is
   * handed over as it was unless something was.
   */
  const markupKept = (markup: string): string => {
    const inner = cheerio.load(`<div>${markup}</div>`);
    const before = inner('div').html() ?? '';
    enhance(inner, mayKeep);
    const after = inner('div').html() ?? '';
    return before === after ? markup : after;
  };

  $('*').each((_, element) => {
    if (!('attribs' in element)) {
      return;
    }
    const link = element.name === 'a' || element.name === 'area';
    for (const name of Object.keys(element.attribs)) {
      const value = element.attribs[name];
      if (link && name === 'href') {
        continue;
      }
      // A background of a slide is several addresses, for a stack.
      const background = /^data-background($|-)/i.test(name);
      if (name === 'style') {
        if (styleRefused(value)) {
          delete element.attribs[name];
        }
      } else if (name === 'data-notes') {
        const kept = markupKept(value);
        if (kept !== value) {
          element.attribs[name] = kept;
        }
      } else if (ADDRESS_ATTRIBUTES.has(name) || background) {
        if ((background ? value.split(',') : [value]).some(refused)) {
          delete element.attribs[name];
        }
      } else if (name === 'imagesrcset') {
        // Left as written unless a candidate is refused.
        if (
          mapSrcsetUrls(value, (url) => url, mayKeep) !==
          mapSrcsetUrls(value, (url) => url)
        ) {
          delete element.attribs[name];
        }
      } else if (/^data-/i.test(name) && /^\s*file:/i.test(value)) {
        if (refused(value)) {
          delete element.attribs[name];
        }
      }
    }
  });

  $('style').each((_, element) => {
    if (styleRefused($(element).text())) {
      $(element).remove();
    }
  });

  // A browser that runs scripts reads the text of a `noscript` as text; a
  // reader that runs none — an exporter of the page, for one — reads it as
  // the markup it is written as. It is judged as that.
  $('noscript').each((_, element) => {
    if (
      !('children' in element) ||
      element.children.some((child) => child.type === 'tag')
    ) {
      return;
    }
    const markup = $(element).text();
    const kept = markupKept(markup);
    if (kept !== markup) {
      $(element).text(kept);
    }
  });
}
