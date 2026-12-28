import React from 'react';

export interface MineruDiffState {
  fileName: string;
  relPath: string;
  existingText: string;
  mineruText: string;
  charCount: number;
  reviewVersion: string;
}

export interface MineruDiffModalProps {
  diff: MineruDiffState | null;
  saving: boolean;
  onClose: () => void;
  onKeepOriginal: () => void;
  onAdoptMineru: () => Promise<void>;
}

export const MineruDiffModal: React.FC<MineruDiffModalProps> = ({
  diff,
  saving,
  onClose,
  onKeepOriginal,
  onAdoptMineru,
}) => {
  if (!diff) return null;

  return (
    <div
      onMouseDown={(e) => {
        if (!saving && e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[84vh] w-[900px] max-w-[94vw] flex-col overflow-hidden rounded-[14px] border border-[var(--hairline-strong)] bg-[var(--bg-overlay)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--hairline)] px-4 py-3">
          <div>
            <div className="text-[14px] font-semibold text-[var(--text-primary)]">
              双源底稿核对与人工选录 · 《{diff.fileName}》
            </div>
            <div className="text-[11.5px] text-[var(--text-secondary)]">
              遵守 OCR 双源纪律：不自动覆盖原底稿，请对照金额、日期与表格结构后确认是否采用 MinerU 分稿（约 {diff.charCount} 字）
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded px-2 py-1 text-[12px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
          >
            关闭
          </button>
        </div>
        <div className="grid flex-1 grid-cols-2 divide-x divide-[var(--hairline)] overflow-hidden">
          <div className="flex min-h-0 flex-col">
            <div className="border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]">
              现有底稿（PaddleOCR / 原提取）
            </div>
            <pre className="flex-1 overflow-y-auto whitespace-pre-wrap break-words p-3 text-[12px] leading-relaxed text-[var(--text-primary)] select-text">
              {diff.existingText}
            </pre>
          </div>
          <div className="flex min-h-0 flex-col">
            <div className="border-b border-[var(--hairline)] bg-[var(--accent-soft)]/50 px-3 py-1.5 text-[11.5px] font-semibold text-[var(--accent)]">
              本机 MinerU 复杂表格分稿（待选录）
            </div>
            <pre className="flex-1 overflow-y-auto whitespace-pre-wrap break-words p-3 text-[12px] leading-relaxed text-[var(--text-primary)] select-text">
              {diff.mineruText}
            </pre>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] bg-[var(--bg-canvas)] px-4 py-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={onKeepOriginal}
            className="h-8 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            保留原底稿
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void onAdoptMineru()}
            className="h-8 rounded-[7px] bg-[var(--accent-fill)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            {saving ? '正在入卷…' : '确认采用 MinerU 分稿入卷'}
          </button>
        </div>
      </div>
    </div>
  );
};
