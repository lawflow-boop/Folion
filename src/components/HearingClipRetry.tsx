import {useLayoutEffect, useRef, useState} from 'react';
import {backend} from '../lib/backend';
import type {HearingTask} from '../types';

// Scope is the currently open editor. No retry text or clip identifier goes
// into history until the user explicitly selects and saves a suggestion.
export function HearingClipRetry({owner,clip,draft,onFill}:{
  owner:HearingTask; clip:{id:string;expires:number}; draft:string; onFill:(text:string)=>void;
}) {
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState('');
  const [message,setMessage]=useState('');
  const [restore,setRestore]=useState<string|null>(null);
  const generation=useRef(0);
  useLayoutEffect(()=>()=>{ generation.current++; },[]);
  async function retry(){
    if(busy || Date.now()>=clip.expires) return;
    const request=++generation.current;
    setBusy(true);
    setMessage('');
    try {
      const text=await backend.retryHearingClip(owner.taskId,owner.caseId,owner.proceedingId,owner.sessionId,clip.id);
      if(generation.current!==request || Date.now()>=clip.expires) return;
      if(!text?.trim()) setMessage('没有新的识别结果，请回听核对。');
      else setResult(text.trim());
    } catch {
      if(generation.current===request) setMessage('本机重识别未完成，请回听核对。');
    } finally {
      if(generation.current===request) setBusy(false);
    }
  }
  const style='rounded-[5px] bg-[var(--bg-subtle)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-60';
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
    {!result && <button type="button" className={style} disabled={busy}
      title="对本场临时原声降噪，不带前文在本机重新转写" onClick={()=>void retry()}>
      {busy?'正在重新识别…':'重新识别'}</button>}
    {message && <span role="status">{message}</span>}
    {result && <div className="min-w-0 [overflow-wrap:anywhere]">
      <span className="mr-1 font-medium">本机重识别 · 待核</span>{result}
      {result===draft.trim() ? <span className="ml-1">与当前文字一致</span>
        : <button type="button" className={style} onClick={()=>{setRestore(draft);onFill(result);}}>填入草稿</button>}
      {restore!==null && draft===result && <button type="button" className={style}
        onClick={()=>{onFill(restore);setRestore(null);}}>恢复原草稿</button>}
    </div>}
  </div>;
}
