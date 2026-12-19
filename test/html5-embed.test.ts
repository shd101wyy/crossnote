import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Notebook } from '../src/notebook/index';

/**
 * `enableHTML5Embed` loads `markdown-it-html5-embed`, a plugin of 2018 that
 * is not published for markdown-it 15 and reads one helper 15 removed. It has
 * to load all the same, and leave an image and a link as they are.
 */
describe('HTML5 embed', () => {
  let tmp: string;
  let notebook: Notebook;

  const render = (markdown: string): string =>
    notebook.md.render(markdown).trim();

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'html5-embed-'));
    notebook = await Notebook.init({
      notebookPath: tmp,
      config: { markdownParser: 'markdown-it', enableHTML5Embed: true },
    });
  });

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('the option loads, and leaves an image and a link as they are', () => {
    expect(render('![alt](a.png)')).toBe(
      '<p data-source-line="1"><img src="a.png" alt="alt"></p>',
    );
    expect(render('[title](a.mp3)')).toBe(
      '<p data-source-line="1"><a href="a.mp3">title</a></p>',
    );
  });

  // The sizes the VS Code extension always gave its players are the default
  // of crossnote itself now, so that a host that is not the extension shows
  // the same page.
  test('a player has the default width and height', () => {
    expect(render('![](v.mp4)')).toContain(
      '<video controls preload="metadata" width="320" height="240"',
    );
    expect(render('![](a.mp3)')).toContain(
      '<audio controls preload="metadata" width="320"',
    );
  });

  test('with the link syntax on, a plain image keeps its alt text', async () => {
    const linkSyntax = await Notebook.init({
      notebookPath: tmp,
      config: {
        markdownParser: 'markdown-it',
        enableHTML5Embed: true,
        HTML5EmbedUseLinkSyntax: true,
      },
    });

    // The plugin shares one fallback renderer between its two overrides:
    // applied for both syntaxes at once, it rendered every image that is not
    // a video with an empty alt.
    expect(linkSyntax.md.render('![alt](a.png)').trim()).toBe(
      '<p data-source-line="1"><img src="a.png" alt="alt"></p>',
    );
    // Each syntax still embeds.
    expect(linkSyntax.md.render('![](v.mp4)')).toContain('<video');
    expect(linkSyntax.md.render('[clip](a.mp3)')).toContain('<audio');
  });

  test('with the link syntax on, a media link the plugin throws on stays a link', async () => {
    const linkSyntax = await Notebook.init({
      notebookPath: tmp,
      config: {
        markdownParser: 'markdown-it',
        enableHTML5Embed: true,
        HTML5EmbedUseLinkSyntax: true,
      },
    });

    // The plugin's clearTokens walks from a media link to the end of the
    // paragraph and throws on anything but a text token and the link's
    // close, so emphasis in the link, or an image after it, failed the
    // whole render (markdown-it-html5-embed 1.0.0).
    expect(linkSyntax.md.render('[**bold** clip](a.mp3)')).toBe(
      '<p data-source-line="1"><a href="a.mp3"><strong>bold</strong> clip</a></p>\n',
    );
    expect(linkSyntax.md.render('[clip](a.mp3) ![alt](a.png)')).toBe(
      '<p data-source-line="1"><a href="a.mp3">clip</a> <img src="a.png" alt="alt"></p>\n',
    );

    // A media link that clearTokens gets through still embeds; the one
    // before it does not.
    expect(linkSyntax.md.render('[a](a.mp3) [b](a.mp3)')).toBe(
      '<p data-source-line="1"><a href="a.mp3">a</a> <audio controls preload="metadata" width="320">\n' +
        '<source type="audio/mpeg" src="a.mp3"></source>\n' +
        'Your browser does not support playing HTML5 audio. You can <a href="a.mp3" download>download a copy of the audio file</a> instead.\n' +
        'Here is a description of the content: b\n' +
        '</audio></p>\n',
    );

    // A link that is not media goes through the plugin's own fallback.
    expect(linkSyntax.md.render('[text](page.md)')).toBe(
      '<p data-source-line="1"><a href="page.md">text</a></p>\n',
    );
  });
});
