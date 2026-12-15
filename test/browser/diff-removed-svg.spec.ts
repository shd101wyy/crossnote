import { expect, Page, test } from '@playwright/test';
import { diffRenderedHtml } from '../../src/markdown-engine/diff-html';
import { sanitizeStableHTML } from '../../src/markdown-engine/sanitize';
import { startServer, TestServer } from './server';

/**
 * An inline diff shows a removed and an added copy of a block in one page.
 * The ids of a removed SVG or MathML tree get a prefix of their own and what
 * refers to them inside the tree follows, so that an added copy keeping the
 * ids of the removed one draws its own parts and not the removed copy's
 * (#692). Which element a reference resolves to is the browser's reading of
 * the page, so it is read here in a real one.
 */

/** A logo whose `<use>` draws `shape`: `width` wide, from its own rectangle. */
function logo(width: number): string {
  return (
    '<p><svg id="logo" width="100" height="20">' +
    `<defs><g id="shape"><rect width="${width}" height="10"></rect></g></defs>` +
    '<use href="#shape"></use></svg></p>'
  );
}

/** What each copy of the page draws, and which copy an id names. */
function drawn(page: Page) {
  return page.evaluate(() => {
    const sideOf = (element: Element | null): string | null =>
      element?.closest('[data-diff-side]')?.getAttribute('data-diff-side') ??
      null;
    const svgs = Array.from(document.querySelectorAll('svg'));
    return ['original', 'modified'].map((side) => {
      const svg = svgs.find((candidate) => sideOf(candidate) === side) ?? null;
      return {
        side,
        ownWidth: svg?.querySelector('rect')?.getBBox().width ?? null,
        drawnWidth: svg?.querySelector('use')?.getBBox().width ?? null,
        shape: sideOf(document.getElementById('shape')),
        removedShape: sideOf(document.getElementById('mpe-diff-removed-shape')),
      };
    });
  });
}

let server: TestServer;

test.beforeAll(async () => {
  server = await startServer();
});

test.afterAll(async () => {
  await server?.close();
});

test('each copy of an SVG that keeps the ids of the other draws its own parts', async ({
  page,
}) => {
  await page.goto(server.url);
  // As `parseDiffMD` hands the diff to a host.
  const html = sanitizeStableHTML(diffRenderedHtml(logo(10), logo(40)));
  await page.evaluate((markup) => {
    const element = document.createElement('div');
    element.innerHTML = markup;
    document.body.appendChild(element);
  }, html);

  expect(await drawn(page)).toEqual([
    {
      side: 'original',
      ownWidth: 10,
      drawnWidth: 10,
      shape: 'modified',
      removedShape: 'original',
    },
    {
      side: 'modified',
      ownWidth: 40,
      drawnWidth: 40,
      shape: 'modified',
      removedShape: 'original',
    },
  ]);
});
