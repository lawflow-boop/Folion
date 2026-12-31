import {useLayoutEffect, useRef, useState} from 'react';
import {isTauri} from '../lib/backend';
import {planHearingAlert, compareExcerpt, type AlertPlan} from '../lib/hearingAlerts';
import type {Utterance} from '../lib/hearingSessions';
import type {HearingProfile} from '../lib/hearingPresets';

export type AlertSource = {fileName:string; relPath:string; paraIndex:number; page?:number|null; snippet:string};
export type HearingAlert = AlertPlan & {manual?:boolean; typed?:boolean; id:string; time:string; quote:string; engine:string; cites:AlertSource[]};
type Args = {
  caseId:string; proceedingId:string; sessionId:string;
  ourRole:string; ourParty:string; opposingParty:string; lines:Utterance[]; profile?:HearingProfile;
  selfCaseNumbers?:string[];
};
const LIFETIME = 24_000;
// A manually requested response may need to load the local model first.
const lifetime = (job:Job) => job.item.manual ? 90_000 : LIFETIME;
type Job = {
  snapshot:Utterance; item:HearingAlert; source:Utterance; history:string[];
  priority:number; created:number; timer?:number;
  stage:'waiting'|'search'|'ready'|'decode'|'done';
};
type Scope = Pick<Args,'caseId'|'proceedingId'|'sessionId'> & {token:string};
type ModelResult = {advice:string; question:string; statement:string};
type Engine = {status:string; ready:boolean};
type Run = {
  key:string; scope:Scope; before:Map<string,Utterance>; jobs:Job[]; active?:Job;
  engine?:Engine; sources:number;
};
const stamp = (line:Utterance) => JSON.stringify([line.text,line.role,line.speaker,line.reviewReason,line.shortSpeechPending]);
const verified = (line:Utterance) => !line.shortSpeechPending && !line.reviewReason && !!line.text.trim();

// Append-only speech stays one visible paragraph. Keep the new audio turn
// separate for alerting so an earlier admission cannot mask a later denial.
function appended(old:Utterance|undefined, line:Utterance) {
  return !!old && !!old.recordingId && line.recordingId===old.recordingId && old.clusterId===line.clusterId &&
    old.role===line.role && old.speaker===line.speaker && verified(old) && verified(line) &&
    old.updatedAtMs!=null && line.updatedAtMs!=null && !!line.lastSpeechTime &&
    line.text.length>old.text.length && line.text.startsWith(old.text);
}

async function local<T>(name:string, args:Record<string,unknown>) {
  const {invoke} = await import('@tauri-apps/api/core');
  return invoke<T>(name, args);
}

