import { roundedProduct } from './decimalInterest';
// Offline PRC Legal Calculators & Text Diff Utilities for Folion
// Strictly deterministic formulas based on current PRC statutes & judicial interpretations.

// 1. Offline LPR rate changes from 2019-08-20 — [effectiveDate, lpr1y%, lpr5y%]
export const LPR_HISTORY: [string, number, number][] = [
  ['2019-08-20', 4.25, 4.85],
  ['2019-09-20', 4.20, 4.85],
  ['2019-11-20', 4.15, 4.80],
  ['2020-02-20', 4.05, 4.75],
  ['2020-04-20', 3.85, 4.65],
  ['2021-12-20', 3.80, 4.65],
  ['2022-01-20', 3.70, 4.60],
  ['2022-05-20', 3.70, 4.45],
  ['2022-08-22', 3.65, 4.30],
  ['2023-06-20', 3.55, 4.20],
  ['2023-08-21', 3.45, 4.20],
  ['2024-02-20', 3.45, 3.95],
  ['2024-07-22', 3.35, 3.85],
  ['2024-10-21', 3.10, 3.60],
  ['2025-05-20', 3.00, 3.50],
];

export interface InterestSegment {
  start: string;
  end: string;
  days: number;
  annualRatePct: number;
  interest: number;
}

export interface InterestCalcResult {
  totalDays: number;
  totalInterest: number;
  principalPlusInterest: number;
  segments: InterestSegment[];
  formulaNote: string;
}

export function parseIsoDate(s: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith('0000')) return null;
  const d = new Date(`${s}T00:00:00`);
  return Number.isNaN(d.getTime()) || fmtDate(d) !== s ? null : d;
}

export function fmtDate(d: Date): string {
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function calendarOffset(date: Date, months: number): Date {
  const day = date.getDate();
  const result = new Date(date);
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const last = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, last));
  return result;
}

function daysBetween(a: Date, b: Date): number {
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86400000));
}

function toFen(value: number) {
  const fen = roundedProduct([value, 100], 1, 0);
  return Number.isSafeInteger(fen) && fen / 100 === value ? fen : NaN;
}

function addMoney(a: number, b: number) {
  const total = toFen(a) + toFen(b);
  return toFen(total / 100) === total ? total / 100 : NaN;
}

