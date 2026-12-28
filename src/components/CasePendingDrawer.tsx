import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ScanText,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { PendingReviewCategory, PendingReviewItem } from '../lib/pendingReview';

interface CasePendingDrawerProps {
  open: boolean;
  caseName: string;
  items: PendingReviewItem[];
  onClose: () => void;
  onOpenHearing: (target: NonNullable<PendingReviewItem['hearingTarget']>) => void;
  onOpenKnowledge: () => void;
  onOpenOcrReview?: () => void;
  onOpenIdentitySettings: () => void;
}

function categoryIcon(cat: PendingReviewCategory) {
  switch (cat) {
    case 'identity_conflict':
      return ShieldAlert;
    case 'post_hearing':
      return ClipboardCheck;
    case 'ocr_pending':
      return ScanText;
  }
}

function categoryBadge(cat: PendingReviewCategory): string {
  switch (cat) {
    case 'identity_conflict':
      return '身份映射';
    case 'post_hearing':
      return '庭后笔录';
    case 'ocr_pending':
      return '离线 OCR';
  }
}

export const CasePendingDrawer: React.FC<CasePendingDrawerProps> = ({
  open,
  caseName,
  items,
  onClose,
  onOpenHearing,
  onOpenKnowledge,
  onOpenOcrReview,
  onOpenIdentitySettings,
}) => {
  if (!open) return null;

  const highCount = items.filter((i) => i.severity === 'high').length;

  const handleAction = (item: PendingReviewItem) => {
    onClose();
    if (item.category === 'identity_conflict') {
      onOpenIdentitySettings();
    } else if (item.category === 'ocr_pending') {
      if ((item.id === 'ocr-empty' || item.id === 'ocr-failed') && onOpenOcrReview) {
        onOpenOcrReview();
      } else {
        onOpenKnowledge();
      }
    } else if (item.category === 'post_hearing') {
      if (item.hearingTarget) onOpenHearing(item.hearingTarget);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/22 backdrop-blur-[2px]"
    >
      <div
        role="dialog"
        aria-label="本案待核事项"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[440px] flex-col border-l border-[var(--hairline-strong)] bg-[var(--bg-overlay)] shadow-[var(--shadow-modal)]"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--hairline)] px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <AlertTriangle
                size={15}
                strokeWidth={1.7}
                className={highCount > 0 ? 'text-[var(--danger)]' : 'text-[var(--accent)]'}
              />
              <h2 className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                本案待核事项
              </h2>
              <span className="tabular rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                {items.length} 项
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-tertiary)]">
              {caseName} · 核对案件身份、文字识别及庭审记录
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭本案待核事项"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X size={15} strokeWidth={1.6} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <CheckCircle2 size={28} strokeWidth={1.5} className="mb-2.5 text-[var(--success)]" />
              <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                当前案件暂无待核风险项
              </div>
              <p className="mt-1 max-w-[280px] text-[12px] text-[var(--text-tertiary)]">
                当前已加载的资料中没有待办记录。
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => {
                const Icon = categoryIcon(item.category);
                return (
                  <div
                    key={item.id}
                    className="space-y-2 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Icon
                          size={14}
                          strokeWidth={1.7}
                          className={
                            item.severity === 'high'
                              ? 'shrink-0 text-[var(--danger)]'
                              : 'shrink-0 text-[var(--warning)]'
                          }
                        />
                        <span
                          className={`shrink-0 rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium ${
                            item.severity === 'high'
                              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                              : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                          }`}
                        >
                          {categoryBadge(item.category)}
                        </span>
                        <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                          {item.title}
                        </span>
                      </div>
                    </div>

                    {item.detail && (
                      <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                        {item.detail}
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => handleAction(item)}
                        className="rounded-[6px] bg-[var(--accent-fill)] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                      >
                        {item.actionLabel}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
