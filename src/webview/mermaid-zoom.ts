/**
 * Click a Mermaid diagram to view it fitted to the window. While it is open:
 *
 * - wheel, trackpad pinch or two fingers: zoom around the pointer
 * - drag: pan
 * - `0`: the fitted view again; `1`: the size Mermaid laid it out at
 * - `+` / `-`: zoom around the center of the window
 * - click or tap without dragging, or `Escape`: close
 *
 * One script for the preview, which loads it from the build directory, and for
 * an HTML export, which carries it inline (`src/markdown-engine/index.ts`). It
 * stands alone: it reads nothing of the note or the configuration, and builds
 * the overlay from a clone of the diagram, never from a string of HTML. The
 * styles are in `styles/mermaid-zoom.less`.
 */

interface View {
  scale: number;
  x: number;
  y: number;
}

declare global {
  interface Window {
    /** Set once the script runs, so that a page that has it twice opens one overlay. */
    __mpeMermaidZoom?: boolean;
  }
}

/** The outermost `<svg>` only: some diagrams nest more of them (icons). */
const DIAGRAM = 'div.mermaid > svg';
/** In px: a pointer that moves further is dragging, not clicking. */
const CLICK_TOLERANCE = 4;
/** How much of the window the fitted diagram takes. */
const FIT_MARGIN = 0.95;
/** A small diagram is not opened larger than this times its own size. */
const MAX_INITIAL_SCALE = 2.5;
const KEY_ZOOM_STEP = 1.25;
/** Keep in step with the transitions of `styles/mermaid-zoom.less`. */
const ANIMATION_MS = 200;
const SCROLL_KEYS = new Set([
  ' ',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]);

const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The overlay that is open or closing, if there is one. */
let current: { closing: boolean; finish: () => void } | null = null;

/**
 * Styles reach a diagram through its ancestors (`.markdown-preview .mermaid
 * .nodeLabel` in a user's style.less), and Mermaid measured its labels with
 * them, so a clone without those ancestors can have its labels cut off. Put the
 * clone into wrappers with the classes of the ancestors: selectors match, and
 * `display: contents` keeps their layout out of the overlay.
 */
function withAncestorsOf(source: Element, clone: SVGSVGElement): Element {
  let outermost: Element = clone;
  for (
    let element = source.parentElement;
    element && element !== document.body;
    element = element.parentElement
  ) {
    const wrapper = document.createElement(element.tagName);
    wrapper.className = element.className;
    wrapper.style.display = 'contents';
    wrapper.appendChild(outermost);
    outermost = wrapper;
  }
  return outermost;
}

/** The background the page is painted on: `<html>`'s, else `<body>`'s. */
function pageBackground(): string {
  for (const element of [document.documentElement, document.body]) {
    const color = getComputedStyle(element).backgroundColor;
    if (color && color !== 'transparent' && !/,\s*0\)$/.test(color)) {
      return color;
    }
  }
  return '#fff';
}

/**
 * Hide the scrollbar of the window but keep the space it takes, so that the
 * page does not shift. `scrollbar-gutter` reaches the window from `<html>`
 * alone, `overflow` from `<body>` where `<html>` has none of its own (an
 * export sets it on `<body>`).
 */
function lockScroll(): () => void {
  const root = document.documentElement;
  const scroller =
    getComputedStyle(root).overflow === 'visible' ? document.body : root;
  const gutter = root.style.getPropertyValue('scrollbar-gutter');
  const { overflow } = scroller.style;
  const { scrollX, scrollY } = window;
  if (window.innerWidth > root.clientWidth) {
    root.style.setProperty('scrollbar-gutter', 'stable');
  }
  scroller.style.overflow = 'hidden';
  return () => {
    scroller.style.overflow = overflow;
    root.style.setProperty('scrollbar-gutter', gutter);
    if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
      window.scrollTo(scrollX, scrollY);
    }
  };
}

