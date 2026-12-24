import { Mutex } from 'async-mutex';
import * as caseAnything from 'case-anything';
import ignore, { type Ignore } from 'ignore';
import { execFileSync } from 'child_process';
import { unescape } from 'html-escaper';
import MarkdownIt, {
  type MarkdownIt as MarkdownItInstance,
  type Token,
} from 'markdown-it';
import MarkdownItAbbr from 'markdown-it-abbr';
import MarkdownItDeflist from 'markdown-it-deflist';
import MarkdownItFootnote from 'markdown-it-footnote';
import MarkdownItMark from 'markdown-it-mark';
import MarkdownItSub from 'markdown-it-sub';
import MarkdownItSup from 'markdown-it-sup';
import * as os from 'os';
import * as path from 'path';
import { URI, Utils } from 'vscode-uri';
import type { MarkdownRenderer, RenderOptions } from '@shd101wyy/markdown-yo';
import parseMath from '../renderers/parse-math';
import useMarkdownAdmonition from '../custom-markdown-it-features/admonition';
import useMarkdownCallout from '../custom-markdown-it-features/callout';
import useMarkdownItCodeFences from '../custom-markdown-it-features/code-fences';
import useMarkdownItColonFencedCodeBlocks from '../custom-markdown-it-features/colon-fenced-code-blocks';
import useMarkdownItCriticMarkup from '../custom-markdown-it-features/critic-markup';
import useMarkdownItCurlyBracketAttributes from '../custom-markdown-it-features/curly-bracket-attributes';
import useMarkdownItEmoji from '../custom-markdown-it-features/emoji';
import useMarkdownItHTML5Embed from '../custom-markdown-it-features/html5-embed';
import useMarkdownItLinkify from '../custom-markdown-it-features/linkify';
import useMarkdownItMath from '../custom-markdown-it-features/math';
import useMarkdownItSourceMap from '../custom-markdown-it-features/sourcemap';
import useMarkdownItTag from '../custom-markdown-it-features/tag';
import useMarkdownItTaskCheckbox from '../custom-markdown-it-features/task-checkbox';
import useMarkdownItWidget from '../custom-markdown-it-features/widget';
import useMarkdownItWikilink, {
  resolveWikilinkTarget,
} from '../custom-markdown-it-features/wikilink';
import {
  isAdditionalLinkUrl,
  normalizeSecurityPolicy,
  SecurityPolicy,
} from '../lib/security-policy';
import { MarkdownEngine } from '../markdown-engine';
import { importedFileRanges } from '../markdown-engine/page-markers';
import { replaceVariablesInString } from '../utility';
import { loadConfigsInDirectory, wrapNodeFSAsApi } from './config-helper';
import { matter, matterStringify } from './markdown';
import { FilePath, Mentions, Note, NoteConfig, Notes } from './note';
import { Reference, ReferenceMap, TagReferenceMap } from './reference';
import Search from './search';
import {
  Backlink,
  ExtendedMarkdownItOptions,
  FileSystemApi,
  FileSystemStats,
  IS_NODE,
  NotebookConfig,
  getDefaultNotebookConfig,
} from './types';

export * from './types';
export { constructGraphView } from './graph-view';
export type { GraphViewData, GraphViewLink, GraphViewNode } from './graph-view';
export { ReferenceMap, TagReferenceMap } from './reference';
export type { Reference, ReferenceKind } from './reference';
export {
  extractBlockIds,
  extractHeadings,
  findFragmentTargetLine,
} from './note-fragments';
export type { Note, Notes, NoteConfig, Mentions } from './note';
export { matter, matterStringify } from './markdown';
export type { MatterOutput } from './markdown';

const defaultMarkdownItConfig: Partial<ExtendedMarkdownItOptions> = {
  html: true, // Enable HTML tags in source
  xhtmlOut: false, // Use '/' to close single tags (<br />)
  breaks: true, // Convert '\n' in paragraphs into <br>
  langPrefix: 'language-', // CSS language prefix for fenced blocks
  linkify: true, // autoconvert URL-like texts to links
  typographer: true, // Enable smartypants and other sweet transforms
  sourceMap: true, // Enable source map
};

/**
 * A single note-index refresh that stats more entries than this is almost
 * certainly walking a root nobody wants indexed (the home directory used
 * to silently scan `~/Library` — Mail, Messages, iCloud data — on macOS,
 * vscode-markdown-preview-enhanced#2376).  Warn once, naming the root, so
 * a user report comes with actionable data.
 */
export const OVERSIZED_WALK_WARN_THRESHOLD = 10_000;

/**
 * Path equality that tolerates the drive-letter case mismatch hosts
 * produce on Windows (`c:\` from VS Code's fsPath vs `C:\` from
 * vscode-uri); every other platform compares exactly.
 */
