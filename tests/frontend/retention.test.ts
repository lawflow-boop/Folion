import { afterEach, expect, it, vi } from 'vitest';
import { readProceedings } from '../../src/lib/proceedingProfile';
import { parseSemanticReviewResponse } from '../../src/lib/opinionReview';
import { parseClaimLine, parseNormalizedAmountYuan } from '../../src/lib/amounts';

afterEach(() => vi.unstubAllGlobals());

it('keeps valid proceedings and recovers missing optional display data', () => {
  const records = [
    {id: 'first', stage: '一审', role: '原告'},
    {id: 'second', stage: '二审', role: '被上诉人', boundFolderRel: '乙'},
    {id: 'third', stage: '执行', caseNumber: '执行编号'},
  ];
  vi.stubGlobal('localStorage', {getItem: () => JSON.stringify(records)});
  expect(readProceedings('demo')).toEqual([records[0], records[1], {...records[2], role: ''}]);
});

it.each(['美元（USD）50万元','港币（HKD）50万','美元金额：50万元','50万元（美元）','泰铢50万',
  '货款10万元，违约金10万元','1,23元','1,23','1,234,56元','1.2.3元'])('excludes ambiguous or foreign amount %s', text => {
  expect(parseNormalizedAmountYuan(text)).toBeNull();
  expect(parseClaimLine(text)).toBeNull();
});
it('retains explicit RMB alongside foreign items and accepts grouped digits', () => {
  expect(parseNormalizedAmountYuan('美元（USD）50万，人民币20元')).toBe(20);
  expect(parseClaimLine('1. 货款人民币 1,200,000.50 元')).toBe(1200000.5);
  expect(parseNormalizedAmountYuan('1，200 元')).toBe(1200);
});

it.each(['本地检索结果', '不是审查结果 []', '[{}]', '[{"reason":""}]', '[null]', '[] 解析失败'])(
  'does not accept %s as a clean semantic review', raw => {
    expect(() => parseSemanticReviewResponse(raw)).toThrow();
  });

it.each(['10元，10元','10元,20元','10万，20万'])('keeps comma-separated values ambiguous %s', value => {
  expect(parseNormalizedAmountYuan(value)).toBeNull();
});

it('retains a readable session and backs up the damaged source before the first edit', async () => {
  const {loadCaseSessions,saveCaseSessions} = await import('../../src/lib/hearingSessions');
  const source = JSON.stringify([{id:'a', title:'示例', lines:[]},null]);
  const store = new Map([['clearfolio_hearing_sessions_demo_proc-1',source]]);
  vi.stubGlobal('localStorage', {getItem:(k:string)=>store.get(k)??null,
    setItem:(k:string,v:string)=>store.set(k,v)});
  const sessions = loadCaseSessions('demo');
  expect(sessions[0].title).toBe('示例');
  expect(saveCaseSessions('demo',sessions)).toBe(false);
  expect(store.size).toBe(1);
  expect(saveCaseSessions('demo',[{...sessions[0],title:'更新'}])).toBe(true);
  expect(store.size).toBe(2);
  expect([...store.values()]).toContain(source);
});
it('blocks writing a fallback over unreadable procedures', async () => {
  const {writeProceedings} = await import('../../src/lib/proceedingProfile');
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', {getItem:()=>'{', setItem});
  expect(writeProceedings('demo',[])).toBe(false);
  expect(setItem).not.toHaveBeenCalled();
});


it('retains unrelated proceedings if other IDs conflict and refuses writeback', async()=>{
  const {canSaveProceedings} = await import('../../src/lib/proceedingProfile');
  const good = {id:'first',stage:'一审',role:'原告'};
  const conflict = {id:'other',stage:'二审',role:'被上诉人'};
  vi.stubGlobal('localStorage',{getItem:()=>JSON.stringify([good,conflict,conflict])});
  expect(readProceedings('demo')).toEqual([good]);
  expect(canSaveProceedings('demo')).toBe(false);
});

it('applies a metadata edit without reversing later directory moves or replacing damaged records', async () => {
  const {applyProceedingEdit} = await import('../../src/lib/proceedingProfile');
  const original = {id:'a', stage:'一审', role:'被告', caseNumber:'原编号', boundFolderRel:'旧目录'};
  const staged = {...original, caseNumber:'新编号'};
  const sibling = {id:'b', stage:'二审', role:'上诉人'};
  const stored = [{...original, boundFolderRel:'新目录'}, sibling];
  vi.stubGlobal('localStorage', {getItem:()=>JSON.stringify(stored)});
  expect(applyProceedingEdit('test', staged, original)).toEqual([{...staged, boundFolderRel:'新目录'}, sibling]);
  vi.stubGlobal('localStorage', {getItem:()=>'{broken'});
  expect(applyProceedingEdit('test', staged, original)).toBeNull();
});
