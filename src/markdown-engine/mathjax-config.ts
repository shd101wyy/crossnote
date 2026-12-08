/**
 * Helpers for emitting the client-side MathJax configuration.
 *
 * Kept in a dependency-free module so it can be unit-tested (jest) and
 * exercised in a real browser (Playwright) without pulling in the whole
 * markdown engine.
 */
import { jsonForScript } from '../lib/json-for-script';

// a11y document options that MathJax 4's combined component resets to their
// defaults during startup. The `startup.ready` hook below re-applies whichever
// of these the user configured onto the live MathDocument.
const A11Y_OPTION_KEYS = [
  'enableEnrichment',
  'enableSpeech',
  'enableBraille',
  'enableComplexity',
  'enableExplorer',
  'enableAssistiveMml',
  'enableMenu',
];

/**
 * Build the inline `window.MathJax = (...)` configuration script.
 *
 * Besides serializing the config, this wraps `startup.ready` so the a11y
 * toggles in `mathjaxConfig.options` (most importantly `enableEnrichment`) are
 * actually honored. MathJax 4's combined `tex-mml-chtml` component resets these
 * flags to their defaults while augmenting the MathDocument at startup, so
 * setting them in the config block alone has no effect — the only reliable
 * place to apply them is on the live document *after* it is built. Disabling
 * enrichment removes the speech-rule-engine work that otherwise dominates every
 * typeset and makes formula-heavy previews slow to refresh
 * (shd101wyy/vscode-markdown-preview-enhanced#2312).
 */
export function buildMathJaxConfigScript(
  mathJaxConfig: Record<string, unknown>,
): string {
  return `window.MathJax = (${jsonForScript(mathJaxConfig)});
(function () {
  var cfg = window.MathJax;
  cfg.startup = cfg.startup || {};
  // Capture any user-supplied ready hook now; MathJax replaces window.MathJax
  // with its live API during startup, so inside the hook we must reach for the
  // *current* window.MathJax.startup (which has defaultReady/document), not the
  // captured config object.
  var userReady = cfg.startup.ready;
  cfg.startup.ready = function () {
    var startup = window.MathJax.startup;
    if (typeof userReady === 'function') {
      userReady();
    } else {
      startup.defaultReady();
    }
    var doc = startup.document;
    var wanted =
      (window.MathJax.config && window.MathJax.config.options) || {};
    if (doc && doc.options) {
      var keys = ${JSON.stringify(A11Y_OPTION_KEYS)};
      for (var i = 0; i < keys.length; i++) {
        if (Object.prototype.hasOwnProperty.call(wanted, keys[i])) {
          doc.options[keys[i]] = wanted[keys[i]];
        }
      }
    }
  };
})();`;
}

/**
 * The configuration MathJax is given for a note: that of the notebook, with
 * the math delimiters, and told to leave the sources of diagrams alone.
 *
 * MathJax typesets the page before the diagrams are drawn, and the source of
 * a diagram is text in the page until then: MathJax takes what stands
 * between two `$` of it for a formula. The diagram is then drawn from a
 * source that is no longer the one written, and a `$$…$$` a mermaid label
 * holds never reaches mermaid's own math. So it leaves alone the elements a
 * mermaid or a pele diagram is drawn from, and those an interactive vega
 * diagram is read from. (MathJax leaves `pre` and `code` alone by itself.)
 *
 * The classes it leaves alone are named in the options of the document
 * (`options.ignoreHtmlClass`) — not in those of the tex input — as one
 * pattern of alternatives. Whatever the configuration names, as a pattern or
 * as a list, is kept; what is named replaces MathJax's own `mathjax_ignore`,
 * which stays when nothing is named.
 */
export function mathJaxConfigOf(
  mathJaxConfig: Record<string, unknown>,
  config: { mathInlineDelimiters: string[][]; mathBlockDelimiters: string[][] },
): Record<string, unknown> {
  const options = mathJaxConfig['options'] as
    | Record<string, unknown>
    | undefined;
  const ignored = options?.['ignoreHtmlClass'];
  const named = (Array.isArray(ignored) ? ignored : [ignored]).filter(Boolean);
  return {
    ...mathJaxConfig,
    tex: {
      ...(mathJaxConfig['tex'] as Record<string, unknown> | undefined),
      inlineMath: config.mathInlineDelimiters,
      displayMath: config.mathBlockDelimiters,
    },
    options: {
      ...options,
      // One pattern of alternatives, with MathJax's own class unless the
      // configuration names others.
      ignoreHtmlClass: [
        ...(named.length > 0 ? named : ['mathjax_ignore']),
        'mermaid',
        'pele',
        'vega',
        'vega-lite',
      ].join('|'),
    },
  };
}

/**
 * The sections of the configuration of MathJax that choose how math is
 * drawn. The others are of packages of its own (`loader`), of a font
 * package, or of an extension — none of which a `config.js` loads.
 */
const MATHJAX_SECTIONS = new Set([
  'tex',
  'mml',
  'options',
  'startup',
  'ui',
  'menuSettings',
  'menusettings',
  'output',
  'svg',
  'chtml',
  'cjk',
  'a11y',
  'sre',
]);

/**
 * The keys that say where MathJax gets something from. It loads its
 * components — extensions, fonts, the speech engine — from where its
 * configuration says: `loader` holds the places, `load`, `packages` and
 * `bases` name components, `font`, `fontData` and `fontExtensions` a font
 * package, and `fontPath`, `fontURL` and `dynamicPrefix` directories; and a
 * component whose name carries no `[prefix]` is a URL as it is written.
 */
