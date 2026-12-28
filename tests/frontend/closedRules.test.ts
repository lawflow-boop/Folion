import { expect, it } from 'vitest';
import { inspectAmount } from '../../src/lib/amounts';

// ADR-005 invariant. Rounds of vocabulary patches kept flipping the sign of
// "主体＋X＋负100元". These checks generate X instead of listing samples, so a
// future vocabulary rule cannot pass by covering only the known inputs.
const han = '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处府';
// Party numbers (原告九) and the syntactic markers of ADR-005 are excluded.
const markers = /^[一二三四五六七八九十]|[应需须各共同连带自行由:：]|分别|人民币|RMB|CNY|[￥¥]|[某]|公司|银行|事务所|合伙企业|方$/;
let seed = 20261227;
const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const word = (min: number, max: number) => Array.from({ length: min + Math.floor(next() * (max - min + 1)) },
  () => han[Math.floor(next() * han.length)]).join('');
const samples: string[] = [];
while (samples.length < 400) {
  const prefix = ['', '原告', '被告', '上诉人', '被申请人', '第三人', '原告（反诉被告）'][Math.floor(next() * 7)];
  const middle = word(1, 6);
  if (markers.test(middle)) continue;
  samples.push(prefix + middle);
}

it('closed sign rule: free text before 负 never yields a negative amount', () => {
  const flipped = samples.filter(left => {
    const r = inspectAmount(left + '负100元');
    return r.status === 'accepted' && r.yuan < 0;
  });
  expect(flipped).toEqual([]);
});

it('closed sign rule: free text after a party role is review, not a guess', () => {
  const guessed = samples.filter(left => /^(?:原告|被告|上诉人|被申请人|第三人)/.test(left)).filter(left => {
    const r = inspectAmount(left + '负100元');
    return r.status === 'accepted';
  });
  expect(guessed).toEqual([]);
});

it('closed sign rule: an explicit minus sign is exact whatever precedes it', () => {
  for (const left of samples) {
    expect(inspectAmount(left + '-100元').yuan, left).toBe(-100);
    expect(inspectAmount(left + '应负100元').yuan, left).toBe(100);
  }
});

it('case party fields may list several parties with role prefixes', () => {
  const parties = ['原告：张三（反诉被告）', '被告李四、王五及赵六'];
  for (const name of ['张三', '李四', '王五', '赵六']) {
    expect(inspectAmount(`被告${name}负100元`, 'claim', parties).yuan, name).toBe(100);
  }
  expect(inspectAmount('被告钱七负100元', 'claim', parties).status).toBe('review');
});

import calendar from '../stability/calendar.json';
import { checkedTimelineDate, extractFirstDate, parseTimelineProse, timelineExportRows } from '../../src/lib/timelineDate';

it.each([...calendar.valid, ...calendar.invalid])('prose fallback uses the interface checker %s', date => {
  const rows = parseTimelineProse(date + ' 虚构签收');
  expect(rows).toHaveLength(1);
  expect(rows[0].date).toBe(calendar.valid.includes(date) ? date : '日期待核');
  expect(rows[0].title).toBe('虚构签收');
  if (!calendar.valid.includes(date)) expect(rows[0].detail).toContain(date);
});

it.each(['12.50元到账', '1,000元到账', '3份合同签订', '100 元收款', '30日内付款', '2026年度工作安排',
  '2人签字', '3.5万元到账', '50%首付款', '9时后付款', '-100元退款', '-1,000.50元冲销'])('prose fallback keeps the title %s', title => {
  for (const date of ['2026年2月1日', '2026年3月', '2026年3月1日9时']) {
    for (const sep of [' — ', ' ', '：']) {
      const rows = parseTimelineProse('1. ' + date + sep + title);
      expect([rows[0]?.date, rows[0]?.title], date + sep + title).toEqual([date, title]);
    }
  }
});

it.each(['2026年2月1日、2月30日', '2026年2月1日及4月31日', '2026年2月1日签约，3月32日交付',
  '2026年2月1日、2月29日', '二〇二六年二月三十日', '二〇二六年十三月'])('sweep rejects every impossible month-day %s', raw => {
  expect(checkedTimelineDate(raw)).toBe('日期待核');
  expect(extractFirstDate(raw)).toBeNull();
});

it.each([['2026年2月1日、2月28日', '2026-02-01'], ['2027年1月1日至次年2月29日', '2027-01-01'],
  ['二〇二六年二月二十八日', '2026-02-28'], ['二〇二六年十二月三十一日', '2026-12-31'],
  ['二〇二六年三月', '2026-03'], ['2026年2月1日起30日内付款', '2026-02-01']] as const)('sweep keeps %s', (raw, label) => {
  expect(checkedTimelineDate(raw)).toBe(raw);
  expect(extractFirstDate(raw)?.label).toBe(label);
});

it('Word rows carry the interface decision and the original date', () => {
  const rows = timelineExportRows([{ date: '2026年2月30日', title: '虚构', detail: '说明' },
    { date: '2026年2月1日、2月28日', title: '虚构', detail: '' }], '');
  expect(rows.map(r => [r.date, r.detail, r.dateChecked])).toEqual([
    ['日期待核', '原日期「2026年2月30日」 说明', true], ['2026年2月1日、2月28日', '', true]]);
  expect(timelineExportRows([], '2026年2月1日 — -100元退款').map(r => [r.date, r.title, r.dateChecked]))
    .toEqual([['2026年2月1日', '-100元退款', true]]);
  expect(timelineExportRows([], '2026年2月5日、2月30日 补充约定\n2026年2月6日 约定2月30日前交付').map(r => [r.date, r.title]))
    .toEqual([['日期待核', '补充约定'], ['日期待核', '约定2月30日前交付']]);
  expect(timelineExportRows([], '2026年2月5日、2月28日 两次交付').map(r => [r.date, r.title]))
    .toEqual([['2026年2月5日、2月28日', '两次交付']]);
});

it('closed date rule: an impossible month-day anywhere in a list is caught', () => {
  const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  for (let month = 1; month <= 12; month++) {
    const bad = days[month - 1] + 1;
    for (const join of ['、', '及', '，', ' 和 ']) {
      const raw = `2026年1月5日${join}${month}月${bad}日`;
      expect(checkedTimelineDate(raw), raw).toBe('日期待核');
      expect(checkedTimelineDate(`2026年1月5日${join}${month}月${bad - 1}日`)).not.toBe('日期待核');
    }
  }
});
