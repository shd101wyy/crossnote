import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { escape } from 'html-escaper';
import { build } from 'esbuild';
import {
  lateScrollEvents,
  nextPaint,
  scrollAnimationDriver,
} from './scroll-animation';
import { startServer, TestServer } from './server';

/**
 * Scroll sync of the real preview container, in a document with a bar above
 * the preview and a padding, so that no position is taken for granted, and
 * with the preview zoomed by a CSS `zoom` on `<body>`, as its zoom buttons do.
 *
 * The zoom scales the preview. From Chromium 128 on, and in current Firefox
 * and Safari, it scales what `getBoundingClientRect()` reports too, so that a
 * rectangle is in the pixels the window scrolls in. Before, it did not: a
 * rectangle stayed in the pixels of the element. Such an engine is had in
 * the tests by making rectangles unzoomed again (`legacyRects`). Scroll sync
 * has to hold at every zoom, on both
 * (vscode-markdown-preview-enhanced#2455).
 */

const SOURCE_URI = 'file:///tmp/scroll-sync.md';
const PARAGRAPHS = 200;
const FILLER =
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ';
/** Paragraphs that read the same, so that only where they are in the document tells which one is meant. */
const REPEATED = [40, 65, 100];
/** Two blocks without text (images, diagrams) and a link to a heading come after this paragraph. */
const AFTER_IMAGES = 120;
/** A block hidden by a style comes after this paragraph. */
const AFTER_HIDDEN = 100;
/**
 * The heading the links go to comes before this paragraph. What follows it
 * has to fill more than a window at every zoom, whatever the font, for the
 * heading to reach the top of the window.
 */
const BEFORE_HEADING = 150;
/** A link back up to the heading comes after this paragraph. */
const AFTER_BACK_LINK = 185;
/** Blocks without a source line, after the last block with one. */
const TRAILING_BLOCKS = 5;
/** The ratio from the top of the editor that the extension sends for a line in the middle of it. */
const TOP_RATIO = 0.372;
/** What the preview leaves above a heading it scrolls up to. */
const HEADING_TOP_WHEN_SCROLLING_UP = 32;

const paragraph = (i: number) =>
  `${REPEATED.includes(i) ? 'Repeat after me.' : `Paragraph ${i}.`}${FILLER}${FILLER}${FILLER}`;

/**
 * A long document and its HTML, laid out as the engine lays it out: each
 * block starts at the source line its `data-source-line` (one-based) names.
 */
