import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'esbuild';
import { escape } from 'html-escaper';

/**
 * The host's link policy reaches the preview in the `data-security-policy`
 * attribute of the page. The jest suites cover the sanitizer and the click
 * classification on their own; these tests mount the real preview container
 * and follow a link the whole way: the policy is read from the page, the
 * link survives the sanitizer, and a click hands the host the URI as it was
 * written.
 */

type ClickMessage = {
  command: string;
  args: { uri: string; href: string; scheme: string }[];
};

type HostWindow = Window & { outbound: ClickMessage[] };

const SOURCE_URI = 'file:///notes/links.md';
// Encoded delimiters have to arrive as they were written: the host checks
// the exact destination before it opens it.
const APPROVED = 'example-app://open/items/A%26B%23C%2520';
const OUTLINE = 'example-app://open/items/OUTLINE';
const WEB = 'https://example.com/';

const HTML = `
  <h1 id="title" data-source-line="1">Title</h1>
  <p data-source-line="2">
    <a id="approved" href="${APPROVED}">paper</a>
    <a id="tag-styled" class="tag" href="${APPROVED}">tagged paper</a>
    <a id="other" href="other-app://open?item=1">note</a>
    <a id="web" href="${WEB}">web</a>
    <img id="image" src="example-app://image" alt="image">
  </p>
  <svg width="80" height="20"><a href="${APPROVED}"><text y="15">svg</text></a></svg>`;

const TOC_HTML = `<a href="#title">Title</a><a href="${OUTLINE}">outline paper</a>`;

let bundle: string;
test.beforeAll(async () => {
  const { outputFiles } = await build({
    entryPoints: [path.join(__dirname, 'preview-container-harness.tsx')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
  });
  bundle = outputFiles[0].text;
});

async function openPreview(
  page: Page,
  securityPolicy?: { additionalLinkSchemes: string[] },
) {
  const url = 'http://crossnote.test/links.html';
  const config = { sourceUri: SOURCE_URI, isVSCode: true };
  const policy = securityPolicy
    ? ` data-security-policy="${escape(JSON.stringify(securityPolicy))}"`
    : '';
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!DOCTYPE html><html><head>
          <meta id="crossnote-data" data-config="${escape(JSON.stringify(config))}"${policy}>
          </head><body class="preview-container" data-sidebar-toc></body></html>`,
    }),
  );
  await page.addInitScript(() => {
    const host = Object.assign(window, { outbound: [] as unknown[] });
    Object.assign(window, {
      acquireVsCodeApi: () => ({
        postMessage: (message: unknown) => host.outbound.push(message),
      }),
    });
  });
  await page.goto(url);
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    ({ html, tocHTML, sourceUri }) => {
      window.postMessage(
        {
          command: 'updateHtml',
          html,
          class: 'rendered',
          markdown: '',
          totalLineCount: 4,
          tocHTML,
          sourceUri,
          sourceScheme: 'file',
        },
        '*',
      );
    },
    { html: HTML, tocHTML: TOC_HTML, sourceUri: SOURCE_URI },
  );
  await expect(page.locator('[data-for="preview"] #web')).toBeVisible();
  await page.getByRole('button', { name: 'Toggle sidebar TOC' }).click();
  await expect(page.locator('.md-sidebar-toc a').first()).toBeVisible();
}

const preview = (page: Page, selector: string) =>
  page.locator(`[data-for="preview"] ${selector}`);

const clickedLinks = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as HostWindow).outbound
      .filter((message) => message.command === 'clickTagA')
      .map((message) => message.args[0]),
  );

test('keeps a host-approved link and hands the host its exact URI', async ({
  page,
}) => {
  await openPreview(page, { additionalLinkSchemes: ['example-app'] });

  await expect(preview(page, '#approved')).toHaveAttribute('href', APPROVED);
  // Only the approved scheme, and only on an HTML anchor.
  await expect(preview(page, '#other')).not.toHaveAttribute('href');
  await expect(preview(page, '#image')).not.toHaveAttribute('src');
  await expect(preview(page, 'svg a')).not.toHaveAttribute('href');

  await preview(page, '#approved').click();
  expect(await clickedLinks(page)).toEqual([
    {
      uri: SOURCE_URI,
      href: encodeURIComponent(APPROVED),
      scheme: 'file',
    },
  ]);
  // The click is the host's to act on; the page itself goes nowhere.
  expect(page.url()).toBe('http://crossnote.test/links.html');
});

test('keeps a host-approved link of the outline', async ({ page }) => {
  await openPreview(page, { additionalLinkSchemes: ['example-app'] });

  const link = page.locator('.md-sidebar-toc a', { hasText: 'outline paper' });
  await expect(link).toHaveAttribute('href', OUTLINE);
  await link.click();
  expect(await clickedLinks(page)).toEqual([
    { uri: SOURCE_URI, href: encodeURIComponent(OUTLINE), scheme: 'file' },
  ]);
});

test('hands the host the exact URI from an approved link with class="tag"', async ({
  page,
}) => {
  await openPreview(page, { additionalLinkSchemes: ['example-app'] });

  await preview(page, '#tag-styled').click();
  expect(await clickedLinks(page)).toEqual([
    { uri: SOURCE_URI, href: encodeURIComponent(APPROVED), scheme: 'file' },
  ]);
});

test('removes the same links from a page that carries no policy', async ({
  page,
}) => {
  await openPreview(page);

  await expect(preview(page, '#approved')).not.toHaveAttribute('href');
  await expect(
    page.locator('.md-sidebar-toc a', { hasText: 'outline paper' }),
  ).not.toHaveAttribute('href');

  // A link without an address reaches no handler; a web link still does,
  // so the silence above is not a preview that bound nothing.
  await preview(page, '#approved').click();
  await preview(page, '#web').click();
  expect(await clickedLinks(page)).toEqual([
    { uri: SOURCE_URI, href: encodeURIComponent(WEB), scheme: 'file' },
  ]);
});
