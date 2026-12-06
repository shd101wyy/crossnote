import type { CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import { isAdditionalLinkHref } from '../lib/security-policy';
import { MarkdownEngineRenderOption } from '../markdown-engine';

/**
 * The attributes an element loads by itself, besides those of an image: the
 * document of an iframe, a video, the image a video shows before it is
 * played, a stylesheet, an image of an SVG.
 */
const LOADING_ATTRIBUTES = ['src', 'poster', 'href', 'xlink:href', 'data'];

/** The `mayLoadFile` of a page nothing is refused to. */
const NOTHING_REFUSED = () => true;

/** An address in the text of a style. */
const URL_OF_A_STYLE = /\burl\(\s*(['"]?)(.*?)\1\s*\)/gi;

/**
 * What takes an address in a style by a bare word, not as the `url()` it is
 * written in: the stylesheet an `@import` names, and an image that
 * `image-set(…)`, `image(…)`, `cross-fade(…)` or `src(…)` takes.
 */
const ADDRESS_BY_A_WORD =
  /@import|\b(?:image-set|-webkit-image-set|cross-fade|image|src)\(/i;

/**
 * The CSS as a browser reads it: `\66` and `\(` are the characters they
 * write — `\75rl(\2e \2e /a.png)` is `url(../a.png)` — and a comment is
 * nothing.
 */
function cssAsBrowserReads(css: string): string {
  return css
    .replace(
      /\\([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\r\f ])?/g,
      (escape: string, hex: string) => {
        const code = parseInt(hex, 16);
        return code > 0x10ffff ? escape : String.fromCodePoint(code);
      },
    )
    .replace(/\\([^\n])/g, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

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
   * Whether the page may load the local file an address names, as the page
   * wrote it and as a browser reads it. An image it may not is left without
   * its source, and so is whatever else in the page takes an address of its
   * own, and a style that names one. A link is left alone whatever it names:
   * following it is the user's own doing. Left out, nothing is refused: a
   * notebook the user vouches for shows any file.
   */
  mayLoadFile: (src: string) => boolean = NOTHING_REFUSED,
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

  if (mayLoadFile === NOTHING_REFUSED) {
    return;
  }

  // What else takes an address of its own is held to what an image is: a
  // notebook that is not trusted gives none of them a file from outside it.
  // A link keeps its own, as above.
  // A `:` is escaped in an attribute selector.
  $(
    LOADING_ATTRIBUTES.map((name) => `[${name.replace(':', '\\:')}]`).join(
      ', ',
    ),
  ).each((_, element) => {
    if (!('attribs' in element)) {
      return;
    }
    if (element.name === 'a' || element.name === 'area') {
      return;
    }
    const $element = $(element);
    for (const name of LOADING_ATTRIBUTES) {
      const value = element.attribs[name];
      if (value !== undefined && !mayLoadFile(value)) {
        $element.removeAttr(name);
      }
    }
  });

  // What a link preloads is several images, as a srcset: left as written
  // unless one is refused.
  $('link[imagesrcset]').each((_, element: Element) => {
    const images = element.attribs['imagesrcset'];
    if (
      mapSrcsetUrls(images, (url) => url, mayLoadFile) !==
      mapSrcsetUrls(images, (url) => url)
    ) {
      $(element).removeAttr('imagesrcset');
    }
  });

  /**
   * Whether a style names a local file the notebook may not show. Every
   * `url(…)` is read as the address it is; where a style takes an address by
   * a bare word — the stylesheet of an `@import`, an image of an
   * `image-set(…)` — every word of it is taken for one. A `file:` address
   * left in a form that is not read here, and an address read from an
   * attribute, are refused whatever they are.
   */
  const refused = (css: string): boolean => {
    let namesOne = false;
    const judge = (address: string) => {
      // Nothing is named by an empty word.
      if (address.trim()) {
        namesOne ||= !mayLoadFile(address.trim());
      }
    };
    const rest = cssAsBrowserReads(css).replace(
      URL_OF_A_STYLE,
      (_url, _quote, address: string) => {
        judge(address);
        return '';
      },
    );
    if (ADDRESS_BY_A_WORD.test(rest)) {
      for (const word of rest.split(/[\s,;"'()]+/)) {
        judge(word);
      }
    }
    return namesOne || /attr\([^)]*\burl\b|file:/i.test(rest);
  };
  // A style that names one is taken out whole: which of its declarations
  // would bring the file into the page is not told here.
  $('[style]').each((_, element: Element) => {
    if (refused(element.attribs['style'])) {
      $(element).removeAttr('style');
    }
  });
  $('style').each((_, element: Element) => {
    if (refused($(element).text())) {
      $(element).remove();
    }
  });
}
