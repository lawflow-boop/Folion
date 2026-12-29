import {useMemo, useRef, useState} from 'react';
import {X} from 'lucide-react';
import {identityOnly} from '../lib/hearingIdentity';
import type {Utterance} from '../lib/hearingSessions';

const labels = {
  identity: '身份', short: '短句', overlap: '多人重叠', wording: '文字分歧', gap: '补录', other: '其他文字',
} as const;
type Category = keyof typeof labels;
type Filter = 'all' | Category;
export type ReviewTarget = 'identity' | 'text';
export interface ReviewEntry {
  line: Utterance;
  number: number;
  categories: Category[];
  target: ReviewTarget;
}

// This is a navigation index only. Never change the underlying review or AI
// flags: a verified text can still have an unassigned speaker, and vice versa.
export function hearingReviewEntries(lines: Utterance[]): ReviewEntry[] {
  const result: ReviewEntry[] = [];
  lines.forEach((line, index) => {
    const reason = line.reviewReason?.trim() || '';
    const categories: Category[] = [];
    const identity = (!line.voiceContinuation && identityOnly(reason)) ||
      /^(?:身份待核|发言人待核|多人待核|未知)(?:[：:]|$)/.test(line.speaker) ||
      (!line.singleSpeaker && line.matchReason !== '人工更正' &&
        (!!line.clusterId?.startsWith('unbound-') || /^说话人\s*\d*[：:]?$/.test(line.speaker)));
    if (identity) categories.push('identity');
    if (line.shortSpeechPending) categories.push('short');
    const mixed = /多人同时|多人发言|重叠|交叠|混合人声/.test(reason) ||
      (!line.separatedTrack && /^多人待核/.test(line.speaker));
    const gap = /请补录|未识别出文字/.test(reason) || line.text === '〔未识别出文字〕';
    if (mixed) categories.push('overlap');
    if (gap) categories.push('gap');
    if (line.alternativeText || line.additionalText || /不一致|分歧|差异|冲突|异议|同音/.test(reason)) {
      categories.push('wording');
    } else if (reason && !mixed && !gap && !(identityOnly(reason) && identity)) {
      categories.push('other');
    }
    if (!categories.length) return;
    const needsText = line.shortSpeechPending || gap || (mixed && !!reason) ||
      categories.includes('wording') || categories.includes('other');
    result.push({line, number:index+1, categories, target:needsText ? 'text' : 'identity'});
  });
  return result;
}

interface Props {
  entries: ReviewEntry[];
  current: string | null;
  onLocate: (entry:ReviewEntry, target:ReviewTarget) => void;
  onClose: () => void;
}

export function HearingReviewList({entries,current,onLocate,onClose}:Props) {
  const [filter,setFilter] = useState<Filter>('all');
  const [query,setQuery] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const visible = useMemo(()=>{
    const word=query.trim().toLocaleLowerCase();
    return entries.filter(({categories,line})=>(filter==='all' || categories.includes(filter)) &&
      (!word || [line.speaker,line.time,line.text,line.reviewReason].some(field=>field?.toLocaleLowerCase().includes(word))));
  },[entries,filter,query]);

  return (
    <section aria-label="本场待核清单" className="flex min-h-0 max-h-[42vh] flex-col border-b border-[var(--hairline)] px-3 py-2 text-[11.5px] tabular-nums text-[var(--text-secondary)]"
      onKeyDown={e=>{if(e.key==='Escape' && !e.nativeEvent.isComposing){e.stopPropagation();onClose();}}}>
      <div className="flex shrink-0 items-center gap-1.5">
        <select aria-label="待核类型" value={filter} onChange={e=>{
          setFilter(e.target.value as Filter);
          scroll.current?.scrollTo(0,0);
        }} className="h-7 min-w-0 flex-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)]">
          <option value="all">全部待核（{entries.length}）</option>
          {(Object.keys(labels) as Category[]).map(key=>{
            const count=entries.filter(entry=>entry.categories.includes(key)).length;
            return <option key={key} value={key}>{labels[key]}（{count}）</option>;
          })}
        </select>
        <span role="status">{visible.length} / {entries.length} 条</span>
        <button type="button" aria-label="关闭待核清单" onClick={onClose}
          className="flex h-6 w-6 items-center justify-center rounded-[6px] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]">
          <X size={14} strokeWidth={1.5} />
        </button>
      </div>
      <input type="search" aria-label="搜索待核清单" placeholder="搜索发言、身份或时间" value={query}
        onChange={e=>{setQuery(e.target.value);scroll.current?.scrollTo(0,0);}}
        className="my-1.5 h-7 w-full shrink-0 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)]" />
      <div ref={scroll} className="min-h-0 divide-y divide-[var(--hairline)] overflow-y-auto">
        {visible.length===0 && <p className="py-2 text-center">{entries.length?'没有符合条件的发言':'本场暂无待核发言'}</p>}
        {visible.map(entry=>{
          const {line,number,categories}=entry;
          const target = filter==='identity' ? 'identity' : entry.target;
          const action = target==='identity' ? '核对身份' : '核对文字';
          return (
            <div key={line.id} className="py-0.5">
              <button type="button" onClick={()=>onLocate(entry,target)}
                aria-label={`第 ${number} 条，${action}，${line.time}，${line.text.slice(0,50)}`}
                aria-current={current===line.id ? 'true' : undefined}
                title={`${action} · ${line.speaker}${line.text}`}
                className="block w-full rounded-[6px] px-1.5 py-1.5 text-left hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] aria-current:bg-[var(--accent-soft)]">
                <span className="flex items-baseline gap-1.5">
                  <time className="shrink-0 text-[var(--text-tertiary)]">{line.time}</time>
                  <span className="min-w-0 flex-1 truncate font-medium text-[var(--warning)]">{categories.map(key=>labels[key]).join(' · ')}</span>
                  <span className="shrink-0">{action}</span>
                </span>
                <span className="mt-0.5 line-clamp-2 text-[12px] leading-4 text-[var(--text-primary)] [overflow-wrap:anywhere]">
                  {line.speaker}{line.text}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
