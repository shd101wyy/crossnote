import * as fs from 'fs/promises';
import { escape } from 'html-escaper';
import * as Papa from 'papaparse';
import * as path from 'path';
import { fileURLToPath } from 'url';

import {
  assertExportMayWrite,
  isOutsideUntrustedNotebook,
  untrustedNotebookRefusal,
} from '../lib/paths';
import * as temp from '../lib/temp';
import {
  BlockAttributes,
  parseBlockAttributes,
  stringifyBlockAttributes,
} from '../lib/block-attributes';
import computeChecksum from '../lib/compute-checksum';
import { processPaths } from '../lib/markdown-paths';
import { escapeUrlPath, splitUrlReference, toFileURL } from '../utility';
import { Notebook } from '../notebook';
import { findFragmentTargetLine } from '../notebook/note-fragments';
import { MarkdownParser } from '../notebook/types';
import * as PDF from '../tools/pdf';
import { COLON_FENCE_CODE_LANGUAGES } from '../custom-markdown-it-features/colon-fenced-code-blocks';
import { parseBlockInfo } from '../lib/block-info/parse-block-info';
import { CustomSubjects } from './custom-subjects';
import HeadingIdGenerator from './heading-id-generator';
import { renderLess } from '../lib/render-less';
import {
  importEndMarker,
  importStartMarker,
  newSlideMarkerToken,
  slideMarker,
} from './page-markers';
import { HeadingData } from './toc';

export interface TransformMarkdownOutput {
  outputString: string;
  /**
   * An array of slide configs.
   */
  slideConfigs: BlockAttributes[];
  /**
   * whehter we found [TOC] in markdown file or not.
   */
  tocBracketEnabled: boolean;

  /**
   * imported javascript and css files
   * convert .js file to <script src='...'></script>
   * convert .css file to <link href='...'></link>
   */
  JSAndCssFiles: string[];

  headings: HeadingData[];

  /**
   * Get `---\n...\n---\n` string.
   */
  frontMatterString: string;
}

export interface TransformMarkdownOptions {
  fileDirectoryPath: string;
  projectDirectoryPath: string;
  filesCache: { [key: string]: string };
  useRelativeFilePath: boolean;
  forPreview: boolean;
  markdownParser?: MarkdownParser;
  forMarkdownExport?: boolean;
  /**
   * Whether a `<!-- slide -->` comment is left out as any other comment is:
   * no marker of a slide is written for it. Its lines stay, blank, as the
   * lines of every comment do. For a document that has no slides: the pandoc
   * export.
   */
  omitSlideComments?: boolean;
  protocolsWhiteListRegExp: RegExp | null;
  notSourceFile?: boolean;
  fileHash?: string;
  imageDirectoryPath?: string;
  headingIdGenerator?: HeadingIdGenerator;
  notebook: Notebook;
  forJest?: boolean;
  timestamp?: number;
  /**
   * Numbers the slide markers of the file and of the files it imports, so
   * that no two markers in the page name the same slide configuration. A file
   * passes the counter it was given to the files it imports.
   */
  slideMarkerCounter?: { next: number };
  /**
   * The token of the rendering, which goes into every slide marker written
   * here and in the markdown files this file imports: only
   * `slideMarkerRegExp(token)` finds those markers again, so one written as
   * text starts no slide (crossnote#589). A rendering generates one
   * (`newSlideMarkerToken()`) and hands it down to every transform of its
   * page. A transform that is handed none gets a token of its own, which
   * nobody else knows: no page is cut at what it writes. No marker is
   * written for the pandoc export (`omitSlideComments`) or for the markdown
   * export (`forMarkdownExport`).
   */
  slideMarkerToken?: string;
  /**
   * What is imported on the way down to this content: the file of the page
   * and every file it imports, each other (`newImportChain`); a heading, a
   * block or a range of lines of a file by a key of its own. What is on it
   * imports itself, directly or through the others: importing it again would
   * never end. How many are on it is how deep this one is imported.
   */
  importChain?: Set<string>;
  /**
   * How many files the page has imported so far, those of this file included.
   * A rendering makes one (`{ count: 0 }`) and hands it to every transform of
   * its page and to the `parseMD` of every file it embeds: a page imports at
   * most `MAX_PAGE_IMPORTS` files in all.
   */
  importCounter?: { count: number };
}

/**
 * The key of a slide configuration that holds the number of its marker in the
 * page. Not an attribute of the slide.
 */
export const SLIDE_MARKER_NUMBER = 'markerNumber';

/**
 * How deep the files of a page may be imported, one into another — an inline
 * `![[…]]` embed included (`render-enhancers/embedded-wikilinks.ts`). The
 * chain of imports cuts every cycle; this bounds what a page can hold, as
 * each level of an `@import` encodes what it imports once more and grows
 * several times over.
 */
export const MAX_IMPORT_DEPTH = 10;

/**
 * How many files a page may import in all, an embed in a line included. The
 * depth rule bounds how deep, not how many: files that import one another, or
 * a file that imports its own sections, are work by their number — eight
 * sections of a file imported into it turn the whole file over a hundred
 * thousand times within ten levels.
 */
export const MAX_PAGE_IMPORTS = 1000;

/** The chain of imports of the page that `filePath` is: the file itself. */
export function newImportChain(filePath: string): Set<string> {
  return new Set([importFileKey(filePath)]);
}

/**
 * What tells a file from another in a chain of imports: its absolute path,
 * lower-cased on Windows, which takes `A.md` for `a.md`, and in one Unicode
 * form on macOS, which takes one form for another.
 */
