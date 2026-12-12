/**
 * @jest-environment jsdom
 */
import {
  buildDomTextIndex,
  buildSourceTextIndex,
  domOffsetAt,
  domOffsetAtBoundary,
  findCorrespondingOffsets,
  sourceOffsetAt,
  sourceOffsetOfLine,
  sourceRangeToOffsets,
} from '../src/webview/lib/source-text-map';

describe('sourceRangeToOffsets', () => {
  const index = buildSourceTextIndex('alpha **beta**\n\ngamma');

  it('covers the visible characters inside the range', () => {
    const offsets = sourceRangeToOffsets(
      index,
      { line: 0, character: 6 },
      { line: 2, character: 3 },
    );
    expect(offsets).not.toBeNull();
    const [first, last] = offsets!;
    expect(index.text.slice(first, last + 1)).toBe('betagam');
  });

  it('returns null for a range without visible text', () => {
    expect(
      sourceRangeToOffsets(
        index,
        { line: 0, character: 5 },
        { line: 0, character: 8 },
      ),
    ).toBeNull();
  });
});

describe('domOffsetAtBoundary', () => {
  const root = document.createElement('div');
  root.innerHTML = '<p>one <b>two</b></p><p>three</p>';
  const index = buildDomTextIndex(root);

  it('handles text-node boundaries', () => {
    const one = root.querySelector('p')!.firstChild!;
    expect(domOffsetAtBoundary(index, root, one, 1)).toBe(1);
  });

  it('handles element boundaries before and after children', () => {
    const [first, second] = Array.from(root.querySelectorAll('p'));
    // Before <b>: the first visible character of "two".
    expect(domOffsetAtBoundary(index, root, first, 1)).toBe('one'.length);
    // After the first paragraph's last child: the start of "three".
    expect(domOffsetAtBoundary(index, root, first, 2)).toBe('onetwo'.length);
    // After everything.
    expect(domOffsetAtBoundary(index, root, second, 1)).toBe(
      'onetwothree'.length,
    );
  });
});

describe('buildSourceTextIndex', () => {
  it('keeps letters and digits with their source positions', () => {
    const index = buildSourceTextIndex('# Ab 1\n\nCd');
    expect(index.text).toBe('ab1cd');
    expect(Array.from(index.lines)).toEqual([0, 0, 0, 2, 2]);
    expect(Array.from(index.columns)).toEqual([2, 3, 5, 0, 1]);
  });

  it('drops markup that does not render as text', () => {
    const index = buildSourceTextIndex(
      [
        '**Owner** [shall](https://example.com) &nbsp;provide',
        '<td style="width: 10px">Cell</td>',
        '<!-- hidden',
        'still hidden -->shown',
        '![alt text](image.png) after',
        '1. first',
        '- [x] done',
        '[ref]: https://example.com',
      ].join('\n'),
    );
    expect(index.text).toBe('ownershallprovidecellshownafterfirstdone');
  });

  it('keeps HTML inside code fences but drops the fence lines', () => {
    const index = buildSourceTextIndex('```html\n<b>x</b>\n```\ny');
    expect(index.text).toBe('bxby');
  });
});

describe('sourceOffsetAt', () => {
  const index = buildSourceTextIndex('alpha beta\n\ngamma');

  it('finds the first visible character at or after the column', () => {
    expect(index.text[sourceOffsetAt(index, 0, 5)]).toBe('b');
    expect(index.text[sourceOffsetAt(index, 2, 0)]).toBe('g');
  });

  it('clamps past the end of the line to its last character', () => {
    expect(sourceOffsetAt(index, 0, 100)).toBe('alphabeta'.length - 1);
  });

  it('returns -1 for a line without visible text', () => {
    expect(sourceOffsetAt(index, 1, 0)).toBe(-1);
  });
});

