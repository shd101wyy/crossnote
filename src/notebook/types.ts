import { KatexOptions } from 'katex';
import type { MarkdownItOptions } from 'markdown-it';
import { MermaidConfig } from 'mermaid';
import { JsonObject } from 'type-fest';
import { Note } from './note';
import { Reference } from './reference';

export type { KatexOptions } from 'katex';
export type { MermaidConfig } from 'mermaid';
export const IS_NODE = typeof window === 'undefined';

export type MarkdownParser = 'markdown-it' | 'pandoc' | 'markdown-yo';

export type FileSystemStats = {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  isFile: () => boolean;
  isDirectory: () => boolean;
  /**
   * Must describe the entry itself (lstat semantics), not the link
   * target: the note-index walk relies on it to refuse following
   * symbolic links out of the notebook root. A custom `FileSystemApi`
   * implementor that always returns `false` silently loses that
   * containment.
   */
  isSymbolicLink: () => boolean;
};

export type FileSystemApi = {
  readFile: (path: string, encoding?: BufferEncoding) => Promise<string>;
  writeFile: (
    path: string,
    content: string,
    encoding?: BufferEncoding,
  ) => Promise<void>;
  mkdir: (path: string) => Promise<void>;
  exists: (path: string) => Promise<boolean>;
  stat: (path: string) => Promise<FileSystemStats>;
  readdir: (path: string) => Promise<string[]>;
  unlink: (path: string) => Promise<void>;
};

export type ExtendedMarkdownItOptions = {
  /**
   * Whether to enable the sourceMap
   */
  sourceMap?: boolean;
} & MarkdownItOptions;

export type MathRenderingOption = 'None' | 'KaTeX' | 'MathJax';

export interface ParserConfig {
  onWillParseMarkdown: (markdown: string) => Promise<string>;
  // NOTE: We disabled this for now
  // opts: { cheerio: CheerioAPI }
  onDidParseMarkdown: (html: string) => Promise<string>;
}

export type PreviewTheme =
  | 'atom-dark.css'
  | 'atom-light.css'
  | 'atom-material.css'
  | 'github-dark.css'
  | 'github-light.css'
  | 'gothic.css'
  | 'medium.css'
  | 'monokai.css'
  | 'newsprint.css'
  | 'night.css'
  | 'none.css'
  | 'one-dark.css'
  | 'one-light.css'
  | 'solarized-dark.css'
  | 'solarized-light.css'
  | 'vscode.css'
  | 'vue.css';

export type CodeBlockTheme =
  | 'auto.css'
  | 'default.css'
  | 'atom-dark.css'
  | 'atom-light.css'
  | 'atom-material.css'
  | 'coy.css'
  | 'darcula.css'
  | 'dark.css'
  | 'funky.css'
  | 'github.css'
  | 'github-dark.css'
  | 'hopscotch.css'
  | 'monokai.css'
  | 'okaidia.css'
  | 'one-dark.css'
  | 'one-light.css'
  | 'pen-paper-coffee.css'
  | 'pojoaque.css'
  | 'solarized-dark.css'
  | 'solarized-light.css'
  | 'twilight.css'
  | 'vscode.css'
  | 'vue.css'
  | 'vs.css'
  | 'xonokai.css';

export type RevealJsTheme =
  | 'beige.css'
  | 'black.css'
  | 'black-contrast.css'
  | 'blood.css'
  | 'dracula.css'
  | 'league.css'
  | 'moon.css'
  | 'night.css'
  | 'serif.css'
  | 'simple.css'
  | 'sky.css'
  | 'solarized.css'
  | 'vscode.css'
  | 'white.css'
  | 'white-contrast.css'
  | 'none.css';

export type MermaidTheme = 'default' | 'forest' | 'dark' | 'neutral' | 'null';

/**
 * How browser/HTML exports pick their color scheme.
 *
 * - `'theme'` — the export renders in the configured preview/code block
 *   themes on every machine, regardless of the reader's OS color scheme.
 * - `'auto'` — paired light/dark themes are embedded so the export
 *   follows the reader's system color scheme (`prefers-color-scheme`).
 */
