/**
 * Where click to zoom (`src/webview/mermaid-zoom.ts`) is loaded: by the page of
 * a preview from the build directory, and inline in an HTML export that has a
 * Mermaid diagram — not in a presentation, not on paper, and not with
 * `enableMermaidZoom` off. What it does is in
 * `test/browser/mermaid-zoom.spec.ts`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { MarkdownEngine } from '../src/markdown-engine';
import { Notebook } from '../src/notebook';
import { getDefaultNotebookConfig, WebviewConfig } from '../src/notebook/types';
import {
  getCrossnoteBuildDirectory,
  setCrossnoteBuildDirectory,
} from '../src/utility';

const SCRIPT = 'window.MERMAID_ZOOM_SCRIPT = "</script>";';
const STYLE = '.MERMAID_ZOOM_STYLE{color:red}';
const DIAGRAM = '<div class="mermaid">graph TD; A-->B;</div>';

describe('click to zoom a Mermaid diagram', () => {
  track();

  const originalBuildDirectory = getCrossnoteBuildDirectory();
  let buildDirectory: string;
  let notebookPath: string;

  beforeEach(() => {
    buildDirectory = mkdirSync({ prefix: 'xnote-zoom-build' });
    notebookPath = mkdirSync({ prefix: 'xnote-zoom' });
    for (const [file, content] of [
      ['webview/mermaid-zoom.js', SCRIPT],
      ['styles/mermaid-zoom.css', STYLE],
      // Read for the export of a presentation.
      ['dependencies/reveal/css/reveal.css', ''],
    ]) {
      fs.mkdirSync(path.dirname(path.join(buildDirectory, file)), {
        recursive: true,
      });
      fs.writeFileSync(path.join(buildDirectory, file), content);
    }
    setCrossnoteBuildDirectory(buildDirectory);
  });

  afterEach(() => {
    setCrossnoteBuildDirectory(originalBuildDirectory);
    jest.restoreAllMocks();
  });

  async function engineWith(enableMermaidZoom?: boolean) {
    const notebook = await Notebook.init({
      notebookPath,
      config: {
        markdownParser: 'markdown-it',
        markdownYoBinaryPath: '',
        ...(enableMermaidZoom === undefined ? {} : { enableMermaidZoom }),
      },
    });
    return new MarkdownEngine({
      notebook,
      filePath: path.join(notebookPath, 'note.md'),
    });
  }

  test('is on by default', () => {
    expect(getDefaultNotebookConfig().enableMermaidZoom).toBe(true);
  });

  describe('HTML export', () => {
    async function exported({
      body = DIAGRAM,
      enableMermaidZoom,
      yamlConfig = {},
      ...options
    }: {
      body?: string;
      enableMermaidZoom?: boolean;
      yamlConfig?: Record<string, unknown>;
      isForPrint?: boolean;
      isForPrince?: boolean;
      offline?: boolean;
      embedOfflineAssets?: boolean;
    } = {}) {
      const engine = await engineWith(enableMermaidZoom);
      return engine.generateHTMLTemplateForExport(body, yamlConfig, {
        isForPrint: false,
        isForPrince: false,
        offline: false,
        embedLocalImages: false,
        ...options,
      });
    }

    test.each([
      ['with scripts from the CDN', {}],
      ['offline', { offline: true }],
      ['offline in one file', { offline: true, embedOfflineAssets: true }],
    ])('%s carries it inline', async (_what, options) => {
      const html = await exported(options);

      expect(html).toContain(STYLE);
      expect(html).toContain('window.MERMAID_ZOOM_SCRIPT = "<\\/script>";');
      expect(html).not.toMatch(/(?:src|href)="[^"]*mermaid-zoom/);
    });

    test.each([
      ['without a diagram', { body: '<p>hello</p>' }],
      ['with enableMermaidZoom off', { enableMermaidZoom: false }],
      ['for print', { isForPrint: true }],
      ['for Prince', { isForPrince: true }],
      [
        'of a presentation',
        { yamlConfig: { isPresentationMode: true }, offline: true },
      ],
    ])('%s does not carry it', async (_what, options) => {
      expect(await exported(options)).not.toContain('MERMAID_ZOOM');
    });

    test('goes on, and says so, where the build directory lacks the files', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      fs.unlinkSync(path.join(buildDirectory, 'webview/mermaid-zoom.js'));

      const html = await exported();

      expect(html).toContain(DIAGRAM);
      expect(html).not.toContain('MERMAID_ZOOM');
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Mermaid zoom'),
        expect.objectContaining({
          message: expect.stringContaining('mermaid-zoom.js'),
        }),
      );
    });
  });

  describe('preview', () => {
    async function preview(markdown: string, enableMermaidZoom?: boolean) {
      const engine = await engineWith(enableMermaidZoom);
      return engine.generateHTMLTemplateForPreview({
        inputString: markdown,
        config: {} as WebviewConfig,
        vscodePreviewPanel: null,
      });
    }

    // Also without a diagram: the next edit can bring one.
    test('loads it from the build directory', async () => {
      const html = await preview('# hello');

      expect(html).toMatch(
        /<link rel="stylesheet" href="[^"]*\/styles\/mermaid-zoom\.css">/,
      );
      expect(html).toMatch(
        /<script defer src="[^"]*\/webview\/mermaid-zoom\.js"><\/script>/,
      );
    });

    test('does not load it with enableMermaidZoom off', async () => {
      expect(await preview('# hello', false)).not.toContain('mermaid-zoom.');
    });

    test('does not load it for a presentation', async () => {
      const html = await preview(
        '---\npresentation:\n  width: 960\n---\n\n<!-- slide -->\n\n# A',
      );

      expect(html).toContain('data-presentation-mode');
      expect(html).not.toContain('mermaid-zoom.');
    });
  });
});
