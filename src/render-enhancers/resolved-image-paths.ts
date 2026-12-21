import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { isAdditionalLinkHref } from '../lib/security-policy';
import { MarkdownEngineRenderOption } from '../markdown-engine';

/**
 * Apply `mapUrl` to every image candidate URL in a `srcset` value, keeping
 * each candidate's width/density descriptor (`480w`, `2x`) as it was. A
 * candidate that `keepUrl` refuses is left out.
 *
 * Follows the candidate splitting of the HTML srcset parser: a URL is a run of
 * non-whitespace, so commas inside it (`data:` URLs) are kept, and trailing
 * commas end the candidate. Descriptors run up to the next comma.
 */
export function mapSrcsetUrls(
  srcset: string,
  mapUrl: (url: string) => string,
  keepUrl: (url: string) => boolean = () => true,
): string {
  const candidates: string[] = [];
  let i = 0;
  while (i < srcset.length) {
    // Skip the whitespace and commas between candidates.
    while (i < srcset.length && /[\s,]/.test(srcset[i])) {
      i++;
    }
    if (i >= srcset.length) {
      break;
    }
    let j = i;
    while (j < srcset.length && !/\s/.test(srcset[j])) {
      j++;
    }
    let url = srcset.slice(i, j);
    let descriptor = '';
    if (/,$/.test(url)) {
      url = url.replace(/,+$/, '');
    } else {
      const comma = srcset.indexOf(',', j);
      const end = comma === -1 ? srcset.length : comma;
      descriptor = srcset.slice(j, end).trim();
      j = end;
    }
    i = j;
    if (!keepUrl(url)) {
      continue;
    }
    const mapped = mapUrl(url);
    candidates.push(descriptor ? `${mapped} ${descriptor}` : mapped);
  }
  return candidates.join(', ');
}

/**
 * Whether a comment of the page is a marker of an imported file
 * (`importStartMarker`): one that opens a file adds its directory to `open`,
 * one that closes a file takes the last off it. A comment of another kind —
 * written in a note, or one whose directory does not decode — is left alone
 * and `open` is as it was.
 */
function readImportMarker(
  data: string,
  start: string,
  end: string,
  open: string[],
): boolean {
  if (data === end) {
    open.pop();
    return true;
  }
  if (!data.startsWith(start)) {
    return false;
  }
  try {
    open.push(decodeURIComponent(data.slice(start.length)));
  } catch {
    return false;
  }
  return true;
}

/**
 * Take the markers of the files the page imports out of it and tell, for
 * each element that is left, the directory of the file its address is written
 * in where that is not the page: the file an import brought it from. An
 * element of the page itself is not told.
 *
 * The markers stand in the page in the order of the documents they hold —
 * the pair of a file imported into an imported file is inside the pair of
 * that file — so the directory in effect is the last one opened. It is read
 * in the order of the page whatever nests whatever: a file that opens an
 * element and never closes it holds the rest of the page in the page's
 * reading, but not in this one.
 *
 * `importMarkerToken` is the token of the rendering (`importStartMarker`).
 */
export function importedFileDirectories(
  $: CheerioAPI,
  importMarkerToken: string,
): (element: AnyNode) => string | undefined {
  const start = `crossnote-import:${importMarkerToken}:`;
  const end = `crossnote-import-end:${importMarkerToken}`;
  const directories = new Map<AnyNode, string>();
  const open: string[] = [];
  const visit = (node: AnyNode): void => {
    if (node.type === 'comment') {
      if (readImportMarker(node.data, start, end, open)) {
        // The line break a parser writes after the block of the marker goes
        // with it: the page is then the page it was before there were
        // markers, which took no room.
        const lineBreak = node.next;
        if (lineBreak?.type === 'text' && lineBreak.data.trim() === '') {
          $(lineBreak).remove();
        }
        $(node).remove();
      }
      return;
    }
    const directory = open[open.length - 1];
    if (directory !== undefined) {
      directories.set(node, directory);
    }
    // A copy: a marker is taken out of the children it is met among.
    for (const child of 'children' in node ? [...node.children] : []) {
      if (child.parent === node) {
        visit(child);
      }
    }
  };
  visit($.root()[0]);
  return (element) => directories.get(element);
}

