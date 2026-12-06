import * as path from 'path';
import { fileURLToPath } from 'url';
import { loader } from 'vega-loader';
import * as YAML from 'yaml';
import { addressAsBrowserReads } from '../lib/dangerous-urls';
import { untrustedNotebookRefusal } from '../lib/paths';
import * as utility from '../utility';

/**
 * The local file an address of the SVG names, by its absolute path, or
 * `null` when the address has a scheme of its own. Vega writes the address
 * of an image as it resolved it against the directory of the note; the `%`
 * escapes of what it wrote are undone, as whatever loads the SVG undoes
 * them.
 */
function localFileOf(address: string): string | null {
  if (/^file:/i.test(address)) {
    try {
      return fileURLToPath(address);
    } catch {
      // A file of another host: handed to the rule as it is.
      return address;
    }
  }
  // A letter and a colon before a slash is the drive of a path, not a
  // scheme: what has a scheme of its own is loaded from where it says.
  if (/^[a-z][a-z0-9+.-]*:/i.test(address) && !/^[a-z]:[\\/]/i.test(address)) {
    return null;
  }
  return path.resolve(utility.splitUrlReference(address).path);
}

/**
 * Take the address out of every image of the SVG that `mayReadFile` refuses.
 * Vega writes the address an image mark names into the SVG, and whatever
 * draws the SVG loads the file from there: the page, or the PNG an export
 * makes of it — a path that goes by no enhancer of the page.
 */
function leaveNoRefusedImage(
  svg: string,
  mayReadFile: (absolutePath: string) => boolean,
): string {
  const refused = (value: string) =>
    [value, addressAsBrowserReads(value)].some((form) => {
      const file = localFileOf(form);
      return file !== null && !mayReadFile(file);
    });
  return svg.replace(/<image\b[^>]*>/g, (tag) =>
    tag.replace(/\bhref="([^"]*)"/g, (attribute, value: string) =>
      refused(value) ? '' : attribute,
    ),
  );
}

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
    const svg = svgHeader + (await view.toSVG());
    return mayReadFile ? leaveNoRefusedImage(svg, mayReadFile) : svg;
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
