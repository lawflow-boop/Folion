import { expect, it } from 'vitest';
import { parseClaimLine, parseNormalizedAmountYuan } from '../../src/lib/amounts';
import { checkedTimelineDate } from '../../src/lib/timelineDate';
import { runOpinionReview, reviewDeliverable } from '../../src/lib/opinionReview';
import { calculateInterest } from '../../src/lib/legalCalculators';

const allocations = [
  '被告1张三、被告2李四共同', '被告1', '被告第1人', '被告第2人王小明', '原告１王某某',
  '被告王小明', '上诉人张三', '申请人刘某', '张三、李四共同',
  '原告张某某、被告李某某共同', '被告一张三、被告二李四共同', '于某',
  '被告一张三和被告二李四连带', '张三与示例科技有限公司共同', '被告王小明、李四共同',
];
it.each(allocations)('allocation with party labels: %s', subject => {
  const text = '诉讼费由' + subject + '负100元';
  expect(parseNormalizedAmountYuan(text)).toBe(100);
  expect(parseClaimLine(text)).toBe(100);
});
it.each([
  ['馬 幣100元', null], ['100元（馬幣）', null], ['馬幣100元，折合人民幣80元', 80],
  ['負100元', -100], ['人 民 幣 負 100 元', -100], ['由于退款利润为负100元', null],
  ['由于退款利润为-100元', -100], ['由于扣款负100元', null], ['由正转负100元', null],
  ['由正转为-100元', -100], ['由被告王小明负人民币负100元', -100],
  ['由被告王小明负人民币100元',100], ['原告王某某应负100元',100], ['1 200元',null],
] as const)('currency and sign: %s', (text, value) => {
  expect(parseNormalizedAmountYuan(text)).toBe(value);
  expect(parseClaimLine(text)).toBe(value);
});

it.each(['2026-01-01至02-30止','2026年1月1日至次月30日','2026年2月1日至次月32日',
  '2026年1月1日至次月29日','2026年12月1日至次月32日','2026年1月1日至次月30日（含）',
  '2026年2月1日至29日24时','2026-01-01至02-30T09:10','2026年1月1日至下月29日',
  '2026-01-01至02-30为止','2026年1月1日至2月30（含）','2026年12月1日至次年2月29日',
])('reject invalid end date %s', text => expect(checkedTimelineDate(text)).toBe('日期待核'));
it.each(['2024年1月1日至次月29日','2026年2月1日至次月31日','2026年12月1日至次月31日',
  '2026-01-01至02-28止','2027年12月1日至次年2月29日','2026年2月1日 13:00-14:00',
  '2026年1月1日至今','2026年2月1日至3月31日','2026年2月1日后31日内',
])('retain valid date %s', text => expect(checkedTimelineDate(text)).toBe(text));

it('keeps independent fields apart while preserving wrapped dockets inside one field', () => {
  const result = (detail:string) => reviewDeliverable({
    key:'timeline', content:'合同', timelineEvents:[{date:'2026年', title:'载明租赁合同（2026）', detail}],
  }, []);
  expect(result('1号仓库已交付').blockCount).toBe(0);
  expect(result('1号仓库已交付，参照（2026）\n浙01民终123号').blockCount).toBe(1);
});
it.each(['指导案例123号','指导性案例第１２３号','公报案例第十二号','典型案例10号'])(
  'recognizes named citation across every split in %s', label => {
    for (let i=1; i<label.length; i++) {
      const text = '首段\n参照' + label.slice(0,i) + '\r\n  ' + label.slice(i) + '\n___';
      const review = runOpinionReview(text,{selfCaseNumbers:[]});
      expect(review.findings.map(f=>[f.kind,f.lineNumber])).toEqual([['case',2],['blank',4]]);
    }
  });
it('does not promote plain year and warehouse number to an external docket', () => {
  expect(runOpinionReview('合同（2026）\n1号仓库').blockCount).toBe(0);
  expect(runOpinionReview('参照指导案例\n123号及指导案例456号').blockCount).toBe(2);
  expect(runOpinionReview('',{sourceNames:['指导案例\n123号___文件.pdf']}).blockCount).toBe(1);
});

const base = {startDate:'2026-01-01',endDate:'2026-01-02',yearBasis:365 as const,multiplier:1};
it.each([
  ['custom_daily',10030,5,5.02], ['custom_daily',10029,5,5.01], ['custom_daily',10031,5,5.02],
  ['custom_daily',10,5,0.01], ['custom_daily',10030,0,0],
  ['custom_annual',10030,18.25,5.02], ['delay_double',200,0,0.04],
  ['lpr1y',18250,0,1.5],
] as const)('decimal interest %s %s at %s', (mode,principal,customRate,expected)=>{
  const r=calculateInterest({...base,principal,customRate,mode})!;
  expect(r.totalInterest).toBe(expected);
  expect(r.segments[0].interest).toBe(expected);
  expect(r.principalPlusInterest).toBeCloseTo(principal+expected,2);
});
it('rounds exact half cents consistently across hundreds of principals',()=>{
  for(let principal=10;principal<=20000;principal+=20){
    const r=calculateInterest({...base,principal,customRate:5,mode:'custom_daily'})!;
    expect(r.totalInterest).toBe(Math.floor((principal+10)/20)/100);
  }
});

it.each(['被告100元，原告50元','由被告100元另负200元','由被告100元、原告负200元'])(
  'does not drop actual second amounts %s',text=>expect(parseNormalizedAmountYuan(text)).toBeNull());

it('keeps concurrent stored sessions and pending edits separate on recovery', async () => {
  const { vi } = await import('vitest');
  const {loadCaseSessions,saveCaseSessions} = await import('../../src/lib/hearingSessions');
  const original = {id:'one',title:'原场次',createdAt:'1',lines:[]};
  const sibling = {...original,id:'two',title:'其他场次'};
  const key='clearfolio_hearing_sessions_qa-draft_proc-1';
  let raw=JSON.stringify([original,sibling]);
  let fail=true;
  vi.stubGlobal('localStorage',{
    getItem:(k:string)=>k===key?raw:null,
    setItem:(k:string,v:string)=>{if(fail)throw new Error('quota');if(k===key)raw=v},
  });
  try {
    expect(saveCaseSessions('qa-draft',[{...original,title:'本窗草稿'},sibling])).toBe(false);
    raw=JSON.stringify([{...original,title:'另窗修改'},{...sibling,title:'另窗重命名'}]);
    fail=false;
    const restored=loadCaseSessions('qa-draft');
    expect(restored.map(s=>s.title)).toEqual(['另窗修改','另窗重命名','本窗草稿（恢复草稿）']);
    expect(new Set(restored.map(s=>s.id)).size).toBe(3);
    expect(saveCaseSessions('qa-draft',restored)).toBe(true);
    expect(loadCaseSessions('qa-draft')).toEqual(restored);
  } finally {vi.unstubAllGlobals()}
});

it('does not repeatedly rescan a long unpunctuated statement for a cost bearer',()=>{
  const text = '说明'.repeat(24000) + '，由被告1张三负100元';
  const start = performance.now();
  expect(parseNormalizedAmountYuan(text)).toBe(100);
  expect(performance.now()-start).toBeLessThan(500);
});