function createDocument() {
  const source: string[] = [];
  const html: string[] = [];
  const lineOf: Record<string, number> = {};
  /**
   * Add the block that the source line `markdown` starts, given as the
   * element the engine renders it to.
   */
  const add = (name: string, markdown: string, element: string) => {
    const line = source.length;
    lineOf[name] = line;
    source.push(...markdown.split('\n'), '');
    html.push(
      element.replace('>', ` data-line="0" data-source-line="${line + 1}">`),
    );
  };
  for (let i = 0; i < PARAGRAPHS; i++) {
    if (i === AFTER_HIDDEN) {
      add(
        'hidden block',
        '![](hidden.png)',
        '<div class="tall concealed"></div>',
      );
    }
    if (i === AFTER_IMAGES) {
      add('first image', '![](first.png)', '<div class="tall"></div>');
      add('second image', '![](second.png)', '<div class="tall"></div>');
      add(
        'link down',
        '[jump](#chapter)',
        '<p><a class="down" href="#chapter">jump</a></p>',
      );
    }
    if (i === BEFORE_HEADING) {
      add('heading', '## Chapter', '<h2 id="chapter">Chapter</h2>');
    }
    if (i === AFTER_BACK_LINK) {
      add(
        'link up',
        '[back](#chapter)',
        '<p><a class="up" href="#chapter">back</a></p>',
      );
    }
    add(`paragraph ${i}`, paragraph(i), `<p>${escape(paragraph(i))}</p>`);
  }
  // A paragraph written across two source lines: its block names the first.
  const wrapped = `${FILLER}${FILLER}\n${FILLER}`;
  add('wrapped paragraph', wrapped, `<p>${escape(wrapped)}</p>`);
  lineOf['second line of the wrapped paragraph'] =
    lineOf['wrapped paragraph'] + 1;
  // A code block: its block names its fence line, which shows no text.
  const code = `${FILLER}\n${FILLER}`;
  add(
    'code block',
    `\`\`\`\n${code}\n\`\`\``,
    `<pre><code>${escape(code)}</code></pre>`,
  );
  lineOf['last line of the code block'] = lineOf['code block'] + 2;
  // What follows shifts the text of a block against the source's text, as a
  // preview really does. An address in angle brackets is a tag to the
  // source's text — dropped — and a link in the preview: the block renders
  // longer. A formula is in the source's text with the names of its commands,
  // which MathJax does not render: the block renders shorter. An entity such
  // as `&alpha;` is dropped from the source's text and is a letter in the
  // preview.
  const address = `https://example.com/${'a'.repeat(64)}`;
  const link = `<a href="${address}">${address}</a>`;
  const matrix = `$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}`;
  // A block that renders 158 characters longer than it is written, before its
  // other text. The copy in the block before it is then nearer to where its
  // text is expected than its own text is.
  add(
    'longer block',
    `<${address}> <${address}> ${FILLER}`,
    `<p>${link} ${link}${escape(FILLER)}</p>`,
  );
  // A block that renders 24 characters shorter than it is written, before its
  // last two repetitions of the filler. The last repetition is the first
  // match from where its text is expected, and the one before that place is
  // the nearer.
  add(
    'shorter block',
    `${FILLER}${matrix}${FILLER}${FILLER}`,
    `<p>${escape(FILLER)}<span class="math">abcd</span>${escape(FILLER)}${escape(FILLER)}</p>`,
  );
  // A block that renders 96 characters shorter than it is written, before its
  // last word. Where that word is expected is past the end of the block,
  // nearer to a match in the block after it than to the word: a paragraph of
  // the filler alone, on two lines.
  add(
    'shorter block on its last word',
    `${matrix}${matrix}${matrix}${matrix}${FILLER}`,
    `<p><span class="math">${'abcd'.repeat(4)}</span>${escape(FILLER)}</p>`,
  );
  add(
    'two lines of the filler',
    `${FILLER}\n${FILLER}`,
    `<p>${escape(FILLER)}<br>${escape(FILLER)}</p>`,
  );
  // A task list, as the engine lays it out: the list and each item name their
  // line, and the checkbox of an item does too, for clicking. The second task
  // renders longer than it is written, so the third is not where it is
  // counted from the line of the list.
  const task = (at: number, text: string) =>
    `<li data-source-line="${at + 1}"><input type="checkbox" class="task-list-item-checkbox" data-source-line="${at + 1}">${text}</li>`;
  const taskList = source.length;
  source.push(
    `- [ ] ${FILLER}`,
    `- [ ] <${address}> ${FILLER}`,
    `- [ ] ${FILLER}`,
    '',
  );
  html.push(
    `<ul data-source-line="${taskList + 1}">${task(
      taskList,
      escape(FILLER),
    )}${task(taskList + 1, `${link}${escape(FILLER)}`)}${task(
      taskList + 2,
      escape(FILLER),
    )}</ul>`,
  );
  lineOf['task list'] = taskList;
  lineOf['second task'] = taskList + 1;
  lineOf['third task'] = taskList + 2;
  // A block of raw HTML that names no source line, after a paragraph of the
  // same text that renders longer than it is written: a match in that
  // paragraph is not where the text of the line is, though its block is the
  // one the line is counted from, and the nearest to where the scroll map
  // expects the line. Blank lines follow the block, so that no text of another
  // block is nearer, in lines, to the place the scroll map gives its text.
  add(
    'paragraph before raw html',
    `${'&alpha;'.repeat(31)}${FILLER}`,
    `<p>${'α'.repeat(31)}${escape(FILLER)}</p>`,
  );
  const raw = source.length;
  source.push('<div id="raw">', FILLER, '</div>', '', '', '');
  html.push(`<div id="raw">${escape(FILLER)}</div>`);
  lineOf['text in raw html'] = raw + 1;
  // A list item with a paragraph, a code block and text after the code. The
  // paragraph renders longer than it is written, so the text of the code is
  // not where it is counted from the start of the item: it is where it is
  // counted from its own fence, whose line the code block names and which
  // shows no text. The text after the code is on a line that names no
  // element: the element before that line is the code block, which ends
  // before it.
  const item = source.length;
  source.push(
    `- <${address}> ${FILLER}`,
    '',
    '  ```',
    `  ${FILLER}`,
    '  ```',
    '',
    `  ${FILLER}`,
    '',
  );
  html.push(
    `<ul data-source-line="${item + 1}"><li data-source-line="${item + 1}"><p data-source-line="${item + 1}">${link}${escape(FILLER)}</p><pre id="in-code" data-source-line="${item + 3}"><code>${escape(FILLER)}</code></pre><p id="after-code">${escape(FILLER)}</p></li></ul>`,
  );
  lineOf['item with code'] = item;
  lineOf['the code'] = item + 3;
  lineOf['text after the code'] = item + 6;

  // A paragraph of the filler alone, longer than the matches that are kept
  // of one text: 320 repetitions.
  const long = FILLER.repeat(320);
  add('long paragraph', long, `<p>${escape(long)}</p>`);
  // Content the source has no line for, and blank lines after the last block
  // and before the last line.
  const trailing = '<div class="tall"></div>'.repeat(TRAILING_BLOCKS);
  source.push('', '', '');
  lineOf['last block'] = lineOf['long paragraph'];
  lineOf['after the last block'] = source.length - 2;
  lineOf['last line'] = source.length - 1;
  return {
    markdown: source.join('\n'),
    totalLineCount: source.length,
    html: html.join('\n') + trailing,
    /** How many blocks with a source line the document has. */
    blockCount: (html.join('\n').match(/data-source-line="/g) ?? []).length,
    lineOf,
  };
}

interface HostMessage {
  command?: string;
  args?: unknown[];
}

/** What the page keeps for the tests. */
interface TestWindow {
  __hostMessages: HostMessage[];
  /** The pixels the window scrolls in per pixel of a rectangle. */
  rectScale(): number;
}

type PageWindow = Window & TestWindow;

let server: TestServer;
let previewHarnessJs: string;

test.beforeAll(async () => {
  server = await startServer();
  const { outputFiles } = await build({
    entryPoints: [path.resolve(__dirname, 'preview-container-harness.tsx')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
  });
  previewHarnessJs = outputFiles[0].text;
});

test.afterAll(async () => {
  await server?.close();
});

/**
 * Open the preview zoomed to `zoomLevel`, showing the document. Errors the
 * page throws are collected in `pageErrors`.
 *
 * With `legacyRects`, rectangles are unzoomed by the page, as an engine
 * before Chromium 128 reports them.
 */
async function openPreview(
  page: Page,
  pageErrors: string[],
  zoomLevel: number,
  legacyRects: boolean,
  {
    /**
     * The document is laid out while the preview is first rendered. It is
     * not in a frame that is hidden with `display: none` meanwhile, as a tab
     * of the crossnote server app and the wiki can be.
     */
    laidOutAtFirst = true,
    /** A selection in the preview tells the editor where it is. */
    clickToRevealSource = false,
    /** The HTML of the first rendering, in place of the document's. */
    html,
    /** Run in the page before the first rendering, in place of a script of the page. */
    beforeFirstRender,
  }: {
    laidOutAtFirst?: boolean;
    clickToRevealSource?: boolean;
    html?: string;
    beforeFirstRender?: () => void;
  } = {},
) {
  const created = createDocument();
  const doc = { ...created, html: html ?? created.html };
  const config = {
    sourceUri: SOURCE_URI,
    cursorLine: 0,
    isVSCode: true,
    scrollSync: true,
    zoomLevel,
    enablePreviewContextMenu: false,
    clickToRevealSource,
  };
  await page.route(`${server.url}/scroll-sync.html`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8">
    <meta id="crossnote-data" data-config="${escape(JSON.stringify(config))}">
    <style>
      html, body { margin: 0; padding: 0; }
      .hidden-preview { display: none; }
      .bar { height: 32px; }
      .markdown-preview { position: relative; box-sizing: border-box; max-width: 800px; margin: 0 auto; padding: 20px 40px; }
      p, h2 { line-height: 24px; margin: 0 0 20px; }
      .tall { height: 600px; }
      .concealed { display: none; }
    </style>
  </head>
  <body class="preview-container">
    <div class="bar"></div>
    <script src="${server.url}/webview/preview.js"></script>
  </body>
</html>`,
    }),
  );
  await page.route(`${server.url}/webview/preview.js`, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: previewHarnessJs }),
  );
  await page.addInitScript((legacyRects) => {
    const hostWindow = window as unknown as PageWindow & {
      acquireVsCodeApi: () => {
        postMessage(message: unknown): void;
        getState(): unknown;
        setState(): undefined;
      };
    };
    hostWindow.__hostMessages = [];
    hostWindow.acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => {
        hostWindow.__hostMessages.push(message as HostMessage);
      },
      getState: () => null,
      setState: () => undefined,
    });

    const elementRect = Element.prototype.getBoundingClientRect;
    const rangeRect = Range.prototype.getBoundingClientRect;
    /** Whether a CSS `zoom` scales what `getBoundingClientRect()` reports. */
    const zoomScalesRects = (() => {
      let found: boolean | undefined;
      return () => {
        if (found === undefined) {
          const plain = document.createElement('div');
          plain.style.cssText =
            'position:absolute;top:0;left:0;width:10px;height:10px;visibility:hidden';
          const zoomed = plain.cloneNode() as HTMLElement;
          zoomed.style.zoom = '2';
          document.body.append(plain, zoomed);
          // Nothing is measured where nothing is laid out.
          const plainWidth = elementRect.call(plain).width;
          if (plainWidth > 0) {
            found = elementRect.call(zoomed).width > plainWidth * 1.5;
          }
          plain.remove();
          zoomed.remove();
        }
        return found;
      };
    })();
    /** The zoom a node, or a range, is under: its own and that of its ancestors. */
    const zoomOf = (node: Node | Range): number => {
      let zoom = 1;
      const start = (node as Range).startContainer ?? node;
      for (
        let el =
          start.nodeType === 1 ? (start as Element) : start.parentElement;
        el;
        el = el.parentElement
      ) {
        zoom *= parseFloat((el as HTMLElement).style.zoom) || 1;
      }
      return zoom;
    };
    if (legacyRects) {
      // Such an engine has no `caretPositionFromPoint`.
      Object.defineProperty(document, 'caretPositionFromPoint', {
        value: undefined,
        configurable: true,
      });
      /** The rectangle as an engine before Chromium 128 reports it. */
      const unzoomed = (box: DOMRect, node: Node | Range): DOMRect => {
        if (!zoomScalesRects()) {
          return box;
        }
        const zoom = zoomOf(node);
        return zoom === 1
          ? box
          : new DOMRect(
              box.x / zoom,
              box.y / zoom,
              box.width / zoom,
              box.height / zoom,
            );
      };
      Element.prototype.getBoundingClientRect = function () {
        return unzoomed(elementRect.call(this), this);
      };
      Range.prototype.getBoundingClientRect = function () {
        return unzoomed(rangeRect.call(this), this);
      };
    }
    hostWindow.rectScale = () =>
      legacyRects || !zoomScalesRects()
        ? parseFloat(document.body.style.zoom) || 1
        : 1;
  }, legacyRects);
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto(`${server.url}/scroll-sync.html`);
  if (beforeFirstRender) {
    await page.evaluate(beforeFirstRender);
  }
  if (!laidOutAtFirst) {
    await page.evaluate(() => {
      document.documentElement.style.display = 'none';
    });
  }
  await renderDocument(page, doc);
  // The class is set once the first rendering is through.
  await expect
    .poll(() =>
      page
        .locator(
          '.markdown-preview:not(.hidden-preview).rendered [data-source-line]',
        )
        .count(),
    )
    .toBe(doc.blockCount);
  const lineOf: Record<string, number> = {
    ...doc.lineOf,
    total: doc.totalLineCount,
  };
  return lineOf;
}

/** Send `doc` to the preview as the extension does after an edit. */
function renderDocument(page: Page, doc: ReturnType<typeof createDocument>) {
  return postToPreview(page, {
    command: 'updateHtml',
    html: doc.html,
    id: '',
    class: 'rendered',
    totalLineCount: doc.totalLineCount,
    tocHTML: '',
    sourceUri: SOURCE_URI,
    sourceScheme: 'file',
    markdown: doc.markdown,
  });
}

function clickInPreview(page: Page, selector: string) {
  return page.evaluate(
    (selector) =>
      (
        document.querySelector(`.markdown-preview ${selector}`) as HTMLElement
      ).click(),
    selector,
  );
}

/** The block at source `line` (counted from 0), in the preview that is shown. */
const blockOf = (line: number) =>
  `.markdown-preview:not(.hidden-preview) [data-source-line="${line + 1}"]`;

/**
 * Select the characters from `start` to `end` of the text of `block`, a
 * selector, counted over its text nodes, as selecting in the preview does.
 */
function selectText(page: Page, block: string, start: number, end: number) {
  return textAt(page, block, start, end, true);
}

function postToPreview(page: Page, message: object) {
  return page.evaluate((message) => {
    window.postMessage(message, '*');
  }, message);
}

/**
 * Scroll as the extension has the preview when the editor cursor moves to
 * `line`: to the text at its column when the column is known, else to the
 * block the line starts.
 */
function syncToLine(page: Page, line: number, column?: number) {
  return postToPreview(page, {
    command: 'changeTextEditorSelection',
    line,
    ...(column === undefined ? {} : { character: column }),
    topRatio: TOP_RATIO,
  });
}

/** Where the blocks at the source lines are, in the pixels the window scrolls in. */
async function blockTops(
  page: Page,
  lines: number[],
): Promise<Array<{ block: number; text: number; height: number }>> {
  return page.evaluate((lines) => {
    const scale = (window as unknown as PageWindow).rectScale();
    return lines.map((line) => {
      const block = document.querySelector(
        `.markdown-preview:not(.hidden-preview) [data-source-line="${line + 1}"]`,
      ) as HTMLElement;
      const rect = block.getBoundingClientRect();
      const firstText = document
        .createTreeWalker(block, NodeFilter.SHOW_TEXT)
        .nextNode() as Text;
      const range = document.createRange();
      range.setStart(firstText, 0);
      range.setEnd(firstText, 1);
      const textRect = range.getBoundingClientRect();
      return {
        block: rect.top * scale,
        text: (textRect.top + textRect.height / 2) * scale,
        height: rect.height * scale,
      };
    });
  }, lines);
}

/**
 * Where a scroll to the source line `line` has put that line in the window,
 * from the top of the block at `line`: `TOP_RATIO` of the window when it is
 * the block itself.
 */
async function whereTheLineWasPut(
  page: Page,
  line: number,
  height: number,
): Promise<number> {
  const [{ block }] = await blockTops(page, [line]);
  return TOP_RATIO * height - block;
}

/** Document y of the top of the block at source `line`. */
function blockDocumentTop(page: Page, line: number): Promise<number> {
  return blockTops(page, [line]).then(([{ block }]) =>
    page.evaluate((block) => block + document.documentElement.scrollTop, block),
  );
}

/** Document y of the end of the document. */
function documentEnd(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollHeight);
}

/** How far the window is from the end of the document. */
function distanceToEnd(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      document.documentElement.scrollHeight -
      document.documentElement.scrollTop -
      window.innerHeight,
  );
}

/**
 * The arguments of the message the preview has most recently posted by
 * `command`, when it has posted one.
 */
function revealedArgs(
  page: Page,
  command: string,
): Promise<unknown[] | undefined> {
  return page.evaluate((command) => {
    const messages = (window as unknown as PageWindow).__hostMessages;
    return messages
      .filter((message) => message.command === command)
      .map((message) => message.args ?? [])
      .pop();
  }, command);
}

function windowHeight(page: Page): Promise<number> {
  return page.evaluate(() => window.innerHeight);
}

/** The zoom of the preview, as its element has it. */
function previewZoom(page: Page): Promise<number> {
  return page.evaluate(() => parseFloat(document.body.style.zoom));
}

/**
 * Scroll as the extension has the preview scroll to the editor position
 * `line`, and expect the block at `line`, or its first character, to sit
 * `TOP_RATIO` of the way down the window.
 */
async function expectLineAtRatio(
  page: Page,
  line: number,
  by: 'block' | 'text',
  height: number,
  message: string,
) {
  await syncToLine(page, line, by === 'text' ? 0 : undefined);
  // Within a pixel: the scroll map is kept in whole pixels.
  await expect
    .poll(
      async () =>
        Math.abs((await blockTops(page, [line]))[0][by] - TOP_RATIO * height),
      { message },
    )
    .toBeLessThan(1);
}

/**
 * Scroll the window so that the block at source `line` is `y` from the top
 * of the window, and wait until it stays there: the preview may still be
 * scrolling the window to a position of its own.
 */
function putBlockAt(page: Page, line: number, y: number) {
  return page.evaluate(
    ({ line, y }) =>
      new Promise<void>((resolve) => {
        const scale = (window as unknown as PageWindow).rectScale();
        const block = document.querySelector(
          `.markdown-preview:not(.hidden-preview) [data-source-line="${line + 1}"]`,
        ) as HTMLElement;
        const top = () => block.getBoundingClientRect().top * scale;
        const put = () => {
          document.documentElement.scrollTop += top() - y;
        };
        put();
        let stillFrames = 0;
        const check = () => {
          // Within a pixel: the window scrolls in whole ones.
          if (Math.abs(top() - y) > 1) {
            stillFrames = 0;
            put();
          } else if (++stillFrames === 10) {
            return resolve();
          }
          // The preview ignores the scrolls made while it animates one of
          // its own: each frame scrolls by nothing, for an event of its own
          // once that is over.
          const at = document.documentElement.scrollTop;
          document.documentElement.scrollTop = at - 1;
          document.documentElement.scrollTop = at;
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
    { line, y },
  );
}

for (const legacyRects of [false, true]) {
  // At a zoom of 1 the two kinds of engine agree.
  const zooms = legacyRects ? [1.5, 0.5] : [1, 1.5, 0.5];
  const engine = legacyRects ? ', rectangles as before Chromium 128' : '';

  for (const zoomLevel of zooms) {
    test(`the editor position scrolls the preview to its line at zoom ${zoomLevel}${engine}`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      const lineOf = await openPreview(
        page,
        pageErrors,
        zoomLevel,
        legacyRects,
      );
      const height = await windowHeight(page);
      // Far down the document, then back up near its top.
      for (const name of ['paragraph 100', 'paragraph 20']) {
        const line = lineOf[name];

        // From elsewhere in the document, to the block the line starts.
        await putBlockAt(page, lineOf['paragraph 150'], height / 2);
        await expectLineAtRatio(
          page,
          line,
          'block',
          height,
          `${name} at zoom ${zoomLevel}, by its block`,
        );

        // With the column, to the text itself.
        await putBlockAt(page, lineOf['paragraph 150'], height / 2);
        await expectLineAtRatio(
          page,
          line,
          'text',
          height,
          `${name} at zoom ${zoomLevel}, by its text`,
        );
      }

      // A block hidden by a style has no position of its own: its line is
      // put between the blocks around it, wherever the window was when the
      // scroll map was built.
      await putBlockAt(page, lineOf['paragraph 150'], height / 2);
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await syncToLine(page, lineOf['hidden block']);
      await expect
        .poll(
          async () => {
            const [before, after] = await blockTops(page, [
              lineOf['paragraph 99'],
              lineOf['paragraph 100'],
            ]);
            const put = await whereTheLineWasPut(
              page,
              lineOf['paragraph 99'],
              height,
            );
            return put > 0 && put < after.block - before.block;
          },
          { message: `the hidden block at zoom ${zoomLevel}` },
        )
        .toBe(true);

      // A line after the last block, but not the last one, is put between
      // the block and the bottom of the preview, at its share of the way.
      await syncToLine(page, lineOf['after the last block']);
      const [lastBlock, lastLine, total] = [
        lineOf['last block'],
        lineOf['last line'],
        lineOf.total,
      ];
      await expect
        .poll(
          async () => {
            const [top, end] = await Promise.all([
              blockDocumentTop(page, lastBlock),
              documentEnd(page),
            ]);
            const share =
              ((end - top) * (lastLine - 1 - lastBlock)) / (total - lastBlock);
            return Math.abs(
              (await whereTheLineWasPut(page, lastBlock, height)) - share,
            );
          },
          { message: `the lines after the last block at zoom ${zoomLevel}` },
        )
        .toBeLessThan(1);

      // The last line scrolls to the end of the document.
      await syncToLine(page, lineOf['last line']);
      await expect
        .poll(() => distanceToEnd(page), {
          message: `the last line at zoom ${zoomLevel}`,
        })
        .toBeLessThan(1);

      expect(pageErrors).toEqual([]);
    });

    test(`the preview scroll reveals the line in view at zoom ${zoomLevel}${engine}`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      const lineOf = await openPreview(
        page,
        pageErrors,
        zoomLevel,
        legacyRects,
        {
          clickToRevealSource: true,
        },
      );
      const height = await windowHeight(page);
      // Either end of the repeated paragraphs: the one in view is the one
      // revealed, not the one nearer to where the scroll map is off to.
      for (const name of ['paragraph 40', 'paragraph 100']) {
        await putBlockAt(page, lineOf[name], height / 2);
        await expect
          .poll(
            async () => (await revealedArgs(page, 'revealSourcePosition'))?.[1],
            { message: `${name} at zoom ${zoomLevel}` },
          )
          .toBe(lineOf[name]);
        // The text found is where the editor is told it is: at the middle
        // of the window, a little below it in the first line of the
        // paragraph.
        expect(
          (await revealedArgs(page, 'revealSourcePosition'))?.[3],
          `${name} at zoom ${zoomLevel}, its place in the window`,
        ).toBeCloseTo(
          (await blockTops(page, [lineOf[name]]))[0].text / height,
          5,
        );
      }

      // No text near the middle of the window: the line of the block there.
      await putBlockAt(page, lineOf['second image'], height / 2);
      await expect
        .poll(async () => (await revealedArgs(page, 'revealLine'))?.[1], {
          message: `the text-less block at zoom ${zoomLevel}`,
        })
        .toBe(lineOf['second image']);

      // A selection in the preview tells the editor where it is, in the
      // pixels of the window too.
      const line = lineOf['paragraph 40'];
      await putBlockAt(page, line, height / 2);
      await selectText(page, blockOf(line), 0, 5);
      await expect
        .poll(
          async () =>
            Math.abs(
              Number((await revealedArgs(page, 'selectSourceRange'))?.[5]) -
                (await blockTops(page, [line]))[0].text / height,
            ),
          {
            message: `the selection at zoom ${zoomLevel}, its place in the window`,
          },
        )
        .toBeLessThan(2 / height);

      // A link to a heading further down brings the heading to the top.
      await clickInPreview(page, 'a.down');
      await expect
        .poll(
          async () =>
            Math.abs((await blockTops(page, [lineOf['heading']]))[0].block),
          { message: `the link down at zoom ${zoomLevel}` },
        )
        .toBeLessThan(1);

      // A link back up to the heading brings it a little below the top,
      // with its whole height: the window was below it.
      await putBlockAt(page, lineOf['link up'], 100);
      await clickInPreview(page, 'a.up');
      await expect
        .poll(
          async () => {
            const [heading] = await blockTops(page, [lineOf['heading']]);
            return Math.abs(
              heading.block - heading.height - HEADING_TOP_WHEN_SCROLLING_UP,
            );
          },
          { message: `the link up at zoom ${zoomLevel}` },
        )
        .toBeLessThan(1);

      expect(pageErrors).toEqual([]);
    });
  }

  test(`the preview is in sync after it first rendered where nothing is laid out${engine}`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const lineOf = await openPreview(page, pageErrors, 1.5, legacyRects, {
      laidOutAtFirst: false,
    });
    const height = await windowHeight(page);
    await page.evaluate(() => {
      document.documentElement.style.display = '';
    });
    // The preview is rendered again, as after an edit: the block of the
    // rendering in place is marked, to know when it is gone.
    await page.evaluate(() => {
      const block = document.querySelector(
        '.markdown-preview:not(.hidden-preview) [data-source-line]',
      ) as HTMLElement;
      block.dataset.firstRendering = '';
    });
    await renderDocument(page, createDocument());
    await expect
      .poll(
        () =>
          page
            .locator(
              '.markdown-preview:not(.hidden-preview) [data-first-rendering]',
            )
            .count(),
        { message: 'the preview is rendered again' },
      )
      .toBe(0);

    await putBlockAt(page, lineOf['paragraph 150'], height / 2);
    await expectLineAtRatio(
      page,
      lineOf['paragraph 100'],
      'block',
      height,
      'paragraph 100 after the preview was first rendered unseen',
    );
    await putBlockAt(page, lineOf['link up'], 100);
    await clickInPreview(page, 'a.up');
    await expect
      .poll(
        async () => {
          const [heading] = await blockTops(page, [lineOf['heading']]);
          return Math.abs(
            heading.block - heading.height - HEADING_TOP_WHEN_SCROLLING_UP,
          );
        },
        { message: 'the link up after the preview was first rendered unseen' },
      )
      .toBeLessThan(1);

    expect(pageErrors).toEqual([]);
  });

  test(`the preview keeps in sync after its zoom changes${engine}`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const lineOf = await openPreview(page, pageErrors, 1, legacyRects);
    const height = await windowHeight(page);
    // The preview throws its scroll map away 2s after the first rendering,
    // as images may have loaded since. That has to be over: it would throw
    // away a map that a zoom should have.
    await expect
      .poll(() => page.evaluate(() => performance.now() > 2100))
      .toBe(true);
    // A different editor position at each zoom: the preview does not scroll
    // again to the position it has already synced to.
    const positions: Array<[number, string, string]> = [
      [1.5, 'paragraph 100', 'paragraph 20'],
      [0.5, 'paragraph 110', 'paragraph 30'],
      [1, 'paragraph 120', 'paragraph 10'],
    ];
    for (const [zoomLevel, far, near] of positions) {
      const zoom = await previewZoom(page);
      const command =
        zoomLevel === 1 ? 'resetZoom' : zoomLevel > zoom ? 'zoomIn' : 'zoomOut';
      for (let i = 0; i < Math.round(Math.abs(zoomLevel - zoom) * 10); i++) {
        await postToPreview(page, { command });
      }
      await expect
        .poll(async () => Math.abs((await previewZoom(page)) - zoomLevel), {
          message: `zoomed to ${zoomLevel}`,
        })
        .toBeLessThan(1e-6);

      await putBlockAt(page, lineOf['paragraph 150'], height / 2);
      await expectLineAtRatio(
        page,
        lineOf[far],
        'block',
        height,
        `${far} after zooming to ${zoomLevel}, by its block`,
      );
      await putBlockAt(page, lineOf['paragraph 150'], height / 2);
      await expectLineAtRatio(
        page,
        lineOf[near],
        'text',
        height,
        `${near} after zooming to ${zoomLevel}, by its text`,
      );
    }

    expect(pageErrors).toEqual([]);
  });
}

test('a forced sync without a column reaches the line the preview last showed', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false);
  const height = await windowHeight(page);
  const line = lineOf['paragraph 40'];
  // The line was revealed to the preview by its block, as it is when the
  // editor's column is not known, and the preview was scrolled away from it
  // since. The cursor is on that line still, out of the editor's view: the
  // extension then asks for the sync without a column (#652).
  await putBlockAt(page, lineOf['paragraph 150'], height / 2);
  await expectLineAtRatio(
    page,
    line,
    'block',
    height,
    'paragraph 40 by its block',
  );
  await putBlockAt(page, lineOf['paragraph 150'], height / 2);

  await postToPreview(page, {
    command: 'changeTextEditorSelection',
    line,
    forced: true,
  });
  // Within a pixel: the scroll map is kept in whole pixels.
  await expect
    .poll(
      async () =>
        Math.abs((await blockTops(page, [line]))[0].block - TOP_RATIO * height),
      {
        message: 'paragraph 40 again, forced and without a column',
      },
    )
    .toBeLessThan(1);

  expect(pageErrors).toEqual([]);
});

/**
 * The characters from `start` to `end` of the text of `block`, a selector,
 * counted over its text nodes: selected in the page when `select` is set.
 * Returns the window y of the middle of the first one, in the pixels the
 * window scrolls in.
 */
function textAt(
  page: Page,
  block: string,
  start: number,
  end: number,
  select: boolean = false,
) {
  return page.evaluate(
    ({ block, start, end, select }) => {
      const scale = (window as unknown as PageWindow).rectScale();
      const element = document.querySelector(block) as HTMLElement;
      const point = (offset: number): [Node, number] => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const length = (node as Text).data.length;
          if (offset < length) {
            return [node, offset];
          }
          offset -= length;
        }
        throw new Error(`no character ${offset} in the block`);
      };
      const range = document.createRange();
      range.setStart(...point(start));
      range.setEnd(...point(end));
      if (select) {
        const selection = window.getSelection() as Selection;
        selection.removeAllRanges();
        selection.addRange(range);
      }
      const rect = range.getClientRects()[0];
      return (rect.top + rect.height / 2) * scale;
    },
    { block, start, end, select },
  );
}

/** Window y of the middle of the character `column` of the text of `block`, a selector. */
function textMiddleAt(page: Page, block: string, column: number) {
  return textAt(page, block, column, column + 1);
}

test('the preview scroll reveals the paragraph in view when its text repeats more often than matches are kept', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The filler repeats 300 times before paragraph 100 and 120 before
  // paragraph 40: more than matches are kept, and fewer.
  for (const name of ['paragraph 100', 'paragraph 40']) {
    const line = lineOf[name];
    const blockHeight = await page.evaluate(
      (line) =>
        (
          document.querySelector(
            `.markdown-preview:not(.hidden-preview) [data-source-line="${line + 1}"]`,
          ) as HTMLElement
        ).getBoundingClientRect().height,
      line,
    );
    // The middle of the window is 70 % down the paragraph, in its filler.
    await putBlockAt(page, line, height / 2 - blockHeight * 0.7);
    await expect
      .poll(
        async () => (await revealedArgs(page, 'revealSourcePosition'))?.[1],
        {
          message: `${name}, its repeated text in view`,
        },
      )
      .toBe(line);
  }

  // Text selected in the preview is selected in the editor: in the third
  // filler of the paragraph, where its text repeats everywhere else.
  const line = lineOf['paragraph 100'];
  const start = 'Repeat after me.'.length + FILLER.length * 2 + 20;
  const end = start + 10;
  await putBlockAt(page, line, height / 2);
  await selectText(page, blockOf(line), start, end);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      {
        message: 'the selection in the third filler of paragraph 100',
      },
    )
    .toEqual([line, start, line, end]);

  expect(pageErrors).toEqual([]);
});

test('a paragraph written across two source lines is in sync on its second line too', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The paragraph comes after the others: its text, the filler, has repeated
  // 600 times before it.
  const first = lineOf['wrapped paragraph'];
  const second = lineOf['second line of the wrapped paragraph'];
  // The line break is a character of the text node.
  const column = 20;
  const inTextNode = FILLER.length * 2 + 1 + column;
  await syncToLine(page, second, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(first), inTextNode)) -
            TOP_RATIO * height,
        ),
      { message: 'the second line of the paragraph, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(first), inTextNode, inTextNode + 10);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection in the second line of the paragraph' },
    )
    .toEqual([second, column, second, column + 10]);

  expect(pageErrors).toEqual([]);
});

test('a code block is in sync on its lines', async ({ page }) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The block names the fence line, which shows no text. The code is the
  // filler, which has repeated more than 600 times before the block.
  const first = lineOf['code block'];
  // Its second line of code.
  const second = lineOf['last line of the code block'];
  // The line break is a character of the text node.
  const column = 20;
  const inTextNode = FILLER.length + 1 + column;
  await syncToLine(page, second, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(first), inTextNode)) -
            TOP_RATIO * height,
        ),
      { message: 'the second line of the code block, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(first), inTextNode, inTextNode + 10);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection in the second line of the code block' },
    )
    .toEqual([second, column, second, column + 10]);

  expect(pageErrors).toEqual([]);
});

test('the first characters of a paragraph are in sync when the text before them repeats everywhere else', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The paragraph is the filler alone, which the 200 paragraphs before it
  // end with too: the text around its first characters reads the same at
  // the end of every one of them.
  const line = lineOf['wrapped paragraph'];
  await syncToLine(page, line, 2);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(line), 2)) - TOP_RATIO * height,
        ),
      { message: 'the first characters of the paragraph, by their text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(line), 0, 10);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection in the first characters of the paragraph' },
    )
    .toEqual([line, 0, line, 10]);

  expect(pageErrors).toEqual([]);
});

test('a block whose text renders longer than it is written is in sync', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The block renders 158 characters more than it is written, before its
  // text: the addresses in angle brackets are not in the source's text. Where
  // its text is expected in the block is 158 characters off.
  const line = lineOf['longer block'];
  // In a word of the filler, after the addresses: where the block's text is
  // 158 characters off.
  const word = FILLER.indexOf('onsectetur');
  const address = `https://example.com/${'a'.repeat(64)}`;
  const column = `<${address}> <${address}> `.length + word;
  const inText = address.length * 2 + 1 + word;
  await syncToLine(page, line, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(line), inText)) -
            TOP_RATIO * height,
        ),
      { message: 'the text after the addresses, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(line), inText, inText + 10);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection after the addresses' },
    )
    .toEqual([line, column, line, column + 10]);

  expect(pageErrors).toEqual([]);
});

