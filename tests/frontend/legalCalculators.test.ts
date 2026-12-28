import { describe, expect, it } from 'vitest';
import {
  amountToChineseUppercase,
  calculateCourtFees,
  calculateInterest,
  diffLegalText,
} from '../../src/lib/legalCalculators';

describe('legalCalculators', () => {
  describe('calculateInterest', () => {
    it('calculates segmented 1-year LPR across rate change boundaries', () => {
      // Spans 2024-07-22 (3.35%) -> 2024-10-21 (3.10%) -> 2025-05-20 (3.00%)
      const res = calculateInterest({
        principal: 1_000_000,
        startDate: '2024-08-01',
        endDate: '2025-06-01',
        mode: 'lpr1y',
        multiplier: 1.5,
        customRate: 0,
        yearBasis: 365,
      });
      expect(res).not.toBeNull();
      expect(res!.segments.length).toBe(3);
      expect(res!.segments[0].annualRatePct).toBeCloseTo(3.35 * 1.5, 4);
      expect(res!.segments[1].annualRatePct).toBeCloseTo(3.1 * 1.5, 4);
      expect(res!.segments[2].annualRatePct).toBeCloseTo(3.0 * 1.5, 4);
      const sumDays = res!.segments.reduce((acc, s) => acc + s.days, 0);
      expect(sumDays).toBe(res!.totalDays);
      expect(res!.principalPlusInterest).toBeCloseTo(1_000_000 + res!.totalInterest, 2);
    });

    it('calculates statutory delay double interest at 0.0175% per day', () => {
      const res = calculateInterest({
        principal: 100_000,
        startDate: '2025-01-01',
        endDate: '2025-01-11',
        mode: 'delay_double',
        multiplier: 1,
        customRate: 0,
        yearBasis: 365,
      });
      expect(res).not.toBeNull();
      expect(res!.totalDays).toBe(10);
      expect(res!.totalInterest).toBe(175);
      expect(res!.principalPlusInterest).toBe(100_175);
    });

    it('calculates custom daily rate (万分之五)', () => {
      const res = calculateInterest({
        principal: 200_000,
        startDate: '2025-03-01',
        endDate: '2025-03-31',
        mode: 'custom_daily',
        multiplier: 1,
        customRate: 5,
        yearBasis: 365,
      });
      expect(res).not.toBeNull();
      expect(res!.totalDays).toBe(30);
      expect(res!.totalInterest).toBe(3000);
    });

    it('returns null on invalid date range or non-positive principal', () => {
      expect(
        calculateInterest({
          principal: 0,
          startDate: '2025-01-01',
          endDate: '2025-02-01',
          mode: 'lpr1y',
          multiplier: 1,
          customRate: 0,
          yearBasis: 365,
        })
      ).toBeNull();
      expect(
        calculateInterest({
          principal: 10000,
          startDate: '2025-02-01',
          endDate: '2025-01-01',
          mode: 'lpr1y',
          multiplier: 1,
          customRate: 0,
          yearBasis: 365,
        })
      ).toBeNull();
    });
  });

  describe('calculateCourtFees', () => {
    it('matches PRC 《诉讼费用交纳办法》 brackets and 5,000 yuan preservation cap', () => {
      const low = calculateCourtFees(8_000);
      expect(low.acceptanceFee).toBe(50);
      expect(low.halfFee).toBe(25);
      expect(low.preservationFee).toBe(100);
      expect(low.enforcementFee).toBe(50);

      const mid = calculateCourtFees(1_000_000);
      expect(mid.acceptanceFee).toBe(13_800);
      expect(mid.halfFee).toBe(6_900);
      expect(mid.preservationFee).toBe(5_000); // capped at 5000
      expect(mid.enforcementFee).toBe(12_400);

      const high = calculateCourtFees(10_000_000);
      expect(high.acceptanceFee).toBe(81_800);
      expect(high.preservationFee).toBe(5_000);
    });
  });

  describe('amountToChineseUppercase', () => {
    it('formats zero, integers, decimals, and negative numbers accurately', () => {
      expect(amountToChineseUppercase(0)).toBe('人民币零元整');
      expect(amountToChineseUppercase(100_000)).toBe('人民币壹拾万元整');
      expect(amountToChineseUppercase(123456.78)).toBe('人民币壹拾贰万叁仟肆佰伍拾陆元柒角捌分');
      expect(amountToChineseUppercase(1000.05)).toBe('人民币壹仟元零伍分');
      expect(amountToChineseUppercase(-50.5)).toBe('负人民币伍拾元伍角');
    });
  });

  describe('diffLegalText', () => {
    it('detects trailing negation edits in long legal texts > 1200 chars without truncation', () => {
      const filler = '甲乙双方应当严格履行本合同项下的全部交付与付款义务。'.repeat(70); // > 1600 chars
      const a = `${filler}乙方承担连带保证责任。`;
      const b = `${filler}乙方不承担连带保证责任。`;
      const chunks = diffLegalText(a, b);
      const inserted = chunks.filter((c) => c.kind === 'ins').map((c) => c.text).join('');
      const deleted = chunks.filter((c) => c.kind === 'del').map((c) => c.text).join('');
      expect(inserted).toBe('不');
      expect(deleted).toBe('');
    });
  });
});

describe('review3 interest output', () => {
  const base = { principal: 10000, mode: 'delay_double' as const, yearBasis: 360 as const,
    startDate:'2026-01-01', endDate:'2026-01-02', multiplier:1, customRate:0 };
  it('uses the chosen basis for annualizing a fixed daily rate', () => {
    const daily = calculateInterest(base)!;
    expect(daily.segments[0].annualRatePct).toBe(6.3);
    expect(daily.totalInterest).toBe(1.75);
    expect(calculateInterest({...base,yearBasis:365})!.segments[0].annualRatePct).toBe(6.3875);
  });
  it('rejects sub-fen principal and unsafe results without reducing interest-rate precision', () => {
    expect(calculateInterest({...base,principal:0.004})).toBeNull();
    expect(calculateInterest({...base,principal:0.29})).not.toBeNull();
    expect(calculateInterest({...base,mode:'custom_annual',customRate:1e308})).toBeNull();
  });
  it('marks extrapolation past the last offline rate in copied details', () => {
    const result = calculateInterest({...base,mode:'lpr1y',endDate:'2099-01-01'})!;
    expect(result.formulaNote).toContain('沿用');
  });
});
