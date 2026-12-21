import * as path from 'path';

/**
 * Format the paths of the links and images of a markdown text: the ones of
 * a file of `fileDirectoryPath` that are relative are made paths from the
 * root of the project (`/a/b.png`), or — `useRelativeFilePath` — paths from
 * `fileDirectoryPath` stay as they are and the ones from the root of the
 * project are made relative to it. An address of the web is left alone.
 *
 * The links and images are found line by line, outside fenced code blocks,
 * in `![](...)`, `[](...)` and the `src` and `href` of an `img`, `a` or
 * `iframe` tag.
 *
 * It is run over a markdown text that is written out — the markdown export
 * — or read by pandoc, which resolves a path from where it runs; and, by the
 * transformer, over the lines of a markdown file that is imported into such
 * a text, from the directory of that file, before they are inlined
 * (`markdown-engine/transformer.ts`): a path from the root of the project is
 * resolved the same from either file.
 *
 * `protocolsWhiteListRegExp` tells an address of the web; without one every
 * path is a file's.
 */
export function processPaths(
  text: string,
  fileDirectoryPath: string,
  projectDirectoryPath: string,
  useRelativeFilePath: boolean,
  protocolsWhiteListRegExp: RegExp | null,
): string {
  function resolvePath(src: string) {
    if (protocolsWhiteListRegExp && src.match(protocolsWhiteListRegExp)) {
      // do nothing
    } else if (useRelativeFilePath) {
      if (src.startsWith('/')) {
        src = path.relative(
          fileDirectoryPath,
          path.resolve(projectDirectoryPath, '.' + src),
        );
      }
    } else {
      if (!src.startsWith('/')) {
        // ./test.png or test.png
        src =
          '/' +
          path.relative(
            projectDirectoryPath,
            path.resolve(fileDirectoryPath, src),
          );
      }
    }
    return src.replace(/\\/g, '/'); // https://github.com/shd101wyy/vscode-markdown-preview-enhanced/issues/17
  }

  let inBlock = false;
  let lines = text.split('\n');
  lines = lines.map((line) => {
    if (line.match(/^\s*```/)) {
      inBlock = !inBlock;
      return line;
    } else if (inBlock) {
      return line;
    } else {
      // replace path in ![](...) and []()
      let r = /(!?\[.*?]\()([^)|^'|^"]*)(.*?\))/gi;
      line = line.replace(r, (whole, a, b, c) => {
        if (b[0] === '<') {
          b = b.slice(1, b.length - 1);
          return a + '<' + resolvePath(b.trim()) + '> ' + c;
        } else {
          return a + resolvePath(b.trim()) + ' ' + c;
        }
      });

      // replace path in tag
      r = /(<[img|a|iframe].*?[src|href]=['"])(.+?)(['"].*?>)/gi;
      line = line.replace(r, (whole, a, b, c) => {
        return a + resolvePath(b) + c;
      });
      return line;
    }
  });

  return lines.join('\n');
}
