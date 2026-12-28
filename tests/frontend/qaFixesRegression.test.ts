import { describe, expect, it } from 'vitest';
import {
  isGeneratedRedactedPdf,
  resolveStableRedactSourcePath,
  shouldAcceptRedactResponse,
} from '../../src/lib/redactSelection';
import { collectCasePendingItems } from '../../src/lib/pendingReview';
import { normalizeTemplateFolders } from '../../src/lib/templates';
import {
  computeTextLayerCssVars,
  deduplicateHighlightRects,
  extractTextLayerSelection,
  resolveTextLayerLang,
} from '../../src/lib/pdfSelection';

describe('QA F8: PDF redaction source selection stability', () => {
  const mkPdf = (relPath: string) => ({
    path: `/cases/QA-Gamma/${relPath}`,
    relPath,
  });

  it('pins initial source path and does not drift when generated _脱敏版.pdf sorts first', () => {
    const before = [mkPdf('annot.pdf'), mkPdf('clean.pdf')];
    const initial = resolveStableRedactSourcePath('', before);
    expect(initial).toBe('/cases/QA-Gamma/annot.pdf');

    // After redaction refreshes tree, output folder sorts ahead of root files
    const afterRefresh = [
      mkPdf('Folion成果输出/脱敏副本/annot_脱敏版.pdf'),
      mkPdf('annot.pdf'),
      mkPdf('clean.pdf'),
    ];
    expect(resolveStableRedactSourcePath(initial, afterRefresh)).toBe(
      '/cases/QA-Gamma/annot.pdf'
    );
    // Even on fresh open with empty state, prefer non-redacted source PDF
    expect(resolveStableRedactSourcePath('', afterRefresh)).toBe(
      '/cases/QA-Gamma/annot.pdf'
    );
  });

  it('preserves explicit user selection (including second file or generated file) across refreshes', () => {
    const files = [
      mkPdf('Folion成果输出/脱敏副本/annot_脱敏版.pdf'),
      mkPdf('annot.pdf'),
      mkPdf('clean.pdf'),
    ];
    expect(resolveStableRedactSourcePath('/cases/QA-Gamma/clean.pdf', files)).toBe(
      '/cases/QA-Gamma/clean.pdf'
    );
    expect(
      resolveStableRedactSourcePath(
        '/cases/QA-Gamma/Folion成果输出/脱敏副本/annot_脱敏版.pdf',
        files
      )
    ).toBe('/cases/QA-Gamma/Folion成果输出/脱敏副本/annot_脱敏版.pdf');
    expect(isGeneratedRedactedPdf('Folion成果输出/脱敏副本/annot_脱敏版.pdf')).toBe(true);
    expect(isGeneratedRedactedPdf('annot.pdf')).toBe(false);
  });
});

describe('QA F6: Pending review aggregator reflects live identity conflict count', () => {
  it('immediately reflects identity conflict count transitions without restart', () => {
    const none = collectCasePendingItems({
      caseId: 'gamma-1',
      allFiles: [],
      deliverablesStore: null,
      pendingOcrCount: 0,
      identityConflictCount: 0,
    });
    expect(none.some((i) => i.category === 'identity_conflict')).toBe(false);

    const synced = collectCasePendingItems({
      caseId: 'gamma-1',
      allFiles: [],
      deliverablesStore: null,
      pendingOcrCount: 0,
      identityConflictCount: 1,
    });
    const item = synced.find((i) => i.category === 'identity_conflict');
    expect(item).toBeDefined();
    expect(item?.severity).toBe('high');
    expect(item?.title).toContain('1');
  });
});

describe('QA R2-D: Custom template folder normalization & deduplication', () => {
  it('deduplicates repeated/equivalent paths while preserving distinct and standard v1.8 folders', () => {
    expect(
      normalizeTemplateFolders([
        'QA-Docs',
        'QA-Docs',
        'QA-Docs/',
        './qa-docs',
        '  ',
        '../illegal',
      ])
    ).toEqual(['QA-Docs']);
    expect(normalizeTemplateFolders(['A-Materials', 'B-Work'])).toEqual([
      'A-Materials',
      'B-Work',
    ]);
  });

  it('QA R3-4: deduplicates Unicode NFC/NFD equivalent folders while keeping genuinely distinct ones', () => {
    expect(
      normalizeTemplateFolders(['Caf\u00e9', 'Cafe\u0301', 'CAF\u00c9', 'Cafe'])
    ).toEqual(['Caf\u00e9', 'Cafe']);
  });
});

describe('QA R3-5: Redaction in-flight source switch & case switch response guard', () => {
  it('rejects stale redaction responses after dropdown source switch or case change', () => {
    expect(shouldAcceptRedactResponse(1, 1, 'case-a', 'case-a')).toBe(true);
    // User switched dropdown source mid-flight (seq bumped 1 -> 2)
    expect(shouldAcceptRedactResponse(1, 2, 'case-a', 'case-a')).toBe(false);
    // User switched active case mid-flight
    expect(shouldAcceptRedactResponse(1, 1, 'case-a', 'case-b')).toBe(false);
  });
});

