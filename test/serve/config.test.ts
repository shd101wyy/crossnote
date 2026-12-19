import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../../src/lib/temp';
import { createNotebooksForDirectories } from '../../src/serve/config';

track();

describe('notebooks made for served directories', () => {
  let directory: string;
  let globalConfigDirectory: string;

  beforeAll(() => {
    directory = mkdirSync('crossnote-serve-config');
    fs.mkdirSync(path.join(directory, '.crossnote'));
    fs.writeFileSync(
      path.join(directory, '.crossnote', 'config.js'),
      '({ enableTypographer: true })',
    );
    fs.writeFileSync(path.join(directory, 'note.md'), '# Note\n');
    globalConfigDirectory = path.join(
      mkdirSync('crossnote-serve-config-global'),
      'crossnote',
    );
  });

  test('a directory is trusted unless the host says otherwise', async () => {
    const { configContexts, notebooks } = await createNotebooksForDirectories(
      [directory],
      { globalConfigDirectory },
    );

    expect(configContexts[0].trusted).toBe(true);
    expect(notebooks[0].trusted).toBe(true);
    expect(notebooks[0].config.enableTypographer).toBe(true);
  });

  test('the config of a directory that is not trusted is not read', async () => {
    const { configContexts, notebooks } = await createNotebooksForDirectories(
      [directory],
      { globalConfigDirectory, trusted: false },
    );

    expect(configContexts[0].trusted).toBe(false);
    expect(notebooks[0].trusted).toBe(false);
    expect(notebooks[0].config.enableTypographer).toBe(false);
  });
});
