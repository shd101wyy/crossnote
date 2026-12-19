import { lineFragment, parseLineFragment } from '../src/lib/line-fragment';

// The Backlinks panel writes `#L<n>` into the links it shows, and the host
// reads the number as the line of the note, the first line being `L1` — as
// GitHub writes it. It used to be written zero-based, and a click landed one
// line above the paragraph.
describe('a line reference in the fragment of a link', () => {
  it('names the line after the zero-based source line it is written for', () => {
    expect(lineFragment(0)).toBe('L1');
    expect(lineFragment(11)).toBe('L12');
  });

  it('is read back as the line it names', () => {
    expect(parseLineFragment(lineFragment(11))).toEqual({
      startLine: 11,
      endLine: 11,
    });
  });

  it('reads the forms GitHub writes', () => {
    expect(parseLineFragment('L12-L15')).toEqual({
      startLine: 11,
      endLine: 14,
    });
    expect(parseLineFragment('12')).toEqual({ startLine: 11, endLine: 11 });
    expect(parseLineFragment('l12')).toEqual({ startLine: 11, endLine: 11 });
    // `L0` clamps to the first line.
    expect(parseLineFragment('L0')).toEqual({ startLine: 0, endLine: 0 });
  });

  it('is null for a fragment that names a heading or a block', () => {
    expect(parseLineFragment('')).toBeNull();
    expect(parseLineFragment('L12abc')).toBeNull();
    expect(parseLineFragment('setup-guide')).toBeNull();
    expect(parseLineFragment('^abc')).toBeNull();
  });

  it('is null for a number too large for a line of any file', () => {
    expect(parseLineFragment('L99999999999999999999')).toBeNull();
    expect(parseLineFragment('L12-L99999999999999999999')).toBeNull();
  });
});
