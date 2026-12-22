import HeadingIdGenerator from './markdown-engine/heading-id-generator';
import {
  addFileProtocol,
  getCrossnoteBuildDirectory,
  openFile,
  setCrossnoteBuildDirectory,
  uploadImage,
  useExternalAddFileProtocolFunction,
} from './utility';

export const utility = {
  addFileProtocol,
  getCrossnoteBuildDirectory,
  openFile,
  setCrossnoteBuildDirectory,
  useExternalAddFileProtocolFunction,
  uploadImage,
};
export * from './code-chunk/code-chunk-data';
export { isDollarMathSpan } from './custom-markdown-it-features/math';
export * from './markdown-engine';
export * from './markdown-engine/transformer';
export * from './notebook';
export {
  loadConfigsInDirectory,
  wrapNodeFSAsApi,
} from './notebook/config-helper';
export { HeadingIdGenerator };
export { buildWiki } from './wiki';
export type { BuildWikiOptions, BuildWikiResult, WikiFileEntry } from './wiki';

export type { SecurityPolicy } from './lib/security-policy';
export { lineFragment, parseLineFragment } from './lib/line-fragment';
export type { LineFragmentTarget } from './lib/line-fragment';
export {
  toggleTaskCheckbox,
  toggleTaskCheckboxLine,
} from './lib/task-checkbox';
export { parseWikilinks, type WikilinkOccurrence } from './lib/wikilinks';
