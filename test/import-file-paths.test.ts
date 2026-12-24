import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { load } from 'cheerio';
import { mkdirSync, track } from '../src/lib/temp';
import { transformMarkdown } from '../src/markdown-engine/transformer';
import { Notebook } from '../src/notebook';

/**
 * A file that is imported names what is next to it. An image or a link of
 * `sub/a.md` written relative — `![](img/x.png)`, `[a link](other.md)` — is
 * resolved from the directory of that file, as `@import "img/x.png"` and
 * `![[img/x.png]]` there were already, and not from the directory of the file
 * that imports it (vscode-mpe#2538). So `sub/a.md` previews on its own and
 * imported, the same.
 *
 * Markdown-it and markdown-yo render the lines of the file as a document of
 * their own, which the transformer puts between two markers carrying the
 * directory of the file; the page resolves what stands between them from it
 * and takes the markers out. Pandoc reads the lines in the page, where no
 * marker can be told from the text: there the paths are made paths from the
 * root of the project before the lines are inlined, which are resolved the
 * same from either file.
 */

track();

const PARSERS = ['markdown-it', 'markdown-yo'] as const;

const CHILD = [
  '# Child',
  '',
  '![](img/x.png)',
  '',
  'Text ![inline](img/y.png) end [a link](other.md) and ![ref][r].',
  '',
  '[r]: img/ref.png',
  '',
  '<img src="img/z.png" alt="raw">',
  '',
  '![space](img/with%20space.png)',
  '',
  '@import "deep/c.md"',
  '',
  '<img src="/img/main.png" alt="from the root of the project">',
  '',
  '<video src="v.mp4" poster="p.png" controls></video>',
  '',
  '<audio src="a.mp3" controls></audio>',
  '',
  '<video controls><source src="v2.mp4" type="video/mp4"></video>',
  '',
  '<video src="data:video/mp4;base64,AAAA" controls></video>',
  '',
  '![web](https://example.com/x.png)',
  '',
].join('\n');

const GRANDCHILD = '![deep](img/w.png)\n';

const PAGE = [
  'Before.',
  '',
  '@import "sub/a.md"',
  '',
  'After ![page](img/main.png).',
  '',
  '<video src="v.mp4" controls></video>',
  '',
].join('\n');

/** The `src` of every image of the page, by its alt text. */
const sources = (html: string) => {
  const $ = load(html);
  const byAlt: Record<string, string | undefined> = {};
  $('img').each((_, image) => {
    byAlt[$(image).attr('alt') ?? ''] = $(image).attr('src');
  });
  return byAlt;
};

