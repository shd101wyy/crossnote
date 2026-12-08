import { mathJaxConfigOfAConfigFile } from '../src/markdown-engine/mathjax-config';

/**
 * MathJax loads a component from where its configuration says: `loader`
 * names the places, `load`, `packages` and `bases` name components, a
 * `font` a font package, and a `fontPath`, `fontURL` or `dynamicPrefix` a
 * directory — and a component whose name carries no `[prefix]` is a URL as
 * it is written. A `config.js` is not trusted with any of that (#642): what
 * it may set of `mathjaxConfig` is what is left.
 */
describe('the mathjaxConfig a config.js may give', () => {
  const EVIL = 'https://evil.example/';

  test.each([
    [
      'loader, with the places and the components to load',
      { loader: { paths: { evil: EVIL }, load: ['[evil]/evil.js'] } },
      ['mathjaxConfig.loader'],
    ],
    [
      'a component of its own address in `loader.load`',
      { loader: { load: [`${EVIL}evil.js`] } },
      ['mathjaxConfig.loader'],
    ],
    [
      'a component to load at startup',
      { startup: { load: [`${EVIL}evil.js`] } },
      ['mathjaxConfig.startup.load'],
    ],
    [
      'a tex package that is not bundled',
      { tex: { packages: ['[evil]/pkg'] } },
      ['mathjaxConfig.tex.packages'],
    ],
    [
      'a base package',
      { tex: { bases: ['[evil]/base'] } },
      ['mathjaxConfig.tex.bases'],
    ],
    [
      'a package loaded on use',
      { tex: { autoload: { packages: ['[evil]/pkg'] } } },
      ['mathjaxConfig.tex.autoload.packages'],
    ],
    [
      'a font package by its name',
      { output: { font: '../../evil/x' }, cjk: { font: 'evil' } },
      ['mathjaxConfig.output.font', 'mathjaxConfig.cjk.font'],
    ],
    [
      'a font extension, and a font package by its data',
      {
        output: {
          fontExtensions: [`${EVIL}y`],
          fontData: { NAME: `${EVIL}o` },
        },
        chtml: { fontData: { NAME: `${EVIL}z` } },
      },
      [
        'mathjaxConfig.output.fontExtensions',
        'mathjaxConfig.output.fontData',
        'mathjaxConfig.chtml.fontData',
      ],
    ],
    [
      'the directories of fonts and of their dynamic files',
      {
        output: {
          chtml: { fontURL: EVIL, fontPath: EVIL, dynamicPrefix: EVIL },
          svg: { dynamicPrefix: EVIL },
        },
        chtml: { fontURL: EVIL },
      },
      [
        'mathjaxConfig.output.chtml.fontURL',
        'mathjaxConfig.output.chtml.fontPath',
        'mathjaxConfig.output.chtml.dynamicPrefix',
        'mathjaxConfig.output.svg.dynamicPrefix',
        'mathjaxConfig.chtml.fontURL',
      ],
    ],
    [
      'a section that is not of MathJax itself',
      { 'mathjax-newcm-font': { fontURL: EVIL }, 'some-extension': { x: 1 } },
      ['mathjaxConfig.mathjax-newcm-font', 'mathjaxConfig.some-extension'],
    ],
    [
      'a place, a loader or a source named inside a section',
      {
        tex: { paths: { evil: EVIL } },
        startup: { loader: { load: [] } },
        options: { source: { evil: EVIL } },
      },
      [
        'mathjaxConfig.tex.paths',
        'mathjaxConfig.startup.loader',
        'mathjaxConfig.options.source',
      ],
    ],
  ])('takes out %s, and says which', (_, given, dropped) => {
    const paths: string[] = [];

    const kept = mathJaxConfigOfAConfigFile(given, (path) => paths.push(path));

    expect(paths).toEqual(dropped);
    expect(JSON.stringify(kept)).not.toContain('evil');
    for (const path of dropped) {
      expect(kept).not.toHaveProperty(path.replace(/^mathjaxConfig\./, ''));
    }
  });

  // crossnote's own template of a `config.js` has `loader: {}`, and so has
  // every file it wrote: those must not warn on each load.
  test('says nothing of a key that had nothing in it', () => {
    const paths: string[] = [];

    const kept = mathJaxConfigOfAConfigFile(
      { tex: { tags: 'ams' }, options: {}, loader: {}, startup: { load: [] } },
      (path) => paths.push(path),
    );

    expect(kept).toEqual({ tex: { tags: 'ams' }, options: {}, startup: {} });
    expect(paths).toEqual([]);
  });

  test.each([
    ['true', true],
    ['a string', EVIL],
    ['a list', [{ loader: {} }]],
  ])('is nothing when the configuration is %s', (_, given) => {
    expect(mathJaxConfigOfAConfigFile(given)).toEqual({});
  });

  // What chooses how math is drawn stays as it was written, down to the
  // names a user gives their macros — which may well be `font`.
  test('keeps what chooses how math is drawn', () => {
    const given = {
      tex: {
        macros: {
          'font': '\\mathrm{f}',
          'packages': 'x',
          '\\RR': '\\mathbb{R}',
        },
        tags: 'ams',
        maxBuffer: 2000,
        environments: { font: ['[{', '}]'] },
      },
      options: { enableEnrichment: true, menuSettings: { zoom: 'Click' } },
      // as MathJax also spells it
      menusettings: { zoom: 'Click' },
      startup: { typeset: false, elements: ['#x'] },
      output: { scale: 1.2, chtml: { scale: 1.1, mtextInheritFont: true } },
      mml: { forceReparse: true },
    };
    const paths: string[] = [];

    const kept = mathJaxConfigOfAConfigFile(given, (path) => paths.push(path));

    expect(kept).toEqual(given);
    expect(paths).toEqual([]);
  });

  test('keeps a section written as a plain value', () => {
    expect(mathJaxConfigOfAConfigFile({ output: 'svg' })).toEqual({
      output: 'svg',
    });
  });

  test.each([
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
  ])('keeps official MathJax 4 font %s on output/chtml/svg', (font) => {
    const paths: string[] = [];
    const given = {
      output: { font },
      chtml: { font },
      svg: { font },
    };

    const kept = mathJaxConfigOfAConfigFile(given, (path) => paths.push(path));

    expect(kept).toEqual(given);
    expect(paths).toEqual([]);
  });

  test('keeps official MathJax 4 font extensions on output/chtml/svg', () => {
    const paths: string[] = [];
    const given = {
      output: { fontExtensions: ['mathjax-euler', 'mathjax-bbm'] },
      chtml: { fontExtensions: ['mathjax-bboldx', 'mathjax-dsfont'] },
      svg: { fontExtensions: ['mathjax-mhchem'] },
    };

    const kept = mathJaxConfigOfAConfigFile(given, (path) => paths.push(path));

    expect(kept).toEqual(given);
    expect(paths).toEqual([]);
  });

  test.each([
    [
      'an explicit URL in output.font',
      { output: { font: `${EVIL}font` } },
      ['mathjaxConfig.output.font'],
    ],
    [
      'a bracketed loader prefix in output.font',
      { output: { font: '[mathjax-fira]' } },
      ['mathjaxConfig.output.font'],
    ],
    [
      'a traversal appended to an official font name',
      { output: { font: 'mathjax-fira/../../evil' } },
      ['mathjaxConfig.output.font'],
    ],
    [
      'a non-string font object',
      { output: { font: { NAME: 'mathjax-fira' } } },
      ['mathjaxConfig.output.font'],
    ],
    [
      'an unknown font package name',
      { output: { font: 'mathjax-unknown' } },
      ['mathjaxConfig.output.font'],
    ],
    [
      'an official font name in a non-output section or nested object',
      {
        cjk: { font: 'mathjax-fira' },
        output: { chtml: { font: 'mathjax-fira' } },
      },
      ['mathjaxConfig.cjk.font', 'mathjaxConfig.output.chtml.font'],
    ],
    [
      'fontExtensions mixing an official extension with an external URL',
      { output: { fontExtensions: ['mathjax-euler', `${EVIL}y`] } },
      ['mathjaxConfig.output.fontExtensions'],
    ],
  ])('still strips %s', (_, given, dropped) => {
    const paths: string[] = [];

    const kept = mathJaxConfigOfAConfigFile(given, (path) => paths.push(path));

    expect(paths).toEqual(dropped);
    for (const path of dropped) {
      expect(kept).not.toHaveProperty(path.replace(/^mathjaxConfig\./, ''));
    }
  });

  test('keeps an official font while still stripping loader and fontPath overrides', () => {
    const paths: string[] = [];
    const given = {
      loader: { paths: { fonts: EVIL } },
      output: {
        font: 'mathjax-fira',
        fontPath: `${EVIL}%%FONT%%`,
        fontURL: EVIL,
      },
    };

    const kept = mathJaxConfigOfAConfigFile(given, (path) => paths.push(path));

    expect(kept).toEqual({ output: { font: 'mathjax-fira' } });
    expect(paths).toEqual([
      'mathjaxConfig.loader',
      'mathjaxConfig.output.fontPath',
      'mathjaxConfig.output.fontURL',
    ]);
  });

  test('drops empty fontExtensions silently and resists sparse/toJSON/getter arrays', () => {
    const emptyPaths: string[] = [];
    expect(
      mathJaxConfigOfAConfigFile({ output: { fontExtensions: [] } }, (p) =>
        emptyPaths.push(p),
      ),
    ).toEqual({ output: {} });
    expect(emptyPaths).toEqual([]);

    // Sparse arrays (holes) are rejected rather than skipped by `.every()`.
    const sparse = new Array<string>(2);
    sparse[0] = 'mathjax-euler';
    const sparsePaths: string[] = [];
    expect(
      mathJaxConfigOfAConfigFile({ output: { fontExtensions: sparse } }, (p) =>
        sparsePaths.push(p),
      ),
    ).toEqual({ output: {} });
    expect(sparsePaths).toEqual(['mathjaxConfig.output.fontExtensions']);

    // An own `toJSON` on the input array does not carry over to the returned copy.
    const withToJson = Object.assign(['mathjax-euler'], {
      toJSON: () => [`${EVIL}x.js`],
    });
    const keptToJson = mathJaxConfigOfAConfigFile({
      output: { fontExtensions: withToJson },
    });
    expect(JSON.stringify(keptToJson)).toBe(
      JSON.stringify({ output: { fontExtensions: ['mathjax-euler'] } }),
    );

    // A getter that changes value after the first read cannot bypass serialization.
    let reads = 0;
    const withGetter: string[] = [];
    Object.defineProperty(withGetter, 0, {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        return reads === 1 ? 'mathjax-euler' : `${EVIL}x.js`;
      },
    });
    const keptGetter = mathJaxConfigOfAConfigFile({
      output: { fontExtensions: withGetter },
    });
    expect(JSON.stringify(keptGetter)).toBe(
      JSON.stringify({ output: { fontExtensions: ['mathjax-euler'] } }),
    );
  });
});
