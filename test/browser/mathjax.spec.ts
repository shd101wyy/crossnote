import * as path from 'path';
import { expect, Locator, Page, test } from '@playwright/test';
import { build } from 'esbuild';
import {
  buildMathJaxConfigScript,
  mathJaxConfigOf,
} from '../../src/markdown-engine/mathjax-config';
import { getDefaultMathjaxConfig } from '../../src/notebook/types';
import { startServer, TestServer } from './server';

/**
 * Real-browser tests for the client-side MathJax pipeline.
 *
 *  - Equation numbering must stay correct across re-renders. The preview
 *    rebuilds the hidden DOM and re-typesets on every edit; without
 *    `typesetClear()` + `texReset()` MathJax keeps the previous run's labels
 *    and emits "Label … multiply defined" errors with drifting numbers.
 *  - Semantic enrichment (speech-rule-engine) must be disabled by default for
 *    performance (#2312), and re-enableable via `mathjaxConfig`.
 *  - The first `updateHtml` must wait for MathJax to be actually ready
 *    (`typesetClear` / `startup.promise`) so a slow deferred load cannot
 *    leave raw `$…$` source as a finished preview (#569).
 *  - A MathJax that arrives after the 4s fail-open bound still typesets
 *    the visible preview in place, with no further `updateHtml`.
 *  - A fast MathJax reject must not drop a slower renderer still working
 *    on the hidden element (`Promise.allSettled`).
 *  - The sources of diagrams are left alone (#599): MathJax typesets the
 *    page before mermaid, pele and interactive vega draw, and the source of
 *    each is text in the page until then.
 */

// Minimal shape of the MathJax global used inside page.evaluate callbacks.
interface MathJaxGlobal {
  typesetClear: () => void;
  texReset: () => void;
  typesetPromise: (elements: Element[]) => Promise<void>;
  startup: {
    promise: Promise<void>;
    document: { options: Record<string, unknown> };
  };
}

type WindowWithMathJax = Window &
  typeof globalThis & { MathJax: MathJaxGlobal };

interface HostWindow extends Window {
  __hostMessages?: Array<{ command?: string }>;
}

const FIRST_LOAD_MATH_HTML =
  '<p><span class="mathjax-exps">$x^2 + y^2 = z^2$</span></p>' +
  '<div class="mathjax-exps">$$E = mc^2$$</div>';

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

const NUMBERED_DOC =
  '<p>$$\\begin{equation}\\label{eq:one}a+b=c\\end{equation}$$</p>' +
  '<p>$$\\begin{equation}\\label{eq:two}d+e=f\\end{equation}$$</p>';

function makeConfig(optionOverrides?: Record<string, unknown>) {
  const cfg = getDefaultMathjaxConfig() as Record<string, unknown>;
  cfg.tex = {
    inlineMath: [['$', '$']],
    displayMath: [['$$', '$$']],
    tags: 'ams',
  };
  cfg.startup = { typeset: false };
  if (optionOverrides) {
    cfg.options = {
      ...((cfg.options as Record<string, unknown>) || {}),
      ...optionOverrides,
    };
  }
  return cfg;
}

/**
 * Post an `updateHtml` message, the way the extension does after a change of
 * the note.
 */
const postUpdateHtml = (
  page: Page,
  sourceUri: string,
  html: string,
  markdown: string,
  totalLineCount: number,
) =>
  page.evaluate(
    (payload) => {
      window.postMessage(payload, '*');
    },
    {
      command: 'updateHtml',
      html,
      id: '',
      class: '',
      totalLineCount,
      tocHTML: '',
      sourceUri,
      sourceScheme: 'file',
      markdown,
    },
  );

/**
 * The distance from the top of the window to the first element of the preview
 * that names a source line. `data-source-line` counts from 1, the line a sync
 * asks for from 0.
 */
const topOf = (preview: Locator, sourceLine: number) =>
  preview
    .locator(`[data-source-line="${sourceLine}"]`)
    .first()
    .evaluate((el) => el.getBoundingClientRect().top);

