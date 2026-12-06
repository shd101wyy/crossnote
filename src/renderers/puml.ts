import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { existsSync } from 'fs';
import * as path from 'path';
import PlantUMLServerTask from './puml-server';

/**
 * key is fileDirectoryPath, value is PlantUMLTask
 */
const TASKS: { [key: string]: PlantUMLTask | PlantUMLServerTask | null } = {};

/**
 * key is fileDirectoryPath, value is String
 */
const CHUNKS: { [key: string]: string } = {};

/**
 * key is fileDirectoryPath, value is Array
 */
const CALLBACKS: { [key: string]: ((result: string) => void)[] } = {};

class PlantUMLTask {
  private plantumlJarPath: string;
  private fileDirectoryPath: string;
  private chunks: string;
  private callbacks: ((result: string) => void)[];
  private task: ChildProcessWithoutNullStreams | null;

  constructor(plantumlJarPath: string, fileDirectoryPath: string) {
    this.plantumlJarPath = plantumlJarPath;
    this.fileDirectoryPath = fileDirectoryPath;
    this.chunks = CHUNKS[this.fileDirectoryPath] || '';
    this.callbacks = CALLBACKS[this.fileDirectoryPath] || [];
    this.task = null;

    this.startTask();
  }

  public generateSVG(content: string): Promise<string> {
    return new Promise((resolve) => {
      this.callbacks.push(resolve);
      this.task?.stdin.write(content + '\n');
    });
  }

  /** The jar the task runs. */
  public get jarPath() {
    return this.plantumlJarPath;
  }

  /**
   * Stop the process of the task. It is not used again: what it had of a
   * diagram is dropped with it, and its callers are answered, that they do
   * not wait for a diagram that is not coming.
   */
  public stop() {
    this.chunks = '';
    const stopped = JSON.stringify({
      error: 'The PlantUML task of this directory was stopped',
    });
    this.callbacks.forEach((callback) => callback(stopped));
    this.callbacks = [];
    this.task?.kill();
  }

  private startTask() {
    // Hide the console window `java.exe` would flash on Windows.
    // `detached: false` keeps it owned by this process, so it still dies
    // with the extension host.
    this.task = spawn(
      'java',
      [
        '-Djava.awt.headless=true',
        '-Dfile.encoding=UTF-8',
        '-Dplantuml.include.path=' +
          [this.fileDirectoryPath /*getExtensionConfigPath()*/].join(
            path.delimiter,
          ),
        '-jar',
        this.plantumlJarPath,
        // '-graphvizdot', 'exe'
        '-pipe',
        '-tsvg',
        '-charset',
        'UTF-8',
      ],
      { windowsHide: true },
    );

    this.task.stdout.on('data', (chunk) => {
      let data: string = (chunk as Buffer | string).toString();
      this.chunks += data;
      if (
        this.chunks.trimRight().endsWith('</svg>') &&
        (this.chunks.match(/<svg/g) ?? []).length ===
          (this.chunks.match(/<\/svg>/g) ?? []).length
      ) {
        data = this.chunks;
        this.chunks = ''; // clear CHUNKS
        const regex = /<svg[^>]*>[\s\S]*?<\/svg>/g;
        const diagrams = data.match(regex);
        if (diagrams != null) {
          diagrams.forEach((diagram) => {
            if (diagram.length) {
              const callback = this.callbacks.shift();
              if (callback) {
                callback(diagram.startsWith('<') ? diagram : '<svg ' + diagram);
              }
            }
          });
        }
      }
    });

    this.task.on('error', (err) => {
      // Return error object to rendered doc
      this.callbacks.forEach((cb) => cb(JSON.stringify(err)));
      this.closeSelf();
    });
    this.task.on('exit', () => this.closeSelf());
  }

  /**
   * stop this.task and store this.chunks and this.callbacks
   */
  private closeSelf() {
    // A task stopped for another has handed its place over already, and
    // ends after the other began: what it leaves is not the directory's.
    if (TASKS[this.fileDirectoryPath] !== this) {
      return;
    }
    TASKS[this.fileDirectoryPath] = null;
    CHUNKS[this.fileDirectoryPath] = this.chunks;
    CALLBACKS[this.fileDirectoryPath] = this.callbacks;
  }
}

// async call
export async function render({
  content,
  fileDirectoryPath,
  serverURL,
  plantumlJarPath,
  trusted = true,
}: {
  content: string;
  fileDirectoryPath: string;
  serverURL: string;
  plantumlJarPath: string;
  /**
   * Whether the user vouches for the files of the notebook. The jar reads
   * the files a diagram includes, wherever they are: a notebook that is not
   * trusted does not run it, whoever made the task the directory keeps.
   */
  trusted?: boolean;
}): Promise<string> {
  content = content.trim();
  // ' @crossnote_file_directory_path:/fileDirectoryPath
  // fileDirectoryPath
  const match = content.match(/^'\s@crossnote_file_directory_path:(.+)$/m);
  if (match) {
    fileDirectoryPath = match[1];
  }

  const startMatch = content.match(/^@start(.+?)\s+/m);
  if (startMatch) {
    if (!content.match(new RegExp(`^\\@end${startMatch[1]}`, 'm'))) {
      content = '@startuml\n@enduml'; // error
    }
  } else {
    content = `@startuml
${content}
@enduml`;
  }

  // The task a directory keeps is used only while it is the one the
  // configuration asks for now — a setting edited, or the configuration of a
  // workspace applied once the user comes to trust it, with the preview open,
  // is followed without a reload — and while the notebook is trusted, for
  // the jar. The task is kept from one render to the next, by every notebook
  // of the directory in the process.
  const task = TASKS[fileDirectoryPath];
  if (task) {
    const kept =
      task instanceof PlantUMLServerTask
        ? task.serverURL === serverURL
        : !serverURL && trusted && task.jarPath === plantumlJarPath;
    if (!kept) {
      if (task instanceof PlantUMLTask) {
        task.stop();
      }
      TASKS[fileDirectoryPath] = null;
    }
  }

  if (!TASKS[fileDirectoryPath]) {
    if (serverURL) {
      TASKS[fileDirectoryPath] = new PlantUMLServerTask(serverURL);
    } else {
      if (!trusted) {
        throw new Error(
          `Not rendered with plantuml.jar: PlantUML reads the files a diagram includes, and this notebook is not trusted.
A PlantUML server can be used instead: the setting "markdown-preview-enhanced.plantumlServer" names one.`,
        );
      }
      if (!existsSync(plantumlJarPath)) {
        throw new Error(`plantuml.jar file not found: "${plantumlJarPath}"

Please download plantuml.jar from https://plantuml.com/download.  
${plantumlJarPath ? `Then please put it at "${plantumlJarPath}"` : ``}

If you are using VSCode or coc.nvim, then please set the setting "markdown-preview-enhanced.plantumlJarPath" to the absolute path of plantuml.jar file.

If you don't want to use plantuml.jar, then you can use the online plantuml server 
by setting the setting "markdown-preview-enhanced.plantumlServer" to the URL of the online plantuml server, for example: https://kroki.io/plantuml/svg/
`);
      }
      // init `plantuml.jar` task
      TASKS[fileDirectoryPath] = new PlantUMLTask(
        plantumlJarPath,
        fileDirectoryPath,
      );
    }
  }

  return (await TASKS[fileDirectoryPath]?.generateSVG(content)) ?? '';
}