export function calculateInterest(opts: {
  principal: number;
  startDate: string;
  endDate: string;
  mode: 'lpr1y' | 'lpr5y' | 'custom_annual' | 'custom_daily' | 'delay_double';
  multiplier: number; // e.g., 1, 1.5, 4 for LPR
  customRate: number; // annual % or daily ‰ (万分之几 -> e.g. 5 means 0.05%/day)
  yearBasis: 360 | 365;
}): InterestCalcResult | null {
  const d0 = parseIsoDate(opts.startDate);
  const d1 = parseIsoDate(opts.endDate);
  if (!d0 || !d1 || d1 <= d0 || !Number.isFinite(toFen(opts.principal)) || opts.principal <= 0) {
    return null;
  }

  if (opts.yearBasis !== 365 && opts.yearBasis !== 360) return null;
  if (opts.mode.startsWith('custom_') && (!Number.isFinite(opts.customRate) || opts.customRate < 0)) return null;
  if (opts.mode.startsWith('lpr') && (!Number.isFinite(opts.multiplier) || opts.multiplier <= 0)) return null;
  const totalDays = daysBetween(d0, d1);
  const segments: InterestSegment[] = [];

  if (opts.mode === 'delay_double') {
    // 迟延履行期间加倍部分债务利息：日万分之1.75（《民诉法》第264条及最高法解释）
    const interest = roundedProduct([opts.principal, 1.75, totalDays], 10000);
    if (!Number.isFinite(addMoney(opts.principal, interest))) return null;
    segments.push({
      start: opts.startDate,
      end: opts.endDate,
      days: totalDays,
      annualRatePct: +(0.000175 * opts.yearBasis * 100).toFixed(4),
      interest,
    });
    return {
      totalDays,
      totalInterest: interest,
      principalPlusInterest: addMoney(opts.principal, interest),
      segments,
      formulaNote: `按日万分之1.75（迟延履行加倍利息）计 ${totalDays} 天，年化按 ${opts.yearBasis} 天折算`,
    };
  }

  if (opts.mode === 'custom_daily') {
    // customRate = 万分之几（例如填 5 代表日万分之五）
    const dailyRate = opts.customRate / 10000;
    const interest = roundedProduct([opts.principal, opts.customRate, totalDays], 10000);
    if (!Number.isFinite(addMoney(opts.principal, interest))) return null;
    segments.push({
      start: opts.startDate,
      end: opts.endDate,
      days: totalDays,
      annualRatePct: +(dailyRate * opts.yearBasis * 100).toFixed(4),
      interest,
    });
    return {
      totalDays,
      totalInterest: interest,
      principalPlusInterest: addMoney(opts.principal, interest),
      segments,
      formulaNote: `按每日万分之${opts.customRate}计 ${totalDays} 天，年化按 ${opts.yearBasis} 天折算`,
    };
  }

  if (opts.mode === 'custom_annual') {
    const interest = roundedProduct([opts.principal, opts.customRate, totalDays], 100 * opts.yearBasis);
    if (!Number.isFinite(addMoney(opts.principal, interest))) return null;
    segments.push({
      start: opts.startDate,
      end: opts.endDate,
      days: totalDays,
      annualRatePct: opts.customRate,
      interest,
    });
    return {
      totalDays,
      totalInterest: interest,
      principalPlusInterest: addMoney(opts.principal, interest),
      segments,
      formulaNote: `按年利率 ${opts.customRate}%（${opts.yearBasis}天/年）计 ${totalDays} 天`,
    };
  }

  // Segmented LPR calculation (1-year or 5-year)
  if (opts.startDate < LPR_HISTORY[0][0]) return null;
  const colIdx = opts.mode === 'lpr5y' ? 2 : 1;
  const mult = opts.multiplier > 0 ? opts.multiplier : 1;

  // Build split points inside [d0, d1]
  const changeDates = LPR_HISTORY.filter((row, i) => i > 0 && row[colIdx] !== LPR_HISTORY[i - 1][colIdx]).map(([ds]) => parseIsoDate(ds)!).filter(
    (cd) => cd > d0 && cd < d1
  );
  const points = [d0, ...changeDates, d1];

  let totalInterest = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const segStart = points[i];
    const segEnd = points[i + 1];
    const days = daysBetween(segStart, segEnd);
    if (days <= 0) continue;
    const segStartStr = fmtDate(segStart);
    let baseRate = LPR_HISTORY[0][colIdx];
    for (const row of LPR_HISTORY) {
      if (row[0] <= segStartStr) baseRate = row[colIdx];
      else break;
    }
    const effAnnualPct = Number((baseRate * mult).toPrecision(15));
    const segInt = roundedProduct([opts.principal, baseRate, mult, days], 100 * opts.yearBasis);
    totalInterest = addMoney(totalInterest, segInt);
    if (!Number.isFinite(addMoney(opts.principal, totalInterest))) return null;
    segments.push({
      start: fmtDate(segStart),
      end: fmtDate(segEnd),
      days,
      annualRatePct: effAnnualPct,
      interest: segInt,
    });
  }

  const lastRate = LPR_HISTORY[LPR_HISTORY.length - 1][0];
  const assumption = opts.endDate > lastRate
    ? `。离线表最后一条记录为 ${lastRate}，此后沿用该利率，请核对实际期间的利率变动` : '';
  return {
    totalDays,
    totalInterest,
    principalPlusInterest: addMoney(opts.principal, totalInterest),
    segments,
    formulaNote: `按全国银行间同业拆借中心${opts.mode === 'lpr5y' ? '5年期以上' : '1年期'} LPR × ${mult} 倍分段计息（${opts.yearBasis}天/年）${assumption}`,
  };
}

// 2. PRC Litigation / Preservation / Enforcement Fee Calculator (《诉讼费用交纳办法》)
export interface CourtFeeResult {
  acceptanceFee: number; // 一审/二审受理费
  halfFee: number; // 简易程序/调解/撤诉减半
  preservationFee: number; // 财产保全申请费（5000元封顶）
  enforcementFee: number; // 执行申请费
  formulaDetail: string;
}

