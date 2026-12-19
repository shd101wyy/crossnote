import {
  joinLinesKeepingBreaks,
  splitLinesKeepingBreaks,
} from '../../src/lib/lines';
import { toggleTaskCheckbox } from '../../src/lib/task-checkbox';

describe('splitLinesKeepingBreaks', () => {
  test.each([
    ['', ['']],
    ['a', ['a']],
    ['a\nb', ['a\n', 'b']],
    ['a\n', ['a\n', '']],
    ['a\r\nb\r\n', ['a\r\n', 'b\r\n', '']],
    ['a\rb', ['a\r', 'b']],
    ['a\r\n\r\nb\rc\n', ['a\r\n', '\r\n', 'b\r', 'c\n', '']],
  ])('%j', (text, lines) => {
    expect(splitLinesKeepingBreaks(text)).toEqual(lines);
    expect(joinLinesKeepingBreaks(lines)).toBe(text);
  });

  test('a line without a break is followed by a newline where another comes after it', () => {
    expect(
      joinLinesKeepingBreaks(['a\n', 'one', '<!-- /code_chunk_output -->\n']),
    ).toBe('a\none\n<!-- /code_chunk_output -->\n');
    expect(joinLinesKeepingBreaks(['a\n', 'one'])).toBe('a\none');
  });
});

describe('toggleTaskCheckbox', () => {
  test.each([
    ['a\rb [ ]\nc [ ]\n', 1, 'a\rb [x]\nc [ ]\n'],
    ['a\r\nb [ ]\r\nc [x]\r\n', 2, 'a\r\nb [ ]\r\nc [ ]\r\n'],
    ['- [ ] a\n- [x] b\n', 1, '- [ ] a\n- [ ] b\n'],
    // Without an offset the first `[ ]` is checked, or the first `[x]` cleared.
    ['| [x] | [ ] |\n', 0, '| [x] | [x] |\n'],
    ['a [x] b\n', 0, 'a [ ] b\n'],
  ])('%j', (text, line, expected) => {
    expect(toggleTaskCheckbox(text, line)).toBe(expected);
  });

  test('the marker at the offset, and nothing at another column', () => {
    expect(toggleTaskCheckbox('| [x] | [ ] |\n', 0, 8)).toBe('| [x] | [x] |\n');
    expect(toggleTaskCheckbox('| [x] | [ ] |\n', 0, 3)).toBeUndefined();
  });

  test.each([-1, 2, 1.5, NaN])('has no line %p', (line) => {
    expect(toggleTaskCheckbox('a [ ]\n', line)).toBeUndefined();
  });
});
