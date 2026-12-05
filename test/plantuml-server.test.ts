import { createServer } from 'http';
import * as path from 'path';
import { mkdirSync, track } from '../src/lib/temp';
import { Notebook } from '../src/notebook/index';

/**
 * A PlantUML diagram is sent to the server of the notebook's configuration.
 * The task that sends it is kept for the directory of the note, so it has to
 * follow a change of the server: the configuration of a workspace is applied
 * when the user comes to trust it, with the preview open.
 */
describe('the PlantUML server of a diagram', () => {
  track();

  it('follows the configuration without a reload', async () => {
    // One server, two addresses: each request says which one it was sent to.
    const requested: string[] = [];
    const server = createServer((_request, response) => {
      requested.push(_request.url || '');
      response
        .writeHead(200, { 'content-type': 'image/svg+xml' })
        .end('<svg xmlns="http://www.w3.org/2000/svg" />');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as { port: number };

    try {
      const directory = mkdirSync({ prefix: 'xnote-plantuml-' });
      const notebook = await Notebook.init({
        notebookPath: directory,
        config: { plantumlServer: `http://127.0.0.1:${port}/first` },
      });
      const engine = notebook.getNoteMarkdownEngine(
        path.join(directory, 'note.md'),
      );
      const render = () =>
        engine.parseMD('```plantuml\nAlice -> Bob: hello\n```\n', {
          useRelativeFilePath: false,
          isForPreview: true,
          hideFrontMatter: false,
        });

      await render();
      // What the VS Code extension does when the configuration changes:
      // loads it again and refreshes the preview.
      notebook.updateConfig({
        plantumlServer: `http://127.0.0.1:${port}/second`,
      });
      notebook.clearAllNoteMarkdownEngineCaches();
      await render();

      expect(requested).toEqual(['/first', '/second']);
    } finally {
      server.close();
    }
  });
});
