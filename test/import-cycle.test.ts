import * as fs from 'fs';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { MarkdownEngine } from '../src/markdown-engine';
import {
  importFileKey,
  MAX_IMPORT_DEPTH,
  MAX_PAGE_IMPORTS,
  newImportChain,
} from '../src/markdown-engine/transformer';
import { Notebook } from '../src/notebook';

/** The markdown the last `pandoc` was handed. */
let mockGivenToPandoc: string | undefined;

jest.mock('child_process', () => ({
  execFile: jest.fn(
    (
      _file: string,
      _args: string[],
      _options: unknown,
      callback: (error: null) => void,
    ) => {
      setImmediate(() => callback(null));
      return {
        stdin: {
          end(input: string) {
            mockGivenToPandoc = input;
          },
        },
      };
    },
  ),
}));

/**
 * A markdown file that imported itself, directly or through other files, was
 * imported without end until the process ran out of memory
 * (crossnote#656).
 */

/** How the preview shows what went wrong with an import. */
const errorOf = (text: string) =>
  `<pre class="language-text">Error: ${text}</pre>`;
/** How it shows what went wrong with an embed in a line of text. */
const embedErrorOf = (text: string) =>
  `<div class="wikilink-embed-content wikilink-embed-error">${text}</div>`;

track();

