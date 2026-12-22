import * as cheerio from 'cheerio';
import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { MarkdownEngine } from '../src/markdown-engine';
import { diffRenderedHtml } from '../src/markdown-engine/diff-html';
import { Notebook } from '../src/notebook';

track();

describe('diffRenderedHtml', () => {
  test('handles empty and identical inputs', () => {
    expect(diffRenderedHtml('', '')).toBe('');

    const sample = '<p data-source-line="1">Hello world</p>';
    expect(diffRenderedHtml(sample, sample)).toBe(sample);

    const addedOnly = cheerio.load(diffRenderedHtml('', sample), null, false);
    const addedP = addedOnly('p');
    expect(addedP.hasClass('mpe-diff-added')).toBe(true);
    expect(addedP.attr('data-diff-side')).toBe('modified');
    expect(addedP.attr('data-source-line')).toBe('1');

    const removedOnly = cheerio.load(diffRenderedHtml(sample, ''), null, false);
    const removedP = removedOnly('p');
    expect(removedP.hasClass('mpe-diff-removed')).toBe(true);
    expect(removedP.attr('data-diff-side')).toBe('original');
    expect(removedP.attr('data-original-line')).toBe('1');
    expect(removedP.attr('data-source-line')).toBeUndefined();
  });

  test('ignores shifted data-source-line on unchanged blocks below an insertion', () => {
    const oldHtml = [
      '<h1 data-source-line="1">Title</h1>',
      '<p data-source-line="3">Unchanged paragraph</p>',
    ].join('\n');

    const newHtml = [
      '<h1 data-source-line="1">Title</h1>',
      '<p data-source-line="3">Inserted paragraph</p>',
      '<p data-source-line="5">Unchanged paragraph</p>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    const paragraphs = $('p');
    expect(paragraphs).toHaveLength(2);

    expect(paragraphs.eq(0).text()).toBe('Inserted paragraph');
    expect(paragraphs.eq(0).hasClass('mpe-diff-added')).toBe(true);
    expect(paragraphs.eq(0).attr('data-source-line')).toBe('3');

    expect(paragraphs.eq(1).text()).toBe('Unchanged paragraph');
    expect(paragraphs.eq(1).hasClass('mpe-diff-block')).toBe(false);
    expect(paragraphs.eq(1).attr('data-source-line')).toBe('5');
  });

  test('relocates nested data-source-line to data-original-line on removed blocks', () => {
    const oldHtml = [
      '<div data-source-line="1"><p data-source-line="2">Deleted block</p></div>',
      '<p data-source-line="4">Kept</p>',
    ].join('\n');
    const newHtml = '<p data-source-line="1">Kept</p>';

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    const removedDiv = $('.mpe-diff-removed');
    expect(removedDiv).toHaveLength(1);
    expect(removedDiv.attr('data-diff-side')).toBe('original');
    expect(removedDiv.attr('data-original-line')).toBe('1');
    expect(removedDiv.attr('data-source-line')).toBeUndefined();
    expect(removedDiv.find('p').attr('data-original-line')).toBe('2');
    expect(removedDiv.find('[data-source-line]')).toHaveLength(0);
  });

  test('renders inline word diffs inside modified prose while keeping inline tags valid', () => {
    const oldHtml =
      '<p data-source-line="1">Hello <code>oldName</code> world today</p>';
    const newHtml =
      '<p data-source-line="1">Hello <code>newName</code> world tomorrow</p>';

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    const p = $('p');
    expect(p.hasClass('mpe-diff-modified')).toBe(true);
    expect(p.attr('data-diff-side')).toBe('modified');
    expect(p.attr('data-source-line')).toBe('1');

    expect(p.find('del.mpe-diff-del').text()).toContain('oldName');
    expect(p.find('ins.mpe-diff-ins').text()).toContain('newName');
    expect(p.find('del.mpe-diff-del').text()).toContain('today');
    expect(p.find('ins.mpe-diff-ins').text()).toContain('tomorrow');
    expect(p.find('code').text()).toBe('newName');
  });

  test('diffs list items inside matching ul containers', () => {
    const oldHtml = [
      '<ul data-source-line="1">',
      '<li data-source-line="1">First item</li>',
      '<li data-source-line="2">Removed item</li>',
      '<li data-source-line="3">Third item old</li>',
      '</ul>',
    ].join('\n');

    const newHtml = [
      '<ul data-source-line="1">',
      '<li data-source-line="1">First item</li>',
      '<li data-source-line="2">Third item new</li>',
      '<li data-source-line="3">Added item</li>',
      '</ul>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    expect($('ul')).toHaveLength(1);
    const items = $('ul > li');
    expect(items).toHaveLength(4);

    expect(items.eq(0).hasClass('mpe-diff-block')).toBe(false);
    expect(items.eq(1).hasClass('mpe-diff-removed')).toBe(true);
    expect(items.eq(1).attr('data-original-line')).toBe('2');
    expect(items.eq(1).attr('data-source-line')).toBeUndefined();

    expect(items.eq(2).hasClass('mpe-diff-modified')).toBe(true);
    expect(items.eq(2).find('del.mpe-diff-del').text()).toContain('old');
    expect(items.eq(2).find('ins.mpe-diff-ins').text()).toContain('new');

    expect(items.eq(3).hasClass('mpe-diff-added')).toBe(true);
    expect(items.eq(3).attr('data-source-line')).toBe('3');
  });

  test('keeps atomic blocks and tag changes paired without corrupting markup', () => {
    const oldAtomic = [
      '<pre data-source-line="1"><code>const a = 1;</code></pre>',
      '<h2 data-source-line="5">Old Heading</h2>',
    ].join('\n');
    const newAtomic = [
      '<pre data-source-line="1"><code>const a = 2;</code></pre>',
      '<p data-source-line="5">Converted paragraph</p>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldAtomic, newAtomic), null, false);
    const pres = $('pre');
    expect(pres).toHaveLength(2);
    expect(pres.eq(0).hasClass('mpe-diff-removed')).toBe(true);
    expect(pres.eq(0).attr('data-original-line')).toBe('1');
    expect(pres.eq(1).hasClass('mpe-diff-added')).toBe(true);
    expect(pres.eq(1).attr('data-source-line')).toBe('1');

    expect($('h2.mpe-diff-removed').text()).toBe('Old Heading');
    expect($('p.mpe-diff-added').text()).toBe('Converted paragraph');
  });

  test('preserves an unchanged atomic block sandwiched between edited blocks', () => {
    const oldHtml = [
      '<p>Alpha one</p>',
      '<p>Alpha two</p>',
      '<pre><code>UNCHANGED CODE</code></pre>',
      '<p>Beta one</p>',
      '<p>Beta two</p>',
    ].join('\n');
    const newHtml = [
      '<p>Gamma one</p>',
      '<p>Gamma two</p>',
      '<pre><code>UNCHANGED CODE</code></pre>',
      '<p>Delta one</p>',
      '<p>Delta two</p>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    const pres = $('pre');
    expect(pres).toHaveLength(1);
    expect(pres.text()).toBe('UNCHANGED CODE');
    expect(pres.hasClass('mpe-diff-block')).toBe(false);
    expect(pres.hasClass('mpe-diff-removed')).toBe(false);
    expect(pres.hasClass('mpe-diff-added')).toBe(false);
  });

  test('preserves an unchanged paragraph sandwiched between edited blocks', () => {
    const oldHtml = [
      '<p>Alpha one</p>',
      '<p>Alpha two</p>',
      '<p>Unchanged middle paragraph</p>',
      '<p>Beta one</p>',
      '<p>Beta two</p>',
    ].join('\n');
    const newHtml = [
      '<p>Gamma one</p>',
      '<p>Gamma two</p>',
      '<p>Unchanged middle paragraph</p>',
      '<p>Delta one</p>',
      '<p>Delta two</p>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    const middle = $('p').filter(
      (_, el) => $(el).text() === 'Unchanged middle paragraph',
    );
    expect(middle).toHaveLength(1);
    expect(middle.hasClass('mpe-diff-block')).toBe(false);
    expect(middle.hasClass('mpe-diff-modified')).toBe(false);
  });

  test('keeps MathJax .mathjax-exps blocks atomic without injecting diff tags into TeX', () => {
    const oldInline =
      '<p>Formula: <span class="mathjax-exps">$a + b$</span> done</p>';
    const newInline =
      '<p>Formula: <span class="mathjax-exps">$a + c$</span> done</p>';

    const $inline = cheerio.load(
      diffRenderedHtml(oldInline, newInline),
      null,
      false,
    );
    expect($inline('p.mpe-diff-modified')).toHaveLength(0);
    expect($inline('p.mpe-diff-removed .mathjax-exps').text()).toBe('$a + b$');
    expect($inline('p.mpe-diff-added .mathjax-exps').text()).toBe('$a + c$');
    expect($inline('.mathjax-exps del, .mathjax-exps ins')).toHaveLength(0);

    const oldDisplay = '<div class="mathjax-exps">$$a + b$$</div>';
    const newDisplay = '<div class="mathjax-exps">$$a + c$$</div>';
    const $display = cheerio.load(
      diffRenderedHtml(oldDisplay, newDisplay),
      null,
      false,
    );
    expect($display('div.mpe-diff-removed').text()).toBe('$$a + b$$');
    expect($display('div.mpe-diff-added').text()).toBe('$$a + c$$');
    expect($display('del, ins')).toHaveLength(0);
  });

  test('keeps raw-text, RCDATA, and special-content elements atomic', () => {
    const oldTextarea = '<p>Note: <textarea>old words</textarea> end</p>';
    const newTextarea = '<p>Note: <textarea>new words</textarea> end</p>';
    const $ta = cheerio.load(
      diffRenderedHtml(oldTextarea, newTextarea),
      null,
      false,
    );
    expect($ta('p.mpe-diff-modified')).toHaveLength(0);
    expect($ta('p.mpe-diff-removed textarea').text()).toBe('old words');
    expect($ta('p.mpe-diff-added textarea').text()).toBe('new words');
    expect($ta('textarea').text()).not.toContain('mpe-diff-');

    const oldNoscript =
      '<p>Fallback: <noscript>old content here</noscript> end</p>';
    const newNoscript =
      '<p>Fallback: <noscript>new content here</noscript> end</p>';
    const $ns = cheerio.load(
      diffRenderedHtml(oldNoscript, newNoscript),
      null,
      false,
    );
    expect($ns('p.mpe-diff-modified')).toHaveLength(0);
    expect($ns('p.mpe-diff-removed noscript')).toHaveLength(1);
    expect($ns('p.mpe-diff-added noscript')).toHaveLength(1);

    const oldSelect =
      '<p>Pick: <select><option>old choice</option></select> end</p>';
    const newSelect =
      '<p>Pick: <select><option>new choice</option></select> end</p>';
    const $sel = cheerio.load(
      diffRenderedHtml(oldSelect, newSelect),
      null,
      false,
    );
    expect($sel('p.mpe-diff-modified')).toHaveLength(0);
    expect($sel('p.mpe-diff-removed option').text()).toBe('old choice');
    expect($sel('p.mpe-diff-added option').text()).toBe('new choice');
  });

  test('does not emit invalid HTML or glued words when diffing li with nested lists or block children', () => {
    const oldNested = [
      '<ul>',
      '<li>Parent',
      '<ul>',
      '<li>Child A</li>',
      '<li>Child B</li>',
      '</ul>',
      '</li>',
      '</ul>',
    ].join('\n');
    const newNested = [
      '<ul>',
      '<li>Parent',
      '<ul>',
      '<li>Child A</li>',
      '</ul>',
      '</li>',
      '</ul>',
    ].join('\n');

    const $nested = cheerio.load(
      diffRenderedHtml(oldNested, newNested),
      null,
      false,
    );
    expect($nested('ul > del, ul > ins')).toHaveLength(0);
    expect($nested('li.mpe-diff-modified')).toHaveLength(0);
    expect($nested('li.mpe-diff-removed')).toHaveLength(1);
    expect($nested('li.mpe-diff-added')).toHaveLength(1);

    const oldCompact =
      '<ul><li>Parent item<ul><li>First child</li><li>Second child</li></ul></li></ul>';
    const newCompact =
      '<ul><li>Parent item<ul><li>First child</li></ul></li></ul>';
    const compactDiff = diffRenderedHtml(oldCompact, newCompact);
    const $compact = cheerio.load(compactDiff, null, false);
    expect($compact('ul > del, ul > ins')).toHaveLength(0);
    expect($compact('li.mpe-diff-modified')).toHaveLength(0);
    expect(compactDiff).not.toContain('itemFirst');

    const oldMultiBlock =
      '<ul><li><p>First paragraph</p><p>Second paragraph old</p></li></ul>';
    const newMultiBlock =
      '<ul><li><p>First paragraph</p><p>Second paragraph new</p></li></ul>';
    const $multi = cheerio.load(
      diffRenderedHtml(oldMultiBlock, newMultiBlock),
      null,
      false,
    );
    expect($multi('li.mpe-diff-modified')).toHaveLength(0);
    expect($multi('li.mpe-diff-removed')).toHaveLength(1);
    expect($multi('li.mpe-diff-added')).toHaveLength(1);
  });

  test('avoids quadratic cheerio.load re-parsing during multi-block DP alignment', () => {
    const count = 12;
    const oldHtml = Array.from(
      { length: count },
      (_, i) => `<p>Paragraph number ${i} with original wording alpha</p>`,
    ).join('\n');
    const newHtml = Array.from(
      { length: count },
      (_, i) => `<p>Paragraph number ${i} with updated wording beta</p>`,
    ).join('\n');

    let loadCalls = 0;
    jest.isolateModules(() => {
      const actualCheerio = jest.requireActual<typeof cheerio>('cheerio');
      const loadSpy = jest.fn(actualCheerio.load);
      jest.doMock('cheerio', () => ({
        __esModule: true,
        ...actualCheerio,
        load: loadSpy,
      }));
      const { diffRenderedHtml: isolatedDiff } =
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('../src/markdown-engine/diff-html') as typeof import('../src/markdown-engine/diff-html');
      isolatedDiff(oldHtml, newHtml);
      loadCalls = loadSpy.mock.calls.length;
    });

    // 12x12 = 144 pairs; quadratic re-parsing triggered 800+ cheerio.load calls.
    // Precomputing entry metadata keeps calls linear in block count.
    expect(loadCalls).toBeLessThan(60);
  });

  test('does not place del/ins outside inner p blocks in blockquotes or loose list items', () => {
    const oldQuoteLeading =
      '<blockquote>\n<p>Old first word</p>\n</blockquote>';
    const newQuoteLeading =
      '<blockquote>\n<p>New first word</p>\n</blockquote>';
    const $ql = cheerio.load(
      diffRenderedHtml(oldQuoteLeading, newQuoteLeading),
      null,
      false,
    );
    expect($ql('blockquote > del, blockquote > ins')).toHaveLength(0);
    expect($ql('blockquote.mpe-diff-removed p').text()).toBe('Old first word');
    expect($ql('blockquote.mpe-diff-added p').text()).toBe('New first word');

    const oldQuoteTrailing =
      '<blockquote>\n<p>Keep start oldend</p>\n</blockquote>';
    const newQuoteTrailing = '<blockquote>\n<p>Keep start</p>\n</blockquote>';
    const $qt = cheerio.load(
      diffRenderedHtml(oldQuoteTrailing, newQuoteTrailing),
      null,
      false,
    );
    expect($qt('blockquote > del, blockquote > ins')).toHaveLength(0);
    expect($qt('blockquote.mpe-diff-removed p').text()).toBe(
      'Keep start oldend',
    );
    expect($qt('blockquote.mpe-diff-added p').text()).toBe('Keep start');

    const oldLooseLi = '<ul>\n<li>\n<p>Old first word</p>\n</li>\n</ul>';
    const newLooseLi = '<ul>\n<li>\n<p>New first word</p>\n</li>\n</ul>';
    const $li = cheerio.load(
      diffRenderedHtml(oldLooseLi, newLooseLi),
      null,
      false,
    );
    expect($li('li > del, li > ins')).toHaveLength(0);
    expect($li('li.mpe-diff-removed p').text()).toBe('Old first word');
    expect($li('li.mpe-diff-added p').text()).toBe('New first word');
  });

  test('properly escapes HTML entities in equal, deleted, and inserted inline slices', () => {
    const oldHtml = '<p>Check a &lt; b &amp; old &gt; 0</p>';
    const newHtml = '<p>Check a &lt; b &amp; new &gt; 0</p>';

    const diffHtml = diffRenderedHtml(oldHtml, newHtml);
    const $ = cheerio.load(diffHtml, null, false);
    expect($('p.mpe-diff-modified')).toHaveLength(1);
    expect($('p del.mpe-diff-del').text()).toBe('old');
    expect($('p ins.mpe-diff-ins').text()).toBe('new');
    expect($('p').text()).toBe('Check a < b & oldnew > 0');
  });

  test('works with real HTML rendered by MarkdownEngine.parseMD', async () => {
    const tmpDir = mkdirSync({ prefix: 'xnote-diff-html-' });
    const filePath = path.join(tmpDir, 'note.md');

    const oldMd = [
      '# Project Notes',
      '',
      'Initial summary with old wording.',
      '',
      '- Keep item',
      '- Drop item',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '$$a^2 + b^2 = c^2$$',
      '',
    ].join('\n');

    const newMd = [
      '# Project Notes',
      '',
      'Initial summary with updated wording.',
      '',
      'A newly added paragraph.',
      '',
      '- Keep item',
      '- Added item',
      '',
      '```ts',
      'const x = 2;',
      '```',
      '',
      '$$a^2 + b^2 = c^2$$',
      '',
    ].join('\n');

    fs.writeFileSync(filePath, newMd);
    const notebook = await Notebook.init({
      notebookPath: tmpDir,
      config: {
        markdownParser: 'markdown-it',
        markdownYoBinaryPath: '',
      },
    });
    const engine = new MarkdownEngine({ notebook, filePath });

    const oldParsed = await engine.parseMD(oldMd, {
      isForPreview: true,
      useRelativeFilePath: false,
      hideFrontMatter: false,
    });
    const newParsed = await engine.parseMD(newMd, {
      isForPreview: true,
      useRelativeFilePath: false,
      hideFrontMatter: false,
    });

    const diffHtml = diffRenderedHtml(oldParsed.html, newParsed.html);
    const $ = cheerio.load(diffHtml, null, false);

    // Heading and trailing math remained equal (math shifted down in lines).
    expect($('h1').hasClass('mpe-diff-block')).toBe(false);
    expect($('.katex-display').length).toBeGreaterThanOrEqual(1);
    expect($('.mpe-diff-removed .katex-display')).toHaveLength(0);

    // Modified summary paragraph has inline del/ins.
    expect($('p.mpe-diff-modified del.mpe-diff-del').text()).toContain('old');
    expect($('p.mpe-diff-modified ins.mpe-diff-ins').text()).toContain(
      'updated',
    );

    // Added paragraph and list changes are marked.
    expect($('p.mpe-diff-added').text()).toContain('A newly added paragraph.');
    expect($('li.mpe-diff-removed').text()).toContain('Drop item');
    expect($('li.mpe-diff-added').text()).toContain('Added item');

    // Changed code block stays atomic (paired removed + added).
    expect($('.mpe-diff-removed')).toHaveLength(2); // Drop item + old code block
    expect($('.mpe-diff-added').length).toBeGreaterThanOrEqual(3); // new paragraph + Added item + new code block
  });

  test('relocates HTML id attributes on removed blocks and renames those of SVG and MathML trees', () => {
    const oldHtml = [
      '<h2 id="setup" data-source-line="0">Setup</h2>',
      '<div id="note-box"><p id="inner-note">Old note</p></div>',
      '<svg id="svg-root"><defs><g id="skin"></g></defs><use href="#skin"></use></svg>',
      '<math id="eq"><mi id="x">x</mi></math>',
    ].join('\n');
    const newHtml = [
      '<h3 id="setup" data-source-line="0">Setup</h3>',
      '<svg id="svg-root-new"><defs><g id="skin-new"></g></defs><use href="#skin-new"></use></svg>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);

    // Only the live modified heading keeps id="setup".
    expect($('[id="setup"]')).toHaveLength(1);
    expect($('h3.mpe-diff-added').attr('id')).toBe('setup');
    expect($('h2.mpe-diff-removed').attr('id')).toBeUndefined();
    expect($('h2.mpe-diff-removed').attr('data-original-id')).toBe('setup');

    // Nested HTML ids on removed trees are also relocated.
    expect($('div.mpe-diff-removed').attr('id')).toBeUndefined();
    expect($('div.mpe-diff-removed').attr('data-original-id')).toBe('note-box');
    expect($('div.mpe-diff-removed p').attr('id')).toBeUndefined();
    expect($('div.mpe-diff-removed p').attr('data-original-id')).toBe(
      'inner-note',
    );

    // A removed SVG or MathML tree keeps ids to work by, under a prefix, and
    // the reference inside it follows.
    expect($('svg.mpe-diff-removed').attr('id')).toBe(
      'mpe-diff-removed-svg-root',
    );
    expect($('svg.mpe-diff-removed g').attr('id')).toBe(
      'mpe-diff-removed-skin',
    );
    expect($('svg.mpe-diff-removed use').attr('href')).toBe(
      '#mpe-diff-removed-skin',
    );
    expect($('math.mpe-diff-removed').attr('id')).toBe('mpe-diff-removed-eq');
    expect($('math.mpe-diff-removed mi').attr('id')).toBe('mpe-diff-removed-x');
    // The added SVG is as it came.
    expect($('svg.mpe-diff-added').attr('id')).toBe('svg-root-new');
    expect($('svg.mpe-diff-added use').attr('href')).toBe('#skin-new');
  });

  test('an added copy that keeps the ids of the removed one is the one they name', () => {
    const logo = (width: number): string =>
      '<svg id="logo" clip-path="url(#frame)">' +
      `<clipPath id="frame"></clipPath><g id="shape"><rect width="${width}"></rect></g>` +
      '<use href="#shape"></use></svg>';

    const $ = cheerio.load(diffRenderedHtml(logo(10), logo(40)), null, false);

    // The added copy is as it came, and each id names it alone (#692).
    expect($('svg.mpe-diff-added').attr('id')).toBe('logo');
    expect($('svg.mpe-diff-added').attr('clip-path')).toBe('url(#frame)');
    expect($('svg.mpe-diff-added g').attr('id')).toBe('shape');
    expect($('svg.mpe-diff-added use').attr('href')).toBe('#shape');
    expect($('[id="logo"], [id="frame"], [id="shape"]')).toHaveLength(3);
    expect(
      $('[id="logo"], [id="frame"], [id="shape"]').is(
        '.mpe-diff-added, .mpe-diff-added *',
      ),
    ).toBe(true);

    // The removed copy keeps ids of its own, on its root too, and its
    // references follow.
    expect($('svg.mpe-diff-removed').attr('id')).toBe('mpe-diff-removed-logo');
    expect($('svg.mpe-diff-removed').attr('clip-path')).toBe(
      'url(#mpe-diff-removed-frame)',
    );
    expect($('[id="mpe-diff-removed-frame"]')).toHaveLength(1);
    expect($('svg.mpe-diff-removed g').attr('id')).toBe(
      'mpe-diff-removed-shape',
    );
    expect($('svg.mpe-diff-removed use').attr('href')).toBe(
      '#mpe-diff-removed-shape',
    );
  });

  /** An SVG whose every kind of reference names an id of its own. */
  const svgWithReferences = [
    '<style>#logo .part { fill: url(#paint) }',
    'svg#logo rect { stroke: url( "#paint" ) }',
    '.shade { fill: url(#cafe) } .tint { color: #cafe; stroke: #fff }',
    '.cap { background: URL(#paint) }',
    '.quoted { background: url("a)b") ; fill: url(#paint) }',
    'g::before { content: "#logo" } /* #logo and url(#paint) */',
    '.page { background: url(page.html#logo) }</style>',
    '<defs><linearGradient id="paint"></linearGradient><clipPath id="clip"></clipPath><mask id="mask"></mask><g id="cafe"></g></defs>',
    '<g id="part" class="part" fill="url(#paint)" stroke="URL(#paint)" clip-path="url(\'#clip\')" style="mask: url(&quot;#mask&quot;)" data-note="#part, see #logo"></g>',
    '<rect fill="#cafe"></rect>',
    '<use xlink:href="#part"></use>',
    '<use xlink:href="#cafe"></use>',
    '<use href="#outside"></use>',
    '<a href="https://example.com/#part">part</a><a href="xpart">xpart</a>',
  ].join('\n');

  /** The inline diff of a list whose one item holds that SVG, removed. */
  function diffWithRemovedSvg() {
    const oldHtml = [
      '<ul>',
      `<li><a href="#part">part</a><svg id="logo" xmlns:xlink="http://www.w3.org/1999/xlink">`,
      svgWithReferences,
      '</svg></li>',
      '</ul>',
    ].join('\n');
    const html = diffRenderedHtml(oldHtml, '<ul></ul>');
    return { html, $: cheerio.load(html, null, false) };
  }

  test('the references in the attributes of a removed SVG follow its renamed ids', () => {
    const { html, $ } = diffWithRemovedSvg();
    const removed = $('li.mpe-diff-removed svg');

    // An href, xlink:href too, and url(…) in any attribute, in either case.
    const part = removed.find('g#mpe-diff-removed-part');
    expect(part.attr('fill')).toBe('url(#mpe-diff-removed-paint)');
    expect(part.attr('stroke')).toBe('URL(#mpe-diff-removed-paint)');
    expect(part.attr('clip-path')).toBe("url('#mpe-diff-removed-clip')");
    expect(part.attr('style')).toBe('mask: url("#mpe-diff-removed-mask")');
    expect(html).toContain('<use xlink:href="#mpe-diff-removed-part"></use>');
    expect(html).toContain('<use xlink:href="#mpe-diff-removed-cafe"></use>');

    // A colour written as an attribute stays, and so does what is no
    // reference: an `#id` in another attribute, a name that only ends like an
    // id, an id that is not in the tree, and the fragment of another page.
    expect(removed.find('rect').attr('fill')).toBe('#cafe');
    expect(part.attr('data-note')).toBe('#part, see #logo');
    expect(removed.find('a[href="xpart"]')).toHaveLength(1);
    expect(removed.find('use[href="#outside"]')).toHaveLength(1);
    expect(removed.find('a[href="https://example.com/#part"]')).toHaveLength(1);
    // A link outside the tree goes on naming the live element, as any
    // removed link does.
    expect($('li.mpe-diff-removed > a').attr('href')).toBe('#part');
  });

  test("a removed SVG's stylesheet follows its ids where it selects, and nowhere else", () => {
    const { $ } = diffWithRemovedSvg();

    // A selector follows, tag-qualified too, and so does url(…), in either
    // case, and after an address with a `)` in its quotes. An id written like
    // a colour is a reference in url(…) and no selector.
    expect($('li.mpe-diff-removed style').text()).toBe(
      [
        '#mpe-diff-removed-logo .part { fill: url(#mpe-diff-removed-paint) }',
        'svg#mpe-diff-removed-logo rect { stroke: url( "#mpe-diff-removed-paint" ) }',
        '.shade { fill: url(#mpe-diff-removed-cafe) } .tint { color: #cafe; stroke: #fff }',
        '.cap { background: URL(#mpe-diff-removed-paint) }',
        '.quoted { background: url("a)b") ; fill: url(#mpe-diff-removed-paint) }',
        'g::before { content: "#logo" } /* #logo and url(#paint) */',
        '.page { background: url(page.html#logo) }',
      ].join('\n'),
    );
    // Its element is renamed all the same.
    expect($('[id="mpe-diff-removed-cafe"]')).toHaveLength(1);
  });

  test('disarms removed code chunks and disables removed task-list checkboxes', () => {
    const oldHtml = [
      '<div class="code-chunk" data-id="demo" data-cmd="javascript" data-code="alert(1)"><div class="input-div"><pre data-source-line="0"><code>old</code></pre><div class="code-chunk-btn-group"><div class="run-btn">▶︎</div><div class="run-all-btn">all</div></div><div class="status">running...</div></div><div class="output-div"></div></div>',
      '<ul>',
      '<li data-source-line="4"><input class="task-list-item-checkbox" type="checkbox" data-source-line="4"> Removed task</li>',
      '<li data-source-line="5"><input class="task-list-item-checkbox" type="checkbox" data-source-line="5"> Kept task</li>',
      '</ul>',
    ].join('\n');
    const newHtml = [
      '<div class="code-chunk" data-id="demo" data-cmd="javascript" data-code="console.log(2)"><div class="input-div"><pre data-source-line="0"><code>new</code></pre><div class="code-chunk-btn-group"><div class="run-btn">▶︎</div><div class="run-all-btn">all</div></div><div class="status">running...</div></div><div class="output-div"></div></div>',
      '<ul>',
      '<li data-source-line="4"><input class="task-list-item-checkbox" type="checkbox" data-source-line="4"> Kept task</li>',
      '<li data-source-line="5"><input class="task-list-item-checkbox" type="checkbox" data-source-line="5"> Added task</li>',
      '</ul>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);

    // Removed code chunk is completely disarmed; added code chunk stays live.
    const removedChunk = $('.code-chunk.mpe-diff-removed');
    expect(removedChunk).toHaveLength(1);
    expect(removedChunk.attr('data-id')).toBeUndefined();
    expect(removedChunk.attr('data-original-chunk-id')).toBe('demo');
    expect(removedChunk.attr('data-cmd')).toBeUndefined();
    expect(removedChunk.attr('data-code')).toBeUndefined();
    expect(removedChunk.find('.code-chunk-btn-group')).toHaveLength(0);
    expect(removedChunk.find('.status')).toHaveLength(0);

    const addedChunk = $('.code-chunk.mpe-diff-added');
    expect(addedChunk).toHaveLength(1);
    expect(addedChunk.attr('data-id')).toBe('demo');
    expect(addedChunk.attr('data-cmd')).toBe('javascript');
    expect(addedChunk.attr('data-code')).toBe('console.log(2)');
    expect(addedChunk.find('.code-chunk-btn-group')).toHaveLength(1);
    expect($('.code-chunk[data-id="demo"]')).toHaveLength(1);

    // Removed checkbox is disabled; added checkbox stays enabled.
    expect(
      $('li.mpe-diff-removed input.task-list-item-checkbox').attr('disabled'),
    ).toBeDefined();
    expect(
      $('li.mpe-diff-added input.task-list-item-checkbox').attr('disabled'),
    ).toBeUndefined();
  });

  test('diffs same-column table rows and relocates source lines on removed rows', () => {
    const oldHtml = [
      '<table data-source-line="1">',
      '<thead data-source-line="1"><tr data-source-line="1"><th data-source-line="1">Name</th><th data-source-line="1">Status</th></tr></thead>',
      '<tbody data-source-line="3">',
      '<tr data-source-line="3"><td data-source-line="3">Keep</td><td data-source-line="3">OK</td></tr>',
      '<tr data-source-line="4"><td data-source-line="4">Drop</td><td data-source-line="4">Old</td></tr>',
      '<tr data-source-line="5"><td data-source-line="5">Tail</td><td data-source-line="5">Done</td></tr>',
      '</tbody>',
      '</table>',
    ].join('\n');

    const newHtml = [
      '<table data-source-line="1">',
      '<thead data-source-line="1"><tr data-source-line="1"><th data-source-line="1">Name</th><th data-source-line="1">Status</th></tr></thead>',
      '<tbody data-source-line="3">',
      '<tr data-source-line="3"><td data-source-line="3">Keep</td><td data-source-line="3">OK</td></tr>',
      '<tr data-source-line="4"><td data-source-line="4">Insert</td><td data-source-line="4">New</td></tr>',
      '<tr data-source-line="5"><td data-source-line="5">Tail</td><td data-source-line="5">Done</td></tr>',
      '</tbody>',
      '</table>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    expect($('table')).toHaveLength(1);
    expect($('table').hasClass('mpe-diff-modified')).toBe(true);
    expect($('thead tr').hasClass('mpe-diff-block')).toBe(false);

    const bodyRows = $('tbody > tr');
    expect(bodyRows).toHaveLength(4);

    expect(bodyRows.eq(0).hasClass('mpe-diff-block')).toBe(false);
    expect(bodyRows.eq(0).attr('data-source-line')).toBe('3');

    // Different col 0 ("Drop" vs "Insert") stays row-atomic.
    expect(bodyRows.eq(1).hasClass('mpe-diff-removed')).toBe(true);
    expect(bodyRows.eq(1).attr('data-diff-side')).toBe('original');
    expect(bodyRows.eq(1).attr('data-original-line')).toBe('4');
    expect(bodyRows.eq(1).attr('data-source-line')).toBeUndefined();
    expect(bodyRows.eq(1).find('[data-source-line]')).toHaveLength(0);
    expect(bodyRows.eq(1).find('td').eq(0).attr('data-original-line')).toBe(
      '4',
    );

    expect(bodyRows.eq(2).hasClass('mpe-diff-added')).toBe(true);
    expect(bodyRows.eq(2).attr('data-diff-side')).toBe('modified');
    expect(bodyRows.eq(2).attr('data-source-line')).toBe('4');

    // Unchanged trailing row keeps modified source line.
    expect(bodyRows.eq(3).hasClass('mpe-diff-block')).toBe(false);
    expect(bodyRows.eq(3).attr('data-source-line')).toBe('5');
  });

  test('pairs a long run of changed rows of a wide table', () => {
    // Four columns and 100 rows whose last two cells changed: column 0 is
    // the same and half of the columns match, so every row is paired.
    const rows = (changed: boolean) =>
      Array.from(
        { length: 100 },
        (_, i) =>
          `<tr><td>k${i}</td><td>s${i}</td><td>${
            changed ? 'new' : 'old'
          }${i}</td><td>${changed ? 'x' : 'y'}${i}</td></tr>`,
      ).join('');
    const $ = cheerio.load(
      diffRenderedHtml(
        `<table><tbody>${rows(false)}</tbody></table>`,
        `<table><tbody>${rows(true)}</tbody></table>`,
      ),
      null,
      false,
    );
    expect($('tbody > tr')).toHaveLength(100);
    expect($('tr.mpe-diff-modified')).toHaveLength(100);
    expect($('tr.mpe-diff-removed, tr.mpe-diff-added')).toHaveLength(0);
  });

  test('diffs a table of many rows as one block', () => {
    // Diffed by rows, a table of this size would cost more than the page.
    const table = (value: string) =>
      `<table><tbody>${Array.from(
        { length: 301 },
        (_, i) =>
          `<tr><td>k${i}</td><td>${i === 300 ? value : `v${i}`}</td></tr>`,
      ).join('')}</tbody></table>`;
    const $ = cheerio.load(
      diffRenderedHtml(table('old'), table('new')),
      null,
      false,
    );
    expect($('table.mpe-diff-removed')).toHaveLength(1);
    expect($('table.mpe-diff-added')).toHaveLength(1);
    expect($('tr.mpe-diff-modified')).toHaveLength(0);
  });

  test('diffs a wide table as one block', () => {
    // 200 rows of 60 cells: within the bound of rows, beyond the bound of
    // cells. To pair two rows every cell of one is compared with a cell of
    // the other.
    const row = (value: string, i: number) =>
      `<tr>${Array.from(
        { length: 60 },
        (_, c) => `<td>${c === 59 ? value : `c${i}-${c}`}</td>`,
      ).join('')}</tr>`;
    const table = (value: string) =>
      `<table><tbody>${Array.from({ length: 200 }, (_, i) =>
        row(i === 199 ? value : `v${i}`, i),
      ).join('')}</tbody></table>`;
    const $ = cheerio.load(
      diffRenderedHtml(table('old'), table('new')),
      null,
      false,
    );
    expect($('table.mpe-diff-removed')).toHaveLength(1);
    expect($('tr.mpe-diff-modified')).toHaveLength(0);
  });

  test('keeps single-column table edits row-atomic while preserving unchanged rows', () => {
    const oldHtml =
      '<table><thead><tr><th>Item</th></tr></thead><tbody><tr><td>Keep</td></tr><tr><td>Old</td></tr></tbody></table>';
    const newHtml =
      '<table><thead><tr><th>Item</th></tr></thead><tbody><tr><td>Keep</td></tr><tr><td>New</td></tr></tbody></table>';

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    expect($('table.mpe-diff-modified')).toHaveLength(1);
    const bodyRows = $('tbody > tr');
    expect(bodyRows).toHaveLength(3);
    expect(bodyRows.eq(0).hasClass('mpe-diff-block')).toBe(false);
    expect(bodyRows.eq(1).hasClass('mpe-diff-removed')).toBe(true);
    expect(bodyRows.eq(1).text()).toBe('Old');
    expect(bodyRows.eq(2).hasClass('mpe-diff-added')).toBe(true);
    expect(bodyRows.eq(2).text()).toBe('New');
    expect($('tr.mpe-diff-modified')).toHaveLength(0);
  });

  test('enforces strict column-0 anchor on 2-column tables', () => {
    const oldHtml = [
      '<table><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody>',
      '<tr><td>timeout</td><td>30s</td></tr>',
      '<tr><td>Auth</td><td>Done</td></tr>',
      '<tr><td></td><td>old-blank-key</td></tr>',
      '</tbody></table>',
    ].join('\n');
    const newHtml = [
      '<table><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody>',
      '<tr><td>timeout</td><td>60s</td></tr>',
      '<tr><td>Billing</td><td>Done</td></tr>',
      '<tr><td></td><td>new-blank-key</td></tr>',
      '</tbody></table>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    expect($('table.mpe-diff-modified')).toHaveLength(1);

    // Row 1 ("timeout"): col 0 identical -> anchored cell-level diff in col 1.
    const modifiedRows = $('tbody > tr.mpe-diff-modified');
    expect(modifiedRows).toHaveLength(1);
    const cells = modifiedRows.eq(0).children('td');
    expect(cells.eq(0).text()).toBe('timeout');
    expect(cells.eq(0).hasClass('mpe-diff-modified')).toBe(false);
    expect(cells.eq(1).hasClass('mpe-diff-modified')).toBe(true);
    expect(cells.eq(1).find('.mpe-diff-cell-removed').text()).toBe('30s');
    expect(cells.eq(1).find('.mpe-diff-cell-added').text()).toBe('60s');

    // Row 2 ("Auth" -> "Billing" with shared "Done") and Row 3 (empty col 0):
    // must NOT anchor; stay red row + green row.
    expect($('tbody > tr.mpe-diff-removed')).toHaveLength(2);
    expect($('tbody > tr.mpe-diff-added')).toHaveLength(2);
  });

  test('applies >= 50% and col-0 anchoring boundaries on 3-column and 4-column tables', () => {
    const oldHtml = [
      '<table><thead><tr><th>ID</th><th>Role</th><th>City</th></tr></thead><tbody>',
      // 2/3 match with col 0 -> anchor (cell diff on City)
      '<tr><td>alice</td><td>Eng</td><td>NYC</td></tr>',
      // 1/3 match (< 50%) even though col 0 matches -> row-atomic
      '<tr><td>bob</td><td>Eng</td><td>NYC</td></tr>',
      // 2/3 match but col 0 changed -> row-atomic
      '<tr><td>carol</td><td>PM</td><td>SF</td></tr>',
      '</tbody></table>',
    ].join('\n');
    const newHtml = [
      '<table><thead><tr><th>ID</th><th>Role</th><th>City</th></tr></thead><tbody>',
      '<tr><td>alice</td><td>Eng</td><td>LA</td></tr>',
      '<tr><td>bob</td><td>Staff</td><td>Boston</td></tr>',
      '<tr><td>dave</td><td>PM</td><td>SF</td></tr>',
      '</tbody></table>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    expect($('table.mpe-diff-modified')).toHaveLength(1);

    // Only alice is cell-diffed.
    const modRows = $('tbody > tr.mpe-diff-modified');
    expect(modRows).toHaveLength(1);
    expect(modRows.eq(0).children('td').eq(0).text()).toBe('alice');
    expect(
      modRows.eq(0).children('td').eq(1).hasClass('mpe-diff-modified'),
    ).toBe(false);
    expect(
      modRows.eq(0).children('td').eq(2).find('.mpe-diff-cell-removed').text(),
    ).toBe('NYC');
    expect(
      modRows.eq(0).children('td').eq(2).find('.mpe-diff-cell-added').text(),
    ).toBe('LA');

    // bob (<50%) and carol->dave (col 0 changed) stay row-atomic.
    expect($('tbody > tr.mpe-diff-removed')).toHaveLength(2);
    expect($('tbody > tr.mpe-diff-added')).toHaveLength(2);

    // 4-column table: 2/4 (50%) with col 0 matching anchors; 1/4 does not.
    const old4 = [
      '<table><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead><tbody>',
      '<tr><td>r1</td><td>keep</td><td>old1</td><td>old2</td></tr>',
      '<tr><td>r2</td><td>x1</td><td>x2</td><td>x3</td></tr>',
      '</tbody></table>',
    ].join('\n');
    const new4 = [
      '<table><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead><tbody>',
      '<tr><td>r1</td><td>keep</td><td>new1</td><td>new2</td></tr>',
      '<tr><td>r2</td><td>y1</td><td>y2</td><td>y3</td></tr>',
      '</tbody></table>',
    ].join('\n');

    const $4 = cheerio.load(diffRenderedHtml(old4, new4), null, false);
    expect($4('tbody > tr.mpe-diff-modified')).toHaveLength(1);
    const r1Cells = $4('tbody > tr.mpe-diff-modified').eq(0).children('td');
    expect(r1Cells.eq(1).hasClass('mpe-diff-modified')).toBe(false);
    expect(r1Cells.eq(2).find('.mpe-diff-cell-removed').text()).toBe('old1');
    expect(r1Cells.eq(2).find('.mpe-diff-cell-added').text()).toBe('new1');
    expect(r1Cells.eq(3).find('.mpe-diff-cell-removed').text()).toBe('old2');
    expect(r1Cells.eq(3).find('.mpe-diff-cell-added').text()).toBe('new2');
    expect($4('tbody > tr.mpe-diff-removed')).toHaveLength(1);
    expect($4('tbody > tr.mpe-diff-added')).toHaveLength(1);
  });

  test('handles header edits, header-only tables, bare-tr tables, empty cells, and attr-only cell changes', () => {
    // Header cell edit anchored on col 0 + empty<->filled cell + align-only change.
    const oldHtml = [
      '<table>',
      '<thead><tr><th>Name</th><th>OldHeader</th></tr></thead>',
      '<tbody>',
      '<tr><td>row1</td><td></td></tr>',
      '<tr><td>row2</td><td>cleared</td></tr>',
      '<tr><td>row3</td><td style="text-align:left">same</td></tr>',
      '</tbody></table>',
    ].join('\n');
    const newHtml = [
      '<table>',
      '<thead><tr><th>Name</th><th>NewHeader</th></tr></thead>',
      '<tbody>',
      '<tr><td>row1</td><td>filled</td></tr>',
      '<tr><td>row2</td><td></td></tr>',
      '<tr><td>row3</td><td style="text-align:right">same</td></tr>',
      '</tbody></table>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    expect(
      $('thead tr.mpe-diff-modified th')
        .eq(1)
        .find('.mpe-diff-cell-removed')
        .text(),
    ).toBe('OldHeader');
    expect(
      $('thead tr.mpe-diff-modified th')
        .eq(1)
        .find('.mpe-diff-cell-added')
        .text(),
    ).toBe('NewHeader');

    const bodyRows = $('tbody > tr');
    // row1: empty -> filled emits only .mpe-diff-cell-added
    expect(bodyRows.eq(0).find('.mpe-diff-cell-removed')).toHaveLength(0);
    expect(bodyRows.eq(0).find('.mpe-diff-cell-added').text()).toBe('filled');
    // row2: cleared -> empty emits only .mpe-diff-cell-removed
    expect(bodyRows.eq(1).find('.mpe-diff-cell-removed').text()).toBe(
      'cleared',
    );
    expect(bodyRows.eq(1).find('.mpe-diff-cell-added')).toHaveLength(0);
    // row3: alignment-only change keeps modified cell without duplicating text
    expect(
      bodyRows.eq(2).children('td').eq(1).hasClass('mpe-diff-modified'),
    ).toBe(true);
    expect(bodyRows.eq(2).find('.mpe-diff-cell-removed')).toHaveLength(0);
    expect(bodyRows.eq(2).find('.mpe-diff-cell-added')).toHaveLength(0);
    expect(bodyRows.eq(2).children('td').eq(1).text()).toBe('same');

    // Header-only table adding first body row and deleting all body rows back.
    const headerOnly =
      '<table><thead><tr><th>A</th><th>B</th></tr></thead></table>';
    const withBody =
      '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>';

    const $addedBody = cheerio.load(
      diffRenderedHtml(headerOnly, withBody),
      null,
      false,
    );
    expect($addedBody('table.mpe-diff-modified')).toHaveLength(1);
    expect($addedBody('tbody > tr.mpe-diff-added')).toHaveLength(1);

    const $removedBody = cheerio.load(
      diffRenderedHtml(withBody, headerOnly),
      null,
      false,
    );
    expect($removedBody('table.mpe-diff-modified')).toHaveLength(1);
    expect($removedBody('tbody > tr.mpe-diff-removed')).toHaveLength(1);

    // Bare <tr> table (no thead/tbody).
    const bareOld = '<table><tr><td>k</td><td>1</td></tr></table>';
    const bareNew = '<table><tr><td>k</td><td>2</td></tr></table>';
    const $bare = cheerio.load(diffRenderedHtml(bareOld, bareNew), null, false);
    expect($bare('table.mpe-diff-modified')).toHaveLength(1);
    expect($bare('tr.mpe-diff-modified .mpe-diff-cell-removed').text()).toBe(
      '1',
    );
    expect($bare('tr.mpe-diff-modified .mpe-diff-cell-added').text()).toBe('2');
  });

  test('prepares removed subtrees inside modified table cells (SVG ids, HTML ids, MathJax, checkboxes)', () => {
    const oldHtml = [
      '<table><thead><tr><th>K</th><th>V</th></tr></thead><tbody>',
      '<tr><td>svg</td><td><span id="badge">old</span><svg id="icon"><defs><g id="p"></g></defs><use href="#p"></use></svg></td></tr>',
      '<tr><td>math</td><td><span class="mathjax-exps">$a + b$</span></td></tr>',
      '<tr><td>task</td><td><input class="task-list-item-checkbox" type="checkbox"> todo</td></tr>',
      '</tbody></table>',
    ].join('\n');
    const newHtml = [
      '<table><thead><tr><th>K</th><th>V</th></tr></thead><tbody>',
      '<tr><td>svg</td><td><span id="badge">new</span><svg id="icon"><defs><g id="p"></g></defs><use href="#p"></use></svg></td></tr>',
      '<tr><td>math</td><td><span class="mathjax-exps">$a + c$</span></td></tr>',
      '<tr><td>task</td><td><input class="task-list-item-checkbox" type="checkbox" checked=""> done</td></tr>',
      '</tbody></table>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);
    expect($('[id="badge"]')).toHaveLength(1);
    expect($('.mpe-diff-cell-removed span').attr('data-original-id')).toBe(
      'badge',
    );
    expect($('.mpe-diff-cell-removed svg').attr('id')).toBe(
      'mpe-diff-removed-icon',
    );
    expect($('.mpe-diff-cell-removed use').attr('href')).toBe(
      '#mpe-diff-removed-p',
    );
    expect($('.mpe-diff-cell-added svg').attr('id')).toBe('icon');

    expect($('.mpe-diff-cell-removed .mathjax-exps').text()).toBe('$a + b$');
    expect($('.mpe-diff-cell-added .mathjax-exps').text()).toBe('$a + c$');
    expect($('.mathjax-exps del, .mathjax-exps ins')).toHaveLength(0);

    expect(
      $('.mpe-diff-cell-removed input.task-list-item-checkbox').attr(
        'disabled',
      ),
    ).toBeDefined();
    expect(
      $('.mpe-diff-cell-added input.task-list-item-checkbox').attr('disabled'),
    ).toBeUndefined();
  });

  test('falls back to atomic table diff on column mismatch, spans, or non-standard structure', () => {
    const cases: Array<[string, string, string]> = [
      [
        'column count mismatch',
        '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
        '<table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody></table>',
      ],
      [
        'colspan > 1',
        '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td colspan="2">merged</td></tr></tbody></table>',
        '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
      ],
      [
        'rowspan > 1',
        '<table><tbody><tr><td rowspan="2">A</td><td>1</td></tr><tr><td>2</td></tr></tbody></table>',
        '<table><tbody><tr><td rowspan="2">A</td><td>1</td></tr><tr><td>3</td></tr></tbody></table>',
      ],
      [
        'tfoot present',
        '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody><tfoot><tr><td>t</td><td>1</td></tr></tfoot></table>',
        '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>3</td></tr></tbody><tfoot><tr><td>t</td><td>1</td></tr></tfoot></table>',
      ],
      [
        'caption present',
        '<table><caption>Cap</caption><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
        '<table><caption>Cap</caption><tbody><tr><td>1</td><td>3</td></tr></tbody></table>',
      ],
      [
        'irregular row lengths',
        '<table><tbody><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></tbody></table>',
        '<table><tbody><tr><td>1</td><td>2</td></tr><tr><td>4</td></tr></tbody></table>',
      ],
      [
        'mismatched thead presence',
        '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
        '<table><tbody><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>3</td></tr></tbody></table>',
      ],
    ];

    for (const [label, orig, mod] of cases) {
      const $ = cheerio.load(diffRenderedHtml(orig, mod), null, false);
      expect({
        label,
        removed: $('table.mpe-diff-removed').length,
        added: $('table.mpe-diff-added').length,
        modified: $('table.mpe-diff-modified').length,
      }).toEqual({ label, removed: 1, added: 1, modified: 0 });
    }
  });

  test('ignores shifted auto-generated heading ids when inserting a repeated section above', () => {
    const oldHtml = [
      '<h2 id="unreleased" data-source-line="4">[Unreleased]</h2>',
      '<h2 id="0951---2026-12-19" data-source-line="6">[0.9.51] - 2026-12-19</h2>',
      '<h3 id="features" data-source-line="8">Features</h3>',
      '<ul data-source-line="10"><li>Existing 0.9.51 feature</li></ul>',
      '<h2 id="0950---2026-12-01" data-source-line="12">[0.9.50] - 2026-12-01</h2>',
      '<h3 id="features-1" data-source-line="14">Features</h3>',
      '<ul data-source-line="16"><li>Existing 0.9.50 feature</li></ul>',
      '<blockquote><h3 id="features-2" data-source-line="18">Features</h3></blockquote>',
    ].join('\n');

    const newHtml = [
      '<h2 id="unreleased" data-source-line="4">[Unreleased]</h2>',
      '<h3 id="features" data-source-line="6">Features</h3>',
      '<ul data-source-line="8"><li>Brand new unreleased feature</li></ul>',
      '<h2 id="0951---2026-12-19" data-source-line="10">[0.9.51] - 2026-12-19</h2>',
      '<h3 id="features-1" data-source-line="12">Features</h3>',
      '<ul data-source-line="14"><li>Existing 0.9.51 feature</li></ul>',
      '<h2 id="0950---2026-12-01" data-source-line="16">[0.9.50] - 2026-12-01</h2>',
      '<h3 id="features-2" data-source-line="18">Features</h3>',
      '<ul data-source-line="20"><li>Existing 0.9.50 feature</li></ul>',
      '<blockquote><h3 id="features-3" data-source-line="22">Features</h3></blockquote>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);

    // Pure insertion: nothing should be marked removed or modified, and existing sections stay unchanged.
    expect($('.mpe-diff-removed')).toHaveLength(0);
    expect($('.mpe-diff-modified')).toHaveLength(0);
    expect($('h2.mpe-diff-added')).toHaveLength(0);
    expect($('blockquote.mpe-diff-added')).toHaveLength(0);
    expect($('h3.mpe-diff-added')).toHaveLength(1);
    expect($('h3.mpe-diff-added').attr('id')).toBe('features');
    expect($('ul.mpe-diff-added')).toHaveLength(1);
    expect($('ul.mpe-diff-added').text()).toContain(
      'Brand new unreleased feature',
    );

    // Live modified heading ids stay intact and unique in the rendered HTML.
    expect(
      $('h3')
        .map((_, el) => $(el).attr('id'))
        .get(),
    ).toEqual(['features', 'features-1', 'features-2', 'features-3']);
  });

  test('ignores shifted data-source-line embedded inside code-block data-info', () => {
    const oldHtml = [
      '<p data-source-line="1">Intro</p>',
      '<pre data-role="codeBlock" data-info="{data-source-line=&quot;3&quot;}" data-source-line="3" class="language-text"><code>hello</code></pre>',
      '<ul data-source-line="8"><li data-source-line="8"><p data-source-line="8">Item</p><pre data-role="codeBlock" data-info="ts {cmd=true data-source-line=&quot;10&quot;}" data-source-line="10" class="language-ts"><code>const x = 1;</code></pre></li></ul>',
    ].join('\n');

    const newHtml = [
      '<p data-source-line="1">Intro</p>',
      '<p data-source-line="3">Inserted paragraph</p>',
      '<pre data-role="codeBlock" data-info="{data-source-line=&quot;5&quot;}" data-source-line="5" class="language-text"><code>hello</code></pre>',
      '<ul data-source-line="10"><li data-source-line="10"><p data-source-line="10">Item</p><pre data-role="codeBlock" data-info="ts {cmd=true data-source-line=&quot;12&quot;}" data-source-line="12" class="language-ts"><code>const x = 1;</code></pre></li></ul>',
    ].join('\n');

    const $ = cheerio.load(diffRenderedHtml(oldHtml, newHtml), null, false);

    expect($('.mpe-diff-removed')).toHaveLength(0);
    expect($('.mpe-diff-modified')).toHaveLength(0);
    expect($('.mpe-diff-added')).toHaveLength(1);
    expect($('p.mpe-diff-added').text()).toBe('Inserted paragraph');
    // Emitted data-info on unchanged blocks preserves the modified document's line numbers.
    expect($('pre').first().attr('data-info')).toBe('{data-source-line="5"}');

    // Non-line changes inside data-info (e.g. fence options) still diff.
    const changedOpts = diffRenderedHtml(
      '<pre data-role="codeBlock" data-info="ts {highlight=1 data-source-line=&quot;3&quot;}" data-source-line="3" class="language-ts"><code>const x = 1;</code></pre>',
      '<pre data-role="codeBlock" data-info="ts {highlight=2 data-source-line=&quot;5&quot;}" data-source-line="5" class="language-ts"><code>const x = 1;</code></pre>',
    );
    const $changed = cheerio.load(changedOpts, null, false);
    expect($changed('pre.mpe-diff-removed')).toHaveLength(1);
    expect($changed('pre.mpe-diff-added')).toHaveLength(1);
  });
});