describe('QA R4-1: pdfjs-dist v6 TextLayer CSS variables for rotated pages (0°/90°/180°/270°)', () => {
  it('provides --total-scale-factor and --scale-round-x/y so rotated TextLayer keeps exact unrotated dimensions', () => {
    const rawPageW = 595;
    const rawPageH = 842;
    // 90° rotated page has visual width = 842, visual height = 595, rendered at A4_BASE_WIDTH_PX = 640
    const effectiveScale90 = 640 / rawPageH;
    const vars90 = computeTextLayerCssVars(effectiveScale90, 1);
    expect(vars90['--scale-factor']).toBe(String(effectiveScale90));
    expect(vars90['--user-unit']).toBe('1');
    expect(vars90['--total-scale-factor']).toBe(String(effectiveScale90));
    expect(vars90['--scale-round-x']).toBe('1px');
    expect(vars90['--scale-round-y']).toBe('1px');

    // Verify CSS setLayerDimensions unrotated size + [data-main-rotation="90"] transform:
    // rotate(90deg) translateY(-100%) maps (x_unrot, y_unrot) -> (H - y_unrot, x_unrot)
    const totalScale = Number(vars90['--total-scale-factor']);
    const tlW = Math.floor(rawPageW * totalScale); // 452px (unrotated width)
    const tlH = Math.floor(rawPageH * totalScale); // 640px (unrotated height)
    expect(tlW).toBe(452);
    expect(tlH).toBe(640);

    // Target word `control` on check90.pdf sits at unrotated x≈78.95, y≈78.20 (in 595x842)
    const xUnrot = 78.95 * totalScale;
    const yUnrot = 78.2 * totalScale;
    // After rotate(90deg) translateY(-100%) on tlW x tlH:
    const xVisPct = ((tlH - yUnrot) / 640) * 100;
    const yVisPct = (xUnrot / 452.26) * 100;
    // Matches exact visible coordinates (~88.9%..90.7%, ~13.3%), NOT the broken ~61.5%, ~19.2%!
    expect(xVisPct).toBeGreaterThan(88);
    expect(xVisPct).toBeLessThan(92);
    expect(yVisPct).toBeGreaterThan(12.5);
    expect(yVisPct).toBeLessThan(14.5);

    // Custom userUnit & 70% zoom scaling
    const varsZoom70 = computeTextLayerCssVars((640 / 595) * 0.7, 2);
    expect(Number(varsZoom70['--total-scale-factor'])).toBeCloseTo((640 / 595) * 0.7 * 2, 6);
  });
});

