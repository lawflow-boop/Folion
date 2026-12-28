import { buildFileFingerprintMap, findStaleCitationsForDeliverable } from '../../src/lib/pendingReview';
import { parseTimelineResponse } from '../../src/lib/structuredDeliverables';
import { afterEach, expect, it, vi } from 'vitest';
import {parseClaimLine,parseNormalizedAmountYuan} from '../../src/lib/amounts';
import {extractFirstDate} from '../../src/lib/timelineDate';
import { collectSelfCaseNumbers, runOpinionReview } from '../../src/lib/opinionReview';
import { loadPostHearingStore, savePostHearingStore } from '../../src/lib/postHearingCompare';

afterEach(() => vi.unstubAllGlobals());

it('1. trusts registered numbers, not another judgment stored beside procedural documents', () => {
  const own = '（2026）示初1号', other = '（2026）示终2号';
  const selfCaseNumbers = collectSelfCaseNumbers({name:'示例'}, [{caseNumber:own}],
    [{name:other+'判决书.pdf',relPath:'0.程序文书（收）/判决书.pdf'}]);
  expect(runOpinionReview(own+'，另案'+other,{selfCaseNumbers}).blockCount).toBe(1);
});

it.each([
  ['2025年1月1日-2025年5月1日 1000元',1000],['2026-01-01 - 2026-02-01 500元',500],
  ['2025年1月1日-2025年5月1日 -1000元',-1000],['2026年5月1日 -100元',-100],
  ['货款第1期支付100元',100],['计2个月利息1000元',1000],['逾期3个月应支付500元',500],
  ['货款100元，违约金1.5倍',100],['付款100元，分2期付清',100],['100元 / 20人',100],
  ['（2026）示民初123号，诉讼费50元',50],['付款200元，2026-03到账',200],
  // ADR-005: 负 after a predicate needs a minus sign; the minus form is exact.
  ['由于退款利润为负100元',null], ['由于汇率波动净额为负500元',null], ['由于退款利润为-100元',-100],
  ['由于退款余额为负100元',null], ['由盈转为负100元',null], ['由正变负100元',null], ['由盈转为-100元',-100],
  ['诉讼费由被告一、被告二共同负100元',100], ['由甲、乙双方共同负200元',200],
  ['诉讼费由张三、李四共同负300元',300], ['由被告一和被告二共同负50元',50],
  ['港 幣100元',null], ['100元（港 幣）',null], ['紐西蘭元100元',null], ['紐西蘭幣100元',null],
  ['纽西兰元200元',null], ['新 西 兰 元100元',null], ['港 幣100元，折合人民幣90元',90],
  ['人 民 币100元',100], ['H K D 120元',null], ['1 200元',null],
  ['借方负100元',null],['贷方负200元',null],['由正转负300元',null],['借方-100元',-100],
  ['由甲方负人民币负200元',-200], ['新臺幣100元',null],['港幣100元，折合人民币50元',50],
  ['诉讼费由败诉方负100元',100], ['由张三负100元',100], ['诉讼费由示例公司负 200元',200],
  ['败诉方负人民币100元',100], ['余额负100元',null], ['自由现金流负100元',null], ['余额：负100元',-100],
  ['．50元',null], ['人民币．５０元',null], ['１，２３４．５０元',1234.5], ['0．50元',0.5],
  ['港幣100元',null], ['新加坡幣100元',null], ['人民幣８０元',80], ['100元港幣',null],
  ['港幣100元，折合人民幣90元',90], ['歐元100元',null], ['韓圓100元',null],
  ['上诉人负100元',100],['由被上诉人负100元',100],['双方分别负500元',500],['我方需负200元',200],
  ['合计.50元',null],['.50元',null],['人民币.50元',null],['0.50元',0.5],['1.005元',1.01],
  ['新加坡币100元',null],['100万新币',null],['新台幣500元',null],['澳门币500元',null],
  ['新加坡币100元，折合人民币550元',550],['货款100元，另计20（估算）',null],
  ['2024年-2025年 100元',100],['甲乙双方各负100元',100],['乙方负100元',100],
  ['币种：港币，人民币金额：500元',500],['100美元，折合700元（人民币）',700],
  ['货款50元，币种：人民币，汇率参照美元',50],['货款 1、000 元',null],
  ['货款100万另计手续费50元',null],['合同价100万，已支付50万元',null],
  ['被告应负100元',100],['原告自负500元',500],['由被告负100元',100],
  ['负100元',-100],['冲销：负100元',-100],['人民币负1,200元',-1200],
  ['100美元，折合700元人民币',700],['金额 50 元人民币，另计 10 美元',50],
  ['美元100元，人民币20元，手续费5元人民币',null],['美元100元，人民币20元，手续费5元',null],
  ['2026.1.8付100元',100],['货款 2026.01.23 合计50元',50],['订单编号123，实付100元',100],
  ['2026-01-01，100元',100],['2026/1/8付100元',100],['货款100元，违约金100（暂计）',null],
  ['违约金100 另有货款100元',null],['1..3元',null],['1,,23元',null],['1,23元，10元',null],
  ['1 000元',null],['韩币50万',null],['越南盾50万',null],['印度卢比500元',null],
  ['VND 500万',null],['币种：港币，金额：50万',null],['-1,234.56元',-1234.56],
  ['货款100元，违约金100元',null],['USD 100（折合人民币 700 元）',700],
] as const)('2–4, 11–13. keeps both amount consumers consistent for %s', (value,expected)=>{
  expect.soft(parseNormalizedAmountYuan(value)).toBe(expected);
  expect.soft(parseClaimLine(value)).toBe(expected);
});

