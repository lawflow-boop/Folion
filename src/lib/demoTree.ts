import type { TreeNode } from '../types';

export function demoName(raw: string) {
  const name = raw.trim();
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new Error('名称不合法');
  return name;
}

export function sameName(a: string, b: string) {
  return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
}

export function availableName(nodes: TreeNode[], name: string) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0,dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let i=1; nodes.some(node => sameName(node.name,candidate)); i++) {
    candidate = stem + '-' + i + ext;
  }
  return candidate;
}

export function demoFolder(root: string, relPath: string, name: string): TreeNode {
  return {
    id:relPath, name, path:root + '/' + relPath, relPath, kind:'folder',
    readonly:false, ext:'', size:0, children:[],
  };
}

export function ensureFolders(tree: TreeNode[], root: string, relative: string) {
  let siblings = tree;
  let rel = '';
  const names = relative ? relative.split('/').map(demoName) : [];
  for (const name of names) {
    let node = siblings.find(n => sameName(n.name,name));
    if (!node) {
      node = demoFolder(root, rel + name, name);
      siblings.push(node);
    }
    if (node.kind !== 'folder') throw new Error('同名文件已存在，无法创建目录');
    rel = node.relPath + '/';
    siblings = node.children;
  }
  return { siblings, prefix:rel };
}
