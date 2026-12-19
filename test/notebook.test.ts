import * as path from 'path';
import { Notebook, parseNotebookPath } from '../src/notebook';
import { MarkdownParser, NotebookConfig } from '../src/notebook/types';

describe('Notebook notebookPath parsing', () => {
  test('a native Windows drive path keeps its drive instead of parsing it as a scheme', () => {
    // `URI.parse('C:\\notes')` reads `C` as the scheme and drops the drive
    // from the path; the remainder only works while the process cwd shares
    // the drive (`crossnote serve D:\notes` from a `C:` cwd breaks).
    const uri = parseNotebookPath('C:\\notes\\docs');
    expect(uri.scheme).toBe('file');
    expect(uri.fsPath.toLowerCase().replace(/\//g, '\\')).toContain(
      'c:\\notes\\docs',
    );
  });

  test('scheme-bearing inputs and POSIX paths parse unchanged', () => {
    expect(parseNotebookPath('file:///c%3A/notes/docs').scheme).toBe('file');
    expect(parseNotebookPath('untitled:Untitled-1').scheme).toBe('untitled');
    // vscode-uri defaults an empty scheme to `file` on Windows only.
    expect(['', 'file']).toContain(parseNotebookPath('/tmp/notes').scheme);
    expect(parseNotebookPath('/tmp/notes').path).toBe('/tmp/notes');
  });

  test('Notebook.init with a native filesystem path keeps the real root', async () => {
    const notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: {},
    });
    // On Windows the native spelling is a drive path; the notebook root
    // must keep the drive (`C:\`, case-insensitively — vscode-uri
    // lowercases it in fsPath) rather than become drive-relative (`\`).
    expect(path.parse(notebook.notebookPath.fsPath).root.toLowerCase()).toBe(
      path.parse(path.resolve(__dirname)).root.toLowerCase(),
    );
  });
});

