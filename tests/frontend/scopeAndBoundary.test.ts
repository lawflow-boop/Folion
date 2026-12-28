import { afterEach, expect, it, vi } from 'vitest';
import { loadCaseSessions, saveCaseSessions } from '../../src/lib/hearingSessions';
import { inspectAmount } from '../../src/lib/amounts';
import { runOpinionReview } from '../../src/lib/opinionReview';
import { currentTimelineRows, extractFirstDate, timelineExportRows } from '../../src/lib/timelineDate';

afterEach(() => vi.unstubAllGlobals());

it.each(['proc-1', 'proc-2', 'proc-749d509e-5f17-48d7-80f6-d3b7f831f687'])(
  'S02/S03 a case ending in %s must not inherit another transcript', proc => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {getItem:(k:string)=>data.get(k) ?? null, setItem:(k:string,v:string)=>data.set(k,v)});
    const session = {id:'s',title:'甲案专属',createdAt:'1',lines:[]};
    expect(saveCaseSessions('qa', [session], proc)).toBe(true);
    const other = 'qa_' + proc;
    const view = loadCaseSessions(other);
    expect(view[0].title).not.toBe(session.title);
    expect(saveCaseSessions(other, view)).toBe(true);
    expect(loadCaseSessions('qa',proc)).toEqual([session]);
    data.set('clearfolio_hearing_sessions_qa_legacy',JSON.stringify([session]));
    expect(loadCaseSessions('qa_legacy')).toEqual([session]);
  });


it('S06 both the original and edited line must be unique to inherit a citation', () => {
  const line = '2026年1月1日 · 签收';
  const event = {date:'2026年1月1日',title:'签收',page:3,sourceFile:'虚构.pdf'};
  const item = {key:'timeline' as const,status:'done' as const,cites:[],content:line,timelineEvents:[event]};
  const twice = line+'\n  '+line;
  for (const rows of [currentTimelineRows(item, twice),currentTimelineRows({...item,content:twice},line)]) {
    expect(rows.every(e=>!e.page && !e.sourceFile)).toBe(true);
  }
  expect(currentTimelineRows(item, '补充\n'+line)[1]).toEqual(event);
  expect(currentTimelineRows(item, twice)).toHaveLength(2);
});

it.each(['100元-（退款）','100元−。','100元- 说明','100元－，','100元(含税)-','100元+（待核）'])(
  'S01 trailing sign remains ambiguous before punctuation or notes %s', raw => {
    for (const mode of ['claim','amount'] as const) expect(inspectAmount(raw,mode).yuan).toBeNull();
  });
it.each([['100元（含税）',100],['- 100元（退款）',-100],['100元，分2期',100]] as const)(
  'S01 clear amount %s', (raw,value)=>expect(inspectAmount(raw).yuan).toBe(value));

it.each(['指导案例：123号','指导案例（第123号）','指导性案例 (第１２３号)','公报案例：第十号',
  ...['\u202a','\u2063','\ufe0f','\u2069'].map(c=>'（2099）虚01民初123'+c+'号')])(
  'S05 check displayed external label %s',raw=>{
    expect(runOpinionReview(raw).blockCount).toBe(1);
    expect(runOpinionReview('',{sourceNames:[raw]}).blockCount).toBe(1);
  });
it('S05 keeps non-citations and self references separate',()=>{
  expect(runOpinionReview(['指导案例：','123号','指导案例（待查）','（2099）虚01民初123\u2063号'],
    {selfCaseNumbers:['（2099）虚01民初123号']}).blockCount).toBe(0);
});

it.each(['30天内履行','30个工作日内履行','24小时内付款','30日内履行','15日内交付'])(
  'S04 date precision is month even before a duration %s', title=>{
    const text='2026年2月 '+title;
    expect(extractFirstDate(text)?.label).toBe('2026-02');
    expect(timelineExportRows([],text)[0]).toMatchObject({date:'2026年2月',title});
  });
it.each(['2026年1月1日、次月29日','2026年2月1日～28日～29日','2026年2月1日、3月1日～32日',
  '2026年1月1日、下个月29日','2026年2月1日、当月29日'])('S04 chained endpoints %s', date=>{
  expect(extractFirstDate(date)).toBeNull();
  expect(timelineExportRows([],date+' 开庭')[0]).toMatchObject({date:'日期待核',detail:'原日期「'+date+'」',title:'开庭'});
});
it.each(['2024年1月1日、次月29日','2026年2月1日～27日～28日','2026年2月1日、3月1日～31日',
  '2026年2月 1日','2026年2月1日（含）','2026年2月1日 9时'])('S04 valid date %s',date=>{
  expect(timelineExportRows([],date+' 开庭')[0]).toMatchObject({date,title:'开庭'});
});
it.each(['- 100元退款','（100元）退款','- 2.5万元冲销','（￥100）退款','- 1,000.00 元退款'])(
  'S06 keep accounting notation with event %s',title=>{
    for(const sep of [' ',' — ','：']) {
      const date='2026年2月1日';
      expect(timelineExportRows([],date+sep+title)[0]).toMatchObject({date,title});
    }
  });

it('S06 keeps a hyphen separator separate from a count',()=>{
  expect(timelineExportRows([], '2026年2月1日 - 3份合同签订')[0].title).toBe('3份合同签订');
});

it('S05 rejects a formatted reference at final dispatch before any write', async()=>{
  const {backend} = await import('../../src/lib/backend');
  const write = vi.spyOn(backend,'addDemoFile');
  try {
    await expect(backend.exportWordDraftToCase('qa','虚构','指导案例（第123号）')).rejects.toThrow('已暂停导出');
    expect(write).not.toHaveBeenCalled();
  } finally {
    write.mockRestore();
  }
});

it('S08. copy text acknowledges only a completed write', async()=>{
  const {copyText} = await import('../../src/lib/clipboard');
  const notify=vi.fn();
  const writeText=vi.fn();
  vi.stubGlobal('navigator',{clipboard:{writeText}});
  expect(await copyText('  ',notify,'完成')).toBe(false);
  expect(writeText).not.toHaveBeenCalled();
  const pending=Promise.withResolvers<void>();
  writeText.mockReturnValueOnce(pending.promise);
  const copying=copyText('虚构片段',notify,'完成');
  expect(notify).not.toHaveBeenCalledWith('完成');
  pending.resolve();
  expect(await copying).toBe(true);
  expect(notify).toHaveBeenLastCalledWith('完成');
  vi.stubGlobal('navigator',{});
  expect(await copyText('虚构片段',notify,'完成')).toBe(false);
  expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('复制失败'));
});
