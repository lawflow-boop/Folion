import { locateExcerpt, paragraphsOf } from '../lib/knowledgeSearch';
import { copyText } from '../lib/clipboard';
import { isImeKey } from '../lib/keyboard';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  FileEdit,
  Highlighter,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  PictureInPicture2,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AnnotationItem,
  BinaryPreviewData,
  FilePreview,
  OpenTab,
} from '../types';
import { detectVersionBadge } from '../lib/templates';
import { backend } from '../lib/backend';
import {
  runSemanticReview,
  extractCaseNumbers,
  runOpinionReview,
  type ReviewFinding,
} from '../lib/opinionReview';
import { FileTypeIcon } from './FileTypeIcon';
import { PdfOriginalViewer } from './PdfOriginalViewer';
import { DocxOriginalViewer } from './DocxOriginalViewer';

interface DocumentPaneProps {
  redlineAuthor: string;
  caseId?: string | null;
  caseName?: string;
  casePath?: string;
  caseNumber?: string;
  selfCaseNumbers?: string[];
  ourRole?: string;
  ourParty?: string;
  opposingParty?: string;
  tabs: OpenTab[];
  activeTabPath: string | null;
  rightTabs: OpenTab[];
  activeRightTabPath: string | null;
  focusedGroup: 'left' | 'right';
  focusCompareMode: boolean;
  activePreview: FilePreview | null;
  splitPreview: FilePreview | null;
  annotations: AnnotationItem[];
  locatedPara: { path: string; page?: number; index: number; token: number; snippet?: string } | null;
  onFocusGroup: (g: 'left' | 'right') => void;
  onSelectTab: (path: string) => void;
  onPinTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onSelectRightTab: (path: string) => void;
  onCloseRightTab: (path: string) => void;
  onMoveTabToRight: (tab: OpenTab) => void;
  onMoveTabToLeft: (tab: OpenTab) => void;
  onToggleSplit: () => void;
  onToggleFocusCompare: () => void;
  onCloseSplit: () => void;
  onPopoutTab: (tab: OpenTab) => void;
  onAddAnnotation: (anno: Omit<AnnotationItem, 'id' | 'createdAt'>) => void;
  onExportAnnotatedPdf?: (filePath: string, docAnnos: AnnotationItem[], previewDigest?: string) => void;
  onDeleteAnnotation?: (id: string) => void;
  onAskPiWithQuote: (quote: string, sourceLabel: string) => void;
  onCopyWithCitation: (text: string, sourceLabel: string) => void;
  onClearLocation: () => void;
  onLocatePara: (path: string, paraIndex: number, page?: number) => void;
  onRedlineSaved: (path: string, identity?: string) => Promise<void>;
  onToast: (msg: string) => void;
}

