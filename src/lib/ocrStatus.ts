import type { KnowledgeSummary, OcrQueueMode, OcrRunReport } from '../types';

export interface OcrRunFeedback {
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  headline: string;
  detail?: string;
}

export interface PrimaryOcrAction {
  mode: OcrQueueMode;
  label: string;
  count: number;
}

export function getOcrCounts(summary: KnowledgeSummary | null | undefined) {
  const indexed = summary?.indexedCount ?? 0;
  const pending = summary?.pendingOcrCount ?? 0;
  const empty = summary?.emptyOcrCount ?? 0;
  const failed = summary?.failedOcrCount ?? 0;
  const ignored = summary?.ignoredOcrCount ?? 0;
  const nonOcr = summary?.nonOcrCount ?? 0;
  return {
    indexed,
    pending,
    empty,
    failed,
    ignored,
    nonOcr,
    reviewCount: empty + failed,
    attentionCount: pending + empty + failed,
  };
}

export function formatMdSyncStatus(summary: KnowledgeSummary): string {
  const { indexed, pending, empty, failed } = getOcrCounts(summary);
  const parts: string[] = [];
  if (pending > 0) parts.push(`${pending} 份待OCR`);
  if (empty > 0) parts.push(`${empty} 份未识别待核`);
  if (failed > 0) parts.push(`${failed} 份OCR失败`);
  if (parts.length > 0) {
    return `Markdown ${indexed} 份 · ${parts.join(' · ')}`;
  }
  return `Markdown ${indexed} 份 · ${summary.linkCount} 处关联`;
}

export function resolvePrimaryOcrAction(
  summary: KnowledgeSummary | null | undefined
): PrimaryOcrAction | null {
  const { pending, failed, empty } = getOcrCounts(summary);
  if (pending > 0) {
    return { mode: 'pending', label: '立即OCR', count: pending };
  }
  if (failed > 0) {
    return { mode: 'retry_failed', label: '重试失败', count: failed };
  }
  if (empty > 0) {
    return { mode: 'retry_empty', label: '重试未识别', count: empty };
  }
  return null;
}

export function getOcrRunDelta(report: OcrRunReport | null | undefined): number {
  if (!report) return 0;
  return (report.succeededCount ?? 0) + (report.reusedCount ?? 0);
}

export function formatOcrRunFeedback(summary: KnowledgeSummary): OcrRunFeedback {
  const report = summary.lastOcrRun;
  const { indexed, pending, empty, failed } = getOcrCounts(summary);
  if (!report) {
    return {
      tone: pending > 0 || empty > 0 ? 'warning' : failed > 0 ? 'danger' : 'neutral',
      headline:
        pending > 0
          ? `尚有 ${pending} 份扫描件待本机 OCR（当前已索引 ${indexed} 份）`
          : `当前已索引 ${indexed} 份材料`,
    };
  }

  const delta = getOcrRunDelta(report);
  const tail: string[] = [];
  if (report.emptyCount > 0) tail.push(`未识别到文字待核 ${report.emptyCount} 份`);
  if (report.failedCount > 0) tail.push(`失败 ${report.failedCount} 份`);
  if (report.cancelledCount > 0) tail.push(`已取消 ${report.cancelledCount} 份`);
  if (report.skippedChangedCount && report.skippedChangedCount > 0) {
    tail.push(`原件变动跳过 ${report.skippedChangedCount} 份`);
  }
  if (pending > 0) tail.push(`剩余待处理 ${pending} 份`);

  if (report.outcome === 'noop') {
    const extra: string[] = [];
    if (empty > 0) extra.push(`未识别待核 ${empty} 份`);
    if (failed > 0) extra.push(`失败待核 ${failed} 份`);
    return {
      tone: failed > 0 ? 'danger' : empty > 0 ? 'warning' : 'neutral',
      headline: `本次未执行新的 OCR（已索引 ${indexed} 份${extra.length > 0 ? `，${extra.join('，')}` : ''}）`,
      detail: report.reason,
    };
  }

  if (report.cancelled || report.outcome === 'cancelled') {
    return {
      tone: 'warning',
      headline: `已取消本机 OCR：本次新完成 ${delta} 份${tail.length > 0 ? `，${tail.join('，')}` : ''}`,
      detail: report.reason,
    };
  }

  if (report.outcome === 'failed') {
    return {
      tone: 'danger',
      headline: `本机 OCR 未完成：本次新完成 ${delta} 份${tail.length > 0 ? `，${tail.join('，')}` : ''}`,
      detail: report.reason,
    };
  }

  if (report.outcome === 'empty_only') {
    return {
      tone: 'warning',
      headline: `本机 OCR 已处理 ${report.targetedCount} 份，均未识别到文字待核（已索引仍为 ${indexed} 份）`,
      detail: report.reason,
    };
  }

  if (report.outcome === 'partial') {
    return {
      tone: report.failedCount > 0 ? 'danger' : 'warning',
      headline: `本机 OCR 部分完成：本次新完成 ${delta} 份${tail.length > 0 ? `，${tail.join('，')}` : ''}（共 ${indexed} 份已索引）`,
      detail: report.reason,
    };
  }

  return {
    tone: 'success',
    headline: `本机 OCR 完成：本次新完成 ${delta} 份（共 ${indexed} 份已索引${pending > 0 ? `，剩余待处理 ${pending} 份` : ''}）`,
    detail: report.reason,
  };
}

/**
 * Only auto-chain full-case AI deliverables analysis when THIS OCR run genuinely wrote back
 * at least one newly indexed document, was NOT cancelled, and left 0 pending OCR items.
 */
export function shouldTriggerAutoAnalyzeAfterOcr(summary: KnowledgeSummary): boolean {
  const report = summary.lastOcrRun;
  if (!report) return false;
  if (report.cancelled || report.outcome === 'cancelled' || report.outcome === 'noop' || report.outcome === 'failed') {
    return false;
  }
  const delta = getOcrRunDelta(report);
  if (delta <= 0) return false;
  if ((summary.pendingOcrCount ?? 0) > 0) return false;
  return (summary.indexedCount ?? 0) > 0;
}

export function makeAutoOcrGuardKey(
  summary: KnowledgeSummary,
  fileSignature: string
): string {
  const { indexed, pending, empty, failed } = getOcrCounts(summary);
  return `${summary.caseId}:${fileSignature}:${indexed}:${pending}:${empty}:${failed}`;
}