export function useHearingAlerts(args:Args) {
  const {caseId,proceedingId,sessionId,ourRole,ourParty,opposingParty,lines} = args;
  const key = JSON.stringify([caseId,proceedingId,sessionId,ourRole,ourParty,opposingParty]);
  const current = useRef<Run|null>(null);
  const latest = useRef(lines);
  const [enabledKey,setEnabledKey] = useState('');
  const [activeKey,setActiveKey] = useState('');
  const [status,setStatus] = useState('');
  const [busy,setBusy] = useState(false);
  const [items,setItems] = useState<HearingAlert[]>([]);
  const active = activeKey === key;
  const enabled = active && enabledKey === key;
  function end() {
    const run = current.current;
    current.current = null;
    run?.jobs.forEach(job => window.clearTimeout(job.timer));
    if (run && isTauri()) void local('stop_hearing_alerts',{scope:run.scope}).catch(()=>{});
  }
  useLayoutEffect(() => {
    setEnabledKey('');
    setActiveKey('');
    setItems([]);
    setStatus('');
    setBusy(false);
    return end;
  },[key]);

  function valid(run:Run, job:Job) {
    return current.current === run && job.stage !== 'done' && Date.now()-job.created<lifetime(job) &&
      (job.item.typed || latest.current.some(row => row.id === job.source.id && verified(row) && (stamp(row) === stamp(job.snapshot) || appended(job.snapshot,row))));
  }

  function finish(job:Job) {
    window.clearTimeout(job.timer);
    job.stage='done';
  }

  function cancel(run:Run, job:Job) {
    if (job.stage==='done') return;
    finish(job);
    if (run.active !== job) return;
    // Cancel only this decode. Do not tear down the model or another session.
    void local('stop_hearing_alerts',{scope:run.scope,requestId:job.item.id}).catch(()=>{});
    // The native command normally rejects immediately on cancellation. A
    // stalled bridge must not block later jobs or clear their ownership.
    window.setTimeout(()=>{
      if (run.active!==job || current.current!==run) return;
      run.active=undefined;
      pump(run);
    },200);
  }

  function pump(run:Run) {
    if (current.current!==run) return;
    const pending=run.jobs.filter(job=>job.stage!=='done');
    for (const job of pending) if (!valid(run,job)) cancel(run,job);
    const ordered=pending.filter(job=>job.stage!=='done').sort((a,b)=>b.priority-a.priority || b.created-a.created);
    setBusy(ordered.length>0);
    // Search at most two excerpts concurrently. A slower lookup cannot let
    // a lower priority speaker take the single generation slot first.
    for (const job of ordered) {
      if (run.sources>=2) break;
      if (job.stage==='waiting' && (!job.item.manual || run.engine)) void enrich(run,job);
    }
    if (!run.engine) return;
    if (!run.engine.ready) {
      for (const job of ordered) if (job.stage==='ready') finish(job);
      setBusy(ordered.some(job=>job.stage!=='done'));
      return;
    }
    const next=ordered[0];
    if (!next || next.stage!=='ready') return;
    if (run.active) {
      if (next.priority>run.active.priority) cancel(run,run.active);
      return;
    }
    // A nearly expired job cannot finish in time. Keep its rule and cites.
    if (Date.now()-next.created>lifetime(next)-5000) {
      finish(next);
      pump(run);
      return;
    }
    run.active=next;
    next.stage='decode';
    void infer(run,next,run.engine);
  }

  async function infer(run:Run,job:Job,model:Engine) {
    try {
      const result = await local<ModelResult>('infer_hearing_alert',{
        scope:run.scope,requestId:job.item.id,request:{
          ourRole, ourParty, opposingParty, text:job.source.text.slice(-600), role:job.source.role,
          history:job.history, topic:job.item.typed ? '律师现场提问' : job.item.manual ? '手动拟答' : job.item.title, cites:job.item.cites,
          selfCaseNumbers: args.selfCaseNumbers ?? [],
        },
      });
      if (valid(run, job)) {
        setItems(old=>old.map(item=>item.id===job.item.id ? {
          ...item, advice:result.advice, question:result.question, statement:result.statement, engine:'Gemma 4 12B · 本机',
        } : item));
        setStatus(model.status);
      }
    } catch {
      if (valid(run,job)) setStatus('本机模型未返回可用建议，已保留核对提示。');
    } finally {
      finish(job);
      if (run.active===job) {
        run.active=undefined;
        pump(run);
      }
    }
  }

  async function enrich(run:Run, job:Job) {
    job.stage='search';
    run.sources++;
    let timer: number | undefined;
    try {
      const cites = await Promise.race([
        local<AlertSource[]>('hearing_alert_sources',{scope:run.scope, text:job.source.text.slice(-600)}),
        new Promise<null>(resolve => { timer=window.setTimeout(()=>resolve(null),4500); }),
      ]);
      if (cites===null) {
        if (valid(run,job)) setStatus('本次检索超时，已保留规则提示。');
        if (!job.item.manual) finish(job);
        return;
      }
      if (!valid(run,job)) return;
      job.item = {...job.item, ...compareExcerpt(job.item,job.source,cites.map(c=>c.snippet)), cites};
      setItems(old=>old.map(item=>item.id === job.item.id ? job.item : item));
    } catch {
      if (valid(run,job)) setStatus('案卷索引暂不可用，仅按本场发言提示。');
    } finally {
      window.clearTimeout(timer);
      run.sources--;
      if (valid(run,job)) job.stage='ready';
      else finish(job);
      pump(run);
    }
  }

  useLayoutEffect(() => {
    latest.current = lines;
    const run = current.current;
    if (!active || !run || run.key !== key) return;
    const changed = lines.filter(line=>{
      const old=run.before.get(line.id);
      return !old || stamp(old)!==stamp(line);
    });
    const prior = run.before;
    run.before = new Map(lines.map(row=>[row.id,row]));
    if (changed.length===0 && prior.size===lines.length) return;
    // A correction invalidates any advice that used the old line as context.
    const corrected = [...prior.keys()].some(id=>!run.before.has(id)) || changed.some(line=>prior.has(line.id) && !appended(prior.get(line.id),line));
    if (corrected) {
      for (const job of run.jobs) cancel(run,job);
      run.jobs=[];
      setItems([]);
    }
    if (!enabled) { pump(run); return; }
    for (const snapshot of changed.slice(-4)) {
      const old = prior.get(snapshot.id);
      const continuing = old && appended(old,snapshot);
      const line = continuing ? {...snapshot,time:snapshot.lastSpeechTime!,text:snapshot.text.slice(old.text.length).trim()} : snapshot;
      // A voice match changes a historical speaker, not the time they spoke.
      if (!verified(line) || line.identityBackfilled) continue;
      const past = lines.slice(0,lines.indexOf(snapshot)).filter(verified).slice(-120);
      if (continuing) past.push(old);
      const plan = planHearingAlert(line,past,{ourRole,ourParty,opposingParty,profile:args.profile});
      if (!plan) continue;
      enqueue(run, line, snapshot, past, plan, false);
    }
    pump(run);
  },[key,active,enabled,lines]);

  function enqueue(run:Run, line:Utterance, snapshot:Utterance, past:Utterance[], plan:AlertPlan, manual:boolean, typed=false) {
    const item:HearingAlert = {...plan,manual,typed,id:crypto.randomUUID(),time:line.time,
      quote:typed?line.text:line.text.slice(-200),engine:'本机规则提示',cites:[]};
    const job:Job = {item,snapshot,source:line,created:Date.now(),stage:'waiting',
      priority:manual?4:line.role==='judge'?3:line.role==='opposing'?2:1,
      history:past.slice(-5).map(l=>l.speaker.slice(0,24)+l.text.slice(-140))};
    if (manual) {
      for (const old of run.jobs) if (old.item.manual) cancel(run,old);
      run.jobs=run.jobs.filter(task=>!task.item.manual);
    }
    // Retain the explicit request while new automatic alerts arrive.
    setItems(old=>{
      const keep=old.filter(task=>task.manual && !manual);
      return [...keep,item,...old.filter(task=>!task.manual)].slice(0,5);
    });
    if (!isTauri()) return;
    run.jobs.unshift(job);
    if (run.jobs.length>5) {
      let drop=run.jobs.length-1;
      if (run.jobs[drop].item.manual) drop--;
      cancel(run,run.jobs.splice(drop,1)[0]);
    }
    job.timer=window.setTimeout(()=>{
      if (current.current!==run || job.stage==='done') return;
      cancel(run,job);
      setStatus('本机建议已超时，保留规则提示。');
      pump(run);
    },lifetime(job));
  }

  function close() {
    end();
    setActiveKey('');
    setEnabledKey('');
    setItems([]);
    setBusy(false);
    setStatus('');
  }

  function start():Run {
    const existing=current.current;
    if (existing?.key===key) return existing;
    end();
    setItems([]);
    const scope = {caseId,proceedingId,sessionId,token:crypto.randomUUID()};
    const fallback = {ready:false,status:'本机规则提示 · 模型未就绪'};
    const model = isTauri() ? local<Engine>('start_hearing_alerts',{scope}).catch(()=>fallback) : Promise.resolve(fallback);
    const run:Run = {key,scope,before:new Map(lines.map(l=>[l.id,l])),jobs:[],sources:0};
    current.current = run;
    setActiveKey(key);
    setStatus('本机规则已开启，正在准备本地模型…');
    void model.then(value=>{
      if (run!==current.current) {
        if (isTauri()) void local('stop_hearing_alerts',{scope}).catch(()=>{});
        return;
      }
      run.engine = value;
      setStatus(value.status);
      void pump(run);
    });
    return run;
  }

  function toggle() {
    if (enabled) { close(); return; }
    start();
    setEnabledKey(key);
  }

  function manual(line:Utterance) {
    if (!isTauri() || !verified(line) || !latest.current.includes(line)) return;
    const run=start();
    if (run.jobs.some(job=>job.stage!=='done' && job.item.manual && job.source.id===line.id &&
        stamp(job.snapshot)===stamp(line))) return;
    const past=lines.slice(0,lines.indexOf(line)).filter(verified).slice(-120);
    const plan = planHearingAlert(line,past,{ourRole,ourParty,opposingParty,profile:args.profile}) ?? {
      title:'核对发言依据', advice:'请先核对原话、发言人和对应材料，未确认的细节暂不表态。',
      question:'',statement:'请允许我方核对原始材料后补充说明。',
    };
    enqueue(run,line,line,past,plan,true);
    pump(run);
  }

  function ask(text:string) {
    if (!isTauri() || !text.trim() || text.length>600) return;
    const run=start();
    const prompt:Utterance={id:crypto.randomUUID(),speaker:'我方律师',role:'other',
      time:new Date().toTimeString().slice(0,8),text};
    enqueue(run,prompt,prompt,lines.filter(verified).slice(-5),{
      title:'本机提问',advice:'先核对相关原文及最新发言。没有检索到材料时，不宜据此确认具体事实。',
      question:'',statement:'',
    },true,true);
    pump(run);
  }

  function dismiss(id:string) {
    const run=current.current;
    if (run) {
      const job=run.jobs.find(task=>task.item.id===id);
      if (job) cancel(run,job);
      run.jobs=run.jobs.filter(task=>task.item.id!==id);
      pump(run);
    }
    setItems(old=>old.filter(i=>i.id!==id));
  }
  return {enabled,active,toggle,close,manual,ask,status,busy,items:active?items:[],dismiss};
}
