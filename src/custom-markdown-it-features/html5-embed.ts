// tslint:disable-next-line no-implicit-dependencies
import type { MarkdownIt } from 'markdown-it';
import MarkdownItHtml5Embed from 'markdown-it-html5-embed';
import { withUtilsAssign } from '../lib/utils-assign';
import { Notebook } from '../notebook';

const optionsFromConfig = (notebook: Notebook) => ({
  html5embed: {
    useImageSyntax: notebook.config.HTML5EmbedUseImageSyntax,
    useLinkSyntax: notebook.config.HTML5EmbedUseLinkSyntax,
    isAllowedHttp: notebook.config.HTML5EmbedIsAllowedHttp,
    attributes: {
      audio: notebook.config.HTML5EmbedAudioAttributes,
      video: notebook.config.HTML5EmbedVideoAttributes,
    },
  },
});

export default (md: MarkdownIt, notebook: Notebook) => {
  if (!notebook.config.enableHTML5Embed) {
    return;
  }

  const { html5embed } = optionsFromConfig(notebook);
  md.use((instance: MarkdownIt) =>
    MarkdownItHtml5Embed(withUtilsAssign(instance), {
      html5embed: { ...html5embed, useLinkSyntax: false },
    }),
  );

  if (html5embed.useLinkSyntax) {
    // The plugin keeps one fallback renderer for the two rules it overrides,
    // so with both syntaxes on a plain image fell back to the token renderer
    // and lost its alt text (markdown-it-html5-embed 1.0.0). Applied once per
    // syntax, each override keeps its own.
    md.use((instance: MarkdownIt) =>
      MarkdownItHtml5Embed(withUtilsAssign(instance), {
        html5embed: { ...html5embed, useImageSyntax: false },
      }),
    );

    // The plugin's clearTokens walks from a media link's first child to the
    // end of the paragraph and throws on anything but a text token and the
    // link's close: emphasis in the link text, a line break in it, an image
    // or a second link after it. The whole render failed there
    // (markdown-it-html5-embed 1.0.0). A link it would throw on stays a link.
    // The plugin installed it just above, the link syntax being on.
    const embedLinkOpen = md.renderer.rules.link_open!;
    md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
      for (let i = idx + 1; i < tokens.length; i++) {
        if (tokens[i].type !== 'text' && tokens[i].type !== 'link_close') {
          return self.renderToken(tokens, idx, options);
        }
      }
      return embedLinkOpen(tokens, idx, options, env, self);
    };
  }
};
