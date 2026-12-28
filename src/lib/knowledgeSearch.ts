import type { FilePreview, KnowledgeSearchHit } from '../types';

export interface SearchCoverage {
  missing: number;
  unreadable: number;
}

export const searchLimit = 500;

function pageOf(line: string) {
  const page = Number(line.match(/^\[第[ \t　]*(\d+)[ \t　]*页\]/)?.[1]);
  return Number.isSafeInteger(page) && page > 0 ? page : undefined;
}

// Keep visible paragraphs distinct, including those on the same page.
// A new page can start immediately after the previous line.
export function paragraphsOf(text: string) {
  const result: string[] = [];
  const lines: string[] = [];
  const flush = () => {
    if (lines.length) result.push(lines.join('\n').trim());
    lines.length = 0;
  };
  for (const line of text.split(/\r\n?|\n/)) {
    const trimmed = line.trim();
    if (!trimmed || pageOf(trimmed)) flush();
    if (trimmed) lines.push(line);
  }
  flush();
  return result;
}

// Indexing can skip headings and join a page's lines. Keep the paragraph
// number only if the visible text agrees, or the excerpt is unambiguous.
export function locateExcerpt(paragraphs: string[], index: number, snippet?: string) {
  if (!snippet) return index;
  const compact = (text: string) => text.replace(/\s+/g, '');
  const needle = compact(snippet.replace(/^…|…$/g, ''));
  if (!needle || compact(paragraphs[index] ?? '').includes(needle)) return index;
  const matches = paragraphs.flatMap((p,i)=>compact(p).includes(needle) ? [i] : []);
  return matches.length === 1 ? matches[0] : -1;
}

export function searchPreviews(files: FilePreview[], casePath: string, query: string): KnowledgeSearchHit[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const prefix = casePath.replace(/\/+$/, '') + '/';
  const hits: KnowledgeSearchHit[] = [];
  for (const file of files) {
    if (!file.path.startsWith(prefix)) continue;
    const paragraphs = paragraphsOf(file.content);
    let page: number | undefined;
    for (const [paraIndex, text] of paragraphs.entries()) {
      page = pageOf(text) ?? page;
      const lower = text.toLowerCase();
      if (!terms.every(word=>lower.includes(word))) continue;
      const foldedOffset = lower.indexOf(terms[0]);
      let center = foldedOffset;
      if (lower.length !== text.length) {
        center = 0;
        let mapped = 0;
        for (const c of text) {
          mapped += c.toLowerCase().length;
          if (mapped > foldedOffset) break;
          center += c.length;
        }
      }
      let start = Math.max(0, center - 42);
      let end = Math.min(text.length, center + terms[0].length + 88);
      if (start && /[\uDC00-\uDFFF]/.test(text[start])) start--;
      if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end++;
      hits.push({
        fileName:file.name, relPath:file.path.slice(prefix.length), paraIndex, page,
        snippet:(start ? '…' : '') + text.slice(start,end) + (end < text.length ? '…' : ''),
      });
      if (hits.length === searchLimit) return hits;
    }
  }
  return hits;
}
