export type PreviewDiffSide = 'original' | 'modified';

export interface PreviewSourcePosition {
  line: number;
  character: number;
  endLine?: number;
  endCharacter?: number;
  diffSide?: PreviewDiffSide;
  screenRatio?: number;
}

export interface PreviewSourceRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

export interface PreviewSelectionMessagePayload {
  range: PreviewSourceRange | null;
  selectedText: string;
  diffSide: PreviewDiffSide;
}

export interface ExternalSelectionRequest {
  line: number;
  endLine: number;
  character?: number;
  endCharacter?: number;
  topRatio: number;
  select: boolean;
  diffSide: PreviewDiffSide;
  scroll: boolean;
}

export type WebviewMessageEvent = {
  command: 'updateHtml';
  totalLineCount: number;
  sidebarTOCHTML: string;
  sourceUri: string;
  sourceScheme: string;
  html: string;
  id: string;
  class: string;
};

export type WebviewMessageType = WebviewMessageEvent['command'];

export enum BacklinksOrderRecord {
  CreatedAt = 'createdAt',
  ModifiedAt = 'modifiedAt',
}

export enum BacklinksOrderDirection {
  Asc = 'asc',
  Desc = 'desc',
}
