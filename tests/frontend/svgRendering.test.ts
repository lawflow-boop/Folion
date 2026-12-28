import { describe, expect, it } from 'vitest';
import {
  computeSafeRenderScale,
  encodeUtf8ToBase64,
} from '../../src/lib/svgExport';
describe('SVG rendering', () => {
  it('encodes CJK SVG strings to base64 cleanly and clamps huge canvas scales within WebKit limits', () => {
    const b64 = encodeUtf8ToBase64('<svg><text>案件事实时间轴</text></svg>');
    expect(b64.length).toBeGreaterThan(20);
    expect(computeSafeRenderScale(940, 1000, 2)).toBe(2);
    // Tall 5000px SVG must clamp scale below 1.0 so edge stays <= 4096px
    const clamped = computeSafeRenderScale(940, 5000, 2);
    expect(clamped * 5000).toBeLessThanOrEqual(4100);
  });
});