/** Sync the preview to a source line, as the editor does when its cursor moves. */
const syncToLine = (page: Page, line: number) =>
  page.evaluate((line: number) => {
    window.postMessage(
      { command: 'changeTextEditorSelection', line, topRatio: 0 },
      '*',
    );
  }, line);

const lineIsAtTheTop = async (preview: Locator, line: number) => {
  await expect
    .poll(async () => Math.abs(await topOf(preview, line + 1)))
    .toBeLessThanOrEqual(1);
};

/**
 * Load a fresh MathJax instance into the page using the engine's real
 * `buildMathJaxConfigScript` output, then wait for startup to finish.
 */
async function loadMathJax(page: Page, config: Record<string, unknown>) {
  await page.goto(server.url);
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.addScriptTag({ content: buildMathJaxConfigScript(config) });
  await page.addScriptTag({ url: `${server.url}/mathjax/tex-mml-chtml.js` });
  await page.evaluate(async () => {
    await (window as WindowWithMathJax).MathJax.startup.promise;
  });
}

/** Render the doc `rounds` times, mirroring the preview's renderMathJax. */
async function renderRounds(
  page: Page,
  html: string,
  withReset: boolean,
  rounds: number = 3,
) {
  return page.evaluate(
    async ({ html, withReset, rounds }) => {
      const MathJax = (window as WindowWithMathJax).MathJax;
      const hidden = document.getElementById('hidden')!;
      const results: { tags: string[]; errors: string[] }[] = [];
      for (let r = 0; r < rounds; r++) {
        hidden.innerHTML = html;
        if (withReset) {
          MathJax.typesetClear();
          MathJax.texReset();
        }
        await MathJax.typesetPromise([hidden]);
        // CHTML renders each equation's number inside an <mjx-labels> element,
        // e.g. "(1)".
        const tags = [...hidden.querySelectorAll('mjx-labels')]
          .map((n) => (n.textContent || '').trim())
          .filter((t) => /^\(\d+\)$/.test(t));
        const errors = [...hidden.querySelectorAll('mjx-merror')].map(
          (n) => n.getAttribute('data-mjx-error') || n.textContent || '',
        );
        results.push({ tags, errors });
        hidden.innerHTML = '';
      }
      return results;
    },
    { html, withReset, rounds },
  );
}

test('equation numbering is stable across re-renders (with typesetClear/texReset)', async ({
  page,
}) => {
  await loadMathJax(page, makeConfig());
  const rounds = await renderRounds(page, NUMBERED_DOC, true);

  for (const [i, round] of rounds.entries()) {
    expect(round.errors, `render #${i} should have no MathJax errors`).toEqual(
      [],
    );
    // Two numbered equations → tags (1) and (2), reset to the same values
    // on every render.
    expect(round.tags, `render #${i} equation numbers`).toEqual(['(1)', '(2)']);
  }
});

test('dropping typesetClear/texReset regresses numbering (guards why we keep them)', async ({
  page,
}) => {
  await loadMathJax(page, makeConfig());
  const rounds = await renderRounds(page, NUMBERED_DOC, false);

  // First render is clean; the regression shows up once the same labels are
  // typeset again without resetting MathJax's label/equation state.
  const laterErrors = rounds.slice(1).flatMap((r) => r.errors);
  expect(laterErrors.join('\n')).toMatch(/multiply defined/i);
});

const MERMAID_SOURCE = 'graph TD\n  A["cost $5"] --> B["price $10"]\n';
const PELE_SOURCE = 'flowchart LR\n  A["cost $5"] --> B["price $10"]\n';
/** What an interactive vega block holds: its spec, as the text of the page. */
const VEGA_SOURCE = '{"title":"Cost $5 vs $10"}';

/**
 * Typeset a formula next to the sources of diagrams — what the staged page
 * holds before the diagrams are drawn — and return what became of them.
 */
