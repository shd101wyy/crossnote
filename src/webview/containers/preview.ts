import CryptoJS, { SHA256 } from 'crypto-js';
import { escape } from 'html-escaper';
import $ from 'jquery';
import JSON5 from 'json5';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useContextMenu } from 'react-contexify';
import { createContainer } from 'unstated-next';
import type { SecurityPolicy } from '../../lib/security-policy';
import { Backlink, WebviewConfig } from '../../notebook';
import { classifyAnchorClick } from '../lib/anchor-routing';
import { setLocale } from '../lib/i18n';
import { mermaidErrorHtml, renderMermaidDiagram } from '../lib/mermaid';
import { renderPeleDiagrams } from '../lib/pele';
import { applyColorSchemeToPictures } from '../lib/picture-color-scheme';
import {
  BLANK_LINE_INDICATOR_CLASS,
  BlankLineDiffKind,
  classifyBlankLineSelection,
  clearSelectedBlockFrames,
  createDomRangeForElements,
  findBlankLineAnchorElements,
  findElementsForLineRange,
  isInsidePreviewContent,
  isRectInViewport,
  isRemovedDiffRange,
  resolvePreviewSelection,
  selectDomRange,
  syncSelectedBlockFrames,
} from '../lib/preview-control';
import { createHtmlSanitizer, sanitizeHtml } from '../lib/sanitize';
import {
  buildDomTextIndex,
  buildSourceTextIndex,
  domOffsetAt,
  domOffsetAtBoundary,
  DomTextIndex,
  findCorrespondingOffsets,
  SourceTextIndex,
  sourceOffsetAt,
  sourceOffsetOfLine,
  sourceRangeToOffsets,
} from '../lib/source-text-map';
import {
  ExternalSelectionRequest,
  PreviewDiffSide,
  PreviewSelectionMessagePayload,
  PreviewSourcePosition,
  PreviewSourceRange,
} from '../lib/types';
import {
  isBackgroundColorLight,
  readLocalStorage,
  readSessionStorage,
  writeLocalStorage,
  writeSessionStorage,
} from '../lib/utility';

window['jQuery'] = $;
window['$'] = $;
const showSidebarTocStorageKey = 'crossnote.showSidebarToc';

/**
 * MathJax is loaded with `<script defer>`, so the preview bundle can run
 * (and the first `updateHtml` can arrive) while `window.MathJax` is still
 * only the config object. Calling `typesetClear` then throws
 * `TypeError: window.MathJax.typesetClear is not a function`, which
 * `initEvents` swallows, leaving raw `$…$` as a finished preview (#569).
 *
 * Wait until MathJax is actually ready, but fail open after a bounded wait
 * so a blocked CDN cannot freeze later edits (#572). Delayed-but-successful
 * loads still typeset the first preview (the #570 wait). A load that
 * finishes after the bound typesets the visible preview in place.
 */
function isMathJaxReady(): boolean {
  const mathJax = window.MathJax;
  return (
    typeof mathJax?.typesetClear === 'function' &&
    typeof mathJax.texReset === 'function' &&
    typeof mathJax.typesetPromise === 'function' &&
    typeof mathJax.startup?.promise?.then === 'function'
  );
}

/** Fail open so a blocked MathJax CDN cannot freeze later edits (#572). */
const MATHJAX_READY_TIMEOUT_MS = 4000;

let mathJaxWait: Promise<void> | undefined;

/**
 * The visible preview element, set by the container so a MathJax that
 * arrives after the fail-open timeout can typeset what is already on
 * screen (`previewElement.current`) without waiting for another edit.
 */
let previewElementRef: { current: HTMLDivElement | null } | undefined;

function typesetVisiblePreviewInPlace() {
  const preview = previewElementRef?.current;
  if (!preview || !isMathJaxReady()) {
    return;
  }
  // Clear MathJax's internal list of typeset items and reset equation
  // numbering, same sequence as renderMathJax. Don't pass the element
  // to typesetClear.
  window['MathJax'].typesetClear();
  window['MathJax'].texReset();
  void window['MathJax'].typesetPromise([preview]).catch((error: unknown) => {
    console.error(error);
  });
}

function waitForMathJaxReady(): Promise<void> {
  if (isMathJaxReady()) {
    return window.MathJax.startup.promise;
  }
  mathJaxWait ??= new Promise((resolve, reject) => {
    let waitSettled = false;
    let readyHandled = false;

    const settleWait = (finish: () => void) => {
      if (waitSettled) {
        return;
      }
      waitSettled = true;
      finish();
    };

    const timeoutId = window.setTimeout(() => {
      settleWait(() =>
        reject(
          new Error(
            `MathJax did not become ready within ${MATHJAX_READY_TIMEOUT_MS}ms`,
          ),
        ),
      );
    }, MATHJAX_READY_TIMEOUT_MS);

    const onReady = () => {
      if (readyHandled) {
        return;
      }
      readyHandled = true;
      window.clearTimeout(timeoutId);
      if (waitSettled) {
        typesetVisiblePreviewInPlace();
      } else {
        settleWait(() => resolve());
      }
    };

    const onFail = (error: unknown) => {
      if (readyHandled) {
        return;
      }
      readyHandled = true;
      window.clearTimeout(timeoutId);
      settleWait(() => reject(error));
    };

    const poll = () => {
      // Keep polling after the fail-open timeout so a slow CDN still
      // typesets the preview that is already on screen (#569 / #572).
      if (readyHandled) {
        return;
      }
      if (isMathJaxReady()) {
        window.MathJax.startup.promise.then(onReady, onFail);
        return;
      }
      window.setTimeout(poll, 50);
    };

    poll();
  });
  return mathJaxWait;
}

function getWindowScrollTop() {
  return document.documentElement.scrollTop || 0;
}

function setWindowScrollTop(scrollTop: number) {
  document.documentElement.scrollTop = scrollTop;
}

function getWindowHeight() {
  return window.innerHeight;
}

/** Whether a CSS `zoom` scales what `getBoundingClientRect()` reports. */
let rectanglesFollowZoom: boolean | undefined;

/**
 * Screen pixels in a pixel of a rectangle of the preview.
 *
 * The preview is zoomed by a CSS `zoom` on `<body>`. From Chromium 128 on a
 * rectangle is in screen pixels, which the window scrolls in. Before, the
 * zoom scales the preview but not its rectangles: a pixel of a rectangle is
 * the zoom in screen pixels (vscode-markdown-preview-enhanced#2455). Which
 * of the two the engine does is measured, not assumed.
 */
function screenPixelsPerRectPixel(): number {
  if (rectanglesFollowZoom === undefined) {
    const plain = document.createElement('div');
    plain.style.cssText =
      'position:absolute;top:0;left:0;width:10px;height:10px;visibility:hidden';
    const zoomed = plain.cloneNode() as HTMLElement;
    zoomed.style.zoom = '2';
    document.body.append(plain, zoomed);
    // Nothing is laid out where the preview is not displayed, as in a frame
    // hidden with `display: none`: there is nothing to measure from, and it
    // is measured from the next position that is asked for.
    const plainWidth = plain.getBoundingClientRect().width;
    if (plainWidth > 0) {
      rectanglesFollowZoom =
        zoomed.getBoundingClientRect().width > plainWidth * 1.5;
    }
    plain.remove();
    zoomed.remove();
  }
  return rectanglesFollowZoom ? 1 : parseFloat(document.body.style.zoom) || 1;
}

/** Screen pixels in a length or position a rectangle of the preview reports. */
function inScreenPixels(rectPixels: number): number {
  return rectPixels * screenPixelsPerRectPixel();
}

/**
 * Document y, in the pixels the window scrolls in, of a y from the top of
 * the window as a rectangle reports it.
 *
 * Positions come from rectangles: `offsetTop` and `scrollHeight` of the
 * blocks are not scaled by the zoom.
 */
function getDocumentY(y: number): number {
  return inScreenPixels(y) + getWindowScrollTop();
}

const BlockElements = {
  P: 1,
  H1: 1,
  H2: 1,
  H3: 1,
  H4: 1,
  H5: 1,
  H6: 1,
  OL: 1,
  UL: 1,
  PRE: 1,
  BLOCKQUOTE: 1,
  HR: 1,
  TABLE: 1,
  FIGURE: 1,
  DIV: 1,
};

function isBlockElement(tagName: string) {
  return tagName in BlockElements;
}

/**
 * Clicks on these keep their own behavior and never reveal the source.
 */
const INTERACTIVE_ELEMENTS =
  'a, button, input, select, textarea, label, summary, [role="button"], [contenteditable="true"], .run-btn, .run-all-btn, .monaco-editor';

/**
 * Selector matching removed (`original`-side) diff subtrees whose controls and
 * click-to-reveal behavior must remain inert.
 */
const REMOVED_DIFF_SELECTOR = '.mpe-diff-removed';

/**
 * The text node and offset under a viewport point.
 */
function caretAtPoint(
  x: number,
  y: number,
): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    return position
      ? { node: position.offsetNode, offset: position.offset }
      : null;
  }
  if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    return range
      ? { node: range.startContainer, offset: range.startOffset }
      : null;
  }
  return null;
}

interface SidebarReadingAnchor {
  node: Node;
  range?: Range;
}

function getSidebarAnchorRect(anchor: SidebarReadingAnchor) {
  if (anchor.range) {
    return anchor.range.startContainer === anchor.node
      ? anchor.range.getBoundingClientRect()
      : null;
  }
  return (anchor.node as Element).getBoundingClientRect();
}

function findSidebarReadingAnchor(
  preview: HTMLElement,
): SidebarReadingAnchor | null {
  const { left, width } = preview.getBoundingClientRect();
  const xs = [0.15, 0.3, 0.5].map((ratio) =>
    inScreenPixels(left + width * ratio),
  );
  let fallback: SidebarReadingAnchor | null = null;
  const height = getWindowHeight();
  for (let y = 1; y < height; y += 4) {
    // Prefer text near the top, but preserve an earlier visible element
    // (such as an image) before searching farther down past blank space.
    if (y >= 96 && fallback) {
      return fallback;
    }
    for (const x of xs) {
      const element = document.elementFromPoint(x, y);
      if (!element || element === preview || !preview.contains(element)) {
        continue;
      }
      fallback ??= { node: element };
      const caret = caretAtPoint(x, y);
      if (
        caret?.node.nodeType !== Node.TEXT_NODE ||
        !element.contains(caret.node)
      ) {
        continue;
      }
      const text = caret.node as Text;
      const offset = Math.min(caret.offset, text.length - 1);
      if (offset < 0) {
        continue;
      }
      const range = document.createRange();
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      const rect = range.getBoundingClientRect();
      if (
        rect.height &&
        inScreenPixels(rect.bottom) > 0 &&
        inScreenPixels(rect.top) <= y &&
        inScreenPixels(rect.bottom) >= y
      ) {
        return { node: text, range };
      }
    }
  }
  return fallback;
}

interface SourceRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

const SELECTION_HIGHLIGHT = 'crossnote-source-selection';

function buildSelectionEmitKey(
  payload: PreviewSelectionMessagePayload,
): string {
  const text = payload.selectedText;
  const textSig =
    text.length <= 128
      ? text
      : `${text.length}:${text.slice(0, 64)}:${text.slice(-64)}`;
  return `${payload.diffSide}:${payload.range?.start.line ?? ''}:${
    payload.range?.start.character ?? ''
  }:${payload.range?.end.line ?? ''}:${
    payload.range?.end.character ?? ''
  }:${textSig}`;
}

/**
 * The CSS Custom Highlight API, which paints ranges without touching the DOM.
 */
function getHighlightApi() {
  const registry = (
    window.CSS as unknown as {
      highlights?: {
        set(name: string, highlight: unknown): void;
        delete(name: string): void;
      };
    }
  )?.highlights;
  const Highlight = (
    window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
  ).Highlight;
  return registry && Highlight ? { registry, Highlight } : null;
}

function isSourcePosition(value: unknown): value is SourceRange['start'] {
  const position = value as SourceRange['start'] | null;
  return (
    !!position &&
    Number.isFinite(position.line) &&
    Number.isFinite(position.character)
  );
}

/**
 * Viewport rect of the `k`th visible character, or null when it is hidden.
 */
function getCharRect(index: DomTextIndex, k: number): DOMRect | null {
  const node = index.nodes[index.nodeIndices[k]];
  if (!node || !node.isConnected) {
    return null;
  }
  const range = document.createRange();
  const offset = index.offsets[k];
  range.setStart(node, offset);
  range.setEnd(node, Math.min(offset + 1, node.data.length));
  const rect = range.getBoundingClientRect();
  return rect.width || rect.height ? rect : null;
}

/** An element of the preview that names a source line. */
interface SourceLineBlock {
  element: Element;
  /** The source line the element names, counted from 0. */
  line: number;
}

/** A `SourceLineBlock`, with where its text starts in the preview and in the source. */
interface TextStartsOfBlock extends SourceLineBlock {
  /** Offset of the block's first visible character in the preview's text. */
  start: number;
  /** Offset of the first visible character at or after the block's line in the source's text. */
  lineStart: number;
}

/**
 * Zero-based line number
 * @param element
 * @returns
 */
function getDataSourceLine(element: HTMLElement | Element) {
  const dataLine = element.getAttribute('data-source-line');
  if (!dataLine) {
    return null;
  }
  const parsed = parseInt(dataLine, 10);
  if (isNaN(parsed)) {
    return null;
  } else {
    return parsed - 1;
  }
}

/** The column of `[` a checkbox names, when it names one. */
function getCheckboxOffset(element: HTMLElement): number | undefined {
  const offset = element.getAttribute('data-checkbox-offset');
  return offset !== null && /^\d+$/.test(offset) ? Number(offset) : undefined;
}

/** The first thing an element shows: an element, or text that is not blank. */
function firstShown(element: Element): ChildNode | null {
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === Node.ELEMENT_NODE || node.textContent?.trim()) {
      return node;
    }
  }
  return null;
}

interface SlideData {
  line: number;
  h: number;
  v: number;
  offset: number;
}

interface ActiveBlankLineSelection {
  startLine: number;
  endLine: number;
  diffSide: PreviewDiffSide;
  kind: BlankLineDiffKind;
  label: string;
  anchorModifiedLine: number | null;
}

