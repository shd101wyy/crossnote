import { createServer } from 'http';
import {
  mkdirSync as mkdirDirectory,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { processGraphs } from '../src/converters/process-graphs';
import { Notebook } from '../src/notebook/index';
import { WebviewConfig } from '../src/notebook/types';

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

    it('does not read the directory when the host grants trust later', async () => {
      // VS Code grants trust to a workspace without restarting its
      // extensions. The host hands the directory over in `updateConfig`.
      const { notebook } = await openNotebook(makeRepository(), false);
      notebook.trusted = true;

      expect(notebook.trusted).toBe(true);
      expect(notebook.config.enableExtendedTableSyntax).toBe(false);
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

/** What the file next to the notebook holds. */
const OUTSIDE = 'WRITTEN_OUTSIDE_THE_NOTEBOOK';

/**
 * A notebook that has a file above it, outside it, a file of its own, and a
 * note. `config` is what the host passes.
 */
async function makeRepositoryWithAFileOutside(
  trusted?: boolean,
  config: Record<string, unknown> = {},
) {
  const tmpDir = mkdirSync({ prefix: 'xnote-untrusted-' });
  const repository = path.join(tmpDir, 'repository');
  mkdirDirectory(repository);
  const outside = path.join(tmpDir, 'outside.txt');
  writeFileSync(outside, `${OUTSIDE}\nsecond line\n`);
  writeFileSync(path.join(repository, 'part.md'), 'A part of the notebook.\n');
  const notebook = await Notebook.init({
    notebookPath: repository,
    config,
    ...(trusted === undefined ? {} : { trusted }),
  });
  /** Render `markdown`; `runAllCodeChunks` is what a save asks for. */
  const render = async (markdown: string, runAllCodeChunks = false) =>
    (
      await notebook
        .getNoteMarkdownEngine(path.join(repository, 'note.md'))
        .parseMD(markdown, {
          useRelativeFilePath: false,
          isForPreview: true,
          hideFrontMatter: false,
          runAllCodeChunks,
        })
    ).html;
  return { tmpDir, repository, outside, notebook, render };
}

describe('a notebook the user does not vouch for', () => {
  track();

  describe('imports nothing from outside the notebook', () => {
    it('imports from outside while the notebook is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside();

      const html = await render('@import "../outside.txt";\n');

      expect(html).toContain(OUTSIDE);
    });

    it('embeds from outside in a line of text while the notebook is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside();

      const html = await render('See ![[../outside.txt]] here.\n');

      expect(html).toContain(OUTSIDE);
    });

    it.each([
      ['a path above the notebook', '@import "../outside.txt";\n'],
      ['a file:// address', '@import "file://OUTSIDE";\n'],
      ['an embed on a line of its own', '![[../outside.txt]]\n'],
      ['an embed in a line of text', 'See ![[../outside.txt]] here.\n'],
      [
        'a file made a diagram of',
        '@import "../outside.txt" {as="plantuml"}\n',
      ],
    ])('does not import by %s', async (_name, markdown) => {
      const { outside, render } = await makeRepositoryWithAFileOutside(false);

      const html = await render(markdown.replace('OUTSIDE', outside));

      expect(html).not.toContain(OUTSIDE);
      expect(html).toContain('outside this notebook, which is not trusted');
    });

    it('does not link an image outside the notebook it is asked to import', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const html = await render('@import "../outside.png";\n');

      expect(html).not.toMatch(/<img[^>]*outside\.png/);
      expect(html).toContain('outside this notebook, which is not trusted');
    });

    it('does not follow a link that leads out of the notebook', async () => {
      if (process.platform === 'win32') {
        return;
      }
      const { repository, render } =
        await makeRepositoryWithAFileOutside(false);
      symlinkSync(
        path.join('..', 'outside.txt'),
        path.join(repository, 'link.md'),
      );

      const html = await render('@import "link.md";\n');

      expect(html).not.toContain(OUTSIDE);
      expect(html).toContain('outside this notebook, which is not trusted');
    });

    it('sends nothing of it to the server a diagram goes to', async () => {
      const received: string[] = [];
      const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
          received.push(body);
          response.writeHead(500).end();
        });
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('no port for the server of the test');
      }
      try {
        const { render } = await makeRepositoryWithAFileOutside(false, {
          plantumlServer: `http://127.0.0.1:${address.port}/plantuml`,
        });

        await render('@import "../outside.txt" {as="plantuml"}\n');

        expect(received).toEqual([]);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    });

    it('imports from outside again when the host grants trust later', async () => {
      // VS Code grants trust to a workspace without restarting its
      // extensions, so the notebook stays open and is told.
      const { notebook, render } = await makeRepositoryWithAFileOutside(false);
      notebook.trusted = true;

      const html = await render('@import "../outside.txt";\n');

      expect(html).toContain(OUTSIDE);
    });

    it('imports nothing from outside when the host takes trust back', async () => {
      const { notebook, render } = await makeRepositoryWithAFileOutside();
      notebook.trusted = false;

      const html = await render('@import "../outside.txt";\n');

      expect(html).not.toContain(OUTSIDE);
      expect(html).toContain('outside this notebook, which is not trusted');
    });

    it('still imports a file of the notebook', async () => {
      const { render } = await makeRepositoryWithAFileOutside(false);

      const html = await render('@import "part.md";\n');

      expect(html).toContain('A part of the notebook.');
    });

    it('still imports a file of the notebook whose name begins with two dots', async () => {
      const { repository, render } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(repository, '..drafts.md'), 'A draft.\n');

      const html = await render('@import "..drafts.md";\n');

      expect(html).toContain('A draft.');
    });

    it('still imports from the web', async () => {
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('From the web.\n', { status: 200 }));
      try {
        const { render } = await makeRepositoryWithAFileOutside(false);

        const html = await render('@import "https://example.com/part.md";\n');

        expect(html).toContain('From the web.');
      } finally {
        fetch.mockRestore();
      }
    });
  });
});

