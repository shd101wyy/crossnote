import * as fs from 'fs';
import * as path from 'path';

/**
 * Whether an absolute filesystem path stays inside `parentDirectoryPath`.
 * Symlinks are resolved on both sides, so a link inside a directory
 * cannot pull in a file from outside it. The parent directory itself
 * doesn't count — it is a directory, not a loadable file.
 *
 * A path that does not exist is judged by its nearest directory that does,
 * resolved: the two sides have to be compared as written for the same disk,
 * or a directory reached through a link (`/tmp` on macOS) would take its own
 * missing files for outside ones.
 */
export function isPathInsideDirectory(
  parentDirectoryPath: string,
  filePath: string,
): boolean {
  const realpath = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      const parent = path.dirname(p);
      return parent === p ? p : path.join(realpath(parent), path.basename(p));
    }
  };
  const relative = path.relative(
    realpath(parentDirectoryPath),
    realpath(filePath),
  );
  // `..` alone is the parent; a file of the parent may be named `..drafts.md`.
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}