const PreviewContainer = createContainer(() => {
  /**
   * Source URI of the current note
   */
  const sourceUri = useRef<string | undefined>(undefined);
  /**
   * Source scheme
   */
  const sourceScheme = useRef<string>('file');
  /**
   * TextEditor cursor current line position
   */
  const cursorLine = useRef<number>(-1);
  /**
   * TextEditor total buffer line count
   */
  const totalLineCount = useRef<number>(0);
  /**
   * Used to delay preview scroll
   */
  const previewScrollDelay = useRef<number>(0);
  const scrollMap = useRef<number[] | null>(null);
  /**
   * Visible-text indexes for matching source positions to preview positions.
   * The DOM one is dropped whenever the preview content changes.
   */
  const markdownRef = useRef<string>('');
  const originalMarkdownRef = useRef<string | undefined>(undefined);
  const activeBlankSelectionRef = useRef<ActiveBlankLineSelection | null>(null);
  const blankLineIndicatorRef = useRef<HTMLDivElement | null>(null);
  const priorBlankSelectionBeforeUpdateRef =
    useRef<ActiveBlankLineSelection | null>(null);
  const sourceTextIndex = useRef<{
    markdown: string;
    index: SourceTextIndex;
  } | null>(null);
  const domTextIndex = useRef<DomTextIndex | null>(null);
  /** The elements of the preview that name a source line, with the text index they were read for. */
  const sourceLineBlocks = useRef<{
    text: DomTextIndex;
    blocks: SourceLineBlock[];
  } | null>(null);
  /**
   * Last editor position the preview was synced to, as `line:character:ratio`.
   */
  const lastSyncedPosition = useRef<string>('');
  const pointerDownPosition = useRef<{ x: number; y: number } | null>(null);
  /**
   * The editor selection highlighted in the preview, and the last preview
   * selection sent to the editor (as `startLine:startCharacter:…`).
   */
  const sourceSelection = useRef<SourceRange | null>(null);
  const lastSentPreviewSelection = useRef<string>('');
  const lastEmittedSelectionKey = useRef<string>('');
  const lastProgrammaticSelectionKey = useRef<string>('');
  const programmaticOriginalEndLine = useRef<number | null>(null);
  const pendingExternalReveal = useRef<ExternalSelectionRequest | null>(null);
  const priorSelectionBeforeUpdateRef =
    useRef<PreviewSelectionMessagePayload | null>(null);
  const lastReportedFocus = useRef<boolean | null>(null);
  const inFlightHtmlUpdatesRef = useRef<number>(0);
  const frameSyncRaf = useRef<number | null>(null);
  const previewSelectionTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const wavedromCache = useRef<Record<string, string>>({});
  const mermaidCache = useRef<Record<string, string>>({});
  const scrollTimeout = useRef<NodeJS.Timeout | null>(null);
  const retryCanceledSourceScroll = useRef(false);
  const pendingForcedSourceScroll = useRef<{
    sourceUri?: string;
    line: number;
    topRatio: number;
    character?: number;
  } | null>(null);
  // Where the preview last put the window by a scroll of its own: its scroll
  // animation, or a refresh moving the window with its page. The webview can
  // deliver the scroll event of that write a frame after the guard is gone:
  // an event that finds the window there is the preview's own, while a scroll
  // of the user finds it elsewhere and still wins. A gesture that ends exactly
  // there is taken for the preview's, until the next event.
  const animationScrollTop = useRef<number | null>(null);
  // Ignore programmatic scroll events until the next frame. Renewing the guard
  // cancels the earlier release if another scroll starts before that frame.
  const pendingSidebarScrollTop = useRef<number | null>(null);
  const scrollGuardFrame = useRef<number | null>(null);
  const guardProgrammaticScroll = useCallback(() => {
    if (scrollGuardFrame.current !== null)
      cancelAnimationFrame(scrollGuardFrame.current);
    scrollGuardFrame.current = requestAnimationFrame(() => {
      scrollGuardFrame.current = null;
    });
  }, []);
  /**
   * Note where the preview has left the window by a scroll of its own: an
   * event of that scroll is known for the preview's, also one the webview
   * delivers a frame late.
   */
  const rememberOwnScroll = useCallback(() => {
    const written = getWindowScrollTop();
    animationScrollTop.current = written;
    if (pendingSidebarScrollTop.current !== null) {
      pendingSidebarScrollTop.current = written;
    }
  }, []);
  // Counted up by every scroll of the user the preview has seen. A refresh
  // remembers the count when it begins: its own scrolls are kept from the
  // editor only while the count is the same when it puts the window back.
  const userScrolls = useRef(0);
  const sidebarReadingAnchor = useRef<{
    anchor: SidebarReadingAnchor;
    scrollTop: number;
    width: number;
    height: number;
  } | null>(null);
  // const refreshingTimeout = useRef<NodeJS.Timeout | null>(null);
  const isLoadingPreviewRef = useRef<boolean>(true);
  /**
   * Bumped at the start of each `initEvents`. Two refreshes can be waiting
   * for the same MathJax at once; when it becomes ready the older one would
   * copy the hidden element and clear it before the newer one copies, and
   * the newer one would then show an empty preview. The counter stops the
   * older one before it copies.
   */
  const initEventsGeneration = useRef(0);
  /**
   * Track the slide line number, and (h, v) indices
   */
  const slidesData = useRef<SlideData[]>([]);
  const highlightElementLines = useRef<number[]>([]);
  const highlightElementToLinesMap = useRef<
    Map<HTMLElement | Element, number[]>
  >(new Map());
  /**
   * Current slide offset
   */
  const currentSlideOffset = useRef<number>(-1);
  const previewElement = useRef<HTMLDivElement>(null);
  previewElementRef = previewElement;
  const hiddenPreviewElement = useRef<HTMLDivElement>(null);
  const sidebarTocElement = useRef<HTMLDivElement>(null);
  const backlinksElement = useRef<HTMLDivElement>(null);
  const backlinksSha = useRef<string>(SHA256(JSON.stringify([])).toString());
  const [showImageHelper, setShowImageHelper] = useState<boolean>(false);
  // Whether the user wants the sidebar TOC. A presentation never shows it,
  // whatever is saved: see `showSidebarToc` below.
  const [showSidebarTocPreference, setShowSidebarToc] = useState<boolean>(
    () => readLocalStorage(showSidebarTocStorageKey) === '1',
  );

  const [sidebarTocHtml, setSidebarTocHtml] = useState<string>('');
  const [showBacklinks, setShowBacklinks] = useState<boolean>(false);
  const [isRefreshingPreview, setIsRefreshingPreview] =
    useState<boolean>(false);
  const [isLoadingPreview, setIsLoadingPreview] = useState<boolean>(true);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [isMouseOverPreview, setIsMouseOverPreview] = useState<boolean>(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const isMobile = useMemo(() => {
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
      navigator.userAgent,
    );
  }, []);
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [isLoadingBacklinks, setIsLoadingBacklinks] = useState<boolean>(false);
  const [highlightElement, setHighlightElement] = useState<HTMLElement | null>(
    null,
  );
  const [markdown, setMarkdown] = useState<string>('');
  const [highlightElementBeingEdited, setHighlightElementBeingEdited] =
    useState<HTMLElement | null>(null);
  const [markdownEditorExpanded, setMarkdownEditorExpanded] =
    useState<boolean>(false);
  // Transient in-preview notice (e.g. why an action is unavailable).
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const isPresentationMode = useMemo(() => {
    return document.body.hasAttribute('data-presentation-mode');
  }, []);
  // A presentation has no outline, and its top-bar button is the overview
  // toggle there: shown, the sidebar would only cover the right part of every
  // slide. The saved preference is kept for the documents shown next.
  const showSidebarToc = showSidebarTocPreference && !isPresentationMode;
  const isVSCodeWebExtension = useMemo(() => {
    return document.body.classList.contains('vscode-web-extension');
  }, []);
  const vscodeApi = useMemo(() => {
    // acquireVsCodeApi is injected by VS Code into the webview global scope.
    // We use a typed cast to avoid the ts(7017) implicit-any error that occurs
    // when accessing properties directly on globalThis without an index signature.
    const acquire = (
      window as Window & {
        acquireVsCodeApi?: () => { postMessage(message: unknown): void };
      }
    ).acquireVsCodeApi;
    return acquire ? acquire() : null;
  }, []);
  const config = useMemo(() => {
    return JSON.parse(
      document.getElementById('crossnote-data')?.getAttribute('data-config') ??
        '{}',
    ) as WebviewConfig;
  }, []);
  const { sanitizePreviewHtml, additionalLinkSchemes } = useMemo(() => {
    const policy: SecurityPolicy = JSON.parse(
      document
        .getElementById('crossnote-data')
        ?.getAttribute('data-security-policy') ?? '{}',
    );
    return {
      sanitizePreviewHtml: createHtmlSanitizer(policy),
      additionalLinkSchemes: policy.additionalLinkSchemes,
    };
  }, []);
  // Localize the webview UI before the first render reads any string.
  // The container initializer runs once per webview load, so this is a
  // one-time setup, not a per-render effect.
  setLocale(config.locale);
  const isVSCode = useMemo(() => {
    return !!config.isVSCode;
  }, [config]);
  // Read-only standalone wiki: there is no file behind the preview and no
  // host to write to, so every mutating action is disabled.
  const isWiki = useMemo(() => {
    return !!config.isWiki;
  }, [config]);
  const enablePreviewZenMode = useMemo(() => {
    return !!config.enablePreviewZenMode;
  }, [config]);
  // v2 translation: read from <meta data-config> (host sets it via initPreview).
  // Survives webview reloads, unlike useState which resets on HTML swap.
  const isShowingTranslation = useMemo(() => {
    return !!config.isShowingTranslation;
  }, [config]);
  const contextMenuId = useMemo(() => {
    return 'crossnote-context-menu';
  }, []);
  const { show } = useContextMenu({
    id: contextMenuId,
  });
  // vscode-mpe#2356: when the custom context menu is disabled, let
  // right-clicks fall through to the browser's native menu (copy/paste
  // etc.) instead of showing ours.
  const showContextMenu = useCallback(
    (params: Parameters<typeof show>[0]) => {
      if (config.enablePreviewContextMenu === false) {
        return;
      }
      show(params);
    },
    [config.enablePreviewContextMenu, show],
  );

  const postMessage = useCallback(
    (command: string, args: unknown[] = []) => {
      // console.log('! postMessage, ', command, args, !!vscodeApi);
      if (vscodeApi) {
        vscodeApi.postMessage({
          command,
          args,
        });
      } else {
        window.parent.postMessage(
          {
            command,
            args,
          },
          'file://',
        );
      }
    },
    [vscodeApi],
  );

  const clickSidebarTocButton = useCallback(() => {
    if (isPresentationMode) {
      return window['Reveal'].toggleOverview();
    } else {
      setShowSidebarToc((x) => !x);
    }
  }, [isPresentationMode]);

  const escPressed = useCallback(
    (event?: Event) => {
      event?.preventDefault();
      event?.stopPropagation();
      if (isVSCode) {
        if (!isPresentationMode) {
          clickSidebarTocButton();
        }
      } else {
        if (showImageHelper) {
          setShowImageHelper(false);
        } else {
          clickSidebarTocButton();
        }
      }
    },
    [clickSidebarTocButton, isPresentationMode, isVSCode, showImageHelper],
  );

  const buildScrollMap = useCallback(() => {
    if (scrollMap.current) {
      return scrollMap.current;
    }
    if (!totalLineCount.current || !previewElement.current) {
      return null;
    }
    const newScrollMap: number[] = Array(
      Math.max(totalLineCount.current, 0),
    ).fill(-1);
    const nonEmptyList: number[] = [];
    const addedLines = new Set<number>();

    nonEmptyList.push(0);
    newScrollMap[0] = 0;

    // write down the document y of element that has 'data-source-line' property to scrollMap
    const lineElements =
      previewElement.current.querySelectorAll('[data-source-line]');
    const previewRect = previewElement.current.getBoundingClientRect();

    for (let i = 0; i < lineElements.length; i++) {
      const el = lineElements[i] as HTMLElement;
      if (!isBlockElement(el.tagName)) {
        continue;
      }

      const t = getDataSourceLine(el);
      if (!t || addedLines.has(t)) {
        continue;
      }
      addedLines.add(t);

      // this is for ignoring footnote scroll match
      if (t < nonEmptyList[nonEmptyList.length - 1]) {
        el.removeAttribute('data-source-line');
      } else {
        const rect = el.getBoundingClientRect();
        // An element that takes no space, as one with `display: none`, has
        // no position.
        if (!rect.width && !rect.height) {
          continue;
        }
        nonEmptyList.push(t);
        newScrollMap[t] = Math.round(getDocumentY(rect.top));
      }
    }

    nonEmptyList.push(totalLineCount.current);
    newScrollMap.push(getDocumentY(previewRect.bottom));

    let pos = 0;
    for (let i = 0; i < totalLineCount.current; i++) {
      if (newScrollMap[i] !== -1) {
        pos++;
        continue;
      }

      const a = nonEmptyList[pos - 1];
      const b = nonEmptyList[pos];
      newScrollMap[i] = Math.round(
        (newScrollMap[b] * (i - a) + newScrollMap[a] * (b - i)) / (b - a),
      );
    }

    scrollMap.current = newScrollMap;
    return newScrollMap; // scrollMap's length == screenLineCount (vscode can't get screenLineCount... sad)
  }, []);

  const getSourceTextIndex = useCallback(() => {
    const markdown = markdownRef.current;
    if (sourceTextIndex.current?.markdown !== markdown) {
      sourceTextIndex.current = {
        markdown,
        index: buildSourceTextIndex(markdown),
      };
    }
    return sourceTextIndex.current.index;
  }, []);

  const getDomTextIndex = useCallback(() => {
    if (!domTextIndex.current && previewElement.current) {
      domTextIndex.current = buildDomTextIndex(previewElement.current);
    }
    return domTextIndex.current;
  }, []);

  /**
   * The line the block-level scroll map puts at a viewport height.
   */
  const getLineAtHeight = useCallback(
    (y: number) => {
      const map = buildScrollMap();
      if (!map) {
        return 0;
      }
      const target = getDocumentY(y);
      let lo = 0;
      let hi = map.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if (map[mid] <= target) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      return lo;
    },
    [buildScrollMap],
  );

  /**
   * The elements of the preview that name a source line, in document order,
   * from the list item and the row of a table to the paragraph, each with the
   * line it names. Each has as its first text the first text the engine
   * renders for its line. Read again whenever the text of the preview is,
   * which is whenever its content changes — after `buildScrollMap`, which
   * takes the source line off the elements that are out of their order, as
   * the notes of footnotes are.
   */
  const getSourceLineBlocks = useCallback((): SourceLineBlock[] => {
    const preview = previewElement.current;
    const dom = getDomTextIndex();
    if (!preview || !dom) {
      return [];
    }
    if (sourceLineBlocks.current?.text !== dom) {
      buildScrollMap();
      const blocks: SourceLineBlock[] = [];
      for (const element of preview.querySelectorAll('[data-source-line]')) {
        const line = getDataSourceLine(element);
        if (line !== null) {
          blocks.push({ element, line });
        }
      }
      sourceLineBlocks.current = { text: dom, blocks };
    }
    return sourceLineBlocks.current.blocks;
  }, [buildScrollMap, getDomTextIndex]);

  /**
   * The innermost of the elements around a character of the preview that
   * name a source line, with the line it names, or null when there is none.
   * The innermost is the one that has the character's text where it is
   * written: in a list, the item and not the list.
   */
  const getBlockAround = useCallback((element: Element | null) => {
    for (let at = element; at; at = at.parentElement) {
      const line = getDataSourceLine(at);
      if (line !== null) {
        return { element: at, line };
      }
    }
    return null;
  }, []);

  /**
   * `block`, with where its text starts in the preview and in the source, or
   * null when no visible text of the source follows its line. The source's
   * text is taken from the first visible character at or after the line, as
   * the preview's is: the line a block names can show none, as the fence of
   * a code block.
   */
  const getTextStartsOfBlock = useCallback(
    (block: SourceLineBlock): TextStartsOfBlock | null => {
      const preview = previewElement.current;
      const dom = getDomTextIndex();
      const lineStart = sourceOffsetOfLine(getSourceTextIndex(), block.line);
      if (!preview || !dom || lineStart < 0) {
        return null;
      }
      return {
        ...block,
        start: domOffsetAtBoundary(dom, preview, block.element, 0),
        lineStart,
      };
    },
    [getDomTextIndex, getSourceTextIndex],
  );

  /**
   * The elements of the preview that the source line `line` (counted from 0)
   * is between: the last one that names that line or one before it, and the
   * first one after it that names a later line. The first is where the text
   * of the line is counted from: it names the line, or has the line in its
   * middle, as a paragraph written across several lines has, or comes before
   * a block that names no line, as one of raw HTML is. Either is null when
   * there is none.
   */
  const getBlocksAroundLine = useCallback(
    (line: number) => {
      const around: {
        previous: SourceLineBlock | null;
        next: SourceLineBlock | null;
      } = { previous: null, next: null };
      for (const block of getSourceLineBlocks()) {
        if (block.line > line) {
          around.next ??= block;
        } else if (!around.previous || block.line >= around.previous.line) {
          around.previous = block;
        }
      }
      return around;
    },
    [getSourceLineBlocks],
  );

  /**
   * The preview character matching the source text character `offset`, and
   * its document y, or null when the text around it can't be found. The
   * text is looked for from the element that names the source line of
   * `offset`, or the one before it, to the first one after it: as far into
   * the text of that element as `offset` is into the source from the line
   * the element names, and of several matches there, the one nearest to that
   * place. The text of the line is rendered in that range and nowhere else:
   * a block that names no line lies between the two elements, and the text
   * of an element that renders longer or shorter than it is written, as one
   * with an address in angle brackets or a formula does, is nearer to that
   * place inside the range than a copy outside it. When no element comes
   * before the line, or the text is not found in the range, the match nearest
   * to where the block-level scroll map expects the line is taken.
   */
  const matchSourceOffsetInPreview = useCallback(
    (offset: number) => {
      const preview = previewElement.current;
      const source = getSourceTextIndex();
      const dom = getDomTextIndex();
      if (
        !preview ||
        offset < 0 ||
        offset >= source.text.length ||
        !dom ||
        !dom.text.length
      ) {
        return null;
      }
      const map = buildScrollMap();
      const line = source.lines[offset];
      const { previous, next } = getBlocksAroundLine(line);
      const from = previous ? getTextStartsOfBlock(previous) : null;
      // With no element before the line, the text is looked for from the
      // start of the preview's text.
      const expected = from ? from.start + (offset - from.lineStart) : 0;
      const matches: Array<{ k: number; y: number }> = [];
      for (const candidate of findCorrespondingOffsets(
        source.text,
        offset,
        dom.text,
        expected,
      )) {
        const k = Math.min(candidate, dom.text.length - 1);
        const rect = getCharRect(dom, k);
        if (rect) {
          matches.push({ k, y: getDocumentY(rect.top + rect.height / 2) });
        }
      }
      if (from) {
        const until = next
          ? domOffsetAtBoundary(dom, preview, next.element, 0)
          : dom.text.length;
        const between = matches.filter(
          (match) => from.start <= match.k && match.k < until,
        );
        if (between.length) {
          return between.reduce((best, match) =>
            Math.abs(match.k - expected) < Math.abs(best.k - expected)
              ? match
              : best,
          );
        }
      }
      const expectedY = map && line < map.length ? map[line] : null;
      let best: { k: number; y: number } | null = null;
      let bestDistance = Infinity;
      for (const match of matches) {
        const distance = expectedY === null ? 0 : Math.abs(match.y - expectedY);
        if (distance < bestDistance) {
          best = match;
          bestDistance = distance;
        }
      }
      // A match screens away from where the line should be is a repeated
      // phrase, not this line.
      if (
        !best ||
        (expectedY !== null && bestDistance > getWindowHeight() * 3)
      ) {
        return null;
      }
      return best;
    },
    [
      buildScrollMap,
      getBlocksAroundLine,
      getDomTextIndex,
      getSourceTextIndex,
      getTextStartsOfBlock,
    ],
  );

  /**
   * The source text character matching the preview character `k`, or null
   * when the text around it can't be found. The text is looked for as far
   * into the text of the source of the block around `k` as `k` is into the
   * block: of several matches, the nearest to that place among the ones on
   * the lines of the block, which end where the next block outside it
   * starts. Else the text is looked for near the line the block-level scroll
   * map puts at the height of `k`, and the match nearest to that line is
   * taken.
   */
  const matchPreviewOffsetInSource = useCallback(
    (k: number) => {
      const dom = getDomTextIndex();
      if (!dom || k < 0 || k >= dom.text.length) {
        return null;
      }
      const source = getSourceTextIndex();
      const blocks = getSourceLineBlocks();
      const block = getBlockAround(
        dom.nodes[dom.nodeIndices[k]].parentElement ?? null,
      );
      const starts = block ? getTextStartsOfBlock(block) : null;
      // With no element around the character, the text is looked for from
      // the start of the source's text.
      const expected = starts ? starts.lineStart + (k - starts.start) : 0;
      let candidates = findCorrespondingOffsets(
        dom.text,
        k,
        source.text,
        expected,
      );
      if (!candidates.length) {
        return null;
      }
      const last = source.text.length - 1;
      if (starts) {
        // The lines of the block end where the next block outside it starts.
        const index = blocks.findIndex(
          (candidate) => candidate.element === starts.element,
        );
        let lastLine: number | null = null;
        for (let i = index + 1; i < blocks.length; i++) {
          if (!starts.element.contains(blocks[i].element)) {
            lastLine = blocks[i].line;
            break;
          }
        }
        const inside = candidates.filter(
          (candidate) =>
            candidate >= starts.lineStart &&
            (lastLine === null ||
              source.lines[Math.min(candidate, last)] < lastLine),
        );
        if (inside.length) {
          return inside.reduce((best, candidate) =>
            Math.abs(candidate - expected) < Math.abs(best - expected)
              ? candidate
              : best,
          );
        }
      }
      // No block around the character, or none of its lines has the text:
      // the line of the scroll map says where to look.
      const rect = getCharRect(dom, k);
      const expectedLine = rect
        ? getLineAtHeight(rect.top + rect.height / 2)
        : 0;
      // The matches nearest to the first visible text at or after that
      // line: the scroll map puts a block that names no line between the
      // blocks around it, by its line's share of the way.
      const near = sourceOffsetOfLine(source, expectedLine);
      const nearer =
        near >= 0
          ? findCorrespondingOffsets(dom.text, k, source.text, near)
          : [];
      if (nearer.length) {
        candidates = nearer;
      }
      const distance = (candidate: number) =>
        Math.abs(source.lines[Math.min(candidate, last)] - expectedLine);
      let best = Math.min(candidates[0], last);
      for (const candidate of candidates) {
        if (distance(candidate) < distance(best)) {
          best = Math.min(candidate, last);
        }
      }
      return best;
    },
    [
      getBlockAround,
      getDomTextIndex,
      getLineAtHeight,
      getSourceLineBlocks,
      getSourceTextIndex,
      getTextStartsOfBlock,
    ],
  );

  /**
   * Document y of the preview text matching the editor position, or null
   * when the text around it can't be found.
   */
  const findPreviewYForSourcePosition = useCallback(
    (line: number, character: number) => {
      if (!markdownRef.current) {
        return null;
      }
      const offset = sourceOffsetAt(getSourceTextIndex(), line, character);
      return matchSourceOffsetInPreview(offset)?.y ?? null;
    },
    [getSourceTextIndex, matchSourceOffsetInPreview],
  );

  /**
   * Source position of the preview text under a viewport point, and where
   * that text sits in the viewport (0 = top, 1 = bottom).
   */
  const findSourcePositionAtPoint = useCallback(
    (x: number, y: number) => {
      const caret = caretAtPoint(x, y);
      const dom = getDomTextIndex();
      if (
        !caret ||
        caret.node.nodeType !== Node.TEXT_NODE ||
        !dom ||
        !markdownRef.current
      ) {
        return null;
      }
      const k = domOffsetAt(dom, caret.node, caret.offset);
      const best = matchPreviewOffsetInSource(k);
      if (best === null) {
        return null;
      }
      const source = getSourceTextIndex();
      const rect = getCharRect(dom, k);
      const screenY = rect ? inScreenPixels(rect.top + rect.height / 2) : y;
      return {
        line: source.lines[best],
        character: source.columns[best],
        screenRatio: screenY / getWindowHeight(),
      };
    },
    [getDomTextIndex, getSourceTextIndex, matchPreviewOffsetInSource],
  );

  /**
   * Highlights the preview text of the editor selection. An end whose text
   * can't be found moves inward to the nearest text that can.
   */
  const highlightSourceSelection = useCallback(() => {
    const api = getHighlightApi();
    if (!api) {
      return;
    }
    api.registry.delete(SELECTION_HIGHLIGHT);
    const selection = sourceSelection.current;
    if (!selection || !markdownRef.current) {
      return;
    }
    const offsets = sourceRangeToOffsets(
      getSourceTextIndex(),
      selection.start,
      selection.end,
    );
    if (!offsets) {
      return;
    }
    const [firstOffset, lastOffset] = offsets;
    const STEP = 4;
    const MAX_INWARD = 64;
    let first = null;
    for (
      let s = firstOffset;
      !first && s <= Math.min(lastOffset, firstOffset + MAX_INWARD);
      s += STEP
    ) {
      first = matchSourceOffsetInPreview(s);
    }
    let last = null;
    for (
      let s = lastOffset;
      !last && s >= Math.max(firstOffset, lastOffset - MAX_INWARD);
      s -= STEP
    ) {
      last = matchSourceOffsetInPreview(s);
    }
    const dom = getDomTextIndex();
    if (!first || !last || !dom || last.k < first.k) {
      return;
    }
    const startNode = dom.nodes[dom.nodeIndices[first.k]];
    const endNode = dom.nodes[dom.nodeIndices[last.k]];
    const range = document.createRange();
    range.setStart(startNode, dom.offsets[first.k]);
    range.setEnd(
      endNode,
      Math.min(dom.offsets[last.k] + 1, endNode.data.length),
    );
    api.registry.set(SELECTION_HIGHLIGHT, new api.Highlight(range));
  }, [getDomTextIndex, getSourceTextIndex, matchSourceOffsetInPreview]);

  /**
   * Like findSourcePositionAtPoint, but searches around the height `y` for
   * text, since a single point may fall between paragraphs or table cells.
   */
  const findSourcePositionNearHeight = useCallback(
    (xs: number[], y: number) => {
      for (let dy = 0; dy <= 96; dy += 16) {
        for (const sign of dy ? [-1, 1] : [1]) {
          for (const x of xs) {
            const position = findSourcePositionAtPoint(x, y + sign * dy);
            if (position) {
              return position;
            }
          }
        }
      }
      return null;
    },
    [findSourcePositionAtPoint],
  );

  /**
   * Maps a DOM selection Range inside the modified preview content to a
   * 0-based source range and its first visible DOM character offset using
   * visible-text matching, or `null` when it cannot be matched.
   */
  const mapDomRangeToModifiedSource = useCallback(
    (
      domRange: Range,
    ): { range: PreviewSourceRange; firstDomOffset: number } | null => {
      const element = previewElement.current;
      const dom = getDomTextIndex();
      if (!element || !dom || !markdownRef.current) {
        return null;
      }
      const first = domOffsetAtBoundary(
        dom,
        element,
        domRange.startContainer,
        domRange.startOffset,
      );
      const last =
        domOffsetAtBoundary(
          dom,
          element,
          domRange.endContainer,
          domRange.endOffset,
        ) - 1;
      if (first > last || first >= dom.text.length) {
        return null;
      }
      const start = matchPreviewOffsetInSource(first);
      const end = matchPreviewOffsetInSource(last);
      if (start === null || end === null || end < start) {
        return null;
      }
      const source = getSourceTextIndex();
      return {
        range: {
          start: {
            line: source.lines[start],
            character: source.columns[start],
          },
          end: { line: source.lines[end], character: source.columns[end] + 1 },
        },
        firstDomOffset: first,
      };
    },
    [getDomTextIndex, getSourceTextIndex, matchPreviewOffsetInSource],
  );

  const mapDomRangeToModifiedSourceRange = useCallback(
    (domRange: Range): PreviewSourceRange | null =>
      mapDomRangeToModifiedSource(domRange)?.range ?? null,
    [mapDomRangeToModifiedSource],
  );

  const positionBlankLineIndicator = useCallback((): number | null => {
    const active = activeBlankSelectionRef.current;
    const indicator = blankLineIndicatorRef.current;
    const element = previewElement.current;
    if (!active || !indicator || !element) {
      return null;
    }

    const sourceText =
      active.diffSide === 'original'
        ? originalMarkdownRef.current
        : markdownRef.current;
    const { prevEl, nextEl } = findBlankLineAnchorElements(
      element,
      active.startLine,
      active.endLine,
      active.diffSide,
      active.anchorModifiedLine,
      sourceText,
    );

    const rootRect = element.getBoundingClientRect();
    let gapDocumentY: number;
    if (prevEl && nextEl) {
      const prevBottom = getDocumentY(prevEl.getBoundingClientRect().bottom);
      const nextTop = getDocumentY(nextEl.getBoundingClientRect().top);
      gapDocumentY =
        nextTop >= prevBottom ? (prevBottom + nextTop) / 2 : prevBottom;
    } else if (nextEl) {
      gapDocumentY = Math.max(
        getDocumentY(nextEl.getBoundingClientRect().top) - 10,
        getDocumentY(rootRect.top) + 4,
      );
    } else if (prevEl) {
      gapDocumentY = getDocumentY(prevEl.getBoundingClientRect().bottom) + 10;
    } else {
      gapDocumentY = getDocumentY(rootRect.top) + 16;
    }

    const zoom = parseFloat(document.body.style.zoom) || 1;
    const style = window.getComputedStyle(element);
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padRight = parseFloat(style.paddingRight) || 0;
    const cssTop = gapDocumentY / zoom;
    const cssLeft =
      (inScreenPixels(rootRect.left) + window.scrollX) / zoom + padLeft;
    const cssWidth = Math.max(
      inScreenPixels(rootRect.width) / zoom - padLeft - padRight,
      40,
    );

    indicator.style.top = `${cssTop}px`;
    indicator.style.left = `${cssLeft}px`;
    indicator.style.width = `${cssWidth}px`;
    return gapDocumentY;
  }, []);

  const clearBlankLineIndicator = useCallback(
    (emitEmpty = false) => {
      if (blankLineIndicatorRef.current) {
        blankLineIndicatorRef.current.remove();
        blankLineIndicatorRef.current = null;
      }
      activeBlankSelectionRef.current = null;
      if (
        emitEmpty &&
        config.reportPreviewSelection &&
        lastEmittedSelectionKey.current !== ''
      ) {
        lastEmittedSelectionKey.current = '';
        postMessage('previewSelectionChanged', [
          sourceUri.current,
          { range: null, selectedText: '', diffSide: 'modified' },
        ]);
      }
    },
    [config.reportPreviewSelection, postMessage],
  );

  const showBlankLineIndicator = useCallback(
    (selection: ActiveBlankLineSelection): number | null => {
      activeBlankSelectionRef.current = selection;
      let indicator = blankLineIndicatorRef.current;
      if (!indicator || !indicator.isConnected) {
        indicator = document.createElement('div');
        indicator.className = BLANK_LINE_INDICATOR_CLASS;
        indicator.setAttribute('aria-hidden', 'true');
        document.body.appendChild(indicator);
        blankLineIndicatorRef.current = indicator;
      }
      indicator.setAttribute('data-kind', selection.kind);
      indicator.setAttribute('data-label', selection.label);
      return positionBlankLineIndicator();
    },
    [positionBlankLineIndicator],
  );

  /**
   * Resolves the target elements for an external reveal request and, when
   * `request.select` is true, applies a native browser DOM `Selection` (or a
   * zero-layout-shift blank-line overlay when targeting unrendered blank lines)
   * and notifies the host immediately without echoing `selectSourceRange` back
   * to the editor.
   */
  const applyExternalSelectionDom = useCallback(
    (request: ExternalSelectionRequest) => {
      const element = previewElement.current;
      if (!element) {
        return {
          primary: null as HTMLElement | null,
          marked: [] as HTMLElement[],
          blankDocumentY: null as number | null,
        };
      }

      if (request.select) {
        const blankInfo = classifyBlankLineSelection(
          originalMarkdownRef.current,
          markdownRef.current,
          request.line,
          request.endLine,
          request.diffSide,
        );
        if (blankInfo) {
          const targetSource =
            request.diffSide === 'original'
              ? originalMarkdownRef.current
              : markdownRef.current;
          const anchors = findBlankLineAnchorElements(
            element,
            request.line,
            request.endLine,
            request.diffSide,
            blankInfo.anchorModifiedLine,
            targetSource,
          );
          if (!anchors.insideCodeBlock) {
            sourceSelection.current = null;
            getHighlightApi()?.registry.delete(SELECTION_HIGHLIGHT);
            if (previewSelectionTimer.current) {
              clearTimeout(previewSelectionTimer.current);
              previewSelectionTimer.current = null;
            }
            if (frameSyncRaf.current !== null) {
              cancelAnimationFrame(frameSyncRaf.current);
              frameSyncRaf.current = null;
            }
            programmaticOriginalEndLine.current = null;
            lastProgrammaticSelectionKey.current = '';
            lastSentPreviewSelection.current = '';
            selectDomRange(null);
            clearSelectedBlockFrames(element);

            const gapDocumentY = showBlankLineIndicator({
              startLine: request.line,
              endLine: request.endLine,
              diffSide: request.diffSide,
              kind: blankInfo.kind,
              label: blankInfo.label,
              anchorModifiedLine: blankInfo.anchorModifiedLine,
            });

            const payload: PreviewSelectionMessagePayload = {
              range: {
                start: { line: request.line, character: 0 },
                end: { line: request.endLine, character: 0 },
              },
              selectedText: '',
              diffSide: request.diffSide,
            };
            const emitKey = buildSelectionEmitKey(payload);
            if (
              config.reportPreviewSelection &&
              lastEmittedSelectionKey.current !== emitKey
            ) {
              lastEmittedSelectionKey.current = emitKey;
              postMessage('previewSelectionChanged', [
                sourceUri.current,
                payload,
              ]);
            }

            return {
              primary: null as HTMLElement | null,
              marked: [] as HTMLElement[],
              blankDocumentY: gapDocumentY,
            };
          }
        }
        clearBlankLineIndicator(false);
      }

      const result = findElementsForLineRange(
        element,
        request.line,
        request.endLine,
        request.diffSide,
      );
      if (!request.select) {
        return { ...result, blankDocumentY: null as number | null };
      }

      sourceSelection.current = null;
      getHighlightApi()?.registry.delete(SELECTION_HIGHLIGHT);

      let domRange: Range | null = null;
      if (
        request.diffSide === 'modified' &&
        typeof request.character === 'number' &&
        typeof request.endCharacter === 'number' &&
        markdownRef.current
      ) {
        const offsets = sourceRangeToOffsets(
          getSourceTextIndex(),
          { line: request.line, character: request.character },
          { line: request.endLine, character: request.endCharacter },
        );
        const dom = getDomTextIndex();
        if (offsets && dom) {
          const first = matchSourceOffsetInPreview(offsets[0]);
          const last = matchSourceOffsetInPreview(offsets[1]);
          if (first && last && last.k >= first.k) {
            const startNode = dom.nodes[dom.nodeIndices[first.k]];
            const endNode = dom.nodes[dom.nodeIndices[last.k]];
            domRange = document.createRange();
            domRange.setStart(startNode, dom.offsets[first.k]);
            domRange.setEnd(
              endNode,
              Math.min(dom.offsets[last.k] + 1, endNode.data.length),
            );
          }
        }
      }

      if (!domRange) {
        domRange = createDomRangeForElements(result.marked);
      }

      if (previewSelectionTimer.current) {
        clearTimeout(previewSelectionTimer.current);
        previewSelectionTimer.current = null;
      }
      if (frameSyncRaf.current !== null) {
        cancelAnimationFrame(frameSyncRaf.current);
        frameSyncRaf.current = null;
      }

      programmaticOriginalEndLine.current =
        request.diffSide === 'original' ? request.endLine : null;

      if (domRange && selectDomRange(domRange)) {
        if (config.enhancedSelectionStyle) {
          syncSelectedBlockFrames(element, window.getSelection());
        }
        const payload = resolvePreviewSelection(
          element,
          window.getSelection(),
          mapDomRangeToModifiedSourceRange,
          programmaticOriginalEndLine.current,
        );
        if (payload) {
          const emitKey = buildSelectionEmitKey(payload);
          lastProgrammaticSelectionKey.current = emitKey;
          if (
            config.reportPreviewSelection &&
            lastEmittedSelectionKey.current !== emitKey
          ) {
            lastEmittedSelectionKey.current = emitKey;
            postMessage('previewSelectionChanged', [
              sourceUri.current,
              payload,
            ]);
          }
        }
      }

      return { ...result, blankDocumentY: null as number | null };
    },
    [
      clearBlankLineIndicator,
      config.enhancedSelectionStyle,
      config.reportPreviewSelection,
      getDomTextIndex,
      getSourceTextIndex,
      mapDomRangeToModifiedSourceRange,
      matchSourceOffsetInPreview,
      postMessage,
      showBlankLineIndicator,
    ],
  );

  const findScrollMapLineAtMiddle = useCallback((): number | null => {
    const scrollMap = buildScrollMap();
    if (!scrollMap) {
      return null;
    }

    const top = getWindowScrollTop() + getWindowHeight() / 2;
    let i = 0;
    let j = scrollMap.length - 1;
    let count = 0;
    let screenRow = -1;
    let mid = 0;

    while (count < 20) {
      if (Math.abs(top - scrollMap[i]) < 20) {
        screenRow = i;
        break;
      } else if (Math.abs(top - scrollMap[j]) < 20) {
        screenRow = j;
        break;
      } else {
        mid = Math.floor((i + j) / 2);
        if (top > scrollMap[mid]) {
          i = mid;
        } else {
          j = mid;
        }
      }
      count++;
    }

    return screenRow === -1 ? mid : screenRow;
  }, [buildScrollMap]);

  /**
   * Source position corresponding to the current preview viewport scroll.
   */
  const getCurrentViewportSourcePosition =
    useCallback((): PreviewSourcePosition | null => {
      if (!previewElement.current) {
        return null;
      }
      if (isPresentationMode) {
        const reveal = window['Reveal'] as unknown as
          | { getIndices?: () => { h?: number; v?: number } }
          | undefined;
        const indices = reveal?.getIndices?.();
        if (indices) {
          const matched = slidesData.current.find(
            (slide) => slide.h === indices.h && slide.v === indices.v,
          );
          if (matched) {
            return { line: matched.line, character: 0, screenRatio: 0 };
          }
        }
        return {
          line: Math.max(cursorLine.current, 0),
          character: 0,
          screenRatio: 0,
        };
      }
      if (getWindowScrollTop() === 0) {
        return { line: 0, character: 0, screenRatio: 0 };
      }

      const { left, width } = previewElement.current.getBoundingClientRect();
      const position = findSourcePositionNearHeight(
        [0.15, 0.3, 0.5].map((ratio) => inScreenPixels(left + width * ratio)),
        getWindowHeight() / 2,
      );
      if (position) {
        return position;
      }

      const line = findScrollMapLineAtMiddle();
      return line === null ? null : { line, character: 0, screenRatio: 0.5 };
    }, [
      findScrollMapLineAtMiddle,
      findSourcePositionNearHeight,
      isPresentationMode,
    ]);

  /**
   * Position to jump to when opening the source editor from this preview:
   * prefers an active text selection only while it is currently visible in the
   * viewport, and otherwise uses the current viewport scroll position.
   */
  const getOpenSourcePosition =
    useCallback((): PreviewSourcePosition | null => {
      const element = previewElement.current;
      if (!element) {
        return null;
      }
      const viewportHeight = getWindowHeight();
      const activeBlank = activeBlankSelectionRef.current;
      const blankIndicator = blankLineIndicatorRef.current;
      if (activeBlank && blankIndicator && blankIndicator.isConnected) {
        const rawRect = blankIndicator.getBoundingClientRect();
        const screenRect = {
          top: inScreenPixels(rawRect.top),
          bottom: inScreenPixels(rawRect.bottom),
          width: inScreenPixels(rawRect.width),
          height: inScreenPixels(rawRect.height),
        };
        if (isRectInViewport(screenRect, viewportHeight)) {
          return {
            line: activeBlank.startLine,
            character: 0,
            endLine: activeBlank.endLine,
            endCharacter: 0,
            diffSide: activeBlank.diffSide,
          };
        }
      }

      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
        const domRange = selection.getRangeAt(0);
        const rawRect = domRange.getBoundingClientRect();
        const screenRect = {
          top: inScreenPixels(rawRect.top),
          bottom: inScreenPixels(rawRect.bottom),
          width: inScreenPixels(rawRect.width),
          height: inScreenPixels(rawRect.height),
        };
        if (isRectInViewport(screenRect, viewportHeight)) {
          const resolved = resolvePreviewSelection(
            element,
            selection,
            mapDomRangeToModifiedSourceRange,
            programmaticOriginalEndLine.current,
          );
          if (resolved?.range) {
            return {
              line: resolved.range.start.line,
              character: resolved.range.start.character,
              endLine: resolved.range.end.line,
              endCharacter: resolved.range.end.character,
              diffSide: resolved.diffSide,
            };
          }
        }
      }

      return getCurrentViewportSourcePosition();
    }, [getCurrentViewportSourcePosition, mapDomRangeToModifiedSourceRange]);

  const previewSyncSource = useCallback(() => {
    if (!previewElement.current) {
      return;
    }

    if (getWindowScrollTop() === 0) {
      return postMessage('revealLine', [sourceUri.current, 0]);
    }

    // Align the editor to the text at the middle of the preview.
    const { left, width } = previewElement.current.getBoundingClientRect();
    const position = findSourcePositionNearHeight(
      [0.15, 0.3, 0.5].map((ratio) => inScreenPixels(left + width * ratio)),
      getWindowHeight() / 2,
    );
    if (position) {
      return postMessage('revealSourcePosition', [
        sourceUri.current,
        position.line,
        position.character,
        position.screenRatio,
        false,
      ]);
    }

    const screenRow = findScrollMapLineAtMiddle();
    if (screenRow === null) {
      return;
    }

    postMessage('revealLine', [sourceUri.current, screenRow]);
  }, [findScrollMapLineAtMiddle, findSourcePositionNearHeight, postMessage]);

  const scrollPreview = useCallback(() => {
    if (!config.scrollSync) {
      return;
    }

    // Skip scroll events that were triggered by our own animation ticks.
    // Programmatic scrolling is guarded before each setWindowScrollTop call and
    // reset via requestAnimationFrame (which fires after scroll events). The
    // webview can deliver such an event a frame later: one that finds the
    // window where the animation put it is known for the animation's too.
    const scrollTop = getWindowScrollTop();
    const sidebarTop = pendingSidebarScrollTop.current;
    pendingSidebarScrollTop.current = null;
    if (
      scrollGuardFrame.current !== null ||
      scrollTop === animationScrollTop.current ||
      sidebarTop === scrollTop
    ) {
      return;
    }
    animationScrollTop.current = null;
    userScrolls.current += 1;

    // Real user scroll: cancel any pending animation so the user wins.
    if (scrollTimeout.current) {
      clearTimeout(scrollTimeout.current);
      scrollTimeout.current = null;
      pendingForcedSourceScroll.current = null;
    }
    previewScrollDelay.current = 0;

    buildScrollMap();
    previewSyncSource();
  }, [buildScrollMap, config.scrollSync, previewSyncSource]);

  const zoomIn = useCallback(() => {
    setZoomLevel((x) => Math.min(x + 0.1, 5));
  }, []);

  const zoomOut = useCallback(() => {
    setZoomLevel((x) => Math.max(x - 0.1, 0.2));
  }, []);

  const resetZoom = useCallback(() => {
    setZoomLevel(1);
  }, []);

  const renderMathJax = useCallback(() => {
    return new Promise<void>((resolve, reject) => {
      if (!hiddenPreviewElement.current) {
        return resolve();
      }
      if (
        config.mathRenderingOption === 'MathJax' ||
        config.markdownParser === 'pandoc'
      ) {
        // .mathjax-exps, .math.inline, .math.display
        const unprocessedElements =
          hiddenPreviewElement.current.querySelectorAll(
            '.mathjax-exps, .math.inline, .math.display',
          );
        if (!unprocessedElements.length) {
          return resolve();
        }

        waitForMathJaxReady()
          .then(() => {
            if (!hiddenPreviewElement.current) {
              return;
            }
            // Clear MathJax's internal list of typeset items (it otherwise
            // grows unbounded across re-renders, leaking the detached nodes
            // from the freshly rebuilt hidden preview) and reset the
            // equation numbering so numbered equations don't drift on
            // every edit.
            window['MathJax'].typesetClear(); // Don't pass element here!!!
            window['MathJax'].texReset();
            return window['MathJax'].typesetPromise([
              hiddenPreviewElement.current,
            ]);
          })
          .then(() => {
            // sometimes the this callback will be called twice
            // and only the second time will the Math expressions be rendered.
            // therefore, I added the line below to check whether math is already rendered.
            if (
              !hiddenPreviewElement.current?.getElementsByClassName('MathJax')
                .length
            ) {
              return resolve();
            }

            scrollMap.current = null;
            domTextIndex.current = null;
            return resolve();
          })
          .catch(reject);
      } else {
        return resolve();
      }
    });
  }, [config]);

  const renderWavedrom = useCallback(() => {
    if (!hiddenPreviewElement.current) {
      return;
    }
    const els = hiddenPreviewElement.current.getElementsByClassName('wavedrom');
    if (els.length) {
      const newWavedromCache: Record<string, string> = {};
      for (let i = 0; i < els.length; i++) {
        const el = els[i] as HTMLElement;
        el.id = 'wavedrom' + i;
        const text = (el.textContent ?? '').trim();
        if (!text.length) {
          continue;
        }

        if (text in wavedromCache.current) {
          // load cache
          const svg = wavedromCache.current[text];
          el.innerHTML = sanitizeHtml(svg);
          newWavedromCache[text] = svg;
          continue;
        }

        try {
          const content = JSON5.parse(text);
          window['WaveDrom'].RenderWaveForm(i, content, 'wavedrom');
          // The diagram data was sanitized by normalizeWavedromSource before
          // reaching the DOM, but sanitize the generated SVG as well: the
          // renderer builds markup from diagram data client-side, after
          // server-side HTML sanitization has finished. Caching the sanitized
          // markup also keeps the first render and cache-hit renders
          // consistent (the cache-hit path below already sanitized).
          const svg = sanitizeHtml(el.innerHTML);
          el.innerHTML = svg;
          newWavedromCache[text] = svg;
        } catch (error) {
          el.innerText = 'Failed to render WaveDrom code. ' + error;
        }
      }

      wavedromCache.current = newWavedromCache;
    }
  }, []);

  const renderTikzjax = useCallback(async () => {
    if (!hiddenPreviewElement.current) return;
    const tikzScripts = hiddenPreviewElement.current.querySelectorAll(
      'script[type="text/tikz"]',
    );
    if (!tikzScripts.length) return;
    const tikzjaxRender = (window as Window & { tikzjaxRender?: () => void })
      .tikzjaxRender;
    if (typeof tikzjaxRender !== 'function') return;
    // Trigger tikzjax async processing (it scans document for text/tikz scripts)
    tikzjaxRender();
    // Poll until all tikz scripts have been replaced with rendered SVG (or timeout)
    const startTime = Date.now();
    while (
      hiddenPreviewElement.current.querySelectorAll('script[type="text/tikz"]')
        .length > 0 &&
      Date.now() - startTime < 30000
    ) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }, []);

  const renderInteractiveVega = useCallback(() => {
    return new Promise<void>((resolve) => {
      if (!previewElement.current) {
        return resolve();
      }

      const vegaElements =
        previewElement.current.querySelectorAll('.vega, .vega-lite');
      function reportVegaError(el: Element, error: unknown) {
        el.innerHTML =
          '<pre class="language-text"><code>' +
          escape(String(error)) +
          '</code></pre>';
      }
      for (let i = 0; i < vegaElements.length; i++) {
        const vegaElement = vegaElements[i];
        if (vegaElement.hasAttribute('data-processed')) {
          continue;
        }
        try {
          const spec = JSON.parse((vegaElement.textContent ?? '').trim());
          window['vegaEmbed'](vegaElement, spec, { actions: false }).catch(
            (error: unknown) => {
              reportVegaError(vegaElement, error);
            },
          );
        } catch (error) {
          reportVegaError(vegaElement, error);
        }
      }
      resolve();
    });
  }, []);

  /**
   * Render the Mermaid diagrams under `root` that were not rendered before:
   * those of the whole preview, or those of the slide of a presentation that
   * is current now (`initPresentationEvent`).
   */
  const renderMermaid = useCallback(
    async (root: HTMLElement | null = previewElement.current) => {
      if (!root) {
        return;
      }
      const mermaid = window['mermaid']; // window.mermaid doesn't work, has to be written as window['mermaid']
      const mermaidGraphs = Array.from(
        root.querySelectorAll<HTMLElement>('div.mermaid'),
      ).filter((graph) => !graph.hasAttribute('data-processed'));

      if (!mermaidGraphs.length) {
        return;
      }

      // Phase 1: parse every diagram, keeping the valid nodes. Mermaid queues
      // the calls, so this only issues them together.
      const parseResults = await Promise.all(
        mermaidGraphs.map(async (mermaidGraph) => {
          const code = (mermaidGraph.textContent ?? '').trim();
          if (!code) {
            return null;
          }
          // Cache hit: reuse previously rendered SVG (skip parse + render).
          if (code in mermaidCache.current) {
            mermaidGraph.innerHTML = mermaidCache.current[code];
            mermaidGraph.setAttribute('data-processed', 'true');
            return null;
          }
          try {
            await mermaid.parse(code);
            return { node: mermaidGraph, code };
          } catch (error) {
            mermaidGraph.innerHTML = mermaidErrorHtml(error);
            mermaidGraph.setAttribute('data-processed', 'true');
            return null;
          }
        }),
      );

      const validNodes = parseResults.filter(
        (r): r is { node: HTMLElement; code: string } => r !== null,
      );
      if (!validNodes.length) {
        return;
      }

      // Phase 2: render every valid diagram.
      const newCache: Record<string, string> = {};
      await Promise.all(
        validNodes.map(async ({ node, code }, offset) => {
          const svgId = 'mermaid-' + Date.now() + '-' + offset;
          const svg = await renderMermaidDiagram(mermaid, node, code, svgId);
          if (svg) {
            newCache[code] = svg;
          }
          // Marked as Mermaid marks the diagrams it runs, once the node shows
          // the diagram or the error, so that a diagram asked for again is
          // left alone. One whose node went out of the document or out of
          // layout while Mermaid measured in it has nothing written: the
          // slide of a presentation that was left before its diagram was
          // rendered has it rendered when it is current again.
          if (node.firstElementChild) {
            node.setAttribute('data-processed', 'true');
          }
        }),
      );

      // Merge newly rendered entries into the cache without evicting
      // entries for diagrams that may still be in the DOM from a
      // previous refresh.
      Object.assign(mermaidCache.current, newCache);
    },
    [],
  );

  const runCodeChunk = useCallback(
    (id: string | null) => {
      if (isWiki || !config.enableScriptExecution || !id) {
        return;
      }

      const codeChunk = Array.from(
        document.querySelectorAll(`.code-chunk[data-id="${id}"]`),
      ).find((el) => !el.closest(REMOVED_DIFF_SELECTOR));
      if (!codeChunk) {
        return;
      }
      const running = codeChunk.classList.contains('running');
      if (running) {
        return;
      }
      codeChunk.classList.add('running');

      if (codeChunk.getAttribute('data-cmd') === 'javascript') {
        // javascript code chunk
        const code = codeChunk.getAttribute('data-code');
        try {
          window.eval(`((function(){${code}$})())`);
          codeChunk.classList.remove('running'); // done running javascript code

          const result = CryptoJS.AES.encrypt(
            codeChunk.getElementsByClassName('output-div')[0].outerHTML,
            'crossnote',
          ).toString();

          postMessage('cacheCodeChunkResult', [sourceUri.current, id, result]);
        } catch (error) {
          const outputDiv = codeChunk.getElementsByClassName('output-div')[0];
          outputDiv.innerHTML = `<pre class="language-text"><code>${escape(
            String(error),
          )}</code></pre>`;
        }
      } else {
        postMessage('runCodeChunk', [sourceUri.current, id]);
      }
    },
    [config.enableScriptExecution, isWiki, postMessage],
  );

  const runAllCodeChunks = useCallback(() => {
    if (isWiki || !config.enableScriptExecution || !previewElement.current) {
      return;
    }

    const codeChunks =
      previewElement.current.getElementsByClassName('code-chunk');
    for (let i = 0; i < codeChunks.length; i++) {
      codeChunks[i].classList.add('running');
    }

    postMessage('runAllCodeChunks', [sourceUri.current]);
  }, [config.enableScriptExecution, isWiki, postMessage]);

  const runNearestCodeChunk = useCallback(() => {
    if (!previewElement.current) {
      return;
    }
    const elements =
      previewElement.current.getElementsByClassName('code-chunk');
    for (let i = elements.length - 1; i >= 0; i--) {
      const codeChunkElement = elements[i];
      const dataSourceLineElement =
        codeChunkElement.querySelector('[data-source-line]');
      if (dataSourceLineElement) {
        if (
          cursorLine.current >= (getDataSourceLine(dataSourceLineElement) ?? 0)
        ) {
          const codeChunkId = codeChunkElement.getAttribute('data-id');
          if (codeChunkId) {
            return runCodeChunk(codeChunkId);
          }
        }
      }
    }
  }, [runCodeChunk]);

  const setupCodeChunks = useCallback(() => {
    if (!previewElement.current) {
      return;
    }
    const codeChunks =
      previewElement.current.getElementsByClassName('code-chunk');
    if (!codeChunks.length) {
      return;
    }

    for (let i = 0; i < codeChunks.length; i++) {
      const codeChunk = codeChunks[i];
      const id = codeChunk.getAttribute('data-id');

      // bind click event
      const runBtn = codeChunk.getElementsByClassName('run-btn')[0];
      const runAllBtn = codeChunk.getElementsByClassName('run-all-btn')[0];
      if (runBtn) {
        runBtn.addEventListener('click', () => {
          runCodeChunk(id);
        });
      }
      if (runAllBtn) {
        runAllBtn.addEventListener('click', () => {
          runAllCodeChunks();
        });
      }
    }
  }, [runAllCodeChunks, runCodeChunk]);

  const initEvents = useCallback(async () => {
    if (!previewElement.current || !hiddenPreviewElement.current) {
      return;
    }
    const generation = ++initEventsGeneration.current;
    const isCurrent = () => generation === initEventsGeneration.current;
    try {
      setIsRefreshingPreview(true);
      const results = await Promise.allSettled([
        renderMathJax(),
        renderWavedrom(),
        renderTikzjax(),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          // A failed or never-ready renderer must not block applying staged
          // HTML, and must not cut short renderers that are still working
          // (#572). Continue with the copy and the later init steps that
          // still make sense.
          console.error(result.reason);
        }
      }

      if (
        !isCurrent() ||
        !previewElement.current ||
        !hiddenPreviewElement.current
      ) {
        return;
      }

      // A page shorter than the one before can leave the window past its end:
      // the browser moves the window to the end and sends a scroll event for
      // it. That is the preview's own scroll, not one of the user's (#685).
      previewElement.current.innerHTML = hiddenPreviewElement.current.innerHTML;
      hiddenPreviewElement.current.innerHTML = '';
      rememberOwnScroll();
      applyColorSchemeToPictures(
        previewElement.current,
        isBackgroundColorLight(document.body) ? 'light' : 'dark',
      );

      // Drawn before anything is awaited: pele draws at once, so the diagrams
      // are there with the rest of the page.
      renderPeleDiagrams(previewElement.current);
      await Promise.all([renderInteractiveVega(), renderMermaid()]);

      if (!isCurrent()) {
        return;
      }

      setupCodeChunks();
    } catch (error) {
      console.error(error);
    } finally {
      if (isCurrent()) {
        setIsRefreshingPreview(false);
      }
    }
  }, [
    renderInteractiveVega,
    renderMathJax,
    renderMermaid,
    renderTikzjax,
    renderWavedrom,
    rememberOwnScroll,
    setupCodeChunks,
  ]);

  const scrollSyncToSlide = useCallback((line: number) => {
    for (let i = slidesData.current.length - 1; i >= 0; i--) {
      if (line >= slidesData.current[i].line) {
        const { h, v, offset } = slidesData.current[i];
        if (offset === currentSlideOffset.current) {
          return;
        }

        currentSlideOffset.current = offset;
        previewScrollDelay.current = Date.now() + 200;
        window['Reveal'].slide(h, v);
        break;
      }
    }
  }, []);

  const scrollToPosition = useCallback(
    (scrollTop: number) => {
      if (!previewElement.current) {
        return;
      }

      pendingForcedSourceScroll.current = null;
      const delay = 10;
      // The scroll event of the write can come after the frame that ends its
      // guard, so the offset is kept for it.
      const animatedScrollTo = (top: number) => {
        guardProgrammaticScroll();
        setWindowScrollTop(top);
        rememberOwnScroll();
      };
      const helper = (duration = 0) => {
        if (scrollTimeout.current) {
          clearTimeout(scrollTimeout.current);
        }

        scrollTimeout.current = setTimeout(() => {
          scrollTimeout.current = null;
          if (!previewElement.current) {
            pendingForcedSourceScroll.current = null;
            return;
          }

          if (duration <= 0) {
            pendingForcedSourceScroll.current = null;
            previewScrollDelay.current = Date.now() + 500;
            animatedScrollTo(scrollTop);
            return;
          }

          const difference = scrollTop - getWindowScrollTop();

          const perTick = (difference / duration) * delay;

          // disable preview onscroll
          previewScrollDelay.current = Date.now() + 500;

          animatedScrollTo(getWindowScrollTop() + perTick);
          if (getWindowScrollTop() === scrollTop) {
            pendingForcedSourceScroll.current = null;
            return;
          }

          helper(duration - delay);
        }, delay);
      };

      const scrollDuration = 120;
      helper(scrollDuration);
    },
    [guardProgrammaticScroll, rememberOwnScroll],
  );

  const scrollSyncToLine = useCallback(
    (line: number, topRatio: number = 0.372) => {
      if (!previewElement.current) {
        return;
      }
      const scrollMap = buildScrollMap();
      if (!scrollMap || line >= scrollMap.length) {
        return;
      }

      if (line + 1 === totalLineCount.current) {
        // last line
        scrollToPosition(document.documentElement.scrollHeight);
      } else {
        /**
         * Since I am not able to access the viewport of the editor
         * I used `golden section` (0.372) here for scrollTop.
         */
        scrollToPosition(
          Math.max(scrollMap[line] - getWindowHeight() * topRatio, 0),
        );
      }
    },
    [buildScrollMap, scrollToPosition],
  );

  /**
   * Scrolls so the preview text at the editor position sits `topRatio` of
   * the way down the window, falling back to the block-level scroll map when
   * that text can't be found.
   */
  const scrollSyncToSourcePosition = useCallback(
    (line: number, character: number, topRatio: number) => {
      const y = findPreviewYForSourcePosition(line, character);
      if (y === null) {
        scrollSyncToLine(line, topRatio);
      } else {
        scrollToPosition(Math.max(y - getWindowHeight() * topRatio, 0));
      }
    },
    [findPreviewYForSourcePosition, scrollSyncToLine, scrollToPosition],
  );

  const scrollToRevealSourceLine = useCallback(
    (line: number, topRatio = 0.372, character?: number, forced = false) => {
      cursorLine.current = line;
      writeSessionStorage(
        `crossnote.cursorLine.${sourceUri.current}`,
        cursorLine.current.toString(),
      );

      // disable preview onscroll
      previewScrollDelay.current = Date.now() + 500;

      const previousTimer = scrollTimeout.current;
      if (isPresentationMode) {
        scrollSyncToSlide(line);
      } else if (character !== undefined) {
        scrollSyncToSourcePosition(line, character, topRatio);
      } else {
        scrollSyncToLine(line, topRatio);
      }
      if (
        forced &&
        scrollTimeout.current !== null &&
        scrollTimeout.current !== previousTimer
      ) {
        pendingForcedSourceScroll.current = {
          sourceUri: sourceUri.current,
          line,
          topRatio,
          character,
        };
      }
    },
    [
      isPresentationMode,
      scrollSyncToLine,
      scrollSyncToSlide,
      scrollSyncToSourcePosition,
    ],
  );

  const bindAnchorElementsClickEvent = useCallback(
    (anchorElements: Array<HTMLAnchorElement>) => {
      for (let i = 0; i < anchorElements.length; i++) {
        const a = anchorElements[i];
        const hrefAttr = a.getAttribute('href') ?? '';
        // Tag anchors carry the tag name in `data-tag` and don't strictly
        // need an href — some sanitizers strip the `tag://` scheme.  For
        // every other anchor a missing href means there's nothing to do.
        if (!hrefAttr && !a.classList.contains('tag')) {
          continue;
        }
        const action = classifyAnchorClick(a, hrefAttr, additionalLinkSchemes);
        if (!action) {
          // https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/1934
          continue;
        }
        switch (action.kind) {
          case 'tag': {
            // Route to a dedicated clickTag message so the host can implement
            // tag search / backlinks without colliding with file links.
            a.onclick = (event) => {
              event.preventDefault();
              event.stopPropagation();
              postMessage('clickTag', [
                {
                  uri: sourceUri.current,
                  tag: action.tag,
                  scheme: sourceScheme.current,
                },
              ]);
            };
            break;
          }
          case 'in-page-anchor': {
            a.onclick = (event) => {
              event.preventDefault();
              event.stopPropagation();

              if (!previewElement.current) {
                return;
              }

              // NOTE: CSS.escape is needed here to escape special characters like '[' and number ID.
              const targetElement = previewElement.current.querySelector(
                `#${CSS.escape(action.targetId)}`,
              ) as HTMLElement;
              if (!targetElement) {
                return;
              }

              // jump to tag position
              const rect = targetElement.getBoundingClientRect();
              const top = getDocumentY(rect.top);

              if (getWindowScrollTop() > top) {
                setWindowScrollTop(top - 32 - inScreenPixels(rect.height));
              } else {
                setWindowScrollTop(top);
              }
            };
            break;
          }
          case 'external': {
            a.onclick = (event) => {
              event.preventDefault();
              event.stopPropagation();
              postMessage('clickTagA', [
                {
                  uri: sourceUri.current,
                  href: encodeURIComponent(action.href),
                  scheme: sourceScheme.current,
                },
              ]);
            };
            break;
          }
        }
      }
    },
    [additionalLinkSchemes, postMessage],
  );

  const bindTaskListEvent = useCallback(() => {
    if (!previewElement.current) {
      return;
    }
    // Every checkbox of the page. The one that leads its item takes the place
    // of its bullet; one in the middle of the item (`enableTaskCheckboxSyntax`)
    // leaves the bullet where it is. An export is marked the same way by the
    // engine.
    const checkboxes =
      previewElement.current.querySelectorAll<HTMLInputElement>(
        'input.task-list-item-checkbox',
      );
    checkboxes.forEach((checkbox) => {
      let li = checkbox.parentElement;
      if (li && li.tagName !== 'LI') {
        li = li.parentElement;
      }
      if (li?.tagName === 'LI') {
        let first = firstShown(li);
        if (first instanceof Element && first.tagName === 'P') {
          first = firstShown(first);
        }
        if (first === checkbox) {
          li.classList.add('task-list-item');
          checkbox.classList.add('task-list-item-leading');
        }
      }

      // A checkbox that names no line of this note is not clicked: one of a
      // list that was imported, which names no file to edit.
      if (getDataSourceLine(checkbox) === null) {
        return;
      }
      // The wiki is a read-only snapshot, a translation is not the text of the
      // note, and an embedded note names the lines of its own file: there is
      // no line of this note to edit, so clicks are inert (CSS also disables
      // the pointer on the checkbox in the wiki).
      if (
        isWiki ||
        isShowingTranslation ||
        checkbox.closest('.wikilink-embed-content')
      ) {
        checkbox.onclick = (event) => {
          event.preventDefault();
        };
        return;
      }

      // bind checkbox click event
      checkbox.onclick = (event) => {
        event.preventDefault();

        const checked = checkbox.checked;
        if (checked) {
          checkbox.setAttribute('checked', '');
        } else {
          checkbox.removeAttribute('checked');
        }

        const dataLine = getDataSourceLine(checkbox);
        if (typeof dataLine === 'number') {
          postMessage('clickTaskListCheckbox', [
            sourceUri.current,
            dataLine,
            getCheckboxOffset(checkbox),
          ]);
        }
      };
    });
  }, [isWiki, isShowingTranslation, postMessage]);

  const bindHighlightEvent = useCallback(
    (previewElement: HTMLDivElement) => {
      // NOTE: No need to handle this event in zen mode.
      if (enablePreviewZenMode) {
        return;
      }

      setHighlightElement(null);
      const sourceLineElements =
        previewElement.querySelectorAll('[data-source-line]');

      const highlightElementsThatAddedEventSet = new Set<
        Element | HTMLElement
      >();
      const sourceLineElementToContainerElementMap = new Map<
        Element | HTMLElement,
        Element | HTMLElement
      >();

      highlightElementToLinesMap.current = new Map<
        HTMLElement | Element,
        number[]
      >();
      highlightElementLines.current = [];
      const startLinesSet = new Set<number>();

      const bindHighlightElementsEvent = (
        highlightElements: (HTMLElement | Element)[],
        startLine: number,
      ) => {
        startLinesSet.add(startLine);

        if (highlightElements.length === 0) {
          return;
        }
        // console.log('* highlightElements: ', highlightElements);
        const firstHighlightElement = highlightElements[0] as HTMLElement;
        const linesSet = new Set<number>([startLine]);

        // Iterate over highlightElementToLinesMap
        // If firstHighlightElement contains the highlightElement in the map
        // Add its lines to the current linesSet
        for (const [
          highlightElement,
          lines,
        ] of highlightElementToLinesMap.current) {
          if (firstHighlightElement.contains(highlightElement)) {
            lines.forEach((line) => {
              linesSet.add(line);
            });
          }
        }

        // Add event listeners
        highlightElements.forEach((highlightElement) => {
          if (highlightElementsThatAddedEventSet.has(highlightElement)) {
            const lines =
              highlightElementToLinesMap.current.get(highlightElement);
            if (lines) {
              lines.forEach((line) => {
                linesSet.add(line);
              });
            }
            return;
          } else {
            highlightElementsThatAddedEventSet.add(highlightElement);
          }
          highlightElement.addEventListener(
            /*'mouseenter'*/ 'mouseover',
            (event) => {
              event.stopPropagation();
              setIsMouseOverPreview(true);

              // Remove "highlight-line" class name from all highlight elements.
              const currentHighlightElements = Array.from(
                document.getElementsByClassName('highlight-line'),
              );
              currentHighlightElements.forEach((currentHighlightElement) => {
                currentHighlightElement.classList.remove('highlight-line');
              });

              // Add "highlight-line" class name.
              highlightElements.forEach((highlightElement) => {
                highlightElement.classList.add('highlight-line');
              });
              setHighlightElement(firstHighlightElement);
            },
          );
          highlightElement.addEventListener(
            /*'mouseleave'*/ 'mouseout',
            (event) => {
              event.stopPropagation();
              highlightElements.forEach((highlightElement) => {
                // Keep `highlight-line` here: it is the positioning context
                // for the floating "..." action button, and stripping it in
                // the same event that unmounts the button lets the button
                // re-anchor to the preview container for one frame (it
                // flashes at the top-right corner). The class is instead
                // removed when another block is hovered or the pointer
                // leaves the preview entirely.
                highlightElement.classList.remove('highlight-active');
              });
              // stopPropagation hides this transition from the preview
              // root's own mouseout handler, so detect "the pointer left
              // the preview content" here; the cleanup effect on
              // isMouseOverPreview then clears the highlight and button.
              // (The listener is attached to an Element, so its event is
              // typed as plain Event.)
              const relatedTarget = (event as MouseEvent)
                .relatedTarget as Node | null;
              if (!relatedTarget || !previewElement.contains(relatedTarget)) {
                setIsMouseOverPreview(false);
              }
            },
          );
        });
        highlightElementToLinesMap.current.set(
          firstHighlightElement,
          Array.from(linesSet).sort((a, b) => a - b),
        );
      };

      for (let i = sourceLineElements.length - 1; i >= 0; i--) {
        const sourceLineElement = sourceLineElements[i];
        const dataSourceLine = getDataSourceLine(sourceLineElement) ?? 0;

        if (dataSourceLine > totalLineCount.current) {
          // FIXME: This means we didn't get the source map correctly.
          return;
        }

        // Ignore the link
        if (sourceLineElement.tagName === 'A') {
          continue;
        }

        // Input List item
        /*
      if (
        sourceLineElement.tagName === 'INPUT' &&
        sourceLineElement.classList.contains('task-list-item-checkbox')
      ) {
        // Iterate above until we find the parent LI element
        let highlightElement = sourceLineElement.parentElement;
        while (highlightElement && highlightElement.tagName !== 'LI') {
          highlightElement = highlightElement.parentElement;
        }
        if (highlightElement) {
          bindHighlightElementsEvent([highlightElement], dataSourceLine);

          if (highlightElement.parentElement) {
            sourceLineElementToContainerElementMap.set(
              sourceLineElement,
              highlightElement.parentElement, // Get <ul> or <ol> element
            );
          }
        }
      }
      */
        // Code chunk
        if (
          sourceLineElement.tagName === 'PRE' &&
          sourceLineElement.parentElement?.classList.contains('input-div') &&
          sourceLineElement.parentElement.parentElement?.classList.contains(
            'code-chunk',
          )
        ) {
          const highlightElement =
            sourceLineElement.parentElement.parentElement;
          if (highlightElement) {
            bindHighlightElementsEvent([highlightElement], dataSourceLine);

            sourceLineElementToContainerElementMap.set(
              sourceLineElement,
              highlightElement,
            );
          }
        }
        // Image and link
        else if (
          sourceLineElement.tagName === 'IMG' ||
          sourceLineElement.tagName === 'A'
        ) {
          const highlightElement = sourceLineElement.parentElement;
          if (highlightElement) {
            bindHighlightElementsEvent([highlightElement], dataSourceLine);

            sourceLineElementToContainerElementMap.set(
              sourceLineElement,
              highlightElement,
            );
          }
        }
        // Other elements
        else {
          bindHighlightElementsEvent([sourceLineElement], dataSourceLine);

          sourceLineElementToContainerElementMap.set(
            sourceLineElement,
            sourceLineElement.parentElement?.tagName === 'P'
              ? sourceLineElement.parentElement
              : sourceLineElement,
          );
        }

        // First [data-source-line] element
        // Bind all elements above it
        if (i == 0) {
          const highlightElements: (Element | HTMLElement)[] = [];
          let siblingElement =
            sourceLineElementToContainerElementMap.get(
              sourceLineElement,
            )?.previousElementSibling;
          while (siblingElement) {
            if (
              !(
                siblingElement.tagName === 'P' &&
                siblingElement.innerHTML === ''
              )
            ) {
              highlightElements.push(siblingElement);
            }
            siblingElement = siblingElement.previousElementSibling;
          }
          bindHighlightElementsEvent(highlightElements, 0);
        }

        // Check elements between this and the next [data-source-line] element who has the same parent
        if (i < sourceLineElements.length - 1) {
          for (let j = i + 1; j < sourceLineElements.length; j++) {
            const nextSourceLineElement = sourceLineElements[j];
            const sourceLineElementContainer =
              sourceLineElementToContainerElementMap.get(sourceLineElement);
            const nextSourceLineElementContainer =
              sourceLineElementToContainerElementMap.get(nextSourceLineElement);
            if (
              sourceLineElementContainer &&
              nextSourceLineElementContainer &&
              sourceLineElementContainer !== nextSourceLineElementContainer &&
              sourceLineElementContainer.parentElement ===
                nextSourceLineElementContainer.parentElement
            ) {
              const highlightElements: (Element | HTMLElement)[] = [];
              let siblingElement =
                sourceLineElementContainer.nextElementSibling;
              while (
                siblingElement &&
                siblingElement !== nextSourceLineElementContainer
              ) {
                if (
                  !(
                    siblingElement.tagName === 'P' &&
                    siblingElement.innerHTML === ''
                  )
                ) {
                  highlightElements.push(siblingElement);
                }
                siblingElement = siblingElement.nextElementSibling;
              }

              bindHighlightElementsEvent(highlightElements, dataSourceLine);
              break;
            }
          }
        }
      }

      highlightElementLines.current = Array.from(startLinesSet).sort(
        (a, b) => a - b,
      );
    },
    [enablePreviewZenMode],
  );

  const executeExternalReveal = useCallback(
    (request: ExternalSelectionRequest) => {
      const { primary, blankDocumentY } = applyExternalSelectionDom(request);
      if (request.scroll) {
        if (typeof blankDocumentY === 'number') {
          scrollToPosition(
            Math.max(blankDocumentY - getWindowHeight() * request.topRatio, 0),
          );
        } else if (request.diffSide === 'original' && primary) {
          const targetY = getDocumentY(primary.getBoundingClientRect().top);
          scrollToPosition(
            Math.max(targetY - getWindowHeight() * request.topRatio, 0),
          );
        } else {
          scrollToRevealSourceLine(
            request.line,
            request.topRatio,
            request.character,
            true,
          );
        }
      }
    },
    [applyExternalSelectionDom, scrollToPosition, scrollToRevealSourceLine],
  );

  const restoreSelectionAfterUpdate = useCallback(
    (prior: PreviewSelectionMessagePayload | null) => {
      const element = previewElement.current;
      if (!element) {
        return;
      }

      const clearStale = () => {
        if (frameSyncRaf.current !== null) {
          cancelAnimationFrame(frameSyncRaf.current);
          frameSyncRaf.current = null;
        }
        clearBlankLineIndicator(false);
        selectDomRange(null);
        clearSelectedBlockFrames(element);
        lastSentPreviewSelection.current = '';
        lastProgrammaticSelectionKey.current = '';
        programmaticOriginalEndLine.current = null;
        if (
          config.reportPreviewSelection &&
          lastEmittedSelectionKey.current !== ''
        ) {
          lastEmittedSelectionKey.current = '';
          postMessage('previewSelectionChanged', [
            sourceUri.current,
            { range: null, selectedText: '', diffSide: 'modified' },
          ]);
        }
      };

      const priorBlank = priorBlankSelectionBeforeUpdateRef.current;
      priorBlankSelectionBeforeUpdateRef.current = null;
      if (priorBlank) {
        const blankInfo = classifyBlankLineSelection(
          originalMarkdownRef.current,
          markdownRef.current,
          priorBlank.startLine,
          priorBlank.endLine,
          priorBlank.diffSide,
        );
        if (blankInfo && blankInfo.kind === priorBlank.kind) {
          const targetSource =
            priorBlank.diffSide === 'original'
              ? originalMarkdownRef.current
              : markdownRef.current;
          const anchors = findBlankLineAnchorElements(
            element,
            priorBlank.startLine,
            priorBlank.endLine,
            priorBlank.diffSide,
            blankInfo.anchorModifiedLine,
            targetSource,
          );
          if (!anchors.insideCodeBlock) {
            showBlankLineIndicator({
              ...priorBlank,
              label: blankInfo.label,
              anchorModifiedLine: blankInfo.anchorModifiedLine,
            });
            return;
          }
        }
        clearStale();
        return;
      }

      if (!prior || !prior.range || !prior.selectedText) {
        const currentSel = window.getSelection();
        if (!currentSel || currentSel.isCollapsed) {
          clearStale();
        }
        return;
      }

      let domRange: Range | null = null;

      // 1. Check for an exact full-block match first (handles whole paragraphs
      //    with trailing punctuation, emojis/math, and original-side diff blocks).
      const blockResult = findElementsForLineRange(
        element,
        prior.range.start.line,
        prior.range.end.line,
        prior.diffSide,
      );
      const blockRange = createDomRangeForElements(blockResult.marked);
      if (blockRange && blockRange.toString() === prior.selectedText) {
        domRange = blockRange;
      }

      // 2. Otherwise try an exact sub-block inline match on the modified side.
      if (!domRange && prior.diffSide === 'modified' && markdownRef.current) {
        const offsets = sourceRangeToOffsets(
          getSourceTextIndex(),
          prior.range.start,
          prior.range.end,
        );
        const dom = getDomTextIndex();
        if (offsets && dom) {
          const first = matchSourceOffsetInPreview(offsets[0]);
          const last = matchSourceOffsetInPreview(offsets[1]);
          if (first && last && last.k >= first.k) {
            const startNode = dom.nodes[dom.nodeIndices[first.k]];
            const endNode = dom.nodes[dom.nodeIndices[last.k]];
            const inlineRange = document.createRange();
            inlineRange.setStart(startNode, dom.offsets[first.k]);
            let endOffset = Math.min(
              dom.offsets[last.k] + 1,
              endNode.data.length,
            );
            inlineRange.setEnd(endNode, endOffset);
            const matchedText = inlineRange.toString();
            if (
              matchedText !== prior.selectedText &&
              prior.selectedText.startsWith(matchedText)
            ) {
              const tail = prior.selectedText.slice(matchedText.length);
              if (
                endOffset + tail.length <= endNode.data.length &&
                endNode.data.slice(endOffset, endOffset + tail.length) === tail
              ) {
                endOffset += tail.length;
                inlineRange.setEnd(endNode, endOffset);
              }
            }
            if (inlineRange.toString() === prior.selectedText) {
              domRange = inlineRange;
            }
          }
        }
      }

      // Only restore if the exact selected text still lives at the target in
      // the new DOM; if a diff hunk was staged/removed or text changed, clear
      // cleanly instead of jumping to an unrelated block.
      if (!domRange) {
        clearStale();
        return;
      }

      if (previewSelectionTimer.current) {
        clearTimeout(previewSelectionTimer.current);
        previewSelectionTimer.current = null;
      }
      if (frameSyncRaf.current !== null) {
        cancelAnimationFrame(frameSyncRaf.current);
        frameSyncRaf.current = null;
      }

      programmaticOriginalEndLine.current =
        prior.diffSide === 'original' ? prior.range.end.line : null;

      if (selectDomRange(domRange)) {
        if (config.enhancedSelectionStyle) {
          syncSelectedBlockFrames(element, window.getSelection());
        }
        const resolved = resolvePreviewSelection(
          element,
          window.getSelection(),
          mapDomRangeToModifiedSourceRange,
          programmaticOriginalEndLine.current,
        );
        if (resolved) {
          const emitKey = buildSelectionEmitKey(resolved);
          lastProgrammaticSelectionKey.current = emitKey;
          if (
            config.reportPreviewSelection &&
            lastEmittedSelectionKey.current !== emitKey
          ) {
            lastEmittedSelectionKey.current = emitKey;
            postMessage('previewSelectionChanged', [
              sourceUri.current,
              resolved,
            ]);
          }
        }
      } else {
        clearStale();
      }
    },
    [
      clearBlankLineIndicator,
      config.enhancedSelectionStyle,
      config.reportPreviewSelection,
      getDomTextIndex,
      getSourceTextIndex,
      mapDomRangeToModifiedSourceRange,
      matchSourceOffsetInPreview,
      postMessage,
      showBlankLineIndicator,
    ],
  );

  const updateHtml = useCallback(
    (html: string, id: string, classes: string) => {
      if (!previewElement.current || !hiddenPreviewElement.current) {
        return;
      }
      // If it's now isPresentationMode, then this function shouldn't be called.
      // If this function is called, then it might be in the case that
      //   1. Using singlePreview
      //   2. Switch from a isPresentationMode file to not isPresentationMode file.
      if (isPresentationMode) {
        return postMessage('refreshPreview', [sourceUri.current]);
      } else {
        previewScrollDelay.current = Date.now() + 500;
        hiddenPreviewElement.current.innerHTML = sanitizePreviewHtml(html);
        const scrollTop = getWindowScrollTop();
        const scrolls = userScrolls.current;
        // init several events
        inFlightHtmlUpdatesRef.current += 1;
        initEvents().then(() => {
          inFlightHtmlUpdatesRef.current = Math.max(
            0,
            inFlightHtmlUpdatesRef.current - 1,
          );
          if (!previewElement.current) {
            return;
          }

          scrollMap.current = null;
          domTextIndex.current = null;

          bindAnchorElementsClickEvent(
            Array.from(previewElement.current.getElementsByTagName('a')),
          );
          bindTaskListEvent();
          bindHighlightEvent(previewElement.current);

          // set id and classes
          previewElement.current.id = id || '';
          previewElement.current.setAttribute(
            'class',
            `crossnote markdown-preview ${
              enablePreviewZenMode ? 'zen-mode' : ''
            } ${classes}`,
          );

          const isSettled = inFlightHtmlUpdatesRef.current === 0;
          const pendingReveal = isSettled
            ? pendingExternalReveal.current
            : null;

          // scroll to initial position
          if (isLoadingPreviewRef.current) {
            isLoadingPreviewRef.current = false;
            setIsLoadingPreview(false);
            priorSelectionBeforeUpdateRef.current = null;
            priorBlankSelectionBeforeUpdateRef.current = null;
            if (pendingReveal) {
              pendingExternalReveal.current = null;
              executeExternalReveal(pendingReveal);
            } else {
              scrollToRevealSourceLine(cursorLine.current);
            }

            // clear @scrollMap after 2 seconds because sometimes
            // loading images will change scrollHeight.
            setTimeout(() => {
              scrollMap.current = null;
              domTextIndex.current = null;
            }, 2000);
          } else if (pendingReveal) {
            pendingExternalReveal.current = null;
            priorSelectionBeforeUpdateRef.current = null;
            priorBlankSelectionBeforeUpdateRef.current = null;
            executeExternalReveal(pendingReveal);
          } else {
            // restore scrollTop
            // That scroll is the preview's own, and the editor is not told of
            // it, unless the user scrolled since the refresh began.
            setWindowScrollTop(scrollTop); // <= This line is necessary...
            if (userScrolls.current === scrolls) {
              rememberOwnScroll();
            }
            if (isSettled) {
              const priorSel = priorSelectionBeforeUpdateRef.current;
              priorSelectionBeforeUpdateRef.current = null;
              restoreSelectionAfterUpdate(priorSel);
            }
          }

          if (isSettled && config.reportPreviewSelection) {
            postMessage('previewRendered', [sourceUri.current]);
          }
        });
      }
    },
    [
      config.reportPreviewSelection,
      sanitizePreviewHtml,
      executeExternalReveal,
      bindAnchorElementsClickEvent,
      bindTaskListEvent,
      bindHighlightEvent,
      initEvents,
      isPresentationMode,
      postMessage,
      rememberOwnScroll,
      restoreSelectionAfterUpdate,
      scrollToRevealSourceLine,
      enablePreviewZenMode,
    ],
  );

  const refreshBacklinks = useCallback(
    (forceRefreshingNotes = false) => {
      if (showBacklinks && !isPresentationMode) {
        postMessage('showBacklinks', [
          {
            uri: sourceUri.current,
            forceRefreshingNotes,
            backlinksSha: backlinksSha.current,
          },
        ]);
        setIsLoadingBacklinks(true);
        if (backlinksElement.current && !config.alwaysShowBacklinksInPreview) {
          backlinksElement.current.scrollIntoView();
        }
      }
    },
    [
      config.alwaysShowBacklinksInPreview,
      isPresentationMode,
      postMessage,
      showBacklinks,
    ],
  );

  const initSlidesData = useCallback(() => {
    const slideElements = document.getElementsByTagName('section');
    let offset = 0;
    for (let i = 0; i < slideElements.length; i++) {
      const slide = slideElements[i];
      if (slide.hasAttribute('data-source-line')) {
        const line = getDataSourceLine(slide) ?? 0;
        const h = parseInt(slide.getAttribute('data-h') ?? '0', 10);
        const v = parseInt(slide.getAttribute('data-v') ?? '0', 10);
        slidesData.current.push({ line, h, v, offset });
        offset += 1;
      }
    }
  }, []);

  const initPresentationEvent = useCallback(async () => {
    if (!previewElement.current) {
      return;
    }
    if (window['initRevealPresentation']) {
      // This is defined in `markdown-engine/index.ts`
      await window['initRevealPresentation']();
    }
    const reveal = window['Reveal'];
    const firstSlide = reveal.getCurrentSlide();
    firstSlide.style.visibility = 'hidden';
    // analyze slides
    initSlidesData();

    // Every slide's pele diagrams are drawn now, before the first slide is
    // shown. Unlike Mermaid's, they do not need their slide to be laid out:
    // pele measures its labels on a canvas. So each is there when its slide
    // is first shown, and the layout that `renderSlide` ends with centers the
    // slide with it. The slides are not inside the preview element but beside
    // it, under <body>.
    renderPeleDiagrams(document.body);

    // The diagrams of the slides render one slide at a time, in the order
    // asked for. A slide asked for again while its diagrams render, as the
    // one the preview opens on is by its first slide event, is not rendered
    // twice; the later call still waits for its diagrams. A slide left for
    // another one before its turn is not rendered: Reveal takes slides that
    // are further away out of layout, and a diagram is to be laid out under
    // the text styles of its slide. It is rendered when it is current again.
    let rendering: Promise<void> = Promise.resolve();
    const renderSlide = (slide: HTMLElement) => {
      rendering = rendering
        .catch(() => undefined)
        .then(() =>
          slide === reveal.getCurrentSlide() ? renderMermaid(slide) : undefined,
        )
        // Reveal centers a slide from the height of what it holds, so it is
        // laid out again once the diagrams are in.
        .then(() => reveal.layout());
      return rendering;
    };

    // scroll slides
    reveal.addEventListener('slidechanged', (event) => {
      // The diagrams of a slide are rendered when the slide becomes the
      // current one. Every slide change emits this event; the one that ends
      // a transition is not emitted when nothing animates, as with the
      // `none` transition.
      const { currentSlide } = event as { currentSlide: HTMLElement };
      renderSlide(currentSlide);

      if (Date.now() < previewScrollDelay.current) {
        return;
      }

      const { indexh, indexv } = event as { indexh: number; indexv: number };
      for (const slideData of slidesData.current) {
        const { h, v, line } = slideData;
        if (h === indexh && v === indexv) {
          postMessage('revealLine', [sourceUri.current, line + 6]);
        }
      }
    });

    // slide to initial position, with the diagrams of that slide rendered.
    // The transition is switched off so that the slide is put in place
    // without animating; the configured one is set back afterwards, which
    // lays the slides out again.
    const { transition } = reveal.getConfig();
    reveal.configure({ transition: 'none' });
    scrollToRevealSourceLine(cursorLine.current);
    // The diagrams of that slide are given time to render before the deck is
    // shown, so that their source does not show first. A slow one is not
    // waited for: it comes when it is done.
    await Promise.race([
      renderSlide(reveal.getCurrentSlide()),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
    if (transition) {
      reveal.configure({ transition });
    }

    if (firstSlide) {
      firstSlide.style.visibility = 'visible';
    }
    setIsLoadingPreview(false);

    // several events...
    setupCodeChunks();
    bindAnchorElementsClickEvent(
      Array.from(previewElement.current.getElementsByTagName('a')),
    );
    bindTaskListEvent();
    // FIXME: This is not working well.
    // bindHighlightEvent(previewElement.current);
  }, [
    bindAnchorElementsClickEvent,
    bindTaskListEvent,
    initSlidesData,
    postMessage,
    renderMermaid,
    scrollToRevealSourceLine,
    setupCodeChunks,
  ]);

  const onMessageEventHandler = useCallback(
    (event: MessageEvent) => {
      // console.log('! receiveMessage: ', event.data);
      const data = event.data;
      if (!data || !previewElement.current) {
        // console.log('! failed! ', !!data, !!previewElement.current);
        return;
      }

      if (data.command === 'updateHtml') {
        if (
          !isLoadingPreviewRef.current &&
          inFlightHtmlUpdatesRef.current === 0 &&
          previewElement.current
        ) {
          const currentSel = window.getSelection();
          if (
            currentSel &&
            !currentSel.isCollapsed &&
            currentSel.rangeCount > 0 &&
            isInsidePreviewContent(
              previewElement.current,
              currentSel.getRangeAt(0).commonAncestorContainer,
            )
          ) {
            const resolved = resolvePreviewSelection(
              previewElement.current,
              currentSel,
              mapDomRangeToModifiedSourceRange,
              programmaticOriginalEndLine.current,
            );
            priorSelectionBeforeUpdateRef.current =
              resolved && resolved.selectedText ? resolved : null;
          } else {
            priorSelectionBeforeUpdateRef.current = null;
          }
          priorBlankSelectionBeforeUpdateRef.current =
            activeBlankSelectionRef.current
              ? { ...activeBlankSelectionRef.current }
              : null;
        }
        const {
          totalLineCount: total,
          tocHTML,
          sourceUri: uri,
          sourceScheme: scheme,
          markdown,
          originalMarkdown,
        } = data;
        totalLineCount.current = total;
        setSidebarTocHtml(tocHTML);
        setMarkdown(markdown);
        markdownRef.current = markdown;
        originalMarkdownRef.current =
          typeof originalMarkdown === 'string' ? originalMarkdown : undefined;
        sourceUri.current = uri;
        sourceScheme.current = scheme;
        updateHtml(data.html, data.id, data.class);
      } else if (
        data.command === 'changeTextEditorSelection' &&
        (config.scrollSync || data.forced)
      ) {
        const retry = retryCanceledSourceScroll.current;
        retryCanceledSourceScroll.current = false;
        const line = parseInt(data.line, 10);
        let topRatio = parseFloat(data.topRatio);
        if (isNaN(topRatio)) {
          topRatio = 0.372;
        }
        // Hosts that know the editor column send it for text-level sync.
        const character =
          typeof data.character === 'number' ? data.character : undefined;
        if (character === undefined) {
          // A forced request is the host asking for that line — Sync Preview,
          // or the side panel showing the note again — so it is answered for
          // the line the preview last showed too (#652).
          if (retry || data.forced || cursorLine.current !== line) {
            scrollToRevealSourceLine(line, topRatio, undefined, !!data.forced);
          }
        } else {
          const position = `${line}:${character}:${topRatio}`;
          if (retry || data.forced || lastSyncedPosition.current !== position) {
            lastSyncedPosition.current = position;
            scrollToRevealSourceLine(line, topRatio, character, !!data.forced);
          }
        }
      } else if (data.command === 'highlightSourceSelection') {
        const selection = data.selection as SourceRange | null | undefined;
        sourceSelection.current =
          selection &&
          isSourcePosition(selection.start) &&
          isSourcePosition(selection.end)
            ? selection
            : null;
        // The editor selection supersedes any selection made in the preview,
        // which would otherwise linger in gray once the preview loses focus.
        lastProgrammaticSelectionKey.current = '';
        programmaticOriginalEndLine.current = null;
        window.getSelection()?.removeAllRanges();
        if (previewElement.current) {
          clearSelectedBlockFrames(previewElement.current);
        }
        highlightSourceSelection();
      } else if (data.command === 'revealAndSelectPosition') {
        const line = Number(data.line);
        if (!Number.isFinite(line) || line < 0) {
          return;
        }
        const normalizedLine = Math.floor(line);
        const rawEndLine = Number(data.endLine);
        const endLine =
          Number.isFinite(rawEndLine) && rawEndLine >= normalizedLine
            ? Math.floor(rawEndLine)
            : normalizedLine;
        const character =
          typeof data.character === 'number' &&
          Number.isFinite(data.character) &&
          data.character >= 0
            ? Math.floor(data.character)
            : undefined;
        const endCharacter =
          typeof data.endCharacter === 'number' &&
          Number.isFinite(data.endCharacter) &&
          data.endCharacter >= 0
            ? Math.floor(data.endCharacter)
            : undefined;
        const rawTopRatio = Number(data.topRatio);
        const topRatio =
          Number.isFinite(rawTopRatio) && rawTopRatio >= 0 && rawTopRatio <= 1
            ? rawTopRatio
            : 0.372;
        const diffSide: PreviewDiffSide =
          data.diffSide === 'original' ? 'original' : 'modified';
        const select = Boolean(data.select);
        const scroll = data.scroll !== false;
        const request: ExternalSelectionRequest = {
          line: normalizedLine,
          endLine,
          character,
          endCharacter,
          topRatio,
          select,
          diffSide,
          scroll,
        };

        if (isLoadingPreviewRef.current || inFlightHtmlUpdatesRef.current > 0) {
          pendingExternalReveal.current = request;
          return;
        }

        executeExternalReveal(request);
      } else if (data.command === 'clearPreviewSelection') {
        pendingExternalReveal.current = null;
        lastProgrammaticSelectionKey.current = '';
        programmaticOriginalEndLine.current = null;
        sourceSelection.current = null;
        getHighlightApi()?.registry.delete(SELECTION_HIGHLIGHT);
        clearBlankLineIndicator(false);
        if (frameSyncRaf.current !== null) {
          cancelAnimationFrame(frameSyncRaf.current);
          frameSyncRaf.current = null;
        }
        selectDomRange(null);
        if (previewElement.current) {
          clearSelectedBlockFrames(previewElement.current);
        }
        lastSentPreviewSelection.current = '';
        if (
          config.reportPreviewSelection &&
          lastEmittedSelectionKey.current !== ''
        ) {
          lastEmittedSelectionKey.current = '';
          postMessage('previewSelectionChanged', [
            sourceUri.current,
            { range: null, selectedText: '', diffSide: 'modified' },
          ]);
        }
      } else if (data.command === 'requestViewportSourcePosition') {
        if (typeof data.requestId === 'string') {
          postMessage('viewportSourcePosition', [
            sourceUri.current,
            data.requestId,
            getOpenSourcePosition(),
          ]);
        }
      } else if (data.command === 'startParsingMarkdown') {
        /**
         * show refreshingIcon after 1 second
         * if preview hasn't finished rendering.
         */
        /*
      if (refreshingTimeout.current) {
        clearTimeout(refreshingTimeout.current);
      }

      refreshingTimeout.current = setTimeout(() => {
        setIsRefreshingPreview(true);
      }, 1000);
      */
      } else if (data.command === 'openImageHelper') {
        // TODO: Replace this with headless modal
        setShowImageHelper(true);
      } else if (data.command === 'runAllCodeChunks') {
        runAllCodeChunks();
      } else if (data.command === 'runCodeChunk') {
        runNearestCodeChunk();
      } else if (data.command === 'escPressed') {
        // this.escPressed();
      } else if (data.command === 'previewSyncSource') {
        previewSyncSource();
      } else if (data.command === 'copy') {
        document.execCommand('copy');
      } else if (data.command === 'zoomIn' || data.command === 'zommIn') {
        zoomIn();
      } else if (data.command === 'zoomOut') {
        zoomOut();
      } else if (data.command === 'resetZoom') {
        resetZoom();
      } else if (data.command === 'scrollPreviewToTop') {
        if (isPresentationMode) {
          window['Reveal'].slide(0);
        } else {
          setWindowScrollTop(0);
        }
      } else if (data.command === 'backlinks') {
        const { backlinks, hasUpdate, sourceUri: uri } = data;
        if (sourceUri.current === uri && hasUpdate) {
          setBacklinks(backlinks);
        }
        setIsLoadingBacklinks(false);
      } else if (data.command === 'updatedNote') {
        refreshBacklinks();
      } else if (data.command === 'createdNote') {
        refreshBacklinks();
      } else if (data.command === 'deletedNote') {
        refreshBacklinks();
      }
    },
    [
      clearBlankLineIndicator,
      config.reportPreviewSelection,
      config.scrollSync,
      executeExternalReveal,
      getOpenSourcePosition,
      highlightSourceSelection,
      isPresentationMode,
      mapDomRangeToModifiedSourceRange,
      postMessage,
      previewSyncSource,
      refreshBacklinks,
      resetZoom,
      runAllCodeChunks,
      runNearestCodeChunk,
      scrollToRevealSourceLine,
      updateHtml,
      zoomIn,
      zoomOut,
    ],
  );

  const onKeydownEventHandler = useCallback(
    (event: KeyboardEvent) => {
      if (!previewElement.current) {
        return;
      }

      if (event.shiftKey && event.ctrlKey && event.which === 83) {
        // ctrl+shift+s preview sync source
        return previewSyncSource();
      } else if (event.metaKey || event.ctrlKey) {
        // ctrl+c copy
        if (event.which === 67) {
          // [c] copy
          document.execCommand('copy');
        } else if (event.which === 187 && !isVSCode) {
          // [+] zoom in
          zoomIn();
        } else if (event.which === 189 && !isVSCode) {
          // [-] zoom out
          zoomOut();
        } else if (event.which === 48 && !isVSCode) {
          // [0] reset zoom
          resetZoom();
        } else if (event.which === 38) {
          // [ArrowUp] scroll to the most top
          if (isPresentationMode) {
            window['Reveal'].slide(0);
          } else {
            setWindowScrollTop(0);
          }
        }
      } else if (event.which === 27) {
        // [esc] toggle sidebar toc
        escPressed(event);
      }
    },
    [
      escPressed,
      isPresentationMode,
      isVSCode,
      previewSyncSource,
      resetZoom,
      zoomIn,
      zoomOut,
    ],
  );

  const onResizeEventHandler = useCallback(() => {
    scrollMap.current = null;
    sidebarReadingAnchor.current = null;
  }, []);

  const onSidebarResized = useCallback(() => {
    scrollMap.current = null;
    sidebarReadingAnchor.current = null;
  }, []);

  /**
   * Please note the range is zero-based [startLine, endLine)
   */
  const getHighlightElementLineRange = useCallback(
    (highlightElement: HTMLElement) => {
      const lines = highlightElementToLinesMap.current.get(highlightElement);
      if (!lines) {
        return null;
      }

      const startLine = lines[0];
      const index = highlightElementLines.current.indexOf(
        lines.at(-1) ?? startLine,
      );
      const endLine =
        highlightElementLines.current[index + 1] ?? totalLineCount.current;
      return [startLine, endLine];
    },
    [],
  );

  useEffect(() => {
    sourceUri.current = config.sourceUri;
    cursorLine.current =
      config.cursorLine ??
      Number.parseInt(
        readSessionStorage(`crossnote.cursorLine.${sourceUri.current}`) ?? '0',
      ) ??
      0;
    setZoomLevel(config.zoomLevel ?? 1);

    writeSessionStorage(
      `crossnote.cursorLine.${sourceUri.current}`,
      cursorLine.current.toString(),
    );
  }, [config]);

  // The body class changes the preview width immediately. Measure on both
  // sides of that change before painting or processing its scroll event.
  useLayoutEffect(() => {
    const body = document.body;
    if (body.classList.contains('show-sidebar-toc') === showSidebarToc) {
      return;
    }
    const preview = previewElement.current;
    const scrollTop = getWindowScrollTop();
    // A queued source scroll is expressed in pixels from the old layout.
    const forced =
      scrollTimeout.current !== null ? pendingForcedSourceScroll.current : null;
    if (scrollTimeout.current !== null) {
      clearTimeout(scrollTimeout.current);
      scrollTimeout.current = null;
      pendingForcedSourceScroll.current = null;
      retryCanceledSourceScroll.current = !forced;
    }
    const replay =
      forced && forced.sourceUri === sourceUri.current ? forced : null;
    const previous = sidebarReadingAnchor.current;
    let anchor: SidebarReadingAnchor | null = null;
    if (!replay && preview && scrollTop > 0) {
      if (
        previous?.scrollTop === scrollTop &&
        previous.width === preview.getBoundingClientRect().width &&
        previous.height === getWindowHeight() &&
        preview.contains(previous.anchor.node)
      ) {
        const rect = getSidebarAnchorRect(previous.anchor);
        if (
          rect?.height &&
          inScreenPixels(rect.bottom) > 0 &&
          inScreenPixels(rect.top) < getWindowHeight() &&
          inScreenPixels(rect.right) > 0 &&
          inScreenPixels(rect.left) < window.innerWidth
        ) {
          anchor = previous.anchor;
        }
      }
      anchor ??= findSidebarReadingAnchor(preview);
    }
    const before = anchor && getSidebarAnchorRect(anchor);
    body.classList.toggle('show-sidebar-toc', showSidebarToc);
    scrollMap.current = null;
    sidebarReadingAnchor.current = null;
    // The explicit editor command may only arrive once. Resolve its source
    // position against the new layout instead of dropping the request.
    // Reflow can clamp scrollTop and queue a scroll before the replay's first tick.
    const current = getWindowScrollTop();
    // A Webview may deliver the queued event after the frame guard expires.
    // Ignore that offset once, while allowing a user scroll to a different one.
    if (current !== scrollTop) {
      pendingSidebarScrollTop.current = current;
      guardProgrammaticScroll();
    }
    if (replay) {
      scrollToRevealSourceLine(
        replay.line,
        replay.topRatio,
        replay.character,
        true,
      );
      return;
    }
    const after = anchor && getSidebarAnchorRect(anchor);
    if (
      !anchor ||
      !before ||
      !(before.width || before.height) ||
      !after ||
      !(after.width || after.height)
    ) {
      return;
    }
    const delta = inScreenPixels(after.top - before.top);
    if (Math.abs(delta) >= 1) {
      guardProgrammaticScroll();
      setWindowScrollTop(current + delta);
      pendingSidebarScrollTop.current = getWindowScrollTop();
    }
    // Keep the same character across a round trip without user scrolling.
    if (preview) {
      sidebarReadingAnchor.current = {
        anchor,
        scrollTop: getWindowScrollTop(),
        width: preview.getBoundingClientRect().width,
        height: getWindowHeight(),
      };
    }
  }, [showSidebarToc, scrollToRevealSourceLine, guardProgrammaticScroll]);

  /**
   * Sidebar ToC HTML
   */
  useEffect(() => {
    if (showSidebarToc) {
      if (sidebarTocElement.current) {
        if (sidebarTocHtml.length > 0) {
          sidebarTocElement.current.innerHTML =
            sanitizePreviewHtml(sidebarTocHtml);
          bindAnchorElementsClickEvent(
            Array.from(sidebarTocElement.current.getElementsByTagName('a')),
          );
        } else {
          sidebarTocElement.current.innerHTML = `<p style="text-align:center;font-style: italic;">Outline (empty)</p>`;
        }
      }
    }
  }, [
    showSidebarToc,
    sidebarTocHtml,
    bindAnchorElementsClickEvent,
    sanitizePreviewHtml,
  ]);

  useEffect(() => {
    // TODO: Support pagination in the future
    refreshBacklinks();
  }, [refreshBacklinks]);

  useEffect(() => {
    backlinksSha.current = SHA256(JSON.stringify(backlinks)).toString();
  }, [backlinks]);

  useEffect(() => {
    setShowBacklinks(!!config.alwaysShowBacklinksInPreview);
  }, [config.alwaysShowBacklinksInPreview]);

  /**
   * Emits diff-aware `previewSelectionChanged` to the host when opted in via
   * `config.reportPreviewSelection`, and (only when `clickToRevealSource` is
   * enabled) mirrors exact visible-text matches on the modified side back into
   * the text editor via `selectSourceRange`.
   */
  const sendPreviewSelectionToSource = useCallback(() => {
    const element = previewElement.current;
    const selection = window.getSelection();
    if (
      !element ||
      !selection ||
      selection.isCollapsed ||
      !selection.rangeCount
    ) {
      return;
    }
    const domRange = selection.getRangeAt(0);
    if (!isInsidePreviewContent(element, domRange.commonAncestorContainer)) {
      return;
    }

    const isRemoved = isRemovedDiffRange(domRange);
    const exactMatch = isRemoved ? null : mapDomRangeToModifiedSource(domRange);

    if (config.reportPreviewSelection) {
      const payload = resolvePreviewSelection(
        element,
        selection,
        () => exactMatch?.range ?? null,
      );
      if (payload) {
        const emitKey = buildSelectionEmitKey(payload);
        if (lastEmittedSelectionKey.current !== emitKey) {
          lastEmittedSelectionKey.current = emitKey;
          postMessage('previewSelectionChanged', [sourceUri.current, payload]);
        }
      }
    }

    if (!config.clickToRevealSource || !exactMatch) {
      return;
    }

    const { range, firstDomOffset } = exactMatch;
    const key = `${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
    if (lastSentPreviewSelection.current === key) {
      return;
    }
    lastSentPreviewSelection.current = key;

    // The preview's own selection replaces any highlighted editor selection.
    sourceSelection.current = null;
    getHighlightApi()?.registry.delete(SELECTION_HIGHLIGHT);

    const dom = getDomTextIndex();
    const rect = dom ? getCharRect(dom, firstDomOffset) : null;
    const screenRatio = rect
      ? inScreenPixels(rect.top + rect.height / 2) / getWindowHeight()
      : 0.5;
    postMessage('selectSourceRange', [
      sourceUri.current,
      range.start.line,
      range.start.character,
      range.end.line,
      range.end.character,
      screenRatio,
    ]);
  }, [
    config.clickToRevealSource,
    config.reportPreviewSelection,
    getDomTextIndex,
    mapDomRangeToModifiedSource,
    postMessage,
  ]);

  const onSelectionChange = useCallback(() => {
    if (!isVSCode || isPresentationMode) {
      return;
    }
    if (
      !config.enhancedSelectionStyle &&
      !config.reportPreviewSelection &&
      !config.clickToRevealSource
    ) {
      return;
    }
    if (previewSelectionTimer.current) {
      clearTimeout(previewSelectionTimer.current);
      previewSelectionTimer.current = null;
    }
    if (config.enhancedSelectionStyle && previewElement.current) {
      if (frameSyncRaf.current !== null) {
        cancelAnimationFrame(frameSyncRaf.current);
      }
      frameSyncRaf.current = requestAnimationFrame(() => {
        frameSyncRaf.current = null;
        if (previewElement.current) {
          syncSelectedBlockFrames(
            previewElement.current,
            window.getSelection(),
          );
        }
      });
    }
    if (!config.reportPreviewSelection && !config.clickToRevealSource) {
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
      if (activeBlankSelectionRef.current !== null) {
        return;
      }
      lastSentPreviewSelection.current = '';
      lastProgrammaticSelectionKey.current = '';
      programmaticOriginalEndLine.current = null;
      if (
        config.reportPreviewSelection &&
        lastEmittedSelectionKey.current !== ''
      ) {
        lastEmittedSelectionKey.current = '';
        postMessage('previewSelectionChanged', [
          sourceUri.current,
          { range: null, selectedText: '', diffSide: 'modified' },
        ]);
      }
      return;
    }

    if (activeBlankSelectionRef.current !== null) {
      clearBlankLineIndicator(false);
    }

    // Ignore the single asynchronous browser `selectionchange` fired for our
    // own programmatic `revealAndSelectPosition` selection so we don't echo
    // `selectSourceRange` back to the editor, then clear the key so suppression
    // is one-shot by construction.
    if (lastProgrammaticSelectionKey.current && previewElement.current) {
      const currentPayload = resolvePreviewSelection(
        previewElement.current,
        selection,
        mapDomRangeToModifiedSourceRange,
        programmaticOriginalEndLine.current,
      );
      if (
        currentPayload &&
        buildSelectionEmitKey(currentPayload) ===
          lastProgrammaticSelectionKey.current
      ) {
        lastProgrammaticSelectionKey.current = '';
        return;
      }
    }

    lastProgrammaticSelectionKey.current = '';
    programmaticOriginalEndLine.current = null;
    // Wait for the selection to settle while the mouse is dragging.
    previewSelectionTimer.current = setTimeout(
      sendPreviewSelectionToSource,
      200,
    );
  }, [
    clearBlankLineIndicator,
    config.clickToRevealSource,
    config.enhancedSelectionStyle,
    config.reportPreviewSelection,
    isPresentationMode,
    isVSCode,
    mapDomRangeToModifiedSourceRange,
    postMessage,
    sendPreviewSelectionToSource,
  ]);

  useEffect(() => {
    const enabled = Boolean(config.enhancedSelectionStyle);
    document.body.classList.toggle('enhanced-selection-style', enabled);
    if (!enabled) {
      if (frameSyncRaf.current !== null) {
        cancelAnimationFrame(frameSyncRaf.current);
        frameSyncRaf.current = null;
      }
      if (previewElement.current) {
        clearSelectedBlockFrames(previewElement.current);
      }
    }
    return () => {
      if (frameSyncRaf.current !== null) {
        cancelAnimationFrame(frameSyncRaf.current);
        frameSyncRaf.current = null;
      }
      document.body.classList.remove('enhanced-selection-style');
    };
  }, [config.enhancedSelectionStyle]);

  useEffect(() => {
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      if (previewSelectionTimer.current) {
        clearTimeout(previewSelectionTimer.current);
      }
      if (frameSyncRaf.current !== null) {
        cancelAnimationFrame(frameSyncRaf.current);
        frameSyncRaf.current = null;
      }
    };
  }, [onSelectionChange]);

  useEffect(() => {
    if (!isVSCode || !config.reportPreviewSelection) {
      return;
    }
    const reportFocus = (focused: boolean) => {
      if (lastReportedFocus.current === focused) {
        return;
      }
      lastReportedFocus.current = focused;
      postMessage('previewFocusChanged', [sourceUri.current, focused]);
    };
    const onFocus = () => reportFocus(true);
    const onBlur = () => reportFocus(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    reportFocus(document.hasFocus());
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [config.reportPreviewSelection, isVSCode, postMessage]);

  /**
   * Clicking the preview reveals the clicked text in the editor, at the same
   * height. Drags, text selections, double clicks, modified clicks and
   * clicks on links or controls are left alone.
   */
  const onPreviewMouseDown = useCallback((event: MouseEvent) => {
    pointerDownPosition.current = { x: event.clientX, y: event.clientY };
  }, []);

  const onPreviewClick = useCallback(
    (event: MouseEvent) => {
      const element = previewElement.current;
      const target = event.target as Element | null;
      const isPlainPrimaryClick =
        isVSCode &&
        !isPresentationMode &&
        !!element &&
        !!target &&
        element.contains(target) &&
        !event.defaultPrevented &&
        event.button === 0 &&
        event.detail <= 1 &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !target.closest(INTERACTIVE_ELEMENTS);
      if (!isPlainPrimaryClick) {
        return;
      }
      const down = pointerDownPosition.current;
      if (
        down &&
        Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4
      ) {
        return;
      }
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) {
        return;
      }

      // Clear any lingering mirrored editor selection highlight or blank-line
      // selection overlay on a plain click inside the preview (browser
      // natively collapses DOM Selection).
      if (sourceSelection.current !== null) {
        sourceSelection.current = null;
        getHighlightApi()?.registry.delete(SELECTION_HIGHLIGHT);
      }
      if (activeBlankSelectionRef.current !== null) {
        clearBlankLineIndicator(true);
      }

      if (
        !config.clickToRevealSource ||
        target.closest(REMOVED_DIFF_SELECTOR)
      ) {
        return;
      }

      const position = findSourcePositionAtPoint(event.clientX, event.clientY);
      if (position) {
        postMessage('revealSourcePosition', [
          sourceUri.current,
          position.line,
          position.character,
          position.screenRatio,
          true,
        ]);
        return;
      }
      // No matching text (an image, a diagram, empty space): reveal the
      // start of the clicked block.
      const block = target.closest('[data-source-line]');
      const line = block ? getDataSourceLine(block) : null;
      if (line !== null) {
        postMessage('revealSourcePosition', [
          sourceUri.current,
          line,
          0,
          event.clientY / getWindowHeight(),
          true,
        ]);
      }
    },
    [
      clearBlankLineIndicator,
      config.clickToRevealSource,
      findSourcePositionAtPoint,
      isPresentationMode,
      isVSCode,
      postMessage,
    ],
  );

  useEffect(() => {
    const onResize = () => {
      if (activeBlankSelectionRef.current) {
        positionBlankLineIndicator();
      }
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, [positionBlankLineIndicator]);

  useEffect(() => {
    if (activeBlankSelectionRef.current) {
      positionBlankLineIndicator();
    }
  }, [positionBlankLineIndicator, zoomLevel]);

  useEffect(() => {
    return () => {
      clearBlankLineIndicator(false);
    };
  }, [clearBlankLineIndicator]);

  useEffect(() => {
    document.addEventListener('mousedown', onPreviewMouseDown);
    document.addEventListener('click', onPreviewClick);
    return () => {
      document.removeEventListener('mousedown', onPreviewMouseDown);
      document.removeEventListener('click', onPreviewClick);
    };
  }, [onPreviewClick, onPreviewMouseDown]);

  /**
   * Drop the preview text index, the scroll map and the reading anchor
   * whenever the preview content changes — a MathJax that arrives late
   * typesets the page in place, and every line below a formula moves — and
   * re-highlight the editor selection in the new content.
   *
   * A web font that lands changes the layout and nothing in the page: a line
   * with a formula is taller until MathJax's font is in, so once it lands
   * the lines below it are higher than a scroll map built before says. The
   * observer does not fire for it, so the map is dropped when the font
   * arrives.
   */
  useEffect(() => {
    const element = previewElement.current;
    if (!element) {
      return;
    }
    let frame = 0;
    const observer = new MutationObserver(() => {
      domTextIndex.current = null;
      scrollMap.current = null;
      sidebarReadingAnchor.current = null;
      if (sourceSelection.current && !frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          highlightSourceSelection();
        });
      }
    });
    observer.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const dropScrollMap = () => {
      scrollMap.current = null;
    };
    document.fonts.addEventListener('loadingdone', dropScrollMap);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', dropScrollMap);
      cancelAnimationFrame(frame);
    };
  }, [highlightSourceSelection]);

  /**
   * Keyboard events
   */
  useEffect(() => {
    document.addEventListener('keydown', onKeydownEventHandler);
    return () => {
      document.removeEventListener('keydown', onKeydownEventHandler);
    };
  }, [onKeydownEventHandler]);

  /**
   * Window resize event
   */
  useEffect(() => {
    window.addEventListener('resize', onResizeEventHandler);
    return () => {
      window.removeEventListener('resize', onResizeEventHandler);
    };
  }, [onResizeEventHandler]);

  /**
   * Message
   */
  useEffect(() => {
    window.addEventListener('message', onMessageEventHandler);
    return () => {
      window.removeEventListener('message', onMessageEventHandler);
    };
  }, [onMessageEventHandler]);

  /**
   * Scroll
   */
  useEffect(() => {
    const element = previewElement.current;
    if (!isPresentationMode && element) {
      window.addEventListener('scroll', scrollPreview);
    }
    return () => {
      if (!isPresentationMode && element) {
        window.removeEventListener('scroll', scrollPreview);
      }
    };
  }, [isPresentationMode, scrollPreview]);

  useEffect(() => {
    if (!isVSCode) {
      postMessage('setZoomLevel', [sourceUri.current, zoomLevel]);
    }
  }, [isVSCode, postMessage, zoomLevel]);

  /**
   * Apply zoom level to the document body and counter-zoom fixed elements
   * so they remain at their original size.
   */
  useEffect(() => {
    document.body.style.zoom = String(zoomLevel);
    sidebarReadingAnchor.current = null;
    // The scroll map is in the pixels the window scrolls in, which the zoom changes.
    scrollMap.current = null;

    if (zoomLevel !== 1) {
      const counterZoom = 1 / zoomLevel;
      const els = document.querySelectorAll<HTMLElement>('.fixed, .contexify');
      for (const el of els) {
        // Skip nested .contexify (submenus) — they inherit the
        // parent's counter-zoom automatically.
        if (
          el.classList.contains('contexify') &&
          el.parentElement?.closest('.contexify')
        ) {
          el.style.zoom = '';
          continue;
        }
        el.style.zoom = String(counterZoom);
      }
    } else {
      const els = document.querySelectorAll<HTMLElement>('.fixed, .contexify');
      for (const el of els) {
        el.style.zoom = '';
      }
    }
  }, [zoomLevel]);

  /**
   * Counter-zoom newly added fixed / context-menu elements via
   * MutationObserver so late-rendered DOM stays consistent.
   *
   * Coalesce mutations through requestAnimationFrame so a burst of
   * subtree changes (mermaid / wavedrom / tikz layout, in particular,
   * fires dozens of mutations per render) only triggers one
   * full-document `querySelectorAll` per frame instead of one per
   * mutation.
   */
  useEffect(() => {
    let rafHandle = 0;
    const apply = () => {
      rafHandle = 0;
      if (zoomLevel === 1) {
        return;
      }
      const counterZoom = 1 / zoomLevel;
      const els = document.querySelectorAll<HTMLElement>('.fixed, .contexify');
      for (const el of els) {
        if (
          el.classList.contains('contexify') &&
          el.parentElement?.closest('.contexify')
        ) {
          el.style.zoom = '';
          continue;
        }
        el.style.zoom = String(counterZoom);
      }
    };
    const observer = new MutationObserver(() => {
      if (zoomLevel === 1) return;
      if (rafHandle) return;
      rafHandle = requestAnimationFrame(apply);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (rafHandle) cancelAnimationFrame(rafHandle);
    };
  }, [zoomLevel]);

  /**
   * Ctrl+wheel (Cmd+wheel on macOS) zoom handler.
   */
  useEffect(() => {
    if (config.mouseWheelZoom === false) {
      return;
    }
    const handler = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY < 0) {
        zoomIn();
      } else {
        zoomOut();
      }
    };
    document.addEventListener('wheel', handler, {
      passive: false,
      capture: true,
    });
    return () => {
      document.removeEventListener('wheel', handler, {
        capture: true,
      } as EventListenerOptions);
    };
  }, [config.mouseWheelZoom, zoomIn, zoomOut]);

  /**
   * On load
   */
  useEffect(() => {
    if (
      !previewElement.current ||
      !hiddenPreviewElement.current ||
      !sourceUri.current
    ) {
      return;
    }
    if (document.body.hasAttribute('data-html')) {
      previewElement.current.innerHTML = sanitizePreviewHtml(
        document.body.getAttribute('data-html') ?? '',
      );
      document.body.removeAttribute('data-html');
    }
    if (document.body.hasAttribute('data-markdown')) {
      const markdown = document.body.getAttribute('data-markdown') ?? '';
      setMarkdown(markdown);
      markdownRef.current = markdown;
    }

    if (!isPresentationMode) {
      const isDarkColorScheme = window.matchMedia(
        '(prefers-color-scheme: dark)',
      ).matches;

      postMessage('webviewFinishLoading', [
        {
          uri: sourceUri.current,
          systemColorScheme: isDarkColorScheme ? 'dark' : 'light',
        },
      ]);
    } else {
      config.scrollSync = true; // <= force to enable scrollSync for presentation
      initPresentationEvent();
    }

    // Make it possible for interactive vega to load local data files. Only
    // for the VS Code webview, where `sourceUri` is a file the base URL can
    // meaningfully resolve against. In the serve server and the standalone
    // wiki a <base> pointing at a local path hijacks every relative and
    // root-relative URL (preview images became file:///C:/files/… and
    // broke), so it is skipped there.
    if (!config.isServerApp && !config.isWiki) {
      const base = document.createElement('base');
      if (sourceUri.current) {
        base.href = sourceUri.current;
      }
      document.head.appendChild(base);
    }
  }, [
    config,
    initPresentationEvent,
    isPresentationMode,
    postMessage,
    sanitizePreviewHtml,
  ]);

  useEffect(() => {
    if (previewElement.current) {
      const isLightTheme = isBackgroundColorLight(document.body);
      setTheme(isLightTheme ? 'light' : 'dark');

      // NOTE: Don't set `data-theme` attribute below because it will override all the styles
      document.body.setAttribute(
        'data-preview-theme',
        isLightTheme ? 'light' : 'dark',
      );
      applyColorSchemeToPictures(
        previewElement.current,
        isLightTheme ? 'light' : 'dark',
      );
    }
  }, [
    config.previewTheme,
    config.revealjsTheme,
    config.codeBlockTheme,
    config.globalCss,
    // Re-detect the background color after each preview update, since note
    // content may carry its own styles. `markdown` changes on every update;
    // do NOT depend on the rendered HTML string here (multi-MB on large
    // documents).
    markdown,
  ]);

  // NOTE: This is for debugging
  useEffect(() => {
    window['setHighlightElement'] = function (element: HTMLElement) {
      element.classList.add('highlight-line');
      setHighlightElement(element);
    };
  }, []);

  useEffect(() => {
    if (highlightElementBeingEdited) {
      highlightElementBeingEdited.classList.add(
        'highlight-element-being-edited',
      );

      return () => {
        highlightElementBeingEdited.classList.remove(
          'highlight-element-being-edited',
        );
      };
    }
  }, [highlightElementBeingEdited]);

  useEffect(() => {
    writeLocalStorage(
      showSidebarTocStorageKey,
      showSidebarTocPreference ? '1' : '0',
    );
  }, [showSidebarTocPreference]);

  // The hover highlight now lingers on the last hovered block (so the "..."
  // action button stays anchored while the pointer crosses gaps between
  // blocks). Clear it — and the button — once the pointer leaves the
  // preview entirely.
  useEffect(() => {
    if (isMouseOverPreview) {
      return;
    }
    document
      .querySelectorAll('.highlight-line, .highlight-active')
      .forEach((element) => {
        element.classList.remove('highlight-line', 'highlight-active');
      });
    setHighlightElement(null);
  }, [isMouseOverPreview]);

  useEffect(() => {
    if (notice === undefined) {
      return;
    }
    // Long enough to actually read (the zen-mode editor notice explains a
    // two-step remedy), and the alert's close button dismisses it early.
    const timer = setTimeout(() => {
      setNotice(undefined);
    }, 10000);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  return {
    sanitizePreviewHtml,
    backlinks,
    backlinksElement,
    bindAnchorElementsClickEvent,
    clickSidebarTocButton,
    config,
    contextMenuId,
    enablePreviewZenMode,
    getHighlightElementLineRange,
    getOpenSourcePosition,
    hiddenPreviewElement,
    highlightElement,
    highlightElementBeingEdited,
    isLoadingBacklinks,
    isLoadingPreview,
    isMobile,
    isMouseOverPreview,
    isPresentationMode,
    isRefreshingPreview,
    isShowingTranslation,
    isVSCode,
    isVSCodeWebExtension,
    isWiki,
    markdown,
    markdownEditorExpanded,
    notice,
    postMessage,
    previewElement,
    previewSyncSource,
    refreshBacklinks,
    setHighlightElementBeingEdited,
    setIsMouseOverPreview,
    setMarkdownEditorExpanded,
    setNotice,
    setShowBacklinks,
    setShowImageHelper,
    showBacklinks,
    showContextMenu,
    showImageHelper,
    showSidebarToc,
    sidebarTocElement,
    sidebarTocHtml,
    onSidebarResized,
    sourceScheme,
    sourceUri,
    theme,
    zoomIn,
    zoomLevel,
    zoomOut,
    resetZoom,
  };
});

export default PreviewContainer;
