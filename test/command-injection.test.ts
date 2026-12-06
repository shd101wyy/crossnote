/**
 * Regression tests for Windows command injection via clicked preview links
 * and diagram output filenames (reported by @byte16384).
 *
 * A crafted markdown link such as
 *   [x](mailto:hello@byte256.csrf.blog%26%20calc.exe)
 * decodes to `mailto:hello@byte256.csrf.blog& calc.exe` and used to reach
 * `child_process.exec('start ' + href)`, where cmd.exe interpreted `&` as a
 * command separator — one-click RCE on Windows. `openFile` must never use a
 * shell. Likewise the diagram `filename` attribute flows into image converters
 * that shell out, so it must be sanitized.
 *
 * The same file also covers the diagram CLI wrappers (CVE-2022-45026): the
 * mermaid and wavedrom converters spawn `npx` through `cross-spawn` with no
 * shell of our own, so that the output paths they are handed — built from
 * untrusted markdown and from the notebook's own directories — reach the CLI
 * as literal arguments.
 *
 * On Windows `npx` is a batch file, which only `cmd.exe` can run, so what
 * cross-spawn makes of that call is checked here too, against the real module
 * as it is there: before 7.1 an argument of a batch file could start a
 * second command in `cmd.exe`.
 */
import * as child_process from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import spawn from 'cross-spawn';
import { mermaidToPNG } from '../src/tools/mermaid';
import { render as wavedromRender } from '../src/tools/wavedrom';
import { openFile, sanitizeImageFilename } from '../src/utility';

jest.mock('child_process', () => {
  const EventEmitter = jest.requireActual('events');
  // execFile must return a ChildProcess-ish EventEmitter — the WSL branch
  // attaches error/exit listeners to pick the next opener in the chain.
  // `wslpath` gets a callback, which we answer with a converted path so
  // the final explorer.exe hop can be asserted.
  return {
    execFile: jest.fn(
      (
        cmd: string,
        _args: unknown[],
        cb?: (error: unknown, stdout?: string) => void,
      ) => {
        if (cmd === 'wslpath') {
          cb?.(null, '\\\\wsl.localhost\\Ubuntu\\tmp\\crossnote.html\n');
        }
        return new EventEmitter();
      },
    ),
    exec: jest.fn(),
    // spawnSync is where the real cross-spawn of the Windows tests below
    // ends up: its call is what is asserted. cross-spawn reads `error` and
    // `status` off what came back.
    spawnSync: jest.fn(() => ({ status: 0 })),
  };
});

jest.mock('cross-spawn', () => ({
  __esModule: true,
  default: {
    // The diagram CLI wrappers call `spawn.sync`; a Buffer stdout keeps
    // `.toString('utf-8')` working in the wavedrom wrapper. The optional
    // `error`/`null` status let failure tests override the result.
    sync: jest.fn(
      (): { status: number | null; stdout: Buffer; error?: Error } => ({
        status: 0,
        stdout: Buffer.from('<svg></svg>'),
      }),
    ),
  },
}));

const execFileMock = child_process.execFile as unknown as jest.Mock;
const execMock = child_process.exec as unknown as jest.Mock;
const crossSpawnSyncMock = spawn.sync as unknown as jest.Mock;

function withPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
  try {
    return fn();
  } finally {
    if (original) {
      Object.defineProperty(process, 'platform', original);
    }
  }
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const originals = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    originals.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    fn();
  } finally {
    for (const [key, value] of originals) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

describe('openFile never uses a shell (#byte16384 Windows RCE)', () => {
  beforeEach(() => {
    // mockClear, not mockReset: reset would strip the execFile
    // implementation installed by the jest.mock factory.
    execFileMock.mockClear();
    execMock.mockClear();
  });

  it('does not call child_process.exec on Windows', () => {
    withPlatform('win32', () => {
      openFile('mailto:hello@byte256.csrf.blog& calc.exe');
    });
    expect(execMock).not.toHaveBeenCalled();
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it('passes a malicious href as a single, unsplit argument to explorer.exe', () => {
    withPlatform('win32', () => {
      openFile('mailto:hello@byte256.csrf.blog& calc.exe');
    });
    const [command, args] = execFileMock.mock.calls[0];
    expect(command).toBe('explorer.exe');
    // The whole string is one argument — no shell, so `&` cannot split a
    // second command.
    expect(args).toEqual(['mailto:hello@byte256.csrf.blog& calc.exe']);
  });

  it('keeps other shell metacharacters inside one argument', () => {
    withPlatform('win32', () => {
      openFile('http://x/?a=1 && calc.exe | whoami');
    });
    const [, args] = execFileMock.mock.calls[0];
    expect(args).toHaveLength(1);
    expect(args[0]).toBe('http://x/?a=1 && calc.exe | whoami');
  });

  it('normalizes a drive path to a file:// URI and opens via explorer.exe', () => {
    withPlatform('win32', () => {
      openFile('C:\\Users\\me\\report.pdf');
    });
    expect(execFileMock).toHaveBeenCalledWith('explorer.exe', [
      'file:///C:\\Users\\me\\report.pdf',
    ]);
  });

  it('uses `open --` on macOS so a leading-dash arg is not a flag', () => {
    withPlatform('darwin', () => {
      openFile('-x');
    });
    expect(execMock).not.toHaveBeenCalled();
    expect(execFileMock).toHaveBeenCalledWith('open', ['--', '-x']);
  });

  it('uses xdg-open (no shell) on Linux outside WSL', () => {
    withPlatform('linux', () => {
      withEnv({ WSL_DISTRO_NAME: undefined }, () => {
        openFile('mailto:a& calc');
      });
    });
    expect(execMock).not.toHaveBeenCalled();
    expect(execFileMock).toHaveBeenCalledWith('xdg-open', ['mailto:a& calc']);
  });

  it('on WSL prefers wslview and never uses a shell', () => {
    withPlatform('linux', () => {
      withEnv({ WSL_DISTRO_NAME: 'Ubuntu' }, () => {
        openFile('mailto:a& calc');
      });
    });
    expect(execMock).not.toHaveBeenCalled();
    expect(execFileMock).toHaveBeenCalledTimes(1);
    // The whole string is one argument — no shell, so `&` cannot split a
    // second command.
    expect(execFileMock).toHaveBeenCalledWith('wslview', ['mailto:a& calc']);
  });

  it('on WSL falls back through xdg-open to explorer.exe, args unsplit', () => {
    withPlatform('linux', () => {
      withEnv({ WSL_DISTRO_NAME: 'Ubuntu' }, () => {
        openFile('mailto:a& calc');
        // The chain is synchronous: emitting a failure immediately
        // spawns the next opener, so re-read mock.results each step.
        execFileMock.mock.results[0].value.emit('exit', 1); // wslview → xdg-open
        execFileMock.mock.results[1].value.emit('exit', 127); // xdg-open → wslpath + explorer.exe
      });
    });
    const calls = execFileMock.mock.calls.map(([cmd, args]) => [cmd, args]);
    expect(calls).toContainEqual(['wslview', ['mailto:a& calc']]);
    expect(calls).toContainEqual(['xdg-open', ['mailto:a& calc']]);
    expect(calls).toContainEqual([
      'explorer.exe',
      ['\\\\wsl.localhost\\Ubuntu\\tmp\\crossnote.html'],
    ]);
    expect(execMock).not.toHaveBeenCalled();
  });
});

describe('sanitizeImageFilename (diagram export filename injection)', () => {
  it('accepts plain file names', () => {
    expect(sanitizeImageFilename('diagram.png')).toBe('diagram.png');
    expect(sanitizeImageFilename('my-chart_v2.png')).toBe('my-chart_v2.png');
  });

  it('accepts a subdirectory path', () => {
    expect(sanitizeImageFilename('assets/diagram.png')).toBe(
      'assets/diagram.png',
    );
  });

  it('accepts non-ASCII (Unicode) filenames', () => {
    // Unicode letters have no shell meaning; non-English filenames must work.
    expect(sanitizeImageFilename('图表.png')).toBe('图表.png');
    expect(sanitizeImageFilename('schéma_électrique.png')).toBe(
      'schéma_électrique.png',
    );
    expect(sanitizeImageFilename('диаграмма.png')).toBe('диаграмма.png');
    expect(sanitizeImageFilename('assets/図.png')).toBe('assets/図.png');
  });

  it('accepts a leading-slash project-root path (MPE convention, not absolute)', () => {
    // `/assets/x.png` means "relative to the project root" — the caller
    // resolves it against projectDirectoryPath, not the filesystem root.
    expect(sanitizeImageFilename('/assets/diagram.png')).toBe(
      '/assets/diagram.png',
    );
  });

  it('rejects shell metacharacters', () => {
    expect(sanitizeImageFilename('x.png && calc.exe')).toBe('');
    expect(sanitizeImageFilename('x.png; rm -rf /')).toBe('');
    expect(sanitizeImageFilename('$(calc).png')).toBe('');
    expect(sanitizeImageFilename('`calc`.png')).toBe('');
    expect(sanitizeImageFilename('a|b.png')).toBe('');
    expect(sanitizeImageFilename('"quoted".png')).toBe('');
  });

  it('rejects whitespace and control characters', () => {
    expect(sanitizeImageFilename('my diagram.png')).toBe('');
    expect(sanitizeImageFilename('a\tb.png')).toBe('');
    expect(sanitizeImageFilename('a\nb.png')).toBe('');
    expect(sanitizeImageFilename('a\x00b.png')).toBe('');
    // Unicode RTL override (filename-spoofing / control) is rejected.
    expect(sanitizeImageFilename('evil‮gnp.png')).toBe('');
  });

  it('rejects `..` path traversal (even with a leading slash)', () => {
    expect(sanitizeImageFilename('../../etc/passwd')).toBe('');
    expect(sanitizeImageFilename('a/../../b.png')).toBe('');
    expect(sanitizeImageFilename('/../outside.png')).toBe('');
  });

  it('returns empty for empty/undefined input (caller falls back to default)', () => {
    expect(sanitizeImageFilename(undefined)).toBe('');
    expect(sanitizeImageFilename('')).toBe('');
  });
});

// A project directory that is merely awkward, not exotic: a space (which
// `shell: true` would split on) plus a shell metacharacter.
const PROJECT_DIR = '/tmp/My Notes & Drafts';

describe('diagram CLI wrappers never use a shell (CVE-2022-45026)', () => {
  const MALICIOUS_PNG_PATH = '/tmp/out/$(touch pwned).png';

  beforeEach(() => {
    crossSpawnSyncMock.mockClear();
  });

  it('mermaidToPNG passes every path as a single, unsplit argv entry', async () => {
    await mermaidToPNG('graph TD; A-->B;', MALICIOUS_PNG_PATH, PROJECT_DIR, '');

    expect(crossSpawnSyncMock).toHaveBeenCalledTimes(1);
    const [command, args, options] = crossSpawnSyncMock.mock.calls[0];
    expect(command).toBe('npx');
    // The whole argv, pinned: the output path is one entry — not split on
    // spaces, not expanded by a shell — and an empty theme defaults to the
    // literal "null". No shell option is handed to cross-spawn: on Windows
    // it routes npx through cmd.exe itself and escapes cmd metacharacters
    // there (plain spawnSync would throw EINVAL on Node ≥ 18.20.2 —
    // CVE-2024-27980), elsewhere it is a passthrough to spawnSync.
    expect(args).toEqual([
      '-p',
      '@mermaid-js/mermaid-cli',
      'mmdc',
      '--theme',
      'null',
      '--input',
      expect.any(String),
      '--output',
      MALICIOUS_PNG_PATH,
    ]);
    expect(options.shell).toBeUndefined();
    expect(options.cwd).toBe(PROJECT_DIR);
  });

  it('wavedrom render passes the temp input path as one literal argument', async () => {
    const svg = await wavedromRender('{signal:[]}', PROJECT_DIR);

    expect(svg).toBe('<svg></svg>');
    expect(crossSpawnSyncMock).toHaveBeenCalledTimes(1);
    const [command, args, options] = crossSpawnSyncMock.mock.calls[0];
    expect(command).toBe('npx');
    expect(args).toEqual(['wavedrom-cli', '-i', expect.any(String)]);
    expect(options.shell).toBeUndefined();
    expect(options.cwd).toBe(PROJECT_DIR);
  });

  it('mermaidToPNG surfaces a nonzero exit as the friendly install error', async () => {
    crossSpawnSyncMock.mockReturnValueOnce({
      status: 1,
      stdout: Buffer.from(''),
    });
    await expect(
      mermaidToPNG('graph TD; A-->B;', MALICIOUS_PNG_PATH, PROJECT_DIR, ''),
    ).rejects.toThrow(/mermaid CLI is required/);
  });

  it('wavedrom render surfaces a spawn failure (e.g. npx missing) as the friendly error', async () => {
    crossSpawnSyncMock.mockReturnValueOnce({
      error: new Error('spawn npx ENOENT'),
      status: null,
      stdout: Buffer.from(''),
    });
    await expect(wavedromRender('{signal:[]}', PROJECT_DIR)).rejects.toThrow(
      /wavedrom CLI is required/,
    );
  });
});

describe('what cross-spawn hands cmd.exe for the diagram CLIs on Windows', () => {
  // cross-spawn and `which` read the platform once, when they load: the real
  // module is loaded here as it is on Windows. What the wrappers give it is
  // pinned above — `npx` and literal arguments — so the two together say
  // what reaches the OS.
  // cross-spawn is a CommonJS module whose export is the function itself.
  const winSpawn = withPlatform('win32', () =>
    jest.requireActual<typeof spawn>('cross-spawn'),
  );
  const spawnSyncMock = child_process.spawnSync as unknown as jest.Mock;

  // `npx` is `npx.cmd` on Windows: a batch file, which only cmd.exe runs.
  let bin: string;

  beforeAll(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'crossnote-npx-'));
    const npx = path.join(bin, 'npx.CMD');
    fs.writeFileSync(npx, '@ECHO off\r\n');
    fs.chmodSync(npx, 0o755);
  });

  afterAll(() => {
    fs.rmSync(bin, { recursive: true, force: true });
  });

  beforeEach(() => {
    spawnSyncMock.mockClear();
  });

  /** Run a command where nothing but `npx` is on the PATH. */
  function run(command: string, args: string[]): void {
    // `ComSpec` is unset because cross-spawn runs cmd.exe from it where it is
    // set, as it is on Windows, and the tests name `cmd.exe`.
    withEnv(
      { PATH: bin, PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: undefined },
      () => {
        winSpawn.sync(command, args, {
          cwd: PROJECT_DIR,
          windowsHide: true,
        });
      },
    );
  }

  /** The command line of the one spawn, and the options it was given. */
  function commandLine(): [string, Record<string, unknown>] {
    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnSyncMock.mock.calls[0] as [
      string,
      string[],
      Record<string, unknown>,
    ];
    expect(command).toBe('cmd.exe');
    expect(args.slice(0, -1)).toEqual(['/d', '/e:on', '/v:off', '/s', '/c']);
    return [args[args.length - 1], options];
  }

  it('runs npx by the batch file it found, every argument quoted and whole', () => {
    const input =
      'C:\\Users\\Li Ming\\AppData\\Local\\Temp\\crossnote-mermaid-abc123.mmd';
    const output = 'C:\\notes\\R&D (drafts)\\images\\diagram-1.png';
    run('npx', [
      '-p',
      '@mermaid-js/mermaid-cli',
      'mmdc',
      '--theme',
      'null',
      '--input',
      input,
      '--output',
      output,
    ]);

    const [line, options] = commandLine();
    // No `^` escapes: a batch file has cmd.exe read its arguments once more,
    // so each is a double-quoted string that stays whole through both reads.
    expect(line).toBe(
      `""${path.join(bin, 'npx.CMD')}" "-p" "@mermaid-js/mermaid-cli" "mmdc" "--theme" "null" "--input" "${input}" "--output" "${output}""`,
    );
    expect(options).toMatchObject({
      windowsVerbatimArguments: true,
      windowsHide: true,
      cwd: PROJECT_DIR,
    });
  });

  it('keeps a path with % and ! as it is written', () => {
    run('npx', [
      'wavedrom-cli',
      '-i',
      'C:\\notes\\100%\\crossnote-wavedrom-abc123!.js',
    ]);

    const [line] = commandLine();
    // `%%cd:~,%` is an empty part of a variable cmd.exe always has, so no
    // `%VAR%` in a path is expanded; delayed expansion is off, so no `!VAR!`.
    expect(line).toBe(
      `""${path.join(bin, 'npx.CMD')}" "wavedrom-cli" "-i" "C:\\notes\\100%%cd:~,%\\crossnote-wavedrom-abc123!.js""`,
    );
  });

  it('keeps the backslashes before a double quote of an argument, and those at its end', () => {
    // Two or more backslashes before a double quote, or at the end of an
    // argument, came out one too few, which split the argument there. The
    // strings are raw: what is written is what cmd.exe gets.
    run('npx', [
      'mmdc',
      '--output',
      String.raw`C:\notes\a\\"b&calc`,
      String.raw`\\server\share\\`,
    ]);

    const [line] = commandLine();
    expect(line).toBe(
      String.raw`""${path.join(bin, 'npx.CMD')}" "mmdc" "--output" "C:\notes\a\\\\""b&calc" "\\server\share\\\\""`,
    );
  });

  it('refuses an argument with a line break, so cmd.exe reads no second command', () => {
    expect(() =>
      run('npx', ['mmdc', '--output', 'C:\\notes\\a.png\r\ncalc.exe']),
    ).toThrow('cannot contain line breaks');
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });
});
