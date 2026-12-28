import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Unlink,
} from 'lucide-react';
import type {
  CaseArtifactStats,
  CaseIdentityActionResult,
  CaseIdentityAuditReport,
} from '../types';
import { backend, isTauri } from '../lib/backend';

interface CaseIdentityAuditSectionProps {
  rootDir: string;
  onNotify: (msg: string) => void;
  onCasesChanged?: () => Promise<void> | void;
  onAuditReport?: (report: CaseIdentityAuditReport) => void;
}

type PendingAction =
  | {
      mode: 'rebind';
      targetCaseId: string;
      path: string;
      preview: CaseIdentityActionResult;
    }
  | {
      mode: 'isolate';
      path: string;
      preview: CaseIdentityActionResult;
    };

function formatArtifactTags(a: CaseArtifactStats): string[] {
  const tags: string[] = [];
  if (a.hasAiHistory) tags.push('AI 对话');
  if (a.hasAnnotations) tags.push('批注');
  if (a.hasIndex) tags.push('索引');
  return tags;
}

function issueKindLabel(kind: string): string {
  if (kind === 'storage_alias') return '存储冲突';
  if (kind === 'conflict_logged') return '待裁决冲突';
  if (kind === 'agents_mismatch') return '疑似历史错配';
  if (kind === 'causal_anomaly') return '时间因果异常';
  return '待核异常';
}

