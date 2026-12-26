/**
 * The text of an ATX heading without its closing sequence: the `##` at the
 * end of `## Usage ##` closes the heading and is no part of what it says. As
 * in CommonMark, the `#` that close stand at the end after a space or a tab,
 * so the ones of `# C#` and of `# a \#` are text.
 * @param heading what follows the opening `#` of the line
 */
export function withoutClosingSequence(heading: string): string {
  return heading.replace(/(?:^|[ \t])#+\s*$/, '');
}
