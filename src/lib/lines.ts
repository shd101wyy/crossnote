/** A line as split below, with the break that ends it. */
const BREAK_AT_THE_END = /\r\n$|\r$|\n$/;

/**
 * The lines of a text as VS Code and the parser count them — a `\r` alone
 * ends a line too — each keeping the break that ends it as it was written, so
 * that what is made of them again is the text as it was, break for break.
 */
export function splitLinesKeepingBreaks(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x0a || code === 0x0d) {
      if (code === 0x0d && text.charCodeAt(i + 1) === 0x0a) {
        i += 1; // `\r\n` ends one line
      }
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  lines.push(text.slice(start));
  return lines;
}

/**
 * The lines `splitLinesKeepingBreaks` made, joined again:
 * `joinLinesKeepingBreaks(splitLinesKeepingBreaks(text))` is `text`. A line
 * without a break is followed by a newline where another comes after it —
 * a result put in the place of lines of output ends none of its own.
 */
export function joinLinesKeepingBreaks(lines: string[]): string {
  return lines
    .map((line, index) =>
      index === lines.length - 1 || BREAK_AT_THE_END.test(line)
        ? line
        : line + '\n',
    )
    .join('');
}
