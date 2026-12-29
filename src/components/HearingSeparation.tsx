import {useLayoutEffect, useRef, useState} from 'react';
import {backend} from '../lib/backend';
import type {HearingTask} from '../types';

type Clip = {id:string; expires:number};
type Props = {
  owner:HearingTask;
  clip?:Clip;
  onConfirm:(a:string,b:string)=>void;
  stopOriginal:()=>void;
};

// Audio is scoped to the open review and is never put in transcript state.
export function HearingSeparation({owner,clip,onConfirm,stopOriginal}: Props) {
  const [busy,setBusy]=useState(false);
  const [words,setWords]=useState<string[]|null>(null);
  const [error,setError]=useState('');
  const [playing,setPlaying]=useState(-1);
  const tracks=useRef<string[]>([]);
  const active=useRef<HTMLAudioElement|null>(null);
  const seq=useRef(0);
  const style='rounded-[5px] bg-[var(--bg-subtle)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50';
  const stop=()=>{
    const audio=active.current;
    active.current=null;
    if(audio){
      audio.onended=audio.onerror=null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    setPlaying(-1);
  };
  useLayoutEffect(()=>{
    setBusy(false);
    return ()=>{seq.current++;stop();tracks.current=[];};
  },[clip?.id,owner.taskId]);

  async function separate(){
    if(!clip || busy || Date.now()>=clip.expires) return;
    const token=++seq.current;
    setBusy(true); setError('');
    try {
      const answer=await backend.separateHearingClip(owner.taskId,owner.caseId,owner.proceedingId,owner.sessionId,clip.id);
      if(seq.current!==token || Date.now()>=clip.expires) return;
      if(answer.length!==2 || answer.some(part=>!part.audio)) throw new Error();
      tracks.current=answer.map(t=>t.audio);
      setWords(answer.map(t=>t.text.trim()));
    } catch(e) {
      if(seq.current===token) setError(String(e).includes('安装双人') ?
        '请先在“庭审与语音”安装双人重叠语音分离模型。' : '未能分出两路可靠声音，请回听混合原声。');
    } finally {
      if(seq.current===token) setBusy(false);
    }
  }

  async function listen(index:number){
    stop();stopOriginal();
    if(playing===index || !clip || Date.now()>=clip.expires || !tracks.current[index]) return;
    const a=new Audio();active.current=a;setPlaying(index);
    a.onended=()=>{if(active.current===a)stop();};
    const fail=()=>{if(active.current===a){stop();setError('片段无法播放，请核对原声。');}};
    a.onerror=fail;
    a.src='data:audio/wav;base64,'+tracks.current[index];
    try {await a.play();} catch {fail();}
  }
  if(!clip && !words) return null;
  return <div className="min-w-0 basis-full space-y-1.5 text-[11.5px] text-[var(--text-secondary)]">
    {!words && <button type="button" disabled={busy} className={style} onClick={()=>void separate()}>
      {busy?'正在本机分离…':'分离两人'}
    </button>}
    {error && <span role="status" className="ml-1">{error}</span>}
    {words && <>
      <div>分离结果待核，声道顺序不代表身份。请用耳机逐路核对。{!clip && '原声已过期，仍可编辑文字。'}</div>
      {words.map((value,i)=>{
        const label=i===0?'第一路':'第二路';
        return <div key={i} className="flex min-w-0 items-center gap-1.5">
          <button type="button" className={style} disabled={!clip} onClick={()=>void listen(i)}>
            {playing===i?'停止'+label:'回听'+label}
          </button>
          <input value={value} aria-label={label+'文字'} placeholder="请回听后补录"
            className="h-7 min-w-0 flex-1 rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px] text-[var(--text-primary)]"
            onChange={e=>setWords(words.map((w,j)=>i===j?e.target.value:w))} />
        </div>;
      })}
      <button className={style} type="button" disabled={words.some(s=>!s.trim())}
        onClick={()=>onConfirm(words[0].trim(),words[1].trim())}>分别记入笔录</button>
    </>}
  </div>;
}