describe('sourceOffsetOfLine', () => {
  it('finds the first visible character at or after the line', () => {
    const index = buildSourceTextIndex('# Title\n\n```js\nconst x = 1;\n```\n');
    expect(index.text[sourceOffsetOfLine(index, 0)]).toBe('t');
    // The fence line shows no text: the code follows it.
    expect(index.text[sourceOffsetOfLine(index, 2)]).toBe('c');
    expect(sourceOffsetOfLine(index, 3)).toBe('title'.length);
  });

  it('returns -1 when no visible text follows', () => {
    const index = buildSourceTextIndex('alpha\n\n```\n```\n');
    expect(sourceOffsetOfLine(index, 2)).toBe(-1);
    expect(sourceOffsetOfLine(index, 9)).toBe(-1);
  });
});

describe('buildDomTextIndex / domOffsetAt', () => {
  it('maps caret positions in text nodes to visible-text offsets', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Hello <b>big</b> world</p><script>skip()</script>';
    const index = buildDomTextIndex(root);
    expect(index.text).toBe('hellobigworld');

    const world = root.querySelector('p')!.lastChild!;
    expect(domOffsetAt(index, world, 1)).toBe('hellobig'.length);
    expect(domOffsetAt(index, document.createTextNode('x'), 0)).toBe(-1);
  });

  it('skips removed diff subtrees (including nested markup) and inline del.mpe-diff-del while keeping plain del and ins', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<p class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="0">Old <strong><em>nested</em></strong> paragraph</p>',
      '<div class="mpe-diff-block mpe-diff-removed" data-diff-side="original"><p>Removed wrapper <code>code</code></p></div>',
      '<p class="mpe-diff-block mpe-diff-modified" data-diff-side="modified" data-source-line="0">',
      'Keep <del class="mpe-diff-del">removed <em>word</em></del><ins class="mpe-diff-ins">added</ins> and <del>strikethrough</del>',
      '</p>',
      '<p class="mpe-diff-block mpe-diff-added" data-diff-side="modified" data-source-line="2">Fresh line</p>',
      '<noscript><p>Fallback hidden</p></noscript>',
    ].join('');

    const index = buildDomTextIndex(root);
    expect(index.text).toBe('keepaddedandstrikethroughfreshline');

    const removedNestedText = root.querySelector(
      '.mpe-diff-removed em',
    )!.firstChild!;
    const inlineDelText = root.querySelector('del.mpe-diff-del')!.firstChild!;
    const inlineInsText = root.querySelector('ins.mpe-diff-ins')!.firstChild!;
    const plainDelText = root.querySelector(
      'del:not(.mpe-diff-del)',
    )!.firstChild!;

    expect(domOffsetAt(index, removedNestedText, 0)).toBe(-1);
    expect(domOffsetAt(index, inlineDelText, 0)).toBe(-1);
    expect(domOffsetAt(index, inlineInsText, 0)).toBe('keep'.length);
    expect(domOffsetAt(index, plainDelText, 0)).toBe('keepaddedand'.length);
  });

  it('advances domOffsetAtBoundary past leading or surrounding skipped diff nodes', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<p class="mpe-diff-removed" data-diff-side="original">Deleted block</p>',
      '<p class="mpe-diff-modified" data-diff-side="modified"><del class="mpe-diff-del">old</del><ins class="mpe-diff-ins">new</ins> tail</p>',
      '<p class="mpe-diff-removed" data-diff-side="original">Trailing deleted</p>',
    ].join('');

    const index = buildDomTextIndex(root);
    expect(index.text).toBe('newtail');

    const [removedFirst, modifiedP, removedLast] = Array.from(
      root.querySelectorAll('p'),
    );
    // Block start when `<del class="mpe-diff-del">` is the first child.
    expect(domOffsetAtBoundary(index, root, modifiedP, 0)).toBe(0);
    // Boundary inside a leading removed block advances to the next live text.
    expect(domOffsetAtBoundary(index, root, removedFirst.firstChild!, 2)).toBe(
      0,
    );
    // Boundary inside a trailing removed block clamps to index.text.length.
    expect(domOffsetAtBoundary(index, root, removedLast.firstChild!, 1)).toBe(
      'newtail'.length,
    );
  });

  it('matches modified source text cleanly across inline diff edits and removed blocks', () => {
    const modifiedMd = [
      '# Release Notes',
      '',
      'The quick brown fox jumps over the lazy dog.',
      '',
      'Final unchanged closing sentence here.',
    ].join('\n');
    const root = document.createElement('div');
    root.innerHTML = [
      '<h1>Release Notes</h1>',
      '<p class="mpe-diff-block mpe-diff-removed" data-diff-side="original">Obsolete deleted paragraph before edits.</p>',
      '<p class="mpe-diff-block mpe-diff-modified" data-diff-side="modified">The quick <del class="mpe-diff-del">slow red</del><ins class="mpe-diff-ins">brown</ins> fox jumps over the lazy dog.</p>',
      '<p>Final unchanged closing sentence here.</p>',
    ].join('');

    const source = buildSourceTextIndex(modifiedMd);
    const dom = buildDomTextIndex(root);
    expect(dom.text).toBe(source.text);

    const foxOffset = source.text.indexOf('foxjumps');
    expect(
      findCorrespondingOffsets(source.text, foxOffset, dom.text, foxOffset),
    ).toEqual([foxOffset]);
  });

  it('returns an empty index when root itself is a skipped element', () => {
    const removedRoot = document.createElement('div');
    removedRoot.className = 'mpe-diff-block mpe-diff-removed';
    removedRoot.setAttribute('data-diff-side', 'original');
    removedRoot.innerHTML = '<p>Should not be indexed</p>';

    const index = buildDomTextIndex(removedRoot);
    expect(index.text).toBe('');
    expect(index.nodes).toEqual([]);
  });
});