test('a block whose text renders shorter than it is written is in sync', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The block renders 24 characters less than it is written, before its last
  // two repetitions of the filler: where its text is expected in the block is
  // 24 characters past it.
  const line = lineOf['shorter block'];
  // In a word of the filler, in the first repetition after the formula: where
  // the block's text is 24 characters off.
  const word = FILLER.indexOf('onsectetur');
  const matrix = `$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}`;
  const column = FILLER.length + matrix.length + word;
  const inText = FILLER.length + 'abcd'.length + word;
  await syncToLine(page, line, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(line), inText)) -
            TOP_RATIO * height,
        ),
      { message: 'the text after the formula, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(line), inText, inText + 10);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection after the formula' },
    )
    .toEqual([line, column, line, column + 10]);

  expect(pageErrors).toEqual([]);
});

test('a block that renders much shorter than it is written is in sync on its last word', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The block renders 96 characters less than it is written, before its last
  // word: where that word is expected is past the end of the block.
  const line = lineOf['shorter block on its last word'];
  const word = FILLER.lastIndexOf('aliqua');
  const matrix = `$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}`;
  const column = matrix.length * 4 + word;
  const inText = 'abcd'.repeat(4).length + word;
  await syncToLine(page, line, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(line), inText)) -
            TOP_RATIO * height,
        ),
      { message: 'the last word, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(line), inText, inText + 'aliqua'.length);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection of the last word' },
    )
    .toEqual([line, column, line, column + 'aliqua'.length]);

  expect(pageErrors).toEqual([]);
});

