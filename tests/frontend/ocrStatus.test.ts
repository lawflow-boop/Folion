import { describe, expect, it } from 'vitest';
import type { KnowledgeSummary } from '../../src/types';
import {
  formatMdSyncStatus,
  formatOcrRunFeedback,
  makeAutoOcrGuardKey,
  resolvePrimaryOcrAction,
  shouldTriggerAutoAnalyzeAfterOcr,
} from '../../src/lib/ocrStatus';
import { collectCasePendingItems } from '../../src/lib/pendingReview';

function makeSummary(overrides: Partial<KnowledgeSummary> = {}): KnowledgeSummary {
  return {
    caseId: 'case-ocr-test',
    indexedCount: 10,
    pendingOcrCount: 0,
    emptyOcrCount: 0,
    failedOcrCount: 0,
    nonOcrCount: 0,
    ocrIssues: [],
    lastOcrRun: null,
    linkCount: 3,
    links: [],
    updatedAt: '12:00:00',
    ...overrides,
  };
}

describe('Unified OCR status & feedback helpers', () => {
  it('formats status bar text consistently across pending, empty, failed, and ready states', () => {
    expect(formatMdSyncStatus(makeSummary())).toBe('Markdown 10 份 · 3 处关联');
    expect(
      formatMdSyncStatus(
        makeSummary({ pendingOcrCount: 2, emptyOcrCount: 1, failedOcrCount: 3 })
      )
    ).toBe('Markdown 10 份 · 2 份待OCR · 1 份未识别待核 · 3 份OCR失败');
  });

  it('resolves targeted primary OCR actions without triggering noop loops', () => {
    expect(resolvePrimaryOcrAction(makeSummary())).toBeNull();
    expect(resolvePrimaryOcrAction(makeSummary({ pendingOcrCount: 4 }))).toEqual({
      mode: 'pending',
      label: '立即OCR',
      count: 4,
    });
    expect(
      resolvePrimaryOcrAction(makeSummary({ pendingOcrCount: 0, failedOcrCount: 2 }))
    ).toEqual({
      mode: 'retry_failed',
      label: '重试失败',
      count: 2,
    });
    expect(
      resolvePrimaryOcrAction(makeSummary({ pendingOcrCount: 0, failedOcrCount: 0, emptyOcrCount: 5 }))
    ).toEqual({
      mode: 'retry_empty',
      label: '重试未识别',
      count: 5,
    });
  });

  it('never triggers auto full-case analysis on empty, failed, cancelled, noop, or still-pending runs', () => {
    const baseReport = {
      mode: 'pending',
      targetedCount: 2,
      succeededCount: 0,
      reusedCount: 0,
      emptyCount: 0,
      failedCount: 0,
      cancelledCount: 0,
      remainingPendingCount: 0,
      cancelled: false,
      finishedAt: '12:01:00',
    };

    // Empty-only run (0 lines)
    expect(
      shouldTriggerAutoAnalyzeAfterOcr(
        makeSummary({
          emptyOcrCount: 2,
          lastOcrRun: { ...baseReport, outcome: 'empty_only', emptyCount: 2 },
        })
      )
    ).toBe(false);

    // Failed run
    expect(
      shouldTriggerAutoAnalyzeAfterOcr(
        makeSummary({
          failedOcrCount: 2,
          lastOcrRun: { ...baseReport, outcome: 'failed', failedCount: 2 },
        })
      )
    ).toBe(false);

    // Cancelled run even if 1 succeeded before cancel
    expect(
      shouldTriggerAutoAnalyzeAfterOcr(
        makeSummary({
          pendingOcrCount: 1,
          lastOcrRun: {
            ...baseReport,
            outcome: 'cancelled',
            succeededCount: 1,
            cancelledCount: 1,
            remainingPendingCount: 1,
            cancelled: true,
          },
        })
      )
    ).toBe(false);

    // Noop run
    expect(
      shouldTriggerAutoAnalyzeAfterOcr(
        makeSummary({
          lastOcrRun: { ...baseReport, outcome: 'noop', targetedCount: 0 },
        })
      )
    ).toBe(false);

    // Genuine write-back completed with 0 pending remaining -> allowed
    expect(
      shouldTriggerAutoAnalyzeAfterOcr(
        makeSummary({
          indexedCount: 12,
          pendingOcrCount: 0,
          lastOcrRun: { ...baseReport, outcome: 'completed', succeededCount: 2 },
        })
      )
    ).toBe(true);
  });

  it('formats truthful incremental delta, remaining counts, and actionable reasons', () => {
    const emptyFb = formatOcrRunFeedback(
      makeSummary({
        indexedCount: 10,
        emptyOcrCount: 1,
        lastOcrRun: {
          mode: 'pending',
          outcome: 'empty_only',
          targetedCount: 1,
          succeededCount: 0,
          emptyCount: 1,
          failedCount: 0,
          cancelledCount: 0,
          remainingPendingCount: 0,
          cancelled: false,
          reason: '1 份未识别到文字',
          finishedAt: '12:02:00',
        },
      })
    );
    expect(emptyFb.tone).toBe('warning');
    expect(emptyFb.headline).toContain('未识别到文字待核');
    expect(emptyFb.headline).toContain('10 份');
    expect(emptyFb.detail).toContain('未识别到文字');

    const failFb = formatOcrRunFeedback(
      makeSummary({
        indexedCount: 10,
        pendingOcrCount: 2,
        lastOcrRun: {
          mode: 'pending',
          outcome: 'failed',
          targetedCount: 2,
          succeededCount: 0,
          emptyCount: 0,
          failedCount: 2,
          cancelledCount: 0,
          remainingPendingCount: 2,
          cancelled: false,
          reason: '写入 Markdown 镜像失败：Permission denied',
          finishedAt: '12:03:00',
        },
      })
    );
    expect(failFb.tone).toBe('danger');
    expect(failFb.headline).toContain('新完成 0 份');
    expect(failFb.headline).toContain('剩余待处理 2 份');
    expect(failFb.detail).toContain('Permission denied');

    const cancelFb = formatOcrRunFeedback(
      makeSummary({
        indexedCount: 11,
        pendingOcrCount: 1,
        lastOcrRun: {
          mode: 'pending',
          outcome: 'cancelled',
          targetedCount: 2,
          succeededCount: 1,
          emptyCount: 0,
          failedCount: 0,
          cancelledCount: 1,
          remainingPendingCount: 1,
          cancelled: true,
          reason: '任务已取消，本次未处理 1 份',
          finishedAt: '12:04:00',
        },
      })
    );
    expect(cancelFb.tone).toBe('warning');
    expect(cancelFb.headline).toContain('已取消本机 OCR');
    expect(cancelFb.headline).toContain('本次新完成 1 份');
    expect(cancelFb.headline).toContain('已取消 1 份');
    expect(cancelFb.headline).toContain('剩余待处理 1 份');
  });

  it('surfaces empty and failed OCR docs in pending review items so unverified scans are never hidden', () => {
    const items = collectCasePendingItems({
      caseId: 'case-ocr-test',
      allFiles: [],
      deliverablesStore: null,
      pendingOcrCount: 1,
      emptyOcrCount: 2,
      failedOcrCount: 3,
    });
    expect(items.find((i) => i.id === 'ocr-failed')?.severity).toBe('high');
    expect(items.find((i) => i.id === 'ocr-empty')?.severity).toBe('medium');
    expect(items.find((i) => i.id === 'ocr-pending')?.severity).toBe('medium');

    const guard1 = makeAutoOcrGuardKey(makeSummary({ pendingOcrCount: 2 }), 'sig-a');
    const guard2 = makeAutoOcrGuardKey(makeSummary({ pendingOcrCount: 2 }), 'sig-b');
    expect(guard1).not.toBe(guard2);
  });
});
