import * as fs from 'fs';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { build } from 'esbuild';
import { escape } from 'html-escaper';
import less from 'less';
import { startServer, TestServer } from './server';

const SOURCE_URI = 'file:///tmp/preview-control.md';

interface HostMessage {
  command?: string;
  args?: unknown[];
}

interface TestWindow {
  __hostMessages: HostMessage[];
}

type PageWindow = Window & TestWindow;

let server: TestServer;
let previewHarnessJs: string;
let previewCss: string;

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

  const lessSource = fs.readFileSync(
    path.resolve(__dirname, '../../styles/preview.less'),
    'utf8',
  );
  const compiled = await less.render(lessSource, {
    paths: [path.resolve(__dirname, '../../styles')],
  });
  previewCss = compiled.css;
});

test.afterAll(async () => {
  await server?.close();
});

function buildFixtureDoc() {
  const lines: string[] = [
    '# Heading One',
    '',
    'First normal paragraph with distinct wording.',
    '',
    'def',
    '',
    '- **DOMPurify updated** first bullet item.',
    '- Second bullet item in list.',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| Edit | NewVal |',
    '',
  ];
  const fillerParagraphs: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    const lineNo = lines.length + 1;
    const text = `Trailing filler paragraph number ${i} for scroll testing.`;
    lines.push(text, '');
    fillerParagraphs.push(`<p data-source-line="${lineNo}">${text}</p>`);
  }

  const html = [
    '<h1 id="heading-one" data-source-line="1">Heading One</h1>',
    '<p data-source-line="3">First normal paragraph with distinct wording.</p>',
    '<p class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="4">Removed original paragraph block.</p>',
    '<p data-source-line="5" class="mpe-diff-block mpe-diff-added" data-diff-side="modified">def</p>',
    '<ul data-source-line="7">',
    '  <li data-source-line="7"><strong>DOMPurify updated</strong> first bullet item.</li>',
    '  <li data-source-line="8">Second bullet item in list.</li>',
    '</ul>',
    '<table data-source-line="10" class="mpe-diff-block mpe-diff-modified" data-diff-side="modified">',
    '  <thead data-source-line="10"><tr data-source-line="10"><th>Col A</th><th>Col B</th></tr></thead>',
    '  <tbody data-source-line="12">',
    '    <tr data-source-line="12" class="mpe-diff-block mpe-diff-modified" data-diff-side="modified">',
    '      <td>Edit</td>',
    '      <td class="mpe-diff-modified"><div class="mpe-diff-cell-removed mpe-diff-removed" data-diff-side="original">OldVal</div><div class="mpe-diff-cell-added mpe-diff-added" data-diff-side="modified">NewVal</div></td>',
    '    </tr>',
    '  </tbody>',
    '</table>',
    ...fillerParagraphs,
    `<p data-source-line="${lines.length + 1}" class="empty-line final-line end-of-document" style="margin:0;"></p>`,
  ].join('\n');

  return {
    markdown: lines.join('\n'),
    totalLineCount: lines.length,
    html,
  };
}