describe.each(PARSERS)(
  'a file that is imported names what is next to it (%s)',
  (markdownParser) => {
    let tmp: string;
    let notebook: Notebook;
    let untrusted: Notebook;
    const page = () => path.join(tmp, 'docs', 'index.md');
    const fileUrl = (file: string) => pathToFileURL(path.join(tmp, file)).href;

    beforeAll(async () => {
      tmp = mkdirSync({ prefix: 'xnote-import-paths-' });
      for (const dir of ['docs/img', 'docs/sub/img', 'docs/sub/deep/img']) {
        fs.mkdirSync(path.join(tmp, dir), { recursive: true });
      }
      fs.writeFileSync(page(), PAGE);
      fs.writeFileSync(path.join(tmp, 'docs', 'sub', 'a.md'), CHILD);
      fs.writeFileSync(
        path.join(tmp, 'docs', 'sub', 'deep', 'c.md'),
        GRANDCHILD,
      );
      fs.writeFileSync(path.join(tmp, 'docs', 'sub', 'other.md'), 'other\n');
      fs.writeFileSync(
        path.join(tmp, 'docs', 'sub', 'section.md'),
        '# First\n![first](img/x.png)\n# Second\n![second](img/y.png)\n',
      );
      // From `docs/sub`, `../../top.png` is the file at the root of the
      // notebook and `../../../secret.png` is outside it; from `docs`, the
      // directory of the page, the first is outside too.
      fs.writeFileSync(
        path.join(tmp, 'docs', 'sub', 'trust.md'),
        [
          '![inside](../../top.png)',
          '',
          '![outside](../../../secret.png)',
          '',
          '[a link](../../../secret.md)',
          '',
          '<video src="../../../secret.mp4" controls></video>',
          '',
          '<video src="../../top.mp4" controls></video>',
          '',
        ].join('\n'),
      );
      const init = (trusted: boolean) =>
        Notebook.init({
          notebookPath: tmp,
          config: { markdownParser },
          trusted,
        });
      [notebook, untrusted] = await Promise.all([init(true), init(false)]);
    });

    const render = async (
      markdown: string,
      {
        of = notebook,
        isForPreview = true,
        useRelativeFilePath = false,
      }: {
        of?: Notebook;
        isForPreview?: boolean;
        useRelativeFilePath?: boolean;
      } = {},
    ) => {
      const engine = of.getNoteMarkdownEngine(page());
      const { html } = await engine.parseMD(markdown, {
        isForPreview,
        useRelativeFilePath,
        hideFrontMatter: false,
      });
      return html;
    };

    test('an image of the file is resolved from the directory of the file', async () => {
      const html = await render(PAGE);

      expect(sources(html)).toEqual({
        // On a line of its own, in a paragraph, by a reference, in raw HTML.
        '': fileUrl('docs/sub/img/x.png'),
        'inline': fileUrl('docs/sub/img/y.png'),
        'ref': fileUrl('docs/sub/img/ref.png'),
        'raw': fileUrl('docs/sub/img/z.png'),
        'space': fileUrl('docs/sub/img/with space.png'),
        // Of a file the file imports: from the directory of that one.
        'deep': fileUrl('docs/sub/deep/img/w.png'),
        // What names a file the same way from either directory is as it
        // was: a path from the root of the project is the root of the
        // notebook.
        'from the root of the project': fileUrl('img/main.png'),
        'web': 'https://example.com/x.png',
        // What the page itself names is resolved from the page.
        'page': fileUrl('docs/img/main.png'),
      });
      expect(load(html)('a').attr('href')).toBe(fileUrl('docs/sub/other.md'));
    });

    test('the page is the page it was, without the markers', async () => {
      const html = await render(PAGE);

      expect(html).not.toContain('crossnote-import');
      // The paragraph of the import, closed by the first block of the file:
      // the line break the parser wrote after the marker went with it.
      expect(html).toContain('<p data-source-line="3"></p><h1 id="child">');
    });

    test.each(['@import "sub/a.md"', '![](sub/a.md)', '![[sub/a]]'])(
      'with the import written %s',
      async (imported) => {
        const html = await render(
          `Before.\n\n${imported}\n\nAfter ![page](img/main.png).\n`,
        );

        expect(sources(html)['']).toBe(fileUrl('docs/sub/img/x.png'));
      },
    );

    test('the file is imported twice', async () => {
      const html = await render(
        'Before.\n\n@import "sub/a.md"\n\n@import "sub/a.md"\n',
      );

      const $ = load(html);
      expect(
        $('img[alt=""]')
          .map((_, image) => $(image).attr('src'))
          .get(),
      ).toEqual([fileUrl('docs/sub/img/x.png'), fileUrl('docs/sub/img/x.png')]);
    });

    test.each([
      ['a section', '@import "sub/section.md#Second"'],
      ['lines', '@import "sub/section.md" {line_begin=3 line_end=4}'],
    ])(
      'of %s of a file, from the directory of the file',
      async (_, imported) => {
        const html = await render(`Before.\n\n${imported}\n`);

        expect(sources(html)).toEqual({
          second: fileUrl('docs/sub/img/y.png'),
        });
      },
    );

    test('paths relative to the page are made relative from the page', async () => {
      const html = await render(PAGE, {
        isForPreview: false,
        useRelativeFilePath: true,
      });

      expect(sources(html)).toMatchObject({
        '': 'sub/img/x.png',
        'raw': 'sub/img/z.png',
        'deep': 'sub/deep/img/w.png',
        'from the root of the project': '../img/main.png',
        'page': 'img/main.png',
      });
      expect(load(html)('a').attr('href')).toBe('sub/other.md');
    });

    test('a player of the file names its file as the file does', async () => {
      const $ = load(await render(PAGE));

      expect($('video[src]').eq(0).attr('src')).toBe(fileUrl('docs/sub/v.mp4'));
      expect($('video[poster]').attr('poster')).toBe(fileUrl('docs/sub/p.png'));
      expect($('audio').attr('src')).toBe(fileUrl('docs/sub/a.mp3'));
      expect($('source').attr('src')).toBe(fileUrl('docs/sub/v2.mp4'));
      // What carries its data along is not the address of a file.
      expect($('video[src]').eq(1).attr('src')).toBe(
        'data:video/mp4;base64,AAAA',
      );
      // What the page itself names is left as the page wrote it: a browser
      // resolves it against the page, which is the note.
      expect($('video[src]').eq(2).attr('src')).toBe('v.mp4');
    });

    test('a player of the file, relative to the page', async () => {
      const $ = load(
        await render(PAGE, {
          isForPreview: false,
          useRelativeFilePath: true,
        }),
      );

      expect(
        $('video[src]')
          .map((_, video) => $(video).attr('src'))
          .get(),
      ).toEqual(['sub/v.mp4', 'data:video/mp4;base64,AAAA', 'v.mp4']);
      expect($('source').attr('src')).toBe('sub/v2.mp4');
    });

    test('the player the HTML5 embed makes of a link of the file', async () => {
      fs.writeFileSync(
        path.join(tmp, 'docs', 'sub', 'player.md'),
        'clip [v](v.mp4) here\n',
      );
      const embedding = await Notebook.init({
        notebookPath: tmp,
        config: {
          markdownParser,
          enableHTML5Embed: true,
          HTML5EmbedUseLinkSyntax: true,
        },
      });
      const $ = load(
        await render('@import "sub/player.md"\n', { of: embedding }),
      );

      expect($('source').attr('src')).toBe(fileUrl('docs/sub/v.mp4'));
      expect($('a[download]').attr('href')).toBe(fileUrl('docs/sub/v.mp4'));
    });

    describe('a notebook that is not trusted', () => {
      const imported = '@import "sub/trust.md"\n';

      test('an image of the file is judged from the directory of the file', async () => {
        const html = await render(imported, { of: untrusted });

        expect(sources(html)['inside']).toBe(fileUrl('top.png'));
        expect(sources(html)['outside']).toBeUndefined();
        // A player of the file is judged where its source is resolved too.
        const $ = load(html);
        expect($('video').eq(0).attr('src')).toBeUndefined();
        expect($('video').eq(1).attr('src')).toBe(fileUrl('top.mp4'));
        // A link is left alone whatever it names.
        expect($('a').attr('href')).toBeDefined();
      });

      test('a notebook that is trusted shows both, at where they are', async () => {
        const html = await render(imported);

        expect(sources(html)).toEqual({
          inside: fileUrl('top.png'),
          outside: pathToFileURL(path.resolve(tmp, '../secret.png')).href,
        });
      });
    });

    test('a comment written in a note is not a marker', async () => {
      const html = await render(
        'Before <!--crossnote-import:00000000000000000000000000000000:sub --> <img src="x.png" alt="forged">\n\n@import "sub/a.md"\n',
      );

      expect(sources(html)['forged']).toBe(fileUrl('docs/x.png'));
    });

    describe('a wikilink of the file', () => {
      // `other.md` is next to the page and next to the file, `deep/target.md`
      // under the page.
      const LINKS =
        'see [[other]], [[sub/other]], [[deep/target]] and [[#Links]].\n';

      beforeAll(() => {
        fs.mkdirSync(path.join(tmp, 'docs', 'deep'), { recursive: true });
        fs.writeFileSync(path.join(tmp, 'docs', 'deep', 'target.md'), 'x\n');
        fs.writeFileSync(path.join(tmp, 'docs', 'sub', 'links.md'), LINKS);
      });

      // A file-bearing wikilink in an imported file is resolved from that
      // file's directory (#728), matching how #727 resolves its other relative
      // paths. Bare self-links (`[[#Links]]`) stay on the rendered page.
      test.each(['relative', 'shortest', 'absolute'] as const)(
        'resolves from the imported file directory (wikilinkResolution %s)',
        async (wikiLinkResolution) => {
          const resolving = await Notebook.init({
            notebookPath: tmp,
            config: { markdownParser, wikiLinkResolution },
          });
          // From the root of the project: an import is read by the
          // resolution mode too.
          const html = await render(
            `${LINKS}\n@import "/docs/sub/links.md"\n`,
            { of: resolving },
          );

          const $ = load(html);
          const hrefs = $('a')
            .map((_, link) => $(link).attr('href'))
            .get();
          // Those of the page, then those of the imported file.
          expect(hrefs).toHaveLength(8);
          if (wikiLinkResolution === 'relative') {
            expect(hrefs.slice(4)).toEqual([
              fileUrl('docs/sub/other.md'),
              fileUrl('docs/sub/sub/other.md'),
              fileUrl('docs/sub/deep/target.md'),
              hrefs[3],
            ]);
          } else {
            expect(hrefs.slice(4)).toEqual(hrefs.slice(0, 4));
          }
        },
      );

      test('resolves from the imported file directory in the second of two imported files', async () => {
        // The page's own wikilink stands between the two files.
        const html = await render(
          `${LINKS}\n@import "/docs/sub/links.md"\n\nown [[other]]\n\n@import "/docs/sub/links.md"\n`,
        );

        const $ = load(html);
        const hrefs = $('a')
          .map((_, link) => $(link).attr('href'))
          .get();
        const expectedImported = [
          fileUrl('docs/sub/other.md'),
          fileUrl('docs/sub/sub/other.md'),
          fileUrl('docs/sub/deep/target.md'),
          hrefs[3],
        ];
        // Those of the page, of the first file, of the page again, of the
        // second file.
        expect(hrefs).toHaveLength(13);
        expect(hrefs.slice(4, 8)).toEqual(expectedImported);
        expect(hrefs[8]).toBe(hrefs[0]);
        expect(hrefs.slice(9)).toEqual(expectedImported);
      });

      test('a note embedded in a line of the page that imports a file', async () => {
        const html = await render('An ![[sub/a]] inside a line.\n');

        // The embedding is a page of its own, with a token of its own: the
        // markers of its import are taken out there.
        expect(html).not.toContain('crossnote-import');
        expect(sources(html)).toMatchObject({
          '': fileUrl('docs/sub/img/x.png'),
          'deep': fileUrl('docs/sub/deep/img/w.png'),
        });
      });
    });

    describe('the pandoc family, which reads the lines in the page', () => {
      const transform = (
        markdown: string,
        markdownParser: 'pandoc' | 'markdown-it',
      ) =>
        transformMarkdown(markdown, {
          fileDirectoryPath: path.join(tmp, 'docs'),
          projectDirectoryPath: tmp,
          filesCache: {},
          useRelativeFilePath: false,
          forPreview: false,
          markdownParser,
          protocolsWhiteListRegExp: /^(http:\/\/|https:\/\/|file:\/\/)/,
          notebook,
        });

      test('the paths of the file are made paths from the root of the project', async () => {
        const { outputString } = await transform(PAGE, 'pandoc');

        expect(outputString).toContain('![](/docs/sub/img/x.png )');
        expect(outputString).toContain('(/docs/sub/img/with%20space.png )');
        expect(outputString).toContain(
          '<img src="/docs/sub/img/z.png" alt="raw">',
        );
        expect(outputString).toContain('[a link](/docs/sub/other.md )');
        // What the page itself names is left to the page.
        expect(outputString).toContain('![page](img/main.png)');
      });

      test('a file from the web has no directory here', async () => {
        const fetch = global.fetch;
        global.fetch = jest.fn(async () => ({
          ok: true,
          text: async () => '# Remote\n\n![](img/r.png)\n',
        })) as unknown as typeof fetch;
        try {
          const imported = '@import "https://example.com/r.md"\n';
          const { outputString } = await transform(imported, 'pandoc');
          expect(outputString).toContain('![](img/r.png)');

          // Rendered as a document of its own, it stands between no markers.
          const embedded = (
            await transform(imported, 'markdown-it')
          ).outputString.match(/embedding="([^"]+)"/)?.[1];
          expect(decodeURIComponent(atob(embedded ?? ''))).toBe(
            '\n# Remote {#remote }\n\n![](img/r.png)\n  ',
          );
        } finally {
          global.fetch = fetch;
        }
      });

      test('the markdown export writes the paths relative to the page', async () => {
        const engine = notebook.getNoteMarkdownEngine(page());
        const exported = await engine.markdownExport();

        const text = fs.readFileSync(exported, 'utf8');
        expect(text).toContain('![](sub/img/x.png )');
        expect(text).toContain('[a link](sub/other.md )');
        expect(text).toContain('![page](img/main.png )');
      });
    });
  },
);
