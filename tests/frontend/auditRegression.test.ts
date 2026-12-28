import { describe, expect, it, vi } from 'vitest';
import { applyModelSelection } from '../../src/lib/aiModelCatalog';
import { backend, DEFAULT_WORKSPACE_CONFIG } from '../../src/lib/backend';
import { calendarOffset } from '../../src/lib/legalCalculators';
import { parseGraphResponse } from '../../src/lib/structuredDeliverables';
import { runOpinionReview } from '../../src/lib/opinionReview';
import { parseNormalizedAmountYuan, parseClaimLine } from '../../src/lib/amounts';
import type { AnnotationItem } from '../../src/types';

describe('workbench audit regressions', () => {
  it('keeps offline mode even when a model is selected', () => {
    expect(applyModelSelection({ ...DEFAULT_WORKSPACE_CONFIG, aiEngine: 'offline' }, 'custom').aiEngine).toBe('offline');
  });

  it('does not exempt an external citation with a generic number label', () => {
    expect(runOpinionReview('参考案例案号：（2023）最高法民终999号').blockCount).toBeGreaterThan(0);
  });

  it('clamps month and year offsets at the last local calendar day', () => {
    expect(calendarOffset(new Date(2024, 0, 31), 1)).toEqual(new Date(2024, 1, 29));
    expect(calendarOffset(new Date(2024, 1, 29), 12)).toEqual(new Date(2025, 1, 28));
  });

  it('separates negative RMB, compound scales, foreign units and list numbering', () => {
    expect(parseNormalizedAmountYuan('-¥12,500.00')).toBe(-12500);
    expect(parseNormalizedAmountYuan('3千万元')).toBe(30000000);
    for (const other of ['3万件', '500万美元', 'USD 500', '10元和20元']) {
      expect(parseNormalizedAmountYuan(other)).toBeNull();
    }
    expect(parseClaimLine('1. 货款本金 1280000')).toBe(1280000);
    expect(parseClaimLine('2. 违约金 67840')).toBe(67840);
  });


  it('parses unfenced graph JSON with nested objects', () => {
    const g = { nodes: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], edges: [{ from: 'a', to: 'b', label: '交付' }] };
    expect(parseGraphResponse('图示' + JSON.stringify(g), []).graphData?.edges).toHaveLength(1);
  });

  it('rebases simultaneous edits on the newest annotation snapshot', async () => {
    let raw: string | null = null;
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('localStorage', { getItem: () => raw, setItem: (_: string, value: string) => { raw = value; } });
    try {
      await Promise.all(['p1', 'p2', 'p3'].map(id => backend.updateAnnotations('demo', rows => [{ id } as AnnotationItem, ...rows])));
      expect((await backend.loadCaseAnnotations('demo')).map(a => a.id).sort()).toEqual(['p1', 'p2', 'p3']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
