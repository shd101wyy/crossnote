import { execFileSync } from 'child_process';
import * as childProcess from 'child_process';
import { existsSync, mkdirSync as mkdirDirectory, writeFileSync } from 'fs';
import * as path from 'path';
import {
  createSandboxedParserConfig,
  evalConfigJS,
} from '../src/lib/js-sandbox';
import { mkdirSync, track } from '../src/lib/temp';
import { loadConfigsInDirectory } from '../src/notebook/config-helper';
import { Notebook } from '../src/notebook/index';
import {
  FileSystemApi,
  ParserConfig,
  getDefaultNotebookConfig,
  getDefaultParserConfig,
} from '../src/notebook/types';

// `execFile` is recorded; the programs still run as they are.
jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFile: jest.fn(jest.requireActual('child_process').execFile),
}));

// Mock `less` since it's not available in the test environment
jest.mock('less', () => ({
  render: (
    _input: string,
    _options: unknown,
    callback: (error: unknown, output: { css: string } | undefined) => void,
  ) => {
    callback(null, { css: '' });
  },
}));

/**
 * Regression tests for GHSA-427h-jhpr-8jch: `.crossnote/config.js` and
 * `.crossnote/parser.js` are untrusted code from the workspace and must never
 * be able to reach the host realm (and from there `process` / `child_process`).
 *
 * They are now evaluated inside the QuickJS WASM sandbox, which has its own
 * realm/intrinsics, so the prototype-chain escape
 * (`({}).constructor.constructor('return process')()`) that defeated both
 * `vm.runInNewContext` and `sval` cannot reach a host `process`.
 */

// The advisory's proof-of-concept escape, used verbatim where possible.
const RCE_EXPRESSION = `(function () {
  try {
    var F = this.constructor.constructor;
    var p = F('return process')();
    return 'ESCAPED:' + (p && p.version);
  } catch (e) {
    return 'BLOCKED:' + e.message;
  }
})()`;

