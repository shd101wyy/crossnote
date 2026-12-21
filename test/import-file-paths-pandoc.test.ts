import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { MarkdownEngine } from '../src/markdown-engine';
import { Notebook } from '../src/notebook';

/**
 * The pandoc export and the markdown export read the lines of an imported
 * file in the page (`import-file-paths.test.ts` has the others). Pandoc
 * resolves an image from the directory it runs in, the directory of the note,
 * so the paths of the file are made paths from the root of the project before
 * its lines are inlined, and then paths from the note, as any path from the
 * root of the project is (vscode-mpe#2538).
 */

/** The markdown the last `pandoc` was handed. */
let mockGivenToPandoc: string | undefined;

jest.mock('child_process', () => ({
  execFile: jest.fn(
    (
      _file: string,
      _args: string[],
      _options: unknown,
      callback: (error: null) => void,
    ) => {
      setImmediate(() => callback(null));
      return {
        stdin: {
          end(input: string) {
            mockGivenToPandoc = input;
          },
        },
      };
    },
  ),
}));

describe('the markdown a pandoc export gives for a note that imports a file', () => {
  track();

  test('the paths of the file are paths from the note', async () => {
    const tmp = mkdirSync({ prefix: 'xnote-import-paths-pandoc-' });
    const docs = path.join(tmp, 'docs');
    fs.mkdirSync(path.join(docs, 'sub'), { recursive: true });
    fs.writeFileSync(
      path.join(docs, 'sub', 'a.md'),
      [
        '![](img/x.png)',
        '',
        'Text ![inline](img/y.png) end [a link](other.md).',
        '',
        '<img src="img/z.png" alt="raw">',
        '',
      ].join('\n'),
    );
    const filePath = path.join(docs, 'index.md');
    fs.writeFileSync(
      filePath,
      '---\noutput: word_document\n---\n\nBefore.\n\n@import "sub/a.md"\n\nAfter ![page](img/main.png).\n',
    );
    const notebook = await Notebook.init({
      notebookPath: tmp,
      config: { markdownYoBinaryPath: '' },
    });
    const engine = new MarkdownEngine({ notebook, filePath });
    mockGivenToPandoc = undefined;
    await engine.pandocExport();

    expect(mockGivenToPandoc).toBeDefined();
    // The spaces a line of the document ends with are not what this is about.
    const given = mockGivenToPandoc!
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n');
    expect(given).toContain('![](sub/img/x.png )');
    expect(given).toContain(
      '![inline](sub/img/y.png ) end [a link](sub/other.md )',
    );
    expect(given).toContain('<img src="sub/img/z.png" alt="raw">');
    expect(given).toContain('![page](img/main.png )');
  });
});
