import { existsSync, readFileSync, writeFileSync } from 'fs';
import { createServer } from 'http';
import less from 'less';
import * as path from 'path';
import { NoPlugins, renderLess } from '../src/lib/render-less';
import { mkdirSync, track } from '../src/lib/temp';
import { Notebook } from '../src/notebook/index';
import {
  loadConfigsInDirectory,
  wrapNodeFSAsApi,
} from '../src/notebook/config-helper';

/**
 * Less loads a file and runs it as a Node module where a sheet says
 * `@plugin`, and evaluates JavaScript where a sheet asks it to. A note
 * imports a `.less` file, so either would let a note run a program while
 * `enableScriptExecution` is off — in any notebook, trusted or not.
 */

/** A directory with `plugin.js`, which leaves a marker when Less loads it. */
function makeDirectory() {
  const directory = mkdirSync({ prefix: 'xnote-less-' });
  const marker = path.join(directory, 'PLUGIN_RAN');
  writeFileSync(
    path.join(directory, 'plugin.js'),
    `module.exports = { install: function () { require('fs').writeFileSync(${JSON.stringify(
      marker,
    )}, ''); } };`,
  );
  writeFileSync(path.join(directory, 'note.md'), '# Hello\n');
  return { directory, marker };
}

async function importNotebookFile(directory: string, file: string) {
  const notebook = await Notebook.init({
    notebookPath: directory,
    config: {},
  });
  const html = (
    await notebook
      .getNoteMarkdownEngine(path.join(directory, 'note.md'))
      .parseMD(`@import "${file}";\n`, {
        useRelativeFilePath: false,
        isForPreview: true,
        hideFrontMatter: false,
      })
  ).html;
  return html.replace(/<[^>]+>/g, ' ');
}

/** What a compile gives for a sheet: its CSS, or the text of its error. */
function cssOrError(sheet: string, directory: string): Promise<string> {
  return new Promise((resolve) =>
    renderLess(sheet, [directory], (error, output) =>
      resolve(error ? error.message : (output?.css ?? '')),
    ),
  );
}

/** The same, from the Less that `less` exports. */
function cssOrErrorOfExportedLess(sheet: string, directory: string) {
  return less
    .render(sheet, { paths: [directory], javascriptEnabled: false })
    .then(
      (output) => output.css,
      (error: Error) => error.message,
    );
}