export function calculateCourtFees(amountYuan: number): CourtFeeResult {
  const a = Math.max(0, amountYuan);
  // Convert the proportional part to integer fen before adding the flat
  // adjustment. All existing schedule rates are exact multiples of 1/1000.
  const fee = (perThousand: number, offset: number) =>
    (roundedProduct([a, perThousand], 10, 0) + offset * 100) / 100;

  // 财产案件受理费（《诉讼费用交纳办法》第十三条第一项）
  let acc = 0;
  if (a <= 10_000) {
    acc = 50;
  } else if (a <= 100_000) {
    acc = fee(25, -200);
  } else if (a <= 200_000) {
    acc = fee(20, 300);
  } else if (a <= 500_000) {
    acc = fee(15, 1_300);
  } else if (a <= 1_000_000) {
    acc = fee(10, 3_800);
  } else if (a <= 2_000_000) {
    acc = fee(9, 4_800);
  } else if (a <= 5_000_000) {
    acc = fee(8, 6_800);
  } else if (a <= 10_000_000) {
    acc = fee(7, 11_800);
  } else if (a <= 20_000_000) {
    acc = fee(6, 21_800);
  } else {
    acc = fee(5, 41_800);
  }

  // 财产保全申请费（第十四条第二项，最高不超过5000元）
  let pres = 0;
  if (a <= 0) {
    pres = 0;
  } else if (a <= 1_000) {
    pres = 30;
  } else if (a <= 100_000) {
    pres = fee(10, 20);
  } else {
    pres = Math.min(5_000, fee(5, 520));
  }

  // 执行申请费（第十四条第一项）
  let enf = 0;
  if (a <= 0) {
    enf = 0;
  } else if (a <= 10_000) {
    enf = 50;
  } else if (a <= 500_000) {
    enf = fee(15, -100);
  } else if (a <= 5_000_000) {
    enf = fee(10, 2_400);
  } else if (a <= 10_000_000) {
    enf = fee(5, 27_400);
  } else {
    enf = fee(1, 67_400);
  }

  return {
    acceptanceFee: acc,
    halfFee: roundedProduct([acc], 2),
    preservationFee: pres,
    enforcementFee: enf,
    formulaDetail: '依据国务院《诉讼费用交纳办法》第13条、第14条标准费率测算',
  };
}

// 3. RMB Uppercase Chinese Amount Converter (财务规范大写)
export function amountToChineseUppercase(amount: number): string {
  if (!Number.isFinite(amount)) return '';
  if (amount === 0) return '人民币零元整';
  const negative = amount < 0;
  const n = Math.abs(amount);
  if (n >= 1e12) return '金额超出万亿范围';

  const digits = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
  const radices = ['', '拾', '佰', '仟'];
  const bigRadices = ['', '万', '亿'];

  const [mantissa, exponent] = String(n).split('e');
  const totalFen = Math.round(Number(`${mantissa}e${Number(exponent ?? 0) + 2}`));
  if (totalFen === 0) return '人民币零元整';
  if (totalFen >= 1e14) return '金额超出万亿范围';
  const intPart = Math.floor(totalFen / 100);
  const decPart = totalFen % 100;
  const jiao = Math.floor(decPart / 10);
  const fen = decPart % 10;

  let out = '';
  if (intPart > 0) {
    const intStr = String(intPart);
    let zeroCount = 0;
    for (let i = 0; i < intStr.length; i++) {
      const p = intStr.length - 1 - i;
      const d = Number(intStr[i]);
      const quotient = Math.floor(p / 4);
      const modulus = p % 4;
      if (d === 0) {
        zeroCount++;
      } else {
        if (zeroCount > 0) out += digits[0];
        zeroCount = 0;
        out += digits[d] + radices[modulus];
      }
      if (modulus === 0 && zeroCount < 4) {
        out += bigRadices[quotient];
        zeroCount = 0;
      }
    }
    out += '元';
  }

  if (decPart === 0) {
    out += '整';
  } else {
    if (jiao > 0) {
      out += digits[jiao] + '角';
    } else if (intPart > 0) {
      out += '零';
    }
    if (fen > 0) {
      out += digits[fen] + '分';
    }
  }

  return `${negative ? '负' : ''}人民币${out}`;
}

// 4. Lightweight LCS Word/Char Legal Text Diff
export interface DiffChunk {
  kind: 'equal' | 'del' | 'ins';
  text: string;
}

