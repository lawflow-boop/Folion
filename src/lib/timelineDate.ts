import type { DeliverableItem, DeliverableTimelineItem } from '../types';

// Judgments write dates in Chinese numerals. Convert only a complete
// calendar component so item numbers and amounts are never touched.
const hanDigit: Record<string, number> = { '〇':0, '零':0, '○':0, 'Ｏ':0, '一':1, '二':2, '三':3, '四':4, '五':5, '六':6, '七':7, '八':8, '九':9 };
function hanNumber(text: string) {
  if (!text.includes('十')) return Number([...text].map(c => hanDigit[c]).join(''));
  const [tens, ones] = text.split('十');
  return (tens ? hanDigit[tens] : 1) * 10 + (ones ? hanDigit[ones] : 0);
}
const hanDate = /[〇零○Ｏ一二三四五六七八九]{4}(?=\s*年)|[一二三四五六七八九十]{1,3}(?=\s*[月日号])/g;

function normalizeWidth(raw: string) {
  return raw.replace(/[０-９．－／]/g, digit => String.fromCharCode(digit.charCodeAt(0)-0xfee0));
}

// Chinese numerals change length in both directions (十, 二十一). Map
// boundaries back to the original instead of slicing it at folded offsets.
function normalizeDate(raw: string, offsets?: number[]) {
  let shift = 0;
  return normalizeWidth(raw.trim()).replace(hanDate, (digits: string, index: number) => {
    const number = String(hanNumber(digits));
    if (offsets) {
      const start = index + shift;
      shift += number.length - digits.length;
      offsets[start + number.length] = shift;
    }
    return number;
  });
}

// A following monetary amount or count belongs to the event, even when
// a numeric day or minute would also be grammatically possible.
const numericTitle = /\d[\d,.]*\s*(?:[百千万亿][元圆]?|元|圆|人民币|%|％|份|人|笔|件|年度|个?(?:工作日|自然日|交易日|星期|小时|天|周)|个月|日\s*(?:内|以内|之内))/;
const startsTitle = new RegExp('^' + numericTitle.source);
const calendarDate = new RegExp(String.raw`(?:^|[^\d])((?:20|19)\d{2})\s*[年.\-/]\s*(\d+)(?:\s*[月.\-/]\s*(?!${numericTitle.source})(\d+))?`);
const clock = new RegExp(String.raw`^(?:(?:次日|翌日)\s*)?(?:(?:凌晨|上午|下午|晚上|中午|早上|傍晚)\s*)?(\d+)\s*` +
  String.raw`(?:[:：]\s*(\d+)(?:\s*[:：]\s*(\d+))?|(?:时|点)(?!间)(?:\s*(?:(半)|(?!${numericTitle.source})(\d+)(?:\s*分(?:\s*(\d+)\s*秒)?)?))?)`);

// Consume only a clock at an endpoint, never the number in a duration.
// Keep the cursor after seconds so a following abbreviated date is checked.
function endpointTail(tail: string) {
  const annotations = /^(?:\s*[（(][^（）()\n]*[）)])*\s*/;
  const value = tail.replace(annotations, '');
  const time = value.match(clock);
  if (!time) return { rest: value, clock: false };
  const hour = +time[1], minute = time[4] ? 30 : Number(time[2] || time[5] || 0), second = Number(time[3] || time[6] || 0);
  if (time.slice(1).some(part => part && part.length > 2)) return null;
  if (hour > 24 || minute > 59 || second > 59 || (hour === 24 && (minute || second))) return null;
  return { rest: value.slice(time[0].length).replace(annotations, ''), clock: true };
}