export function importFileKey(absoluteFilePath: string): string {
  const key =
    process.platform === 'darwin'
      ? absoluteFilePath.normalize('NFC')
      : absoluteFilePath;
  // Only Windows ignores case everywhere; macOS has volumes that do not,
  // where `A.md` and `a.md` are two files. A cycle behind two spellings of
  // one name is cut one file later.
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

/**
 * The part of a file that an import takes, as written: nothing for the whole
 * file; otherwise the heading or the block behind the `#` (`fileHash`), the
 * lines from `line_begin` to `line_end`, or both.
 */
function importedPart(fileHash: string, config: BlockAttributes): string {
  const lines =
    config['line_begin'] || config['line_end']
      ? `{${config['line_begin'] ?? ''}:${config['line_end'] ?? ''}}`
      : '';
  return fileHash + lines;
}

/**
 * Why what is imported cannot be imported into a page whose chain of imports
 * is `importChain` and that has imported `imports` files so far: `key` — what
 * tells it from another there, see `importFileKey` — is already on the way
 * down, the files are nested too deep, or the page has imported enough.
 * `filePath` is what the page shows. `null` when it can: count it then.
 */
export function importRefusal(
  importChain: Set<string>,
  imports: number,
  key: string,
  filePath: string,
): string | null {
  if (importChain.has(key)) {
    return `Circular import: "${filePath}" is already being imported`;
  }
  if (importChain.size > MAX_IMPORT_DEPTH) {
    return `Imports are nested more than ${MAX_IMPORT_DEPTH} deep: "${filePath}"`;
  }
  if (imports >= MAX_PAGE_IMPORTS) {
    return `More than ${MAX_PAGE_IMPORTS} files are imported into this page: "${filePath}"`;
  }
  return null;
}

/**
 * Why `![[#heading]]` and `![[^block-id]]` are not embedded: they name no
 * file, and a part of the note they stand in is not embedded. `target` is
 * what the link names.
 */
export function selfEmbedRefusal(target: string): string {
  return `A part of the note it is written in is not embedded: "![[${target}]]" names no file`;
}

const fileExtensionToLanguageMap = {
  vhd: 'vhdl',
  erl: 'erlang',
  dot: 'dot',
  gv: 'dot',
  viz: 'dot',
};

/**
 * The slide configs of an imported file, for the file that imports it. The
 * slides count as being on the line of the import, and the paths of their
 * backgrounds, which the importing file resolves against its own directory,
 * are made paths from the root of the project: those are resolved the same
 * from either file. Where the file has no directory here, as one on the web,
 * its backgrounds are left as they are written.
 */
function importedSlideConfigs(
  slideConfigs: BlockAttributes[],
  lineNo: number,
  fileDirectoryPath: string | null,
  projectDirectoryPath: string,
  protocolsWhiteListRegExp: RegExp | null,
): BlockAttributes[] {
  const backgrounds = [
    'data-background-image',
    'data-background-video',
    'data-background-iframe',
  ];
  return slideConfigs.map((slideConfig) => {
    const config: BlockAttributes = { ...slideConfig, lineNo };
    for (const background of backgrounds) {
      const value = config[background];
      if (!fileDirectoryPath || typeof value !== 'string') {
        continue;
      }
      const { path: backgroundPath, suffix } = splitUrlReference(value);
      // A URL, or a path from the root of the project or of the system, is
      // resolved the same from either file.
      if (
        (protocolsWhiteListRegExp && value.match(protocolsWhiteListRegExp)) ||
        value.startsWith('data:') ||
        value.startsWith('tag://') ||
        value.startsWith('#') ||
        path.isAbsolute(backgroundPath)
      ) {
        continue;
      }
      config[background] =
        '/' +
        escapeUrlPath(
          path.relative(
            projectDirectoryPath,
            path.resolve(fileDirectoryPath, backgroundPath),
          ),
        ) +
        suffix;
    }
    return config;
  });
}

/**
 * Convert 2D array to markdown table.
 * The first row is headings.
 */
function twoDArrayToMarkdownTable(twoDArr: string[][]): string {
  let output = '  \n';
  twoDArr.forEach((arr, offset) => {
    let i = 0;
    output += '|';
    while (i < arr.length) {
      output += arr[i] + '|';
      i += 1;
    }
    output += '  \n';
    if (offset === 0) {
      output += '|';
      i = 0;
      while (i < arr.length) {
        output += '---|';
        i += 1;
      }
      output += '  \n';
    }
  });

  output += '  ';
  return output;
}

function createAnchor(
  lineNo: number,
  {
    extraClass = '',
    tag = 'p',
    prefix = '',
  }: { extraClass?: string; tag?: string; prefix?: string } = {},
) {
  const prefixTrimmedEnd = prefix.trimEnd();
  return `\n${prefixTrimmedEnd}\n${prefix}<${tag} data-source-line="${
    lineNo + 1
  }" class="${extraClass}" style="margin:0;"></${tag}>\n${prefixTrimmedEnd}\n${prefixTrimmedEnd}`;
}

let DOWNLOADS_TEMP_FOLDER: string | null = null;
/**
 * download file and return its local path
 */
async function downloadFileIfNecessary(filePath: string): Promise<string> {
  if (!filePath.match(/^https?:\/\//)) {
    return filePath;
  }

  if (!DOWNLOADS_TEMP_FOLDER) {
    DOWNLOADS_TEMP_FOLDER = temp.mkdirSync('crossnote_downloads');
  }

  const response = await fetch(filePath);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${filePath}: ${response.status}`);
  }
  const buffer = await response.arrayBuffer();
  const localFilePath =
    path.resolve(
      DOWNLOADS_TEMP_FOLDER ?? '/tmp/crossnote_downloads',
      computeChecksum(filePath),
    ) + path.extname(filePath);
  await fs.writeFile(localFilePath, Buffer.from(buffer));
  return localFilePath;
}

async function isFile(notebook: Notebook, filePath: string): Promise<boolean> {
  try {
    return (await notebook.fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether `loadFile` found an image at an address of the web: its content is
 * the address then, which is also how `filesCache` keeps such an image.
 */
function isWebImage(filePath: string, fileContent: string): boolean {
  return /^https?:\/\//.test(filePath) && fileContent === filePath;
}

/**
 *
 * Load file by `filePath`
 * @param filePath
 * @param param1
 * @param filesCache
 */
async function loadFile(
  filePath: string,
  {
    fileDirectoryPath,
    imageDirectoryPath,
    notebook,
  }: {
    fileDirectoryPath: string;
    imageDirectoryPath: string;
    notebook: Notebook;
  },
  filesCache: { [key: string]: string } = {},
): Promise<string> {
  if (filesCache[filePath]) {
    return filesCache[filePath];
  }

  // Less follows the `@import`s of the file itself, wherever they lead, and
  // reads what they name: a notebook that is not trusted compiles none.
  if (!notebook.trusted && filePath.endsWith('.less')) {
    throw new Error(
      `Not imported: "${filePath}" is not compiled: Less follows the imports of a .less file itself, and this notebook is not trusted`,
    );
  }

  if (filePath.endsWith('.less')) {
    // less file
    const data = await notebook.fs.readFile(filePath);
    return await new Promise<string>((resolve, reject) => {
      renderLess(data, [path.dirname(filePath)], (error, output) => {
        if (error) {
          return reject(error);
        } else {
          return resolve(output?.css || '');
        }
      });
    });
  } else if (filePath.endsWith('.pdf')) {
    // pdf file
    const localFilePath = await downloadFileIfNecessary(filePath);
    const svgMarkdown = await PDF.toSVGMarkdown(localFilePath, {
      markdownDirectoryPath: fileDirectoryPath,
      svgDirectoryPath: imageDirectoryPath,
      // The pages are judged where they are written when that is a folder of
      // the notebook, the folder of images of an export; a preview keeps them
      // in a directory of crossnote's own, which is no file of a note's.
      mayWrite: imageDirectoryPath
        ? (file) => assertExportMayWrite(notebook, file)
        : undefined,
    });
    return svgMarkdown;
  } else if (filePath.match(/^https?:\/\//)) {
    /*
  else if filePath.endsWith('.js') # javascript file
    requiresJavaScriptFiles(filePath, forPreview).then (jsCode)->
      return resolve(jsCode)
    .catch (e)->
      return resolve(e)
    # .catch (error)->
    #  return reject(error)
  */
    // online file
    const url = filePath;
    // github
    if (filePath.startsWith('https://github.com/')) {
      filePath = filePath
        .replace('https://github.com/', 'https://raw.githubusercontent.com/')
        .replace('/blob/', '/');
    }

    return await fetch(filePath).then((res) => {
      if (!res.ok) {
        throw new Error(`Failed to fetch ${filePath}: ${res.status}`);
      }
      return /^image\//i.test(res.headers.get('content-type') ?? '')
        ? url
        : res.text();
    });
  } else {
    // local file
    return await notebook.fs.readFile(filePath);
  }
}

/**
 * Transform markdown string before rendering it to HTML.
 * NOTE: The outputString should have the same number of lines as the inputString for source mapping.
 */
// Matches a `^block-id` suffix: a whitespace run, a caret, and the id at
// end of line.  The whole run is part of the match (the replacement
// collapses it to one space), and its start is located by the lookbehind
// rather than by a `(.*?)` head.  This regex runs on nearly every line,
// so it must stay linear-time on lines that do NOT match: the lookbehind
// rejects interior offsets of a whitespace run in O(1), so each run is
// scanned once.  A lazy `(.*?)` head backtracks quadratically in line
// length, and a bare `\s+\^` suffix (even `^`-anchored) quadratically in
// run length; the perf smoke tests in test/block-id.test.ts pin both
// regimes.
const BLOCK_ID_RE = /(?<!\s)\s+\^([a-zA-Z0-9_-]+)$/;

/**
 * Cheap check that a note might have an `@import` or image inside an
 * indented code block (crossnote#594). The class cannot cross a line
 * break: a `\s` here is quadratic on a run of whitespace-only lines
 * (the engine restarts at every line and backtracks through the run).
 * Two `[ \t>]*` runs around `(?:\t| {4})` are quadratic on a long
 * run of spaces on one line; a lookahead for the indent keeps the
 * match linear. The class still covers a tab with 1–3 spaces
 * (`\t @import`) and a `>` after four spaces (`    > @import`), which
 * the line test at the import site sees after the `>` is stripped.
 */
const INDENTED_IMPORT_GATE = /^(?=[ \t>]*(?:\t| {4}))[ \t>]*(?:@import|!\[)/m;

/**
 * Same prefix the transform pass takes off a line before reading it.
 */
const BLOCKQUOTE_PREFIX_RE = /^\s*(>+)\s?/;

/**
 * Same subject the transform pass reads from an HTML comment
 * (`\s` includes NBSP).
 */
const HTML_COMMENT_SUBJECT_RE = /^<!--\s+([^\s]+)/;

const SLIDE_SUBJECT_RE = /^\.?slide:?$/;

function splitQuotePrefix(line: string): {
  line: string;
  blockquotePrefix: string;
} {
  const blockquoteMatch = line.match(BLOCKQUOTE_PREFIX_RE);
  if (blockquoteMatch) {
    return {
      blockquotePrefix: blockquoteMatch[0],
      line: line.replace(blockquoteMatch[0], ''),
    };
  }
  return { line, blockquotePrefix: '' };
}

/**
 * Whether this line, as the transform pass sees it (quote prefix
 * already taken off), is a `<!-- slide -->` comment.
 */
function isSlideCommentLine(line: string): boolean {
  const subjectMatch = line.match(HTML_COMMENT_SUBJECT_RE);
  if (!subjectMatch) {
    return false;
  }
  const subject = subjectMatch[1];
  return subject in CustomSubjects && SLIDE_SUBJECT_RE.test(subject);
}

/**
 * This pass writes a `<!-- slide -->` as a paragraph marker
 * (`slideMarker()`, then two spaces), so an indented line right
 * after it continues that paragraph on the page. The raw note still
 * has an HTML comment, and markdown-it would call the next line a
 * `code_block`. Parse this rewritten form so the two agree.
 * Line count is kept so `token.map` still matches `lineNo`.
 * The number of the marker does not matter here: only where the code
 * blocks are is read off the parse.
 */
function slideCommentsAsWritten(src: string, slideMarkerToken: string): string {
  const marker = slideMarker(0, slideMarkerToken) + '  ';
  let out = '';
  let i = 0;
  while (i < src.length) {
    const nl = src.indexOf('\n', i);
    const lineEnd = nl < 0 ? src.length : nl;
    const line = src.slice(i, lineEnd);
    const { line: asPassSeesIt, blockquotePrefix } = splitQuotePrefix(line);
    if (isSlideCommentLine(asPassSeesIt)) {
      const close = src.indexOf('-->', i);
      if (close < 0) {
        // The pass ends the note at the first unclosed comment;
        // nothing below can close one, so stop looking.
        out += src.slice(i);
        break;
      }
      const comment = src.slice(i, close + 3);
      let newlines = 0;
      for (let k = 0; k < comment.length; k++) {
        if (comment.charCodeAt(k) === 10) {
          newlines += 1;
        }
      }
      out += blockquotePrefix + marker;
      for (let n = 0; n < newlines; n++) {
        out += '\n';
      }
      i = close + 3;
      continue;
    }
    out += src.slice(i, lineEnd);
    if (nl < 0) {
      break;
    }
    out += '\n';
    i = lineEnd + 1;
  }
  return out;
}

/**
 * The file an import target names when it is absolute: a `file://` URL, or a
 * Windows drive or UNC path (`C:/styles/my.less`, `\\server\share\x.less`).
 * A leading `/` is not included; in an import it means the project root.
 * Returns `null` for every other target (vscode-mpe#2349).
 */
export function absoluteImportPath(
  target: string,
  pathImpl: path.PlatformPath = path,
): string | null {
  if (/^file:\/\//i.test(target)) {
    try {
      return fileURLToPath(target);
    } catch {
      return null;
    }
  }
  if (!target.startsWith('/') && pathImpl.isAbsolute(target)) {
    return target;
  }
  return null;
}

/**
 * Whether a display-math block opened on a line has its closer after it, as
 * the parser requires of a block: without one the opener is prose. A closer
 * that was not found from some point is not found from a later one either,
 * so `noneFrom` remembers that point for each closer and the note is read
 * once.
 */
function hasCloserAhead(
  input: string,
  from: number,
  closeTag: string,
  noneFrom: Map<string, number>,
): boolean {
  if ((noneFrom.get(closeTag) ?? Infinity) <= from) {
    return false;
  }
  if (input.indexOf(closeTag, from) >= 0) {
    return true;
  }
  if (!noneFrom.has(closeTag)) {
    noneFrom.set(closeTag, from);
  }
  return false;
}

export async function transformMarkdown(
  inputString: string,
  {
    fileDirectoryPath = '',
    projectDirectoryPath = '',
    filesCache = {},
    useRelativeFilePath = false,
    forPreview = false,
    forMarkdownExport = false,
    omitSlideComments = false,
    markdownParser = 'markdown-it' as MarkdownParser,
    protocolsWhiteListRegExp = null,
    notSourceFile = false,
    imageDirectoryPath = '',
    headingIdGenerator = new HeadingIdGenerator(),
    notebook,
    forJest = false,
    fileHash,
    timestamp,
    slideMarkerCounter = { next: 0 },
    slideMarkerToken = newSlideMarkerToken(),
    importChain = new Set<string>(),
    importCounter = { count: 0 },
  }: TransformMarkdownOptions,
): Promise<TransformMarkdownOutput> {
  const usePandocParser = markdownParser === 'pandoc';
  // CRLF and a lone CR are line breaks as VS Code counts them, and to
  // markdown-it; the lines that name a source line are counted the same way.
  inputString = inputString.replace(/\r\n?/g, '\n');

  // Lines that markdown-it treats as an indented code block
  // (crossnote#594). Empty when the note has no indented import or
  // image, so those notes skip the second parse.
  // Which line is code is for markdown-it to say.
  // Pandoc is not covered: a 4-space indent is a CodeBlock to pandoc's
  // reader too, but pandoc-convert and markdown-convert skip this
  // check, so those exports still inline the file.
  const indentedCodeLines = new Set<number>();
  if (!usePandocParser && INDENTED_IMPORT_GATE.test(inputString)) {
    const toParse =
      !omitSlideComments && !forMarkdownExport
        ? slideCommentsAsWritten(inputString, slideMarkerToken)
        : inputString;
    for (const token of notebook.md.parse(toParse, {})) {
      if (token.type === 'code_block' && token.map) {
        const [start, end] = token.map;
        for (let n = start; n < end; n++) {
          indentedCodeLines.add(n);
        }
      }
    }
  }

  let lastOpeningCodeBlockFence: string | null = null;
  // null when not inside a `:::name … :::` block; 'code' when the inner
  // content is a code/diagram fence (markdown-it and markdown-yo consume it);
  // 'html-div' when we rewrote the markers as raw HTML <div>/</div> (pandoc
  // path for non-code names).
  let colonFenceState: null | 'code' | 'html-div' = null;
  let colonFenceMarkerLen = 0;
  let inMathDisplayBlock = false;
  let mathBlockCloseTag: string | null = null;
  // Where the search for a closer of a display-math block last found none.
  const noCloserFrom = new Map<string, number>();
  let codeChunkOffset = 0;
  let slideConfigs: BlockAttributes[] = [];
  const JSAndCssFiles: string[] = [];
  let headings: HeadingData[] = [];
  // The headings of the note itself. `headings` holds the headings of the
  // files the note imports as well, each where its import stands, which is
  // what the TOC is made of. A `#fragment` of the note is resolved among the
  // headings of the note alone: a heading of an imported file is not a
  // heading of the note, and its line number is a line of its own file, not
  // of the note (crossnote#629).
  const ownHeadings: HeadingData[] = [];
  let tocBracketEnabled = false;
  let frontMatterString = '';

  /**
   * As the recursive version of this function will cause the error:
   *   RangeError: Maximum call stack size exceeded
   * I wrote it in iterative way.
   * @param i start offset
   * @param lineNo start line number
   */
  async function helper(
    i: number,
    lineNo: number = 0,
  ): Promise<TransformMarkdownOutput> {
    let outputString = '';

    // Lines the output has beyond the lines of the note. A line of the note
    // is a line of the output, as a rule. A few are written as more than
    // one: under the pandoc parser an import that is written out as what it
    // imports (a markdown, an html or a csv file, a file of code or of a
    // diagram as a fenced block) and the opening marker of a `:::` div; and
    // a slide comment of several lines that a markdown export keeps. The
    // lines of the note after such a line start lower in the output than
    // their numbers say: `[lineNo, lines beyond the first]` for each of
    // them, in the order of the note (crossnote#593).
    const extraLines: Array<[number, number]> = [];

    /**
     * Write what line `lineNo` of the note has become — `lineNo` as this
     * loop counts it, from 0 — and remember the lines it took beyond the
     * first.
     */
    const writeLine = (lineNo: number, output: string) => {
      const lines = (output.match(/\n/g) ?? []).length;
      if (lines > 0) {
        extraLines.push([lineNo + 1, lines]);
      }
      outputString = outputString + output + '\n';
    };

    function getLine(i: number) {
      let end = inputString.indexOf('\n', i);
      if (end < 0) {
        end = inputString.length;
      }
      const { line, blockquotePrefix } = splitQuotePrefix(
        inputString.substring(i, end),
      );
      return {
        line,
        blockquotePrefix,
        end,
      };
    }

    const canCreateAnchor = () => forPreview && !notSourceFile;

    mainLoop: while (i < inputString.length) {
      // eslint-disable-next-line prefer-const
      let { line, blockquotePrefix, end } = getLine(i);
      outputString += blockquotePrefix;

      // ========== Start: Colon Fence (code or div) ==========
      // Handle :::name ... ::: fences.  Two sub-cases:
      //
      //   1. :::<diagram-lang>     — Azure DevOps / GitLab wiki style code
      //                              fence (mermaid, plantuml, …).  Markdown-it
      //                              consumes the block via the colon_fence
      //                              plugin; we just inject {data-source-line}
      //                              for preview sync.
      //   2. :::<other-name>       — Pandoc-style fenced div.  For pandoc we
      //                              rewrite the open/close markers as raw
      //                              HTML <div>/</div> so it doesn't render
      //                              the colons as literal text (#2275).  Blank
      //                              lines around the rewritten markers keep
      //                              the inner content parsing as markdown.
      //
      // Markdown-it (its colon_fence plugin) and markdown-yo (its colonFence
      // option) render both cases themselves, so the markup is left intact
      // in those paths.
      //
      // This section must run before the backtick-fence section so that
      // backtick fences inside a colon block are treated as content.
      // Also skip colon fence matching when inside a backtick code block
      // or when the `:::` line has leading whitespace (indented code block
      // or indented text — the colon fence rule requires no indentation).
      const inBacktickCodeBlock = !!lastOpeningCodeBlockFence;
      const inColonCodeBlock = colonFenceState === 'code';
      const inColonHtmlDiv = colonFenceState === 'html-div';
      const leadingSpace = line.match(/^(\s*)/)?.[1]?.length ?? 0;
      const colonFenceMatch = line.match(/^\s*(:{3,})(.*)/);
      if (colonFenceMatch && leadingSpace === 0) {
        const colonMarker = colonFenceMatch[1];
        const afterColons = colonFenceMatch[2].trim();
        if (
          !inBacktickCodeBlock &&
          !inColonCodeBlock &&
          !inColonHtmlDiv &&
          afterColons.length > 0
        ) {
          // Opening colon fence
          const langMatch = afterColons.match(/^([^\s{]+)/);
          const lang = (langMatch?.[1] ?? '').toLowerCase();
          const isCodeLang = COLON_FENCE_CODE_LANGUAGES.has(lang);
          if (markdownParser === 'pandoc' && !isCodeLang) {
            // Pandoc fenced-div path — rewrite as HTML so pandoc doesn't
            // print `:::name` literally.
            const blockInfo = parseBlockInfo(afterColons);
            const classes = (
              blockInfo.attributes['class'] ?? blockInfo.language
            )
              .toString()
              .split(/\s+/)
              .filter(Boolean);
            const classStr = classes.length
              ? ` class="${classes.join(' ')}"`
              : '';
            const idStr = blockInfo.attributes['id']
              ? ` id="${blockInfo.attributes['id']}"`
              : '';
            const customAttrs = Object.entries(blockInfo.attributes)
              .filter(([k]) => k !== 'class' && k !== 'id')
              .map(([k, v]) => ` ${k}="${v}"`)
              .join('');
            const sourceLineAttr = canCreateAnchor()
              ? ` data-source-line="${lineNo + 1}"`
              : '';
            line = `<div${classStr}${idStr}${sourceLineAttr}${customAttrs}>\n`;
            colonFenceState = 'html-div';
            colonFenceMarkerLen = colonMarker.length;
          } else {
            // Markdown-it (any info) or known code-language fence — keep the
            // ::: markers and inject {data-source-line} into the info string.
            if (canCreateAnchor()) {
              const optStart = line.indexOf('{');
              const optEnd = line.lastIndexOf('}');
              if (optStart > 0 && optEnd > 0) {
                const optString = line.substring(optStart + 1, optEnd);
                line =
                  line.substring(0, optStart) +
                  ` {${optString} data-source-line="${lineNo + 1}"}`;
              } else {
                line = line.trimEnd() + ` {data-source-line="${lineNo + 1}"}`;
              }
            }
            colonFenceState = 'code';
            colonFenceMarkerLen = colonMarker.length;
          }
          i = end + 1;
          writeLine(lineNo, line);
          lineNo = lineNo + 1;
          continue;
        } else if (
          (inColonCodeBlock || inColonHtmlDiv) &&
          afterColons.length === 0 &&
          colonMarker.length >= colonFenceMarkerLen
        ) {
          // Closing colon fence
          if (inColonHtmlDiv) {
            line = '</div>';
          }
          colonFenceState = null;
          colonFenceMarkerLen = 0;
          i = end + 1;
          lineNo = lineNo + 1;
          outputString = outputString + line + '\n';
          continue;
        }
      }

      if (inColonCodeBlock) {
        // Inside a colon code block — pass through unchanged, like backtick
        // blocks (no markdown parsing of the content).
        i = end + 1;
        lineNo = lineNo + 1;
        outputString = outputString + line + '\n';
        continue;
      }
      // Inside an html-div colon block we do NOT short-circuit — the inner
      // content should continue through the rest of the transformer (anchors,
      // tag syntax, …) and is parsed as markdown by the downstream parser.
      // ========== End: Colon Fence ==========

      // ========== Start: Code Block ==========
      const inCodeBlock = !!lastOpeningCodeBlockFence;
      const currentCodeBlockFence = (line.match(/^\s*[`]{3,}/) || [])[0];
      if (currentCodeBlockFence) {
        const rest = line.substring(currentCodeBlockFence.length);
        if (rest.trim().match(/[`]{3,}/)) {
          // Issue: https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1848
          // This is not a valid code block
          // For example:
          //
          // ```javascript```
        } else {
          // Start of code block
          if (!inCodeBlock && canCreateAnchor()) {
            const optStart = line.indexOf('{');
            const optEnd = line.lastIndexOf('}');
            if (optStart > 0 && optEnd > 0) {
              // Found options
              const optString = line.substring(optStart + 1, optEnd);
              line =
                line.substring(0, optStart) +
                ` {${optString} data-source-line="${lineNo + 1}"}`;
            } else {
              line = line.trimEnd() + ` {data-source-line="${lineNo + 1}"}`;
            }
          }

          const containsCmd = !!line.match(/"?cmd"?\s*[:=\s}]/);
          if (!inCodeBlock && !notSourceFile && containsCmd) {
            // it's code chunk, so mark its offset
            line = line.replace('{', `{code_chunk_offset=${codeChunkOffset}, `);
            codeChunkOffset++;
          }

          if (!inCodeBlock) {
            lastOpeningCodeBlockFence = currentCodeBlockFence;
          } else if (
            lastOpeningCodeBlockFence !== null &&
            // A closing fence carries no info string (CommonMark). Treating
            // "```bash" as a closer desyncs this tracker from markdown-it
            // whenever markdown-it auto-closes a fence at a container
            // boundary (e.g. a list item ends while its fence is open):
            // every later bare "```" is then misread as an opener, gets
            // {data-source-line=…} appended — which makes it invalid as a
            // closer — and everything below collapses into one code block
            // (vscode-mpe#2337).
            rest.trim() === '' &&
            currentCodeBlockFence.trim().length ===
              lastOpeningCodeBlockFence.trim().length
          ) {
            lastOpeningCodeBlockFence = null;
          }

          i = end + 1;
          lineNo = lineNo + 1;
          outputString = outputString + line + '\n';
          continue;
        }
      }

      if (inCodeBlock) {
        i = end + 1;
        lineNo = lineNo + 1;
        outputString = outputString + line + '\n';
        continue;
      }
      // ========== End: Code Block ==========
      // ========== Start: Math Display Block ==========
      // Display-math blocks (e.g. $$…$$, \[…\]) must be treated as
      // verbatim LaTeX — skip ^block-id and other line transformations.
      if (notebook.config.mathRenderingOption !== 'None') {
        const blockDelimiters = notebook.config.mathBlockDelimiters;
        const trimmed = line.trimStart();
        if (inMathDisplayBlock) {
          const closeIdx = trimmed.indexOf(mathBlockCloseTag!);
          if (closeIdx >= 0) {
            inMathDisplayBlock = false;
            mathBlockCloseTag = null;
          }
          i = end + 1;
          lineNo = lineNo + 1;
          outputString = outputString + line + '\n';
          continue;
        }

        for (const [openTag, closeTag] of blockDelimiters) {
          if (trimmed.startsWith(openTag)) {
            if (trimmed.indexOf(closeTag, openTag.length) >= 0) {
              break;
            }
            // With no closer after it the parser makes no block of the line:
            // it is prose, and the lines after it are transformed as usual.
            if (!hasCloserAhead(inputString, end + 1, closeTag, noCloserFrom)) {
              break;
            }
            inMathDisplayBlock = true;
            mathBlockCloseTag = closeTag;
            i = end + 1;
            lineNo = lineNo + 1;
            outputString = outputString + line + '\n';
            continue mainLoop;
          }
        }
      }
      // ========== End: Math Display Block ==========
      let headingMatch: RegExpMatchArray | null;
      let taskListItemMatch: RegExpMatchArray | null;

      /*
        NOTE: I changed this because for case like:
        
        * haha
        ![](image.png)

        The image will not be displayed correctly in preview as there will be `anchor` inserted
        between...
        */
      // ========== Start: Custom Comment ==========
      if (line.match(/^<!--/)) {
        // custom comment
        let commentEnd = inputString.indexOf('-->', i + 4);

        if (commentEnd < 0) {
          // didn't find -->
          i = inputString.length;
          lineNo = lineNo + 1;
          outputString = outputString + '\n';
          continue;
        } else {
          commentEnd += 3;
        }

        const subjectMatch = line.match(HTML_COMMENT_SUBJECT_RE);
        if (!subjectMatch) {
          const content = inputString.slice(i + 4, commentEnd - 3);
          const newlinesMatch = content.match(/\n/g);
          const newlines = newlinesMatch ? newlinesMatch.length : 0;

          i = commentEnd;
          lineNo = lineNo + newlines;
          outputString = outputString + '\n'.repeat(newlines);
          continue;
        } else {
          const subject = subjectMatch[1];
          if (subject === '@import') {
            const commentEnd2 = line.lastIndexOf('-->');
            if (commentEnd2 > 0) {
              line = line.slice(4, commentEnd2).trim();
            }
          } else if (subject in CustomSubjects) {
            const content = inputString.slice(i + 4, commentEnd - 3);
            const newlinesMatch = content.match(/\n/g);
            const newlines = newlinesMatch ? newlinesMatch.length : 0;
            const optionsMatch = content.trim().match(/^([^\s]+?)\s([\s\S]+)$/);
            let options: Record<string, unknown> = {};
            if (optionsMatch && optionsMatch[2]) {
              options = parseBlockAttributes(optionsMatch[2]);
            }
            options['lineNo'] = lineNo + 1;

            if (subject === 'pagebreak' || subject === 'newpage') {
              // pagebreak
              i = commentEnd;
              lineNo = lineNo + newlines;
              outputString =
                outputString +
                '<div class="pagebreak"> </div>' +
                '\n'.repeat(newlines);
              continue;
            } else if (isSlideCommentLine(line)) {
              // slide
              if (omitSlideComments) {
                i = commentEnd;
                lineNo = lineNo + newlines;
                outputString = outputString + '\n'.repeat(newlines);
                continue;
              }
              options[SLIDE_MARKER_NUMBER] = slideMarkerCounter.next++;
              slideConfigs.push(options);
              if (forMarkdownExport) {
                i = commentEnd;
                writeLine(lineNo, `<!-- ${content} -->`);
                lineNo = lineNo + newlines;
                continue;
              } else {
                i = commentEnd;
                lineNo = lineNo + newlines;
                // The marker names the configuration of the slide, which a
                // marker of a file that does not reach the page cannot take
                // the place of, and the rendering, which a marker written as
                // text cannot name (crossnote#589).
                const marker = slideMarker(
                  options[SLIDE_MARKER_NUMBER] as number,
                  slideMarkerToken,
                );
                outputString =
                  outputString +
                  (usePandocParser
                    ? `<p${
                        canCreateAnchor()
                          ? ` data-source-line="${lineNo - newlines + 1}"`
                          : ''
                      }>${marker}</p>  `
                    : `${marker}  `) +
                  '\n'.repeat(newlines);
                continue;
              }
            }
          } else {
            const content = inputString.slice(i + 4, commentEnd - 3);
            const newlinesMatch = content.match(/\n/g);
            const newlines = newlinesMatch ? newlinesMatch.length : 0;
            i = commentEnd;
            lineNo = lineNo + newlines;
            outputString = outputString + '\n'.repeat(newlines);
            continue;
          }
        }
      }
      // ========== End: Custom Comment ==========
      // ========== Start: Heading ==========
      else if ((headingMatch = line.match(/^(#{1,7})\s.*/))) {
        let heading = line.replace(headingMatch[1], '').trim();
        const tag = headingMatch[1];
        const level = tag.length;

        // check {class:string, id:string, ignore:boolean}
        // FIXME: "{" in string might cause problem
        const optMatch = heading.match(/{[^{]+\}\s*$/);
        let classes = '';
        let id = '';
        let ignore = false;
        let opt: BlockAttributes = {};
        if (optMatch) {
          heading = heading.replace(optMatch[0], '').trim();

          try {
            opt = parseBlockAttributes(optMatch[0]);

            classes = opt['class'] ?? '';
            id = opt['id'] ?? '';
            ignore = opt['ignore'];
            delete opt['class'];
            delete opt['id'];
            delete opt['ignore'];
          } catch {
            heading = 'OptionsError: ' + optMatch[1];
            ignore = true;
          }
        }

        if (!id) {
          id = headingIdGenerator.generateId(heading);
          if (notebook.config.markdownParser === 'pandoc') {
            id = id.replace(/^[\d-]+/, '');
            if (!id) {
              id = 'section';
            }
          }
        }

        if (!ignore) {
          const headingData: HeadingData = {
            content: heading,
            level,
            id,
            lineNo: lineNo + 1,
          };
          headings.push(headingData);
          ownHeadings.push(headingData);
        }
        // console.log(`heading: |${heading}|`);

        if (!forMarkdownExport) {
          // Add attributes
          let optionsStr = '{';
          if (id) {
            // Backslash-escape emphasis markers so an id containing `_`
            // or `*` (e.g. from a heading like `# x _foo_bar_ y`, where
            // the underscores are kept because they are not stripped as
            // emphasis) survives inline parsing intact. Without this,
            // markdown-it would tokenize `{#x-_foo_bar_-y ...}` into
            // emphasis tokens, splitting the attribute block and leaving
            // it visible in the output. The escapes are unescaped during
            // inline parsing, so the applied id matches the one recorded
            // in `headings` (used by TOC links). Pandoc parses the
            // `{#id}` attribute syntax natively, so no escaping there.
            const escapedId = usePandocParser
              ? id
              : id.replace(/([_*])/g, '\\$1');
            optionsStr += `#${escapedId} `;
          }
          if (classes) {
            optionsStr += '.' + classes.replace(/\s+/g, ' .') + ' ';
          }
          if (opt) {
            for (const key in opt) {
              if (typeof opt[key] === 'number') {
                optionsStr += ' ' + key + '=' + opt[key];
              } else {
                optionsStr += ' ' + key + '="' + opt[key] + '"';
              }
            }
          }

          if (canCreateAnchor()) {
            // Add source mappping
            optionsStr += ` data-source-line="${lineNo + 1}"`;
          }

          optionsStr += '}';

          if (optionsStr === '{}') {
            optionsStr = '';
          }

          i = end + 1;
          lineNo = lineNo + 1;
          outputString =
            outputString + `${tag} ${heading} ${optionsStr}` + '\n';
          continue;
        } else {
          i = end + 1;
          lineNo = lineNo + 1;
          outputString = outputString + line + '\n';
          continue;
          // I added one extra `\n` here because remarkable renders content below
          // heading differently with `\n` and without `\n`.
        }
      }
      // ========== End: Heading ==========
      // ========== Start: ToC ==========
      else if (line.match(/^\s*\[toc\]\s*$/i)) {
        // [TOC]
        tocBracketEnabled = true;
        i = end + 1;
        lineNo = lineNo + 1;
        outputString =
          outputString +
          (usePandocParser
            ? `<p${
                canCreateAnchor() ? ` data-source-line="${lineNo}"` : ''
              }><span>[CROSSNOTETOC]</span></p>  \n`
            : // NOTE: We need to differentiate between `usePandocParser` here because
              // markdown-it will not render the next line below
              // <p><span>[TOC]</span></p>
              // so only set it as
              // <span>[TOC]</span>
              // for now
              `<span>[CROSSNOTETOC]</span>  \n`);
        continue;
      }
      // ========== End: ToC ==========
      // ========== Start: Task List Checkbox ==========
      else if (
        /* tslint:disable-next-line:no-conditional-assignment */
        (taskListItemMatch = line.match(
          /^\s*(?:[*\-+]|\d+\.)\s+(\[[xX\s]\])\s/,
        ))
      ) {
        // task list
        const checked = taskListItemMatch[1] !== '[ ]';
        if (!forMarkdownExport) {
          // `data-source-line` is what makes clicking in the preview work;
          // the column of `[` is the line's own, the quote marker included.
          const column =
            blockquotePrefix.length + line.indexOf(taskListItemMatch[1]);
          line = line.replace(
            taskListItemMatch[1],
            `<input type="checkbox" class="task-list-item-checkbox" ${
              canCreateAnchor()
                ? `data-source-line="${lineNo + 1}" data-checkbox-offset="${column}"`
                : ''
            }${checked ? ' checked' : ''}>`,
          );
        }
        i = end + 1;
        lineNo = lineNo + 1;
        outputString = outputString + line + `\n`;
        continue;
      }
      // ========== End: Task List Checkbox ==========
      // =========== Start: File import ============
      const importMatch = line.match(/^(\s*)@import(\s+)"([^"]+)";?/);
      const lineImageMatch = line.match(
        /^(\s*)!\[([^\]]*)\]\(([^)]+)\)(?:{([^}]*)})?(\s*)$/,
      );
      // A lone `![](data:...)` is an inline image, not a file to import
      // (vscode-mpe#2241).
      const imageImportMatch =
        lineImageMatch && !/^\s*data:/i.test(lineImageMatch[3])
          ? lineImageMatch
          : null;
      const wikilinkImportMatch = line.match(
        /^(\s*)!\[\[(.+?)\]\](?:{([^}]*)})?\s*$/,
      );
      // A CommonMark indented code block is not an import: rewriting it
      // to `![@embedding](...)` is what the preview then shows as the
      // code (crossnote#594). Which lines are code is taken from
      // markdown-it's `code_block` tokens — four spaces or a tab under a
      // list item, or a lazy continuation, stay imports. Looked up only
      // once the line has matched, in a Set of those lines.
      // Pandoc is not covered: a 4-space indent is a code block to
      // pandoc's reader too (`para\n\n    @import "part.md"` →
      // CodeBlock); the pandoc path inlines the file because it skips
      // this check.
      if (
        (importMatch || imageImportMatch || wikilinkImportMatch) &&
        !indentedCodeLines.has(lineNo)
      ) {
        let filePath = '';

        // Extract #fragment from the original import path before
        // decodeURIComponent and path resolution.  If we extract it
        // later from the resolved absolute path, a literal `#` in a
        // directory name (e.g. `/notes/[#111]/file.md`) would be
        // incorrectly treated as a heading anchor fragment, breaking
        // file resolution.
        let fileHash = '';
        if (importMatch) {
          outputString += importMatch[1];
          filePath = importMatch[3].trim();
        } else if (imageImportMatch) {
          outputString += imageImportMatch[1];
          filePath = imageImportMatch[3].trim().replace(/\s"[^"]*"\s*$/, '');
        } else if (wikilinkImportMatch) {
          outputString += wikilinkImportMatch[1];
          const result = notebook.processWikilink(wikilinkImportMatch[2]);
          // processWikilink re-appends `hash` and `blockRef` (in that
          // order) to its `link` return value.  Strip them so path
          // resolution only sees the clean file portion — otherwise a
          // literal `#` might end up in the resolved path and confuse
          // file loading.
          const suffix = (result.hash || '') + (result.blockRef || '');
          filePath = suffix
            ? result.link.slice(0, result.link.length - suffix.length)
            : result.link;
          // Downstream fragment handling expects a leading `#`
          // (`fileHash.slice(1)` must yield `^block-id` for block
          // transclusion), so for the bare `[[note^block]]` form
          // (blockRef without `#`) prepend it.
          fileHash = !suffix || suffix.startsWith('#') ? suffix : '#' + suffix;
        }
        if (importMatch || imageImportMatch) {
          const hashIdx = filePath.lastIndexOf('#');
          if (hashIdx > 0) {
            fileHash = filePath.substring(hashIdx);
            filePath = filePath.substring(0, hashIdx);
          }
        }

        // URL-decode so `my%20origin.md` resolves to `my origin.md` —
        // standard for markdown links and Obsidian's URI form for
        // wikilinks / @import targets with spaces in the path. An address of
        // the web is requested as written: decoded, `82.0%25` is another one.
        if (!/^https?:\/\//i.test(filePath)) {
          try {
            filePath = decodeURIComponent(filePath);
          } catch {
            // Leave as-is on malformed encoding.
          }
        }

        let config: BlockAttributes = {};
        let configStr = '';
        if (imageImportMatch && imageImportMatch[4]) {
          configStr = imageImportMatch[4];
        } else if (wikilinkImportMatch && wikilinkImportMatch[3]) {
          configStr = wikilinkImportMatch[3];
        } else if (importMatch) {
          const leftParen = line.indexOf('{');
          if (leftParen > 0) {
            const rightParen = line.lastIndexOf('}');
            if (rightParen > 0) {
              configStr = line.substring(leftParen + 1, rightParen);
            }
          }
        }
        if (configStr.length > 0) {
          try {
            config = parseBlockAttributes(configStr);
          } catch {
            // null
          }
        }

        if (canCreateAnchor()) {
          config['data-source-line'] = lineNo + 1;
        }

        let absoluteFilePath: string;
        const absoluteImport = absoluteImportPath(filePath);
        if (absoluteImport) {
          absoluteFilePath = absoluteImport;
        } else if (
          protocolsWhiteListRegExp &&
          filePath.match(protocolsWhiteListRegExp)
        ) {
          absoluteFilePath = filePath;
        } else if (filePath.startsWith('/')) {
          absoluteFilePath = path.resolve(projectDirectoryPath, '.' + filePath);
        } else if (
          !wikilinkImportMatch &&
          !path.extname(filePath) &&
          (await isFile(notebook, path.resolve(fileDirectoryPath, filePath)))
        ) {
          // `@import "Caddyfile"` names a file that has no extension. Use it as
          // written instead of letting wikilink resolution append `.md`
          // (vscode-mpe#2236).
          absoluteFilePath = path.resolve(fileDirectoryPath, filePath);
        } else {
          // Use the notebook's wikilink resolution so shortest-path
          // and absolute modes are honoured consistently with index-time
          // resolution.  Build a notebook-relative path from the
          // current file's directory so resolveWikilink can use it for
          // the shortest-mode same-directory tiebreaker.
          const currentRelativeDir = path.relative(
            projectDirectoryPath,
            fileDirectoryPath,
          );
          const currentRelativePath = currentRelativeDir
            ? currentRelativeDir + '/_.md'
            : '_.md';
          const resolved = notebook.resolveWikilink(
            filePath,
            currentRelativePath,
          );
          absoluteFilePath = path.resolve(projectDirectoryPath, resolved);
        }

        // A notebook the user does not vouch for imports nothing from outside
        // it: a `..` or a `file://` in a note would otherwise read any file of
        // the user's. What is fetched from the web is not on the user's disk.
        const outsideNotebook =
          !/^https?:\/\//i.test(absoluteFilePath) &&
          isOutsideUntrustedNotebook(notebook, absoluteFilePath);
        const extname = path.extname(absoluteFilePath).toLocaleLowerCase();
        const imageOutput = () => {
          let output = '';
          if (importMatch || wikilinkImportMatch) {
            // image
            let imageSrc: string = filesCache[filePath];

            if (!imageSrc) {
              if (
                protocolsWhiteListRegExp &&
                filePath.match(protocolsWhiteListRegExp)
              ) {
                imageSrc = filePath;
              } else {
                // The image link is a URL: escape the characters that would
                // end or break it (`#`, `?`, `%`, spaces), then add the cache
                // buster as a real query. Full encodeURI(imageSrc) is wrong on
                // Windows (#414: https://github.com/shd101wyy/markdown-preview-enhanced/issues/414).
                imageSrc = useRelativeFilePath
                  ? escapeUrlPath(
                      path.relative(fileDirectoryPath, absoluteFilePath),
                    )
                  : '/' +
                    escapeUrlPath(
                      path.relative(projectDirectoryPath, absoluteFilePath),
                    );
                if (!forMarkdownExport) {
                  imageSrc += '?' + (timestamp ?? Math.random());
                }
              }
              filesCache[filePath] = imageSrc;
            }

            output = '![';
            if (config['alt']) {
              output += config['alt'];
              delete config['alt'];
            }
            output += `](${imageSrc}`;
            if (config['title']) {
              output += ` "${config['title']}"`;
              delete config['title'];
            }
            output += ')';
            const configStr = stringifyBlockAttributes(config);
            if (configStr) {
              output += `{${configStr}}  `;
            } else {
              output += '  ';
            }
          } else if (imageImportMatch) {
            const configStr = stringifyBlockAttributes(config);
            output = `![${imageImportMatch[2] ?? ''}](${
              imageImportMatch[3] ?? ''
            })${configStr ? `{${configStr}}` : ''}${imageImportMatch[5]}`;
          }
          return output;
        };
        let output: string;
        if (filePath === '[TOC]') {
          /*
          // NOTE: No need to set this
          config['depth_from'] = config['depth_from'] ?? 1;
          config['depth_to'] = config['depth_to'] ?? 6;
          config['ordered_list'] = config['ordered_list'] ?? true;
          */
          config['cmd'] = 'toc';
          config['hide'] = true;
          config['run_on_save'] = true;
          config['modify_source'] = true;
          if (!notSourceFile) {
            // mark code_chunk_offset
            config['code_chunk_offset'] = codeChunkOffset;
            codeChunkOffset++;
          }

          const output2 = `\`\`\`text ${stringifyBlockAttributes(
            config,
          )}  \n\`\`\`  `;
          i = end + 1;
          lineNo = lineNo + 1;
          outputString = outputString + output2;
          continue;
        }
        // https://developer.mozilla.org/en-US/docs/Web/Media/Formats/Image_types#common_image_file_types
        else if (
          !outsideNotebook &&
          (extname.match(/^\.(apng|avif|gif|jpeg|jpg|png|svg|bmp|webp|emf)/) ||
            // NOTE: For example, for github image like: ![Screenshot from 2023-10-15 15-34-27](https://github.com/shd101wyy/crossnote/assets/1908863/ede91390-3cca-4b83-8e30-33027bf0a363)
            // A local file without an extension is an image only when written
            // as `![](...)`; `@import "Caddyfile"` is shown as a code block below.
            (extname === '' &&
              (absoluteFilePath === filePath || !!imageImportMatch)))
        ) {
          i = end + 1;
          writeLine(lineNo, imageOutput());
          lineNo = lineNo + 1;
          continue;
        } else {
          try {
            // Throws into the `catch` below, which writes the error where the
            // import stands — before anything is read.
            // `![[#heading]]` names no file: a part of the note it stands in
            // is not embedded.
            if (wikilinkImportMatch && !filePath) {
              throw new Error(selfEmbedRefusal(wikilinkImportMatch[2]));
            }
            if (outsideNotebook) {
              throw new Error(
                untrustedNotebookRefusal('Not imported', filePath),
              );
            }
            let fileContent = await loadFile(
              absoluteFilePath,
              {
                fileDirectoryPath,
                /*forPreview,*/ imageDirectoryPath,
                notebook,
              },
              filesCache,
            );
            filesCache[absoluteFilePath] = fileContent;

            // The address of a badge can have a dot in it that starts no
            // extension (`.../Coverage-82.0%25-green`, `.../stars/a/b.js`):
            // what the web answers with an image is one (vscode-mpe#1968).
            if (isWebImage(absoluteFilePath, fileContent)) {
              i = end + 1;
              writeLine(lineNo, imageOutput());
              lineNo = lineNo + 1;
              continue;
            }

            if (config['line_begin'] || config['line_end']) {
              const lines = fileContent.split(/\n/);
              fileContent = lines
                .slice(
                  parseInt(config['line_begin'], 10) || 0,
                  parseInt(config['line_end'], 10) || lines.length,
                )
                .join('\n');
            }

            if (config['code_block']) {
              const fileExtension = extname.slice(1, extname.length);
              output = `\`\`\`${
                config['as'] ||
                (fileExtensionToLanguageMap as Record<string, string>)[
                  fileExtension
                ] ||
                fileExtension
              } ${stringifyBlockAttributes(
                config,
              )}  \n${fileContent}\n\`\`\`  `;
            } else if (config['cmd']) {
              if (!config['id']) {
                // create `id` for code chunk
                config['id'] = computeChecksum(absoluteFilePath);
              }
              if (!notSourceFile) {
                // mark code_chunk_offset
                config['code_chunk_offset'] = codeChunkOffset;
                codeChunkOffset++;
              }
              const fileExtension = extname.slice(1, extname.length);
              output = `\`\`\`${
                config['as'] ||
                (fileExtensionToLanguageMap as Record<string, string>)[
                  fileExtension
                ] ||
                fileExtension
              } ${stringifyBlockAttributes(
                config,
              )}  \n${fileContent}\n\`\`\`  `;
            } else if (
              notebook.config.markdownFileExtensions.includes(extname)
            ) {
              // The part of a file that is imported is imported by its own
              // key: a section of a file on the way down is not that file
              // importing itself again.
              const part = importedPart(fileHash, config);
              const importKey = importFileKey(absoluteFilePath) + part;
              // This throws into the `catch` below, which writes the error
              // where the import stands.
              const refusal = importRefusal(
                importChain,
                importCounter.count,
                importKey,
                filePath + part,
              );
              if (refusal) {
                throw new Error(refusal);
              }
              importCounter.count++;
              if (notebook.config.parserConfig.onWillParseMarkdown) {
                fileContent =
                  await notebook.config.parserConfig.onWillParseMarkdown(
                    fileContent,
                  );
              }
              // markdown files
              // this return here is necessary
              const {
                outputString: output2,
                headings: headings2,
                slideConfigs: slideConfigs2,
              } = await transformMarkdown(fileContent, {
                fileDirectoryPath: path.dirname(absoluteFilePath),
                projectDirectoryPath,
                filesCache,
                useRelativeFilePath: false,
                forPreview: false,
                markdownParser,
                forMarkdownExport,
                protocolsWhiteListRegExp,
                notSourceFile: true, // <= this is not the sourcefile
                imageDirectoryPath,
                notebook,
                // Use a fresh generator per recursive file import.
                // Sharing the outer's stateful generator causes the
                // same heading text to slug differently on second use
                // (e.g. `colours` → `colours-1`), which then breaks
                // fragment-to-heading lookup at the slice step.
                headingIdGenerator: new HeadingIdGenerator(),
                fileHash,
                slideMarkerCounter,
                // The slides of the file are the slides of the page it is
                // imported into: their markers carry the token of the page.
                slideMarkerToken,
                omitSlideComments,
                // Only the files on the way down: one imported again from
                // another place, outside the cycle, is still imported.
                importChain: new Set(importChain).add(importKey),
                importCounter,
              });

              // The directory of the file, where the file has one here: one
              // from the web has none, and what it names is left as written.
              const importedDirectory =
                protocolsWhiteListRegExp &&
                filePath.match(protocolsWhiteListRegExp)
                  ? null
                  : path.dirname(absoluteFilePath);
              // What the file names is resolved from its own directory, not
              // from the directory of the file that imports it
              // (vscode-mpe#2538).
              if (!importedDirectory) {
                output = '\n' + output2 + '  ';
              } else if (usePandocParser) {
                // Pandoc reads the lines in the page: their paths are made
                // paths from the root of the project, which are resolved
                // the same from either file.
                output =
                  '\n' +
                  processPaths(
                    output2,
                    importedDirectory,
                    projectDirectoryPath,
                    false,
                    protocolsWhiteListRegExp,
                  ) +
                  '  ';
              } else {
                // Markdown-it and markdown-yo render the lines as a document
                // of their own (`custom-markdown-it-features/widget.ts`): it
                // stands between two markers that carry the directory
                // (`importStartMarker`), and the page resolves what stands
                // between them from it.
                output = `${importStartMarker(
                  importedDirectory,
                  slideMarkerToken,
                )}\n${output2}  \n${importEndMarker(slideMarkerToken)}`;
              }
              headings = headings.concat(headings2);
              slideConfigs.push(
                ...importedSlideConfigs(
                  slideConfigs2,
                  lineNo + 1,
                  importedDirectory,
                  projectDirectoryPath,
                  protocolsWhiteListRegExp,
                ),
              );
            } else if (extname === '.html') {
              // html file
              output = '<div>' + fileContent + '</div>  ';
            } else if (extname === '.csv') {
              // csv file
              const parseResult = Papa.parse(fileContent.trim());
              if (parseResult.errors.length) {
                output = `<pre class="language-text"><code>${escape(
                  parseResult.errors[0].toString(),
                )}</code></pre>  `;
              } else {
                // format csv to markdown table
                output = twoDArrayToMarkdownTable(
                  parseResult.data as string[][],
                );
              }
            } else if (extname === '.css' || extname === '.js') {
              if (!forPreview) {
                // not for preview, so convert to corresponding HTML tag directly.
                let sourcePath;
                if (
                  protocolsWhiteListRegExp &&
                  filePath.match(protocolsWhiteListRegExp)
                ) {
                  sourcePath = filePath;
                } else if (useRelativeFilePath) {
                  sourcePath = path.relative(
                    fileDirectoryPath,
                    absoluteFilePath,
                  );
                } else {
                  sourcePath = toFileURL(absoluteFilePath);
                }

                if (extname === '.js') {
                  output = `<script type="text/javascript" src="${sourcePath}"></script>`;
                } else {
                  output = `<link rel="stylesheet" href="${sourcePath}">`;
                }
              } else {
                output = '';
              }
              JSAndCssFiles.push(filePath);
            } else if (/*extname === '.css' || */ extname === '.less') {
              // css or less file
              output = `<style>${fileContent}</style>`;
            } else if (extname === '.pdf') {
              if (config['page_no']) {
                // only disply the nth page. 1-indexed
                const pages = fileContent.split('\n');
                let pageNo = parseInt(config['page_no'], 10) - 1;
                if (pageNo < 0) {
                  pageNo = 0;
                }
                output = pages[pageNo] || '';
              } else if (
                config &&
                (config['page_begin'] || config['page_end'])
              ) {
                const pages = fileContent.split('\n');
                let pageBegin = parseInt(config['page_begin'], 10) - 1 || 0;
                const pageEnd = config['page_end'] || pages.length - 1;
                if (pageBegin < 0) {
                  pageBegin = 0;
                }
                output = pages.slice(pageBegin, pageEnd).join('\n') || '';
              } else {
                output = fileContent;
              }
            } else if (
              extname === '.dot' ||
              extname === '.gv' ||
              extname === '.viz' ||
              extname === '.graphviz'
            ) {
              // graphviz
              output = `\`\`\`dot ${stringifyBlockAttributes(
                config,
                true,
              )}\n${fileContent}\n\`\`\`  `;
            } else if (extname === '.mermaid' || extname === '.pele') {
              // mermaid; a .pele file holds Mermaid syntax too, rendered by pele
              output = `\`\`\`${extname.slice(1)} ${stringifyBlockAttributes(
                config,
                true,
              )}\n${fileContent}\n\`\`\`  `;
            } else if (extname === '.plantuml' || extname === '.puml') {
              // PlantUML
              output = `\`\`\`puml ${stringifyBlockAttributes(
                config,
                true,
              )}\n' @crossnote_file_directory_path:${path.dirname(
                absoluteFilePath,
              )}\n${fileContent}\n\`\`\`  `;
            } else {
              /*
              else if extname in ['.wavedrom']
                output = "```wavedrom\n${fileContent}\n```  "
                # filesCache?[absoluteFilePath] = output

              else if extname == '.js'
                if forPreview
                  output = '' # js code is evaluated and there is no need to display the code.
                else
                  if filePath.match(/^https?\:\/\//)
                    output = "<script src=\"${filePath}\"></script>"
                  else
                    output = "<script>${fileContent}</script>"
              */
              // # codeblock
              const aS = config['as'] ?? null;
              if (config['code_block'] === false) {
                // https://github.com/shd101wyy/markdown-preview-enhanced/issues/916
                output = fileContent;
              } else {
                const fileExtension = extname.slice(1, extname.length);
                output = `\`\`\`${
                  aS ||
                  (fileExtensionToLanguageMap as Record<string, string>)[
                    fileExtension
                  ] ||
                  fileExtension
                } ${
                  config ? stringifyBlockAttributes(config) : ''
                }  \n${fileContent}\n\`\`\`  `;
              }
            }

            i = end + 1;
            if (usePandocParser) {
              writeLine(lineNo, output);
            } else {
              outputString =
                outputString +
                `![@embedding](${encodeURIComponent(
                  filePath,
                )}){${stringifyBlockAttributes({
                  ...config,
                  embedding: btoa(encodeURIComponent(output)),
                })}}` +
                '\n';
            }
            lineNo = lineNo + 1;
            continue;
          } catch (error) {
            output = `<pre class="language-text"><code>${escape(
              String(error),
            )}</code></pre>  `;
            // return helper(end+1, lineNo+1, outputString+output+'\n')
            i = end + 1;
            if (usePandocParser) {
              writeLine(lineNo, output);
            } else {
              outputString =
                outputString +
                `![@embedding](${encodeURIComponent(
                  filePath,
                )}){${stringifyBlockAttributes({
                  ...config,
                  error: btoa(encodeURIComponent(output)),
                })}}` +
                '\n';
            }
            lineNo = lineNo + 1;
            continue;
          }
        }
      }
      // =========== End: File import ============
      // =========== Start: Inline wikilink embed ============
      else if (
        line.match(/!\[\[[^\]]+\]\]/) &&
        // Block-level ![[...]] is already handled by the wikilinkImportMatch above.
        // Only process inline occurrences (surrounded by other text on the same line).
        !line.match(/^\s*!\[\[(.+?)\]\](?:{([^}]*)})?\s*$/)
      ) {
        line = line.replace(
          /!\[\[([^\]]+)\]\]/g,
          (_match: string, content: string) => {
            const { text, link, blockRef } = notebook.processWikilink(content);
            const extname = path.extname(link).toLowerCase();

            // Image files: convert to standard markdown image syntax. For a
            // notebook that is not trusted, the image then goes the way of
            // every image: one from outside the notebook is not shown.
            if (
              extname.match(/^\.(apng|avif|gif|jpeg|jpg|png|svg|bmp|webp|emf)/)
            ) {
              return `![${text}](${link})`;
            }

            // Build embed path: use link (with hash stripped for cleaner path)
            // and pass blockRef separately
            let embedLink = link;
            if (blockRef) {
              embedLink = link.replace(new RegExp(`\\${blockRef}$`), '');
            }
            const blockRefAttr = blockRef
              ? ` data-wikilink-embed-block-ref="${encodeURIComponent(blockRef.slice(1))}"`
              : '';

            // Markdown and other files: create wikilink-embed placeholder.
            // An embed that names no file is refused by the enhancer with
            // what it says as written, an alias included.
            return `<wikilink-embed class="wikilink-embed" data-wikilink-embed-path="${encodeURIComponent(embedLink)}" data-wikilink-embed-text="${encodeURIComponent(link ? text : content)}"${blockRefAttr}></wikilink-embed>`;
          },
        );
        i = end + 1;
        lineNo = lineNo + 1;
        outputString = outputString + line + '\n';
        continue;
      }
      // =========== End: Inline wikilink embed ============
      // =========== Start: Normal line ============
      else {
        // Handle ^block-id syntax: strip ^block-id suffix and insert
        // <span id="block-id" class="block-id"></span> for block
        // references.  See BLOCK_ID_RE for the linearity constraint on
        // this hot path.
        line = line.replace(
          BLOCK_ID_RE,
          ' <span id="$1" class="block-id"></span>',
        );

        // Handle #tag syntax: replace #tag-name with <a class="tag">
        // when enableTagSyntax is on.  Only needed for pandoc: markdown-it
        // (its tag plugin) and markdown-yo (its tag option) render the tag
        // themselves.
        //
        // The tag must be preceded by whitespace, punctuation, or line
        // start (not word chars, /, &, ?), AND must not be inside any
        // of these range types:
        //   - `{...}` block-attribute spans (heading IDs / transformer
        //     injections like `{#myid data-source-line="1"}`)
        //   - `[...]` link / image text spans (the alt text of
        //     `![alt #bug](img.png)` and link text `[label #x](u)`)
        //   - `(...)` link / image URL spans (in case the URL itself
        //     contains a `#fragment`)
        // Track these ranges first and skip any candidate whose offset
        // falls inside one.
        if (notebook.config.enableTagSyntax && markdownParser === 'pandoc') {
          const skipRanges: Array<[number, number]> = [];
          const collect = (re: RegExp) => {
            re.lastIndex = 0;
            let cm: RegExpExecArray | null;
            while ((cm = re.exec(line)) !== null) {
              skipRanges.push([cm.index, cm.index + cm[0].length]);
            }
          };
          collect(/\{[^}]*\}/g); // {#id ...}
          collect(/!?\[[^\]]*\]/g); // [text] or ![alt]
          collect(/\([^)]*\)/g); // (url) — pairs with the [..] above
          line = line.replace(
            /(^|[\s,.;:!?()[\]'"\\])#([a-zA-Z_][a-zA-Z0-9_/-]*)/g,
            (
              match: string,
              prefix: string,
              tagName: string,
              offset: number,
            ) => {
              const tagStart = offset + prefix.length;
              for (const [s, e] of skipRanges) {
                if (tagStart >= s && tagStart < e) {
                  return match;
                }
              }
              const href = `tag://${encodeURIComponent(tagName)}`;
              return `${prefix}<a class="tag" data-tag="${tagName}" href="${href}">#${tagName}</a>`;
            },
          );
        }

        i = end + 1;
        lineNo = lineNo + 1;
        outputString = outputString + line + '\n';
        continue;
      }
      // =========== End: Normal line ============
    }

    // Final line, which might not exist
    if (canCreateAnchor() && !forJest) {
      outputString += `${createAnchor(lineNo, {
        extraClass: 'empty-line final-line end-of-document',
        prefix: '',
      })}`;
    }

    // Prepend number of lines of front matter as empty lines
    if (frontMatterString) {
      const newLines = (frontMatterString.match(/\n/g) ?? []).length;
      outputString = '\n'.repeat(newLines + 1) + outputString;
    }

    if (fileHash) {
      // A slide marker of a line that is not kept would take the place of a
      // marker of the importing file.
      const keepSlideConfigsOfLines = (
        firstLineNo: number,
        afterLineNo: number,
      ) => {
        slideConfigs = slideConfigs.filter(
          (slideConfig) =>
            slideConfig.lineNo >= firstLineNo &&
            slideConfig.lineNo < afterLineNo,
        );
      };

      // URL-decode so `#Filenaming%20conventions` (Obsidian-encoded
      // markdown link) matches the same heading as `#Filenaming conventions`.
      let targetId = fileHash.slice(1);
      try {
        targetId = decodeURIComponent(targetId);
      } catch {
        // Leave as-is on malformed encoding.
      }
      /**
       * The line of the output that line `lineNo` of the note starts at, both
       * counted from 1: the line itself, and the lines the imports before it
       * added.
       */
      const outputLineOf = (lineNo: number): number => {
        let extra = 0;
        for (const [lineOfExtra, lines] of extraLines) {
          if (lineOfExtra >= lineNo) {
            break;
          }
          extra += lines;
        }
        return lineNo + extra;
      };

      if (targetId && targetId.startsWith('^')) {
        // Block-ID transclusion (`#^block-id`): emit only the paragraph
        // (contiguous non-blank lines) containing the `^id` marker.
        const lineIdx = findFragmentTargetLine(inputString, targetId);
        if (lineIdx >= 0) {
          const sourceLines = inputString.split('\n');
          let startIdx = lineIdx;
          while (startIdx > 0 && sourceLines[startIdx - 1].trim() !== '') {
            startIdx--;
          }
          let endIdx = lineIdx;
          while (
            endIdx < sourceLines.length - 1 &&
            sourceLines[endIdx + 1].trim() !== ''
          ) {
            endIdx++;
          }
          // Of the output: from where the first line of the paragraph starts
          // to where the line after its last one does.
          const paragraph = outputString
            .split('\n')
            .slice(
              outputLineOf(startIdx + 1) - 1,
              outputLineOf(endIdx + 2) - 1,
            );
          const relIdx = outputLineOf(lineIdx + 1) - outputLineOf(startIdx + 1);
          if (relIdx >= 0 && relIdx < paragraph.length) {
            paragraph[relIdx] = paragraph[relIdx].replace(
              /\s\^[a-zA-Z0-9_-]+\s*$/,
              '',
            );
          }
          outputString = paragraph.join('\n');
          keepSlideConfigsOfLines(startIdx + 1, endIdx + 2);
        } else {
          outputString = `<!-- crossnote: block "${targetId}" not found -->`;
          slideConfigs = [];
        }
        headings = [];
      } else if (targetId) {
        // The heading the fragment names, and the one that ends its section,
        // are looked for among the headings of the note alone.
        let targetHeadingIndex = ownHeadings.findIndex(
          (heading) => heading.id === targetId,
        );
        if (targetHeadingIndex < 0) {
          // Anchor written with non-canonical case/punctuation (e.g.
          // `#Colours` vs slug `colours`).  Slugify and retry so we
          // match Obsidian's case-insensitive heading resolution.
          const slug = new HeadingIdGenerator().generateId(targetId);
          targetHeadingIndex = ownHeadings.findIndex(
            (heading) => heading.id === slug,
          );
        }
        if (targetHeadingIndex >= 0) {
          const startHeading = ownHeadings[targetHeadingIndex];
          const startHeadingIndex = targetHeadingIndex;
          const { level } = startHeading;

          // Find the endHeading which has the same or lower level as startHeading
          let endHeadingIndex = startHeadingIndex + 1;
          let endHeading: HeadingData | null = null;
          while (endHeadingIndex < ownHeadings.length) {
            const heading = ownHeadings[endHeadingIndex];
            if (heading.level <= level) {
              endHeading = heading;
              break;
            }
            endHeadingIndex++;
          }

          const startLineNo = startHeading.lineNo as number;
          // The headings the section brings are taken from the list of them
          // all, from where the start heading stands in it to where the end
          // heading does: the headings of the files the section imports are
          // part of it too, each where its import stands in the note.
          const firstIndex = headings.indexOf(startHeading);
          if (endHeading) {
            headings = headings.slice(firstIndex, headings.indexOf(endHeading));
            const endLineNo = endHeading.lineNo as number;
            outputString = outputString
              .split('\n')
              .slice(outputLineOf(startLineNo) - 1, outputLineOf(endLineNo) - 1)
              .join('\n');
            keepSlideConfigsOfLines(startLineNo, endLineNo);
          } else {
            headings = headings.slice(firstIndex);
            outputString = outputString
              .split('\n')
              .slice(outputLineOf(startLineNo) - 1)
              .join('\n');
            keepSlideConfigsOfLines(startLineNo, Infinity);
          }
        } else {
          // Heading not found: render an error marker rather than
          // silently falling through and emitting the whole file.
          outputString = `<!-- crossnote: heading "${targetId}" not found -->`;
          headings = [];
          slideConfigs = [];
        }
      }
    }

    // Done
    return {
      outputString,
      slideConfigs,
      tocBracketEnabled,
      JSAndCssFiles,
      headings,
      frontMatterString,
    };
  }

  let endFrontMatterOffset: number;
  if (
    inputString.startsWith('---') &&
    /* tslint:disable-next-line:no-conditional-assignment */
    (endFrontMatterOffset = inputString.indexOf('\n---')) > 0
  ) {
    frontMatterString = inputString.slice(0, endFrontMatterOffset + 4);
    let startIndex = frontMatterString.length;
    let lineNo = (frontMatterString.match(/\n/g) ?? []).length;
    const nextNewLineIndex = inputString.indexOf('\n', startIndex);
    if (nextNewLineIndex > 0) {
      startIndex = nextNewLineIndex + 1;
      lineNo++;
    }
    return await helper(startIndex, lineNo);
  } else {
    return await helper(0, 0);
  }
}