export type ExportColorScheme = 'theme' | 'auto';

/**
 * How YAML front matter is rendered.  `'table'` lays keys out as
 * columns (one header row); `'vertical table'` lays out one key/value
 * pair per row, which stays readable when there are many keys or long
 * values.  `'code'`/`'code block'` are the same option — hosts pick
 * the spelling shown in their settings UI.
 */
export type FrontMatterRenderingOption =
  | 'none'
  | 'table'
  | 'vertical table'
  | 'code'
  | 'code block';

export type WikiLinkTargetFileNameChangeCase =
  | 'none'
  | 'camelCase'
  | 'pascalCase'
  | 'kebabCase'
  | 'snakeCase'
  | 'constantCase'
  | 'trainCase'
  | 'adaCase'
  | 'cobolCase'
  | 'dotNotation'
  | 'pathCase'
  | 'spaceCase'
  | 'capitalCase'
  | 'lowerCase'
  | 'upperCase';

export type WikiLinkResolution = 'shortest' | 'relative' | 'absolute';

export interface NotebookConfig {
  /**
   * The files of extensions to be included in the notebook
   * @default [".md", ".markdown", ".mdown", ".mkdn", ".mkd", ".rmd", ".qmd", ".mdx"]
   */
  markdownFileExtensions: string[];
  /**
   * Global custom CSS styles.
   *
   * This will be inserted into HTML `<style>` tag.
   *
   * @default `${notebookPath}/.crossnote/style.less` or  `''`
   */
  globalCss: string;

  /**
   * The content to be included in HTML `<head>` tag.
   * This is useful for adding custom styles or scripts.
   */
  includeInHeader: string;

  /**
   * Mermaid configuration.
   *
   * @default Defined in `${notebookPath}/.crossnote/configs.js` or `{ startOnLoad: false }`
   */
  mermaidConfig: MermaidConfig;

  /**
   * MathJax configuration.
   *
   * https://docs.mathjax.org/en/latest/options/index.html
   *
   * Default: Defined in `${notebookPath}/.crossnote/configs.js` or
   * ```
   * {
   *   tex: {},
   *   options: {},
   * }
   */
  mathjaxConfig: JsonObject;

  /**
   * KaTeX configuration.
   *
   * https://katex.org/docs/options.html
   *
   * @default Defined in `${notebookPath}/.crossnote/configs.js` or `{ macros: {} }`
   */
  katexConfig: KatexOptions;

  /**
   * Markdown parser to use for rendering.
   *
   * - `'markdown-it'` (default) — built-in markdown-it renderer
   * - `'pandoc'` — render via Pandoc (requires Pandoc installed)
   * - `'markdown-yo'` — render via markdown-yo (WASM or native binary)
   *
   * @default 'markdown-it'
   */
  markdownParser: MarkdownParser;

  /**
   * Path to the `markdown-yo` native binary.
   *
   * When set, crossnote will invoke this binary (via stdin/stdout) instead of
   * the bundled WASM module when `markdownParser` is `'markdown-yo'`.
   *
   * **Performance note:** the native binary is faster for files under ~300 KB
   * (roughly 6× faster than WASM due to lower per-call overhead). For very
   * large files (>500 KB) the subprocess I/O cost may exceed the WASM render
   * time, so WASM (the default) is preferable in those cases.
   *
   * Supports `$HOME` and `~` variable substitution.
   *
   * @default `''` (use WASM)
   */
  markdownYoBinaryPath: string;

  /**
   * Parser configuration.
   *
   * @default `${notebookPath}/.crossnote/parser.js` or `{}`
   */
  parserConfig: ParserConfig;

  /**
   * Whether to enable preview zen mode.
   * Enable this option will hide unnecessary UI elements in preview unless your mouse is over it.
   */
  enablePreviewZenMode: boolean;