test('a sync reaches the text far into a paragraph that repeats', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  const line = lineOf['long paragraph'];
  // In its 300th repetition: not among the 200 matches that are kept when
  // the text is looked for from the start of the paragraph.
  const column = FILLER.length * 300 + 20;
  await syncToLine(page, line, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(line), column)) -
            TOP_RATIO * height,
        ),
      { message: 'far into the paragraph, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(line), column, column + 10);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection far into the paragraph' },
    )
    .toEqual([line, column, line, column + 10]);

  expect(pageErrors).toEqual([]);
});

test('a task list is in sync in a note whose text repeats', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The items read the same, and the second of them renders longer than it is
  // written, as its address in angle brackets is not in the source's text.
  // The third item and its checkbox name the third item's line, as the list
  // names the first: the text of an item is counted from its own line. The
  // column is the start of a word, counted from the start of the line, past
  // the `- [ ] `.
  const third = lineOf['third task'];
  const word = FILLER.indexOf('onsectetur');
  const column = '- [ ] '.length + word;
  await syncToLine(page, third, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(third), word)) - TOP_RATIO * height,
        ),
      { message: 'the third task, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, blockOf(third), word, word + 10);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection in the third task' },
    )
    .toEqual([third, column, third, column + 10]);

  expect(pageErrors).toEqual([]);
});