/**
 * This function resolves image paths
 * @param $ cheerio object that we will analyze
 * @return cheerio object
 */
export default async function enhance(
  $: CheerioAPI,
  options: MarkdownEngineRenderOption,
  resolveFilePath: (
    path: string,
    useRelativeFilePath: boolean,
    fileDirectoryPath?: string,
    /** The directory of the file the address is written in, when that is not the page. */
    writtenIn?: string,
  ) => string,
  additionalLinkSchemes: readonly string[] = [],
  /**
   * Whether the page may load the local file an image names, as the page
   * wrote it and as a browser reads it. One it may not is left without its
   * source. A link is left alone whatever it names: following it is the
   * user's own doing. What else takes an address of its own is judged where
   * the page stands last (`untrusted-addresses.ts`).
   *
   * `directory` is the directory the address is written in: the page's, or
   * that of the file an import brought the image from. The file is judged
   * where it is resolved.
   */
  mayLoadFile: (src: string, directory?: string) => boolean = () => true,
  /** The token of the rendering, which the markers of its imported files carry. */
  importMarkerToken: string,
): Promise<void> {
  // What an imported file names is resolved from the directory of that file,
  // not from the directory of the page; the markers that tell it are taken
  // out here.
  const writtenIn = importedFileDirectories($, importMarkerToken);
  const resolve = (src: string, element: AnyNode) =>
    resolveFilePath(
      src,
      options.useRelativeFilePath,
      options.fileDirectoryPath,
      writtenIn(element),
    );

  // resolve image paths
  $('img, a').each((i, imgElement) => {
    let srcTag = 'src';
    if (imgElement.name === 'a') {
      srcTag = 'href';
    }

    const img = $(imgElement);
    const src = img.attr(srcTag);
    if (!src) {
      return;
    }

    // Preserve host-approved preview links without widening resource schemes.
    if (
      isAdditionalLinkHref(
        imgElement.name,
        imgElement.namespace,
        src,
        additionalLinkSchemes,
      )
    ) {
      return;
    }
    if (imgElement.name === 'img' && !mayLoadFile(src, writtenIn(imgElement))) {
      img.removeAttr(srcTag);
      return;
    }
    img.attr(srcTag, resolve(src, imgElement));
  });

  // Resolve responsive and theme-dependent image candidates too, e.g. GitHub's
  // `<picture><source media="(prefers-color-scheme: dark)" srcset="…">`.
  // Left relative, they resolve against the preview document, which inside a
  // VS Code webview is `vscode-webview://<uuid>/`, so the image never loads.
  $('img[srcset], source[srcset]').each((i, element) => {
    const $element = $(element);
    const srcset = $element.attr('srcset');
    if (!srcset) {
      return;
    }
    const kept = mapSrcsetUrls(
      srcset,
      (url) => resolve(url, element),
      (url) => mayLoadFile(url, writtenIn(element)),
    );
    if (kept) {
      $element.attr('srcset', kept);
    } else {
      $element.removeAttr('srcset');
    }
  });

  // The source of a player and the poster of a video are left as the page
  // wrote them: a browser resolves them against the page, whose address is
  // the note's — in a VS Code webview by a `<base>` of the note —, so from
  // the directory of the page. What an imported file names so is resolved
  // from the directory of that file here, as its images and links are; what
  // the page itself names is left as it is.
  const resolveWhereImported = (selector: string, attribute: string) =>
    $(selector).each((_, element) => {
      const address = $(element).attr(attribute);
      if (address && writtenIn(element) !== undefined) {
        $(element).attr(attribute, resolve(address, element));
      }
    });
  resolveWhereImported(
    'video[src], audio[src], source[src], track[src]',
    'src',
  );
  resolveWhereImported('video[poster]', 'poster');
}
