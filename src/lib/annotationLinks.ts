import type { AnnotationItem, TreeNode } from '../types';
import { remapPath } from './tabPaths';

// Never select an arbitrary hard link. A separate index is built for each case.
function byIdentity(files: TreeNode[]) {
  const ids = new Map<string, TreeNode | null>();
  for (const file of files) {
    const key = file.fileIdentity;
    if (key) ids.set(key, ids.has(key) ? null : file);
  }
  return ids;
}

export function movedPaths(before: TreeNode[], after: TreeNode[]) {
  const next = byIdentity(after);
  const moves = new Map<string, TreeNode>();
  for (const [key, file] of byIdentity(before)) {
    const target = next.get(key);
    if (file && target && file.path !== target.path) moves.set(file.path, target);
  }
  return moves;
}

export function annotationLinks(files: TreeNode[]) {
  const paths = new Map(files.map(file => [file.path, file]));
  const ids = byIdentity(files);
  return (rows: AnnotationItem[]) => {
    let changed = false;
    const linked = rows.map(row => {
      const current = paths.get(row.filePath);
      // Older records can only be bound while their original path still exists.
      // Never adopt a new occupant once the legacy path was seen missing.
      const file = row.fileIdentity
        ? (current?.fileIdentity === row.fileIdentity ? current : ids.get(row.fileIdentity))
        : (!row.linkPending && (!row.relPath || row.relPath === current?.relPath) ? current : null);
      if (!file) {
        if (row.linkPending) return row;
        changed = true;
        return { ...row, linkPending: true };
      }
      if (!row.linkPending && file.path === row.filePath && file.fileIdentity === row.fileIdentity &&
          row.fileName === file.name && row.relPath === file.relPath) return row;
      changed = true;
      return { ...row, filePath: file.path, relPath: file.relPath, fileName: file.name,
        fileIdentity: file.fileIdentity, linkPending: undefined };
    });
    return changed ? linked : rows;
  };
}

// Only a successful in-app move supplies a trusted path change on volumes
// without file IDs. Resolve the old occupants before applying it.
export function manualMove(rows: AnnotationItem[], before: TreeNode[], after: TreeNode[], from: string, to: string) {
  if (!rows.length) return rows;
  const original = annotationLinks(before)(rows);
  const renamed = original.map(row => {
    if (row.linkPending) return row;
    const path = remapPath(row.filePath, from, to);
    if (!path || path === row.filePath) {
      return row.filePath === to && from !== to ? {...row, linkPending:true} : row;
    }
    return { ...row, filePath:path, relPath:undefined };
  });
  return annotationLinks(after)(renamed);
}