test('a block of raw HTML that names no line is in sync', async ({ page }) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The block comes after a paragraph of the same text: a match in that
  // paragraph is not where the text of the line is, though its block is the
  // one the line is counted from, and the nearest to where the scroll map
  // expects the line. The column is the start of a word.
  const line = lineOf['text in raw html'];
  const raw = '.markdown-preview:not(.hidden-preview) #raw';
  await syncToLine(page, line, 62);
  await expect
    .poll(
      async () =>
        Math.abs((await textMiddleAt(page, raw, 62)) - TOP_RATIO * height),
      { message: 'the text in the raw HTML, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, raw, 62, 72);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection in the raw HTML' },
    )
    .toEqual([line, 62, line, 72]);

  expect(pageErrors).toEqual([]);
});

test('a code block in a list item and the text after it are in sync', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    clickToRevealSource: true,
  });
  const height = await windowHeight(page);
  // The item's paragraph has an address in angle brackets in it: the text of
  // the code is 79 characters past where it is counted from the start of the
  // item. The code block names the line of its fence, which shows no text.
  // The column is counted from the start of the indented line, to a word.
  const code = lineOf['the code'];
  const inCode = '.markdown-preview:not(.hidden-preview) #in-code';
  await syncToLine(page, code, 62);
  await expect
    .poll(
      async () =>
        Math.abs((await textMiddleAt(page, inCode, 62)) - TOP_RATIO * height),
      { message: 'the code in the list item, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, inCode, 62, 72);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection in the code' },
    )
    .toEqual([code, '  '.length + 62, code, '  '.length + 72]);

  // The text after the code is on a line that names no element: the element
  // before the line is the code block, which ends before it and holds a copy
  // of the text; the list around both has the text of the line.
  const line = lineOf['text after the code'];
  const after = '.markdown-preview:not(.hidden-preview) #after-code';
  const column = '  '.length + 62;
  await syncToLine(page, line, 62);
  await expect
    .poll(
      async () =>
        Math.abs((await textMiddleAt(page, after, 62)) - TOP_RATIO * height),
      { message: 'the text after the code, by its text' },
    )
    .toBeLessThan(1);

  await selectText(page, after, 62, 72);
  await expect
    .poll(
      async () => (await revealedArgs(page, 'selectSourceRange'))?.slice(1, 5),
      { message: 'the selection after the code' },
    )
    .toEqual([line, column, line, column + 10]);

  expect(pageErrors).toEqual([]);
});

