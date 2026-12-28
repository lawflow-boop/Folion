import type { OpenTab, TreeNode } from '../types';

export function remapPath(path: string | null, from: string, to: string | null) {
  if (!path || (path !== from && !path.startsWith(from + '/'))) return path;
  return to === null ? null : to + path.slice(from.length);
}

export function remapTabs(tabs: OpenTab[], root: string, from: string, to: string | null): OpenTab[] {
  const replacing = to && from !== to && tabs.some(tab => tab.path === from);
  return tabs.flatMap(tab => {
    if (replacing && tab.path === to) return [];
    const path = remapPath(tab.path, from, to);
    if (!path) return [];
    if (path === tab.path) return [tab];
    return [{ ...tab, path, name: path.slice(path.lastIndexOf('/') + 1), relPath: path.slice(root.length + 1) }];
  });
}

// Rebuild paths using the same case alias as the file tree, including old export records.
export function generatedNode(root: string, relPath: string): TreeNode {
  const name = relPath.slice(relPath.lastIndexOf('/') + 1);
  return {
    id: relPath, name, relPath, path: root.replace(/\/+$/, '') + '/' + relPath,
    kind: 'file', readonly: false, ext: /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? '',
    size: 0, children: [],
  };
}
