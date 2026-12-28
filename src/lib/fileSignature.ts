import type { TreeNode } from '../types';

export function computeFileSignature(files: TreeNode[], extraVersionToken?: string): string {
  const parts = files
    .map(f => JSON.stringify([f.relPath, f.size ?? 0, f.modifiedMs ?? null, ...(f.fileRevision ? [f.fileRevision] : [])]))
    .sort();
  let hash = 2166136261;
  const joined = `${files.length}::${extraVersionToken || ''}::${parts.join('\n')}`;
  for (let i = 0; i < joined.length; i++) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${files.length}-${(hash >>> 0).toString(16)}`;
}
