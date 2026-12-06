import less from 'less';

/**
 * What crossnote takes from Less that its type definitions (3.0) do not
 * know: the loader of plugins every parse goes through.
 */
interface LessOfABundle extends LessStatic {
  AbstractPluginLoader: new () => object;
  LessError: new (error: { message: string }) => { message: string };
  PluginLoader: new (less: unknown) => unknown;
}

const lessOfABundle = less as LessOfABundle;

const NOT_ALLOWED = '@plugin is not allowed: Less would run the file as code';

/**
 * The loader of plugins that refuses. Where a sheet says `@plugin`, Less
 * asks its loader for the file it names and then evaluates the text as
 * code — in a sheet another one imports too, and in one fetched from the
 * web: Less parses every imported sheet anew, so a parser option is not
 * where this is stopped. Every parse makes a plugin manager, which takes
 * the loader of the Less that parses.
 */
export class NoPlugins extends lessOfABundle.AbstractPluginLoader {
  /** Where Less runs the text of a plugin; it refuses, however the text arrived. */
  evalPlugin() {
    return new lessOfABundle.LessError({ message: NOT_ALLOWED });
  }

  /** The file is neither read nor fetched. */
  loadPlugin() {
    return Promise.reject(new Error(NOT_ALLOWED));
  }
}

/**
 * Compile Less without letting it run code. A note imports a `.less` file,
 * so `@plugin` would let a note run a program while `enableScriptExecution`
 * is off; JavaScript in a sheet is off by default, and is said again here so
 * that it stays so. Every compilation of Less goes through here.
 *
 * Less takes the loader of plugins from the Less that parses — once, as the
 * parse begins. Its `render` and `parse` are bound to that one and cannot be
 * given another, and the Less a bundle for the browser carries cannot make
 * a second one (`createFromEnvironment` is the module of Node's alone). So
 * the loader is crossnote's for that moment and the bundle's again when
 * `render` has returned: nothing of another runs in between, and a host
 * that compiles with the same Less finds it as it was.
 *
 * @param paths where the sheets it imports are looked for
 */
export function renderLess(
  input: string,
  paths: string[],
  callback: (
    error: Less.RenderError | null,
    output: Less.RenderOutput | undefined,
  ) => void,
): void {
  const loaderOfTheBundle = lessOfABundle.PluginLoader;
  lessOfABundle.PluginLoader = NoPlugins;
  try {
    // Nothing else is passed to Less: `plugins`, for one, would load code.
    lessOfABundle.render(input, { paths, javascriptEnabled: false }, callback);
  } finally {
    lessOfABundle.PluginLoader = loaderOfTheBundle;
  }
}