export function checkedTimelineDate(raw: string, contextYear?: string): string {
  const text = normalizeDate(raw);
  // Validate every endpoint, including abbreviated ranges such as
  // 2026年2月1日至28日. Preserve relative labels such as 签约次日.
  for (const m of text.matchAll(new RegExp(calendarDate.source, 'g'))) {
    const [, year, month, day] = m;
    if (!calendarParts(year, month, day)) return '日期待核';
    const start = endpointTail(text.slice(m.index! + m[0].length).replace(/^\s*[日号月]?/, ''));
    if (!start) return '日期待核';
    const rest = start.rest.match(/^起?\s*[-至到—–~～]\s*(.*)/)?.[1];
    if (!rest || /^(?:19|20)\d{2}/.test(rest)) continue;
    // A dash may separate a date from a numeric title, not another day.
    if (startsTitle.test(rest)) continue;
    const endTime = endpointTail(rest);
    if (!endTime) return '日期待核';
    if (endTime.clock) continue;
    // Durations have their own units. A bare day or an explicit month/day
    // remains a calendar endpoint, even with a trailing time or annotation.
    if (/^\d+\s*(?:个?\s*(?:工作日|自然日|交易日|星期|小时|天|周)|个月|日\s*(?:后|内|以前|之后))/.test(rest)) continue;
    // Resolve relative calendar units before validating the day. Do not
    // require a complete list of annotations that can follow the endpoint.
    const relative = rest.match(/^(次年|翌年|当年|同年|次月|下个?月|翌月|当月|同月)\s*/)?.[1];
    const endpoint = rest.slice(relative?.length ?? 0).trimStart();
    let y = Number(year) + Number(relative === '次年' || relative === '翌年');
    let mth = Number(month);
    if (relative && ['次月','下月','下个月','翌月'].includes(relative) && ++mth === 13) {
      mth = 1;
      y++;
    }
    const end = endpoint.match(/^(?:(\d+)\s*[月./-]\s*)?(\d+)(?!\d)\s*([月日号])?/);
    if (!end) continue;
    const [, endMonth, number, unit] = end;
    const isMonth = unit === '月' || (!day && !endMonth && !unit && !relative?.endsWith('月'));
    const endDate = isMonth ? calendarParts(String(y), number) :
      calendarParts(String(y), endMonth || String(mth), number);
    if (!endDate || !endpointTail(endpoint.slice(end[0].length))) return '日期待核';
  }
  if (!everyMonthDayExists(text, contextYear)) return '日期待核';
  return raw.trim() || '日期待核';
}

// Walk the calendar in order. A short day inherits the most recent
// month, including a new month introduced in the middle of a list.
// Without a year, allow Feb 29 unless an explicit year rules it out.
function everyMonthDayExists(text: string, contextYear = '2028') {
  let year = Number(contextYear);
  let month = 0;
  const parts = /(?<!\d)((?:19|20)\d{2})\s*[年./-]\s*(\d+)|(次年|翌年|下个?月|次月|翌月|当月|同月|当年|同年)\s*(?:(\d+)\s*[日号])?|(?<![\d个./-])(\d+)\s*月\s*(\d+)\s*[日号]|[、及和至到，,～~—–-]\s*(\d+)\s*[日号](?!\s*(?:内|后|以前|以后|以内|之后|之内))/g;
  for (const m of text.matchAll(parts)) {
    if (m[1]) {
      year = +m[1];
      month = +m[2];
      continue; // Complete dates are checked above.
    }
    const [, , , relative, relativeDay, explicitMonth, day, shortDay] = m;
    if (relative === '次年' || relative === '翌年') year++;
    if (relative && /^(次月|下个?月|翌月)$/.test(relative) && month && ++month > 12) {
      month = 1;
      year++;
    }
    if (explicitMonth) month = +explicitMonth;
    const candidate = day || relativeDay || shortDay;
    if (!candidate || (!month && !explicitMonth)) continue;
    if (!calendarParts(String(year), explicitMonth || String(month), candidate) ||
        !endpointTail(text.slice(m.index! + m[0].length))) return false;
  }
  return true;
}

export function extractFirstDate(text: string): { sort: string; label: string } | null {
  if (!text || checkedTimelineDate(text) === '日期待核') return null;
  const m = normalizeDate(text).match(calendarDate);
  return m ? calendarParts(m[1], m[2], m[3]) : null;
}

