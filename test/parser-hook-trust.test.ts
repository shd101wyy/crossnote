import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { Notebook } from '../src/notebook';

jest.mock('less', () => ({
  render: (
    _input: string,
    _options: unknown,
    callback: (error: unknown, output: { css: string } | undefined) => void,
  ) => {
    callback(null, { css: '' });
  },
}));

/**
 * The `onDidParseMarkdown` of a notebook's `parser.js` runs on the page after
 * the sanitizer had it, so what the hook added came out as it was written: a
 * handler and a script that the same note could not have had (the preview of
 * VS Code is covered by its own sanitizing; an export is not). The hook is
 * the notebook's own — a workspace's among them — so what it adds is read and
 * sanitized again, as markup built outside the page is.
 */
describe('what the onDidParseMarkdown of parser.js adds', () => {
  track();

  async function render(parserJs: string, markdown: string) {
    const tmpDir = mkdirSync({ prefix: 'xnote-parser-hook-' });
    fs.mkdirSync(path.join(tmpDir, '.crossnote'));
    fs.writeFileSync(path.join(tmpDir, '.crossnote', 'parser.js'), parserJs);
    const filePath = path.join(tmpDir, 'note.md');
    fs.writeFileSync(filePath, markdown);
    const notebook = await Notebook.init({
      notebookPath: tmpDir,
      config: { markdownYoBinaryPath: '', previewTheme: 'github-light.css' },
    });
    const engine = notebook.getNoteMarkdownEngine(filePath);
    const { html } = await engine.parseMD(fs.readFileSync(filePath, 'utf8'), {
      useRelativeFilePath: false,
      isForPreview: true,
      hideFrontMatter: false,
    });
    return html;
  }

  const ADDED =
    '<p class="added">added by the hook</p><img src=x onerror="1"><script>1</script>';

  test('is sanitized: what the note itself could not have, the hook cannot add', async () => {
    const html = await render(
      `({
        onDidParseMarkdown: async function (html) {
          return html + '${ADDED}';
        },
      })`,
      '# Hello\n',
    );

    expect(html).toContain('<p class="added">added by the hook</p>');
    expect(html).not.toMatch(/onerror|<script/);
  });

  test('leaves a presentation as it was, but for what it added', async () => {
    const html = await render(
      `({
        onDidParseMarkdown: async function (html) {
          return html + '${ADDED}';
        },
      })`,
      '<!-- slide data-background-image="a.png" -->\n\n# One\n\n<!-- slide -->\n\n- two\n',
    );

    expect(html).toContain('<section');
    // the background of a slide, as the engine resolves it to a file
    expect(html).toMatch(/data-background-image="[^"]*\/a\.png"/);
    expect(html).toContain('<p class="added">added by the hook</p>');
    expect(html).not.toMatch(/onerror|<script/);
  });

  test('an export is written from the sanitized page', async () => {
    const tmpDir = mkdirSync({ prefix: 'xnote-parser-hook-' });
    fs.mkdirSync(path.join(tmpDir, '.crossnote'));
    fs.writeFileSync(
      path.join(tmpDir, '.crossnote', 'parser.js'),
      `({
        onDidParseMarkdown: async function (html) {
          return html + '${ADDED}';
        },
      })`,
    );
    const filePath = path.join(tmpDir, 'note.md');
    fs.writeFileSync(filePath, '# Hello\n');
    const notebook = await Notebook.init({
      notebookPath: tmpDir,
      config: { markdownYoBinaryPath: '', previewTheme: 'github-light.css' },
    });
    const engine = notebook.getNoteMarkdownEngine(filePath);

    await engine.htmlExport({});

    const exported = fs.readFileSync(path.join(tmpDir, 'note.html'), 'utf8');
    expect(exported).toContain('added by the hook');
    expect(exported).not.toMatch(/onerror|1<\/script>/);
  });
});
