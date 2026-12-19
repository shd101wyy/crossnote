import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { escape } from 'html-escaper';
import { build } from 'esbuild';
import { startServer, TestServer } from './server';

/**
 * The pass of the real preview container over the task checkboxes of a page
 * (`bindTaskListEvent`): which checkbox takes the place of its item's bullet,
 * and what a click tells the host. The HTML is laid out as the engine lays it
 * out; the engine's own output is tested by the jest suites.
 */

const SOURCE_URI = 'file:///tmp/task-checkbox.md';
/** The preview that is shown, in the page of the harness. */
const SHOWN = '.markdown-preview:not(.hidden-preview) ';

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

/** Open the preview showing `html`, as the extension hands it over after an edit. */
async function openPreview(page: Page, html: string) {
  const config = {
    sourceUri: SOURCE_URI,
    cursorLine: 0,
    isVSCode: true,
    scrollSync: false,
    zoomLevel: 0,
    enablePreviewContextMenu: false,
  };
  await page.route(`${server.url}/task-checkbox.html`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8">
    <meta id="crossnote-data" data-config="${escape(JSON.stringify(config))}">
    <style>
      .hidden-preview { display: none; }
    </style>
  </head>
  <body class="preview-container">
    <script src="${server.url}/webview/preview.js"></script>
  </body>
</html>`,
    }),
  );
  await page.route(`${server.url}/webview/preview.js`, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: previewHarnessJs }),
  );
  await page.addInitScript(() => {
    const hostWindow = window as unknown as {
      __hostMessages: Array<{ command: string; args: unknown[] }>;
      acquireVsCodeApi: () => unknown;
    };
    hostWindow.__hostMessages = [];
    hostWindow.acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => {
        hostWindow.__hostMessages.push(
          message as { command: string; args: unknown[] },
        );
      },
      getState: () => null,
      setState: () => undefined,
    });
  });
  await page.goto(`${server.url}/task-checkbox.html`);
  await page.evaluate(
    (message) => {
      window.postMessage(message, '*');
    },
    {
      command: 'updateHtml',
      html,
      id: '',
      class: 'rendered',
      totalLineCount: 3,
      tocHTML: '',
      sourceUri: SOURCE_URI,
      sourceScheme: 'file',
      markdown: '',
    },
  );
  await expect
    .poll(() => page.locator(`${SHOWN.trim()}.rendered`).count())
    .toBe(1);
}

/** Click the first element of the preview that `selector` names, as a click on it is dispatched. */
function clickInPreview(page: Page, selector: string) {
  return page.evaluate((selector) => {
    (
      document.querySelector(`.markdown-preview ${selector}`) as HTMLElement
    ).click();
  }, selector);
}

/** What a click on a checkbox told the host, as `[line, column]`. */
function checkboxClicks(page: Page) {
  return page.evaluate(() =>
    (
      window as unknown as {
        __hostMessages: Array<{ command: string; args: unknown[] }>;
      }
    ).__hostMessages
      .filter((message) => message.command === 'clickTaskListCheckbox')
      .map((message) => message.args.slice(1)),
  );
}

test('a checkbox that names no line — of a list that was imported — takes the place of the bullet, and a click tells the host nothing', async ({
  page,
}) => {
  await openPreview(
    page,
    '<ul><li><input type="checkbox" class="task-list-item-checkbox"> imported</li></ul>',
  );
  await expect(page.locator(`${SHOWN}li.task-list-item`)).toHaveCount(1);
  await expect(
    page.locator(`${SHOWN}input.task-list-item-leading`),
  ).toHaveCount(1);
  await clickInPreview(page, 'input.task-list-item-checkbox');
  expect(await checkboxClicks(page)).toEqual([]);
});

test('a checkbox in the middle of an item is left to the text, and a click names its marker', async ({
  page,
}) => {
  await openPreview(
    page,
    '<ul><li data-source-line="1"><input type="checkbox" class="task-list-item-checkbox" data-source-line="1" data-checkbox-offset="2"> done <input type="checkbox" class="task-list-item-checkbox" data-source-line="1" data-checkbox-offset="15"> todo</li></ul>',
  );
  // One item without its bullet, one checkbox that leads it, one in the text.
  await expect(page.locator(`${SHOWN}li.task-list-item`)).toHaveCount(1);
  await expect(
    page.locator(`${SHOWN}input.task-list-item-leading`),
  ).toHaveCount(1);
  await expect(
    page.locator(
      `${SHOWN}li.task-list-item > input:not(.task-list-item-leading)`,
    ),
  ).toHaveCount(1);

  await clickInPreview(page, 'input[data-checkbox-offset="15"]');
  expect(await checkboxClicks(page)).toEqual([[0, 15]]);
});

test('a checkbox that names a line only is clicked by the first marker of the line', async ({
  page,
}) => {
  await openPreview(
    page,
    '<ul><li data-source-line="2"><input type="checkbox" class="task-list-item-checkbox" data-source-line="2"> task</li></ul>',
  );
  await expect(
    page.locator(`${SHOWN}input.task-list-item-leading`),
  ).toHaveCount(1);
  await clickInPreview(page, 'input.task-list-item-checkbox');
  const clicks = await checkboxClicks(page);
  expect(clicks).toHaveLength(1);
  expect(clicks[0][0]).toBe(1);
  expect(clicks[0][1]).toBeUndefined();
});

test('a checkbox of an embedded note leads its item and is not clicked: it names the lines of its own file', async ({
  page,
}) => {
  await openPreview(
    page,
    '<div class="wikilink-embed-content"><ul><li data-source-line="1"><input type="checkbox" class="task-list-item-checkbox" data-source-line="1" data-checkbox-offset="2"> embedded</li></ul></div>',
  );
  await expect(
    page.locator(
      `${SHOWN}.wikilink-embed-content input.task-list-item-leading`,
    ),
  ).toHaveCount(1);
  await clickInPreview(page, 'input.task-list-item-checkbox');
  expect(await checkboxClicks(page)).toEqual([]);
});
