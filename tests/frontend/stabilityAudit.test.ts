import calendar from '../stability/calendar.json';
import { describe, it, expect } from 'vitest';
import { parseNormalizedAmountYuan, parseClaimLine, inspectAmount } from '../../src/lib/amounts';
import { checkedTimelineDate, extractFirstDate } from '../../src/lib/timelineDate';

describe('费用承担、财务指标和第二笔金额', () => {
  it.each([
    '被告王某等3人共同负100元', '被告第2人负100元', '原告周某负100元', '原告（反诉被告）李某某负100元',
    '本案诉讼费被告王某负100元', '诉讼费由原告（反诉被告）张三负100元', '原告示例科技有限公司负100元',
  ])('保留承担金额 %s', raw => {
    expect(parseNormalizedAmountYuan(raw)).toBe(100);
    expect(parseClaimLine(raw)).toBe(100);
  });
  // ADR-005: a real name without 由 or 应 is review unless the case record names it.
  it.each([
    ['原告（反诉被告）张三负100元','张三'], ['原告张三（反诉被告）负100元','张三'],
    ['被告第2人（反诉原告）王小明负100元','王小明'], ['本案诉讼费被告张三负100元','张三'],
  ])('实名承担只认案件当事人 %s', (raw, name) => {
    expect(parseNormalizedAmountYuan(raw)).toBeNull();
    expect(inspectAmount(raw, 'claim', [name]).yuan).toBe(100);
  });
  it.each(['被告周转金', '原告其他应收款', '原告资金', '被告现金', '原告本金', '被告预收款',
    '被告（反诉原告）周转金', '原告持有现金'])('财务数值 %s', field => {
    expect(parseNormalizedAmountYuan(field+'负100元')).toBeNull();
    expect(inspectAmount(field+'负100元').reason).toMatch(/负号/);
    expect(parseNormalizedAmountYuan(field+'-100元')).toBe(-100);
    expect(parseClaimLine(field+'－100元')).toBe(-100);
  });
  it.each(['被告100 元另应负20元','原告100 万元应负20元','被告100 元余额负20元',
    '原告100元应负20元','原告100.50 元应负20元','被告100 万元等3人共同负20元'])('不能吞掉第一笔 %s', raw => {
    expect(parseNormalizedAmountYuan(raw)).toBeNull();
    expect(parseClaimLine(raw)).toBeNull();
  });
  it('案件当事人名单优先于词义', () => {
    expect(inspectAmount('被告周转金负100元','amount',['周转金']).yuan).toBe(100);
    expect(inspectAmount('被告周转金负100元','amount').status).toBe('review');
  });
});
describe('时间轴的日期、时间和期限边界', () => {
  it.each(['23:50至00:10','1时至0时','２３：５９：５９—００：００：００','23时至次日0时',
    '10时至下午5时','24:00','起30日内','至30个工作日','（含）10时至2月28日','24小时内',
    '10:00:00至次月31日','上午9时至2月28日24时'])('合法 %s', tail => {
    const raw='2026年2月1日'+tail;
    expect(checkedTimelineDate(raw)).toBe(raw);
    expect(extractFirstDate(raw)?.label).toBe('2026-02-01');
  });
  it.each(['10时至25时','10:00-26:30','10:00 至 24:30',' 24:00:01','23:50至00:10:60',
    '23时至次日25时','（含）10时至2月30日','10:00:00至2月30日','上午9时至4月31日',
    '10时至28日25时','至2月28日 24时01分','至2026年2月28日 23时59分60秒'])('待核 %s', tail => {
    const raw='2026年2月1日'+tail;
    expect(checkedTimelineDate(raw)).toBe('日期待核');
    expect(extractFirstDate(raw)).toBeNull();
  });
});

it.each([...calendar.valid, ...calendar.invalid])('界面和 Word 共用日期样本 %s', raw => {
  expect(checkedTimelineDate(raw)).toBe(calendar.valid.includes(raw) ? raw : '日期待核');
});

it.each([
  ['被告100 人民币另应负20元',null], ['原告100圆另应负20元',null],
  ['被告100 另应负20元',null], ['被告1应负20元',20], ['被告第2人应负20元',20],
  ['诉讼费被上诉人王某负100元',100], ['诉讼费由原告张有为负100元',100],
  ['原告张有为负100元',null], ['原告利润为负100元',null], ['原告利润为-100元',-100],
  ['被告第1人和原告第2人共同负100元',100], ['被告第1人余额负100元',null],
  ['被告周转金负100元',null], ['诉讼费由被告王金负100元',100],
  ['原告欧阳利润负100元',null], ['被告张余额负100元',null], ['原告周现金负100元',null],
] as const)('recheck. distinguish party numbers from monetary units %s',(raw,expected)=>{
  expect(parseNormalizedAmountYuan(raw)).toBe(expected);
  expect(parseClaimLine(raw)).toBe(expected);
});

it.each(['12.50元到账','100 元收款','3份合同签订','1,000元到账','30日内付款'])('recheck. date followed by %s',title=>{
  expect(extractFirstDate('2026年2月1日 — '+title)?.label).toBe('2026-02-01');
});

it.each(['100元到账','12.50元到账','3份合同签订','1,000元到账'])('recheck. preserve month and time before %s',title=>{
  expect(extractFirstDate('2026年3月 '+title)?.label).toBe('2026-03');
  expect(extractFirstDate('2026年3月1日9时 '+title)?.label).toBe('2026-03-01');
});