test('a sync reaches the text of a paragraph whose text repeats more often than matches are kept', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false);
  const height = await windowHeight(page);
  const line = lineOf['paragraph 100'];
  // In the third filler of the paragraph, far from the words that tell it
  // apart.
  const column = 'Repeat after me.'.length + FILLER.length * 2 + 20;
  await syncToLine(page, line, column);
  await expect
    .poll(
      async () =>
        Math.abs(
          (await textMiddleAt(page, blockOf(line), column)) -
            TOP_RATIO * height,
        ),
      {
        message: 'the third filler of paragraph 100',
      },
    )
    .toBeLessThan(1);

  expect(pageErrors).toEqual([]);
});

/** How many positions the preview has revealed to the editor so far. */
function reveals(page: Page): Promise<number> {
  return page.evaluate(() => {
    const messages = (window as unknown as PageWindow).__hostMessages;
    return messages.filter(
      (message) =>
        message.command === 'revealLine' ||
        message.command === 'revealSourcePosition',
    ).length;
  });
}

test('a scroll event of the animation that comes after its frame guard does not stop the animation', async ({
  page,
}) => {
  // The preview leaves the scroll events of its own animation alone for one
  // animation frame. The webview of VS Code can deliver such an event a
  // frame later (#657): taken for a scroll of the user, it stopped the
  // animation and had the editor follow the place it stopped at.
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false);
  const height = await windowHeight(page);
  const line = lineOf['paragraph 100'];
  await putBlockAt(page, lineOf['paragraph 20'], height / 2);
  const animation = await scrollAnimationDriver(page);
  const lateScroll = await lateScrollEvents(page);
  const before = await reveals(page);
  await syncToLine(page, line);

  // Every tick's scroll event comes after the frame that ends its guard.
  for (let ticks = 0; (await animation.pending()) > 0; ticks++) {
    expect(ticks).toBeLessThan(20);
    await animation.tick();
    await nextPaint(page);
    expect(await lateScroll.deliver()).toBe(true);
  }
  await lateScroll.stop();

  // Within a pixel: the scroll map is kept in whole pixels.
  await expect
    .poll(
      async () =>
        Math.abs((await blockTops(page, [line]))[0].block - TOP_RATIO * height),
      { message: 'paragraph 100 after its scroll events came late' },
    )
    .toBeLessThan(1);
  // The editor was not told of the place the animation passed through.
  expect(await reveals(page)).toBe(before);
  expect(pageErrors).toEqual([]);
});

