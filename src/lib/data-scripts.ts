/**
 * The `type` of a `script` element that holds data for a renderer and is
 * never run: the source of a WaveDrom diagram and of a TikZ picture, in
 * the lower case the sanitizers read them in.
 *
 * Shared by the two sanitizers that keep exactly these scripts and take out
 * every other — the engine's (`src/markdown-engine/sanitize.ts`) and the
 * preview's (`src/webview/lib/sanitize.ts`) — so that they cannot disagree:
 * one that kept a type the other takes out would leave a diagram unrendered
 * in a preview or in an export.
 */
export const SAFE_SCRIPT_TYPES: ReadonlySet<string> = new Set([
  'wavedrom',
  'text/tikz',
]);
