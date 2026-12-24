import { createServer } from 'http';
import {
  mkdirSync as mkdirDirectory,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import * as path from 'path';
import { readFile } from 'fs/promises';
import { mkdirSync, track } from '../src/lib/temp';
import { processGraphs } from '../src/converters/process-graphs';
import * as ebookConvertModule from '../src/converters/ebook-convert';
import { Notebook } from '../src/notebook/index';
import { isOutsideUntrustedNotebook } from '../src/lib/paths';
import { toSVG as vegaToSvg } from '../src/renderers/vega';
import { toSVG as vegaLiteToSvg } from '../src/renderers/vega-lite';
import * as sharpModule from '../src/tools/sharp';
import { useExternalAddFileProtocolFunction } from '../src/utility';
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
  /** What the notebook's own `.crossnote/config.js` says, read while the notebook is trusted. */
  ownConfig: string = '',
) {
  const tmpDir = mkdirSync({ prefix: 'xnote-untrusted-' });
  const repository = path.join(tmpDir, 'repository');
  mkdirDirectory(repository);
  if (ownConfig) {
    mkdirDirectory(path.join(repository, '.crossnote'));
    writeFileSync(path.join(repository, '.crossnote', 'config.js'), ownConfig);
  }
  const outside = path.join(tmpDir, 'outside.txt');
  writeFileSync(outside, `${OUTSIDE}\nsecond line\n`);
  writeFileSync(path.join(repository, 'part.md'), 'A part of the notebook.\n');
  const notebook = await Notebook.init({
    notebookPath: repository,
    config,
    ...(trusted === undefined ? {} : { trusted }),
  });
  /**
   * Render `markdown`; `runAllCodeChunks` is what a save asks for, and
   * `useRelativeFilePath` is what an export writes.
   */
  const render = async (
    markdown: string,
    runAllCodeChunks = false,
    useRelativeFilePath = false,
  ) =>
    (
      await notebook
        .getNoteMarkdownEngine(path.join(repository, 'note.md'))
        .parseMD(markdown, {
          useRelativeFilePath,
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

    // What the engine would fetch for a note from the web: a file it shows,
    // a PDF it turns into pages, a stylesheet it brings into the page.
    it.each(['part.md', 'doc.pdf', 'style.css'])(
      'refuses an import of %s from the web',
      async (file) => {
        const fetch = jest
          .spyOn(globalThis, 'fetch')
          .mockResolvedValue(new Response('From the web.\n', { status: 200 }));
        try {
          const { render } = await makeRepositoryWithAFileOutside(false);

          const html = await render(`@import "https://example.com/${file}";\n`);

          expect(fetch).not.toHaveBeenCalled();
          expect(html).not.toContain('From the web.');
          expect(html).toContain('Not imported');
        } finally {
          fetch.mockRestore();
        }
      },
    );

    it('imports from the web while the notebook is trusted', async () => {
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('From the web.\n', { status: 200 }));
      try {
        const { render } = await makeRepositoryWithAFileOutside();

        const html = await render('@import "https://example.com/part.md";\n');

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(html).toContain('From the web.');
      } finally {
        fetch.mockRestore();
      }
    });

    it('leaves an image of the web to the browser', async () => {
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('not an image', { status: 200 }));
      try {
        const { render } = await makeRepositoryWithAFileOutside(false);

        const html = await render(
          '![remote](https://example.com/remote.png)\n',
        );

        expect(fetch).not.toHaveBeenCalled();
        expect(html).toContain('<img src="https://example.com/remote.png"');
        expect(html).not.toContain('Not imported');
      } finally {
        fetch.mockRestore();
      }
    });
  });
});

/** What a data file next to the notebook holds. */
const FROM_THE_DATA_FILE = 'A_VALUE_FROM_OUTSIDE';

