import {
  PreviewDiffSide,
  PreviewSelectionMessagePayload,
  PreviewSourceRange,
} from './types';

const REMOVED_DIFF_SELECTOR = '.mpe-diff-removed';
export const SELECTED_BLOCK_CLASS = 'mpe-selected-block';
export const BLANK_LINE_INDICATOR_CLASS = 'mpe-blank-line-indicator';
export const BLANK_LINE_INDICATOR_LABEL = '(blank)';
const SELECTABLE_BLOCK_SELECTOR =
  '[data-source-line], .mpe-diff-removed, .mpe-diff-added, .mpe-diff-modified';

export type BlankLineDiffKind = 'added' | 'removed' | 'neutral';

export interface BlankLineSelectionInfo {
  readonly kind: BlankLineDiffKind;
  readonly label: string;
  readonly count: number;
  readonly anchorModifiedLine: number | null;
}

export interface BlankLineAnchorResult {
  readonly prevEl: HTMLElement | null;
  readonly nextEl: HTMLElement | null;
  readonly insideCodeBlock: boolean;
}
const NON_FRAME_BLOCK_TAGS = new Set([
  'A',
  'INPUT',
  'INS',
  'DEL',
  'SPAN',
  'CODE',
  'EM',
  'STRONG',
  'B',
  'I',
  'SMALL',
  'SUB',
  'SUP',
  'TD',
  'TH',
]);

/**
 * Parse a 1-based `data-source-line` or `data-original-line` attribute into a
 * 0-based line number, or `null` when absent or invalid.
 */
export function getDataLine(
  element: Element,
  attr: 'data-source-line' | 'data-original-line',
): number | null {
  const raw = element.getAttribute(attr);
  if (!raw) {
    return null;
  }
  const parsed = parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return Math.max(parsed - 1, 0);
}

/**
 * Whether a viewport-relative bounding rectangle is visible inside
 * `[0, viewportHeight]`.
 */
export function isRectInViewport(
  rect: Pick<DOMRect, 'top' | 'bottom' | 'width' | 'height'> | null | undefined,
  viewportHeight: number,
): boolean {
  if (!rect || viewportHeight <= 0) {
    return false;
  }
  if (rect.width === 0 && rect.height === 0) {
    return false;
  }
  return rect.bottom > 0 && rect.top < viewportHeight;
}

interface LineElementCandidate {
  element: HTMLElement;
  line: number;
}

function collectLineCandidates(
  root: HTMLElement,
  diffSide: PreviewDiffSide,
): LineElementCandidate[] {
  const attr: 'data-source-line' | 'data-original-line' =
    diffSide === 'original' ? 'data-original-line' : 'data-source-line';
  const selector =
    diffSide === 'original'
      ? `${REMOVED_DIFF_SELECTOR}[data-original-line], ${REMOVED_DIFF_SELECTOR} [data-original-line]`
      : '[data-source-line]';

  const all: LineElementCandidate[] = [];
  for (const node of root.querySelectorAll(selector)) {
    if (!(node instanceof HTMLElement)) {
      continue;
    }
    if (diffSide === 'modified' && node.closest(REMOVED_DIFF_SELECTOR)) {
      continue;
    }
    const line = getDataLine(node, attr);
    if (line !== null) {
      all.push({ element: node, line });
    }
  }

  const blockPreferred = all.filter(
    ({ element }) => element.tagName !== 'INPUT' && element.tagName !== 'A',
  );
  return blockPreferred.length > 0 ? blockPreferred : all;
}

function keepLeafElements(elements: HTMLElement[]): HTMLElement[] {
  return elements.filter(
    (el) => !elements.some((other) => other !== el && el.contains(other)),
  );
}

/**
 * Whether `node` lies inside `root` and outside embedded editors/inputs.
 */
export function isInsidePreviewContent(root: HTMLElement, node: Node): boolean {
  const el = elementOfNode(node);
  return root.contains(node) && !el?.closest('.monaco-editor, input, textarea');
}

/**
 * Whether a DOM `Range` lies entirely within a removed diff block
 * (`.mpe-diff-removed`).
 */
