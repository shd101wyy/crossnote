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
  }: {
    clickToRevealSource?: boolean;
    enhancedSelectionStyle?: boolean;
  } = {},
) {
  const doc = buildFixtureDoc();
  const config = {
    sourceUri: SOURCE_URI,
    cursorLine: 0,
    isVSCode: true,
    scrollSync: true,
    isDiff: true,
    enablePreviewContextMenu: false,
    clickToRevealSource,
    enhancedSelectionStyle,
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

  await page.addInitScript(() => {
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
  });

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
});