const vegaLiteWithText = (url: string, interactive = false) =>
  [
    '```vega-lite' + (interactive ? ' interactive=true' : ''),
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

    // The page is read once more by the browser, which reads an address
    // with less in it than the page wrote: nothing of a control character or
    // a space in it, and a backslash for a slash. `file://` is on the
    // whitelist of the protocols, so it was never taken for a path.
    it.each([
      [
        'a file:// address',
        (outside: string) => `<img src="file://${outside}">\n`,
      ],
      [
        'a file: address of one slash',
        (outside: string) => `<img src="file:/${outside}">\n`,
      ],
      [
        'a file:// address of localhost',
        (outside: string) => `<img src="file://localhost${outside}">\n`,
      ],
      [
        'a file:// address in capitals',
        (outside: string) => `<img src="FILE://${outside}">\n`,
      ],
      [
        'a file:// address in a srcset',
        (outside: string) => `<img srcset="file://${outside} 1x">\n`,
      ],
      [
        'the file:// background of a slide',
        (outside: string) =>
          `<!-- slide data-background-image="file://${outside}" -->\n`,
      ],
      [
        'an address written after a space',
        (outside: string) => `<img src=" file://${outside}">\n`,
      ],
      [
        'a scheme written across a newline',
        (outside: string) => `<img src="fi\nle://${outside}">\n`,
      ],
      [
        'a path that begins after a space',
        () => `<img src=" ../outside.png">\n`,
      ],
      ['a path with a tab in it', () => `<img src=".\t./outside.png">\n`],
      ['a path with a backslash', () => `<img src="..\\outside.png">\n`],
    ])(
      'shows no image from outside the notebook by %s',
      async (_name, markdownOf) => {
        const { tmpDir, repository, render } =
          await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');
        writeFileSync(path.join(repository, 'inside.png'), 'not really a png');

        // As the preview writes it, and as an export does.
        for (const useRelativeFilePath of [false, true]) {
          const html = await render(
            markdownOf(path.join(tmpDir, 'outside.png')),
            false,
            useRelativeFilePath,
          );
          expect(html).not.toContain('outside.png');
        }
      },
    );

    it('shows an image from outside the notebook by a file:// address while the notebook is trusted', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside();
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const html = await render(
        `<img src="file://${path.join(tmpDir, 'outside.png')}">\n`,
      );

      expect(html).toMatch(/src="file:[^"]*outside\.png/);
    });

    // What else in the page takes an address of its own.
    it.each([
      ['an iframe', '<iframe src="../outside.png"></iframe>\n'],
      ['a video', '<video src="../outside.png"></video>\n'],
      ['a poster', '<video poster="../outside.png"></video>\n'],
      ['a stylesheet', '<link rel="stylesheet" href="../outside.png">\n'],
      [
        'an image of an SVG',
        '<svg><image href="../outside.png"></image></svg>\n',
      ],
      [
        'an image of an SVG by xlink',
        '<svg><image xlink:href="../outside.png"></image></svg>\n',
      ],
      [
        'the images a link preloads',
        '<link rel="preload" as="image" imagesrcset="../outside.png 1x">\n',
      ],
      [
        'a file:// address of an iframe',
        (outside: string) => `<iframe src="file://${outside}"></iframe>\n`,
      ],
      [
        'a scheme written across a newline, of an iframe',
        (outside: string) => `<iframe src="fi\nle://${outside}"></iframe>\n`,
      ],
      [
        'a path with a backslash, of an iframe',
        () => `<iframe src="..\\outside.png"></iframe>\n`,
      ],
      [
        'the markdown a slide is given',
        '<section data-markdown="../outside.png"></section>\n',
      ],
      [
        'a data attribute by a file:// address',
        (outside: string) => `<div data-embed="file://${outside}"></div>\n`,
      ],
    ])(
      'gives %s no address of a file from outside the notebook',
      async (_name, markdownOf) => {
        const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

        const html = await render(
          typeof markdownOf === 'string'
            ? markdownOf
            : markdownOf(path.join(tmpDir, 'outside.png')),
        );

        expect(html).not.toContain('outside.png');
      },
    );

    it('leaves an empty address alone', async () => {
      // It names no file.
      const { render } = await makeRepositoryWithAFileOutside(false);

      const html = await render(
        '<iframe src=""></iframe>\n<link rel="stylesheet" href="">\n<video poster="">\n',
      );

      expect(html).toContain('<iframe src=""');
      expect(html).toContain('<link rel="stylesheet" href="">');
      expect(html).toContain('<video poster="">');
    });

    it('leaves a resource of the notebook and the web alone', async () => {
      const { render } = await makeRepositoryWithAFileOutside(false);

      const html = await render(
        '<video src="https://example.com/a.mp4" poster="inside.png"></video>\n<iframe src="https://example.com/"></iframe>\n<link rel="stylesheet" href="https://example.com/a.css">\n<link rel="preload" as="image" href="inside.png">\n',
      );

      expect(html.match(/(src|poster|href)="[^"]*"/g)).toEqual([
        'src="https://example.com/a.mp4"',
        'poster="inside.png"',
        'src="https://example.com/"',
        'href="https://example.com/a.css"',
        'href="inside.png"',
      ]);
    });

    // A style takes an address too, and reads it back after CSS escapes.
    it.each([
      [
        'the style of an element',
        '<div style="background: url(../outside.png)">x</div>\n',
      ],
      [
        'a style element',
        '<style>.a { background: url("../outside.png") }</style>\n',
      ],
      [
        'a file:// address in a style',
        (outside: string) =>
          `<div style="background: url(file://${outside})">x</div>\n`,
      ],
      [
        'an escaped address in a style',
        '<div style="background: url(\\2e \\2e /outside.png)">x</div>\n',
      ],
      [
        'a stylesheet a style imports',
        '<style>@import "../outside.png";</style>\n',
      ],
      [
        'a set of images in a style',
        '<div style="background: image-set(../outside.png 1x)">x</div>\n',
      ],
    ])(
      'gives no style the address of a file from outside the notebook, by %s',
      async (_name, markdownOf) => {
        const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

        const html = await render(
          typeof markdownOf === 'string'
            ? markdownOf
            : markdownOf(path.join(tmpDir, 'outside.png')),
        );

        expect(html).not.toContain('outside.png');
      },
    );

    it('keeps a style that names a file of the notebook, the web or nothing', async () => {
      const { render } = await makeRepositoryWithAFileOutside(false);

      const html = await render(
        [
          '<div style="background: url(inside.png)">x</div>',
          '<div style="background: url(https://example.com/a.png)">y</div>',
          '<div style="background: url(data:image/png;base64,AA); content: \'a\'">z</div>',
          '<style>.b { color: red; content: "a" }</style>',
          '',
        ].join('\n'),
      );

      for (const style of [
        'background: url(inside.png)',
        'background: url(https://example.com/a.png)',
        `background: url(data:image/png;base64,AA); content: 'a'`,
      ]) {
        expect(html).toContain(`style="${style}"`);
      }
      expect(html).toContain('.b { color: red; content: "a" }');
    });

    it('keeps a style that imports a stylesheet of the web, takes images by a string, or reads an attribute', async () => {
      // Each names an image of the notebook or the web, or no file at all.
      const { render } = await makeRepositoryWithAFileOutside(false);

      const html = await render(
        [
          // On one line: a line of its own is an import of crossnote.
          '<style>@import url("https://fonts.googleapis.com/css2?family=A"); .a { background: image-set(inside.png 1x, url("inside2.png") 2x type("image/png")) } .b { content: attr(data-tooltip) }</style>',
          `<div style="background: cross-fade(url(inside.png), 'inside2.png', 50%)">x</div>`,
          '',
        ].join('\n'),
      );

      expect(html).toContain(
        '<style>@import url("https://fonts.googleapis.com/css2?family=A"); .a { background: image-set(inside.png 1x, url("inside2.png") 2x type("image/png")) } .b { content: attr(data-tooltip) }</style>',
      );
      expect(html).toContain(
        `style="background: cross-fade(url(inside.png), 'inside2.png', 50%)"`,
      );
    });

    it('keeps a style that names a file from outside while the notebook is trusted', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside();
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const html = await render(
        [
          '<div style="background: url(../outside.png)">x</div>',
          '<style>@import "../outside.png";</style>',
          '<div style="background: image-set(../outside.png 1x)">x</div>',
          // Nothing is refused to a notebook the user vouches for: not even
          // what is refused to another whatever it names.
          `<div style="content: 'file:'; color: attr(data-color url)">y</div>`,
          '',
        ].join('\n'),
      );

      expect(html).toContain('url(../outside.png)');
      expect(html).toContain('image-set(../outside.png 1x)');
      expect(html).toContain(
        `style="content: 'file:'; color: attr(data-color url)"`,
      );
      expect(html).toContain('@import "../outside.png";');
      expect(html).toContain('image-set(../outside.png 1x)');
    });

    it('gives an element the address while the notebook is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside();

      const html = await render(
        '<iframe src="../outside.png"></iframe>\n<video poster="../outside.png"></video>\n',
      );

      expect(html).toMatch(/<iframe src="\.\.\/outside\.png"[^>]*>/);
      expect(html).toContain('<video poster="../outside.png"></video>');
    });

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

    // An interactive diagram is drawn by the page itself, which reads the
    // data files the spec names with nothing to check them.
    it('draws an interactive Vega diagram here, where the files it names are checked', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
      writeFileSync(
        path.join(tmpDir, 'outside.csv'),
        `t\n${FROM_THE_DATA_FILE}\n`,
      );

      const html = await render(vegaLiteWithText('../outside.csv', true));

      // Vega draws an empty chart where the file it names is not read.
      expect(html).not.toContain('display: none');
      expect(html).not.toContain(FROM_THE_DATA_FILE);
    });

    it('leaves an interactive Vega diagram to the page while the notebook is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside();

      const html = await render(vegaLiteWithText('inside.csv', true));

      expect(html).toContain('display: none');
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

  describe('reads no file of the user’s into an eBook', () => {
    /**
     * Export the note as an eBook, with calibre not run: the page it is
     * given, and the configuration.
     */
    async function exportEBook(
      repository: string,
      markdown: string,
      trusted: boolean = false,
    ): Promise<{ page: string; cover: unknown }> {
      const notebook = await Notebook.init({
        notebookPath: repository,
        config: {},
        trusted,
      });
      writeFileSync(path.join(repository, 'note.md'), markdown);
      let page = '';
      let config: Record<string, unknown> = {};
      jest
        .spyOn(ebookConvertModule, 'ebookConvert')
        .mockImplementation(async (pagePath: string, _dest, ebookConfig) => {
          page = await readFile(pagePath, 'utf-8');
          config = ebookConfig ?? {};
        });
      // A cover left out is said on the console only.
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await notebook
          .getNoteMarkdownEngine(path.join(repository, 'note.md'))
          .eBookExport({ fileType: 'epub' });
      } finally {
        jest.restoreAllMocks();
      }
      return { page, cover: config['cover'] };
    }

    // The eBook export reads the file every link of its table of contents
    // names, and gives its cover to calibre to read.
    const ebook = [
      '---',
      'ebook:',
      '  title: A book',
      '---',
      '',
      '<div><ul><li><a href="../outside.txt">A part</a></li></ul></div>',
      '',
    ].join('\n');
    const ebookWithCover = ebook.replace(
      '  title: A book',
      '  title: A book\n  cover: ../outside.png',
    );

    it('follows no link of the table of contents out of the notebook', async () => {
      const { repository } = await makeRepositoryWithAFileOutside(false);

      const { page } = await exportEBook(repository, ebook);

      expect(page).not.toContain(OUTSIDE);
      expect(page).toContain('outside this notebook, which is not trusted');
    });

    it('follows one while the notebook is trusted', async () => {
      const { repository } = await makeRepositoryWithAFileOutside();

      const { page } = await exportEBook(repository, ebook, true);

      expect(page).toContain(`<p>${OUTSIDE}`);
    });

    it('takes no cover from outside the notebook', async () => {
      const { tmpDir, repository } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const { cover } = await exportEBook(repository, ebookWithCover);

      expect(cover).toBeUndefined();
    });

    it('takes one from outside the notebook while the notebook is trusted', async () => {
      const { tmpDir, repository } = await makeRepositoryWithAFileOutside();
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const { cover } = await exportEBook(repository, ebookWithCover, true);

      expect(cover).toBe(path.join(tmpDir, 'outside.png'));
    });
  });

  describe('reads no image of the user’s into an export', () => {
    /** Export `html` as the HTML export does, with its images read into it. */
    async function exportWithImages(
      notebook: Notebook,
      html: string,
      option: 'embedLocalImages' | 'embedSVG',
    ) {
      const engine = notebook.getNoteMarkdownEngine(
        path.join(notebook.notebookPath.fsPath, 'note.md'),
      );
      return engine.generateHTMLTemplateForExport(
        html,
        {},
        {
          isForPrint: false,
          isForPrince: false,
          offline: false,
          embedLocalImages: option === 'embedLocalImages',
          embedSVG: option === 'embedSVG',
        },
      );
    }

    it.each<[option: 'embedLocalImages' | 'embedSVG', file: string]>([
      ['embedLocalImages', 'outside.png'],
      ['embedSVG', 'outside.svg'],
    ])('reads none from outside the notebook (%s)', async (option, file) => {
      const { tmpDir, notebook } = await makeRepositoryWithAFileOutside(false);
      // No note of an untrusted notebook leaves such an address in a page;
      // what reaches the export is not relied on to have come from one.
      const content = 'NOT REALLY AN IMAGE';
      writeFileSync(path.join(tmpDir, file), content);

      const html = await exportWithImages(
        notebook,
        `<img src="file://${path.join(tmpDir, file)}">`,
        option,
      );

      expect(html).not.toContain(Buffer.from(content).toString('base64'));
    });

    it.each<[option: 'embedLocalImages' | 'embedSVG', file: string]>([
      ['embedLocalImages', 'outside.png'],
      ['embedSVG', 'outside.svg'],
    ])(
      'reads one from outside the notebook while the notebook is trusted (%s)',
      async (option, file) => {
        const { tmpDir, notebook } = await makeRepositoryWithAFileOutside();
        const content = 'NOT REALLY AN IMAGE';
        writeFileSync(path.join(tmpDir, file), content);

        const html = await exportWithImages(
          notebook,
          `<img src="file://${path.join(tmpDir, file)}">`,
          option,
        );

        expect(html).toContain(Buffer.from(content).toString('base64'));
      },
    );
  });

  describe('leaves no address of a file from outside in the page it hands over', () => {
    // The page is swept once more as it stands last: after a fragment of
    // another note was embedded into it, and after the attributes of the
    // slides were written. An address that stays as it was written — of an
    // iframe, a style, a slide — is read by the browser against the page,
    // from the root of the file system when it begins with a `/`.
    const probe = '/tmp/outside-probe.png';

    it.each([
      [
        'the style of a slide',
        '<!-- slide style="background: url(../outside.png)" -->\n',
      ],
      [
        'the style of an item of a slide',
        '<!-- slide -->\n\n- an item <!-- .element: style="background: url(../outside.png)" -->\n',
      ],
      ['what a slide loads late', '<!-- slide data-src="../outside.png" -->\n'],
      [
        'the background a slide names shortly',
        '<!-- slide data-background="../outside.png" -->\n',
      ],
      [
        'the notes of a slide',
        `<!-- slide data-notes="<img src='../outside.png'>" -->\n`,
      ],
      [
        'an image a slide loads late',
        '<!-- slide -->\n\n<img data-src="../outside.png">\n',
      ],
      [
        'one of the backgrounds of a stack',
        '<!-- slide data-background-image="https://example.com/a.png, ../outside.png" -->\n',
      ],
    ])(
      'gives no address of a file from outside the notebook to %s',
      async (_name, markdown) => {
        const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

        const html = await render(markdown);

        // The comment that carries the attributes of a list item stays in
        // the page as a comment, which a browser loads nothing from.
        expect(html.replace(/<!--[\s\S]*?-->/g, '')).not.toContain(
          'outside.png',
        );
      },
    );

    it('judges the background of a slide before the host rewrites its address', async () => {
      // A host resolves a file into a URI of its own for a preview, which
      // says nothing of the file any more: the sweep of the page as it
      // stands last cannot read it back.
      const { tmpDir, repository, notebook } =
        await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');
      const restore = useExternalAddFileProtocolFunction(
        (filePath: string) => `webview:${encodeURIComponent(filePath)}`,
      );
      try {
        const { html } = await notebook
          .getNoteMarkdownEngine(path.join(repository, 'note.md'))
          .parseMD('<!-- slide data-background-image="../outside.png" -->\n', {
            useRelativeFilePath: false,
            isForPreview: true,
            hideFrontMatter: false,
            vscodePreviewPanel: {} as never,
          });

        expect(html).not.toContain('outside');
      } finally {
        restore();
      }
    });

    it.each([
      ['an iframe', `<iframe src="${probe}"></iframe>\n`],
      ['a style element', `<style>.a { background: url(${probe}) }</style>\n`],
      [
        'the style of an element',
        `<div style="background: url(${probe})">x</div>\n`,
      ],
      [
        'the background of a table',
        `<table background="${probe}"><tr><td>x</td></tr></table>\n`,
      ],
      // `//host/…` is a `file:` address of a host.
      [
        'an address of the localhost',
        `<iframe src="//localhost${probe}"></iframe>\n`,
      ],
      [
        'an address of another host',
        '<iframe src="//example.com/outside-probe.png"></iframe>\n',
      ],
    ])(
      'gives %s no address from the root of the file system',
      async (_name, markdown) => {
        const { render } = await makeRepositoryWithAFileOutside(false);

        // As the preview writes it, and as an export does.
        for (const useRelativeFilePath of [false, true]) {
          const html = await render(markdown, false, useRelativeFilePath);

          expect(html).not.toContain('outside-probe.png');
        }
      },
    );

    it('gives no address that a note embedded in a line wrote to its own directory', async () => {
      // The frame is a file of the notebook seen from `sub/`, and one from
      // outside it seen from the page the fragment lands in.
      const { repository, render } =
        await makeRepositoryWithAFileOutside(false);
      mkdirDirectory(path.join(repository, 'sub'));
      writeFileSync(
        path.join(repository, 'sub', 'part.md'),
        '## Part\n\n<iframe src="../outside.txt"></iframe>\n',
      );
      writeFileSync(path.join(repository, 'target.html'), 'of the notebook');

      const html = await render('See ![[sub/part.md#Part]] here.\n');

      expect(html).not.toContain('../outside.txt');
    });

    // A backslash at the end of a line of CSS carries the line on.
    it.each([
      [
        'a style element',
        '<style>.a { background: url("..\\\n/outside.png") }</style>\n',
      ],
      [
        'the style of an element',
        '<div style="background: url(&quot;..\\\n/outside.png&quot;)">x</div>\n',
      ],
    ])(
      'is not fooled by a line continuation in %s',
      async (_name, markdown) => {
        const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

        const html = await render(markdown);

        expect(html).not.toContain('outside.png');
      },
    );

    // Each of these loads `../outside.png` in a browser, by a reading of the
    // text around the address that is not the obvious one: verified in
    // Chrome, which requests the file for each of them.
    it.each([
      [
        'a comment opener inside a string',
        `<div style="content:'/*'; background:url(../outside.png); content:'*/'">x</div>\n`,
      ],
      [
        'a string that ends at its line',
        `<div style="content:'a\nx'/*' ; background:url(../outside.png); content:'*/'">x</div>\n`,
      ],
      [
        'an escaped parenthesis inside an address',
        `<div style="background:url(x\\)y/../../outside.png)">x</div>\n`,
      ],
      [
        'a quote inside a url( that is not read as one',
        `<div style='background:url(a") ; content:"/*" ; background:url(../outside.png) ; content:"x"'>x</div>\n`,
      ],
      [
        'a line written as an escape inside an address',
        `<div style="background:url(..\\A /outside.png)">x</div>\n`,
      ],
      [
        'a return written as an escape inside a quoted address',
        `<div style="background:url('..\\d /outside.png')">x</div>\n`,
      ],
    ])('is not fooled by %s', async (_name, markdown) => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const html = await render(markdown);

      expect(html).not.toContain('outside.png');
    });

    it.each([
      [
        'an address in quotes with a comment after it',
        `<div style="background: url('a.png') /* a comment */ ; color: red">x</div>\n`,
      ],
      [
        'an image written in the style',
        `<div style="background: url(&quot;data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'>(a)</svg>&quot;)">x</div>\n`,
      ],
      [
        'an escape that writes a character of a name',
        `<div style="content: '\\2014'; background: url(a\\2e png)">x</div>\n`,
      ],
      [
        'an address carried over to the next line',
        `<div style="background: url(&quot;in\\\nside.png&quot;)">x</div>\n`,
      ],
      [
        'a space written as an escape inside an address',
        `<div style="background: url(my\\ image.png)">x</div>\n`,
      ],
      [
        'an address carried over a line that ends in Windows fashion',
        `<div style="background: url(&quot;in\\&#13;&#10;side.png&quot;)">x</div>\n`,
      ],
    ])(
      'keeps the style of %s, which names no file from outside',
      async (_name, markdown) => {
        const { render } = await makeRepositoryWithAFileOutside(false);

        const html = await render(markdown);

        // Not the `style` of the last empty line, which crossnote writes.
        expect(html).toContain('<div style="');
      },
    );

    // A browser that runs scripts reads a `noscript` as text, and a reader
    // that runs none as markup: calibre keeps the `img` written in one as an
    // element of the eBook it makes.
    it.each([
      ['an image', '<noscript><img src="../outside.png"></noscript>\n'],
      [
        'a frame',
        '<noscript><iframe src="../outside.txt"></iframe></noscript>\n',
      ],
    ])(
      'gives a noscript no address of a file from outside: %s',
      async (_name, markdown) => {
        const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

        const html = await render(markdown);

        expect(html).toContain('<noscript>');
        expect(html).not.toContain('outside.');
      },
    );

    it('leaves a noscript alone while the notebook is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside();

      const html = await render(
        '<noscript><p>a note</p><img src="../outside.png"></noscript>\n',
      );

      expect(html).toContain(
        '<noscript><p>a note</p><img src="../outside.png"></noscript>',
      );
    });

    // A file of the notebook can point further: a stylesheet it links, a
    // document it shows in a frame. Chrome, opening an export of a page that
    // keeps them, reads an image from outside the notebook through each of
    // them, as nothing judges what such a file names inside.
    it.each([
      [
        'a stylesheet of the notebook',
        '<link rel="stylesheet" href="style.css">\n',
      ],
      [
        'a stylesheet of the notebook, as an alternate',
        '<link rel="alternate stylesheet" title="a" href="style.css">\n',
      ],
      [
        'a style that imports a stylesheet of the notebook',
        '<style>@import "style.css"; .a { color: red }</style>\n',
      ],
      [
        'the style of an element, importing a stylesheet of the notebook',
        `<div style='@import url("style.css"); color: red'>x</div>\n`,
      ],
      [
        'a frame of a page of the notebook',
        '<iframe src="frame.html"></iframe>\n',
      ],
      [
        'a frame of an SVG of the notebook',
        '<iframe src="drawing.svg"></iframe>\n',
      ],
      // The addresses of a `data:` stylesheet are read against the page.
      [
        'a stylesheet written in a data: address',
        '<link rel="stylesheet" href="data:text/css,.a{background:url(../outside.png)}">\n',
      ],
      [
        'a style importing a data: address',
        '<style>@import "data:text/css,.a{color:red}"; .b { color: blue }</style>\n',
      ],
    ])('gives the page none of %s to read', async (_name, markdown) => {
      const { repository, render } =
        await makeRepositoryWithAFileOutside(false);
      for (const file of ['style.css', 'frame.html', 'drawing.svg']) {
        writeFileSync(path.join(repository, file), 'of the notebook');
      }

      const html = await render(markdown);

      expect(html).not.toContain('style.css');
      expect(html).not.toContain('frame.html');
      expect(html).not.toContain('drawing.svg');
      expect(html).not.toContain('data:text/css');
    });

    it('leaves the stylesheets and frames of the web alone', async () => {
      const { render } = await makeRepositoryWithAFileOutside(false);

      const html = await render(
        [
          '<link rel="stylesheet" href="https://example.com/a.css">',
          '<style>@import "https://example.com/b.css"; .a { color: red }</style>',
          '<iframe src="https://example.com/"></iframe>',
          // A document of a `data:` address has no page to read against.
          '<iframe src="data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>"></iframe>',
          '',
        ].join('\n'),
      );

      expect(html).toContain('href="https://example.com/a.css"');
      expect(html).toContain('@import "https://example.com/b.css"');
      expect(html).toContain('src="https://example.com/"');
      expect(html).toContain('src="data:image/svg+xml,<svg');
    });

    it('gives the page the stylesheets and frames of the notebook to read while it is trusted', async () => {
      const { render } = await makeRepositoryWithAFileOutside();

      const html = await render(
        '<link rel="stylesheet" href="style.css">\n<style>@import "style.css"</style>\n<iframe src="frame.html"></iframe>\n',
      );

      expect(html).toContain('href="style.css"');
      expect(html).toContain('@import "style.css"');
      expect(html).toContain('src="frame.html"');
    });

    describe('in the image of a Vega diagram', () => {
      // Vega writes the address an image mark names into the SVG it draws,
      // and whatever draws the SVG loads the file from there: the page, or
      // the PNG an export makes of it — which goes by no enhancer of the
      // page. So the address is taken out of the SVG itself.
      const vegaImageOf = (url: string) =>
        JSON.stringify({
          data: { values: [{ url }] },
          mark: { type: 'image' },
          encoding: { url: { field: 'url' } },
        });
      const plainVegaImageOf = (url: string) =>
        JSON.stringify({
          data: [{ name: 'images', values: [{ url }] }],
          marks: [
            {
              type: 'image',
              from: { data: 'images' },
              encode: { update: { url: { field: 'url' } } },
            },
          ],
        });
      /** The addresses of the images of an SVG, as Vega writes them. */
      const addressesOf = (svg: string) =>
        [...svg.matchAll(/\bxlink:href="([^"]*)"/g)].map((match) => match[1]);
      /** The spec of one image mark, for each fence. */
      const specsOf = (url: string) =>
        [
          [vegaLiteToSvg, vegaImageOf(url)],
          [vegaToSvg, plainVegaImageOf(url)],
        ] as const;

      it('is not in the page', async () => {
        const { tmpDir, render } = await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

        const html = await render(
          `\`\`\`vega-lite\n${vegaImageOf('../outside.png')}\n\`\`\`\n`,
        );

        expect(addressesOf(html)).toEqual([]);
      });

      it.each<[string, (tmpDir: string) => string]>([
        ['relative', () => '../outside.png'],
        ['with a directory in between', () => 'sub/../../outside.png'],
        ['with a backslash', () => '..\\outside.png'],
        ['with its dots escaped', () => '%2e%2e/outside.png'],
        [
          'a `file:` address',
          (tmpDir) => `file://${path.join(tmpDir, 'outside.png')}`,
        ],
        [
          'a `file:` address with a query',
          (tmpDir) => `file://${path.join(tmpDir, 'outside.png')}?x=1`,
        ],
      ])('takes the address %s out of the SVG', async (_name, addressOf) => {
        const { tmpDir, repository, notebook } =
          await makeRepositoryWithAFileOutside(false);
        const mayReadFile = (absolutePath: string) =>
          !isOutsideUntrustedNotebook(notebook, absolutePath);
        // Both fences draw it: `vega-lite` hands over to `vega`.
        for (const [toSVG, spec] of specsOf(addressOf(tmpDir))) {
          const svg = await toSVG(spec, repository, mayReadFile);

          expect(addressesOf(svg)).toEqual([]);
        }
      });

      it('keeps the address of what the notebook may read', async () => {
        const { repository, notebook } =
          await makeRepositoryWithAFileOutside(false);
        const mayReadFile = (absolutePath: string) =>
          !isOutsideUntrustedNotebook(notebook, absolutePath);

        const kept = [
          [
            'a file of the notebook',
            'inside.png',
            path.join(repository, 'inside.png'),
          ],
          [
            'an image of the web',
            'https://example.com/a.png',
            'https://example.com/a.png',
          ],
        ];
        for (const [, url, address] of kept) {
          for (const [toSVG, spec] of specsOf(url)) {
            const svg = await toSVG(spec, repository, mayReadFile);

            expect(addressesOf(svg)).toEqual([address]);
          }
        }

        // Nothing is refused to a notebook the user vouches for.
        for (const [toSVG, spec] of specsOf('../outside.png')) {
          const svg = await toSVG(spec, repository);

          expect(addressesOf(svg)).toEqual([`${repository}/../outside.png`]);
        }
      });

      it('hands none of them to what an export draws', async () => {
        const { repository, notebook } =
          await makeRepositoryWithAFileOutside(false);
        writeFileSync(path.join(repository, 'inside.png'), 'not really a png');
        const rasterized: string[] = [];
        const rasterize = jest
          .spyOn(sharpModule, 'svgElementToPNGFile')
          .mockImplementation(async (svg) => {
            rasterized.push(svg);
            return '';
          });
        try {
          for (const url of ['../outside.png', 'inside.png']) {
            const { outputString } = await processGraphs(
              `\`\`\`vega-lite\n${vegaImageOf(url)}\n\`\`\`\n`,
              {
                fileDirectoryPath: repository,
                projectDirectoryPath: repository,
                imageDirectoryPath: path.join(repository, 'images'),
                imageFilePrefix: '',
                useRelativeFilePath: false,
                codeChunksData: {},
                graphsCache: {},
                addOptionsStr: false,
                notebook,
              },
            );

            // The code block became the image the export made of it.
            expect(outputString).toContain('](/images/');
          }
        } finally {
          rasterize.mockRestore();
        }

        // The second is the control: the address of an image of the
        // notebook is handed over.
        expect(rasterized.map(addressesOf)).toEqual([
          [],
          [path.join(repository, 'inside.png')],
        ]);
      });
    });

    it('leaves all of them while the notebook is trusted', async () => {
      const { tmpDir, render } = await makeRepositoryWithAFileOutside();
      writeFileSync(path.join(tmpDir, 'outside.png'), 'not really a png');

      const html = await render(
        [
          '<!-- slide style="background: url(../outside.png)" data-src="../outside.png" -->',
          '',
          `<iframe src="${probe}"></iframe>`,
          `<div style="background: url(${probe})">x</div>`,
          '',
        ].join('\n'),
      );

      expect(html).toContain('background: url(../outside.png)');
      expect(html).toContain('data-src="../outside.png"');
      expect(html).toContain(`<iframe src="${probe}"`);
      expect(html).toContain(`background: url(${probe})`);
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

    it('has the parser a notebook opened untrusted has', async () => {
      // A plugin is registered when the notebook is opened, by what its own
      // configuration says then; a change of the configuration does not undo
      // that. This one shows a film in place of an image of it.
      const { notebook, render } = await makeRepositoryWithAFileOutside(
        true,
        {},
        '({ enableHTML5Embed: true, HTML5EmbedUseImageSyntax: true })',
      );
      expect(await render('See ![](a.mp4) here.\n')).toContain('<video');

      notebook.trusted = false;

      expect(await render('See ![](a.mp4) here.\n')).not.toContain('<video');
    });

    it('has the configuration the host handed over alone', async () => {
      // A parser hook, a stylesheet or a header of the notebook's own
      // `.crossnote` directory would otherwise stay for as long as the
      // notebook is open.
      const tmpDir = makeRepository();
      const { notebook } = await openNotebook(tmpDir);
      // What the host hands over while the notebook is trusted stays.
      notebook.updateConfig({ printBackground: false });

      notebook.trusted = false;

      expect(notebook.config.enableExtendedTableSyntax).toBe(false);
      expect(notebook.config.globalCss).toBe('');
      expect(notebook.config.includeInHeader).toBe('');
      await expect(
        notebook.config.parserConfig.onWillParseMarkdown('x'),
      ).resolves.toBe('x');
      expect(notebook.config.printBackground).toBe(false);
      const html = (
        await notebook
          .getNoteMarkdownEngine(path.join(tmpDir, 'note.md'))
          .parseMD('# Hello\n', {
            useRelativeFilePath: false,
            isForPreview: true,
            hideFrontMatter: false,
          })
      ).html;
      expect(html).not.toContain(FROM_THE_REPOSITORY);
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
