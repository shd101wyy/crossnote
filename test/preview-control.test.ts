/**
 * @jest-environment jsdom
 */
import {
  BLANK_LINE_INDICATOR_LABEL,
  classifyBlankLineSelection,
  clearSelectedBlockFrames,
  createDomRangeForElements,
  findBlankLineAnchorElements,
  findElementsForLineRange,
  getDataLine,
  isBlankOnlySourceRange,
  isRectInViewport,
  resolvePreviewSelection,
  SELECTED_BLOCK_CLASS,
  selectDomRange,
  syncSelectedBlockFrames,
} from '../src/webview/lib/preview-control';

describe('getDataLine', () => {
  it('converts 1-based line attributes to 0-based indices and guards invalid values', () => {
    const el = document.createElement('p');
    expect(getDataLine(el, 'data-source-line')).toBeNull();

    el.setAttribute('data-source-line', '1');
    expect(getDataLine(el, 'data-source-line')).toBe(0);

    el.setAttribute('data-source-line', '15');
    expect(getDataLine(el, 'data-source-line')).toBe(14);

    el.setAttribute('data-original-line', '0');
    expect(getDataLine(el, 'data-original-line')).toBe(0);

    el.setAttribute('data-original-line', 'not-a-number');
    expect(getDataLine(el, 'data-original-line')).toBeNull();
  });
});

describe('isRectInViewport', () => {
  it('returns true only for non-empty rects intersecting [0, viewportHeight]', () => {
    expect(
      isRectInViewport({ top: 10, bottom: 40, width: 100, height: 30 }, 600),
    ).toBe(true);
    // Partially visible at top edge
    expect(
      isRectInViewport({ top: -10, bottom: 5, width: 100, height: 15 }, 600),
    ).toBe(true);
    // Scrolled completely above viewport
    expect(
      isRectInViewport({ top: -50, bottom: 0, width: 100, height: 50 }, 600),
    ).toBe(false);
    // Scrolled completely below viewport
    expect(
      isRectInViewport({ top: 600, bottom: 640, width: 100, height: 40 }, 600),
    ).toBe(false);
    // Zero-size hidden rect
    expect(
      isRectInViewport({ top: 10, bottom: 10, width: 0, height: 0 }, 600),
    ).toBe(false);
    expect(isRectInViewport(null, 600)).toBe(false);
    expect(
      isRectInViewport({ top: 10, bottom: 40, width: 100, height: 30 }, 0),
    ).toBe(false);
  });
});

describe('findElementsForLineRange', () => {
  function buildDiffRoot(): HTMLDivElement {
    const root = document.createElement('div');
    root.innerHTML = [
      '<h1 data-source-line="1">Title</h1>',
      '<p class="mpe-diff-block mpe-diff-removed" data-diff-side="original" data-original-line="3">Old removed intro</p>',
      '<p data-source-line="3">Multi-line paragraph start</p>',
      '<ul data-source-line="7">',
      '  <li data-source-line="7">First item</li>',
      '  <li data-source-line="8">Second item</li>',
      '  <li class="mpe-diff-removed" data-diff-side="original" data-original-line="9">Removed item</li>',
      '</ul>',
      '<table data-source-line="12">',
      '  <tbody>',
      '    <tr data-source-line="12"><td>Row A</td></tr>',
      '    <tr data-source-line="13"><td>Row B</td></tr>',
      '  </tbody>',
      '</table>',
    ].join('');
    return root;
  }

  it('matches exact modified blocks and deduplicates ancestor containers in favor of matched children', () => {
    const root = buildDiffRoot();
    const listMatch = findElementsForLineRange(root, 6, 7, 'modified');
    expect(listMatch.marked.map((el) => el.textContent)).toEqual([
      'First item',
      'Second item',
    ]);
    expect(listMatch.primary?.tagName).toBe('LI');

    const tableMatch = findElementsForLineRange(root, 11, 12, 'modified');
    expect(tableMatch.marked.map((el) => el.tagName)).toEqual(['TR', 'TR']);
    expect(tableMatch.primary?.textContent).toBe('Row A');
  });

  it('includes a preceding multi-line block when startLine falls inside it', () => {
    const root = buildDiffRoot();
    // Line 4 (0-based) is inside the paragraph starting at line 2 (data-source-line="3")
    const midParagraph = findElementsForLineRange(root, 4, 4, 'modified');
    expect(midParagraph.marked.map((el) => el.textContent)).toEqual([
      'Multi-line paragraph start',
    ]);

    // Range spanning from line 4 into the first list item at line 6
    const spanning = findElementsForLineRange(root, 4, 6, 'modified');
    expect(spanning.marked.map((el) => el.textContent)).toEqual([
      'Multi-line paragraph start',
      'First item',
    ]);
  });

  it('targets .mpe-diff-removed elements via data-original-line when diffSide is original', () => {
    const root = buildDiffRoot();
    const firstRemoved = findElementsForLineRange(root, 2, 2, 'original');
    expect(firstRemoved.primary?.textContent).toBe('Old removed intro');
    expect(firstRemoved.marked).toHaveLength(1);

    const removedListItem = findElementsForLineRange(root, 8, 8, 'original');
    expect(removedListItem.primary?.textContent).toBe('Removed item');
  });

  it('falls back to earliest candidate when startLine precedes every block', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<p class="mpe-diff-removed" data-original-line="10">Later deleted</p>';
    const result = findElementsForLineRange(root, 1, 1, 'original');
    expect(result.primary?.textContent).toBe('Later deleted');
  });

  it('prefers block elements over inline inputs/anchors with data-source-line', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<li data-source-line="2"><input type="checkbox" data-source-line="2" />Task</li>';
    const result = findElementsForLineRange(root, 1, 1, 'modified');
    expect(result.primary?.tagName).toBe('LI');
  });
});

