import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { load } from 'cheerio';
import { toggleTaskCheckboxLine } from '../src/lib/task-checkbox';
import { Notebook } from '../src/notebook';

const MARKER = /^\[[ xX]\]$/;
const OPTIONS = {
  useRelativeFilePath: false,
  isForPreview: true,
  hideFrontMatter: true,
} as const;

describe('a task checkbox anywhere in a line', () => {
  let notebookPath: string;
  let notebook: Notebook;

  beforeEach(async () => {
    notebookPath = await fs.mkdtemp(
      path.join(os.tmpdir(), 'crossnote-task-checkbox-'),
    );
    await fs.writeFile(path.join(notebookPath, 'note.md'), '');
    await fs.writeFile(path.join(notebookPath, 'other.md'), '- [ ] other\n');
    await fs.writeFile(path.join(notebookPath, 'part.md'), '- [x] part\n');
    notebook = await Notebook.init({
      notebookPath,
      config: { markdownParser: 'markdown-it', enableTaskCheckboxSyntax: true },
    });
  });

  afterEach(async () => {
    await fs.rm(notebookPath, { recursive: true, force: true });
  });

  type Checkbox = {
    line: number | null;
    offset: number | null;
    checked: boolean;
    leading: boolean;
    inTaskItem: boolean;
    embedded: boolean;
  };

  /** The checkboxes of the page the preview renders, with what they name. */
  type PreviewOptions = {
    useRelativeFilePath: boolean;
    isForPreview: boolean;
    hideFrontMatter: boolean;
  };

  const checkboxesOf = async (
    markdown: string,
    file = 'note.md',
    of: Notebook = notebook,
    options: PreviewOptions = OPTIONS,
  ): Promise<Checkbox[]> => {
    const { html } = await of
      .getNoteMarkdownEngine(file)
      .parseMD(markdown, options);
    const $ = load(html);
    return $('input.task-list-item-checkbox')
      .map((_, element) => {
        const line = $(element).attr('data-source-line');
        const offset = $(element).attr('data-checkbox-offset');
        const parent = $(element).parent();
        return {
          line: line === undefined ? null : Number(line),
          offset: offset === undefined ? null : Number(offset),
          checked: $(element).attr('checked') !== undefined,
          leading: $(element).hasClass('task-list-item-leading'),
          inTaskItem: parent.is('li.task-list-item'),
          embedded: $(element).parents('.wikilink-embed-content').length > 0,
        };
      })
      .get();
  };

  /**
   * The line and the column of `[` of every checkbox of the note itself that
   * names a line — an embedded note's name the lines of their own file.
   */
  const located = async (
    markdown: string,
    file = 'note.md',
    of?: Notebook,
    options?: PreviewOptions,
  ): Promise<Array<[number, number, boolean]>> =>
    (await checkboxesOf(markdown, file, of, options))
      .filter(
        (checkbox) =>
          !checkbox.embedded &&
          checkbox.line !== null &&
          checkbox.offset !== null,
      )
      .map((checkbox) => [
        checkbox.line as number,
        checkbox.offset as number,
        checkbox.checked,
      ]);

  describe('names the line and the column of its marker', () => {
    test.each([
      [
        'in prose',
        'a [ ] b [x] c\n',
        [
          [1, 2, false],
          [1, 8, true],
        ],
      ],
      ['in a heading', '# Done [x]\n', [[1, 7, true]]],
      [
        'in a heading with an anchor written after it',
        '# Done [x] {#custom}\n',
        [[1, 7, true]],
      ],
      [
        'on the lines of a paragraph',
        'a [ ] b\nc [X] d\n',
        [
          [1, 2, false],
          [2, 2, true],
        ],
      ],
      [
        'on the lines of a list item',
        '- a\n  b [ ]\n  c [x]\n',
        [
          [2, 4, false],
          [3, 4, true],
        ],
      ],
      [
        'after the bullet of a quoted list item',
        '> - [ ] task\n',
        [[1, 4, false]],
      ],
      [
        'after the bullet of an indented ordered list item',
        '  1) [x] task\n',
        [[1, 5, true]],
      ],
      [
        'in a table',
        '| a | b [ ] |\n|---|---|\n| [x] | c [ ] d |\n| [ ] | [ ] |\n',
        [
          [1, 8, false],
          [3, 2, true],
          [3, 10, false],
          [4, 2, false],
          [4, 8, false],
        ],
      ],
      [
        'in a cell after an escaped pipe',
        '| a \\| [ ] |\n|---|\n',
        [[1, 7, false]],
      ],
      [
        'in a cell after one that has none',
        '| q | [x](a) | [x] |\n|---|---|---|\n',
        [[1, 15, true]],
      ],
      [
        'in a cell whose text the cell before ends with',
        '| a \\| y | y \\| y [ ] |\n|---|---|\n',
        [[1, 18, false]],
      ],
      [
        'after the bullet, and in the text of the item',
        '- [x] done [ ] todo\n',
        [
          [1, 2, true],
          [1, 11, false],
        ],
      ],
      [
        'in a loose list',
        '- [ ] a\n\n- [X] b\n',
        [
          [1, 2, false],
          [3, 2, true],
        ],
      ],
      [
        'after a code span over a line break',
        'a `[ ]\nb` [ ] c',
        [[2, 3, false]],
      ],
      [
        'after a code element closes',
        '<code>a [ ] b</code> [x]',
        [[1, 21, true]],
      ],
      [
        'before a bracket, as the extension read it',
        '[ ][x]\n',
        [[1, 0, false]],
      ],
      ['after an escaped backslash', 'a \\\\ b [ ] c\n', [[1, 7, false]]],
      ['before an escaped backslash', '[ ] a \\\\ b\n', [[1, 0, false]]],
      [
        'in a cell after one with an escaped backslash',
        '| x [ ] y \\\\ z | x [ ] |\n|---|---|\n',
        [
          [1, 4, false],
          [1, 19, false],
        ],
      ],
      [
        'in a cell before one with an escaped backslash',
        '| [x] \\\\ | [x] |\n|---|---|\n',
        [
          [1, 2, true],
          [1, 11, true],
        ],
      ],
      ['in brackets that are no link', '[a [x] b][nope]', [[1, 3, true]]],
      ['after an inline embed', '![[other]] [ ] task', [[1, 11, false]]],
      [
        'after a leading marker the transformer rewrote, twice',
        '- [x] done [ ] todo [ ] later',
        [
          [1, 2, true],
          [1, 11, false],
          [1, 20, false],
        ],
      ],
      ['before an inline embed', '[ ] task ![[other]]', [[1, 0, false]]],
      [
        'after a lone CR',
        'a\rb [ ]\r- [x] task\n',
        [
          [2, 2, false],
          [3, 2, true],
        ],
      ],
      ['in a file with CRLF line endings', 'a\r\nb [ ]\r\n', [[2, 2, false]]],
      // The transformer's own checkbox: its line is counted as VS Code counts.
      [
        'a task list item on the line after one that ends with a lone CR',
        'a\rb\n- [x] task\n',
        [[3, 2, true]],
      ],
      [
        'after front matter',
        '---\ntitle: note\n---\na [ ] b\n',
        [[4, 2, false]],
      ],
    ])('%s', async (_name, markdown, expected) => {
      const found = await located(markdown);
      expect(found).toEqual(expected);
      // Each names a marker of the note, and only that one is toggled.
      // Lines are counted as VS Code counts them.
      const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
      const toggled = lines.map((line, index) => {
        const columns = found
          .filter(([at]) => at === index + 1)
          .map(([, offset]) => offset)
          .sort((a, b) => b - a);
        for (const column of columns) {
          expect(line.slice(column, column + 3)).toMatch(MARKER);
          lines[index] = toggleTaskCheckboxLine(line, column) ?? line;
        }
        return lines[index];
      });
      expect(toggled.join('\n')).not.toBe(markdown);
    });
  });

  // The front matter is parsed as a code block before the lines of the note.
  describe('after a front matter shown as code', () => {
    let code: Notebook;
    const SHOWN = { ...OPTIONS, hideFrontMatter: false } as const;
    const FRONT_MATTER = '---\ntitle: note\na: b\n---\n';

    beforeEach(async () => {
      code = await Notebook.init({
        notebookPath,
        config: {
          markdownParser: 'markdown-it',
          enableTaskCheckboxSyntax: true,
          frontMatterRenderingOption: 'code',
        },
      });
    });

    test.each([
      [
        'in prose',
        '[ ] first\nx\ny\nz\n[ ] ninth\n',
        [
          [5, 0, false],
          [9, 0, false],
        ],
      ],
      ['in a task list item', '- [ ] task\n', [[5, 2, false]]],
      ['in a heading', '# Done [x]\n', [[5, 7, true]]],
      [
        'in a table',
        '| a | b [ ] |\n|---|---|\n| [x] | c [ ] d |\n',
        [
          [5, 8, false],
          [7, 2, true],
          [7, 10, false],
        ],
      ],
      [
        'after a line the transformer rewrote',
        '- [x] done [ ] todo\n',
        [
          [5, 2, true],
          [5, 11, false],
        ],
      ],
    ])('%s', async (_name, body, expected) => {
      expect(
        await located(FRONT_MATTER + body, 'note.md', code, SHOWN),
      ).toEqual(expected);
    });

    test('the front matter itself has none', async () => {
      expect(
        await located('---\na: [ ]\n---\n', 'note.md', code, SHOWN),
      ).toEqual([]);
    });
  });

  describe('in the title of a callout', () => {
    test('is shown and names no line', async () => {
      const markdown = 'line 1 [ ]\nx\ny\nz\n> [!note] Title [ ]\n> body [x]\n';
      expect(await located(markdown)).toEqual([
        [1, 7, false],
        [6, 7, true],
      ]);
      const { html } = await notebook
        .getNoteMarkdownEngine('note.md')
        .parseMD(markdown, OPTIONS);
      const $ = load(html);
      expect($('.callout-title input.task-list-item-checkbox')).toHaveLength(1);
      expect(
        $('.callout-title input.task-list-item-checkbox').attr(
          'data-source-line',
        ),
      ).toBeUndefined();
    });

    test('of a callout that folds', async () => {
      const markdown = '> [!note]- Title [ ]\n';
      const { html } = await notebook
        .getNoteMarkdownEngine('note.md')
        .parseMD(markdown, OPTIONS);
      const $ = load(html);
      expect(
        $('summary.callout-title input.task-list-item-checkbox'),
      ).toHaveLength(1);
      expect(
        $('summary.callout-title input.task-list-item-checkbox').attr(
          'data-source-line',
        ),
      ).toBeUndefined();
    });
  });

  describe('the lines of the note the host gives', () => {
    /** What the one checkbox of `markdown` names, given these lines of it. */
    const named = async (markdown: string, sourceLines: unknown) => {
      const html = notebook.renderMarkdown(markdown, {
        isForPreview: true,
        sourceLines: sourceLines as string[],
      });
      return load(html)('input.task-list-item-checkbox').attr(
        'data-source-line',
      );
    };

    test('are where its line and column are read', async () => {
      expect(await named('a [ ] b\n', ['a [ ] b'])).toBe('1');
      expect(await named('a [ ] b\n', ['a [ ] b', null])).toBe('1');
    });

    test('name no line when they are not given', async () => {
      expect(await named('a [ ] b\n', undefined)).toBeUndefined();
      // A string is not lines: its characters are not lines either.
      expect(await named('[ ] a\n', '[x] a')).toBeUndefined();
      expect(await named('[ ] a\n', {})).toBeUndefined();
    });

    test('a line that is not a string is passed over', async () => {
      expect(await named('a [ ] b\n', [null])).toBeUndefined();
    });
  });

  describe('stays text where the parser reads something else', () => {
    test.each([
      // A link is a link with the option on too: its text is the text of the
      // link, marker included.
      [
        'the text of a link',
        '[a [ ] b](a.md) and [a [x] b][ref]\n\n[ref]: a.md',
      ],
      [
        'a marker right before the end of the text of a link',
        '[see [x]](a.md)',
      ],
      [
        'the value of an attribute',
        '# H {title="[x]"}\n\n[t](a.md){title="[x]"}\n\n![i](a.png){title="[x]"}\n',
      ],
      ['the end of a bare address', 'www.example.com/[x]'],
      ['the text of a style element', 'a <style>[ ]</style> b'],
      ['the text of a textarea element', 'a <textarea>[ ]</textarea> b'],
      ['a code span', '`[ ]` and `[x]`'],
      ['a code span over a line break', 'a `[ ]\nb` and c'],
      ['an escaped bracket', '\\[ ] and \\[x]'],
      ['an inline formula', '$[ ]$ and $[x]$'],
      ['the alt text of an image', '![a [ ] b](x.png) and ![ ](x.png)'],
      ['a link', '[ ](a.md) and [x](a.md)'],
      ['a wikilink', '[[x]] and [[note#x]]'],
      ['a possible definition of a link that is not blank', 'a\n\nb [x]: a.md'],
      ['an open code element', '<code>a [ ] b</code>'],
      [
        'an open pre element around a code element',
        '<pre>a<code>b</code>c [ ]</pre>',
      ],
      ['a self-closing code element', '<code/>a [ ]'],
      ['a marker that is not one', '[/] and [-] and [y]'],
      ['an indented code block', '    a [ ] b'],
    ])('%s', async (_name, markdown) => {
      expect(await located(markdown)).toEqual([]);
      const { html } = await notebook
        .getNoteMarkdownEngine('note.md')
        .parseMD(markdown, OPTIONS);
      expect(html).not.toContain('task-list-item-checkbox');
      // Each is what it is with the option off.
      if (_name === 'the alt text of an image') {
        expect(html).toContain('alt="a [ ] b"');
      } else if (_name === 'the text of a link') {
        expect(html).toContain('>a [ ] b</a>');
        expect(html).toContain('>a [x] b</a>');
      } else if (
        _name === 'a marker right before the end of the text of a link'
      ) {
        expect(html).toContain('>see [x]</a>');
      } else if (_name === 'the value of an attribute') {
        expect(html.match(/title="\[x\]"/g)).toHaveLength(3);
      } else if (_name === 'the end of a bare address') {
        expect(html).toContain('>www.example.com/[x]</a>');
      } else if (_name === 'the text of a style element') {
        expect(html).toContain('<style>[ ]</style>');
      } else if (_name === 'the text of a textarea element') {
        expect(html).toContain('<textarea>[ ]</textarea>');
      }
    });

    test.each([
      ['a fenced code block', '```md\n- [ ] task\na [ ] b\n```\n'],
      ['an HTML block', '<div>\n[ ] a\n</div>\n'],
      ['a formula block', '$$\n[ ] a\n$$\n'],
      ['a definition list of links', '[x]: a.md\n\nb\n'],
    ])('%s', async (_name, markdown) => {
      expect(await checkboxesOf(markdown)).toEqual([]);
    });
  });

  // The page of an export marks the checkbox that takes the place of its
  // item's bullet; the webview marks the preview the same way.
  describe('in an export', () => {
    test('marks the checkbox that leads its item, and only it', async () => {
      const markdown = [
        '- [x] done [ ] todo',
        '',
        '> - [ ] task',
        '',
        '- more [ ] here',
        '',
        '- [ ] first',
        '',
        '- [x] second',
        '',
        '| [ ] | x |',
        '|---|---|',
        '',
      ].join('\n');
      const engine = notebook.getNoteMarkdownEngine('note.md');
      const { html: body } = await engine.parseMD(markdown, {
        useRelativeFilePath: false,
        isForPreview: false,
        hideFrontMatter: true,
      });
      const html = await engine.generateHTMLTemplateForExport(
        body,
        {},
        {
          isForPrint: false,
          isForPrince: false,
          offline: false,
          embedLocalImages: false,
        },
      );
      const $ = load(html);
      expect($('input.task-list-item-checkbox')).toHaveLength(7);
      expect($('li.task-list-item')).toHaveLength(4);
      const leading = $('input.task-list-item-leading')
        .map((_, element) => $(element).parent().text().trim().split(/\s+/)[0])
        .get();
      // The loose items' checkboxes lead inside their paragraph.
      expect(leading).toEqual(['done', 'task', 'first', 'second']);
      // A checkbox in the middle of an item is left to the text: the page
      // has the style that keeps the themes from pulling it into the place of
      // the bullet.
      expect(html).toContain(
        'input.task-list-item-checkbox:not(.task-list-item-leading)',
      );
    });

    test('a page without a checkbox has no style for one', async () => {
      const engine = notebook.getNoteMarkdownEngine('note.md');
      const html = await engine.generateHTMLTemplateForExport(
        '<p>text</p>',
        {},
        {
          isForPrint: false,
          isForPrince: false,
          offline: false,
          embedLocalImages: false,
        },
      );
      expect(html).not.toContain('task-list-item-checkbox');
    });

    test('a list that was imported is marked the same way, though it names no line', async () => {
      const engine = notebook.getNoteMarkdownEngine('note.md');
      // An imported file is rendered without a source map: no line to name.
      const { html: body } = await engine.parseMD(
        '@import "part.md"\n',
        OPTIONS,
      );
      const shown = load(body);
      expect(shown('li input.task-list-item-checkbox')).toHaveLength(1);
      expect(
        shown('input.task-list-item-checkbox').attr('data-source-line'),
      ).toBeUndefined();
      expect(shown('li.task-list-item')).toHaveLength(0);

      const html = await engine.generateHTMLTemplateForExport(
        body,
        {},
        {
          isForPrint: false,
          isForPrince: false,
          offline: false,
          embedLocalImages: false,
        },
      );
      const exported = load(html);
      expect(
        exported('li.task-list-item input.task-list-item-leading'),
      ).toHaveLength(1);
    });
  });

  // The section of the footnotes is made after the lines of the note are
  // read: a checkbox of an inline footnote is shown, not clicked.
  test('a checkbox in an inline footnote names no line', async () => {
    expect(await located('Text ^[fn [ ] here]\n')).toEqual([]);
    const { html } = await notebook
      .getNoteMarkdownEngine('note.md')
      .parseMD('Text ^[fn [ ] here]\n', OPTIONS);
    const $ = load(html);
    expect($('.footnotes input.task-list-item-checkbox')).toHaveLength(1);
    expect(
      $('.footnotes input.task-list-item-checkbox').attr('data-source-line'),
    ).toBeUndefined();
  });

  describe('the option', () => {
    test('is off unless the notebook says otherwise', async () => {
      const plain = await Notebook.init({
        notebookPath,
        config: { markdownParser: 'markdown-it' },
      });
      const { html } = await plain
        .getNoteMarkdownEngine('note.md')
        .parseMD('- [ ] task [ ] and a [x] b\n', OPTIONS);
      // The task list of GFM is the transformer's, as before.
      expect(html).toContain('task-list-item-checkbox');
      expect(html).toContain('[ ] and a [x] b');
    });
  });

  describe('what is not clicked', () => {
    test('an imported file has no line to name', async () => {
      const found = await checkboxesOf('@import "part.md"\n');
      expect(found).toHaveLength(1);
      expect(found[0].line).toBeNull();
    });

    test('an embedded note names the lines of its own file', async () => {
      const found = await checkboxesOf('a ![[other]] b\n');
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ line: 1, offset: 2, embedded: true });
    });

    test('a render without a source map', async () => {
      const html = notebook.renderMarkdown('a [ ] b\n', {
        isForPreview: false,
      });
      expect(html).toContain('task-list-item-checkbox');
      expect(html).not.toContain('data-source-line');
    });

    // Between two stretches the transformer rewrote there is no saying where
    // a marker stands in the line of the note.
    test('a marker between two inline embeds', async () => {
      expect(await located('a ![[other]] [ ] ![[other]] b\n')).toEqual([]);
      const found = await checkboxesOf('a ![[other]] [ ] ![[other]] b\n');
      // The marker is a checkbox still, shown; the embeds' are their own.
      expect(found.filter((checkbox) => !checkbox.embedded)).toEqual([
        expect.objectContaining({ line: null, offset: null, checked: false }),
      ]);
    });
  });

  test('a marker far down a long line is found at no cost worth naming', async () => {
    const prose = 'lorem ipsum dolor sit amet '.repeat(4000);
    const markdown = `${prose}a [ ] b\n`;
    const started = Date.now();
    expect(await located(markdown)).toEqual([[1, prose.length + 2, false]]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('toggleTaskCheckboxLine', () => {
  test('toggles the marker at the offset, and nothing else without one', () => {
    expect(toggleTaskCheckboxLine('- [x] done [ ] todo', 2)).toBe(
      '- [ ] done [ ] todo',
    );
    expect(toggleTaskCheckboxLine('- [x] done [ ] todo', 11)).toBe(
      '- [x] done [x] todo',
    );
    expect(toggleTaskCheckboxLine('- [x] done [ ] todo', 3)).toBeUndefined();
    expect(toggleTaskCheckboxLine('- [x] done [ ] todo', 19)).toBeUndefined();
    expect(toggleTaskCheckboxLine('- [x] done [ ] todo', -1)).toBeUndefined();
  });

  test('names the first marker on the line without an offset', () => {
    expect(toggleTaskCheckboxLine('- [ ] task')).toBe('- [x] task');
    expect(toggleTaskCheckboxLine('- [X] task')).toBe('- [ ] task');
    expect(toggleTaskCheckboxLine('- [x] [ ] task')).toBe('- [x] [x] task');
    expect(toggleTaskCheckboxLine('- task')).toBeUndefined();
  });
});
