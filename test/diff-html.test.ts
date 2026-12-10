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

  test('relocates HTML id attributes on removed blocks without touching SVG or MathML internal ids', () => {
    const oldHtml = [
      '<h2 id="setup" data-source-line="0">Setup</h2>',
      '<div id="note-box"><p id="inner-note">Old note</p></div>',
      '<svg id="svg-root"><defs><g id="skin"></g></defs><use href="#skin"></use></svg>',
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

    // SVG internal ids remain intact so <use href="#skin"> keeps working.
    expect($('svg.mpe-diff-removed').attr('id')).toBe('svg-root');
    expect($('svg.mpe-diff-removed g').attr('id')).toBe('skin');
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
});