describe('createDomRangeForElements / selectDomRange', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
  });

  it('returns null for an empty list and spans single and multi-block elements', () => {
    expect(createDomRangeForElements([])).toBeNull();

    const root = document.createElement('div');
    root.innerHTML =
      '<p data-source-line="1">One</p><p data-source-line="3">Two</p><p data-source-line="5">Three</p>';
    document.body.appendChild(root);

    const [p1, p2] = Array.from(root.querySelectorAll('p'));
    const multiRange = createDomRangeForElements([p1, p2]);
    expect(multiRange).not.toBeNull();
    expect(selectDomRange(multiRange)).toBe(true);
    expect(window.getSelection()?.toString()).toBe('OneTwo');

    // Clearing via selectDomRange(null) collapses the selection.
    expect(selectDomRange(null)).toBe(false);
    expect(window.getSelection()?.rangeCount).toBe(0);
  });

  it('handles void elements like <hr> and <img> without child nodes', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<hr data-source-line="1" /><p data-source-line="3">After</p>';
    document.body.appendChild(root);

    const hr = root.querySelector('hr')!;
    const range = createDomRangeForElements([hr]);
    expect(range).not.toBeNull();
    expect(range!.startContainer).toBe(root);
    expect(range!.endContainer).toBe(root);
    expect(range!.endOffset).toBeGreaterThan(range!.startOffset);
  });
});

