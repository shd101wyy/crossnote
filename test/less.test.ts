import { existsSync, writeFileSync } from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { Notebook } from '../src/notebook/index';
import {
  loadConfigsInDirectory,
  wrapNodeFSAsApi,
} from '../src/notebook/config-helper';

/**
 * Less runs a Node module where a sheet says `@plugin`, and evaluates
 * JavaScript where a sheet asks it to. A note imports a `.less` file, so
 * either would let a note run a program while `enableScriptExecution` is
 * off — in any notebook, trusted or not.
 */

// The real Less under jest: babel's namespace import keeps only the
// properties of the module itself, and Less keeps `render` on its prototype.
jest.mock('less', () => {
  const actual = jest.requireActual('less');
  return { ...actual, render: actual.render.bind(actual), __esModule: true };
});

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
    expect(text).toContain('@plugin statements are not allowed');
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
    expect(config.globalCss).toContain('@plugin statements are not allowed');
  });

  // Less's default, said again in `renderLess` so that it stays so.
  it('a sheet runs no JavaScript', async () => {
    const { directory } = makeDirectory();
    writeFileSync(
      path.join(directory, 'js.less'),
      '.a { color: `global.process.exit()`; }\n',
    );

    const text = await importNotebookFile(directory, 'js.less');

    expect(text).toContain('Inline JavaScript is not enabled');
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
