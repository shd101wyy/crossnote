import { parseWikilinks } from '../src/lib/wikilinks';

describe('parseWikilinks', () => {
  it('does not turn a condition or a nested array into a note', () => {
    const source = [
      '```bash',
      'if [[ -n "$value" ]]; then echo ok; fi',
      '```',
      '~~~python',
      'matrix = [[1, 2]]',
      '~~~',
      '[[Example]]',
    ].join('\n');
    expect(parseWikilinks(source)).toEqual([
      { line: 6, start: 0, end: 11, body: 'Example', isEmbed: false },
    ]);
  });

  it('leaves literal blocks to Markdown and resumes after a real closing fence', () => {
    const text = [
      '[[Before]]',
      '````bash',
      'if [[ -n "$value" ]]; then echo ok; fi',
      '```',
      '[[still code]]',
      '````',
      '> ~~~',
      '> [[quoted]]',
      '> ~~~',
      '',
      '    [[indented]]',
      '',
      ':::mermaid',
      'A[[Node]]',
      ':::',
      '[[After]]',
      '```',
      '[[unfinished',
    ].join('\r\n');
    expect(parseWikilinks(text).map((link) => link.body)).toEqual([
      'Before',
      'After',
    ]);
  });

  it('maps the exact occurrence in a quoted list and a continued paragraph', () => {
    const lines = [
      '> - `[[A]]` 🐾 [[A]] and ![[B#H|alias]]',
      '>   `` [[A]] `` [[#Here]] [[B^id]]',
    ];
    const links = parseWikilinks(lines.join('\r\n'));
    expect(
      links.map(({ line, start, end }) => lines[line].slice(start, end)),
    ).toEqual(['[[A]]', '![[B#H|alias]]', '[[#Here]]', '[[B^id]]']);
    expect(links[0].start).toBe(lines[0].lastIndexOf('[[A]]'));
    expect(links[1].isEmbed).toBe(true);
    expect(links[2].start).toBe(lines[1].indexOf('[[#Here]]'));
  });

  it('keeps table columns after escaped pipes and repeated cells', () => {
    const row = '| [[A]] | x\\|y [[B\\|label]] | [[A]] |';
    const links = parseWikilinks(row + '\n|---|---|---|');
    expect(links.map(({ body }) => body)).toEqual(['A', 'B|label', 'A']);
    expect(links[2].start).toBe(row.lastIndexOf('[[A]]'));
    expect(row.slice(links[1].start, links[1].end)).toBe('[[B\\|label]]');
  });

  it('distinguishes an opener for completion from a link or literal brackets', () => {
    const text = '\\[[escaped]] `[[partial` ![[Note#\n[[ok]] [[]]';
    expect(parseWikilinks(text)).toEqual([
      {
        line: 0,
        start: text.indexOf('!'),
        end: text.indexOf('!') + 3,
        isEmbed: true,
        body: null,
      },
      { line: 1, start: 0, end: 6, isEmbed: false, body: 'ok' },
      { line: 1, start: 7, end: 9, isEmbed: false, body: null },
    ]);
  });

  it('reads a link that runs over a line break as an opener on its first line', () => {
    // The preview reads `[[a\nb]]` as one link; the editor reads single-line
    // links.
    expect(parseWikilinks('[[a\nb]]')).toEqual([
      { line: 0, start: 0, end: 2, body: null, isEmbed: false },
    ]);
  });

  it('does not let a half-typed opener swallow the link typed after it', () => {
    const text = '[[unfinished [[Example]]';
    expect(
      parseWikilinks(text).map(({ start, end, body }) => [
        text.slice(start, end),
        body,
      ]),
    ).toEqual([
      ['[[', null],
      ['[[Example]]', 'Example'],
    ]);
  });

  it('ends an opener at a hard line break', () => {
    expect(parseWikilinks('[[a\\\nb]]')).toEqual([
      { line: 0, start: 0, end: 2, body: null, isEmbed: false },
    ]);
  });

  it('counts a lone CR as a line ending', () => {
    const text = '[[A]]\r[[B]]\r\n[[C]]';
    const lines = text.split(/\r\n?|\n/);
    expect(
      parseWikilinks(text).map(({ line, start, end }) => [
        line,
        lines[line].slice(start, end),
      ]),
    ).toEqual([
      [0, '[[A]]'],
      [1, '[[B]]'],
      [2, '[[C]]'],
    ]);
  });
});