describe('resolvePreviewSelection', () => {
  function mockSelectionForRange(range: Range, text: string): Selection {
    return {
      rangeCount: 1,
      isCollapsed: text.length === 0,
      getRangeAt: () => range,
      toString: () => text,
    } as unknown as Selection;
  }

  it('returns an empty payload for null or collapsed selections', () => {
    const root = document.createElement('div');
    expect(resolvePreviewSelection(root, null, () => null)).toEqual({
      range: null,
      selectedText: '',
      diffSide: 'modified',
    });
  });

  it('ignores selections outside root or inside .monaco-editor / inputs', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div class="monaco-editor"><p>Inside editor</p></div>';
    const outside = document.createElement('p');
    outside.textContent = 'Outside';

    const outsideRange = document.createRange();
    outsideRange.selectNodeContents(outside);
    expect(
      resolvePreviewSelection(
        root,
        mockSelectionForRange(outsideRange, 'Outside'),
        () => null,
      ),
    ).toBeNull();

    const monacoRange = document.createRange();
    monacoRange.selectNodeContents(root.querySelector('p')!);
    expect(
      resolvePreviewSelection(
        root,
        mockSelectionForRange(monacoRange, 'Inside editor'),
        () => null,
      ),
    ).toBeNull();
  });

  it('uses exact mapped range on modified content and falls back to data-source-line when unmapped', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p data-source-line="5">Short text</p>';
    const textNode = root.querySelector('p')!.firstChild!;
    const domRange = document.createRange();
    domRange.setStart(textNode, 0);
    domRange.setEnd(textNode, 5);

    const exact = resolvePreviewSelection(
      root,
      mockSelectionForRange(domRange, 'Short'),
      () => ({
        start: { line: 4, character: 2 },
        end: { line: 4, character: 7 },
      }),
    );
    expect(exact).toEqual({
      range: {
        start: { line: 4, character: 2 },
        end: { line: 4, character: 7 },
      },
      selectedText: 'Short',
      diffSide: 'modified',
    });

    const fallback = resolvePreviewSelection(
      root,
      mockSelectionForRange(domRange, 'Short'),
      () => null,
    );
    expect(fallback).toEqual({
      range: {
        start: { line: 4, character: 0 },
        end: { line: 4, character: 0 },
      },
      selectedText: 'Short',
      diffSide: 'modified',
    });
  });

  it('resolves selections inside .mpe-diff-removed to original diffSide via data-original-line', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div class="mpe-diff-removed" data-diff-side="original" data-original-line="12"><p>Removed text</p></div>';
    const textNode = root.querySelector('p')!.firstChild!;
    const domRange = document.createRange();
    domRange.setStart(textNode, 0);
    domRange.setEnd(textNode, 7);

    let mapperCalled = false;
    const result = resolvePreviewSelection(
      root,
      mockSelectionForRange(domRange, 'Removed'),
      () => {
        mapperCalled = true;
        return null;
      },
    );
    expect(mapperCalled).toBe(false);
    expect(result).toEqual({
      range: {
        start: { line: 11, character: 0 },
        end: { line: 11, character: 0 },
      },
      selectedText: 'Removed',
      diffSide: 'original',
    });

    // Programmatic multi-line original selection preserves its requested endLine.
    const multiLine = resolvePreviewSelection(
      root,
      mockSelectionForRange(domRange, 'Removed'),
      () => null,
      14,
    );
    expect(multiLine).toEqual({
      range: {
        start: { line: 11, character: 0 },
        end: { line: 14, character: 0 },
      },
      selectedText: 'Removed',
      diffSide: 'original',
    });
  });
});

