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
 * missing files for outside ones. A link whose target is missing stands for
 * that target: it is where a write to it lands. A chain of more than forty
 * links, or one that leads back to itself, is judged by the nearest directory
 * that exists: the system reads no such chain, so nothing is written through
 * it.
 */
export function isPathInsideDirectory(
  parentDirectoryPath: string,
  filePath: string,
): boolean {
  const realpath = (p: string, linksFollowed = 0): string => {
    try {
      // The native one gives a path the case it has on the disk: on macOS a
      // directory reached as `notes` is `Notes`, and the two spellings are
      // one directory.
      return (fs.realpathSync.native ?? fs.realpathSync)(p);
    } catch {
      if (linksFollowed < 40) {
        try {
          if (fs.lstatSync(p).isSymbolicLink()) {
            return realpath(
              path.resolve(path.dirname(p), fs.readlinkSync(p)),
              linksFollowed + 1,
            );
          }
        } catch {
          // Not a link: the path does not exist.
        }
      }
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

/** What the functions below need of a notebook. */
export interface NotebookTrust {
  readonly trusted: boolean;
  readonly notebookPath: { readonly fsPath: string };
}

/**
 * Whether the notebook is one the user does not vouch for and `absolutePath`
 * is a local file outside it: a note of such a notebook names no such file.
 */
export function isOutsideUntrustedNotebook(
  notebook: NotebookTrust,
  absolutePath: string,
): boolean {
  return (
    !notebook.trusted &&
    !isPathInsideDirectory(notebook.notebookPath.fsPath, absolutePath)
  );
}

/** What the page says where a note named such a file, and nothing was done. */
export function untrustedNotebookRefusal(what: string, target: string): string {
  return `${what}: "${target}" is outside this notebook, which is not trusted`;
}

/**
 * A file an export of a note is about to write. A notebook the user does not
 * vouch for names no file outside it, by the path of the note — a link inside
 * the notebook may lead out of it — no more than by its front matter, so this
 * throws the refusal before anything is written.
 */
export function assertExportMayWrite(
  notebook: NotebookTrust,
  absolutePath: string,
): void {
  if (isOutsideUntrustedNotebook(notebook, absolutePath)) {
    throw new Error(untrustedNotebookRefusal('Not exported', absolutePath));
  }
}

/**
 * A directory an export of a note is about to fill, judged by a file it
 * would write in it: the directory of the notebook itself is allowed, as an
 * image folder may be its root.
 */
export function assertExportMayFill(
  notebook: NotebookTrust,
  directoryPath: string,
): void {
  if (isOutsideUntrustedNotebook(notebook, path.join(directoryPath, 'x'))) {
    throw new Error(untrustedNotebookRefusal('Not exported', directoryPath));
  }
}
