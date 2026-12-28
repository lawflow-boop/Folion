import type { AiSession, AnnotationItem, CaseUiState, PiEntry } from '../types';

const str = (value: unknown): value is string => typeof value === 'string';
const label = (value: unknown) => str(value) && !!value.trim();
const optional = (value: unknown) => value == null || str(value);
const strings = (value: unknown) => Array.isArray(value) && value.every(str);

function identified(items: {id:string}[]) {
  return Array.isArray(items) && items.every(item => label(item?.id)) &&
    new Set(items.map(item => item.id)).size === items.length;
}

function validEntry(entry: PiEntry) {
  const file = entry.generatedFile;
  return str(entry.query) && str(entry.verifiedText) && optional(entry.trace) &&
    optional(entry.unverifiedHint) && optional(entry.engine) &&
    Array.isArray(entry.cites) && entry.cites.every(c => str(c?.label) && str(c.relPath) &&
      Number.isInteger(c.paraIndex) && (c.page == null || Number.isInteger(c.page))) &&
    (file == null || (label(file.path) && label(file.relPath) && label(file.name) && optional(file.formatSource)));
}

export function checkedSessions(items: AiSession[]) {
  if (!identified(items) || !items.every(s => str(s.title) && optional(s.updatedAt) &&
      optional(s.docName) && (s.scope === 'case' || (s.scope === 'doc' && label(s.docRelPath))) &&
      identified(s.entries) && s.entries.every(validEntry))) {
    throw new Error('历史会话或引文结构异常，已阻止覆盖原记录');
  }
  return items;
}

export function readAnnotations(raw: string | null): AnnotationItem[] {
  const items: AnnotationItem[] = JSON.parse(raw ?? '[]');
  if (!identified(items) || !items.every(a =>
    (a.fileIdentity == null || label(a.fileIdentity)) && (a.linkPending == null || typeof a.linkPending === 'boolean') &&
    [a.filePath,a.fileName,a.relPath,a.quote,a.note,a.createdAt,a.color,a.imageDataUrl,a.tag].every(optional) &&
    (a.page == null || Number.isInteger(a.page)) && (a.paraIndex == null || Number.isInteger(a.paraIndex)) &&
    (a.rects == null || (Array.isArray(a.rects) && a.rects.every(r =>
      r && [r.x,r.y,r.w,r.h].every(Number.isFinite)))))) {
    throw new Error('批注结构异常，已保护原记录');
  }
  return items;
}

export function readView(raw: string | null): CaseUiState | null {
  if (raw === null) return null;
  const view: CaseUiState = JSON.parse(raw);
  if (!view || !Array.isArray(view.tabs) || !view.tabs.every(tab => label(tab?.path)) ||
      !optional(view.activeTabPath) || !optional(view.splitTabPath) || !optional(view.piDraft) ||
      (view.expandedFolders !== undefined && !strings(view.expandedFolders)) ||
      (view.customOrder !== undefined && !strings(view.customOrder))) {
    throw new Error('阅卷现场结构异常，已保护原记录');
  }
  return view;
}