describe('findCorrespondingOffsets', () => {
  it('finds the matching point using the surrounding text', () => {
    const from = 'theownershallprovidesurveydata';
    const to = 'introtheownershallprovidesurveydataend';
    const at = from.indexOf('provide');
    expect(findCorrespondingOffsets(from, at, to)).toEqual([
      to.indexOf('provide'),
    ]);
  });

  it('narrows the context when the full context differs', () => {
    const from = 'xxxxxxxxxxxxxxxxxxxxxxxxtheownershallprovide';
    const to = 'theownershallprovide';
    const at = from.indexOf('shall');
    expect(findCorrespondingOffsets(from, at, to)).toEqual([
      to.indexOf('shall'),
    ]);
  });

  it('returns every occurrence of a repeated phrase', () => {
    const to = 'ownershallpayaaaaownershallpay';
    expect(findCorrespondingOffsets('ownershallpay', 5, to)).toEqual([5, 22]);
  });

  it('looks for the matches nearest to where the text is expected, so that one far into a text that repeats is among them', () => {
    const unit = 'the same words again. ';
    const to = unit.repeat(300);
    const at = 5;
    // From the start alone, only the first 200 are looked at.
    expect(findCorrespondingOffsets(unit, at, to)).toHaveLength(200);
    const expected = unit.length * 250 + at;
    // The nearest come first: the one expected, the one before it, the one
    // after it.
    expect(
      findCorrespondingOffsets(unit, at, to, expected).slice(0, 3),
    ).toEqual([expected, expected - unit.length, expected + unit.length]);
    // When fewer than 200 follow the place expected, the ones before it are
    // looked at until there are.
    const nearEnd = findCorrespondingOffsets(
      unit,
      at,
      to,
      unit.length * 298 + at,
    );
    expect(nearEnd).toHaveLength(200);
    expect(nearEnd.slice(0, 3)).toEqual(
      [298, 297, 299].map((k) => unit.length * k + at),
    );
    expect(nearEnd[nearEnd.length - 1]).toBe(unit.length * 100 + at);
  });

  it('finds a match whose context begins before the place the text is looked for from', () => {
    // The position is in the first characters of a block, in a text where
    // every block reads the same: the context of the position begins in the
    // block before, and reads the same at the end of every block.
    const unit = 'the same words again. ';
    const text = unit.repeat(300);
    for (const block of [0, 10, 150, 220, 299]) {
      const at = block * unit.length + 2;
      expect(findCorrespondingOffsets(text, at, text, at)[0]).toBe(at);
    }
  });

  it('returns nothing when no context matches', () => {
    expect(findCorrespondingOffsets('abcdefgh', 3, 'zzzzzzzz')).toEqual([]);
  });
});