function typesetNextToDiagrams(page: Page) {
  return page.evaluate(
    async ({ mermaid, pele, vega }) => {
      const MathJax = (window as WindowWithMathJax).MathJax;
      const hidden = document.getElementById('hidden')!;
      hidden.innerHTML =
        '<p>Price is $x$.</p>' +
        `<div class="mermaid">${mermaid}</div>` +
        `<div class="pele">${pele}</div>` +
        `<p class="vega"><span style="display: none">${vega}</span></p>` +
        `<div class="something mermaid">${mermaid}</div>`;
      MathJax.typesetClear();
      MathJax.texReset();
      await MathJax.typesetPromise([hidden]);
      return {
        formulas: hidden.querySelectorAll('p mjx-container').length,
        mermaid: hidden.querySelector('div.mermaid')?.textContent ?? null,
        pele: hidden.querySelector('div.pele')?.textContent ?? null,
        vega: hidden.querySelector('p.vega')?.textContent ?? null,
        mermaidAmongOtherClasses:
          hidden.querySelector('div.something')?.textContent ?? null,
      };
    },
    { mermaid: MERMAID_SOURCE, pele: PELE_SOURCE, vega: VEGA_SOURCE },
  );
}

test('leaves the sources of diagrams alone (#599)', async ({ page }) => {
  // What the engine gives MathJax for a note.
  const config = mathJaxConfigOf(makeConfig(), {
    mathInlineDelimiters: [['$', '$']],
    mathBlockDelimiters: [['$$', '$$']],
  });
  await loadMathJax(page, config);

  const typeset = await typesetNextToDiagrams(page);

  // The formula of the page is typeset, and each diagram is left as written.
  expect(typeset).toEqual({
    formulas: 1,
    mermaid: MERMAID_SOURCE,
    pele: PELE_SOURCE,
    vega: VEGA_SOURCE,
    mermaidAmongOtherClasses: MERMAID_SOURCE,
  });
});

test('unless it is told to, takes what stands between two $ of a source for a formula', async ({
  page,
}) => {
  // What the test above is worth: without the instruction, the two sources
  // are no longer the ones written.
  await loadMathJax(page, makeConfig());

  const typeset = await typesetNextToDiagrams(page);

  expect(typeset.mermaid).not.toBe(MERMAID_SOURCE);
  expect(typeset.pele).not.toBe(PELE_SOURCE);
  expect(typeset.vega).not.toBe(VEGA_SOURCE);
});

test('semantic enrichment is disabled by default for performance (#2312)', async ({
  page,
}) => {
  await loadMathJax(page, makeConfig());
  await renderRounds(page, NUMBERED_DOC, true, 1);

  const state = await page.evaluate(() => {
    const MathJax = (window as WindowWithMathJax).MathJax;
    const hidden = document.getElementById('hidden')!;
    // Re-render so we can inspect the output DOM for enrichment artifacts.
    hidden.innerHTML = '<p>$$x^2 + y^2 = z^2$$</p>';
    return MathJax.typesetPromise([hidden]).then(() => ({
      enableEnrichment: MathJax.startup.document.options.enableEnrichment,
      semanticNodes: hidden.querySelectorAll(
        '[data-semantic-id], [data-semantic-speech], mjx-assistive-mml',
      ).length,
    }));
  });

  expect(state.enableEnrichment).toBe(false);
  // Enrichment off → no semantic tree / assistive MathML generated.
  expect(state.semanticNodes).toBe(0);
});

test('semantic enrichment can be re-enabled via mathjaxConfig', async ({
  page,
}) => {
  await loadMathJax(page, makeConfig({ enableEnrichment: true }));

  const enableEnrichment = await page.evaluate(() => {
    const MathJax = (window as WindowWithMathJax).MathJax;
    const hidden = document.getElementById('hidden')!;
    hidden.innerHTML = '<p>$$x^2 + y^2 = z^2$$</p>';
    return MathJax.typesetPromise([hidden]).then(
      () => MathJax.startup.document.options.enableEnrichment,
    );
  });

  // The startup.ready hook must copy the user's override onto the live
  // document (MathJax ignores it in the config block).
  expect(enableEnrichment).toBe(true);
});

/**
 * Reproduce the first-preview race: MathJax is loaded with `<script defer>`,
 * so the preview bundle can run, post `webviewFinishLoading`, and handle the
 * first `updateHtml` before `typesetClear` exists. Start the real preview
 * path first and only then inject MathJax so that race is deterministic.
 */
