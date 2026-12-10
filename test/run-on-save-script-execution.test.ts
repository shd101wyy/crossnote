import * as fs from 'fs';
import * as path from 'path';
import { load } from 'cheerio';
import { CodeChunkData } from '../src/code-chunk/code-chunk-data';
import { mkdirSync, track } from '../src/lib/temp';
import { MarkdownEngine } from '../src/markdown-engine';
import { Notebook } from '../src/notebook';

/**
 * A save of a note with a `run_on_save` chunk used to leave that chunk
 * showing "running..." whenever `enableScriptExecution` was off (the
 * default): `runCodeChunk` set `running` and then returned from inside
 * the `try`, so the flag was never cleared (crossnote#689).
 */

track();

const CHUNK = [
  '```javascript {cmd="node.vm" run_on_save=true id="x"}',
  'function () {',
  '  return "done";',
  '}',
  '```',
  '',
].join('\n');

async function parseOnSave(enableScriptExecution: boolean) {
  const tmpDir = mkdirSync({ prefix: 'xnote-run-on-save-' });
  const filePath = path.join(tmpDir, 'note.md');
  fs.writeFileSync(filePath, CHUNK);
  const notebook = await Notebook.init({
    notebookPath: tmpDir,
    config: {
      markdownParser: 'markdown-it',
      markdownYoBinaryPath: '',
      enableScriptExecution,
    },
  });
  const engine = new MarkdownEngine({ notebook, filePath });
  const { html } = await engine.parseMD(CHUNK, {
    isForPreview: true,
    triggeredBySave: true,
    useRelativeFilePath: false,
    hideFrontMatter: false,
  });
  return { engine, html };
}

function chunkOf(engine: MarkdownEngine): CodeChunkData | undefined {
  return (
    engine as unknown as { codeChunksData: { [id: string]: CodeChunkData } }
  ).codeChunksData['x'];
}

describe('a run_on_save chunk when script execution is off', () => {
  test('is not left running after the save-triggered parse', async () => {
    const { engine, html } = await parseOnSave(false);
    const chunk = chunkOf(engine);

    expect(chunk?.running).toBe(false);
    expect(load(html)('.code-chunk[data-id="x"]').hasClass('running')).toBe(
      false,
    );
  });

  test('still runs when script execution is on', async () => {
    const { engine, html } = await parseOnSave(true);
    const $ = load(html);

    expect(chunkOf(engine)?.running).toBe(false);
    expect($('.code-chunk[data-id="x"]').hasClass('running')).toBe(false);
    expect($('.code-chunk[data-id="x"] .output-div').text()).toContain('done');
  });
});
