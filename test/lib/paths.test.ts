import { symlinkSync, writeFileSync } from 'fs';
import * as path from 'path';
import { isPathInsideDirectory } from '../../src/lib/paths';
import { mkdirSync, track } from '../../src/lib/temp';

describe('isPathInsideDirectory', () => {
  track();

  let directory: string;
  let file: string;
  beforeAll(() => {
    directory = mkdirSync({ prefix: 'xnote-paths-' });
    file = path.join(directory, 'file.md');
    writeFileSync(file, 'x');
  });

  it('a file in the directory is inside', () => {
    expect(isPathInsideDirectory(directory, file)).toBe(true);
    expect(
      isPathInsideDirectory(directory, path.join(directory, 'a/b.md')),
    ).toBe(true);
  });

  it('the directory itself is not: it is not a loadable file', () => {
    expect(isPathInsideDirectory(directory, directory)).toBe(false);
  });

  it('a file above the directory is outside', () => {
    expect(
      isPathInsideDirectory(directory, path.join(directory, '..', 'x.md')),
    ).toBe(false);
  });

  it('a sibling that shares the name of the directory is outside', () => {
    expect(isPathInsideDirectory(directory, `${directory}-evil/file.md`)).toBe(
      false,
    );
  });

  it('a file of the directory whose name begins with two dots is inside', () => {
    expect(
      isPathInsideDirectory(directory, path.join(directory, '..drafts.md')),
    ).toBe(true);
  });

  it('a link in the directory that leads out of it is outside', () => {
    if (process.platform === 'win32') {
      return;
    }
    // The file the link leads to exists: a link to nothing cannot be read.
    writeFileSync(path.join(directory, '..', 'outside.md'), 'x');
    const link = path.join(directory, 'link.md');
    symlinkSync(path.join('..', 'outside.md'), link);

    expect(isPathInsideDirectory(directory, link)).toBe(false);
  });

  it('a link from outside that leads into the directory is inside', () => {
    if (process.platform === 'win32') {
      return;
    }
    const link = path.join(directory, '..', 'link-into.md');
    symlinkSync(file, link);

    expect(isPathInsideDirectory(directory, link)).toBe(true);
  });
});
