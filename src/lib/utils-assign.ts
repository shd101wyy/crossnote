import type { MarkdownIt } from 'markdown-it';

/**
 * The instance for a plugin that merges its options with `md.utils.assign` —
 * `markdown-it-emoji` and `markdown-it-html5-embed` do — a helper markdown-it
 * 15 removed, from an object 15.1 freezes. The parsers, the renderer and the
 * options are the instance's own; `utils` is a copy that has the helper.
 */
export function withUtilsAssign(md: MarkdownIt): MarkdownIt {
  return Object.create(md, {
    utils: { value: { ...md.utils, assign: Object.assign } },
  });
}
