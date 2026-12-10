/**
 * Tests for the browser-side DOMPurify sanitizer (src/webview/lib/sanitize.ts).
 *
 * Uses jsdom to simulate the browser environment that DOMPurify requires.
 * Verifies that KaTeX MathML output survives sanitization intact.
 *
 * @jest-environment jsdom
 */

import katex from 'katex';
import DOMPurify from 'dompurify';

// The real browser-side sanitizer. It runs `DOMPurify(window)` at import
// time, which resolves against this test file's jsdom environment — so the
// tests exercise the actual shipped config instead of a copy that can drift
// (a replicated ADD_TAGS once missed `use` and hid the WaveDrom regression).
import { sanitizeHtml, sanitizeMermaidSvg } from '../src/webview/lib/sanitize';

/**
 * Normalize cosmetic differences that DOMPurify introduces but don't affect
 * rendering: self-closing SVG tags (<path .../> → <path ...></path>) and
 * trailing space → &nbsp; in <mtext>.
 */
function normalize(html: string): string {
  return html
    .replace(
      /<(path|line|circle|rect|use|polygon|polyline)\b([^>]*?)\s*\/>/g,
      '<$1$2></$1>',
    )
    .replace(/(<mtext>[^<]*?) (<\/mtext>)/g, '$1&nbsp;$2');
}

