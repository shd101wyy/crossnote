import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Notebook } from '../src/notebook/index';

// A badge service answers with an SVG whatever its address looks like
// (vscode-mpe#1968).
describe('a lone image of the web whose address has a dot in it', () => {
  let tmp: string;
  let server: Server;
  let origin: string;
  let requested: string[];

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'import-web-image-'));
    server = createServer((req, res) => {
      requested.push(req.url ?? '');
      if (req.url?.startsWith('/badge/')) {
        res.setHeader('Content-Type', 'image/svg+xml;charset=utf-8');
        res.end('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
      } else {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('print("hi")\n');
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    requested = [];
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function engineOf(markdownParser: 'markdown-it' | 'markdown-yo') {
    const nb = await Notebook.init({
      notebookPath: tmp,
      config: { markdownParser },
    });
    return nb.getNoteMarkdownEngine(path.join(tmp, 'a.md'));
  }

  const options = {
    useRelativeFilePath: false,
    isForPreview: true,
    hideFrontMatter: true,
  };

  test.each([
    ['a version', '/badge/fo.o-bar-blue?style=flat'],
    ['an escaped percent sign', '/badge/Coverage-82.0%25-brightgreen'],
    ['a repository named like a script', '/badge/stars/mrdoob/three.js'],
    ['a repository named like a stylesheet', '/badge/stars/a/animate.css'],
  ])('%s: it is shown as an image', async (_, address) => {
    for (const parser of ['markdown-it', 'markdown-yo'] as const) {
      const engine = await engineOf(parser);
      const markdown = `![badge](${origin}${address})\n`;
      // The second time the address comes from the cache.
      for (let i = 0; i < 2; i++) {
        const { html } = await engine.parseMD(markdown, options);
        expect(html).toContain(`src="${origin}${address}"`);
        expect(html).toContain('alt="badge"');
        expect(html).not.toContain('<pre');
      }
    }
    expect(requested).toEqual([address, address]);
  });

  test('@import of one is shown as an image too', async () => {
    const engine = await engineOf('markdown-it');
    const { html } = await engine.parseMD(
      `@import "${origin}/badge/fo.o-bar-blue"\n`,
      options,
    );
    expect(html).toContain(`src="${origin}/badge/fo.o-bar-blue"`);
    expect(html).not.toContain('<pre');
  });

  test('a file of the web that is no image is still imported', async () => {
    const engine = await engineOf('markdown-it');
    const { html } = await engine.parseMD(
      `![code](${origin}/hello%20world.py)\n`,
      options,
    );
    expect(html).toContain('<pre');
    expect(html).toContain('print');
    expect(html).not.toContain('<img');
    expect(requested).toEqual(['/hello%20world.py']);
  });
});
