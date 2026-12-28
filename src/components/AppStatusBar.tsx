import React from 'react';
import { AlertTriangle, CheckCircle2, CornerUpLeft, Folder } from 'lucide-react';
import type { KnowledgeSummary } from '../types';
import { getOcrCounts } from '../lib/ocrStatus';
import type { SettingsTabKey } from './SettingsView';

export interface BgProgressState {
  kind: 'md' | 'ocr';
  caseId: string;
  current: number;
  total: number;
  fileName: string;
}

export interface AppStatusBarProps {
  casePath?: string;
  onChooseCase: () => void;
  contextBudgetChars: number;
  fileCount: number;
  mdSyncStatus: string;
  knowledgeSummary: KnowledgeSummary | null;
  bgProgress: BgProgressState | null;
  pendingReviewCount?: number;
  pendingHighCount?: number;
  returnOriginLabel?: string | null;
  onReturnOrigin?: () => void;
  onOpenPendingDrawer?: () => void;
  onOpenSettings: (tab: SettingsTabKey) => void;
  onOpenKnowledge: () => void;
}

export const AppStatusBar: React.FC<AppStatusBarProps> = ({
  casePath,
  onChooseCase,
  contextBudgetChars,
  fileCount,
  mdSyncStatus,
  knowledgeSummary,
  bgProgress,
  pendingReviewCount = 0,
  pendingHighCount = 0,
  returnOriginLabel,
  onReturnOrigin,
  onOpenPendingDrawer,
  onOpenSettings,
  onOpenKnowledge,
}) => {
  const totalDocs = Math.max(1, fileCount);
  const ocrCounts = getOcrCounts(knowledgeSummary);
  const indexedDocs = ocrCounts.indexed;
  const pct = Math.min(100, Math.round((indexedDocs / totalDocs) * 100));
  const pending = ocrCounts.pending;
  const empty = ocrCounts.empty;
  const failed = ocrCounts.failed;
  const attention = ocrCounts.attentionCount;
  const statusTooltip =
    attention > 0
      ? [
          pending > 0 ? `待本机 OCR ${pending} 份` : '',
          empty > 0 ? `未识别到文字待核 ${empty} 份` : '',
          failed > 0 ? `OCR 失败待核 ${failed} 份` : '',
        ]
          .filter(Boolean)
          .join('，')
      : '查看后台 Markdown 镜像与全案索引状态';

  const isBgRunning = Boolean(bgProgress && bgProgress.total > 0);
  const bgPct = isBgRunning
    ? Math.min(100, Math.max(4, Math.round((bgProgress!.current / bgProgress!.total) * 100)))
    : 0;

  return (
    /* Quiet Fixed-Height 24px Status Bar (zero layout shift even when OCR / Markdown runs in background) */
    <footer className="flex h-[24px] shrink-0 items-center justify-between gap-3 border-t border-[var(--hairline)] bg-[var(--shell-frame)] px-3 text-[11px] text-[var(--text-tertiary)]">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onChooseCase}
          title={casePath || '添加本地案件文件夹'}
          className="flex items-center gap-1 hover:text-[var(--text-primary)]"
        >
          <Folder size={11} strokeWidth={1.6} />
          <span className="max-w-[200px] truncate">{casePath || '添加案件文件夹'}</span>
        </button>
        {returnOriginLabel && onReturnOrigin && (
          <button
            type="button"
            onClick={onReturnOrigin}
            title="返回跳转查阅原件前的工作区位置"
            className="flex shrink-0 items-center gap-1 rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 font-medium text-[var(--accent)] transition-colors hover:opacity-85"
          >
            <CornerUpLeft size={10} strokeWidth={1.8} />
            <span>{returnOriginLabel}</span>
          </button>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        {onOpenPendingDrawer && (
          <button
            type="button"
            onClick={onOpenPendingDrawer}
            title="查看本案待核事项（合规复核、时间轴日期、原件换版引文、庭后笔录异议、待 OCR 及身份映射）"
            className={`flex items-center gap-1 transition-colors hover:text-[var(--text-primary)] ${
              pendingHighCount > 0
                ? 'font-semibold text-[var(--danger)]'
                : pendingReviewCount > 0
                ? 'font-medium text-[var(--warning)]'
                : 'text-[var(--text-tertiary)]'
            }`}
          >
            {pendingReviewCount > 0 ? (
              <AlertTriangle size={11} strokeWidth={1.7} />
            ) : (
              <CheckCircle2 size={11} strokeWidth={1.7} className="text-[var(--success)]" />
            )}
            <span className="tabular">
              {pendingReviewCount > 0 ? `待核 ${pendingReviewCount}` : '无待核'}
            </span>
          </button>
        )}

        {/* Inline zero-shift progress pill when OCR / Markdown is running, otherwise static knowledge sync gauge */}
        {isBgRunning ? (
          <button
            type="button"
            onClick={onOpenKnowledge}
            title={`${
              bgProgress!.kind === 'ocr' ? '本机离线 OCR 识别中' : 'Markdown 增量转换中'
            } ${bgProgress!.current}/${bgProgress!.total}${
              bgProgress!.fileName ? ` · ${bgProgress!.fileName}` : ''
            }`}
            className="flex items-center gap-1.5 font-medium text-[var(--accent)] hover:opacity-90"
          >
            <span className="h-[5px] w-[5px] shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />
            <span className="shrink-0">
              {bgProgress!.kind === 'ocr' ? '离线 OCR' : 'Markdown 同步'}
            </span>
            <span className="tabular shrink-0">
              {bgProgress!.current}/{bgProgress!.total}
            </span>
            <span className="h-[4px] w-[48px] shrink-0 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              <span
                className="block h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                style={{ width: `${bgPct}%` }}
              />
            </span>
            {bgProgress!.fileName && (
              <span className="hidden max-w-[140px] truncate font-normal text-[var(--text-tertiary)] lg:inline">
                {bgProgress!.fileName}
              </span>
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenKnowledge}
            title={statusTooltip}
            className={`flex items-center gap-1.5 hover:text-[var(--text-primary)] ${
              failed > 0
                ? 'font-medium text-[var(--danger)]'
                : attention > 0
                ? 'font-medium text-[var(--warning)]'
                : ''
            }`}
          >
            <span
              className={`h-[5px] w-[5px] rounded-full ${
                failed > 0
                  ? 'bg-[var(--danger)]'
                  : attention > 0
                  ? 'bg-[var(--warning)]'
                  : 'bg-[var(--success)]'
              }`}
            />
            <span className="h-[4px] w-[40px] overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              <span
                className={`block h-full rounded-full transition-[width] duration-300 ${
                  failed > 0
                    ? 'bg-[var(--danger)]'
                    : attention > 0
                    ? 'bg-[var(--warning)]'
                    : 'bg-[var(--accent)]'
                }`}
                style={{ width: `${Math.max(8, pct)}%` }}
              />
            </span>
            <span className="tabular">{mdSyncStatus}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => onOpenSettings('ai')}
          title="当前单次 AI 上下文上限（点击前往设置调整）"
          className="tabular hidden sm:inline hover:text-[var(--text-primary)]"
        >
          上下文 {Math.round((contextBudgetChars || 300000) / 10000)} 万字
        </button>
        <span className="tabular">{fileCount} 份文件</span>
        <span>⌘K</span>
      </div>
    </footer>
  );
};
