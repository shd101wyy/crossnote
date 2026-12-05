import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { absoluteImportPath } from '../src/markdown-engine/transformer';
import { Notebook } from '../src/notebook/index';
import { WebviewConfig } from '../src/notebook/types';

describe('absoluteImportPath', () => {
  test('Windows drive and UNC paths are used as written', () => {
    for (const target of [
      'C:/folder/my-style.less',
      'C:\\folder\\my-style.less',
      '\\\\server\\share\\my-style.less',
    ]) {
      expect(absoluteImportPath(target, path.win32)).toBe(target);
    }
  });

  test('a leading slash still means the project root', () => {
    expect(absoluteImportPath('/styles/x.less', path.win32)).toBeNull();
    expect(absoluteImportPath('/styles/x.less', path.posix)).toBeNull();
  });

  test('relative targets are left to the normal resolution', () => {
    expect(absoluteImportPath('styles/x.less', path.win32)).toBeNull();
    expect(absoluteImportPath('C:/x.less', path.posix)).toBeNull();
    expect(absoluteImportPath('https://example.com/x.less')).toBeNull();
  });

  test('file URLs resolve to the file they name', () => {
    const file = path.join(os.tmpdir(), 'dir with space', 'x.less');
    expect(absoluteImportPath(pathToFileURL(file).href)).toBe(file);
  });
});

describe('importing files by absolute location (vscode-mpe#2349)', () => {
  let tmp: string;
  let notebookDir: string;
  let outside: string;
  let nb: Notebook;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'import-absolute-'));
    notebookDir = path.join(tmp, 'notebook');
    outside = path.join(tmp, 'shared styles');
    fs.mkdirSync(path.join(notebookDir, 'styles'), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'notes.txt'), 'shared notes text\n');
    fs.writeFileSync(path.join(outside, 'part.md'), 'Shared part body.\n');
    fs.writeFileSync(path.join(outside, 'tool.js'), 'window.importedTool = 1;');
    fs.writeFileSync(
      path.join(outside, 'shared.less'),
      '.from-outside { color: tomato; }\n',
    );
    fs.writeFileSync(
      path.join(notebookDir, 'styles', 'local.txt'),
      'project root text\n',
    );
    nb = await Notebook.init({
      notebookPath: notebookDir,
      config: { markdownParser: 'markdown-it' },
    });
  });

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function render(markdown: string) {
    fs.writeFileSync(path.join(notebookDir, 'a.md'), markdown);
    const engine = nb.getNoteMarkdownEngine(path.join(notebookDir, 'a.md'));
    const { html } = await engine.parseMD(markdown, {
      useRelativeFilePath: false,
      isForPreview: true,
      hideFrontMatter: false,
      fileDirectoryPath: notebookDir,
    });
    return html;
  }

  const fileUrl = (name: string) =>
    pathToFileURL(path.join(outside, name)).href;

  test('a file:// import of another file type is shown as code', async () => {
    const html = await render(`@import "${fileUrl('notes.txt')}"\n`);
    expect(html).toContain('shared notes text');
    expect(html).not.toContain('ENOENT');
  });

  test('a file:// import of a .less file is compiled', async () => {
    const html = await render(`@import "${fileUrl('shared.less')}"\n`);
    expect(html).toContain('.from-outside');
    expect(html).toContain('color: tomato');
    expect(html).not.toContain('Failed to compile');
  });

  test('a file:// markdown import is included', async () => {
    const html = await render(`@import "${fileUrl('part.md')}"\n`);
    expect(html).toContain('Shared part body.');
  });

  test('a leading slash still imports from the project root', async () => {
    const html = await render('@import "/styles/local.txt"\n');
    expect(html).toContain('project root text');
  });

  test('a file:// .js import still emits no script, even with scripts enabled', async () => {
    fs.writeFileSync(path.join(notebookDir, 'local.js'), 'window.local = 1;');
    // @import js reaches the script gate only with script execution on
    // (parseMD clears JSAndCssFiles otherwise), as in preview-scripts-gate.
    nb.config.enableScriptExecution = true;
    nb.previewScriptsEnabled = true;
    try {
      const preview = async (markdown: string) => {
        fs.writeFileSync(path.join(notebookDir, 'a.md'), markdown);
        const engine = nb.getNoteMarkdownEngine(path.join(notebookDir, 'a.md'));
        return engine.generateHTMLTemplateForPreview({
          inputString: markdown,
          config: nb.config as WebviewConfig,
          vscodePreviewPanel: null,
        });
      };
      // Control: a notebook-local script is emitted when scripts are enabled.
      expect(await preview('@import "local.js"\n')).toMatch(
        /<script[^>]*src="[^"]*local\.js"/,
      );
      const html = await preview(`@import "${fileUrl('tool.js')}"\n`);
      expect(html).not.toMatch(/<script[^>]*src="[^"]*tool\.js"/);
      expect(html).not.toContain('importedTool');
    } finally {
      nb.previewScriptsEnabled = false;
      nb.config.enableScriptExecution = false;
    }
  });

  test('a UNC .js import still emits no script, even with scripts enabled', async () => {
    // A UNC path (\\server\share\tool.js) does not match the URL-scheme
    // or drive-letter heuristics the .js gate checks explicitly; it must be
    // rejected by the notebook-containment backstop instead. On non-Windows
    // platforms absoluteImportPath leaves it to wikilink resolution, and the
    // containment check drops it the same way, so the guard holds everywhere.
    nb.config.enableScriptExecution = true;
    nb.previewScriptsEnabled = true;
    try {
      fs.writeFileSync(path.join(notebookDir, 'a.md'), '');
      const engine = nb.getNoteMarkdownEngine(path.join(notebookDir, 'a.md'));
      const html = await engine.generateHTMLTemplateForPreview({
        inputString: `@import "${String.raw`\\server\share\tool.js`}"\n`,
        config: nb.config as WebviewConfig,
        vscodePreviewPanel: null,
      });
      expect(html).not.toMatch(/<script[^>]*src="[^"]*(tool\.js|share)/);
    } finally {
      nb.previewScriptsEnabled = false;
      nb.config.enableScriptExecution = false;
    }
  });
});