describe('Notebook markdown-yo rendering', () => {
  test('the legacy markdownParser spelling markdown_yo still selects markdown-yo', async () => {
    const notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      // Written before the package rename (#546); the old spelling must
      // not silently fall back to markdown-it.
      config: {
        markdownParser: 'markdown_yo' as MarkdownParser,
      },
    });

    expect(notebook.config.markdownParser).toBe('markdown-yo');
    // init awaits the WASM load only when the parser is selected, so the
    // renderer being ready here proves the alias took effect at init time.
    expect(notebook.markdownYoRenderer).not.toBeNull();

    notebook.updateConfig({ markdownParser: 'markdown-it' });
    notebook.updateConfig({
      markdownParser: 'markdown_yo' as MarkdownParser,
    });
    expect(notebook.config.markdownParser).toBe('markdown-yo');
  });

  test('renderMarkdown applies updated config to markdown-yo renders', async () => {
    const notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: {
        markdownParser: 'markdown-yo',
        enableTypographer: false,
      },
    });

    // The WASM module must actually load — every other markdown-yo
    // expectation also holds via the silent markdown-it fallback, so a
    // broken package (e.g. a tarball missing the .wasm file) would
    // otherwise pass unnoticed.
    expect(notebook.markdownYoRenderer).not.toBeNull();

    expect(notebook.renderMarkdown('"test"', { isForPreview: true })).toContain(
      '&quot;test&quot;',
    );

    notebook.updateConfig({ enableTypographer: true });

    expect(notebook.renderMarkdown('"test"', { isForPreview: true })).toContain(
      '“test”',
    );
  });

  test('markdown-yo renders a wikilink as markdown-it does, and a parser switch takes effect', async () => {
    const notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: {
        markdownParser: 'markdown-yo',
      },
    });
    expect(notebook.markdownYoRenderer).not.toBeNull();
    const render = jest.spyOn(notebook.markdownYoRenderer!, 'render');

    const html = notebook.renderMarkdown('[[My Note]]', { isForPreview: true });
    expect(html).toContain('href="My Note.md"');
    expect(render).toHaveBeenCalledTimes(1);

    notebook.updateConfig({ markdownParser: 'markdown-it' });

    // The same HTML, and not from markdown-yo this time.
    expect(notebook.renderMarkdown('[[My Note]]', { isForPreview: true })).toBe(
      html,
    );
    expect(render).toHaveBeenCalledTimes(1);
  });

  test('buildMarkdownYoOptions follows the configuration', async () => {
    const notebook = await Notebook.init({
      notebookPath: path.resolve(__dirname, './markdown/test-files'),
      config: {
        markdownParser: 'markdown-yo',
      },
    });

    // The default configuration: what `initMarkdownIt` loads unconditionally
    // is on, and every option a config entry gates follows that entry.
    expect(notebook.buildMarkdownYoOptions(true)).toEqual({
      html: true,
      typographer: false,
      breaks: true,
      linkify: true,
      subscript: true,
      superscript: true,
      mark: true,
      footnote: true,
      deflist: true,
      abbr: true,
      admonition: true,
      callout: true,
      codeBlockRole: true,
      attributes: true,
      colonFence: true,
      embedding: true,
      svgDataUri: true,
      emoji: true,
      wikilink: true,
      wikilinkGithubStyle: false,
      critic: false,
      tag: true,
      html5Embed: false,
      html5EmbedUseImageSyntax: true,
      html5EmbedUseLinkSyntax: false,
      html5EmbedAllowHttp: false,
      html5EmbedAudioAttributes: 'controls preload="metadata" width="320"',
      html5EmbedVideoAttributes:
        'controls preload="metadata" width="320" height="240"',
      math: true,
      mathInlineDelimiters: [
        ['$', '$'],
        ['\\(', '\\)'],
      ],
      mathBlockDelimiters: [
        ['$$', '$$'],
        ['\\[', '\\]'],
      ],
      sourceMap: true,
    });

    notebook.updateConfig({
      breakOnSingleNewLine: false,
      enableLinkify: false,
      enableTagSyntax: false,
      useGitHubStylePipedLink: true,
      enableHTML5Embed: true,
      HTML5EmbedUseLinkSyntax: true,
      HTML5EmbedIsAllowedHttp: true,
      mathRenderingOption: 'None',
    });

    expect(notebook.buildMarkdownYoOptions(false)).toMatchObject({
      breaks: false,
      linkify: false,
      tag: false,
      wikilinkGithubStyle: true,
      html5Embed: true,
      html5EmbedUseLinkSyntax: true,
      html5EmbedAllowHttp: true,
      math: false,
      sourceMap: false,
    });
  });

  test('buildMarkdownYoBinaryArgs passes every option to the native binary', async () => {
    const flagsOf = async (config: Partial<NotebookConfig>) => {
      const notebook = await Notebook.init({
        notebookPath: path.resolve(__dirname, './markdown/test-files'),
        config: { markdownParser: 'markdown-yo', ...config },
      });
      return notebook.buildMarkdownYoBinaryArgs(
        notebook.buildMarkdownYoOptions(false),
      );
    };
    const includes = (flags: string[], ...run: string[]) => {
      for (let i = 0; i + run.length <= flags.length; i++) {
        if (run.every((flag, j) => flags[i + j] === flag)) return true;
      }
      return false;
    };

    // The default configuration: `breaks` too, which the CLI did not take
    // before markdown-yo 0.0.36 and the binary path used to drop.
    const flags = await flagsOf({});
    for (const flag of [
      '--breaks',
      '--linkify',
      '--tag',
      '--attributes',
      '--colon-fence',
      '--embedding',
      '--svg-data-uri',
      '--code-block-role',
      '--math',
    ]) {
      expect(flags).toContain(flag);
    }
    expect(includes(flags, '--math-inline-delim', '$', '$')).toBe(true);
    expect(flags.at(-1)).toBe('-'); // read the markdown from stdin
    expect(
      flags.filter(
        (flag) =>
          flag === '--typographer' ||
          flag === '--critic' ||
          flag.startsWith('--html5-embed') ||
          flag === '--source-map',
      ),
    ).toEqual([]);

    // What is off is not passed.
    const off = await flagsOf({
      breakOnSingleNewLine: false,
      enableLinkify: false,
      enableTagSyntax: false,
      enableTypographer: true,
      enableCriticMarkupSyntax: true,
    });
    expect(off).not.toContain('--breaks');
    expect(off).not.toContain('--linkify');
    expect(off).not.toContain('--tag');
    expect(off).toContain('--typographer');
    expect(off).toContain('--critic');

    // The embeds, with their options, and a delimiter pair as three arguments.
    const embed = await flagsOf({
      enableHTML5Embed: true,
      HTML5EmbedUseImageSyntax: false,
      HTML5EmbedUseLinkSyntax: true,
      HTML5EmbedIsAllowedHttp: true,
      HTML5EmbedAudioAttributes: 'controls loop',
      mathInlineDelimiters: [['\\(', '\\)']],
    });
    for (const flag of [
      '--html5-embed',
      '--no-html5-embed-image-syntax',
      '--html5-embed-link-syntax',
      '--html5-embed-allow-http',
    ]) {
      expect(embed).toContain(flag);
    }
    expect(includes(embed, '--html5-embed-audio-attrs', 'controls loop')).toBe(
      true,
    );
    expect(includes(embed, '--math-inline-delim', '\\(', '\\)')).toBe(true);

    // An empty string is the configuration's attributes: the WASM is given
    // it, so the binary is too, rather than the default's.
    const bare = await flagsOf({
      enableHTML5Embed: true,
      HTML5EmbedAudioAttributes: '',
      HTML5EmbedVideoAttributes: '',
    });
    expect(includes(bare, '--html5-embed-audio-attrs', '')).toBe(true);
    expect(includes(bare, '--html5-embed-video-attrs', '')).toBe(true);
  });
});