describe('QA R5-1 & R5-2: TextLayer-only selection extraction, dedup, and lang alignment', () => {
  it('R5-2: resolves TextLayer lang to match pdfjs canvas.lang (empty when PDF has no /Lang)', () => {
    expect(resolveTextLayerLang(null)).toBe('');
    expect(resolveTextLayerLang(undefined)).toBe('');
    expect(resolveTextLayerLang('')).toBe('');
    expect(resolveTextLayerLang('   ')).toBe('');
    expect(resolveTextLayerLang('zh-CN')).toBe('zh-CN');
    expect(resolveTextLayerLang('en-US')).toBe('en-US');
  });

  it('R5-1: deduplicates WebKit wrapper+text duplicate rects while preserving multi-line and two-column rects', () => {
    // WebKit duplicate rects on `5830` (outer span box + tighter text box with same primary span)
    const dupes = deduplicateHighlightRects([
      { x: 52.53, y: 40.64, w: 8.87, h: 2.61 },
      { x: 52.53, y: 40.12, w: 8.87, h: 3.66 },
    ]);
    expect(dupes).toHaveLength(1);
    expect(dupes[0]).toEqual({ x: 52.53, y: 40.64, w: 8.87, h: 2.61 });

    // Multi-line selection on the same page: both lines must be preserved
    const multiLine = deduplicateHighlightRects([
      { x: 10, y: 20, w: 70, h: 2.2 },
      { x: 10, y: 24, w: 45, h: 2.2 },
    ]);
    expect(multiLine).toHaveLength(2);

    // Two-column selection at same vertical position: both columns must be preserved
    const twoCol = deduplicateHighlightRects([
      { x: 8, y: 30, w: 38, h: 2.0 },
      { x: 54, y: 30, w: 38, h: 2.0 },
    ]);
    expect(twoCol).toHaveLength(2);
  });

  it('R5-1: excludes P1 corner badge and 引用 N badge even when Range spills past last word 5830, and supports cross-page selection', () => {
    // Lightweight DOM tree mock supporting TreeWalker, closest(), getBoundingClientRect(), and sub-range getClientRects()
    type MockRect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
    const mkRect = (left: number, top: number, w: number, h: number): MockRect => ({
      left,
      top,
      right: left + w,
      bottom: top + h,
      width: w,
      height: h,
    });
    interface MockEl {
      dataset: Record<string, string>;
      classes: string[];
      parent: MockEl | null;
      rect: MockRect;
      closest: (sel: string) => MockEl | null;
      getBoundingClientRect: () => MockRect;
    }
    const mkEl = (classes: string[], rect: MockRect, parent: MockEl | null = null, dataset: Record<string, string> = {}): MockEl => {
      const el: MockEl = {
        dataset,
        classes,
        parent,
        rect,
        closest(sel: string) {
          let cur: MockEl | null = this;
          while (cur) {
            if (sel === '.textLayer' && cur.classes.includes('textLayer')) return cur;
            if (sel === '.endOfContent' && cur.classes.includes('endOfContent')) return cur;
            if (sel === '[data-pdf-page]' && cur.dataset.pdfPage) return cur;
            cur = cur.parent;
          }
          return null;
        },
        getBoundingClientRect: () => rect,
      };
      return el;
    };
    interface MockText {
      nodeValue: string;
      parentElement: MockEl;
      rects: MockRect[];
    }

    const page1 = mkEl([], mkRect(0, 0, 640, 905), null, { pdfPage: '1' });
    const tl1 = mkEl(['textLayer'], mkRect(0, 0, 640, 905), page1);
    const span5830 = mkEl([], mkRect(336, 363, 56, 33), tl1);
    const badgeP1 = mkEl([], mkRect(609, 880, 22, 17), page1); // sibling corner badge outside .textLayer
    const badgeRef = mkEl([], mkRect(587, 10, 53, 20), page1); // sibling citation badge outside .textLayer

    const page2 = mkEl([], mkRect(0, 925, 640, 905), null, { pdfPage: '2' });
    const tl2 = mkEl(['textLayer'], mkRect(0, 925, 640, 905), page2);
    const spanP2Line = mkEl([], mkRect(64, 980, 120, 16), tl2);

    const text5830: MockText = { nodeValue: '5830', parentElement: span5830, rects: [mkRect(336, 367, 56, 24)] };
    const textP1: MockText = { nodeValue: 'P1', parentElement: badgeP1, rects: [mkRect(614, 883, 13, 12)] };
    const textRef: MockText = { nodeValue: '引用 4', parentElement: badgeRef, rects: [mkRect(600, 14, 30, 12)] };
    const textP2: MockText = { nodeValue: '合同金额', parentElement: spanP2Line, rects: [mkRect(64, 980, 120, 16)] };

    const allNodes = [text5830, textP1, textRef, textP2];
    const mkRoot = (includedSet: Set<MockText>, startNode: MockText, startOff: number, endNode: MockText, endOff: number) => {
      const ownerDocument = {
        createTreeWalker: () => {
          let i = 0;
          return { nextNode: () => (i < allNodes.length ? allNodes[i++] : null) };
        },
        createRange: () => {
          let target: MockText | null = null;
          return {
            setStart(n: MockText) { target = n; },
            setEnd() {},
            getClientRects: () => (target ? target.rects : []),
          };
        },
      };
      const viewerRoot = {
        ownerDocument,
        contains: (el: MockEl) => el === page1 || el === page2,
      } as unknown as HTMLElement;
      const range = {
        startContainer: startNode,
        startOffset: startOff,
        endContainer: endNode,
        endOffset: endOff,
        intersectsNode: (n: MockText) => includedSet.has(n),
      } as unknown as Range;
      return { viewerRoot, range };
    };

    // Case A: Last word `5830` selection spilled by WebKit into `P1` and `引用 4`
    const spill = mkRoot(new Set([text5830, textP1, textRef]), text5830, 0, textRef, 4);
    const resSpill = extractTextLayerSelection(spill.range, spill.viewerRoot);
    expect(resSpill.text).toBe('5830');
    expect(resSpill.pageGroups).toHaveLength(1);
    expect(resSpill.pageGroups[0].page).toBe(1);
    expect(resSpill.pageGroups[0].rects).toHaveLength(1);
    // Strictly inside 5830 region (~52.5%, ~40.5%), zero corner or top-right badge rects
    expect(resSpill.pageGroups[0].rects[0].x).toBeCloseTo((336 / 640) * 100, 1);
    expect(resSpill.pageGroups[0].rects[0].y).toBeCloseTo((367 / 905) * 100, 1);

    // Case B: Legitimate cross-page selection from page 1 `5830` to page 2 `合同金额` (passing P1 & 引用 4 in between)
    const cross = mkRoot(new Set([text5830, textP1, textRef, textP2]), text5830, 0, textP2, 4);
    const resCross = extractTextLayerSelection(cross.range, cross.viewerRoot);
    expect(resCross.text).toBe('5830合同金额');
    expect(resCross.pageGroups).toHaveLength(2);
    expect(resCross.pageGroups[0].page).toBe(1);
    expect(resCross.pageGroups[0].rects).toHaveLength(1);
    expect(resCross.pageGroups[1].page).toBe(2);
    expect(resCross.pageGroups[1].rects).toHaveLength(1);
  });
});