export const CaseIdentityAuditSection: React.FC<CaseIdentityAuditSectionProps> = ({
  rootDir,
  onNotify,
  onCasesChanged,
  onAuditReport,
}) => {
  const [report, setReport] = useState<CaseIdentityAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [applying, setApplying] = useState(false);
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const [showAllBindings, setShowAllBindings] = useState(false);
  const onAuditReportRef = React.useRef(onAuditReport);
  onAuditReportRef.current = onAuditReport;

  const runAudit = useCallback(async () => {
    setLoading(true);
    try {
      const res = await backend.inspectCaseIdentityAudit(rootDir);
      setReport(res);
      onAuditReportRef.current?.(res);
    } catch (e) {
      onNotify(`身份映射核查失败：${String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [rootDir, onNotify]);

  useEffect(() => {
    void runAudit();
  }, [runAudit]);

  const handlePreviewRebind = async (targetCaseId: string, winnerPath: string) => {
    const key = `rebind::${targetCaseId}::${winnerPath}`;
    setBusyKey(key);
    try {
      const preview = await backend.rebindCaseIdentity(targetCaseId, winnerPath, true);
      setPendingAction({ mode: 'rebind', targetCaseId, path: winnerPath, preview });
    } catch (e) {
      onNotify(`预览失败：${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handlePreviewIsolate = async (folderPath: string) => {
    const key = `isolate::${folderPath}`;
    setBusyKey(key);
    try {
      const preview = await backend.isolateCaseFolderIdentity(folderPath, true);
      setPendingAction({ mode: 'isolate', path: folderPath, preview });
    } catch (e) {
      onNotify(`预览失败：${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyPending = async () => {
    if (!pendingAction) return;
    setApplying(true);
    try {
      const res =
        pendingAction.mode === 'rebind'
          ? await backend.rebindCaseIdentity(
              pendingAction.targetCaseId,
              pendingAction.path,
              false
            )
          : await backend.isolateCaseFolderIdentity(pendingAction.path, false);
      setPendingAction(null);
      setLastBackup(res.backupPath || null);
      onNotify(res.summary);
      await runAudit();
      if (onCasesChanged) {
        await onCasesChanged();
      }
    } catch (e) {
      onNotify(`应用修复失败：${String(e)}`);
    } finally {
      setApplying(false);
    }
  };

  const handleDismissConflict = async (targetCaseId: string) => {
    const key = `dismiss::${targetCaseId}`;
    setBusyKey(key);
    try {
      await backend.dismissCaseIdentityConflict(targetCaseId);
      onNotify(`已关闭编号 ${targetCaseId} 的冲突提示（未变更当前目录映射）`);
      await runAudit();
    } catch (e) {
      onNotify(`忽略冲突失败：${String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const issueCount = report?.conflictCount ?? 0;

  return (
    <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} strokeWidth={1.6} className="shrink-0 text-[var(--accent)]" />
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
              案件身份映射与冲突核对
            </span>
            {report && (
              <span
                className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium tabular ${
                  issueCount > 0
                    ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                    : 'bg-[var(--success-soft)] text-[var(--success)]'
                }`}
              >
                {issueCount > 0 ? `发现 ${issueCount} 项待核` : '映射正常'}
              </span>
            )}
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
            核查本机 <code className="font-mono text-[10.5px]">case_inodes.json</code> 与待决冲突记录，排查旧版本升级遗留的副本抢占或占坑错配。所有修复均先预览再确认，仅更新本机映射并自动备份，绝不触碰案卷目录与原件文件。
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void runAudit()}
          className="flex shrink-0 items-center gap-1.5 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
        >
          {loading ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <RefreshCw size={12} strokeWidth={1.6} />
          )}
          <span>重新核查</span>
        </button>
      </div>

      {/* Summary metrics bar */}
      {report && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[8px] bg-[var(--bg-canvas)] px-3 py-2 text-[11.5px] text-[var(--text-secondary)]">
          <span>
            已扫描案卷目录：<strong className="font-semibold text-[var(--text-primary)] tabular">{report.scannedDirCount}</strong>
          </span>
          <span>
            已绑定物理目录（inode）：<strong className="font-semibold text-[var(--text-primary)] tabular">{report.boundInodeCount}</strong>
          </span>
          <span>
            待核冲突 / 异常：<strong className="font-semibold text-[var(--text-primary)] tabular">{report.conflictCount}</strong>
          </span>
        </div>
      )}

      {/* Recent backup notice */}
      {lastBackup && (
        <div className="flex items-center justify-between gap-2 rounded-[8px] bg-[var(--success-soft)] px-3 py-2 text-[11.5px] text-[var(--success)]">
          <div className="flex min-w-0 items-center gap-1.5">
            <CheckCircle2 size={13} className="shrink-0" />
            <span className="truncate">旧映射已自动备份至：{lastBackup}</span>
          </div>
          {isTauri() && (
            <button
              type="button"
              onClick={() => backend.revealInFinder(lastBackup).catch(() => {})}
              className="shrink-0 font-medium underline"
            >
              在访达显示
            </button>
          )}
        </div>
      )}

      {/* Pending Preview & Confirm Panel */}
      {pendingAction && (
        <div className="space-y-2.5 rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5">
          <div className="flex items-start justify-between gap-2">
            <div className="text-[12.5px] font-semibold text-[var(--accent)]">
              变更预览（尚未写入）
            </div>
            <span className="rounded-[5px] bg-[var(--bg-paper)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
              {pendingAction.preview.targetCaseId}
            </span>
          </div>
          <p className="text-[12px] text-[var(--text-primary)]">{pendingAction.preview.summary}</p>
          <div className="space-y-1.5">
            {pendingAction.preview.changes.map((c, idx) => (
              <div
                key={`${c.path}-${idx}`}
                className="rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-3 py-2 text-[11.5px]"
              >
                <div className="truncate font-mono text-[11px] text-[var(--text-primary)]" title={c.path}>
                  {c.path}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <span className="font-mono">{c.beforeCaseId || '(未绑定)'}</span>
                  <span>→</span>
                  <span className="font-mono font-semibold text-[var(--accent)]">{c.afterCaseId}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">{c.note}</div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={applying}
              onClick={() => setPendingAction(null)}
              className="rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3 py-1 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApplyPending()}
              className="flex items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {applying && <Loader2 size={12} className="animate-spin" />}
              <span>确认应用并自动备份</span>
            </button>
          </div>
        </div>
      )}

      {/* Issues List */}
      {report && report.issues.length > 0 ? (
        <div className="space-y-3">
          {report.issues.map((issue) => {
            const artifactTags = formatArtifactTags(issue.artifacts);
            return (
              <div
                key={issue.issueKey}
                className="space-y-2.5 rounded-[10px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <AlertTriangle
                        size={13}
                        strokeWidth={1.7}
                        className={
                          issue.severity === 'high'
                            ? 'text-[var(--danger)]'
                            : 'text-[var(--warning)]'
                        }
                      />
                      <span
                        className={`rounded-[5px] px-1.5 py-0.5 text-[10.5px] font-medium ${
                          issue.severity === 'high'
                            ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                            : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                        }`}
                      >
                        {issueKindLabel(issue.kind)}
                      </span>
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {issue.title}
                      </span>
                    </div>
                    <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                      {issue.summary}
                    </p>
                  </div>

                  {issue.kind === 'conflict_logged' && (
                    <button
                      type="button"
                      disabled={busyKey === `dismiss::${issue.targetCaseId}`}
                      onClick={() => void handleDismissConflict(issue.targetCaseId)}
                      className="shrink-0 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      保持现状并忽略提示
                    </button>
                  )}
                </div>

                {/* Artifact info */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-tertiary)]">
                  <span>该编号已有本机记录：</span>
                  {artifactTags.length > 0 ? (
                    artifactTags.map((t) => (
                      <span
                        key={t}
                        className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                      >
                        {t}
                      </span>
                    ))
                  ) : (
                    <span>暂无历史记录</span>
                  )}
                  {issue.artifacts.earliestArtifactTime && (
                    <span className="tabular">
                      · 最早记录 {issue.artifacts.earliestArtifactTime}
                    </span>
                  )}
                </div>

                {/* Candidate directories */}
                <div className="divide-y divide-[var(--hairline)] overflow-hidden rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-paper)]">
                  {issue.candidates.map((cand) => {
                    const rebindBusy = busyKey === `rebind::${issue.targetCaseId}::${cand.path}`;
                    const isoBusy = busyKey === `isolate::${cand.path}`;
                    return (
                      <div
                        key={cand.path}
                        className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[12px] font-medium text-[var(--text-primary)]">
                              {cand.name || cand.path}
                            </span>
                            {cand.isCurrentHolder && (
                              <span className="rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                                当前持有者
                              </span>
                            )}
                            {!cand.exists && (
                              <span className="rounded-[4px] bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--danger)]">
                                目录不存在
                              </span>
                            )}
                          </div>
                          <div
                            className="truncate font-mono text-[10.5px] text-[var(--text-tertiary)]"
                            title={cand.path}
                          >
                            {cand.path}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-tertiary)] tabular">
                            <span>创建：{cand.dirBirthTime || '未知'}</span>
                            <span>
                              当前绑定：<code className="font-mono">{cand.boundCaseId || '无'}</code>
                            </span>
                            {cand.agentsCaseId && (
                              <span>
                                AGENTS 编号：<code className="font-mono">{cand.agentsCaseId}</code>
                              </span>
                            )}
                          </div>
                          {cand.causalWarning && (
                            <div className="text-[11px] text-[var(--warning)]">
                              {cand.causalWarning}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {cand.exists && isTauri() && (
                            <button
                              type="button"
                              title="在访达中查看该目录"
                              onClick={() => backend.revealInFinder(cand.path).catch(() => {})}
                              className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-[var(--hairline)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
                            >
                              <FolderOpen size={13} strokeWidth={1.6} />
                            </button>
                          )}
                          {cand.exists && !cand.isCurrentHolder && (
                            <button
                              type="button"
                              disabled={rebindBusy}
                              onClick={() =>
                                void handlePreviewRebind(issue.targetCaseId, cand.path)
                              }
                              className="flex items-center gap-1 rounded-[6px] bg-[var(--accent-fill)] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
                            >
                              <Link2 size={12} strokeWidth={1.6} />
                              <span>预览绑定为此编号</span>
                            </button>
                          )}
                          {cand.exists && cand.isCurrentHolder && (
                            <button
                              type="button"
                              disabled={isoBusy}
                              onClick={() => void handlePreviewIsolate(cand.path)}
                              className="flex items-center gap-1 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                            >
                              <Unlink size={12} strokeWidth={1.6} />
                              <span>预览解绑为独立编号</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        report && (
          <div className="flex items-center gap-2 rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">
            <CheckCircle2 size={14} className="shrink-0 text-[var(--success)]" />
            <span>未发现未决身份冲突、历史副本抢占或时间因果异常。</span>
          </div>
        )
      )}

      {/* Collapsible full bindings ledger */}
      {report && report.bindings.length > 0 && (
        <div className="border-t border-[var(--hairline)] pt-2.5">
          <button
            type="button"
            onClick={() => setShowAllBindings((v) => !v)}
            className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
          >
            {showAllBindings ? (
              <ChevronDown size={14} strokeWidth={1.6} />
            ) : (
              <ChevronRight size={14} strokeWidth={1.6} />
            )}
            <span className="tabular">查看全部本机案卷映射（{report.bindings.length} 条）</span>
          </button>

          {showAllBindings && (
            <div className="mt-2.5 max-h-[260px] divide-y divide-[var(--hairline)] overflow-y-auto rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-canvas)]">
              {report.bindings.map((row) => {
                const tags = formatArtifactTags(row.artifacts);
                return (
                  <div
                    key={row.path}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-[11.5px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {row.name}
                        </span>
                        {row.hasAnomaly && (
                          <span className="rounded-[4px] bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                            待核
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-[var(--text-tertiary)] tabular">
                        <span className="font-mono">ID: {row.boundCaseId}</span>
                        {row.agentsCaseId && row.agentsCaseId !== row.boundCaseId && (
                          <span className="font-mono text-[var(--warning)]">
                            AGENTS: {row.agentsCaseId}
                          </span>
                        )}
                        {row.dirBirthTime && <span>创建 {row.dirBirthTime}</span>}
                        {tags.length > 0 && <span>含 {tags.join('/')}</span>}
                      </div>
                    </div>
                    {row.exists && (
                      <button
                        type="button"
                        disabled={busyKey === `isolate::${row.path}`}
                        onClick={() => void handlePreviewIsolate(row.path)}
                        className="shrink-0 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        解绑预览
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