test('a scroll of the user to where the animation ended is still told to the editor', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false);
  const height = await windowHeight(page);
  const animation = await scrollAnimationDriver(page);
  await syncToLine(page, lineOf['paragraph 100']);
  await animation.settle();
  const end = await page.evaluate(() => document.documentElement.scrollTop);

  // The user scrolls away, then back to where the animation ended.
  await putBlockAt(page, lineOf['paragraph 20'], height / 2);
  const before = await reveals(page);
  await page.evaluate((top) => window.scrollTo(0, top), end);
  await expect
    .poll(() => reveals(page), { message: 'the editor is told of the scroll' })
    .toBeGreaterThan(before);

  expect(pageErrors).toEqual([]);
});

/** The blocks at the end of the document that no source line names. */
const TRAILING_BLOCKS_HTML = '<div class="tall"></div>'.repeat(TRAILING_BLOCKS);

/**
 * The document with a Mermaid diagram in place of those blocks. Until
 * Mermaid has drawn the diagram, the page is that much shorter.
 */
const documentWithDiagram = (code: string) =>
  createDocument().html.replace(
    TRAILING_BLOCKS_HTML,
    `<div class="mermaid">${code}</div>`,
  );

/** The page with Mermaid standing in for its own Mermaid. */
interface MermaidWindow {
  /** How many diagrams Mermaid has been asked to parse. */
  mermaidParses: number;
  /** How many diagrams Mermaid has been asked to draw. */
  mermaidRenders: number;
  /** Have Mermaid answer the parse it was asked last. */
  releaseMermaidParse(): void;
}

/**
 * In the page: Mermaid, which draws the first diagram 600 pixels tall and
 * every one after it 300. It answers the first parse at once, that of the
 * preview's first rendering, and a later one only when
 * `releaseMermaidParse` is called: a refresh waits for that parse once its
 * page is in place and before it puts the window back, as it does while
 * Mermaid draws.
 */
