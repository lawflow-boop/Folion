import {expect, it, vi} from 'vitest';
import {parseClaimLine, parseNormalizedAmountYuan} from '../../src/lib/amounts';
import {checkedTimelineDate} from '../../src/lib/timelineDate';
import {parseTimelineResponse} from '../../src/lib/structuredDeliverables';
import {loadCaseSessions, persistTranscript, saveCaseSessions} from '../../src/lib/hearingSessions';

const negative = ['原告净资产','被告期末结余','原告账户结余','原告现金流','被告现金流量','被上诉人损益',
  '原告一净资产','原告营业利润','被告余额','由于退款余额为','由正转','自由现金流'];
const assigned = ['原告（反诉被告）张三','张三（原告）、李四（被告）共同','被告张某某、李某某二人共同',
  '被告第1人王某、被告第2人李某两人连带','原告(反诉被告)示例公司','王某与李某共同','被告王小明'];
it.each([
  // ADR-005: text before 负 that is neither a party nor a marker is review.
  ...negative.map(s=>[s+'负100元',null] as const),
  ...negative.map(s=>[s+'-100元',-100] as const),
  ...assigned.map(s=>['诉讼费由'+s+'负100元',100] as const),
  ['由原告（反诉被告）张三负人民币负100元',-100],['被告期末结余負１００元',null],
  ['被告期末结余－１００元',-100],['被告王小明负100元',null],['由被告100元另负200元',null],
] as const)('allocation vs debit across consumers %s',(value,expected)=>{
  expect(parseNormalizedAmountYuan(value)).toBe(expected);
  expect(parseClaimLine(value)).toBe(expected);
});
const dates=['2026年2月1日至30天后','2026年1月1日至90天后','2026年1月1日至60个工作日届满',
  '2026年1月1日起至90个自然日后','2028年1月1日起至下个月29日','2026年2月1日至28日24时',
  '2026年1月1日（含）至2月28日（含）','2026年12月1日至下个月31日','2026年2月1日至30日后'];
const invalid=['2026年1月1日起至2月30日止','2026年1月1日（含）至2月30日（含）',
  '2026年1月1日至下个月30日','2026年1月1日(不含)至下个月29日止','2026年1月1日起至2月30日24时',
  '2026年2月1日至30日','2026年2月1日至30日止','2026年1月1日至下个月30日（含）'];
it.each([...dates,...invalid])('date endpoint or duration %s',date=>{
  const expected=dates.includes(date)?date:'日期待核';
  expect(checkedTimelineDate(date)).toBe(expected);
  expect(parseTimelineResponse(JSON.stringify([{date,title:'模拟事件'}]),[]).events[0].date).toBe(expected);
});

it('damaged history: protect source on mount and backup failure, retry the import only once',()=>{
  const id='qa-damaged-import', key='clearfolio_hearing_sessions_'+id+'_proc-1';
  const original=JSON.stringify([{id:'valid',title:'有效',createdAt:'1',lines:[]},null]);
  const store=new Map([[key,original]]);
  let block=true;
  vi.stubGlobal('localStorage',{getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>{
    if(block && k.includes('recovery_'))throw new Error('full');
    store.set(k,v);
  }});
  try {
    const current=loadCaseSessions(id);
    expect(saveCaseSessions(id,current)).toBe(false);
    const request={caseId:id,sessionId:'valid',apply:()=>[{id:'i',text:'模拟',speaker:'甲',role:'ours' as const,time:'1'}]};
    expect(persistTranscript(request,current)).toBeNull();
    expect(store.get(key)).toBe(original);
    block=false;
    expect(persistTranscript(request,current)?.[0].lines).toEqual(request.apply());
    expect([...store.values()]).toContain(original);
    expect(loadCaseSessions(id)[0].lines).toHaveLength(1);
    expect(persistTranscript({...request,sessionId:'missing'})).toBeNull();
  } finally {vi.unstubAllGlobals()}
});

it.each(['independent','conflict','deleted'])('rebase a late transcript onto %s changes',mode=>{
  const id='qa-rebase-'+mode, key='clearfolio_hearing_sessions_'+id+'_proc-1';
  const line={id:'line',text:'原文',speaker:'甲',role:'ours' as const,time:'1'};
  const source={id:'s',title:'有效',createdAt:'1',lines:[line]};
  const sibling={...source,id:'other',lines:[]};
  let raw=JSON.stringify([source,sibling]);
  vi.stubGlobal('localStorage',{getItem:(k:string)=>k===key?raw:null,setItem:(k:string,v:string)=>{if(k===key)raw=v}});
  try {
    const current=loadCaseSessions(id);
    const other={...sibling,title:'外部更新'};
    raw=JSON.stringify(mode==='deleted'?[other]:[{...source,lines:[{...line,text:'外部修改'}]},other]);
    const next=persistTranscript({caseId:id,sessionId:'s',apply:lines=>mode==='conflict'
      ? lines.map(l=>({...l,text:'本地修改'})) : [...lines,{...line,id:'added',text:'新增'}]},current);
    expect(raw).toContain('外部更新');
    if(mode==='deleted') {
      expect(next).toBeNull();
      expect(JSON.parse(raw)).toEqual([other]);
    } else {
      expect(raw).toContain('外部修改');
      expect(raw).toContain(mode==='conflict'?'本地修改':'新增');
      expect(next).toEqual(JSON.parse(raw));
    }
  } finally {vi.unstubAllGlobals()}
});

it('queued edits of the same utterance in one window do not create conflict copies',async()=>{
  const {editSessionView,writeSessionView}=await import('../../src/lib/hearingSessions');
  const id='qa-queue', key='clearfolio_hearing_sessions_'+id+'_proc-1';
  let raw=JSON.stringify([{id:'s',title:'一',createdAt:'1',lines:[]}]);
  vi.stubGlobal('localStorage',{getItem:(k:string)=>k===key?raw:null,setItem:(k:string,v:string)=>{if(k===key)raw=v}});
  try {
    const current=loadCaseSessions(id);
    const line={id:'i',text:'甲',speaker:'甲',role:'ours' as const,time:'1'};
    const first=editSessionView(current,[{...current[0],lines:[line]}]);
    const second=editSessionView(first,[{...first[0],lines:[{...line,text:'甲，乙'}]}]);
    expect(writeSessionView(id,first)).toEqual(first);
    expect(writeSessionView(id,second)).toEqual(second);
    expect(JSON.parse(raw)).toEqual(second);
  } finally {vi.unstubAllGlobals()}
});
