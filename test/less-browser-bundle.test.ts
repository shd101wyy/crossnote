/**
 * The Less a bundle for a browser carries is not the module of Node: it has
 * no `createFromEnvironment`. crossnote 0.9.46 made a Less of its own with
 * it, and the extension could not be activated in VS Code for the Web. So
 * `renderLess` is run here on that Less, the real one, loaded in a window.
 *
 * `test/less.test.ts` has what a sheet must not do on Node; this file is
 * for the bundle the web gets.
 */
import { createServer } from 'http';
import less from 'less';
import { NoPlugins, renderLess } from '../src/lib/render-less';
import { closeTheWindow } from './fixtures/less-of-a-browser-bundle';

jest.mock('less', () => {
  const module = { __esModule: true };
  Object.defineProperty(module, 'default', {
    // Read when `less` is first imported, not now.
    get: () =>
      jest
        .requireActual('./fixtures/less-of-a-browser-bundle')
        .lessOfABrowserBundle(),
  });
  return module;
});

/** The bundle's Less as this file reads it: the one `renderLess` got. */
const bundle = less as unknown as {
  AbstractPluginLoader: unknown;
  createFromEnvironment?: unknown;
  PluginLoader: unknown;
  render: (
    input: string,
    options: { paths: string[]; javascriptEnabled: boolean },
  ) => Promise<{ css: string }>;
  version: number[];
};

/** The loader of plugins the bundle came with. */
const loaderOfTheBundle = bundle.PluginLoader;

/** A compile of a sheet: what it gives — its CSS, or the text of its error —, and whether it has finished. */
function compile(sheet: string) {
  let finished = false;
  const result = new Promise<string>((resolve) =>
    renderLess(sheet, [], (error, output) => {
      finished = true;
      resolve(error ? error.message : (output?.css ?? ''));
    }),
  );
  return { result, finished: () => finished };
}

const cssOrError = (sheet: string) => compile(sheet).result;

/** The same, from the Less of the bundle on its own. */
function cssOrErrorOfTheBundle(sheet: string): Promise<string> {
  return bundle.render(sheet, { paths: [], javascriptEnabled: false }).then(
    (output) => output.css,
    (error: Error) => error.message,
  );
}

/** A plugin that leaves a trace in a sheet that calls it. */
const PLUGIN = `module.exports = {
  install: function (less, pluginManager, functions) {
    functions.add('trace', function () {
      return new less.tree.Anonymous('TRACE_RAN');
    });
  },
};`;

describe('Less as a bundle for a browser carries it', () => {
  /** What the server was asked for, in order. */
  const requested: string[] = [];
  let origin: string;
  let plugin: string;
  const server = createServer((request, response) => {
    requested.push(request.url || '');
    response.setHeader('Access-Control-Allow-Origin', '*');
    const url = request.url || '';
    response.end(
      url.startsWith('/plugin.js')
        ? PLUGIN
        : url.startsWith('/nested-with-a-plugin.less')
          ? `@plugin "${plugin}";\n.a { b: trace(); }\n`
          : '.from-an-import { color: tomato; }\n',
    );
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    plugin = `${origin}/plugin.js`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    closeTheWindow();
  });

  it('is loaded, and is not the module of Node', () => {
    const nodeModule = jest.requireActual<{ version: number[] }>('less');
    expect(bundle.version).toEqual(nodeModule.version);
    expect(typeof bundle.render).toBe('function');
    expect(typeof bundle.AbstractPluginLoader).toBe('function');
    // What a Less of crossnote's own cannot be made from.
    expect(bundle.createFromEnvironment).toBeUndefined();
    expect(loaderOfTheBundle).toBeDefined();
    expect(loaderOfTheBundle).not.toBe(NoPlugins);
  });

  it('compiles as that Less does', async () => {
    const arithmetic = '.a { width: 10px / 2 * 3; padding: (20px / 2) * 3; }\n';
    const escaped = '.c { width: calc(~"100% - 10px"); }\n';
    const interpolatedSelector = '@n: box; .@{n}:hover { color: red; }\n';
    const importedSheet = `@import (less) "${origin}/nested.less";\n`;
    const missingImport = `@import (less) "${origin}/no-such-sheet.less";\n`;

    for (const sheet of [
      arithmetic,
      escaped,
      interpolatedSelector,
      importedSheet,
      // The text of the error is compared too.
      missingImport,
    ]) {
      expect(await cssOrError(sheet)).toEqual(
        await cssOrErrorOfTheBundle(sheet),
      );
    }
    // A division outside parentheses is left as written, one inside is done.
    expect(await cssOrError(arithmetic)).toContain('width: 10px / 2 * 3');
    expect(await cssOrError(arithmetic)).toContain('padding: 30px');
  });

  it('a sheet runs no plugin, and fetches none', async () => {
    requested.length = 0;

    const css = await cssOrError(`@plugin "${plugin}";\n.a { b: trace(); }\n`);

    expect(css).toContain('@plugin is not allowed');
    expect(css).not.toContain('TRACE_RAN');
    expect(requested).toEqual([]);
  });

  it('a sheet the sheet imports runs no plugin, and fetches none', async () => {
    requested.length = 0;

    const css = await cssOrError(
      `@import (less) "${origin}/nested-with-a-plugin.less";\n`,
    );

    expect(css).toContain('@plugin is not allowed');
    expect(css).not.toContain('TRACE_RAN');
    // The sheet was fetched, the plugin it names was not asked for.
    expect(requested).toEqual(['/nested-with-a-plugin.less']);
  });

  it('carries its own loader of plugins again once a compile has begun', async () => {
    const begun = compile(
      `@import (less) "${origin}/nested-with-a-plugin.less";\n`,
    );
    // Begun, not finished: the sheet is fetched after `renderLess` returned.
    expect(begun.finished()).toBe(false);
    expect(bundle.PluginLoader).toBe(loaderOfTheBundle);

    // The loader was taken as the parse began: refused all the same.
    expect(await begun.result).toContain('@plugin is not allowed');
    expect(bundle.PluginLoader).toBe(loaderOfTheBundle);
    // After a compile that is refused, too.
    expect(await cssOrError(`@plugin "${plugin}";\n`)).toContain(
      '@plugin is not allowed',
    );
    expect(bundle.PluginLoader).toBe(loaderOfTheBundle);
  });

  it('on its own, that Less still runs a plugin', async () => {
    requested.length = 0;

    const css = await cssOrErrorOfTheBundle(
      `@plugin "${plugin}";\n.a { b: trace(); }\n`,
    );

    expect(css).toContain('TRACE_RAN');
    expect(requested).toEqual(['/plugin.js']);
  });

  it('a sheet runs no JavaScript', async () => {
    // Evaluated, the expression would be the color `tomato`.
    const css = await cssOrError('.a { color: `"tom" + "ato"`; }\n');

    expect(css).toContain('Inline JavaScript is not enabled');
    expect(css).not.toContain('tomato');
  });
});