export function isRemovedDiffRange(domRange: Range): boolean {
  const commonEl = elementOfNode(domRange.commonAncestorContainer);
  if (commonEl?.closest(REMOVED_DIFF_SELECTOR)) {
    return true;
  }
  const startEl = elementOfNode(domRange.startContainer);
  const endEl = elementOfNode(domRange.endContainer);
  return (
    !!startEl?.closest(REMOVED_DIFF_SELECTOR) &&
    !!endEl?.closest(REMOVED_DIFF_SELECTOR)
  );
}

/**
 * Find the preview block element(s) covering 0-based `[startLine, endLine]` on
 * the requested diff side (`'modified'` via `data-source-line`, or `'original'`
 * via `.mpe-diff-removed` + `data-original-line`).
 *
 * Blank-only ranges outside rendered blocks are handled separately by
 * `classifyBlankLineSelection` + `findBlankLineAnchorElements` when selecting
 * in the preview; this helper snaps to the nearest rendered block when used
 * as a general block lookup.
 */
export function findElementsForLineRange(
  root: HTMLElement,
  startLine: number,
  endLine: number,
  diffSide: PreviewDiffSide = 'modified',
): { primary: HTMLElement | null; marked: HTMLElement[] } {
  const from = Math.max(0, Math.floor(startLine));
  const to = Math.max(from, Math.floor(endLine));
  const candidates = collectLineCandidates(root, diffSide);
  if (candidates.length === 0) {
    return { primary: null, marked: [] };
  }

  let matched = candidates.filter(({ line }) => line >= from && line <= to);

  // If `from` falls inside a multi-line block that started before `from`,
  // include that containing preceding block too.
  const preceding = (() => {
    let best: LineElementCandidate | null = null;
    for (const candidate of candidates) {
      if (candidate.line <= from) {
        if (!best || candidate.line >= best.line) {
          best = candidate;
        }
      }
    }
    return best;
  })();

  if (matched.length === 0) {
    if (preceding) {
      matched = [preceding];
    } else {
      // Every candidate lies after `from`; pick the earliest one.
      let earliest = candidates[0];
      for (const candidate of candidates) {
        if (candidate.line < earliest.line) {
          earliest = candidate;
        }
      }
      matched = [earliest];
    }
  } else if (
    preceding &&
    preceding.line < from &&
    matched[0].line > from &&
    !matched.some(({ element }) => element === preceding.element)
  ) {
    matched = [preceding, ...matched];
  }

  // Drop outer ancestors when one or more of their descendants are already
  // matched (e.g. keep matched `<li>` or `<tr>` rather than highlighting the
  // entire wrapping `<ul>` or `<table>`).
  const deduped = keepLeafElements(matched.map(({ element }) => element));

  return {
    primary: deduped[0] ?? null,
    marked: deduped,
  };
}

/**
 * Build a DOM `Range` covering the matched preview element(s) so external
 * reveal calls can select them using native browser text selection.
 */
export function createDomRangeForElements(
  elements: HTMLElement[],
): Range | null {
  if (elements.length === 0) {
    return null;
  }
  const first = elements[0];
  const last = elements[elements.length - 1];
  const doc = first.ownerDocument;
  if (!doc) {
    return null;
  }
  const range = doc.createRange();
  if (first.childNodes.length > 0) {
    range.setStart(first, 0);
  } else {
    range.setStartBefore(first);
  }
  if (last.childNodes.length > 0) {
    range.setEnd(last, last.childNodes.length);
  } else {
    range.setEndAfter(last);
  }
  return range;
}

/**
 * Replace the active browser DOM selection with `range`, or clear it when
 * `range` is `null`.
 */
export function selectDomRange(range: Range | null): boolean {
  const selection = window.getSelection();
  if (!selection) {
    return false;
  }
  selection.removeAllRanges();
  if (!range) {
    return false;
  }
  selection.addRange(range);
  return true;
}

function elementOfNode(node: Node | null): Element | null {
  if (!node) {
    return null;
  }
  return node.nodeType === 1 /* ELEMENT_NODE */
    ? (node as Element)
    : node.parentElement;
}

function findNearestLineAttr(
  root: HTMLElement,
  startEl: Element | null,
  attr: 'data-source-line' | 'data-original-line',
  skipRemoved: boolean,
): number | null {
  for (let cur = startEl; cur && cur !== root; cur = cur.parentElement) {
    if (skipRemoved && cur.matches(REMOVED_DIFF_SELECTOR)) {
      return null;
    }
    const line = getDataLine(cur, attr);
    if (line !== null) {
      return line;
    }
  }
  return null;
}

