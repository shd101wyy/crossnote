import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { build } from 'esbuild';
import { escape } from 'html-escaper';
import { getDefaultNotebookConfig } from '../../src/notebook/types';
import { startServer, TestServer } from './server';

/**
 * `mouseWheelZoom` controls whether `Ctrl`/`Cmd` + mouse wheel zooms the
 * preview in and out (vscode-mpe#2499). These tests drive the real preview
 * container in a browser and check both modifier keys, default-prevented
 * behavior (so scrolling still works when disabled), and that other zoom
 * controls keep working.
 */

type HostMessage = {
  command: string;
  args: unknown[];
};

type ZoomWindow = Window & {
  __hostMessages: HostMessage[];
};

const SOURCE_URI = 'file:///tmp/mouse-wheel-zoom.md';

let server: TestServer;
let harnessJs: string;

test.beforeAll(async () => {
  server = await startServer();
  const { outputFiles } = await build({
    entryPoints: [path.resolve(__dirname, 'preview-container-harness.tsx')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    loader: { '.svg': 'dataurl' },
    write: false,
  });
  harnessJs = outputFiles[0].text;
  expect(harnessJs).not.toBe('');
});

test.afterAll(async () => {
  await server?.close();
});

async function openPreview(
  page: Page,
  {
    mouseWheelZoom,
    isVSCode = true,
  }: {
    mouseWheelZoom?: boolean;
    isVSCode?: boolean;
  } = {},
) {
  const config = {
    sourceUri: SOURCE_URI,
    isVSCode,
    enablePreviewContextMenu: false,
    ...(mouseWheelZoom === undefined ? {} : { mouseWheelZoom }),
  };
  await page.route(`${server.url}/zoom.html`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8">
    <meta id="crossnote-data" data-config="${escape(JSON.stringify(config))}">
  </head>
  <body>
    <script src="${server.url}/webview/preview.js"></script>
  </body>
</html>`,
    }),
  );
  await page.route(`${server.url}/webview/preview.js`, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: harnessJs }),
  );
  await page.addInitScript(() => {
    const hostWindow = window as unknown as ZoomWindow & {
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

  await page.goto(`${server.url}/zoom.html`);
  await page.waitForFunction(() => document.body.style.zoom === '1');
}

function dispatchWheel(
  page: Page,
  init: { deltaY: number; ctrlKey?: boolean; metaKey?: boolean },
) {
  return page.evaluate(({ deltaY, ctrlKey, metaKey }) => {
    const event = new WheelEvent('wheel', {
      deltaY,
      ctrlKey: !!ctrlKey,
      metaKey: !!metaKey,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    return {
      defaultPrevented: event.defaultPrevented,
    };
  }, init);
}

const bodyZoom = (page: Page) =>
  page.evaluate(() => parseFloat(document.body.style.zoom || '1'));

const zoomMessages = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as ZoomWindow).__hostMessages
      .filter((message) => message.command === 'setZoomLevel')
      .map((message) => message.args[1] as number),
  );

test('getDefaultNotebookConfig enables mouseWheelZoom by default', () => {
  expect(getDefaultNotebookConfig().mouseWheelZoom).toBe(true);
});

test('Ctrl+wheel and Cmd+wheel zoom by default', async ({ page }) => {
  await openPreview(page);

  const ctrlIn = await dispatchWheel(page, { deltaY: -100, ctrlKey: true });
  expect(ctrlIn.defaultPrevented).toBe(true);
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1.1, 5);

  const cmdOut = await dispatchWheel(page, { deltaY: 100, metaKey: true });
  expect(cmdOut.defaultPrevented).toBe(true);
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1, 5);

  // Plain wheel scrolling without modifiers is not intercepted.
  const plain = await dispatchWheel(page, { deltaY: -100 });
  expect(plain.defaultPrevented).toBe(false);
  expect(await bodyZoom(page)).toBeCloseTo(1, 5);
});

test('Ctrl+wheel and Cmd+wheel zoom when mouseWheelZoom is true', async ({
  page,
}) => {
  await openPreview(page, { mouseWheelZoom: true });

  const cmdIn = await dispatchWheel(page, { deltaY: -100, metaKey: true });
  expect(cmdIn.defaultPrevented).toBe(true);
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1.1, 5);

  const ctrlOut = await dispatchWheel(page, { deltaY: 100, ctrlKey: true });
  expect(ctrlOut.defaultPrevented).toBe(true);
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1, 5);
});

test('Ctrl+wheel and Cmd+wheel do not zoom or block scrolling when mouseWheelZoom is false', async ({
  page,
}) => {
  await openPreview(page, { mouseWheelZoom: false });
  const initialMessages = await zoomMessages(page);

  for (const init of [
    { deltaY: -100, metaKey: true },
    { deltaY: 100, metaKey: true },
    { deltaY: -100, ctrlKey: true },
    { deltaY: 100, ctrlKey: true },
  ]) {
    const result = await dispatchWheel(page, init);
    expect(result.defaultPrevented).toBe(false);
  }

  expect(await bodyZoom(page)).toBeCloseTo(1, 5);
  expect(await zoomMessages(page)).toEqual(initialMessages);
});

test('manual zoom commands still work when mouseWheelZoom is false', async ({
  page,
}) => {
  await openPreview(page, { mouseWheelZoom: false });

  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { command: 'zoomIn' } }),
    );
  });
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1.1, 5);

  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { command: 'zoomOut' } }),
    );
  });
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1, 5);

  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { command: 'zoomIn' } }),
    );
  });
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1.1, 5);

  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { command: 'resetZoom' } }),
    );
  });
  await expect.poll(() => bodyZoom(page)).toBeCloseTo(1, 5);
});