  /**
   * Whether clicking a Mermaid diagram opens it in an overlay where it can be
   * zoomed and panned, in the preview and in HTML exports (not in
   * presentations or on paper).
   */
  enableMermaidZoom: boolean;

  /**
   * Whether to break on single new line.
   *
   * If set to `false`, then two spaces at the end of line will be required to break a line.
   *
   * @default true
   */
  breakOnSingleNewLine: boolean;
  /**
   * Whether to enable typographer.
   *
   * @default false
   */
  enableTypographer: boolean;
  /**
   * Whether to enable wiki link syntax.
   *
   * @default true
   */
  enableWikiLinkSyntax: boolean;

  /**
   * Controls how bare-filename wiki links (e.g. `[[Note]]`) are
   * resolved to a file path.
   *
   * - `'relative'` — resolve relative to the current note's directory
   * - `'shortest'` — search all notes by filename, preferring the
   *    shortest unique path
   * - `'absolute'` — resolve from the notebook root
   *
   * Links starting with `/` always resolve from the notebook root,
   * regardless of this setting.
   *
   * @default 'relative'
   */
  wikiLinkResolution: WikiLinkResolution;

  /**
   * The file extension for the link in wikilink if the link does not have an extension.
   *
   * @default '.md'
   */
  wikiLinkTargetFileExtension: string;

