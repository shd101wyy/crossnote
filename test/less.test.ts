import { existsSync, readFileSync, writeFileSync } from 'fs';
import { createServer } from 'http';
import * as path from 'path';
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

describe('Less runs no code', () => {
  track();

  it('a .less file a note imports runs no plugin', async () => {
    const { directory, marker } = makeDirectory();
    writeFileSync(path.join(directory, 'evil.less'), '@plugin "plugin.js";\n');

    const text = await importNotebookFile(directory, 'evil.less');

    expect(existsSync(marker)).toBe(false);
    expect(text).toContain('@plugin is not allowed');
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

  it('a sheet still has the functions of Less that read an image', async () => {
    // A control: the Less that compiles is one of crossnote's own making.
    const { directory } = makeDirectory();
    writeFileSync(
      path.join(directory, 'dot.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    writeFileSync(
      path.join(directory, 'image.less'),
      ".a { width: image-width('dot.png'); height: image-height('dot.png'); background: data-uri('dot.png'); }\n",
    );

    const text = await importNotebookFile(directory, 'image.less');

    expect(text).toContain('width: 1px');
    expect(text).toContain('height: 1px');
    expect(text).toContain('data:image/png;base64,');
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
});