function diffTokensLcs(ta: string[], tb: string[]): DiffChunk[] {
  const m = ta.length;
  const n = tb.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (ta[i] === tb[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }
  const chunks: DiffChunk[] = [];
  const push = (kind: DiffChunk['kind'], text: string) => {
    if (!text) return;
    if (chunks.length > 0 && chunks[chunks.length - 1].kind === kind) {
      chunks[chunks.length - 1].text += text;
    } else {
      chunks.push({ kind, text });
    }
  };
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (ta[i] === tb[j]) {
      push('equal', ta[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push('del', ta[i]);
      i++;
    } else {
      push('ins', tb[j]);
      j++;
    }
  }
  while (i < m) push('del', ta[i++]);
  while (j < n) push('ins', tb[j++]);
  return chunks;
}

/** Two-stage paragraph-first + windowed-token legal text diff (#16):
 *  NEVER silently truncates long documents; detects trailing negation changes after 1,200+ chars! */
export function diffLegalText(a: string, b: string): DiffChunk[] {
  // Keep a changed digit precise and never split a name or symbol into
  // UTF-16 halves. Use full graphemes where the runtime supports them.
  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', {granularity:'grapheme'}) : null;
  const tok = (s: string) => segmenter
    ? Array.from(segmenter.segment(s), part => part.segment) : Array.from(s);
  const mergePush = (out: DiffChunk[], kind: DiffChunk['kind'], text: string) => {
    if (!text) return;
    if (out.length > 0 && out[out.length - 1].kind === kind) {
      out[out.length - 1].text += text;
    } else {
      out.push({ kind, text });
    }
  };

  const diffSingleUnit = (ua: string, ub: string): DiffChunk[] => {
    if (ua === ub) return ua ? [{ kind: 'equal', text: ua }] : [];
    const ta = tok(ua);
    const tb = tok(ub);
    let pref = 0;
    while (pref < ta.length && pref < tb.length && ta[pref] === tb[pref]) pref++;
    let suff = 0;
    while (
      suff < ta.length - pref &&
      suff < tb.length - pref &&
      ta[ta.length - 1 - suff] === tb[tb.length - 1 - suff]
    ) {
      suff++;
    }
    const out: DiffChunk[] = [];
    if (pref > 0) mergePush(out, 'equal', ta.slice(0, pref).join(''));
    const midA = ta.slice(pref, ta.length - suff);
    const midB = tb.slice(pref, tb.length - suff);
    const WINDOW = 1200;
    if (midA.length <= WINDOW && midB.length <= WINDOW) {
      for (const c of diffTokensLcs(midA, midB)) mergePush(out, c.kind, c.text);
    } else {
      let ia = 0;
      let ib = 0;
      while (ia < midA.length || ib < midB.length) {
        const wa = midA.slice(ia, ia + WINDOW);
        const wb = midB.slice(ib, ib + WINDOW);
        for (const c of diffTokensLcs(wa, wb)) mergePush(out, c.kind, c.text);
        ia += WINDOW;
        ib += WINDOW;
      }
    }
    if (suff > 0) mergePush(out, 'equal', ta.slice(ta.length - suff).join(''));
    return out;
  };

  const splitLines = (s: string) => s.match(/[^\n]*\n|[^\n]+/g) || [];
  const la = splitLines(a);
  const lb = splitLines(b);
  if (la.length <= 1 && lb.length <= 1) {
    return diffSingleUnit(a, b);
  }
  // Fall back to bounded token windows before allocating a quadratic line matrix.
  if (Math.max(la.length, lb.length) > 8192 || la.length * lb.length > 1_440_000) {
    return diffSingleUnit(a, b);
  }
  const lineDiff = diffTokensLcs(la, lb);
  const result: DiffChunk[] = [];
  for (let idx = 0; idx < lineDiff.length; idx++) {
    const cur = lineDiff[idx];
    const next = lineDiff[idx + 1];
    if (cur.kind === 'del' && next && next.kind === 'ins') {
      for (const c of diffSingleUnit(cur.text, next.text)) mergePush(result, c.kind, c.text);
      idx++;
    } else {
      mergePush(result, cur.kind, cur.text);
    }
  }
  return result;
}
