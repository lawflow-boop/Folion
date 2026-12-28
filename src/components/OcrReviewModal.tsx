import { copyText } from '../lib/clipboard';
import { usePreviewActions } from '../hooks/usePreviewActions';
import { isImeKey } from '../lib/keyboard';
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Loader2,
  RotateCcw,
  ScanText,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BinaryPreviewData,
  FilePreview,
  KnowledgeSummary,
  OcrIssueItem,
  TreeNode,
} from '../types';
import { backend } from '../lib/backend';
import { FileTypeIcon } from './FileTypeIcon';
import { PdfOriginalViewer } from './PdfOriginalViewer';

interface OcrReviewModalProps {
  open: boolean;
  caseId: string;
  caseName: string;
  summary: KnowledgeSummary | null;
  allFiles: TreeNode[];
  initialRelPath?: string | null;
  ocrRunning: boolean;
  onClose: () => void;
  onSetIgnored: (relPath: string, ignored: boolean, note?: string) => Promise<boolean>;
  onRetrySingleOcr: (relPath: string) => Promise<void>;
  onOpenInReading: (relPath: string) => void;
  onToast: (msg: string) => void;
}

const QUICK_IGNORE_REASONS = [
  '纯图/照片，无需文字识别',
  '空白页/无有效文字',
  '印章/签名局部图',
  '微信表情/装饰截图',
];