  /**
   * The case for the file name in wikilink.
   * If the value is `none`, then the file name will not be changed.
   * Otherwise, the file name will be transformed to the specified case.
   * You can read https://www.npmjs.com/package/case-anything for more details.
   */
  wikiLinkTargetFileNameChangeCase: WikiLinkTargetFileNameChangeCase;
  /**
   * Whether to enable linkify.
   *
   * @default true
   */
  enableLinkify: boolean;
  /**
   * Whether to use GitHub style piped link.
   * - GitHub style: `[[ text | link ]]`
   * - Wiki style: `[[ link | text ]]`
   * @default false
   */
  useGitHubStylePipedLink: boolean;
  /**
   * Whether to enable emoji syntax.
   *
   * @default true
   */
  enableEmojiSyntax: boolean;
  /**
   * Whether to enable extended table syntax.
   *
   * @default false
   */
  enableExtendedTableSyntax: boolean;
  /**
   * Whether to enable critic markup syntax.
   *
   * @default false
   */
  enableCriticMarkupSyntax: boolean;
  /**
   * Whether to render `[ ]`, `[x]` and `[X]` anywhere in a line as task
   * checkboxes, not only after the bullet of a list item.
   *
   * @default false
   */
  enableTaskCheckboxSyntax: boolean;
  /**
   * Whether to enable tag syntax.
   *
   * When enabled, `#tag-name` patterns in body text are rendered as
   * tag elements (`<span class="tag">`). Supports nested tags like
   * `#parent/child`.
   *
   * @default true
   */
  enableTagSyntax: boolean;
  /**
   * The protocols white list.
   *
   * @default `http://, https://, atom://, file://, mailto:, tel:`
   */
  protocolsWhiteList: string;
  /**
   * The math rendering option.
   *
   * @default `KaTeX`
   */
  mathRenderingOption: MathRenderingOption;
  /**
   * The math delimiters for inline math.
   *
   * For example, `[["$", "$"]]` will render `$x$` as inline math.
   *
   * @default [['$', '$'], ['\\(', '\\)']]
   */
  mathInlineDelimiters: string[][];
  /**
   * The math delimiters for block math.
   *
   * For example, `[["$$", "$$"]]` will render `$$x$$` as block math.
   *
   * @default [['$$', '$$'], ['\\[', '\\]']]
   */
  mathBlockDelimiters: string[][];
  /**
   * The online math rendering service used for markdown export.
   *
   * @default `https://latex.codecogs.com/gif.latex`
   */
  mathRenderingOnlineService: string;
  /**
   * The script source for MathJax.
   *
   * @default `https://cdn.jsdelivr.net/npm/mathjax@4/tex-mml-chtml.js`
   */
  mathjaxScriptSrc: string;
  /**
   * The code block theme.
   *
   * @default `auto.css`
   */
  codeBlockTheme: CodeBlockTheme;
  /**
   * The preview theme.
   *
   * @default `github-light.css`
   */
  previewTheme: PreviewTheme;
  /**
   * How browser/HTML exports pick their color scheme: render in the
   * configured themes everywhere (`'theme'`), or follow the reader's
   * system color scheme by embedding light/dark theme pairs (`'auto'`).
   * Paper output (Chrome PDF / Prince) is not affected and keeps its
   * forced-light behavior when `printBackground` is off.
   *
   * Overridable per document with front matter
   * `html: { export_color_scheme: auto }`.
   *
   * @default `theme`
   */
  exportColorScheme: ExportColorScheme;
  /**
   * The reveal.js theme.
   *
   * @default `white.css`
   */
  revealjsTheme: RevealJsTheme;
  /**
   * The mermaid theme.
   *
   * @default `default`
   */
  mermaidTheme: MermaidTheme;
  /**
   * The front matter rendering option.
   *
   * @default `none`
   */
  frontMatterRenderingOption: FrontMatterRenderingOption;
  /**
   * The folder path for storing images.
   *
   * @default `/assets`
   */
  imageFolderPath: string;
  /**
   * Whether to print background for file export.
   *
   * @default false
   */
  printBackground: boolean;
  /**
   * The path of Chrome or Chromium.
   *
   * This is used for puppeteer to generate pdf or images.
   *
   * @default ''
   */
  chromePath: string;
  /**
   * The path of ImageMagick.
   *
   * This is used for converting svg to png.
   *
   * @default ''
   */
  imageMagickPath: string;
  /**
   * The path of the `pandoc` command.
   *
   * @default `pandoc`
   */
  pandocPath: string;
  /**
   * The pandoc markdown flavor.
   *
   * @default `markdown-raw_tex+tex_math_single_backslash`
   */
  pandocMarkdownFlavor: string;
  /**
   * The arguments for running the `pandoc` command.
   *
   * @default []
   */
  pandocArguments: string[];
  /**
   * The latex engine.
   *
   * @default `pdflatex`
   */
  latexEngine: string;
  /**
   * Whether to enable script execution.
   *
   * **Note:** This is dangerous and should be used with caution.
   *
   * @default false
   */
  enableScriptExecution: boolean;
  /**
   * Whether to enable HTML5 embed.
   *
   * **Note:** This is dangerous and should be used with caution.
   *
   * @default false
   */
  enableHTML5Embed: boolean;
  /**
   * Whether to use image syntax for HTML5 embed.
   *
   * @default true
   */
  HTML5EmbedUseImageSyntax: boolean;
  /**
   * Whether to use link syntax for HTML5 embed.
   *
   * @default false
   */
  HTML5EmbedUseLinkSyntax: boolean;
  /**
   * Whether to allow HTTP protocol for HTML5 embed.
   *   *
   * @default false
   */
  HTML5EmbedIsAllowedHttp: boolean;
  /**
   * The audio attributes for HTML5 embed.
   *
   * @default `controls preload="metadata" width="320"`
   */
  HTML5EmbedAudioAttributes: string;
  /**
   * The video attributes for HTML5 embed.
   *
   * @default `controls preload="metadata" width="320" height="240"`
   */
  HTML5EmbedVideoAttributes: string;
  /**
   * The timeout for puppeteer to wait for the page to be loaded.
   *
   * Increase the timeout if the exported file is incomplete.
   *
   * @default 0
   */
  puppeteerWaitForTimeout: number;
  /**
   * The arguments for running puppeteer.
   *
   * @default []
   */
  puppeteerArgs: string[];
  /**
   * The PlantUML server.
   *
   * If this is set, then `plantumlJarPath` will be ignored.
   *
   * You run start a plantuml server by running:
   *
   * $ docker run -d -p 8080:8080 plantuml/plantuml-server:jetty
   *
   * @default ''
   */
  plantumlServer: string;
  /**
   * The path of the plantuml.jar file.
   *
   * The plantuml.jar file could be downloaded from https://sourceforge.net/projects/plantuml/
   *
   * @default ''
   */
  plantumlJarPath: string;
  /**
   * The host of jsdelivr CDN.
   *
   * @default `cdn.jsdelivr.net`
   */
  jsdelivrCdnHost: string;
  /**
   * The Kroki server used to render diagrams.
   *
   * @default `https://kroki.io`
   */
  krokiServer: string;
  /**
   * The WebSequenceDiagrams server URL.
   *
   * @default `https://www.websequencediagrams.com`
   */
  webSequenceDiagramsServer: string;
  /**
   * API key for WebSequenceDiagrams. Required for wider diagram sizes.
   *
   * @default ''
   */
  webSequenceDiagramsApiKey: string;
  /**
   * Path to the D2 executable.
   *
   * @default `d2`
   */
  d2Path: string;
  /**
   * Default layout engine for D2 diagrams.
   *
   * @default `dagre`
   */
  d2Layout: string;
  /**
   * Default theme ID for D2 diagrams.
   *
   * @default 0
   */
  d2Theme: number;
  /**
   * Whether to render D2 diagrams in sketch (hand-drawn) style.
   *
   * @default false
   */
  d2Sketch: boolean;
  /**
   * Whether the current environment is VSCode.
   *
   * @default false
   */
  isVSCode: boolean;

