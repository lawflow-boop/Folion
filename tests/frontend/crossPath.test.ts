import { expect, it, vi } from 'vitest';
import { inspectAmount } from '../../src/lib/amounts';
import { runOpinionReview } from '../../src/lib/opinionReview';
import { parseTimelineResponse } from '../../src/lib/structuredDeliverables';
import { checkedTimelineDate, timelineExportRows } from '../../src/lib/timelineDate';
import { loadCaseSessions, persistTranscript } from '../../src/lib/hearingSessions';

it.each(['（100元）', '(1,200.50元)', '(￥100)', '人民币(100元)', '金额：100元-', '100.50－'])(
  'S01 do not silently credit ambiguous accounting notation %s', raw => {
    for (const mode of ['amount','claim'] as const) {
      expect(inspectAmount(raw, mode)).toMatchObject({status:'review', yuan:null});
    }
  });

it.each([['（1）货款100元',100], ['100元（含税）',100], ['(-100元)',-100],
  ['（－１００元）',-100], ['（1）应负-100元',-100]] as const)('S01 explicit %s', (raw, expected) => {
  expect(inspectAmount(raw).yuan).toBe(expected);
});

it.each(['王和明','赵与安','陈及川','钱和平'])('S01 respect full registered names %s', name => {
  const names = ['被告：' + name + '、孙某'];
  expect(inspectAmount('被告'+name+'负100元','claim',names).yuan).toBe(100);
  expect(inspectAmount('被告'+name.slice(0,2)+'负100元','claim',names).yuan).toBeNull();
});

it.each(['2026年2月1日、29日','2026年2月1日及二月三十日','2026年2月1日、2月28日25时',
  '2026年1月1日、2月1日、29日','2026年1月1日及4月1日、31日','2026年2月1日、２９日',
  '二〇二六年二月一日、二十九日','2026年2月1日、28日24点半','2026年2月1日至28日、29日'])(
  'S04 chained calendar check %s', date => {
    expect(checkedTimelineDate(date)).toBe('日期待核');
    expect(timelineExportRows([], date+' 开庭')[0]).toMatchObject({date:'日期待核',detail:'原日期「'+date+'」',title:'开庭'});
  });

it.each(['2024年2月1日、29日','2026年2月1日、2月28日23时','2026年2月28日、3月1日、31日',
  '二〇二六年二月二十八日','二〇二六年二月一日及二月二十八日','２０２６年２月１日、２８日'])(
  'S04 valid Chinese and abbreviated lists %s', date => {
    expect(checkedTimelineDate(date)).toBe(date);
    expect(timelineExportRows([], date+' 开庭')[0]).toMatchObject({date, title:'开庭'});
  });

it.each(['起诉','起草合同','止付','1.25万到账','12.50 圆退款','3.25万元到账','30日内履行','-100元退款'])(
  'S06 preserve event boundary %s', title => {
    const date = '2026年3月1日';
    expect(timelineExportRows([], date+' '+title)[0]).toMatchObject({date, title});
  });


it('S06 mixed prose preserves Chinese dates, signed amounts and undated text', () => {
  const rows = timelineExportRows([], '2026年2月1日 起诉\n二〇二六年二月三十日 签收\n补交原件\n2026年3月1日 -100元退款');
  expect(rows.map(r => [r.date,r.title])).toEqual([['2026年2月1日','起诉'],['日期待核','签收'],
    ['日期待核','补交原件'],['2026年3月1日','-100元退款']]);
  expect(rows[1].detail).toBe('原日期「二〇二六年二月三十日」');
});

it.each(['（2099）**虚01**民初123号','指导**案例**123号','指导\u200b案例123号',
  '（2099）`虚01`民初123号','（2099）虚01民初\u0007123号','（2099）\n**虚01**民初123号'])(
  'S05 check visible text after rendering %s', text => {
    expect(runOpinionReview(text).blockCount).toBe(1);
    expect(runOpinionReview('', {sourceNames:[text]}).blockCount).toBe(1);
  });

it('S05 formatted self reference, separate fields, and original line number', () => {
  const text = '普通段落\n（2099）**虚01**民初123号';
  expect(runOpinionReview(text, {selfCaseNumbers:['（2099）虚01民初123号']}).blockCount).toBe(0);
  expect(runOpinionReview(['指导**案**','例123号']).blockCount).toBe(0);
  expect(runOpinionReview(text).findings[0]?.lineNumber).toBe(2);
});

it('S03 retrying a stale conflicting transcript keeps exactly one recovery copy', () => {
  const source = {id:'s',title:'场次',createdAt:'1',lines:[{id:'u',text:'原话',role:'ours' as const,speaker:'甲',time:'1'}]};
  let raw = JSON.stringify([source]);
  vi.stubGlobal('localStorage',{getItem:()=>raw,setItem:(_:string,v:string)=>{raw=v;}});
  try {
    const current = loadCaseSessions('qa-retry-conflict');
    raw = raw.replace('原话','远端');
    for (const text of ['本地','本地','另一次修改']) {
      persistTranscript({caseId:'qa-retry-conflict',sessionId:'s',apply:lines=>lines.map(l=>({...l,text}))},current);
    }
    expect(loadCaseSessions('qa-retry-conflict').map(s=>s.lines[0].text)).toEqual(['远端','本地','另一次修改']);
  } finally {vi.unstubAllGlobals()}
});

it('S06 manual changes keep unmodified citations and unrelated decimals', async () => {
  const { currentTimelineRows } = await import('../../src/lib/timelineDate');
  const original = {date:'2026年1月1日', title:'签收', detail:'快递', sourceFile:'虚构回执.pdf', page:3};
  const content='2026年1月1日 · 签收 · 快递';
  const item = {key:'timeline' as const, status:'done' as const, content, cites:[],timelineEvents:[original]};
  const edited = content+'\n1.25万元到账\n2026年2月1日 申请执行';
  const rows = currentTimelineRows(item, edited);
  expect(rows[0]).toEqual(original);
  expect(rows[1].title).toBe('1.25万元到账');
  expect(rows[2].sourceFile).toBeUndefined();
  expect(currentTimelineRows({...item, editedByUser:true, aiOriginalContent:content, content:edited})).toEqual(rows);
  expect(currentTimelineRows(item, content)).toEqual([original]);
});

it('S05 actual Word dispatch refuses a formatted external reference', async () => {
  const {backend}=await import('../../src/lib/backend');
  vi.stubGlobal('localStorage',{getItem:()=>null});
  const add=vi.spyOn(backend,'addDemoFile').mockReturnValue({path:'qa/file'} as never);
  try {
    await expect(backend.exportWordDraftToCase('qa','示例','参照（2099）**虚01**民初123号')).rejects.toThrow('已暂停导出');
    expect(add).not.toHaveBeenCalled();
  } finally {vi.restoreAllMocks(); vi.unstubAllGlobals()}
});
