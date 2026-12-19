/**
 * A line reference in the fragment of a link, as GitHub writes it for a
 * file: `#L12` names the twelfth line, and `#L12-L15` a range. The first
 * line of a note is `L1`, while `sourceLine` of a reference counts from
 * zero — `lineFragment` writes the one for the other, and
 * `parseLineFragment` reads it.
 */
export interface LineFragmentTarget {
  /** 0-based first line to reveal */
  startLine: number;
  /** 0-based last line of the range, inclusive (== startLine for single lines) */
  endLine: number;
}

/** The fragment that names a 0-based source line of a note: `L12` for its eleventh. */
export function lineFragment(sourceLine: number): string {
  return `L${sourceLine + 1}`;
}

const LINE_FRAGMENT_RE = /^L?(\d+)(?:-L?(\d+))?$/i;

/**
 * Read a line reference from the fragment of a link — `L12`, `12`,
 * `L12-L15`. Returns null when the fragment is not one, so that it can be
 * resolved as a heading or a block id instead. A fragment of digits alone
 * names a line as well (`12` is the twelfth): a caller that lets a heading
 * written so win reads the headings of the note first.
 */
export function parseLineFragment(fragment: string): LineFragmentTarget | null {
  const found = fragment.match(LINE_FRAGMENT_RE);
  if (!found) {
    return null;
  }
  const first = lineOf(found[1]);
  const last = found[2] ? lineOf(found[2]) : first;
  return first === null || last === null
    ? null
    : { startLine: first, endLine: Math.max(last, first) };
}

/** The 0-based line a number of the fragment names, `L1` being the first; a number too large for a line of any file names none. */
function lineOf(digits: string): number | null {
  const number = Number(digits);
  return Number.isSafeInteger(number) ? Math.max(0, number - 1) : null;
}
