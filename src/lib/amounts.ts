import { signContext, type SignContext } from './amountContext';
// An amount field must resolve to one RMB value. Prose can contain several
// amounts, but its excerpts must never be used to rescue an invalid field.
const scales: Record<string, number> = { 亿:1e8, 千万:1e7, 百万:1e6, 十万:1e5, 万:1e4, 千:1e3, 百:100 };
const foreignNames = '美元|美金|港元|港圆|港币|日元|日币|欧元|英镑|澳元|澳币|加元|加币|新加坡元|新加坡币|新币|新台币|台币|澳门币|日圆|韩圆|泰铢|韩元|韩币|越南盾|卢比|卢布|瑞士法郎|新西兰元|新西兰币|纽西兰元|纽西兰币|澳门元|马币|林吉特|比索|印尼盾|USD|HKD|EUR|JPY|GBP|AUD|CAD|SGD|TWD|THB|KRW|VND|INR|IDR|MYR|PHP|RUB|CHF|NZD|MOP'.split('|');
const foreign = new RegExp([...foreignNames, '[$＄€£₩₫₹]'].join('|'), 'i');
// Collapse OCR spacing only inside known currency names, never between digits.
const currencyToken = new RegExp([...foreignNames, '人民币', 'RMB', 'CNY']
  .sort((a, b) => b.length - a.length).map(name => [...name].join('\\s*')).join('|'), 'gi');
const beforeForeign = new RegExp('(?:' + foreign.source + ')' +
  String.raw`(?:\s*[（(]\s*[A-Z]{3}\s*[）)])?[\s）)]*(?:金额|币种)?\s*[:：]?\s*$`, 'i');
const afterForeign = new RegExp(String.raw`^\s*[（(]?\s*(?:` + foreign.source + ')', 'i');
const token = /([+负-]?)\s*(人民币|RMB|CNY|￥|¥)?\s*([+负-]?)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(千万|百万|十万|亿|万|千|百)?(元)?/gi;
type Amount = {yuan:number; raw:string};
type Decision = { reason?: string; evidence?: SignContext; digitStart?: number;
  digitEnd?: number; scale?: number; cents?: number; currency?: 'CNY' };
type Mode = 'prose' | 'claim' | 'amount';

// Remove date ranges as one token. A '-' between dates is never a debit.
const calendar = String.raw`(?:19|20)\d{2}(?:年(?:\s*\d{1,2}月(?:\s*\d{1,2}日)?)?|[./-]\d{1,2}[./-]\d{1,2}(?!\d)|[-/]\d{1,2}(?![\d./-]))`;
const dateSpan = new RegExp(`(?<!\\d)${calendar}(?:\\s*[-至到—–~～]\\s*${calendar})?`, 'g');

// Normalize just the monetary alphabet. Broad compatibility folding would
// turn circled item numbers or superscripts into amounts.
const currencyChars: Record<string,string> = {
  幣:'币', 圓:'圆', 歐:'欧', 韓:'韩', 臺:'台', 鎊:'镑', 門:'门', 盧:'卢', 銖:'铢', 紐:'纽', 蘭:'兰', 馬:'马', 負:'负', 萬:'万', 億:'亿', 訴:'诉', 請:'请', 執:'执', 連:'连', 帶:'带', 與:'与',
};
function cleanField(text: string, decision: Decision, names: readonly string[]) {
  const mask = (raw: string) => ' '.repeat(raw.length);
  return text.replace(/[０-９Ａ-Ｚａ-ｚ．，＋－]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[幣圓歐韓臺鎊門盧銖紐蘭馬負萬億訴請執連帶與]/g, c => currencyChars[c])
    .replace(currencyToken, name => name.replace(/\s/g, '').padEnd(name.length))
    .replace(/−/g, '-')
    // Parenthesized list numbers count only before a textual description.
    // A bare accounting figure or a second numeric token is not a list label.
    .replace(/^\s*(?:（\d{1,3}）|\(\d{1,3}\))\s*(?=(?!元|万|千|亿|百)\p{Script=Han})/u, mask)
    .replace(dateSpan, mask)
    .replace(/[（(]\d{4}[)）][\u3400-\u9fff\d]{1,24}\d+号/g, mask)
    .replace(/(?:订单编号|订单号|流水号|凭证号|合同编号|发票号码|发票号)\s*[:：]?\s*[A-Za-z0-9_.-]+/g, mask)
    .replace(/(?:^|(?<=[，,；;。！？\n负]))([^，,；;。！？\n负]*)负(?=\s*(?:人民币|RMB|CNY|[￥¥+\d-]))/gi,
      (raw, clause: string) => {
        const evidence = signContext(clause, names);
        decision.evidence = evidence;
        if (evidence === 'ambiguous') decision.reason = '“负”字含义不明确：负数请写负号（如 -100元），承担费用请写“应负”';
        const masked = clause.replace(/(原告|被告|上诉人|申请人|执行人|第三人)\s*第?\s*\d+(?!\d|\s*(?:[.,元圆万亿千百%％另￥¥]|人民币|RMB|CNY))/gi,
          part => part.replace(/\d/g, ' '))
          .replace(/等\d+人(?=(?:共同|连带|各自|分别)?$)/, mask);
        return evidence === 'ambiguous' ? raw : masked + (evidence === 'allocation' ? ' ' : '负');
      });
}

