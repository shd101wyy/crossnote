import {
  mkdirSync as mkdirDirectory,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { Notebook } from '../src/notebook/index';

// `less` does not load under jest as it does in the engine; give back what
// it is given, so a test can tell the `style.less` that was read.
jest.mock('less', () => ({
  render: (
    input: string,
    _options: unknown,
    callback: (error: null, output: { css: string }) => void,
  ) => callback(null, { css: input }),
}));

/**
 * A host that knows the user does not vouch for the files of a notebook — VS
 * Code for a workspace in Restricted Mode — passes `trusted: false` to
 * `Notebook.init`. None of the notebook's own `.crossnote` directory is loaded
 * then, and a note of it imports nothing from outside the notebook: both
 * would be the repository's to decide otherwise.
 */

/** A marker no note writes, so a test can tell what came from the repository. */
const FROM_THE_REPOSITORY = 'WRITTEN_BY_THE_REPOSITORY';

/**
 * A notebook directory whose `.crossnote` directory holds each of the four
 * files crossnote reads there, each leaving `FROM_THE_REPOSITORY` where it
 * takes effect, and one note.
 */
function makeRepository(): string {
  const tmpDir = mkdirSync({ prefix: 'xnote-untrusted-' });
  const configDir = path.join(tmpDir, '.crossnote');
  mkdirDirectory(configDir);
  writeFileSync(
    path.join(configDir, 'config.js'),
    `({ enableExtendedTableSyntax: true })`,
  );
  writeFileSync(
    path.join(configDir, 'parser.js'),
    `({
      onWillParseMarkdown: async function(markdown) {
        return markdown + '\\n\\n${FROM_THE_REPOSITORY}\\n';
      },
    })`,
  );
  writeFileSync(
    path.join(configDir, 'style.less'),
    `.${FROM_THE_REPOSITORY} { color: red; }`,
  );
  writeFileSync(
    path.join(configDir, 'head.html'),
    `<meta name="x" content="${FROM_THE_REPOSITORY}">`,
  );
  writeFileSync(path.join(tmpDir, 'note.md'), '# Hello\n');
  return tmpDir;
}

/** Open the notebook and render its note. */
async function openNotebook(tmpDir: string, trusted?: boolean) {
  const notebook = await Notebook.init({
    notebookPath: tmpDir,
    config: { printBackground: true },
    ...(trusted === undefined ? {} : { trusted }),
  });
  const html = (
    await notebook
      .getNoteMarkdownEngine(path.join(tmpDir, 'note.md'))
      .parseMD('# Hello\n', {
        useRelativeFilePath: false,
        isForPreview: true,
        hideFrontMatter: false,
      })
  ).html;
  return { notebook, html };
}

describe('a notebook the user does not vouch for', () => {
  track();

  describe('loads none of its own .crossnote directory', () => {
    it('loads it as before while the notebook is trusted', async () => {
      const { notebook, html } = await openNotebook(makeRepository());

      expect(notebook.trusted).toBe(true);
      expect(notebook.config.enableExtendedTableSyntax).toBe(true);
      expect(notebook.config.globalCss).toContain(FROM_THE_REPOSITORY);
      expect(notebook.config.includeInHeader).toContain(FROM_THE_REPOSITORY);
      expect(html).toContain(FROM_THE_REPOSITORY);
    });

    it('takes the default everywhere the repository had a say', async () => {
      const { notebook, html } = await openNotebook(makeRepository(), false);

      expect(notebook.trusted).toBe(false);
      expect(notebook.config.enableExtendedTableSyntax).toBe(false);
      expect(notebook.config.globalCss).toBe('');
      expect(notebook.config.includeInHeader).toBe('');
      expect(html).not.toContain(FROM_THE_REPOSITORY);
    });

    it('keeps the configuration the host passes', async () => {
      const { notebook } = await openNotebook(makeRepository(), false);

      expect(notebook.config.printBackground).toBe(true);
    });

    it('writes no template into the directory', async () => {
      const tmpDir = mkdirSync({ prefix: 'xnote-untrusted-' });
      const configDir = path.join(tmpDir, '.crossnote');
      mkdirDirectory(configDir);
      writeFileSync(path.join(configDir, 'style.less'), 'body { color: red; }');
      writeFileSync(path.join(tmpDir, 'note.md'), '# Hello\n');

      // While the notebook is trusted, crossnote writes the templates of the
      // three files that are missing.
      await openNotebook(tmpDir);
      expect(readdirSync(configDir).sort()).toEqual([
        'config.js',
        'head.html',
        'parser.js',
        'style.less',
      ]);

      for (const file of ['config.js', 'head.html', 'parser.js']) {
        rmSync(path.join(configDir, file));
      }
      await openNotebook(tmpDir, false);
      expect(readdirSync(configDir)).toEqual(['style.less']);
    });
  });
});
