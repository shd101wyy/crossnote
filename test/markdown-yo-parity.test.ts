import * as path from 'path';
import { Notebook } from '../src/notebook/index';
import type { NotebookConfig } from '../src/notebook/types';

/**
 * The markdown-yo parser renders what the markdown-it parser renders: the
 * configuration of the notebook reaches markdown-yo, and what crossnote does
 * with the HTML afterwards is the same for both parsers. Every case goes
 * through parseMD with each parser, and the two HTML strings are compared.
 */
describe('markdown-yo renders what markdown-it renders', () => {
  const notebooks = new Map<string, Promise<{ it: Notebook; yo: Notebook }>>();

  const pair = (config: Partial<NotebookConfig>) => {
    const key = JSON.stringify(config);
    if (!notebooks.has(key)) {
      const init = (markdownParser: 'markdown-it' | 'markdown-yo') =>
        Notebook.init({
          notebookPath: path.resolve(__dirname, './markdown/test-files'),
          config: { ...config, markdownParser },
        });
      notebooks.set(
        key,
        Promise.all([init('markdown-it'), init('markdown-yo')]).then(
          ([it, yo]) => ({ it, yo }),
        ),
      );
    }
    return notebooks.get(key)!;
  };

  const render = async (notebook: Notebook, markdown: string) => {
    const engine = notebook.getNoteMarkdownEngine(
      path.resolve(__dirname, './markdown/test-files/markdown-yo-parity.md'),
    );
    const { html } = await engine.parseMD(markdown, {
      useRelativeFilePath: false,
      isForPreview: true,
      hideFrontMatter: false,
    });
    return html;
  };

  const cases: Array<[string, string, Partial<NotebookConfig>?]> = [
    ['a bare address is a link', 'see https://example.com now'],
    ['a newline inside a paragraph is a line break', 'first\nsecond'],
    [
      'a fenced code block is a code block the enhancers read',
      '```js {lineNumbers}\nconsole.log(1)\n```',
    ],
    ['a heading takes its attributes', '# Title {#intro .lead}'],
    ['an image takes its attributes', '![alt](a.png){width=50}'],
    [
      'a link takes its attributes',
      '[text](https://example.com){target=_blank}',
    ],
    ['a colon fence is a div', ':::warning\nHeads up.\n:::'],
    [
      'a colon fence of a diagram language is a code block',
      ':::mermaid\ngraph TD\nA --> B\n:::',
    ],
    ['a tag is a tag', 'Hello #world here'],
    [
      'an SVG data URI is an image',
      '![svg](data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"></svg>)',
    ],
    ['an embedded note', '![@embedding](x){embedding="IyBIaSB0aGVyZQ=="}'],
    [
      'a wikilink is resolved',
      '[[My Note]] and [[Note#Heading|alias]] and [[#Here]]',
    ],
    ['an emoji and a Font Awesome icon', ':smile: :fa-camera: :fa-github:'],
    ['a footnote', 'Reference[^1]\n\n[^1]: The footnote.'],
    ['a definition list', 'Term\n: Definition'],
    ['an abbreviation', '*[HTML]: Hyper Text Markup Language\n\nHTML'],
    ['an admonition', '!!! note\n    Content here.'],
    ['a callout', '> [!note]\n> This is a callout.'],
    [
      'inline and display math, rendered with KaTeX',
      '$x_1$ and $a < b \\& c$\n\n$$\n\\begin{pmatrix} a \\\\ b \\end{pmatrix}\n$$',
    ],
    [
      'math with custom delimiters, rendered with KaTeX',
      '\\(x_1\\)\n\n\\[\ny = 2\n\\]',
      {
        mathInlineDelimiters: [['\\(', '\\)']],
        mathBlockDelimiters: [['\\[', '\\]']],
      },
    ],
    [
      'math with custom delimiters after text and next to each other',
      'tail \\(x_1\\) and \\(y\\)\n\nfirst \\(a\\)\nsecond \\(b\\)\n\n[link \\(c\\)](u)',
      {
        mathInlineDelimiters: [['\\(', '\\)']],
        mathBlockDelimiters: [['\\[', '\\]']],
      },
    ],
    [
      'math left for MathJax',
      '$x_1$\n\n$$\ny = 2\n$$',
      { mathRenderingOption: 'MathJax' },
    ],
    [
      'an HTML5 embed through the image syntax',
      '![](v.mp4) and ![alt](a.png)',
      { enableHTML5Embed: true },
    ],
    [
      "emphasis in an embedded image's label",
      '![**bold** alt](v.mp4) and a *b*',
      { enableHTML5Embed: true },
    ],
    [
      'an HTML5 embed through the link syntax',
      '[clip](a.mp3) and ![alt](a.png)',
      { enableHTML5Embed: true, HTML5EmbedUseLinkSyntax: true },
    ],
    [
      'a media link the embed plugin throws on stays a link',
      '[**bold** clip](a.mp3)\n\n[clip](a.mp3) ![alt](a.png)\n\n[a](a.mp3) [b](a.mp3)',
      { enableHTML5Embed: true, HTML5EmbedUseLinkSyntax: true },
    ],
    [
      'critic markup',
      '{++inserted++} and {--deleted--}',
      { enableCriticMarkupSyntax: true },
    ],
    ['the typographer', '"quoted" -- and ---', { enableTypographer: true }],
    [
      'GitHub-style piped wikilinks',
      '[[text | My Note]]',
      { useGitHubStylePipedLink: true },
    ],
  ];

  test.each(cases)('%s', async (_name, markdown, config = {}) => {
    const { it, yo } = await pair(config);
    const expected = await render(it, markdown);
    // Two empty pages would agree as well
    expect(expected).toContain('<');
    expect(await render(yo, markdown)).toBe(expected);
  });
});
