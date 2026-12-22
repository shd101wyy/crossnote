import {
  cleanupSemantic,
  DIFF_DELETE,
  DIFF_EQUAL,
  DIFF_INSERT,
  makeDiff,
} from '@sanity/diff-match-patch';
import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element, Text } from 'domhandler';
import { escape } from 'html-escaper';

const RAW_TEXT_AND_SPECIAL_TAGS = [
  'textarea',
  'noscript',
  'title',
  'option',
  'select',
  'template',
  'xmp',
  'noembed',
  'noframes',
  'plaintext',
];

const ATOMIC_BLOCK_TAGS = new Set([
  'pre',
  'table',
  'hr',
  'img',
  'figure',
  'svg',
  'math',
  'iframe',
  'script',
  'style',
  ...RAW_TEXT_AND_SPECIAL_TAGS,
]);

const ATOMIC_DESCENDANT_SELECTOR = [
  'pre',
  'table',
  'svg',
  'math',
  'iframe',
  'img',
  'script',
  'style',
  ...RAW_TEXT_AND_SPECIAL_TAGS,
  '.katex',
  '.katex-display',
  '.mathjax-exps',
  '.mermaid',
  '.pele',
  '.code-chunk',
].join(', ');

const LIST_TAGS = new Set(['ul', 'ol']);
const PROSE_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
]);
const BLOCK_TAG_LIST = [
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'dialog',
  'div',
  'dl',
  'fieldset',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
];
const BLOCK_CHILD_SELECTOR = BLOCK_TAG_LIST.join(', ');

const NON_TEXT_CONTENT_SELECTOR =
  'img, svg, math, input, hr, iframe, video, audio, canvas, object, embed';

const LINE_ATTR = 'data-source-line';
const LINES_ATTR = 'data-source-lines';
const DATA_INFO_ATTR = 'data-info';
const DATA_INFO_SOURCE_LINE_RE = /\bdata-source-line=(?:"\d+"|'\d+'|\d+)/g;
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const VOLATILE_DESCENDANT_SELECTOR = `[${LINE_ATTR}], [${LINES_ATTR}], h1, h2, h3, h4, h5, h6, [${DATA_INFO_ATTR}]`;
const ORIGINAL_LINE_ATTR = 'data-original-line';
const ORIGINAL_LINES_ATTR = 'data-original-lines';
const ORIGINAL_ID_ATTR = 'data-original-id';
/**
 * A run of deleted and inserted blocks up to this many pairs is aligned
 * exactly; a longer one is written as deleted, then inserted.
 */
const MAX_ALIGNED_BLOCK_PAIRS = 4000;
/**
 * A table with more rows, or more cells, than this is diffed as one block, as
 * every table was. The diff by rows reads and writes every row apart and
 * compares the cells of two rows to pair them, which costs many times the
 * diff of the whole table — measured at 2.3 s for 5,000 rows and 27 s for
 * 40,000, and at 14 s for 300 rows of 500 cells — while a table within both
 * bounds takes a fraction of a second. A table that is diffed by rows has
 * every run of its rows aligned exactly.
 */
const MAX_DIFFED_TABLE_ROWS = 300;
const MAX_DIFFED_TABLE_CELLS = 10000;
const ORIGINAL_CHUNK_ID_ATTR = 'data-original-chunk-id';
/** Prefix of the ids of an `<svg>`/`<math>` tree in a removed block. */
const REMOVED_ID_PREFIX = 'mpe-diff-removed-';

/** An id that is written like a colour (`#fff`, `#1a2b3c4d`). */
const COLOUR_LIKE_ID = /^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;

/** `#id` as the whole value of an attribute: how an `href` names an element. */
const ID_REFERENCE = /^#([^\s'"()#,]+)$/;

