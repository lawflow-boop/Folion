import { afterEach, expect, it, vi } from 'vitest';
import { calculateInterest } from '../../src/lib/legalCalculators';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()});

const interest={principal:10000,mode:'custom_daily' as const,yearBasis:365 as const,customRate:1,multiplier:1};
it.each(['2026-02-29','2026-02-30','2026-04-31','1900-02-29','2028-02-30'])(
  'S01 reject rolled-over start and end dates %s',bad=>{
    expect(calculateInterest({...interest,startDate:bad,endDate:'2030-01-01'})).toBeNull();
    expect(calculateInterest({...interest,startDate:'1899-01-01',endDate:bad})).toBeNull();
  });
it.each(['2000-02-29','2028-02-29','2026-04-30'])('S01 valid month end %s',startDate=>{
  expect(calculateInterest({...interest,startDate,endDate:'2030-01-01'})).not.toBeNull();
});
const exported={fileName:'案情.docx',relPath:'文书/案情.docx',absPath:'/旧案/文书/案情.docx',exportedAt:'今天'};
it('S06 a new export does not invalidate an edit, but changed attachments do',async()=>{
  const {sameResult}=await import('../../src/lib/outputIntegrity');
  const start={key:'overview' as const,status:'done' as const,cites:[],content:'旧文',updatedAt:'08:15:00'};
  expect(sameResult(start,{...start,exportedFiles:[exported]})).toBe(true);
  expect(sameResult(start,{...start,content:'改文'})).toBe(false);
  expect(sameResult(start,{...start,timelineEvents:[{date:'2026年1月',title:'签订',detail:'虚构'}]})).toBe(false);
});
it('S08 calendar folds UTF-8 without splitting code points and escapes a literal backslash',async()=>{
  const {deadlineCalendar}=await import('../../src/lib/deadlineCalendar');
  const title='虚构程序'.repeat(30);
  const raw=deadlineCalendar('测试',[
    {id:'one',title,dueDate:'2028-02-29',note:'甲\\乙\r\n正文'},
    {id:'two',title:'复核',dueDate:'2028-03-01'}
  ],new Date('2026-12-27T01:02:03Z'));
  expect(raw.split('\r\n').every(line=>new TextEncoder().encode(line).length<=75)).toBe(true);
  const text=raw.replace(/\r\n /g,'');
  expect(text).toContain(title);
  expect(text).toContain('DESCRIPTION:甲\\\\乙\\n正文');
  expect(text.match(/DTSTAMP:20261227T010203Z/g)).toHaveLength(2);
  expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(2);
});
