import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'esbuild';
import { escape } from 'html-escaper';
import less from 'less';

let bundle: string;
let css: string;
test.beforeAll(async () => {
  const { outputFiles } = await build({
    entryPoints: [path.join(__dirname, 'preview-container-harness.tsx')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
  });
  bundle = outputFiles[0].text;
  const result = await less.render(
    readFileSync(path.resolve(__dirname, '../../styles/preview.less'), 'utf8'),
  );
  css = result.css;
});

async function openPreview(
  page: Page,
  {
    scrollSync = false,
    styles = '',
    longParagraph = false,
    zoomLevel = 1,
    media = '',
  }: {
    scrollSync?: boolean;
    styles?: string;
    longParagraph?: boolean;
    zoomLevel?: number;
    media?: string;
  } = {},
) {
  const url = 'http://crossnote.test/reading.html';
  const sourceUri = 'file:///repro.md';
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!DOCTYPE html><html><head>
          <meta id="crossnote-data" data-config="${escape(JSON.stringify({ sourceUri, scrollSync, zoomLevel, isVSCode: true }))}">
          <style>${css}
            .hidden-preview, .md-sidebar-toc.hidden { display: none; }
            .markdown-preview { font: 18px/24px sans-serif; padding: 24px; box-sizing: border-box; }
            ${styles}
          </style>
          </head><body class="preview-container" data-sidebar-toc></body></html>`,
    }),
  );
  await page.setViewportSize({ width: 900, height: 600 });
  await page.addInitScript(() => {
    const host = Object.assign(window, { outbound: [] as string[] });
    Object.assign(window, {
      acquireVsCodeApi: () => ({
        postMessage: ({ command }: { command: string }) =>
          host.outbound.push(command),
      }),
    });
  });
  await page.goto(url);
  await page.addScriptTag({ content: bundle });
  const paragraph =
    'Words that wrap at different positions in the two layouts. '.repeat(8);
  const html = Array.from({ length: 28 }, (_, i) => {
    const text =
      i === 18 && longParagraph
        ? paragraph.repeat(7) +
          '<span id="reading">Reading marker</span> ' +
          paragraph.repeat(5)
        : paragraph;
    return `${i === 18 ? media : ''}<h2 id="section-${i}" data-source-line="${i * 2 + 1}">Section ${i}</h2><p data-source-line="${i * 2 + 2}">${text}</p>`;
  }).join('');
  await page.evaluate(
    ({ html, sourceUri }) => {
      window.postMessage(
        {
          command: 'updateHtml',
          html,
          class: 'rendered',
          markdown: '',
          totalLineCount: 58,
          tocHTML: '<a href="#section-18">Section 18</a>',
          sourceUri,
        },
        '*',
      );
    },
    { html, sourceUri },
  );
  const toggle = page.getByRole('button', { name: 'Toggle sidebar TOC' });
  // A click on the element, not at its position: before Chromium 128 the
  // button, fixed inside the zoomed body, is laid out outside the viewport.
  const clickToggle = () =>
    toggle.evaluate((button) => (button as HTMLElement).click());
  const heading = page.locator('[data-for="preview"] #section-18');
  const top = () => heading.evaluate((el) => el.getBoundingClientRect().top);
  await expect(heading).toBeVisible();
  await clickToggle();
  await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
  return { toggle, clickToggle, heading, top, sourceUri };
}

test('keeps the current reading position when toggling the sidebar TOC', async ({
  page,
}) => {
  const { clickToggle, top, sourceUri } = await openPreview(page, {
    longParagraph: true,
  });
  await page.locator('.md-sidebar-toc a').click();
  await expect.poll(top).toBeGreaterThanOrEqual(-2);
  await expect.poll(top).toBeLessThanOrEqual(2);
  const before = await top();
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(5);

  await clickToggle();
  await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
  const reading = page.locator('[data-for="preview"] #reading');
  const readingTop = () =>
    reading.evaluate((el) => el.getBoundingClientRect().top);
  await reading.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().top - 10),
  );
  const readingBefore = await readingTop();
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  const readingAfter = await readingTop();
  // An adjacent word can wrap onto another line after the width change.
  expect(Math.abs(readingAfter - readingBefore)).toBeLessThanOrEqual(24);
  expect(await top()).toBeLessThan(-100);

  for (let cycle = 0; cycle < 2; cycle++) {
    await clickToggle();
    await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
    await clickToggle();
    await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
    expect(Math.abs((await readingTop()) - readingAfter)).toBeLessThanOrEqual(
      5,
    );
  }

  await page.evaluate((sourceUri) => {
    window.postMessage(
      {
        command: 'updateHtml',
        class: 'rendered',
        html: '<h2 id="short-heading">Short document</h2><p>One paragraph.</p>',
        sourceUri,
      },
      '*',
    );
  }, sourceUri);
  const shortHeading = page.locator('[data-for="preview"] #short-heading');
  await expect(shortHeading).toBeVisible();
  await clickToggle();
  await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('finds visible content below blank space', async ({ page }) => {
  const { clickToggle, heading, top } = await openPreview(page, {
    styles: '#section-18 { margin-top: 220px; }',
  });
  await heading.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().top - 150),
  );
  const before = await top();
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(5);
});

test('uses the visible reading position after resizing the preview', async ({
  page,
}) => {
  const { clickToggle, heading } = await openPreview(page, {
    styles: 'html { overflow-anchor: none; }',
  });
  await heading.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().top),
  );
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  await page.setViewportSize({ width: 650, height: 600 });
  const reading = await page.evaluateHandle(() => {
    for (const y of [1, 5, 9, 13, 17, 21, 25, 29]) {
      const range = document.caretRangeFromPoint(98, y);
      if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) continue;
      const text = range.startContainer as Text;
      if (!text.parentElement?.closest('[data-for="preview"]')) continue;
      const offset = Math.min(range.startOffset, text.length - 1);
      if (offset < 0) continue;
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      const rect = range.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top <= y && rect.bottom >= y) return range;
    }
    throw new Error(
      'No visible text found near the top of the resized preview',
    );
  });
  const readingTop = () =>
    reading.evaluate((range) => range.getBoundingClientRect().top);
  const before = await readingTop();
  await clickToggle();
  await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
  // Text sampled beside the restored anchor can wrap to an adjacent line.
  expect(Math.abs((await readingTop()) - before)).toBeLessThanOrEqual(24);
});

test('keeps the reading position when a source scroll is pending', async ({
  page,
}) => {
  const { heading, top } = await openPreview(page, {
    scrollSync: true,
    styles: 'html { overflow-anchor: none; }',
  });
  await heading.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().top),
  );
  const before = await top();
  const animation = await scrollAnimationDriver(page);
  const message = {
    command: 'changeTextEditorSelection',
    line: 20,
    topRatio: 0,
  };
  await page.evaluate((message) => {
    window.addEventListener(
      'message',
      function closeSidebar(event: MessageEvent) {
        if (event.data.command === message.command) {
          window.removeEventListener('message', closeSidebar);
          document.querySelector('button')?.click();
        }
      },
    );
    window.postMessage(message, '*');
  }, message);
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  await animation.settle();
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(5);

  await dispatchSourcePosition(page, message);
  await animation.settle();
  const target = page.locator('[data-for="preview"] #section-10');
  await expect
    .poll(async () =>
      Math.abs(await target.evaluate((el) => el.getBoundingClientRect().top)),
    )
    .toBeLessThanOrEqual(5);
});

// Advance the source animation ticks while letting Chromium deliver real paints and scroll events.
async function scrollAnimationDriver(page: Page) {
  await nextPaint(page);
  await page.evaluate(() => {
    const pending = new Map<number, () => void>();
    const host: Window = window;
    const set = host.setTimeout.bind(host);
    const clear = host.clearTimeout.bind(host);
    let id = 1000000;
    host.setTimeout = (
      callback: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (delay !== 10 || typeof callback !== 'function')
        return set(callback, delay, ...args);
      pending.set(++id, () => callback(...args));
      return id;
    };
    host.clearTimeout = (timer?: number) => {
      if (timer === undefined || !pending.delete(timer)) clear(timer);
    };
    Object.assign(window, {
      runSourceScrollTicks: (limit: number) => {
        for (let i = 0; i < limit; i++) {
          const next = pending.entries().next();
          if (next.done) return;
          const [key, tick] = next.value;
          pending.delete(key);
          tick();
        }
      },
      pendingSourceScrollTicks: () => pending.size,
    });
  });
  const ticks = (count: number) =>
    page.evaluate((count) => {
      (
        window as unknown as { runSourceScrollTicks: (limit: number) => void }
      ).runSourceScrollTicks(count);
    }, count);
  return {
    tick: () => ticks(1),
    settle: async () => {
      await ticks(30);
      await expect
        .poll(() =>
          page.evaluate(() =>
            (
              window as unknown as { pendingSourceScrollTicks: () => number }
            ).pendingSourceScrollTicks(),
          ),
        )
        .toBe(0);
      await nextPaint(page);
    },
  };
}

function nextPaint(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function dispatchSourcePosition(
  page: Page,
  fields: { line: number; topRatio: number; forced?: boolean },
) {
  await page.evaluate(
    (fields) =>
      new Promise<void>((resolve) => {
        window.addEventListener(
          'message',
          function received(event: MessageEvent) {
            if (event.data.command !== 'changeTextEditorSelection') return;
            window.removeEventListener('message', received);
            resolve();
          },
        );
        window.postMessage(
          { command: 'changeTextEditorSelection', ...fields },
          '*',
        );
      }),
    fields,
  );
}

test('preserves a one-shot forced source position when toggling during animation', async ({
  page,
}) => {
  const { clickToggle, heading } = await openPreview(page, {
    styles: 'html { overflow-anchor: none; }',
  });
  await heading.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().top),
  );
  const animation = await scrollAnimationDriver(page);
  const start = await page.evaluate(() => window.scrollY);
  await dispatchSourcePosition(page, { line: 20, topRatio: 0, forced: true });
  await animation.tick();
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(start);
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  await animation.settle();
  const target = await page
    .locator('[data-for="preview"] #section-10')
    .evaluate((el) => el.getBoundingClientRect().top);
  expect(Math.abs(target)).toBeLessThanOrEqual(5);
});

test('rapid toggles during source animation do not echo a scroll to the editor', async ({
  page,
}) => {
  const { clickToggle, heading } = await openPreview(page, {
    scrollSync: true,
    styles: 'html { overflow-anchor: none; }',
  });
  await heading.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().top),
  );
  const animation = await scrollAnimationDriver(page);
  const read = () =>
    page.evaluate(() =>
      (window as Window & { outbound?: string[] }).outbound?.filter(
        (command) =>
          command === 'revealLine' || command === 'revealSourcePosition',
      ),
    );
  await dispatchSourcePosition(page, { line: 32, topRatio: 0 });
  const start = await page.evaluate(() => window.scrollY);
  await animation.tick();
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(start);
  await page.evaluate(() => {
    const host = window as Window & { outbound?: string[] };
    if (host.outbound) host.outbound.length = 0;
  });
  for (const open of [false, true, false, true, false]) {
    await clickToggle();
    await expect
      .poll(() => page.locator('body.show-sidebar-toc').count())
      .toBe(Number(open));
  }
  await animation.settle();
  expect(await read()).toEqual([]);
  await page.evaluate(() => window.scrollBy(0, 100));
  await nextPaint(page);
  await expect.poll(async () => (await read())?.length).toBeGreaterThan(0);
});

for (const zoomLevel of [0.5, 1, 1.5, 2]) {
  test(`preserves the heading at ${zoomLevel * 100}% zoom in both directions`, async ({
    page,
  }) => {
    const { clickToggle, heading, top } = await openPreview(page, {
      zoomLevel,
    });
    await expect
      .poll(() => page.evaluate(() => document.body.style.zoom))
      .toBe(String(zoomLevel));
    // The heading to the top of the window: a rectangle's pixel is not one
    // the window scrolls in before Chromium 128.
    const scale = await rectScale(page);
    await heading.evaluate(
      (el, scale) => window.scrollBy(0, el.getBoundingClientRect().top * scale),
      scale,
    );
    const before = await top();
    for (const open of [false, true]) {
      await clickToggle();
      await expect
        .poll(() => page.locator('body.show-sidebar-toc').count())
        .toBe(Number(open));
      // Within five of the pixels the window scrolls in.
      expect(Math.abs(((await top()) - before) * scale)).toBeLessThanOrEqual(5);
    }
  });
}

/**
 * The pixels the window scrolls in per pixel of a rectangle: 1 from
 * Chromium 128 on, the zoom of the preview before, as the engine finds it.
 */
function rectScale(page: Page): Promise<number> {
  return page.evaluate(() => {
    const plain = document.createElement('div');
    plain.style.cssText =
      'position:absolute;top:0;left:0;width:10px;height:10px;visibility:hidden';
    const zoomed = plain.cloneNode() as HTMLElement;
    zoomed.style.zoom = '2';
    document.body.append(plain, zoomed);
    const follows =
      zoomed.getBoundingClientRect().width >
      plain.getBoundingClientRect().width * 1.5;
    plain.remove();
    zoomed.remove();
    return follows ? 1 : parseFloat(document.body.style.zoom) || 1;
  });
}

for (const [label, media] of [
  [
    'image',
    '<img id="media" alt="" width="260" height="180" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">',
  ],
  [
    'non-text block',
    '<div id="media" aria-hidden="true" style="height:180px;background:#ddd"></div>',
  ],
]) {
  test(`preserves a visible ${label} below a large blank area`, async ({
    page,
  }) => {
    const { clickToggle } = await openPreview(page, {
      media,
      styles: '#media { display:block; margin: 340px 0 600px; }',
    });
    const element = page.locator('[data-for="preview"] #media');
    if (label === 'image')
      await expect
        .poll(() =>
          element.evaluate((el) => (el as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
    await element.evaluate((el) =>
      window.scrollBy(0, el.getBoundingClientRect().top - 200),
    );
    const before = await element.evaluate(
      (el) => el.getBoundingClientRect().top,
    );
    await clickToggle();
    await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
    expect(
      Math.abs(
        (await element.evaluate((el) => el.getBoundingClientRect().top)) -
          before,
      ),
    ).toBeLessThanOrEqual(5);
  });
}
for (const delayed of [false, true]) {
  test(`bottom clamp preserves forced replay with ${delayed ? 'deferred' : 'normal'} scroll delivery`, async ({
    page,
  }) => {
    const { clickToggle } = await openPreview(page, { scrollSync: true });
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    const animation = await scrollAnimationDriver(page);
    const before = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => {
      (window as unknown as { outbound: string[] }).outbound.length = 0;
    });
    await dispatchSourcePosition(page, { line: 20, topRatio: 0, forced: true });
    // Hold native scroll delivery until the replay has moved and its frame guard has expired.
    const releaseScroll = delayed
      ? await page.evaluateHandle(() => {
          let received = false;
          const hold = (event: Event) => {
            received = true;
            event.stopImmediatePropagation();
          };
          window.addEventListener('scroll', hold, true);
          return () => {
            window.removeEventListener('scroll', hold, true);
            if (received) window.dispatchEvent(new Event('scroll'));
            return received;
          };
        })
      : null;
    const probes = await countHitTests(page);
    await clickToggle();
    await nextPaint(page);
    const clamped = await page.evaluate(() => window.scrollY);
    expect(clamped).toBeLessThan(before);
    if (releaseScroll) {
      await animation.tick();
      await nextPaint(page);
      expect(await page.evaluate(() => window.scrollY)).toBeLessThan(clamped);
      expect(await releaseScroll.evaluate((release) => release())).toBe(true);
    }
    expect.soft(await probes()).toBe(0);
    await nextPaint(page);
    const echoes = await page.evaluate(() =>
      (window as unknown as { outbound: string[] }).outbound.filter(
        (c) => c === 'revealLine' || c === 'revealSourcePosition',
      ),
    );
    await animation.settle();
    const offset = await page
      .locator('[data-for="preview"] #section-10')
      .evaluate((el) => el.getBoundingClientRect().top);
    expect.soft(Math.abs(offset)).toBeLessThanOrEqual(5);
    expect(echoes).toEqual([]);
  });
}

for (const content of ['', 'visible text '.repeat(120)]) {
  test(`ignores a hidden ${content ? 'text range' : 'element'} after reflow`, async ({
    page,
  }) => {
    const { clickToggle } = await openPreview(page, {
      media: `<div id="disappears">${content}</div>`,
      styles:
        'html {overflow-anchor:none} .markdown-preview::after {content:"";display:block;height:5000px} #disappears {height:180px;margin:340px 0 600px} body:not(.show-sidebar-toc) #disappears {display:none}',
    });
    await page
      .locator('[data-for="preview"] #disappears')
      .last()
      .evaluate((el) =>
        window.scrollBy(0, el.getBoundingClientRect().top + 60),
      );
    const before = await page.evaluate(() => window.scrollY);
    await clickToggle();
    await nextPaint(page);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });
}

test('captures fresh reading content after HTML replacement and a zoom change', async ({
  page,
}) => {
  const { heading, clickToggle, sourceUri } = await openPreview(page);
  await heading.evaluate((el) => el.scrollIntoView());
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  await page.evaluate((sourceUri) => {
    const preview = document.querySelector('[data-for="preview"]')!;
    window.postMessage(
      {
        command: 'updateHtml',
        sourceUri,
        class: 'rendered',
        markdown: '',
        tocHTML: '<a href="#replacement">Replacement</a>',
        html: preview.innerHTML.replace('id="section-18"', 'id="replacement"'),
        totalLineCount: 58,
      },
      '*',
    );
  }, sourceUri);
  const fresh = page.locator('[data-for="preview"] #replacement');
  await expect(fresh).toBeVisible();
  await fresh.evaluate((el) => el.scrollIntoView());
  await clickToggle();
  await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  await page.evaluate(() => window.postMessage({ command: 'zoomIn' }, '*'));
  await expect
    .poll(() => page.evaluate(() => document.body.style.zoom))
    .toBe('1.1');
  await fresh.evaluate((el) => el.scrollIntoView());
  const top = () => fresh.evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await clickToggle();
  await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(5);
});

test('bottom clamp in blank space does not echo back to the editor', async ({
  page,
}) => {
  const { clickToggle } = await openPreview(page, {
    scrollSync: true,
    styles:
      '.markdown-preview::after {content:"";display:block;height:2000px}.show-sidebar-toc .markdown-preview::after {height:5000px}',
  });
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await nextPaint(page);
  const before = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => {
    (window as unknown as { outbound: string[] }).outbound.length = 0;
  });
  await clickToggle();
  await nextPaint(page);
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(before);
  expect(
    await page.evaluate(() =>
      (window as unknown as { outbound: string[] }).outbound.filter(
        (c) => c === 'revealLine' || c === 'revealSourcePosition',
      ),
    ),
  ).toEqual([]);
});

async function countHitTests(page: Page) {
  const count = await page.evaluateHandle(() => {
    const original = document.elementFromPoint.bind(document);
    const counter = { calls: 0 };
    document.elementFromPoint = (x, y) => {
      counter.calls++;
      return original(x, y);
    };
    return counter;
  });
  return () => count.evaluate((value) => value.calls);
}

test('rescans after zoom when the closed layout keeps its width and scroll offset', async ({
  page,
}) => {
  const { clickToggle } = await openPreview(page, {
    styles: 'html {overflow-anchor:none}',
  });
  await page.evaluate(() => window.scrollTo(0, 90));
  await clickToggle();
  await expect(page.locator('body')).not.toHaveClass(/show-sidebar-toc/);
  const preview = page.locator('[data-for="preview"]');
  const width = await preview.evaluate(
    (el) => el.getBoundingClientRect().width,
  );
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(0);
  await page.evaluate(() => window.postMessage({ command: 'zoomIn' }, '*'));
  await expect
    .poll(() => page.evaluate(() => document.body.style.zoom))
    .toBe('1.1');
  await page.evaluate((y) => window.scrollTo(0, y), before);
  const widthAfterZoom = await preview.evaluate(
    (el) => el.getBoundingClientRect().width,
  );
  // Before Chromium 128 a rectangle does not follow the zoom: the width
  // differs by itself there, so the anchor is not reused and there is
  // nothing to test.
  test.skip(
    (await rectScale(page)) !== 1,
    'Before Chromium 128 a rectangle does not follow the zoom.',
  );
  expect(widthAfterZoom).toBe(width);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
  const probes = await countHitTests(page);
  await clickToggle();
  await expect(page.locator('body')).toHaveClass(/show-sidebar-toc/);
  expect(await probes()).toBeGreaterThan(0);
});