  /**
   * Whether to use a native VS Code-style context menu in the preview.
   *
   * When enabled, the right-click context menu inherits VS Code's theme
   * colors and font instead of using the preview theme's styling.
   *
   * Only takes effect when running inside VS Code.
   *
   * @default false
   */
  useVSCodeThemeForContextMenu: boolean;

  /**
   * Whether to show the custom context menu in the preview.
   *
   * When disabled, right-clicks fall through to the browser's native
   * context menu (with its usual copy/paste entries).
   *
   * @default `true`
   */
  enablePreviewContextMenu: boolean;

  /**
   * Whether the context menu of the preview fades in and out.
   *
   * When disabled, neither the menu nor its submenus fade: the menu opens at
   * once, and Escape or a click outside closes it at once, as the menus of VS
   * Code do.
   *
   * @default `true`
   */
  enablePreviewContextMenuAnimation: boolean;

  /**
   * Whether scrolling with the mouse wheel while holding `Ctrl` (or `Cmd` on
   * macOS) zooms the preview in and out.
   *
   * When disabled, `Ctrl`/`Cmd` + mouse wheel leaves the preview's zoom level
   * unchanged; other zoom controls (keyboard shortcuts, context menu, footer
   * buttons, commands) continue to work.
   *
   * @default `true`
   */
  mouseWheelZoom: boolean;

  /**
   * Whether to always show backlinks in preview.
   */
  alwaysShowBacklinksInPreview: boolean;

  /**
   * Maximum size (in bytes) of a markdown file that crossnote will
   * load into the in-memory index.  Files larger than this are
   * skipped during `refreshNotes` — they won't appear in
   * autocomplete / backlinks / tag panel, and clicking a wikilink to
   * them still opens the file (they're just not indexed).
   *
   * Prevents pathological cases where a committed log / data dump
   * with a `.md` extension would otherwise pin its full contents in
   * memory plus a fully-parsed markdown-it token tree.
   *
   * Set to `0` to disable the cap entirely.
   *
   * @default 5_242_880  (5 MiB)
   */
  maxNoteFileSize: number;
}

export function getDefaultMermaidConfig(): MermaidConfig {
  return {
    startOnLoad: false,
  };
}

