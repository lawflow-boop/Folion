import type { SearchCoverage } from '../lib/knowledgeSearch';
import { isImeKey } from '../lib/keyboard';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Loader2, Search, X } from 'lucide-react';
import type { GlobalSearchHit, KnowledgeSearchHit } from '../types';

interface CaseSearchModalProps {
  open: boolean;
  caseName: string;
  onClose: () => void;
  onSearch: (query: string) => Promise<KnowledgeSearchHit[]>;
  onSearchAllCases?: (query: string, onCoverage: (value: SearchCoverage) => void) => Promise<GlobalSearchHit[]>;
  onOpenHit: (hit: KnowledgeSearchHit) => void;
  onOpenGlobalHit?: (hit: GlobalSearchHit) => void;
}

function highlightTerms(text: string, query: string): React.ReactNode {
  const terms = query
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (terms.length === 0) return text;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(re);
  return parts.map((part, idx) =>
    terms.some((t) => t.toLowerCase() === part.toLowerCase()) ? (
      <mark
        key={idx}
        className="rounded-[2px] bg-[var(--hl-yellow)] px-0.5 font-medium text-[var(--text-primary)]"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const CaseSearchModal: React.FC<CaseSearchModalProps> = ({
  open,
  caseName,
  onClose,
  onSearch,
  onSearchAllCases,
  onOpenHit,
  onOpenGlobalHit,
}) => {
  const [scope, setScope] = useState<'case' | 'all'>('case');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<KnowledgeSearchHit[]>([]);
  const [globalHits, setGlobalHits] = useState<GlobalSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const search = React.useEffectEvent(onSearch);
  const searchAll = React.useEffectEvent((q: string, report: (value: SearchCoverage) => void) => onSearchAllCases?.(q, report));
  const [coverage, setCoverage] = useState<SearchCoverage | null>(null);
  const [failed, setFailed] = useState(false);
  const [searched, setSearched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    setCoverage(null);
    setFailed(false);
    setSearched(false);
    const q = query.trim();
    if (!q) {
      setHits([]);
      setGlobalHits([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setHits([]);
    setGlobalHits([]);
    const timer = window.setTimeout(async () => {
      try {
        if (scope === 'all' && onSearchAllCases) {
          const res = await searchAll(q, value => { if (!cancelled) setCoverage(value); }) ?? [];
          if (!cancelled) {
            setGlobalHits(res);
            setSearched(true);
          }
        } else {
          const res = await search(q);
          if (!cancelled) {
            setHits(res);
            setSearched(true);
          }
        }
      } catch {
        if (!cancelled) {
          setHits([]);
          setGlobalHits([]);
          setFailed(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, scope]);

  const grouped = useMemo(() => {
    const map = new Map<string, { fileName: string; relPath: string; items: KnowledgeSearchHit[] }>();
    for (const h of hits) {
      const existing = map.get(h.relPath);
      if (existing) {
        existing.items.push(h);
      } else {
        map.set(h.relPath, { fileName: h.fileName, relPath: h.relPath, items: [h] });
      }
    }
    return Array.from(map.values());
  }, [hits]);

  if (!open) return null;

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/35 pt-[8vh] backdrop-blur-[2px]"
    >
      <div className="flex max-h-[78vh] w-[720px] max-w-[92vw] flex-col overflow-hidden rounded-[14px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] shadow-2xl">
        {/* Search header (Spotlight-style frameless input with soft rounded container focus) */}
        <div className="flex items-center gap-2.5 border-b border-[var(--hairline)] bg-[var(--bg-paper)] px-4 py-3 transition-colors focus-within:bg-[var(--bg-canvas)]">
          <Search size={16} className="shrink-0 text-[var(--accent)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              scope === 'all'
                ? '在全部已关联案件中跨案检索（支持空格多词联合）…'
                : `在「${caseName}」全卷中检索关键词（支持空格多词联合，如：远航 违约金）…`
            }
            className="search-input-frameless flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
          {onSearchAllCases && (
            <div className="inline-flex shrink-0 rounded-[6px] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setScope('case')}
                className={`rounded-[5px] px-2 py-0.5 font-medium ${
                  scope === 'case'
                    ? 'bg-[var(--bg-paper)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                当前案件
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`rounded-[5px] px-2 py-0.5 font-medium ${
                  scope === 'all'
                    ? 'bg-[var(--bg-paper)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                全部案件
              </button>
            </div>
          )}
          {loading && <Loader2 size={14} className="animate-spin text-[var(--text-tertiary)]" />}
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
            >
              清空
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
          >
            <X size={14} />
          </button>
        </div>

        {/* Status strip */}
        <div className="flex items-center justify-between border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-4 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
          <span>
            {failed ? '检索失败' : loading ? '正在检索…' : searched
              ? scope === 'all'
                ? `跨全工作区案件共命中 ${globalHits.length} 处${
                    globalHits.length >= 500 ? '（已达 500 条上限，建议加词缩小范围）' : '（点击自动切案并直达原件）'
                  }`
                : `共在 ${grouped.length} 份案卷材料中命中 ${hits.length} 处${
                    hits.length >= 500 ? '（已达 500 条上限，建议加词缩小范围）' : '（点击直达原件定位）'
                  }`
              : '全卷 / 跨案毫秒级检索 · 覆盖已提取的 PDF / Word / 扫描件 OCR 底稿'}
          </span>
          <span className="text-[10.5px] text-[var(--text-tertiary)]">快捷键 ⌘⇧F · ESC 关闭</span>
        </div>

        {/* Grouped results */}
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {coverage && (coverage.unreadable > 0 || coverage.missing > 0) && (
            <p role="alert" className="tabular px-3 py-2 text-[12px] text-[var(--warning)]">
              检索范围不完整。{coverage.unreadable} 个案件索引读取失败，{coverage.missing} 个案件尚未建立索引。
            </p>
          )}
          {failed ? (
            <p role="alert" className="px-3 py-2 text-[12px] text-[var(--danger)]">
              检索失败，请检查索引状态后重试。
            </p>
          ) : !query.trim() ? (
            <div className="py-12 text-center text-[12.5px] text-[var(--text-tertiary)]">
              输入人名、金额、日期、合同条款或关键字，跨全案卷宗一次性定位所有出处
            </div>
          ) : scope === 'all' ? (
            searched && globalHits.length === 0 && !loading ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--text-tertiary)]">
                未在本次成功检索的案件中找到匹配项。
              </div>
            ) : (
              <div className="space-y-2">
                {globalHits.map((gh, idx) => (
                  <button
                    key={`${gh.caseId}-${gh.relPath}-${gh.paraIndex}-${idx}`}
                    type="button"
                    onClick={() => {
                      onOpenGlobalHit?.(gh);
                      onClose();
                    }}
                    className="w-full rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/50 p-3 text-left transition-colors hover:border-[var(--accent-border)] hover:bg-[var(--bg-hover)]"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px]">
                      <span className="truncate font-semibold text-[var(--accent)]">
                        {gh.caseName}
                      </span>
                      <span className="tabular shrink-0 text-[10.5px] text-[var(--text-tertiary)]">
                        《{gh.fileName}》 · {gh.page ? '第' + gh.page + '页' : '第' + (gh.paraIndex + 1) + '段'}
                      </span>
                    </div>
                    <div className="line-clamp-2 text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                      {highlightTerms(gh.snippet, query)}
                    </div>
                  </button>
                ))}
              </div>
            )
          ) : searched && grouped.length === 0 && !loading ? (
            <div className="py-12 text-center text-[12.5px] text-[var(--text-tertiary)]">
              未在当前案件的已索引材料中找到匹配项；若涉及未 OCR 扫描件，请先完成本机 OCR。
            </div>
          ) : (
            grouped.map((g) => (
              <div
                key={g.relPath}
                className="overflow-hidden rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/50"
              >
                <div className="flex items-center justify-between border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FileText size={13} className="shrink-0 text-[var(--accent)]" />
                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {g.fileName}
                    </span>
                    <span className="truncate text-[11px] text-[var(--text-tertiary)]">
                      {g.relPath}
                    </span>
                  </div>
                  <span className="tabular shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                    {g.items.length} 处
                  </span>
                </div>
                <div className="divide-y divide-[var(--hairline)]">
                  {g.items.map((h, idx) => (
                    <button
                      key={`${h.relPath}-${h.paraIndex}-${idx}`}
                      type="button"
                      onClick={() => {
                        onOpenHit(h);
                        onClose();
                      }}
                      className="flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="tabular mt-0.5 shrink-0 rounded bg-[var(--bg-paper)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] border border-[var(--hairline)]">
                        {h.page ? '第' + h.page + '页' : '第' + (h.paraIndex + 1) + '段'}
                      </span>
                      <span className="line-clamp-2 flex-1 text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                        {highlightTerms(h.snippet, query)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