/**
 * Remove all selection frame classes inside `root`.
 */
export function clearSelectedBlockFrames(root: HTMLElement): void {
  for (const el of root.querySelectorAll(`.${SELECTED_BLOCK_CLASS}`)) {
    el.classList.remove(SELECTED_BLOCK_CLASS);
  }
}

function rangeHasContentInsideElement(
  domRange: Range,
  el: HTMLElement,
): boolean {
  const doc = el.ownerDocument;
  if (!doc) {
    return false;
  }
  // Void / empty elements (`<hr>`, `<img>`) have no text children; use strict
  // node bounds.
  if (el.childNodes.length === 0) {
    const elRange = doc.createRange();
    elRange.selectNode(el);
    return (
      domRange.compareBoundaryPoints(Range.START_TO_END, elRange) > 0 &&
      domRange.compareBoundaryPoints(Range.END_TO_START, elRange) < 0
    );
  }
  const elRange = doc.createRange();
  elRange.selectNodeContents(el);

  // Fast reject when ranges do not overlap at all.
  if (
    domRange.compareBoundaryPoints(Range.START_TO_END, elRange) <= 0 ||
    domRange.compareBoundaryPoints(Range.END_TO_START, elRange) >= 0
  ) {
    return false;
  }

  // Clamp to the exact intersection of `domRange` and `elRange`. This makes
  // Chromium triple-click / row-end selections (where `endContainer` lands at
  // offset 0 of the next block's first text node, or `startContainer` sits at
  // the end of the previous block's text node) produce an empty intersection
  // so adjacent blocks are never falsely framed.
  const intersection = doc.createRange();
  if (domRange.compareBoundaryPoints(Range.START_TO_START, elRange) > 0) {
    intersection.setStart(domRange.startContainer, domRange.startOffset);
  } else {
    intersection.setStart(elRange.startContainer, elRange.startOffset);
  }
  if (domRange.compareBoundaryPoints(Range.END_TO_END, elRange) < 0) {
    intersection.setEnd(domRange.endContainer, domRange.endOffset);
  } else {
    intersection.setEnd(elRange.endContainer, elRange.endOffset);
  }
  if (intersection.collapsed) {
    return false;
  }
  if (intersection.toString().trim().length > 0) {
    return true;
  }
  // Handle media-only blocks (e.g. `<p><img .../></p>`) that have no text.
  for (const media of el.querySelectorAll('img, hr, svg, math')) {
    const mediaRange = doc.createRange();
    mediaRange.selectNode(media);
    if (
      intersection.compareBoundaryPoints(Range.START_TO_END, mediaRange) > 0 &&
      intersection.compareBoundaryPoints(Range.END_TO_START, mediaRange) < 0
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Sync `.mpe-selected-block` frames on the leaf block element(s) inside `root`
 * that actually contain selected content from the current browser `Selection`.
 * Driven purely from `window.getSelection()` so mouse selections and
 * programmatic `revealInPreview({ select: true })` selections render
 * identically.
 */
export function syncSelectedBlockFrames(
  root: HTMLElement,
  selection: Selection | null,
): HTMLElement[] {
  clearSelectedBlockFrames(root);
  if (!selection || !selection.rangeCount || selection.isCollapsed) {
    return [];
  }
  const domRange = selection.getRangeAt(0);
  if (!isInsidePreviewContent(root, domRange.commonAncestorContainer)) {
    return [];
  }

  const matched: HTMLElement[] = [];
  for (const node of root.querySelectorAll(SELECTABLE_BLOCK_SELECTOR)) {
    if (!(node instanceof HTMLElement)) {
      continue;
    }
    if (
      NON_FRAME_BLOCK_TAGS.has(node.tagName) ||
      node.classList.contains('end-of-document') ||
      node.classList.contains('empty-line') ||
      node.classList.contains('mpe-diff-cell-removed') ||
      node.classList.contains('mpe-diff-cell-added')
    ) {
      continue;
    }
    if (rangeHasContentInsideElement(domRange, node)) {
      matched.push(node);
    }
  }

  // Prefer leaf matched blocks (e.g. frame matched `<li>` or `<tr>` rather
  // than the entire wrapping `<ul>`, `<thead>`, `<tbody>`, or `<table>`).
  const leafBlocks = keepLeafElements(matched);
  for (const el of leafBlocks) {
    el.classList.add(SELECTED_BLOCK_CLASS);
  }
  return leafBlocks;
}

/**
 * Resolve a browser `Selection` inside `root` into a diff-aware
 * `PreviewSelectionMessagePayload`, or `null` when the selection is outside
 * `root` or inside an embedded editor/input.
 */
export function resolvePreviewSelection(
  root: HTMLElement,
  selection: Selection | null,
  mapModifiedRange: (range: Range) => PreviewSourceRange | null,
  programmaticOriginalEndLine?: number | null,
): PreviewSelectionMessagePayload | null {
  if (!selection || !selection.rangeCount || selection.isCollapsed) {
    return { range: null, selectedText: '', diffSide: 'modified' };
  }
  const domRange = selection.getRangeAt(0);
  if (!isInsidePreviewContent(root, domRange.commonAncestorContainer)) {
    return null;
  }

  const selectedText = selection.toString();
  if (!selectedText) {
    return { range: null, selectedText: '', diffSide: 'modified' };
  }

  const startEl = elementOfNode(domRange.startContainer);
  const endEl = elementOfNode(domRange.endContainer);

  if (isRemovedDiffRange(domRange)) {
    const startLine = findNearestLineAttr(
      root,
      startEl,
      'data-original-line',
      false,
    );
    const endLine = findNearestLineAttr(
      root,
      endEl,
      'data-original-line',
      false,
    );
    if (startLine !== null) {
      let resolvedEnd =
        endLine !== null && endLine >= startLine ? endLine : startLine;
      if (
        typeof programmaticOriginalEndLine === 'number' &&
        programmaticOriginalEndLine > resolvedEnd
      ) {
        resolvedEnd = programmaticOriginalEndLine;
      }
      return {
        range: {
          start: { line: startLine, character: 0 },
          end: { line: resolvedEnd, character: 0 },
        },
        selectedText,
        diffSide: 'original',
      };
    }
    return { range: null, selectedText, diffSide: 'original' };
  }

  const exactRange = mapModifiedRange(domRange);
  if (exactRange) {
    return {
      range: exactRange,
      selectedText,
      diffSide: 'modified',
    };
  }

  const startLine = findNearestLineAttr(
    root,
    startEl,
    'data-source-line',
    true,
  );
  const endLine = findNearestLineAttr(root, endEl, 'data-source-line', true);
  if (startLine !== null) {
    const resolvedEnd =
      endLine !== null && endLine >= startLine ? endLine : startLine;
    return {
      range: {
        start: { line: startLine, character: 0 },
        end: { line: resolvedEnd, character: 0 },
      },
      selectedText,
      diffSide: 'modified',
    };
  }

  return { range: null, selectedText, diffSide: 'modified' };
}

const FENCE_OPEN_RE = /^ {0,3}(?:> ?)* {0,3}(`{3,}|~{3,})(.*)$/;
const DISPLAY_MATH_FENCE_RE = /^ {0,3}(?:> ?)* {0,3}\$\$\s*$/;
const MAX_LINE_DIFF_CELLS = 4_000_000;

/**
 * Whether every 0-based line in `[startLine, endLine]` of `sourceText` is
 * whitespace-only and lies outside fenced code blocks and `$$` display math.
 */
export function isBlankOnlySourceRange(
  sourceText: string,
  startLine: number,
  endLine: number,
): boolean {
  if (!sourceText) {
    return false;
  }
  const from = Math.floor(startLine);
  const to = Math.floor(endLine);
  const lines = sourceText.split(/\r?\n/);
  if (from < 0 || to < from || to >= lines.length) {
    return false;
  }
  for (let i = from; i <= to; i++) {
    if (lines[i].trim() !== '') {
      return false;
    }
  }

  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let inDisplayMath = false;

  for (let i = 0; i < from; i++) {
    const line = lines[i];
    if (fenceChar !== null) {
      const stripped = line.replace(/^ {0,3}(?:> ?)* {0,3}/, '');
      const closeMatch =
        fenceChar === '`'
          ? stripped.match(/^(`{3,})\s*$/)
          : stripped.match(/^(~{3,})\s*$/);
      if (closeMatch && closeMatch[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = line.match(FENCE_OPEN_RE);
    if (openMatch) {
      const marker = openMatch[1];
      const info = openMatch[2];
      // Backtick fence info strings cannot contain backticks in CommonMark.
      if (marker[0] === '~' || !info.includes('`')) {
        fenceChar = marker[0] as '`' | '~';
        fenceLen = marker.length;
        continue;
      }
    }

    if (DISPLAY_MATH_FENCE_RE.test(line)) {
      inDisplayMath = !inDisplayMath;
    }
  }

  return fenceChar === null && !inDisplayMath;
}

interface LineDiffSummary {
  readonly origStatus: ('equal' | 'removed')[];
  readonly modStatus: ('equal' | 'added')[];
  readonly origToModAnchor: number[];
}

function diffSourceLines(
  origLines: string[],
  modLines: string[],
): LineDiffSummary {
  const origLen = origLines.length;
  const modLen = modLines.length;
  const origStatus: ('equal' | 'removed')[] = new Array(origLen).fill('equal');
  const modStatus: ('equal' | 'added')[] = new Array(modLen).fill('equal');
  const origToModAnchor: number[] = new Array(origLen).fill(0);

  let prefix = 0;
  while (
    prefix < origLen &&
    prefix < modLen &&
    origLines[prefix] === modLines[prefix]
  ) {
    origToModAnchor[prefix] = prefix;
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < origLen - prefix &&
    suffix < modLen - prefix &&
    origLines[origLen - 1 - suffix] === modLines[modLen - 1 - suffix]
  ) {
    origToModAnchor[origLen - 1 - suffix] = modLen - 1 - suffix;
    suffix++;
  }

  const m = origLen - prefix - suffix;
  const n = modLen - prefix - suffix;
  if (m === 0 && n === 0) {
    return { origStatus, modStatus, origToModAnchor };
  }
  if (m === 0) {
    for (let j = prefix; j < prefix + n; j++) {
      modStatus[j] = 'added';
    }
    return { origStatus, modStatus, origToModAnchor };
  }
  if (n === 0) {
    for (let i = prefix; i < prefix + m; i++) {
      origStatus[i] = 'removed';
      origToModAnchor[i] = prefix;
    }
    return { origStatus, modStatus, origToModAnchor };
  }

  if (m * n > MAX_LINE_DIFF_CELLS) {
    for (let i = 0; i < m; i++) {
      origStatus[prefix + i] = 'removed';
      origToModAnchor[prefix + i] = prefix + Math.floor((i / m) * n);
    }
    for (let j = 0; j < n; j++) {
      modStatus[prefix + j] = 'added';
    }
    return { origStatus, modStatus, origToModAnchor };
  }

  // Backward weighted LCS table: non-blank lines carry much higher weight than
  // blank lines so prose/heading lines always align across blank-line runs
  // (preventing multiple blank lines from outvoting a real paragraph match),
  // while forward reconstruction prefers the earliest equal match.
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i--) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    const origLine = origLines[prefix + i];
    const weight = origLine.trim() === '' ? 1 : 100;
    for (let j = n - 1; j >= 0; j--) {
      if (origLine === modLines[prefix + j]) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1] + weight;
      } else {
        const down = dp[nextRowOffset + j];
        const right = dp[rowOffset + j + 1];
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (origLines[prefix + i] === modLines[prefix + j]) {
      origStatus[prefix + i] = 'equal';
      modStatus[prefix + j] = 'equal';
      origToModAnchor[prefix + i] = prefix + j;
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      origStatus[prefix + i] = 'removed';
      origToModAnchor[prefix + i] = prefix + j;
      i++;
    } else {
      modStatus[prefix + j] = 'added';
      j++;
    }
  }
  while (i < m) {
    origStatus[prefix + i] = 'removed';
    origToModAnchor[prefix + i] = prefix + j;
    i++;
  }
  while (j < n) {
    modStatus[prefix + j] = 'added';
    j++;
  }

  return { origStatus, modStatus, origToModAnchor };
}