test('first updateHtml waits for MathJax instead of finishing as raw $…$ (#569)', async ({
  page,
}) => {
  const config = {
    mathRenderingOption: 'MathJax',
    markdownParser: 'markdown-it',
    sourceUri: 'file:///tmp/crossnote-569.md',
    enablePreviewZenMode: true,
    enablePreviewContextMenu: false,
    isVSCode: true,
  };
  const mathJaxConfig = makeConfig();
  mathJaxConfig.startup = { typeset: false, elements: ['.hidden-preview'] };

  await page.addInitScript(() => {
    const hostMessages: Array<{ command?: string }> = [];
    const hostWindow = window as unknown as HostWindow & {
      acquireVsCodeApi: () => {
        postMessage(message: unknown): void;
        getState(): unknown;
        setState(state: unknown): void;
      };
    };
    hostWindow.acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => {
        hostMessages.push(message as { command?: string });
      },
      getState: () => null,
      setState: () => undefined,
    });
    hostWindow.__hostMessages = hostMessages;
  });

  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  await page.goto(server.url);
  await page.evaluate(
    ({ configJson, mathHtml }) => {
      const meta = document.createElement('meta');
      meta.id = 'crossnote-data';
      meta.setAttribute('data-config', configJson);
      document.head.appendChild(meta);
      document.body.setAttribute('data-html', mathHtml);
    },
    { configJson: JSON.stringify(config), mathHtml: FIRST_LOAD_MATH_HTML },
  );

  // Config object only — `typesetClear` is still missing, as with a slow CDN.
  await page.addScriptTag({ content: buildMathJaxConfigScript(mathJaxConfig) });
  await page.addScriptTag({ content: previewHarnessJs });

  await page.waitForSelector('[data-for="preview"] .mathjax-exps');
  await page.waitForFunction(() =>
    ((window as HostWindow).__hostMessages || []).some(
      (message) => message.command === 'webviewFinishLoading',
    ),
  );

  await postUpdateHtml(
    page,
    config.sourceUri,
    FIRST_LOAD_MATH_HTML,
    '$x^2 + y^2 = z^2$\n\n$$E = mc^2$$',
    3,
  );

  await page.waitForSelector('[data-fore="preview"] .mathjax-exps');

  // Unfixed renderMathJax has already thrown by this point. Inject MathJax
  // so a waiter can proceed; nothing retries on the unfixed path.
  await page.addScriptTag({ url: `${server.url}/mathjax/tex-mml-chtml.js` });

  const preview = page.locator('[data-for="preview"]');
  await expect(preview.locator('mjx-container')).toHaveCount(2, {
    timeout: 8000,
  });
  await expect(preview).not.toContainText('$x^2 + y^2 = z^2$');
  await expect(preview).not.toContainText('$$E = mc^2$$');
  expect(
    consoleErrors.join('\n'),
    'typesetClear TypeError must not be swallowed into a finished raw preview',
  ).not.toMatch(/typesetClear is not a function/);
});

/**
 * When MathJax never arrives, `renderMathJax` must not hang `initEvents`
 * forever: staged HTML still has to reach the visible preview, and later
 * `updateHtml` messages must replace it. Otherwise the first-load copy from
 * `data-html` stays on screen and the refreshing icon never clears (#572).
 */