export const DocumentPane: React.FC<DocumentPaneProps> = ({
  redlineAuthor,
  caseId,
  caseName = '',
  casePath = '',
  caseNumber = '',
  selfCaseNumbers: knownNumbers = [],
  ourRole = '',
  ourParty = '',
  opposingParty = '',
  tabs,
  activeTabPath,
  rightTabs,
  activeRightTabPath,
  focusedGroup,
  focusCompareMode,
  activePreview,
  splitPreview,
  annotations,
  locatedPara,
  onFocusGroup,
  onSelectTab,
  onPinTab,
  onCloseTab,
  onSelectRightTab,
  onCloseRightTab,
  onMoveTabToRight,
  onMoveTabToLeft,
  onToggleSplit,
  onToggleFocusCompare,
  onCloseSplit,
  onPopoutTab,
  onAddAnnotation,
  onExportAnnotatedPdf,
  onDeleteAnnotation,
  onAskPiWithQuote,
  onCopyWithCitation,
  onClearLocation,
  onLocatePara,
  onRedlineSaved,
  onToast,
}) => {
  const [annoDrawerOpen, setAnnoDrawerOpen] = useState(false);
  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const [annoScope, setAnnoScope] = useState<'doc' | 'case'>('doc');
  const [annoColorFilter, setAnnoColorFilter] = useState<'all' | AnnotationItem['color']>('all');
  const [viewMode, setViewMode] = useState<'text' | 'native' | 'redline'>('text');
  const [binaryData, setBinaryData] = useState<BinaryPreviewData | null>(null);
  const [loadingBinary, setLoadingBinary] = useState(false);
  const [rightBinaryData, setRightBinaryData] = useState<BinaryPreviewData | null>(null);
  const [loadingRightBinary, setLoadingRightBinary] = useState(false);
  const [splitRatio, setSplitRatio] = useState(52);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [redlineParas, setRedlineParas] = useState<
    { index: number; orig: string; current: string; sourceVersion?: string }[]
  >([]);
  const redlineRead = useRef(0);
  const [redlineLoading, setRedlineLoading] = useState(false);
  const viewPath = useRef(activeTabPath);
  const currentPath = useRef(activeTabPath);
  currentPath.current = activeTabPath;
  const [redlineSaving, setRedlineSaving] = useState(false);
  const [noteInputOpen, setNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findIdx, setFindIdx] = useState(-1);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [selPop, setSelPop] = useState<{
    x: number;
    y: number;
    text: string;
    paraIndex: number;
  } | null>(null);
  const paperRef = useRef<HTMLDivElement>(null);

  // Instant 0ms ⌘F in-document search (reserve ⌘⇧F for case-wide search)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => findInputRef.current?.focus());
      } else if (e.key === 'Escape' && findOpen) {
        queueMicrotask(() => {
          if (e.defaultPrevented) return;
          setFindOpen(false);
          setFindQuery('');
          onClearLocation();
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [findOpen, onClearLocation]);

  useEffect(() => {
    // Always default to faithful original document rendering when native binary is available
    redlineRead.current++;
    setRedlineLoading(false);
    // A refresh may temporarily remove the preview. Keep any in-progress
    // Word edit attached to its original snapshot until the user leaves it.
    if (viewPath.current !== activeTabPath || viewMode !== 'redline') {
      setViewMode(activePreview?.hasNativePreview ? 'native' : 'text');
    }
    viewPath.current = activeTabPath;
    setBinaryData(null);
    setLoadingBinary(false);
    setFindIdx(-1);
    setSelPop(null);
    setNoteInputOpen(false);
    setNoteDraft('');
  }, [activeTabPath, activePreview?.hasNativePreview]);

  useEffect(() => {
    if (viewMode !== 'native' || !activeTabPath || !activePreview?.hasNativePreview) {
      return;
    }
    let cancelled = false;
    setBinaryData(null);
    setLoadingBinary(true);
    backend
      .readFileBinaryDataUrl(activeTabPath)
      .then((res) => {
        if (!cancelled) setBinaryData(res);
      })
      .catch(err => { if (!cancelled) onToast('原件加载失败，' + String(err)); })
      .finally(() => {
        if (!cancelled) setLoadingBinary(false);
      });
    return () => {
      cancelled = true;
    };
  }, [viewMode, activeTabPath, activePreview, reloadNonce]);

  const activeTab = tabs.find((t) => t.path === activeTabPath) || null;
  const docAnnotations = annotations.filter((a) => !a.linkPending && a.filePath === activeTabPath);
  const paragraphs = React.useMemo(() => paragraphsOf(activePreview?.content ?? ''), [activePreview]);
  const rightParagraphs = React.useMemo(() => paragraphsOf(splitPreview?.content ?? ''), [splitPreview]);
  const searchingRight = focusedGroup === 'right' && !!activeRightTabPath;
  const findPath = searchingRight ? activeRightTabPath : activeTabPath;
  const findParagraphs = searchingRight ? rightParagraphs : paragraphs;

  const findMatches = React.useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    return q ? findParagraphs.flatMap((p,i)=>p.toLowerCase().includes(q) ? [i] : []) : [];
  }, [findParagraphs, findQuery]);
  const locateMatch = (index: number) => {
    if (!findPath || index < 0) return;
    const page = Number(findParagraphs[index]?.match(/^\[第\s*(\d+)\s*页\]/)?.[1]) || undefined;
    onLocatePara(findPath, index, page);
  };
  const jumpFindMatch = (delta: number) => {
    if (!findMatches.length) return;
    const start = findIdx < 0 && delta < 0 ? 0 : findIdx;
    const next = (start + delta + findMatches.length) % findMatches.length;
    setFindIdx(next);
    locateMatch(findMatches[next]);
  };
  useEffect(() => setFindIdx(-1), [findPath]);
  const locateRight = locatedPara?.path === activeRightTabPath &&
    (locatedPara?.path !== activeTabPath || searchingRight);
  const locatedPreview = locateRight ? splitPreview : activePreview;
  const targetIndex = locatedPara && locatedPara.path === locatedPreview?.path
    ? locateExcerpt(locateRight ? rightParagraphs : paragraphs, locatedPara.index, locatedPara.snippet) : -1;
  const targetPage = locatedPara?.page ||
    Number((locateRight ? rightParagraphs : paragraphs)[targetIndex]?.match(/^\[第\s*(\d+)\s*页\]/)?.[1]) || null;

  // A paragraph number is not a Word page number. Temporarily show
  // the extracted text in the target pane while retaining its native view.
  const wordHit = targetIndex >= 0 && !targetPage && locatedPreview?.hasNativePreview &&
    /^(docx?|rtf)$/i.test(locatedPreview.ext) && (findOpen || !!locatedPara?.snippet);
  const leftMirror = wordHit && !locateRight && viewMode === 'native';
  const rightMirror = wordHit && locateRight;
  const returnButton = (
    <button type="button" onClick={onClearLocation}
      className="h-6 shrink-0 rounded-[6px] bg-[var(--bg-subtle)] px-2 text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:scale-[0.97]">
      返回原件
    </button>
  );

  useEffect(() => {
    if (!locatedPara || locatedPara.path !== locatedPreview?.path) return;
    if (targetIndex < 0 && !targetPage) {
      onToast('原文和检索片段无法唯一对应，请核对原件或重新同步索引');
      return;
    }
    const el = document.getElementById((locateRight ? 'cf-right-para-' : 'cf-para-') + targetIndex);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('para-located');
    void el.offsetWidth;
    el.classList.add('para-located');
    return () => el.classList.remove('para-located');
  }, [locatedPara, locatedPreview, locateRight, targetIndex, targetPage, viewMode, leftMirror, rightMirror, onToast]);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      setSelPop(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const paraEl = range.startContainer.parentElement?.closest('[data-para-idx]');
    if (!paraEl) {
      setSelPop(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    setSelPop({
      x: Math.max(24, rect.left + rect.width / 2 - 140),
      y: Math.max(58, rect.top - 44),
      text: sel.toString().trim(),
      paraIndex: Number(paraEl.getAttribute('data-para-idx') || 0),
    });
  };

  const applyHighlight = (
    color: AnnotationItem['color'],
    customNote?: string
  ) => {
    if (!selPop || !activeTabPath) return;
    onAddAnnotation({
      filePath: activeTabPath,
      paraIndex: selPop.paraIndex,
      color,
      quote: selPop.text.slice(0, 90),
      note: (customNote || '').trim() || '已高亮标记',
    });
    window.getSelection()?.removeAllRanges();
    setSelPop(null);
    setNoteInputOpen(false);
    setNoteDraft('');
    setAnnoDrawerOpen(true);
  };

  const renderHighlightedPara = (text: string, paraIndex: number) => {
    const hits = docAnnotations.filter((a) => a.paraIndex === paraIndex);
    if (hits.length === 0) return text;
    let parts: React.ReactNode[] = [text];
    for (const h of hits) {
      const next: React.ReactNode[] = [];
      for (const part of parts) {
        if (typeof part !== 'string') {
          next.push(part);
          continue;
        }
        const idx = part.indexOf(h.quote);
        if (idx === -1) {
          next.push(part);
        } else {
          if (idx > 0) next.push(part.slice(0, idx));
          next.push(
            <mark key={`${h.id}-${idx}`} className={h.color}>
              {h.quote}
            </mark>
          );
          if (idx + h.quote.length < part.length) {
            next.push(part.slice(idx + h.quote.length));
          }
        }
      }
      parts = next;
    }
    return parts;
  };

  const activeRightTab =
    rightTabs.find((t) => t.path === activeRightTabPath) || rightTabs[0] || null;
  const splitOpen = rightTabs.length > 0 && Boolean(activeRightTab);

  // Load 1:1 faithful binary preview for Right Compare Group
  useEffect(() => {
    if (!activeRightTab || !splitPreview?.hasNativePreview) {
      setRightBinaryData(null);
      setLoadingRightBinary(false);
      return;
    }
    let cancelled = false;
    setLoadingRightBinary(true);
    backend
      .readFileBinaryDataUrl(activeRightTab.path)
      .then((res) => {
        if (!cancelled) setRightBinaryData(res);
      })
      .catch(err => {
        if (!cancelled) {
          setRightBinaryData(null);
          onToast('对照原件加载失败，' + String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingRightBinary(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRightTab?.path, splitPreview]);

  const startDragSplitDivider = (e: React.PointerEvent) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.min(72, Math.max(28, pct)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const [semanticRunning, setSemanticRunning] = useState(false);
  const reviewContext = JSON.stringify([caseId, caseName, caseNumber, knownNumbers, ourRole, ourParty, opposingParty]);
  const [semanticResultsByPath, setSemanticResultsByPath] = useState<
    Record<string, { findings: ReviewFinding[]; checkedAt: string; context: string; text: string; notice?: string }>
  >({});
  const [dismissedFindingIds, setDismissedFindingIds] = useState<Record<string, boolean>>({});

  const selfCaseNumbers = React.useMemo(
    () => [...new Set([...knownNumbers, ...extractCaseNumbers(`${caseNumber} ${caseName}`)])],
    [caseNumber, caseName, knownNumbers]
  );

  // Only show semantic LLM results (never spam red regex badges on read-only originals!)
  const cached = activeTabPath ? semanticResultsByPath[activeTabPath] : undefined;
  const activeSemanticEntry = cached?.context === reviewContext && cached.text === activePreview?.content ? cached : undefined;
  const semanticError = activeSemanticEntry?.notice;
  const activeReviewFindings = React.useMemo(() => {
    const raw = activeSemanticEntry?.findings || [];
    return raw.filter((f) => !dismissedFindingIds[f.id]);
  }, [activeSemanticEntry, dismissedFindingIds]);

  const semanticBlockCount = activeReviewFindings.filter((f) => f.severity === 'block').length;
  const semanticWarnCount = activeReviewFindings.filter((f) => f.severity === 'warn').length;
  const semanticInfoCount = activeReviewFindings.filter((f) => f.severity === 'info').length;

  const runLlmSemanticAudit = async () => {
    if (!activeTab || !activePreview?.content?.trim() ||
        /^(?:该 PDF 为扫描件或无文本层|无法提取该 Word 文件文本|图片原件（|该文件为 \.\S+ 格式（大小|（文件包含非 UTF-8 编码)/.test(activePreview.content)) {
      onToast('当前文档暂无可供语义复核的文本内容（扫描件请先等待本机 OCR 完成）');
      return;
    }
    if (!caseId || !casePath) {
      onToast('请先打开具体案件后再执行大模型语义安检');
      return;
    }
    setSemanticRunning(true);
    const record = (findings: ReviewFinding[], notice?: string) => {
      setSemanticResultsByPath(prev => ({
        ...prev,
        [activeTab.path]: {
          findings, notice, text: activePreview.content, context: reviewContext,
          checkedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        },
      }));
      setDismissedFindingIds({});
    };
    try {
      const parsed = await runSemanticReview({
        selfCaseNumbers,
        caseName: caseName || '当前案件',
        caseNumber: caseNumber || undefined,
        ourRole: ourRole || undefined,
        ourParty: ourParty || undefined,
        opposingParty: opposingParty || undefined,
        docName: activeTab.name,
        isDeliverable: false,
        text: activePreview.content,
      }, query => backend.runPiQuery({
        selfCaseNumbers,
        caseId,
        casePath,
        query,
        scope: 'doc',
        activeRelPath: activeTab.relPath,
        allowPiCli: false,
        readOnlyAnalysis: true,
      }));
      if (!parsed) {
        const offline = runOpinionReview(activePreview.content, { selfCaseNumbers });
        record(offline.findings, '未执行大模型安检，仅检查占位符和非本案案号。');
      } else {
        record(parsed);
      }
    } catch (e) {
      record([], '大模型语义安检失败，' + String(e));
    } finally {
      setSemanticRunning(false);
    }
  };

  // App validates the owner and loads legacy data too. Never bypass a
  // pending or failed read by pulling an unrelated, unchecked copy.

  const crumbs = activeTab ? activeTab.relPath.split('/') : [];
  const badge = activeTab
    ? detectVersionBadge(activeTab.name)
    : null;

  return (
    <div
      className="relative flex h-full flex-col overflow-hidden rounded-[var(--shell-card-radius)] border border-[var(--hairline)] bg-[var(--bg-viewport)]"
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('[data-sel-pop]')) {
          setSelPop(null);
        }
      }}
    >
      {/* Orca-inspired Pill Tab Strip with Focus-Aware Dimming */}
      <div className="flex h-[34px] shrink-0 items-center justify-between border-b border-[var(--hairline)] bg-[var(--bg-paper)] px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.length === 0 ? (
            <span className="px-2 text-[12px] text-[var(--text-tertiary)]">
              未打开文件
            </span>
          ) : (
            tabs.map((tab) => {
              const isAct = tab.path === activeTabPath;
              const isFocusedPane = !splitOpen || focusedGroup === 'left';
              return (
                <div
                  key={tab.path}
                  onClick={() => onSelectTab(tab.path)}
                  onDoubleClick={() => onPinTab(tab.path)}
                  style={
                    isAct
                      ? {
                          background: isFocusedPane
                            ? 'var(--tab-pill-active)'
                            : 'var(--tab-pill-unfocused)',
                        }
                      : undefined
                  }
                  className={`group flex h-[24px] max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] transition-colors ${
                    isAct
                      ? isFocusedPane
                        ? 'font-medium text-[var(--text-primary)]'
                        : 'font-medium text-[var(--text-secondary)]'
                      : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                  title={tab.pinned ? tab.name : `${tab.name}（斜体预览态，双击固定）`}
                >
                  <FileTypeIcon name={tab.name} size={13} />
                  <span className={`truncate ${tab.pinned ? '' : 'italic'}`}>
                    {tab.name}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.path);
                    }}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                  >
                    <X size={11} strokeWidth={1.6} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 pl-2">
          <button
            type="button"
            onClick={() => {
              setFindOpen((v) => !v);
              requestAnimationFrame(() => findInputRef.current?.focus());
            }}
            title="文内搜索 (⌘F)"
            className={`flex h-[24px] w-[24px] items-center justify-center rounded-[6px] ${
              findOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Search size={13} strokeWidth={1.5} />
          </button>
          {activeTab && (
            <button
              type="button"
              onClick={() => onMoveTabToRight(activeTab)}
              title="将当前文档送到右侧证据对照区"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ArrowLeftRight size={13} strokeWidth={1.5} />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleSplit}
            title="双独立标签组并排对照 (⌘\)"
            className={`flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium ${
              splitOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <SplitSquareHorizontal size={13} strokeWidth={1.5} />
            <span>对照</span>
          </button>
          <button
            type="button"
            onClick={onToggleFocusCompare}
            title="专注对照：临时收起左右侧栏，满屏并排看两份 A4 (⌘⇧\)"
            className={`flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium ${
              focusCompareMode
                ? 'bg-[var(--accent-fill)] text-white'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            {focusCompareMode ? (
              <Minimize2 size={12} strokeWidth={1.6} />
            ) : (
              <Maximize2 size={12} strokeWidth={1.6} />
            )}
            <span>{focusCompareMode ? '退出专注' : '专注'}</span>
          </button>
          {activeTab && (
            <button
              type="button"
              onClick={() => onPopoutTab(activeTab)}
              title="在独立 macOS 窗口中打开此文件（支持多窗口并排与置顶）"
              className="flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PictureInPicture2 size={13} strokeWidth={1.5} />
              <span>独立窗</span>
            </button>
          )}
          {activeTab && (
            <button
              type="button"
              onClick={() => {
                setReviewDrawerOpen((v) => !v);
                if (!reviewDrawerOpen) setAnnoDrawerOpen(false);
              }}
              title="基于我方诉讼地位与本案语境的大模型深度语义安检（按需触发，拒绝机械误报）"
              className={`flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium ${
                reviewDrawerOpen
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : semanticBlockCount > 0
                  ? 'text-[var(--danger)] hover:bg-[var(--danger-soft)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <ShieldAlert size={13} strokeWidth={1.6} />
              <span>语义安检</span>
              {activeReviewFindings.length > 0 && (
                <span
                  className={`tabular rounded-full px-1 text-[10px] font-semibold ${
                    semanticBlockCount > 0
                      ? 'bg-[var(--danger)] text-white'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  {activeReviewFindings.length}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setAnnoDrawerOpen((v) => !v);
              if (!annoDrawerOpen) setReviewDrawerOpen(false);
            }}
            className={`flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium ${
              annoDrawerOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Highlighter size={13} strokeWidth={1.5} />
            <span>标注</span>
            <span className="tabular text-[11px] opacity-75">
              {docAnnotations.length}
            </span>
          </button>
        </div>
      </div>

      {/* Clickable Breadcrumbs & Version Badge */}
      {activeTab && (
        <div className="flex h-[34px] shrink-0 items-center justify-between border-b border-[var(--hairline)] bg-[var(--bg-toolbar)] px-4 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-1 text-[12px]">
            {crumbs.map((seg, i) => (
              <React.Fragment key={i}>
                {i > 0 && (
                  <ChevronRight
                    size={12}
                    strokeWidth={1.5}
                    className="shrink-0 text-[var(--text-quaternary)]"
                  />
                )}
                <span
                  className={
                    i === crumbs.length - 1
                      ? 'truncate font-medium text-[var(--text-primary)]'
                      : 'shrink-0 text-[var(--text-tertiary)]'
                  }
                >
                  {seg}
                </span>
              </React.Fragment>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {activePreview && activePreview.ext === 'docx' && (
              <button
                type="button"
                disabled={redlineLoading || redlineSaving}
                aria-busy={redlineLoading}
                onClick={async () => {
                  if (viewMode === 'redline') {
                    setViewMode('native');
                    return;
                  }
                  const request = ++redlineRead.current;
                  setRedlineLoading(true);
                  try {
                    const list = await backend.readDocxForRedline(
                      activePreview.path
                    );
                    if (request !== redlineRead.current || currentPath.current !== activePreview.path) return;
                    setRedlineParas(
                      list.map((p) => ({
                        index: p.index,
                        sourceVersion: p.sourceVersion,
                        orig: p.text,
                        current: p.text,
                      }))
                    );
                    setViewMode('redline');
                  } catch (e) {
                    if (request === redlineRead.current) onToast(String(e));
                  } finally {
                    if (request === redlineRead.current) setRedlineLoading(false);
                  }
                }}
                title={`直接在展示区修订 Word（保存为标准 w:ins/w:del 真修订，作者：${redlineAuthor}）`}
                className={`flex h-[22px] items-center gap-1 rounded-[5px] px-2 text-[11px] font-medium ${
                  viewMode === 'redline'
                    ? 'bg-[var(--accent-fill)] text-white'
                    : 'bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-border)]'
                }`}
              >
                <FileEdit size={11} strokeWidth={1.6} />
                <span>{viewMode === 'redline' ? '退出修订' : '修订 Word'}</span>
              </button>
            )}
            {activePreview && (
                <>
                  <button
                    type="button"
                    onClick={() => backend.openWithSystemApp(activePreview.path).catch(e => onToast(String(e)))}
                    title="用系统默认应用打开原文件进行编辑"
                    className="flex h-[22px] items-center gap-1 rounded-[5px] bg-[var(--bg-subtle)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                  >
                    <ExternalLink size={11} strokeWidth={1.6} />
                    <span>用系统应用打开</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    title="刷新文件预览"
                    className="flex h-[22px] w-[22px] items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    <RefreshCw size={11} strokeWidth={1.6} />
                  </button>
                </>
              )}
            {activePreview?.hasNativePreview && (
              <div className="inline-flex rounded-[6px] bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => { if (leftMirror) onClearLocation(); setViewMode('native'); }}
                  className={`rounded-[4px] px-2 py-0.5 font-medium ${
                    viewMode === 'native' && !leftMirror
                      ? 'bg-[var(--bg-paper)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {leftMirror ? '返回原件' : activePreview.ext === 'pdf'
                    ? 'PDF 原件'
                    : activePreview.ext === 'docx'
                    ? 'Word 原件'
                    : '原图视图'}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('text')}
                  className={`rounded-[4px] px-2 py-0.5 font-medium ${
                    viewMode === 'text' || leftMirror
                      ? 'bg-[var(--bg-paper)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  文本镜像
                </button>
              </div>
            )}
            {badge && (
              <span
                className="shrink-0 rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium"
                style={{
                  background:
                    badge.kind === 'orig'
                      ? 'var(--bg-subtle)'
                      : badge.kind === 'final'
                      ? 'var(--success-soft)'
                      : 'var(--accent-soft)',
                  color:
                    badge.kind === 'orig'
                      ? 'var(--text-secondary)'
                      : badge.kind === 'final'
                      ? 'var(--success)'
                      : 'var(--accent)',
                }}
              >
                {badge.label}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Reader Area (Single or Dual Independent Editor Groups) */}
      <div ref={splitContainerRef} className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Instant 0ms Floating ⌘F In-Document Find Bar */}
        {findOpen && (
          <div
            style={{ boxShadow: 'var(--shadow-popover)' }}
            className="absolute right-4 top-2.5 z-30 flex items-center gap-1.5 rounded-[9px] border border-[var(--hairline-strong)] bg-[var(--bg-overlay)] px-2.5 py-1.5"
          >
            <Search size={13} strokeWidth={1.5} className="text-[var(--text-tertiary)]" />
            <input
              ref={findInputRef}
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.target.value);
                const q = e.target.value.trim().toLowerCase();
                const first = q ? findParagraphs.findIndex(p => p.toLowerCase().includes(q)) : -1;
                setFindIdx(first < 0 ? -1 : 0);
                if (first >= 0) locateMatch(first);
                else onClearLocation();
              }}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  jumpFindMatch(e.shiftKey ? -1 : 1);
                }
              }}
              placeholder="文内搜索…"
              className="w-[150px] border-none bg-transparent text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
            />
            <span className="tabular text-[11px] text-[var(--text-tertiary)]">
              {findMatches.length > 0
                ? (findIdx < 0 ? `共 ${findMatches.length} 处` : `${(findIdx % findMatches.length) + 1}/${findMatches.length}`)
                : '0/0'}
            </span>
            <button
              type="button"
              onClick={() => jumpFindMatch(-1)}
              className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ChevronUp size={13} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={() => jumpFindMatch(1)}
              className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <ChevronDown size={13} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={() => {
                setFindOpen(false);
                setFindQuery('');
                onClearLocation();
              }}
              className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
            >
              <X size={12} strokeWidth={1.6} />
            </button>
          </div>
        )}
        {/* Primary Reader Column (Left Group) */}
        <div
          onMouseDown={() => onFocusGroup('left')}
          style={splitOpen ? { width: `${splitRatio}%`, flex: 'none' } : undefined}
          className={`relative min-w-0 flex-1 overflow-y-auto px-7 py-6 ${
            splitOpen && focusedGroup === 'left'
              ? 'ring-1 ring-inset ring-[var(--accent)]/25'
              : ''
          }`}
        >
          {!activePreview ? (
            <div className="mx-auto mt-20 max-w-[360px] text-center text-[var(--text-tertiary)]">
              <div className="text-[13.5px] font-medium text-[var(--text-secondary)]">
                选择左侧文件开始阅卷
              </div>
              <p className="mt-1.5 text-[12px]">
                单击预览，双击固定标签；按 ⌘K 可快速搜案或直达任意文件。
              </p>
            </div>
          ) : viewMode === 'redline' && activePreview ? (
            <div className="mx-auto max-w-[740px] pb-16">
              <div className="sticky top-0 z-10 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[9px] border border-[var(--accent-border)] bg-[var(--bg-overlay)] px-4 py-2.5 shadow-[var(--shadow-paper)]">
                <div className="min-w-0 break-words text-[12px] text-[var(--text-secondary)]">
                  <strong className="text-[var(--accent)]">Word 原位真修订模式</strong>
                  <span className="ml-2">
                    作者：{redlineAuthor}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={redlineSaving}
                    onClick={() => setViewMode('native')}
                    className="h-[26px] rounded-[6px] bg-[var(--bg-subtle)] px-2.5 text-[12px] font-medium hover:bg-[var(--bg-active)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={
                      redlineSaving ||
                      redlineParas.every((p) => p.orig === p.current)
                    }
                    onClick={async () => {
                      const changed = redlineParas
                        .filter((p) => p.orig !== p.current)
                        .map((p) => ({ index: p.index, newText: p.current }));
                      if (changed.length === 0) return;
                      setRedlineSaving(true);
                      try {
                        const result = await backend.applyDocxRedlineEdits(
                          activePreview.path,
                          changed,
                          caseId ?? undefined,
                          redlineParas[0]?.sourceVersion
                        );
                        const { changedCount, author } = result;
                        if (!changedCount) {
                          onToast('未写入修订，请检查所选段落');
                          return;
                        }
                        await onRedlineSaved(activePreview.path, result.fileIdentity);
                        onToast(`已写入 ${changedCount} 处 Word 真修订（作者：${author}）`);
                        if (currentPath.current !== activePreview.path) return;
                        setViewMode('native');
                        setBinaryData(null);
                        setReloadNonce((n) => n + 1);
                      } catch (e) {
                        onToast(String(e));
                      } finally {
                        setRedlineSaving(false);
                      }
                    }}
                    className="tabular flex h-[26px] items-center gap-1 rounded-[6px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45"
                  >
                    <Check size={12} strokeWidth={1.8} />
                    <span>
                      {redlineSaving
                        ? '正在写入修订…'
                        : `保存真修订（${
                            redlineParas.filter((p) => p.orig !== p.current)
                              .length
                          } 处改动）`}
                    </span>
                  </button>
                </div>
              </div>

              <div
                style={{ boxShadow: 'var(--shadow-paper)' }}
                className="space-y-2.5 rounded-[10px] bg-[var(--bg-paper)] px-10 py-8"
              >
                {redlineParas
                  .filter((p) => p.orig.trim() || p.current.trim())
                  .map((p) => {
                    const dirty = p.orig !== p.current;
                    return (
                      <div
                        key={p.index}
                        className={`rounded-[7px] border-l-[2.5px] pl-3 transition-colors ${
                          dirty
                            ? 'border-l-[var(--accent)] bg-[var(--accent-soft)]/50 py-1.5 pr-2'
                            : 'border-l-transparent'
                        }`}
                      >
                        <div className="mb-0.5 flex items-center justify-between text-[10.5px] text-[var(--text-tertiary)]">
                          <span className="tabular font-mono-ui">第 {p.index + 1} 段</span>
                          {dirty && (
                            <span className="font-medium text-[var(--accent)]">
                              已修改 · 将生成真修订
                            </span>
                          )}
                        </div>
                        <textarea
                          rows={p.current.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / 38)), 0)}
                          disabled={redlineSaving}
                          value={p.current}
                          onChange={(e) => {
                            const v = e.target.value;
                            setRedlineParas((prev) =>
                              prev.map((x) =>
                                x.index === p.index ? { ...x, current: v } : x
                              )
                            );
                          }}
                          className="tabular w-full [field-sizing:content] resize-none border-none bg-transparent text-[14px] leading-[1.8] text-[var(--text-primary)] focus:outline-none"
                        />
                      </div>
                    );
                  })}
              </div>
            </div>
          ) : !leftMirror && viewMode === 'native' && loadingBinary ? (
            <div className="mx-auto mt-24 max-w-[360px] text-center text-[13px] text-[var(--text-secondary)]">
              正在高保真渲染原件排版…
            </div>
          ) : !leftMirror && viewMode === 'native' && binaryData && activeTabPath ? (
            binaryData.mime === 'application/pdf' ? (
              <PdfOriginalViewer
                filePath={activeTabPath}
                fileName={activePreview.name}
                dataUrl={binaryData.dataUrl}
                annotations={docAnnotations}
                locatedToken={!locateRight ? locatedPara?.token : undefined}
                locatedPage={!locateRight && locatedPara?.path === activeTabPath ? targetPage : null}
                onExportAnnotatedPdf={
                  onExportAnnotatedPdf
                    ? () => onExportAnnotatedPdf(activeTabPath, docAnnotations, binaryData.previewDigest)
                    : undefined
                }
                onAddAnnotation={(a) => {
                  onAddAnnotation(a);
                  setAnnoDrawerOpen(true);
                }}
                onCopyWithCitation={onCopyWithCitation}
                onAskPiWithQuote={onAskPiWithQuote}
              />
            ) : binaryData.mime.includes('wordprocessingml') ? (
              <DocxOriginalViewer
                filePath={activeTabPath}
                fileName={activePreview.name}
                dataUrl={binaryData.dataUrl}
                onAddAnnotation={(a) => {
                  onAddAnnotation(a);
                  setAnnoDrawerOpen(true);
                }}
                onCopyWithCitation={onCopyWithCitation}
                onAskPiWithQuote={onAskPiWithQuote}
              />
            ) : (
              <div className="flex justify-center">
                <img
                  src={binaryData.dataUrl}
                  alt={activePreview.name}
                  style={{ boxShadow: 'var(--shadow-paper)' }}
                  className="max-h-[calc(100vh-180px)] max-w-full rounded-[10px] bg-white object-contain"
                />
              </div>
            )
          ) : (
            <article
              ref={paperRef}
              onMouseUp={handleMouseUp}
              style={{ boxShadow: 'var(--shadow-paper)' }}
              className="mx-auto max-w-[720px] select-text rounded-[10px] bg-[var(--bg-paper)] px-11 py-9 text-[14px] leading-[1.82] text-[var(--text-primary)]"
            >
              <h1 className="mb-1.5 text-center text-[18px] font-semibold tracking-[-0.015em]">
                {activePreview.name.replace(/\.(pdf|docx|md|txt)$/i, '')}
              </h1>
              <div className="mb-6 border-b border-[var(--hairline)] pb-3 text-center text-[11.5px] text-[var(--text-tertiary)]">
                划选正文可四色高亮、添加批注、一键带出处复制或直接交由右侧 AI 助手分析
              </div>
              {paragraphs.map((p, idx) => (
                <div
                  key={idx}
                  id={`cf-para-${idx}`}
                  data-para-idx={idx}
                  className="relative -mx-2 mb-3.5 rounded-[6px] px-2 py-1 transition-colors"
                >
                  <span className="font-mono-ui pointer-events-none absolute -left-8 top-1.5 select-none text-[10.5px] text-[var(--text-tertiary)]">
                    P{idx + 1}
                  </span>
                  {renderHighlightedPara(p, idx)}
                </div>
              ))}
            </article>
          )}

          {/* VS Code-style Overview Ruler (Highlights & Annotations on Scrollbar Edge) */}
          {paragraphs.length > 0 && docAnnotations.length > 0 && (
            <div
              className="pointer-events-none fixed right-0 top-[120px] bottom-[30px] w-[6px]"
              style={{ position: 'sticky', float: 'right', top: 0 }}
            >
              {docAnnotations.map((a) => {
                const pct = Math.min(
                  95,
                  Math.max(4, ((a.paraIndex + 0.5) / paragraphs.length) * 100)
                );
                const cMap: Record<AnnotationItem['color'], string> = {
                  'hl-yellow': 'var(--hl-yellow-dot)',
                  'hl-green': 'var(--hl-green-dot)',
                  'hl-blue': 'var(--hl-blue-dot)',
                  'hl-rose': 'var(--hl-rose-dot)',
                };
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onLocatePara(a.filePath, a.paraIndex, a.page)}
                    title={`P${a.paraIndex + 1}: ${a.note}`}
                    style={{
                      top: `${pct}%`,
                      background: cMap[a.color],
                    }}
                    className="pointer-events-auto absolute right-0 h-[4px] w-[10px] rounded-l-[2px] opacity-85 hover:opacity-100"
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Draggable Split Divider + Independent Right Compare Group */}
        {splitOpen && activeRightTab && (
          <>
            <div
              onPointerDown={startDragSplitDivider}
              title="拖动调整左右文档比例"
              className="z-20 -mx-[2px] w-[5px] shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-[var(--accent)]/40"
            />
            <div
              onMouseDown={() => onFocusGroup('right')}
              style={{ width: `${100 - splitRatio}%` }}
              className={`flex min-w-0 shrink-0 flex-col border-l border-[var(--hairline)] bg-[var(--bg-viewport)] ${
                focusedGroup === 'right'
                  ? 'ring-1 ring-inset ring-[var(--accent)]/35'
                  : ''
              }`}
            >
              {/* Independent Right Multi-Tab Bar */}
              <div className="flex h-[34px] shrink-0 items-center justify-between gap-1 border-b border-[var(--hairline)] bg-[var(--bg-sidebar-solid)] px-1.5">
                <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                  {rightTabs.map((rt) => {
                    const isAct = rt.path === activeRightTab.path;
                    return (
                      <div
                        key={rt.path}
                        onClick={() => {
                          onFocusGroup('right');
                          onSelectRightTab(rt.path);
                        }}
                        className={`group flex h-[26px] max-w-[180px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-[11.5px] transition-colors ${
                          isAct
                            ? 'bg-[var(--bg-paper)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                        title={rt.name}
                      >
                        <FileTypeIcon name={rt.name} size={13} />
                        <span className="truncate">{rt.name}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCloseRightTab(rt.path);
                          }}
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] opacity-60 hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] hover:opacity-100"
                        >
                          <X size={10} strokeWidth={1.6} />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="flex shrink-0 items-center gap-0.5 pl-1">
                  {rightMirror && returnButton}
                  <button
                    type="button"
                    onClick={() => onMoveTabToLeft(activeRightTab)}
                    title="将此文档移至左侧主区"
                    className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeftRight size={12} strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onPopoutTab(activeRightTab)}
                    title="弹出为独立 macOS 窗口（支持置顶）"
                    className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                  >
                    <PictureInPicture2 size={12} strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={onCloseSplit}
                    title="关闭右侧对照区"
                    className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                  >
                    <X size={12} strokeWidth={1.6} />
                  </button>
                </div>
              </div>

              {/* Right Group High-Fidelity Body */}
              <div className="relative min-h-0 flex-1 overflow-auto">
                {!rightMirror && loadingRightBinary ? (
                  <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-[var(--text-tertiary)]">
                    <Loader2 size={15} className="animate-spin text-[var(--accent)]" />
                    <span>正在加载原貌文档…</span>
                  </div>
                ) : !rightMirror && rightBinaryData?.mime === 'application/pdf' ? (
                  <PdfOriginalViewer
                    filePath={activeRightTab.path}
                    fileName={activeRightTab.name}
                    dataUrl={rightBinaryData.dataUrl}
                    annotations={annotations.filter((a) => !a.linkPending && a.filePath === activeRightTab.path)}
                    locatedToken={locateRight ? locatedPara?.token : undefined}
                    locatedPage={locateRight && locatedPara?.path === activeRightTab.path ? targetPage : null}
                    onExportAnnotatedPdf={
                      onExportAnnotatedPdf
                        ? () =>
                            onExportAnnotatedPdf(
                              activeRightTab.path,
                              annotations.filter((a) => !a.linkPending && a.filePath === activeRightTab.path),
                              rightBinaryData.previewDigest
                            )
                        : undefined
                    }
                    onAddAnnotation={onAddAnnotation}
                    onAskPiWithQuote={onAskPiWithQuote}
                    onCopyWithCitation={onCopyWithCitation}
                  />
                ) : !rightMirror && rightBinaryData?.mime ===
                  'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ? (
                  <DocxOriginalViewer
                    filePath={activeRightTab.path}
                    fileName={activeRightTab.name}
                    dataUrl={rightBinaryData.dataUrl}
                    onAddAnnotation={onAddAnnotation}
                    onAskPiWithQuote={onAskPiWithQuote}
                    onCopyWithCitation={onCopyWithCitation}
                  />
                ) : !rightMirror && rightBinaryData?.mime.startsWith('image/') ? (
                  <div className="flex h-full items-center justify-center overflow-auto p-5">
                    <img
                      src={rightBinaryData.dataUrl}
                      alt={activeRightTab.name}
                      className="max-h-full max-w-full rounded-[6px] shadow-[var(--shadow-paper)]"
                    />
                  </div>
                ) : splitPreview ? (
                  <div className="h-full overflow-y-auto p-5">
                    <div
                      style={{ boxShadow: 'var(--shadow-paper)' }}
                      className="select-text rounded-[10px] bg-[var(--bg-paper)] p-6 text-[13.5px] leading-[1.78] text-[var(--text-primary)]"
                    >
                      {rightMirror && <p className="mb-2 text-[11px] text-[var(--text-tertiary)]">文本镜像</p>}
                      {rightParagraphs.map((p, i) => (
                          <p key={i} id={`cf-right-para-${i}`} className="mb-3">
                            {p}
                          </p>
                        ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center text-[12.5px] text-[var(--text-tertiary)]">
                    在左侧案卷树按 ⌘ + 单击，即可将任意证据材料放入此对照区
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {/* Slide-over Context-Aware LLM Semantic Review Drawer (#REQ-008) */}
        <aside
          style={{
            transition: 'transform 240ms var(--ease-drawer)',
            transform: reviewDrawerOpen ? 'translateX(0)' : 'translateX(100%)',
          }}
          className="absolute right-0 top-0 bottom-0 z-20 flex w-[340px] flex-col border-l border-[var(--hairline)] bg-[var(--bg-overlay)] shadow-[var(--shadow-drawer)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--hairline)] px-3 py-2 text-[12.5px] font-semibold">
            <span className="flex items-center gap-1.5">
              <ShieldAlert size={14} className="text-[var(--accent)]" />
              <span>大模型语义安检</span>
            </span>
            <button
              type="button"
              onClick={() => setReviewDrawerOpen(false)}
              className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
            >
              <X size={13} strokeWidth={1.6} />
            </button>
          </div>

          <div className="space-y-2 border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[11.5px]">
            <button
              type="button"
              disabled={semanticRunning || !activePreview?.content?.trim()}
              onClick={() => void runLlmSemanticAudit()}
              className="flex h-7 w-full items-center justify-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {semanticRunning ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Sparkles size={13} strokeWidth={1.6} />
              )}
              <span>
                {semanticRunning
                  ? '正在语义安检…'
                  : activeSemanticEntry
                  ? '重新执行语义安检'
                  : '开始语义安检'}
              </span>
            </button>
            {activeSemanticEntry && (
              <div className="flex items-center justify-between text-[11px] text-[var(--text-tertiary)] tabular">
                <span>
                  高危 {semanticBlockCount} · 警示 {semanticWarnCount} · 提示 {semanticInfoCount}
                </span>
                <span>复核于 {activeSemanticEntry.checkedAt}</span>
              </div>
            )}
            {semanticError && (
              <div className="rounded-[6px] bg-[var(--warning-soft)] px-2.5 py-1.5 text-[11px] text-[var(--warning)]">
                {semanticError}
              </div>
            )}
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
            {!activeSemanticEntry ? (
              <div className="px-3 py-10 text-center text-[12px] leading-relaxed text-[var(--text-tertiary)]">
                点击上方按钮，结合本案诉讼地位与上下文逐段核查文书风险。
              </div>
            ) : activeReviewFindings.length === 0 && semanticError ? null
              : activeReviewFindings.length === 0 && activeSemanticEntry.findings.length > 0 ? (
              <div className="p-3 text-[12px] text-[var(--text-secondary)]">本次提示已全部忽略</div>
            ) : activeReviewFindings.length === 0 ? (
              <div className="px-3 py-10 text-center text-[12px] text-[var(--success)]">
                大模型语义安检完成，已提取的正文中未发现风险项。请对照原件复核。
              </div>
            ) : (
              activeReviewFindings.map((f) => (
                <div
                  key={f.id}
                  className="rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-2.5 text-left"
                >
                  <div className="mb-1 flex items-center justify-between gap-1 text-[11px]">
                    <span
                      className={`rounded px-1.5 py-0.5 font-semibold ${
                        f.severity === 'block'
                          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          : f.severity === 'warn'
                          ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                          : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      }`}
                    >
                      {f.label}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (activeTabPath) {
                            setViewMode('text');
                            onLocatePara(activeTabPath, f.paraIndex);
                          }
                        }}
                        className="tabular text-[10.5px] font-medium text-[var(--accent)] hover:underline"
                      >
                        第 {f.lineNumber} 段 →
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDismissedFindingIds((prev) => ({ ...prev, [f.id]: true }))
                        }
                        className="text-[10.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                      >
                        忽略
                      </button>
                    </div>
                  </div>
                  {f.snippet && (
                    <div className="text-[12px] leading-snug font-medium text-[var(--text-primary)]">
                      {f.snippet}
                    </div>
                  )}
                  <div className="mt-1 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                    {f.reason}
                  </div>
                  {f.suggestion && (
                    <div className="mt-1 rounded bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-tertiary)]">
                      建议：{f.suggestion}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </aside>

        {/* Slide-over Annotations & Excerpt Drawer */}
        <aside
          style={{
            transition: 'transform 240ms var(--ease-drawer)',
            transform: annoDrawerOpen ? 'translateX(0)' : 'translateX(100%)',
          }}
          className="absolute right-0 top-0 bottom-0 z-20 flex w-[300px] flex-col border-l border-[var(--hairline)] bg-[var(--bg-overlay)] shadow-[var(--shadow-drawer)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--hairline)] px-3 py-2 text-[12.5px] font-semibold">
            <span>阅卷摘录与批注（{annoScope === 'doc' ? docAnnotations.length : annotations.length}）</span>
            <div className="flex items-center gap-1">
              {(annoScope === 'doc' ? docAnnotations : annotations).length > 0 && (
                <button
                  type="button"
                  title="复制全部摘录为 Markdown（带出处）"
                  onClick={() => {
                    const list = (annoScope === 'doc' ? docAnnotations : annotations).filter(
                      (a) => annoColorFilter === 'all' || a.color === annoColorFilter
                    );
                    const md = list
                      .map((a, idx) => {
                        const fn = a.fileName || a.filePath.split('/').pop() || '案卷文件';
                        const pg = a.page || a.paraIndex + 1;
                        const tag = a.linkPending ? '关联待核' : a.tag || '摘录';
                        return `${idx + 1}. 【${tag}】《${fn}》第 ${pg} 页\n   - 批注：${a.note}\n   - 原文：${a.quote}`;
                      })
                      .join('\n\n');
                    void copyText(md, onToast, `已复制 ${list.length} 条带出处阅卷摘录`);
                  }}
                  className="flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  <Copy size={11} />
                  <span>导出</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setAnnoDrawerOpen(false)}
                className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
              >
                <X size={13} strokeWidth={1.6} />
              </button>
            </div>
          </div>

          {/* Scope + Legal Meaning Filter */}
          <div className="border-b border-[var(--hairline)] px-2.5 py-2 space-y-1.5">
            <div className="grid grid-cols-2 rounded-[6px] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setAnnoScope('doc')}
                className={`rounded-[5px] py-1 font-medium transition-colors ${
                  annoScope === 'doc'
                    ? 'bg-[var(--bg-paper)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                }`}
              >
                当前文档（{docAnnotations.length}）
              </button>
              <button
                type="button"
                onClick={() => setAnnoScope('case')}
                className={`rounded-[5px] py-1 font-medium transition-colors ${
                  annoScope === 'case'
                    ? 'bg-[var(--bg-paper)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                }`}
              >
                全案摘录（{annotations.length}）
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ['all', null, '全部'],
                  ['hl-green', 'var(--hl-green-dot)', '有利'],
                  ['hl-rose', 'var(--hl-rose-dot)', '风险'],
                  ['hl-yellow', 'var(--hl-yellow-dot)', '疑点'],
                  ['hl-blue', 'var(--hl-blue-dot)', '节点'],
                ] as const
              ).map(([key, dot, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setAnnoColorFilter(key)}
                  className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                    annoColorFilter === key
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--hairline)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {dot && <span className="h-1.5 w-1.5 rounded-full" style={{ background: dot }} />}
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
            {(() => {
              const list = (annoScope === 'doc' ? docAnnotations : annotations).filter(
                (a) => annoColorFilter === 'all' || a.color === annoColorFilter
              );
              if (list.length === 0) {
                return (
                  <div className="px-3 py-8 text-center text-[12px] leading-relaxed text-[var(--text-tertiary)]">
                    在原件中划选文字，或点击「框选截图」截取扫描件公章/签名/表格，即可沉淀带出处的阅卷摘录
                  </div>
                );
              }
              return list.map((a) => {
                const displayFileName = a.fileName || a.filePath.split('/').pop() || '文件';
                const displayPage = a.page || a.paraIndex + 1;
                const source = `${a.linkPending ? '【关联待核】' : ''}《${displayFileName}》第 ${displayPage} 页`;
                const borderColor =
                  a.color === 'hl-yellow'
                    ? 'var(--hl-yellow-dot)'
                    : a.color === 'hl-green'
                    ? 'var(--hl-green-dot)'
                    : a.color === 'hl-blue'
                    ? 'var(--hl-blue-dot)'
                    : 'var(--hl-rose-dot)';
                return (
                  <div
                    key={a.id}
                    onClick={() => a.linkPending ? onToast('无法确认原文件，已保留批注') : onLocatePara(a.filePath, a.paraIndex, a.page)}
                    className="group cursor-pointer rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-2.5 transition-colors hover:border-[var(--accent-border)]"
                  >
                    {a.linkPending && (
                      <p className="mb-1 break-all text-[11.5px] text-[var(--warning)]">
                        关联待核 · {a.relPath || a.filePath}
                      </p>
                    )}
                    <div className="mb-1 flex items-center justify-between gap-1 text-[10.5px]">
                      <span className="truncate font-medium text-[var(--text-secondary)]">
                        {annoScope === 'case' ? `《${displayFileName}》` : a.tag || '阅卷摘录'}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
                          style={{ background: borderColor }}
                        >
                          {a.tag || (a.kind === 'area' ? '框选截图' : '高亮')}
                        </span>
                        {onDeleteAnnotation && (
                          <button
                            type="button"
                            title="删除此摘录"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteAnnotation(a.id);
                            }}
                            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] group-hover:opacity-100"
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                    {a.imageDataUrl && (
                      <div className="mb-1.5 overflow-hidden rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-1">
                        <img
                          src={a.imageDataUrl}
                          alt={a.note}
                          className="max-h-[120px] w-full rounded object-contain"
                        />
                      </div>
                    )}
                    {!a.imageDataUrl && (
                      <div
                        className="mb-1.5 border-l-2 pl-2 text-[12px] leading-snug text-[var(--text-primary)]"
                        style={{ borderLeftColor: borderColor }}
                      >
                        {a.quote}
                      </div>
                    )}
                    <div className="text-[12px] text-[var(--text-secondary)]">{a.note}</div>
                    <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--text-tertiary)]">
                      <span>{a.linkPending ? `原记录 P${displayPage}` : `定位至 P${displayPage} →`}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCopyWithCitation(
                              a.imageDataUrl ? a.note : a.quote,
                              source
                            );
                          }}
                          className="rounded px-1 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          复制
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAskPiWithQuote(
                              a.imageDataUrl ? a.note : a.quote,
                              source
                            );
                          }}
                          className="rounded px-1 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                        >
                          问助手
                        </button>
                        <span className="tabular">{a.createdAt}</span>
                      </div>
                    </div>
                  </div>
                );
              });
            })()}
          </div>
        </aside>
      </div>

      {/* Floating Selection Popover (Apple Preview Style + Copy-with-Citation) */}
      {selPop && activePreview && (
        <div
          data-sel-pop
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
              ['hl-yellow', 'var(--hl-yellow-swatch)', '琥珀黄'],
              ['hl-green', 'var(--hl-green-swatch)', '鼠尾草绿'],
              ['hl-blue', 'var(--hl-blue-swatch)', '天蓝'],
              ['hl-rose', 'var(--hl-rose-swatch)', '玫瑰红'],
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
              onCopyWithCitation(
                selPop.text,
                `《${activePreview.name}》P${selPop.paraIndex + 1}`
              );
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
              onAskPiWithQuote(
                selPop.text,
                `《${activePreview.name}》P${selPop.paraIndex + 1}`
              );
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
