import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Notebook } from '../src/notebook';

// `[[#Heading]]` and `[[^block-id]]` name no file: they lead to the note they
// are written in. They used to resolve to a file named `.md.md`.
describe('a wikilink to the note it is written in', () => {
  let notebookPath: string;
  let notebook: Notebook;

  beforeEach(async () => {
    notebookPath = await fs.mkdtemp(
      path.join(os.tmpdir(), 'crossnote-self-link-'),
    );
    await fs.writeFile(
      path.join(notebookPath, 'note.md'),
      '# Note\n\n## Setup guide\n\ntext ^abc\n',
    );
    await fs.writeFile(
      path.join(notebookPath, 'ref.md'),
      '[[note#Setup guide]] [[#Setup guide]] [[#^abc]] [[^abc]]\n',
    );
    notebook = await Notebook.init({
      notebookPath,
      config: { markdownParser: 'markdown-it' },
    });
    await notebook.refreshNotes({ dir: '.', includeSubdirectories: true });
  });

  afterEach(async () => {
    await fs.rm(notebookPath, { recursive: true, force: true });
  });

  const render = async (file: string, markdown: string) => {
    const { html } = await notebook
      .getNoteMarkdownEngine(file)
      .parseMD(markdown, {
        useRelativeFilePath: false,
        isForPreview: false,
        hideFrontMatter: true,
      });
    return html;
  };

  it('names no file', () => {
    expect(notebook.processWikilink('#Setup guide')).toEqual({
      link: '',
      text: '#Setup guide',
      hash: '#Setup guide',
      blockRef: '',
    });
    expect(notebook.processWikilink('^abc')).toEqual({
      link: '',
      text: '^abc',
      hash: '',
      blockRef: '^abc',
    });
    expect(notebook.processWikilink('#^abc|the block')).toEqual({
      link: '',
      text: 'the block',
      hash: '#',
      blockRef: '^abc',
    });
  });

  it('resolves to the note it is written in', () => {
    expect(notebook.resolveWikilink('', 'sub/note.md')).toBe('sub/note.md');
  });

  it('links to the note itself, not to a file named `.md.md`', async () => {
    const html = await render('ref.md', '[[#Setup guide]] and [[#^abc]]\n');
    expect(html).toMatch(/ref\.md#Setup( guide|%20guide)"/);
    expect(html).toContain('ref.md#^abc');
    expect(html).not.toContain('.md.md');
  });

  it('is no mention of another note', async () => {
    const note = await notebook.getNote('ref.md');
    expect(Object.keys(note?.mentions ?? {})).toEqual(['note.md']);
  });

  it('is said plainly when a part of the note is embedded, not read as a file', async () => {
    const html = await render(
      'ref.md',
      'a ![[#^abc]] b\n\n![[#Setup guide]]\n\n![[note#Setup guide]]\n',
    );
    const refusal = 'A part of the note it is written in is not embedded';
    expect(html.split(refusal).length - 1).toBe(2);
    expect(html).toContain('![[#^abc]]');
    expect(html).toContain('![[#Setup guide]]');
    expect(html).not.toContain('ENOENT');
    // A part of another note is embedded as before.
    expect(html).toMatch(/<h2 id="setup-guide">/);
  });

  // The transformer keeps the alias of an inline embed as its text: the
  // refusal used to be shown with the alias in place of the target.
  it('names what is written when a part of the note is embedded in a line, an alias included', async () => {
    const html = await render(
      'ref.md',
      'a ![[#Setup guide|the heading]] b\n\na ![[#^abc|the block]] b\n',
    );
    expect(html.split('names no file').length - 1).toBe(2);
    expect(html).toContain('![[#Setup guide|the heading]]');
    expect(html).toContain('![[#^abc|the block]]');
    expect(html).not.toContain('![[the heading]]');
    expect(html).not.toContain('![[the block^abc]]');
  });

  it('resolves to no file when no note is being rendered', () => {
    expect(notebook.resolveWikilink('', '')).toBe('');
  });

  // A note can write the element the transformer writes: its value is taken
  // as it is when it is not percent-encoded. The decoding used to throw, and
  // the rendering of the whole note failed.
  it('does not fail the note for an embed element whose value is not encoded', async () => {
    const html = await render(
      'ref.md',
      '<wikilink-embed class="wikilink-embed" data-wikilink-embed-path="%E0%A4%A.md"></wikilink-embed>\n',
    );
    expect(html).toContain('wikilink-embed-error');
    expect(html).toContain('%E0%A4%A.md');
  });
});