function scan(text: string, mode: Mode, decision: Decision = {}, names: readonly string[] = []): Amount[] {
  const cleaned = cleanField(text, decision, names);
  if (decision.reason) return [];
  const field = cleaned.trim();
  if (!field || /(?:^|[^\d])\.\d/.test(field) || /\d(?:\s+|[.,]\s+|\s+[.,]\s*)\d/.test(field)) return [];
  for (const [group] of field.matchAll(/\d+(?:[.,]+\d+)+/g)) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(group)) return [];
  }
  const amounts: Amount[] = [];
  const mixed = foreign.test(field);
  for (const m of field.matchAll(token)) {
    const [raw, sign, prefix, second, digits, scale, yuan] = m;
    const before = field.slice(0, m.index);
    const rest = field.slice(m.index! + raw.length);
    if (beforeForeign.test(before) || afterForeign.test(rest)) continue;
    if (sign && second) return [];
    // A matched pair around the whole unsigned amount may denote a debit.
    // Match against the token boundaries, not arbitrary notes on the line.
    const suffix = rest.replace(/^(?:\s*[（(][^（）()\n]*[）)])*\s*/, '');
    // In narrative cells a plus can join two separately labelled amounts.
    // A single-value field still rejects the whole expression.
    const addition = mode === 'prose' && /^\+[^，,。；;\n+\-（）()]*?(?:人民币|RMB|CNY|￥|¥)?\s*\d[\d,.]*\s*(?:千万|百万|十万|亿|万|千|百|元)/i.test(suffix);
    if ((!sign && !second && /[（(]\s*$/.test(before) && /^\s*[）)]/.test(rest)) ||
        (/^[+-]/.test(suffix) && !addition)) {
      decision.reason = '金额符号不明确，请在数字前写明正负号';
      return [];
    }
    const explicitRmb = prefix || /(?:人民币|RMB|CNY)\s*金额\s*[:：]?\s*$/i.test(before) ||
      /^\s*(?:[（(]\s*|,?\s*币种\s*[:：]?\s*)?(?:人民币|RMB|CNY)/i.test(rest);
    const bare = !yuan && !scale && !explicitRmb;
    if (bare && /^\s*(?:%|％|号|页|笔|项|份|件|天|年|个月|月|日|次|期|倍|人|周|小时|季度)/.test(rest)) continue;
    if (!yuan && scale && /^\p{L}/u.test(rest) && !/^(?:整|人民币)/.test(rest)) {
      if (mode !== 'prose') return [];
      continue;
    }
    // A second unlabelled number can be a separate amount. Never pick one
    // silently, especially if a currency heading applies to the whole line.
    const claimTail = mode === 'claim' && !rest && (/^\s/.test(raw) || /[\s:：]$/.test(before));
    if ((mixed && !explicitRmb) || (bare && raw.trim() !== field && !claimTail)) {
      if (mode !== 'prose') return [];
      continue;
    }
    // Shift the decimal as text before rounding, so 1.005 rounds to 1.01.
    const [whole, fraction = ''] = digits.replaceAll(',', '').split('.');
    const places = 2 + Math.log10(scales[scale] || 1);
    const cents = Number(whole + fraction.padEnd(places, '0').slice(0, places)) +
      (Number(fraction[places]) >= 5 ? 1 : 0);
    if (!Number.isSafeInteger(cents) || Math.round(cents / 100 * 100) !== cents) {
      decision.reason = '金额超出可精确表示范围';
      return [];
    }
    const negative = /[-负]/.test(sign || second);
    const start = cleaned.length - cleaned.trimStart().length + m.index! + raw.indexOf(digits);
    Object.assign(decision, { digitStart:start, digitEnd:start+digits.length, currency:'CNY',
      scale:scales[scale] || 1, cents:negative && cents ? -cents : cents });

    amounts.push({yuan: decision.cents! / 100, raw:raw.trim()});
  }
  return amounts;
}

export function extractAllNormalizedAmountsYuan(text: string) {
  return scan(text, 'prose');
}

export function inspectAmount(raw: string, mode: 'amount' | 'claim' = 'amount', names: readonly string[] = []) {
  const line = mode === 'claim' ? raw.replace(/^\s*\d+(?:[、)）]|\.(?![.\d]))\s*(?=[^\d\s])/, s=>' '.repeat(s.length)) : raw;
  const detail: Decision = {};
  const values = scan(line, mode, detail, names);
  if (values.length === 1) return {raw, ...detail, status:'accepted' as const, yuan:values[0].yuan};
  const reason = detail.reason || (values.length > 1 ? '含多笔金额，请拆分' :
    foreign.test(cleanField(line, {}, names)) ? '币种不明确或非人民币' : '数字格式错误或缺少明确金额');
  return {raw, status:'review' as const, yuan:null, reason};
}

export function parseNormalizedAmountYuan(text: string): number | null {
  return inspectAmount(text).yuan;
}

export function parseClaimLine(text: string): number | null {
  return inspectAmount(text, 'claim').yuan;
}

// A calculator field accepts a complete, positive RMB number, never an
// excerpt of prose. Validate precision after the unit conversion.
export function parseFeeAmount(raw: string): number | null {
  const text = raw.trim().replace(/[０-９．，]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const match = /^(?:人民币|[¥￥])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?)\s*([万亿]?)元?$/.exec(text);
  if (!match) return null;
  const [, digits, fraction = '', unit] = match;
  const places = unit === '亿' ? 10 : unit === '万' ? 6 : 2;
  if (/[1-9]/.test(fraction.slice(places))) return null;
  const amount = parseNormalizedAmountYuan(digits + unit + '元');
  return amount !== null && amount > 0 ? amount : null;
}

// Accumulate in fen. Check the round trip at the existing numeric UI boundary.
export function sumInYuan(values: readonly number[]): number | null {
  const cents = values.reduce((sum, n) => sum + BigInt(Math.round(n * 100)), 0n);
  const total = Number(cents);
  return Number.isSafeInteger(total) && Math.round(total / 100 * 100) === total ? total / 100 : null;
}
