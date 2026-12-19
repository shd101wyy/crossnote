import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Notebook } from '../src/notebook';

const OPTIONS = {
  useRelativeFilePath: false,
  isForPreview: true,
  hideFrontMatter: true,
} as const;

const FIRST = [
  '```javascript {cmd="node" modify_source=true id="first"}',
  "process.stdout.write('one')",
  '```',
].join('\n');
const SECOND = [
  '```javascript {cmd="node" modify_source=true id="second"}',
  "process.stdout.write('two')",
  '```',
].join('\n');
const OUTPUT = [
  '<!-- code_chunk_output -->',
  '',
  'one',
  '',
  '<!-- /code_chunk_output -->',
].join('\n');

describe('the output of a code chunk written into the note', () => {
  let notebookPath: string;
  let notebook: Notebook;
  let file: string;

  beforeEach(async () => {
    notebookPath = await fs.mkdtemp(
      path.join(os.tmpdir(), 'crossnote-modify-source-'),
    );
    file = path.join(notebookPath, 'note.md');
    notebook = await Notebook.init({
      notebookPath,
      config: { markdownParser: 'markdown-it', enableScriptExecution: true },
    });
  });

  afterEach(async () => {
    await fs.rm(notebookPath, { recursive: true, force: true });
  });

  /** The note after the chunk `id` of it has run. */
  const run = async (markdown: string, id: string): Promise<string> => {
    await fs.writeFile(file, markdown);
    const engine = notebook.getNoteMarkdownEngine('note.md');
    await engine.parseMD(markdown, OPTIONS);
    await engine.runCodeChunk(id);
    return fs.readFile(file, 'utf-8');
  };

  test('is written after its chunk', async () => {
    const markdown = `${FIRST}\n\n${SECOND}\n`;
    expect(await run(markdown, 'first')).toBe(
      `${FIRST}\n\n${OUTPUT}\n\n\n${SECOND}\n`,
    );
  });

  test('after its chunk where a lone CR ends the line before the chunk', async () => {
    expect(await run(`intro\r${FIRST}\n\n${SECOND}\n`, 'first')).toBe(
      `intro\r${FIRST}\n\n${OUTPUT}\n\n\n${SECOND}\n`,
    );
  });

  test('and the line breaks of the note stay as they were written', async () => {
    const crlf = (text: string) => text.replace(/\n/g, '\r\n');
    expect(await run(crlf(`${FIRST}\n\n${SECOND}\n`), 'first')).toBe(
      `${crlf(FIRST)}\r\n\n${OUTPUT}\n\n\r\n${crlf(SECOND)}\r\n`,
    );
  });

  test('takes the place of the output before it', async () => {
    const before = await run(`${FIRST}\n\n${SECOND}\n`, 'first');
    const changed = before.replace("write('one')", "write('1')");
    expect(await run(changed, 'first')).toBe(
      changed.replace('\none\n', '\n1\n'),
    );
  });

  test('is not written again when it is what the note has', async () => {
    await fs.writeFile(file, await run(`${FIRST}\n\n${SECOND}\n`, 'first'));
    const mtime = (await fs.stat(file)).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const engine = notebook.getNoteMarkdownEngine('note.md');
    await engine.parseMD(await fs.readFile(file, 'utf-8'), OPTIONS);
    await engine.runCodeChunk('first');
    expect((await fs.stat(file)).mtimeMs).toBe(mtime);
  });
});