export const OcrReviewModal: React.FC<OcrReviewModalProps> = ({
  open,
  caseId,
  caseName,
  summary,
  allFiles,
  initialRelPath,
  ocrRunning,
  onClose,
  onSetIgnored,
  onRetrySingleOcr,
  onOpenInReading,
  onToast,
}) => {
  const [tab, setTab] = useState<'pending' | 'ignored'>('pending');
  const [selectedRelPath, setSelectedRelPath] = useState<string | null>(null);
  const [ignoreNote, setIgnoreNote] = useState<string>(QUICK_IGNORE_REASONS[0]);
  const [submittingRel, setSubmittingRel] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const [loadingPreview, setLoadingPreview] = useState(false);
  const [loadedText, setPreviewText] = useState<FilePreview | null>(null);
  const [loadedBinary, setPreviewBinary] = useState<BinaryPreviewData | null>(null);

  const pendingItems = useMemo<OcrIssueItem[]>(
    () => summary?.caseId === caseId ? summary.ocrIssues ?? [] : [],
    [caseId, summary?.caseId, summary?.ocrIssues]
  );
  const ignoredItems = useMemo<OcrIssueItem[]>(
    () => summary?.caseId === caseId ? summary.ignoredOcrItems ?? [] : [],
    [caseId, summary?.caseId, summary?.ignoredOcrItems]
  );

  const activeList = tab === 'pending' ? pendingItems : ignoredItems;

  // Sync initial selection when modal opens
  useEffect(() => {
    if (!open) return;
    setZoomed(false);
    if (initialRelPath) {
      if (pendingItems.some((i) => i.relPath === initialRelPath)) {
        setTab('pending');
        setSelectedRelPath(initialRelPath);
        return;
      }
      if (ignoredItems.some((i) => i.relPath === initialRelPath)) {
        setTab('ignored');
        setSelectedRelPath(initialRelPath);
        return;
      }
    }
    if (pendingItems.length > 0) {
      setTab('pending');
      setSelectedRelPath(pendingItems[0].relPath);
    } else if (ignoredItems.length > 0) {
      setTab('ignored');
      setSelectedRelPath(ignoredItems[0].relPath);
    } else {
      setTab('pending');
      setSelectedRelPath(null);
    }
  }, [open, initialRelPath]);

  // Keep selectedRelPath valid when activeList mutates (e.g. after ignoring/restoring/retrying an item)
  useEffect(() => {
    if (!open) return;
    setSelectedRelPath((selected) =>
      activeList.some((item) => item.relPath === selected) ? selected : activeList[0]?.relPath ?? null
    );
  }, [open, activeList]);

  const currentIdx = useMemo(
    () => activeList.findIndex((i) => i.relPath === selectedRelPath),
    [activeList, selectedRelPath]
  );
  const currentItem = currentIdx >= 0 ? activeList[currentIdx] : null;

  const currentNode = useMemo(() => {
    if (!currentItem) return null;
    return allFiles.find((f) => f.relPath === currentItem.relPath) ?? null;
  }, [currentItem, allFiles]);

  const previewText = loadedText?.path === currentNode?.path ? loadedText : null;
  const previewBinary = loadedBinary?.path === currentNode?.path ? loadedBinary : null;

  // Load binary/text preview whenever active file changes
  useEffect(() => {
    if (!open || !currentNode) {
      setPreviewText(null);
      setPreviewBinary(null);
      setLoadingPreview(false);
      return;
    }
    let cancelled = false;
    setLoadingPreview(true);
    setPreviewText(null);
    setPreviewBinary(null);
    setZoomed(false);

    (async () => {
      try {
        const textPrev = await backend.readFileText(currentNode.path);
        if (cancelled) return;
        setPreviewText(textPrev);
        const lowerExt = (
          currentNode.ext ||
          currentNode.name.split('.').pop() ||
          ''
        ).toLowerCase();
        const isImageExt = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'heif'].includes(
          lowerExt
        );
        if (textPrev.hasNativePreview || isImageExt || lowerExt === 'pdf') {
          const bin = await backend.readFileBinaryDataUrl(currentNode.path);
          if (!cancelled) setPreviewBinary(bin);
        }
      } catch {
        if (!cancelled) setPreviewText(null);
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, currentNode?.path]);

  // Keyboard navigation: Esc closes, Left/Right moves between files
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (inInput || activeList.length <= 1) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = currentIdx > 0 ? currentIdx - 1 : activeList.length - 1;
        setSelectedRelPath(activeList[prevIdx].relPath);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = currentIdx < activeList.length - 1 ? currentIdx + 1 : 0;
        setSelectedRelPath(activeList[nextIdx].relPath);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeList, currentIdx, onClose]);

  const actions = usePreviewActions(caseId, currentNode ?? undefined, onToast);
  if (!open) return null;

  const goPrev = () => {
    if (activeList.length <= 1) return;
    const prevIdx = currentIdx > 0 ? currentIdx - 1 : activeList.length - 1;
    setSelectedRelPath(activeList[prevIdx].relPath);
  };

  const goNext = () => {
    if (activeList.length <= 1) return;
    const nextIdx = currentIdx < activeList.length - 1 ? currentIdx + 1 : 0;
    setSelectedRelPath(activeList[nextIdx].relPath);
  };

  const handleIgnoreCurrent = async () => {
    if (!currentItem || !currentNode || ocrRunning || submittingRel) return;
    const targetRel = currentItem.relPath;
    // Compute next item BEFORE removing current so review flows smoothly without losing place
    const nextCandidate =
      activeList[currentIdx + 1]?.relPath ||
      activeList[currentIdx - 1]?.relPath ||
      null;
    setSubmittingRel(targetRel);
    try {
      if (!(await onSetIgnored(targetRel, true, ignoreNote))) return;
      if (nextCandidate) setSelectedRelPath(nextCandidate);
    } finally {
      setSubmittingRel(null);
    }
  };

  const handleRestoreCurrent = async () => {
    if (!currentItem || !currentNode || ocrRunning || submittingRel) return;
    const targetRel = currentItem.relPath;
    const nextCandidate =
      activeList[currentIdx + 1]?.relPath ||
      activeList[currentIdx - 1]?.relPath ||
      null;
    setSubmittingRel(targetRel);
    try {
      if (!(await onSetIgnored(targetRel, false))) return;
      if (nextCandidate) setSelectedRelPath(nextCandidate);
    } finally {
      setSubmittingRel(null);
    }
  };

  const handleRetryCurrent = async () => {
    if (!currentItem || !currentNode || ocrRunning || submittingRel) return;
    setSubmittingRel(currentItem.relPath);
    try {
      await onRetrySingleOcr(currentItem.relPath);
    } finally {
      setSubmittingRel(null);
    }
  };

  const isImageBinary = Boolean(previewBinary && previewBinary.mime.startsWith('image/'));
  const isPdfBinary = Boolean(previewBinary && previewBinary.mime === 'application/pdf');

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/28 p-4 backdrop-blur-[4px]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="扫描件 OCR 待核逐份核查"
        onClick={(e) => e.stopPropagation()}
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="flex h-[84vh] max-h-[820px] w-full max-w-[1060px] flex-col overflow-hidden rounded-[14px] border border-[var(--hairline-strong)] bg-[var(--bg-overlay)]"
      >
        {/* Top Modal Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] bg-[var(--bg-paper)] px-5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ScanText size={16} strokeWidth={1.7} className="shrink-0 text-[var(--accent)]" />
              <h2 className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                扫描件 / 图片 OCR 待核核查
              </h2>
              <span className="tabular rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning)]">
                待核 {pendingItems.length} 份
              </span>
              {ignoredItems.length > 0 && (
                <span className="tabular rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  已忽略 {ignoredItems.length} 份
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-tertiary)]">
              {caseName} · 弹窗内连续核查原件，纯图或空白页可直接忽略消账（支持 ← / → 切换，Esc 关闭）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭核查弹窗"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.97]"
          >
            <X size={15} strokeWidth={1.6} />
          </button>
        </header>

        {/* Main Split Body: Left Queue + Right Live Preview & Actions */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Queue Rail */}
          <aside className="flex w-[276px] shrink-0 flex-col border-r border-[var(--hairline)] bg-[var(--bg-sidebar)]">
            <div className="border-b border-[var(--hairline)] p-2.5">
              <div className="grid grid-cols-2 rounded-[7px] bg-[var(--bg-subtle)] p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => setTab('pending')}
                  className={`tabular rounded-[5px] py-1 font-medium transition-colors ${
                    tab === 'pending'
                      ? 'bg-[var(--bg-paper)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  待核（{pendingItems.length}）
                </button>
                <button
                  type="button"
                  onClick={() => setTab('ignored')}
                  className={`tabular rounded-[5px] py-1 font-medium transition-colors ${
                    tab === 'ignored'
                      ? 'bg-[var(--bg-paper)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  已忽略（{ignoredItems.length}）
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1">
              {activeList.length === 0 ? (
                <div className="px-3 py-10 text-center text-[12px] text-[var(--text-tertiary)]">
                  {tab === 'pending' ? '暂无待核扫描件' : '暂无已忽略项'}
                </div>
              ) : (
                activeList.map((item, idx) => {
                  const isAct = item.relPath === selectedRelPath;
                  return (
                    <button
                      key={item.relPath}
                      type="button"
                      onClick={() => setSelectedRelPath(item.relPath)}
                      className={`w-full rounded-[8px] px-2.5 py-2 text-left transition-colors ${
                        isAct
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-border)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="tabular w-4 shrink-0 text-[10.5px] text-[var(--text-tertiary)]">
                          {idx + 1}.
                        </span>
                        <FileTypeIcon name={item.fileName} size={13} />
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-primary)]">
                          {item.fileName}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-1.5 pl-5">
                        <span className="min-w-0 truncate text-[10.5px] text-[var(--text-tertiary)]">
                          {item.reason ||
                            (item.status === 'ocr_failed'
                              ? 'OCR 执行失败'
                              : item.status === 'ocr_ignored'
                              ? '已核验无文字'
                              : '未识别到文字')}
                        </span>
                        <span
                          className={`shrink-0 rounded-[4px] px-1 py-0.2 text-[9.5px] font-medium ${
                            item.status === 'ocr_failed'
                              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                              : item.status === 'ocr_ignored'
                              ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                              : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                          }`}
                        >
                          {item.status === 'ocr_failed'
                            ? '失败'
                            : item.status === 'ocr_ignored'
                            ? '已忽略'
                            : '无文字'}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Live Preview & Continuous Review Controls */}
          <section className="flex min-w-0 flex-1 flex-col bg-[var(--bg-viewport)]">
            {!currentItem ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <CheckCircle2
                  size={34}
                  strokeWidth={1.5}
                  className="mb-3 text-[var(--success)]"
                />
                <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                  {tab === 'pending'
                    ? '全部待核扫描件已核查完毕'
                    : '当前没有已忽略的扫描件'}
                </div>
                <p className="mt-1.5 max-w-[360px] text-[12.5px] text-[var(--text-secondary)]">
                  {tab === 'pending'
                    ? '所有未识别到文字或失败项已处理，不再打扰后续阅卷与研判。'
                    : '在「待核」页将纯图或空白页标记为忽略后，会集中收纳于此，随时可恢复。'}
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="mt-4 h-8 rounded-[7px] bg-[var(--accent-fill)] px-4 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)] active:scale-[0.97]"
                >
                  完成并关闭
                </button>
              </div>
            ) : (
              <>
                {/* Item Header & Prev/Next Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--bg-paper)] px-4 py-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <FileTypeIcon name={currentItem.fileName} size={15} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                          {currentItem.fileName}
                        </span>
                        <span className="tabular shrink-0 rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                          {currentIdx + 1} / {activeList.length}
                        </span>
                      </div>
                      <div
                        className="truncate text-[11px] text-[var(--text-tertiary)]"
                        title={currentItem.relPath}
                      >
                        {currentItem.relPath}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {isImageBinary && (
                      <button
                        type="button"
                        onClick={() => setZoomed((z) => !z)}
                        className="flex h-7 items-center gap-1 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                      >
                        {zoomed ? <ZoomOut size={12} /> : <ZoomIn size={12} />}
                        <span>{zoomed ? '适屏' : '放大'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenInReading(currentItem.relPath);
                      }}
                      className="flex h-7 items-center gap-1 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.97]"
                    >
                      <BookOpen size={12} />
                      <span>去阅卷区打开</span>
                    </button>
                    <div className="flex items-center overflow-hidden rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)]">
                      <button
                        type="button"
                        disabled={activeList.length <= 1}
                        onClick={goPrev}
                        title="上一份 (←)"
                        className="flex h-7 items-center gap-0.5 border-r border-[var(--hairline)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 active:scale-[0.97]"
                      >
                        <ChevronLeft size={13} />
                        <span>上一份</span>
                      </button>
                      <button
                        type="button"
                        disabled={activeList.length <= 1}
                        onClick={goNext}
                        title="下一份 (→)"
                        className="flex h-7 items-center gap-0.5 px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 active:scale-[0.97]"
                      >
                        <span>下一份</span>
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Status Reason Strip */}
                <div
                  className={`flex items-center gap-2 border-b px-4 py-1.5 text-[11.5px] ${
                    currentItem.status === 'ocr_failed'
                      ? 'border-[var(--danger)]/20 bg-[var(--danger-soft)] text-[var(--danger)]'
                      : currentItem.status === 'ocr_ignored'
                      ? 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      : 'border-[var(--warning)]/20 bg-[var(--warning-soft)] text-[var(--warning)]'
                  }`}
                >
                  <AlertCircle size={13} className="shrink-0" />
                  <span className="truncate">
                    {currentItem.status === 'ocr_ignored'
                      ? `忽略备注：${currentItem.reason || '人工核验确认为纯图/空白页'}`
                      : currentItem.reason ||
                        (currentItem.status === 'ocr_failed'
                          ? '本机 OCR 执行失败，请查看原件确认是否损坏或重试'
                          : '本机 OCR 未识别到文字（可能为空白页、纯图/印章或图像模糊），请核验原件')}
                  </span>
                </div>

                {/* Original Image / PDF Viewport */}
                <div className="min-h-0 flex-1 overflow-auto p-5">
                  {!currentNode ? (
                    <div className="text-center text-[12.5px] text-[var(--warning)]">
                      未找到该路径的原件，请重新同步案卷后核对。
                    </div>
                  ) : loadingPreview ? (
                    <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-[12.5px] text-[var(--text-tertiary)]">
                      <Loader2 size={20} className="animate-spin text-[var(--accent)]" />
                      <span>正在加载原件图像…</span>
                    </div>
                  ) : isImageBinary && previewBinary ? (
                    <div className="flex min-h-full items-center justify-center">
                      <img
                        src={previewBinary.dataUrl}
                        alt={currentItem.fileName}
                        style={{ boxShadow: 'var(--shadow-paper)' }}
                        className={`rounded-[8px] bg-[var(--bg-paper)] object-contain ${
                          zoomed ? 'max-w-none' : 'max-h-[54vh] max-w-full'
                        }`}
                      />
                    </div>
                  ) : isPdfBinary && previewBinary && currentNode ? (
                    <PdfOriginalViewer
                      filePath={currentNode.path}
                      fileName={currentNode.name}
                      dataUrl={previewBinary.dataUrl}
                      {...actions}
                      onCopyWithCitation={(text, src) => {
                        void copyText(`“${text}”（${src}）`, onToast, `已带出处复制：${src}`);
                      }}
                    />
                  ) : (
                    <div
                      style={{ boxShadow: 'var(--shadow-paper)' }}
                      className="mx-auto max-w-[640px] whitespace-pre-wrap rounded-[8px] bg-[var(--bg-paper)] p-5 text-[13px] leading-relaxed text-[var(--text-primary)]"
                    >
                      {previewText?.content || '该文件暂无法在弹窗内预览，可点击上方「去阅卷区打开」。'}
                    </div>
                  )}
                </div>

                {/* Bottom Action Strip */}
                <footer className="shrink-0 border-t border-[var(--hairline)] bg-[var(--bg-paper)] px-4 py-3">
                  {tab === 'pending' ? (
                    <div className="flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-[var(--text-tertiary)]">忽略备注：</span>
                        {QUICK_IGNORE_REASONS.map((reason) => (
                          <button
                            key={reason}
                            type="button"
                            onClick={() => setIgnoreNote(reason)}
                            className={`rounded-[5px] px-2 py-0.5 transition-colors ${
                              ignoreNote === reason
                                ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {reason}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={!currentNode || ocrRunning || Boolean(submittingRel)}
                          onClick={() => void handleRetryCurrent()}
                          className="flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 active:scale-[0.97]"
                        >
                          {ocrRunning || submittingRel === currentItem.relPath ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <ScanText size={13} />
                          )}
                          <span>仅重试本份 OCR</span>
                        </button>
                        <button
                          type="button"
                          disabled={!currentNode || loadingPreview || ocrRunning || Boolean(submittingRel)}
                          onClick={() => void handleIgnoreCurrent()}
                          className="flex h-8 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50 active:scale-[0.97]"
                        >
                          <EyeOff size={13} />
                          <span>
                            {activeList.length > 1
                              ? '确认无文字 · 忽略并看下一份'
                              : '确认无文字 · 忽略并完成'}
                          </span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] text-[var(--text-tertiary)]">
                        已忽略文件不会参与 OCR 队列，若原件内容发生变更将自动重新识别。
                      </span>
                      <button
                        type="button"
                        disabled={!currentNode || loadingPreview || ocrRunning || Boolean(submittingRel)}
                        onClick={() => void handleRestoreCurrent()}
                        className="flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 active:scale-[0.97]"
                      >
                        <RotateCcw size={13} />
                        <span>恢复为待核</span>
                      </button>
                    </div>
                  )}
                </footer>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