const MATHJAX_KEYS_OF_A_SOURCE = new Set([
  'loader',
  'paths',
  'source',
  'load',
  'load_delayed',
  'packages',
  'bases',
  'font',
  'fontData',
  'fontExtensions',
  'fontPath',
  'fontURL',
  'dynamicPrefix',
]);

/** Sections whose top-level `font` / `fontExtensions` select an output font. */
const MATHJAX_FONT_SECTIONS = new Set(['output', 'chtml', 'svg']);

/**
 * Official MathJax 4 fonts published under the `@mathjax` scope.
 * With `loader` and `fontPath` stripped, MathJax resolves each bare name
 * strictly under its built-in `@mathjax/<name>-font` CDN path.
 */
const MATHJAX_OFFICIAL_FONTS = new Set([
  'mathjax-newcm',
  'mathjax-asana',
  'mathjax-bonum',
  'mathjax-dejavu',
  'mathjax-fira',
  'mathjax-modern',
  'mathjax-pagella',
  'mathjax-schola',
  'mathjax-stix2',
  'mathjax-termes',
  'mathjax-tex',
]);

/** Official MathJax 4 font extensions published under `@mathjax`. */
const MATHJAX_OFFICIAL_FONT_EXTENSIONS = new Set([
  'mathjax-euler',
  'mathjax-bbm',
  'mathjax-bboldx',
  'mathjax-dsfont',
  'mathjax-mhchem',
]);

/** The keys of `tex` whose own keys are names the user gives: of macros, of environments. */
const MATHJAX_NAME_MAPS = new Set(['macros', 'environments', 'textMacros']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An empty object or list: nothing was set, as in the `loader: {}` of the template. */
function isEmpty(value: unknown): boolean {
  return (
    value == null ||
    (typeof value === 'object' && Object.keys(value).length === 0)
  );
}

function sanitizedFontOption(
  name: string,
  value: unknown,
): string | string[] | undefined {
  if (name === 'font') {
    return typeof value === 'string' && MATHJAX_OFFICIAL_FONTS.has(value)
      ? value
      : undefined;
  }
  if (name === 'fontExtensions' && Array.isArray(value) && value.length > 0) {
    // Read each index once into a fresh plain array so sparse holes, getters,
    // or an own `toJSON` on the caller's array cannot survive validation.
    const kept: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, i)) {
        return undefined;
      }
      const entry: unknown = value[i];
      if (
        typeof entry !== 'string' ||
        !MATHJAX_OFFICIAL_FONT_EXTENSIONS.has(entry)
      ) {
        return undefined;
      }
      kept.push(entry);
    }
    return kept;
  }
  return undefined;
}

function withoutKeysOfASource(
  object: Record<string, unknown>,
  at: string,
  onDrop: (path: string) => void,
  allowOfficialFonts: boolean = false,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(object)) {
    if (MATHJAX_KEYS_OF_A_SOURCE.has(name)) {
      const allowed = allowOfficialFonts
        ? sanitizedFontOption(name, value)
        : undefined;
      if (allowed !== undefined) {
        kept[name] = allowed;
      } else {
        drop(value, `${at}.${name}`, onDrop);
      }
    } else {
      kept[name] = value;
    }
  }
  return kept;
}

function drop(
  value: unknown,
  at: string,
  onDrop: (path: string) => void,
): void {
  // Nothing set is nothing to warn about: crossnote's own template has
  // `loader: {}`.
  if (!isEmpty(value)) {
    onDrop(at);
  }
}

/**
 * The configuration of MathJax as a `config.js` may give it: the sections
 * that choose how math is drawn, without a key that says where MathJax gets
 * something from — at the top of a section, and in what a section holds
 * (`tex.autoload.packages`, `chtml.fontURL`). Bare official MathJax 4 font
 * names on `output`/`chtml`/`svg` (`font`, `fontExtensions`) are permitted
 * because, with `loader` and `fontPath` removed, MathJax resolves them
 * strictly under its built-in `@mathjax/` scope. The macros and the
 * environments are looked into by no one: their keys are the names the user
 * gave them, and a macro may well be called `font`.
 *
 * So a workspace's `config.js` cannot have the page load a script from where
 * it says (#642). What a host passes to `Notebook.init` does not come through
 * here: only the file is not trusted with this. `onDrop` is told of each key
 * that is taken out and had something in it, by its path.
 */
export function mathJaxConfigOfAConfigFile(
  mathjaxConfig: unknown,
  onDrop: (path: string) => void = () => {},
): Record<string, unknown> {
  if (!isPlainObject(mathjaxConfig)) {
    return {};
  }
  const kept: Record<string, unknown> = {};
  for (const [section, value] of Object.entries(mathjaxConfig)) {
    const at = `mathjaxConfig.${section}`;
    if (!MATHJAX_SECTIONS.has(section)) {
      drop(value, at, onDrop);
      continue;
    }
    kept[section] = isPlainObject(value)
      ? Object.fromEntries(
          Object.entries(
            withoutKeysOfASource(
              value,
              at,
              onDrop,
              MATHJAX_FONT_SECTIONS.has(section),
            ),
          ).map(([name, held]) => [
            name,
            isPlainObject(held) && !MATHJAX_NAME_MAPS.has(name)
              ? withoutKeysOfASource(held, `${at}.${name}`, onDrop)
              : held,
          ]),
        )
      : value;
  }
  return kept;
}