export function getDefaultMathjaxConfig(): JsonObject {
  return {
    tex: {},
    options: {
      // MathJax 4's combined `tex-mml-chtml` component bundles the a11y
      // speech-rule-engine and runs semantic *enrichment* (speech generation)
      // on every typeset. That enrichment is ~95% of MathJax 4's per-formula
      // cost and is the reason a preview with many formulas re-renders slowly
      // on every edit (shd101wyy/vscode-markdown-preview-enhanced#2312).
      // Disable it by default to restore MathJax-3-like typeset performance;
      // users who need screen-reader speech can set this back to `true` in
      // their `mathjaxConfig`. NOTE: MathJax ignores this flag when it is set
      // in the config block, so the engine re-applies it onto the live
      // MathDocument via a `startup.ready` hook (see markdown-engine).
      enableEnrichment: false,
    },
    loader: {},
  };
}

export function getDefaultKatexConfig(): KatexOptions {
  return {
    macros: {},
  };
}

export function getDefaultParserConfig(): ParserConfig {
  return {
    onWillParseMarkdown: async function (markdown: string) {
      return markdown;
    },
    onDidParseMarkdown: async function (html: string) {
      return html;
    },
  };
}

export function getDefaultNotebookConfig(): NotebookConfig {
  return {
    markdownFileExtensions: [
      '.md',
      '.markdown',
      '.mdown',
      '.mkdn',
      '.mkd',
      '.rmd',
      '.qmd',
      '.mdx',
    ],
    globalCss: '',
    includeInHeader: '',
    mermaidConfig: getDefaultMermaidConfig(),
    mathjaxConfig: getDefaultMathjaxConfig(),
    katexConfig: getDefaultKatexConfig(),
    parserConfig: getDefaultParserConfig(),
    enablePreviewZenMode: true,
    enableMermaidZoom: true,
    markdownParser: 'markdown-it',
    breakOnSingleNewLine: true,
    enableTypographer: false,
    enableWikiLinkSyntax: true,
    wikiLinkResolution: 'relative',
    wikiLinkTargetFileExtension: '.md',
    wikiLinkTargetFileNameChangeCase: 'none',
    enableLinkify: true,
    enableEmojiSyntax: true,
    enableExtendedTableSyntax: false,
    enableCriticMarkupSyntax: false,
    enableTaskCheckboxSyntax: false,
    enableTagSyntax: true,
    useGitHubStylePipedLink: false,
    protocolsWhiteList: 'http://, https://, atom://, file://, mailto:, tel:',
    mathRenderingOption: 'KaTeX',
    mathInlineDelimiters: [
      ['$', '$'],
      ['\\(', '\\)'],
    ],
    mathBlockDelimiters: [
      ['$$', '$$'],
      ['\\[', '\\]'],
    ],
    mathRenderingOnlineService: 'https://latex.codecogs.com/gif.latex',
    mathjaxScriptSrc: 'https://cdn.jsdelivr.net/npm/mathjax@4/tex-mml-chtml.js',
    codeBlockTheme: 'auto.css',
    previewTheme: 'github-light.css',
    exportColorScheme: 'theme',
    revealjsTheme: 'white.css',
    mermaidTheme: 'default',
    frontMatterRenderingOption: 'none',
    imageFolderPath: '/assets',
    printBackground: false,
    chromePath: '',
    imageMagickPath: '',
    markdownYoBinaryPath: '',
    pandocPath: 'pandoc',
    pandocMarkdownFlavor: 'markdown-raw_tex+tex_math_single_backslash',
    pandocArguments: [],
    latexEngine: 'pdflatex',
    enableScriptExecution: false,
    enableHTML5Embed: false,
    HTML5EmbedUseImageSyntax: true,
    HTML5EmbedUseLinkSyntax: false,
    HTML5EmbedIsAllowedHttp: false,
    HTML5EmbedAudioAttributes: 'controls preload="metadata" width="320"',
    HTML5EmbedVideoAttributes:
      'controls preload="metadata" width="320" height="240"',
    puppeteerWaitForTimeout: 0,
    puppeteerArgs: [],
    plantumlServer: '',
    plantumlJarPath: '',
    jsdelivrCdnHost: 'cdn.jsdelivr.net',
    krokiServer: 'https://kroki.io',
    webSequenceDiagramsServer: 'https://www.websequencediagrams.com',
    webSequenceDiagramsApiKey: '',
    d2Path: 'd2',
    d2Layout: 'dagre',
    d2Theme: 0,
    d2Sketch: false,
    isVSCode: false,
    alwaysShowBacklinksInPreview: false,
    maxNoteFileSize: 5 * 1024 * 1024,
    useVSCodeThemeForContextMenu: false,
    enablePreviewContextMenu: true,
    enablePreviewContextMenuAnimation: true,
    mouseWheelZoom: true,
  };
}

