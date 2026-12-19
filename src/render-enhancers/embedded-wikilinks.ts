import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { escape } from 'html-escaper';
import * as path from 'path';
import {
  isOutsideUntrustedNotebook,
  untrustedNotebookRefusal,
} from '../lib/paths';
import { Notebook } from '../notebook';
import { findFragmentTargetLine } from '../notebook/note-fragments';
import {
  importFileKey,
  importRefusal,
  selfEmbedRefusal,
} from '../markdown-engine/transformer';

/**
 * File extensions where reading the file as a UTF-8 string and
 * embedding it as a `<pre><code>` block would produce garbage (binary
 * content gets mangled into `�` replacement characters).  We
 * reject these explicitly with an error message instead of falling
 * through to the text-embed branch.
 *
 * This is not exhaustive — anything unrecognised that turns out to
 * be binary will still produce ugly output — but it covers the
 * common offenders that a notebook-style workspace would actually
 * have lying around.
 */
const BINARY_EMBED_EXTENSIONS = new Set([
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dmg',
  '.iso',
  '.mp3',
  '.mp4',
  '.mov',
  '.wav',
  '.flac',
  '.ogg',
  '.webm',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
]);

const IMAGE_EMBED_RE = /^\.(apng|avif|gif|jpeg|jpg|png|svg|bmp|webp|emf)$/;

/**
 * An attribute of an embed, as the transformer wrote it. A note can write
 * the element itself, with a value that is not percent-encoded: that is
 * taken as it is, and the embed fails to find its file — instead of the
 * rendering of the whole note failing.
 */
function embedAttribute(value: string | undefined): string {
  try {
    return decodeURIComponent(value ?? '');
  } catch {
    return value ?? '';
  }
}

export default async function enhance(
  $: CheerioAPI,
  notebook: Notebook,
  fileDirectoryPath: string,
  usePreviewLinkPolicy: boolean,
  /**
   * The chain of imports of the page the embeds stand in (`importRefusal`):
   * an embed is an import of the file, or of a heading or a block of it, and
   * is refused like one.
   */
  importChain: Set<string>,
  /** How many files the page has imported so far (`importRefusal`). */
  importCounter: { count: number },
): Promise<void> {
  const embeds = $('wikilink-embed.wikilink-embed');
  const asyncFunctions: Promise<void>[] = [];

  embeds.each((_i, el: AnyNode) => {
    const attribs = (el as Element).attribs;
    if (!attribs) return;

    const embedPath = embedAttribute(attribs['data-wikilink-embed-path']);
    const embedText = embedAttribute(attribs['data-wikilink-embed-text']);
    const blockRef = embedAttribute(attribs['data-wikilink-embed-block-ref']);
    // `![[#heading]]` and `![[^block-id]]` name no file: a part of the note
    // they stand in is not embedded.
    if (!embedPath) {
      const target =
        blockRef && !embedText.includes(`^${blockRef}`)
          ? `${embedText}^${blockRef}`
          : embedText;
      $(el).replaceWith(
        `<div class="wikilink-embed-content wikilink-embed-error">${escape(
          selfEmbedRefusal(target),
        )}</div>`,
      );
      return;
    }

    asyncFunctions.push(
      resolveEmbed(
        $,
        notebook,
        fileDirectoryPath,
        $(el),
        embedPath,
        embedText,
        blockRef,
        importChain,
        importCounter,
        usePreviewLinkPolicy,
      ),
    );
  });

  await Promise.all(asyncFunctions);
}

