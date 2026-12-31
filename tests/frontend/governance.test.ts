import { expect, it, vi } from 'vitest';
import { parseClaimLine, parseNormalizedAmountYuan } from '../../src/lib/amounts';
import { checkedTimelineDate, extractFirstDate } from '../../src/lib/timelineDate';
import { withHearingLock } from '../../src/lib/hearingSessions';
import { runOpinionReview } from '../../src/lib/opinionReview';

// ADR-005 closed rule: 主体＋指标＋负 is review, the same text with a minus
// sign is a debit, and 由 after a fee noun names the bearer.
const matrix = ['原告','被告','上诉人','被上诉人'].flatMap(role => [
  ...['净资产','期末结余','现金流','毛利','净利润','账户结余','结存','损益','毛利润','现金流量']
    .flatMap(label => [[role + label + '负100元', null], [role + label + '-100元', -100]] as const),
  ...['王小明','张三','李某某','示例公司','第2人张三']
    .map(label => ['诉讼费由' + role + label + '负100元', 100] as const),
]);
it.each(matrix)('S01 fixed matrix %s', (input, expected) => {
  expect.soft(parseClaimLine(input)).toBe(expected);
  expect.soft(parseNormalizedAmountYuan(input)).toBe(expected);
});
it.each([
  ['被告王小明负100元',null], ['被告张三负100元',null], ['被告海棠负100元',null],
  ['被告期末净值負１００元',null],['被告期末净值－１００元',-100],['原告库存负100元',null],
  ['诉讼费由乙方负-100元',-100],
  ['原告第2人余额负100元',null],['被告现金流量-1.005元',-1.01],
  ['原告一王某负100元',100],['由被告负人民币负100元',-100],['原告毛利-0元',0],
  ['100元，100元',null],['诉讼费由被告负100元及100元',null],
] as const)('S01 contextual decision %s', (input,expected)=>{
  expect(parseClaimLine(input)).toBe(expected);
  expect(parseNormalizedAmountYuan(input)).toBe(expected);
});
it('S03 missing cross-window lock cannot authorize a blind write', async () => {
  const commit = vi.fn();
  vi.stubGlobal('navigator',{});
  try {
    await expect(withHearingLock('qa','proc-1',commit)).rejects.toThrow(/锁/);
    expect(commit).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
it.each(['2026年2月1日至2月30日','2026年1月1日（含当日）至2月29日',
  '2026年2月1日10时至30日','2026-01-01至2026-02-30','2026年1月1日 至 次月 29 日',
  '２０２６年２月３０日','2026年1月1日至2月28日25时'])('S04 rejects both paths %s',raw=>{
  expect.soft(checkedTimelineDate(raw)).toBe('日期待核');
  expect(extractFirstDate(raw)).toBeNull();
});
it.each(['2028年1月1日（含当日）至2月29日','2026年2月1日10时至28日24时',
  '2026年2月1日起至30个工作日后','2026年12月31日至次月1日'])('S04 keeps valid %s',raw=>{
  expect(checkedTimelineDate(raw)).toBe(raw);
  expect(extractFirstDate(raw)).toBeTruthy();
});
it.each(['（2099）虚01民初987654号','指导案例123号'])('S05 inside field only %s',text=>{
  for(let i=1;i<text.length;i++){
    const a=text.slice(0,i), b=text.slice(i);
    expect(runOpinionReview([a+'\n'+b]).blockCount, String(i)).toBeGreaterThan(0);
    // 指导案例1 alone is already a reference. Joining fields must add no findings.
    const separate = runOpinionReview([a]).blockCount + runOpinionReview([b]).blockCount;
    expect(runOpinionReview([a,b]).blockCount, String(i)).toBe(separate);
  }
});
it('S06 final Word writer checks AI body, title and image captions before dispatch',async()=>{
  vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{}});
  try {
    const {backend} = await import('../../src/lib/backend');
    const add = vi.spyOn(backend,'addDemoFile').mockReturnValue({path:'qa/file'} as never);
    const cite='参照（2099）虚01民初987654号';
    for (const [title,content,caption] of [['草稿',cite,'图'],[cite,'内容','图'],['草稿','内容',cite]]) {
      await expect(backend.exportWordDraftToCase('qa',title,content,{embeddedImages:[
        {caption,pngBase64:'',widthPx:1,heightPx:1}
      ]})).rejects.toThrow('已暂停导出');
    }
    expect(add).not.toHaveBeenCalled();
    await backend.exportWordDraftToCase('qa','草稿','普通正文');
    expect(add).toHaveBeenCalledTimes(1);
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

it.each([false,true])('S02/S03 two cases × two proceedings × two sessions, lost acknowledgement, reverse=%s',async reverse=>{
  const {loadCaseSessions,persistTranscript,writeSessionView}=await import('../../src/lib/hearingSessions');
  const store=new Map<string,string>();
  const scopes=['A','B'].flatMap(id=>['p','q'].map(proc=>({id,proc,key:'clearfolio_hearing_sessions_'+id+'_'+proc})));
  for(const {key} of scopes)store.set(key,JSON.stringify(['s','t'].map(id=>({id,title:key+id,createdAt:'1',lines:[]}))));
  vi.stubGlobal('localStorage',{getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v)});
  try {
    for(const {id,proc,key} of reverse?scopes.reverse():scopes){
      for(const sid of reverse?['s','t']:['t','s']){
        const current=loadCaseSessions(id,proc);
        expect(writeSessionView('other',current,proc)).toBeNull();
        const line={id:'op-'+sid,role:'ours' as const,speaker:'甲',time:'1',text:key+sid};
        const update={caseId:id,proceedingId:proc,sessionId:sid,apply:(lines:import('../../src/lib/hearingSessions').Utterance[])=>[...lines,line]};
        expect(persistTranscript(update,current)).not.toBeNull();
        // The caller did not receive the acknowledgement and retries on the fresh view.
        expect(persistTranscript(update)).not.toBeNull();
        expect(loadCaseSessions(id,proc).find(s=>s.id===sid)?.lines).toEqual([line]);
      }
    }
    expect(store.size).toBe(4);
  } finally {vi.unstubAllGlobals();}
});

it.each([
 ['上诉人第３人结存負２，０００．００元',null],['上诉人第３人结存－２，０００．００元',-2000],
 ['被告本期可分配盈余-8.225 元',-8.23],
 ['被上诉人净值 負 ２.００５ 元',null],['原告毛利润-0.0049元',0],
 ['原告毛利-0.005元',-0.01],['被告第3人欧阳晓云负100元',null],
 ['诉讼费由上诉人欧阳晓云负１２元',12],['由张某、被告第3人王某共同负人民币负120元',-120],
 ['（１）原告净资产负３元',null],['被上诉人甲方负100元',null],['原告林某某负0元',0],
 ['被告月末余额负7元',null],['原告霁蓝负120元',null],['20英镑，折合人民币189.10元',189.1],
 ['负100美元',null],['原告甲公司负１００元',100],['被告应负-5.05元',-5.05],
 ['2019-01-12至2024-01-05，诉讼费由原告负人民币50元',50],['10元、10元',null],['被告执行毛利-1.005万元',-10050],

 ['（100）元',null],['（1）100元，100元',null],['（１）被告张三应负80元',80],
 ['被告负100元',100],['原告、被告负100元',100],['余额负100元',null],['金额：负100元',-100],
] as const)('S01 independent set %s',(raw,expected)=>{
  expect(parseClaimLine(raw)).toBe(expected);
  expect(parseNormalizedAmountYuan(raw)).toBe(expected);
});

it('S03 preserve both legacy utterances even if the old recorder reused an id',async()=>{
  const {persistTranscript}=await import('../../src/lib/hearingSessions');
  const line={id:'old',speaker:'甲',role:'ours' as const,time:'1',text:'甲'};
  const lines=[line,{...line,text:'乙'}];
  let raw=JSON.stringify([{id:'s',title:'场',createdAt:'1',lines}]);
  vi.stubGlobal('localStorage',{getItem:()=>raw,setItem:(_:string,v:string)=>{raw=v;}});
  try{
    persistTranscript({caseId:'legacy',sessionId:'s',apply:prev=>[...prev,{...line,id:'new',text:'丙'}]});
    expect(JSON.parse(raw)[0].lines.map((l:typeof line)=>l.text)).toEqual(['甲','乙','丙']);
  }finally{vi.unstubAllGlobals();}
});

it('S01 retains the source coordinates and signed integer cents', async()=>{
  const {inspectAmount,sumInYuan}=await import('../../src/lib/amounts');
  const raw='（２）被告期末结存：負 人 民 幣 １．２５ 萬元';
  const result=inspectAmount(raw,'claim');
  expect(result).toMatchObject({raw, status:'accepted',scale:10000,currency:'CNY',cents:-1250000,evidence:'debit'});
  if(result.status==='accepted') expect(raw.slice(result.digitStart,result.digitEnd)).toBe('１．２５');
  expect(sumInYuan([1000000000000,0.01,-1000000000000])).toBe(0.01);
  expect(sumInYuan([50000000000000,50000000000000])).toBeNull();
  // A source-backed party name decides; a vocabulary guess never does.
  expect(inspectAmount('被告霁蓝负120元','claim',['霁蓝']).yuan).toBe(120);
  expect(inspectAmount('被告毛利负120元','claim',['毛利']).yuan).toBe(120);
  expect(inspectAmount('被告毛利负120元','claim').status).toBe('review');
  expect(inspectAmount('霁蓝负120元','claim',['霁蓝']).yuan).toBe(120);
});

it('repairs missing and duplicate hearing row keys without overwriting the original on load', async()=>{
  const {loadCaseSessions,editSessionView,writeSessionView}=await import('../../src/lib/hearingSessions');
  const lines=['same','same',undefined,'recovered-line-1'].map((id,i)=>({
    id,text:String(i),speaker:'甲',role:'ours',time:'1',
  }));
  const raw=JSON.stringify([{id:'s',title:'场',createdAt:'1',lines}]);
  const key='clearfolio_hearing_sessions_legacy-keys_proc-1';
  const store=new Map([[key,raw]]);
  vi.stubGlobal('localStorage',{getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v)});
  try {
    const view=loadCaseSessions('legacy-keys');
    const ids=view[0].lines.map(l=>l.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids[0]).toBe('same');
    expect(ids[3]).toBe('recovered-line-1');
    expect(loadCaseSessions('legacy-keys')).toEqual(view);
    expect(writeSessionView('legacy-keys',view)).toBeNull();
    expect(store.get(key)).toBe(raw);
    const next=editSessionView(view,[{...view[0],lines:view[0].lines.slice(1)}]);
    expect(writeSessionView('legacy-keys',next)).toEqual(next);
    expect([...store.entries()].some(([k,v])=>k.startsWith('clearfolio_recovery_')&&v===raw)).toBe(true);
    expect(loadCaseSessions('legacy-keys')).toEqual(next);
  } finally { vi.unstubAllGlobals(); }
});
