/**
 * Where `content` — a line of an inline content, from its first non-space
 * character — stands in the line of the note at or after `from`: the index of
 * its first character and the index after its last, or null where it does not
 * stand.
 */
export function findContent(
  line: string,
  content: string,
  from: number,
): [number, number] | null {
  for (let start = from; start + content.length <= line.length; start += 1) {
    const end = contentEndsAt(line, start, content);
    if (end !== null) {
      return [start, end];
    }
  }
  return null;
}

/**
 * The index in `line` after the characters `from`…`to` of `content` that
 * stand at `at`, or null where they do not stand. A backslash the line has
 * and the content does not is stepped over: a cell of a table has `\|`
 * unescaped.
 */
export function contentEndsAt(
  line: string,
  at: number,
  content: string,
  from: number = 0,
  to: number = content.length,
): number | null {
  let i = at;
  for (let j = from; j < to; j += 1, i += 1) {
    let code = line.charCodeAt(i);
    if (
      code === 0x5c /* '\' */ &&
      // One that the content has too (`\\`) is a character of the text.
      content.charCodeAt(j) !== 0x5c &&
      line.charCodeAt(i + 1) === content.charCodeAt(j)
    ) {
      i += 1;
      code = line.charCodeAt(i);
    }
    if (code !== content.charCodeAt(j)) {
      return null;
    }
  }
  return i;
}