describe('DOMPurify sanitizeHtml (client-side)', () => {
  const sanitize = sanitizeHtml;

  describe('KaTeX MathML preservation', () => {
    it('preserves inline KaTeX output', () => {
      const html = katex.renderToString('x = \\frac{1}{2}');
      const result = sanitize(html);

      expect(result).toContain('<semantics>');
      expect(result).toContain('<annotation');
      expect(result).toContain('encoding="application/x-tex"');
      expect(result).toContain('x = \\frac{1}{2}');
      expect(normalize(result)).toBe(normalize(html));
    });

    it('preserves display-mode KaTeX output', () => {
      const html = katex.renderToString('E = mc^2', { displayMode: true });
      const result = sanitize(html);

      expect(result).toContain('<semantics>');
      expect(result).toContain('<annotation');
      expect(result).toContain('display="block"');
      expect(normalize(result)).toBe(normalize(html));
    });

    it('preserves complex KaTeX expressions (integrals, sqrt)', () => {
      const html = katex.renderToString(
        '\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}',
        { displayMode: true },
      );
      const result = sanitize(html);

      expect(result).toContain('<semantics>');
      expect(result).toContain('<msubsup>');
      expect(result).toContain('<msqrt>');
      expect(normalize(result)).toBe(normalize(html));
    });

    it('preserves KaTeX matrix output', () => {
      const html = katex.renderToString(
        '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}',
        { displayMode: true },
      );
      const result = sanitize(html);

      expect(result).toContain('<mtable');
      expect(result).toContain('columnalign');
      expect(normalize(result)).toBe(normalize(html));
    });

    it('preserves KaTeX aligned environment', () => {
      const html = katex.renderToString(
        '\\begin{aligned} x &= 1 \\\\ y &= 2 \\end{aligned}',
        { displayMode: true },
      );
      const result = sanitize(html);

      expect(result).toContain('<mtable');
      expect(result).toContain('<mtr>');
      expect(result).toContain('<mtd>');
      expect(normalize(result)).toBe(normalize(html));
    });

    it('preserves all MathML attributes used by KaTeX', () => {
      // This expression uses many MathML attributes: mathvariant, displaystyle, etc.
      const html = katex.renderToString(
        '\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1',
        { displayMode: true },
      );
      const result = sanitize(html);
      expect(normalize(result)).toBe(normalize(html));
    });

    it('does not leak raw LaTeX text from annotation', () => {
      // The key bug: DOMPurify 3.4.0 stripped <semantics> and <annotation>,
      // causing the raw LaTeX text inside <annotation> to leak into the visible
      // output as a text node inside <math>.
      const html = katex.renderToString('\\alpha + \\beta', {
        displayMode: true,
      });
      const result = sanitize(html);

      // The annotation text should be inside <annotation>, not loose in <math>
      expect(result).toContain(
        '<annotation encoding="application/x-tex">\\alpha + \\beta</annotation>',
      );
      // The raw LaTeX should NOT appear outside of annotation
      const withoutAnnotation = result.replace(
        /<annotation[^>]*>.*?<\/annotation>/g,
        '',
      );
      expect(withoutAnnotation).not.toContain('\\alpha + \\beta');
    });
  });

  describe('security (still strips dangerous content)', () => {
    it('strips script tags', () => {
      const result = sanitize('<p>safe</p><script>alert("xss")</script>');
      expect(result).toContain('safe');
      expect(result).not.toContain('alert');
    });

    it('strips on* event handlers', () => {
      const result = sanitize('<img src="x" onerror="alert(1)">');
      expect(result).not.toContain('onerror');
    });

    it('preserves WaveDrom data scripts within body content', () => {
      const result = sanitize(
        '<div>before</div><script type="WaveDrom">{"signal":[]}</script><div>after</div>',
      );
      expect(result).toContain('WaveDrom');
    });

    it('preserves TikZ data scripts within body content', () => {
      const result = sanitize(
        '<div>before</div><script type="text/tikz">\\draw (0,0) -- (1,1);</script><div>after</div>',
      );
      expect(result).toContain('text/tikz');
    });

    // The hook that keeps a WaveDrom script rewrites its body to the strict
    // JSON of a diagram. A new DOMPurify has to leave what it wrote alone
    // and keep removing what it removed.
    it('keeps a WaveDrom script with the strict JSON of its diagram as its body', () => {
      const result = sanitize(
        "<div><script type=\"WaveDrom\">{signal: [{name: 'clk', wave: 'p..',},],}</script></div>",
      );
      expect(result).toBe(
        '<div><script type="WaveDrom">{"signal":[{"name":"clk","wave":"p.."}]}</script></div>',
      );
    });

    it('drops a WaveDrom script whose body is not a diagram', () => {
      const bodies = ['alert(1)', '[1, 2]', '{signal: [', '{}; alert(1)'];
      expect(
        bodies.map((body) =>
          sanitize(`<div><script type="WaveDrom">${body}</script></div>`),
        ),
      ).toEqual(bodies.map(() => '<div></div>'));
    });

    it('does not let the body of a WaveDrom script be read as markup', () => {
      // Every `<` of the diagram is escaped in the JSON, so that a string of
      // it cannot close the script element when the page is read again.
      expect(
        sanitize(
          '<div><script type="WaveDrom">{"name":"<img src=x onerror=alert(1)>"}</script></div>',
        ),
      ).toBe(
        '<div><script type="WaveDrom">{"name":"\\u003cimg src=x onerror=alert(1)>"}</script></div>',
      );
      // A `</script>` written in the note has ended the script before the
      // sanitizer sees it: what follows is markup, and is sanitized as that.
      expect(
        sanitize(
          '<div><script type="WaveDrom">{"name":"</script><img src=x onerror=alert(1)>"}</script></div>',
        ),
      ).toBe('<div><img src="x">"}</div>');
    });

    it('takes a script for a WaveDrom one whatever the case and the spaces of its type', () => {
      // DOMPurify trims what it writes back.
      expect(
        sanitize(
          '<div><script type="WAVEDROM">{signal:[]}</script>' +
            '<script type=" wavedrom ">{signal:[]}</script></div>',
        ),
      ).toBe(
        '<div><script type="WAVEDROM">{"signal":[]}</script>' +
          '<script type="wavedrom">{"signal":[]}</script></div>',
      );
    });

    it('sandboxes iframes', () => {
      const result = sanitize('<iframe src="https://example.com"></iframe>');
      expect(result).toContain('sandbox=""');
    });
  });

  describe('tag:// scheme preservation', () => {
    it('preserves href="tag://name" on tag anchors', () => {
      // Defense-in-depth: even if the href is stripped, the click handler
      // falls back to data-tag, but having href intact lets right-click
      // "Copy Link" produce something meaningful and is the natural form.
      const input =
        '<a class="tag" data-tag="readme" href="tag://readme">#readme</a>';
      const result = sanitize(input);
      expect(result).toContain('href="tag://readme"');
      expect(result).toContain('data-tag="readme"');
      expect(result).toContain('class="tag"');
    });

    it('preserves percent-encoded tag href for nested tags', () => {
      const input =
        '<a class="tag" data-tag="parent/child" href="tag://parent%2Fchild">#parent/child</a>';
      const result = sanitize(input);
      expect(result).toContain('href="tag://parent%2Fchild"');
      expect(result).toContain('data-tag="parent/child"');
    });

    it('does NOT preserve other unknown schemes', () => {
      // Sanity check that we're not weakening the URL allowlist beyond
      // adding tag:.
      const input = '<a href="javascript:alert(1)">x</a>';
      const result = sanitize(input);
      expect(result).not.toContain('javascript:');
    });
  });

  describe('regression: DOMPurify 3.4.0 without ADD_TAGS strips MathML', () => {
    it('would strip semantics/annotation without our config', () => {
      const purify = DOMPurify(window);
      // Sanitize without our custom ADD_TAGS
      const html = katex.renderToString('x^2');
      const stripped = purify.sanitize(html);

      // Without ADD_TAGS, DOMPurify 3.4.0 strips <semantics> and <annotation>
      expect(stripped).not.toContain('<semantics>');
      expect(stripped).not.toContain('<annotation');

      // But our configured sanitizer preserves them
      const preserved = sanitize(html);
      expect(preserved).toContain('<semantics>');
      expect(preserved).toContain('<annotation');
    });
  });

  describe('regression: DOMPurify strips SVG <use>, emptying WaveDrom diagrams (#518 follow-up)', () => {
    // WaveDrom draws every waveform mark as a <use xlink:href="#..."> into
    // the skin's <defs>. The post-render sanitize pass added in #518 fed
    // the rendered SVG through sanitizeHtml, whose DOMPurify config still
    // had <use> on the default SVG disallow list — the waves disappeared
    // and only the text labels were left (vscode-mpe#2463).
    const renderedWavedrom =
      '<svg xmlns="http://www.w3.org/2000/svg" ' +
      'xmlns:xlink="http://www.w3.org/1999/xlink" class="WaveDrom">' +
      '<defs><g id="wa"><path d="M0,0 h8 v12 h-8 z"/></g></defs>' +
      '<g><use xlink:href="#wa" transform="translate(0,10)"></use>' +
      '<use xlink:href="#wa" transform="translate(0,20)"></use>' +
      '<text>clk</text></g></svg>';

    it('would strip <use> without our config', () => {
      const purify = DOMPurify(window);
      expect(purify.sanitize(renderedWavedrom)).not.toContain('<use');
    });

    it('keeps <use> marks with fragment hrefs', () => {
      const result = sanitize(renderedWavedrom);
      expect(result.match(/<use/g)?.length).toBe(2);
      expect(result).toContain('xlink:href="#wa"');
      // The referenced skin definition survives too.
      expect(result).toContain('<g id="wa">');
    });

    it('still strips dangerous <use> hrefs', () => {
      const result = sanitize(
        '<svg xmlns="http://www.w3.org/2000/svg">' +
          '<use xlink:href="javascript:alert(1)"></use>' +
          '<use href="data:text/html,<script>"></use>' +
          '<use href="data:image/svg+xml;base64,PHN2Zz4="></use></svg>',
      );
      expect(result).not.toContain('javascript:');
      expect(result).not.toContain('data:text/html');
      expect(result).not.toContain('data:image/svg+xml');
    });

    it('strips external <use> references, keeping fragments only', () => {
      const result = sanitize(
        '<svg xmlns="http://www.w3.org/2000/svg" ' +
          'xmlns:xlink="http://www.w3.org/1999/xlink">' +
          '<use xlink:href="//evil.com/x.svg#y"></use>' +
          '<use href="https://evil.com/x.svg#y"></use>' +
          '<use xlink:href="#skin"></use></svg>',
      );
      expect(result).not.toContain('evil.com');
      expect(result).toContain('xlink:href="#skin"');
    });
  });

  describe('Inline diff markup preservation', () => {
    it('preserves diff classes, ins/del elements, and diff data attributes', () => {
      const diffHtml = [
        '<h2 class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="0" data-original-id="setup">Setup</h2>',
        '<div class="code-chunk mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-chunk-id="demo"><pre><code>old</code></pre></div>',
        '<li class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="2"><input class="task-list-item-checkbox" type="checkbox" disabled=""> Old task</li>',
        '<p class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="2" data-original-lines="2-3">Removed</p>',
        '<p class="mpe-diff-block mpe-diff-modified" data-diff-side="modified" data-source-line="2">Keep <del class="mpe-diff-del">old</del><ins class="mpe-diff-ins">new</ins></p>',
        '<p class="mpe-diff-block mpe-diff-added" data-diff-side="modified" data-source-line="4">Added</p>',
      ].join('\n');

      const result = sanitize(diffHtml);
      expect(result).toContain('mpe-diff-removed');
      expect(result).toContain('data-diff-side="original"');
      expect(result).toContain('data-original-line="2"');
      expect(result).toContain('data-original-lines="2-3"');
      expect(result).toContain('data-original-id="setup"');
      expect(result).toContain('data-original-chunk-id="demo"');
      expect(result).toContain('disabled=""');
      expect(result).toContain('<del class="mpe-diff-del">old</del>');
      expect(result).toContain('<ins class="mpe-diff-ins">new</ins>');
      expect(result).toContain('mpe-diff-added');
      expect(result).toContain('data-source-line="4"');
    });

    it('strips XSS payloads inside diff elements', () => {
      const hostileDiff =
        '<p class="mpe-diff-block mpe-diff-added" data-diff-side="modified" onclick="alert(1)">' +
        '<ins class="mpe-diff-ins" onmouseover="alert(2)">ok</ins>' +
        '<script>alert(3)</script>' +
        '<a href="javascript:alert(4)">click</a></p>';

      const result = sanitize(hostileDiff);
      expect(result).not.toMatch(/onclick|onmouseover|<script|javascript:/i);
      expect(result).toContain('<ins class="mpe-diff-ins">ok</ins>');
    });
  });
});

