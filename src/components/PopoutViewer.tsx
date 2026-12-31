import { copyText } from '../lib/clipboard';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  Loader2,
  Pin,
  PinOff,
  RefreshCw,
} from 'lucide-react';
import type { AnnotationItem, BinaryPreviewData, FilePreview } from '../types';
import { backend, isTauri } from '../lib/backend';
import { flattenFiles, applyAccentCss } from '../lib/templates';
import { FileTypeIcon } from './FileTypeIcon';
import { PdfOriginalViewer } from './PdfOriginalViewer';
import { DocxOriginalViewer } from './DocxOriginalViewer';

export const PopoutViewer: React.FC = () => {
  const params = new URLSearchParams(window.location.search);
  const caseId = params.get('caseId') || 'default';
  const originalPath = params.get('filePath') || '';
  const fileIdentity = params.get('fileIdentity') || undefined;
  const name = params.get('fileName') || originalPath.split('/').pop() || '文档';
  const relative = params.get('relPath') || name;
  const [{filePath,fileName,relPath},setLocation] = useState({filePath:originalPath,fileName:name,relPath:relative});
  const locate = useCallback(async () => {
    if (!fileIdentity) return {filePath:originalPath,fileName:name,relPath:relative};
    if (!originalPath.endsWith('/' + relative)) throw new Error('原文件路径待核');
    const root = originalPath.slice(0, -relative.length - 1);
    const files = flattenFiles(await backend.readCaseTree(root)).filter(f => f.fileIdentity === fileIdentity);
    const file = files.find(f => f.path === originalPath) ?? (files.length === 1 ? files[0] : null);
    if (!file) throw new Error('无法确认原文件，请在案卷中重新打开');
    return {filePath:file.path,fileName:file.name,relPath:file.relPath};
  }, [fileIdentity, originalPath, relative, name]);

  const [pinnedTop, setPinnedTop] = useState(false);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [binary, setBinary] = useState<BinaryPreviewData | null>(null);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== undefined) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = undefined;
      setToast(null);
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== undefined) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Apply user's saved theme & accent
  useEffect(() => {
    backend.getConfig().then((cfg) => {
      applyAccentCss(cfg.accent);
      document.documentElement.dataset.theme = cfg.theme === 'dark' ? 'dark' : '';
    }).catch(() => {});
  }, []);

  const loadDocument = useCallback(async () => {
    if (!originalPath) return;
    setLoading(true);
    try {
      const target = await locate();
      const [txt, bin, annos] = await Promise.all([
        backend.readFileText(target.filePath).catch(() => null),
        backend.readFileBinaryDataUrl(target.filePath).catch(() => null),
        backend.loadCaseAnnotations(caseId).catch(() => []),
      ]);
      setLocation(target);
      setPreview(txt);
      setBinary(bin);
      setAnnotations(annos);
    } catch (e) {
      setPreview(null);
      setBinary(null);
      showToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [caseId, originalPath, locate, showToast]);

  useEffect(() => {
    void loadDocument();
  }, [loadDocument]);

  const togglePin = async () => {
    const next = !pinnedTop;
    try {
      await backend.setWindowAlwaysOnTop(next);
      setPinnedTop(next);
      showToast(next ? '窗口已置顶（在 Word 中编辑时不会被遮挡）' : '已取消窗口置顶');
    } catch (e) {
      showToast(String(e));
    }
  };

  useEffect(() => {
    let disposed = false;
    const refresh = () => void backend.loadCaseAnnotations(caseId).then(rows => {
      if (!disposed) setAnnotations(rows);
    }).catch(() => showToast('刷新批注失败，请检查本机数据目录'));
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refresh);
    };
  }, [caseId, showToast]);

  const handleAddAnnotation = (a: Omit<AnnotationItem, 'id' | 'createdAt'>) => {
    const entry = { ...a, fileIdentity, filePath, fileName, relPath, id: crypto.randomUUID(), createdAt: new Date().toTimeString().slice(0, 5) };
    void backend.updateAnnotations(caseId, rows => [entry, ...rows]).then(next => {
      setAnnotations(next);
      showToast('已保存标注');
    }).catch(e => showToast('保存标注失败：' + String(e)));
  };

  const handleCopyWithCitation = (text: string, sourceLabel: string) => {
    void copyText(`“${text}”（${sourceLabel}）`, showToast, `已带出处复制：${sourceLabel}`);
  };

  const fileAnnos = annotations.filter(a => !a.linkPending && (a.fileIdentity
    ? a.fileIdentity === fileIdentity : a.filePath === filePath));
  const caseRoot = originalPath.endsWith('/' + relative)
    ? originalPath.slice(0, -relative.length - 1)
    : '';
  const handleExportAnnotatedPdf = useCallback(async () => {
    if (!caseRoot) {
      showToast('无法定位所属案件目录，请返回主窗口导出');
      return;
    }
    try {
      const target = await locate();
      const res = await backend.exportAnnotatedPdf({
        casePath: caseRoot,
        sourcePath: target.filePath,
        annotations: fileAnnos,
        previewDigest: binary?.previewDigest,
      });
      showToast(`已导出带批注 PDF（写入 ${res.writtenCount} 处）：${res.outputRelPath}`);
    } catch (e) {
      showToast(`导出批注版失败：${String(e)}`);
    }
  }, [caseRoot, locate, fileAnnos, binary?.previewDigest, showToast]);
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const isPdf = binary?.mime === 'application/pdf';
  const isDocx =
    binary?.mime ===
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const isImg = Boolean(binary?.mime.startsWith('image/'));
  const isWordExt = ['docx', 'doc', 'rtf'].includes(ext);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none">
      {/* Compact Pop-out Action Bar (Native macOS Titlebar sits cleanly above for smooth dragging & tiling) */}
      <header
        data-tauri-drag-region
        className="flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--bg-toolbar)] px-3 backdrop-blur-xl"
      >
        <div className="flex min-w-0 items-center gap-2">
          <FileTypeIcon name={fileName} size={15} />
          <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
            {fileName}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={togglePin}
            title={
              pinnedTop
                ? '点击取消窗口置顶'
                : '窗口置顶：配合 Microsoft Word 或多文档对照时始终浮在最前'
            }
            className={`flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors ${
              pinnedTop
                ? 'bg-[var(--accent-fill)] text-white'
                : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            {pinnedTop ? <PinOff size={13} strokeWidth={1.6} /> : <Pin size={13} strokeWidth={1.6} />}
            <span>{pinnedTop ? '已置顶' : '置顶'}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadDocument()}
            title="重新读取最新文件内容"
            className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw size={13} strokeWidth={1.6} />
          </button>

          {isTauri() && (
            <button
              type="button"
              onClick={() => locate().then(target => backend.openWithSystemApp(target.filePath)).catch(e => showToast(String(e)))}
              title={isWordExt ? '在 Microsoft Word 中编辑' : '使用系统默认应用打开'}
              className="flex h-7 items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ExternalLink size={12} strokeWidth={1.6} />
              <span>{isWordExt ? '用 Word 编辑' : '系统打开'}</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Document Body */}
      <div className="relative min-h-0 flex-1 overflow-auto">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-[13px] text-[var(--text-tertiary)]">
            <Loader2 size={16} className="animate-spin text-[var(--accent)]" />
            <span>正在加载原貌文档…</span>
          </div>
        ) : isPdf && binary ? (
          <PdfOriginalViewer
            filePath={filePath}
            fileName={fileName}
            dataUrl={binary.dataUrl}
            annotations={fileAnnos}
            onExportAnnotatedPdf={
              isTauri() && caseRoot ? () => void handleExportAnnotatedPdf() : undefined
            }
            onAddAnnotation={handleAddAnnotation}
            onAskPiWithQuote={() => showToast('请在主窗口阅卷区选文向助手提问')}
            onCopyWithCitation={handleCopyWithCitation}
          />
        ) : isDocx && binary ? (
          <DocxOriginalViewer
            filePath={filePath}
            fileName={fileName}
            dataUrl={binary.dataUrl}
            onAddAnnotation={handleAddAnnotation}
            onAskPiWithQuote={() => showToast('请在主窗口阅卷区选文向助手提问')}
            onCopyWithCitation={handleCopyWithCitation}
          />
        ) : isImg && binary ? (
          <div className="flex h-full items-center justify-center overflow-auto bg-[var(--bg-canvas)] p-6">
            <img
              src={binary.dataUrl}
              alt={fileName}
              className="max-h-full max-w-full rounded-[6px] shadow-[var(--shadow-paper)]"
            />
          </div>
        ) : preview ? (
          <div className="h-full overflow-y-auto px-6 py-6 select-text">
            <div className="mx-auto max-w-[740px] rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-10 py-9 shadow-[var(--shadow-paper)]">
              <div className="mb-4 border-b border-[var(--hairline)] pb-3 text-[12px] text-[var(--text-tertiary)]">
                {relPath}
              </div>
              <div className="whitespace-pre-wrap text-[14px] leading-[1.85] text-[var(--text-primary)]">
                {preview.content}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-tertiary)]">
            暂无法内嵌预览此文件，请点击右上角「系统打开」查看。
          </div>
        )}
      </div>

      {toast && (
        <div
          style={{ boxShadow: 'var(--shadow-popover)' }}
          className="pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-[9px] bg-[var(--bg-toast)] px-3.5 py-2 text-[12px] text-white backdrop-blur-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
};