test('preview follows later edits when MathJax never becomes ready (#572)', async ({
  page,
}) => {
  const config = {
    mathRenderingOption: 'MathJax',
    markdownParser: 'markdown-it',
    sourceUri: 'file:///tmp/crossnote-572.md',
    enablePreviewZenMode: true,
    enablePreviewContextMenu: false,
    isVSCode: true,
  };
  const mathJaxConfig = makeConfig();
  mathJaxConfig.startup = { typeset: false, elements: ['.hidden-preview'] };

  const firstHtml =
    '<p>FIRST_PAINT</p>' + '<p><span class="mathjax-exps">$a+b=c$</span></p>';
  const laterHtml =
    '<p>LATER_EDIT</p>' + '<p><span class="mathjax-exps">$x+y=z$</span></p>';

  await page.addInitScript(() => {
    const hostMessages: Array<{ command?: string }> = [];
    const hostWindow = window as unknown as HostWindow & {
      acquireVsCodeApi: () => {
        postMessage(message: unknown): void;
        getState(): unknown;
        setState(state: unknown): void;
      };
    };
    hostWindow.acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => {
        hostMessages.push(message as { command?: string });
      },
      getState: () => null,
      setState: () => undefined,
    });
    hostWindow.__hostMessages = hostMessages;
  });

  await page.goto(server.url);
  await page.evaluate(
    ({ configJson, mathHtml }) => {
      const meta = document.createElement('meta');
      meta.id = 'crossnote-data';
      meta.setAttribute('data-config', configJson);
      document.head.appendChild(meta);
      document.body.setAttribute('data-html', mathHtml);
    },
    { configJson: JSON.stringify(config), mathHtml: firstHtml },
  );

  // Config object only — the MathJax script is never injected, as when the
  // CDN is unreachable.
  await page.addScriptTag({ content: buildMathJaxConfigScript(mathJaxConfig) });
  await page.addScriptTag({ content: previewHarnessJs });

  await page.waitForSelector('[data-for="preview"]');
  await page.waitForFunction(() =>
    ((window as HostWindow).__hostMessages || []).some(
      (message) => message.command === 'webviewFinishLoading',
    ),
  );

  const preview = page.locator('[data-for="preview"]');
  await expect(preview).toContainText('FIRST_PAINT');

  await postUpdateHtml(page, config.sourceUri, firstHtml, '$a+b=c$', 2);

  // Unfixed initEvents waits forever for MathJax, so the visible element
  // keeps the first-load `data-html` copy and the icon never clears.
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(1);
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(0, {
    timeout: 8000,
  });
  await expect(preview).toContainText('FIRST_PAINT');

  // The 4s wait is shared: a later math edit must not pay it again.
  const started = Date.now();
  await postUpdateHtml(page, config.sourceUri, laterHtml, '$x+y=z$', 2);
  await expect(preview).toContainText('LATER_EDIT', { timeout: 1000 });
  expect(Date.now() - started).toBeLessThan(1000);
  await expect(preview).not.toContainText('FIRST_PAINT');
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(0);
});

/**
 * Open the preview with MathJax as the math renderer, but without loading
 * MathJax: its configuration object only, as while its CDN has not answered.
 */
async function openPreviewBeforeMathJax(
  page: Page,
  config: Record<string, unknown>,
  mathHtml: string,
) {
  const mathJaxConfig = makeConfig();
  mathJaxConfig.startup = { typeset: false, elements: ['.hidden-preview'] };

  await page.addInitScript(() => {
    const hostMessages: Array<{ command?: string }> = [];
    const hostWindow = window as unknown as HostWindow & {
      acquireVsCodeApi: () => {
        postMessage(message: unknown): void;
        getState(): unknown;
        setState(state: unknown): void;
      };
    };
    hostWindow.acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => {
        hostMessages.push(message as { command?: string });
      },
      getState: () => null,
      setState: () => undefined,
    });
    hostWindow.__hostMessages = hostMessages;
  });

  await page.goto(server.url);
  await page.evaluate(
    ({ configJson, mathHtml }) => {
      const meta = document.createElement('meta');
      meta.id = 'crossnote-data';
      meta.setAttribute('data-config', configJson);
      document.head.appendChild(meta);
      document.body.setAttribute('data-html', mathHtml);
    },
    { configJson: JSON.stringify(config), mathHtml },
  );

  await page.addScriptTag({ content: buildMathJaxConfigScript(mathJaxConfig) });
  await page.addScriptTag({ content: previewHarnessJs });

  await page.waitForSelector('[data-for="preview"]');
  await page.waitForFunction(() =>
    ((window as HostWindow).__hostMessages || []).some(
      (message) => message.command === 'webviewFinishLoading',
    ),
  );
}

