import { isImeKey } from '../lib/keyboard';
import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import { Copy, Crop, Download, MessageSquarePlus, Sparkles, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { AnnotationItem, AnnotationTag, HighlightRect } from '../types';
import {
  computeTextLayerCssVars,
  extractTextLayerSelection,
  resolveTextLayerLang,
  type PageGroupedRects,
} from '../lib/pdfSelection';

const COLOR_TAG_MAP: Record<AnnotationItem['color'], AnnotationTag> = {
  'hl-green': '有利事实',
  'hl-rose': '不利风险',
  'hl-yellow': '待核疑点',
  'hl-blue': '程序节点',
};

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PageBacklink {
  page: number;
  source: string;
  summary: string;
}

interface PdfOriginalViewerProps {
  filePath: string;
  fileName: string;
  dataUrl: string;
  annotations: AnnotationItem[];
  backlinks?: PageBacklink[];
  locatedPage?: number | null;
  locatedToken?: number;
  onAddAnnotation: (anno: Omit<AnnotationItem, 'id' | 'createdAt'>) => void;
  onExportAnnotatedPdf?: () => void;
  onCopyWithCitation: (text: string, sourceLabel: string) => void;
  onAskPiWithQuote: (quote: string, sourceLabel: string) => void;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export const PdfOriginalViewer: React.FC<PdfOriginalViewerProps> = ({
  filePath,
  fileName,
  dataUrl,
  annotations,
  backlinks = [],
  locatedPage,
  locatedToken,
  onAddAnnotation,
  onExportAnnotatedPdf,
  onCopyWithCitation,
  onAskPiWithQuote,
}) => {
  const viewerRootRef = useRef<HTMLDivElement>(null);
  const [numPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1.0); // 1.0 = standard A4 visual size (640px wide)
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selPop, setSelPop] = useState<{
    x: number;
    y: number;
    text: string;
    page: number;
    rects: HighlightRect[];
    pageGroups: PageGroupedRects[];
  } | null>(null);
  const [noteInputOpen, setNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [cropMode, setCropMode] = useState(false);
  const [pendingArea, setPendingArea] = useState<{
    page: number;
    rect: HighlightRect;
    imageDataUrl: string;
    color: AnnotationItem['color'];
    note: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setPdfDoc(null);
    setNumPages(0);
    setSelPop(null);
    setPendingArea(null);
    let bytes: Uint8Array;
    try {
      bytes = dataUrlToUint8Array(dataUrl);
      if (!bytes.length) throw new Error('empty');
    } catch {
      setError('无法读取 PDF 数据，请检查文件后重试');
      return;
    }
    const task = pdfjsLib.getDocument({
      data: bytes,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
    });
    task.promise
      .then((doc) => {
        if (!cancelled) {
          setPdfDoc(doc);
          setNumPages(doc.numPages);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(`PDF 渲染失败：${String(e)}`);
      });
    return () => {
      cancelled = true;
      task.destroy().catch(() => {});
    };
  }, [dataUrl]);

  useEffect(() => {
    if (!locatedPage) return;
    const el = viewerRootRef.current?.querySelector(
      `[data-pdf-page="${locatedPage}"]`
    ) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [locatedPage, locatedToken, pdfDoc]);

  const zoomAnchor = useRef<{ scroller: HTMLElement; page: HTMLElement; ratio: number } | null>(null);
  const changeZoom = (next: number) => {
    const root = viewerRootRef.current;
    if (!root || next === zoom) return;
    let scroller = root.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    if (scroller) {
      const center = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
      for (const page of root.querySelectorAll<HTMLElement>('[data-pdf-page]')) {
        const box = page.getBoundingClientRect();
        if (box.bottom >= center && box.height > 0) {
          zoomAnchor.current = { scroller, page, ratio: (center - box.top) / box.height };
          break;
        }
      }
    }
    setZoom(next);
  };
  React.useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    if (!anchor) return;
    zoomAnchor.current = null;
    const { scroller, page, ratio } = anchor;
    const box = page.getBoundingClientRect();
    const center = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
    scroller.scrollTop += box.top + ratio * box.height - center;
  }, [zoom]);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    const rootEl = viewerRootRef.current;
    if (!rootEl || !sel || sel.isCollapsed || !sel.toString().trim()) {
      setSelPop(null);
      return;
    }
    const range = sel.getRangeAt(0);
    // Split-pane safety: ignore selections whose anchor/start is outside this PdfOriginalViewer
    if (!rootEl.contains(range.startContainer)) {
      setSelPop(null);
      return;
    }
    const { text, pageGroups, anchorBox } = extractTextLayerSelection(range, rootEl);
    if (pageGroups.length === 0 || !text) {
      setSelPop(null);
      return;
    }
    const primary = pageGroups[0];
    const box = anchorBox || range.getBoundingClientRect();
    const boxWidth = box.right - box.left;
    setSelPop({
      x: Math.max(24, box.left + boxWidth / 2 - 140),
      y: Math.max(58, box.top - 44),
      text,
      page: primary.page,
      rects: primary.rects,
      pageGroups,
    });
  };

  const applyHighlight = (
    color: AnnotationItem['color'],
    customNote?: string
  ) => {
    if (!selPop) return;
    const baseNote = (customNote || '').trim() || `${COLOR_TAG_MAP[color]}标记`;
    const quoteText = selPop.text.slice(0, 120);
    const groups = selPop.pageGroups.length > 0 ? selPop.pageGroups : [{ page: selPop.page, rects: selPop.rects }];
    for (let idx = 0; idx < groups.length; idx++) {
      const g = groups[idx];
      onAddAnnotation({
        filePath,
        fileName,
        paraIndex: Math.max(0, g.page - 1),
        page: g.page,
        rects: g.rects,
        kind: 'text',
        tag: COLOR_TAG_MAP[color],
        color,
        quote: groups.length > 1 ? `${quoteText}（跨页 ${idx + 1}/${groups.length}）` : quoteText,
        note: baseNote,
      });
    }
    window.getSelection()?.removeAllRanges();
    setSelPop(null);
    setNoteInputOpen(false);
    setNoteDraft('');
  };

  const confirmAreaCrop = () => {
    if (!pendingArea) return;
    onAddAnnotation({
      filePath,
      fileName,
      paraIndex: Math.max(0, pendingArea.page - 1),
      page: pendingArea.page,
      rects: [pendingArea.rect],
      kind: 'area',
      imageDataUrl: pendingArea.imageDataUrl,
      tag: COLOR_TAG_MAP[pendingArea.color],
      color: pendingArea.color,
      quote: `[原件区域截图 · 第 ${pendingArea.page} 页]`,
      note: pendingArea.note.trim() || `原件框选摘录（第 ${pendingArea.page} 页）`,
    });
    setPendingArea(null);
  };

  if (error) {
    return (
      <div className="mx-auto mt-16 max-w-[440px] rounded-[10px] bg-[var(--bg-paper)] p-6 text-center text-[13px] text-[var(--danger)]">
        {error}
      </div>
    );
  }

  return (
    <div
      ref={viewerRootRef}
      className="relative flex flex-col items-center pb-14"
      onMouseUp={(e) => {
        // A mouseup in the toolbar is not a new document selection.
        // Closing it here would unmount the button before its click.
        if (!(e.target as Element).closest('[data-pdf-sel-pop]')) handleMouseUp();
      }}
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('[data-pdf-sel-pop]')) {
          setSelPop(null);
        } else if ((e.target as Element).closest('button')) {
          e.preventDefault();
        }
      }}
    >
      {/* Floating compact PDF zoom & page bar */}
      <div className="sticky top-0 z-10 mb-4 flex select-none items-center gap-2 rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-toolbar)] px-3 py-1 text-[12px] backdrop-blur-md">
        <span className="tabular text-[var(--text-secondary)]">
          共 {numPages || '…'} 页（原件视图）
        </span>
        <span className="h-3.5 w-[1px] bg-[var(--hairline-strong)]" />
        <button
          type="button"
          onClick={() => setCropMode((v) => !v)}
          title="框选扫描件局部（公章、签名、表格、金额行）截图摘录；平时也可按住 Option 键直接拖拽框选"
          className={`flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-medium transition-colors ${
            cropMode
              ? 'bg-[var(--accent-fill)] text-white'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Crop size={12} strokeWidth={1.7} />
          <span>{cropMode ? '框选截图中（拖拽）' : '框选截图'}</span>
        </button>
        <span className="h-3.5 w-[1px] bg-[var(--hairline-strong)]" />
        <button
          type="button"
          onClick={() => changeZoom(Math.max(0.65, +(zoom - 0.15).toFixed(2)))}
          title="缩小"
          className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <ZoomOut size={13} strokeWidth={1.6} />
        </button>
        <span className="tabular w-[42px] text-center font-medium">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => changeZoom(Math.min(2.0, +(zoom + 0.15).toFixed(2)))}
          title="放大"
          className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <ZoomIn size={13} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          onClick={() => changeZoom(1.0)}
          title="恢复默认 A4 尺寸"
          className={`rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium ${
            zoom === 1.0
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          A4
        </button>
        {onExportAnnotatedPdf && annotations.length > 0 && (
          <>
            <span className="h-3.5 w-[1px] bg-[var(--hairline-strong)]" />
            <button
              type="button"
              onClick={onExportAnnotatedPdf}
              title="将当前高亮与框选批注写入标准 PDF 注释层并另存为「_批注版.pdf」（原件不变）"
              className="flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
            >
              <Download size={12} strokeWidth={1.7} />
              <span>导出批注版 ({annotations.length})</span>
            </button>
          </>
        )}
      </div>

      {/* Render all PDF pages with Canvas + TextLayer + Highlight Overlay */}
      <div className="flex flex-col items-center gap-5">
        {pdfDoc &&
          Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => (
            <PdfPageCanvas
              key={pageNum}
              pdfDoc={pdfDoc}
              pageNum={pageNum}
              zoom={zoom}
              cropMode={cropMode}
              pageAnnotations={annotations.filter((a) => a.page === pageNum)}
              pageBacklinks={backlinks.filter((b) => b.page === pageNum)}
              onAreaCaptured={(page, rect, imageDataUrl) => {
                setPendingArea({
                  page,
                  rect,
                  imageDataUrl,
                  color: 'hl-green',
                  note: '',
                });
              }}
            />
          ))}
      </div>

      {/* Area Crop Confirmation Popover */}
      {pendingArea && (
        <div
          data-pdf-sel-pop
          className="fixed bottom-6 left-1/2 z-50 w-[380px] -translate-x-1/2 rounded-[12px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] p-3.5 text-[12.5px] shadow-2xl"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-[var(--text-primary)]">
              原件区域截图摘录 · 第 {pendingArea.page} 页
            </span>
            <button
              type="button"
              onClick={() => setPendingArea(null)}
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
            >
              <X size={13} />
            </button>
          </div>
          <div className="mb-2.5 max-h-[140px] overflow-hidden rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-1.5 flex items-center justify-center">
            <img
              src={pendingArea.imageDataUrl}
              alt="框选原件区域"
              className="max-h-[126px] max-w-full rounded object-contain"
            />
          </div>
          <div className="mb-2 flex items-center gap-1.5">
            {(
              [
                ['hl-green', 'var(--hl-green-dot)', '有利事实'],
                ['hl-rose', 'var(--hl-rose-dot)', '不利风险'],
                ['hl-yellow', 'var(--hl-yellow-dot)', '待核疑点'],
                ['hl-blue', 'var(--hl-blue-dot)', '程序节点'],
              ] as const
            ).map(([cls, hex, label]) => (
              <button
                key={cls}
                type="button"
                onClick={() => setPendingArea((p) => (p ? { ...p, color: cls } : null))}
                className={`flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  pendingArea.color === cls
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: hex }} />
                <span>{label}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              autoFocus
              value={pendingArea.note}
              onChange={(e) =>
                setPendingArea((p) => (p ? { ...p, note: e.target.value } : null))
              }
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  confirmAreaCrop();
                } else if (e.key === 'Escape') {
                  setPendingArea(null);
                }
              }}
              placeholder="输入批注说明（如：甲方签章页 / 付款金额核对）…"
              className="h-8 flex-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              onClick={confirmAreaCrop}
              className="h-8 rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              保存摘录
            </button>
          </div>
        </div>
      )}

      {/* Floating Selection Toolbar right on top of original PDF */}
      {selPop && (
        <div
          data-pdf-sel-pop
          style={{
            position: 'fixed',
            left: selPop.x,
            top: selPop.y,
            boxShadow: 'var(--shadow-popover)',
          }}
          className="z-50 flex items-center gap-1.5 rounded-[10px] bg-[var(--bg-toast)] px-2.5 py-1.5 text-white backdrop-blur-md"
        >
          {(
            [
              ['hl-green', 'var(--hl-green-swatch)', '有利事实（绿）'],
              ['hl-rose', 'var(--hl-rose-swatch)', '不利风险（红）'],
              ['hl-yellow', 'var(--hl-yellow-swatch)', '待核疑点（黄）'],
              ['hl-blue', 'var(--hl-blue-swatch)', '程序节点（蓝）'],
            ] as const
          ).map(([cls, hex, title]) => (
            <button
              key={cls}
              type="button"
              title={title}
              onClick={() => applyHighlight(cls)}
              style={{ background: hex }}
              className="h-[17px] w-[17px] rounded-full border border-white/40 hover:scale-110"
            />
          ))}
          <span className="mx-0.5 h-3.5 w-[1px] bg-white/20" />
          <button
            type="button"
            onClick={() => {
              onCopyWithCitation(selPop.text, `《${fileName}》第 ${selPop.page} 页`);
              setSelPop(null);
            }}
            className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] text-white/90 hover:bg-white/15"
          >
            <Copy size={11} strokeWidth={1.6} />
            <span>带出处复制</span>
          </button>
          <button
            type="button"
            onClick={() => setNoteInputOpen((v) => !v)}
            className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] text-white/90 hover:bg-white/15"
          >
            <MessageSquarePlus size={11} strokeWidth={1.6} />
            <span>批注</span>
          </button>
          {noteInputOpen && (
            <input
              autoFocus
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyHighlight('hl-yellow', noteDraft);
                }
              }}
              placeholder="输入批注回车…"
              className="h-[22px] w-[140px] rounded-[5px] bg-white/15 px-2 text-[11.5px] text-white placeholder:text-white/55 focus:outline-none"
            />
          )}
          <button
            type="button"
            onClick={() => {
              onAskPiWithQuote(selPop.text, `《${fileName}》第 ${selPop.page} 页`);
              setSelPop(null);
            }}
            className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] text-white/90 hover:bg-white/15"
          >
            <Sparkles size={11} strokeWidth={1.6} />
            <span>问助手</span>
          </button>
        </div>
      )}
    </div>
  );
};

const HL_BG: Record<AnnotationItem['color'], string> = {
  'hl-yellow': 'var(--hl-yellow)',
  'hl-green': 'var(--hl-green)',
  'hl-blue': 'var(--hl-blue)',
  'hl-rose': 'var(--hl-rose)',
};

const HL_BORDER: Record<AnnotationItem['color'], string> = {
  'hl-yellow': 'var(--hl-yellow-dot)',
  'hl-green': 'var(--hl-green-dot)',
  'hl-blue': 'var(--hl-blue-dot)',
  'hl-rose': 'var(--hl-rose-dot)',
};

const A4_BASE_WIDTH_PX = 640;

const PdfPageCanvas: React.FC<{
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  zoom: number;
  cropMode: boolean;
  pageAnnotations: AnnotationItem[];
  pageBacklinks: PageBacklink[];
  onAreaCaptured: (page: number, rect: HighlightRect, imageDataUrl: string) => void;
}> = ({ pdfDoc, pageNum, zoom, cropMode, pageAnnotations, pageBacklinks, onAreaCaptured }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(1.414);
  const [pageErr, setPageErr] = useState<string | null>(null);
  // Lazy viewport visibility: prevents macOS WKWebView GPU canvas memory eviction on multi-page PDFs
  const [inView, setInView] = useState(pageNum <= 4);
  const [dragBox, setDragBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(
    null
  );

  const handleAreaPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropMode && !e.altKey) return;
    if (e.button !== 0) return;
    const el = containerRef.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const bounds = el.getBoundingClientRect();
    const x0 = Math.max(0, Math.min(bounds.width, e.clientX - bounds.left));
    const y0 = Math.max(0, Math.min(bounds.height, e.clientY - bounds.top));
    setDragBox({ x0, y0, x1: x0, y1: y0 });

    const onMove = (ev: PointerEvent) => {
      const b = el.getBoundingClientRect();
      const x1 = Math.max(0, Math.min(b.width, ev.clientX - b.left));
      const y1 = Math.max(0, Math.min(b.height, ev.clientY - b.top));
      setDragBox({ x0, y0, x1, y1 });
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const b = el.getBoundingClientRect();
      const x1 = Math.max(0, Math.min(b.width, ev.clientX - b.left));
      const y1 = Math.max(0, Math.min(b.height, ev.clientY - b.top));
      setDragBox(null);

      const left = Math.min(x0, x1);
      const top = Math.min(y0, y1);
      const width = Math.abs(x1 - x0);
      const height = Math.abs(y1 - y0);
      if (width < 12 || height < 12) return;

      const srcCanvas = canvasRef.current;
      if (!srcCanvas || srcCanvas.width === 0 || srcCanvas.height === 0) return;
      const scaleX = srcCanvas.width / b.width;
      const scaleY = srcCanvas.height / b.height;
      const outCanvas = document.createElement('canvas');
      outCanvas.width = Math.max(1, Math.round(width * scaleX));
      outCanvas.height = Math.max(1, Math.round(height * scaleY));
      const outCtx = outCanvas.getContext('2d');
      if (!outCtx) return;
      outCtx.drawImage(
        srcCanvas,
        left * scaleX,
        top * scaleY,
        width * scaleX,
        height * scaleY,
        0,
        0,
        outCanvas.width,
        outCanvas.height
      );
      const dataUrl = outCanvas.toDataURL('image/png');
      const rect: HighlightRect = {
        x: (left / b.width) * 100,
        y: (top / b.height) * 100,
        w: (width / b.width) * 100,
        h: (height / b.height) * 100,
      };
      onAreaCaptured(pageNum, rect, dataUrl);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    // Find nearest scrollable ancestor (crucial inside QuickLook modal overflow-y-auto!)
    let scrollRoot: Element | null = el.parentElement;
    while (scrollRoot) {
      const style = window.getComputedStyle(scrollRoot);
      if (/(auto|scroll)/.test(style.overflowY)) break;
      scrollRoot = scrollRoot.parentElement;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInView(entry.isIntersecting);
        }
      },
      { root: scrollRoot, rootMargin: '1200px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [pageNum]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel?: () => void; promise: Promise<void> } | null = null;
    let textLayerTask: pdfjsLib.TextLayer | null = null;

    if (!inView) {
      const canvas = canvasRef.current;
      if (canvas && (canvas.width > 0 || canvas.height > 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (textLayerRef.current) {
        textLayerRef.current.innerHTML = '';
      }
      return;
    }

    (async () => {
      try {
        setPageErr(null);
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const rawViewport = page.getViewport({ scale: 1.0 });
        const effectiveScale = (A4_BASE_WIDTH_PX / rawViewport.width) * zoom;
        const viewport = page.getViewport({ scale: effectiveScale });
        setAspect(rawViewport.height / rawViewport.width);

        const canvas = canvasRef.current;
        if (canvas && !cancelled) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            renderTask = page.render({ canvasContext: ctx, viewport, canvas }) as unknown as {
              cancel?: () => void;
              promise: Promise<void>;
            };
            await renderTask.promise;
          }
        }

        const tlDiv = textLayerRef.current;
        if (tlDiv && !cancelled) {
          tlDiv.innerHTML = '';
          const cssVars = computeTextLayerCssVars(effectiveScale, viewport.userUnit || 1);
          for (const [k, v] of Object.entries(cssVars)) {
            tlDiv.style.setProperty(k, v);
          }
          const textContent = await page.getTextContent();
          if (cancelled) return;
          // Align `.textLayer` lang with pdfjs TextLayer.#getCtx(this.#lang) so WebKit resolves the
          // exact same generic `sans-serif` font in both Canvas2D measurement and DOM layout.
          tlDiv.lang = resolveTextLayerLang(textContent.lang);
          const textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: tlDiv,
            viewport,
          });
          textLayerTask = textLayer;
          // Fallback for any WebKit engine without CSS round(down, ...): enforce exact unrotated pixel size
          if (
            typeof CSS !== 'undefined' &&
            typeof CSS.supports === 'function' &&
            !CSS.supports('width', 'round(down, 10px, 1px)')
          ) {
            const totalScale = effectiveScale * (viewport.userUnit || 1);
            const rawDims = viewport.rawDims as { pageWidth?: number; pageHeight?: number };
            if (rawDims.pageWidth && rawDims.pageHeight) {
              tlDiv.style.width = `${Math.floor(rawDims.pageWidth * totalScale)}px`;
              tlDiv.style.height = `${Math.floor(rawDims.pageHeight * totalScale)}px`;
            }
          }
          await textLayer.render();
        }
      } catch (err) {
        const msg = String(err || '');
        if (!cancelled && !msg.includes('RenderingCancelledException') && !msg.includes('TextLayer task cancelled')) {
          setPageErr(msg.slice(0, 120));
        }
      }
    })();
    return () => {
      cancelled = true;
      try {
        renderTask?.cancel?.();
      } catch {
        // ignore
      }
      try {
        textLayerTask?.cancel?.();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNum, zoom, inView]);

  return (
    <div
      ref={containerRef}
      id={`pdf-page-${pageNum}`}
      data-pdf-page={pageNum}
      onPointerDown={handleAreaPointerDown}
      style={{
        width: `${A4_BASE_WIDTH_PX * zoom}px`,
        height: `${A4_BASE_WIDTH_PX * zoom * aspect}px`,
        boxShadow: 'var(--shadow-paper)',
        cursor: cropMode ? 'crosshair' : undefined,
      }}
      className="relative overflow-hidden rounded-[6px] bg-white"
    >
      <canvas ref={canvasRef} className="block" />
      {pageErr && (
        <div className="absolute inset-0 flex select-none items-center justify-center bg-white/90 p-6 text-center text-[12px] text-[var(--danger)]">
          第 {pageNum} 页渲染异常：{pageErr}
        </div>
      )}
      {/* Persistent 4-color highlight & area-crop overlay in percentage coordinates */}
      <div className="pointer-events-none absolute inset-0">
        {pageAnnotations.map((a) =>
          (a.rects || []).map((r, i) =>
            a.kind === 'area' ? (
              <div
                key={`${a.id}-${i}`}
                title={a.note}
                style={{
                  left: `${r.x}%`,
                  top: `${r.y}%`,
                  width: `${r.w}%`,
                  height: `${r.h}%`,
                  borderColor: HL_BORDER[a.color],
                  background: HL_BG[a.color],
                  opacity: 0.55,
                }}
                className="absolute rounded-[3px] border-2 border-dashed"
              />
            ) : (
              <div
                key={`${a.id}-${i}`}
                style={{
                  left: `${r.x}%`,
                  top: `${r.y}%`,
                  width: `${r.w}%`,
                  height: `${r.h}%`,
                  background: HL_BG[a.color],
                  mixBlendMode: 'multiply',
                }}
                className="absolute rounded-[2px]"
              />
            )
          )
        )}
      </div>
      {/* Live area-crop rubberband box */}
      {dragBox && (
        <div
          style={{
            left: `${Math.min(dragBox.x0, dragBox.x1)}px`,
            top: `${Math.min(dragBox.y0, dragBox.y1)}px`,
            width: `${Math.abs(dragBox.x1 - dragBox.x0)}px`,
            height: `${Math.abs(dragBox.y1 - dragBox.y0)}px`,
          }}
          className="pointer-events-none absolute z-20 rounded-[3px] border-2 border-[var(--accent)] bg-[var(--accent)]/15"
        />
      )}
      {/* Transparent selectable PDF.js TextLayer */}
      <div
        ref={textLayerRef}
        lang=""
        className={`textLayer absolute inset-0 ${
          cropMode ? 'pointer-events-none select-none' : 'select-text'
        }`}
      />
      <span className="tabular pointer-events-none select-none absolute bottom-2 right-2.5 rounded-[4px] bg-black/50 px-1.5 py-0.5 text-[10px] text-white/90">
        P{pageNum}
      </span>
      {/* Subtle Backlink Visualizer indicator when this page is referenced by excerpts */}
      {(pageBacklinks.length > 0 || pageAnnotations.length > 0) && (
        <div
          title={[
            ...pageAnnotations.map((a) => `• [摘录/${a.tag || '批注'}] ${a.note}`),
            ...pageBacklinks.map((b) => `• [${b.source}] ${b.summary}`),
          ].join('\n')}
          className="absolute right-0 top-3 z-10 flex select-none items-center gap-1 rounded-l-[6px] border border-r-0 border-[var(--accent-border)] bg-[var(--bg-paper)]/92 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)] shadow-xs backdrop-blur-sm"
        >
          <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent)]" />
          <span className="tabular">
            引用 {pageAnnotations.length + pageBacklinks.length}
          </span>
        </div>
      )}
    </div>
  );
};
