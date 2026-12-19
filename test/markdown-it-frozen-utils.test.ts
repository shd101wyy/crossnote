import MarkdownIt from 'markdown-it';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Notebook } from '../src/notebook';

/**
 * markdown-it 15.1 freezes `md.utils` — one object for every instance — and
 * 15.0 does not: frozen here first, a notebook opens under either.
 */
describe('a plugin that reads `md.utils.assign`', () => {
  test('opens a notebook while markdown-it freezes its utils', async () => {
    // `markdown-it-emoji` and `markdown-it-html5-embed` merge their options
    // with the helper markdown-it 15 removed. Before, it was written onto
    // `md.utils` itself: `Cannot add property assign, object is not
    // extensible` failed every `Notebook.init` of a fresh install, which
    // gets 15.1 (a lockfile still held 15.0.3, and the suite with it).
    const md = new MarkdownIt();
    Object.freeze(md.utils);

    const notebookPath = fs.mkdtempSync(path.join(os.tmpdir(), 'frozen-'));
    try {
      const notebook = await Notebook.init({
        notebookPath,
        config: { enableEmojiSyntax: true, enableHTML5Embed: true },
      });
      expect(Object.isFrozen(md.utils)).toBe(true);
      expect((md.utils as unknown as Record<string, unknown>).assign).toBe(
        undefined,
      );
      expect(notebook.renderMarkdown('a :smile: b\n')).toBe('<p>a 😄 b</p>\n');
      // The embed plugin ran with its options merged: a video is embedded,
      // with the default size.
      expect(notebook.renderMarkdown('![](video.mp4)\n').trim()).toMatch(
        /^<p><video controls preload="metadata" width="320" height="240">/,
      );
    } finally {
      fs.rmSync(notebookPath, { recursive: true, force: true });
    }
  });
});
