import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as cheerio from 'cheerio';
import { Notebook } from '../src/notebook';

// LESS compilation is unrelated to policy transport; match other preview tests.
jest.mock('less', () => ({
  render: (
    _input: string,
    _options: unknown,
    callback: (error: unknown, output: { css: string }) => void,
  ) => callback(null, { css: '' }),
}));

describe('notebook host policy transport', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'crossnote-policy-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function createNotebook(additionalLinkSchemes: string[] = []) {
    return Notebook.init({
      notebookPath: directory,
      config: { markdownParser: 'markdown-it' },
      securityPolicy: { additionalLinkSchemes },
    });
  }

  test('rejects a sparse list at notebook creation', async () => {
    await expect(createNotebook(new Array<string>(1))).rejects.toThrow(
      TypeError,
    );
  });

  test.each(['vscode', 'VSCode', 'vscode-insiders', 'VSCode-Insiders'])(
    'rejects the reserved scheme %s at notebook creation',
    async (scheme) => {
      await expect(createNotebook(['zotero', scheme])).rejects.toThrow(
        TypeError,
      );
    },
  );

  test('preserves only the HTML anchor during server-side preview rendering', async () => {
    const href = 'web3://example/item';
    const markup = `<a href="${href}">HTML</a><svg><a href="${href}">SVG</a></svg>`;
    const engine = (await createNotebook(['web3'])).getNoteMarkdownEngine(
      path.join(directory, 'note.md'),
    );
    const { html } = await engine.parseMD(markup, {
      isForPreview: true,
      useRelativeFilePath: false,
      hideFrontMatter: false,
    });
    const $ = cheerio.load(html);
    expect($('a').first().attr('href')).toBe(href);
    expect($('svg a').attr('href')).toMatch(/^file:/);
  });

  test('applies the outer preview policy through nested note embeds', async () => {
    const href = 'zotero://select/items/ABC';
    const file = path.join(directory, 'note.md');
    fs.writeFileSync(file, 'Before ![[middle]] after.');
    fs.writeFileSync(path.join(directory, 'middle.md'), 'See ![[inner]].');
    fs.writeFileSync(path.join(directory, 'inner.md'), `[paper](${href})`);
    const engine = (await createNotebook(['zotero'])).getNoteMarkdownEngine(
      file,
    );
    const { html } = await engine.parseMD('', {
      isForPreview: true,
      useRelativeFilePath: false,
      hideFrontMatter: true,
    });
    const embedHref = (html: string) =>
      cheerio.load(html)('.wikilink-embed-content a').attr('href');
    expect(embedHref(html)).toBe(href);
    const baseline = (await createNotebook()).getNoteMarkdownEngine(file);
    const defaultHref = embedHref(await baseline.htmlExportDocument());
    expect(defaultHref).toMatch(/^file:/);
    expect(embedHref(await engine.htmlExportDocument())).toBe(defaultHref);
  });

  test('keeps approved external links intact in a local backlink snippet', async () => {
    const href = 'obsidian://open?file=Other.md';
    fs.writeFileSync(
      path.join(directory, 'source.md'),
      `[external](${href}) [local](target.md)`,
    );
    fs.writeFileSync(path.join(directory, 'target.md'), 'Target');
    const notebook = await createNotebook(['obsidian']);
    await notebook.refreshNotes({ dir: '.', includeSubdirectories: true });
    const refs = await notebook.getReferences('target.md', 'source.md');
    expect(refs).toHaveLength(1);
    const $ = cheerio.load(refs[0].html);
    expect($('a').first().attr('href')).toBe(href);
    expect(Object.keys(notebook.referenceMap.map).sort()).toEqual([
      'source.md',
      'target.md',
    ]);
  });

  test('serializes host policy separately from configuration and frontmatter', async () => {
    fs.mkdirSync(path.join(directory, '.crossnote'));
    fs.writeFileSync(
      path.join(directory, '.crossnote/config.js'),
      '({ securityPolicy: { additionalLinkSchemes: ["command"] } })',
    );
    const schemes = ['Zotero'];
    const notebook = await Notebook.init({
      notebookPath: directory,
      config: { markdownParser: 'markdown-it' },
      securityPolicy: { additionalLinkSchemes: schemes },
    });
    schemes.push('obsidian');
    const untrustedConfig = {
      securityPolicy: { additionalLinkSchemes: ['command'] },
      additionalLinkSchemes: ['command'],
      markdownParser: 'markdown-it' as const,
    };
    notebook.updateConfig(untrustedConfig);
    const engine = notebook.getNoteMarkdownEngine(
      path.join(directory, 'note.md'),
    );
    const html = await engine.generateHTMLTemplateForPreview({
      inputString:
        '---\nsecurityPolicy:\n  additionalLinkSchemes: [command]\n---\n[paper](zotero://select/items/ABC)',
      config: untrustedConfig,
      vscodePreviewPanel: null,
    });
    const $ = cheerio.load(html);
    const rendered = await engine.parseMD(
      '[paper](zotero://select/items/ABC)',
      {
        isForPreview: true,
        useRelativeFilePath: false,
        hideFrontMatter: false,
      },
    );
    expect(rendered.html).toContain('href="zotero://select/items/ABC"');
    expect(
      JSON.parse($('#crossnote-data').attr('data-security-policy')!),
    ).toEqual({ additionalLinkSchemes: ['zotero'] });
    expect(notebook.securityPolicy.additionalLinkSchemes).toEqual(['zotero']);
    const other = await Notebook.init({
      notebookPath: directory,
      config: untrustedConfig,
    });
    expect(other.securityPolicy.additionalLinkSchemes).toEqual([]);
  });
});
