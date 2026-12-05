import less from 'less';

/**
 * What crossnote takes from Less that its type definitions (3.0) do not
 * know: a Less of its own, and the loader of plugins every parse goes
 * through.
 */
interface LessOfNode extends LessStatic {
  /** Makes a Less of one's own; `render` and `parse` are bound to it. */
  createFromEnvironment(
    environment: unknown,
    fileManagers: unknown[],
  ): LessStatic;
  AbstractPluginLoader: new () => object;
  LessError: new (error: { message: string }) => { message: string };
  environment: { fileManagers: unknown[] };
}

const lessOfNode = less as LessOfNode;

const NOT_ALLOWED = '@plugin is not allowed: Less would run the file as code';

/**
 * The loader of plugins that refuses. Where a sheet says `@plugin`, Less
 * asks its loader for the file it names and then evaluates the text as
 * code — in a sheet another one imports too, and in one fetched from the
 * web: Less parses every imported sheet anew, so a parser option is not
 * where this is stopped. Every parse makes a plugin manager, which takes
 * the loader of the Less that parses.
 */
export class NoPlugins extends lessOfNode.AbstractPluginLoader {
  /** Where Less runs the text of a plugin; it refuses, however the text arrived. */
  evalPlugin() {
    return new lessOfNode.LessError({ message: NOT_ALLOWED });
  }

  /** The file is neither read nor fetched. */
  loadPlugin() {
    return Promise.reject(new Error(NOT_ALLOWED));
  }
}

// The Less crossnote compiles with: the Less that `less` exports, made anew
// so that its loader of plugins can be crossnote's — `render` and `parse`
// are bound to the Less they are made with. What the module of Node adds to
// the Less it exports, its options and its file managers, is added here too:
// a Less made alone has none of it, and compiles no arithmetic. Its options
// and its file managers are copies: what a host puts on the exported Less
// later does not reach a compile.
const safeLess = Object.assign(
  lessOfNode.createFromEnvironment(
    lessOfNode.environment,
    lessOfNode.environment.fileManagers.slice(),
  ),
  lessOfNode,
  { options: { ...lessOfNode.options }, PluginLoader: NoPlugins },
);

/**
 * Compile Less without letting it run code. A note imports a `.less` file,
 * so `@plugin` would let a note run a program while `enableScriptExecution`
 * is off; JavaScript in a sheet is off by default, and is said again here so
 * that it stays so. Every compilation of Less goes through here.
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
  // Nothing else is passed to Less: `plugins`, for one, would load code.
  safeLess.render(input, { paths, javascriptEnabled: false }, callback);
}
