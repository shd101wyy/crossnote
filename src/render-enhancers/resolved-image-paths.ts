import type { CheerioAPI } from 'cheerio';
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
  ) => string,
  additionalLinkSchemes: readonly string[] = [],
  /**
   * Whether the page may load the local file an image names, as the page
   * wrote it and as a browser reads it. One it may not is left without its
   * source. A link is left alone whatever it names: following it is the
   * user's own doing. What else takes an address of its own is judged where
   * the page stands last (`untrusted-addresses.ts`).
   */
  mayLoadFile: (src: string) => boolean = () => true,
): Promise<void> {
  const resolve = (src: string) =>
    resolveFilePath(
      src,
      options.useRelativeFilePath,
      options.fileDirectoryPath,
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
    if (imgElement.name === 'img' && !mayLoadFile(src)) {
      img.removeAttr(srcTag);
      return;
    }
    img.attr(srcTag, resolve(src));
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
    const kept = mapSrcsetUrls(srcset, resolve, mayLoadFile);
    if (kept) {
      $element.attr('srcset', kept);
    } else {
      $element.removeAttr('srcset');
    }
  });
}
