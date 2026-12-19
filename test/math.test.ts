/**
 * Tests for math rendering, including the html_block post-process
 * path that recovers math inside `<table>` / `<div>` / similar HTML
 * blocks.
 *
 * Regression: vscode-mpe#2280 — markdown-it treats top-level HTML
 * blocks as verbatim, so the inline math rule never runs on
 * `$a^2$` written inside `<td>…</td>`.  The custom math plugin
 * hooks `md.renderer.rules.html_block` to scan the rendered HTML
 * for math delimiters and replace each with the configured
 * renderer's output.
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { isDollarMathSpan } from '../src/custom-markdown-it-features/math';
import {
  buildMathJaxConfigScript,
  mathJaxConfigOf,
} from '../src/markdown-engine/mathjax-config';
import { Notebook } from '../src/notebook/index';
import { getDefaultMathjaxConfig } from '../src/notebook/types';

describe('Math rendering', () => {
  let notebook: Notebook;

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
  });

  it('renders inline `$x$` math in a paragraph', () => {
    const html = notebook.renderMarkdown('Energy is $E=mc^2$ here.', {
      isForPreview: true,
    });
    // KaTeX wraps output in a `katex` span; the inline form lacks
    // the `katex-display` wrapper.
    expect(html).toContain('class="katex"');
    expect(html).not.toContain('katex-display');
  });

  it('renders block `$$…$$` math', () => {
    const html = notebook.renderMarkdown('$$\nE = mc^2\n$$', {
      isForPreview: true,
    });
    expect(html).toContain('class="katex"');
    expect(html).toContain('katex-display');
  });

  it('renders multi-line `$$` block with `=` on its own line via block rule (KaTeX)', () => {
    // The block-level `math_block` rule should also work when KaTeX
    // is the renderer — it must prevent Setext heading splitting
    // and let KaTeX render the math.
    const md = [
      '$$',
      '\\begin{pmatrix}',
      'a & b \\\\',
      'c & d',
      '\\end{pmatrix}',
      '=',
      '\\begin{pmatrix}',
      'e & f \\\\',
      'g & h',
      '\\end{pmatrix}',
      '$$',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('class="katex-display"');
    expect(html).not.toContain('pmatrix="true"');
    expect(html).not.toContain('<h1');
  });

  // --- Regression: vscode-mpe#2280 ---

  it('renders `$x$` inside an HTML <table> block (vscode-mpe#2280)', () => {
    // The exact reproducer from the issue.  Pre-fix the inline math
    // rule never saw the formula because the whole `<table>…</table>`
    // came in as one verbatim html_block token.
    const md = [
      '<table>',
      '    <tr>',
      '        <td>$a^2+b^2=c^2$</td>',
      '    </tr>',
      '</table>',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('class="katex"');
    // Outer table structure preserved.
    expect(html).toContain('<table>');
    expect(html).toContain('<td>');
    // Raw delimiter shouldn't leak through after rendering.
    expect(html).not.toContain('$a^2+b^2=c^2$');
  });

  it('renders block `$$…$$` math inside an HTML block', () => {
    const md = ['<div class="proof">', '$$', 'E = mc^2', '$$', '</div>'].join(
      '\n',
    );
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('katex-display');
    expect(html).toContain('class="proof"');
    expect(html).not.toContain('$$\nE = mc^2\n$$');
  });

  it('handles multiple math fragments inside one HTML block', () => {
    const md = [
      '<table>',
      '    <tr>',
      '        <td>$a^2$</td>',
      '        <td>$b^2$</td>',
      '        <td>$a^2+b^2$</td>',
      '    </tr>',
      '</table>',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    // Three KaTeX spans, one per <td>.
    expect((html.match(/class="katex"/g) || []).length).toBe(3);
    // None of the originals leak through.
    expect(html).not.toContain('$a^2$');
    expect(html).not.toContain('$b^2$');
    expect(html).not.toContain('$a^2+b^2$');
  });

  it('does NOT render math inside <code> / <pre> blocks', () => {
    // Code samples might legitimately contain `$x$` literals (e.g.
    // a tutorial that's documenting math syntax).  Replacing those
    // would corrupt the source.
    const md = [
      '<div>',
      '  <code>$not-a-formula$</code>',
      '  <pre>$also-literal$</pre>',
      '</div>',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('$not-a-formula$');
    expect(html).toContain('$also-literal$');
    expect(html).not.toContain('class="katex"');
  });

  it('does NOT render math when mathRenderingOption is None', async () => {
    const noMathNotebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: {
        markdownParser: 'markdown-it',
        mathRenderingOption: 'None',
      },
    });
    const md = '<table><tr><td>$x^2$</td></tr></table>';
    const html = noMathNotebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('$x^2$');
    expect(html).not.toContain('class="katex"');
  });

  it('leaves an unmatched delimiter alone (no closing `$`)', () => {
    // The reproducer used to explode if the scanner couldn't find
    // a matching close — now it should emit the open delimiter
    // verbatim and move on.
    const md = '<div>cost is $5 to $10 (no math here)</div>';
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    // The currency rule leaves both dollar signs as text, and the
    // surrounding HTML survives.
    expect(html).toContain('<div>');
    expect(html).toContain('</div>');
    expect(html).not.toContain('class="katex"');
  });

  it('handles inline HTML wrappers around math (already-working path)', () => {
    // `<span>` is parsed as html_inline within a paragraph, so the
    // inline math rule still runs between the open/close tags.  This
    // case worked before the html_block fix; the test guards against
    // regressing it now that we have two math-rendering paths.
    const html = notebook.renderMarkdown('Hello <span>$x^2$</span> world.', {
      isForPreview: true,
    });
    expect(html).toContain('class="katex"');
    expect(html).toContain('<span>');
  });
});

// What a notebook renders as math, in order.
const formulasOf = (notebook: Notebook, md: string) =>
  Array.from(
    notebook
      .renderMarkdown(md, { isForPreview: true })
      .matchAll(
        /<annotation encoding="application\/x-tex">([\s\S]*?)<\/annotation>/g,
      ),
    (match) => match[1],
  );

// Regression: currency dollar signs.  The `$…$` inline rule used to pair
// any two dollar signs in a paragraph, so "R$ 10 … R$11" rendered the text
// between them as a formula.  A `$` glued to a letter or digit, or followed
// by an amount, no longer delimits math — `$5$` alone still does.
describe('Currency dollar signs', () => {
  let notebook: Notebook;

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
  });

  const render = (md: string) =>
    notebook.renderMarkdown(md, { isForPreview: true });

  it.each([
    ['a space after the sign', 'depositei R$ 10 mas entrou R$11', 'R$11'],
    ['U$ amounts', 'custa U$ 1 mas no sistema mostra U$2', 'U$2'],
    ['bare $ amounts', 'de $5 a $10', '$10'],
    [
      'R$ as a unit label',
      'AMOUNT_CHARGED (R$), AMOUNT_PAID (R$, net of FEE_TOTAL)',
      'AMOUNT_PAID (R$, net',
    ],
    [
      'a bare amount closed by US$',
      '"120 VPUs at $0.204" … linear em US$ 0,0017',
      'US$ 0,0017',
    ],
    [
      'amounts around inline code',
      'acima de R$10.000 (`LIMIT_CENTS = 1.000.000`) … de R$ 9.999',
      'R$ 9.999',
    ],
    ['a non-breaking space', 'R$\u00a010 e R$\u00a020', 'R$\u00a020'],
    ['a soft line break', 'R$ 10\ne R$ 20', 'R$ 20'],
    // Each of the next three is decided by one part of the rule alone.
    ['an amount opener', 'custa $5 hoje (antes em R$)', '(antes em R$)'],
    ['shell variables', 'use $HOME ou $PATH', '$PATH'],
    ['a closer before an amount', 'defina $HOME; custa US$ 5', 'US$ 5'],
    [
      'an HTML table',
      '<table><tr><td>R$ 10</td><td>R$ 20</td></tr></table>',
      '<td>R$ 20</td>',
    ],
  ])('keeps currency as text: %s', (_name, md, kept) => {
    const html = render(md);
    expect(html).not.toContain('class="katex"');
    expect(html).toContain(kept);
  });

  it.each([
    ['a formula', 'Energy is $E=mc^2$ here.'],
    ['a number alone', 'the number $5$ is math'],
    ['a decimal alone', 'and $3.14$ too'],
    ['`$$…$$` inline', 'display $$x$$ math'],
    // Formulas that start with a digit are not amounts.
    ['a leading coefficient', 'solve $2x$ first'],
    ['an equation', 'we know $1+1=2$ here'],
    ['a power', 'the set has $2^n$ elements'],
    ['a negative exponent', 'error below $10^{-3}$ here'],
    ['an inequality', 'for $0 \\le x \\le 1$ we have'],
    ['a fraction', 'half is $1/2$.'],
    ['a degree sign', 'rotate $90^\\circ$ now'],
    // A `$` glued to a word still opens a sub- or superscript…
    ['a chemical formula', 'water is H$_2$O'],
    ['a unit', '750 pc cm$^{-3}$ with'],
    ['a glued power', 'that is 2$^{10}$ bytes'],
    // …and a closer may be followed by a word.
    ['an ordinal', 'the $i$th row'],
    ['a plural', 'all $x$s'],
    // A space alone does not make it prose about an amount.
    ['a space and no TeX sign', 'the term $a b$ is'],
  ])('still renders math: %s', (_name, md) => {
    expect(render(md)).toContain('class="katex"');
  });

  it('pairs two formulas that start with a digit correctly', () => {
    const html = render('$2(a+b)$, then $(c)$');
    expect(html.split('class="katex"').length - 1).toBe(2);
    expect(html).not.toContain('$');
  });

  it('renders the formula and keeps the price in the same paragraph', () => {
    const html = render('$x$ custa R$ 10');
    expect(html).toContain('class="katex"');
    expect(html).toContain('R$ 10');
  });

  it('keeps an escaped `\\$` as text next to a formula', () => {
    const html = render('R\\$ 10 e $x$');
    expect(html).toContain('class="katex"');
    expect(html).toContain('R$ 10');
  });

  // The first `$` of `src` opens and the next one closes.
  const span = (src: string) => {
    const open = src.indexOf('$');
    return isDollarMathSpan(src, open, src.indexOf('$', open + 1));
  };

  it.each<[string, boolean]>([
    ['$x$', true],
    ['$2x$', true],
    ['H$_2$O', true],
    ['$i$th', true],
    ['R$ 10 e R$ 20', false],
    ['$5 a $10', false],
    // A space on either side of the formula, and before the closer alone
    // (vscode-mpe#2534) — but not before the closer of prose between two
    // signs, nor when a word follows the closer: it reads as the opener of
    // another variable.
    ['$ x $', true],
    ['$x $', true],
    ['$a + b $', true],
    ['$a b $', false],
    ['$HOME or $PATH', false],
    ['$HOME $PATH', false],
    ['$5 $', false],
    // An amount and a TeX sign are a formula there too.
    ['$5 - $', true],
    // A word after the closer, in a script that writes no space, is a word
    // too. The formula renders when the opener has a space of its own.
    ['$a $是', false],
    ['$ x $是', true],
    // A letter outside the BMP is two UTF-16 code units.
    ['\u{1D445}$ abc \u{1D445}$, ok', false],
    // A letter with a decomposed (combining) accent.
    ['cafe\u0301$x$', false],
  ])('isDollarMathSpan(%j) is %s', (src, expected) => {
    expect(span(src)).toBe(expected);
  });
});

// Regression: vscode-mpe#2516. The rule above takes a `$` glued to a letter
// for a currency prefix (`R$`), and counted the letters of scripts that set
// no space between a formula and the words around it — `公式$x$` — so no
// formula written that way rendered, and the `$` of the next one paired with
// the one before it.
describe('Inline math in scripts that write no spaces', () => {
  let notebook: Notebook;

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
  });

  const render = (md: string) =>
    notebook.renderMarkdown(md, { isForPreview: true });

  const formulas = (md: string) => formulasOf(notebook, md);

  it.each([
    ['Chinese', '公式$x+y$表示', ['x+y']],
    ['Chinese, two formulas', '函数$f(x)$在$[0,1]$上连续', ['f(x)', '[0,1]']],
    ['Japanese', '方程式$x^2$である', ['x^2']],
    ['Japanese, a kana before the sign', 'これを$x$とする', ['x']],
    ['Japanese, katakana before the sign', 'コンパイル$T$にかかる', ['T']],
    ['Korean', '공식$x$입니다', ['x']],
    ['Thai', 'ราคา$x$บาท', ['x']],
    ['Lao', 'ສູດ$x$ນີ້', ['x']],
    ['Khmer', 'សមីការ$x$មាន', ['x']],
    ['Myanmar', 'ဖော်မြူလာ$x$ဖြစ်', ['x']],
    ['a TeX command after a word', '公式$\\alpha$表示', ['\\alpha']],
    // A Latin letter right after a character of the script belongs to its word.
    ['a Latin index after a word of the script', '第n$2^n$项', ['2^n']],
    // Not prose about an amount: no word of the script is inside.
    ['a formula that starts with a digit', '解$2x+1=0$，得', ['2x+1=0']],
    ['a formula with a space in it', '公式$x y$表示', ['x y']],
  ])(
    'renders a formula glued to the word before it: %s',
    (_name, md, expected) => {
      expect(formulas(md)).toEqual(expected);
      expect(render(md)).not.toContain('$');
    },
  );

  it.each([
    ['two prices', '咖啡$5，茶$6', '咖啡$5，茶$6'],
    ['a price and a note', '金额$5元，备注$X', '金额$5元，备注$X'],
    // Prose is written with the TeX signs as well: a price per unit, a range.
    ['a price per unit', '价格$5/份，运费$另计', '价格$5/份，运费$另计'],
    ['a price with a plus', '成本$5 + 税$另计', '成本$5 + 税$另计'],
    ['a price range', '单价$100-，折扣$见公告', '单价$100-，折扣$见公告'],
    ['a price with a star', '特价$5*，详情见$官网', '特价$5*，详情见$官网'],
    [
      'a price in an HTML table',
      '<table><tr><td>咖啡$5，茶$6</td></tr></table>',
      '<td>咖啡$5，茶$6</td>',
    ],
  ])('keeps an amount glued to a word as text: %s', (_name, md, kept) => {
    expect(formulas(md)).toEqual([]);
    expect(render(md)).toContain(kept);
  });

  it('keeps a link that stands between two prices a link', () => {
    const md = '价格$5/份，详见[官网](https://example.com)$起';
    expect(formulas(md)).toEqual([]);
    expect(render(md)).toContain('<a href="https://example.com"');
  });

  it('renders a glued formula that starts with a number and carries TeX markup', () => {
    expect(formulas('误差为$10^{-3}米$以下')).toEqual(['10^{-3}米']);
    expect(formulas('价值$5 \\text{元}$左右')).toEqual(['5 \\text{元}']);
  });

  it('decides a span whose opener is not glued to a word as before', () => {
    // Only an opener glued to a word of those scripts gets the test for prose
    // above; this one starts a line.
    expect(formulas('$1+1=2成立$')).toEqual(['1+1=2成立']);
  });

  it('renders the formula and keeps the price in the same line', () => {
    expect(formulas('咖啡$5元，共$x$杯')).toEqual(['x']);
    expect(render('咖啡$5元，共$x$杯')).toContain('咖啡$5元，共');
  });

  it.each<[string, boolean]>([
    ['公式$x$', true],
    ['金额$5元，备注$X', false],
    ['价格$5/份，运费$另计', false],
  ])('isDollarMathSpan(%j) is %s', (src, expected) => {
    const open = src.indexOf('$');
    expect(isDollarMathSpan(src, open, src.indexOf('$', open + 1))).toBe(
      expected,
    );
  });
});

// Regression: #693. The rule above takes any `$` after a space for a currency
// sign that closes prose (`$HOME or $PATH`), so a formula written with a space
// on either side of it — `$ x $` — stayed text, as it does in Pandoc.
describe('Inline math with a space on either side', () => {
  let notebook: Notebook;

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
  });

  const render = (md: string) =>
    notebook.renderMarkdown(md, { isForPreview: true });
  const formulas = (md: string) => formulasOf(notebook, md);

  it.each([
    ['a letter', 'so $ x $ is', 'x'],
    ['TeX markup', 'the set $ \\mathbb{R} $ is', '\\mathbb{R}'],
    ['no TeX markup', 'brackets $ ( x ) $ here', '( x )'],
    // TeX markup keeps it a formula, though it starts with a digit.
    ['a power', '$ 2^n $ elements', '2^n'],
  ])(
    'renders a formula with a space on either side of it: %s',
    (_name, md, tex) => {
      expect(formulas(md)).toEqual([tex]);
      expect(render(md)).not.toContain('$');
    },
  );

  it('pairs three such formulas written in a row', () => {
    expect(formulas('$ a $ $ b $ $ c $')).toEqual(['a', 'b', 'c']);
  });

  it('renders one that follows a word of a script that writes no spaces', () => {
    expect(formulas('是行内公式 $ x+y $')).toEqual(['x+y']);
  });

  it('renders one inside an HTML <td>', () => {
    const html = render('<table><tr><td>$ x $</td></tr></table>');
    expect(html).toContain('class="katex"');
    expect(html).not.toContain('$ x $');
  });

  it('keeps an amount with a space on either side of it as text', () => {
    expect(formulas('custa $ 5 $ hoje')).toEqual([]);
    expect(render('custa $ 5 $ hoje')).toContain('custa $ 5 $ hoje');
  });
});

// Regression: vscode-mpe#2534. Since #545 a space before the closing `$`
// alone kept the pair as text — Pandoc's rule for prose between two signs —
// and `$a $` no longer rendered, though it does in VS Code's built-in
// preview and with MathJax.
describe('Inline math with a space before its closer', () => {
  let notebook: Notebook;

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
  });

  const render = (md: string) =>
    notebook.renderMarkdown(md, { isForPreview: true });
  const formulas = (md: string) => formulasOf(notebook, md);

  it.each([
    ['a letter', 'so $a $ is', 'a'],
    ['TeX markup', 'the set $a + b $ is', 'a + b'],
    ['a command', '$\\alpha $ is', '\\alpha'],
  ])(
    'renders a formula with a space before its closer: %s',
    (_name, md, tex) => {
      expect(formulas(md)).toEqual([tex]);
      expect(render(md)).not.toContain('$');
    },
  );

  it('keeps prose between two signs as text', () => {
    expect(formulas('use $HOME or $PATH')).toEqual([]);
    expect(render('use $HOME or $PATH')).toContain('use $HOME or $PATH');
  });

  it('keeps two variables in a row as text', () => {
    expect(formulas('echo $HOME $PATH')).toEqual([]);
    expect(render('echo $HOME $PATH')).toContain('echo $HOME $PATH');
  });
});

describe('Math rendering with MathJax', () => {
  let notebook: Notebook;

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: {
        markdownParser: 'markdown-it',
        mathRenderingOption: 'MathJax',
      },
    });
  });

  it('emits a `mathjax-exps` span for inline math in a paragraph', () => {
    // Sanity check that MathJax mode goes through the same parseMath
    // helper that the html_block path also uses.  MathJax is
    // client-side rendered, so the server output is just a
    // placeholder span/div the client-side script picks up later.
    const html = notebook.renderMarkdown('Energy is $E=mc^2$ here.', {
      isForPreview: true,
    });
    expect(html).toContain('mathjax-exps');
    expect(html).toContain('<span class="mathjax-exps">');
  });

  it('emits no placeholder for currency dollar signs', () => {
    const html = notebook.renderMarkdown('depositei R$ 10 mas entrou R$11', {
      isForPreview: true,
    });
    expect(html).not.toContain('mathjax-exps');
  });

  it('emits a `mathjax-exps` div for block math inside an HTML block', () => {
    // The vscode-mpe#2280 fix should produce MathJax placeholders
    // (not KaTeX HTML) when the renderer is configured for MathJax.
    // Note: MathJax placeholders intentionally KEEP the `$$…$$`
    // delimiters in their inner text — that's how the client-side
    // MathJax script discovers and renders the formula.
    const md = ['<div class="proof">', '$$', 'E = mc^2', '$$', '</div>'].join(
      '\n',
    );
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    // Block math in display mode → div, not span.
    expect(html).toMatch(/<div class="mathjax-exps">/);
    // The placeholder div wraps the original (escaped) source — the
    // outer `<div class="proof">` remains around it.  Confirms the
    // post-process didn't drop or duplicate the wrapper HTML.
    expect(html).toContain('class="proof"');
    // Newlines inside the formula get collapsed to spaces (per
    // parseMath).  Confirms the placeholder's inner text contains
    // the formula body.
    expect(html).toMatch(/E = mc\^2/);
  });

  it('emits `mathjax-exps` spans for inline math inside an HTML <table>', () => {
    // Same vscode-mpe#2280 reproducer, MathJax mode this time.
    const md = [
      '<table>',
      '    <tr>',
      '        <td>$a^2+b^2=c^2$</td>',
      '    </tr>',
      '</table>',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    // Span (inline) not div (block) — `$…$` is the inline form.
    expect(html).toMatch(/<span class="mathjax-exps">/);
    // The original `<td>$a^2+b^2=c^2$</td>` got rewritten into
    // `<td><span class="mathjax-exps">$a^2+b^2=c^2$</span></td>`.
    // The delimiters STAY in the placeholder because MathJax reads
    // them client-side; assert that shape directly.
    expect(html).toMatch(
      /<td><span class="mathjax-exps">\$a\^2\+b\^2=c\^2\$<\/span><\/td>/,
    );
    expect(html).toContain('<table>');
  });

  it('renders multi-line `$$` block with `=` on its own line (matrix with Setext-safe block rule)', () => {
    // The block-level `math_block` rule (inserted before
    // markdown-it's `lheading` Setext parser) must prevent the `=`
    // from splitting the `$$…$$` block into an `<h1>` heading +
    // dangling paragraph.
    const md = [
      '$$',
      '\\begin{pmatrix}',
      'a & b \\\\',
      'c & d',
      '\\end{pmatrix}',
      '=',
      '\\begin{pmatrix}',
      'e & f \\\\',
      'g & h',
      '\\end{pmatrix}',
      '$$',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    // Must be a single mathjax-exps div, not split by Setext
    // heading parsing.
    expect(html).toMatch(/<div class="mathjax-exps">/);
    expect(html).not.toContain('pmatrix="true"');
    // The content — including `=` — is preserved inside the
    // placeholder.
    expect(html).toMatch(
      /\\begin\{pmatrix\}.*\\end\{pmatrix\} = \\begin\{pmatrix\}/s,
    );
  });

  it('renders multi-line `$$` block without `=` (no regression)', () => {
    // A plain multiline `$$…$$` should still produce a single
    // mathjax-exps div.  The block rule handles this as a normal
    // path.
    const md = [
      '$$',
      '\\int_{-\\infty}^{\\infty}',
      'e^{-x^2} \\, dx = \\sqrt{\\pi}',
      '$$',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toMatch(/<div class="mathjax-exps">/);
    expect(html).not.toContain('<h1');
    expect(html).toContain('\\int');
  });

  it('preserves `$$` delimiters in block math inside an HTML <td> with MathJax', () => {
    // Regression: vscode-mpe#2302 — the html_block post-process
    // was replacing `$$…$$` with a MathJax placeholder that the
    // inline `$` scanner subsequently re-scanned and stripped the
    // `$$` delimiters from, because `$$` starts with `$`.  The
    // placeholder must include the original delimiters so client-
    // side MathJax can discover and typeset the formula.
    const md = [
      '<table>',
      '<tr><td>',
      '$$',
      '\\textcolor{red}{hello}',
      '$$',
      '</td></tr>',
      '</table>',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toMatch(/<div class="mathjax-exps">/);
    expect(html).toContain('$$\\textcolor{red}{hello}$$');
    expect(html).not.toContain('class="mathjax-exps">\\textcolor');
    expect(html).toContain('<table>');
  });

  it('preserves inline `$…$` when a `$$` block starts on the next line', () => {
    // Inline math must still work even when a block-math delimiter
    // appears on a separate line.  The block rule consumes `$$`
    // starting a line; the inline rule handles `$…$` within a
    // paragraph.
    const md = ['Some text $x^2$ here.', '', '$$', 'E = mc^2', '$$'].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('<span class="mathjax-exps">');
    expect(html).toContain('<div class="mathjax-exps">');
  });
});

// The delimiters of the VS Code extension were the default of no other host:
// `\(…\)` and `\[…\]` were text in `crossnote serve`, in the CLI and in an
// export made without the extension.
describe('Math rendering with the default delimiters', () => {
  it('renders `\\(…\\)` as inline and `\\[…\\]` as block math', async () => {
    const notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
    expect(formulasOf(notebook, 'so \\(x\\) is')).toEqual(['x']);
    expect(
      notebook.renderMarkdown('\\[ x \\]', { isForPreview: true }),
    ).toContain('katex-display');
  });

  // `\[` is a block delimiter now: an opener at the start of a line with no
  // closer after it is prose, and the lines after it are transformed as
  // usual — a block id and an embed are not passed over as verbatim LaTeX.
  it('takes an unclosed `\\[` at the start of a line for prose', async () => {
    const notebookPath = await fs.mkdtemp(
      path.join(os.tmpdir(), 'crossnote-unclosed-'),
    );
    await fs.writeFile(path.join(notebookPath, 'b.md'), '# B\n\nbody\n');
    try {
      const notebook = await Notebook.init({
        notebookPath,
        config: { markdownParser: 'markdown-it' },
      });
      const { html } = await notebook
        .getNoteMarkdownEngine('a.md')
        .parseMD(
          '\\[escaped bracket in prose\n\nPara. ^blockid\n\n![[b.md]]\n',
          {
            useRelativeFilePath: false,
            isForPreview: true,
            hideFrontMatter: true,
          },
        );
      expect(html).toContain('id="blockid"');
      // The embedded note is rendered in place of `![[b.md]]`.
      expect(html).toContain('id="b"');
      expect(html).not.toContain('![[b.md]]');
    } finally {
      await fs.rm(notebookPath, { recursive: true, force: true });
    }
  });

  it('still passes the lines of a closed block over as they are', async () => {
    const notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
    const html = await notebook
      .getNoteMarkdownEngine('a.md')
      .parseMD('\\[ x\n\n^inside\n\\]\n\nPara. ^blockid\n', {
        useRelativeFilePath: false,
        isForPreview: true,
        hideFrontMatter: true,
      })
      .then((output) => output.html);
    expect(html).toContain('katex-display');
    expect(html).not.toContain('id="inside"');
    expect(html).toContain('id="blockid"');
  });
});

describe('Math rendering with custom delimiters', () => {
  // The fix iterates `mathBlockDelimiters` / `mathInlineDelimiters`
  // from notebook config (same source the inline rule reads), so
  // any user-configured delimiter pair should work — not just the
  // default `$…$` / `$$…$$`.  Spot-check `\(…\)` (inline) and
  // `\[…\]` (block) since they're the other shape Pandoc / LaTeX
  // users commonly configure.
  let notebook: Notebook;

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: {
        markdownParser: 'markdown-it',
        mathInlineDelimiters: [['\\(', '\\)']],
        mathBlockDelimiters: [['\\[', '\\]']],
      },
    });
  });

  it('renders `\\(…\\)` inline math inside an HTML <table>', () => {
    const md = [
      '<table>',
      '    <tr>',
      '        <td>\\(a^2+b^2=c^2\\)</td>',
      '    </tr>',
      '</table>',
    ].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('class="katex"');
    expect(html).not.toContain('\\(a^2+b^2=c^2\\)');
    // Inline mode → no display wrapper.
    expect(html).not.toContain('katex-display');
  });

  it('renders `\\[…\\]` block math inside an HTML <div>', () => {
    const md = ['<div>', '\\[', 'E = mc^2', '\\]', '</div>'].join('\n');
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('katex-display');
    expect(html).not.toContain('\\[\nE = mc^2\n\\]');
  });

  it('does NOT match the default `$…$` when custom delimiters are configured', () => {
    // If the config only declares `\(…\)` / `\[…\]`, a literal `$x$`
    // in HTML should pass through verbatim — the custom-delimiter
    // path shouldn't accidentally fall back to defaults.
    const md = '<div>price: $5 to $10</div>';
    const html = notebook.renderMarkdown(md, { isForPreview: true });
    expect(html).toContain('$5 to $10');
    expect(html).not.toContain('class="katex"');
  });
});

describe('MathJax config defaults', () => {
  it('disables a11y semantic enrichment for performance (#2312)', () => {
    // Enrichment (speech-rule-engine) is ~95% of MathJax 4's per-formula
    // typeset cost; disabling it restores MathJax-3-like preview performance.
    const config = getDefaultMathjaxConfig();
    const options = config.options as Record<string, unknown>;
    expect(options.enableEnrichment).toBe(false);
  });

  it('preserves tex and loader config sections', () => {
    const config = getDefaultMathjaxConfig();
    expect(config.tex).toEqual({});
    expect(config.loader).toEqual({});
  });

  it('is a pure object (no shared mutable references)', () => {
    const a = getDefaultMathjaxConfig();
    const b = getDefaultMathjaxConfig();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe('buildMathJaxConfigScript (#2312 enrichment override)', () => {
  it('serializes the config onto window.MathJax', () => {
    const script = buildMathJaxConfigScript(getDefaultMathjaxConfig());
    expect(script).toContain('window.MathJax = (');
    expect(script).toContain('"enableEnrichment":false');
  });

  it('wraps startup.ready to re-apply a11y toggles onto the live document', () => {
    const script = buildMathJaxConfigScript(getDefaultMathjaxConfig());
    // The ready hook must run the default startup and then copy the
    // configured a11y options onto the built MathDocument (where they
    // actually take effect — MathJax ignores them in the config block).
    expect(script).toContain('cfg.startup.ready = function');
    expect(script).toContain('defaultReady()');
    expect(script).toContain('doc.options[keys[i]] = wanted[keys[i]]');
    expect(script).toContain('enableEnrichment');
  });

  it('preserves a user-provided ready hook', () => {
    const script = buildMathJaxConfigScript({ options: {} });
    expect(script).toContain("typeof userReady === 'function'");
    expect(script).toContain('userReady()');
  });

  it('produces a syntactically valid script', () => {
    const script = buildMathJaxConfigScript(getDefaultMathjaxConfig());
    // Wrap so the bare `window.MathJax = (...)` assignment parses.
    expect(() => new Function('window', script)).not.toThrow();
  });
});

describe('mathJaxConfigOf', () => {
  const config = {
    mathInlineDelimiters: [
      ['$', '$'],
      ['\\(', '\\)'],
    ],
    mathBlockDelimiters: [['$$', '$$']],
  };

  it('takes the delimiters from the configuration and keeps the rest', () => {
    const mathJaxConfig = mathJaxConfigOf(
      { tex: { tags: 'ams' }, options: { enableMenu: false }, loader: {} },
      config,
    );

    expect(mathJaxConfig).toMatchObject({
      tex: {
        inlineMath: config.mathInlineDelimiters,
        displayMath: config.mathBlockDelimiters,
        tags: 'ams',
      },
      options: { enableMenu: false },
      loader: {},
    });
  });

  test.each([
    ['none', undefined, 'mathjax_ignore|mermaid|pele|vega|vega-lite'],
    [
      'a class',
      { ignoreHtmlClass: 'mine' },
      'mine|mermaid|pele|vega|vega-lite',
    ],
    [
      'a pattern of alternatives',
      { ignoreHtmlClass: 'tex2jax_ignore|mine' },
      'tex2jax_ignore|mine|mermaid|pele|vega|vega-lite',
    ],
    [
      'a list',
      { ignoreHtmlClass: ['mine', 'yours'] },
      'mine|yours|mermaid|pele|vega|vega-lite',
    ],
    [
      'a list with an empty name in it',
      { ignoreHtmlClass: ['mine', ''] },
      'mine|mermaid|pele|vega|vega-lite',
    ],
    [
      'an empty list',
      { ignoreHtmlClass: [] },
      'mathjax_ignore|mermaid|pele|vega|vega-lite',
    ],
  ])(
    'has the sources of diagrams left alone, with %s named by the configuration',
    (_, options, ignored) => {
      const mathJaxConfig = mathJaxConfigOf({ options }, config);

      // MathJax reads the classes from the options of the document.
      expect(mathJaxConfig['options']).toMatchObject({
        ignoreHtmlClass: ignored,
      });
      expect(mathJaxConfig['tex']).not.toHaveProperty('ignoreHtmlClass');
    },
  );
});
