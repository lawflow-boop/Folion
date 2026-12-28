import type { AccentKey, TreeNode } from '../types';

export const ACCENT_PRESETS: Record<AccentKey, { label: string }> = {
  pine: { label: '松烟青' },
  ink: { label: '曜石炭' },
  terra: { label: '暖陶赭' },
};

export function applyAccentCss(key: AccentKey) {
  document.documentElement.dataset.accent = Object.hasOwn(ACCENT_PRESETS, key) ? key : 'ink';
}

/** VS Code-style Compact Folders: merge single-child folder chains into one readable label */
export function compactTreeNode(node: TreeNode): TreeNode {
  if (node.kind !== 'folder') return node;
  let current = node;
  const names = [current.name];
  while (
    current.children.length === 1 &&
    current.children[0].kind === 'folder'
  ) {
    current = current.children[0];
    names.push(current.name);
  }
  return {
    ...current,
    name: names.join(' / '),
    children: current.children.map(compactTreeNode),
  };
}

export function flattenFiles(nodes: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      if (n.kind === 'file') out.push(n);
      else walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export function normalizeTemplateFolders(raw: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const cleaned = item
      .replace(/\\/g, '/')
      .split('/')
      .map((seg) => seg.trim())
      .filter((seg) => seg && seg !== '.');
    if (cleaned.length === 0 || cleaned.some((seg) => seg === '..')) {
      continue;
    }
    const rel = cleaned.join('/');
    // Deduplicate canonically (Unicode NFC) + case-insensitively to match macOS APFS directory identity
    const dedupKey = rel.normalize('NFC').toLowerCase();
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    out.push(rel);
  }
  return out;
}

export function detectVersionBadge(name: string): {
  label: string;
  kind: 'orig' | 'draft' | 'final';
} {
  if (/定稿|提交/.test(name)) return { label: '定稿提交', kind: 'final' };
  return /工作稿|草稿/.test(name) ? { label: '工作稿', kind: 'draft' } : { label: '案卷文件', kind: 'orig' };
}