function expandBlankRun(
  lines: string[],
  from: number,
  to: number,
): { runStart: number; runEnd: number } {
  let runStart = from;
  while (runStart > 0 && lines[runStart - 1].trim() === '') {
    runStart--;
  }
  let runEnd = to;
  while (runEnd + 1 < lines.length && lines[runEnd + 1].trim() === '') {
    runEnd++;
  }
  return { runStart, runEnd };
}

/**
 * Classify a 0-based `[startLine, endLine]` selection on `diffSide` as a
 * blank-only selection (`'added' | 'removed' | 'neutral'`), or return `null`
 * if the range contains non-blank lines or lies inside a fenced block.
 */
export function classifyBlankLineSelection(
  originalMarkdown: string | undefined,
  modifiedMarkdown: string,
  startLine: number,
  endLine: number,
  diffSide: PreviewDiffSide,
): BlankLineSelectionInfo | null {
  const from = Math.max(0, Math.floor(startLine));
  const to = Math.max(from, Math.floor(endLine));
  const targetSource =
    diffSide === 'original' ? originalMarkdown : modifiedMarkdown;
  if (!targetSource || !isBlankOnlySourceRange(targetSource, from, to)) {
    return null;
  }

  const count = to - from + 1;

  if (originalMarkdown === undefined) {
    return diffSide === 'modified'
      ? {
          kind: 'neutral',
          label: BLANK_LINE_INDICATOR_LABEL,
          count,
          anchorModifiedLine: from,
        }
      : null;
  }

  const origLines = originalMarkdown.split(/\r?\n/);
  const modLines = modifiedMarkdown.split(/\r?\n/);
  const diff = diffSourceLines(origLines, modLines);

  // Within a contiguous run of identical blank lines between two blocks, Git
  // and LCS may mark different subsets as equal vs added/removed. Classify by
  // whether the enclosing blank-line run on `diffSide` contains any added (or
  // removed) blank lines.
  if (diffSide === 'modified') {
    const { runStart, runEnd } = expandBlankRun(modLines, from, to);
    let hasAdded = false;
    for (let i = runStart; i <= runEnd; i++) {
      if (diff.modStatus[i] === 'added') {
        hasAdded = true;
        break;
      }
    }
    return {
      kind: hasAdded ? 'added' : 'neutral',
      label: BLANK_LINE_INDICATOR_LABEL,
      count,
      anchorModifiedLine: from,
    };
  }

  const { runStart, runEnd } = expandBlankRun(origLines, from, to);
  let hasRemoved = false;
  for (let i = runStart; i <= runEnd; i++) {
    if (diff.origStatus[i] === 'removed') {
      hasRemoved = true;
      break;
    }
  }
  return {
    kind: hasRemoved ? 'removed' : 'neutral',
    label: BLANK_LINE_INDICATOR_LABEL,
    count,
    anchorModifiedLine: diff.origToModAnchor[from] ?? null,
  };
}