export interface Backlink {
  note: Partial<Note>;
  references: Partial<Reference>[];
  referenceHtmls: string[];
}

export interface WebviewConfig extends Partial<NotebookConfig> {
  scrollSync?: boolean;
  /**
   * When true, clicking text in the preview reveals that text in the editor,
   * at the same height, and moves the cursor there.
   */
  clickToRevealSource?: boolean;
  zoomLevel?: number;
  sourceUri?: string;
  cursorLine?: number;
  imageUploader?: ImageUploader;
  // v2 translation: when true, the preview is showing the translated
  // markdown (set by the host via initPreview's config). The webview reads
  // this to toggle the context-menu item between "Translate" and
  // "Show Original". Passed via <meta data-config> so it survives webview
  // reloads (unlike postMessage, which is lost when the HTML is reset).
  isShowingTranslation?: boolean;
  /**
   * UI language for the webview (e.g. `zh-cn`, `pt-br`, `en`), following
   * `vscode.env.language`. Drives the webview's built-in translations
   * (`src/webview/locales/`); unknown locales fall back to English.
   * Passed via <meta data-config> so it survives webview reloads.
   */
  locale?: string;
  /**
   * Set by the standalone `crossnote serve` HTTP server. The preview runs in
   * a plain browser iframe (no VS Code host), so the webview hides
   * host-dependent UI (open-in-browser, exports, image helper, …).
   */
  isServerApp?: boolean;
  /**
   * Set by the standalone wiki (`crossnote build-wiki`). The wiki is a
   * read-only snapshot served from an embedded payload: like the server app
   * there is no VS Code host, and additionally there is no write channel at
   * all — the webview hides editing UI and disables actions that would
   * modify the (nonexistent) source files (in-preview editor, code chunk
   * run buttons, task-list checkbox toggles, exports).
   */
  isWiki?: boolean;
  /**
   * When true, the preview is rendering an inline diff between an original and
   * modified Markdown document (e.g. from `MarkdownEngine.parseDiffMD`).
   */
  isDiff?: boolean;
  /**
   * When true, enhances selection styling in the preview: blends the selection
   * tint with inline diff background colors so added/removed highlights remain
   * readable, and draws a merged frame around selected blocks for extra
   * emphasis. Defaults to `false`.
   */
  enhancedSelectionStyle?: boolean;
  /**
   * When true, emit diff-aware `previewSelectionChanged`,
   * `previewFocusChanged`, and `previewRendered` messages to the host
   * (independent of `clickToRevealSource`). Defaults to `false` so hosts that
   * do not consume preview context pay no overhead on selection, focus, or
   * render events.
   */
  reportPreviewSelection?: boolean;
}

export enum PreviewMode {
  /**
   * Only one preview will be shown for all editors.
   */
  SinglePreview = 'Single Preview',

  /**
   * Multiple previews will be shown. Each editor has its own preview.
   */
  MultiplePreviews = 'Multiple Previews',

  /**
   * No editor will be shown. Only previews will be shown. You can use the in-preview editor to edit the markdown.
   */
  PreviewsOnly = 'Previews Only',
}

export type ImageUploader = 'imgur' | 'sm.ms' | 'qiniu';
