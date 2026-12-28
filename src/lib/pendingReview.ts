import type {
  DeliverableItem,
  TreeNode,
} from '../types';
import { scanCasePostHearingAttention } from './postHearingCompare';

export interface StaleCitationNotice {
  relPath: string;
  label: string;
  paraIndex: number;
  reason: 'deleted' | 'modified';
  detail: string;
}

export type PendingReviewCategory =
  | 'identity_conflict'
  | 'post_hearing'
  | 'ocr_pending';

export interface PendingReviewItem {
  id: string;
  category: PendingReviewCategory;
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  actionLabel: string;
  hearingTarget?: { proceedingId: string; sessionId: string };
}

/**
 * Snapshot per-file fingerprints (`relPath -> size + modification time + optional revision`) at deliverable generation time
 * so we can later pinpoint exact cited files that were modified, replaced, or removed.
 */
export function buildFileFingerprintMap(files: TreeNode[]): Record<string, string> {
  const map: Record<string, string> = Object.create(null);
  for (const f of files) {
    if (f.kind === 'file') {
      const legacy = f.modifiedMs ? `${f.size}:${f.modifiedMs}` : String(f.size);
      map[f.relPath] = f.fileRevision ? `${f.size}:${f.modifiedMs ?? ''}:${f.fileRevision}` : legacy;
    }
  }
  return map;
}

/**
 * Detect exact stale or missing citations inside a single deliverable by comparing
 * its cited source files against the current case file tree and saved generation fingerprints.
 */
export function findStaleCitationsForDeliverable(
  item: DeliverableItem | undefined,
  currentFiles: TreeNode[],
  timeline = item?.timelineEvents
): StaleCitationNotice[] {
  if (!item || item.status !== 'done') return [];

  const fileMap = new Map<string, TreeNode>();
  for (const f of currentFiles) {
    if (f.kind === 'file') fileMap.set(f.relPath, f);
  }

  // Collect all unique referenced relPaths (inline citations + timeline + legal graph)
  const cited = new Map<string, { label: string; paraIndex: number }>();
  for (const c of item.cites || []) {
    if (c.relPath && !cited.has(c.relPath)) {
      cited.set(c.relPath, { label: c.label || c.relPath, paraIndex: c.paraIndex ?? 0 });
    }
  }
  for (const ev of timeline || []) {
    if (ev.relPath && !cited.has(ev.relPath)) {
      cited.set(ev.relPath, {
        label: ev.sourceFile || ev.relPath,
        paraIndex: Math.max(0, (ev.page || 1) - 1),
      });
    }
  }
  for (const edge of item.graphData?.edges || []) {
    if (edge.relPath && !cited.has(edge.relPath)) {
      cited.set(edge.relPath, {
        label: edge.sourceFile || edge.relPath,
        paraIndex: Math.max(0, (edge.page || 1) - 1),
      });
    }
  }

  const savedFp = item.sourceFingerprints || {};
  const notices: StaleCitationNotice[] = [];

  for (const [relPath, meta] of cited.entries()) {
    const cur = fileMap.get(relPath);
    if (!cur) {
      notices.push({
        relPath,
        label: meta.label,
        paraIndex: meta.paraIndex,
        reason: 'deleted',
        detail: `引用的原件「${relPath}」已从案卷目录移除或改名，请核对出处`,
      });
      continue;
    }
    const prevFp = savedFp[relPath];
    // Old snapshots store only a decimal size. Never compare a missing timestamp as zero.
    const [size, time, revision] = String(prevFp ?? '').split(':');
    if (prevFp !== undefined && (size !== String(cur.size) ||
        (revision && revision !== cur.fileRevision) ||
        (time && cur.modifiedMs && time !== String(cur.modifiedMs)))) {
      notices.push({
        relPath,
        label: meta.label,
        paraIndex: meta.paraIndex,
        reason: 'modified',
        detail: `引用的原件「${cur.name}」自本成果生成后已发生变化（${size === String(cur.size) ? '修改时间已变更' : `原大小 ${size} B → 现 ${cur.size} B`}），建议对照新版复核`,
      });
    }
  }

  return notices;
}

export function collectCasePendingItems(params: {
  caseId: string;
  pendingOcrCount: number;
  emptyOcrCount?: number;
  failedOcrCount?: number;
  identityConflictCount?: number;
}): PendingReviewItem[] {
  const {
    caseId,
    pendingOcrCount,
    emptyOcrCount = 0,
    failedOcrCount = 0,
    identityConflictCount = 0,
  } = params;
  const out: PendingReviewItem[] = [];

  // 1. P0-1 Identity conflicts
  if (identityConflictCount > 0) {
    out.push({
      id: 'identity-conflict',
      category: 'identity_conflict',
      severity: 'high',
      title: `案件身份映射存在 ${identityConflictCount} 项待核冲突`,
      detail: '检测到目录绑定冲突或历史错配，请前往「设置 → 通用与外观」先预览再核对修复。',
      actionLabel: '前往核对',
    });
  }

  // 3. Post-hearing official transcript objections / omissions / stale edits
  const hearingItems = scanCasePostHearingAttention(caseId);
  for (const h of hearingItems) {
    const parts: string[] = [];
    if (h.objectionCount > 0) parts.push(`笔录异议 ${h.objectionCount} 条`);
    if (h.omissionCount > 0) parts.push(`疑似漏记 ${h.omissionCount} 条`);
    if (h.staleCount > 0) parts.push(`更正后待复核 ${h.staleCount} 条`);
    if (h.unrecordedCount > 0) parts.push(`本场未记录 ${h.unrecordedCount} 条`);
    out.push({
      id: JSON.stringify(['hearing', h.proceedingId, h.sessionId]),
      hearingTarget: { proceedingId: h.proceedingId, sessionId: h.sessionId },
      category: 'post_hearing',
      severity: h.objectionCount > 0 || h.staleCount > 0 ? 'high' : 'medium',
      title: `庭审「${h.sessionTitle}」笔录核对待跟进`,
      detail: `${parts.join('、')}${h.officialFileName ? `（对照《${h.officialFileName}》）` : ''}`,
      actionLabel: '前往庭审核对',
    });
  }

  // 4. Local OCR status: pending, failed, and empty (never mask unverified items!)
  if (failedOcrCount > 0) {
    out.push({
      id: 'ocr-failed',
      category: 'ocr_pending',
      severity: 'high',
      title: `有 ${failedOcrCount} 份扫描件 / 图片本机 OCR 失败待核`,
      detail: '识别或写回发生异常，未计入已索引正文；可在弹窗内逐份预览原件、单独重试或忽略。',
      actionLabel: '弹窗逐份核查',
    });
  }
  if (emptyOcrCount > 0) {
    out.push({
      id: 'ocr-empty',
      category: 'ocr_pending',
      severity: 'medium',
      title: `有 ${emptyOcrCount} 份扫描件 / 图片未识别到文字待核`,
      detail: '本机 OCR 返回 0 行文字（可能为空白页、纯图/印章或图像模糊），可在弹窗内连续查看并一键忽略。',
      actionLabel: '弹窗逐份核查',
    });
  }
  if (pendingOcrCount > 0) {
    out.push({
      id: 'ocr-pending',
      category: 'ocr_pending',
      severity: 'medium',
      title: `尚有 ${pendingOcrCount} 份扫描件 / 图片未完成本机 OCR`,
      detail: '未识别扫描件暂不参与全案正文检索与研判，建议先完成本机离线 OCR。',
      actionLabel: '查看队列',
    });
  }

  return out;
}