describe('syncSelectedBlockFrames / clearSelectedBlockFrames', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
  });

  function selectRange(range: Range): Selection {
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return sel;
  }

  it('frames a single block for a one-word selection and both leaf blocks for a cross-block selection', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<p data-source-line="1">Unchanged intro paragraph</p>',
      '<ul data-source-line="14">',
      '  <li data-source-line="14">Line fourteen item</li>',
      '  <li data-source-line="15">Line fifteen item</li>',
      '  <li class="mpe-diff-removed" data-original-line="16">Removed sixteen</li>',
      '</ul>',
    ].join('');
    document.body.appendChild(root);

    const [li14, li15, li16] = Array.from(root.querySelectorAll('li'));

    // Selecting one word inside line 14 frames only li14 (not wrapping <ul> or siblings)
    const wordRange = document.createRange();
    wordRange.setStart(li14.firstChild!, 5);
    wordRange.setEnd(li14.firstChild!, 13);
    const singleFramed = syncSelectedBlockFrames(root, selectRange(wordRange));
    expect(singleFramed).toEqual([li14]);
    expect(root.querySelectorAll(`.${SELECTED_BLOCK_CLASS}`)).toHaveLength(1);
    expect(li14.classList.contains(SELECTED_BLOCK_CLASS)).toBe(true);

    // Selecting from the end of 14 to the start of 15 frames both li14 and li15 (not <ul>)
    const spanRange = document.createRange();
    spanRange.setStart(li14.firstChild!, 14);
    spanRange.setEnd(li15.firstChild!, 4);
    const bothFramed = syncSelectedBlockFrames(root, selectRange(spanRange));
    expect(bothFramed).toEqual([li14, li15]);
    expect(li14.classList.contains(SELECTED_BLOCK_CLASS)).toBe(true);
    expect(li15.classList.contains(SELECTED_BLOCK_CLASS)).toBe(true);
    expect(
      root.querySelector('ul')!.classList.contains(SELECTED_BLOCK_CLASS),
    ).toBe(false);

    // Selecting a removed diff block frames it too
    const removedRange = document.createRange();
    removedRange.selectNodeContents(li16);
    expect(syncSelectedBlockFrames(root, selectRange(removedRange))).toEqual([
      li16,
    ]);

    // Clearing / collapsing removes all frames
    window.getSelection()?.removeAllRanges();
    expect(syncSelectedBlockFrames(root, window.getSelection())).toEqual([]);
    expect(root.querySelectorAll(`.${SELECTED_BLOCK_CLASS}`)).toHaveLength(0);
  });

  it('does not frame adjacent siblings that only touch the selection boundary', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<p data-source-line="1">First</p><p data-source-line="3">Second</p>';
    document.body.appendChild(root);

    const [p1, p2] = Array.from(root.querySelectorAll('p'));
    const boundaryRange = document.createRange();
    boundaryRange.setStart(root, 0);
    boundaryRange.setEnd(root, 1);

    const framed = syncSelectedBlockFrames(root, selectRange(boundaryRange));
    expect(framed).toEqual([p1]);
    expect(p2.classList.contains(SELECTED_BLOCK_CLASS)).toBe(false);

    clearSelectedBlockFrames(root);
    expect(root.querySelectorAll(`.${SELECTED_BLOCK_CLASS}`)).toHaveLength(0);
  });

  it('ignores Chromium triple-click endContainer at offset 0 of next block and startContainer at end of previous block', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<h1 data-source-line="1">Unchanged Title</h1>',
      '<p data-source-line="3">First paragraph</p>',
      '<p data-source-line="5">Second paragraph</p>',
      '<p data-source-line="7" class="empty-line final-line end-of-document"></p>',
    ].join('');
    document.body.appendChild(root);

    const [h1, p1, p2] = [
      root.querySelector('h1')!,
      root.querySelectorAll('p')[0],
      root.querySelectorAll('p')[1],
    ];

    // Triple-click on p1 often ends at (p2.firstChild, 0): must frame ONLY p1!
    const tripleClickRange = document.createRange();
    tripleClickRange.setStart(p1.firstChild!, 0);
    tripleClickRange.setEnd(p2.firstChild!, 0);
    expect(
      syncSelectedBlockFrames(root, selectRange(tripleClickRange)),
    ).toEqual([p1]);

    // Selection starting at the very end of h1's text node and spanning p1: must frame ONLY p1!
    const trailingStartRange = document.createRange();
    trailingStartRange.setStart(h1.firstChild!, h1.textContent!.length);
    trailingStartRange.setEnd(p1.firstChild!, p1.textContent!.length);
    expect(
      syncSelectedBlockFrames(root, selectRange(trailingStartRange)),
    ).toEqual([p1]);

    // Selecting all the way to the end never frames the empty .end-of-document sentinel
    const toEndRange = document.createRange();
    toEndRange.setStart(p2.firstChild!, 0);
    toEndRange.setEnd(root, root.childNodes.length);
    expect(syncSelectedBlockFrames(root, selectRange(toEndRange))).toEqual([
      p2,
    ]);
  });

  it('frames whole table rows (including modified rows with cell-diff divs) rather than inner cells or table wrappers', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<table data-source-line="13" class="mpe-diff-block mpe-diff-modified">',
      '  <thead data-source-line="13"><tr data-source-line="13"><th>A</th><th>B</th></tr></thead>',
      '  <tbody data-source-line="15">',
      '    <tr data-source-line="15"><td>Keep</td><td>1</td></tr>',
      '    <tr data-source-line="16" class="mpe-diff-block mpe-diff-modified">',
      '      <td>Edit</td>',
      '      <td class="mpe-diff-modified"><div class="mpe-diff-cell-removed mpe-diff-removed">OldVal</div><div class="mpe-diff-cell-added mpe-diff-added">NewVal</div></td>',
      '    </tr>',
      '    <tr class="mpe-diff-block mpe-diff-removed" data-original-line="17"><td>Drop</td><td>0</td></tr>',
      '    <tr data-source-line="17" class="mpe-diff-block mpe-diff-added"><td>Add</td><td>2</td></tr>',
      '  </tbody>',
      '</table>',
    ].join('');
    document.body.appendChild(root);

    const rows = Array.from(root.querySelectorAll('tbody > tr'));
    const [keepRow, modRow, removedRow, addedRow] = rows;

    // Selecting inside the cell-diff div frames the entire modified <tr> (not just the div or <table>)
    const cellDiv = modRow.querySelector('.mpe-diff-cell-added')!;
    const cellRange = document.createRange();
    cellRange.selectNodeContents(cellDiv);
    expect(syncSelectedBlockFrames(root, selectRange(cellRange))).toEqual([
      modRow,
    ]);

    // Selecting from Keep row into Modified row frames both rows cleanly (and not removedRow or <table>)
    const twoRowRange = document.createRange();
    twoRowRange.setStart(keepRow.querySelector('td')!.firstChild!, 0);
    twoRowRange.setEnd(
      modRow.querySelector('.mpe-diff-cell-removed')!.firstChild!,
      3,
    );
    expect(syncSelectedBlockFrames(root, selectRange(twoRowRange))).toEqual([
      keepRow,
      modRow,
    ]);

    // Triple-clicking removedRow ending at offset 0 of addedRow frames ONLY removedRow
    const removedOnly = document.createRange();
    removedOnly.setStart(removedRow.querySelector('td')!.firstChild!, 0);
    removedOnly.setEnd(addedRow.querySelector('td')!.firstChild!, 0);
    expect(syncSelectedBlockFrames(root, selectRange(removedOnly))).toEqual([
      removedRow,
    ]);
  });
});

