import { mkdirSync as makeDirectory, symlinkSync, writeFileSync } from 'fs';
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

  // A link to a file that is not there yet cannot be read, but a write to it
  // lands where it points.
  it('a link in the directory to a file that is not there yet is outside', () => {
    if (process.platform === 'win32') {
      return;
    }
    const link = path.join(directory, 'dangling.md');
    symlinkSync(path.join('..', 'not-yet.md'), link);

    expect(isPathInsideDirectory(directory, link)).toBe(false);
  });

  it('a file under a link in the directory to a directory that is not there yet is outside', () => {
    if (process.platform === 'win32') {
      return;
    }
    const link = path.join(directory, 'dangling-dir');
    symlinkSync(path.join('..', 'not-yet-dir'), link);

    expect(isPathInsideDirectory(directory, path.join(link, 'file.md'))).toBe(
      false,
    );
  });

  it('a link in the directory to a file of its own that is not there yet is inside', () => {
    if (process.platform === 'win32') {
      return;
    }
    const link = path.join(directory, 'own-dangling.md');
    symlinkSync('not-yet-own.md', link);

    expect(isPathInsideDirectory(directory, link)).toBe(true);
  });

  it('two links that lead to each other are judged where they stand', () => {
    if (process.platform === 'win32') {
      return;
    }
    const first = path.join(directory, 'each-other-a.md');
    const second = path.join(directory, 'each-other-b.md');
    symlinkSync('each-other-b.md', first);
    symlinkSync('each-other-a.md', second);

    expect(isPathInsideDirectory(directory, first)).toBe(true);
  });

  // Whether the disk tells `notebook` from `NoteBook`: macOS and Windows do
  // not, Linux does.
  const caseInsensitive = (() => {
    const probe = mkdirSync({ prefix: 'xnote-case-' });
    try {
      makeDirectory(path.join(probe, 'k'));
      makeDirectory(path.join(probe, 'K'));
      return false;
    } catch {
      return true;
    }
  })();
  const onADiskThatIgnoresCase = caseInsensitive ? it : it.skip;

  onADiskThatIgnoresCase(
    'a directory reached in another case is the same one',
    () => {
      const parent = mkdirSync({ prefix: 'xnote-case-' });
      makeDirectory(path.join(parent, 'NoteBook'));
      writeFileSync(path.join(parent, 'NoteBook', 'a.md'), 'x');
      const spelled = path.join(parent, 'notebook');

      expect(
        isPathInsideDirectory(spelled, path.join(parent, 'NoteBook', 'a.md')),
      ).toBe(true);
      expect(
        isPathInsideDirectory(spelled, path.join(spelled, 'note.html')),
      ).toBe(true);
      expect(
        isPathInsideDirectory(parent, path.join(spelled, 'note.html')),
      ).toBe(true);
    },
  );
});
