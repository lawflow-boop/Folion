import type {TreeNode} from '../types';

export function sourcePage(raw: unknown): number | undefined {
  if (raw == null || raw === '') return undefined;
  const page = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) {
    throw new Error('出处页码无效，请核对后重新生成');
  }
  return page;
}

export function stripExt(name: string): string {
  return name.replace(/\.(pdf|docx?|xlsx?|pptx?|md|txt|png|jpe?g|webp|tiff?)$/i, '');
}

function unique(files: TreeNode[]) {
  return files.length === 1 ? files[0] : null;
}

function lookup(name: string, files: TreeNode[]): TreeNode | null {
  const clean = name.normalize('NFC').toLowerCase();
  if (!clean) return null;
  const paths = files.filter(f => f.kind === 'file');
  if (clean.includes('/')) {
    const rel = clean.replace(/^\.\//, '');
    return unique(paths.filter(f => f.relPath.normalize('NFC').toLowerCase() === rel));
  }
  const exact = paths.filter(f => f.name.normalize('NFC').toLowerCase() === clean);
  if (exact.length) return unique(exact);

  const extension = clean.match(/\.[a-z0-9]+$/)?.[0];
  const pool = extension ? paths.filter(f => f.name.toLowerCase().endsWith(extension)) : paths;
  const stem = stripExt(clean);
  const stems = pool.filter(f => stripExt(f.name).normalize('NFC').toLowerCase() === stem);
  if (stems.length) return unique(stems);
  const normalize = (s:string) => stripExt(s).normalize('NFC').toLowerCase().replace(/[\s_\-—·()（）【】《》.,，。、]+/g,'');
  const target = normalize(name);
  if (target.length < 2) return null;
  let best = 0;
  let candidates: TreeNode[] = [];
  for (const file of pool) {
    const value = normalize(file.name);
    if (!value || !(value.includes(target) || target.includes(value))) continue;
    const score = Math.min(value.length,target.length) / Math.max(value.length,target.length);
    if (score < 0.45 || score < best) continue;
    if (score > best) candidates = [];
    best = score;
    candidates.push(file);
  }
  return unique(candidates);
}

// The clickable text and the stored citation must always agree on file and page.
export function citationTarget(raw: string, files: TreeNode[]) {
  const text = raw.trim().replace(/^[《「【\["']+|[》」】\]"']+$/g, '').trim();
  const split = text.match(/^(.*?)[|｜]\s*[pP]?(\d+)\s*$/)
    ?? text.match(/^(.+?)\s*#\s*[pP]?(\d+)$/)
    ?? text.match(/^(.+?)\s*第(\d+)页$/)
    ?? text.match(/^(.+?)\s+[pP](\d+)$/);
  if (!split && /[|｜]/.test(text)) return null;
  const label = (split?.[1] ?? text).trim();
  if (!label || /[|｜]/.test(label)) return null;
  const page = split ? Number(split[2]) : undefined;
  if (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) return null;
  const file = lookup(label, files);
  return file ? {file, page} : null;
}

export function resolveCitationToFile(raw: string, files: TreeNode[]) {
  return citationTarget(raw,files)?.file ?? null;
}
