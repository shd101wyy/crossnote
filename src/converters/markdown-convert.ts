/**
 * Convert Crossnote markdown to Githb Flavored Markdown
 */
import * as fs from 'fs';
import { escape } from 'html-escaper';
import { mkdirp } from 'mkdirp';
import * as path from 'path';
import { CodeChunkData } from '../code-chunk/code-chunk-data';
import computeChecksum from '../lib/compute-checksum';
import { processPaths } from '../lib/markdown-paths';
import { assertExportMayFill, assertExportMayWrite } from '../lib/paths';
import { tocMarkerRegExp } from '../markdown-engine/page-markers';
import { toc } from '../markdown-engine/toc';
import {
  newImportChain,
  transformMarkdown,
} from '../markdown-engine/transformer';
import { Notebook } from '../notebook';
import { processGraphs } from './process-graphs';

/**
 * Convert all math expressions inside markdown to images.
 * @param text input markdown text
 * @param config
 */
function processMath(
  text: string,
  {
    mathInlineDelimiters,
    mathBlockDelimiters,
    mathRenderingOnlineService,
  }: {
    mathInlineDelimiters: string[][];
    mathBlockDelimiters: string[][];
    mathRenderingOnlineService: string;
  },
): string {
  let line = text.replace(/\\\$/g, '#slash_dollarsign#');

  const inline = mathInlineDelimiters;
  const block = mathBlockDelimiters;

  const inlineBegin =
    '(?:' +
    inline
      .map((x) => x[0])
      .join('|')
      .replace(/\\/g, '\\\\')
      .replace(/([()[\]$])/g, '\\$1') +
    ')';
  const inlineEnd =
    '(?:' +
    inline
      .map((x) => x[1])
      .join('|')
      .replace(/\\/g, '\\\\')
      .replace(/([()[\]$])/g, '\\$1') +
    ')';
  const blockBegin =
    '(?:' +
    block
      .map((x) => x[0])
      .join('|')
      .replace(/\\/g, '\\\\')
      .replace(/([()[\]$])/g, '\\$1') +
    ')';
  const blockEnd =
    '(?:' +
    block
      .map((x) => x[1])
      .join('|')
      .replace(/\\/g, '\\\\')
      .replace(/([()[\]$])/g, '\\$1') +
    ')';

  // display
  line = line.replace(
    new RegExp(
      `(\`\`\`(?:[\\s\\S]+?)\`\`\`\\s*(?:\\n|$))|(?:${blockBegin}([\\s\\S]+?)${blockEnd})`,
      'g',
    ),
    ($0, $1, $2) => {
      if ($1) {
        return $1;
      }
      let math = $2;
      math = math.replace(/\n/g, '').replace(/#slash_dollarsign#/g, '\\$');
      math = escape(math);
      return `<p align="center"><img src="${mathRenderingOnlineService}?${math
        .trim()
        .replace(/ /g, '%20')}"/></p>  \n`;
    },
  );

  // inline
  line = line.replace(
    new RegExp(
      `(\`\`\`(?:[\\s\\S]+?)\`\`\`\\s*(?:\\n|$))|(?:${inlineBegin}([\\s\\S]+?)${inlineEnd})`,
      'g',
    ),
    ($0, $1, $2) => {
      if ($1) {
        return $1;
      }
      let math = $2;
      math = math.replace(/\n/g, '').replace(/#slash_dollarsign#/g, '\\$');
      math = escape(math);
      return `<img src="${mathRenderingOnlineService}?${math
        .trim()
        .replace(/ /g, '%20')}"/>`;
    },
  );

  line = line.replace(/#slash_dollarsign#/g, '\\$');
  return line;
}

export async function markdownConvert(
  text: string,
  {
    projectDirectoryPath,
    fileDirectoryPath,
    protocolsWhiteListRegExp,
    filesCache,
    codeChunksData,
    graphsCache,
    notebook,
    sourceFilePath,
  }: {
    projectDirectoryPath: string;
    fileDirectoryPath: string;
    /** The note that is exported: the first file of its chain of imports. */
    sourceFilePath: string;
    protocolsWhiteListRegExp: RegExp;
    filesCache: { [key: string]: string };
    codeChunksData: { [key: string]: CodeChunkData };
    graphsCache: { [key: string]: string };
    notebook: Notebook;
  },
  config: Record<string, unknown>,
): Promise<string> {
  if (!config['path']) {
    throw new Error('{path} has to be specified');
  }

  if (!config['image_dir']) {
    throw new Error('{image_dir} has to be specified');
  }

  // dest
  let outputFilePath;
  const configPath = config['path'] as string;
  const configImageDir = config['image_dir'] as string;
  if (configPath[0] === '/') {
    outputFilePath = path.resolve(projectDirectoryPath, '.' + configPath);
  } else {
    outputFilePath = path.resolve(fileDirectoryPath, configPath);
  }

  for (const key in filesCache) {
    if (key.endsWith('.pdf')) {
      delete filesCache[key];
    }
  }

  let imageDirectoryPath: string;
  if (configImageDir[0] === '/') {
    imageDirectoryPath = path.resolve(
      projectDirectoryPath,
      '.' + configImageDir,
    );
  } else {
    imageDirectoryPath = path.resolve(fileDirectoryPath, configImageDir);
  }
  // Before the first image is written into its directory.
  assertExportMayWrite(notebook, outputFilePath);
  assertExportMayFill(notebook, imageDirectoryPath);

  const useRelativeFilePath = !config['absolute_image_path'];

  if (notebook.config.parserConfig.onWillParseMarkdown) {
    text = await notebook.config.parserConfig.onWillParseMarkdown(text);
  }

  // import external files
  const data = await transformMarkdown(text, {
    fileDirectoryPath,
    projectDirectoryPath,
    useRelativeFilePath,
    filesCache,
    forPreview: false,
    markdownParser: 'pandoc', // NOTE: We need to set this to 'pandoc' here even though we don't use pandoc to parse the markdown.
    forMarkdownExport: true,
    protocolsWhiteListRegExp,
    imageDirectoryPath,
    notebook,
    importChain: newImportChain(sourceFilePath),
  });

  text = data.outputString;

  // replace [CROSSNOTETOC]
  const tocBracketEnabled = data.tocBracketEnabled;
  if (tocBracketEnabled) {
    // [TOC]
    const headings = data.headings;
    const { content: tocMarkdown } = toc(headings, {
      ordered: false,
      depthFrom: 1,
      depthTo: 6,
      tab: '  ',
    });
    text = text.replace(tocMarkerRegExp(), '\n\n' + tocMarkdown + '\n\n');
  }

  // change link path to project '/' path
  // this is actually different from pandoc-convert.coffee
  text = processPaths(
    text,
    fileDirectoryPath,
    projectDirectoryPath,
    useRelativeFilePath,
    protocolsWhiteListRegExp,
  );

  text =
    notebook.config.mathRenderingOption !== 'None'
      ? processMath(text, {
          mathInlineDelimiters: notebook.config.mathInlineDelimiters,
          mathBlockDelimiters: notebook.config.mathBlockDelimiters,
          mathRenderingOnlineService:
            notebook.config.mathRenderingOnlineService,
        })
      : text;

  return await new Promise<string>((resolve, reject) => {
    mkdirp(imageDirectoryPath)
      .then(() => {
        processGraphs(text, {
          fileDirectoryPath,
          projectDirectoryPath,
          imageDirectoryPath,
          imageFilePrefix: computeChecksum(outputFilePath),
          useRelativeFilePath,
          codeChunksData,
          graphsCache,
          addOptionsStr: false,
          cacheBust: false,
          notebook,
        }).then(({ outputString }) => {
          outputString = data.frontMatterString + outputString; // put the front-matter back.

          fs.writeFile(
            outputFilePath,
            outputString,
            { encoding: 'utf-8' },
            (error2) => {
              if (error2) {
                return reject(error2.toString());
              }
              return resolve(outputFilePath);
            },
          );
        });
      })
      .catch((error) => {
        if (error) {
          return reject(error.toString());
        }
      });
  });
}