function standInForMermaid() {
  const host = window as unknown as MermaidWindow & { mermaid: unknown };
  let release: () => void = () => {};
  host.mermaidParses = 0;
  host.mermaidRenders = 0;
  host.releaseMermaidParse = () => release();
  host.mermaid = {
    parse: () => {
      host.mermaidParses += 1;
      return new Promise<void>((resolve) => {
        if (host.mermaidParses === 1) {
          resolve();
        } else {
          release = resolve;
        }
      });
    },
    render: async () => {
      host.mermaidRenders += 1;
      const height = host.mermaidRenders === 1 ? 600 : 300;
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="${height}"><rect width="300" height="${height}" fill="#ccc"></rect></svg>`,
      };
    },
  };
}

function mermaidParses(page: Page) {
  return page.evaluate(
    () => (window as unknown as MermaidWindow).mermaidParses,
  );
}

function releaseMermaidParse(page: Page) {
  return page.evaluate(() =>
    (window as unknown as MermaidWindow).releaseMermaidParse(),
  );
}

for (const lateEvents of [false, true]) {
  const events = lateEvents
    ? ', its scroll event coming after the frame guard'
    : '';

  test(`a refresh that leaves the page shorter does not have the editor follow${events}`, async ({
    page,
  }) => {
    // A refresh replaces the page. When the new page is shorter than the
    // window's place in the old one, the browser moves the window to the end
    // of the page and sends a scroll event. Taken for a scroll of the user's,
    // it had the editor scroll to the middle of what is in view, taking the
    // line being edited out of sight (#685).
    const pageErrors: string[] = [];
    const lineOf = await openPreview(page, pageErrors, 1, false);
    const height = await windowHeight(page);
    const animation = await scrollAnimationDriver(page);
    // The cursor is on the last line: the window is at the end of the page.
    await syncToLine(page, lineOf['last line']);
    await animation.settle();
    expect(await distanceToEnd(page)).toBeLessThan(1);
    const lateScroll = lateEvents ? await lateScrollEvents(page) : null;
    const before = await reveals(page);

    // The blocks at the end of the page are gone.
    const shorter = createDocument().html.replace(
      TRAILING_BLOCKS_HTML,
      '<div class="end"></div>',
    );
    await renderDocument(page, { ...createDocument(), html: shorter });
    const shown = '.markdown-preview:not(.hidden-preview)';
    await expect(page.locator(`${shown} .end`)).toHaveCount(1);
    await nextPaint(page);
    if (lateScroll) {
      await nextPaint(page);
      expect(await lateScroll.deliver()).toBe(true);
      await nextPaint(page);
    }

    // The editor was not told of the end of the page, where the window is.
    expect(await reveals(page)).toBe(before);
    expect(await distanceToEnd(page)).toBeLessThan(1);
    await lateScroll?.stop();

    // A scroll of the user's after the refresh is still told to the editor.
    await putBlockAt(page, lineOf['paragraph 150'], height / 2);
    await expect
      .poll(() => reveals(page), {
        message: 'a scroll of the user after the refresh',
      })
      .toBeGreaterThan(before);
    expect(pageErrors).toEqual([]);
  });

  test(`a refresh that moves the window twice does not have the editor follow${events}`, async ({
    page,
  }) => {
    // A diagram is drawn again after the page is in place, and is nothing
    // until it is: the page is shorter, and the window is moved to its end.
    // The diagram drawn is half as tall as the one before, so the refresh,
    // putting the window back where it was, moves it once more: to the end
    // of the page as it is now. Both scrolls are the preview's own.
    const pageErrors: string[] = [];
    const lineOf = await openPreview(page, pageErrors, 1, false, {
      html: documentWithDiagram('graph TD; A-->B'),
      beforeFirstRender: standInForMermaid,
    });
    const height = await windowHeight(page);
    const animation = await scrollAnimationDriver(page);
    const shown = '.markdown-preview:not(.hidden-preview) .mermaid svg';
    await expect(page.locator(shown)).toHaveCount(1);
    // The cursor is on the last line: the window is at the end of the page.
    await syncToLine(page, lineOf['last line']);
    await animation.settle();
    expect(await distanceToEnd(page)).toBeLessThan(1);
    const lateScroll = lateEvents ? await lateScrollEvents(page) : null;
    const before = await reveals(page);

    // The diagram is edited: it is drawn anew.
    await renderDocument(page, {
      ...createDocument(),
      html: documentWithDiagram('graph TD; A-->C'),
    });
    await expect.poll(() => mermaidParses(page)).toBe(2);
    // The page is in place and the window at the end of the shorter page,
    // while the diagram is still drawn.
    await nextPaint(page);
    if (lateScroll) {
      await nextPaint(page);
      expect(await lateScroll.deliver()).toBe(true);
      await nextPaint(page);
    }
    expect(await reveals(page)).toBe(before);
    expect(await distanceToEnd(page)).toBeLessThan(1);

    // Mermaid is done: the window is put back, as far as the page allows.
    await releaseMermaidParse(page);
    await expect(page.locator(shown)).toHaveCount(1);
    await nextPaint(page);
    if (lateScroll) {
      await nextPaint(page);
      expect(await lateScroll.deliver()).toBe(true);
      await nextPaint(page);
    }

    // The editor was not told of where the window was put back either.
    expect(await reveals(page)).toBe(before);
    expect(await distanceToEnd(page)).toBeLessThan(1);
    await lateScroll?.stop();

    // A scroll of the user's after the refresh is still told to the editor.
    await putBlockAt(page, lineOf['paragraph 150'], height / 2);
    await expect
      .poll(() => reveals(page), {
        message: 'a scroll of the user after the refresh',
      })
      .toBeGreaterThan(before);
    expect(pageErrors).toEqual([]);
  });
}

test('a scroll of the user during a refresh has the editor told where the window is put back', async ({
  page,
}) => {
  // The refresh puts the window back where it was before, over a scroll of
  // the user's meanwhile. That scroll is told to the editor, as it was
  // before #685 was fixed: the editor follows where the window is put.
  const pageErrors: string[] = [];
  const lineOf = await openPreview(page, pageErrors, 1, false, {
    html: documentWithDiagram('graph TD; A-->B'),
    beforeFirstRender: standInForMermaid,
  });
  const height = await windowHeight(page);
  const animation = await scrollAnimationDriver(page);
  const shown = '.markdown-preview:not(.hidden-preview) .mermaid svg';
  await expect(page.locator(shown)).toHaveCount(1);
  await syncToLine(page, lineOf['last line']);
  await animation.settle();
  const before = await reveals(page);

  await renderDocument(page, {
    ...createDocument(),
    html: documentWithDiagram('graph TD; A-->C'),
  });
  await expect.poll(() => mermaidParses(page)).toBe(2);
  // The user scrolls while the diagram is drawn.
  await putBlockAt(page, lineOf['paragraph 150'], height / 2);
  const told = await reveals(page);
  expect(told).toBeGreaterThan(before);

  await releaseMermaidParse(page);
  await expect(page.locator(shown)).toHaveCount(1);
  await nextPaint(page);
  // The window is back at the end of the page, and the editor was told of
  // that scroll.
  expect(await distanceToEnd(page)).toBeLessThan(1);
  await expect
    .poll(() => reveals(page), {
      message: 'the editor is told of the window put back',
    })
    .toBeGreaterThan(told);
  expect(pageErrors).toEqual([]);
});