/**
 * A MathJax that arrives after the 4s fail-open bound must still typeset
 * the preview that is already on screen, with no further `updateHtml`.
 * Otherwise a slow CDN leaves raw `$…$` until the next edit (#569 / #572).
 */
test('late MathJax typesets the visible preview without another updateHtml (#572)', async ({
  page,
}) => {
  const config = {
    mathRenderingOption: 'MathJax',
    markdownParser: 'markdown-it',
    sourceUri: 'file:///tmp/crossnote-572-late.md',
    enablePreviewZenMode: true,
    enablePreviewContextMenu: false,
    isVSCode: true,
  };
  await openPreviewBeforeMathJax(page, config, FIRST_LOAD_MATH_HTML);

  const preview = page.locator('[data-for="preview"]');
  await postUpdateHtml(
    page,
    config.sourceUri,
    FIRST_LOAD_MATH_HTML,
    '$x^2 + y^2 = z^2$\n\n$$E = mc^2$$',
    3,
  );

  // Bound has passed: staged HTML is on screen, still raw `$…$`.
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(0, {
    timeout: 8000,
  });
  await expect(preview).toContainText('$x^2 + y^2 = z^2$');
  await expect(preview.locator('mjx-container')).toHaveCount(0);

  // About a second after the bound, and with no second updateHtml.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await page.addScriptTag({ url: `${server.url}/mathjax/tex-mml-chtml.js` });

  await expect(preview.locator('mjx-container')).toHaveCount(2, {
    timeout: 8000,
  });
  await expect(preview).not.toContainText('$x^2 + y^2 = z^2$');
  await expect(preview).not.toContainText('$$E = mc^2$$');
});

/**
 * A scroll map built while the preview still showed raw `$…$` is the map
 * of the un-typeset layout. The late MathJax typesets the preview in place,
 * the formula grows and every line below it lies lower than that map says:
 * the map is dropped with the change of content, or a sync after it lands
 * short (#572).
 */
test('scroll sync is right after a late MathJax typeset the preview in place (#572)', async ({
  page,
}) => {
  const sourceUri = 'file:///tmp/crossnote-572-scroll-map.md';
  await openPreviewBeforeMathJax(
    page,
    {
      mathRenderingOption: 'MathJax',
      markdownParser: 'markdown-it',
      sourceUri,
      scrollSync: true,
      enablePreviewZenMode: true,
      enablePreviewContextMenu: false,
      isVSCode: true,
    },
    FIRST_LOAD_MATH_HTML,
  );
  const preview = page.locator('[data-for="preview"]');
  const html =
    '<p data-source-line="0">First paragraph.</p>' +
    '<div class="mathjax-exps">$$E = mc^2$$</div>' +
    Array.from(
      { length: 40 },
      (_, i) => `<p data-source-line="${i + 1}">Paragraph ${i + 1}.</p>`,
    ).join('');
  await postUpdateHtml(page, sourceUri, html, '', 41);
  // The bound has passed: the page is on screen with its raw formula.
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(0, {
    timeout: 8000,
  });
  await expect(preview).toContainText('$$E = mc^2$$');

  // The first rendering drops its scroll map once more two seconds in, for
  // images that are still loading. That would repair the map of this test by
  // itself, so the map is built only after that time has passed.
  await page.waitForTimeout(2500);

  // A sync builds the scroll map of the page as it is now, formula raw.
  await syncToLine(page, 10);
  await lineIsAtTheTop(preview, 10);
  await page.evaluate(() => window.scrollTo(0, 0));

  // MathJax arrives late and typesets the page in place.
  await page.addScriptTag({ url: `${server.url}/mathjax/tex-mml-chtml.js` });
  await expect(preview.locator('mjx-container')).toHaveCount(1, {
    timeout: 8000,
  });
  // The formula has its final size once MathJax's web font is in.
  await expect
    .poll(() => page.evaluate(() => document.fonts.status), {
      timeout: 15000,
    })
    .toBe('loaded');

  // A line below the formula is put at the top of the window, where it is now.
  await syncToLine(page, 11);
  await lineIsAtTheTop(preview, 11);
});

