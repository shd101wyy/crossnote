import * as less from 'less';

/**
 * Compile Less without letting it run code. Where a sheet says `@plugin`,
 * Less loads a Node module; a note imports a `.less` file, so that would let
 * a note run a program while `enableScriptExecution` is off. JavaScript in
 * a sheet is off by default, and is said again here so that it stays so.
 * Every compilation of Less goes through here.
 */
export function renderLess(
  input: string,
  options: Less.Options,
  callback: (
    error: Less.RenderError | null,
    output: Less.RenderOutput | undefined,
  ) => void,
): void {
  // `disablePluginRule` is an option of Less that its type definitions
  // (3.0) predate; Less has it since 4.1.3.
  const safeOptions: Less.Options & { disablePluginRule: boolean } = {
    ...options,
    javascriptEnabled: false,
    disablePluginRule: true,
  };
  less.render(input, safeOptions, callback);
}