function open(source: SVGSVGElement): void {
  const viewBox = source.viewBox.baseVal;
  const rect = source.getBoundingClientRect();
  const width = viewBox?.width || rect.width || 1;
  const height = viewBox?.height || rect.height || 1;

  // The clone keeps the ids: Mermaid scopes the styles of a diagram by the id
  // of its svg, and refers to its arrowheads by theirs.
  const svg = source.cloneNode(true) as SVGSVGElement;
  svg.classList.add('mpe-mermaid-zoom-target');
  source.classList.add('mpe-mermaid-zoom-source-hidden');

  const backdrop = document.createElement('div');
  backdrop.className = 'mpe-mermaid-zoom-backdrop';
  backdrop.style.background = pageBackground();

  const overlay = document.createElement('div');
  overlay.className = 'mpe-mermaid-zoom-overlay';
  overlay.append(backdrop, withAncestorsOf(source, svg));
  // The preview zooms its page with a `zoom` on <body>; the overlay is in the
  // pixels of the window.
  const bodyZoom = parseFloat(
    getComputedStyle(document.body).getPropertyValue('zoom'),
  );
  if (bodyZoom && bodyZoom !== 1) {
    overlay.style.setProperty('zoom', String(1 / bodyZoom));
  }

  let view: View = { scale: 1, x: 0, y: 0 };
  let fitScale = 1;
  /** Zoomed or panned by the user: a resize of the window leaves it alone. */
  let adjusted = false;
  let animating = false;
  let timer = 0;

  /**
   * At rest the diagram has its real size. A browser scales a bitmap for
   * `transform: scale()`, which blurs text and lines, so that is for the
   * animations alone.
   */
  function drawAtRest(): void {
    svg.style.width = `${width * view.scale}px`;
    svg.style.height = `${height * view.scale}px`;
    svg.style.transform = `translate(${view.x}px, ${view.y}px)`;
  }

  function drawScaled(): void {
    svg.style.width = `${width}px`;
    svg.style.height = `${height}px`;
    svg.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  }

  /** End an animation where it was going. */
  function settle(): void {
    window.clearTimeout(timer);
    animating = false;
    svg.classList.remove('mpe-mermaid-zoom-animating');
    drawAtRest();
  }

  function show(next: View, animate: boolean): void {
    if (!animate || prefersReducedMotion()) {
      view = next;
      settle();
      return;
    }
    if (!animating) {
      drawScaled();
      svg.getBoundingClientRect(); // The transition starts from here.
      svg.classList.add('mpe-mermaid-zoom-animating');
      animating = true;
    }
    view = next;
    drawScaled();
    window.clearTimeout(timer);
    timer = window.setTimeout(settle, ANIMATION_MS + 50);
  }

  function fit(animate: boolean): void {
    const { innerWidth, innerHeight } = window;
    fitScale = Math.min(
      Math.min(innerWidth / width, innerHeight / height) * FIT_MARGIN,
      MAX_INITIAL_SCALE,
    );
    adjusted = false;
    show(
      {
        scale: fitScale,
        x: (innerWidth - width * fitScale) / 2,
        y: (innerHeight - height * fitScale) / 2,
      },
      animate,
    );
  }

  /**
   * Zoom with the point of the diagram at (`x`, `y`) kept in place, or taken to
   * (`toX`, `toY`).
   */
  function zoom(
    wanted: number,
    x: number,
    y: number,
    {
      animate = false,
      toX = x,
      toY = y,
    }: { animate?: boolean; toX?: number; toY?: number } = {},
  ): void {
    const scale = Math.min(
      Math.max(wanted, Math.min(fitScale / 2, 1)),
      Math.max(fitScale * 10, 4),
    );
    const ratio = scale / view.scale;
    adjusted = true;
    show(
      {
        scale,
        x: toX - (x - view.x) * ratio,
        y: toY - (y - view.y) * ratio,
      },
      animate,
    );
  }

  /** Where the overlay has the diagram exactly over the one of the page. */
  function overSource(): View | null {
    const box = source.getBoundingClientRect();
    if (!source.isConnected || !box.width || !box.height) {
      return null;
    }
    const scale = Math.min(box.width / width, box.height / height);
    return {
      scale,
      x: box.left + (box.width - width * scale) / 2,
      y: box.top + (box.height - height * scale) / 2,
    };
  }

  /** The pointers that are down: one pans, two zoom. */
  const pointers = new Map<number, { x: number; y: number }>();
  /** What the pointers did since the first went down is not a click. */
  let moved = false;

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) {
      return;
    }
    if (!pointers.size) {
      moved = false;
    }
    if (animating) {
      settle();
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    moved = moved || pointers.size > 1;
    overlay.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent): void {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) {
      return;
    }
    const from = { ...pointer };
    const to = { x: event.clientX, y: event.clientY };
    if (!moved && Math.hypot(to.x - from.x, to.y - from.y) <= CLICK_TOLERANCE) {
      return;
    }
    moved = true;
    overlay.classList.add('mpe-mermaid-zoom-dragging');
    Object.assign(pointer, to);

    if (pointers.size === 1) {
      adjusted = true;
      show(
        {
          scale: view.scale,
          x: view.x + to.x - from.x,
          y: view.y + to.y - from.y,
        },
        false,
      );
      return;
    }
    const [first, second] = [...pointers.values()];
    if (pointer !== first && pointer !== second) {
      return;
    }
    const other = pointer === first ? second : first;
    const distance = (point: { x: number; y: number }) =>
      Math.max(Math.hypot(point.x - other.x, point.y - other.y), 1);
    zoom(
      (view.scale * distance(to)) / distance(from),
      (from.x + other.x) / 2,
      (from.y + other.y) / 2,
      { toX: (to.x + other.x) / 2, toY: (to.y + other.y) / 2 },
    );
  }

  function onPointerEnd(event: PointerEvent): void {
    pointers.delete(event.pointerId);
    if (!pointers.size) {
      overlay.classList.remove('mpe-mermaid-zoom-dragging');
    }
  }

  // On `click`, not on `pointerup`: a tap sends its click after that, which
  // would land on the page and could open the diagram again.
  function onClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    // The second click of a double-click lands here; the first one opened it.
    if (!moved && event.detail < 2) {
      close();
    }
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    event.stopPropagation();
    // A trackpad pinch is a wheel with ctrlKey and small steps.
    const delta = event.deltaY * (event.deltaMode === 1 ? 33 : 1);
    const rate = event.ctrlKey ? 0.01 : 0.0015;
    zoom(view.scale * Math.exp(-delta * rate), event.clientX, event.clientY);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const center = [window.innerWidth / 2, window.innerHeight / 2] as const;
    switch (event.key) {
      case 'Escape':
        close();
        break;
      case '0':
        fit(true);
        break;
      case '1':
        zoom(1, ...center, { animate: true });
        break;
      case '+':
      case '=':
        zoom(view.scale * KEY_ZOOM_STEP, ...center, { animate: true });
        break;
      case '-':
      case '_':
        zoom(view.scale / KEY_ZOOM_STEP, ...center, { animate: true });
        break;
      default:
        if (!SCROLL_KEYS.has(event.key)) {
          return;
        }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function onResize(): void {
    if (!adjusted) {
      fit(false);
    }
  }

  // On the window, ahead of the preview's own Ctrl+wheel zoom.
  const wheelOptions = { capture: true, passive: false };

  function close(): void {
    if (state.closing) {
      return;
    }
    state.closing = true;
    window.removeEventListener('wheel', onWheel, wheelOptions);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('keydown', onKeyDown, true);
    if (prefersReducedMotion()) {
      finish();
      return;
    }
    overlay.classList.add('mpe-mermaid-zoom-closing');
    overlay.classList.remove('mpe-mermaid-zoom-shown');
    const end = overSource();
    if (end) {
      show(end, true);
    }
    closeTimer = window.setTimeout(finish, ANIMATION_MS + 50);
  }

  let closeTimer = 0;
  function finish(): void {
    window.clearTimeout(timer);
    window.clearTimeout(closeTimer);
    overlay.remove();
    source.classList.remove('mpe-mermaid-zoom-source-hidden');
    unlockScroll();
    current = null;
  }

  overlay.addEventListener('pointerdown', onPointerDown);
  overlay.addEventListener('pointermove', onPointerMove);
  overlay.addEventListener('pointerup', onPointerEnd);
  overlay.addEventListener('pointercancel', onPointerEnd);
  overlay.addEventListener('click', onClick);
  // `touch-action: none` alone does not keep every iOS Safari from scrolling or
  // zooming the page under the overlay.
  overlay.addEventListener('touchmove', (event) => event.preventDefault(), {
    passive: false,
  });
  window.addEventListener('wheel', onWheel, wheelOptions);
  window.addEventListener('resize', onResize);
  document.addEventListener('keydown', onKeyDown, true);

  const state = { closing: false, finish };
  current = state;
  document.body.appendChild(overlay);
  const unlockScroll = lockScroll();

  const start = overSource();
  if (start) {
    show(start, false);
  }
  overlay.getBoundingClientRect(); // The backdrop fades in from here.
  overlay.classList.add('mpe-mermaid-zoom-shown');
  fit(!!start);
}

function onDocumentClick(event: MouseEvent): void {
  // A modified click is left to the page.
  if (
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element)
  ) {
    return;
  }
  const diagram = event.target.closest<SVGSVGElement>(DIAGRAM);
  // The links of a diagram keep working.
  if (
    !diagram ||
    diagram.closest('.mpe-mermaid-zoom-overlay') ||
    event.target.closest('a')
  ) {
    return;
  }
  // A drag that selects text of a label ends with a click too.
  const selection = window.getSelection();
  if (
    selection &&
    !selection.isCollapsed &&
    selection.getRangeAt(0).intersectsNode(diagram)
  ) {
    return;
  }
  if (current && !current.closing) {
    return;
  }
  current?.finish();
  event.preventDefault();
  event.stopPropagation();
  open(diagram);
}

if (!window.__mpeMermaidZoom) {
  window.__mpeMermaidZoom = true;
  // For the whole document: the preview draws its diagrams anew on every edit.
  document.addEventListener('click', onDocumentClick, true);
}

export {};
