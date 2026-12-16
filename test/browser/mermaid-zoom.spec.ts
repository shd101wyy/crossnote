import { expect, Page, test } from '@playwright/test';
import { build } from 'esbuild';
import { escape } from 'html-escaper';
import * as fs from 'fs';
import * as path from 'path';
import { startServer, TestServer } from './server';

/**
 * Click to zoom a Mermaid diagram (`src/webview/mermaid-zoom.ts`) in a real
 * Chromium: on a page like an HTML export, and next to the real preview
 * container, whose own clicks and Ctrl+wheel it has to get along with. Where
 * the script is loaded is in `test/mermaid-zoom.test.ts`.
 */

const WIDTH = 2000;
const HEIGHT = 1000;
/** Wide, with a label, a link and an svg of its own in it. */
const DIAGRAM = `<div class="mermaid"><svg id="wide" width="100%" style="max-width: ${WIDTH}px" viewBox="0 0 ${WIDTH} ${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#eef"/>
  <svg id="nested" x="100" y="100" width="200" height="200" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></svg>
  <a href="#linked"><rect id="link" x="1600" y="100" width="200" height="200"/></a>
  <foreignObject x="600" y="600" width="800" height="200"><div xmlns="http://www.w3.org/1999/xhtml" class="nodeLabel" style="font-size: 80px">Some label text</div></foreignObject>
</svg></div>`;
const SMALL = `<div class="mermaid"><svg id="small" width="100%" style="max-width: 100px" viewBox="0 0 100 50" xmlns="http://www.w3.org/2000/svg"><rect width="100" height="50"/></svg></div>`;

let server: TestServer;
let zoomJs: string;
let previewJs: string;
let css: string;

async function bundled(entry: string): Promise<string> {
  const { outputFiles } = await build({
    entryPoints: [path.resolve(__dirname, '../..', entry)],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    loader: { '.svg': 'dataurl' },
    write: false,
  });
  return outputFiles[0].text;
}

test.beforeAll(async () => {
  server = await startServer();
  zoomJs = await bundled('src/webview/mermaid-zoom.ts');
  previewJs = await bundled('test/browser/preview-container-harness.tsx');
  // Under Playwright's loader the functions of `less` sit behind the default
  // export.
  const imported = await import('less');
  const less = ((imported as unknown as { default?: typeof imported })
    .default ?? imported) as typeof imported;
  css = (
    await less.render(
      fs.readFileSync(
        path.resolve(__dirname, '../../styles/mermaid-zoom.less'),
        'utf8',
      ),
    )
  ).css;
});

test.afterAll(async () => {
  await server?.close();
});

