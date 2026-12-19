import * as cheerio from 'cheerio';
import * as path from 'path';
import { compileLaTeX } from '../code-chunk/code-chunk';
import { CodeChunkData } from '../code-chunk/code-chunk-data';
import { parseBlockAttributes } from '../lib/block-attributes';
import computeChecksum from '../lib/compute-checksum';
import { assertExportMayWrite, isOutsideUntrustedNotebook } from '../lib/paths';
import { Notebook } from '../notebook';
import * as plantumlAPI from '../renderers/puml';
import { renderPele } from '../renderers/pele';
import * as vegaAPI from '../renderers/vega';
import * as vegaLiteAPI from '../renderers/vega-lite';
import { Viz } from '../renderers/viz';
import * as magick from '../tools/magick';
import * as mermaidAPI from '../tools/mermaid';
import * as sharp from '../tools/sharp';
import * as wavedromAPI from '../tools/wavedrom';
import { extractCommandFromBlockInfo, sanitizeImageFilename } from '../utility';

/**
 * The error of a diagram that could not be drawn, as a code block standing in
 * the note where the diagram was.
 *
 * A message may quote the source of the diagram — pele's does, line by line —
 * and so hold a line of backticks. pele reads a bare carriage return as a
 * line break, which the lines of the note do not see: what is one line of the
 * note can come out as a line of its own. A line that closed this block would
 * turn the rest of the message into markup of the exported document, and the
 * text of a diagram is not markup — it is what was written inside a code
 * fence. So carriage returns are made newlines, and the fence is longer than
 * any run of backticks in the message.
 */
