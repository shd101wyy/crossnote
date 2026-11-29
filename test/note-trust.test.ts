import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { MarkdownEngine } from '../src/markdown-engine';
import { Notebook } from '../src/notebook';
import { NotebookConfig } from '../src/notebook/types';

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
 * A note may run a program only when `enableScriptExecution` is on, as a code
 * chunk may (#642): its `pandoc_args` and the pandoc export a save starts
 * hand its words to pandoc, which runs the program a `--filter`, a
 * `--pdf-engine` or a defaults file names. Each is shown with the switch off
 * and on. The `pandocArguments` of the notebook are given to pandoc as
 * before. That a note chooses no file to write is with the exports, in the
 * tests of `chrome-export` and of `ebook-export`.
 */
describe('whether a note may run a program (#642)', () => {
  track();

  /**
   * `pandocRender` is private; cast to it so that the arguments the engine
   * hands pandoc can be read without running pandoc.
   */
  function spyOnPandocRender(engine: MarkdownEngine) {
    return jest
      .spyOn(
        engine as unknown as {
          pandocRender: (text: string, args: string[]) => Promise<string>;
        },
        'pandocRender',
      )
      .mockResolvedValue('');
  }

  async function parseWithPandoc(
    config: Partial<NotebookConfig>,
    frontMatter: string,
  ) {
    const tmpDir = mkdirSync({ prefix: 'xnote-pandoc-args-' });
    const filePath = path.join(tmpDir, 'note.md');
    fs.writeFileSync(filePath, `---\n${frontMatter}---\n\n# Hello\n`);
    const notebook = await Notebook.init({
      notebookPath: tmpDir,
      config: {
        markdownParser: 'pandoc',
        markdownYoBinaryPath: '',
        pandocArguments: ['--shift-heading-level-by=1'],
        ...config,
      },
    });
    const engine = notebook.getNoteMarkdownEngine(filePath);
    const pandocRender = spyOnPandocRender(engine);
    await engine.parseMD(fs.readFileSync(filePath, 'utf8'), {
      useRelativeFilePath: false,
      isForPreview: true,
      hideFrontMatter: false,
    });
    return pandocRender;
  }

  describe('the `pandoc_args` of a note', () => {
    const frontMatter = 'pandoc_args:\n  - --filter\n  - ./filter.sh\n';

    test('are not given to pandoc while enableScriptExecution is off', async () => {
      const pandocRender = await parseWithPandoc({}, frontMatter);

      expect(pandocRender).toHaveBeenCalledTimes(1);
      expect(pandocRender.mock.calls[0][1]).toEqual([
        '--shift-heading-level-by=1',
      ]);
    });

    test('follow the arguments of the notebook with enableScriptExecution on', async () => {
      const pandocRender = await parseWithPandoc(
        { enableScriptExecution: true },
        frontMatter,
      );

      expect(pandocRender).toHaveBeenCalledTimes(1);
      expect(pandocRender.mock.calls[0][1]).toEqual([
        '--shift-heading-level-by=1',
        '--filter',
        './filter.sh',
      ]);
    });

    test('that are not a list are given as none', async () => {
      const pandocRender = await parseWithPandoc(
        { enableScriptExecution: true },
        'pandoc_args: --filter\n',
      );

      expect(pandocRender).toHaveBeenCalledTimes(1);
      expect(pandocRender.mock.calls[0][1]).toEqual([
        '--shift-heading-level-by=1',
      ]);
    });
  });

  /**
   * With the real pandoc: a filter named by a note runs only with
   * `enableScriptExecution` on. Skipped where there is no pandoc or no shell
   * to run, as the other suites that run pandoc are.
   */
  describe('a filter named by a note', () => {
    const hasPandoc = (() => {
      try {
        execFileSync('pandoc', ['--version'], { stdio: 'ignore' });
        return process.platform !== 'win32';
      } catch {
        return false;
      }
    })();

    async function parseWithFilter(enableScriptExecution: boolean) {
      const tmpDir = mkdirSync({ prefix: 'xnote-pandoc-filter-' });
      const filePath = path.join(tmpDir, 'note.md');
      fs.writeFileSync(
        filePath,
        '---\npandoc_args:\n  - --filter\n  - ./filter.sh\n---\n\n# Hello\n',
      );
      const filterPath = path.join(tmpDir, 'filter.sh');
      fs.writeFileSync(filterPath, '#!/bin/sh\ntouch filter-ran.txt\ncat\n', {
        mode: 0o755,
      });
      const notebook = await Notebook.init({
        notebookPath: tmpDir,
        config: {
          markdownParser: 'pandoc',
          markdownYoBinaryPath: '',
          enableScriptExecution,
        },
      });
      const engine = notebook.getNoteMarkdownEngine(filePath);
      const { html } = await engine.parseMD(fs.readFileSync(filePath, 'utf8'), {
        useRelativeFilePath: false,
        isForPreview: true,
        hideFrontMatter: false,
      });
      return {
        html,
        ran: () => fs.existsSync(path.join(tmpDir, 'filter-ran.txt')),
      };
    }

    (hasPandoc ? test : test.skip)(
      'does not run while enableScriptExecution is off',
      async () => {
        const { html, ran } = await parseWithFilter(false);

        expect(html).toContain('<h1'); // pandoc rendered the note
        expect(ran()).toBe(false);
      },
    );

    (hasPandoc ? test : test.skip)(
      'runs with enableScriptExecution on',
      async () => {
        const { ran } = await parseWithFilter(true);

        expect(ran()).toBe(true);
      },
    );
  });

  describe('an export begun by a save', () => {
    /**
     * A note that exports on save what `exportOnSave` (the front matter of
     * `export_on_save`) says. `parse()` is what a host does when the note is
     * saved. The exports are replaced by spies: what is started is the
     * question, not what they do.
     */
    async function savedNote(
      exportOnSave: string,
      config: Partial<NotebookConfig>,
    ) {
      const tmpDir = mkdirSync({ prefix: 'xnote-export-on-save-' });
      const filePath = path.join(tmpDir, 'note.md');
      fs.writeFileSync(
        filePath,
        `---\nexport_on_save:\n${exportOnSave}---\n\n# Hello\n`,
      );
      const notebook = await Notebook.init({
        notebookPath: tmpDir,
        config: {
          markdownParser: 'markdown-it',
          markdownYoBinaryPath: '',
          ...config,
        },
      });
      const engine = new MarkdownEngine({ notebook, filePath });
      const pandoc = jest.spyOn(engine, 'pandocExport').mockResolvedValue('');
      const html = jest.spyOn(engine, 'htmlExport').mockResolvedValue('');
      await engine.parseMD(fs.readFileSync(filePath, 'utf8'), {
        isForPreview: true,
        useRelativeFilePath: false,
        hideFrontMatter: false,
        triggeredBySave: true,
      });
      return { filePath, pandoc, html };
    }

    describe('the pandoc export', () => {
      test('is not started while enableScriptExecution is off; a warning says so, and the other exporters are', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          const { pandoc, html } = await savedNote(
            '  pandoc: true\n  html: true\n',
            {},
          );

          expect(pandoc).not.toHaveBeenCalled();
          expect(html).toHaveBeenCalledTimes(1);
          expect(warn).toHaveBeenCalledTimes(1);
          expect(warn.mock.calls[0][0]).toMatch(
            /^\[crossnote\] the pandoc export of .* on save was not started: .*enableScriptExecution\.$/,
          );
        } finally {
          warn.mockRestore();
        }
      });

      test('is started with enableScriptExecution on', async () => {
        const { pandoc, html } = await savedNote(
          '  pandoc: true\n  html: true\n',
          { enableScriptExecution: true },
        );

        expect(pandoc).toHaveBeenCalledTimes(1);
        expect(pandoc).toHaveBeenCalledWith({ openFileAfterGeneration: false });
        expect(html).toHaveBeenCalledTimes(1);
      });
    });

    test.each([
      ['false', 'false'],
      ['nothing', ''],
    ])('does not start an exporter that is set to %s', async (_, value) => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { pandoc, html } = await savedNote(
          `  html: ${value}\n  pandoc: ${value}\n`,
          // With the switch on the pandoc export is not held back by it: only
          // the value of the entry keeps it from starting.
          { enableScriptExecution: true },
        );

        expect(pandoc).not.toHaveBeenCalled();
        expect(html).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });
  });
});
