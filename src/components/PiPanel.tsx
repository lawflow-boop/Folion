import { isImeKey } from '../lib/keyboard';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  AtSign,
  BookOpenCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FilePlus2,
  FileText,
  Layers,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  ScanText,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiModelOption,
  AiProviderKey,
  AiSession,
  GeneratedDocFile,
  KnowledgeSummary,
  OcrQueueMode,
  PiEntry,
  PiRuntimeStatus,
  TreeNode,
  WorkspaceConfig,
} from '../types';
import { backend } from '../lib/backend';
import {
  formatOcrRunFeedback,
  getOcrCounts,
  resolvePrimaryOcrAction,
} from '../lib/ocrStatus';
import {
  PROVIDER_PRESETS,
  analysisConfigured,
  applyModelSelection,
  switchProviderKeepingProfiles,
} from '../lib/aiModelCatalog';
import { FileTypeIcon } from './FileTypeIcon';

export type AiPanelTab = 'case' | 'doc' | 'history';

interface PiPanelProps {
  activeTab: AiPanelTab;
  onTabChange: (tab: AiPanelTab) => void;
  sessions: AiSession[];
  activeSession: AiSession | null;
  deletingSessionIds?: string[];
  activeDocName: string | null;
  activeDocRelPath: string | null;
  caseFiles: TreeNode[];
  attachedFiles: TreeNode[];
  onAttachFile: (node: TreeNode) => void;
  onRemoveAttachedFile: (relPath: string) => void;
  draft: string;
  pendingQuery?: string | null;
  loading: boolean;
  config: WorkspaceConfig;
  runtimeStatus: PiRuntimeStatus | null;
  knowledgeSummary: KnowledgeSummary | null;
  ocrRunning: boolean;
  streamingText?: string;
  streamFailure?: string | null;
  bgProgress?: {
    kind: 'md' | 'ocr';
    caseId: string;
    current: number;
    total: number;
    fileName: string;
  } | null;
  onOpenAiSettings: () => void;
  onQuickUpdateConfig?: (next: WorkspaceConfig) => Promise<void> | void;
  onRunOcrNow: (mode?: OcrQueueMode) => void;
  onCancelOcr?: () => void;
  onOpenKnowledge?: () => void;
  onOpenOcrReview?: () => void;
  onNewChat: (scope: 'case' | 'doc') => void;
  onSelectSession: (session: AiSession) => void;
  onDeleteSession: (sessionId: string) => void;
  onDraftChange: (v: string) => void;
  onSend: (query: string, scope: 'doc' | 'case', typedDraft?: string) => void;
  onLocateCite: (relPath: string, paraIndex: number, page?: number) => void;
  onCopyEntry: (entry: PiEntry) => void;
  onSaveAsDraft: (entry: PiEntry) => void;
  onOpenGeneratedFile: (file: GeneratedDocFile) => void;
  onOpenExternalFile: (path: string) => void;
}

