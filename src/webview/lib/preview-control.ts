import {
  PreviewDiffSide,
  PreviewSelectionMessagePayload,
  PreviewSourceRange,
} from './types';

const REMOVED_DIFF_SELECTOR = '.mpe-diff-removed';
export const SELECTED_BLOCK_CLASS = 'mpe-selected-block';
const SELECTABLE_BLOCK_SELECTOR =
  '[data-source-line], .mpe-diff-removed, .mpe-diff-added, .mpe-diff-modified';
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
 * Note: blank lines in Markdown are block separators and have no rendered HTML
 * element, so a range falling purely on blank lines snaps to the nearest
 * rendered block (the preceding block when one exists, otherwise the earliest
 * block).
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