/** What a data file next to the notebook holds. */
const FROM_THE_DATA_FILE = 'A_VALUE_FROM_OUTSIDE';

const vegaLiteWithText = (url: string) =>
  [
    '```vega-lite',
    JSON.stringify({
      data: { url, format: { type: 'csv' } },
      mark: 'text',
      encoding: { text: { field: 't', type: 'nominal' } },
    }),
    '```',
    '',
  ].join('\n');

describe('a notebook the user does not vouch for', () => {
  track();

  describe('reads no file of the user’s in what it draws', () => {
    it('compiles a .less file of the notebook while the notebook is trusted', async () => {
      const { repository, render } = await makeRepositoryWithAFileOutside();
      writeFileSync(
        path.join(repository, 'inside.less'),
        '.a { color: tomato; }',
      );

      const html = await render('@import "inside.less";\n');

      expect(html).toContain('color: tomato');
    });

    it('compiles no .less file', async () => {
      // Less follows the `@import`s of the file itself, wherever they lead.
      const { repository, render } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(
        path.join(repository, 'inside.less'),
        '.a { color: tomato; }',
      );

      const html = await render('@import "inside.less";\n');

      expect(html).not.toContain('color: tomato');
      expect(html).toContain('Less follows the imports of a .less file');
    });

    it.each([
      ['an inline image embed', 'See ![[../outside.png]] here.\n'],
      ['an image', 'See ![](../outside.png) here.\n'],
      ['the src of an img element', '<img src="../outside.png">\n'],
      ['the srcset of an img element', '<img srcset="../outside.png 1x">\n'],
      [
        'the srcset of a source element',
        '<picture><source srcset="../outside.png 1x"><img src="inside.png"></picture>\n',
      ],
      [
        'the background of a slide',
        '<!-- slide data-background-image="../outside.png" -->\n',
      ],
    ])(
      'shows no image from outside the notebook by %s',
      async (_name, markdown) => {
        const { tmpDir, repository, render } =
          await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');
        writeFileSync(path.join(repository, 'inside.png'), 'not really a png');

        const html = await render(markdown);

        expect(html).not.toMatch(
          /(src|srcset|data-background-image)="[^"]*outside\.png/,
        );
      },
    );

    it('shows an image of the notebook, however it is named', async () => {
      const { repository, render } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(repository, 'inside.png'), 'not really a png');

      const html = await render(
        'See ![[inside.png]] and ![](./inside.png) here.\n<img src="inside.png">\n',
      );

      expect(html.match(/src="[^"]*inside\.png/g)).toHaveLength(3);
    });

    it('shows an image from outside the notebook while the notebook is trusted', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside();
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const html = await render('See ![](../outside.png) here.\n');

      expect(html).toMatch(/src="file:[^"]*outside\.png/);
    });

    it('leaves a link to a file outside the notebook alone', async () => {
      // Following a link is the user’s own doing.
      const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const html = await render('[a file](../outside.png)\n');

      expect(html).toMatch(/href="file:[^"]*outside\.png/);
    });

    it('reads no data file from outside the notebook for a diagram', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
      writeFileSync(
        path.join(tmpDir, 'outside.csv'),
        `t\n${FROM_THE_DATA_FILE}\n`,
      );

      const html = await render(vegaLiteWithText('../outside.csv'));

      expect(html).not.toContain(FROM_THE_DATA_FILE);
    });

    it('reads a data file from outside the notebook while the notebook is trusted', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside();
      writeFileSync(
        path.join(tmpDir, 'outside.csv'),
        `t\n${FROM_THE_DATA_FILE}\n`,
      );

      const html = await render(vegaLiteWithText('../outside.csv'));

      expect(html).toContain(FROM_THE_DATA_FILE);
    });

    it('reads a data file of the notebook', async () => {
      const { repository, render } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(repository, 'inside.csv'), 't\nINSIDE_VALUE\n');

      const html = await render(vegaLiteWithText('inside.csv'));

      expect(html).toContain('INSIDE_VALUE');
    });

    it('does not run d2', async () => {
      // D2 reads the image files a diagram names, relative to the note.
      const { render } = await makeRepositoryWithAFileOutside(false, {
        d2Path: '/nowhere/d2',
      });

      const html = await render('```d2\na -> b\n```\n');

      expect(html).toContain('Not rendered: D2 reads the image files');
    });

    it('does not run the plantuml.jar', async () => {
      const { render } = await makeRepositoryWithAFileOutside(false, {
        plantumlJarPath: '/nowhere/plantuml.jar',
        plantumlServer: '',
      });

      const html = await render('```plantuml\nAlice -> Bob\n```\n');

      expect(html).toContain('Not rendered with plantuml.jar');
    });

    it('looks for the plantuml.jar while the notebook is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside(undefined, {
        plantumlJarPath: '/nowhere/plantuml.jar',
        plantumlServer: '',
      });

      const html = await render('```plantuml\nAlice -> Bob\n```\n');

      expect(html).toContain('plantuml.jar file not found');
    });
  });

  describe('reads no file of the user’s in what an export draws', () => {
    /** The note as an export leaves it, its diagrams drawn. */
    async function exportDiagrams(
      notebook: Notebook,
      repository: string,
      markdown: string,
    ) {
      return (
        await processGraphs(markdown, {
          fileDirectoryPath: repository,
          projectDirectoryPath: repository,
          imageDirectoryPath: path.join(repository, 'images'),
          imageFilePrefix: '',
          useRelativeFilePath: false,
          codeChunksData: {},
          graphsCache: {},
          addOptionsStr: false,
          notebook,
        })
      ).outputString;
    }

    it('does not run the plantuml.jar', async () => {
      const { repository, notebook } = await makeRepositoryWithAFileOutside(
        false,
        {
          plantumlJarPath: '/nowhere/plantuml.jar',
          plantumlServer: '',
        },
      );

      const output = await exportDiagrams(
        notebook,
        repository,
        '```plantuml\nAlice -> Bob\n```\n',
      );

      expect(output).toContain('Not rendered with plantuml.jar');
    });

    it('looks for the plantuml.jar while the notebook is trusted', async () => {
      const { repository, notebook } = await makeRepositoryWithAFileOutside(
        undefined,
        {
          plantumlJarPath: '/nowhere/plantuml.jar',
          plantumlServer: '',
        },
      );

      const output = await exportDiagrams(
        notebook,
        repository,
        '```plantuml\nAlice -> Bob\n```\n',
      );

      expect(output).toContain('plantuml.jar file not found');
    });

    /**
     * Export `markdown`, and what was read from disk while its diagrams
     * were drawn, by resolved path.
     */
    async function exportAndReads(
      notebook: Notebook,
      repository: string,
      markdown: string,
    ) {
      const nodeFs = jest.requireActual('fs') as {
        readFile: (...args: unknown[]) => unknown;
      };
      const realReadFile = nodeFs.readFile;
      const reads: string[] = [];
      jest
        .spyOn(nodeFs, 'readFile')
        .mockImplementation((...args: unknown[]) => {
          reads.push(path.resolve(String(args[0])));
          return realReadFile(...args);
        });
      try {
        await exportDiagrams(notebook, repository, markdown);
      } finally {
        jest.restoreAllMocks();
      }
      return reads;
    }

    it('reads no data file from outside the notebook for a diagram', async () => {
      const { tmpDir, repository, notebook } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(
        path.join(tmpDir, 'outside.csv'),
        `t\n${FROM_THE_DATA_FILE}\n`,
      );

      const reads = await exportAndReads(
        notebook,
        repository,
        vegaLiteWithText('../outside.csv'),
      );

      expect(reads).not.toContain(path.join(tmpDir, 'outside.csv'));
    });

    it('reads a data file from outside the notebook while the notebook is trusted', async () => {
      const { tmpDir, repository, notebook } =
        await makeRepositoryWithAFileOutside();
      writeFileSync(
        path.join(tmpDir, 'outside.csv'),
        `t\n${FROM_THE_DATA_FILE}\n`,
      );

      const reads = await exportAndReads(
        notebook,
        repository,
        vegaLiteWithText('../outside.csv'),
      );

      expect(reads).toContain(path.join(tmpDir, 'outside.csv'));
    });
  });

  describe('from the moment the host takes trust back', () => {
    // A host that keeps its notebooks open sets `trusted` to `false`: nothing
    // of the time the notebook was trusted stays on its own.
    const chunk = '```{cmd="sh"}\necho CHUNK_OUTPUT_VISIBLE\n```\n';

    it('runs no code chunk, though the configuration it was handed says so', async () => {
      const { notebook, render } = await makeRepositoryWithAFileOutside(
        undefined,
        { enableScriptExecution: true },
      );
      expect(
        (await render(chunk, true)).split('CHUNK_OUTPUT_VISIBLE'),
      ).toHaveLength(3);

      notebook.trusted = false;
      const html = await render(chunk, true);

      expect(notebook.config.enableScriptExecution).toBe(false);
      expect(html.split('CHUNK_OUTPUT_VISIBLE')).toHaveLength(2);
    });

    it('imports nothing from outside', async () => {
      const { notebook, render } = await makeRepositoryWithAFileOutside();
      expect(await render('@import "../outside.txt";\n')).toContain(OUTSIDE);

      notebook.trusted = false;
      const html = await render('@import "../outside.txt";\n');

      expect(html).not.toContain(OUTSIDE);
      expect(html).toContain('outside this notebook, which is not trusted');
    });

    it('a diagram drawn while trusted is not kept from a render before', async () => {
      const { tmpDir, notebook, render } =
        await makeRepositoryWithAFileOutside();
      writeFileSync(
        path.join(tmpDir, 'outside.csv'),
        `t\n${FROM_THE_DATA_FILE}\n`,
      );
      expect(await render(vegaLiteWithText('../outside.csv'))).toContain(
        FROM_THE_DATA_FILE,
      );

      notebook.trusted = false;
      const html = await render(vegaLiteWithText('../outside.csv'));

      expect(html).not.toContain(FROM_THE_DATA_FILE);
    });
  });

  describe('runs no code chunk of a note', () => {
    const chunk = '```{cmd="sh"}\necho CHUNK_OUTPUT_VISIBLE\n```\n';

    it('whatever the configuration says', async () => {
      const { notebook, render } = await makeRepositoryWithAFileOutside(false, {
        enableScriptExecution: true,
      });
      expect(notebook.config.enableScriptExecution).toBe(false);

      const html = await render(chunk, true);

      // The code is shown, and nothing came of running it.
      expect(html.split('CHUNK_OUTPUT_VISIBLE')).toHaveLength(2);
    });

    it('until the host grants trust and hands the configuration over again', async () => {
      const { notebook, render } = await makeRepositoryWithAFileOutside(false, {
        enableScriptExecution: true,
      });
      notebook.trusted = true;
      expect(notebook.config.enableScriptExecution).toBe(false);

      notebook.updateConfig({ enableScriptExecution: true });
      const html = await render(chunk, true);

      expect(notebook.config.enableScriptExecution).toBe(true);
      expect(html.split('CHUNK_OUTPUT_VISIBLE')).toHaveLength(3);
    });

    it('runs them while the notebook is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside(undefined, {
        enableScriptExecution: true,
      });

      const html = await render(chunk, true);

      expect(html.split('CHUNK_OUTPUT_VISIBLE')).toHaveLength(3);
    });
  });

  describe('runs no script of the notebook’s files', () => {
    const scriptImport = '@import "a.js";\n';

    /**
     * The preview page. A script a note imports is written into the page
     * there, not into the note: only while script execution is on does the
     * note keep what it imported (see `preview-scripts-gate.test.ts`).
     */
    async function previewPage(notebook: Notebook, repository: string) {
      notebook.config.enableScriptExecution = true;
      notebook.previewScriptsEnabled = true;
      const engine = notebook.getNoteMarkdownEngine(
        path.join(repository, 'note.md'),
      );
      return engine.generateHTMLTemplateForPreview({
        inputString: scriptImport,
        config: notebook.config as WebviewConfig,
        vscodePreviewPanel: null,
      });
    }

    it('loads none, whatever the host said', async () => {
      // The scripts would be the repository’s own.
      const { repository, notebook } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(repository, 'a.js'), 'window.a = 1;');

      const html = await previewPage(notebook, repository);

      expect(html).not.toMatch(/<script[^>]*a\.js/);
    });

    it('loads them while the notebook is trusted', async () => {
      const { repository, notebook } = await makeRepositoryWithAFileOutside();
      writeFileSync(path.join(repository, 'a.js'), 'window.a = 1;');

      const html = await previewPage(notebook, repository);

      expect(html).toMatch(/<script[^>]*a\.js/);
    });

    it('loads them once the host grants trust', async () => {
      const { repository, notebook } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(repository, 'a.js'), 'window.a = 1;');
      notebook.trusted = true;

      const html = await previewPage(notebook, repository);

      expect(html).toMatch(/<script[^>]*a\.js/);
    });
  });
});