/**
 * A line with a formula is taller until MathJax's web font is in. A scroll map
 * built before the font lands is the map of that taller page, and a sync
 * after it lands puts a line a few pixels higher for every formula above it.
 * The font changes the layout and nothing in the page, so the observer that
 * drops the map on a change of content never fires: the font has to drop it.
 */
test("scroll sync is right after MathJax's web font moves the page", async ({
  page,
}) => {
  const sourceUri = 'file:///tmp/crossnote-font-scroll-map.md';
  // MathJax's web font is held back until the scroll map is built without it.
  let releaseFonts: () => void = () => undefined;
  const fonts = new Promise<void>((resolve) => (releaseFonts = resolve));
  // Asked for by the page, and held: the font is asked for when the formulas
  // are laid out, which is not when they are put in the page.
  let fontHeld: () => void = () => undefined;
  const firstFontHeld = new Promise<void>((resolve) => (fontHeld = resolve));
  await page.route(/\.woff2?(\?|$)/, async (route) => {
    fontHeld();
    await fonts;
    await route.continue();
  });

  // MathJax arrives before the math of the note does, so nothing here waits
  // on the fail-open bound: only its font is late.
  await openPreviewBeforeMathJax(
    page,
    {
      mathRenderingOption: 'MathJax',
      markdownParser: 'markdown-it',
      sourceUri,
      scrollSync: true,
      enablePreviewZenMode: true,
      enablePreviewContextMenu: false,
      isVSCode: true,
    },
    '<p>No math yet.</p>',
  );
  await page.addScriptTag({ url: `${server.url}/mathjax/tex-mml-chtml.js` });
  await page.evaluate(async () => {
    await (window as unknown as WindowWithMathJax).MathJax.startup.promise;
  });

  const formulaLines = 12;
  const plainLines = 40;
  const html =
    Array.from(
      { length: formulaLines },
      (_, i) =>
        `<p data-source-line="${i + 1}">Before <span class="mathjax-exps">$\\int_0^1 x^2\\,\\mathrm{d}x = \\frac{1}{3}$</span> after.</p>`,
    ).join('') +
    Array.from(
      { length: plainLines },
      (_, i) =>
        `<p data-source-line="${formulaLines + i + 1}">Paragraph ${i + 1}.</p>`,
    ).join('');
  await postUpdateHtml(page, sourceUri, html, '', formulaLines + plainLines);

  const preview = page.locator('[data-for="preview"]');
  // Typeset and on screen, in the layout of the font the browser falls back to.
  await expect(preview.locator('mjx-container')).toHaveCount(formulaLines);
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(0);
  await firstFontHeld;
  expect(await page.evaluate(() => document.fonts.status)).toBe('loading');

  // The first rendering drops its scroll map once more two seconds in. That
  // would repair the map of this test by itself, so the map is built only
  // after that time has passed.
  await page.waitForTimeout(2500);

  // A sync builds the scroll map of the page as it is now, without the font.
  const line = formulaLines + 8;
  await syncToLine(page, line);
  await lineIsAtTheTop(preview, line);
  // How high the lines with a formula are: from the top of the first to the
  // top of the first line below them.
  const heightOfTheFormulas = () =>
    page.evaluate((first) => {
      const top = (sourceLine: number) =>
        (
          document.querySelector(
            `[data-for="preview"] [data-source-line="${sourceLine}"]`,
          ) as HTMLElement
        ).getBoundingClientRect().top + window.scrollY;
      return top(first + 1) - top(1);
    }, formulaLines);
  const beforeTheFont = await heightOfTheFormulas();

  releaseFonts();
  await expect
    .poll(() => page.evaluate(() => document.fonts.status), {
      timeout: 15000,
    })
    .toBe('loaded');
  // The font made every line with a formula shorter, so the lines below the
  // formulas are higher than the scroll map says.
  expect(beforeTheFont - (await heightOfTheFormulas())).toBeGreaterThan(
    formulaLines * 5,
  );

  // A line below the formulas is put at the top of the window, where it is now.
  await syncToLine(page, line + 1);
  await lineIsAtTheTop(preview, line + 1);
});