// Prose fallback for a timeline that has no structured rows. The date column
// takes a canonical date followed only by date tokens: clocks, annotations,
// relative words, range separators and endpoints. A number that is not one
// of these, including a signed amount, starts the event text unchanged.
const canonical = /(?:19|20)\d{2}\s*年\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号](?!\s*(?:内|后|以内|之内|之后)))?|(?:19|20)\d{2}[-./]\d{1,2}[-./]\d{1,2}(?!\d)/y;
const dateTokens = [
  /\s*[（(](?!\s*[+\-−]?\s*(?:[￥¥]|人民币|\d[\d,.]*\s*[亿万千百元圆]))[^（）()\n]{1,8}[）)]/y,
  /\s*(?:次日|翌日|当日|次月|翌月|下个?月|当月|同月|次年|翌年|当年|同年)/y,
  /\s*(?:凌晨|上午|下午|晚上|中午|早上|傍晚)?\s*\d{1,2}\s*(?:[:：]\s*\d{1,2}(?:\s*[:：]\s*\d{1,2})?|[时点](?!间)(?:\s*(?:半|\d{1,2}\s*分(?:\s*\d{1,2}\s*秒)?))?)(?![\d.,]|\s*(?:[百千万亿]?元|%|％|份|人|笔|件|[后内前]|以[前后内]|之[前后内]))/y,
  /\s*(?:(?:19|20)\d{2}\s*[年./-]\s*)?\d{1,2}\s*[月./-]\s*\d{1,2}(?:\s*[日号](?!\s*(?:内|后|以内|之内|之后))|(?![\d.,]|\s*(?:[日号百千万亿元圆]|人民币|%|％|份|人|笔|件)))/y,
  /\s*\d{1,2}\s*[日号](?!\s*(?:内|后|以内|之内|之后))/y,
  /\s*\d{1,2}\s*月(?!\s*(?:内|后|以内|之内|之后))/y,
  /\s*[起止](?=$|\s|[至到、，。；：:—–~～-])/y,
];
// A separator counts only when a date token follows it.
const separator = /\s*(?:至|到|~|～|—|–|-|、|及|和)/y;

function datePrefixLength(line: string): number {
  canonical.lastIndex = 0;
  if (!canonical.exec(line)) return 0;
  let at = canonical.lastIndex;
  const take = (pattern: RegExp, from: number) => {
    pattern.lastIndex = from;
    return pattern.exec(line) ? pattern.lastIndex : -1;
  };
  for (;;) {
    let next = -1;
    for (const token of dateTokens) if ((next = take(token, at)) > at) break;
    if (next > at) { at = next; continue; }
    const sep = take(separator, at);
    if (sep < 0) break;
    let after = -1;
    for (const token of dateTokens.slice(1)) if ((after = take(token, sep)) > sep) break;
    if (after <= sep) break;
    at = after;
  }
  return at;
}

