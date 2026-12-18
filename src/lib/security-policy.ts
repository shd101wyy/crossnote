/**
 * Preview permissions supplied by the embedding application at notebook creation.
 * Pass trusted host settings directly to `Notebook.init`. The notebook copies
 * and freezes the policy. Recreate the notebook and preview to change it.
 * Frontmatter, `.crossnote` configuration, and `updateConfig` cannot grant permissions.
 *
 * @example
 * ```ts
 * const notebook = await Notebook.init({
 *   notebookPath: '/absolute/path/to/notes',
 *   config: {},
 *   securityPolicy: { additionalLinkSchemes: ['zotero', 'obsidian'] },
 * });
 * ```
 */
export interface SecurityPolicy {
  /**
   * Preserve links with these schemes on HTML anchors in the preview body,
   * outline, and backlinks. The list defaults to empty. Standalone pages
   * from `crossnote serve` and exports, including the wiki, use the default
   * link policy. Image, iframe, form, and SVG URLs follow their own rules.
   *
   * Supply scheme names without a colon. Names are case-insensitive and
   * duplicates are ignored. Invalid names and the reserved schemes —
   * `javascript`, `vbscript`, `data`, `command`, `blob`, `filesystem`,
   * `file`, and every scheme that begins with `vscode` — cause notebook
   * creation to throw `TypeError`.
   *
   * The host must validate the final URI before opening it with a registered
   * handler.
   */
  readonly additionalLinkSchemes?: readonly string[];
}

const RESERVED_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'data',
  'command',
  'blob',
  'filesystem',
  'file',
]);
/**
 * The schemes of VS Code reach the workbench itself: a command, a file of
 * its resources — and `vscode-remote` makes it connect to the host a link
 * names. No other application has a scheme that begins with `vscode`.
 */
const RESERVED_SCHEME_PREFIX = 'vscode';

/** Validate and snapshot a policy so caller mutations cannot change it. */
export function normalizeSecurityPolicy(
  policy: SecurityPolicy = {},
): Required<SecurityPolicy> {
  const schemes = policy.additionalLinkSchemes ?? [];
  if (!Array.isArray(schemes)) {
    throw new TypeError('additionalLinkSchemes must be an array');
  }
  const normalized = Array.from(schemes, (scheme: string) => {
    const name = typeof scheme === 'string' ? scheme.toLowerCase() : '';
    if (
      typeof scheme !== 'string' ||
      scheme !== scheme.trim() ||
      !/^[a-z][a-z0-9+.-]*$/i.test(scheme) ||
      RESERVED_SCHEMES.has(name) ||
      name.startsWith(RESERVED_SCHEME_PREFIX)
    ) {
      throw new TypeError('Invalid or reserved additional link scheme');
    }
    return name;
  });
  return Object.freeze({
    additionalLinkSchemes: Object.freeze([...new Set(normalized)]),
  });
}

/** Match only a literal scheme; URI decoding belongs to the host opener. */
export function isAdditionalLinkUrl(
  value: string,
  schemes: readonly string[] = [],
): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1];
  return !!scheme && schemes.includes(scheme.toLowerCase());
}

/** Both the server and the webview grant the exception only to HTML anchors. */
export function isAdditionalLinkHref(
  localName: string,
  namespace: string | null | undefined,
  href: string,
  schemes: readonly string[],
): boolean {
  return (
    localName === 'a' &&
    namespace === 'http://www.w3.org/1999/xhtml' &&
    isAdditionalLinkUrl(href, schemes)
  );
}
