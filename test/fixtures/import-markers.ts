/**
 * An `![@embedding](…){embedding="…"}` carries the markdown of a file that is
 * imported, encoded. The transformer puts two markers around that of a
 * markdown file (`importStartMarker`): they carry the token of the rendering
 * and the directory of the file, which no expected output can hold. These
 * read what an embedding carries, with the markers or without them.
 */

/** The text an embedding carries. */
export function carried(embedding: string): string {
  return decodeURIComponent(
    Buffer.from(embedding, 'base64').toString('latin1'),
  );
}

/**
 * The text of an embedding without the markers of an imported file: what it
 * was before there were markers. Text that carries none is as it is.
 */
export function withoutImportMarkers(text: string): string {
  return text
    .replace(/^<!--crossnote-import:[0-9a-f]{32}:[^>]*-->/, '')
    .replace(/\n<!--crossnote-import-end:[0-9a-f]{32}-->$/, '');
}

/** An embedding, encoded as the transformer writes it. */
export function carrying(text: string): string {
  return Buffer.from(encodeURIComponent(text)).toString('base64');
}

/**
 * An output with what every embedding carries freed of the markers of an
 * imported file, encoded again as the output writes it.
 */
export function embeddingsWithoutImportMarkers(outputString: string): string {
  return outputString.replace(/embedding="([^"]+)"/g, (_match, embedding) => {
    return `embedding="${carrying(withoutImportMarkers(carried(embedding)))}"`;
  });
}
