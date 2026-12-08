import { expect, Page, test } from '@playwright/test';
import {
  buildMathJaxConfigScript,
  mathJaxConfigOf,
  mathJaxConfigOfAConfigFile,
} from '../../src/markdown-engine/mathjax-config';
import { startServer, TestServer } from './server';

/**
 * A `config.js` cannot say where MathJax loads a component from (#642), with
 * the real MathJax 4. MathJax fetches a component from where its
 * configuration says — from a `loader` path, or from an address of its own —
 * so the `mathjaxConfig` a config.js gives is read through
 * `mathJaxConfigOfAConfigFile` before it is written into the page.
 *
 * Here the page is given a configuration that asks for a component from a
 * place of its own; Playwright intercepts the request and answers it with a
 * stand-in that marks the window. The page must not get it, and a macro of the
 * same configuration must still work. The control writes the same
 * configuration into the page as it is: then the stand-in runs — which is
 * what tells that the check would see it.
 */

const EVIL = 'https://evil.example/';
const STAND_IN = 'window.__loadedFrom = (window.__loadedFrom || 0) + 1;';
// MathJax 4 keys a macro by its name with no backslash.
const MACRO = { macros: { RR: '\\mathbb{R}' } };

type MarkedWindow = Window &
  typeof globalThis & {
    __loadedFrom?: number;
    MathJax: { startup: { promise: Promise<void> } };
  };

let server: TestServer;

test.beforeAll(async () => {
  server = await startServer();
});

test.afterAll(async () => {
  await server?.close();
});

// The ways a configuration has MathJax 4 fetch a component from a place it
// names. (`startup.load` and `tex.packages` are on the list too, on account
// of MathJax 3 and of a `ready` hook of one's own; 4.1.3 fetches nothing for
// them by itself, so there is no control to run for them here.)
const SOURCES: [string, Record<string, unknown>][] = [
  [
    'a `loader` path and a component of it',
    {
      loader: { paths: { evil: EVIL }, load: ['[evil]/evil.js'] },
    },
  ],
  ['a component of its own address', { loader: { load: [`${EVIL}evil.js`] } }],
  ['a font package by its own address', { output: { font: `${EVIL}f` } }],
  ['a font extension', { output: { fontExtensions: [`${EVIL}y`] } }],
  [
    'a font package by its data',
    { output: { fontData: { NAME: `${EVIL}o` } } },
  ],
];

async function open(page: Page, config: Record<string, unknown>) {
  const asked: string[] = [];
  await page.route(`${EVIL}**`, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ contentType: 'text/javascript', body: STAND_IN });
  });
  await page.goto(server.url);
  await page.evaluate(() => {
    document.body.innerHTML = '<p>the reals $\\RR$, and $x$</p>';
  });
  await page.addScriptTag({
    content: buildMathJaxConfigScript(
      mathJaxConfigOf(config, {
        mathInlineDelimiters: [['$', '$']],
        mathBlockDelimiters: [['$$', '$$']],
      }),
    ),
  });
  await page.addScriptTag({ url: `${server.url}/mathjax/tex-mml-chtml.js` });
  await page.evaluate(async () => {
    // A stand-in that is no font package can leave startup unsettled or
    // reject when dynamic font files are missing: wait for it, but not for good.
    const MathJax = (window as unknown as MarkedWindow).MathJax;
    await Promise.race([
      MathJax.startup.promise.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
  });
  // A component asked for when a formula is met may come after startup.
  await page.waitForTimeout(1500);
  return page.evaluate((askedFor) => {
    const window_ = window as unknown as MarkedWindow;
    return {
      askedFor,
      loadedFrom: window_.__loadedFrom ?? 0,
      text: document.body.textContent || '',
    };
  }, asked);
}

// Playwright has no `test.each`: a loop makes one test of each source.
for (const [name, given] of SOURCES) {
  const withMacro = () => ({
    ...given,
    tex: { ...((given.tex as object) ?? {}), ...MACRO },
  });

  test(`the control: as it is written, MathJax fetches ${name}`, async ({
    page,
  }) => {
    const { askedFor, loadedFrom } = await open(page, withMacro());

    expect(askedFor.length).toBeGreaterThan(0);
    expect(loadedFrom).toBeGreaterThan(0);
  });

  test(`from a config.js: MathJax fetches nothing of ${name}, and a macro still works`, async ({
    page,
  }) => {
    const { askedFor, loadedFrom, text } = await open(
      page,
      mathJaxConfigOfAConfigFile(withMacro()),
    );

    expect(askedFor).toEqual([]);
    expect(loadedFrom).toBe(0);
    // `\RR` of the configuration, as `\mathbb{R}` renders it.
    expect(text).toContain('ℝ');
  });
}

test('from a config.js: an official MathJax 4 font and fontExtension load only from @mathjax on jsDelivr even if loader/fontPath are set', async ({
  page,
}) => {
  const cdnRequests: string[] = [];
  await page.route('https://cdn.jsdelivr.net/npm/@mathjax/**', (route) => {
    cdnRequests.push(route.request().url());
    return route.fulfill({ contentType: 'text/javascript', body: '' });
  });

  const given = {
    loader: { paths: { fonts: EVIL } },
    output: {
      font: 'mathjax-fira',
      fontExtensions: ['mathjax-euler'],
      fontPath: `${EVIL}%%FONT%%`,
    },
    tex: MACRO,
  };

  const { askedFor, loadedFrom } = await open(
    page,
    mathJaxConfigOfAConfigFile(given),
  );

  expect(askedFor).toEqual([]);
  expect(loadedFrom).toBe(0);
  expect(cdnRequests).toContainEqual(
    expect.stringMatching(
      /^https:\/\/cdn\.jsdelivr\.net\/npm\/@mathjax\/mathjax-fira-font@[^/]+\/chtml\.js$/,
    ),
  );
  expect(cdnRequests).toContainEqual(
    expect.stringMatching(
      /^https:\/\/cdn\.jsdelivr\.net\/npm\/@mathjax\/mathjax-euler-font-extension@[^/]+\/chtml\.js$/,
    ),
  );
});
