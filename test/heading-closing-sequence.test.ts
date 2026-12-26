import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as cheerio from 'cheerio';
import { Notebook } from '../src/notebook/index';
import type { MarkdownParser } from '../src/notebook/types';

/**
 * `## Usage ##` is the heading "Usage": the `##` at its end closes the heading
 * (https://spec.commonmark.org/0.31.2/#atx-headings). The transformer writes
 * the attributes of the heading after it, so it has to take the closing `##`
 * off the line: the parser would find text after them and show them.
 */
describe.each<MarkdownParser>(['markdown-it', 'markdown-yo'])(
  'the closing sequence of a heading (%s)',
  (markdownParser) => {
    let tmp: string;
    let notebook: Notebook;

    const parse = async (markdown: string) => {
      const engine = notebook.getNoteMarkdownEngine(path.join(tmp, 'note.md'));
      const output = await engine.parseMD(markdown, {
        useRelativeFilePath: false,
        isForPreview: true,
        hideFrontMatter: false,
      });
      return { ...output, $: cheerio.load(output.html) };
    };

    beforeAll(async () => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'heading-closing-'));
      fs.writeFileSync(
        path.join(tmp, 'guide.md'),
        '# Guide #\n\nintro\n\n## Usage ##\n\nrun it\n\n## Next ##\n\nmore\n',
      );
      notebook = await Notebook.init({
        notebookPath: tmp,
        config: { markdownParser },
      });
    });

    afterAll(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    it.each([
      ['## Usage ##', 'Usage', 'usage'],
      ['# Usage ########', 'Usage', 'usage'],
      ['## Usage ##  \t', 'Usage', 'usage'],
      ['## Usage\t##', 'Usage', 'usage'],
      ['## Usage ## {#how .lead}', 'Usage', 'how'],
      ['## Usage {#how .lead} ##', 'Usage', 'how'],
      ['> ## Usage ##', 'Usage', 'usage'],
    ])('is not shown: %j', async (markdown, text, id) => {
      const { $ } = await parse(markdown);
      expect($('h1, h2').text().trim()).toBe(text);
      expect($('h1, h2').attr('id')).toBe(id);
    });

    it.each([
      ['# C#', 'C#'],
      ['# Usage \\##', 'Usage ##'],
      ['# Usage ## now', 'Usage ## now'],
      ['# Usage ## `x`', 'Usage ## x'],
    ])('is not taken for one: %j', async (markdown, text) => {
      const { $ } = await parse(markdown);
      expect($('h1').text().trim()).toBe(text);
    });

    it('leaves an empty heading empty', async () => {
      const { $ } = await parse('### ###');
      expect($('h3')).toHaveLength(1);
      expect($('h3').text().trim()).toBe('');
    });

    it('is not in the table of contents, and the links to the headings work', async () => {
      const { $, tocHTML } = await parse(
        '[TOC]\n\n[see](#usage)\n\n# Title #\n\n## Usage ##\n\n## Usage ##\n',
      );
      const toc = cheerio.load(tocHTML);
      expect(
        toc('a')
          .toArray()
          .map((a) => [toc(a).text().trim(), toc(a).attr('href')]),
      ).toEqual([
        ['Title', '#title'],
        ['Usage', '#usage'],
        ['Usage', '#usage-1'],
      ]);
      expect($('h2#usage')).toHaveLength(1);
      expect($('h2#usage-1')).toHaveLength(1);
    });

    it.each([
      '@import "guide.md#usage"',
      '![[guide#Usage]]',
      'see ![[guide#Usage]] here',
    ])(
      'does not keep a section of a file from being shown: %s',
      async (markdown) => {
        const { $ } = await parse(markdown);
        const text = $('body').text();
        expect(text).toContain('run it');
        expect(text).not.toContain('intro');
        expect(text).not.toContain('more');
      },
    );
  },
);