/** `url(#id)`, with or without quotes, in either case. */
const URL_ID_REFERENCE = /url\(\s*['"]?#([^\s'"()#,]+)/gi;

/** An `#id` selector. */
const SELECTOR_ID_REFERENCE = /#([A-Za-z_][\w-]*)/g;

/**
 * What a stylesheet writes that is no selector: a comment, a string, and the
 * address of a `url(…)` — quoted, so that a `)` inside quotes does not end
 * it — which refers to an element by `url(#id)` alone.
 */
const NOT_A_SELECTOR =
  /(\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|url\(\s*(?:[^)"']|"[^"]*"|'[^']*')*\))/gi;

const MIN_PROSE_SIMILARITY = 0.45;
const MIN_MULTIWORD_PROSE_SIMILARITY = 0.3;

type DiffOpType = 'equal' | 'delete' | 'insert';

interface DiffRun<T> {
  type: DiffOpType;
  items: T[];
}

interface TableStructureMeta {
  columnCount: number;
  mode: 'sectioned' | 'bare';
  hasThead: boolean;
}

interface TableCellEntry {
  signature: string;
  innerSignature: string;
  innerHtml: string;
  isEmpty: boolean;
}

interface TableRowEntry {
  signature: string;
  html: string;
  cells: TableCellEntry[];
}

interface TopLevelEntry {
  tagName: string;
  signature: string;
  html: string;
  wordSet: Set<string>;
  isAtomic: boolean;
  hasBlockChildren: boolean;
  tableMeta: TableStructureMeta | null;
}

/**
 * Encode unique keys into distinct non-surrogate BMP characters for
 * `@sanity/diff-match-patch`. Returns `null` if the alphabet overflows.
 */
function encodeKeys(
  keysA: string[],
  keysB: string[],
): {
  encodedA: string;
  encodedB: string;
} | null {
  const keyToChar = new Map<string, string>();
  let nextCode = 0x0100;

  const allocChar = (key: string): string | null => {
    const existing = keyToChar.get(key);
    if (existing !== undefined) {
      return existing;
    }
    if (nextCode === 0xd800) {
      nextCode = 0xe000;
    }
    if (nextCode > 0xfffd) {
      return null;
    }
    const ch = String.fromCharCode(nextCode);
    nextCode += 1;
    keyToChar.set(key, ch);
    return ch;
  };

  let encodedA = '';
  for (const key of keysA) {
    const ch = allocChar(key);
    if (ch === null) {
      return null;
    }
    encodedA += ch;
  }

  let encodedB = '';
  for (const key of keysB) {
    const ch = allocChar(key);
    if (ch === null) {
      return null;
    }
    encodedB += ch;
  }

  return { encodedA, encodedB };
}

/**
 * Diff two item sequences using `@sanity/diff-match-patch` over token keys.
 */
function diffSequence<T>(
  itemsA: T[],
  itemsB: T[],
  getKey: (item: T) => string,
  semanticCleanup: boolean = false,
): DiffRun<T>[] {
  if (itemsA.length === 0 && itemsB.length === 0) {
    return [];
  }
  if (itemsA.length === 0) {
    return [{ type: 'insert', items: [...itemsB] }];
  }
  if (itemsB.length === 0) {
    return [{ type: 'delete', items: [...itemsA] }];
  }

  const keysA = itemsA.map(getKey);
  const keysB = itemsB.map(getKey);
  const encoded = encodeKeys(keysA, keysB);

  if (!encoded) {
    // Fallback for extraordinarily huge documents (> 63k unique items):
    // emit deleted sequence followed by inserted sequence safely.
    return [
      { type: 'delete', items: [...itemsA] },
      { type: 'insert', items: [...itemsB] },
    ];
  }

  const diffs = makeDiff(encoded.encodedA, encoded.encodedB, {
    checkLines: false,
  });
  const rawDiffs = semanticCleanup ? cleanupSemantic(diffs) : diffs;

  const runs: DiffRun<T>[] = [];
  let indexA = 0;
  let indexB = 0;

  for (const [op, chunk] of rawDiffs) {
    const count = chunk.length;
    if (count === 0) {
      continue;
    }
    if (op === DIFF_EQUAL) {
      const items = itemsB.slice(indexB, indexB + count);
      indexA += count;
      indexB += count;
      runs.push({ type: 'equal', items });
    } else if (op === DIFF_DELETE) {
      const items = itemsA.slice(indexA, indexA + count);
      indexA += count;
      runs.push({ type: 'delete', items });
    } else if (op === DIFF_INSERT) {
      const items = itemsB.slice(indexB, indexB + count);
      indexB += count;
      runs.push({ type: 'insert', items });
    }
  }

  return runs;
}

function isElementNode(node: AnyNode): node is Element {
  return node.type === 'tag' || node.type === 'script' || node.type === 'style';
}

function isTextNode(node: AnyNode): node is Text {
  return node.type === 'text';
}

/**
 * Point `text` at the renamed ids of a removed `<svg>`/`<math>` tree: each
 * pattern matches a reference (`#id`, `url(#id)`) and captures the id it
 * ends with.
 */
function renameIdReferences(
  text: string,
  pattern: RegExp,
  renamedIds: Map<string, string>,
): string {
  return text.replace(pattern, (reference, id: string) => {
    const renamed = renamedIds.get(id);
    return renamed === undefined
      ? reference
      : `${reference.slice(0, -id.length)}${renamed}`;
  });
}

/**
 * Point the text of a `<style>` at the renamed ids of a removed tree. A
 * stylesheet writes colours too, so an id that is written like one is not
 * taken for a selector — in `url(#id)` it is a reference all the same.
 */
function renameStylesheetIdReferences(
  text: string,
  renamedIds: Map<string, string>,
  selectorIds: Map<string, string>,
): string {
  // `split` keeps each comment, string and `url(…)` as a part of its own, so
  // that in the other parts an `#id` is a selector; of those, only a `url(…)`
  // refers to an element.
  return text
    .split(NOT_A_SELECTOR)
    .map((part, index) => {
      if (index % 2 === 0) {
        return renameIdReferences(part, SELECTOR_ID_REFERENCE, selectorIds);
      }
      return /^url\(/i.test(part)
        ? renameIdReferences(part, URL_ID_REFERENCE, renamedIds)
        : part;
    })
    .join('');
}

/**
 * Prepare a removed (`original`) subtree so it never interferes with live
 * `modified`-side scroll sync, anchor links, code-chunk execution, or
 * task-list toggling:
 * - Move `data-source-line*` -> `data-original-line*` recursively.
 * - Move `id` -> `data-original-id` on HTML elements. An `<svg>`/`<math>` tree
 *   works by its ids (`<use href>`, `url(…)`, a `<style>`), so its ids get a
 *   prefix instead, and what refers to them inside the tree follows: an
 *   `href` of `#id`, `url(#id)` in any attribute, an `#id` selector in a
 *   stylesheet. A reference kept as written would resolve to the removed
 *   copy, the first in the page, from the added copy that keeps the same
 *   ids (#692).
 * - Disarm `.code-chunk` elements (move `data-id` -> `data-original-chunk-id`,
 *   strip `data-cmd`/`data-code`, remove `.code-chunk-btn-group` and `.status`).
 * - Disable `input.task-list-item-checkbox` elements.
 */
function prepareRemovedSubtree(
  $: CheerioAPI,
  $root: cheerio.Cheerio<Element>,
): void {
  const relocateLineAttrs = (el: Element): void => {
    const $el = $(el);
    const line = $el.attr(LINE_ATTR);
    if (line !== undefined) {
      $el.attr(ORIGINAL_LINE_ATTR, line);
      $el.removeAttr(LINE_ATTR);
    }
    const lines = $el.attr(LINES_ATTR);
    if (lines !== undefined) {
      $el.attr(ORIGINAL_LINES_ATTR, lines);
      $el.removeAttr(LINES_ATTR);
    }
  };

  $root.each((_, el: Element) => {
    relocateLineAttrs(el);
  });
  $root.find(`[${LINE_ATTR}], [${LINES_ATTR}]`).each((_, el: Element) => {
    relocateLineAttrs(el);
  });

  const isInSvgOrMath = (el: Element): boolean =>
    $(el).closest('svg, math').length > 0;

  const renamedIds = new Map<string, string>();
  const relocateId = (el: Element): void => {
    const $el = $(el);
    const id = $el.attr('id');
    if (id === undefined) {
      return;
    }
    if (isInSvgOrMath(el)) {
      const renamedId = `${REMOVED_ID_PREFIX}${id}`;
      $el.attr('id', renamedId);
      renamedIds.set(id, renamedId);
      return;
    }
    $el.attr(ORIGINAL_ID_ATTR, id);
    $el.removeAttr('id');
  };

  $root.filter('[id]').each((_, el: Element) => {
    relocateId(el);
  });
  $root.find('[id]').each((_, el: Element) => {
    relocateId(el);
  });

  if (renamedIds.size > 0) {
    const selectorIds = new Map(
      [...renamedIds].filter(([id]) => !COLOUR_LIKE_ID.test(id)),
    );
    const renameReferences = (el: Element): void => {
      if (!isInSvgOrMath(el)) {
        return;
      }
      for (const name of Object.keys(el.attribs)) {
        const value = el.attribs[name];
        if (!value.includes('#')) {
          continue;
        }
        // Only an `href` names an element by `#id` alone, so a colour written
        // as an attribute stays; any other attribute refers by `url(#id)`.
        el.attribs[name] = renameIdReferences(
          value,
          name === 'href' || name === 'xlink:href'
            ? ID_REFERENCE
            : URL_ID_REFERENCE,
          renamedIds,
        );
      }
      if (el.tagName === 'style') {
        for (const child of el.children) {
          if (isTextNode(child)) {
            child.data = renameStylesheetIdReferences(
              child.data,
              renamedIds,
              selectorIds,
            );
          }
        }
      }
    };
    $root.each((_, el: Element) => {
      renameReferences(el);
    });
    $root.find('*').each((_, el: Element) => {
      renameReferences(el);
    });
  }

  $root
    .filter('.code-chunk')
    .add($root.find('.code-chunk'))
    .each((_, el: Element) => {
      const $chunk = $(el);
      const chunkId = $chunk.attr('data-id');
      if (chunkId !== undefined) {
        $chunk.attr(ORIGINAL_CHUNK_ID_ATTR, chunkId);
        $chunk.removeAttr('data-id');
      }
      $chunk.removeAttr('data-cmd');
      $chunk.removeAttr('data-code');
      $chunk.find('.code-chunk-btn-group, .status').remove();
    });

  $root
    .filter('input.task-list-item-checkbox')
    .add($root.find('input.task-list-item-checkbox'))
    .each((_, el: Element) => {
      $(el).attr('disabled', '');
    });
}

function markBlockHtml(html: string, side: 'original' | 'modified'): string {
  const diffClass =
    side === 'original'
      ? 'mpe-diff-block mpe-diff-removed'
      : 'mpe-diff-block mpe-diff-added';
  const $ = cheerio.load(html, null, false);
  const $roots = $.root().children();
  if ($roots.length > 0) {
    $roots.each((_, el: Element) => {
      const $el = $(el);
      $el.addClass(diffClass);
      $el.attr('data-diff-side', side);
      if (side === 'original') {
        prepareRemovedSubtree($, $el);
      }
    });
    return $.html();
  }
  const $wrapper = $(
    `<span class="${diffClass}" data-diff-side="${side}"></span>`,
  );
  $wrapper.text($.root().text());
  return $.html($wrapper);
}

function stripVolatileSignatureAttrs(
  $el: cheerio.Cheerio<Element>,
  tagName: string,
): void {
  $el.removeAttr(LINE_ATTR);
  $el.removeAttr(LINES_ATTR);
  if (HEADING_TAGS.has(tagName)) {
    $el.removeAttr('id');
  }
  const dataInfo = $el.attr(DATA_INFO_ATTR);
  if (dataInfo !== undefined) {
    $el.attr(DATA_INFO_ATTR, dataInfo.replace(DATA_INFO_SOURCE_LINE_RE, ''));
  }
}

/**
 * Strip volatile document-position attributes (`data-source-line*`,
 * auto-deduplicated heading `id`s, and `data-source-line` embedded in
 * code-block `data-info`) from a cloned element so unchanged blocks shifted
 * below an insertion still compare equal.
 */
function computeSignature($: CheerioAPI, node: AnyNode): string {
  const $clone = $(node).clone();
  if (isElementNode(node)) {
    const $el = $clone as cheerio.Cheerio<Element>;
    stripVolatileSignatureAttrs($el, node.tagName.toLowerCase());
    $el.find(VOLATILE_DESCENDANT_SELECTOR).each((_, desc: Element) => {
      stripVolatileSignatureAttrs($(desc), desc.tagName.toLowerCase());
    });
  }
  return $.html($clone);
}

function computeInnerSignature($: CheerioAPI, el: Element): string {
  const $clone = $(el).clone();
  $clone.find(VOLATILE_DESCENDANT_SELECTOR).each((_, desc: Element) => {
    stripVolatileSignatureAttrs($(desc), desc.tagName.toLowerCase());
  });
  return $clone.html() ?? '';
}

function hasNonUnitSpan(el: Element): boolean {
  const colspan = el.attribs['colspan'];
  if (colspan !== undefined && !/^\s*1\s*$/.test(colspan)) {
    return true;
  }
  const rowspan = el.attribs['rowspan'];
  if (rowspan !== undefined && !/^\s*1\s*$/.test(rowspan)) {
    return true;
  }
  return false;
}

function hasNonWhitespaceTextChild(el: Element): boolean {
  return el.children.some(
    (child: AnyNode) => isTextNode(child) && child.data.trim().length > 0,
  );
}

/**
 * Inspect whether a `<table>` has a uniform column count and standard section
 * structure (`<thead>`/`<tbody>` or bare `<tr>` rows) without `colspan` or
 * `rowspan` merges. Returns `null` for irregular tables so they fall back to
 * atomic table diffing.
 */
function inspectTableStructure(
  $el: cheerio.Cheerio<Element>,
): TableStructureMeta | null {
  const tableEl = $el.get(0);
  if (!tableEl || hasNonWhitespaceTextChild(tableEl)) {
    return null;
  }

  const directElements = tableEl.children.filter(isElementNode);
  if (directElements.length === 0) {
    return null;
  }

  let mode: 'sectioned' | 'bare';
  let hasThead = false;
  const rows: Element[] = [];

  if (
    directElements.every(
      (child: Element) => child.tagName.toLowerCase() === 'tr',
    )
  ) {
    mode = 'bare';
    rows.push(...directElements);
  } else {
    mode = 'sectioned';
    let theadCount = 0;
    let tbodyCount = 0;
    for (const section of directElements) {
      const sectionTag = section.tagName.toLowerCase();
      if (sectionTag === 'thead') {
        theadCount += 1;
        if (theadCount > 1 || tbodyCount > 0) {
          return null;
        }
      } else if (sectionTag === 'tbody') {
        tbodyCount += 1;
        if (tbodyCount > 1) {
          return null;
        }
      } else {
        return null;
      }
      if (hasNonWhitespaceTextChild(section)) {
        return null;
      }
      for (const child of section.children.filter(isElementNode)) {
        if (child.tagName.toLowerCase() !== 'tr') {
          return null;
        }
        rows.push(child);
      }
    }
    hasThead = theadCount === 1;
  }

  if (rows.length === 0) {
    return null;
  }
  if (rows.length > MAX_DIFFED_TABLE_ROWS) {
    return null;
  }

  let columnCount: number | null = null;
  for (const row of rows) {
    if (hasNonWhitespaceTextChild(row)) {
      return null;
    }
    const cells = row.children.filter(isElementNode);
    if (cells.length === 0) {
      return null;
    }
    for (const cell of cells) {
      const cellTag = cell.tagName.toLowerCase();
      if (cellTag !== 'td' && cellTag !== 'th') {
        return null;
      }
      if (hasNonUnitSpan(cell)) {
        return null;
      }
    }
    if (columnCount === null) {
      columnCount = cells.length;
    } else if (cells.length !== columnCount) {
      return null;
    }
  }
  // Every cell of a row is compared with a cell of another to pair the two.
  if (
    columnCount !== null &&
    rows.length * columnCount > MAX_DIFFED_TABLE_CELLS
  ) {
    return null;
  }

  return columnCount === null ? null : { columnCount, mode, hasThead };
}

function canDiffTables(orig: TopLevelEntry, mod: TopLevelEntry): boolean {
  if (!orig.tableMeta || !mod.tableMeta) {
    return false;
  }
  return (
    orig.tableMeta.columnCount === mod.tableMeta.columnCount &&
    orig.tableMeta.mode === mod.tableMeta.mode &&
    orig.tableMeta.hasThead === mod.tableMeta.hasThead
  );
}

function isAtomicElement(
  tagName: string,
  $el: cheerio.Cheerio<Element>,
): boolean {
  if (ATOMIC_BLOCK_TAGS.has(tagName)) {
    return true;
  }
  if (
    $el.hasClass('mermaid') ||
    $el.hasClass('pele') ||
    $el.hasClass('code-chunk') ||
    $el.hasClass('katex-display') ||
    $el.hasClass('mathjax-exps')
  ) {
    return true;
  }
  return $el.find(ATOMIC_DESCENDANT_SELECTOR).length > 0;
}

function extractEntries(html: string): TopLevelEntry[] {
  if (!html) {
    return [];
  }
  const $ = cheerio.load(html, null, false);
  const entries: TopLevelEntry[] = [];

  for (const node of $.root().contents().toArray()) {
    if (isTextNode(node)) {
      if (!node.data.trim()) {
        continue;
      }
      const spanHtml = `<span>${escape(node.data)}</span>`;
      entries.push({
        tagName: 'span',
        signature: spanHtml,
        html: spanHtml,
        wordSet: buildWordSet(node.data),
        isAtomic: false,
        hasBlockChildren: false,
        tableMeta: null,
      });
      continue;
    }

    if (!isElementNode(node)) {
      continue;
    }

    const $el = $(node);
    const tagName = node.tagName.toLowerCase();
    entries.push({
      tagName,
      signature: computeSignature($, node),
      html: $.html(node),
      wordSet: buildWordSet($el.text()),
      isAtomic: isAtomicElement(tagName, $el),
      hasBlockChildren: $el.find(BLOCK_CHILD_SELECTOR).length > 0,
      tableMeta: tagName === 'table' ? inspectTableStructure($el) : null,
    });
  }

  return entries;
}

function tokenizeWords(text: string): string[] {
  return text.match(/\s+|\S+/g) ?? [];
}

function buildWordSet(text: string): Set<string> {
  return new Set(
    tokenizeWords(text)
      .map((w: string) => w.trim().toLowerCase())
      .filter((w: string) => w.length > 0),
  );
}

function computeWordStats(
  wordsA: Set<string>,
  wordsB: Set<string>,
): { similarity: number; intersection: number } {
  if (wordsA.size === 0 && wordsB.size === 0) {
    return { similarity: 1, intersection: 0 };
  }
  if (wordsA.size === 0 || wordsB.size === 0) {
    return { similarity: 0, intersection: 0 };
  }
  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) {
      intersection += 1;
    }
  }
  const union = wordsA.size + wordsB.size - intersection;
  return {
    similarity: union === 0 ? 0 : intersection / union,
    intersection,
  };
}

function collectTextNodes(root: Element): Text[] {
  const result: Text[] = [];
  const visit = (node: AnyNode): void => {
    if (isTextNode(node)) {
      result.push(node);
      return;
    }
    if (isElementNode(node)) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  visit(root);
  return result;
}

interface TextSegment {
  type: DiffOpType;
  text: string;
}

function diffWordsToSegments(
  originalText: string,
  modifiedText: string,
): TextSegment[] {
  const tokensA = tokenizeWords(originalText);
  const tokensB = tokenizeWords(modifiedText);
  const runs = diffSequence(tokensA, tokensB, (token: string) => token, true);

  const segments: TextSegment[] = [];
  for (const run of runs) {
    const joined = run.items.join('');
    if (!joined) {
      continue;
    }
    const prev = segments[segments.length - 1];
    if (prev && prev.type === run.type) {
      prev.text += joined;
    } else {
      segments.push({ type: run.type, text: joined });
    }
  }
  return segments;
}

/**
 * Project word-level `DELETE` / `INSERT` / `EQUAL` segments onto the `modified`
 * element's DOM text nodes so existing inline tags (`<strong>`, `<a>`, `<code>`)
 * stay balanced and valid.
 */
function applyInlineDiffToModifiedElement(
  originalHtml: string,
  modifiedHtml: string,
): string {
  const $orig = cheerio.load(originalHtml, null, false);
  const $mod = cheerio.load(modifiedHtml, null, false);
  const origRoot = $orig.root().children().first();
  const modRoot = $mod.root().children().first();

  const origEl = origRoot.get(0);
  const modEl = modRoot.get(0);
  if (!origEl || !modEl) {
    return `${markBlockHtml(originalHtml, 'original')}\n${markBlockHtml(modifiedHtml, 'modified')}`;
  }

  const origText = origRoot.text();
  const modTextNodes = collectTextNodes(modEl);
  const modText = modTextNodes.map((n: Text) => n.data).join('');

  // If the block has no text at all, fall back to removed + added.
  if (!origText && !modText) {
    return `${markBlockHtml(originalHtml, 'original')}\n${markBlockHtml(modifiedHtml, 'modified')}`;
  }

  const segments = diffWordsToSegments(origText, modText);
  let segIndex = 0;
  let segOffset = 0;

  const createDelHtml = (text: string): string =>
    `<del class="mpe-diff-del">${escape(text)}</del>`;

  const createInsHtml = (text: string): string =>
    `<ins class="mpe-diff-ins">${escape(text)}</ins>`;

  const findLeadingInlineWrapper = (node: AnyNode): Element | null => {
    let cur: AnyNode | null = node;
    while (cur && cur.parent && cur.parent !== modEl && !cur.prev) {
      cur = cur.parent;
    }
    if (cur && cur !== node && cur.parent === modEl && isElementNode(cur)) {
      return cur;
    }
    return null;
  };

  for (const textNode of modTextNodes) {
    const nodeLen = textNode.data.length;
    let consumed = 0;
    let replacementHtml = '';

    // Flush any leading deletes that precede this node. If the text node sits
    // at the start of an inline wrapper (e.g. `<code>`), place `<del>` before
    // the wrapper instead of inside it.
    const leadingWrapper = findLeadingInlineWrapper(textNode);
    while (segIndex < segments.length && segments[segIndex].type === 'delete') {
      const delHtml = createDelHtml(segments[segIndex].text);
      if (leadingWrapper) {
        $mod(leadingWrapper).before(delHtml);
      } else {
        replacementHtml += delHtml;
      }
      segIndex += 1;
      segOffset = 0;
    }

    while (consumed < nodeLen && segIndex < segments.length) {
      const seg = segments[segIndex];
      if (seg.type === 'delete') {
        replacementHtml += createDelHtml(seg.text);
        segIndex += 1;
        segOffset = 0;
        continue;
      }

      const remainingInNode = nodeLen - consumed;
      const remainingInSeg = seg.text.length - segOffset;
      const take = Math.min(remainingInNode, remainingInSeg);
      const slice = seg.text.slice(segOffset, segOffset + take);

      if (seg.type === 'equal') {
        replacementHtml += escape(slice);
      } else {
        replacementHtml += createInsHtml(slice);
      }

      consumed += take;
      segOffset += take;
      if (segOffset >= seg.text.length) {
        segIndex += 1;
        segOffset = 0;
      }
    }

    $mod(textNode).replaceWith(replacementHtml);
  }

  // Append any trailing deletes after the last text node.
  let trailingDel = '';
  while (segIndex < segments.length) {
    const seg = segments[segIndex];
    if (seg.type === 'delete') {
      trailingDel += createDelHtml(seg.text);
    }
    segIndex += 1;
  }
  if (trailingDel) {
    modRoot.append(trailingDel);
  }

  modRoot.addClass('mpe-diff-block mpe-diff-modified');
  modRoot.attr('data-diff-side', 'modified');
  return $mod.html();
}

function hasInlineDiffCompatibleStructure(
  orig: TopLevelEntry,
  mod: TopLevelEntry,
): boolean {
  if (orig.isAtomic || mod.isAtomic) {
    return false;
  }
  if (orig.tagName !== mod.tagName) {
    return false;
  }
  if (!PROSE_TAGS.has(orig.tagName) && orig.tagName !== 'li') {
    return false;
  }
  if (orig.hasBlockChildren || mod.hasBlockChildren) {
    return false;
  }
  return true;
}

function isSimilarProse(similarity: number, intersection: number): boolean {
  return (
    similarity >= MIN_PROSE_SIMILARITY ||
    (intersection >= 2 && similarity >= MIN_MULTIWORD_PROSE_SIMILARITY)
  );
}

function getPairScore(orig: TopLevelEntry, mod: TopLevelEntry): number {
  if (LIST_TAGS.has(orig.tagName) && orig.tagName === mod.tagName) {
    const { similarity } = computeWordStats(orig.wordSet, mod.wordSet);
    return 0.5 + similarity * 0.5;
  }
  if (
    orig.tagName === 'table' &&
    mod.tagName === 'table' &&
    canDiffTables(orig, mod)
  ) {
    const { similarity } = computeWordStats(orig.wordSet, mod.wordSet);
    return 0.5 + similarity * 0.5;
  }
  if (!hasInlineDiffCompatibleStructure(orig, mod)) {
    return 0;
  }
  const { similarity, intersection } = computeWordStats(
    orig.wordSet,
    mod.wordSet,
  );
  return isSimilarProse(similarity, intersection)
    ? Math.max(similarity, 0.01)
    : 0;
}

function markTableRowHtml(
  rowHtml: string,
  side: 'original' | 'modified',
): string {
  const diffClass =
    side === 'original'
      ? 'mpe-diff-block mpe-diff-removed'
      : 'mpe-diff-block mpe-diff-added';
  const $ = cheerio.load(
    `<table><tbody>${rowHtml}</tbody></table>`,
    null,
    false,
  );
  const $tr = $('tr').first();
  if ($tr.length === 0) {
    return markBlockHtml(rowHtml, side);
  }
  $tr.addClass(diffClass);
  $tr.attr('data-diff-side', side);
  if (side === 'original') {
    prepareRemovedSubtree($, $tr);
  }
  return $.html($tr);
}

function extractTableRows($: CheerioAPI, container: Element): TableRowEntry[] {
  const rows: TableRowEntry[] = [];
  for (const rowEl of container.children.filter(isElementNode)) {
    if (rowEl.tagName.toLowerCase() !== 'tr') {
      continue;
    }
    const cells: TableCellEntry[] = [];
    for (const cellEl of rowEl.children.filter(isElementNode)) {
      const $cell = $(cellEl);
      cells.push({
        signature: computeSignature($, cellEl),
        innerSignature: computeInnerSignature($, cellEl),
        innerHtml: $cell.html() ?? '',
        isEmpty:
          $cell.text().trim().length === 0 &&
          $cell.find(NON_TEXT_CONTENT_SELECTOR).length === 0,
      });
    }
    rows.push({
      signature: computeSignature($, rowEl),
      html: $.html(rowEl),
      cells,
    });
  }
  return rows;
}

/**
 * Score whether two table rows of identical column count (`>= 2`) represent
 * the same row edited in place. Uses column 0 as a strict row anchor (must be
 * non-empty and identical) and requires at least half of all columns to match
 * identically; otherwise returns `0` so rows stay atomic (red row + green row).
 */
function getRowPairScore(orig: TableRowEntry, mod: TableRowEntry): number {
  const colCount = orig.cells.length;
  if (colCount < 2 || colCount !== mod.cells.length) {
    return 0;
  }
  if (
    orig.cells[0].isEmpty ||
    orig.cells[0].signature !== mod.cells[0].signature
  ) {
    return 0;
  }
  let matches = 1;
  for (let c = 1; c < colCount; c += 1) {
    if (orig.cells[c].signature === mod.cells[c].signature) {
      matches += 1;
    }
  }
  if (matches < Math.ceil(colCount / 2)) {
    return 0;
  }
  return matches / colCount;
}

function emitModifiedRow(
  origRow: TableRowEntry,
  modRow: TableRowEntry,
): string {
  const $mod = cheerio.load(
    `<table><tbody>${modRow.html}</tbody></table>`,
    null,
    false,
  );
  const $tr = $mod('tr').first();
  const trEl = $tr.get(0);
  if (!trEl) {
    return `${markTableRowHtml(origRow.html, 'original')}\n${markTableRowHtml(modRow.html, 'modified')}`;
  }

  const modCellEls = trEl.children.filter(isElementNode);
  if (modCellEls.length !== origRow.cells.length) {
    return `${markTableRowHtml(origRow.html, 'original')}\n${markTableRowHtml(modRow.html, 'modified')}`;
  }

  for (let c = 0; c < modCellEls.length; c += 1) {
    const origCell = origRow.cells[c];
    const modCell = modRow.cells[c];
    if (origCell.signature === modCell.signature) {
      continue;
    }

    const $cell = $mod(modCellEls[c]);
    $cell.addClass('mpe-diff-modified');
    $cell.attr('data-diff-side', 'modified');

    if (
      origCell.innerSignature === modCell.innerSignature ||
      (origCell.isEmpty && modCell.isEmpty)
    ) {
      continue;
    }

    $cell.empty();
    if (!origCell.isEmpty) {
      $cell.append(
        '<div class="mpe-diff-cell-removed mpe-diff-removed" data-diff-side="original"></div>',
      );
      const $removed = $cell.children('.mpe-diff-cell-removed').last();
      $removed.html(origCell.innerHtml);
      prepareRemovedSubtree($mod, $removed);
    }
    if (!modCell.isEmpty) {
      $cell.append(
        '<div class="mpe-diff-cell-added mpe-diff-added" data-diff-side="modified"></div>',
      );
      $cell.children('.mpe-diff-cell-added').last().html(modCell.innerHtml);
    }
  }

  $tr.addClass('mpe-diff-block mpe-diff-modified');
  $tr.attr('data-diff-side', 'modified');
  return $mod.html($tr);
}

function diffTableRowSequences(
  originalRows: TableRowEntry[],
  modifiedRows: TableRowEntry[],
): string {
  const runs = diffSequence(
    originalRows,
    modifiedRows,
    (row: TableRowEntry) => row.signature,
  );

  const chunks: string[] = [];
  for (let idx = 0; idx < runs.length; idx += 1) {
    const run = runs[idx];
    if (run.type === 'equal') {
      for (const row of run.items) {
        chunks.push(row.html);
      }
      continue;
    }

    if (run.type === 'delete') {
      const next = runs[idx + 1];
      if (next && next.type === 'insert') {
        chunks.push(
          ...alignDeleteInsertRun(run.items, next.items, {
            // A table has at most MAX_DIFFED_TABLE_ROWS rows, so this is
            // every run of its rows: a long run of changed rows is still
            // paired row by row, not written as all deleted, then all
            // inserted.
            maxPairs: MAX_DIFFED_TABLE_ROWS * MAX_DIFFED_TABLE_ROWS,
            getScore: getRowPairScore,
            emitPaired: emitModifiedRow,
            emitDeleted: (row: TableRowEntry) =>
              markTableRowHtml(row.html, 'original'),
            emitInserted: (row: TableRowEntry) =>
              markTableRowHtml(row.html, 'modified'),
          }),
        );
        idx += 1;
      } else {
        for (const row of run.items) {
          chunks.push(markTableRowHtml(row.html, 'original'));
        }
      }
      continue;
    }

    for (const row of run.items) {
      chunks.push(markTableRowHtml(row.html, 'modified'));
    }
  }

  return chunks.join('\n');
}

function diffTableContainers(
  originalHtml: string,
  modifiedHtml: string,
): string {
  const $orig = cheerio.load(originalHtml, null, false);
  const $mod = cheerio.load(modifiedHtml, null, false);
  const $origTable = $orig.root().children().first();
  const $modTable = $mod.root().children().first();

  const origMeta = inspectTableStructure($origTable);
  const modMeta = inspectTableStructure($modTable);
  const origTableEl = $origTable.get(0);
  const modTableEl = $modTable.get(0);

  if (
    !origMeta ||
    !modMeta ||
    !origTableEl ||
    !modTableEl ||
    origMeta.columnCount !== modMeta.columnCount ||
    origMeta.mode !== modMeta.mode ||
    origMeta.hasThead !== modMeta.hasThead
  ) {
    return `${markBlockHtml(originalHtml, 'original')}\n${markBlockHtml(modifiedHtml, 'modified')}`;
  }

  if (origMeta.mode === 'bare') {
    const origRows = extractTableRows($orig, origTableEl);
    const modRows = extractTableRows($mod, modTableEl);
    $modTable.html(diffTableRowSequences(origRows, modRows));
  } else {
    const findSection = (
      tableEl: Element,
      tag: 'thead' | 'tbody',
    ): Element | undefined =>
      tableEl.children
        .filter(isElementNode)
        .find((child: Element) => child.tagName.toLowerCase() === tag);

    const origThead = findSection(origTableEl, 'thead');
    const modThead = findSection(modTableEl, 'thead');
    if (origThead && modThead) {
      const origHeadRows = extractTableRows($orig, origThead);
      const modHeadRows = extractTableRows($mod, modThead);
      $mod(modThead).html(diffTableRowSequences(origHeadRows, modHeadRows));
    }

    const origTbody = findSection(origTableEl, 'tbody');
    const modTbody = findSection(modTableEl, 'tbody');
    const origBodyRows = origTbody ? extractTableRows($orig, origTbody) : [];
    const modBodyRows = modTbody ? extractTableRows($mod, modTbody) : [];
    if (origBodyRows.length > 0 || modBodyRows.length > 0) {
      const diffedBody = diffTableRowSequences(origBodyRows, modBodyRows);
      if (modTbody) {
        $mod(modTbody).html(diffedBody);
      } else {
        $modTable.append(`<tbody>${diffedBody}</tbody>`);
      }
    }
  }

  $modTable.addClass('mpe-diff-block mpe-diff-modified');
  $modTable.attr('data-diff-side', 'modified');
  return $mod.html();
}

function diffListContainers(
  originalHtml: string,
  modifiedHtml: string,
): string {
  const $orig = cheerio.load(originalHtml, null, false);
  const $mod = cheerio.load(modifiedHtml, null, false);
  const origList = $orig.root().children().first();
  const modList = $mod.root().children().first();

  const origItems = extractEntries(origList.html() ?? '');
  const modItems = extractEntries(modList.html() ?? '');

  // Only align item-by-item if both containers consist of `<li>` entries.
  const allLi =
    origItems.every((item: TopLevelEntry) => item.tagName === 'li') &&
    modItems.every((item: TopLevelEntry) => item.tagName === 'li');

  if (!allLi) {
    return `${markBlockHtml(originalHtml, 'original')}\n${markBlockHtml(modifiedHtml, 'modified')}`;
  }

  const innerHtml = diffEntrySequences(origItems, modItems);
  modList.html(innerHtml);
  modList.addClass('mpe-diff-block mpe-diff-modified');
  modList.attr('data-diff-side', 'modified');
  return $mod.html();
}

function emitModifiedPair(orig: TopLevelEntry, mod: TopLevelEntry): string {
  if (LIST_TAGS.has(orig.tagName) && orig.tagName === mod.tagName) {
    return diffListContainers(orig.html, mod.html);
  }
  if (
    orig.tagName === 'table' &&
    mod.tagName === 'table' &&
    canDiffTables(orig, mod)
  ) {
    return diffTableContainers(orig.html, mod.html);
  }
  if (getPairScore(orig, mod) > 0) {
    return applyInlineDiffToModifiedElement(orig.html, mod.html);
  }
  return `${markBlockHtml(orig.html, 'original')}\n${markBlockHtml(mod.html, 'modified')}`;
}

function alignDeleteInsertRun<T>(
  deleted: T[],
  inserted: T[],
  options: {
    getScore: (orig: T, mod: T) => number;
    emitPaired: (orig: T, mod: T) => string;
    emitDeleted: (item: T) => string;
    emitInserted: (item: T) => string;
    /** Up to this many deleted × inserted pairs are aligned exactly; a longer run is written as deleted, then inserted. */
    maxPairs: number;
  },
): string[] {
  const { getScore, emitPaired, emitDeleted, emitInserted, maxPairs } = options;
  const dLen = deleted.length;
  const iLen = inserted.length;

  if (dLen === 1 && iLen === 1) {
    return getScore(deleted[0], inserted[0]) > 0
      ? [emitPaired(deleted[0], inserted[0])]
      : [emitDeleted(deleted[0]), emitInserted(inserted[0])];
  }

  // Optimal order-preserving alignment maximizing total similarity over
  // pairable items (bounded to avoid quadratic blowup on giant runs).
  if (dLen * iLen <= maxPairs) {
    const scores: number[][] = Array.from({ length: dLen }, () =>
      new Array<number>(iLen).fill(0),
    );
    for (let d = 0; d < dLen; d += 1) {
      for (let i = 0; i < iLen; i += 1) {
        scores[d][i] = getScore(deleted[d], inserted[i]);
      }
    }

    const dp: number[][] = Array.from({ length: dLen + 1 }, () =>
      new Array<number>(iLen + 1).fill(0),
    );
    for (let d = dLen - 1; d >= 0; d -= 1) {
      for (let i = iLen - 1; i >= 0; i -= 1) {
        let best = Math.max(dp[d + 1][i], dp[d][i + 1]);
        if (scores[d][i] > 0) {
          best = Math.max(best, scores[d][i] + dp[d + 1][i + 1]);
        }
        dp[d][i] = best;
      }
    }

    const output: string[] = [];
    let d = 0;
    let i = 0;
    while (d < dLen && i < iLen) {
      const score = scores[d][i];
      if (score > 0 && dp[d][i] === score + dp[d + 1][i + 1]) {
        output.push(emitPaired(deleted[d], inserted[i]));
        d += 1;
        i += 1;
      } else if (dp[d + 1][i] >= dp[d][i + 1]) {
        output.push(emitDeleted(deleted[d]));
        d += 1;
      } else {
        output.push(emitInserted(inserted[i]));
        i += 1;
      }
    }
    while (d < dLen) {
      output.push(emitDeleted(deleted[d]));
      d += 1;
    }
    while (i < iLen) {
      output.push(emitInserted(inserted[i]));
      i += 1;
    }
    return output;
  }

  return [...deleted.map(emitDeleted), ...inserted.map(emitInserted)];
}

function emitDeleteInsertPair(
  deleted: TopLevelEntry[],
  inserted: TopLevelEntry[],
): string[] {
  return alignDeleteInsertRun(deleted, inserted, {
    maxPairs: MAX_ALIGNED_BLOCK_PAIRS,
    getScore: getPairScore,
    emitPaired: emitModifiedPair,
    emitDeleted: (item: TopLevelEntry) => markBlockHtml(item.html, 'original'),
    emitInserted: (item: TopLevelEntry) => markBlockHtml(item.html, 'modified'),
  });
}

function diffEntrySequences(
  originalEntries: TopLevelEntry[],
  modifiedEntries: TopLevelEntry[],
): string {
  const runs = diffSequence(
    originalEntries,
    modifiedEntries,
    (entry: TopLevelEntry) => entry.signature,
  );

  const chunks: string[] = [];
  for (let idx = 0; idx < runs.length; idx += 1) {
    const run = runs[idx];
    if (run.type === 'equal') {
      for (const item of run.items) {
        chunks.push(item.html);
      }
      continue;
    }

    if (run.type === 'delete') {
      const next = runs[idx + 1];
      if (next && next.type === 'insert') {
        chunks.push(...emitDeleteInsertPair(run.items, next.items));
        idx += 1;
      } else {
        for (const item of run.items) {
          chunks.push(markBlockHtml(item.html, 'original'));
        }
      }
      continue;
    }

    for (const item of run.items) {
      chunks.push(markBlockHtml(item.html, 'modified'));
    }
  }

  return chunks.join('\n');
}

/**
 * Diff two rendered HTML fragments at the block and inline prose level,
 * preserving `modified` `data-source-line` attributes and preparing removed
 * `original` subtrees (`data-source-line*` -> `data-original-line*`,
 * HTML `id` -> `data-original-id`, the ids of an `<svg>`/`<math>` tree under
 * a prefix, disarmed `.code-chunk` controls, and disabled task-list
 * checkboxes).
 *
 * Top-level HTML comment nodes are dropped by `extractEntries` (they are
 * neither text nor elements; harmless in a rendered diff view).
 *
 * Expects pre-sanitized HTML fragments (e.g. from `MarkdownEngine.parseMD`);
 * callers wiring diff output into rendered previews or exports should enforce
 * `sanitizeStableHTML` / `settledHTML` per Crossnote's post-pass sanitization
 * invariants.
 */
export function diffRenderedHtml(
  originalHtml: string,
  modifiedHtml: string,
): string {
  if (originalHtml === modifiedHtml) {
    return modifiedHtml;
  }

  const originalEntries = extractEntries(originalHtml);
  const modifiedEntries = extractEntries(modifiedHtml);

  if (originalEntries.length === 0 && modifiedEntries.length === 0) {
    return '';
  }
  if (originalEntries.length === 0) {
    return modifiedEntries
      .map((entry: TopLevelEntry) => markBlockHtml(entry.html, 'modified'))
      .join('\n');
  }
  if (modifiedEntries.length === 0) {
    return originalEntries
      .map((entry: TopLevelEntry) => markBlockHtml(entry.html, 'original'))
      .join('\n');
  }

  return diffEntrySequences(originalEntries, modifiedEntries);
}