describe('imports that cycle or nest too deep', () => {
  let tmp: string;
  let nb: Notebook;

  beforeAll(async () => {
    tmp = mkdirSync({ prefix: 'xnote-import-cycle-' });
    nb = await Notebook.init({
      notebookPath: tmp,
      config: { markdownParser: 'markdown-it' },
    });
  });

  const write = (name: string, markdown: string) =>
    fs.writeFileSync(path.join(tmp, name), markdown);

  /** The HTML of the preview of the file `name`, as the extension shows it. */
  async function preview(name: string): Promise<string> {
    const filePath = path.join(tmp, name);
    const engine = new MarkdownEngine({ notebook: nb, filePath });
    const { html } = await engine.parseMD(fs.readFileSync(filePath, 'utf8'), {
      useRelativeFilePath: false,
      isForPreview: true,
      hideFrontMatter: false,
      fileDirectoryPath: tmp,
    });
    return html;
  }

  /** How often `text` is in `html`. */
  const times = (html: string, text: string) => html.split(text).length - 1;

  test('a file that imports itself shows an error where it does, and nothing twice', async () => {
    write('a.md', '@import "a.md"\n\nA body\n');
    const html = await preview('a.md');

    expect(html).toContain(
      errorOf('Circular import: "a.md" is already being imported'),
    );
    expect(times(html, 'A body')).toBe(1);
  });

  test('two files that import each other each show the other once, and an error', async () => {
    write('a.md', '@import "b.md"\n\nA body\n');
    write('b.md', '@import "a.md"\n\nB body\n');

    const a = await preview('a.md');
    expect(times(a, 'A body')).toBe(1);
    expect(times(a, 'B body')).toBe(1);
    expect(a).toContain(
      errorOf('Circular import: "a.md" is already being imported'),
    );

    const b = await preview('b.md');
    expect(times(b, 'B body')).toBe(1);
    expect(times(b, 'A body')).toBe(1);
    expect(b).toContain(
      errorOf('Circular import: "b.md" is already being imported'),
    );
  });

  test('a cycle of three files is cut where it closes', async () => {
    write('a.md', '@import "b.md"\n\nA body\n');
    write('b.md', '@import "c.md"\n\nB body\n');
    write('c.md', '@import "a.md"\n\nC body\n');
    const html = await preview('a.md');

    expect(times(html, 'A body')).toBe(1);
    expect(times(html, 'B body')).toBe(1);
    expect(times(html, 'C body')).toBe(1);
    expect(html).toContain(
      errorOf('Circular import: "a.md" is already being imported'),
    );
  });

  test('a cycle below the file of the page, which is not part of it, is cut too', async () => {
    write('a.md', '@import "b.md"\n\nA body\n');
    write('b.md', '@import "c.md"\n\nB body\n');
    write('c.md', '@import "b.md"\n\nC body\n');
    const html = await preview('a.md');

    expect(times(html, 'A body')).toBe(1);
    expect(times(html, 'B body')).toBe(1);
    expect(times(html, 'C body')).toBe(1);
    expect(html).toContain(
      errorOf('Circular import: "b.md" is already being imported'),
    );
  });

  test('a file imported again from another place, outside a cycle, still is', async () => {
    // a imports b, c and b again; b and c both import d.
    write(
      'a.md',
      '@import "b.md"\n\n@import "c.md"\n\n@import "b.md"\n\nA body\n',
    );
    write('b.md', '@import "d.md"\n\nB body\n');
    write('c.md', '@import "d.md"\n\nC body\n');
    write('d.md', 'D body\n');
    const html = await preview('a.md');

    expect(html).not.toContain('Circular import');
    expect(times(html, 'D body')).toBe(3);
    expect(times(html, 'B body')).toBe(2);
    expect(times(html, 'C body')).toBe(1);
  });

  test(`a chain of imports is cut after ${MAX_IMPORT_DEPTH} levels`, async () => {
    const files = Array.from(
      { length: MAX_IMPORT_DEPTH + 1 },
      (_, i) => `c${i}.md`,
    );
    files.forEach((file, i) =>
      write(
        file,
        i === files.length - 1
          ? 'END\n'
          : `@import "${files[i + 1]}"\n\nlevel ${i}\n`,
      ),
    );
    write('a.md', '@import "c0.md"\n\nA body\n');
    const html = await preview('a.md');

    expect(html).toContain(`level ${MAX_IMPORT_DEPTH - 1}`);
    expect(html).not.toContain(`level ${MAX_IMPORT_DEPTH}`);
    expect(html).toContain(
      errorOf(
        `Imports are nested more than ${MAX_IMPORT_DEPTH} deep: "c${MAX_IMPORT_DEPTH}.md"`,
      ),
    );
  });

  // Creating a symbolic link needs a privilege on Windows.
  const withSymlink = process.platform === 'win32' ? test.skip : test;
  withSymlink(
    'a file reached under another name is that name on the way down',
    async () => {
      // `link.md` is `a.md`: the file of the page is not known under that name,
      // so it is imported once, and the import inside it meets the name again.
      write('a.md', '@import "link.md"\n\nA body\n');
      fs.symlinkSync(path.join(tmp, 'a.md'), path.join(tmp, 'link.md'));
      const html = await preview('a.md');

      expect(html).toContain(
        errorOf('Circular import: "link.md" is already being imported'),
      );
      expect(times(html, 'A body')).toBe(2);
    },
  );

  test('the pandoc export, which writes an import out as what it imports', async () => {
    write(
      'a.md',
      '---\noutput: word_document\n---\n\n@import "a.md"\n\nA body\n',
    );
    const engine = new MarkdownEngine({
      notebook: nb,
      filePath: path.join(tmp, 'a.md'),
    });
    mockGivenToPandoc = undefined;
    await engine.pandocExport();
    const given = mockGivenToPandoc ?? '';

    expect(given).toContain(
      'Circular import: &quot;a.md&quot; is already being imported',
    );
    expect(times(given, 'A body')).toBe(1);
  });

  test('the markdown export', async () => {
    write('a.md', '@import "a.md"\n\nA body\n');
    const engine = new MarkdownEngine({
      notebook: nb,
      filePath: path.join(tmp, 'a.md'),
    });
    const exported = fs.readFileSync(await engine.markdownExport({}), 'utf8');

    expect(exported).toContain('Circular import: &quot;a.md&quot;');
    expect(times(exported, 'A body')).toBe(1);
  });

  test('a file that embeds itself in a line of text shows an error there', async () => {
    write('a.md', 'Hi ![[a]] there\n\nA body\n');
    const html = await preview('a.md');

    expect(html).toContain(
      embedErrorOf('Circular import: "a.md" is already being imported'),
    );
    expect(times(html, 'A body')).toBe(1);
  });

  test('two files that embed each other in their text each show the other once', async () => {
    write('a.md', 'Hi ![[b]] there\n\nA body\n');
    write('b.md', 'Hi ![[a]] there\n\nB body\n');

    const a = await preview('a.md');
    expect(times(a, 'A body')).toBe(1);
    expect(times(a, 'B body')).toBe(1);
    expect(a).toContain(
      embedErrorOf('Circular import: "a.md" is already being imported'),
    );

    const b = await preview('b.md');
    expect(times(b, 'B body')).toBe(1);
    expect(times(b, 'A body')).toBe(1);
    expect(b).toContain(
      embedErrorOf('Circular import: "b.md" is already being imported'),
    );
  });

  test('a file embedded in a line that embeds itself is cut inside', async () => {
    write('a.md', 'Hi ![[b]] there\n\nA body\n');
    write('b.md', 'Hi ![[b]] there\n\nB body\n');
    const html = await preview('a.md');

    expect(times(html, 'A body')).toBe(1);
    expect(times(html, 'B body')).toBe(1);
    expect(html).toContain(
      embedErrorOf('Circular import: "b.md" is already being imported'),
    );
  });

  test('a cycle through an import and an embed ends', async () => {
    // a imports b, b embeds c, and c embeds b again.
    write('a.md', '@import "b.md"\n\nA body\n');
    write('b.md', 'Hi ![[c]] there\n\nB body\n');
    write('c.md', 'Hi ![[b]] there\n\nC body\n');
    const html = await preview('a.md');

    expect(times(html, 'A body')).toBe(1);
    expect(times(html, 'B body')).toBe(2);
    expect(times(html, 'C body')).toBe(1);
    expect(html).toContain(
      embedErrorOf('Circular import: "c.md" is already being imported'),
    );
  });

  test(`embeds in lines of text are refused after ${MAX_IMPORT_DEPTH} levels too`, async () => {
    const files = Array.from(
      { length: MAX_IMPORT_DEPTH + 2 },
      (_, i) => `e${i}.md`,
    );
    files.forEach((file, i) =>
      write(
        file,
        i === files.length - 1
          ? 'END\n'
          : `Hi ![[${files[i + 1]}]] there\n\nlevel ${i}\n`,
      ),
    );
    const html = await preview('e0.md');

    expect(times(html, 'level 0')).toBe(1);
    expect(html).toContain(`level ${MAX_IMPORT_DEPTH}`);
    expect(html).not.toContain(`level ${MAX_IMPORT_DEPTH + 1}`);
    expect(html).not.toContain('END');
    expect(html).toContain(
      embedErrorOf(
        `Imports are nested more than ${MAX_IMPORT_DEPTH} deep: "e${
          MAX_IMPORT_DEPTH + 1
        }.md"`,
      ),
    );
  });

  test(`a page imports at most ${MAX_PAGE_IMPORTS} files in all, an embed in a line included`, async () => {
    // The page has one import left: it goes into the first embed of `x`, whose
    // own import and whose second embed are past the limit.
    const near = MAX_PAGE_IMPORTS - 1;
    const files = Array.from({ length: near }, (_, i) => `f${i}.md`);
    files.forEach((file, i) => write(file, `file ${i}\n`));
    write('x.md', '@import "y.md"\n\nX body\n');
    write('y.md', 'Y body\n');
    write(
      'a.md',
      files.map((file) => `@import "${file}"`).join('\n\n') +
        '\n\nHi ![[x]] there\n\nHi ![[x]] again\n',
    );
    const html = await preview('a.md');
    const past = `More than ${MAX_PAGE_IMPORTS} files are imported into this page: `;

    expect(times(html, `>file ${near - 1}<`)).toBe(1);
    expect(times(html, 'X body')).toBe(1);
    expect(html).not.toContain('Y body');
    // What the file embedded imports counts for the page.
    expect(html).toContain(errorOf(`${past}"y.md"`));
    expect(html).toContain(embedErrorOf(`${past}"x.md"`));
  }, 60000);

  test('a file that imports twelve sections of itself is not work without end', async () => {
    // A section import transforms the whole file before its section is cut
    // out of it, and the file holds all twelve imports: without the limit
    // that took 3 s for seven sections and half a minute for eight.
    const sections = Array.from({ length: 12 }, (_, i) => i + 1);
    write(
      'a.md',
      sections.map((k) => `@import "a.md#s${k}"\n`).join('\n') +
        '\n' +
        sections.map((k) => `## s${k}\n\nbody of section ${k}\n`).join('\n'),
    );
    const html = await preview('a.md');

    expect(html).toContain('body of section 1');
    expect(html).toContain(
      errorOf(
        `More than ${MAX_PAGE_IMPORTS} files are imported into this page: "a.md#s12"`,
      ),
    );
  }, 60000);

  test('a section of the file is imported into the file', async () => {
    // The whole file is imported before its section is cut out of it, and
    // the file holds this import: it is cut inside, outside the section.
    write(
      'a.md',
      '@import "a.md#Two"\n\n# One\n\nBody one\n\n# Two\n\nBody two\n',
    );
    const html = await preview('a.md');

    expect(html).not.toContain('Circular import');
    expect(times(html, 'Body one')).toBe(1);
    expect(times(html, 'Body two')).toBe(2);
  });

  test('a block of the file is imported into the file', async () => {
    write('a.md', '![[a#^blk]]\n\nOne paragraph ^blk\n\nBody two\n');
    const html = await preview('a.md');

    expect(html).not.toContain('Circular import');
    expect(times(html, 'One paragraph')).toBe(2);
    expect(times(html, 'Body two')).toBe(1);
  });

  test('a range of lines of the file is imported into the file', async () => {
    write(
      'a.md',
      '@import "a.md" {line_begin=6 line_end=7}\n\n# One\n\nBody one\n\n# Two\n\nBody two\n',
    );
    const html = await preview('a.md');

    expect(html).not.toContain('Circular import');
    expect(times(html, 'Body one')).toBe(1);
    expect(times(html, 'Body two')).toBe(1);
  });

  test('a section of the file is embedded in a line of the file', async () => {
    write(
      'a.md',
      'Intro ![[a#Two]] end\n\n# One\n\nBody one\n\n# Two\n\nBody two\n',
    );
    const html = await preview('a.md');

    expect(html).not.toContain('Circular import');
    expect(times(html, 'Body one')).toBe(1);
    expect(times(html, 'Body two')).toBe(2);
  });

  test('a section of the file that embeds itself is cut inside', async () => {
    write('a.md', '# Two\n\nHi ![[a#Two]] there\n\nBody two\n');
    const html = await preview('a.md');

    expect(times(html, 'Body two')).toBe(2);
    expect(html).toContain(
      embedErrorOf('Circular import: "a.md#Two" is already being imported'),
    );
  });
});

describe('what tells a file from another in a chain of imports', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  afterAll(() => {
    Object.defineProperty(process, 'platform', platform);
  });
  /** `process.platform` cannot be assigned to: it is defined anew. */
  const on = (name: string) => {
    Object.defineProperty(process, 'platform', {
      value: name,
      configurable: true,
    });
  };

  test.each(['linux', 'darwin'])(
    'on %s two names that differ in case are two files',
    (name) => {
      on(name);
      expect(importFileKey('/notes/A.md')).not.toBe(
        importFileKey('/notes/a.md'),
      );
    },
  );

  test('on Windows a name is the same in another case', () => {
    on('win32');
    expect(importFileKey('/notes/A.md')).toBe(importFileKey('/notes/a.md'));
    expect(importFileKey('/notes/A.md')).not.toBe(importFileKey('/notes/b.md'));
  });

  test('on macOS a name is the same in another Unicode form', () => {
    on('darwin');
    expect(importFileKey('/notes/café.md')).toBe(
      importFileKey('/notes/cafe\u0301.md'),
    );
  });

  test('the chain of a page holds its own file', () => {
    on('linux');
    expect([...newImportChain('/notes/a.md')]).toEqual([
      importFileKey('/notes/a.md'),
    ]);
  });
});