describe('blank-line selection detection and anchoring', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('detects blank-only ranges outside fenced code blocks and display math', () => {
    const md = [
      'Paragraph one.', // 0
      '', // 1
      '   ', // 2
      'Paragraph two.', // 3
      '```js', // 4
      'const a = 1;', // 5
      '', // 6 (inside fenced code)
      'const b = 2;', // 7
      '```', // 8
      '', // 9 (after closed fence)
      '$$', // 10
      'x = 1', // 11
      '', // 12 (inside display math)
      'y = 2', // 13
      '$$', // 14
      '', // 15 (after closed math)
      'Paragraph three.', // 16
    ].join('\n');

    expect(isBlankOnlySourceRange(md, 1, 2)).toBe(true);
    expect(isBlankOnlySourceRange(md, 1, 1)).toBe(true);
    expect(isBlankOnlySourceRange(md, 0, 1)).toBe(false);
    expect(isBlankOnlySourceRange(md, 1, 3)).toBe(false);
    expect(isBlankOnlySourceRange(md, 6, 6)).toBe(false);
    expect(isBlankOnlySourceRange(md, 9, 9)).toBe(true);
    expect(isBlankOnlySourceRange(md, 12, 12)).toBe(false);
    expect(isBlankOnlySourceRange(md, 15, 15)).toBe(true);
    expect(isBlankOnlySourceRange(md, 99, 99)).toBe(false);
  });

  it('classifies added, removed, in-block diff, and unchanged blank ranges with (blank) label', () => {
    const original = [
      'Para A.', // 0
      '', // 1
      'Para B.', // 2
      '', // 3 (kept)
      '', // 4 (removed)
      '', // 5 (removed)
      'Para C.', // 6
      '', // 7
      'Old X.', // 8
      '', // 9 (removed inside multi-para removed block)
      '', // 10 (removed inside multi-para removed block)
      'Old Y.', // 11
      '', // 12
      'Footer.', // 13
    ].join('\n');

    const modified = [
      'Para A.', // 0
      '', // 1 (kept)
      '', // 2 (added)
      '', // 3 (added)
      'Para B.', // 4
      '', // 5 (kept)
      'Para C.', // 6
      '', // 7
      'Footer.', // 8
      '', // 9
      'New X.', // 10
      '', // 11 (added inside multi-para added block)
      '', // 12 (added inside multi-para added block)
      'New Y.', // 13
    ].join('\n');

    // Pure added blank lines between unchanged paragraphs (original had 1 blank
    // at line 1, modified has 3 blanks at lines 1..3). Regardless of which
    // subset of the expanded blank run Git/VS Code highlights (top 1..2, bottom
    // 2..3, single 1..1, or full 1..3), all classify as 'added'.
    for (const [from, to] of [
      [2, 3],
      [1, 2],
      [1, 1],
      [1, 3],
    ]) {
      expect(
        classifyBlankLineSelection(original, modified, from, to, 'modified'),
      ).toEqual({
        kind: 'added',
        label: BLANK_LINE_INDICATOR_LABEL,
        count: to - from + 1,
        anchorModifiedLine: from,
      });
    }

    // Pure removed blank lines between unchanged paragraphs (original had 3
    // blanks at lines 3..5, modified has 1 at line 5). Regardless of which
    // subset of the shrunk blank run is selected on 'original', all classify as
    // 'removed'.
    for (const [from, to] of [
      [4, 5],
      [3, 4],
      [3, 3],
      [3, 5],
    ]) {
      const removed = classifyBlankLineSelection(
        original,
        modified,
        from,
        to,
        'original',
      );
      expect(removed).not.toBeNull();
      expect(removed!.kind).toBe('removed');
      expect(removed!.label).toBe('(blank)');
      expect(removed!.count).toBe(to - from + 1);
      expect(removed!.anchorModifiedLine).toBeGreaterThanOrEqual(5);
      expect(removed!.anchorModifiedLine).toBeLessThanOrEqual(6);
    }

    // Blank lines selected inside a larger added diff block
    const addedInside = classifyBlankLineSelection(
      original,
      modified,
      11,
      12,
      'modified',
    );
    expect(addedInside).toEqual({
      kind: 'added',
      label: '(blank)',
      count: 2,
      anchorModifiedLine: 11,
    });

    // Blank lines selected inside a larger removed diff block
    const removedInside = classifyBlankLineSelection(
      original,
      modified,
      9,
      10,
      'original',
    );
    expect(removedInside).not.toBeNull();
    expect(removedInside!.kind).toBe('removed');
    expect(removedInside!.label).toBe('(blank)');
    expect(removedInside!.count).toBe(2);

    // Unchanged blank line gap on modified side (line 5 between Para B and Para C
    // had 0 blank lines added on modified) -> neutral
    const unchanged = classifyBlankLineSelection(
      original,
      modified,
      5,
      5,
      'modified',
    );
    expect(unchanged).toEqual({
      kind: 'neutral',
      label: '(blank)',
      count: 1,
      anchorModifiedLine: 5,
    });

    // Non-diff preview (no originalMarkdown) -> neutral on modified side
    const nonDiff = classifyBlankLineSelection(
      undefined,
      modified,
      2,
      3,
      'modified',
    );
    expect(nonDiff).toEqual({
      kind: 'neutral',
      label: '(blank)',
      count: 2,
      anchorModifiedLine: 2,
    });

    // Non-blank selection returns null
    expect(
      classifyBlankLineSelection(original, modified, 0, 2, 'modified'),
    ).toBeNull();
  });

  it('anchors blank lines to surrounding modified/removed blocks and excludes indented code blocks', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<p data-source-line="2">Para A.</p>',
      '<p data-source-line="6">Para B.</p>',
      '<p data-source-line="8">Para C.</p>',
      '<p class="mpe-diff-block mpe-diff-removed" data-original-line="9">Old X.</p>',
      '<p class="mpe-diff-block mpe-diff-removed" data-original-line="12">Old Y.</p>',
      '<pre data-source-line="14"><code>    line1\n\n    line2</code></pre>',
      '<p data-source-line="18">After code.</p>',
    ].join('');
    document.body.appendChild(root);

    const paragraphs = root.querySelectorAll('p');
    const [pA, pB, pC, oldX, oldY, afterCode] = Array.from(paragraphs);

    // Added blank lines between Para A (line 1) and Para B (line 5)
    expect(findBlankLineAnchorElements(root, 3, 4, 'modified', 3)).toEqual({
      prevEl: pA,
      nextEl: pB,
      insideCodeBlock: false,
    });

    // Pure removed blank lines mapped between Para B (line 5) and Para C (line 7)
    expect(findBlankLineAnchorElements(root, 4, 5, 'original', 6)).toEqual({
      prevEl: pB,
      nextEl: pC,
      insideCodeBlock: false,
    });

    // Removed blank lines between two removed blocks Old X (orig 8) and Old Y (orig 11)
    expect(findBlankLineAnchorElements(root, 9, 10, 'original', 8)).toEqual({
      prevEl: oldX,
      nextEl: oldY,
      insideCodeBlock: false,
    });

    // BOF & EOF anchors (line 0 precedes Para A at line 1)
    expect(findBlankLineAnchorElements(root, 0, 0, 'modified', 0)).toEqual({
      prevEl: null,
      nextEl: pA,
      insideCodeBlock: false,
    });
    expect(findBlankLineAnchorElements(root, 20, 21, 'modified', 20)).toEqual({
      prevEl: afterCode,
      nextEl: null,
      insideCodeBlock: false,
    });

    // Blank line inside an indented 4-space code block (<pre> at line 13)
    const indentedSource = [
      ...Array.from({ length: 13 }, (_, i) => `line ${i}`),
      '    line1', // 13
      '', // 14 (inside indented code block)
      '    line2', // 15
      '', // 16
      'After code.', // 17
    ].join('\n');
    expect(
      findBlankLineAnchorElements(root, 14, 14, 'modified', 14, indentedSource)
        .insideCodeBlock,
    ).toBe(true);
  });
});
