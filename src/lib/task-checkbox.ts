/**
 * Toggle the task marker at `offset` (the index of `[`) on a line of a note:
 * `[ ]` becomes `[x]`; `[x]` and `[X]` become `[ ]`. Without `offset`, the
 * first `[ ]` on the line is checked, or the first `[x]`/`[X]` is cleared —
 * the reading of a checkbox that names its line only. Returns undefined when
 * nothing on the line matches.
 */
export function toggleTaskCheckboxLine(
  line: string,
  offset?: number,
): string | undefined {
  if (offset !== undefined) {
    if (!Number.isInteger(offset) || offset < 0 || offset + 3 > line.length) {
      return undefined;
    }
    const token = line.slice(offset, offset + 3);
    if (token[0] !== '[' || token[2] !== ']' || !/^[ xX]$/.test(token[1])) {
      return undefined;
    }
    const next = token[1] === ' ' ? '[x]' : '[ ]';
    return line.slice(0, offset) + next + line.slice(offset + 3);
  }

  const unchecked = line.indexOf('[ ]');
  if (unchecked >= 0) {
    return line.slice(0, unchecked) + '[x]' + line.slice(unchecked + 3);
  }
  const checked = line.search(/\[[xX]\]/);
  return checked >= 0
    ? line.slice(0, checked) + '[ ]' + line.slice(checked + 3)
    : undefined;
}
