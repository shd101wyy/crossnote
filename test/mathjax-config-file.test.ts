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
});