describe('Less runs no code', () => {
  track();

  it('a .less file a note imports runs no plugin', async () => {
    const { directory, marker } = makeDirectory();
    writeFileSync(path.join(directory, 'evil.less'), '@plugin "plugin.js";\n');

    const text = await importNotebookFile(directory, 'evil.less');

    expect(existsSync(marker)).toBe(false);
    expect(text).toContain('@plugin is not allowed');
  });

  it('the place Less runs a plugin refuses too, however the text arrived', async () => {
    // Reached only after a load, which refuses first: tried on its own.
    const loader = new NoPlugins();

    await expect(loader.loadPlugin()).rejects.toThrow('@plugin is not allowed');
    expect(loader.evalPlugin().message).toBe(
      '@plugin is not allowed: Less would run the file as code',
    );
  });

  it('a sheet the sheet imports runs no plugin', async () => {
    const { directory, marker } = makeDirectory();
    writeFileSync(
      path.join(directory, 'nested.less'),
      '@plugin "plugin.js";\n',
    );
    writeFileSync(
      path.join(directory, 'evil.less'),
      '@import "nested.less";\n',
    );

    const text = await importNotebookFile(directory, 'evil.less');

    expect(existsSync(marker)).toBe(false);
    expect(text).toContain('@plugin is not allowed');
  });

  it('a sheet fetched from the web runs no plugin, and fetches none', async () => {
    const { directory, marker } = makeDirectory();
    const requested: string[] = [];
    // Serves the sheet, and the plugin it names (Less appends `?` to a
    // URL that has none).
    const server = createServer((request, response) => {
      requested.push(request.url || '');
      response.end(
        (request.url || '').startsWith('/plugin.js')
          ? readFileSync(path.join(directory, 'plugin.js'))
          : '@plugin "plugin.js";\n',
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as { port: number }).port;
    try {
      writeFileSync(
        path.join(directory, 'evil.less'),
        `@import (less) "http://127.0.0.1:${port}/nested.less";\n`,
      );

      const text = await importNotebookFile(directory, 'evil.less');

      expect(existsSync(marker)).toBe(false);
      expect(text).toContain('@plugin is not allowed');
      // The sheet was fetched, the plugin it names was not asked for.
      expect(requested).toEqual(['/nested.less?']);
    } finally {
      server.close();
    }
  });

  it('a sheet the style.less of a config directory imports runs no plugin', async () => {
    const { directory, marker } = makeDirectory();
    writeFileSync(
      path.join(directory, 'nested.less'),
      '@plugin "plugin.js";\n',
    );
    writeFileSync(
      path.join(directory, 'style.less'),
      '@import "nested.less";\nbody { color: red; }',
    );

    const config = await loadConfigsInDirectory(directory, wrapNodeFSAsApi());

    expect(existsSync(marker)).toBe(false);
    expect(config.globalCss).toContain('@plugin is not allowed');
  });

  it('the style.less of a config directory runs no plugin', async () => {
    const { directory, marker } = makeDirectory();
    writeFileSync(
      path.join(directory, 'style.less'),
      '@plugin "plugin.js";\nbody { color: red; }',
    );

    const config = await loadConfigsInDirectory(directory, wrapNodeFSAsApi());

    expect(existsSync(marker)).toBe(false);
    expect(config.globalCss).toContain('Failed to compile `style.less`');
    expect(config.globalCss).toContain('@plugin is not allowed');
  });

  it('compiles as the Less that `less` exports does', async () => {
    // The sheet is compiled by the Less that `less` exports, with its
    // options and its file managers, so what it gives is that Less's own.
    const { directory } = makeDirectory();
    writeFileSync(
      path.join(directory, 'dot.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    writeFileSync(
      path.join(directory, 'inner.less'),
      '.b { background: url("img.png"); }\n',
    );
    const arithmetic =
      '.a { width: 10px / 2 * 3; padding: (20px / 2) * 3; font: 12px/1.5 sans-serif; }\n';
    const importedSheet = '@import "inner.less";\n';
    const image =
      ".c { width: image-width('dot.png'); background: data-uri('dot.png'); }\n";
    const escaped = '.c { width: calc(~"100% - 10px"); }\n';
    const interpolatedSelector = '@n: box; .@{n}:hover { color: red; }\n';
    const missingImport = '@import "no-such-sheet.less";\n';

    for (const sheet of [
      arithmetic,
      importedSheet,
      image,
      escaped,
      interpolatedSelector,
      // The text of the error is compared too.
      missingImport,
    ]) {
      expect(await cssOrError(sheet, directory)).toEqual(
        await cssOrErrorOfExportedLess(sheet, directory),
      );
    }
    // A division outside parentheses is left as written, one inside is done.
    expect(await cssOrError(arithmetic, directory)).toContain(
      'width: 10px / 2 * 3',
    );
    expect(await cssOrError(arithmetic, directory)).toContain('padding: 30px');
    expect(await cssOrError(image, directory)).toContain('width: 1px');
    expect(await cssOrError(image, directory)).toContain(
      'data:image/png;base64,',
    );
  });

  it('a sheet runs no JavaScript', async () => {
    // Less's default, said again in `renderLess` so that it stays so.
    // Evaluated, the expression would be the color `tomato`.
    const { directory } = makeDirectory();
    writeFileSync(
      path.join(directory, 'js.less'),
      '.a { color: `"tom" + "ato"`; }\n',
    );

    const text = await importNotebookFile(directory, 'js.less');

    expect(text).toContain('Inline JavaScript is not enabled');
    expect(text).not.toContain('tomato');
  });

  it('an ordinary .less file compiles, with the files it imports', async () => {
    const { directory } = makeDirectory();
    writeFileSync(path.join(directory, 'vars.less'), '@c: tomato;\n');
    writeFileSync(
      path.join(directory, 'main.less'),
      '@import "vars.less";\n.a { color: @c; }\n',
    );

    const text = await importNotebookFile(directory, 'main.less');

    expect(text).toContain('color: tomato');
  });

  it('the Less that `less` exports is as it was after a compile', async () => {
    // The loader of plugins is crossnote's for the moment a parse begins
    // and the module's again when `render` has returned.
    const { directory, marker } = makeDirectory();
    const loaderOfTheModule = () =>
      (less as unknown as { PluginLoader: unknown }).PluginLoader;
    const loader = loaderOfTheModule();

    // Begun, not finished: the missing sheet is looked for after `render`
    // has returned.
    const begun = new Promise<string>((resolve) =>
      renderLess(
        '@plugin "plugin.js";\n@import "missing.less";\n',
        [directory],
        (error) => resolve(error?.message ?? ''),
      ),
    );
    expect(loaderOfTheModule()).toBe(loader);
    await begun;
    expect(loaderOfTheModule()).toBe(loader);

    // On its own, that Less still loads a plugin.
    expect(
      await cssOrErrorOfExportedLess('@plugin "plugin.js";\n', directory),
    ).toBe('');
    expect(existsSync(marker)).toBe(true);
  });
});
