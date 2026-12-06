import { readFileSync } from 'fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as path from 'path';

/**
 * The Less a bundle for a browser carries — `less/dist/less.js`, the file
 * its `browser` field names —, loaded in a window, as a bundler hands it to
 * the extension of VS Code for the Web. It is not the module of Node: it has
 * no `createFromEnvironment`.
 *
 * `jest.mock('less', …)` hands it to the module under test; a test file that
 * does so has the bundle to itself, as a bundler has.
 */
let loaded: { window: JSDOM['window']; less: unknown } | undefined;

export function lessOfABrowserBundle(): unknown {
  if (!loaded) {
    const dom = new JSDOM(
      '<!doctype html><html><head></head><body></body></html>',
      {
        runScripts: 'outside-only',
        url: 'http://localhost/',
        virtualConsole: new VirtualConsole(),
      },
    );
    dom.window.eval(
      readFileSync(
        path.join(__dirname, '../../node_modules/less/dist/less.js'),
        'utf8',
      ),
    );
    loaded = {
      window: dom.window,
      less: (dom.window as unknown as { less?: unknown }).less,
    };
  }
  return loaded.less;
}

/** Closes the window the bundle was loaded in. */
export function closeTheWindow(): void {
  loaded?.window.close();
  loaded = undefined;
}
