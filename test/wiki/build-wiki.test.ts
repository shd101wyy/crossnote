import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { load } from 'cheerio';
import { parseBuildWikiArgs } from '../../src/cli';
import { mkdirSync, track } from '../../src/lib/temp';
import { Notebook } from '../../src/notebook';
import { addFileProtocol } from '../../src/utility';
import { buildWiki, type WikiFileEntry } from '../../src/wiki';

track();

const WIKI_PAYLOAD = /window\.__CROSSNOTE_WIKI__ = (.*?);<\/script>/s;

/**
 * Minimal fake crossnote build directory with the files the preview
 * template and the wiki shell read. Keeps the tests independent of the
 * compiled out/ artifacts (jest runs before `pnpm build` in CI).
 */
function writeFakeBuildDirectory(root: string): void {
  const files: Array<[string, string]> = [
    [path.join(root, 'webview/preview.js'), '// preview webview'],
    [path.join(root, 'webview/preview.css'), '/* preview css */'],
    [path.join(root, 'webview/graph-view.js'), '// graph view webview'],
    [path.join(root, 'webview/graph-view.css'), '/* graph view css */'],
    [path.join(root, 'styles/preview.css'), '/* preview base */'],
    [path.join(root, 'styles/style-template.css'), '/* style-template */'],
    [
      path.join(root, 'styles/preview_theme/github-light.css'),
      '/* preview:github-light */',
    ],
    [path.join(root, 'styles/prism_theme/github.css'), '/* prism:github */'],
    [path.join(root, 'server-app/server-app.js'), '// server app'],
    [path.join(root, 'server-app/server-app.css'), '/* server app css */'],
  ];
  for (const [file, content] of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

function writeWorkspace(root: string): void {
  fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'index.md'),
    [
      '---',
      'title: Wiki Home',
      '---',
      '',
      '# Home',
      '',
      '![](image.png)',
      '',
      '![](my%20image.png)',
      '',
      '![](https://cdn.example.test/remote.png)',
      '',
      '[other note](./notes/other.md)',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(root, 'image.png'), 'not really a png');
  // Referenced percent-encoded as `my%20image.png`.
  fs.writeFileSync(path.join(root, 'my image.png'), 'also not a png');
  fs.writeFileSync(
    path.join(root, 'notes', 'other.md'),
    '# Other\n\n[index](../index.md)\n',
  );
}

describe('crossnote build-wiki', () => {
  let workspace: string;
  let buildDirectory: string;
  let globalConfigDirectory: string;
  const fetchMock = jest.fn();

  beforeAll(async () => {
    track();
    workspace = mkdirSync('crossnote-build-wiki-workspace');
    writeWorkspace(workspace);
    buildDirectory = mkdirSync('crossnote-build-wiki-build');
    writeFakeBuildDirectory(buildDirectory);
    globalConfigDirectory = path.join(
      mkdirSync('crossnote-build-wiki-global'),
      'crossnote',
    );
    // Remote images are fetched and embedded; a canned image keeps the test
    // hermetic (one URL succeeds, one fails so its reference is kept).
    const fakePng = Buffer.from('fake png bytes');
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('404')) {
        return { ok: false, headers: new Map(), arrayBuffer: async () => [] };
      }
      return {
        ok: true,
        headers: new Map([['content-type', 'image/png']]),
        arrayBuffer: async () => fakePng,
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  test('builds a standalone wiki embedding every note', async () => {
    const result = await buildWiki({
      directories: [workspace],
      crossnoteBuildDirectory: buildDirectory,
      globalConfigDirectory,
    });

    expect(result.rootDirectories).toEqual([workspace]);
    expect(result.failures).toEqual([]);
    expect(result.files.map((file) => file.title)).toEqual([
      'Wiki Home',
      'other',
    ]);

    // The shell carries every note document, `<`-escaped so none of the
    // embedded HTML can break out of the script element.
    expect(result.html).toContain('window.__CROSSNOTE_WIKI__');
    expect(result.html).toContain('Wiki Home');
    const payloadMatch = result.html.match(WIKI_PAYLOAD);
    expect(payloadMatch).toBeTruthy();
    // The embedded payload must contain no raw `<` at all — neither from
    // note documents nor from titles — or it could close the script element.
    expect(payloadMatch?.[1]).not.toContain('<');

    // The shell is the serve app bundle (the wiki is a read-only serve UI).
    expect(result.html).toContain('// server app');

    // Local images are embedded as data URIs so the file is shareable —
    // both in the first-paint data-html and in the updateHtml payload.
    // Percent-encoded srcs resolve against the decoded filename.
    expect(result.html).toContain('data:image/png;base64,');
    // JSON.parse resolves the \u003c escapes itself.
    const payload = JSON.parse(payloadMatch?.[1] ?? 'null');
    expect(payload.files.length).toBe(2);
    for (const file of payload.files) {
      expect(file.html).toContain('data-html=');
      // Read-only wiki config, carried by the preview page's config meta.
      expect(file.html).toContain('isWiki&quot;:true');
      expect(file.html).toContain('wiki-readonly');
      // The shim must post with '*' — wiki frames have an opaque origin.
      expect(file.html).toContain("window.parent.postMessage(message, '*')");
      // The updateHtml payload the shell replays on load.
      expect(file.update.sourceUri).toBe(file.path);
      expect(typeof file.update.tocHTML).toBe('string');
    }

    // Notes are keyed by root-relative paths — the file must not carry the
    // absolute paths of the machine it was exported on.
    expect(payload.rootDirectories).toEqual([path.basename(workspace)]);
    // The build-time zen state ships as the baseline the context-menu
    // toggle flips (the test workspace leaves it at the config default).
    expect(payload.zenEnabled).toBe(true);
    expect(payload.files.map((file: { path: string }) => file.path)).toEqual([
      'index.md',
      'notes/other.md',
    ]);
    expect(payloadMatch?.[1]).not.toContain(workspace.replace(/\\/g, '/'));
    expect(payloadMatch?.[1]).not.toContain(workspace);

    // Shared build assets are referenced by tokens and stored once.
    expect(result.html).toContain('crossnote-wiki-asset:');
    expect(Object.keys(payload.assets).length).toBeGreaterThan(0);
    expect(JSON.stringify(payload.assets)).toContain('preview webview');

    // The theme slots use semantic tokens, resolved at open time from the
    // selection stored in localStorage; every available stylesheet ships in
    // the payload so the context-menu theme picker works.
    expect(result.html).toContain('crossnote-wiki-theme:preview');
    expect(result.html).toContain('crossnote-wiki-theme:codeBlock');
    expect(Object.keys(payload.themes.preview)).toContain('github-light.css');
    expect(Object.keys(payload.themes.codeBlock)).toContain('github.css');
    expect(payload.themes.build.preview).toBe('github-light.css');
    expect(payload.themes.codeBlockAuto).toBeTruthy();

    // The home note carries the images and the note link; images are
    // embedded in both the page's data-html and the update payload, and
    // the link keeps a root-relative href the shell can resolve.
    const home = payload.files.find(
      (file: { title: string }) => file.title === 'Wiki Home',
    );
    expect(home.html).toContain('data:image/png;base64,');
    expect(home.update.html).toContain('data:image/png;base64,');
    // Percent-encoded local image resolves via the decoded filename.
    expect(
      (home.update.html.match(/data:image\/png;base64,/g) ?? []).length,
    ).toBeGreaterThanOrEqual(3);
    // The remote image was fetched and embedded (TiddlyWiki-style).
    expect(fetchMock).toHaveBeenCalledWith(
      'https://cdn.example.test/remote.png',
      expect.anything(),
    );
    expect(home.update.html).toContain(
      `data:image/png;base64,${Buffer.from('fake png bytes').toString('base64')}`,
    );
    expect(home.update.html).toContain('href="/notes/other.md"');

    // Graph view data and backlinks are embedded (both need the note index,
    // which only exists at build time); paths are scrubbed to note keys.
    expect(Object.keys(payload.graph)).toEqual([path.basename(workspace)]);
    const graphNodeIds = payload.graph[path.basename(workspace)].nodes.map(
      (node: { id: string }) => node.id.replace(/\\/g, '/'),
    );
    expect(graphNodeIds).toEqual(
      expect.arrayContaining(['index.md', 'notes/other.md']),
    );
    expect(payload.assets['graph-view.js']).toContain('graph view webview');
    // The notes link to each other → each has exactly one backlink.
    expect(payload.backlinks['index.md']).toHaveLength(1);
    expect(payload.backlinks['notes/other.md']).toHaveLength(1);
    expect(payload.backlinks['index.md'][0].note).toMatchObject({
      notebookPath: { scheme: 'file', path: '/' },
      filePath: 'notes/other.md',
    });
    // Reference snippet links are scrubbed to file:///<key> hrefs — no
    // absolute path of the exporting machine anywhere.
    const referenceHtml = payload.backlinks['index.md'][0].referenceHtmls[0];
    expect(referenceHtml).toContain('href="file:///index.md"');
    expect(JSON.stringify(payload.backlinks)).not.toContain(
      workspace.replace(/\\/g, '/'),
    );
  });

  test('uses the default link policy in a wiki built from a host-configured notebook', async () => {
    const root = mkdirSync('crossnote-wiki-link-policy');
    fs.writeFileSync(path.join(root, 'note.md'), '[Item](example-app://item)');

    async function readWikiLink() {
      const { html, failures } = await buildWiki({
        directories: [root],
        crossnoteBuildDirectory: buildDirectory,
        globalConfigDirectory,
      });
      expect(failures).toEqual([]);
      const { files }: { files: WikiFileEntry[] } = JSON.parse(
        html.match(WIKI_PAYLOAD)![1],
      );
      const page = load(files[0].html);
      return {
        policy: JSON.parse(
          page('#crossnote-data').attr('data-security-policy')!,
        ),
        initialHref: load(page('body').attr('data-html')!)('a').attr('href'),
        updateHref: load(files[0].update.html)('a').attr('href'),
      };
    }

    const baseline = await readWikiLink();
    expect(baseline.policy.additionalLinkSchemes).toEqual([]);
    expect(baseline.initialHref).toMatch(/^\//);
    expect(baseline.updateHref).toBe(baseline.initialHref);

    const init = Notebook.init;
    const spy = jest.spyOn(Notebook, 'init').mockImplementationOnce((options) =>
      init({
        ...options,
        securityPolicy: { additionalLinkSchemes: ['example-app'] },
      }),
    );
    try {
      expect(await readWikiLink()).toEqual(baseline);
    } finally {
      spy.mockRestore();
    }
  });

  test('throws when a directory has no markdown notes', async () => {
    const empty = mkdirSync('crossnote-build-wiki-empty');
    await expect(
      buildWiki({
        directories: [empty],
        crossnoteBuildDirectory: buildDirectory,
        globalConfigDirectory,
      }),
    ).rejects.toThrow('no markdown notes found');
  });

  test('restores the host asset-URL mapper after building', async () => {
    // The mapper is global state shared with hosts that render previews
    // (the serve server); a finished wiki build must not leak its tokens.
    await buildWiki({
      directories: [workspace],
      crossnoteBuildDirectory: buildDirectory,
      globalConfigDirectory,
    });
    expect(
      addFileProtocol(path.join(buildDirectory, 'webview/preview.js')),
    ).toBe(pathToFileURL(path.join(buildDirectory, 'webview/preview.js')).href);
  });

  test('reports notes that fail to render and builds without them', async () => {
    const root = mkdirSync('crossnote-build-wiki-partial');
    fs.writeFileSync(path.join(root, 'good.md'), '# Good\n');
    const broken = path.join(root, 'broken.md');
    fs.writeFileSync(broken, '# Broken\n');
    // Vanish between listing and rendering — htmlExportDocument's own read
    // then fails, exercising the skip-with-failure path deterministically.
    const originalReadFile = fs.promises.readFile;
    const spyOnReadFile = jest
      .spyOn(fs.promises, 'readFile')
      .mockImplementation((async (
        filePath: fs.PathOrFileDescriptor,
        ...rest: unknown[]
      ) => {
        if (filePath === broken) {
          throw new Error('boom');
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pass-through to the original overload set
        return (originalReadFile as any)(filePath, ...rest);
      }) as unknown as typeof fs.promises.readFile);
    try {
      const result = await buildWiki({
        directories: [root],
        crossnoteBuildDirectory: buildDirectory,
        globalConfigDirectory,
      });
      expect(result.files.map((file) => file.title)).toEqual(['good']);
      expect(result.failures).toEqual([
        { path: broken, error: expect.stringContaining('boom') },
      ]);
    } finally {
      spyOnReadFile.mockRestore();
    }
  });
});

describe('a wiki built from a directory that is not trusted', () => {
  let directory: string;
  let buildDirectory: string;
  let globalConfigDirectory: string;

  beforeAll(() => {
    // What a notebook that is not trusted refuses: the directory's own
    // configuration, and a file of a note that is outside the directory.
    directory = mkdirSync('crossnote-build-wiki-untrusted');
    fs.mkdirSync(path.join(directory, '.crossnote'));
    fs.writeFileSync(
      path.join(directory, '.crossnote', 'config.js'),
      '({ enableTypographer: true })',
    );
    const outsideFile = path.join(
      mkdirSync('crossnote-build-wiki-outside'),
      'secret.txt',
    );
    fs.writeFileSync(outsideFile, 'TOP SECRET outside the notebook');
    const importPath = path
      .relative(directory, outsideFile)
      .split(path.sep)
      .join('/');
    fs.writeFileSync(
      path.join(directory, 'index.md'),
      `# Home\n\n"quoted"\n\n@import "${importPath}"\n`,
    );
    buildDirectory = mkdirSync('crossnote-build-wiki-untrusted-build');
    writeFakeBuildDirectory(buildDirectory);
    globalConfigDirectory = path.join(
      mkdirSync('crossnote-build-wiki-untrusted-global'),
      'crossnote',
    );
  });

  const build = (trusted?: boolean) =>
    buildWiki({
      directories: [directory],
      crossnoteBuildDirectory: buildDirectory,
      globalConfigDirectory,
      trusted,
    });

  test('reads no config and no file of the directory', async () => {
    const result = await build(false);
    expect(result.failures).toEqual([]);
    expect(result.html).not.toContain('TOP SECRET');
    expect(result.html).not.toContain('“quoted”');
  });

  test('a directory is trusted unless the host says otherwise', async () => {
    const result = await build();
    expect(result.html).toContain('TOP SECRET');
    expect(result.html).toContain('“quoted”');
  });
});

// An image from outside the directory, named so that the path is read twice:
// once by the engine, which finds a name inside the directory, and once more
// by the wiki's mapper, which decodes it to the file outside. A link inside
// the directory to a file outside it. A script and a stylesheet of the
// directory, reached through a link to each, and what the stylesheet names.
// A directory that is not trusted gives no file from outside it, whichever
// way the wiki comes to it: an image, a script, a stylesheet, and what a
// stylesheet names. The rest of the stylesheet is still read.
describe('a wiki built from a directory that is not trusted reads no file from outside it', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  const INSIDE_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhQGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  const OUTSIDE = [
    PNG.toString('base64'),
    'SECRETJS',
    'SECRETCSS',
    Buffer.from('SECRETWOFF').toString('base64'),
  ];
  let directory: string;
  let buildDirectory: string;
  let globalConfigDirectory: string;

  beforeAll(() => {
    const outer = mkdirSync('crossnote-build-wiki-images');
    directory = path.join(outer, 'notes');
    fs.mkdirSync(directory);
    // `<directory>/../secret.png`, outside the directory.
    fs.writeFileSync(path.join(outer, 'secret.png'), PNG);
    const farther = mkdirSync('crossnote-build-wiki-images-outside');
    fs.writeFileSync(path.join(farther, 'secret.js'), 'SECRETJS');
    fs.writeFileSync(path.join(farther, 'secret.css'), 'SECRETCSS');
    fs.writeFileSync(path.join(farther, 'secret.woff'), 'SECRETWOFF');
    const links: Array<[string, string]> = [
      ['link.png', path.join(outer, 'secret.png')],
      ['linked.js', path.join(farther, 'secret.js')],
      ['linked.css', path.join(farther, 'secret.css')],
      ['linked-font.woff', path.join(farther, 'secret.woff')],
    ];
    for (const [name, target] of links) {
      fs.symlinkSync(target, path.join(directory, name));
    }
    fs.writeFileSync(path.join(directory, 'inside.png'), INSIDE_PNG);
    fs.writeFileSync(
      path.join(directory, 'style.css'),
      [
        'body { background: url(inside.png); }',
        'a { background: url(../secret.png); }',
        'p { background: url(linked-font.woff); }',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(directory, 'index.md'),
      [
        '# Home',
        '',
        '![encoded](%252e%252e%252fsecret.png)',
        '',
        '<img src="%252e%252e%252fsecret.png">',
        '',
        '![linked](link.png)',
        '',
        // Links: an `@import` of a script or a stylesheet is dropped while
        // script execution is off, as it is in a wiki.
        '[js](linked.js)',
        '',
        '[css](linked.css)',
        '',
        '[style](style.css)',
        '',
      ].join('\n'),
    );
    buildDirectory = mkdirSync('crossnote-build-wiki-images-build');
    writeFakeBuildDirectory(buildDirectory);
    globalConfigDirectory = path.join(
      mkdirSync('crossnote-build-wiki-images-global'),
      'crossnote',
    );
  });

  const build = (trusted?: boolean) =>
    buildWiki({
      directories: [directory],
      crossnoteBuildDirectory: buildDirectory,
      globalConfigDirectory,
      trusted,
    });

  test('reads none of them, and the rest of the stylesheet still', async () => {
    const result = await build(false);
    expect(result.failures).toEqual([]);
    for (const outside of OUTSIDE) {
      expect(result.html).not.toContain(outside);
    }
    expect(result.html).not.toContain('SECRETWOFF');
    expect(result.html).toContain(INSIDE_PNG.toString('base64'));
    // A file that is refused is named as the other files of the directory
    // are: by its path in the directory, which is all the wiki carries.
    expect(result.html).toContain('/linked.js');
    expect(result.html).not.toContain(directory);
  });

  test('reads them all while the directory is trusted', async () => {
    const result = await build();
    expect(result.failures).toEqual([]);
    for (const outside of OUTSIDE) {
      expect(result.html).toContain(outside);
    }
  });
});

// A remote image is the one address of a page that the build itself
// requests — for every note, the ones never opened too — and what comes
// back is carried into the wiki file, which is made to be shared. A
// directory that is not trusted names no such address: the image keeps its
// address, and the wiki needs the network for it.
describe('a wiki built from a directory that is not trusted fetches no remote image', () => {
  const IMAGES = [
    'https://cdn.example.test/remote.png',
    'https://cdn.example.test/remote.png?raw',
  ];
  const PNG = Buffer.from('remote png bytes');
  let directory: string;
  let buildDirectory: string;
  let globalConfigDirectory: string;

  beforeAll(() => {
    directory = mkdirSync('crossnote-build-wiki-untrusted-remote');
    fs.writeFileSync(
      path.join(directory, 'index.md'),
      `# Home\n\n![remote](${IMAGES[0]})\n\n<img src="${IMAGES[1]}">\n`,
    );
    buildDirectory = mkdirSync('crossnote-build-wiki-untrusted-remote-build');
    writeFakeBuildDirectory(buildDirectory);
    globalConfigDirectory = path.join(
      mkdirSync('crossnote-build-wiki-untrusted-remote-global'),
      'crossnote',
    );
  });

  const build = (trusted?: boolean) =>
    buildWiki({
      directories: [directory],
      crossnoteBuildDirectory: buildDirectory,
      globalConfigDirectory,
      trusted,
    });

  // The note documents of the wiki payload, `<`-escaped in the file itself.
  const notesOf = (html: string) =>
    JSON.parse(html.match(WIKI_PAYLOAD)?.[1] ?? 'null')
      .files as WikiFileEntry[];

  // A `fetch` of this test's own — the file installs a shared mock — that
  // answers as `respond` does; what it was asked for is read afterwards.
  const buildAsking = async (
    trusted: boolean | undefined,
    respond: () => Promise<unknown>,
  ) => {
    const requested = jest.fn(respond);
    const previous = global.fetch;
    global.fetch = requested as unknown as typeof fetch;
    try {
      return { requested, result: await build(trusted) };
    } finally {
      global.fetch = previous;
    }
  };

  test('requests no address a note names', async () => {
    const { requested, result } = await buildAsking(false, async () => {
      throw new Error('a directory that is not trusted names no address');
    });
    expect(result.failures).toEqual([]);
    expect(requested).not.toHaveBeenCalled();
    // The images keep their addresses.
    const [home] = notesOf(result.html);
    for (const image of IMAGES) {
      expect(home.update.html).toContain(`src="${image}"`);
    }
    expect(home.html).not.toContain('data:image/png;base64,');
  });

  test('fetches them while the directory is trusted', async () => {
    const { requested, result } = await buildAsking(undefined, async () => ({
      ok: true,
      headers: new Map([['content-type', 'image/png']]),
      arrayBuffer: async () => PNG,
    }));
    expect(result.failures).toEqual([]);
    expect(requested).toHaveBeenCalledTimes(IMAGES.length);
    const [home] = notesOf(result.html);
    for (const image of IMAGES) {
      expect(home.update.html).not.toContain(`src="${image}"`);
    }
    expect(home.update.html).toContain(
      `data:image/png;base64,${PNG.toString('base64')}`,
    );
  });
});

describe('crossnote build-wiki CLI argument parsing', () => {
  test('parses -o/--output and shared options', () => {
    expect(parseBuildWikiArgs(['-o', 'out.html'])).toEqual({
      directories: [],
      output: 'out.html',
    });
    const parsed = parseBuildWikiArgs([
      'notes',
      '--output',
      'wiki.html',
      '--vscode',
    ]);
    expect(parsed?.directories).toEqual([path.resolve(process.cwd(), 'notes')]);
    expect(parsed?.output).toBe('wiki.html');
    expect(parsed?.vscode).toBe(true);
  });

  test('rejects missing values and unknown options', () => {
    expect(parseBuildWikiArgs(['--output'])).toBeNull();
    expect(parseBuildWikiArgs(['--port', '8080'])).toBeNull();
    expect(parseBuildWikiArgs(['--help'])).toBeNull();
  });
});
