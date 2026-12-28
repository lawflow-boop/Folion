import type { TreeNode } from '../types';

export function isGeneratedRedactedPdf(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  return norm.includes('Folion成果输出/脱敏副本/') || /_脱敏版\.pdf$/i.test(norm);
}

/**
 * Keep the currently selected/executed redaction source path pinned across file-tree refreshes.
 * Only when no valid path is selected yet (or the previously selected file was removed) do we pick
 * a default, preferring non-redacted original PDFs over generated `_脱敏版.pdf` outputs.
 */
export function resolveStableRedactSourcePath(
  currentPath: string,
  pdfFiles: Pick<TreeNode, 'path' | 'relPath'>[]
): string {
  if (pdfFiles.length === 0) return '';
  if (currentPath && pdfFiles.some((f) => f.path === currentPath)) {
    return currentPath;
  }
  const preferred = pdfFiles.find((f) => !isGeneratedRedactedPdf(f.relPath));
  return preferred ? preferred.path : pdfFiles[0].path;
}

/**
 * Guard async redaction completion against source-dropdown changes or case switches while in flight.
 */
export function shouldAcceptRedactResponse(
  reqSeq: number,
  currentSeq: number,
  reqCaseId: string,
  currentCaseId: string | null
): boolean {
  return reqSeq === currentSeq && currentCaseId === reqCaseId;
}
