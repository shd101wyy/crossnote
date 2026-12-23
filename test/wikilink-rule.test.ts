import MarkdownIt from 'markdown-it';
import { registerWikilinkRule } from '../src/custom-markdown-it-features/wikilink';

type InlineTok = {
  type: string;
  content: string;
  tag: string;
  meta: unknown;
};

function parseInline(src: string, editor: boolean): InlineTok[] {
  const md = new MarkdownIt({ html: true });
  registerWikilinkRule(md, () => true, editor);
  return md.parse(src, {}).flatMap((token) =>
    (token.children ?? []).map((child) => ({
      type: child.type,
      content: child.content,
      tag: child.tag,
      meta: child.meta,
    })),
  );
}

const preview = (content: string): InlineTok => ({
  type: 'wikilink',
  content,
  tag: 'a',
  meta: null,
});

const editorLink = (content: string, offset: number): InlineTok => ({
  type: 'wikilink',
  content,
  tag: 'a',
  meta: { offset },
});

const opener = (offset: number): InlineTok => ({
  type: 'wikilink_start',
  content: '',
  tag: '',
  meta: { offset },
});

const text = (content: string): InlineTok => ({
  type: 'text',
  content,
  tag: '',
  meta: null,
});

/**
 * Token stream of the original skip-parity scan, including `]]` that a
 * backslash eats (`[[a\]]b]]`) and `]]` that a doubled backslash leaves
 * (`[[a\\]]b]]`).
 */
describe('wikilink inline rule tokens', () => {
  it.each<[string, string, InlineTok[], InlineTok[]]>([
    ['[[link]]', '[[link]]', [preview('link')], [editorLink('link', 0)]],
    ['[[]]', '[[]]', [text('[[]]')], [opener(0), text(']]')]],
    ['[[a|b]]', '[[a|b]]', [preview('a|b')], [editorLink('a|b', 0)]],
    [
      '[[a\\]]b]] escaped closer',
      '[[a\\]]b]]',
      [preview('a\\]]b')],
      [editorLink('a\\]]b', 0)],
    ],
    [
      '[[a\\\\]]b]] doubled backslash',
      '[[a\\\\]]b]]',
      [preview('a\\\\'), text('b]]')],
      [editorLink('a\\\\', 0), text('b]]')],
    ],
    [
      '[[a\\\\\\]]b]] triple backslash',
      '[[a\\\\\\]]b]]',
      [preview('a\\\\\\]]b')],
      [editorLink('a\\\\\\]]b', 0)],
    ],
    [
      '[[a\\]]]b]] extra ] after escaped closer',
      '[[a\\]]]b]]',
      [preview('a\\]'), text('b]]')],
      [editorLink('a\\]', 0), text('b]]')],
    ],
    [
      '[[a[[b]] nested opener',
      '[[a[[b]]',
      [preview('a[[b')],
      [opener(0), text('a'), editorLink('b', 3)],
    ],
    [
      'unclosed [[ before a closed [[x]]',
      'unclosed [[ before [[x]]',
      [text('unclosed '), preview(' before [[x')],
      [text('unclosed '), opener(9), text(' before '), editorLink('x', 19)],
    ],
  ])('%s', (_name, src, previewTokens, editorTokens) => {
    expect(parseInline(src, false)).toEqual(previewTokens);
    expect(parseInline(src, true)).toEqual(editorTokens);
  });
});

describe('wikilink inline rule in editor mode', () => {
  it('stops a half-typed opener at a newline and leaves the next link', () => {
    expect(parseInline('[[half\n[[x]]', true)).toEqual([
      opener(0),
      text('half'),
      { type: 'softbreak', content: '', tag: 'br', meta: null },
      editorLink('x', 7),
    ]);
  });

  it('stops at an escaped newline so a hard break is not swallowed', () => {
    expect(parseInline('[[a\\\nb]]', true)).toEqual([
      opener(0),
      text('a'),
      { type: 'hardbreak', content: '', tag: 'br', meta: null },
      text('b]]'),
    ]);
  });

  it('emits only an opener for a half-typed [[ at the end of the line', () => {
    expect(parseInline('before [[half', true)).toEqual([
      text('before '),
      opener(7),
      text('half'),
    ]);
  });

  it('does not let a half-typed opener consume the link typed after it', () => {
    expect(parseInline('[[unfinished [[Example]]', true)).toEqual([
      opener(0),
      text('unfinished '),
      editorLink('Example', 13),
    ]);
  });
});

describe('wikilink inline rule scan time', () => {
  // Each unclosed `[[` used to walk to the end of state.src, so a paragraph
  // of n openers was O(n^2). 20_000 of them took ~4s on the old scan and
  // must stay well under a second (crossnote#734).
  it('parses a long paragraph of unclosed [[ in time that grows with its size', () => {
    const src = '[[ '.repeat(20_000);
    const md = new MarkdownIt({ html: true });
    registerWikilinkRule(md, () => true, false);
    const started = process.hrtime.bigint();
    const tokens = md.parse(src, {});
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const wikilinks = tokens.flatMap((token) =>
      (token.children ?? []).filter((child) => child.type === 'wikilink'),
    );
    expect(wikilinks).toHaveLength(0);
    expect(ms).toBeLessThan(500);
  }, 20_000);
});
