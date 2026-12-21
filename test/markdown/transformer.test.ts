import { readFileSync, readdirSync } from 'fs';
import * as path from 'path';
import { embeddingsWithoutImportMarkers } from '../fixtures/import-markers';
import { transformMarkdown } from '../../src/markdown-engine/transformer';
import { Notebook } from '../../src/notebook/index';

const testCases = readdirSync(path.join(__dirname, './test-files'))
  .map((fileName) => {
    if (fileName.match(/\.expect\.md/)) {
      return [fileName.replace(/\.expect\./, '.'), fileName];
    }
  })
  .filter((x) => !!x);

describe('test markdown transformer', () => {
  testCases.forEach((arr) => {
    if (!arr) {
      return;
    }
    const [inputFileName, expectFileName] = arr;

    test(`transformMarkdown() correctly transforms ${inputFileName}`, async () => {
      const notebook = await Notebook.init({
        notebookPath: path.resolve(__dirname, './test-files'),
        config: {
          markdownParser: 'markdown-it',
        },
      });
      const transform = async (markdown: string) => {
        return await transformMarkdown(markdown, {
          notebook,
          forPreview: true,
          fileDirectoryPath: path.join(__dirname, './test-files'),
          projectDirectoryPath: path.join(__dirname, './test-files'),
          filesCache: {},
          useRelativeFilePath: false,
          protocolsWhiteListRegExp: /^(https?)/,
          forJest: true,
          timestamp: 12345,
        });
      };

      const markdown = readFileSync(
        path.join(__dirname, './test-files', inputFileName),
        'utf-8',
      );
      const expected = readFileSync(
        path.join(__dirname, './test-files', expectFileName),
        'utf-8',
      );
      const { outputString } = await transform(markdown);
      // The markers of an imported file carry the token of the rendering and
      // the directory of the file, which an expected file cannot hold.
      expect(embeddingsWithoutImportMarkers(outputString).trim()).toEqual(
        expected.trim(),
      );
    });
  });
});