async function openHarness(
  page: Page,
  {
    clickToRevealSource = false,
    enhancedSelectionStyle = false,
    isDiff = true,
    reportPreviewSelection = true,
    zoomLevel = 0,
    legacyRects = false,
    customDoc,
  }: {
    clickToRevealSource?: boolean;
    enhancedSelectionStyle?: boolean;
    isDiff?: boolean;
    reportPreviewSelection?: boolean;
    zoomLevel?: number;
    legacyRects?: boolean;
    customDoc?: { markdown: string; totalLineCount: number; html: string };
  } = {},
) {
  const doc = customDoc ?? buildFixtureDoc();
  const config = {
    sourceUri: SOURCE_URI,
    cursorLine: 0,
    isVSCode: true,
    scrollSync: true,
    isDiff,
    zoomLevel,
    enablePreviewContextMenu: false,
    clickToRevealSource,
    enhancedSelectionStyle,
    reportPreviewSelection,
  };

  await page.route(`${server.url}/preview-control.html`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8">
    <meta id="crossnote-data" data-config="${escape(JSON.stringify(config))}">
    <link rel="stylesheet" href="${server.url}/styles/preview.css">
    <style>
      html, body { margin: 0; padding: 0; }
      .hidden-preview { display: none; }
      .markdown-preview { max-width: 800px; margin: 0 auto; padding: 20px 40px; }
      p, li, h1 { line-height: 28px; margin: 0 0 12px; }
      li { margin: 0; }
    </style>
  </head>
  <body class="preview-container">
    <script src="${server.url}/webview/preview.js"></script>
  </body>
</html>`,
    }),
  );

  await page.route(`${server.url}/styles/preview.css`, (route) =>
    route.fulfill({ contentType: 'text/css; charset=utf-8', body: previewCss }),
  );

  await page.route(`${server.url}/webview/preview.js`, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: previewHarnessJs }),
  );

  await page.addInitScript((useLegacyRects: boolean) => {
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

    if (useLegacyRects) {
      const elementRect = Element.prototype.getBoundingClientRect;
      const rangeRect = Range.prototype.getBoundingClientRect;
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
  }, legacyRects);

  await page.setViewportSize({ width: 900, height: 500 });
  await page.goto(`${server.url}/preview-control.html`);
  await page.waitForFunction(() =>
    (window as unknown as PageWindow).__hostMessages.some(
      (m) => m.command === 'webviewFinishLoading',
    ),
  );

  await page.evaluate(
    ({ html, markdown, totalLineCount, sourceUri }) => {
      window.postMessage(
        {
          command: 'updateHtml',
          html,
          markdown,
          totalLineCount,
          sourceUri,
          sourceScheme: 'file',
          sidebarTOCHTML: '',
          id: '',
          class: '',
        },
        '*',
      );
    },
    { ...doc, sourceUri: SOURCE_URI },
  );

  await page.waitForSelector('p[data-source-line="5"]');
  return doc;
}

test.describe('webview external preview control & native selection', () => {
  test('revealAndSelectPosition selects modified/original blocks without echoing selectSourceRange, and clearPreviewSelection collapses it', async ({
    page,
  }) => {
    await openHarness(page, {
      clickToRevealSource: true,
      enhancedSelectionStyle: false,
    });

    // Programmatically select modified paragraph at 0-based line 2 (1-based 3)
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 2,
          endLine: 2,
          select: true,
          diffSide: 'modified',
          scroll: true,
        },
        '*',
      );
    });

    await page.waitForFunction(() =>
      (window.getSelection()?.toString() ?? '').includes(
        'First normal paragraph',
      ),
    );
    // Allow any asynchronous selectionchange debounce window to pass so we can
    // prove selectSourceRange is NOT echoed back to the editor.
    await page.waitForTimeout(300);

    const modMessages = await page.evaluate(
      () => (window as unknown as PageWindow).__hostMessages,
    );
    const selMsgs = modMessages.filter(
      (m) => m.command === 'previewSelectionChanged',
    );
    expect(selMsgs.length).toBeGreaterThanOrEqual(1);
    const lastModPayload = selMsgs[selMsgs.length - 1].args?.[1] as {
      diffSide: string;
      selectedText: string;
      range: { start: { line: number }; end: { line: number } } | null;
    };
    expect(lastModPayload.diffSide).toBe('modified');
    expect(lastModPayload.selectedText).toContain('First normal paragraph');
    expect(lastModPayload.range?.start.line).toBe(2);
    expect(modMessages.some((m) => m.command === 'selectSourceRange')).toBe(
      false,
    );

    // Default enhancedSelectionStyle is false: no body class and no block frames.
    expect(
      await page.evaluate(() => ({
        bodyClass: document.body.classList.contains('enhanced-selection-style'),
        framedCount: document.querySelectorAll('.mpe-selected-block').length,
      })),
    ).toEqual({ bodyClass: false, framedCount: 0 });

    // Programmatically select removed original-side block with multi-line endLine
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 3,
          endLine: 5,
          select: true,
          diffSide: 'original',
          scroll: true,
        },
        '*',
      );
    });

    await page.waitForFunction(() =>
      (window.getSelection()?.toString() ?? '').includes(
        'Removed original paragraph',
      ),
    );
    const origPayload = await page.evaluate(() => {
      const msgs = (window as unknown as PageWindow).__hostMessages.filter(
        (m) => m.command === 'previewSelectionChanged',
      );
      return msgs[msgs.length - 1]?.args?.[1] as {
        diffSide: string;
        range: { start: { line: number }; end: { line: number } } | null;
      };
    });
    expect(origPayload.diffSide).toBe('original');
    expect(origPayload.range).toEqual({
      start: { line: 3, character: 0 },
      end: { line: 5, character: 0 },
    });

    // clearPreviewSelection collapses DOM selection and emits empty payload
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage({ command: 'clearPreviewSelection' }, '*');
    });
    await page.waitForFunction(() => window.getSelection()?.isCollapsed);
    const clearedPayload = await page.evaluate(() => {
      const msgs = (window as unknown as PageWindow).__hostMessages.filter(
        (m) => m.command === 'previewSelectionChanged',
      );
      return msgs[msgs.length - 1]?.args?.[1] as {
        range: unknown;
        selectedText: string;
      };
    });
    expect(clearedPayload).toEqual({
      range: null,
      selectedText: '',
      diffSide: 'modified',
    });
  });

  test('emits previewSelectionChanged when clickToRevealSource is off and clears lingering highlightSourceSelection on plain click', async ({
    page,
  }) => {
    await openHarness(page, {
      clickToRevealSource: false,
      enhancedSelectionStyle: false,
    });

    // Paint an editor selection highlight via CSS Custom Highlight API
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'highlightSourceSelection',
          selection: {
            start: { line: 2, character: 0 },
            end: { line: 2, character: 12 },
          },
        },
        '*',
      );
    });

    const hasHighlightBefore = await page.evaluate(() => {
      const highlights = (
        window.CSS as unknown as {
          highlights?: { has(name: string): boolean };
        }
      ).highlights;
      return highlights ? highlights.has('crossnote-source-selection') : null;
    });
    if (hasHighlightBefore !== null) {
      expect(hasHighlightBefore).toBe(true);
    }

    // Plain click in the preview clears lingering crossnote-source-selection
    await page.click('p[data-source-line="3"]');
    const hasHighlightAfter = await page.evaluate(() => {
      const highlights = (
        window.CSS as unknown as {
          highlights?: { has(name: string): boolean };
        }
      ).highlights;
      return highlights ? highlights.has('crossnote-source-selection') : null;
    });
    if (hasHighlightAfter !== null) {
      expect(hasHighlightAfter).toBe(false);
    }

    // User text selection still emits previewSelectionChanged when clickToRevealSource is false
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      const p = document.querySelector('p[data-source-line="3"]')!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 0);
      range.setEnd(p.firstChild!, 12);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });

    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'previewSelectionChanged',
      ),
    );
    const msgs = await page.evaluate(
      () => (window as unknown as PageWindow).__hostMessages,
    );
    expect(msgs.some((m) => m.command === 'selectSourceRange')).toBe(false);
    const lastSel = msgs
      .filter((m) => m.command === 'previewSelectionChanged')
      .pop();
    expect((lastSel?.args?.[1] as { selectedText: string }).selectedText).toBe(
      'First normal',
    );
  });

  test('enhancedSelectionStyle gates body class & frames exact blocks without triple-click bleed or cell-div fragmentation', async ({
    page,
  }) => {
    await openHarness(page, {
      clickToRevealSource: false,
      enhancedSelectionStyle: true,
    });

    expect(
      await page.evaluate(() =>
        document.body.classList.contains('enhanced-selection-style'),
      ),
    ).toBe(true);

    // Triple-click "def" (real Chromium clickCount: 3) must frame ONLY <p>def</p>,
    // NOT the <li> below it.
    await page.locator('p[data-source-line="5"]').click({ clickCount: 3 });
    await page.waitForFunction(
      () => document.querySelectorAll('.mpe-selected-block').length > 0,
    );
    const defFramed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.mpe-selected-block')).map(
        (el) => ({
          tag: el.tagName,
          line: el.getAttribute('data-source-line'),
        }),
      ),
    );
    expect(defFramed).toEqual([{ tag: 'P', line: '5' }]);

    // Selecting inside a modified table cell-diff div frames the whole <tr>
    await page.evaluate(() => {
      const cellDiv = document.querySelector('.mpe-diff-cell-added')!;
      const range = document.createRange();
      range.selectNodeContents(cellDiv);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.waitForFunction(
      () => document.querySelector('.mpe-selected-block')?.tagName === 'TR',
    );
    const rowFramed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.mpe-selected-block')).map(
        (el) => el.tagName,
      ),
    );
    expect(rowFramed).toEqual(['TR']);

    // Selecting across two consecutive <li> items frames both <li>s (not <ul>)
    // and the ::after overlay must not shift either list item's layout/bullet.
    const liRectsBefore = await page.evaluate(() =>
      Array.from(document.querySelectorAll('ul > li')).map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width };
      }),
    );
    await page.evaluate(() => {
      const [li1, li2] = Array.from(document.querySelectorAll('ul > li'));
      const range = document.createRange();
      range.setStart(li1.lastChild!, 0);
      range.setEnd(li2.firstChild!, 6);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.waitForFunction(
      () => document.querySelectorAll('li.mpe-selected-block').length === 2,
    );
    expect(
      await page.evaluate(
        () => document.querySelectorAll('.mpe-selected-block').length,
      ),
    ).toBe(2);
    const liRectsAfter = await page.evaluate(() =>
      Array.from(document.querySelectorAll('ul > li')).map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width };
      }),
    );
    expect(liRectsAfter).toEqual(liRectsBefore);

    // Clicking elsewhere collapses selection and clears all frames immediately
    await page.click('h1[data-source-line="1"]');
    await page.waitForFunction(
      () => document.querySelectorAll('.mpe-selected-block').length === 0,
    );
  });

  test('requestViewportSourcePosition prefers a visible selection and falls back to viewport center once scrolled off-screen', async ({
    page,
  }) => {
    await openHarness(page, {
      clickToRevealSource: false,
      enhancedSelectionStyle: false,
    });

    // Select paragraph at line 2 (0-based) while it is visible near the top
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 2,
          endLine: 2,
          select: true,
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window.getSelection()?.toString() ?? '').includes(
        'First normal paragraph',
      ),
    );

    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        { command: 'requestViewportSourcePosition', requestId: 'vp-visible' },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) =>
          m.command === 'viewportSourcePosition' &&
          m.args?.[1] === 'vp-visible',
      ),
    );
    const visiblePos = await page.evaluate(() => {
      const msg = (window as unknown as PageWindow).__hostMessages.find(
        (m) =>
          m.command === 'viewportSourcePosition' &&
          m.args?.[1] === 'vp-visible',
      );
      return msg?.args?.[2] as { line: number };
    });
    expect(visiblePos.line).toBe(2);

    // Scroll far down so the selection at line 2 is off-screen
    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight - 500);
    });
    await page.waitForFunction(() => window.scrollY > 500);

    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        { command: 'requestViewportSourcePosition', requestId: 'vp-scrolled' },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) =>
          m.command === 'viewportSourcePosition' &&
          m.args?.[1] === 'vp-scrolled',
      ),
    );
    const scrolledPos = await page.evaluate(() => {
      const msg = (window as unknown as PageWindow).__hostMessages.find(
        (m) =>
          m.command === 'viewportSourcePosition' &&
          m.args?.[1] === 'vp-scrolled',
      );
      return msg?.args?.[2] as { line: number };
    });
    expect(scrolledPos.line).toBeGreaterThan(25);
  });

  test('plain preview with clickToRevealSource: true ignores unmapped rendered text and anchors tall selection screenRatio to first character', async ({
    page,
  }) => {
    const lines: string[] = [
      'Hello plain world example text.',
      '',
      ':smile:',
      '',
      '$x^2 + y^2$',
      '',
    ];
    const htmlParts: string[] = [
      '<p data-source-line="1">Hello plain world example text.</p>',
      '<p data-source-line="3">😄</p>',
      '<p data-source-line="5"><span class="katex">x² + y²</span></p>',
    ];
    for (let i = 0; i < 30; i += 1) {
      const lineNo = lines.length + 1;
      const text = `Tall paragraph number ${i} with unique content for range ratio test.`;
      lines.push(text, '');
      htmlParts.push(`<p data-source-line="${lineNo}">${text}</p>`);
    }
    htmlParts.push(
      `<p data-source-line="${lines.length + 1}" class="empty-line final-line end-of-document" style="margin:0;"></p>`,
    );

    await openHarness(page, {
      isDiff: false,
      clickToRevealSource: true,
      reportPreviewSelection: true,
      enhancedSelectionStyle: false,
      customDoc: {
        markdown: lines.join('\n'),
        totalLineCount: lines.length,
        html: htmlParts.join('\n'),
      },
    });

    // 1. Selecting rendered emoji whose source is `:smile:` must NOT post selectSourceRange
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      const p = document.querySelector('p[data-source-line="3"]')!;
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.waitForTimeout(320);
    const emojiMsgs = await page.evaluate(
      () => (window as unknown as PageWindow).__hostMessages,
    );
    expect(emojiMsgs.some((m) => m.command === 'selectSourceRange')).toBe(
      false,
    );
    expect(emojiMsgs.some((m) => m.command === 'previewSelectionChanged')).toBe(
      true,
    );

    // 2. Selecting typeset math formula must NOT post selectSourceRange
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      const span = document.querySelector('p[data-source-line="5"] .katex')!;
      const range = document.createRange();
      range.selectNodeContents(span);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.waitForTimeout(320);
    const mathMsgs = await page.evaluate(
      () => (window as unknown as PageWindow).__hostMessages,
    );
    expect(mathMsgs.some((m) => m.command === 'selectSourceRange')).toBe(false);
    expect(mathMsgs.some((m) => m.command === 'previewSelectionChanged')).toBe(
      true,
    );

    // 3. Control: selecting plain text posts exact selectSourceRange
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      const p = document.querySelector('p[data-source-line="1"]')!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 6);
      range.setEnd(p.firstChild!, 17);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'selectSourceRange',
      ),
    );
    const plainMsg = await page.evaluate(() =>
      (window as unknown as PageWindow).__hostMessages.find(
        (m) => m.command === 'selectSourceRange',
      ),
    );
    expect(plainMsg?.args?.slice(1, 5)).toEqual([0, 6, 0, 17]);

    // 4. Tall 30-paragraph selection anchors screenRatio to first char, not box center
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      (window as unknown as PageWindow).__hostMessages.length = 0;
      const first = document.querySelector('p[data-source-line="7"]')!;
      const last = document.querySelector('p[data-source-line="65"]')!;
      const range = document.createRange();
      range.setStart(first.firstChild!, 10);
      range.setEnd(last.firstChild!, 20);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'selectSourceRange',
      ),
    );
    const tallRatio = await page.evaluate(() => {
      const msg = (window as unknown as PageWindow).__hostMessages.find(
        (m) => m.command === 'selectSourceRange',
      );
      return msg?.args?.[5] as number;
    });
    expect(tallRatio).toBeGreaterThan(0);
    expect(tallRatio).toBeLessThan(0.5);
  });

  test('requestViewportSourcePosition converts range rect via inScreenPixels under CSS zoom with legacy pre-Chromium-128 rects', async ({
    page,
  }) => {
    const lines: string[] = [];
    const htmlParts: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const lineNo = lines.length + 1;
      const text = `Zoomed paragraph ${i} for legacy rect viewport test.`;
      lines.push(text, '');
      htmlParts.push(`<p data-source-line="${lineNo}">${text}</p>`);
    }
    htmlParts.push(
      `<p data-source-line="${lines.length + 1}" class="empty-line final-line end-of-document" style="margin:0;"></p>`,
    );

    await openHarness(page, {
      isDiff: false,
      clickToRevealSource: false,
      reportPreviewSelection: false,
      enhancedSelectionStyle: false,
      zoomLevel: 2,
      legacyRects: true,
      customDoc: {
        markdown: lines.join('\n'),
        totalLineCount: lines.length,
        html: htmlParts.join('\n'),
      },
    });

    // At zoom=2 in a 500px viewport, select a paragraph whose screen-pixel top
    // is > 550px (off-screen) while its unzoomed legacy rect top is ~280px (< 500px).
    const offscreenInfo = await page.evaluate(() => {
      window.scrollTo(0, 0);
      const zoom = parseFloat(document.body.style.zoom) || 1;
      const paragraphs = Array.from(
        document.querySelectorAll<HTMLElement>('p[data-source-line]'),
      );
      const target = paragraphs.find((p) => {
        const rawTop = p.getBoundingClientRect().top;
        return rawTop < 480 && rawTop * zoom > 550;
      });
      if (!target) {
        return null;
      }
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return {
        selectedLine:
          parseInt(target.getAttribute('data-source-line')!, 10) - 1,
        rawTop: range.getBoundingClientRect().top,
        zoom,
      };
    });
    expect(offscreenInfo).not.toBeNull();
    expect(offscreenInfo!.rawTop).toBeLessThan(480);
    expect(offscreenInfo!.rawTop * offscreenInfo!.zoom).toBeGreaterThan(550);

    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        { command: 'requestViewportSourcePosition', requestId: 'vp-zoom' },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) =>
          m.command === 'viewportSourcePosition' && m.args?.[1] === 'vp-zoom',
      ),
    );
    const answeredLine = await page.evaluate(() => {
      const msg = (window as unknown as PageWindow).__hostMessages.find(
        (m) =>
          m.command === 'viewportSourcePosition' && m.args?.[1] === 'vp-zoom',
      );
      return (msg?.args?.[2] as { line: number }).line;
    });
    // Must fall back to viewport center near top, NOT return the off-screen selected line
    expect(answeredLine).toBeLessThan(offscreenInfo!.selectedLine - 3);
  });

  test('default reportPreviewSelection: false stays silent, programmatic suppression is one-shot, and in-flight updateHtml preserves reveal', async ({
    page,
  }) => {
    // Part A: With reportPreviewSelection: false and clickToRevealSource: false,
    // hand selection posts neither previewSelectionChanged nor selectSourceRange.
    await openHarness(page, {
      isDiff: false,
      clickToRevealSource: false,
      reportPreviewSelection: false,
      enhancedSelectionStyle: false,
    });
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      const p = document.querySelector('p[data-source-line="3"]')!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 0);
      range.setEnd(p.firstChild!, 12);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.waitForTimeout(320);
    const silentMsgs = await page.evaluate(
      () => (window as unknown as PageWindow).__hostMessages,
    );
    expect(
      silentMsgs.some((m) => m.command === 'previewSelectionChanged'),
    ).toBe(false);
    expect(silentMsgs.some((m) => m.command === 'selectSourceRange')).toBe(
      false,
    );

    // Part B: Programmatic echo suppression is one-shot — a second selectionchange
    // on the same range without an intervening collapsed selection mirrors normally.
    await openHarness(page, {
      isDiff: true,
      clickToRevealSource: true,
      reportPreviewSelection: true,
      enhancedSelectionStyle: false,
    });
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 2,
          endLine: 2,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForTimeout(320);
    expect(
      await page.evaluate(() =>
        (window as unknown as PageWindow).__hostMessages.some(
          (m) => m.command === 'selectSourceRange',
        ),
      ),
    ).toBe(false);

    await page.evaluate(() => {
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'selectSourceRange',
      ),
    );

    // Part C: revealAndSelectPosition arriving while a subsequent updateHtml is
    // in flight is applied after the new DOM commits rather than being overwritten.
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'updateHtml',
          html: [
            '<h1 data-source-line="1">Heading One</h1>',
            '<p data-source-line="3">Fresh updated paragraph at line three.</p>',
            '<p data-source-line="5">Fresh target paragraph at line five.</p>',
          ].join('\n'),
          markdown:
            '# Heading One\n\nFresh updated paragraph at line three.\n\nFresh target paragraph at line five.',
          totalLineCount: 5,
          sourceUri: 'file:///tmp/preview-control.md',
          sourceScheme: 'file',
          sidebarTOCHTML: '',
          id: '',
          class: '',
        },
        '*',
      );
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 4,
          endLine: 4,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window.getSelection()?.toString() ?? '').includes(
        'Fresh target paragraph at line five.',
      ),
    );
  });

  test('emits deduplicated previewFocusChanged on window focus/blur only when reportPreviewSelection is true', async ({
    page,
  }) => {
    // 1. Default reportPreviewSelection: false stays silent on focus/blur
    await openHarness(page, {
      isDiff: false,
      clickToRevealSource: false,
      reportPreviewSelection: false,
      enhancedSelectionStyle: false,
    });
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForTimeout(100);
    expect(
      await page.evaluate(() =>
        (window as unknown as PageWindow).__hostMessages.some(
          (m) => m.command === 'previewFocusChanged',
        ),
      ),
    ).toBe(false);

    // 2. With reportPreviewSelection: true, blur/focus emits deduplicated booleans
    await openHarness(page, {
      isDiff: false,
      clickToRevealSource: false,
      reportPreviewSelection: true,
      enhancedSelectionStyle: false,
    });
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'previewFocusChanged' && m.args?.[1] === true,
      ),
    );
    const focusStates = await page.evaluate(() =>
      (window as unknown as PageWindow).__hostMessages
        .filter((m) => m.command === 'previewFocusChanged')
        .map((m) => m.args?.[1]),
    );
    expect(focusStates).toEqual([false, true]);
  });

  test('updateHtml preserves matching selections, clears vanished diff hunks with previewSelectionChanged, and emits previewRendered', async ({
    page,
  }) => {
    await openHarness(page, {
      isDiff: true,
      clickToRevealSource: true,
      reportPreviewSelection: true,
      enhancedSelectionStyle: true,
    });

    // Part A: Select an unchanged paragraph, then re-render with an unrelated edit elsewhere.
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 2,
          endLine: 2,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window.getSelection()?.toString() ?? '').includes(
        'First normal paragraph with distinct wording.',
      ),
    );

    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'updateHtml',
          html: [
            '<h1 id="heading-one" data-source-line="1">Heading One</h1>',
            '<p data-source-line="3">First normal paragraph with distinct wording.</p>',
            '<p class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="4">Removed original paragraph block.</p>',
            '<p data-source-line="5" class="mpe-diff-block mpe-diff-added" data-diff-side="modified">Unrelated later line changed.</p>',
          ].join('\n'),
          markdown:
            '# Heading One\n\nFirst normal paragraph with distinct wording.\n\nUnrelated later line changed.',
          totalLineCount: 5,
          sourceUri: 'file:///tmp/preview-control.md',
          sourceScheme: 'file',
          sidebarTOCHTML: '',
          id: '',
          class: '',
        },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'previewRendered',
      ),
    );
    await page.waitForTimeout(250);
    const preserved = await page.evaluate(() => ({
      text: window.getSelection()?.toString() ?? '',
      framed: document.querySelectorAll('.mpe-selected-block').length,
      echoed: (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'selectSourceRange',
      ),
    }));
    expect(preserved.text).toContain(
      'First normal paragraph with distinct wording.',
    );
    expect(preserved.framed).toBe(1);
    expect(preserved.echoed).toBe(false);

    // Part B: Select a removed diff block, then re-render after that hunk is staged/gone
    // (while a different unrelated removed block exists elsewhere). Must clear cleanly
    // instead of jumping to the unrelated removed block.
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 3,
          endLine: 3,
          select: true,
          diffSide: 'original',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window.getSelection()?.toString() ?? '').includes(
        'Removed original paragraph block.',
      ),
    );

    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'updateHtml',
          html: [
            '<h1 id="heading-one" data-source-line="1">Heading One</h1>',
            '<p data-source-line="3">First normal paragraph with distinct wording.</p>',
            '<p data-source-line="5">Staged content.</p>',
            '<p class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="10">Completely different removed block elsewhere.</p>',
          ].join('\n'),
          markdown:
            '# Heading One\n\nFirst normal paragraph with distinct wording.\n\nStaged content.',
          totalLineCount: 5,
          sourceUri: 'file:///tmp/preview-control.md',
          sourceScheme: 'file',
          sidebarTOCHTML: '',
          id: '',
          class: '',
        },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'previewRendered',
      ),
    );
    const cleared = await page.evaluate(() => {
      const msgs = (window as unknown as PageWindow).__hostMessages;
      const clearedSel = msgs
        .filter((m) => m.command === 'previewSelectionChanged')
        .pop();
      return {
        isCollapsed: Boolean(window.getSelection()?.isCollapsed),
        framed: document.querySelectorAll('.mpe-selected-block').length,
        clearedPayload: clearedSel?.args?.[1] ?? null,
      };
    });
    expect(cleared.isCollapsed).toBe(true);
    expect(cleared.framed).toBe(0);
    expect(cleared.clearedPayload).toEqual({
      range: null,
      selectedText: '',
      diffSide: 'modified',
    });

    // Part C: With reportPreviewSelection: false, updateHtml does NOT emit previewRendered
    await openHarness(page, {
      isDiff: false,
      clickToRevealSource: false,
      reportPreviewSelection: false,
      enhancedSelectionStyle: false,
    });
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'updateHtml',
          html: '<p data-source-line="1">Silent refresh.</p>',
          markdown: 'Silent refresh.',
          totalLineCount: 1,
          sourceUri: 'file:///tmp/preview-control.md',
          sourceScheme: 'file',
          sidebarTOCHTML: '',
          id: '',
          class: '',
        },
        '*',
      );
    });
    await page.waitForSelector('p[data-source-line="1"]');
    await page.waitForTimeout(150);
    expect(
      await page.evaluate(() =>
        (window as unknown as PageWindow).__hostMessages.some(
          (m) => m.command === 'previewRendered',
        ),
      ),
    ).toBe(false);
  });

  test('shows zero-layout-shift (blank) overlay for added, removed, and in-block blank selections, reports exact range, clears on click, and handles updateHtml', async ({
    page,
  }) => {
    await openHarness(page, {
      isDiff: true,
      clickToRevealSource: true,
      reportPreviewSelection: true,
      enhancedSelectionStyle: true,
    });

    const originalMd = [
      'Para A unchanged.', // 0
      '', // 1
      'Para B unchanged.', // 2
      '', // 3 (kept)
      '', // 4 (removed)
      '', // 5 (removed)
      'Para C unchanged.', // 6
      '', // 7
      '```js', // 8
      'const x = 1;', // 9
      '', // 10
      'const y = 2;', // 11
      '```', // 12
    ].join('\n');

    const modifiedMd = [
      'Para A unchanged.', // 0
      '', // 1 (kept)
      '', // 2 (added)
      '', // 3 (added)
      'Para B unchanged.', // 4
      '', // 5 (kept)
      'Para C unchanged.', // 6
      '', // 7
      'Added block first.', // 8
      '', // 9 (added blank inside larger added block)
      '', // 10 (added blank inside larger added block)
      'Added block second.', // 11
      '', // 12
      '```js', // 13
      'const x = 1;', // 14
      '', // 15 (blank inside fenced code block)
      'const y = 2;', // 16
      '```', // 17
    ].join('\n');

    const diffHtml = [
      '<p data-source-line="1">Para A unchanged.</p>',
      '<p data-source-line="5">Para B unchanged.</p>',
      '<p data-source-line="7">Para C unchanged.</p>',
      '<p class="mpe-diff-block mpe-diff-added" data-source-line="9">Added block first.</p>',
      '<p class="mpe-diff-block mpe-diff-added" data-source-line="12">Added block second.</p>',
      '<pre data-source-line="14"><code>const x = 1;\n\nconst y = 2;</code></pre>',
    ].join('\n');

    await page.evaluate(
      ({ html, markdown, originalMarkdown }) => {
        (window as unknown as PageWindow).__hostMessages.length = 0;
        window.postMessage(
          {
            command: 'updateHtml',
            html,
            markdown,
            originalMarkdown,
            totalLineCount: markdown.split('\n').length,
            sourceUri: 'file:///tmp/preview-control.md',
            sourceScheme: 'file',
            sidebarTOCHTML: '',
            id: '',
            class: '',
          },
          '*',
        );
      },
      { html: diffHtml, markdown: modifiedMd, originalMarkdown: originalMd },
    );
    await page.waitForSelector('p[data-source-line="12"]');

    const baselineTops = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '.markdown-preview[data-for="preview"] > *',
        ),
      ).map((el) => el.getBoundingClientRect().top),
    );

    // 1. Reveal pure added blank lines using top-aligned lines 1..2 (matching
    // Git's diff alignment inside the 3-blank-line run 1..3 between Para A & B)
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 1,
          endLine: 2,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForSelector('.mpe-blank-line-indicator');

    const addedState = await page.evaluate(() => {
      const ind = document.querySelector<HTMLElement>(
        '.mpe-blank-line-indicator',
      )!;
      const pA = document.querySelector('p[data-source-line="1"]')!;
      const pB = document.querySelector('p[data-source-line="5"]')!;
      const indRect = ind.getBoundingClientRect();
      const tops = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.markdown-preview[data-for="preview"] > *',
        ),
      ).map((el) => el.getBoundingClientRect().top);
      const selMsg = (window as unknown as PageWindow).__hostMessages.find(
        (m) => m.command === 'previewSelectionChanged',
      );
      return {
        kind: ind.getAttribute('data-kind'),
        label: ind.getAttribute('data-label'),
        textContent: ind.textContent,
        indCenterY: (indRect.top + indRect.bottom) / 2,
        pABottom: pA.getBoundingClientRect().bottom,
        pBTop: pB.getBoundingClientRect().top,
        tops,
        nativeCollapsed: Boolean(window.getSelection()?.isCollapsed),
        selPayload: selMsg?.args?.[1] ?? null,
      };
    });
    expect(addedState.kind).toBe('added');
    expect(addedState.label).toBe('(blank)');
    expect(addedState.textContent).toBe('');
    expect(addedState.nativeCollapsed).toBe(true);
    expect(addedState.tops).toEqual(baselineTops);
    expect(addedState.indCenterY).toBeGreaterThanOrEqual(
      addedState.pABottom - 1,
    );
    expect(addedState.indCenterY).toBeLessThanOrEqual(addedState.pBTop + 1);
    expect(addedState.selPayload).toEqual({
      range: {
        start: { line: 1, character: 0 },
        end: { line: 2, character: 0 },
      },
      selectedText: '',
      diffSide: 'modified',
    });

    // Viewport query while indicator is visible returns the exact blank range
    await page.evaluate(() => {
      window.postMessage(
        { command: 'requestViewportSourcePosition', requestId: 'vp-blank' },
        '*',
      );
    });
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) =>
          m.command === 'viewportSourcePosition' && m.args?.[1] === 'vp-blank',
      ),
    );
    const vpPos = await page.evaluate(() => {
      const msg = (window as unknown as PageWindow).__hostMessages.find(
        (m) =>
          m.command === 'viewportSourcePosition' && m.args?.[1] === 'vp-blank',
      );
      return msg?.args?.[2];
    });
    expect(vpPos).toEqual({
      line: 1,
      character: 0,
      endLine: 2,
      endCharacter: 0,
      diffSide: 'modified',
    });

    // 1b. Selecting unchanged blank line 5 on modified side renders neutral (gray)
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 5,
          endLine: 5,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('.mpe-blank-line-indicator')
          ?.getAttribute('data-kind') === 'neutral',
    );

    // 2. Reveal pure removed blank lines (original lines 4..5 between Para B and Para C)
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 4,
          endLine: 5,
          select: true,
          diffSide: 'original',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('.mpe-blank-line-indicator')
          ?.getAttribute('data-kind') === 'removed',
    );
    const removedState = await page.evaluate(() => {
      const ind = document.querySelector<HTMLElement>(
        '.mpe-blank-line-indicator',
      )!;
      const pB = document.querySelector('p[data-source-line="5"]')!;
      const pC = document.querySelector('p[data-source-line="7"]')!;
      const indRect = ind.getBoundingClientRect();
      const selMsg = (window as unknown as PageWindow).__hostMessages.find(
        (m) => m.command === 'previewSelectionChanged',
      );
      return {
        kind: ind.getAttribute('data-kind'),
        label: ind.getAttribute('data-label'),
        indCenterY: (indRect.top + indRect.bottom) / 2,
        pBBottom: pB.getBoundingClientRect().bottom,
        pCTop: pC.getBoundingClientRect().top,
        selPayload: selMsg?.args?.[1] ?? null,
      };
    });
    expect(removedState.kind).toBe('removed');
    expect(removedState.label).toBe('(blank)');
    expect(removedState.indCenterY).toBeGreaterThanOrEqual(
      removedState.pBBottom - 1,
    );
    expect(removedState.indCenterY).toBeLessThanOrEqual(removedState.pCTop + 1);
    expect(removedState.selPayload).toEqual({
      range: {
        start: { line: 4, character: 0 },
        end: { line: 5, character: 0 },
      },
      selectedText: '',
      diffSide: 'original',
    });

    // 3. Reveal blank lines inside larger added diff block (lines 9..10)
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 9,
          endLine: 10,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(
      () =>
        document
          .querySelector('.mpe-blank-line-indicator')
          ?.getAttribute('data-kind') === 'added',
    );
    const inBlockState = await page.evaluate(() => {
      const ind = document.querySelector<HTMLElement>(
        '.mpe-blank-line-indicator',
      )!;
      const first = document.querySelector('p[data-source-line="9"]')!;
      const second = document.querySelector('p[data-source-line="12"]')!;
      const indRect = ind.getBoundingClientRect();
      return {
        indCenterY: (indRect.top + indRect.bottom) / 2,
        firstBottom: first.getBoundingClientRect().bottom,
        secondTop: second.getBoundingClientRect().top,
      };
    });
    expect(inBlockState.indCenterY).toBeGreaterThanOrEqual(
      inBlockState.firstBottom - 1,
    );
    expect(inBlockState.indCenterY).toBeLessThanOrEqual(
      inBlockState.secondTop + 1,
    );

    // 4. Blank line inside fenced code block (line 15) selects <pre> instead of showing indicator
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 15,
          endLine: 15,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForFunction(
      () => document.querySelector('.mpe-blank-line-indicator') === null,
    );
    expect(
      await page.evaluate(() => window.getSelection()?.toString() ?? ''),
    ).toContain('const x = 1;');

    // 5. Plain click clears blank indicator with zero layout shift and emits empty selection
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 2,
          endLine: 3,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForSelector('.mpe-blank-line-indicator');
    await page.evaluate(() => {
      (window as unknown as PageWindow).__hostMessages.length = 0;
    });
    await page.locator('p[data-source-line="1"]').click();
    await page.waitForFunction(
      () => document.querySelector('.mpe-blank-line-indicator') === null,
    );
    const afterClick = await page.evaluate(() => {
      const tops = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.markdown-preview[data-for="preview"] > *',
        ),
      ).map((el) => el.getBoundingClientRect().top);
      const cleared = (window as unknown as PageWindow).__hostMessages.find(
        (m) => m.command === 'previewSelectionChanged',
      );
      return { tops, cleared: cleared?.args?.[1] ?? null };
    });
    expect(afterClick.tops).toEqual(baselineTops);
    expect(afterClick.cleared).toEqual({
      range: null,
      selectedText: '',
      diffSide: 'modified',
    });

    // 6. updateHtml preserves matching blank selection and clears when blank lines disappear
    await page.evaluate(() => {
      window.postMessage(
        {
          command: 'revealAndSelectPosition',
          line: 2,
          endLine: 3,
          select: true,
          diffSide: 'modified',
          scroll: false,
        },
        '*',
      );
    });
    await page.waitForSelector('.mpe-blank-line-indicator');

    // Re-render with unrelated edit at bottom -> blank selection stays active
    const modifiedStillBlank = modifiedMd.replace(
      'Added block second.',
      'Added block second edited.',
    );
    await page.evaluate(
      ({ html, markdown, originalMarkdown }) => {
        (window as unknown as PageWindow).__hostMessages.length = 0;
        window.postMessage(
          {
            command: 'updateHtml',
            html,
            markdown,
            originalMarkdown,
            totalLineCount: markdown.split('\n').length,
            sourceUri: 'file:///tmp/preview-control.md',
            sourceScheme: 'file',
            sidebarTOCHTML: '',
            id: '',
            class: '',
          },
          '*',
        );
      },
      {
        html: diffHtml.replace(
          'Added block second.',
          'Added block second edited.',
        ),
        markdown: modifiedStillBlank,
        originalMarkdown: originalMd,
      },
    );
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'previewRendered',
      ),
    );
    expect(
      await page.evaluate(() =>
        document
          .querySelector('.mpe-blank-line-indicator')
          ?.getAttribute('data-kind'),
      ),
    ).toBe('added');

    // Re-render where lines 2..3 are no longer blank -> indicator clears + emits empty selection
    const modifiedNoLongerBlank = [
      'Para A unchanged.',
      '',
      'Filled line two.',
      'Filled line three.',
      'Para B unchanged.',
    ].join('\n');
    await page.evaluate(
      ({ html, markdown, originalMarkdown }) => {
        (window as unknown as PageWindow).__hostMessages.length = 0;
        window.postMessage(
          {
            command: 'updateHtml',
            html,
            markdown,
            originalMarkdown,
            totalLineCount: markdown.split('\n').length,
            sourceUri: 'file:///tmp/preview-control.md',
            sourceScheme: 'file',
            sidebarTOCHTML: '',
            id: '',
            class: '',
          },
          '*',
        );
      },
      {
        html: [
          '<p data-source-line="1">Para A unchanged.</p>',
          '<p data-source-line="3">Filled line two.\nFilled line three.</p>',
          '<p data-source-line="5">Para B unchanged.</p>',
        ].join('\n'),
        markdown: modifiedNoLongerBlank,
        originalMarkdown: originalMd,
      },
    );
    await page.waitForFunction(() =>
      (window as unknown as PageWindow).__hostMessages.some(
        (m) => m.command === 'previewRendered',
      ),
    );
    const afterGone = await page.evaluate(() => {
      const selMsg = (window as unknown as PageWindow).__hostMessages.find(
        (m) => m.command === 'previewSelectionChanged',
      );
      return {
        hasIndicator:
          document.querySelector('.mpe-blank-line-indicator') !== null,
        payload: selMsg?.args?.[1] ?? null,
      };
    });
    expect(afterGone.hasIndicator).toBe(false);
    expect(afterGone.payload).toEqual({
      range: null,
      selectedText: '',
      diffSide: 'modified',
    });
  });
});
