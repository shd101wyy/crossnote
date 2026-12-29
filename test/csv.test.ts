import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as cheerio from 'cheerio';
import { renderCsv } from '../src/renderers/csv';
import { Notebook } from '../src/notebook/index';

const parseOpts = {
  useRelativeFilePath: false,
  isForPreview: true,
  hideFrontMatter: false,
};

describe('renderCsv', () => {
  test('uses the first row as the header', () => {
    const $ = cheerio.load(renderCsv('name,age\nAli,30\nSara,25'));
    expect(
      $('thead th')
        .map((_, el) => $(el).text())
        .get(),
    ).toEqual(['name', 'age']);
    expect($('tbody tr').length).toBe(2);
    expect($('tbody tr').first().find('td').last().text()).toBe('30');
  });

  test('keeps commas inside quoted cells', () => {
    const $ = cheerio.load(renderCsv('city,note\nLahore,"big, busy"'));
    expect($('tbody td').last().text()).toBe('big, busy');
  });

  test('renders a single-column csv', () => {
    const $ = cheerio.load(renderCsv('name\nAli\nSara'));
    expect($('th').text()).toBe('name');
    expect($('tbody td').length).toBe(2);
  });

  test('escapes html in cells', () => {
    const $ = cheerio.load(renderCsv('a\n<img src=x onerror=alert(1)>'));
    expect($('img').length).toBe(0);
    expect($('td').text()).toBe('<img src=x onerror=alert(1)>');
  });

  test('throws on malformed csv', () => {
    expect(() => renderCsv('a,b\n1,"unterminated')).toThrow(/CSV parse error/);
  });

  // A quoted column with no delimiter: papaparse before 5.7.1 searched from
  // every row to the end of the file for a delimiter, so the time grew with
  // the square of the file — 4.2 s for these rows on 5.5.3, 0.1 s on 5.7.2
  // (CVE-2026-127056). Same spirit as test/page-markers.test.ts (#620).
  test('parses a quoted column with no delimiter in time that grows with its size', () => {
    const rows = 200_000;
    const csv = Array.from({ length: rows }, (_, i) => `"row ${i}"`).join('\n');
    const started = process.hrtime.bigint();
    const html = renderCsv(csv);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    expect(html.match(/<tr>/g)?.length).toBe(rows);
    expect(ms).toBeLessThan(2000);
  }, 20_000);
});

describe('```csv fenced block', () => {
  let notebook: Notebook;
  const render = async (markdown: string) => {
    const engine = notebook.getNoteMarkdownEngine(
      path.resolve(__dirname, './markdown/test-files/test-csv.md'),
    );
    const { html } = await engine.parseMD(markdown, parseOpts);
    return cheerio.load(html);
  };

  beforeAll(async () => {
    notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: { markdownParser: 'markdown-it' },
    });
  });

  test('renders as a table and hides the source', async () => {
    const $ = await render(['```csv', 'name,age', 'Ali,30', '```'].join('\n'));
    expect($('table th').first().text()).toBe('name');
    expect($('table td').first().text()).toBe('Ali');
    expect($('pre').length).toBe(0);
  });

  test('code_block=true keeps the source instead', async () => {
    const $ = await render(
      ['```csv {code_block=true}', 'name,age', 'Ali,30', '```'].join('\n'),
    );
    expect($('table').length).toBe(0);
    expect($('pre').text()).toContain('name,age');
  });

  test('shows the parse error for malformed csv', async () => {
    const $ = await render(['```csv', 'a,b', '1,"oops', '```'].join('\n'));
    expect($('table').length).toBe(0);
    expect($('pre').text()).toContain('CSV parse error');
  });
});

describe('@import of a csv file', () => {
  let directory: string;
  let notebook: Notebook;
  const render = async (file: string, content: string) => {
    fs.writeFileSync(path.join(directory, file), content);
    const engine = notebook.getNoteMarkdownEngine(
      path.join(directory, 'note.md'),
    );
    const { html } = await engine.parseMD(`@import "${file}"`, parseOpts);
    return cheerio.load(html);
  };

  beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'crossnote-csv-'));
    fs.writeFileSync(path.join(directory, 'note.md'), '');
    notebook = await Notebook.init({ notebookPath: directory, config: {} });
  });

  afterAll(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test('renders a single-column file', async () => {
    const $ = await render('one.csv', 'name\nAli\nSara\n');
    expect($('table th').text()).toBe('name');
    expect($('table td').length).toBe(2);
    expect($('pre').length).toBe(0);
  });

  test('shows the parse error for a malformed file', async () => {
    const $ = await render('bad.csv', 'a,b\n1,"oops\n');
    expect($('table').length).toBe(0);
    expect($('pre').text()).toContain('CSV parse error: Quoted field');
  });
});