describe('sanitizeMermaidSvg', () => {
  // A diagram as Mermaid draws it: its labels are HTML inside <foreignObject>.
  const svg =
    '<svg id="mermaid-1" xmlns="http://www.w3.org/2000/svg" ' +
    'xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">' +
    '<a xlink:href="https://example.com/a" rel="noopener" target="_blank">' +
    '<g class="node"><foreignObject width="10" height="10">' +
    '<div xmlns="http://www.w3.org/1999/xhtml" style="display: table;">' +
    '<span class="nodeLabel"><p><b>Label</b></p></span>' +
    '</div></foreignObject></g></a>' +
    '<g onclick="alert(1)"><a xlink:href="javascript:alert(1)">' +
    '<foreignObject><div><p><img src="x" onerror="alert(1)">' +
    '<script>alert(1)</script></p></div></foreignObject>' +
    '</a></g></svg>';

  it('keeps the labels, which are HTML inside <foreignObject>', () => {
    const result = sanitizeMermaidSvg(svg);
    expect(result).toContain('<foreignObject');
    expect(result).toContain('<b>Label</b>');
    expect(result).toContain('https://example.com/a');
  });

  it('strips scripts, handlers and javascript: addresses as sanitizeHtml does', () => {
    expect(sanitizeMermaidSvg(svg)).not.toMatch(
      /onclick|onerror|<script|javascript:/,
    );
  });

  it('is the same a second time: what is kept to be written again is clean', () => {
    const once = sanitizeMermaidSvg(svg);
    expect(sanitizeMermaidSvg(once)).toBe(once);
  });

  it('does not make sanitizeHtml keep <foreignObject>', () => {
    // The configuration is given per call: the HTML of a note does not gain
    // the element.
    sanitizeMermaidSvg(svg);
    expect(sanitizeHtml(svg)).not.toContain('foreignObject');
  });
});
