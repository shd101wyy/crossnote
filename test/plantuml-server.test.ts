import { createServer } from 'http';
import { writeFileSync } from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { mkdirSync, track } from '../src/lib/temp';
import { Notebook } from '../src/notebook/index';
import { render } from '../src/renderers/puml';

/**
 * A `java` stand-in of the tests: what a test can make it do after it was
 * started — answer a diagram, fail, end.
 */
type MockProcess = {
  write: (chunk: string) => void;
  emit: (event: string, arg?: unknown) => void;
  killed: jest.Mock;
};

/** Every `java` stand-in started, in order. */
const mockProcesses: MockProcess[] = [];

/** Whether the next diagram a stand-in is sent stays unanswered. */
let mockHoldNext = false;

// The plantuml.jar of these tests is not run: `java` is a stand-in that
// answers every diagram it is sent, unless a test holds the answer back.
jest.mock('child_process', () => ({
  spawn: jest.fn(() => {
    const listeners: { [event: string]: (arg?: unknown) => void } = {};
    const standIn = {
      stdin: {
        write: () => {
          if (!mockHoldNext) {
            listeners['data']?.('<svg>FROM_THE_JAR</svg>\n');
          }
        },
      },
      stdout: {
        on: (event: string, listener: (arg?: unknown) => void) =>
          void (listeners[event] = listener),
      },
      on: (event: string, listener: (arg?: unknown) => void) =>
        void (listeners[event] = listener),
      kill: jest.fn(),
    };
    mockProcesses.push({
      write: (chunk) => listeners['data']?.(chunk),
      emit: (event, arg) => listeners[event]?.(arg),
      killed: standIn.kill,
    });
    return standIn;
  }),
}));

/**
 * A PlantUML diagram is sent to the server of the notebook's configuration.
 * The task that sends it is kept for the directory of the note, so it has to
 * follow a change of the server: the configuration of a workspace is applied
 * when the user comes to trust it, with the preview open.
 */
describe('the PlantUML task a directory keeps', () => {
  track();

  /** The server of the tests, and what it was asked. */
  async function makeServer() {
    const received: string[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        received.push(request.url === '/first' ? body : '');
        response
          .writeHead(200, { 'content-type': 'image/svg+xml' })
          .end('<svg xmlns="http://www.w3.org/2000/svg" />');
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as { port: number };
    return { server, received, url: `http://127.0.0.1:${port}/first` };
  }

  /** A directory with a file where the plantuml.jar is looked for. */
  function makeJarDirectory() {
    const directory = mkdirSync({ prefix: 'xnote-plantuml-' });
    const plantumlJarPath = path.join(directory, 'plantuml.jar');
    writeFileSync(plantumlJarPath, 'not really a jar');
    return { directory, plantumlJarPath };
  }

  const diagram = '@startuml\nAlice -> Bob\n@enduml';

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

  describe('the plantuml.jar', () => {
    let directory: string;
    let plantumlJarPath: string;
    const renderFor = (serverURL: string, trusted = true) =>
      render({
        content: diagram,
        fileDirectoryPath: directory,
        serverURL,
        plantumlJarPath,
        trusted,
      });

    beforeEach(() => {
      ({ directory, plantumlJarPath } = makeJarDirectory());
      (spawn as jest.Mock).mockClear();
      mockProcesses.length = 0;
      mockHoldNext = false;
    });

    it('is run while the notebook is trusted', async () => {
      expect(await renderFor('')).toBe('<svg>FROM_THE_JAR</svg>');
    });

    // The jar reads the files a diagram includes, wherever they are. The
    // task of a directory is kept from one render to the next — by every
    // notebook of the directory in the process.
    it('is not run by a notebook that is not trusted, though a task is kept', async () => {
      expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');

      await expect(renderFor('', false)).rejects.toThrow(
        'Not rendered with plantuml.jar',
      );
      // No other task was started, and the one kept is stopped.
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(
        (spawn as jest.Mock).mock.results[0].value.kill,
      ).toHaveBeenCalled();
    });

    // A task stopped for another ends after the other began.
    it('leaves the task that follows it its place when it ends', async () => {
      expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');
      await expect(renderFor('', false)).rejects.toThrow(
        'Not rendered with plantuml.jar',
      );
      expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');

      // The first `java` reports its end only now.
      mockProcesses[0].emit('exit');
      expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');

      // The task that follows is still the one of the directory: no third
      // one was started, to leave the second running with nobody to stop it.
      expect(spawn).toHaveBeenCalledTimes(2);
    });

    it('answers the renders that wait for it when it is stopped', async () => {
      // A diagram of a trusted notebook is with the task, unanswered.
      mockHoldNext = true;
      const waiting = renderFor('', true);
      await new Promise((resolve) => setImmediate(resolve));

      await expect(renderFor('', false)).rejects.toThrow(
        'Not rendered with plantuml.jar',
      );

      const answered = await Promise.race([
        waiting,
        new Promise<string>((resolve) =>
          setTimeout(() => resolve('still waiting'), 1000),
        ),
      ]);
      expect(answered).toContain('was stopped');
    });

    it('follows a change of the jar', async () => {
      expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');

      const otherJarPath = path.join(directory, 'plantuml-other.jar');
      writeFileSync(otherJarPath, 'not really a jar either');
      plantumlJarPath = otherJarPath;
      expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');

      expect(spawn).toHaveBeenCalledTimes(2);
      expect((spawn as jest.Mock).mock.calls[1][1]).toContain(otherJarPath);
      expect(mockProcesses[0].killed).toHaveBeenCalled();
    });

    it('gives way to the server the configuration names', async () => {
      const { server, received, url } = await makeServer();
      try {
        expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');

        expect(await renderFor(url)).toContain('<svg');

        expect(received).toEqual([diagram]);
      } finally {
        server.close();
      }
    });

    it('gives way to the jar the configuration names', async () => {
      const { server, received, url } = await makeServer();
      try {
        await renderFor(url);

        expect(await renderFor('', true)).toBe('<svg>FROM_THE_JAR</svg>');

        expect(received).toHaveLength(1);
      } finally {
        server.close();
      }
    });
  });
});
