import {describe,expect,it} from 'vitest';
import {planHearingAlert,compareExcerpt} from '../../src/lib/hearingAlerts';
import type {Utterance} from '../../src/lib/hearingSessions';

const side={ourRole:'我方为原告',ourParty:'模拟甲方',opposingParty:'模拟乙方'};
const said=(text:string, diff:Partial<Utterance>={}):Utterance=>({
  id:'t', text, role:'opposing', speaker:'模拟乙方：', clusterId:'test-b',time:'09:50:00', ...diff,
});

describe('local hearing prompts',()=>{
  const paid=said('我们已经收到30万元货款。');
  const denied=said('我方没有收到三十万元货款。');
  it('requires an attributed turn and a single matching amount for a possible discrepancy',()=>{
    expect(planHearingAlert(paid,[denied],side)?.title).toContain('可能有变化');
    for (const previous of [said('我方没有收到130万元。'),said('我方没有收到30万美元。'),
      said('我方没有收到30万元，只收到13万元。'),{...denied,clusterId:'unbound-1'},
      {...denied,reviewReason:'否定词待核'},{...denied,shortSpeechPending:true}]) {
      expect(planHearingAlert(paid,[previous],side)?.title).not.toContain('可能有变化');
    }
    expect(planHearingAlert(said('没有收到300,000元。'),[paid],side)?.title).toContain('可能有变化');
  });
  it('does not send provisional, conditional or unattributed speech for analysis',()=>{
    for (const line of [{...paid,reviewReason:'金额不一致'},{...paid,shortSpeechPending:true},
      {...paid,role:'other' as const,speaker:'身份待核：'},said('假如我方已经收到30万元。'),
      said('请问你是否收到该笔货款？'),said('据说收到30万元。')]) {
      expect(planHearingAlert(line,[],side)).toBeNull();
    }
  });
  it('distinguishes local index leads from findings',()=>{
    const plan=planHearingAlert(paid,[],side)!;
    expect(compareExcerpt(plan,paid,[denied.text]).title).toContain('案卷');
    expect(compareExcerpt(plan,paid,['没有收到130万元。'])).toEqual(plan);
    expect(compareExcerpt(plan,paid,['是否收到30万元？'])).toEqual(plan);
    expect(compareExcerpt(plan,paid,['我方没有支付30万元。'])).toEqual(plan);
  });
  it('only flags an unanswered question at a hearing checkpoint',()=>{
    const judge={role:'judge' as const,speaker:'审判长：'};
    const asked=said('请原告说明款项性质。',judge);
    const finish=said('双方还有补充吗？',judge);
    expect(planHearingAlert(finish,[asked],side)?.title).toContain('遗漏');
    expect(planHearingAlert(finish,[asked,said('这是货款。',{role:'ours'})],side)?.title).not.toContain('遗漏');
    expect(planHearingAlert(said('请被告说明款项性质。',judge),[],side)).toBeNull();
  });
});

it('pins the two statements and the exact excerpt requiring review', () => {
  const first=said('我方2026年3月15日收到30万元。',{id:'first',time:'09:10:00'});
  const now=said('我方2026年3月18日收到30万元。',{id:'second',time:'09:12:00'});
  const result=planHearingAlert(now,[first],side);
  expect(result?.previous).toEqual({id:first.id,time:first.time,text:first.text});
  expect(result?.title).toContain('日期');
  for(const text of ['收到了30万元。','我方2026年2月30日收到30万元。','我方2025年1月2日收到130万元。',
     '我方2026年3月15日和2026年3月16日收到30万元。','如果2026年3月4日收到30万元。']){
    expect(planHearingAlert(now,[{...first,text}],side)?.previous).toBeUndefined();
  }
  expect(planHearingAlert(now,[{...first,clusterId:'other'}],side)?.previous).toBeUndefined();
  const plan=planHearingAlert(now,[],side)!;
  expect(compareExcerpt(plan,now,['未收到130万元','未收到30万元']).comparedSource).toBe(1);
  expect(compareExcerpt(plan,now,['被告称没有收到30万元'])).toBe(plan);
});