export function parseTimelineProse(content: string): { date: string; title: string; detail: string }[] {
  const rows: { date: string; title: string; detail: string }[] = [];
  for (const raw of content.split('\n')) {
    let line = raw.trim().replace(/^[#>\s]+/, '').replace(/\*\*/g, '');
    if (!/^(?:19|20)\d{2}[.．]\d/.test(line)) line = line.replace(/^(?:•\s*|[-*]\s+|[\d一二三四五六七八九十]+[、.．)）]\s*)/, '');
    if (!raw.trim()) continue;
    const offsets: number[] = [];
    const foldedEnd = datePrefixLength(normalizeDate(line, offsets));
    let boundary = Math.min(foldedEnd, offsets.length - 1);
    while (boundary > 0 && offsets[boundary] === undefined) boundary--;
    const end = foldedEnd - (offsets[boundary] ?? 0);
    if (!end) {
      rows.push({date:'日期待核', title:raw.trim(), detail:''});
      continue;
    }
    const date = line.slice(0, end).trim();
    // Keep a spaced minus before money, but drop the separator before prose or a count.
    const rest = line.slice(end).replace(/^(?:[\s：:—–|｜·]+|-(?=\s)(?!\s*(?:[￥¥]|人民币|[0-9０-９][0-9０-９,.，．]*\s*[万亿千百元圆])))+/, '').trim();
    if (!rest) {
      rows.push({date:'日期待核', title:raw.trim(), detail:''});
      continue;
    }
    // The event text may name another date; an impossible one flags the row.
    const valid = checkedTimelineDate(date) !== '日期待核' && checkedTimelineDate(line) !== '日期待核';
    const long = rest.length > 50;
    rows.push({
      date: valid ? date : '日期待核',
      title: long ? rest.slice(0, 50) + '…' : rest,
      detail: [valid ? '' : `原日期「${date}」`, long ? rest : ''].filter(Boolean).join(' '),
    });
  }
  return rows;
}

function calendarParts(year: string, month: string, day?: string) {
  if (month.length > 2 || +month < 1 || +month > 12) return null;
  const ym = year + '-' + month.padStart(2, '0');
  if (!day) return { sort: ym + '-01', label: ym };
  const lastDay = new Date(Date.UTC(+year, +month, 0)).getUTCDate();
  if (day.length > 2 || +day < 1 || +day > lastDay) return null;
  const label = ym + '-' + day.padStart(2, '0');
  return { sort: label, label };
}

// Rechecking a saved or merged event is idempotent. The date context
// travels to other fields, but they never concatenate into a new date.
export function checkedTimelineEvent(event: DeliverableTimelineItem): DeliverableTimelineItem {
  const original = (event.date || '').trim();
  const year = normalizeDate(original).match(calendarDate)?.[1];
  const rejected = checkedTimelineDate(original) === '日期待核' ||
    [event.title, event.detail].some(field => field?.trim() && checkedTimelineDate(field, year) === '日期待核');
  if (!rejected) return {...event, date:original};
  const detail = original && original !== '日期待核'
    ? `原日期「${original}」 ${event.detail || ''}`.trim() : event.detail;
  return {...event, date:'日期待核', detail};
}

export function timelineSummaryLine(event: DeliverableTimelineItem) {
  const detail = event.date === '日期待核' ? event.detail?.replace(/^原日期「[^」]*」\s*/, '') : event.detail;
  return [event.date, event.title, detail].filter(Boolean).join(' · ');
}

// The stored AI nodes belong to the original text. Keep them available
// for Restore, but never render them over a manual replacement.
export function currentTimelineRows(item?: DeliverableItem, draft?: string) {
  if (!item || item.key !== 'timeline') return [];
  const text = draft ?? item.content;
  const original = item.aiOriginalContent ?? (item.editedByUser ? undefined : item.content);
  if (text === original && item.timelineEvents?.length) return item.timelineEvents;
  if (!item.timelineEvents?.length || !original) return parseTimelineProse(text);
  // Retain a source only on an unchanged, uniquely identifiable summary
  // line. Never attach a previous source by position after an edit.
  const bySummary = new Map<string, DeliverableTimelineItem | null>();
  const lineCounts = (body: string) => {
    const lines = new Map<string, number>();
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      lines.set(line, (lines.get(line) ?? 0) + 1);
    }
    return lines;
  };
  const initial = lineCounts(original);
  const edited = lineCounts(text);
  for (const event of item.timelineEvents) {
    const line = timelineSummaryLine(event);
    if (initial.get(line) === 1 && edited.get(line) === 1) {
      bySummary.set(line, bySummary.has(line) ? null : event);
    }
  }
  return text.split('\n').flatMap(line => {
    const unchanged = bySummary.get(line.trim());
    return unchanged ? [unchanged] : parseTimelineProse(line);
  });
}

export type CheckedTimelineRow = DeliverableTimelineItem & { dateChecked: true };

export function timelineExportRows(events: readonly DeliverableTimelineItem[] | undefined,
  content: string): CheckedTimelineRow[] {
  const rows = events?.length ? events : parseTimelineProse(content);
  return rows.map(event => ({ ...checkedTimelineEvent(event), dateChecked: true }));
}