function isBeforeInDom(a: Element, b: Element): boolean {
  return Boolean(
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

function collectVisibleBlockCandidates(
  root: HTMLElement,
  diffSide: PreviewDiffSide,
): LineElementCandidate[] {
  return collectLineCandidates(root, diffSide).filter(
    ({ element }) =>
      !element.classList.contains('end-of-document') &&
      !element.classList.contains('empty-line'),
  );
}

function isInsideIndentedPre(
  prevCandidate: LineElementCandidate | null,
  nextCandidate: LineElementCandidate | null,
  endLine: number,
  sourceText: string | undefined,
): boolean {
  if (
    !sourceText ||
    !prevCandidate ||
    prevCandidate.element.tagName !== 'PRE'
  ) {
    return false;
  }
  const lines = sourceText.split(/\r?\n/);
  const prevLineText = lines[prevCandidate.line] ?? '';
  if (!/^(?: {4}|\t)/.test(prevLineText)) {
    return false;
  }
  const limit = nextCandidate
    ? Math.min(nextCandidate.line, lines.length)
    : lines.length;
  for (let i = endLine + 1; i < limit; i++) {
    if (lines[i].trim() !== '') {
      return /^(?: {4}|\t)/.test(lines[i]);
    }
  }
  return false;
}

/**
 * Find the rendered elements immediately above (`prevEl`) and below (`nextEl`)
 * a blank-only line range so a zero-layout-shift overlay can be anchored in the
 * gap between them. Also detects blank lines inside an indented `<pre>` code
 * block so callers fall back to normal `<pre>` selection.
 */
export function findBlankLineAnchorElements(
  root: HTMLElement,
  startLine: number,
  endLine: number,
  diffSide: PreviewDiffSide,
  anchorModifiedLine: number | null,
  sourceText?: string,
): BlankLineAnchorResult {
  const from = Math.max(0, Math.floor(startLine));
  const to = Math.max(from, Math.floor(endLine));

  const modCandidates = collectVisibleBlockCandidates(root, 'modified');
  const findLastBefore = (
    list: LineElementCandidate[],
    line: number,
  ): LineElementCandidate | null => {
    let best: LineElementCandidate | null = null;
    for (const c of list) {
      if (c.line < line) {
        if (
          !best ||
          c.line > best.line ||
          (c.line === best.line && isBeforeInDom(best.element, c.element))
        ) {
          best = c;
        }
      }
    }
    return best;
  };
  const findFirstAtOrAfter = (
    list: LineElementCandidate[],
    line: number,
  ): LineElementCandidate | null => {
    let best: LineElementCandidate | null = null;
    for (const c of list) {
      if (c.line >= line) {
        if (
          !best ||
          c.line < best.line ||
          (c.line === best.line && isBeforeInDom(c.element, best.element))
        ) {
          best = c;
        }
      }
    }
    return best;
  };

  if (diffSide === 'modified') {
    const prevCand = findLastBefore(modCandidates, from);
    const nextCand = findFirstAtOrAfter(modCandidates, to + 1);
    if (isInsideIndentedPre(prevCand, nextCand, to, sourceText)) {
      return {
        prevEl: prevCand?.element ?? null,
        nextEl: nextCand?.element ?? null,
        insideCodeBlock: true,
      };
    }

    let prevEl = prevCand?.element ?? null;
    const nextEl = nextCand?.element ?? null;
    // If a removed diff block sits in the DOM between `prevEl` and `nextEl`,
    // anchor right above `nextEl` so the hairline doesn't cut across the
    // removed block.
    if (
      prevEl &&
      nextEl &&
      prevEl.parentElement === nextEl.parentElement &&
      nextEl.previousElementSibling instanceof HTMLElement &&
      nextEl.previousElementSibling !== prevEl &&
      nextEl.previousElementSibling.matches(REMOVED_DIFF_SELECTOR)
    ) {
      prevEl = nextEl.previousElementSibling;
    }
    return { prevEl, nextEl, insideCodeBlock: false };
  }

  const origCandidates = collectVisibleBlockCandidates(root, 'original');
  const prevOrig = findLastBefore(origCandidates, from);
  const nextOrig = findFirstAtOrAfter(origCandidates, to + 1);
  if (isInsideIndentedPre(prevOrig, nextOrig, to, sourceText)) {
    return {
      prevEl: prevOrig?.element ?? null,
      nextEl: nextOrig?.element ?? null,
      insideCodeBlock: true,
    };
  }

  const prevMod =
    anchorModifiedLine !== null
      ? findLastBefore(modCandidates, anchorModifiedLine)
      : null;
  const nextMod =
    anchorModifiedLine !== null
      ? findFirstAtOrAfter(modCandidates, anchorModifiedLine)
      : null;

  // Pick the tightest bounding pair in actual DOM order so removed blank lines
  // between two removed blocks anchor between them, while pure removed blank
  // lines between two unchanged blocks anchor between those unchanged blocks.
  const nextCandidates = [nextOrig?.element, nextMod?.element].filter(
    (el): el is HTMLElement => Boolean(el),
  );
  let nextEl: HTMLElement | null = null;
  for (const cand of nextCandidates) {
    if (!nextEl || isBeforeInDom(cand, nextEl)) {
      nextEl = cand;
    }
  }

  const prevCandidates = [prevOrig?.element, prevMod?.element].filter(
    (el): el is HTMLElement =>
      el !== undefined && (!nextEl || isBeforeInDom(el, nextEl)),
  );
  let prevEl: HTMLElement | null = null;
  for (const cand of prevCandidates) {
    if (!prevEl || isBeforeInDom(prevEl, cand)) {
      prevEl = cand;
    }
  }

  return { prevEl, nextEl, insideCodeBlock: false };
}