function isSamePath(a: string, b: string): boolean {
  if (process.platform === 'win32') {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

interface NotebookConstructorArgs {
  /** Host-only link policy, independent of .crossnote configuration. */
  securityPolicy?: SecurityPolicy;
  /**
   * Whether the user vouches for the files of the notebook directory: `false`
   * for a workspace its user has not trusted (in VS Code:
   * `workspace.isTrusted`). None of the notebook's `.crossnote` directory is
   * loaded then, and a note imports nothing from outside the notebook.
   * Host-only. Defaults to `true`.
   */
  trusted?: boolean;
  /**
   * Absolute path to the notebook directory
   * The path can include the scheme like `file`
   * If no scheme is passed, then `file` is used.
   */
  notebookPath: string;
  /**
   * This has the highest priority.
   * Then the configs from ".crossnote/*" will be merged.
   */
  config: Partial<NotebookConfig>;
  /**
   * File system API.
   * You can check `wrapNodeFSAsApi` in `config-helper.ts` as a reference.
   */
  fs?: FileSystemApi;
}

interface RefreshNotesIfNotLoaded {
  /**
   * Relative path to the notebook
   */
  dir: string;
  includeSubdirectories?: boolean;
}

interface RefreshNotesArgs extends RefreshNotesIfNotLoaded {
  refreshRelations?: boolean;
}

/** Internal shape used during the recursive directory walk. */
interface RefreshNotesInternalArgs extends RefreshNotesArgs {
  /**
   * Accumulated .gitignore rules from ancestor directories.
   * Each entry: ig = parsed rules; base = directory path relative to the
   * notebook root, using forward slashes (POSIX), with no trailing slash.
   */
  gitignoreStack?: Array<{ ig: Ignore; base: string }>;
}

/**
 * `markdownParser` was spelled `'markdown_yo'` before the package was
 * renamed to `@shd101wyy/markdown-yo` (#546). Configs written against the
 * old spelling would otherwise silently fall back to markdown-it, so it
 * stays accepted as a deprecated alias.
 */
function normalizeNotebookConfig(config: NotebookConfig): NotebookConfig {
  if ((config.markdownParser as string) === 'markdown_yo') {
    return { ...config, markdownParser: 'markdown-yo' };
  }
  return config;
}

/**
 * Parse a `notebookPath` argument. A native Windows path (`C:\notes`)
 * parses its drive letter as the scheme (`scheme: "C"`, path `\notes`) and
 * silently drops it — the drive-relative remainder only works while the
 * process cwd happens to share the drive, so `crossnote serve D:\notes`
 * from a `C:` cwd breaks. Native paths are a supported input (the serve
 * CLI and the tests pass them), so a drive path is treated as a file path,
 * the way `URI.file` does. Inputs that already carry a scheme
 * (`file:///…`, `untitled:…`) and POSIX paths parse exactly as before.
 */
export function parseNotebookPath(notebookPath: string): URI {
  return /^[A-Za-z]:[\\/]/.test(notebookPath)
    ? URI.file(notebookPath)
    : URI.parse(notebookPath);
}

export class Notebook {
  public notebookPath!: URI;
  public config!: NotebookConfig;
  /**
   * Whether user-provided preview scripts may run in the preview webview:
   * `<script src>` tags in `.crossnote/head.html` and `@import "*.js"`
   * file imports. Defaults to `false`, which keeps both channels inert.
   *
   * SECURITY: deliberately NOT part of `NotebookConfig` — config values
   * are merged from the repository's `.crossnote/config.js`, which is
   * untrusted content. Only the host application may set this flag
   * (e.g. from a user-scoped, application-scope setting); repository
   * files must never be able to turn it on. And nothing turns it on
   * while the notebook is not trusted: the scripts would be the
   * repository's own.
   */
  private hostPreviewScriptsEnabled: boolean = false;
  public get previewScriptsEnabled(): boolean {
    return this.hostPreviewScriptsEnabled && this.hostTrusted;
  }
  public set previewScriptsEnabled(enabled: boolean) {
    this.hostPreviewScriptsEnabled = enabled;
  }
  /**
   * Extra absolute directories that `<script src>` tags in head.html may
   * resolve into when `previewScriptsEnabled` is on, in addition to the
   * notebook directory. Hosts use this to let the *global* config
   * directory's head.html load the scripts sitting next to it — those
   * files are user-owned (like the global head.html itself), but live
   * outside every notebook. Defaults to `[]`.
   *
   * SECURITY: deliberately NOT part of `NotebookConfig` — config values
   * are merged from the repository's `.crossnote/config.js`, which is
   * untrusted content. Only the host application may name a trusted
   * root, and only from user-scoped settings; repository files must
   * never be able to point this at a directory they control. Resolution
   * is still containment-checked per root (realpath, symlinks included),
   * and the `@import "*.js"` channel stays notebook-directory-only.
   */
  public trustedScriptRoots: string[] = [];
  public fs!: FileSystemApi;

  public notes: Notes = {};
  public hasLoadedNotes: boolean = false;
  /**
   * Whether `skipIndexingIfRootIsRefused` has already warned for this
   * notebook, so the refusal is logged once per instance.
   */
  private refusedRootWarned: boolean = false;
  /**
   * Filesystem entries stat'ed by the note-index walk currently running
   * (or most recently finished).  Reset by `refreshNotes` /
   * `refreshNotesIncremental` — both run under `refreshNotesMutex`, so
   * concurrent walks cannot interleave counts.
   */
  private walkedEntriesThisRefresh: number = 0;
  /** Whether the oversized-walk warning already fired for this notebook. */
  private oversizedWalkWarned: boolean = false;
  /**
   * The notebook-relative path of the note currently being rendered.
   * Set by MarkdownEngine.parseMD() before calling renderMarkdown().
   * Used by the wikilink renderer to call resolveWikilink() with the
   * correct context.
   */
  public currentRenderFilePath: string = '';
  /**
   * Whether the lines being rendered are those of a file that is imported:
   * set by the renderer of an embedding for as long as it renders them
   * (`custom-markdown-it-features/widget.ts`). The page resolves what the
   * lines name from the directory of that file, which a wikilink of the lines
   * is written for (`resolveWikilinkTarget`); the wikilink itself is resolved
   * from the note `currentRenderFilePath` names, as every wikilink is.
   */
  public renderingAnImportedFile: boolean = false;
  /**
   * Absolute directory of the imported file currently being rendered, or
   * `null` when rendering the page itself. Set alongside
   * `renderingAnImportedFile` so `resolveWikilinkTarget()` resolves wikilinks
   * inside imported files from the imported file's directory (#728).
   */
  public importedFileDirectory: string | null = null;
  public referenceMap: ReferenceMap = new ReferenceMap();
  /**
   * Global `#tag` index.  Independent of the file system: tags are
   * notebook-wide metadata, not phantom paths.  See
   * src/notebook/reference.ts for shape.
   */
  public tagReferenceMap: TagReferenceMap = new TagReferenceMap();
  private refreshNotesIfNotLoadedMutex: Mutex = new Mutex();
  /**
   * Serialises calls to refreshNotes so two callers can't interleave
   * the wipe-and-rebuild cycle (which would leave the indices in a
   * half-rebuilt state — the second wipe would happen after the first
   * loop had populated entries the second wipe expects to remove,
   * etc.).  refreshNotesIfNotLoaded above goes through its own mutex
   * but ultimately calls refreshNotes; sharing one mutex across both
   * wouldn't be safe (refreshNotesIfNotLoaded would deadlock when it
   * calls refreshNotes while holding the same lock).
   */
  private refreshNotesMutex: Mutex = new Mutex();

  /**
   * Per-file mtime (in ms since epoch) at the moment we last ran
   * `processNoteMentionsAndMentionedBy` against it.  Used by
   * `refreshNotesIncremental` to decide which files need re-processing
   * — files whose on-disk mtime matches the recorded value are skipped.
   * `refreshNotes` (full rebuild) clears this map alongside `notes`.
   */
  private processedMtimes: Map<string, number> = new Map();

  private search: Search = new Search();

  public md!: MarkdownItInstance;

  /**
   * Optional markdown-yo WASM renderer.
   * Used for HTML rendering when `markdownParser === 'markdown-yo'`.
   */
  public markdownYoRenderer: MarkdownRenderer | null = null;

  /**
   * Tracks in-flight markdown-yo initialization to avoid duplicate loads.
   */
  private markdownYoRendererPromise: Promise<void> | null = null;
  /**
   * Markdown engines for each note
   * key is the relative path of the note
   */
  private markdownEngines: { [key: FilePath]: MarkdownEngine } = {};
  /**
   * Lazily created markdown-it instance for rendering a fragment of a note
   * that is not a note of its own: the sidebar TOC, the speaker notes of a
   * slide. `parseMD` needs one on every render, and building the plugin chain
   * is not cheap. `updateConfig` mutates `this.md.options` in place through
   * `md.set`, so the instance is rebuilt when the live-updated options
   * change.
   */
  private fragmentMarkdownIt: MarkdownItInstance | null = null;
  private fragmentMarkdownItOptions: {
    breaks: boolean;
    linkify: boolean;
    typographer: boolean;
  } | null = null;

  private hostSecurityPolicy: SecurityPolicy = normalizeSecurityPolicy();

  /** Immutable host policy. Recreate the notebook to change it. */
  public get securityPolicy(): SecurityPolicy {
    return this.hostSecurityPolicy;
  }

  private hostTrusted: boolean = true;

  /**
   * Whether the user vouches for the files of the notebook directory: `false`
   * for a workspace its user has not trusted, as the host said when it
   * initialized the notebook. None of the notebook's own `.crossnote`
   * directory is loaded then, and a note of it imports nothing from outside
   * the notebook — a repository nobody vouched for would decide both
   * otherwise.
   *
   * A host that learns of trust while the notebook is open (VS Code grants
   * trust to a workspace without restarting its extensions) sets it to `true`
   * again. The notebook's own `.crossnote` directory is read when the
   * notebook is initialized, and not again then: the host hands what it says
   * over in `updateConfig`.
   *
   * A host that learns that trust is gone while the notebook is open sets it
   * to `false` again: from that moment the notebook has the configuration
   * the host handed over alone — none of its own `.crossnote` directory is
   * loaded any more, and it runs no code chunk — and forgets what its
   * engines read and drew.
   * What the host handed over while the notebook was trusted is the host's
   * still: one that hands over what a `.crossnote` directory says, as the
   * VS Code extension does once the workspace is trusted, hands its
   * configuration over again without it, or opens the notebook again.
   *
   * A notebook that is not trusted runs no code chunk either, whatever the
   * configuration says, and no preview script whatever the host said.
   *
   * SECURITY: host-only, like `securityPolicy`, and deliberately NOT part of
   * `NotebookConfig`, which the repository's `.crossnote/config.js` is merged
   * into.
   */
  public get trusted(): boolean {
    return this.hostTrusted;
  }

  public set trusted(trusted: boolean) {
    if (this.hostTrusted === trusted) {
      return;
    }
    this.hostTrusted = trusted;
    if (!trusted) {
      // The configuration is the host's alone again: what the notebook's own
      // `.crossnote` directory said — a parser hook, a stylesheet, a header,
      // a parser of its own — is taken out as if the notebook were opened.
      this.config = this.normalizeConfig({
        ...getDefaultNotebookConfig(),
        ...this.hostConfig,
      });
      this.updateConfig({});
      // The parser is made anew: what the notebook's own configuration had a
      // plugin registered when the notebook was opened is not undone by a
      // change of the configuration alone.
      this.md = this.initMarkdownIt();
      this.fragmentMarkdownIt = null;
      this.clearAllNoteMarkdownEngineCaches();
    }
  }

  /** What the host handed over: in `Notebook.init`, and in `updateConfig` since. */
  private hostConfig: Partial<NotebookConfig> = {};

  private constructor() {}

  private async init({
    notebookPath,
    config = {},
    securityPolicy,
    trusted = true,
    fs,
  }: NotebookConstructorArgs) {
    this.hostSecurityPolicy = normalizeSecurityPolicy(securityPolicy);
    this.hostTrusted = trusted;
    const uri = parseNotebookPath(notebookPath);

    // Check if workspaceFolder is absolute path
    if (!path.isAbsolute(uri.fsPath) || uri.path.startsWith('/./')) {
      throw new Error(
        `\`notebookPath\`: "${notebookPath}" must be an absolute path`,
      );
    }
    this.notebookPath = uri;
    this.initFs(fs);
    await this.initConfig(config);
    this.md = this.initMarkdownIt();
    if (this.config.markdownParser === 'markdown-yo') {
      await this.initMarkdownYo();
    }
    this.updateConfig({});
  }

  public static async init(args: NotebookConstructorArgs) {
    const crossnote = new Notebook();
    await crossnote.init(args);
    return crossnote;
  }

  private async initConfig(config: Partial<NotebookConfig>) {
    this.hostConfig = { ...config };
    // What the notebook's own `.crossnote` directory says is read only when
    // the user vouches for the notebook's files: nothing of it is read, and
    // no template is written into it, otherwise.
    const extraConfig = this.trusted
      ? await loadConfigsInDirectory(
          path.join(this.notebookPath.fsPath, './.crossnote'),
          this.fs,
        )
      : {};
    this.config = this.normalizeConfig({
      ...getDefaultNotebookConfig(),
      ...extraConfig,
      ...config,
    });
  }

  /**
   * The configuration as the notebook keeps it. A notebook that is not
   * trusted runs no code chunk, whatever the configuration says — a host
   * that passes `trusted: false` is not relied on to turn that off itself.
   * Once trust is granted the host hands its configuration over again.
   */
  private normalizeConfig(config: NotebookConfig): NotebookConfig {
    const normalized = normalizeNotebookConfig(config);
    normalized.enableScriptExecution =
      !!normalized.enableScriptExecution && this.hostTrusted;
    return normalized;
  }

  public initMarkdownIt(options?: ExtendedMarkdownItOptions) {
    const md = new MarkdownIt(options ?? defaultMarkdownItConfig);

    // markdown-it only accepts gif/png/jpeg/webp data URIs in links and
    // images. Raw HTML `<img src="data:image/svg+xml,...">` already renders, so
    // accept SVG data URIs in `![](...)` too (vscode-mpe#2241).
    const validateLink = md.validateLink.bind(md);
    md.validateLink = (url: string) =>
      validateLink(url) || /^data:image\/svg\+xml[;,]/i.test(url.trim());

    useMarkdownItLinkify(md);

    // markdown-it extensions
    md.use(MarkdownItFootnote);
    md.use(MarkdownItSub);
    md.use(MarkdownItSup);
    md.use(MarkdownItDeflist);
    md.use(MarkdownItAbbr);
    md.use(MarkdownItMark);

    useMarkdownItCodeFences(md);
    useMarkdownItColonFencedCodeBlocks(md);
    useMarkdownItCurlyBracketAttributes(md);
    useMarkdownItCriticMarkup(md, this);
    useMarkdownItEmoji(md, this);
    useMarkdownItHTML5Embed(md, this);
    useMarkdownItMath(md, this);
    useMarkdownItWikilink(md, this);
    useMarkdownAdmonition(md);
    useMarkdownCallout(md);
    useMarkdownItSourceMap(md);
    useMarkdownItTag(md, this);
    useMarkdownItTaskCheckbox(md, this);
    useMarkdownItWidget(md, this);
    return md;
  }

  /**
   * A markdown-it instance for rendering a fragment of a note that is not a
   * note of its own — the sidebar TOC, the speaker notes of a slide — with
   * source maps disabled: a line of such a fragment is not a line of the
   * note. `parseMD` renders the TOC on every preview update, so the instance
   * is created lazily and reused until the live-updated markdown-it options
   * change.
   */
  public getFragmentMarkdownIt(): MarkdownItInstance {
    const currentOptions = {
      breaks: !!this.md.options.breaks,
      linkify: !!this.md.options.linkify,
      typographer: !!this.md.options.typographer,
    };
    if (
      !this.fragmentMarkdownIt ||
      !this.fragmentMarkdownItOptions ||
      currentOptions.breaks !== this.fragmentMarkdownItOptions.breaks ||
      currentOptions.linkify !== this.fragmentMarkdownItOptions.linkify ||
      currentOptions.typographer !== this.fragmentMarkdownItOptions.typographer
    ) {
      this.fragmentMarkdownIt = this.initMarkdownIt({
        ...this.md.options,
        sourceMap: false,
      });
      this.fragmentMarkdownItOptions = currentOptions;
    }
    return this.fragmentMarkdownIt;
  }

  initFs(_fs?: FileSystemApi) {
    if (_fs) {
      this.fs = _fs;
    } else {
      if (IS_NODE) {
        this.fs = wrapNodeFSAsApi();
      } else {
        throw new Error('`fs` is required');
      }
    }
  }

  /**
   * Initialize the markdown-yo WASM renderer.
   */
  private async initMarkdownYo() {
    if (this.markdownYoRendererPromise) {
      await this.markdownYoRendererPromise;
      return;
    }

    if (this.markdownYoRenderer) {
      return;
    }

    this.markdownYoRendererPromise = (async () => {
      try {
        const { createRenderer } = await import('@shd101wyy/markdown-yo');
        const renderer = await createRenderer();

        if (this.config.markdownParser === 'markdown-yo') {
          this.markdownYoRenderer = renderer;
        } else {
          renderer.destroy();
        }
      } catch (error) {
        console.warn('Failed to load markdown-yo WASM renderer:', error);
        this.markdownYoRenderer = null;
      } finally {
        this.markdownYoRendererPromise = null;
      }
    })();

    await this.markdownYoRendererPromise;
  }

  private destroyMarkdownYo() {
    this.markdownYoRenderer?.destroy();
    this.markdownYoRenderer = null;
  }

  /**
   * Build markdown-yo render options from the current notebook config: what
   * `initMarkdownIt` loads unconditionally is on, and what it gates on a
   * config entry follows that entry.
   */
  public buildMarkdownYoOptions(isForPreview: boolean): RenderOptions {
    const c = this.config;
    return {
      html: true,
      typographer: !!c.enableTypographer,
      breaks: !!c.breakOnSingleNewLine,
      linkify: !!c.enableLinkify,
      // Always-on features in crossnote (plugins loaded unconditionally)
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
      // The `validateLink` wrapper of `initMarkdownIt` (vscode-mpe#2241)
      svgDataUri: true,
      // Conditional features
      emoji: !!c.enableEmojiSyntax,
      wikilink: !!c.enableWikiLinkSyntax,
      wikilinkGithubStyle: !!c.useGitHubStylePipedLink,
      critic: !!c.enableCriticMarkupSyntax,
      tag: !!c.enableTagSyntax,
      html5Embed: !!c.enableHTML5Embed,
      html5EmbedUseImageSyntax: !!c.HTML5EmbedUseImageSyntax,
      html5EmbedUseLinkSyntax: !!c.HTML5EmbedUseLinkSyntax,
      html5EmbedAllowHttp: !!c.HTML5EmbedIsAllowedHttp,
      html5EmbedAudioAttributes: c.HTML5EmbedAudioAttributes,
      html5EmbedVideoAttributes: c.HTML5EmbedVideoAttributes,
      math: c.mathRenderingOption !== 'None',
      mathInlineDelimiters: c.mathInlineDelimiters,
      mathBlockDelimiters: c.mathBlockDelimiters,
      sourceMap: isForPreview,
    };
  }

  /**
   * Convert markdown-yo RenderOptions to CLI flags for the native binary
   * (`markdownYoBinaryPath`). Every option has a flag since markdown-yo
   * 0.0.36, `breaks` included; an older binary takes a flag it does not know
   * for a file name and fails.
   */
  public buildMarkdownYoBinaryArgs(opts: RenderOptions): string[] {
    const flags: string[] = [];
    if (opts.html) flags.push('--html');
    if (opts.typographer) flags.push('--typographer');
    if (opts.breaks) flags.push('--breaks');
    if (opts.linkify) flags.push('--linkify');
    if (opts.commonmark) flags.push('--commonmark');
    if (opts.subscript) flags.push('--subscript');
    if (opts.superscript) flags.push('--superscript');
    if (opts.mark) flags.push('--mark');
    if (opts.math) flags.push('--math');
    for (const [openTag, closeTag] of opts.mathInlineDelimiters ?? []) {
      flags.push('--math-inline-delim', openTag, closeTag);
    }
    for (const [openTag, closeTag] of opts.mathBlockDelimiters ?? []) {
      flags.push('--math-block-delim', openTag, closeTag);
    }
    if (opts.emoji) flags.push('--emoji');
    if (opts.wikilink) flags.push('--wikilink');
    if (opts.wikilinkGithubStyle) flags.push('--wikilink-github-style');
    if (opts.critic) flags.push('--critic');
    if (opts.abbr) flags.push('--abbr');
    if (opts.deflist) flags.push('--deflist');
    if (opts.admonition) flags.push('--admonition');
    if (opts.callout) flags.push('--callout');
    if (opts.footnote) flags.push('--footnote');
    if (opts.tag) flags.push('--tag');
    if (opts.attributes) flags.push('--attributes');
    if (opts.colonFence) flags.push('--colon-fence');
    // The embed's flags go with the embed: they say nothing while it is off.
    if (opts.html5Embed) {
      flags.push('--html5-embed');
      if (opts.html5EmbedUseImageSyntax === false) {
        flags.push('--no-html5-embed-image-syntax');
      }
      if (opts.html5EmbedUseLinkSyntax) {
        flags.push('--html5-embed-link-syntax');
      }
      if (opts.html5EmbedAllowHttp) {
        flags.push('--html5-embed-allow-http');
      }
      // An empty string is the configuration's attributes, not the default's
      if (opts.html5EmbedAudioAttributes !== undefined) {
        flags.push('--html5-embed-audio-attrs', opts.html5EmbedAudioAttributes);
      }
      if (opts.html5EmbedVideoAttributes !== undefined) {
        flags.push('--html5-embed-video-attrs', opts.html5EmbedVideoAttributes);
      }
    }
    if (opts.embedding) flags.push('--embedding');
    if (opts.svgDataUri) flags.push('--svg-data-uri');
    if (opts.codeBlockRole) flags.push('--code-block-role');
    if (opts.sourceMap) flags.push('--source-map');
    // Read from stdin
    flags.push('-');
    return flags;
  }

  /**
   * Render markdown to HTML using markdown-yo (WASM) if available,
   * otherwise falls back to markdown-it.
   */
  public renderMarkdown(
    markdown: string,
    options?: {
      isForPreview?: boolean;
      /**
       * The lines of the note `markdown` was made of, one for one. The
       * transformer may have rewritten a line — a marker of a task list
       * becomes an `<input>` — and a checkbox of the page names its column
       * in the line of the note. Without them a checkbox names no line: it
       * is shown, not clicked.
       */
      sourceLines?: string[];
      /** The lines of `markdown` that stand before its first line of the note. */
      sourceLinesBefore?: number;
    },
  ): string {
    if (this.config.markdownParser === 'markdown-yo') {
      const renderOpts = this.buildMarkdownYoOptions(!!options?.isForPreview);
      const binaryPath = this.config.markdownYoBinaryPath;
      let html: string;
      if (binaryPath) {
        const args = this.buildMarkdownYoBinaryArgs(renderOpts);
        html = execFileSync(binaryPath, args, {
          input: markdown,
          encoding: 'utf8',
          maxBuffer: 256 * 1024 * 1024,
          windowsHide: true,
        });
      } else if (this.markdownYoRenderer) {
        html = this.markdownYoRenderer.render(markdown, renderOpts);
      } else {
        // WASM not yet loaded — fall through to markdown-it
        return this.renderMarkdownWithMarkdownIt(markdown, options);
      }
      return this.postProcessMarkdownYo(html);
    }
    return this.renderMarkdownWithMarkdownIt(markdown, options);
  }

  private renderMarkdownWithMarkdownIt(
    markdown: string,
    options?: {
      isForPreview?: boolean;
      sourceLines?: string[];
      sourceLinesBefore?: number;
    },
  ): string {
    const env = {
      sourceLines: options?.sourceLines,
      sourceLinesBefore: options?.sourceLinesBefore,
    };
    if (options?.isForPreview) {
      return this.md.render(markdown, env);
    }
    const md = this.initMarkdownIt({
      ...this.md.options,
      sourceMap: false,
    });
    return md.render(markdown, env);
  }

  /**
   * Post-process markdown-yo HTML output:
   * - Render math with KaTeX (when mathRenderingOption is 'KaTeX'): markdown-yo
   *   renders a formula as the `mathjax-exps` placeholder whatever the
   *   rendering option, so here it becomes what the markdown-it rule renders
   *   while it parses
   * - Resolve wikilinks: markdown-yo writes the target as written and marks
   *   the link with class="wikilink"; it becomes the link the markdown-it
   *   rule renders
   */
  private postProcessMarkdownYo(html: string): string {
    if (this.config.mathRenderingOption === 'KaTeX') {
      // The placeholder holds the formula between its delimiters: a block
      // pair or an inline pair of the configuration.
      const delimiters = [
        ...this.config.mathBlockDelimiters,
        ...this.config.mathInlineDelimiters,
      ];
      html = html.replace(
        /<(span|div) class="mathjax-exps">([\s\S]*?)<\/\1>/g,
        (match, tag: string, text: string) => {
          const source = unescape(text);
          const pair = delimiters.find(
            ([openTag, closeTag]) =>
              source.startsWith(openTag) &&
              source.endsWith(closeTag) &&
              source.length >= openTag.length + closeTag.length,
          );
          if (!pair) {
            return match;
          }
          return parseMath({
            content: source
              .slice(pair[0].length, source.length - pair[1].length)
              .trim(),
            openTag: pair[0],
            closeTag: pair[1],
            // markdown-yo renders a display formula as a div, an inline one
            // as a span, as the placeholder of the markdown-it rule does
            displayMode: tag === 'div',
            renderingOption: this.config.mathRenderingOption,
            katexConfig: this.config.katexConfig,
          });
        },
      );
    }

    if (this.config.enableWikiLinkSyntax) {
      // The lines of a file that is imported stand between its markers
      // (`importStartMarker`): a wikilink of the lines is written as one of
      // an imported file (`resolveWikilinkTarget`).
      const imported = importedFileRanges(html);
      let next = 0;
      let importedDir: string | null = null;
      html = html.replace(
        /<a href="([^"]*)" class="wikilink">/g,
        (_match, href: string, offset: number) => {
          while (next < imported.length && imported[next][0] < offset) {
            importedDir = imported[next][1];
            next++;
          }
          const { href: resolved } = resolveWikilinkTarget(
            this,
            unescape(href),
            importedDir !== null,
            importedDir,
          );
          return `<a href="${this.md.utils.escapeHtml(resolved)}">`;
        },
      );
    }

    return html;
  }

  public updateConfig(config: Partial<NotebookConfig>) {
    this.hostConfig = { ...this.hostConfig, ...config };
    this.config = this.normalizeConfig({
      ...this.config,
      ...config,
    });

    // Interpolate config
    this.interpolateConfig();

    // Update markdown-it
    this.md.set({
      typographer: !!this.config.enableTypographer,
      breaks: !!this.config.breakOnSingleNewLine,
      linkify: !!this.config.enableLinkify,
    });

    if (this.config.markdownParser === 'markdown-yo') {
      void this.initMarkdownYo();
    } else {
      this.destroyMarkdownYo();
    }
  }

  private interpolateConfig() {
    const replacements = {
      projectDir: this.notebookPath.fsPath,
      workspaceFolder: this.notebookPath.fsPath, // vscode abreviation
    };

    // Replace certains paths
    this.config.imageFolderPath = replaceVariablesInString(
      this.config.imageFolderPath,
      replacements,
    );
    this.config.imageMagickPath = replaceVariablesInString(
      this.config.imageMagickPath,
      replacements,
    );
    this.config.chromePath = replaceVariablesInString(
      this.config.chromePath,
      replacements,
    );
    this.config.pandocPath = replaceVariablesInString(
      this.config.pandocPath,
      replacements,
    );
    this.config.markdownYoBinaryPath = replaceVariablesInString(
      this.config.markdownYoBinaryPath,
      replacements,
    );
    this.config.plantumlJarPath = replaceVariablesInString(
      this.config.plantumlJarPath,
      replacements,
    );
  }

  public async getBacklinkedNotes(filePath: string): Promise<Notes> {
    filePath = this.resolveNoteRelativePath(filePath);
    if (!(filePath in this.referenceMap.map)) {
      return {};
    }
    const map = this.referenceMap.map[filePath];
    const notes: Notes = {};
    // Use the in-memory `notes` map directly: by the time the host
    // calls into us the workspace has been refreshed (refreshNotes /
    // refreshNotesIfNotLoaded), so every referrer in the index has a
    // corresponding loaded Note.  Falling back to `await getNote`
    // would re-stat and re-read the file from disk on every backlink
    // hit — N async hops for N referrers.
    for (const rFilePath in map) {
      if (rFilePath === filePath) continue; // exclude self
      const note = this.notes[rFilePath];
      if (note) notes[rFilePath] = note;
    }
    return notes;
  }

  /**
   * List every tag that has been mentioned anywhere in the notebook.
   * Tags are case-folded, so the returned values are lowercase.
   */
  public getAllTags(): string[] {
    return this.tagReferenceMap.getAllTags();
  }

  /**
   * Notes that mention a given `#tag`, anywhere in the notebook.
   * Tag is matched case-insensitively.
   *
   * Reads from the in-memory `notes` map — same rationale as
   * `getBacklinkedNotes`: re-loading each referrer from disk would be
   * N async hops for no win, since the index can only contain
   * referrers we already loaded.
   */
  public async getNotesReferringToTag(tag: string): Promise<Notes> {
    const referrers = this.tagReferenceMap.getReferrers(tag);
    const notes: Notes = {};
    for (const filePath of referrers.keys()) {
      const note = this.notes[filePath];
      if (note) notes[filePath] = note;
    }
    return notes;
  }

  /**
   * Same shape as `getNoteBacklinks`, but for a `#tag` rather than a
   * note filepath.  Each Backlink groups a referrer note with the
   * individual `#tag` references inside it (token + rendered HTML).
   */
  public async getTagBacklinks(tag: string): Promise<Backlink[]> {
    const referrers = this.tagReferenceMap.getReferrers(tag);
    const backlinks: Backlink[] = [];
    for (const [filePath, references] of referrers) {
      const note = this.notes[filePath];
      if (!note) continue;
      backlinks.push({
        note: {
          notebookPath: note.notebookPath,
          filePath: note.filePath,
          title: note.title,
          config: note.config,
        },
        references,
        referenceHtmls: references.map((reference) => reference.html),
      });
    }
    return backlinks;
  }

  public async getNoteBacklinks(filePath: string): Promise<Backlink[]> {
    const backlinkedNotes = await this.getBacklinkedNotes(filePath);
    const backlinks: Backlink[] = [];
    const noteFilePaths = Object.keys(backlinkedNotes);

    for (const noteFilePath_ of noteFilePaths) {
      const note = backlinkedNotes[noteFilePath_];
      const references = await this.getReferences(filePath, noteFilePath_);
      backlinks.push({
        note: {
          notebookPath: note.notebookPath,
          filePath: note.filePath,
          title: note.title,
          config: note.config,
        },
        references,
        // FIXME: The link is not correct. Needs to resolve the path correctly.
        referenceHtmls: references.map((reference) => reference.html),
      });
    }

    return backlinks;
  }

  public async getReferences(
    noteFilePath: string,
    backlinkedNoteFilePath: string,
  ) {
    return this.referenceMap.getReferences(
      this.resolveNoteRelativePath(noteFilePath),
      this.resolveNoteRelativePath(backlinkedNoteFilePath),
    );
  }

  /**
   * Render the surrounding inline context of a reference token to HTML.
   * Prefer the parent inline token (which carries the whole paragraph
   * text including emphasis / formatting around the reference); fall
   * back to the reference token itself if there's no parent.
   *
   * Pre-rendering at index time means `Reference` doesn't need to keep
   * the original markdown-it `Token` objects in memory — the Backlinks
   * panel just reads `reference.html`.
   */
  private renderReferenceHtml(parentToken: Token | null, token: Token): string {
    return this.md.renderer.render([parentToken ?? token], this.md.options, {});
  }

  /**
   * Source line of the reference (zero-based, into the referrer note's
   * markdown).  Prefer the parent inline token's `.map[0]`; fall back
   * to the reference token itself.  Undefined if no token had a map.
   */
  private referenceSourceLine(
    parentToken: Token | null,
    token: Token,
  ): number | undefined {
    const line = parentToken?.map?.[0] ?? token.map?.[0];
    return typeof line === 'number' ? line : undefined;
  }

  async processNoteMentionsAndMentionedBy(
    filePath: string,
    markdownOverride?: string,
  ) {
    const note = await this.getNote(filePath);
    if (!note) {
      return;
    }
    // Caller can hand in the body if they just loaded it from disk
    // (refresh paths do this), avoiding a second round trip.  Without
    // an override we go through `getNoteMarkdown` which re-reads.
    const markdown = markdownOverride ?? (await this.getNoteMarkdown(filePath));
    if (markdown == null) {
      return;
    }
    // Get mentions
    const tokens = this.md.parse(markdown, {});

    /**
     * Resolve a bare file link (no fragment) to a notebook-relative
     * path.  Delegates to the public resolveWikilink so the
     * transformer can use the same logic.
     */
    const resolveLink = (link: string) => {
      return this.resolveWikilink(link, note.filePath);
    };

    const addFileProtocol = (link: string) => {
      return Utils.joinPath(this.notebookPath, link).toString();
    };

    const traverse = (
      tokens: Token[],
      parentToken: Token | null,
      results: Reference[],
      level: number,
    ): Reference[] => {
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (token.type === 'wikilink') {
          // TODO: Support normal links
          const r = this.processWikilink(token.content);
          const { text } = r;
          const rawLink = r.link; // may include `#heading` and/or `^block`

          if (rawLink.match(/https?:\/\//)) {
            // TODO: Ignore more protocols
            continue;
          }

          // Split the file part from any URL fragment.  Without this
          // step, processWikilink-output like 'README.md#^abc' would
          // get '.md' tacked on by resolveLink (which only checks
          // endsWith('.md')) — producing phantom referenceMap keys
          // like 'README.md#^abc.md' that show up as ghost nodes in
          // the graph view and click-through to nonexistent files.
          const fragmentMarker = rawLink.match(/[#^]/);
          const fileLink = fragmentMarker
            ? rawLink.slice(0, fragmentMarker.index)
            : rawLink;
          const fragment = fragmentMarker
            ? rawLink.slice(fragmentMarker.index)
            : '';

          // Skip non-markdown attachments (images, PDFs, …).  They
          // aren't notes — they shouldn't be graph nodes or appear
          // in the backlinks panel.  Click-through still works
          // because the host extension resolves the wikilink target
          // independently; the indexing layer is what we're filtering
          // here.
          const ext = path.extname(fileLink);
          if (ext && !this.config.markdownFileExtensions.includes(ext)) {
            continue;
          }
          // A link to the note it is written in (`[[#heading]]`) names no
          // other note: no edge in the graph, no entry in the backlinks.
          if (!fileLink) {
            continue;
          }

          // Resolve to a notebook-relative file path (the index key)
          // and reattach the fragment for the URL embedded in the
          // token content (so the renderer's `<a href>` still
          // navigates to the right heading / block).
          const resolvedFile = resolveLink(fileLink);
          const resolvedFull = resolvedFile + fragment;
          if (this.config.useGitHubStylePipedLink) {
            token.content = `${text} | ${addFileProtocol(resolvedFull)}`;
          } else {
            token.content = `${addFileProtocol(resolvedFull)} | ${text}`;
          }

          results.push({
            elementId: String(token.attrGet('id') || ''),
            text,
            link: resolvedFile, // referenceMap key — bare file path
            html: this.renderReferenceHtml(parentToken, token),
            sourceLine: this.referenceSourceLine(parentToken, token),
            kind: 'wikilink',
          });
        } else if (token.type === 'tag') {
          // Tags are notebook-global metadata: don't synthesise a fake
          // file path the way wikilinks do.  link='' here; the caller
          // routes by kind into the tagReferenceMap.
          const text = token.content.trim();
          results.push({
            elementId: String(token.attrGet('id') || ''),
            text,
            link: '',
            html: this.renderReferenceHtml(parentToken, token),
            sourceLine: this.referenceSourceLine(parentToken, token),
            kind: 'tag',
          });
        } else if (
          token.type === 'link_open' &&
          tokens[i + 1] &&
          tokens[i + 1].type === 'text'
        ) {
          if (token.attrs?.length && token.attrs[0][0] === 'href') {
            const href = String(token.attrs[0][1]);
            if (
              isAdditionalLinkUrl(
                href,
                this.securityPolicy.additionalLinkSchemes,
              )
            ) {
              continue;
            }
            let link = decodeURI(href);
            const text = tokens[i + 1].content.trim();
            // Accept any of the configured markdownFileExtensions, not
            // just literal `.md` — a notebook using `.markdown` /
            // `.mdx` / `.qmd` should still index its own links.
            const linkExt = path.extname(link).toLowerCase();
            if (
              link.match(/https?:\/\//) ||
              !text.length ||
              !this.config.markdownFileExtensions.includes(linkExt)
            ) {
              // TODO: Ignore more protocols
              continue;
            }

            // Replace the token href
            link = resolveLink(link);
            token.attrs[0][1] = addFileProtocol(link);

            results.push({
              elementId: String(token.attrGet('id') || ''),
              text,
              link,
              html: this.renderReferenceHtml(parentToken, token),
              sourceLine: this.referenceSourceLine(parentToken, token),
              kind: 'link',
            });
          }
        } else if (token.children && token.children.length) {
          traverse(token.children, token, results, level + 1);
        }
      }
      return results;
    };

    const references = traverse(tokens, null, [], 0);
    const mentions: Mentions = {};
    const oldMentions = note.mentions;

    // Remove old file-level references
    for (const filePath in oldMentions) {
      this.referenceMap.deleteReferences(filePath, note.filePath);
    }
    // Remove old tag references for this note (rebuild from scratch)
    this.tagReferenceMap.deleteReferencesFrom(note.filePath);

    // Handle new references — dispatch by kind:
    //   'tag' → tagReferenceMap (global, not path-relative)
    //   anything else → referenceMap (per-file)
    for (let i = 0; i < references.length; i++) {
      const ref = references[i];
      if (ref.kind === 'tag') {
        this.tagReferenceMap.addReference(ref.text, note.filePath, ref);
        continue;
      }
      const { link } = ref;
      if (!link) continue;
      mentions[link] = true;
      this.referenceMap.addReference(link, note.filePath, ref);
    }

    // Add self to reference map to declare the existence of the file itself
    this.referenceMap.addReference(note.filePath, note.filePath, undefined);

    // Update the mentions
    note.mentions = mentions;
  }

  public async getNote(
    filePath: string,
    refreshNoteRelations: boolean = false,
  ): Promise<Note | null> {
    filePath = this.resolveNoteRelativePath(filePath);
    if (!refreshNoteRelations && filePath in this.notes) {
      return this.notes[filePath];
    }
    const result = await this.loadNoteFromDisk(filePath);
    if (!result) {
      return null;
    }
    const { note, markdown } = result;
    if (refreshNoteRelations) {
      this.notes[note.filePath] = note;
      this.search.add(note.filePath, note.title, note.config.aliases);
      // Pass the freshly-loaded markdown straight through so the
      // processor doesn't re-stat / re-read the same file we just
      // opened.
      await this.processNoteMentionsAndMentionedBy(note.filePath, markdown);
    }
    return note;
  }

  /**
   * Read a note's markdown body, lazily.  Always reads from disk and
   * runs the same front-matter normalisation as `getNote` — the body
   * is intentionally not cached on `Note`, so this is the canonical
   * way to fetch it.
   *
   * Returns `null` for files that aren't markdown (extension not in
   * `markdownFileExtensions`), are missing, or exceed `maxNoteFileSize`.
   */
  public async getNoteMarkdown(filePath: string): Promise<string | null> {
    filePath = this.resolveNoteRelativePath(filePath);
    const result = await this.loadNoteFromDisk(filePath);
    return result?.markdown ?? null;
  }

  /**
   * Read a note from disk.  Returns the parsed `Note` struct
   * (metadata only — body lives on disk) alongside the
   * front-matter-normalised `markdown` body.  No caching — the caller
   * decides whether to stash the note into `this.notes`.
   */
  private async loadNoteFromDisk(
    filePath: string,
    /**
     * Stats the caller already holds (the index walk stat'ed the file a
     * moment ago). Without them — the `getNote`/`getNoteMarkdown` paths —
     * the file is stat'ed here.
     */
    knownStats?: FileSystemStats,
  ): Promise<{ note: Note; markdown: string } | null> {
    filePath = this.resolveNoteRelativePath(filePath);
    const absFilePath = this.resolveNoteAbsolutePath(filePath);
    let stats: FileSystemStats;
    try {
      stats = knownStats ?? (await this.fs.stat(absFilePath));
    } catch {
      return null;
    }
    if (
      !stats.isFile() ||
      !this.config.markdownFileExtensions.includes(path.extname(filePath))
    ) {
      return null;
    }
    // Skip oversized files so a checked-in 50 MB log/data dump
    // with a `.md` extension can't pin its full content (plus a
    // markdown-it token tree several × that size) in memory.
    // The caller can still open the file via wikilink click —
    // it's just not held by the in-memory index.
    const sizeLimit = this.config.maxNoteFileSize ?? 0;
    if (sizeLimit > 0 && stats.size > sizeLimit) {
      return null;
    }
    let markdown = (await this.fs.readFile(absFilePath)) as string;

    // Read the noteConfig, which is like <!-- note {...} --> at the end of the markdown file
    const noteConfig: NoteConfig = {
      createdAt: new Date(stats.ctimeMs),
      modifiedAt: new Date(stats.mtimeMs),
      aliases: [],
    };

    try {
      const data = matter(markdown);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const frontMatter: any = Object.assign({}, data.data);

      // New note config design in beta 3
      if (data.data['created']) {
        noteConfig.createdAt = new Date(data.data['created'] as string);
        delete frontMatter['created'];
      }
      if (data.data['modified']) {
        noteConfig.modifiedAt = new Date(data.data['modified'] as string);
        delete frontMatter['modified'];
      }
      if (data.data['pinned']) {
        noteConfig.pinned = data.data['pinned'] as boolean;
        delete frontMatter['pinned'];
      }
      if (data.data['favorited']) {
        noteConfig.favorited = data.data['favorited'] as boolean;
        delete frontMatter['favorited'];
      }
      if (data.data['icon']) {
        noteConfig.icon = data.data['icon'] as string;
        delete frontMatter['icon'];
      }
      if (data.data['aliases']) {
        const aliases = (data.data['aliases'] || []) as string[] | string;
        if (typeof aliases === 'string') {
          noteConfig.aliases = aliases.split(',').map((x) => x.trim());
        } else {
          noteConfig.aliases = aliases;
        }
        delete frontMatter['aliases'];
      }

      // markdown = matter.stringify(data.content, frontMatter); // <= NOTE: I think gray-matter has bug. Although I delete "note" section from front-matter, it still includes it.
      markdown = matterStringify(data.content, frontMatter);
    } catch {
      // Do nothing
      markdown =
        "Please fix front-matter. (👈 Don't forget to delete this line)\n\n" +
        markdown;
    }

    let oldMentions: Mentions = {};
    const oldNote = this.notes[filePath];
    if (oldNote) {
      oldMentions = oldNote.mentions;
    }

    // Strip whichever configured markdown extension the file uses,
    // not just literal `.md` — a notebook configured with `.markdown`
    // / `.mdx` / `.qmd` / etc. should produce titles like `readme`,
    // not `readme.markdown`.  The title flows into the search index
    // and the Backlinks panel label, so using the bare basename
    // matters for UX in non-`.md` notebooks.
    const baseExt = path.extname(absFilePath);
    const title = this.config.markdownFileExtensions.includes(baseExt)
      ? path.basename(absFilePath, baseExt)
      : path.basename(absFilePath);

    return {
      note: {
        notebookPath: this.notebookPath,
        filePath: path.relative(this.notebookPath.fsPath, absFilePath),
        title,
        config: noteConfig,
        mentions: oldMentions,
      },
      markdown,
    };
  }

  public async refreshNotesIfNotLoaded({
    dir = './',
    includeSubdirectories = false,
  }: RefreshNotesIfNotLoaded): Promise<Notes> {
    await this.refreshNotesIfNotLoadedMutex.runExclusive(async () => {
      if (!this.hasLoadedNotes) {
        // A refused-root notebook (filesystem root, home directory) is
        // refused inside refreshNotes; marking it loaded either way
        // keeps callers from retrying.
        await this.refreshNotes({
          dir,
          includeSubdirectories,
          refreshRelations: true,
        });
        this.hasLoadedNotes = true;
      }
    });
    return this.notes;
  }

  /**
   * True when the notebook is rooted at a directory the index must
   * refuse to walk:
   *
   * - a filesystem root (`/` on macOS/Linux, `C:\` on Windows),
   *   including dot-path spellings of it such as `/.`, which hosts can
   *   produce for untitled documents (they resolve to `/`);
   * - the user's home directory — hosts that resolve a loose markdown
   *   file's notebook root to its parent directory produce `~` whenever
   *   the file sits directly in it, and indexing `~` recursively stats
   *   and reads files all over it (on macOS `~/Library` alone spans
   *   Mail, Messages and iCloud data), which is the filesystem scan of
   *   vscode-markdown-preview-enhanced#2376 all over again.
   *
   * Every refresh entry point refuses to walk such a root.  Warns once.
   */
  private skipIndexingIfRootIsRefused(): boolean {
    const resolved = path.resolve(this.notebookPath.fsPath);
    let reason: string | undefined;
    if (path.parse(resolved).root === resolved) {
      reason = 'a filesystem root';
    } else if (isSamePath(resolved, path.resolve(os.homedir()))) {
      reason = 'the home directory';
    }
    if (!reason) {
      return false;
    }
    if (!this.refusedRootWarned) {
      this.refusedRootWarned = true;
      console.warn(
        `Crossnote: notebook root "${this.notebookPath.fsPath}" is ${reason}; ` +
          'skipping note indexing (wikilinks/backlinks/graph will find nothing). ' +
          'Open a specific folder as the notebook root instead.',
      );
    }
    return true;
  }

  /** Try to load a .gitignore file from the given absolute directory path. */
  private async loadGitignoreForDir(
    dirAbsPath: string,
  ): Promise<Ignore | null> {
    try {
      const content = await this.fs.readFile(
        path.join(dirAbsPath, '.gitignore'),
      );
      return ignore().add(content);
    } catch {
      // No .gitignore in this directory, or unreadable — that's fine.
      return null;
    }
  }

  public async refreshNotes(args: RefreshNotesArgs): Promise<Notes> {
    return this.refreshNotesMutex.runExclusive(async () => {
      if (this.skipIndexingIfRootIsRefused()) {
        return this.notes;
      }
      this.walkedEntriesThisRefresh = 0;
      const { refreshRelations = true } = args;
      if (refreshRelations) {
        this.notes = {};
        this.referenceMap = new ReferenceMap();
        this.tagReferenceMap = new TagReferenceMap();
        this.search = new Search();
        this.processedMtimes.clear();
      }
      await this._refreshNotesInternal({
        ...args,
        refreshRelations,
      });
      return this.notes;
    });
  }

  /**
   * Incremental version of `refreshNotes`: instead of wiping the
   * indices and rebuilding from scratch, walk the workspace and only
   * re-process files whose on-disk mtime has advanced past the value
   * recorded in `processedMtimes` (set during the most recent full
   * refresh or prior incremental refresh).  Newly-added files are
   * processed; cached entries that no longer exist on disk are
   * removed (their reference / tag entries cleaned up).
   *
   * Designed to be cheap to call from a file-system watcher.  The
   * directory walk still has to stat every file under `dir`, but the
   * O(N) markdown re-tokenisation is skipped for unchanged files.
   *
   * Shares the `refreshNotesMutex` with `refreshNotes` so the two
   * can't race against each other.
   */
  public async refreshNotesIncremental(args: RefreshNotesArgs): Promise<Notes> {
    return this.refreshNotesMutex.runExclusive(async () => {
      if (this.skipIndexingIfRootIsRefused()) {
        return this.notes;
      }
      this.walkedEntriesThisRefresh = 0;
      const { dir = './', includeSubdirectories = false } = args;
      const onDisk = new Map<string, number>();
      await this._collectOnDiskMtimes(dir, includeSubdirectories, [], onDisk);

      // (1) Removals: cached files no longer on disk.
      const toRemove: string[] = [];
      for (const fp of Object.keys(this.notes)) {
        if (!onDisk.has(fp)) toRemove.push(fp);
      }
      for (const fp of toRemove) {
        await this.removeNoteRelations(fp);
        this.search.remove(fp);
        this.processedMtimes.delete(fp);
      }

      // (2) Additions + changes.  An entry is processed if:
      //   - it's not in the mtimes map (new file, or first time this
      //     incremental run sees it); OR
      //   - the on-disk mtime is strictly newer than the last stamp.
      // Strict `>` matches what most fs watchers signal (granularity
      // is at least 1 ms on Linux/Darwin; we don't need fudge here).
      const toProcess: string[] = [];
      for (const [fp, mtime] of onDisk) {
        const stamped = this.processedMtimes.get(fp);
        if (stamped === undefined || mtime > stamped) {
          toProcess.push(fp);
        }
      }

      const pendingInc: {
        notePath: string;
        markdown: string;
        mtime: number;
        wasNew: boolean;
      }[] = [];

      for (const fp of toProcess) {
        const result = await this.loadNoteFromDisk(fp);
        if (!result) continue;
        const { note, markdown } = result;
        const wasNew = !(note.filePath in this.notes);
        this.notes[note.filePath] = note;
        if (wasNew) {
          this.search.add(note.filePath, note.title, note.config.aliases);
        }
        const stampedMtime = onDisk.get(note.filePath);
        pendingInc.push({
          notePath: note.filePath,
          markdown,
          mtime: stampedMtime ?? Math.floor(Date.now() / 1000),
          wasNew,
        });
      }

      for (const { notePath, markdown, mtime } of pendingInc) {
        await this.processNoteMentionsAndMentionedBy(notePath, markdown);
        if (mtime !== undefined) {
          this.processedMtimes.set(notePath, mtime);
        }
      }

      return this.notes;
    });
  }

  /**
   * Recursively walk `dir` (relative to the notebook root), respecting
   * .gitignore at each level, and invoke `onFile(absPath, relPath, stats)`
   * for every regular file encountered.  `relPath` is forward-slash,
   * notebook-root-relative — the form `referenceMap` and friends use
   * as keys.
   *
   * Built-in skips: `node_modules`, `.git`, and anything matched by
   * a .gitignore in the current stack.  Directories are descended
   * into iff `includeSubdirectories` is true.
   *
   * Symbolic links are never followed: a link can point outside the
   * notebook root (escaping the workspace entirely) or form a cycle,
   * so entries whose stat reports `isSymbolicLink()` are skipped.
   *
   * Both `_refreshNotesInternal` (full rebuild) and
   * `_collectOnDiskMtimes` (incremental refresh) drive their work
   * through this helper so the gitignore semantics are defined in
   * exactly one place.  Used to be duplicated; please don't reintroduce
   * the duplication when adding new walk-driven features.
   */
  private async _walkNotebookDir(
    dir: string,
    includeSubdirectories: boolean,
    gitignoreStack: Array<{ ig: Ignore; base: string }>,
    onFile: (args: {
      absPath: string;
      relPath: string;
      stats: FileSystemStats;
    }) => Promise<void>,
  ): Promise<void> {
    const dirAbsPath = path.resolve(this.notebookPath.fsPath, dir);
    const normalizedDir = path
      .relative(this.notebookPath.fsPath, dirAbsPath)
      .replace(/\\/g, '/');

    // Load .gitignore from this directory and push onto the stack.
    const localIg = await this.loadGitignoreForDir(dirAbsPath);
    const currentStack: Array<{ ig: Ignore; base: string }> = localIg
      ? [...gitignoreStack, { ig: localIg, base: normalizedDir || '.' }]
      : gitignoreStack;

    /**
     * Returns true if `relPath` (relative to notebook root, forward-slash)
     * should be excluded by any .gitignore in the current stack.
     *
     * Each .gitignore instance is checked with the path made relative to its
     * own directory, matching standard git semantics (patterns in a nested
     * .gitignore are relative to that directory, not the repo root).
     */
    const isIgnoredByGitignore = (relPath: string): boolean => {
      for (const { ig, base } of currentStack) {
        const relFromBase =
          base === '.' || base === ''
            ? relPath
            : path.posix.relative(base, relPath);
        // Skip if relPath is outside this .gitignore's directory.
        if (relFromBase.startsWith('..')) {
          continue;
        }
        if (ig.ignores(relFromBase)) {
          return true;
        }
      }
      return false;
    };

    let files: string[];
    try {
      files = await this.fs.readdir(dirAbsPath);
    } catch {
      // Unreadable directory (EACCES/EPERM/...).  A walk of a large or
      // restricted tree hits these routinely — expected, not an error.
      return;
    }

    // The walk only reports files the note index can use — the same
    // markdown-extension and `maxNoteFileSize` gates `loadNoteFromDisk`
    // applies — so entries a large repo has plenty of (sources, build
    // output, images) are rejected here, after one stat, instead of
    // round-tripping through the loader (which used to stat them a
    // second time to reach the same conclusion).
    const sizeLimit = this.config.maxNoteFileSize ?? 0;
    const isIndexableMarkdown = (stats: FileSystemStats, name: string) =>
      stats.isFile() &&
      this.config.markdownFileExtensions.includes(path.extname(name)) &&
      (sizeLimit <= 0 || stats.size <= sizeLimit);

    // Entries of one directory are processed concurrently: on a large
    // notebook the stat + read of each file is latency-bound (Windows
    // stats run ~2-3 ms apiece), and the walk's wall time used to be the
    // per-directory sum. Node's libuv thread pool bounds the real
    // parallelism; `notes` / `pending` mutations are order-independent
    // (map inserts keyed by path, append-only arrays).
    const subdirPromises: Promise<void>[] = [];

    await Promise.all(
      files.map(async (file) => {
        // Always skip .git and node_modules regardless of .gitignore.
        if (file.match(/^(node_modules|\.git)$/)) {
          return;
        }

        const absFilePath = path.resolve(dirAbsPath, file);
        const relFromNotebook = path
          .relative(this.notebookPath.fsPath, absFilePath)
          .replace(/\\/g, '/');

        if (currentStack.length > 0 && isIgnoredByGitignore(relFromNotebook)) {
          return;
        }

        let stats: FileSystemStats;
        try {
          stats = await this.fs.stat(absFilePath);
        } catch {
          // Unstatable entry — same reasoning as the readdir catch above.
          return;
        }

        // Observability for runaway walks (#2376 took a guess-the-culprit
        // session to diagnose): once a single refresh crosses the threshold,
        // name the root once so a user report is actionable on its own.
        this.walkedEntriesThisRefresh += 1;
        if (
          !this.oversizedWalkWarned &&
          this.walkedEntriesThisRefresh > OVERSIZED_WALK_WARN_THRESHOLD
        ) {
          this.oversizedWalkWarned = true;
          console.warn(
            `Crossnote: the note index walk under "${this.notebookPath.fsPath}" ` +
              `has passed ${OVERSIZED_WALK_WARN_THRESHOLD} filesystem entries — ` +
              'this notebook root is unusually broad, so wikilink/backlink/graph ' +
              'indexing may be slow. If this is unexpected, open a smaller ' +
              'folder as the notebook root.',
          );
        }

        // Symbolic links can point outside the notebook root (or form
        // cycles), which would let the index walk escape the workspace
        // and stat/read files it has no business touching (#2376).
        // Links are therefore never followed by the walk; the same
        // Obsidian-style containment the rest of the index assumes.
        if (stats.isSymbolicLink()) {
          return;
        }

        if (isIndexableMarkdown(stats, relFromNotebook)) {
          await onFile({
            absPath: absFilePath,
            relPath: relFromNotebook,
            stats,
          });
        } else if (stats.isDirectory() && includeSubdirectories) {
          subdirPromises.push(
            this._walkNotebookDir(
              relFromNotebook,
              includeSubdirectories,
              currentStack,
              onFile,
            ),
          );
        }
      }),
    );

    // Directories recurse only after this directory's entries are
    // dispatched, matching the previous depth-first-with-siblings shape.
    await Promise.all(subdirPromises);
  }

  /**
   * Recursively stat all files under `dir` and write each markdown
   * file's notebook-relative path → mtimeMs into `out`.  The walk
   * already excludes files that are too large (`maxNoteFileSize`) or
   * have a non-markdown extension — the same gates `loadNoteFromDisk`
   * applies — so the incremental refresh never tries to process
   * something that the loader would reject.
   */
  private async _collectOnDiskMtimes(
    dir: string,
    includeSubdirectories: boolean,
    gitignoreStack: Array<{ ig: Ignore; base: string }>,
    out: Map<string, number>,
  ): Promise<void> {
    // The walk only reports files the index can process (markdown
    // extension, within `maxNoteFileSize`), so the mtime can be taken
    // as-is.
    await this._walkNotebookDir(
      dir,
      includeSubdirectories,
      gitignoreStack,
      async ({ relPath, stats }) => {
        // Floor: see comment in `refreshNotes` stamping path.
        out.set(relPath, Math.floor(stats.mtimeMs));
      },
    );
  }

  private async _refreshNotesInternal({
    dir = './',
    includeSubdirectories = false,
    gitignoreStack = [],
    refreshRelations = true,
  }: RefreshNotesInternalArgs): Promise<void> {
    const pending: { notePath: string; markdown: string; mtime: number }[] = [];

    await this._walkNotebookDir(
      dir,
      includeSubdirectories,
      gitignoreStack,
      async ({ relPath, stats }) => {
        // The walk already stat'ed the file and verified it passes the
        // markdown-extension and size gates — hand the stats through so
        // the loader doesn't stat again.
        const result = await this.loadNoteFromDisk(relPath, stats);
        if (!result) return;
        const { note, markdown } = result;
        this.notes[note.filePath] = note;
        this.search.add(note.filePath, note.title, note.config.aliases);
        if (refreshRelations) {
          pending.push({
            notePath: note.filePath,
            markdown,
            mtime: Math.floor(stats.mtimeMs),
          });
        }
      },
    );

    // Second pass: process mentions/tags after all notes are loaded,
    // so shortest-path wiki link resolution can see the full index.
    for (const { notePath, markdown, mtime } of pending) {
      await this.processNoteMentionsAndMentionedBy(notePath, markdown);
      this.processedMtimes.set(notePath, mtime);
    }
  }

  /*
  // NOTE: This function is hidden for now.
  public async writeNote(
    filePath: string,
    markdown: string,
    noteConfig: NoteConfig,
  ): Promise<Note | null> {
    // noteConfig.modifiedAt = new Date();
    const oMarkdown = markdown;
    try {
      const data = matter(markdown);
      // if (data.data['note'] && data.data['note'] instanceof Object) {
      //   noteConfig = Object.assign({}, noteConfig, data.data['note'] || {});
      // }
      const frontMatter = Object.assign(data.data || {}, noteConfig);
      // delete frontMatter['note'];
      const aliases = frontMatter['aliases'];
      if (!aliases || !aliases.length) {
        delete frontMatter['aliases'];
      }
      markdown = data.content;
      markdown = matterStringify(markdown, frontMatter);
    } catch (error) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      markdown = matterStringify(markdown, noteConfig as any);
    }

    await this.fs.writeFile(this.resolveNoteAbsolutePath(filePath), markdown);

    const note = await this.getNote(filePath, true);
    if (note) {
      note.markdown = oMarkdown;
    }
    return note;
  }
  */

  public async removeNoteRelations(filePath: string) {
    const note = await this.getNote(filePath);
    if (!note) {
      return;
    }
    // Drop any tag references this note contributed.
    this.tagReferenceMap.deleteReferencesFrom(note.filePath);
    const mentions = note.mentions;
    for (const filePath in mentions) {
      this.referenceMap.deleteReferences(filePath, note.filePath);
    }
    delete this.notes[note.filePath];
  }

  /**
   * Delete a note and update the internal note relations and search index.
   *
   * @param filePath Note to delete.
   * @param alreadyDeleted Set to `true` when the caller has already removed
   *   the file from disk (e.g. a filesystem watcher reacting to a deletion
   *   event). In that case the file is left untouched — a replacement file
   *   recreated at the same path (e.g. by a Git checkout) must survive —
   *   and only the internal bookkeeping is refreshed.
   */
  public async deleteNote(filePath: string, alreadyDeleted: boolean = false) {
    const absFilePath = this.resolveNoteAbsolutePath(filePath);
    if (!alreadyDeleted && (await this.fs.exists(absFilePath))) {
      await this.fs.unlink(absFilePath);
    }
    await this.removeNoteRelations(filePath);
    this.search.remove(filePath);
  }

  /**
   * // NOTE: This function is hidden for now.
  public async duplicateNote(filePath: string) {
    const oldNote = await this.getNote(filePath);
    if (!oldNote) return;
    const noteConfig = oldNote.config;
    noteConfig.createdAt = new Date();
    noteConfig.modifiedAt = new Date();
    const newFilePath = filePath.replace(/\.md$/, '.copy.md');
    await this.writeNote(newFilePath, oldNote.markdown, noteConfig);
    return await this.getNote(newFilePath, true);
  }
  */

  /**
   * Get the absolute path of the note
   * @param filePath
   * @returns
   */
  public resolveNoteAbsolutePath(filePath: string) {
    if (path.isAbsolute(filePath)) {
      return filePath;
    } else {
      return path.resolve(this.notebookPath.fsPath, filePath);
    }
  }

  /**
   * Get the relative path of the note to the notebook directory
   * @param filePath
   * @returns
   */
  public resolveNoteRelativePath(filePath: string) {
    if (path.isAbsolute(filePath)) {
      return path.relative(this.notebookPath.fsPath, filePath);
    } else {
      return filePath;
    }
  }

  // -------------------------------------------------
  // Functions below are for markdown engine

  public getNoteMarkdownEngine(filePath: string) {
    filePath = this.resolveNoteRelativePath(filePath);
    if (!(filePath in this.markdownEngines)) {
      this.markdownEngines[filePath] = new MarkdownEngine({
        notebook: this,
        filePath: this.resolveNoteAbsolutePath(filePath),
      });
    }
    return this.markdownEngines[filePath];
  }

  public getNoteMarkdownEngines() {
    return this.markdownEngines;
  }

  public clearAllNoteMarkdownEngineCaches() {
    for (const filePath in this.markdownEngines) {
      this.markdownEngines[filePath].clearCaches();
    }
  }

  /**
   * Process wiki link
   * @param content content is string like "Test", "test.md | Test"
   * @returns
   */
  public processWikilink(content: string): {
    text: string;
    link: string;
    hash?: string;
    blockRef?: string;
  } {
    const splits = content.split('|');
    let link: string;
    let text: string;
    if (splits.length === 1) {
      text = splits[0].trim();
      link = text;
    } else {
      if (this.config.useGitHubStylePipedLink) {
        text = splits[0].trim();
        link = splits[1].trim();
      } else {
        text = splits[1].trim();
        link = splits[0].trim();
      }
    }

    // parse hash and block reference from link
    // Support: [[note#heading]], [[note^block-id]], [[note#heading^block-id]]
    const hashIndex = link.lastIndexOf('#');
    const blockRefIndex = link.lastIndexOf('^');
    let hash = '';
    let blockRef = '';
    if (hashIndex >= 0 && blockRefIndex >= 0 && blockRefIndex > hashIndex) {
      hash = link.slice(hashIndex, blockRefIndex);
      blockRef = link.slice(blockRefIndex);
      link = link.slice(0, hashIndex);
    } else if (hashIndex >= 0) {
      hash = link.slice(hashIndex);
      link = link.slice(0, hashIndex);
    } else if (blockRefIndex >= 0) {
      blockRef = link.slice(blockRefIndex);
      link = link.slice(0, blockRefIndex);
    }

    // `[[#heading]]` and `[[^block-id]]` name no file: they lead to the note
    // they are written in.
    if (!link) {
      return { link: '', text, hash, blockRef };
    }

    // transform file name if needed
    const parsed = path.parse(link);
    let fileName = parsed.name;
    let fileExtension = parsed.ext;

    // NOTE: The approach below might not work well for
    // link like `0.7.4` as `.4` is detected as the file extension.
    if (fileExtension.match(/^\.\d+$/)) {
      fileName += fileExtension;
      fileExtension = '';
    }

    if (
      this.config.wikiLinkTargetFileNameChangeCase !== 'none' &&
      this.config.wikiLinkTargetFileNameChangeCase in caseAnything
    ) {
      fileName =
        caseAnything[this.config.wikiLinkTargetFileNameChangeCase](fileName);
    }
    if (!fileExtension) {
      fileExtension = this.config.wikiLinkTargetFileExtension;
    }
    link = path.join(parsed.dir, fileName + fileExtension);
    if (hash) {
      link += hash;
    }
    if (blockRef) {
      link += blockRef;
    }

    return { link, text, hash, blockRef };
  }

  /**
   * Resolve a wiki link file path to a notebook-root-relative path.
   * Used by both index-time mention tracking and render-time embed
   * resolution so both paths agree on link resolution.
   *
   * @param link — the file portion of the link (after
   *   processWikilink, without fragment/hash/block-id)
   * @param currentNoteFilePath — the notebook-relative path of the
   *   note containing this link. A link that names no file (`[[#heading]]`)
   *   resolves to it as it is given — empty when no note is being rendered,
   *   the link then has a bare fragment.
   * @returns notebook-root-relative file path
   */
  public resolveWikilink(link: string, currentNoteFilePath: string): string {
    // A wikilink that names no file (`[[#heading]]`) leads to the note it is
    // written in.
    if (!link) {
      return currentNoteFilePath;
    }
    if (!path.extname(link)) {
      link = link + this.config.wikiLinkTargetFileExtension;
    }
    if (link.startsWith('/')) {
      return path.relative(
        this.notebookPath.fsPath,
        path.join(this.notebookPath.fsPath, '.' + link),
      );
    }

    const mode = this.config.wikiLinkResolution;

    if (mode === 'absolute') {
      return path.relative(
        this.notebookPath.fsPath,
        path.join(this.notebookPath.fsPath, link),
      );
    }

    if (mode === 'shortest') {
      // Normalize to forward slashes for cross-platform comparison.
      const normalizedLink = link.replace(/\\/g, '/');

      // Suffix-matching: bare filename (no '/') matches any note with that
      // basename; a partial path (has '/') matches notes whose path ends
      // with that sub-path.  This lets [[summary/report]] resolve to any
      // note whose path ends with "summary/report.md", disambiguating
      // same-named files in different directories.
      const candidates = Object.keys(this.notes).filter((notePath) => {
        const normalizedNote = notePath.replace(/\\/g, '/');
        return (
          normalizedNote === normalizedLink ||
          normalizedNote.endsWith('/' + normalizedLink)
        );
      });
      if (candidates.length === 1) {
        return candidates[0];
      }
      if (candidates.length > 1) {
        // Normalize to forward slashes for cross-platform depth comparison
        // and same-directory preference (path.sep is '\' on Windows).
        const normalize = (p: string) => p.replace(/\\/g, '/');
        candidates.sort(
          (a, b) =>
            normalize(a).split('/').length - normalize(b).split('/').length ||
            a.localeCompare(b),
        );
        const bestDepth = normalize(candidates[0]).split('/').length;
        const shortest = candidates.filter(
          (c) => normalize(c).split('/').length === bestDepth,
        );
        const normalizedDir = normalize(path.dirname(currentNoteFilePath));
        const inDir = shortest.find((c) => {
          const nc = normalize(c);
          // When the current note is at the notebook root, prefer root-level
          // candidates (no '/' in their path).
          if (normalizedDir === '.') {
            return !nc.includes('/');
          }
          return nc.startsWith(normalizedDir + '/');
        });
        return inDir || shortest[0];
      }
      // No match found — fall through to relative resolution.
    }

    // Relative to current note's directory (default).
    // Guard: when currentNoteFilePath is '' (not set by MarkdownEngine),
    // path.dirname(notebookPath) would escape above the notebook root.
    // Treat '' as a virtual file at the notebook root instead.
    const noteDir = currentNoteFilePath
      ? path.dirname(path.join(this.notebookPath.fsPath, currentNoteFilePath))
      : this.notebookPath.fsPath;
    return path.relative(this.notebookPath.fsPath, path.join(noteDir, link));
  }
}