function diagramErrorBlock(error: unknown): string {
  const message = String(error).replace(/\r\n?/g, '\n');
  const longestRun = Math.max(
    0,
    ...Array.from(message.matchAll(/`+/g), (run) => run[0].length),
  );
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `\n${fence}\n${message}\n${fence}  \n`;
}

export async function processGraphs(
  text: string,
  {
    fileDirectoryPath,
    projectDirectoryPath,
    imageDirectoryPath,
    imageFilePrefix,
    useRelativeFilePath,
    codeChunksData,
    graphsCache,
    addOptionsStr,
    cacheBust = true,
    notebook,
  }: {
    fileDirectoryPath: string;
    projectDirectoryPath: string;
    imageDirectoryPath: string;
    imageFilePrefix: string;
    useRelativeFilePath: boolean;
    codeChunksData: { [key: string]: CodeChunkData };
    graphsCache: { [key: string]: string };
    addOptionsStr: boolean;
    cacheBust?: boolean;
    notebook: Notebook;
  },
): Promise<{ outputString: string; imagePaths: string[] }> {
  const querySuffix = cacheBust === false ? '' : '?' + Math.random();
  const lines = text.split('\n');
  const codes: {
    start: number;
    end: number;
    content: string;
    options: Record<string, unknown>;
    optionsStr: string;
  }[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmedLine = line.trim();

    if (
      trimmedLine.match(/^```(.+)"?cmd"?[:=]/) || // code chunk
      trimmedLine.match(
        /^```(puml|plantuml|dot|viz|mermaid|pele(?=\s|$)|vega|vega-lite|wavedrom)/,
      )
    ) {
      // graphs
      const numOfSpacesAhead = (line.match(/^\s*/) ?? []).length;
      let j = i + 1;
      let content = '';
      while (j < lines.length) {
        if (
          lines[j].trim() === '```' &&
          (lines[j].match(/^\s*/) ?? []).length === numOfSpacesAhead
        ) {
          let options = {};
          let optionsStr = '';
          const optionsMatch = trimmedLine.match(/\{(.+)\}$/);
          if (optionsMatch) {
            try {
              options = parseBlockAttributes(optionsMatch[0]);
              optionsStr = optionsMatch[1];
            } catch {
              options = {};
            }
          }

          codes.push({
            start: i,
            end: j,
            content,
            options,
            optionsStr,
          });
          i = j;
          break;
        }
        content += lines[j] + '\n';
        j += 1;
      }
    } else if (trimmedLine.match(/^```\S/)) {
      // remove {...} after ```lang
      const indexOfFirstSpace = line.indexOf(' ', line.indexOf('```'));
      if (indexOfFirstSpace > 0) {
        lines[i] = line.slice(0, indexOfFirstSpace);
      }
    } else if (!trimmedLine) {
      lines[i] = '  ';
    }

    i += 1;
  }

  if (!imageFilePrefix) {
    imageFilePrefix = Math.random().toString(36).substr(2, 9) + '_';
  }

  imageFilePrefix = imageFilePrefix.replace(/[/&]/g, '_ss_');
  imageFilePrefix = encodeURIComponent(imageFilePrefix);

  let imgCount = 0;

  const asyncFunctions: Promise<string>[] = [];
  const imagePaths: string[] = [];

  let currentCodeChunk: CodeChunkData | null = null;
  for (const key in codeChunksData) {
    // get the first code chunk.
    if (!codeChunksData[key].prev) {
      currentCodeChunk = codeChunksData[key];
      break;
    }
  }

  /* tslint:disable-next-line:no-shadowed-variable */
  function clearCodeBlock(lines: string[], start: number, end: number) {
    let s = start;
    while (s <= end) {
      lines[s] = '';
      s += 1;
    }
  }

  // Resolve a sanitized output image name to an absolute path. A leading `/`
  // means "relative to the project root" (MPE's imageFolderPath convention),
  // not a filesystem-absolute path; otherwise it's relative to the image output
  // directory.
  function resolveOutputImagePath(name: string): string {
    const imagePath = name.startsWith('/')
      ? path.resolve(projectDirectoryPath, '.' + name)
      : path.resolve(imageDirectoryPath, name);
    // The file itself, not only its folder: a link inside the folder to a
    // file outside the notebook would be written through.
    assertExportMayWrite(notebook, imagePath);
    return imagePath;
  }

  async function convertSVGToPNGFile(
    outFileName: string = '',
    svg: string,
    /* tslint:disable-next-line:no-shadowed-variable */
    lines: string[],
    start: number,
    end: number,
    modifyCodeBlock: boolean,
    altName: string,
    optionsStr: string,
  ) {
    // The filename comes from untrusted markdown and ends up in a converter
    // that shells out; reject anything but a safe relative name.
    outFileName = sanitizeImageFilename(outFileName);
    if (!outFileName) {
      outFileName = imageFilePrefix + imgCount + '.png';
    }

    const pngFilePath = resolveOutputImagePath(outFileName);
    if (notebook.config.imageMagickPath) {
      // use `magick`
      await magick.svgElementToPNGFile(
        svg,
        pngFilePath,
        notebook.config.imageMagickPath,
      );
    } else {
      // use `sharp`
      await sharp.svgElementToPNGFile(svg, pngFilePath);
    }
    let displayPNGFilePath;
    if (useRelativeFilePath) {
      displayPNGFilePath =
        path.relative(fileDirectoryPath, pngFilePath) + querySuffix;
    } else {
      displayPNGFilePath =
        '/' + path.relative(projectDirectoryPath, pngFilePath) + querySuffix;
    }
    displayPNGFilePath = displayPNGFilePath.replace(/\\/g, '/'); // fix windows path error.

    imgCount++;

    if (modifyCodeBlock) {
      clearCodeBlock(lines, start, end);
      let altCaption = altName;
      if (altCaption == null) {
        altCaption = '';
      }
      let imageOptions = '';
      if (addOptionsStr) {
        imageOptions = `{${optionsStr}}`;
      }
      lines[end] +=
        '\n' + `![${altCaption}](${displayPNGFilePath})${imageOptions}  `;
    }

    imagePaths.push(pngFilePath);
    return displayPNGFilePath;
  }

  // A notebook that is not trusted reads no local file from outside it.
  const mayReadFile = (absolutePath: string) =>
    !isOutsideUntrustedNotebook(notebook, absolutePath);

  for (const codeData of codes) {
    const { start, end, content, options, optionsStr } = codeData;
    const def = lines[start].trim().slice(3).trim();

    if (options['code_block']) {
      // Do Nothing
    } else if (def.match(/^(puml|plantuml)/)) {
      try {
        const checksum = computeChecksum(optionsStr + content);
        let svg = graphsCache[checksum];
        if (!svg) {
          // check whether in cache
          svg = await plantumlAPI.render({
            content,
            fileDirectoryPath,
            plantumlJarPath: notebook.config.plantumlJarPath,
            serverURL: notebook.config.plantumlServer,
            trusted: notebook.trusted,
          });
        }
        await convertSVGToPNGFile(
          options['filename'] as string | undefined,
          svg,
          lines,
          start,
          end,
          true,
          (options['alt'] as string | undefined) || '',
          optionsStr,
        );
      } catch (error) {
        clearCodeBlock(lines, start, end);
        lines[end] += diagramErrorBlock(error);
      }
    } else if (def.match(/^(viz|dot)/)) {
      try {
        const checksum = computeChecksum(optionsStr + content);
        let svg = graphsCache[checksum];
        if (!svg) {
          const engine = (options['engine'] as string | undefined) || 'dot';
          svg = await Viz(content, { engine });
        }
        await convertSVGToPNGFile(
          options['filename'] as string | undefined,
          svg,
          lines,
          start,
          end,
          true,
          (options['alt'] as string | undefined) || '',
          optionsStr,
        );
      } catch (error) {
        clearCodeBlock(lines, start, end);
        lines[end] += diagramErrorBlock(error);
      }
    } else if (def.match(/^vega-lite/)) {
      // vega-lite
      try {
        const checksum = computeChecksum(optionsStr + content);
        let svg = graphsCache[checksum];
        if (!svg) {
          svg = await vegaLiteAPI.toSVG(
            content,
            fileDirectoryPath,
            mayReadFile,
          );
        }
        await convertSVGToPNGFile(
          options['filename'] as string | undefined,
          svg,
          lines,
          start,
          end,
          true,
          (options['alt'] as string | undefined) || '',
          optionsStr,
        );
      } catch (error) {
        clearCodeBlock(lines, start, end);
        lines[end] += diagramErrorBlock(error);
      }
    } else if (def.match(/^vega/)) {
      // vega
      try {
        const checksum = computeChecksum(optionsStr + content);
        let svg = graphsCache[checksum];
        if (!svg) {
          svg = await vegaAPI.toSVG(content, fileDirectoryPath, mayReadFile);
        }
        await convertSVGToPNGFile(
          options['filename'] as string | undefined,
          svg,
          lines,
          start,
          end,
          true,
          (options['alt'] as string | undefined) || '',
          optionsStr,
        );
      } catch (error) {
        clearCodeBlock(lines, start, end);
        lines[end] += diagramErrorBlock(error);
      }
    } else if (def.match(/^mermaid/)) {
      // mermaid-cli Ver.8.4.8 has a bug, render in png https://github.com/mermaid-js/mermaid/issues/664
      try {
        // `filename` is untrusted markdown and is passed to mermaid-cli;
        // reject shell-unsafe names. mermaid-cli no longer runs through a
        // shell, but ImageMagick (the other export converter) still does, so
        // the two paths keep the same filename rules.
        let pngFileName = sanitizeImageFilename(
          options['filename'] as string | undefined,
        );
        if (!pngFileName) {
          pngFileName = imageFilePrefix + imgCount + '.png';
        }
        const pngFilePath = resolveOutputImagePath(pngFileName);
        imgCount++;
        await mermaidAPI.mermaidToPNG(
          content,
          pngFilePath,
          projectDirectoryPath,
          // An explicit mermaidConfig.theme (config script) wins, same as
          // in the preview init script.
          (notebook.config.mermaidConfig?.theme as string | undefined) ||
            notebook.config.mermaidTheme,
        );

        let displayPNGFilePath;
        if (useRelativeFilePath) {
          displayPNGFilePath =
            path.relative(fileDirectoryPath, pngFilePath) + querySuffix;
        } else {
          displayPNGFilePath =
            '/' +
            path.relative(projectDirectoryPath, pngFilePath) +
            querySuffix;
        }
        clearCodeBlock(lines, start, end);

        let altCaption = (options['alt'] as string | undefined) || '';
        if (altCaption == null) {
          altCaption = '';
        }
        let imageOptions = '';
        if (addOptionsStr) {
          imageOptions = `{${optionsStr}}`;
        }
        lines[end] +=
          '\n' +
          `![${altCaption}](${displayPNGFilePath.replace(
            /\\/g,
            '/',
          )})${imageOptions}  `;

        imagePaths.push(pngFilePath);
      } catch (error) {
        clearCodeBlock(lines, start, end);
        lines[end] += diagramErrorBlock(error);
      }
    } else if (def.match(/^pele(?:\s|$)/)) {
      // Pele draws Mermaid syntax too. Unlike mermaid it needs no external
      // tool here: its bundle runs in the Node process (renderers/pele.ts).
      // The language of the fence is `pele` on its own, as in the preview
      // (supportedLanguages): `pele-something` is a code block in both.
      try {
        const checksum = computeChecksum(optionsStr + content);
        let svg = graphsCache[checksum];
        if (!svg) {
          svg = renderPele(content);
          graphsCache[checksum] = svg;
        }
        await convertSVGToPNGFile(
          options['filename'] as string | undefined,
          svg,
          lines,
          start,
          end,
          true,
          (options['alt'] as string | undefined) || '',
          optionsStr,
        );
      } catch (error) {
        clearCodeBlock(lines, start, end);
        lines[end] += diagramErrorBlock(error);
      }
    } else if (def.match(/^wavedrom/)) {
      try {
        const checksum = computeChecksum(optionsStr + content);
        let svg = graphsCache[checksum];
        if (!svg) {
          // check whether in cache
          svg = await wavedromAPI.render(content, projectDirectoryPath);
        }
        await convertSVGToPNGFile(
          options['filename'] as string | undefined,
          svg,
          lines,
          start,
          end,
          true,
          (options['alt'] as string | undefined) || '',
          optionsStr,
        );
      } catch (error) {
        clearCodeBlock(lines, start, end);
        lines[end] += diagramErrorBlock(error);
      }
    } else if (currentCodeChunk) {
      // code chunk
      if (currentCodeChunk.normalizedInfo.attributes['hide']) {
        // remove code block
        clearCodeBlock(lines, start, end);
      } else {
        // remove {...} after ```lang
        const line = lines[start];
        const indexOfFirstSpace = line.indexOf(' ', line.indexOf('```'));
        lines[start] = line.slice(0, indexOfFirstSpace);
      }

      if (currentCodeChunk.result) {
        // append result
        let result = currentCodeChunk.result;
        const attributes = currentCodeChunk.normalizedInfo.attributes;
        if (attributes['output'] === 'html' || attributes['matplotlib']) {
          // check svg and convert it to png
          const $ = cheerio.load(currentCodeChunk.result); // xmlMode here is necessary...
          const svg = $('svg');
          if (svg.length === 1) {
            const pngFilePath = (
              await convertSVGToPNGFile(
                attributes['filename'],
                $.html('svg'),
                lines,
                start,
                end,
                false,
                (options['alt'] as string | undefined) || '',
                optionsStr,
              )
            ).replace(/\\/g, '/');
            result = `![](${pngFilePath})  \n`;
          }
        } else if (
          (
            extractCommandFromBlockInfo(currentCodeChunk.normalizedInfo) || ''
          ).match(/^(la)?tex$/)
        ) {
          // for latex, need to run it again to generate svg file in currect directory.
          result = await compileLaTeX(
            content,
            fileDirectoryPath,
            Object.assign({}, attributes, {
              latex_svg_dir: imageDirectoryPath,
            }),
          );
        } else if (
          currentCodeChunk.normalizedInfo.attributes['output'] === 'markdown'
        ) {
          result = currentCodeChunk.plainResult;
        } else if (!attributes['output'] || attributes['output'] === 'text') {
          result = `\n\`\`\`\n${currentCodeChunk.plainResult}\`\`\`\n`;
        }

        lines[end] += '\n' + result;
      }
      if (currentCodeChunk.next) {
        currentCodeChunk = codeChunksData[currentCodeChunk.next];
      } else {
        currentCodeChunk = null;
      }
    }
  }

  await Promise.all(asyncFunctions);

  const outputString = lines.filter((line) => line).join('\n');
  return { outputString, imagePaths };
}
