import * as cheerio from 'cheerio';
import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import {
  MarkdownEngine,
  MarkdownEngineRenderOption,
} from '../src/markdown-engine';
import { Notebook, NotebookConfig } from '../src/notebook';
import {
  LONG_MUTATION,
  MUTATIONS,
  readAgain,
} from './fixtures/mutating-markup';

track();

const DEFAULT_OPTIONS: MarkdownEngineRenderOption = {
  isForPreview: true,
  useRelativeFilePath: false,
  hideFrontMatter: false,
};

async function createEngine(
  diskContent: string,
  {
    config = {},
    trusted = true,
  }: { config?: Partial<NotebookConfig>; trusted?: boolean } = {},
) {
  const tmpDir = mkdirSync({ prefix: 'xnote-parse-diff-' });
  const filePath = path.join(tmpDir, 'note.md');
  fs.writeFileSync(filePath, diskContent);
  const notebook = await Notebook.init({
    notebookPath: tmpDir,
    trusted,
    config: {
      markdownParser: 'markdown-it',
      markdownYoBinaryPath: '',
      ...config,
    },
  });
  const engine = new MarkdownEngine({ notebook, filePath });
  return { tmpDir, filePath, notebook, engine };
}

describe('MarkdownEngine.parseDiffMD', () => {
  test('renders inline prose, list, code, table, and math diffs with modified metadata', async () => {
    const oldMd = [
      '---',
      'title: Old Title',
      '---',
      '# Old Heading',
      '',
      'Summary paragraph with legacy wording.',
      '',
      '- Keep item',
      '- Drop item',
      '',
      '```ts',
      'const version = 1;',
      '```',
      '',
      '| Col | Val |',
      '| --- | --- |',
      '| a   | 1   |',
      '',
      '$$a^2 + b^2 = c^2$$',
      '',
    ].join('\n');

    const newMd = [
      '---',
      'title: New Title',
      '---',
      '# New Heading',
      '',
      'Summary paragraph with modern wording.',
      '',
      'Added paragraph.',
      '',
      '- Keep item',
      '- Added item',
      '',
      '```ts',
      'const version = 2;',
      '```',
      '',
      '| Col | Val |',
      '| --- | --- |',
      '| a   | 2   |',
      '',
      '$$a^2 + b^2 = c^2$$',
      '',
    ].join('\n');

    const { engine } = await createEngine(newMd);
    const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);

    // Metadata reflects the modified document, not original.
    expect(result.markdown).toBe(newMd);
    expect(result.yamlConfig['title']).toBe('New Title');
    expect(result.tocHTML).toContain('New Heading');
    expect(result.tocHTML).not.toContain('Old Heading');

    // Inline word diff in modified prose.
    expect($('p.mpe-diff-modified del.mpe-diff-del').text()).toContain(
      'legacy',
    );
    expect($('p.mpe-diff-modified ins.mpe-diff-ins').text()).toContain(
      'modern',
    );

    // Added paragraph & list item alignment.
    expect($('p.mpe-diff-added').text()).toContain('Added paragraph.');
    expect($('li.mpe-diff-removed').text()).toContain('Drop item');
    expect($('li.mpe-diff-removed').attr('data-diff-side')).toBe('original');
    expect($('li.mpe-diff-removed').attr('data-source-line')).toBeUndefined();
    expect($('li.mpe-diff-added').text()).toContain('Added item');

    // Atomic code block stays paired removed + added; same-column table diffs
    // in place with col-0-anchored cell diff (`a`: `1` -> `2`).
    expect($('pre.mpe-diff-removed')).toHaveLength(1);
    expect($('pre.mpe-diff-added')).toHaveLength(1);
    expect($('table.mpe-diff-modified')).toHaveLength(1);
    expect($('table.mpe-diff-removed')).toHaveLength(0);
    expect($('table.mpe-diff-added')).toHaveLength(0);
    expect($('table tr.mpe-diff-modified')).toHaveLength(1);
    expect($('table .mpe-diff-cell-removed').text()).toBe('1');
    expect($('table .mpe-diff-cell-added').text()).toBe('2');

    // Unchanged trailing KaTeX math stays unmarked.
    expect($('.katex-display').length).toBeGreaterThanOrEqual(1);
    expect($('.mpe-diff-removed .katex-display')).toHaveLength(0);
  });

  test('keeps MathJax .mathjax-exps atomic through parseDiffMD', async () => {
    const { engine } = await createEngine('$$a + c$$\n', {
      config: { mathRenderingOption: 'MathJax' },
    });

    const result = await engine.parseDiffMD(
      'Formula $a + b$ done.\n\n$$x + y$$\n',
      'Formula $a + c$ done.\n\n$$x + z$$\n',
      DEFAULT_OPTIONS,
    );
    const $ = cheerio.load(result.html, null, false);

    expect($('.mathjax-exps del, .mathjax-exps ins')).toHaveLength(0);
    expect($('p.mpe-diff-removed .mathjax-exps').text()).toContain('a + b');
    expect($('p.mpe-diff-added .mathjax-exps').text()).toContain('a + c');
  });

  test('returns clean HTML without diff markers when both sides are identical', async () => {
    const md = '# Same\n\nIdentical paragraph.\n';
    const { engine } = await createEngine(md);

    const result = await engine.parseDiffMD(md, md, DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);

    expect($('.mpe-diff-block')).toHaveLength(0);
    expect($('del.mpe-diff-del, ins.mpe-diff-ins')).toHaveLength(0);
    expect($('h1').text().trim()).toBe('Same');
  });

  test('handles empty originalMarkdown (new file) without falling back to disk', async () => {
    const diskSentinel = '# Disk Sentinel Content\n\nShould never appear.\n';
    const newMd = '# Brand New File\n\nFresh content.\n';
    const { engine } = await createEngine(diskSentinel);

    const result = await engine.parseDiffMD('', newMd, DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);

    expect(result.html).not.toContain('Disk Sentinel Content');
    expect($('.mpe-diff-removed')).toHaveLength(0);
    expect($('h1.mpe-diff-added').text().trim()).toBe('Brand New File');
    expect($('p.mpe-diff-added').text()).toBe('Fresh content.');
    expect(result.tocHTML).toContain('Brand New File');
  });

  test('handles empty modifiedMarkdown (deleted/emptied file) without falling back to disk', async () => {
    const diskSentinel = '# Disk Sentinel Content\n\nShould never appear.\n';
    const oldMd = '# Removed File\n\nOld content.\n';
    const { engine } = await createEngine(diskSentinel);

    const result = await engine.parseDiffMD(oldMd, '', DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);

    expect(result.html).not.toContain('Disk Sentinel Content');
    expect($('.mpe-diff-added')).toHaveLength(0);
    expect($('h1.mpe-diff-removed').text().trim()).toBe('Removed File');
    expect($('h1.mpe-diff-removed').attr('data-diff-side')).toBe('original');
    expect($('h1.mpe-diff-removed').attr('data-source-line')).toBeUndefined();
    expect($('p.mpe-diff-removed').text()).toBe('Old content.');
    expect(result.markdown).toBe('');
    expect(result.tocHTML).toBe('');
    expect(result.yamlConfig).toEqual({});
    expect(result.JSAndCssFiles).toEqual([]);
  });

  test('handles both sides empty cleanly', async () => {
    const { engine } = await createEngine('# Disk Sentinel\n');

    const result = await engine.parseDiffMD('', '', DEFAULT_OPTIONS);
    expect(result).toEqual({
      html: '',
      markdown: '',
      tocHTML: '',
      yamlConfig: {},
      JSAndCssFiles: [],
    });
  });

  test('does not trigger export_on_save from originalMarkdown', async () => {
    const oldMd = [
      '---',
      'export_on_save:',
      '  html: true',
      '---',
      '# Old',
      '',
    ].join('\n');
    const newMd = '# New\n';
    const { tmpDir, engine } = await createEngine(newMd);

    await engine.parseDiffMD(oldMd, newMd, {
      ...DEFAULT_OPTIONS,
      triggeredBySave: true,
    });

    // Give any fire-and-forget export a tick if it were erroneously scheduled.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fs.existsSync(path.join(tmpDir, 'note.html'))).toBe(false);
  });

  test('isolates originalMarkdown code chunks so they do not leak into modified state', async () => {
    const oldMd = '```bash {cmd=true id="old-only-chunk"}\necho old\n```\n';
    const newMd = '# Clean Modified\n\nNo code chunks here.\n';
    const { engine } = await createEngine(newMd, {
      config: { enableScriptExecution: true },
    });

    const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);
    expect(
      $('.code-chunk.mpe-diff-removed').attr('data-original-chunk-id'),
    ).toBe('old-only-chunk');
    expect($('.code-chunk.mpe-diff-removed').attr('data-id')).toBeUndefined();
    expect(
      $('.code-chunk.mpe-diff-removed .code-chunk-btn-group'),
    ).toHaveLength(0);
    // If `old-only-chunk` had leaked into `codeChunksData`, running it with
    // script execution enabled would execute `echo old` instead of returning ''.
    const chunkResult = await engine.runCodeChunk('old-only-chunk');
    expect(chunkResult).toBe('');
  });

  test('does not execute run_on_save code chunks from originalMarkdown', async () => {
    const oldMd = [
      '```javascript {cmd="node.vm" run_on_save=true id="old-run"}',
      '() => "ran-old" + "-chunk"',
      '```',
      '',
    ].join('\n');
    const newMd = '# Modified Without Chunks\n';
    const { engine } = await createEngine(newMd, {
      config: { enableScriptExecution: true },
    });

    const diffResult = await engine.parseDiffMD(oldMd, newMd, {
      ...DEFAULT_OPTIONS,
      triggeredBySave: true,
    });
    expect(diffResult.html).not.toContain('ran-old-chunk');

    // Positive control: plain parseMD with the same options executes the chunk.
    const controlResult = await engine.parseMD(oldMd, {
      ...DEFAULT_OPTIONS,
      triggeredBySave: true,
    });
    expect(controlResult.html).toContain('ran-old-chunk');
  });

  test('deduplicates heading ids and disarms removed code chunks and task checkboxes end to end', async () => {
    const oldMd = [
      '## Setup',
      '',
      '```bash {cmd=true id="demo"}',
      'echo old',
      '```',
      '',
      '- [ ] Removed task',
      '- [ ] Kept task',
      '',
    ].join('\n');
    const newMd = [
      '### Setup',
      '',
      '```bash {cmd=true id="demo"}',
      'echo new',
      '```',
      '',
      '- [ ] Kept task',
      '- [x] Added task',
      '',
    ].join('\n');

    const { engine } = await createEngine(newMd);
    const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);

    // Only the live added heading keeps id="setup".
    expect($('[id="setup"]')).toHaveLength(1);
    expect($('h3.mpe-diff-added').attr('id')).toBe('setup');
    expect($('h2.mpe-diff-removed').attr('id')).toBeUndefined();
    expect($('h2.mpe-diff-removed').attr('data-original-id')).toBe('setup');

    // Only the live added code chunk keeps data-id="demo" and run buttons.
    expect($('.code-chunk[data-id="demo"]')).toHaveLength(1);
    expect($('.code-chunk.mpe-diff-added').attr('data-id')).toBe('demo');
    expect($('.code-chunk.mpe-diff-added .code-chunk-btn-group')).toHaveLength(
      1,
    );
    expect($('.code-chunk.mpe-diff-removed').attr('data-id')).toBeUndefined();
    expect(
      $('.code-chunk.mpe-diff-removed').attr('data-original-chunk-id'),
    ).toBe('demo');
    expect(
      $('.code-chunk.mpe-diff-removed .code-chunk-btn-group'),
    ).toHaveLength(0);

    // Removed task checkbox is disabled; added task checkbox remains enabled.
    expect(
      $('li.mpe-diff-removed input.task-list-item-checkbox').attr('disabled'),
    ).toBeDefined();
    expect(
      $('li.mpe-diff-added input.task-list-item-checkbox').attr('disabled'),
    ).toBeUndefined();
  });

  test('leaves the ids of an SVG to the added copy once sanitized, the removed one keeping references of its own', async () => {
    const logo = (width: number): string =>
      [
        '<svg id="logo">',
        `<style>#logo { fill: url(#paint) }</style>`,
        `<defs><linearGradient id="paint"></linearGradient></defs>`,
        `<g id="shape" fill="url(#paint)"><rect width="${width}"></rect></g>`,
        '<use href="#shape"></use>',
        '</svg>',
        '',
      ].join('\n');

    const { engine } = await createEngine(`# Title\n\n${logo(40)}`);
    const result = await engine.parseDiffMD(
      `# Title\n\n${logo(10)}`,
      `# Title\n\n${logo(40)}`,
      DEFAULT_OPTIONS,
    );
    const $ = cheerio.load(result.html, null, false);

    // Each id names the added copy alone.
    expect($('[id="logo"], [id="paint"], [id="shape"]')).toHaveLength(3);
    expect(
      $('[id="logo"], [id="paint"], [id="shape"]').is(
        '.mpe-diff-added, .mpe-diff-added *',
      ),
    ).toBe(true);
    expect($('svg.mpe-diff-added style').text()).toBe(
      '#logo { fill: url(#paint) }',
    );

    // The removed copy keeps ids of its own through the sanitizer.
    const removed = $('svg.mpe-diff-removed');
    expect(removed.find('style').text()).toBe(
      '#mpe-diff-removed-logo { fill: url(#mpe-diff-removed-paint) }',
    );
    expect(removed.find('g').attr('fill')).toBe('url(#mpe-diff-removed-paint)');
    expect(removed.find('use').attr('href')).toBe('#mpe-diff-removed-shape');
  });

  describe('presentation mode fallback (currently out of scope for inline diffs)', () => {
    const deckOld =
      '<!-- slide -->\n# Slide 1\n\nOld text.\n\n<!-- slide -->\n## Slide 2\n';
    const deckNew =
      '<!-- slide -->\n# Slide 1\n\nNew text.\n\n<!-- slide -->\n## Slide 2\n';
    const normalDoc = '# Normal Doc\n\nJust a regular paragraph.\n';

    test('falls back to modified presentation when both sides are presentations (changed or identical)', async () => {
      const { engine } = await createEngine(deckNew);

      const changed = await engine.parseDiffMD(
        deckOld,
        deckNew,
        DEFAULT_OPTIONS,
      );
      expect(changed.diffFallbackReason).toBe('presentation');
      expect(changed.yamlConfig['isPresentationMode']).toBe(true);
      const $changed = cheerio.load(changed.html, null, false);
      expect($changed('.reveal')).toHaveLength(1);
      expect($changed('.mpe-diff-block')).toHaveLength(0);
      expect(changed.html).toContain('New text.');
      expect(changed.html).not.toContain('Old text.');

      const identical = await engine.parseDiffMD(
        deckNew,
        deckNew,
        DEFAULT_OPTIONS,
      );
      expect(identical.diffFallbackReason).toBe('presentation');
      expect(identical.yamlConfig['isPresentationMode']).toBe(true);
      const $identical = cheerio.load(identical.html, null, false);
      expect($identical('.reveal')).toHaveLength(1);
    });

    test('falls back to modified presentation when slide markers are added', async () => {
      const { engine } = await createEngine(deckNew);

      const result = await engine.parseDiffMD(
        normalDoc,
        deckNew,
        DEFAULT_OPTIONS,
      );
      expect(result.diffFallbackReason).toBe('presentation');
      expect(result.yamlConfig['isPresentationMode']).toBe(true);
      const $ = cheerio.load(result.html, null, false);
      expect($('.reveal')).toHaveLength(1);
      expect($('.mpe-diff-block')).toHaveLength(0);
      expect(result.html).not.toContain('Just a regular paragraph.');
    });

    test('falls back to modified normal document when slide markers are removed', async () => {
      const { engine } = await createEngine(normalDoc);

      const result = await engine.parseDiffMD(
        deckOld,
        normalDoc,
        DEFAULT_OPTIONS,
      );
      expect(result.diffFallbackReason).toBe('presentation');
      expect(result.yamlConfig['isPresentationMode']).toBeFalsy();
      const $ = cheerio.load(result.html, null, false);
      expect($('.reveal')).toHaveLength(0);
      expect($('.mpe-diff-block')).toHaveLength(0);
      expect($('h1').text().trim()).toBe('Normal Doc');
    });
  });

  describe('post-pass sanitization and mXSS invariants', () => {
    const block = (markup: string) => `<div>\n${markup}\n</div>\n`;

    test.each([...MUTATIONS, LONG_MUTATION])(
      'has no event handler once read again when payload is in modified: %s',
      async (markup) => {
        const { engine } = await createEngine('# Safe\n');
        const result = await engine.parseDiffMD(
          '# Baseline\n\nSafe text.\n',
          `# Baseline\n\n${block(markup)}`,
          DEFAULT_OPTIONS,
        );
        expect(readAgain(result.html)).toEqual([]);
      },
    );

    test.each([...MUTATIONS, LONG_MUTATION])(
      'has no event handler once read again when payload is in original: %s',
      async (markup) => {
        const { engine } = await createEngine('# Safe\n');
        const result = await engine.parseDiffMD(
          `# Baseline\n\n${block(markup)}`,
          '# Baseline\n\nSafe text.\n',
          DEFAULT_OPTIONS,
        );
        expect(readAgain(result.html)).toEqual([]);
      },
    );

    test('keeps escaped markup-looking prose safely escaped through inline diffing', async () => {
      const { engine } = await createEngine('');
      const oldMd =
        'Check literal &lt;img src=x onerror=alert(1)&gt; old value.\n';
      const newMd =
        'Check literal &lt;img src=x onerror=alert(1)&gt; new value.\n';

      const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
      expect(readAgain(result.html)).toEqual([]);
      const $ = cheerio.load(result.html, null, false);
      expect($('img')).toHaveLength(0);
      expect($('p.mpe-diff-modified del.mpe-diff-del').text()).toBe('old');
      expect($('p.mpe-diff-modified ins.mpe-diff-ins').text()).toBe('new');
      expect($('p.mpe-diff-modified').text()).toContain(
        '<img src=x onerror=alert(1)>',
      );
    });
  });

  test('enforces untrusted notebook invariants on both original and modified sides', async () => {
    const outsideDir = mkdirSync({ prefix: 'xnote-outside-' });
    const secretFile = path.join(outsideDir, 'secret.md');
    fs.writeFileSync(secretFile, 'TOP_SECRET_OUTSIDE_CONTENT');
    const outsideImg = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(outsideImg, 'png');

    const { tmpDir, engine } = await createEngine('# Untrusted\n', {
      trusted: false,
    });

    const relSecret = path.relative(tmpDir, secretFile);
    const relImg = path.relative(tmpDir, outsideImg);
    const oldMd = `@import "${relSecret}"\n\n<iframe src="file://${outsideImg}"></iframe>\n`;
    const newMd = `# Untrusted\n\n![secret](${relImg})\n`;

    const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    expect(result.html).not.toContain('TOP_SECRET_OUTSIDE_CONTENT');
    expect(result.html).not.toContain(outsideImg);
    const $ = cheerio.load(result.html, null, false);
    expect($('iframe').attr('src')).toBeUndefined();
    expect($('img').attr('src')).toBeUndefined();
  });

  test('integrates with generateHTMLTemplateForPreview via parsedOutput and config.isDiff', async () => {
    const diskSentinel = '# Disk Sentinel Should Not Be Re-Parsed\n';
    const oldMd = '# Doc\n\nThis paragraph has original wording.\n';
    const newMd = '# Doc\n\nThis paragraph has updated wording.\n';
    const { engine } = await createEngine(diskSentinel);

    const diffOutput = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    const template = await engine.generateHTMLTemplateForPreview({
      parsedOutput: diffOutput,
      config: { isDiff: true },
      vscodePreviewPanel: null,
    });

    const $ = cheerio.load(template);
    const configAttr = $('#crossnote-data').attr('data-config') ?? '{}';
    const parsedConfig = JSON.parse(configAttr) as { isDiff?: boolean };
    expect(parsedConfig.isDiff).toBe(true);

    const bodyHtml = $('body').attr('data-html') ?? '';
    expect(bodyHtml).toContain('mpe-diff-modified');
    expect(bodyHtml).not.toContain('Disk Sentinel');
    expect(template).toContain('preview.css');
  });

  test('scales cleanly on large documents (1,000 blocks)', async () => {
    const count = 1000;
    const oldMd = Array.from(
      { length: count },
      (_, i) => `Paragraph ${i} with baseline text.`,
    ).join('\n\n');
    const newMd = Array.from({ length: count }, (_, i) =>
      i % 20 === 0
        ? `Paragraph ${i} with updated text.`
        : `Paragraph ${i} with baseline text.`,
    ).join('\n\n');

    const { engine } = await createEngine(newMd);
    const started = Date.now();
    const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(10_000);
    const $ = cheerio.load(result.html, null, false);
    expect($('p.mpe-diff-modified')).toHaveLength(count / 20);
  });

  test('diffs same-column Markdown tables row/cell-wise and falls back to atomic on column mismatch or spans', async () => {
    const oldMd = [
      '| Name | Role | Status |',
      '| --- | --- | --- |',
      '| Alice | Eng | Draft |',
      '| Bob | Eng | Draft |',
      '| Carol | PM | Done |',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
    ].join('\n');

    const newMd = [
      '| Name | Role | Status |',
      '| --- | --- | --- |',
      '| Alice | Eng | Done |',
      '| Bob | Staff | Shipped |',
      '| Dave | PM | Done |',
      '| Eve | QA | New |',
      '',
      '| A | B | C |',
      '| --- | --- | --- |',
      '| 1 | 2 | 3 |',
      '',
    ].join('\n');

    const { engine } = await createEngine(newMd);
    const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);

    // First table (3 columns on both sides) diffs in place.
    const modifiedTable = $('table.mpe-diff-modified');
    expect(modifiedTable).toHaveLength(1);
    // Alice: col 0 + Role match (2/3 >= 50%) -> cell diff on Status only.
    const modRows = modifiedTable.find('tbody > tr.mpe-diff-modified');
    expect(modRows).toHaveLength(1);
    expect(modRows.find('.mpe-diff-cell-removed').text()).toBe('Draft');
    expect(modRows.find('.mpe-diff-cell-added').text()).toBe('Done');
    // Bob (<50% match), Carol->Dave (col 0 changed), and added Eve stay row-atomic.
    expect(modifiedTable.find('tbody > tr.mpe-diff-removed')).toHaveLength(2);
    expect(modifiedTable.find('tbody > tr.mpe-diff-added')).toHaveLength(3);

    // Second table (2 columns -> 3 columns) falls back to atomic.
    expect($('table.mpe-diff-removed')).toHaveLength(1);
    expect($('table.mpe-diff-added')).toHaveLength(1);
  });

  test('treats inserting a repeated changelog section under Unreleased as an addition only', async () => {
    const oldMd = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '## [0.9.51] - 2026-12-19',
      '',
      '### Features',
      '',
      '- Existing 0.9.51 feature.',
      '',
      '## [0.9.50] - 2026-12-01',
      '',
      '### Bug fixes',
      '',
      '- Item with code example:',
      '',
      '  ```text',
      '  unchanged code block',
      '  ```',
      '',
      '## [0.9.49] - 2026-11-01',
      '',
      '### Features',
      '',
      '- Existing 0.9.49 feature.',
      '',
    ].join('\n');

    const newMd = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Features',
      '',
      '- Brand new unreleased feature.',
      '',
      '## [0.9.51] - 2026-12-19',
      '',
      '### Features',
      '',
      '- Existing 0.9.51 feature.',
      '',
      '## [0.9.50] - 2026-12-01',
      '',
      '### Bug fixes',
      '',
      '- Item with code example:',
      '',
      '  ```text',
      '  unchanged code block',
      '  ```',
      '',
      '## [0.9.49] - 2026-11-01',
      '',
      '### Features',
      '',
      '- Existing 0.9.49 feature.',
      '',
    ].join('\n');

    const { engine } = await createEngine(newMd);
    const result = await engine.parseDiffMD(oldMd, newMd, DEFAULT_OPTIONS);
    const $ = cheerio.load(result.html, null, false);

    // Pure green-only addition: neither 0.9.51, later repeated headings, nor
    // unchanged fenced code blocks below should be marked removed/modified.
    expect($('.mpe-diff-removed')).toHaveLength(0);
    expect($('.mpe-diff-modified')).toHaveLength(0);
    expect($('h2.mpe-diff-added')).toHaveLength(0);
    expect($('h3.mpe-diff-added')).toHaveLength(1);
    expect($('ul.mpe-diff-added')).toHaveLength(1);
    expect($('ul.mpe-diff-added').text()).toContain(
      'Brand new unreleased feature.',
    );

    // Deduplicated anchor ids on the modified document remain unique.
    expect(
      $('h3')
        .map((_, el) => $(el).attr('id'))
        .get(),
    ).toEqual(['features', 'features-1', 'bug-fixes', 'features-2']);
  });
});
