import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Notebook } from '../src/notebook';

describe('a [[wikilink]] in an imported file', () => {
  let notebookPath: string;
  let notebook: Notebook;

  beforeEach(async () => {
    notebookPath = await fs.mkdtemp(
      path.join(os.tmpdir(), 'crossnote-imported-wikilink-'),
    );
    await fs.mkdir(path.join(notebookPath, 'docs', 'sub', 'deep'), {
      recursive: true,
    });
    await fs.writeFile(path.join(notebookPath, 'docs', 'other.md'), '# Root\n');
    await fs.writeFile(
      path.join(notebookPath, 'docs', 'sub', 'other.md'),
      '# Sub\n',
    );
    await fs.writeFile(
      path.join(notebookPath, 'docs', 'sub', 'deep', 'target.md'),
      '# Deep\n',
    );
    await fs.writeFile(
      path.join(notebookPath, 'docs', 'sub', 'a.md'),
      '[[other]] [[deep/target]] [[#Links]]\n',
    );
    await fs.writeFile(
      path.join(notebookPath, 'docs', 'index.md'),
      '# Index\n\n## Links\n\n@import "sub/a.md"\n',
    );
    notebook = await Notebook.init({
      notebookPath,
      config: {
        markdownParser: 'markdown-it',
        enableWikiLinkSyntax: true,
        wikiLinkResolution: 'relative',
      },
    });
    await notebook.refreshNotes({ dir: '.', includeSubdirectories: true });
  });

  afterEach(async () => {
    await fs.rm(notebookPath, { recursive: true, force: true });
  });

  it('resolves file wikilinks from the imported file directory and keeps self-links on the page', async () => {
    const content = await fs.readFile(
      path.join(notebookPath, 'docs', 'index.md'),
      'utf8',
    );
    const { html } = await notebook
      .getNoteMarkdownEngine('docs/index.md')
      .parseMD(content, {
        useRelativeFilePath: false,
        isForPreview: false,
        hideFrontMatter: true,
      });

    expect(html).toContain('docs/sub/other.md');
    expect(html).toContain('docs/sub/deep/target.md');
    expect(html).toContain('docs/index.md#Links');
    expect(html).not.toContain('href="/docs/other.md"');
    expect(html).not.toContain('href="/docs/deep/target.md"');
  });
});
