import * as fs from 'fs';
import * as path from 'path';
import computeChecksum from '../src/lib/compute-checksum';
import { mkdirSync, track } from '../src/lib/temp';
import { MarkdownEngine } from '../src/markdown-engine';
import { Notebook } from '../src/notebook';
import { NotebookConfig } from '../src/notebook/types';
import * as PDF from '../src/tools/pdf';

/**
 * Where an export of a notebook that is not trusted may write: inside it
 * only. The file of an export is the file of the note, which a link committed
 * in the notebook may lead out of it, and the markdown and the pandoc export
 * write where the front matter of the note says. Each is refused before
 * anything is written, asked for or begun by a save alike. A notebook that is
 * trusted writes as before.
 */
describe('where an export of a notebook that is not trusted writes', () => {
  track();
  let outside: string;
  const victim = () => path.join(outside, 'victim.html');
  const refusal = 'is outside this notebook, which is not trusted';

  beforeEach(() => {
    outside = mkdirSync({ prefix: 'xnote-export-outside-' });
    fs.writeFileSync(victim(), 'VICTIM');
  });

  const newNotebook = () => mkdirSync({ prefix: 'xnote-export-' });

  async function setup(
    trusted: boolean,
    notebookPath: string,
    markdown: string = '# Title\n',
    config: Partial<NotebookConfig> = {},
  ) {
    const filePath = path.join(notebookPath, 'note.md');
    fs.writeFileSync(filePath, markdown);
    const notebook = await Notebook.init({
      notebookPath,
      trusted,
      config: {
        markdownParser: 'markdown-it',
        markdownYoBinaryPath: '',
        ...config,
      },
    });
    return { engine: new MarkdownEngine({ notebook, filePath }), filePath };
  }

  /** The front matter of the note, with `$OUTSIDE` the directory outside. */
  const noteWith = (notebookPath: string, frontMatter: string) =>
    `---\n${frontMatter.replace(
      '$OUTSIDE',
      path.relative(notebookPath, outside).split(path.sep).join('/'),
    )}---\n\n# Title\n`;

  test('the HTML export overwrites no file through a link to outside it', async () => {
    const { engine, filePath } = await setup(false, newNotebook());
    fs.symlinkSync(victim(), path.join(path.dirname(filePath), 'note.html'));
    await expect(engine.htmlExport()).rejects.toThrow(refusal);
    expect(fs.readFileSync(victim(), 'utf-8')).toBe('VICTIM');
  });

  test('the HTML export creates no file through a link to one not there yet', async () => {
    const { engine, filePath } = await setup(false, newNotebook());
    const created = path.join(outside, 'created.html');
    fs.symlinkSync(created, path.join(path.dirname(filePath), 'note.html'));
    await expect(engine.htmlExport()).rejects.toThrow(refusal);
    expect(fs.existsSync(created)).toBe(false);
  });

  test('a notebook that is trusted exports through the link', async () => {
    const { engine, filePath } = await setup(true, newNotebook());
    fs.symlinkSync(victim(), path.join(path.dirname(filePath), 'note.html'));
    await engine.htmlExport();
    expect(fs.readFileSync(victim(), 'utf-8')).not.toBe('VICTIM');
  });

  test('nor through a link the export a save begins names', async () => {
    // `export_on_save` needs no one to ask for it: a save of the note is
    // enough. Its failure is reported, as every failure of it is.
    const { engine, filePath } = await setup(
      false,
      newNotebook(),
      '---\nexport_on_save:\n  html: true\n---\n\n# Title\n',
    );
    fs.symlinkSync(victim(), path.join(path.dirname(filePath), 'note.html'));
    const reported = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await engine.parseMD(await fs.promises.readFile(filePath, 'utf-8'), {
        isForPreview: true,
        useRelativeFilePath: false,
        hideFrontMatter: false,
        triggeredBySave: true,
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(fs.readFileSync(victim(), 'utf-8')).toBe('VICTIM');
      expect(reported).toHaveBeenCalledWith(
        expect.stringContaining('the HTML export of'),
        expect.any(Error),
      );
    } finally {
      reported.mockRestore();
    }
  });

  // Each refuses before it reads the note, so none of the programs it takes
  // has to be installed for these.
  test.each([
    ['Chrome', 'pdf', (engine: MarkdownEngine) => engine.chromeExport()],
    ['Prince', 'pdf', (engine: MarkdownEngine) => engine.princeExport()],
    [
      'eBook',
      'epub',
      (engine: MarkdownEngine) => engine.eBookExport({ fileType: 'epub' }),
    ],
  ])(
    'the %s export overwrites no file through a link to outside it',
    async (_name, extension, exportIt) => {
      const { engine, filePath } = await setup(false, newNotebook());
      fs.symlinkSync(victim(), filePath.replace(/\.md$/, `.${extension}`));
      await expect(exportIt(engine)).rejects.toThrow(refusal);
      expect(fs.readFileSync(victim(), 'utf-8')).toBe('VICTIM');
    },
  );

  describe('the markdown export', () => {
    test('writes not where the front matter of the note says outside it', async () => {
      const leak = path.join(outside, 'leak.md');
      const notebookPath = newNotebook();
      const { engine } = await setup(
        false,
        notebookPath,
        noteWith(notebookPath, 'markdown:\n  path: $OUTSIDE/leak.md\n'),
      );
      await expect(engine.markdownExport()).rejects.toThrow(refusal);
      expect(fs.existsSync(leak)).toBe(false);
    });

    test('makes no image directory outside it', async () => {
      const images = path.join(outside, 'images');
      const notebookPath = newNotebook();
      const { engine } = await setup(
        false,
        notebookPath,
        noteWith(notebookPath, 'markdown:\n  image_dir: $OUTSIDE/images\n'),
      );
      await expect(engine.markdownExport()).rejects.toThrow(refusal);
      expect(fs.existsSync(images)).toBe(false);
    });

    test('a notebook that is trusted writes there', async () => {
      const leak = path.join(outside, 'leak.md');
      const notebookPath = newNotebook();
      const { engine } = await setup(
        true,
        notebookPath,
        noteWith(notebookPath, 'markdown:\n  path: $OUTSIDE/leak.md\n'),
      );
      expect(await engine.markdownExport()).toBe(leak);
      expect(fs.existsSync(leak)).toBe(true);
    });
  });

  describe('what the markdown and the pandoc export write beside their file', () => {
    // A diagram is drawn into the folder of images under a name the note
    // chooses, and the pages of an imported PDF under the checksum of the
    // file: each file is judged where it is written, as a link inside the
    // folder would be written through. The refusal stands in the document in
    // place of the diagram or of the import.
    const PELE = '```pele {filename=evil.png}\nflowchart LR\n  A --> B\n```\n';

    test.each([
      ['markdown', (engine: MarkdownEngine) => engine.markdownExport()],
      ['pandoc', (engine: MarkdownEngine) => engine.pandocExport()],
    ])(
      'an image the %s export draws overwrites no file through a link',
      async (name, exportIt) => {
        const notebookPath = newNotebook();
        const { engine, filePath } = await setup(
          false,
          notebookPath,
          `---\noutput: word_document\n---\n\n${PELE}`,
        );
        fs.mkdirSync(path.join(notebookPath, 'assets'));
        fs.symlinkSync(victim(), path.join(notebookPath, 'assets', 'evil.png'));
        const exported = await exportIt(engine);
        expect(fs.readFileSync(victim(), 'utf-8')).toBe('VICTIM');
        if (name === 'markdown') {
          expect(fs.readFileSync(exported, 'utf-8')).toContain(refusal);
        }
        expect(path.dirname(exported)).toBe(path.dirname(filePath));
      },
    );

    test('a page of an imported PDF overwrites no file through a link', async () => {
      const notebookPath = newNotebook();
      const { engine } = await setup(
        false,
        notebookPath,
        '@import "doc.pdf"\n',
      );
      fs.mkdirSync(path.join(notebookPath, 'assets'));
      const pdf = path.join(notebookPath, 'doc.pdf');
      fs.writeFileSync(pdf, '%PDF-1.4\n%%EOF\n');
      fs.symlinkSync(
        victim(),
        path.join(notebookPath, 'assets', `${computeChecksum(pdf)}_1.svg`),
      );
      const exported = await engine.markdownExport();
      expect(fs.readFileSync(victim(), 'utf-8')).toBe('VICTIM');
      expect(fs.readFileSync(exported, 'utf-8')).toContain(refusal);
    });

    test('the pages of a PDF imported into a preview are kept unjudged', async () => {
      // A preview keeps them in a directory of crossnote's own, outside the
      // notebook by design.
      const notebookPath = newNotebook();
      const { engine } = await setup(
        false,
        notebookPath,
        '@import "doc.pdf"\n',
      );
      fs.writeFileSync(path.join(notebookPath, 'doc.pdf'), '%PDF-1.4\n%%EOF\n');
      const toSVGMarkdown = jest
        .spyOn(PDF, 'toSVGMarkdown')
        .mockResolvedValue('');
      try {
        await engine.parseMD('@import "doc.pdf"\n', {
          isForPreview: true,
          useRelativeFilePath: false,
          hideFrontMatter: false,
        });
        expect(toSVGMarkdown).toHaveBeenCalledTimes(1);
        expect(toSVGMarkdown.mock.calls[0][1]?.mayWrite).toBeUndefined();
      } finally {
        toSVGMarkdown.mockRestore();
      }
    });

    // The image folder is a setting, and may be the directory itself.
    test.each([
      [
        'markdown',
        'markdown:\n  image_dir: /\n',
        {} as Partial<NotebookConfig>,
      ],
      ['pandoc', 'output:\n  word_document: true\n', { imageFolderPath: '.' }],
    ])(
      'the %s export fills an image folder that is the directory itself',
      async (name, frontMatter, config) => {
        const notebookPath = newNotebook();
        const { engine, filePath } = await setup(
          false,
          notebookPath,
          noteWith(notebookPath, frontMatter),
          config,
        );
        const exported =
          name === 'markdown'
            ? await engine.markdownExport()
            : await engine.pandocExport();
        expect(path.dirname(exported)).toBe(path.dirname(filePath));
      },
    );
  });

  describe('the pandoc export', () => {
    const wordDocument = (notebookPath: string) =>
      noteWith(
        notebookPath,
        'output:\n  word_document:\n    path: $OUTSIDE/leak.docx\n',
      );

    test('writes not where the front matter of the note says outside it', async () => {
      const leak = path.join(outside, 'leak.docx');
      const notebookPath = newNotebook();
      const { engine } = await setup(
        false,
        notebookPath,
        wordDocument(notebookPath),
      );
      await expect(engine.pandocExport()).rejects.toThrow(refusal);
      expect(fs.existsSync(leak)).toBe(false);
    });

    test('makes no image directory outside it that the configuration names', async () => {
      // The image folder is a setting, and a workspace may ship its own.
      const images = path.join(outside, 'images');
      const notebookPath = newNotebook();
      const { engine } = await setup(
        false,
        notebookPath,
        noteWith(notebookPath, 'output:\n  word_document: true\n'),
        { imageFolderPath: path.relative(notebookPath, images) },
      );
      await expect(engine.pandocExport()).rejects.toThrow(refusal);
      expect(fs.existsSync(images)).toBe(false);
    });

    test('a notebook that is trusted writes there', async () => {
      const leak = path.join(outside, 'leak.docx');
      const notebookPath = newNotebook();
      const { engine } = await setup(
        true,
        notebookPath,
        wordDocument(notebookPath),
      );
      expect(await engine.pandocExport()).toBe(leak);
      expect(fs.existsSync(leak)).toBe(true);
    });
    test('reads no output YAML through a link to outside it', async () => {
      const secret = path.join(outside, 'secret.yaml');
      fs.writeFileSync(secret, 'output: word_document\n');
      const notebookPath = newNotebook();
      const { engine } = await setup(false, notebookPath, '# Title\n');
      fs.symlinkSync(secret, path.join(notebookPath, '_output.yaml'));
      await expect(engine.pandocExport()).rejects.toThrow(refusal);
      expect(fs.existsSync(path.join(notebookPath, 'note.docx'))).toBe(false);
    });

    test('refuses before the note is transformed', async () => {
      // An imported PDF would start a program to draw its pages.
      const notebookPath = newNotebook();
      const { engine } = await setup(
        false,
        notebookPath,
        noteWith(
          notebookPath,
          'output:\n  word_document:\n    path: $OUTSIDE/leak.docx\n',
        ).replace('# Title', '@import "doc.pdf"'),
      );
      fs.writeFileSync(path.join(notebookPath, 'doc.pdf'), '%PDF-1.4\n%%EOF\n');
      const toSVGMarkdown = jest
        .spyOn(PDF, 'toSVGMarkdown')
        .mockResolvedValue('');
      try {
        await expect(engine.pandocExport()).rejects.toThrow(refusal);
        expect(toSVGMarkdown).not.toHaveBeenCalled();
      } finally {
        toSVGMarkdown.mockRestore();
      }
    });
  });
});
