import { copyText } from '../lib/clipboard';
import { usePreviewActions } from '../hooks/usePreviewActions';
import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, GripHorizontal, Loader2, X } from 'lucide-react';
import type { BinaryPreviewData, FilePreview, TreeNode } from '../types';
import { backend, isTauri } from '../lib/backend';
import { FileTypeIcon } from './FileTypeIcon';
import { PdfOriginalViewer } from './PdfOriginalViewer';
import { DocxOriginalViewer } from './DocxOriginalViewer';

interface FloatingEvidencePanelProps {
  file: TreeNode;
  caseId: string;
  binary: BinaryPreviewData | null;
  preview: FilePreview | null;
  loading?: boolean;
  locatedPage?: number | null;
  onOpenInReading?: () => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

/**
 * Non-blocking, freely draggable & resizable floating evidence preview panel.
 * Reused across HearingCockpit and CaseDeliverablesPane (e.g. Timeline / Legal Graph)
 * so lawyers can inspect source exhibits in place without leaving their current view.
 */
export const FloatingEvidencePanel: React.FC<FloatingEvidencePanelProps> = ({
  file,
  caseId,
  binary,
  preview,
  loading = false,
  locatedPage = null,
  onOpenInReading,
  onClose,
  onToast,
}) => {
  const actions = usePreviewActions(caseId, file, onToast);
  const [rect, setRect] = useState(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const width = Math.min(720, Math.max(460, Math.round(vw * 0.48)));
    const height = Math.min(700, Math.max(440, Math.round(vh * 0.74)));
    const x = Math.max(24, Math.min(vw - width - 24, Math.round(vw - width - 48)));
    const y = Math.max(58, Math.round((vh - height) / 2));
    return { x, y, width, height };
  });

  const dragRef = useRef<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (d.mode === 'move') {
        const nextX = Math.max(12, Math.min(vw - 160, d.origX + dx));
        const nextY = Math.max(48, Math.min(vh - 80, d.origY + dy));
        setRect((prev) => ({ ...prev, x: nextX, y: nextY }));
      } else {
        const nextW = Math.max(380, Math.min(vw - d.origX - 12, d.origW + dx));
        const nextH = Math.max(300, Math.min(vh - d.origY - 12, d.origH + dy));
        setRect((prev) => ({ ...prev, width: nextW, height: nextH }));
      }
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const startDrag = (mode: 'move' | 'resize', e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.x,
      origY: rect.y,
      origW: rect.width,
      origH: rect.height,
    };
  };

  const isImageBinary = Boolean(binary && binary.mime.startsWith('image/'));

  return (
    <div
      style={{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        boxShadow: 'var(--shadow-modal)',
      }}
      className="fixed z-[60] flex flex-col overflow-hidden rounded-[12px] border border-[var(--hairline-strong)] bg-[var(--bg-overlay)]"
    >
      {/* Draggable Header */}
      <div
        onMouseDown={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('button')) return;
          startDrag('move', e);
        }}
        title="按住标题栏可自由拖动位置，不阻挡操作背后的页面内容"
        className="flex shrink-0 cursor-move items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--bg-paper)] px-3.5 py-2.5 select-none"
      >
        <div className="flex min-w-0 items-center gap-2">
          <GripHorizontal size={13} className="shrink-0 text-[var(--text-tertiary)]" />
          <FileTypeIcon name={file.name} size={15} />
          <strong className="truncate text-[12.5px] text-[var(--text-primary)]" title={file.relPath}>
            {file.name}
          </strong>
          {locatedPage && locatedPage > 0 && (
            <span className="tabular shrink-0 rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--accent)]">
              第 {locatedPage} 页
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onOpenInReading && (
            <button
              type="button"
              title="切换到完整阅卷工作台打开此文件"
              onClick={onOpenInReading}
              className="flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.97]"
            >
              <BookOpen size={12} strokeWidth={1.6} />
              <span>切到阅卷区</span>
            </button>
          )}
          {isTauri() && (
            <button
              type="button"
              title="弹出为系统独立窗口（支持置顶与跨屏）"
              onClick={() => {
                backend
                  .openDocumentPopoutWindow({
                    caseId,
                    filePath: file.path,
                    fileName: file.name,
                    relPath: file.relPath,
                    readonly: file.readonly,
                  })
                  .then(() => onClose())
                  .catch((err) => onToast(`独立窗口打开失败：${String(err)}`));
              }}
              className="flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.97]"
            >
              <ExternalLink size={12} strokeWidth={1.6} />
              <span>独立窗口</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.97]"
          >
            <span>Esc 关闭</span>
            <X size={13} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      {/* Scrollable Evidence Content */}
      <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-viewport)] p-4">
        {loading && !binary && !preview ? (
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 text-[12.5px] text-[var(--text-tertiary)]">
            <Loader2 size={18} className="animate-spin text-[var(--accent)]" />
            <span>正在加载原件预览…</span>
          </div>
        ) : binary && binary.mime === 'application/pdf' ? (
          <PdfOriginalViewer
            filePath={file.path}
            fileName={file.name}
            dataUrl={binary.dataUrl}
            locatedPage={locatedPage}
            {...actions}
            onCopyWithCitation={(text, src) => {
              void copyText(`“${text}”（${src}）`, onToast, `已带出处复制：${src}`);
            }}
          />
        ) : binary && binary.mime.includes('wordprocessingml') ? (
          <DocxOriginalViewer
            filePath={file.path}
            fileName={file.name}
            dataUrl={binary.dataUrl}
            {...actions}
            onCopyWithCitation={(text, src) => {
              void copyText(`“${text}”（${src}）`, onToast, `已带出处复制：${src}`);
            }}
          />
        ) : isImageBinary && binary ? (
          <div className="flex flex-col items-center gap-3">
            <img
              src={binary.dataUrl}
              alt={file.name}
              style={{ boxShadow: 'var(--shadow-paper)' }}
              className="max-w-full rounded-[8px] bg-[var(--bg-paper)] object-contain"
            />
            {preview?.content && (
              <div
                style={{ boxShadow: 'var(--shadow-paper)' }}
                className="w-full select-text whitespace-pre-wrap rounded-[8px] bg-[var(--bg-paper)] p-4 text-[12.5px] leading-[1.75] text-[var(--text-secondary)]"
              >
                <div className="mb-1.5 text-[11px] font-semibold text-[var(--text-tertiary)]">
                  OCR 识别文本对照
                </div>
                {preview.content}
              </div>
            )}
          </div>
        ) : (
          <div
            style={{ boxShadow: 'var(--shadow-paper)' }}
            className="select-text whitespace-pre-wrap rounded-[8px] bg-[var(--bg-paper)] p-5 text-[13.5px] leading-[1.82] text-[var(--text-primary)]"
          >
            {preview?.content || '暂无法加载此文件的原件预览'}
          </div>
        )}
      </div>

      {/* Bottom-right resize grip */}
      <div
        onMouseDown={(e) => startDrag('resize', e)}
        title="拖拽调整预览窗口大小"
        className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize"
      >
        <span className="absolute right-1 bottom-1 block h-2 w-2 border-r-2 border-b-2 border-[var(--text-quaternary)]" />
      </div>
    </div>
  );
};
