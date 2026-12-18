import { copyFilesToNote } from '../src/webview/components/ImageHelper';

// The component asks its container for the preview when it renders; this
// test never renders it.
jest.mock('../src/webview/containers/preview', () => ({
  __esModule: true,
  default: {
    useContainer: () => {
      throw new Error('not rendered in this test');
    },
  },
}));

const SOURCE_URI = 'file:///notes/a.md';

const bytesOf = (text: string): ArrayBuffer =>
  new TextEncoder().encode(text).buffer as ArrayBuffer;

/** A file as the page of the preview gives one to the Image Helper. */
function file(name: string, text: string): File {
  return {
    name,
    arrayBuffer: async () => bytesOf(text),
  } as unknown as File;
}

function recorder() {
  const calls: Array<[string, unknown[]]> = [];
  const postMessage = (command: string, args?: unknown[]) => {
    calls.push([command, args ?? []]);
  };
  return { calls, postMessage };
}

const imagesOf = (calls: Array<[string, unknown[]]>) =>
  calls.map(([command, args]) => {
    expect(command).toBe('pasteImageFile');
    expect(args[0]).toBe(SOURCE_URI);
    return args[1] as { name: string; data: ArrayBuffer };
  });

describe('copyFilesToNote', () => {
  test('hands every file to the extension as its bytes, in order', async () => {
    const { calls, postMessage } = recorder();

    await copyFilesToNote(
      [file('a.png', 'a-bytes'), file('b.png', 'b-bytes')],
      SOURCE_URI,
      postMessage,
    );

    expect(imagesOf(calls)).toEqual([
      { name: 'a.png', data: bytesOf('a-bytes') },
      { name: 'b.png', data: bytesOf('b-bytes') },
    ]);
  });

  test('takes the list as it was given, though it is emptied while a file is read', async () => {
    // The `FileList` of an input is emptied in place when the input is
    // cleared, which the `change` handler does without waiting for the
    // reads: the files that follow the first one would be lost.
    const { calls, postMessage } = recorder();
    const first = file('a.png', 'a-bytes');
    const list = [first, file('b.png', 'b-bytes')];
    first.arrayBuffer = async () => {
      list.length = 0;
      return bytesOf('a-bytes');
    };

    await copyFilesToNote(list, SOURCE_URI, postMessage);

    expect(imagesOf(calls).map((image) => image.name)).toEqual([
      'a.png',
      'b.png',
    ]);
  });

  test('leaves out a file that cannot be read and hands over the others', async () => {
    const error = new Error('NotReadableError: The file cannot be read');
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { calls, postMessage } = recorder();
    const unreadable = file('b.png', 'b-bytes');
    unreadable.arrayBuffer = async () => {
      throw error;
    };

    try {
      await copyFilesToNote(
        [file('a.png', 'a-bytes'), unreadable, file('c.png', 'c-bytes')],
        SOURCE_URI,
        postMessage,
      );
      // Before the spy is restored: that clears what it recorded.
      expect(log).toHaveBeenCalledWith(error);
      expect(imagesOf(calls).map((image) => image.name)).toEqual([
        'a.png',
        'c.png',
      ]);
    } finally {
      log.mockRestore();
    }
  });
});