function stripMarkdownSyntax(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^[-*]{3,}\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const PiPanel: React.FC<PiPanelProps> = ({
  activeTab,
  onTabChange,
  sessions,
  activeSession,
  deletingSessionIds = [],
  activeDocName,
  activeDocRelPath,
  caseFiles,
  attachedFiles,
  onAttachFile,
  onRemoveAttachedFile,
  draft,
  pendingQuery,
  loading,
  config,
  runtimeStatus,
  knowledgeSummary,
  ocrRunning,
  streamingText,
  streamFailure,
  bgProgress,
  onOpenAiSettings,
  onQuickUpdateConfig,
  onRunOcrNow,
  onCancelOcr,
  onOpenKnowledge,
  onOpenOcrReview,
  onNewChat,
  onSelectSession,
  onDeleteSession,
  onDraftChange,
  onSend,
  onLocateCite,
  onCopyEntry,
  onSaveAsDraft,
  onOpenGeneratedFile,
  onOpenExternalFile,
}) => {
  const streamRef = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionStart, setMentionStart] = useState<number>(-1);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [loadingMenuModels, setLoadingMenuModels] = useState(false);
  const [menuModels, setMenuModels] = useState<AiModelOption[]>([]);
  const modelMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape') setModelMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [modelMenuOpen]);

  const currentProviderModels = useMemo(() => {
    if (menuModels.length > 0) return menuModels;
    const cached = config.aiProviderProfiles?.[config.aiProvider]?.cachedModels;
    if (cached && cached.length > 0) return cached;
    return PROVIDER_PRESETS[config.aiProvider]?.fallbackModels || [];
  }, [menuModels, config.aiProvider, config.aiProviderProfiles]);

  const configuredOtherProviders = useMemo(() => {
    const profiles = config.aiProviderProfiles || {};
    return (Object.keys(PROVIDER_PRESETS) as AiProviderKey[]).filter((k) => {
      if (k === config.aiProvider) return false;
      if (k === 'ollama') return true;
      return Boolean(profiles[k]?.apiKey?.trim());
    });
  }, [config.aiProvider, config.aiProviderProfiles]);

  const menuRequest = useRef(0);
  useEffect(() => {
    menuRequest.current++;
    setMenuModels([]);
    setLoadingMenuModels(false);
  }, [config.aiProvider, config.aiBaseUrl, config.aiApiKey, config.aiEngine]);

  const refreshLiveModelsInMenu = async () => {
    if (config.aiEngine === 'offline') return;
    const request = ++menuRequest.current;
    if (!config.aiBaseUrl.trim()) return;
    setLoadingMenuModels(true);
    try {
      const res = await backend.listAiModels(config);
      if (request === menuRequest.current && res.ok && res.models.length > 0) {
        setMenuModels(res.models);
      }
    } catch {
      // ignore
    } finally {
      if (request === menuRequest.current) setLoadingMenuModels(false);
    }
  };

  const mentionCandidates = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase();
    const list = q
      ? caseFiles.filter(
          (f) =>
            f.name.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q)
        )
      : caseFiles;
    return list.slice(0, 14);
  }, [caseFiles, mentionQuery]);

  const handleComposerChange = (val: string, caret: number) => {
    onDraftChange(val);
    const before = val.slice(0, caret);
    const atPos = before.lastIndexOf('@');
    if (atPos >= 0) {
      const charBefore = atPos === 0 ? ' ' : before[atPos - 1];
      const afterAt = before.slice(atPos + 1);
      if (/\s/.test(charBefore) && !/\s/.test(afterAt)) {
        setMentionOpen(true);
        setMentionStart(atPos);
        setMentionQuery(afterAt);
        setMentionIdx(0);
        return;
      }
    }
    setMentionOpen(false);
    setMentionStart(-1);
  };

  const pickMentionFile = (node: TreeNode) => {
    onAttachFile(node);
    if (mentionStart >= 0 && textareaRef.current) {
      const caret = textareaRef.current.selectionStart ?? draft.length;
      const before = draft.slice(0, mentionStart);
      const after = draft.slice(caret);
      const next = `${before}${after}`.replace(/^\s+/, '');
      onDraftChange(next);
    }
    setMentionOpen(false);
    setMentionStart(-1);
    setMentionQuery('');
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const entries = activeSession?.entries ?? [];
  const effectiveScope: 'case' | 'doc' = activeTab === 'doc' ? 'doc' : 'case';

  React.useLayoutEffect(() => {
    atBottom.current = true;
  }, [activeTab, activeSession?.id]);

  React.useLayoutEffect(() => {
    if (loading && pendingQuery) atBottom.current = true;
  }, [loading, pendingQuery]);

  React.useLayoutEffect(() => {
    const pane = streamRef.current;
    if (pane && atBottom.current && activeTab !== 'history') pane.scrollTop = pane.scrollHeight;
  }, [entries.length, loading, pendingQuery, activeTab, activeSession?.id, streamingText, streamFailure]);

  const activeSessionDeleting = Boolean(
    activeSession && deletingSessionIds.includes(activeSession.id)
  );

  const submit = (text?: string) => {
    const q = (text ?? draft).trim();
    if (!q || loading || activeSessionDeleting) return;
    if (effectiveScope === 'doc' && !activeDocRelPath) return;
    onSend(q, effectiveScope, text === undefined ? draft : undefined);
  };

  const engineLabel =
    config.aiEngine === 'offline'
      ? '纯离线模式'
      : config.aiEngine === 'pi_cli' ? 'Pi 隔离代理'
      : analysisConfigured(config) ? config.aiModel || 'AI 模型' : '配置模型';

  const engineReady = config.aiEngine === 'offline' || analysisConfigured(config, runtimeStatus?.available);

  const ocrCounts = getOcrCounts(knowledgeSummary);
  const indexedCount = ocrCounts.indexed;
  const pendingOcr = ocrCounts.pending;
  const emptyOcr = ocrCounts.empty;
  const failedOcr = ocrCounts.failed;
  const attentionOcr = ocrCounts.attentionCount;
  const primaryOcrAction = resolvePrimaryOcrAction(knowledgeSummary);
  const lastOcrRun = knowledgeSummary?.lastOcrRun ?? null;
  const lastOcrFeedback = lastOcrRun && knowledgeSummary ? formatOcrRunFeedback(knowledgeSummary) : null;
  const hasDangerOcrState = failedOcr > 0 || lastOcrRun?.outcome === 'failed';
  const hasWarningOcrState =
    !hasDangerOcrState && (pendingOcr > 0 || emptyOcr > 0 || Boolean(lastOcrRun?.cancelled));

  const ocrStatusHeadline = (() => {
    const parts: string[] = [];
    if (pendingOcr > 0) parts.push(`${pendingOcr} 份待 OCR`);
    if (emptyOcr > 0) parts.push(`${emptyOcr} 份未识别待核`);
    if (failedOcr > 0) parts.push(`${failedOcr} 份失败待核`);
    return parts.join(' · ');
  })();

  const quickPrompts =
    effectiveScope === 'doc'
      ? [
          '提炼本文件核心内容与要点',
          '排查本文件关键条款与法律风险',
          '核对本文件全部金额、日期与主体',
        ]
      : [
          '梳理全案事实与核心时间线',
          '归纳本案主要争议焦点',
          '排查证据链缺口与对方抗辩',
        ];

  const nonEmptySessions = sessions.filter((s) => s.entries.length > 0);

  return (
    <div
      data-ai-drop-zone="true"
      className="flex h-full flex-col bg-[var(--bg-inspector)]"
    >
      {/* Header */}
      <div className="flex h-[34px] shrink-0 items-center justify-between border-b border-[var(--hairline)] px-3">
        <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
          <span className="flex h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-[var(--accent-fill)] text-white">
            <Sparkles size={11} strokeWidth={1.8} />
          </span>
          <span>AI 案件助手</span>
        </div>
        <div ref={modelMenuRef} className="relative">
          <button
            type="button"
            onClick={() => {
              if (!onQuickUpdateConfig) {
                onOpenAiSettings();
                return;
              }
              setModelMenuOpen((v) => {
                const opening = !v;
                if (opening && menuModels.length === 0) {
                  void refreshLiveModelsInMenu();
                }
                return opening;
              });
            }}
            title="点击快速切换大模型或厂商（支持实时拉取可用模型）"
            className={`flex max-w-[175px] items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
              engineReady
                ? 'bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85'
                : 'bg-[var(--warning-soft)] text-[var(--warning)] hover:opacity-85'
            }`}
          >
            <Sparkles size={11} strokeWidth={1.6} className="shrink-0" />
            <span className="truncate">{engineLabel}</span>
            <ChevronDown size={11} strokeWidth={1.7} className="shrink-0 opacity-75" />
          </button>

          {modelMenuOpen && (
            <div
              style={{ boxShadow: 'var(--shadow-popover)' }}
              className="absolute right-0 top-[calc(100%+6px)] z-50 w-[264px] overflow-hidden rounded-[10px] border border-[var(--hairline-strong)] bg-[var(--bg-overlay)] text-[12px]"
            >
              <div className="flex items-center justify-between border-b border-[var(--hairline)] px-3 py-2">
                <span className="font-semibold text-[var(--text-primary)]">
                  {PROVIDER_PRESETS[config.aiProvider]?.label || '当前接口'} 模型
                </span>
                <button
                  type="button"
                  disabled={loadingMenuModels || config.aiEngine === 'offline'}
                  onClick={() => void refreshLiveModelsInMenu()}
                  title="从接口重新拉取最新可用模型"
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--accent)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  {loadingMenuModels ? (
                    <Loader2 size={10} className="animate-spin" />
                  ) : (
                    <RefreshCw size={10} />
                  )}
                  <span>刷新</span>
                </button>
              </div>

              <div className="max-h-[210px] overflow-y-auto p-1">
                {currentProviderModels.map((m) => {
                  const selected = config.aiEngine !== 'offline' && config.aiModel === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={async () => {
                        setModelMenuOpen(false);
                        if (onQuickUpdateConfig) {
                          await onQuickUpdateConfig(
                            applyModelSelection(config, m.id, m.contextTokens, currentProviderModels)
                          );
                        }
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left transition-colors ${
                        selected
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <span className="truncate font-mono text-[11.5px]">{m.label || m.id}</span>
                      {selected && <Check size={12} className="shrink-0" />}
                    </button>
                  );
                })}
                {currentProviderModels.length === 0 && (
                  <div className="px-2.5 py-2 text-[11px] text-[var(--text-tertiary)]">
                    尚未识别到模型，请点击下方进入设置配置接口与 Key。
                  </div>
                )}
              </div>

              {configuredOtherProviders.length > 0 && (
                <div className="border-t border-[var(--hairline)] p-1">
                  <div className="px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-tertiary)]">
                    切换已配置厂商
                  </div>
                  {configuredOtherProviders.map((pk) => (
                    <button
                      key={pk}
                      type="button"
                      onClick={async () => {
                        setModelMenuOpen(false);
                        setMenuModels([]);
                        if (onQuickUpdateConfig) {
                          await onQuickUpdateConfig(switchProviderKeepingProfiles(config, pk));
                        }
                      }}
                      className="flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <span>{PROVIDER_PRESETS[pk].label}</span>
                      <span className="truncate font-mono text-[10.5px] text-[var(--text-tertiary)]">
                        {config.aiProviderProfiles?.[pk]?.model || PROVIDER_PRESETS[pk].defaultModel}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-[var(--hairline)] bg-[var(--bg-canvas)] p-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    setModelMenuOpen(false);
                    if (onQuickUpdateConfig) {
                      await onQuickUpdateConfig({
                        ...config,
                        aiEngine: config.aiEngine === 'offline' ? 'api' : 'offline',
                      });
                    }
                  }}
                  className="rounded-[6px] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {config.aiEngine === 'offline' ? '退出离线模式' : '切至纯离线'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModelMenuOpen(false);
                    onOpenAiSettings();
                  }}
                  className="flex items-center gap-1 rounded-[6px] px-2 py-1 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
                >
                  <Settings size={11} />
                  <span>接口与模型设置</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Case Context Readiness Bar (Unified OCR states: pending / empty / failed / cancelled / indexed) */}
      <div
        className={`border-b px-3 py-2 text-[11px] ${
          hasDangerOcrState
            ? 'border-[var(--danger)]/25 bg-[var(--danger-soft)] text-[var(--danger)]'
            : hasWarningOcrState
            ? 'border-[var(--warning)]/25 bg-[var(--warning-soft)] text-[var(--warning)]'
            : 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <BookOpenCheck
              size={12}
              strokeWidth={1.6}
              className={`shrink-0 ${
                hasDangerOcrState
                  ? 'text-[var(--danger)]'
                  : hasWarningOcrState
                  ? 'text-[var(--warning)]'
                  : 'text-[var(--accent)]'
              }`}
            />
            <span className="tabular truncate font-medium">
              {bgProgress && bgProgress.total > 0
                ? `${bgProgress.kind === 'ocr' ? '本机 OCR 识别中' : 'Markdown 同步中'} ${bgProgress.current}/${bgProgress.total}`
                : attentionOcr > 0
                ? ocrStatusHeadline
                : (
                  <>
                    已掌握本案 <strong className="tabular text-[var(--text-primary)]">{indexedCount}</strong> 份材料 · 已就绪
                  </>
                )}
            </span>
          </div>
          {ocrRunning ? (
            onCancelOcr ? (
              <button
                type="button"
                onClick={onCancelOcr}
                className="flex shrink-0 items-center gap-1 rounded-[5px] bg-[var(--bg-paper)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:opacity-90 active:scale-[0.97]"
              >
                <X size={10} />
                <span>取消</span>
              </button>
            ) : (
              <span className="flex shrink-0 items-center gap-1 text-[10.5px] font-medium opacity-80">
                <Loader2 size={10} className="animate-spin" />
                <span>OCR中</span>
              </span>
            )
          ) : (
            primaryOcrAction && !bgProgress && (
              <div className="flex shrink-0 items-center gap-1">
                {onOpenOcrReview && (emptyOcr > 0 || failedOcr > 0) && (
                  <button
                    type="button"
                    onClick={onOpenOcrReview}
                    title="弹窗逐份核查原件，可一键忽略纯图/空白页或单独重试"
                    className="flex shrink-0 items-center gap-1 rounded-[5px] bg-[var(--accent-fill)] px-2 py-0.5 text-[10.5px] font-medium text-white transition-opacity hover:opacity-90 active:scale-[0.97]"
                  >
                    <span>弹窗核查</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onRunOcrNow(primaryOcrAction.mode)}
                  className={`flex shrink-0 items-center gap-1 rounded-[5px] bg-[var(--bg-paper)] px-1.5 py-0.5 text-[10.5px] font-medium hover:opacity-90 active:scale-[0.97] ${
                    hasDangerOcrState ? 'text-[var(--danger)]' : 'text-[var(--warning)]'
                  }`}
                >
                  <ScanText size={10} />
                  <span>{primaryOcrAction.label}</span>
                </button>
                {onOpenKnowledge && (emptyOcr > 0 || failedOcr > 0) && (
                  <button
                    type="button"
                    onClick={onOpenKnowledge}
                    className="rounded-[5px] bg-[var(--bg-paper)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:opacity-90 active:scale-[0.97]"
                  >
                    明细
                  </button>
                )}
              </div>
            )
          )}
        </div>
        {lastOcrFeedback && !bgProgress ? (
          <div className="tabular mt-1 space-y-0.5 text-[10.5px] leading-snug opacity-95">
            <div>{lastOcrFeedback.headline}</div>
            {lastOcrFeedback.detail && (
              <div className="opacity-85">原因：{lastOcrFeedback.detail}</div>
            )}
          </div>
        ) : attentionOcr > 0 && !bgProgress ? (
          <div className="tabular mt-1 text-[10.5px] leading-snug opacity-90">
            {pendingOcr > 0
              ? `建议完成待处理扫描件识别后再结合全案综合分析（当前已索引 ${indexedCount} 份）。`
              : `以上材料尚未形成有效索引文本（当前已索引 ${indexedCount} 份），请核验原件或点击重试。`}
          </div>
        ) : null}
        {bgProgress && bgProgress.total > 0 && (
          <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-black/10">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                hasDangerOcrState
                  ? 'bg-[var(--danger)]'
                  : hasWarningOcrState
                  ? 'bg-[var(--warning)]'
                  : 'bg-[var(--accent)]'
              }`}
              style={{
                width: `${Math.min(
                  100,
                  Math.max(4, Math.round((bgProgress.current / bgProgress.total) * 100))
                )}%`,
              }}
            />
          </div>
        )}
      </div>

      {/* 3-Tab Switcher: 全案材料 | 当前文档 | 历史对话 */}
      <div className="flex items-center justify-between gap-1 border-b border-[var(--hairline)] px-2.5 py-1.5">
        <div className="flex items-center gap-0.5">
          {(
            [
              ['case', '全案材料'],
              ['doc', '当前文档'],
              ['history', `历史${nonEmptySessions.length > 0 ? ` (${nonEmptySessions.length})` : ''}`],
            ] as [AiPanelTab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => onTabChange(k)}
              className={`rounded-[6px] px-2 py-1 text-[11.5px] font-medium transition-colors ${
                activeTab === k
                  ? 'bg-[var(--bg-paper)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => onNewChat(activeTab === 'doc' ? 'doc' : 'case')}
          title={activeTab === 'doc' ? '针对当前文档新建对话' : '新建全案对话'}
          className="flex shrink-0 items-center gap-1 rounded-[6px] px-2 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
        >
          <MessageSquarePlus size={12} strokeWidth={1.6} />
          <span>新对话</span>
        </button>
      </div>

      {/* Sub-context strip showing clearly what Full Case vs Current Doc is looking at */}
      {activeTab !== 'history' && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--bg-paper)]/60 px-3 py-1.5 text-[11px]">
          {activeTab === 'doc' ? (
            <div className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
              <FileText size={11} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">
                {activeDocName ? (
                  <>
                    聚焦文档：<strong className="text-[var(--text-primary)]">{activeDocName}</strong>
                  </>
                ) : (
                  '请先在左侧点击打开一份案件文档'
                )}
              </span>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
              <Layers size={11} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">
                全案视角 · 跨文档综合研读（{indexedCount} 份）
              </span>
            </div>
          )}
        </div>
      )}

      {/* ========== TAB 3: HISTORY LIST ========== */}
      {activeTab === 'history' ? (
        <div className="flex-1 space-y-2 overflow-y-auto px-3 py-3">
          {nonEmptySessions.length === 0 ? (
            <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-4 text-center text-[12px] text-[var(--text-tertiary)]">
              <Clock size={18} className="mx-auto mb-1.5 opacity-50" />
              <div>本案暂无历史对话记录</div>
              <button
                type="button"
                onClick={() => onNewChat('case')}
                className="mt-2.5 inline-flex items-center gap-1 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1 text-[11.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                <MessageSquarePlus size={12} />
                <span>开启首次全案对话</span>
              </button>
            </div>
          ) : (
            nonEmptySessions.map((sess) => {
              const isCurrent = activeSession?.id === sess.id;
              const isDeleting = deletingSessionIds.includes(sess.id);
              return (
                <div
                  key={sess.id}
                  aria-disabled={isDeleting}
                  onClick={() => {
                    if (isDeleting) return;
                    onSelectSession(sess);
                  }}
                  className={`group rounded-[10px] border p-2.5 transition-colors ${
                    isDeleting
                      ? 'pointer-events-none cursor-not-allowed border-[var(--hairline)] bg-[var(--bg-subtle)] opacity-55'
                      : isCurrent
                      ? 'cursor-pointer border-[var(--accent)] bg-[var(--accent-soft)]/50'
                      : 'cursor-pointer border-[var(--hairline)] bg-[var(--bg-paper)] hover:border-[var(--hairline-strong)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="line-clamp-2 text-[12.5px] font-medium leading-snug text-[var(--text-primary)]">
                      {sess.title}
                    </div>
                    {isDeleting ? (
                      <span className="shrink-0 text-[10.5px] text-[var(--text-tertiary)]">
                        删除中…
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSession(sess.id);
                        }}
                        title="删除此历史对话"
                        className="shrink-0 rounded p-1 text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] group-hover:opacity-100"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-tertiary)]">
                    <span
                      className={`max-w-[180px] truncate rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium ${
                        sess.scope === 'case'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {sess.scope === 'case'
                        ? '全案材料'
                        : `文档 · ${sess.docName || sess.docRelPath || '未命名'}`}
                    </span>
                    <span className="shrink-0 tabular">
                      {sess.entries.length} 轮 · {sess.updatedAt}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <>
          {/* ========== TAB 1 & 2: ACTIVE CONVERSATION STREAM ========== */}
          <div
            ref={streamRef}
            onScroll={event => {
              const pane = event.currentTarget;
              atBottom.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40;
            }}
            className="flex-1 space-y-3.5 overflow-y-auto px-3.5 py-3.5 select-text"
          >
            {entries.length === 0 && !loading && !streamFailure && (
              <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-3.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                {activeTab === 'doc' ? (
                  <>
                    <div className="mb-1 font-semibold text-[var(--text-primary)]">
                      {activeDocName
                        ? `单文档精读：《${activeDocName}》`
                        : '请先在左侧选择一份文档'}
                    </div>
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      {activeDocName
                        ? '此对话仅针对当前打开的文档展开，与全案对话相互独立。您可以追问条款细节、核对数字日期或排查法律风险。'
                        : '打开任意 PDF、Word 或文本材料后，即可在此针对该文档独立提问。'}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="mb-1 font-semibold text-[var(--text-primary)]">
                      AI 助手已自动同步并了解本案全部材料
                    </div>
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      当前已读取 <strong className="text-[var(--text-primary)]">{indexedCount}</strong> 份案件材料，您可以直接就全案事实提问、交叉核对证据矛盾、归纳争议焦点或安排文书起草任务。
                    </p>
                  </>
                )}
                {!engineReady && (
                  <button
                    type="button"
                    onClick={onOpenAiSettings}
                    className="mt-2.5 flex items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                  >
                    <Settings size={12} />
                    <span>前往设置配置模型</span>
                  </button>
                )}
              </div>
            )}

            {entries.map((entry) => {
              const traceOpen = Boolean(expandedTraces[entry.id]);
              return (
                <div key={entry.id} className="space-y-2.5">
                  {/* User Sent Message (Quiet high-contrast right pill) */}
                  <div className="flex justify-end">
                    <div className="max-w-[88%] rounded-[12px] rounded-br-[4px] bg-[var(--accent-fill)] px-3.5 py-2 text-[12.8px] font-medium leading-[1.55] text-white shadow-[var(--shadow-message)]">
                      <div className="whitespace-pre-wrap break-words">{entry.query}</div>
                    </div>
                  </div>

                  {/* Orca-inspired Collapsible Execution Trace + Clean Paper Reply */}
                  <div className="group space-y-1.5">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedTraces((prev) => ({
                            ...prev,
                            [entry.id]: !prev[entry.id],
                          }))
                        }
                        className="flex min-w-0 items-center gap-1.5 rounded-[5px] py-0.5 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                      >
                        <span className="h-[6px] w-[6px] shrink-0 rounded-full bg-[var(--success)]" />
                        <span className="truncate font-medium">
                          {entry.trace || '已完成分析'}
                        </span>
                        {traceOpen ? (
                          <ChevronDown size={11} className="shrink-0 opacity-70" />
                        ) : (
                          <ChevronRight size={11} className="shrink-0 opacity-70" />
                        )}
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                        {!entry.needsConfig && (
                          <button
                            type="button"
                            onClick={() => onSaveAsDraft(entry)}
                            title="一键导出为 Word (.docx) 文件并保存到本案目录"
                            className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                          >
                            <FilePlus2 size={11} strokeWidth={1.6} />
                            <span>生成 Word</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onCopyEntry(entry)}
                          title="一键复制"
                          className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <Copy size={11} strokeWidth={1.5} />
                          <span>复制</span>
                        </button>
                      </div>
                    </div>

                    {traceOpen && (
                      <div className="rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        <div>执行轨迹：{entry.trace}</div>
                        {entry.engine && <div>推理引擎：{entry.engine}</div>}
                        <div>引用定位：{entry.cites.length} 处案卷出处</div>
                      </div>
                    )}

                    <section className="rounded-[12px] rounded-tl-[4px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-3.5 shadow-[var(--shadow-control)]">
                      <div className="whitespace-pre-wrap break-words text-[13px] leading-[1.72] text-[var(--text-primary)]">
                        {stripMarkdownSyntax(entry.verifiedText)}
                      </div>

                      {entry.generatedFile && (
                        <div className="mt-3 flex items-center justify-between gap-2 rounded-[9px] border border-[var(--accent-border)] bg-[var(--accent-soft)]/60 px-2.5 py-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <FileTypeIcon name={entry.generatedFile.name} size={18} />
                            <div className="min-w-0">
                              <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                {entry.generatedFile.name}
                              </div>
                              <div className="truncate text-[10.5px] text-[var(--text-secondary)]">
                                {entry.generatedFile.formatSource || '已生成 Word'} · {entry.generatedFile.relPath}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onOpenGeneratedFile(entry.generatedFile!)}
                              className="rounded-[6px] bg-[var(--accent-fill)] px-2 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)]"
                            >
                              打开查看
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenExternalFile(entry.generatedFile!.path)}
                              title="使用本机 Microsoft Word 打开编辑"
                              className="flex h-[24px] w-[24px] items-center justify-center rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              <ExternalLink size={11} />
                            </button>
                          </div>
                        </div>
                      )}

                      {entry.needsConfig && (
                        <div className="mt-2.5">
                          <button
                            type="button"
                            onClick={onOpenAiSettings}
                            className="flex items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                          >
                            <Settings size={12} />
                            <span>前往设置配置模型 →</span>
                          </button>
                        </div>
                      )}

                      {entry.cites.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--hairline)] pt-2">
                          {entry.cites.map((c, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => onLocateCite(c.relPath, c.paraIndex, c.page)}
                              className="rounded-[5px] bg-[var(--accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent-border)]"
                            >
                              {c.label}
                            </button>
                          ))}
                        </div>
                      )}

                      {entry.unverifiedHint && (
                        <div className="mt-2.5 rounded-[7px] bg-[var(--warning-soft)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--warning)]">
                          <strong>提示：</strong>
                          {entry.unverifiedHint}
                        </div>
                      )}
                    </section>
                  </div>
                </div>
              );
            })}

            {streamFailure && !loading && (
              <div role="alert" className="rounded-[7px] bg-[var(--warning-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--warning)]">
                <strong>{streamFailure.includes('尚未核验') ? '引用待核' : '生成未完成'}</strong>
                <div className="mt-1 break-words">{streamFailure.replace(/^生成未完成[：:]/, '')}</div>
              </div>
            )}

            {/* Instant Optimistic Sent Message + Thinking Indicator */}
            {loading && pendingQuery && (
              <div className="space-y-2.5">
                {pendingQuery && (
                  <div className="flex justify-end">
                    <div className="max-w-[88%] rounded-[12px] rounded-br-[4px] bg-[var(--accent-fill)] px-3.5 py-2 text-[12.8px] font-medium leading-[1.55] text-white shadow-[var(--shadow-message)]">
                      <div className="whitespace-pre-wrap break-words">{pendingQuery}</div>
                    </div>
                  </div>
                )}
                {streamingText ? (
                  <section className="rounded-[12px] rounded-tl-[4px] border border-[var(--accent-border)] bg-[var(--bg-paper)] p-3.5 shadow-[var(--shadow-message)]">
                    <div role="status" className="sticky top-0 mb-1.5 flex items-center gap-1.5 rounded-[6px] bg-[var(--bg-paper)] text-[11.5px] font-medium text-[var(--warning)]">
                      <span className="rounded-[6px] bg-[var(--warning-soft)] px-2 py-1">生成中，尚未核验</span>
                    </div>
                    <div className="whitespace-pre-wrap break-words text-[13px] leading-[1.72] text-[var(--text-primary)]">
                      {streamingText}
                      <span className="ml-0.5 inline-block h-[13px] w-[2px] animate-pulse bg-[var(--accent)] align-middle" />
                    </div>
                  </section>
                ) : (
                  <div className="flex items-center gap-2 rounded-[12px] rounded-tl-[4px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3.5 py-3 text-[12.5px] text-[var(--text-secondary)] shadow-[var(--shadow-message)]">
                    <Loader2 size={14} className="animate-spin text-[var(--accent)]" />
                    <span>
                      {activeTab === 'doc' && activeDocName
                        ? `正在精读《${activeDocName}》并作答…`
                        : `正在结合全案 ${indexedCount} 份材料思考与处理…`}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Context-specific Quick Prompts */}
          <div className="flex flex-wrap gap-1.5 px-3 pb-2">
            {quickPrompts.map((p) => (
              <button
                key={p}
                type="button"
                disabled={loading || (activeTab === 'doc' && !activeDocRelPath)}
                onClick={() => submit(p)}
                className="rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:text-[var(--accent)] disabled:opacity-50"
              >
                {p}
              </button>
            ))}
          </div>

          {/* Composer (+ @ File Mention Picker + Dragged File Chips) */}
          <div className="relative border-t border-[var(--hairline)] p-3">
            {/* Floating @ File Picker */}
            {mentionOpen && (
              <div
                style={{ boxShadow: 'var(--shadow-popover)' }}
                className="absolute bottom-[calc(100%-6px)] left-3 right-3 z-40 max-h-[240px] overflow-y-auto rounded-[10px] border border-[var(--hairline-strong)] bg-[var(--bg-overlay)] p-1.5 backdrop-blur-xl"
              >
                <div className="flex items-center justify-between px-2 py-1 text-[10.5px] font-semibold text-[var(--text-tertiary)]">
                  <span>选择本案文件加入讨论（↑↓ 选择 · ⏎ 确认）</span>
                  <span>{mentionCandidates.length} 份</span>
                </div>
                {mentionCandidates.length === 0 ? (
                  <div className="px-2 py-3 text-center text-[11.5px] text-[var(--text-tertiary)]">
                    未匹配到包含「{mentionQuery}」的文件
                  </div>
                ) : (
                  mentionCandidates.map((f, idx) => (
                    <button
                      key={f.path}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickMentionFile(f);
                      }}
                      className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] transition-colors ${
                        idx === mentionIdx
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <FileTypeIcon name={f.name} size={14} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{f.name}</div>
                        <div className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                          {f.relPath}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}

            {/* Attached / @-Mentioned / Dragged File Chips */}
            {attachedFiles.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {attachedFiles.map((f) => (
                  <span
                    key={f.path}
                    className="inline-flex max-w-full items-center gap-1 rounded-[6px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
                  >
                    <FileTypeIcon name={f.name} size={12} />
                    <span className="max-w-[170px] truncate">{f.name}</span>
                    <button
                      type="button"
                      onClick={() => onRemoveAttachedFile(f.relPath)}
                      className="ml-0.5 rounded hover:bg-[var(--accent)]/15"
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div
              style={{ boxShadow: 'var(--composer-shadow)' }}
              className="rounded-[12px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 pt-2.5 pb-2 transition-shadow focus-within:border-[var(--accent)] focus-within:shadow-[0_0_0_2.5px_var(--accent-soft)]"
            >
              <textarea
                ref={textareaRef}
                rows={2}
                value={draft}
                disabled={activeSessionDeleting || (activeTab === 'doc' && !activeDocRelPath)}
                onChange={(e) =>
                  handleComposerChange(e.target.value, e.target.selectionStart ?? e.target.value.length)
                }
                onKeyDown={(e) => {
                  if (isImeKey(e.nativeEvent)) return;
                  if (mentionOpen && mentionCandidates.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setMentionIdx((i) => (i + 1) % mentionCandidates.length);
                      return;
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setMentionIdx((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                      return;
                    }
                    if (e.key === 'Enter' || e.key === 'Tab') {
                      e.preventDefault();
                      pickMentionFile(mentionCandidates[mentionIdx] || mentionCandidates[0]);
                      return;
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setMentionOpen(false);
                      return;
                    }
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submit();
                  }
                }}
                placeholder={
                  activeTab === 'doc'
                    ? activeDocName
                      ? `针对《${activeDocName}》提问或修订（输入 @ 可引用其他文件）…`
                      : '请先在左侧打开一份文档…'
                    : '提问、修订 Word 或起草文书（输入 @ 选文件，或从左侧直接拖入）…'
                }
                className="w-full resize-none border-none bg-transparent text-[12.8px] leading-[1.5] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none disabled:opacity-50"
              />
              <div className="mt-1.5 flex items-center justify-between gap-2 pt-1">
                <div className="flex min-w-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      const nextVal = draft ? `${draft} @` : '@';
                      handleComposerChange(nextVal, nextVal.length);
                      requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                    title="输入 @ 选择本案文件加入讨论"
                    className="flex h-[22px] items-center gap-1 rounded-[6px] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <AtSign size={11.5} />
                    <span>引用</span>
                  </button>
                  <span className="rounded-[5px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                    {activeTab === 'doc' ? '单文档' : `全案 · ${indexedCount} 份`}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onOpenAiSettings}
                    title="点击切换大模型或推理配置"
                    className="max-w-[115px] truncate rounded-[5px] px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    {config.aiEngine === 'offline'
                      ? '本地离线'
                      : config.aiModel || '配置模型'}
                  </button>
                  <button
                    type="button"
                    disabled={loading || activeSessionDeleting || (activeTab === 'doc' && !activeDocRelPath)}
                    onClick={() => submit()}
                    title="发送 (⏎)"
                    className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-[var(--accent-fill)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-45"
                  >
                    {loading ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <ArrowUp size={13.5} strokeWidth={2} />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
