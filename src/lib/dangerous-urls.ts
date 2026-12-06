/**
 * URL-scheme rules shared by the server-side HTML sanitizer
 * (`src/markdown-engine/sanitize.ts`) and the WaveDrom data sanitizer
 * (`src/renderers/wavedrom-source.ts`).
 */

/**
 * Whitespace and control characters, wherever they are in an address. They
 * are left out before the scheme is read: a browser leaves out a tab or a
 * newline in the middle of a scheme, and a control character or a space at
 * either end, so that an address written `java<TAB>script:` runs as
 * `javascript:`.
 */
// eslint-disable-next-line no-control-regex -- the control characters are what is matched for
const LEFT_OUT_OF_AN_ADDRESS = /[\u0000-\u0020\s]/g;

/**
 * The address a browser reads in `value`: what it leaves out of it is gone —
 * a tab or a newline in the middle of a scheme, a space at either end.
 */
export function addressAsBrowserReads(value: string): string {
  return value.replace(LEFT_OUT_OF_AN_ADDRESS, '');
}

/**
 * The address as the name of a file: there a backslash is a slash —
 * `..\a.png` is `../a.png` on every platform. A scheme is no path: for one
 * the backslash is a character of its own, and `data:text\html,` is not
 * `data:text/html,`.
 */
export function addressAsAPath(value: string): string {
  return addressAsBrowserReads(value).replace(/\\/g, '/');
}

/** URL schemes that must never survive sanitization. */
const DANGEROUS_URL_PATTERN = /^(javascript|vbscript):|^data:text\/html/i;

/** Attributes whose string values are URLs and must be scheme-checked. */
export const URL_ATTRIBUTES = [
  'href',
  'src',
  'action',
  'formaction',
  'xlink:href',
  // reveal.js loads it in an iframe of its own making
  'data-background-iframe',
  // the image a `video` shows before it is played
  'poster',
];

/**
 * Attributes whose values are several addresses: `srcset`, an image and a
 * descriptor for each candidate of an `img` or a `source`; `imagesrcset`, the
 * same on a `link` that preloads an image; and `ping`, the addresses a browser
 * tells when a link is followed.
 */
const URL_LIST_ATTRIBUTES = ['srcset', 'imagesrcset', 'ping'];

/**
 * What comes between the addresses of a list of addresses: whitespace, and a
 * comma, which ends the descriptor of a candidate of a `srcset` or of an
 * `imagesrcset` and is where the address of the next begins.
 */
const BETWEEN_ADDRESSES = /[\s,]+/;

/** True if a URL value uses a scheme that can execute script. */
export function isDangerousUrl(value: string): boolean {
  return DANGEROUS_URL_PATTERN.test(addressAsBrowserReads(value));
}

/**
 * True if an address in a value of several addresses uses a scheme that can
 * execute script.
 */
function isDangerousUrlList(value: string): boolean {
  return value.split(BETWEEN_ADDRESSES).some(isDangerousUrl);
}

/**
 * True if an attribute has an address that must not survive sanitization: the
 * attribute is one whose values are addresses, and one of them uses a scheme
 * that can execute script.
 */
export function hasDangerousAddress(name: string, value: string): boolean {
  const attributeName = name.toLowerCase();
  if (URL_ATTRIBUTES.includes(attributeName)) {
    return isDangerousUrl(value);
  }
  return (
    URL_LIST_ATTRIBUTES.includes(attributeName) && isDangerousUrlList(value)
  );
}