async function resolveEmbed(
  _$: CheerioAPI,
  notebook: Notebook,
  fileDirectoryPath: string,
  $placeholder: ReturnType<CheerioAPI>,
  embedPath: string,
  embedText: string,
  blockRef: string,
  importChain: Set<string>,
  importCounter: { count: number },
  usePreviewLinkPolicy: boolean,
): Promise<void> {
  if (embedPath.match(/^https?:\/\//)) {
    $placeholder.replaceWith(
      `<div class="wikilink-embed-content wikilink-embed-error">Remote content embedding is not supported: ${escape(
        embedPath,
      )}</div>`,
    );
    return;
  }

  let resolvedPath: string;

  if (embedPath.startsWith('/')) {
    resolvedPath = path.resolve(notebook.notebookPath.fsPath, '.' + embedPath);
  } else {
    resolvedPath = path.resolve(fileDirectoryPath, embedPath);
  }

  let hash = '';
  const hashIndex = resolvedPath.lastIndexOf('#');
  if (hashIndex > 0) {
    hash = resolvedPath.substring(hashIndex);
    resolvedPath = resolvedPath.substring(0, hashIndex);
  }

  // A notebook the user does not vouch for imports nothing from outside it.
  if (isOutsideUntrustedNotebook(notebook, resolvedPath)) {
    $placeholder.replaceWith(
      `<div class="wikilink-embed-content wikilink-embed-error">${escape(
        untrustedNotebookRefusal('Not embedded', embedPath),
      )}</div>`,
    );
    return;
  }

  // Decide what to do BEFORE reading the file — for image and binary
  // targets we don't need (or want) the byte content in memory.
  const extname = path.extname(resolvedPath).toLowerCase();

  // Image: emit an <img> tag.  Don't read the file.
  if (IMAGE_EMBED_RE.test(extname)) {
    $placeholder.replaceWith(
      `<div class="wikilink-embed-content"><img src="${escape(
        resolvedPath,
      )}" alt="${escape(embedText)}"></div>`,
    );
    return;
  }

  // Known binary types: refuse with a clear error rather than reading
  // the bytes as UTF-8 and embedding gibberish into the preview HTML.
  if (BINARY_EMBED_EXTENSIONS.has(extname)) {
    $placeholder.replaceWith(
      `<div class="wikilink-embed-content wikilink-embed-error">Cannot embed binary file: ${escape(
        embedPath,
      )}</div>`,
    );
    return;
  }

  let content: string;
  try {
    content = await notebook.fs.readFile(resolvedPath);
  } catch {
    $placeholder.replaceWith(
      `<div class="wikilink-embed-content wikilink-embed-error">File not found: ${escape(
        embedPath,
      )}</div>`,
    );
    return;
  }

  if (notebook.config.markdownFileExtensions.includes(extname)) {
    try {
      let markdownContent = content;

      let fragment = blockRef ? `^${blockRef}` : hash ? hash.slice(1) : '';
      try {
        // URL-decode so `#Filenaming%20conventions` matches the same
        // heading as `#Filenaming conventions`.
        fragment = decodeURIComponent(fragment);
      } catch {
        // Leave as-is on malformed encoding.
      }

      if (fragment) {
        const lines = markdownContent.split('\n');
        const lineIdx = findFragmentTargetLine(markdownContent, fragment);
        if (lineIdx >= 0) {
          if (fragment.startsWith('^')) {
            // Block: paragraph (contiguous non-blank lines) containing
            // the `^id` marker; strip the trailing token from output.
            let startIdx = lineIdx;
            while (startIdx > 0 && lines[startIdx - 1].trim() !== '') {
              startIdx--;
            }
            let endIdx = lineIdx;
            while (
              endIdx < lines.length - 1 &&
              lines[endIdx + 1].trim() !== ''
            ) {
              endIdx++;
            }
            const para = lines.slice(startIdx, endIdx + 1);
            const relIdx = lineIdx - startIdx;
            para[relIdx] = para[relIdx].replace(/\s\^[a-zA-Z0-9_-]+\s*$/, '');
            markdownContent = para.join('\n');
          } else {
            // Heading: heading line + everything up to next heading at
            // same or higher level.
            const levelMatch = lines[lineIdx].match(/^(#{1,6})\s/);
            const level = levelMatch ? levelMatch[1].length : 1;
            let endLineIndex = lines.length;
            for (let i = lineIdx + 1; i < lines.length; i++) {
              const m = lines[i].match(/^(#{1,6})\s/);
              if (m && m[1].length <= level) {
                endLineIndex = i;
                break;
              }
            }
            markdownContent = lines.slice(lineIdx, endLineIndex).join('\n');
          }
        } else {
          $placeholder.replaceWith(
            `<div class="wikilink-embed-content wikilink-embed-error">${
              fragment.startsWith('^')
                ? 'Block reference not found'
                : 'Heading not found'
            }: ${escape(fragment.replace(/^\^/, ''))}</div>`,
          );
          return;
        }
      }

      // A file, or a heading or a block of it, is not embedded where it is
      // already on the way down — the file embeds itself, through other files
      // — nor past what a page may import in all.
      const part = blockRef ? `#^${blockRef}` : hash;
      const key = importFileKey(resolvedPath) + part;
      const refusal = importRefusal(
        importChain,
        importCounter.count,
        key,
        embedPath + (blockRef ? `^${blockRef}` : ''),
      );
      if (refusal) {
        $placeholder.replaceWith(
          `<div class="wikilink-embed-content wikilink-embed-error">${escape(
            refusal,
          )}</div>`,
        );
        return;
      }
      importCounter.count++;

      // The file embedded is rendered as a page of its own, whose embeds are
      // resolved with the chain and the count of this page.
      const engine = notebook.getNoteMarkdownEngine(resolvedPath);
      const { html } = await engine.parseMD(markdownContent, {
        useRelativeFilePath: false,
        isForPreview: true,
        usePreviewLinkPolicy,
        hideFrontMatter: true,
        fileDirectoryPath: path.dirname(resolvedPath),
        importChain: new Set(importChain).add(key),
        importCounter,
      });

      // The inner `div` is what the embed was read into the page as before:
      // kept, so that the page is laid out as it was.
      $placeholder.replaceWith(
        `<div class="wikilink-embed-content"><div>${html}</div></div>`,
      );
    } catch (error) {
      $placeholder.replaceWith(
        `<div class="wikilink-embed-content wikilink-embed-error">Error rendering embed: ${escape(
          String(error),
        )}</div>`,
      );
    }
  } else {
    // Unknown / text-y extension: embed as a fenced code block.  We
    // already filtered out the binary cases up front so this is safe
    // for `.txt`, `.json`, `.csv`, source files, etc.
    $placeholder.replaceWith(
      `<div class="wikilink-embed-content"><pre class="language-text"><code>${escape(
        content,
      )}</code></pre></div>`,
    );
  }
}