it.each(['{broken', 'null', '{"sessionId":"wrong"}','{"unrecordedNotes":[null]}','{"speechMatches":{"x":null}}'])(
  '17. preserves invalid or foreign post-hearing records %s',raw=>{
    const setItem=vi.fn();
    vi.stubGlobal('localStorage',{getItem:()=>raw,setItem});
    const store=loadPostHearingStore('c','p','s','示例');
    expect(savePostHearingStore({...store,officialRawText:'test'})).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
  });

it('17. rejects a speech match that would crash the stale-text check',()=>{
  const raw = JSON.stringify({ officialRawText:'笔录', unrecordedNotes:[],
    speechMatches:{u:{utteranceId:'u',note:'待核',decision:'consistent'}} });
  const setItem=vi.fn();
  vi.stubGlobal('localStorage',{getItem:()=>raw,setItem});
  const store=loadPostHearingStore('c','p','s','示例');
  expect.soft(store.speechMatches).toEqual({});
  expect(savePostHearingStore(store)).toBe(false);
  expect(setItem).not.toHaveBeenCalled();
});

it.each(['2026年2月30日','2026-02-29','2024-04-31','2025-00-01','2026年13月','2025/01/00','2025-12-312'])(
  '20. does not downgrade invalid days to a valid month %s',v=>expect(extractFirstDate(v)).toBeNull());
it.each([['2024年2月29日','2024-02-29'],['2026年3月','2026-03'],['2026.12.31','2026-12-31']])(
  '20. keeps valid dates %s',(v,d)=>expect(extractFirstDate(v)?.label).toBe(d));

it('18. tracks equal-length source changes and still understands legacy sizes',()=>{
  const file={kind:'file',name:'示例.txt',relPath:'示例.txt',size:9,modifiedMs:10} as const;
  const item={key:'timeline',status:'done',content:'示例',cites:[{relPath:file.relPath,label:file.name}],
    sourceFingerprints:buildFileFingerprintMap([file])};
  expect(findStaleCitationsForDeliverable(item,[file])).toHaveLength(0);
  expect(findStaleCitationsForDeliverable({...item,sourceFingerprints:{[file.relPath]:'9'}},[file])).toHaveLength(0);
  expect(findStaleCitationsForDeliverable(item,[{...file,modifiedMs:11}])[0]?.reason).toBe('modified');
});

it.each(['2026-01-01至02-30（含）','2026-01-01至2/30 18:00','2026年12月1日至次年2月29日',
  '2026-04-01至31（含当日）','2026年12月1日至翌年2月29日','2025年2月1日至当月29日',
  '2026-01-01至02-30','2026年2月至13月','2026-04-01至31','2026-01-01至2026-02-30','2026年2月1日至2月29日','2026/1/1 — 2026/13/1',
  '2026-04-01至31日','2026-01-01-2026-02-29','2026-02-30','2026年13月','2025/02/29','2026-04-31'])('14. flags impossible generated date %s',date=>{
  const {events,cleanText}=parseTimelineResponse(JSON.stringify([{date,title:'签收'}]),[]);
  expect(events[0].date).toBe('日期待核');
  expect(cleanText).not.toContain(date);
  expect(events[0].title).toBe('签收');
});
it.each(['2026-01-01至02-28（含）','2026-01-01至2/28 18:00','2027年12月1日至次年2月29日',
  '2026年4月1日后31日内','2026年2月1日 13:00-14:00','2026年1月1日至今',
  '2026-01至2026-03','2026年2月至3月','2026-04-01至30','2024-02-01至2024-02-29','2026年2月1日至28日','2026年3月至2026年5月',
  '2026-01-01-2026-01-31','2026年3月1日后30日内','2024-02-29','2026年3月','签约次日'])('14. retains usable date %s',date=>{
  expect(parseTimelineResponse(JSON.stringify([{date,title:'签收'}]),[]).events[0].date).toBe(date);
});

it('reviews split case numbers without losing paragraph positions or trusting a foreign source',()=>{
  const no='（2026）浙01民终987654号';
  for (let i=1;i<no.length;i++) {
    const broken=no.slice(0,i)+'\r\n  '+no.slice(i);
    const review=runOpinionReview('第一段\n参照'+broken+'。\n第三段___',{selfCaseNumbers:[]});
    expect(review.findings.map(f=>[f.kind,f.lineNumber])).toEqual([['case',2],['blank',4]]);
    expect(runOpinionReview(broken,{selfCaseNumbers:[no]}).blockCount).toBe(0);
  }
});
it('checks docket numbers in filenames but keeps body placeholder checks',async()=>{
  const {reviewDeliverable}=await import('../../src/lib/opinionReview');
  const review=(sourceFile:string,detail:string)=>reviewDeliverable({
    key:'timeline',content:'签收',timelineEvents:[{date:'2026年',title:'签收',sourceFile,detail}],
  },[]);
  expect(review('合同___2026.pdf','正文').blockCount).toBe(0);
  expect(review('合同___2026.pdf','___').blockCount).toBe(1);
  expect(review('（2026）\n浙01民终987654号___判决书.pdf','正文').findings.map(f=>f.kind)).toEqual(['case']);
});

it('keeps wrapped case numbers distinct from an ordinary year heading followed by 编号',()=>{
  const result=runOpinionReview('（2026）年度报告\n证据编号：一\n参照（2026）浙01民终\n123号');
  expect(result.findings.map(f=>[f.kind,f.lineNumber])).toEqual([['case',3]]);
});
it.each(['2026年1月1日至2月30日止','2026年1月1日至次年2月29日24时','2026-01-01至02-30,含当日'])(
  'validates abbreviated range before legal date suffixes %s',date=>{
    expect(parseTimelineResponse(JSON.stringify([{date,title:'模拟'}]),[]).events[0].date).toBe('日期待核');
  });