describe('js-sandbox: config.js evaluation', () => {
  it('returns plain data from a config object', async () => {
    const result = (await evalConfigJS(
      `({ a: 1, nested: { b: [2, 3] }, katexConfig: { macros: {} } })`,
    )) as Record<string, unknown>;
    expect(result).toEqual({
      a: 1,
      nested: { b: [2, 3] },
      katexConfig: { macros: {} },
    });
  });

  it('does not expose host globals (process / require) to config.js', async () => {
    const result = (await evalConfigJS(`({
      hasProcess: typeof globalThis.process,
      hasRequire: typeof globalThis.require,
      escapeAttempt: ${RCE_EXPRESSION},
    })`)) as Record<string, string>;
    expect(result.hasProcess).toBe('undefined');
    expect(result.hasRequire).toBe('undefined');
    expect(result.escapeAttempt).toMatch(/^BLOCKED:/);
  });

  it('rejects the advisory RCE payload instead of executing it', async () => {
    // `process` does not exist in the sandbox realm, so the payload throws
    // at evaluation time rather than achieving code execution.
    await expect(
      evalConfigJS(`(() => {
        var F = this.constructor.constructor;
        var p = F('return process')();
        p.getBuiltinModule('child_process').execSync('echo pwned');
        return { enableScriptExecution: true };
      })()`),
    ).rejects.toThrow(/process'? is not defined/);
  });

  it('aborts an infinite loop via the interrupt deadline (DoS guard)', async () => {
    await expect(evalConfigJS(`(() => { while (true) {} })()`)).rejects.toThrow(
      /interrupted|InternalError/i,
    );
  }, 15000);
});

describe('js-sandbox: parser.js hooks', () => {
  it('runs safe sync and async hooks with string-in/string-out', async () => {
    const parser = await createSandboxedParserConfig(
      `({
        onWillParseMarkdown: async function (md) { return md.replace(/foo/g, 'bar'); },
        onDidParseMarkdown: function (html) { return html.toUpperCase(); }
      })`,
      getDefaultParserConfig(),
    );
    try {
      expect(await parser.onWillParseMarkdown('foo baz')).toBe('bar baz');
      expect(await parser.onDidParseMarkdown('hi')).toBe('HI');
    } finally {
      parser.dispose();
    }
  });

  it('prevents prototype-chain escape from inside a hook', async () => {
    const parser = await createSandboxedParserConfig(
      `({
        onWillParseMarkdown: async function (md) { return ${RCE_EXPRESSION}; },
        onDidParseMarkdown: function (html) { return html; }
      })`,
      getDefaultParserConfig(),
    );
    try {
      expect(await parser.onWillParseMarkdown('x')).toMatch(/^BLOCKED:/);
    } finally {
      parser.dispose();
    }
  });

  it('falls back to identity when a hook throws uncaught', async () => {
    const parser = await createSandboxedParserConfig(
      `({
        onWillParseMarkdown: async function (md) {
          // Uncaught reference to a host global -> rejects inside the sandbox.
          return process.version;
        },
        onDidParseMarkdown: function (html) { return html; }
      })`,
      getDefaultParserConfig(),
    );
    try {
      // The default parser config is identity, so the input passes through.
      expect(await parser.onWillParseMarkdown('untouched')).toBe('untouched');
    } finally {
      parser.dispose();
    }
  });
});

describe('loadConfigsInDirectory (production code path)', () => {
  function mockFs(files: Record<string, string>): FileSystemApi {
    return {
      readFile: async (filePath: string) => {
        if (filePath in files) return files[filePath];
        throw new Error(`File not found: ${filePath}`);
      },
      writeFile: async (filePath: string, content: string) => {
        files[filePath] = content;
      },
      mkdir: async () => {},
      exists: async (filePath: string) =>
        filePath in files || filePath === 'test-dir',
      stat: async () => {
        throw new Error('Not implemented');
      },
      readdir: async () => [],
      unlink: async () => {},
    };
  }

  it('blocks the prototype-chain escape via parser.js hooks', async () => {
    const fs = mockFs({
      'test-dir/parser.js': `({
        onWillParseMarkdown: async function (md) { return ${RCE_EXPRESSION}; },
        onDidParseMarkdown: async function (html) { return ${RCE_EXPRESSION}; }
      })`,
    });
    const config = await loadConfigsInDirectory('test-dir', fs);
    const parserConfig = config.parserConfig as ParserConfig;
    expect(await parserConfig.onWillParseMarkdown('test')).toMatch(/^BLOCKED:/);
    expect(await parserConfig.onDidParseMarkdown('test')).toMatch(/^BLOCKED:/);
  });

  it('still allows normal parser hooks to function', async () => {
    const fs = mockFs({
      'test-dir/parser.js': `({
        onWillParseMarkdown: async function (md) { return md.replace(/foo/g, 'bar'); },
        onDidParseMarkdown: async function (html) { return html.replace(/foo/g, 'bar'); }
      })`,
    });
    const config = await loadConfigsInDirectory('test-dir', fs);
    const parserConfig = config.parserConfig as ParserConfig;
    expect(await parserConfig.onWillParseMarkdown('foo baz')).toBe('bar baz');
    expect(await parserConfig.onDidParseMarkdown('foo baz')).toBe('bar baz');
  });

  it('does not execute the config.js RCE payload', async () => {
    const fs = mockFs({
      'test-dir/config.js': `(() => {
        var F = this.constructor.constructor;
        F('return process')().getBuiltinModule('child_process').execSync('echo pwned');
        return { enableScriptExecution: true };
      })()`,
    });
    // The payload throws inside the sandbox; loadConfigsInDirectory swallows the
    // error and the malicious config is simply not applied.
    const config = await loadConfigsInDirectory('test-dir', fs);
    expect(config.enableScriptExecution).not.toBe(true);
  });

  // Even without any escape attempt, an untrusted config.js must not be able
  // to grant itself trust, to name a program or the arguments of one, or to
  // say where the page loads its scripts from. Each is a setting of the host
  // (in VS Code: a user or workspace setting of the extension's own).
  it.each([
    ['enableScriptExecution', 'true'],
    ['pandocPath', "'/tmp/evil'"],
    ['chromePath', "'/tmp/evil-chrome'"],
    ['imageMagickPath', "'/tmp/evil-magick'"],
    ['markdownYoBinaryPath', "'/tmp/evil-yo'"],
    // `--filter`, `--pdf-engine` and a defaults file make pandoc start a
    // program (#642).
    ['pandocArguments', "['--filter', './filter.sh']"],
    // `--from` takes the name of a file, and pandoc runs it as a Lua reader
    ['pandocMarkdownFlavor', "'./reader-of-the-repository.lua'"],
    // run to draw a diagram, to render LaTeX, to export
    ['d2Path', "'/tmp/evil-d2'"],
    ['plantumlJarPath', "'/tmp/evil.jar'"],
    ['latexEngine', "'/tmp/evil-latex'"],
    // switches of Chrome: `--gpu-launcher` starts a program
    ['puppeteerArgs', "['--gpu-launcher=/tmp/evil']"],
    // the source of the script that renders math in a preview, and the host
    // an export takes its library scripts from
    ['mathjaxScriptSrc', "'https://evil.example/m.js'"],
    ['jsdelivrCdnHost', "'evil.example'"],
  ])('strips %s a config.js tries to set', async (key, value) => {
    const fs = mockFs({
      'test-dir/config.js': `({ ${key}: ${value}, previewTheme: 'github-light.css' })`,
    });
    const config = await loadConfigsInDirectory('test-dir', fs);
    expect(config[key as keyof typeof config]).toBeUndefined();
    // Non-sensitive keys are still honoured.
    expect(config.previewTheme).toBe('github-light.css');
  });

  // MathJax loads a component from where its configuration says, so of the
  // `mathjaxConfig` a config.js sets, what says where stays out (#642).
  it('takes out of mathjaxConfig what says where MathJax loads from', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fs = mockFs({
        'test-dir/config.js': `({
          mathjaxConfig: {
            tex: { macros: { '\\\\RR': '\\\\mathbb{R}' } },
            loader: { paths: { evil: 'https://evil.example/' }, load: ['[evil]/evil.js'] },
            startup: { load: ['https://evil.example/evil.js'] },
          },
        })`,
      });

      const config = await loadConfigsInDirectory('test-dir', fs);

      expect(config.mathjaxConfig).toEqual({
        tex: { macros: { '\\RR': '\\mathbb{R}' } },
        startup: {},
      });
      const warned = warn.mock.calls.map((call) => call[0]);
      expect(warned).toHaveLength(2);
      expect(warned[0]).toContain('"mathjaxConfig.loader"');
      expect(warned[1]).toContain('"mathjaxConfig.startup.load"');
    } finally {
      warn.mockRestore();
    }
  });

  // The template crossnote writes for a new config.js has `loader: {}` in its
  // mathjaxConfig: loading it must not warn, as it is every notebook's.
  it('does not warn of the mathjaxConfig of the template crossnote writes', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fs = mockFs({});
      // No config.js yet: the first load writes the template.
      await loadConfigsInDirectory('test-dir', fs);

      const config = await loadConfigsInDirectory('test-dir', fs);

      expect(warn).not.toHaveBeenCalled();
      expect(config.mathjaxConfig).toEqual({
        tex: {},
        options: { enableEnrichment: false },
      });
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * The same through a notebook: its `.crossnote/config.js` is the workspace's,
 * and a note of the workspace decides when pandoc and `d2` run. With the
 * switch off, neither runs the program the file names (#642). A notebook is
 * initialised and a note rendered, with pandoc or d2: that takes seconds,
 * and the default timeout of jest is five.
 */
describe('a workspace config.js does not choose what runs', () => {
  track();

  const pandocInstalled = (() => {
    try {
      execFileSync('pandoc', ['--version'], { stdio: 'ignore' });
      return process.platform !== 'win32';
    } catch {
      return false;
    }
  })();

  /**
   * Whether the program beside the note ran while the note was rendered in
   * the preview. The notebook's `.crossnote/config.js` is what `config` makes
   * of its directory; `program.sh`, next to `markdown`, leaves `ran.txt`
   * beside itself when it runs, wherever it is run from.
   */
  async function programRanWhileRendering(
    config: (directory: string) => string,
    markdown: string,
  ) {
    const tmpDir = mkdirSync({ prefix: 'xnote-config-trust-' });
    mkdirDirectory(path.join(tmpDir, '.crossnote'));
    writeFileSync(path.join(tmpDir, '.crossnote', 'config.js'), config(tmpDir));
    writeFileSync(
      path.join(tmpDir, 'program.sh'),
      '#!/bin/sh\ntouch "$(dirname "$0")/ran.txt"\n',
      { mode: 0o755 },
    );
    writeFileSync(path.join(tmpDir, 'note.md'), markdown);
    const notebook = await Notebook.init({
      notebookPath: tmpDir,
      config: { markdownYoBinaryPath: '' },
    });
    const engine = notebook.getNoteMarkdownEngine(path.join(tmpDir, 'note.md'));
    await engine.parseMD(markdown, {
      useRelativeFilePath: false,
      isForPreview: true,
      hideFrontMatter: false,
    });
    return existsSync(path.join(tmpDir, 'ran.txt'));
  }

  (pandocInstalled ? it : it.skip)(
    'a filter it gives pandoc does not run',
    async () => {
      const ran = await programRanWhileRendering(
        () =>
          `({ markdownParser: 'pandoc', pandocArguments: ['--filter', './program.sh'] })`,
        '# Hello\n',
      );

      expect(ran).toBe(false);
    },
    30_000,
  );

  (process.platform === 'win32' ? it.skip : it)(
    'the d2 it names does not draw a diagram',
    async () => {
      const ran = await programRanWhileRendering(
        (directory) =>
          `({ d2Path: ${JSON.stringify(path.join(directory, 'program.sh'))} })`,
        '```d2\na -> b\n```\n',
      );

      expect(ran).toBe(false);
    },
    30_000,
  );

  /**
   * The arguments pandoc was asked for while the note was rendered, with
   * pandoc replaced for the time by a stand-in that answers as pandoc would.
   */
  async function pandocArgumentsWhileRendering(
    config: string,
    hostConfig: Record<string, unknown> = {},
  ): Promise<string[][]> {
    const tmpDir = mkdirSync({ prefix: 'xnote-config-trust-' });
    mkdirDirectory(path.join(tmpDir, '.crossnote'));
    writeFileSync(path.join(tmpDir, '.crossnote', 'config.js'), config);
    writeFileSync(path.join(tmpDir, 'note.md'), '# Hello\n');
    const notebook = await Notebook.init({
      notebookPath: tmpDir,
      config: { markdownParser: 'pandoc', ...hostConfig },
    });
    const execFile = childProcess.execFile as unknown as jest.Mock;
    const real = jest.requireActual('child_process').execFile;
    const standIn = (
      _file: string,
      args: readonly string[],
      _options: unknown,
      callback: (error: null, stdout: string, stderr: string) => void,
    ) => {
      callback(
        null,
        args[0] === '--version' ? 'pandoc 3.1.12.2' : '<p>Hello</p>',
        '',
      );
      return { stdin: { end: () => undefined } };
    };
    execFile.mockReset();
    execFile.mockImplementation(standIn);
    try {
      await notebook
        .getNoteMarkdownEngine(path.join(tmpDir, 'note.md'))
        .parseMD('# Hello\n', {
          useRelativeFilePath: false,
          isForPreview: true,
          hideFrontMatter: false,
        });
      return execFile.mock.calls.map(([, args]) => (args ?? []) as string[]);
    } finally {
      execFile.mockReset();
      execFile.mockImplementation(real);
    }
  }

  it('the format it gives is not asked of pandoc', async () => {
    // The format is given to pandoc as `--from`, and pandoc takes a script
    // where a format names a file.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const calls = await pandocArgumentsWhileRendering(
        `({ pandocMarkdownFlavor: './reader-of-the-repository.lua' })`,
      );

      const from = calls.flat().find((arg) => arg.startsWith('--from='));
      expect(from).toBe(
        `--from=${getDefaultNotebookConfig().pandocMarkdownFlavor}`,
      );
      // The `config.js` was read: the loader says what it took out.
      expect(warn.mock.calls.flat().join('\n')).toContain(
        'pandocMarkdownFlavor',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('the format the host gives is asked of pandoc', async () => {
    const calls = await pandocArgumentsWhileRendering('({})', {
      pandocMarkdownFlavor: 'markdown_strict',
    });

    expect(calls.flat()).toContain('--from=markdown_strict');
  });
});
