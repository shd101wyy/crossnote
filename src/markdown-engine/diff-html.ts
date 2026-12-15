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

const LINE_ATTR = 'data-source-line';
const LINES_ATTR = 'data-source-lines';
const ORIGINAL_LINE_ATTR = 'data-original-line';
const ORIGINAL_LINES_ATTR = 'data-original-lines';
const ORIGINAL_ID_ATTR = 'data-original-id';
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

interface TopLevelEntry {
  tagName: string;
  signature: string;
  html: string;
  wordSet: Set<string>;
  isAtomic: boolean;
  hasBlockChildren: boolean;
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

/**
 * Strip `data-source-line*` from a cloned element so unchanged blocks whose
 * line numbers shifted below an insertion still compare equal.
 */
function computeSignature($: CheerioAPI, node: AnyNode): string {
  const $clone = $(node).clone();
  if (isElementNode(node)) {
    const $el = $clone as cheerio.Cheerio<Element>;
    $el.removeAttr(LINE_ATTR);
    $el.removeAttr(LINES_ATTR);
    $el.find(`[${LINE_ATTR}], [${LINES_ATTR}]`).each((_, desc: Element) => {
      $(desc).removeAttr(LINE_ATTR);
      $(desc).removeAttr(LINES_ATTR);
    });
  }
  return $.html($clone);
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
  if (getPairScore(orig, mod) > 0) {
    return applyInlineDiffToModifiedElement(orig.html, mod.html);
  }
  return `${markBlockHtml(orig.html, 'original')}\n${markBlockHtml(mod.html, 'modified')}`;
}

function emitDeleteInsertPair(
  deleted: TopLevelEntry[],
  inserted: TopLevelEntry[],
): string[] {
  const dLen = deleted.length;
  const iLen = inserted.length;

  if (dLen === 1 && iLen === 1) {
    return [emitModifiedPair(deleted[0], inserted[0])];
  }

  // Optimal order-preserving alignment maximizing total similarity over
  // pairable blocks (bounded to avoid quadratic blowup on giant runs).
  if (dLen * iLen <= 4000) {
    const scores: number[][] = Array.from({ length: dLen }, () =>
      new Array<number>(iLen).fill(0),
    );
    for (let d = 0; d < dLen; d += 1) {
      for (let i = 0; i < iLen; i += 1) {
        scores[d][i] = getPairScore(deleted[d], inserted[i]);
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
        output.push(emitModifiedPair(deleted[d], inserted[i]));
        d += 1;
        i += 1;
      } else if (dp[d + 1][i] >= dp[d][i + 1]) {
        output.push(markBlockHtml(deleted[d].html, 'original'));
        d += 1;
      } else {
        output.push(markBlockHtml(inserted[i].html, 'modified'));
        i += 1;
      }
    }
    while (d < dLen) {
      output.push(markBlockHtml(deleted[d].html, 'original'));
      d += 1;
    }
    while (i < iLen) {
      output.push(markBlockHtml(inserted[i].html, 'modified'));
      i += 1;
    }
    return output;
  }

  return [
    ...deleted.map((item: TopLevelEntry) =>
      markBlockHtml(item.html, 'original'),
    ),
    ...inserted.map((item: TopLevelEntry) =>
      markBlockHtml(item.html, 'modified'),
    ),
  ];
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
