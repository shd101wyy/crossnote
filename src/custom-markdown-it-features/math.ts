// tslint:disable-next-line no-implicit-dependencies
import type { MarkdownIt } from 'markdown-it';
import { Notebook } from '../notebook';
import parseMath from '../renderers/parse-math';

/** What the math rules write into a token's `meta`. */
type MathMeta = {
  openTag: string;
  closeTag: string;
  displayMode?: boolean;
};

// Read as whole code points, so a letter outside the BMP (two UTF-16 units)
// and a combining accent (`café` decomposed) both count.
const ENDS_WITH_WORD_CHAR = /[\p{L}\p{M}\p{N}]$/u;
// The scripts in which a formula is glued to the words around it: Chinese
// and Japanese write no spaces between words, and Korean, Thai, Lao, Khmer
// and Myanmar do not set a formula off with one (`公式$x$`, `공식$x$`). There
// a `$` glued to a word is every formula, not a currency prefix.
const SPACELESS_SCRIPT =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
// What a `$` glued to a word may still open: a TeX sub- or superscript, or
// a command — `H$_2$O`, `cm$^{-3}$`, `90$\degree$`.
const TEX_START = /^[\^_\\{]/;
// Text that reads as an amount right after a `$`: a digit, or a space
// (including a non-breaking one) and a digit — `$5`, `$ 5`.
const AMOUNT = /^(?:\d|\s\d)/;
// TeX that tells a formula from prose: `$1+1=2$`, `$0 \le x \le 1$`.
const TEX_CHARS = /[\\^_{}=+\-*/<>]/;
// The TeX that prose is never written with, unlike the other signs: `$5/份`,
// `$5 + 税`.
const TEX_MARKUP = /[\\^_{}]/;
const SPACE = /\s/;

/**
 * Decide whether the `$` at `open` and the `$` at `close` delimit inline
 * math, or are currency signs that must stay text.
 *
 * Without this, any two dollar signs in a paragraph form a formula, so
 * "R$ 10 … R$11" renders everything between them as math.  The pair is not
 * math when:
 *
 * - the opener is glued to a letter or digit (`R$`, `US$`) — as in
 *   `@vscode/markdown-it-katex`, VS Code's built-in preview — unless it
 *   starts a TeX sub- or superscript or command (`H$_2$O`, `cm$^{-3}$`), or
 *   the word before it is written in a script that glues a formula to it
 *   (`公式$x$`). There prose has no space to tell it by: the span is prose,
 *   not math, when it starts with an amount, has a word of the script in
 *   it and no TeX markup, as prose there is written with the other TeX
 *   signs too (`价格$5/份，运费$另计`);
 * - the span is prose about an amount: it starts with one (`$5`, `$ 5`),
 *   has a space and no TeX (`$5 to $10`); `$5$`, `$2x$` and `$1+1=2$` are
 *   still formulas;
 * - the closer follows a space and what is between are words — more than
 *   one, with no TeX sign (`$HOME or $PATH`) — or a word follows the closer,
 *   which then reads as the opener of another (`$HOME $PATH`) — unless the
 *   opener has a space too: `$ x $` is a formula with a space on either side
 *   of it, as in VS Code's built-in preview. A formula with a space before
 *   its closer alone (`$x $`, `$a + b $`) renders there too, and so it does
 *   here — one of an amount and a TeX sign included (`$5 - $`), and `$a b $`
 *   stays text. Nor is the pair math when the closer precedes an amount
 *   (`$0.204 … US$ 0,0017`).
 */
export function isDollarMathSpan(
  src: string,
  open: number,
  close: number,
): boolean {
  const before = src.slice(Math.max(0, open - 2), open);
  const gluedToWord = ENDS_WITH_WORD_CHAR.test(before);
  const gluedToSpacelessWord = gluedToWord && SPACELESS_SCRIPT.test(before);
  if (
    gluedToWord &&
    !gluedToSpacelessWord &&
    !TEX_START.test(src.slice(open + 1, open + 2))
  ) {
    return false;
  }
  const content = src.slice(open + 1, close);
  const prose =
    (SPACE.test(content) && !TEX_CHARS.test(content)) ||
    (gluedToSpacelessWord &&
      SPACELESS_SCRIPT.test(content) &&
      !TEX_MARKUP.test(content));
  if (AMOUNT.test(content) && prose) {
    return false;
  }
  // A space before the closer alone leaves prose between two signs as text:
  // what is between are words (`$HOME or $PATH`), or the sign after it reads
  // as the opener of another variable (`$HOME $PATH`). On either side of a
  // formula a space is padding, and one before its closer alone makes a
  // formula of one word or of TeX (`$x $`, `$a + b $`) none the less.
  const between = content.trim();
  if (
    SPACE.test(src.charAt(close - 1)) &&
    !SPACE.test(src.charAt(open + 1)) &&
    (ENDS_WITH_WORD_CHAR.test(src.charAt(close + 1)) ||
      (SPACE.test(between) && !TEX_CHARS.test(between)))
  ) {
    return false;
  }
  return !AMOUNT.test(src.slice(close + 1, close + 3));
}

export default (md: MarkdownIt, notebook: Notebook) => {
  // ── Block-level math ────────────────────────────────────────────
  // markdown-it's block parser runs *before* the inline parser.
  // Without a block-level rule, multi-line `$$…$$` content (e.g.
  // matrices containing `=` on its own line) is split into a Setext
  // heading + a dangling paragraph by the `lheading` rule.  We insert
  // a rule before `lheading` that consumes `$$` blocks early,
  // preventing Setext / paragraph splitting.
  md.block.ruler.before(
    'lheading',
    'math_block',
    (state, startLine, endLine, silent) => {
      if (notebook.config.mathRenderingOption === 'None') {
        return false;
      }
      const pos = state.bMarks[startLine] + state.tShift[startLine];
      const { mathBlockDelimiters: blockDelimiters } = notebook.config;

      let openTag: string | null = null;
      let closeTag: string | null = null;
      for (const [open, close] of blockDelimiters) {
        if (state.src.slice(pos, pos + open.length) === open) {
          openTag = open;
          closeTag = close;
          break;
        }
      }
      if (!openTag || !closeTag) {
        return false;
      }

      // Build the block's logical text line by line. bMarks/tShift/
      // eMarks are already adjusted for container blocks (blockquote
      // markers, list indentation), so scanning raw `state.src`
      // instead would leak `>` / indent prefixes into the math
      // content (vscode-mpe#2361).
      let logical = '';
      for (let line = startLine; line < endLine; line++) {
        logical +=
          (line === startLine ? '' : '\n') +
          state.src.slice(
            state.bMarks[line] + state.tShift[line],
            state.eMarks[line],
          );
      }

      // Scan for the closing delimiter.
      const body = logical.slice(openTag.length);
      let closingIdx = -1;
      let scanPos = 0;
      while (scanPos < body.length) {
        if (body.startsWith(closeTag, scanPos)) {
          closingIdx = scanPos;
          break;
        }
        if (body[scanPos] === '\\') {
          scanPos += 1;
        }
        scanPos += 1;
      }
      if (closingIdx < 0) {
        return false;
      }

      if (silent) {
        return true;
      }

      // Map the closing delimiter's end back to a source line so
      // state.line can advance past the whole block.
      const consumed = openTag.length + closingIdx + closeTag.length;
      let cumulative = 0;
      let nextLine = startLine + 1;
      for (let line = startLine; line < endLine; line++) {
        cumulative +=
          state.eMarks[line] -
          (state.bMarks[line] + state.tShift[line]) +
          (line === startLine ? 0 : 1);
        if (cumulative >= consumed) {
          nextLine = line + 1;
          break;
        }
      }

      const content = body.slice(0, closingIdx).trim();

      const token = state.push('math_block', 'div', 0);
      token.content = content;
      token.meta = { openTag, closeTag };
      token.map = [startLine, nextLine];

      state.line = nextLine;
      return true;
    },
  );

  md.inline.ruler.before('escape', 'math', (state, silent) => {
    if (notebook.config.mathRenderingOption === 'None') {
      return false;
    }

    let openTag: string | null = null;
    let closeTag: string | null = null;
    let displayMode = true;
    const {
      mathBlockDelimiters: blockDelimiters,
      mathInlineDelimiters: inlineDelimiters,
    } = notebook.config;

    for (const tagPair of blockDelimiters) {
      if (state.src.startsWith(tagPair[0], state.pos)) {
        [openTag, closeTag] = tagPair;
        break;
      }
    }

    if (!openTag) {
      for (const tagPair of inlineDelimiters) {
        if (state.src.startsWith(tagPair[0], state.pos)) {
          [openTag, closeTag] = tagPair;
          displayMode = false;
          break;
        }
      }
    }

    if (!openTag || !closeTag) {
      return false; // not math
    }

    let content: string | null;
    let end = -1;
    let i = state.pos + openTag.length;
    while (i < state.src.length) {
      if (closeTag && state.src.startsWith(closeTag, i)) {
        end = i;
        break;
      } else if (state.src[i] === '\\') {
        i += 1;
      }
      i += 1;
    }

    if (end >= 0) {
      content = state.src.slice(state.pos + openTag.length, end);
    } else {
      return false;
    }

    // A currency `$` is text: returning false lets markdown-it emit it
    // literally and retry from the next `$`.
    if (
      openTag === '$' &&
      closeTag === '$' &&
      !isDollarMathSpan(state.src, state.pos, end)
    ) {
      return false;
    }

    if (content && !silent) {
      const token = state.push('math', '', 0);
      token.content = content.trim();
      token.meta = {
        ...(token.meta as MathMeta | undefined),
        openTag,
        closeTag,
        displayMode,
      };

      state.pos += content.length + openTag.length + closeTag.length;
      return true;
    } else {
      return false;
    }
  });

  md.renderer.rules.math = (tokens, idx) => {
    const content: string = tokens[idx].content ?? '';
    const { openTag, closeTag, displayMode } = tokens[idx].meta as MathMeta;
    return parseMath({
      content,
      openTag,
      closeTag,
      renderingOption: notebook.config.mathRenderingOption,
      displayMode,
      katexConfig: notebook.config.katexConfig,
    });
  };

  // Render math_block tokens (produced by the block-level rule).
  // These are always display-mode math.
  md.renderer.rules.math_block = (tokens, idx) => {
    const content: string = tokens[idx].content ?? '';
    const { openTag, closeTag } = tokens[idx].meta as MathMeta;
    return parseMath({
      content,
      openTag,
      closeTag,
      renderingOption: notebook.config.mathRenderingOption,
      displayMode: true,
      katexConfig: notebook.config.katexConfig,
    });
  };

  // Process math inside `html_block` tokens.  Markdown-it treats a
  // top-level HTML block (e.g. `<table>…</table>` starting at column
  // 0) as verbatim content — its inline parser never sees the
  // contents, so the inline math rule above doesn't fire on
  // `$a^2$` written inside `<td>…</td>`.  This was a regression
  // reported in vscode-mpe#2280: 0.8.22 used to render those
  // formulas; later versions stopped.
  //
  // Hook the html_block render rule, run the rendered content
  // through `renderMathInHtml`, and replace any unprotected math
  // delimiters with the configured renderer's output.  Inline HTML
  // (`<span>$x$</span>`) already worked because markdown-it's
  // inline parser splits around the tags; this fix only touches
  // the block path.
  const defaultHtmlBlock = md.renderer.rules.html_block;
  md.renderer.rules.html_block = (tokens, idx, options, env, self) => {
    const html = defaultHtmlBlock
      ? defaultHtmlBlock(tokens, idx, options, env, self)
      : tokens[idx].content;
    if (notebook.config.mathRenderingOption === 'None') {
      return html;
    }
    return renderMathInHtml(html, notebook);
  };
};

/**
 * Scan a chunk of rendered HTML for math delimiters and replace each
 * match with the rendered output of `parseMath`.  Used to recover
 * math rendering inside `html_block` tokens, where the inline math
 * rule never runs.
 *
 * Skips content inside `<code>`, `<pre>`, `<script>`, and `<style>`
 * tags — those are intentionally verbatim and shouldn't be
 * rewritten (a code sample showing `$x$` in a markdown tutorial
 * shouldn't accidentally render to KaTeX).
 *
 * Tries the configured *block* delimiters first, then *inline*.
 * Most users put `$$ $$` (block) ahead of `$ $` (inline) which
 * means a `$$…$$` pair would otherwise be greedily matched as two
 * adjacent `$…$` inlines.
 */
function renderMathInHtml(html: string, notebook: Notebook): string {
  const {
    mathBlockDelimiters: blockDelimiters,
    mathInlineDelimiters: inlineDelimiters,
  } = notebook.config;
  if (
    (!blockDelimiters || blockDelimiters.length === 0) &&
    (!inlineDelimiters || inlineDelimiters.length === 0)
  ) {
    return html;
  }

  // Split the HTML into "scan" and "skip" segments.  Anything inside
  // `<code>`, `<pre>`, `<script>`, `<style>` (block or inline form)
  // is preserved verbatim; everything else is eligible for math
  // replacement.  The regex is non-greedy and case-insensitive.
  const protectedRe = /<(code|pre|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
  const segments: string[] = [];
  const protectedSegments: string[] = [];
  let lastIndex = 0;
  for (let m = protectedRe.exec(html); m !== null; m = protectedRe.exec(html)) {
    segments.push(html.slice(lastIndex, m.index));
    protectedSegments.push(m[0]);
    lastIndex = m.index + m[0].length;
  }
  segments.push(html.slice(lastIndex));

  const renderSegment = (segment: string): string => {
    let out = segment;
    // Block delimiters first — see comment above.
    for (const [openTag, closeTag] of blockDelimiters || []) {
      out = replaceDelimited(out, openTag, closeTag, true, notebook);
    }
    // After block-delimiter replacement the HTML may contain
    // MathJax placeholders whose inner text still holds `$$…$$`
    // (the original block delimiters).  Protect those placeholders
    // from the inline-delimiter pass so `$` scanning doesn't
    // consume the `$$` inside.
    const placeholderRe =
      /<(div|span)\b[^>]*class\s*=\s*"[^"]*\bmathjax-exps\b[^"]*"[^>]*>[\s\S]*?<\/\1>/gi;
    const segs: string[] = [];
    const prot: string[] = [];
    let last = 0;
    for (
      let m = placeholderRe.exec(out);
      m !== null;
      m = placeholderRe.exec(out)
    ) {
      segs.push(out.slice(last, m.index));
      prot.push(m[0]);
      last = m.index + m[0].length;
    }
    segs.push(out.slice(last));
    // Only scan the unprotected segments for inline delimiters.
    for (const [openTag, closeTag] of inlineDelimiters || []) {
      for (let i = 0; i < segs.length; i++) {
        segs[i] = replaceDelimited(segs[i], openTag, closeTag, false, notebook);
      }
    }
    out = segs[0];
    for (let i = 0; i < prot.length; i++) {
      out += prot[i] + segs[i + 1];
    }
    return out;
  };

  // Reassemble alternating scan/skip segments.
  let result = renderSegment(segments[0]);
  for (let i = 0; i < protectedSegments.length; i++) {
    result += protectedSegments[i] + renderSegment(segments[i + 1]);
  }
  return result;
}

/**
 * Replace every occurrence of `openTag…closeTag` in `html` with the
 * rendered math output.  Content inside the delimiters is treated
 * literally (no nested delimiter parsing) — same semantics the
 * inline rule applies.  Backslash escapes inside the content are
 * skipped over so `\$` doesn't terminate an `$…$` pair.
 */
function replaceDelimited(
  html: string,
  openTag: string,
  closeTag: string,
  displayMode: boolean,
  notebook: Notebook,
): string {
  if (!openTag || !closeTag) return html;
  let out = '';
  let i = 0;
  while (i < html.length) {
    if (!html.startsWith(openTag, i)) {
      out += html[i];
      i += 1;
      continue;
    }
    // Found an opening delimiter — scan for the closing one,
    // honouring `\` escapes inside the content.
    let j = i + openTag.length;
    let end = -1;
    while (j < html.length) {
      if (html.startsWith(closeTag, j)) {
        end = j;
        break;
      } else if (html[j] === '\\') {
        j += 1;
      }
      j += 1;
    }
    if (end < 0) {
      // Unmatched opener — emit literally and move on.
      out += html.slice(i, i + openTag.length);
      i += openTag.length;
      continue;
    }
    // A currency `$` is text, same as in the inline rule.
    if (
      openTag === '$' &&
      closeTag === '$' &&
      !isDollarMathSpan(html, i, end)
    ) {
      out += html[i];
      i += 1;
      continue;
    }
    const content = html.slice(i + openTag.length, end).trim();
    out += parseMath({
      content,
      openTag,
      closeTag,
      renderingOption: notebook.config.mathRenderingOption,
      displayMode,
      katexConfig: notebook.config.katexConfig,
    });
    i = end + closeTag.length;
  }
  return out;
}