/** A page like an HTML export, which has its overflow on <body>. */
async function openExport(page: Page): Promise<void> {
  await page.goto(server.url);
  await page.setContent(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body { margin: 0; height: 100%; overflow: auto; background: rgb(250, 250, 240); }
  .markdown-preview { width: 80%; margin: 0 auto; }
  .markdown-preview .mermaid .nodeLabel { color: rgb(1, 2, 3); }
  ${css}
</style></head>
<body><div class="crossnote markdown-preview"><h1>Title</h1>${DIAGRAM}${SMALL}<p style="height: 3000px">End</p></div></body></html>`);
  await page.addScriptTag({ content: zoomJs });
}

/** The diagram in the overlay, once it is at rest. */
async function zoomed(page: Page) {
  const target = page.locator('svg.mpe-mermaid-zoom-target');
  await expect(target).toHaveCount(1);
  await expect(target).not.toHaveClass(/mpe-mermaid-zoom-animating/);
  return target.evaluate((svg) => {
    const { x, y, width, height } = svg.getBoundingClientRect();
    return {
      x,
      y,
      width,
      height,
      transform: (svg as SVGElement).style.transform,
    };
  });
}

const overlay = (page: Page) => page.locator('.mpe-mermaid-zoom-overlay');

test.describe('a page like an export', () => {
  test('a click opens the diagram fitted to the window, and a click closes it', async ({
    page,
  }) => {
    await openExport(page);
    const { width, height } = page.viewportSize()!;
    await page.locator('#wide').click({ position: { x: 300, y: 20 } });

    const box = await zoomed(page);
    expect(box.width).toBeCloseTo(
      Math.min(width, (height * WIDTH) / HEIGHT) * 0.95,
      0,
    );
    expect(box.x + box.width / 2).toBeCloseTo(width / 2, 0);
    expect(box.y + box.height / 2).toBeCloseTo(height / 2, 0);
    // Drawn at this size, not scaled to it.
    expect(box.transform).not.toContain('scale');
    await expect(page.locator('#wide').first()).toHaveCSS('opacity', '0');
    // The styles of the page still reach it.
    await expect(overlay(page).locator('.nodeLabel')).toHaveCSS(
      'color',
      'rgb(1, 2, 3)',
    );
    await expect(page.locator('.mpe-mermaid-zoom-backdrop')).toHaveCSS(
      'background-color',
      'rgb(250, 250, 240)',
    );

    await page.mouse.click(width / 2, height / 2);
    await expect(overlay(page)).toHaveCount(0);
    await expect(page.locator('#wide')).toHaveCSS('opacity', '1');
  });

  test('a double-click opens it and leaves it open', async ({ page }) => {
    await openExport(page);
    await page.locator('#wide').dblclick({ position: { x: 300, y: 20 } });
    await zoomed(page);

    const { width, height } = page.viewportSize()!;
    await page.mouse.click(width / 2, height / 2);
    await expect(overlay(page)).toHaveCount(0);
  });

  test('a small diagram is not blown up', async ({ page }) => {
    await openExport(page);
    await page.locator('#small').click();
    expect((await zoomed(page)).width).toBeCloseTo(250, 0);
  });

  test('a click on an svg inside the diagram opens the whole of it', async ({
    page,
  }) => {
    await openExport(page);
    await page.locator('#nested').click();
    await zoomed(page);
    await expect(overlay(page).locator('#wide')).toHaveCount(1);
  });

  test('wheel zooms around the pointer, drag pans, and keys zoom', async ({
    page,
  }) => {
    await openExport(page);
    await page.locator('#wide').click({ position: { x: 300, y: 20 } });
    const fitted = await zoomed(page);

    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, -300);
    await expect
      .poll(async () => (await zoomed(page)).width)
      .toBeGreaterThan(fitted.width * 1.3);
    const wheeled = await zoomed(page);
    const at = (box: typeof fitted) => [
      (400 - box.x) / box.width,
      (300 - box.y) / box.height,
    ];
    expect(at(wheeled)[0]).toBeCloseTo(at(fitted)[0], 3);
    expect(at(wheeled)[1]).toBeCloseTo(at(fitted)[1], 3);

    await page.mouse.down();
    await page.mouse.move(350, 260, { steps: 4 });
    await page.mouse.up();
    const panned = await zoomed(page);
    expect(panned.x).toBeCloseTo(wheeled.x - 50, 0);
    expect(panned.y).toBeCloseTo(wheeled.y - 40, 0);

    await page.keyboard.press('1');
    await expect
      .poll(async () => (await zoomed(page)).width)
      .toBeCloseTo(WIDTH, 0);
    await page.keyboard.press('-');
    await expect
      .poll(async () => (await zoomed(page)).width)
      .toBeCloseTo(WIDTH / 1.25, 0);
    await page.keyboard.press('0');
    await expect
      .poll(async () => (await zoomed(page)).width)
      .toBeCloseTo(fitted.width, 0);

    await page.keyboard.press('Escape');
    await expect(overlay(page)).toHaveCount(0);
  });

  test('a click that ends a selection, a modified click and a link do not open it', async ({
    page,
  }) => {
    await openExport(page);
    const label = (await page.locator('.nodeLabel').boundingBox())!;
    await page.mouse.move(label.x + 5, label.y + label.height / 2);
    await page.mouse.down();
    await page.mouse.move(label.x + 80, label.y + label.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    expect(
      await page.evaluate(() => window.getSelection()!.toString()),
    ).not.toBe('');
    await expect(overlay(page)).toHaveCount(0);

    // Cmd on macOS, where a Ctrl+click is a context menu and sends no click.
    await page
      .locator('#wide')
      .click({ position: { x: 300, y: 20 }, modifiers: ['ControlOrMeta'] });
    await expect(overlay(page)).toHaveCount(0);

    await page.locator('#link').click();
    await expect(overlay(page)).toHaveCount(0);
    expect(page.url()).toContain('#linked');

    // A plain click drops the selection, and opens it.
    await page.locator('#wide').click({ position: { x: 300, y: 20 } });
    await zoomed(page);
  });

  test('the page neither scrolls nor shifts', async ({ page }) => {
    await openExport(page);
    await page.evaluate(() => window.scrollTo(0, 40));
    const place = () =>
      page.evaluate(() => [
        document.querySelector('h1')!.getBoundingClientRect().left,
        document.querySelector('h1')!.getBoundingClientRect().top,
      ]);
    const before = await place();
    await page.locator('#wide').click({ position: { x: 300, y: 100 } });
    await zoomed(page);
    expect(await place()).toEqual(before);
    for (const key of ['PageDown', ' ', 'ArrowDown', 'End']) {
      await page.keyboard.press(key);
    }
    expect(await place()).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(overlay(page)).toHaveCount(0);
    expect(await place()).toEqual(before);
  });

  test('without animations under prefers-reduced-motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openExport(page);
    const states = await page.evaluate(() => {
      const svg = document.querySelector('#wide')!;
      const overlays = () =>
        document.querySelectorAll('.mpe-mermaid-zoom-overlay').length;
      svg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const animating = document.querySelectorAll(
        '.mpe-mermaid-zoom-animating',
      ).length;
      const opened = overlays();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      return { opened, animating, closed: overlays() };
    });
    expect(states).toEqual({ opened: 1, animating: 0, closed: 0 });
  });
});

test.describe('on a touch screen', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  });

  /** Real touches: each step is where the fingers are. */
  async function touch(page: Page, steps: [number, number][][]) {
    const client = await page.context().newCDPSession(page);
    const send = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      points: [number, number][],
    ) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    await send('touchStart', [steps[0][0]]);
    if (steps[0].length > 1) {
      await send('touchStart', steps[0]);
    }
    for (const step of steps.slice(1)) {
      await send('touchMove', step);
    }
    await send('touchEnd', []);
  }

  test('two fingers zoom, one pans, and a tap closes', async ({ page }) => {
    await openExport(page);
    await page.locator('#wide').tap({ position: { x: 100, y: 20 } });
    const fitted = await zoomed(page);
    expect(fitted.width).toBeCloseTo(390 * 0.95, 0);

    // Apart, around (195, 422).
    await touch(page, [
      [
        [145, 422],
        [245, 422],
      ],
      [
        [95, 422],
        [295, 422],
      ],
      [
        [45, 422],
        [345, 422],
      ],
    ]);
    const pinched = await zoomed(page);
    expect(pinched.width / fitted.width).toBeCloseTo(3, 1);
    expect(pinched.x + pinched.width / 2).toBeCloseTo(195, 0);
    expect(pinched.y + pinched.height / 2).toBeCloseTo(422, 0);
    // It is the diagram that is zoomed, not the page.
    expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);

    await touch(page, [[[200, 400]], [[170, 380]], [[140, 360]]]);
    const panned = await zoomed(page);
    expect(panned.x).toBeCloseTo(pinched.x - 60, 0);
    expect(panned.y).toBeCloseTo(pinched.y - 40, 0);

    // Together again.
    await touch(page, [
      [
        [95, 422],
        [295, 422],
      ],
      [
        [145, 422],
        [245, 422],
      ],
    ]);
    expect((await zoomed(page)).width / panned.width).toBeCloseTo(0.5, 1);

    // Where the diagram of the page is: the tap must not open it again.
    const source = (await page.locator('#wide').first().boundingBox())!;
    await page.touchscreen.tap(
      source.x + source.width / 2,
      source.y + source.height / 2,
    );
    await expect(overlay(page)).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(overlay(page)).toHaveCount(0);
  });
});

test.describe('in the preview', () => {
  interface Message {
    command: string;
  }
  type Host = Window & { __messages: Message[] };

  async function openPreview(page: Page): Promise<void> {
    const config = {
      sourceUri: 'file:///tmp/zoom.md',
      isVSCode: true,
      clickToRevealSource: true,
      enablePreviewContextMenu: false,
    };
    await page.addInitScript(() => {
      const host = window as unknown as Host & { acquireVsCodeApi: unknown };
      host.__messages = [];
      host.acquireVsCodeApi = () => ({
        postMessage: (message: Message) => host.__messages.push(message),
        getState: () => null,
        setState: () => undefined,
      });
    });
    await page.route(`${server.url}/zoom.html`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta id="crossnote-data" data-config="${escape(JSON.stringify(config))}">
<style>body { margin: 0; } ${css}</style><script defer src="${server.url}/zoom.js"></script></head>
<body><script src="${server.url}/preview.js"></script></body></html>`,
      }),
    );
    await page.route(`${server.url}/preview.js`, (route) =>
      route.fulfill({ contentType: 'text/javascript', body: previewJs }),
    );
    await page.route(`${server.url}/zoom.js`, (route) =>
      route.fulfill({ contentType: 'text/javascript', body: zoomJs }),
    );
    await page.goto(`${server.url}/zoom.html`);
    await page.waitForFunction(() => document.body.style.zoom === '1');
    await page.evaluate((html) => {
      document.querySelector('[data-for="preview"]')!.innerHTML = html;
    }, `<p data-source-line="1" id="text">Text</p><div data-source-line="3">${DIAGRAM}</div>`);
  }

  const reveals = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as Host).__messages.filter(
          ({ command }) => command === 'revealSourcePosition',
        ).length,
    );

  test('a click on a diagram zooms it and does not reveal its source', async ({
    page,
  }) => {
    await openPreview(page);
    await page.locator('#text').click();
    expect(await reveals(page)).toBe(1);

    await page.locator('#wide').click({ position: { x: 300, y: 20 } });
    await zoomed(page);
    await page.keyboard.press('Escape');
    await expect(overlay(page)).toHaveCount(0);
    expect(await reveals(page)).toBe(1);
  });

  test('a Ctrl/Cmd+click on a diagram reaches the preview', async ({
    page,
  }) => {
    await openPreview(page);
    await page.evaluate(() => {
      document.addEventListener('click', (event) => {
        document.body.dataset.reached = String(!event.defaultPrevented);
      });
    });
    // Cmd on macOS, where a Ctrl+click is a context menu and sends no click.
    await page.locator('#wide').click({
      position: { x: 300, y: 20 },
      modifiers: ['ControlOrMeta'],
    });
    await expect(page.locator('body')).toHaveAttribute('data-reached', 'true');
    await expect(overlay(page)).toHaveCount(0);
  });

  test('a trackpad pinch zooms the diagram, not the preview', async ({
    page,
  }) => {
    await openPreview(page);
    await page.locator('#wide').click({ position: { x: 300, y: 20 } });
    const fitted = await zoomed(page);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -50);
    await page.keyboard.up('Control');
    await expect
      .poll(async () => (await zoomed(page)).width)
      .toBeGreaterThan(fitted.width * 1.3);
    expect(await page.evaluate(() => document.body.style.zoom)).toBe('1');
  });

  test('the overlay fits the window where the preview is zoomed', async ({
    page,
  }) => {
    await openPreview(page);
    await page.evaluate(() => {
      window.postMessage({ command: 'zoomIn' }, '*');
      window.postMessage({ command: 'zoomIn' }, '*');
    });
    await expect
      .poll(() => page.evaluate(() => Number(document.body.style.zoom)))
      .toBeGreaterThan(1.15);
    const { width, height } = page.viewportSize()!;
    await page.locator('#wide').click({ position: { x: 300, y: 20 } });
    const box = await zoomed(page);
    expect(box.width).toBeCloseTo(
      Math.min(width, (height * WIDTH) / HEIGHT) * 0.95,
      0,
    );
    expect(box.x + box.width / 2).toBeCloseTo(width / 2, 0);
  });
});
