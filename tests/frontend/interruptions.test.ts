import { describe, expect, it } from 'vitest';
import { amountToChineseUppercase, calculateInterest, diffLegalText } from '../../src/lib/legalCalculators';
import { remapPath, remapTabs } from '../../src/lib/tabPaths';
import type { OpenTab } from '../../src/types';

describe('interruptions and recovery', () => {
  it('remaps descendants only and removes deleted tabs in either group', () => {
    const tabs = ['甲/子/1.txt', '甲/2.txt', '甲方/3.txt'].map((relPath): OpenTab => ({
      path: '/案/' + relPath, relPath, name: relPath.split('/').pop()!, pinned: true, readonly: false,
    }));
    const moved = remapTabs(tabs, '/案', '/案/甲', '/案/乙');
    expect(moved.map(t => t.relPath)).toEqual(['乙/子/1.txt', '乙/2.txt', '甲方/3.txt']);
    expect(remapTabs(moved, '/案', '/案/乙', null)).toEqual([tabs[2]]);
    expect(remapPath(moved[0].path, '/案/乙', null)).toBeNull();
    expect(remapTabs(tabs, '/案', '/案/甲/2.txt', '/案/甲/改.txt')[1].name).toBe('改.txt');
  });
});

describe('calculator boundaries', () => {
  it('rounds before formatting, including sub-cent negatives and decimal half cents', () => {
    for (const n of [0.001, -0.001]) expect(amountToChineseUppercase(n)).toBe('人民币零元整');
    expect(amountToChineseUppercase(1.005)).toBe('人民币壹元零壹分');
  });

  it('rejects dates before the rate table for LPR only', () => {
    const opts = { principal: 100, startDate: '2019-08-19', endDate: '2019-08-21', multiplier: 1, customRate: 1, yearBasis: 365 } as const;
    expect(calculateInterest({ ...opts, mode: 'lpr1y' })).toBeNull();
    expect(calculateInterest({ ...opts, mode: 'lpr5y' })).toBeNull();
    expect(calculateInterest({ ...opts, mode: 'custom_annual' })?.totalDays).toBe(2);
  });

  it('preserves both texts for a change after 65535 lines', () => {
    const prefix = '相同文本\n'.repeat(66000);
    const a = prefix + '同意\n';
    const b = prefix + '不同意\n';
    const diff = diffLegalText(a, b);
    expect(diff.filter(c => c.kind !== 'ins').map(c => c.text).join('')).toBe(a);
    expect(diff.filter(c => c.kind !== 'del').map(c => c.text).join('')).toBe(b);
  });
});