/**
 * A fast MathJax reject must not copy staged HTML while a slower renderer
 * is still working on the hidden element. Stand-in for tikzjaxRender that
 * replaces the captured `text/tikz` scripts 300ms later: the first refresh
 * waits 4s for MathJax and shows the diagram; the second rejects MathJax at
 * once and must still keep the diagram (#572).
 */
test('a fast MathJax reject still waits for a slower TikZ renderer (#572)', async ({
  page,
}) => {
  const config = {
    mathRenderingOption: 'MathJax',
    markdownParser: 'markdown-it',
    sourceUri: 'file:///tmp/crossnote-572-tikz.md',
    enablePreviewZenMode: true,
    enablePreviewContextMenu: false,
    isVSCode: true,
  };
  const mathJaxConfig = makeConfig();
  mathJaxConfig.startup = { typeset: false, elements: ['.hidden-preview'] };

  const tikzBlock =
    '<div class="tikzjax"><script type="text/tikz">' +
    '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}' +
    '</script></div>';
  const firstHtml =
    '<p>FIRST_PAINT</p>' +
    '<p><span class="mathjax-exps">$a+b=c$</span></p>' +
    tikzBlock;
  const laterHtml =
    '<p>LATER_EDIT</p>' +
    '<p><span class="mathjax-exps">$x+y=z$</span></p>' +
    tikzBlock;

  await page.addInitScript(() => {
    const hostMessages: Array<{ command?: string }> = [];
    const hostWindow = window as unknown as HostWindow & {
      acquireVsCodeApi: () => {
        postMessage(message: unknown): void;
        getState(): unknown;
        setState(state: unknown): void;
      };
      tikzjaxRender?: () => void;
    };
    hostWindow.acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => {
        hostMessages.push(message as { command?: string });
      },
      getState: () => null,
      setState: () => undefined,
    });
    hostWindow.__hostMessages = hostMessages;
    // Capture the script nodes at call time. An innerHTML copy of the
    // hidden element detaches them; replacing those nodes later then
    // does nothing, which is how a copy that runs ahead of tikzjax
    // drops the diagram.
    hostWindow.tikzjaxRender = () => {
      const scripts = Array.from(
        document.querySelectorAll('script[type="text/tikz"]'),
      );
      window.setTimeout(() => {
        for (const script of scripts) {
          if (!script.parentNode) {
            continue;
          }
          const standin = document.createElement('div');
          standin.className = 'tikzjax-standin';
          standin.textContent = 'TIKZ_OK';
          script.replaceWith(standin);
        }
      }, 300);
    };
  });

  await page.goto(server.url);
  await page.evaluate(
    ({ configJson, mathHtml }) => {
      const meta = document.createElement('meta');
      meta.id = 'crossnote-data';
      meta.setAttribute('data-config', configJson);
      document.head.appendChild(meta);
      document.body.setAttribute('data-html', mathHtml);
    },
    { configJson: JSON.stringify(config), mathHtml: firstHtml },
  );

  await page.addScriptTag({ content: buildMathJaxConfigScript(mathJaxConfig) });
  await page.addScriptTag({ content: previewHarnessJs });

  await page.waitForSelector('[data-for="preview"]');
  await page.waitForFunction(() =>
    ((window as HostWindow).__hostMessages || []).some(
      (message) => message.command === 'webviewFinishLoading',
    ),
  );

  const preview = page.locator('[data-for="preview"]');

  await postUpdateHtml(page, config.sourceUri, firstHtml, '$a+b=c$', 3);
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(0, {
    timeout: 8000,
  });
  await expect(preview).toContainText('FIRST_PAINT');
  await expect(preview).toContainText('TIKZ_OK');

  await postUpdateHtml(page, config.sourceUri, laterHtml, '$x+y=z$', 3);
  await expect(preview).toContainText('LATER_EDIT', { timeout: 2000 });
  await expect(preview).toContainText('TIKZ_OK');
  await expect(preview).not.toContainText('FIRST_PAINT');
  await expect(page.getByTestId('refreshing-icon')).toHaveCount(0);
});
