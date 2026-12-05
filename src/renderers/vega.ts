import * as path from 'path';
import { loader } from 'vega-loader';
import * as YAML from 'yaml';
import { untrustedNotebookRefusal } from '../lib/paths';
import * as utility from '../utility';

async function renderVega(
  spec: object,
  baseURL: string,
  mayReadFile?: (absolutePath: string) => boolean,
): Promise<string> {
  const svgHeader =
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" ' +
    '"http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n';

  if (baseURL && baseURL[baseURL.length - 1] !== '/') {
    baseURL += '/';
  }

  async function helper(): Promise<string> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const vega = require('../../dependencies/vega/vega.min.js');

    const vegaLoader = loader({ baseURL });
    if (mayReadFile) {
      // A spec names the data files it reads, by the note that wrote it.
      const readFile = vegaLoader.file;
      vegaLoader.file = (file: string) => {
        if (!mayReadFile(path.resolve(file))) {
          throw new Error(untrustedNotebookRefusal('Not loaded', file));
        }
        return readFile(file);
      };
    }

    const view = new vega.View(vega.parse(spec), {
      loader: vegaLoader,
      // logLevel: vega.Warn, // <= this will cause Atom unsafe eval error.
      renderer: 'none',
    }).initialize();
    return svgHeader + (await view.toSVG());
  }

  return await utility.allowUnsafeEvalAndUnsafeNewFunctionAsync(helper);
}

/**
 * Modifed from the `vg2svg` file.
 * @param spec The vega code.
 * @param mayReadFile Whether a local file the spec names may be read, by
 *   its absolute path. A notebook that is not trusted reads none from
 *   outside it.
 */
export async function toSVG(
  spec: string = '',
  baseURL: string = '',
  mayReadFile?: (absolutePath: string) => boolean,
): Promise<string> {
  spec = spec.trim();
  let d;
  if (spec[0] !== '{') {
    // yaml
    d = YAML.parse(spec);
  } else {
    // json
    d = JSON.parse(spec);
  }
  return renderVega(d, baseURL, mayReadFile);
}
