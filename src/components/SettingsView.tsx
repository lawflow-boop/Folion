import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Loader2,
  Mic,
  Pencil,
  Plus,
  Puzzle,
  RefreshCw,
  ScanText,
  Sliders,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AccentKey,
  AgentCapabilities,
  AiModelOption,
  AiProviderKey,
  AiTestResult,
  AsrDownloadProgress,
  CaseSummary,
  HearingAlertModelStatus,
  HearingEngineStatus,
  KnowledgeSummary,
  LocalAgentScanResult,
  McpServerConfig,
  MdStorageMode,
  OcrQueueMode,
  PiRuntimeStatus,
  SkillItem,
  ThemeMode,
  WorkspaceConfig,
} from '../types';
import { backend, isTauri } from '../lib/backend';
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  PROVIDER_PRESETS,
  applyModelSelection,
  inferModelContextSpec,
  switchProviderKeepingProfiles,
} from '../lib/aiModelCatalog';
import { ACCENT_PRESETS } from '../lib/templates';
import { useSettingsDraft, type FlushSettings } from '../hooks/useSettingsDraft';
import { recordFixedDurationWav } from '../lib/audioCapture';
import { CaseIdentityAuditSection } from './CaseIdentityAuditSection';

export type SettingsTabKey = 'general' | 'ai' | 'extensions' | 'hearing' | 'knowledge' | 'render';

interface SettingsViewProps {
  liveStatus?: string;
  onSwitchLocal?: () => Promise<void> | undefined;
  config: WorkspaceConfig;
  initialTab?: SettingsTabKey;
  activeCase: CaseSummary | null;
  knowledgeSummary: KnowledgeSummary | null;
  piRuntime: PiRuntimeStatus | null;
  ocrRunning: boolean;
  onSave: (next: WorkspaceConfig, silent?: boolean) => Promise<void>;
  flushRef: React.Ref<FlushSettings>;
  onClose: () => void;
  onSyncNow: () => Promise<void>;
  onRunOcrNow: (mode?: OcrQueueMode) => Promise<void>;
  onCancelOcr?: () => void;
  onCasesChanged?: () => Promise<void> | void;
  onIdentityAuditReport?: (report: import('../types').CaseIdentityAuditReport) => void;
  onNotify: (msg: string) => void;
}

// Mounted only on the hearing tab. A download can outlive this view or have
// been started in another window, so the native status is authoritative.
function HearingAlertModelSection() {
  const desktop = isTauri();
  const [status, setStatus] = useState<HearingAlertModelStatus | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [requesting, setRequesting] = useState(false);
  const inFlight = React.useRef(false);
  const busy = requesting || !!status?.downloading;

  useEffect(() => {
    if (!desktop) return;
    let timer: number | undefined;
    let generation = 0;
    const check = async () => {
      window.clearTimeout(timer);
      const ticket = ++generation;
      if (document.hidden) return;
      try {
        const next = await backend.getHearingAlertModelStatus();
        if (ticket !== generation || document.hidden) return;
        setStatus(next);
        setStatusError(false);
        if (next.installed) setDownloadError('');
        if (requesting || next.downloading) timer = window.setTimeout(check, 1500);
      } catch {
        if (ticket === generation) setStatusError(true);
      }
    };
    void check();
    document.addEventListener('visibilitychange', check);
    return () => {
      generation++;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [desktop, refresh, requesting]);

  const download = async () => {
    if (!desktop || !status || status.installed || busy || inFlight.current || statusError) return;
    inFlight.current = true;
    setRequesting(true);
    setDownloadError('');
    try {
      await backend.downloadHearingAlertModel();
    } catch (error) {
      setDownloadError(String(error));
    } finally {
      inFlight.current = false;
      // Never re-enable the button on an earlier snapshot while the final check is pending.
      setStatus(null);
      setRequesting(false);
      setRefresh(value => value + 1);
    }
  };

  const total = Math.max(0, status?.totalBytes || 0);
  const downloaded = Math.min(total, Math.max(0, status?.downloadedBytes || 0));
  const percent = total > 0 ? Math.min(100, Math.floor(100 * downloaded / total)) : 0;
  const size = total > 0 ? (total / 1e9).toFixed(2) : '6.72';
  const verifying = busy && total > 0 && downloaded >= total;
  return (
    <section aria-label="主动提醒模型" className="space-y-3 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5 text-[12px] tabular-nums text-[var(--text-secondary)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">主动提醒 · Gemma 4 12B 量化版</h3>
        {desktop && !statusError && status && !status.installed && (
          <button type="button" disabled={busy} onClick={download}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] bg-[var(--bg-subtle)] px-3 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] disabled:opacity-50">
            {busy ? <Loader2 size={14} className="motion-safe:animate-spin" /> : <Download size={14} />}
            {busy ? (verifying ? '正在校验…' : '下载中…') : downloaded > 0 ? '继续下载' : status.needsRepair ? '重新下载' : '下载模型'}
          </button>
        )}
      </div>
      <p className="leading-relaxed">
        首次下载约 {size} GB，支持断点续传。下载不会启动模型或更改默认 AI 设置。每场需在「录音选项」中开启主动提醒。提醒仅在本机生成，不调用联网 AI。
      </p>
      {!desktop ? (
        <p>请在 Folion Beta 桌面端查看本机状态和下载模型。</p>
      ) : statusError ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="alert" className="text-[var(--warning)]">无法确认本机模型状态。</span>
          <button type="button" onClick={() => setRefresh(value => value + 1)}
            className="rounded-[6px] bg-[var(--bg-subtle)] px-2 py-1 hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]">
            重新检查
          </button>
        </div>
      ) : !status ? (
        <p role="status">正在检查本机模型…</p>
      ) : (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span role="status" className="font-medium text-[var(--text-primary)]">
              {status.installed ? '模型已安装' : verifying ? '下载完成，正在校验' : busy ? '正在下载模型' : downloaded > 0 ? '模型下载未完成' : '模型未下载'}
            </span>
            {!status.installed && (busy || downloaded > 0) && (
              <span>{(downloaded / 1e9).toFixed(2)} / {size} GB{total > 0 && ' · ' + percent + '%'}</span>
            )}
          </div>
          {!status.installed && (busy || downloaded > 0) && (
            <div role="progressbar" aria-label="主动提醒模型下载进度" aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={total ? percent : undefined} className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              <div className="h-full rounded-full bg-[var(--accent)]" style={{width: percent + '%'}} />
            </div>
          )}
          {!status.runtimeReady ? (
            <p className="text-[var(--warning)]">未检测到 llama-server。即使已下载模型，主动提醒也仅使用本机规则。</p>
          ) : (
            <p>已检测到 llama-server。{!status.installed && '模型安装前仅使用本机规则。'}</p>
          )}
        </div>
      )}
      {status?.needsRepair && <p role="alert" className="text-[var(--warning)]">校验未通过。重新下载成功后会保留原模型文件，供人工核对。</p>}
      {downloadError && <p role="alert" className="break-words text-[var(--danger)]">下载未完成，{downloadError}</p>}
    </section>
  );
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  config,
  initialTab = 'ai',
  liveStatus,
  onSwitchLocal,
  activeCase,
  knowledgeSummary,
  ocrRunning,
  onSave,
  flushRef,
  onClose,
  onSyncNow,
  onRunOcrNow,
  onCancelOcr,
  onCasesChanged,
  onIdentityAuditReport,
  onNotify,
}) => {
  const [tab, setTab] = useState<SettingsTabKey>(initialTab);
  const {
    draft, setDraft, next: nextConfig,
    saving, autoSavedAt, saveFailed, flush,
  } = useSettingsDraft(config, onSave, flushRef);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiTestResult | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelFetchNote, setModelFetchNote] = useState<string>('');
  const [discoveredModels, setDiscoveredModels] = useState<AiModelOption[]>(() => {
    const cached = config.aiProviderProfiles?.[config.aiProvider]?.cachedModels;
    return cached && cached.length > 0
      ? cached
      : PROVIDER_PRESETS[config.aiProvider]?.fallbackModels || [];
  });
  const [customModelMode, setCustomModelMode] = useState(false);
  const [testingCloudAsr, setTestingCloudAsr] = useState(false);
  const [cloudAsrTestRes, setCloudAsrTestRes] = useState<{
    ok: boolean;
    message: string;
    latencyMs: number;
  } | null>(null);
  const [envHealth, setEnvHealth] = useState<{
    pymupdfReady: boolean;
    mineruReady: boolean;
    paddleocrReady: boolean;
    opensslReady: boolean;
  } | null>(null);

  useEffect(() => {
    if (tab !== 'general') return;
    backend
      .getEnvironmentHealth()
      .then(setEnvHealth)
      .catch(() => {});
  }, [tab]);
  const [docTemplates, setDocTemplates] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('clearfolio_doc_templates_v1');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const saveDocTemplate = (kind: string, filePath: string) => {
    setDocTemplates((prev) => {
      const next = { ...prev };
      if (filePath) next[kind] = filePath;
      else delete next[kind];
      try {
        localStorage.setItem('clearfolio_doc_templates_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };
  const [ocrStatus, setOcrStatus] = useState<{
    available: boolean;
    pythonPath: string;
  } | null>(null);
  const [renderStatus, setRenderStatus] = useState<{
    activeEngine: string;
    label: string;
    detail: string;
  } | null>(null);
  const [agentCaps, setAgentCaps] = useState<AgentCapabilities | null>(null);
  const [mcpList, setMcpList] = useState<McpServerConfig[]>([]);
  const [editingMcp, setEditingMcp] = useState<McpServerConfig | null>(null);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [skillsList, setSkillsList] = useState<SkillItem[]>([]);
  const [editingSkill, setEditingSkill] = useState<{
    id?: string;
    name: string;
    description: string;
    content: string;
    enabled: boolean;
  } | null>(null);
  const [scanResult, setScanResult] = useState<LocalAgentScanResult | null>(null);
  const [scanningAgents, setScanningAgents] = useState(false);
  const [selectedMcpKeys, setSelectedMcpKeys] = useState<string[]>([]);
  const [selectedSkillKeys, setSelectedSkillKeys] = useState<string[]>([]);
  const [migrating, setMigrating] = useState(false);

  // Self-contained Courtroom ASR & Our-side Voiceprint state
  const [hearingStatus, setHearingStatus] = useState<HearingEngineStatus | null>(null);
  const [downloadingModelId, setDownloadingModelId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<AsrDownloadProgress | null>(null);
  const [voiceLabel, setVoiceLabel] = useState('我方代理人');
  const [enrollingVoice, setEnrollingVoice] = useState(false);
  const [enrollProgressSec, setEnrollProgressSec] = useState(0);
  const [enrollLevel, setEnrollLevel] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const cloudTestEpoch = React.useRef(0);
  React.useLayoutEffect(() => {
    cloudTestEpoch.current++;
    setCloudAsrTestRes(null);
  }, [draft.hearingAsrEngine, draft.tingwuAccessKeyId, draft.tingwuAccessKeySecret, draft.tingwuAppKey, draft.xfyunAppId, draft.xfyunApiKey]);

  const refreshHearingStatus = () => {
    backend
      .getHearingEngineStatus()
      .then((s) => {
        setHearingStatus(s);
        if (s.voiceprintLabel) setVoiceLabel(s.voiceprintLabel);
      })
      .catch(() => {});
  };

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    backend.getOcrRuntimeStatus().then(setOcrStatus).catch(() => {});
    backend.getOfficeRenderEngineStatus().then(setRenderStatus).catch(() => {});
    backend.getAgentCapabilities().then(setAgentCaps).catch(() => {});
    backend.listMcpServers().then(setMcpList).catch(() => {});
    backend.listSkills().then(setSkillsList).catch(() => {});
    refreshHearingStatus();
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let unlistenAsr: (() => void) | null = null;
    let unlistenMic: (() => void) | null = null;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlistenAsr = await listen<AsrDownloadProgress>(
          'clearfolio://asr-download-progress',
          (ev) => {
            setDownloadProgress(ev.payload);
            if (ev.payload.done) {
              setDownloadingModelId(null);
              refreshHearingStatus();
            }
          }
        );
        unlistenMic = await listen<{ elapsedSec: number; level: number; taskId: string | null }>(
          'clearfolio://mic-level',
          (ev) => {
            if (ev.payload.taskId != null) return;
            setEnrollProgressSec(ev.payload.elapsedSec);
            setEnrollLevel(ev.payload.level);
          }
        );
      } catch {
        // ignore
      }
    })();
    return () => {
      if (unlistenAsr) unlistenAsr();
      if (unlistenMic) unlistenMic();
    };
  }, []);

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await backend.testAiConnection(nextConfig);
      setTestResult(res);
    } catch (e) {
      setTestResult({ ok: false, message: String(e), latencyMs: 0 });
    } finally {
      setTesting(false);
    }
  };

  const modelFetchId = React.useRef(0);
  useEffect(() => {
    modelFetchId.current++;
    setFetchingModels(false);
    setModelFetchNote('');
  }, [draft.aiEngine, draft.aiProvider, draft.aiBaseUrl, draft.aiApiKey]);

  const handleFetchModels = async (targetCfg?: WorkspaceConfig, silent = false) => {
    const cfg = targetCfg || nextConfig;
    if (cfg.aiEngine === 'offline') {
      if (!silent) setModelFetchNote('纯离线模式下不联网获取模型');
      return;
    }
    if (!cfg.aiBaseUrl.trim()) {
      if (!silent) setModelFetchNote('请先填写接口路径（Base URL）');
      return;
    }
    if (
      cfg.aiProvider !== 'ollama' &&
      !cfg.aiBaseUrl.includes('127.0.0.1') &&
      !cfg.aiBaseUrl.includes('localhost') &&
      !cfg.aiApiKey.trim()
    ) {
      if (!silent) setModelFetchNote('填写 API Key 后可自动拉取该接口的可用模型列表');
      return;
    }
    const request = ++modelFetchId.current;
    setFetchingModels(true);
    if (!silent) setModelFetchNote('');
    try {
      const res = await backend.listAiModels(cfg);
      if (request !== modelFetchId.current) return;
      if (res.ok && res.models.length > 0) {
        setDiscoveredModels(res.models);
        setModelFetchNote(res.message);
      } else {
        const fb = PROVIDER_PRESETS[cfg.aiProvider]?.fallbackModels || [];
        if (fb.length > 0) setDiscoveredModels(fb);
        if (!silent) setModelFetchNote(res.message || '未获取到模型列表，可手动输入模型名称');
      }
    } catch (e) {
      if (!silent && request === modelFetchId.current) setModelFetchNote(`拉取模型列表失败：${String(e)}`);
    } finally {
      if (request === modelFetchId.current) setFetchingModels(false);
    }
  };

  useEffect(() => {
    if (tab !== 'ai' || draft.aiEngine !== 'api') return;
    if (
      draft.aiBaseUrl.trim() &&
      (draft.aiApiKey.trim() ||
        draft.aiProvider === 'ollama' ||
        draft.aiBaseUrl.includes('127.0.0.1') ||
        draft.aiBaseUrl.includes('localhost'))
    ) {
      void handleFetchModels(draft, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, draft.aiProvider, draft.aiEngine]);

  const handleSelectProvider = (provider: AiProviderKey) => {
    const switched = switchProviderKeepingProfiles(draft, provider);
    setDraft(switched);
    const cached = switched.aiProviderProfiles?.[provider]?.cachedModels;
    setDiscoveredModels(
      cached && cached.length > 0 ? cached : PROVIDER_PRESETS[provider]?.fallbackModels || []
    );
    setCustomModelMode(false);
    setModelFetchNote('');
    setTestResult(null);
  };

  const navItems: { key: SettingsTabKey; label: string; desc: string; icon: React.ReactNode }[] = [
    {
      key: 'ai',
      label: 'AI 模型',
      desc: '大模型接口路径与办案提示词',
      icon: <Bot size={15} strokeWidth={1.6} />,
    },
    {
      key: 'extensions',
      label: 'MCP 与技能',
      desc: '自主配置 MCP 服务与专业技能',
      icon: <Puzzle size={15} strokeWidth={1.6} />,
    },
    {
      key: 'hearing',
      label: '庭审与语音',
      desc: '转写、主动提醒与我方声纹',
      icon: <Mic size={15} strokeWidth={1.6} />,
    },
    {
      key: 'knowledge',
      label: 'Markdown 与 OCR',
      desc: '自动镜像同步与本机识别',
      icon: <Database size={15} strokeWidth={1.6} />,
    },
    {
      key: 'general',
      label: '通用与外观',
      desc: '案件管理与界面主题',
      icon: <Sliders size={15} strokeWidth={1.6} />,
    },
    {
      key: 'render',
      label: '文档模板与渲染',
      desc: '默认 Word 模板、原貌引擎与修订作者',
      icon: <FileText size={15} strokeWidth={1.6} />,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)]">
      {/* Left Navigation Rail (macOS System Settings style) */}
      <aside className="flex w-[240px] shrink-0 flex-col border-r border-[var(--hairline)] bg-[var(--bg-sidebar)]">
        <div className="flex items-center justify-between border-b border-[var(--hairline)] px-3.5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1.5 rounded-[7px] px-2 py-1 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft size={14} strokeWidth={1.6} />
            <span>返回工作台</span>
          </button>
          <span className="text-[11px] text-[var(--text-tertiary)]">⌘,</span>
        </div>

        <div className="px-3 pb-1.5 pt-3 text-[11px] font-semibold tracking-wide text-[var(--text-tertiary)]">
          <span className="flex items-center gap-2">
            <img
              src={draft.theme === 'dark' ? '/folion-egret-white.png' : '/folion-egret.png'}
              alt="Folion"
              className="h-4 w-4 object-contain"
            />
            <span>Folion（案界） · Beta</span>
          </span>
        </div>

        <nav className="flex-1 space-y-1 px-2.5">
          {navItems.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`flex w-full items-start gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="mt-0.5 shrink-0">{item.icon}</span>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium leading-tight">{item.label}</div>
                  <div className="mt-0.5 truncate text-[11px] text-[var(--text-tertiary)]">
                    {item.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--hairline)] p-3 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          API Key 仅保存在本机 <code className="text-[10.5px]">Application Support/Folion Beta</code>，绝不写入案件同步目录。
        </div>
      </aside>

      {/* Right Detail Pane */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Sticky Top Header */}
        <div
          data-tauri-drag-region
          className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--hairline)] bg-[var(--bg-paper)] px-8"
        >
          <div>
            <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {navItems.find((n) => n.key === tab)?.label}
            </h1>
          </div>
          <div className="flex items-center gap-2.5">
            <span role="status" className="flex items-center gap-1 text-[11.5px] text-[var(--success)]">
              {saveFailed ? (
                <button type="button" className="text-[var(--danger)]" onClick={() => void flush()}>
                  设置保存失败，点击重试
                </button>
              ) : saving ? (
                <>
                  <Loader2 size={12} className="animate-spin text-[var(--accent)]" />
                  <span className="text-[var(--text-secondary)]">正在自动保存…</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={13} />
                  <span>{autoSavedAt ? `已自动保存 (${autoSavedAt})` : '修改自动即时保存'}</span>
                </>
              )}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              <span>完成并返回</span>
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-[700px] space-y-6">
            {/* ========== TAB 1: AI MODEL ========== */}
            {tab === 'ai' && (
              <>
                <section className="space-y-4 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        大模型接口配置
                      </div>
                      <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                        配置好模型接口后，右侧 AI 助手将自动结合本案全部材料回答问题或起草工作稿。
                      </p>
                    </div>
                  </div>

                  <div>
                    <div className="mb-2 text-[12.5px] font-medium text-[var(--text-secondary)]">
                      常用模型预设
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(Object.keys(PROVIDER_PRESETS) as AiProviderKey[]).map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            handleSelectProvider(key);
                          }}
                          className={`rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                            draft.aiProvider === key && draft.aiEngine !== 'offline'
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {PROVIDER_PRESETS[key].label}
                        </button>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[11.5px] text-[var(--text-tertiary)]">
                      {PROVIDER_PRESETS[draft.aiProvider]?.hint}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5">
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                        接口路径（API Base URL）
                      </label>
                      <input
                        value={draft.aiBaseUrl}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,

                            aiBaseUrl: e.target.value,
                          }))
                        }
                        placeholder="https://api.deepseek.com/v1"
                        className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
                        API Key {draft.aiProvider === 'ollama' && '（本地 Ollama 可留空）'}
                      </label>
                      <div className="relative">
                        <input
                          type={showKey ? 'text' : 'password'}
                          value={draft.aiApiKey}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,

                              aiApiKey: e.target.value,
                            }))
                          }
                          placeholder="sk-..."
                          className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] py-2 pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowKey((v) => !v)}
                          title={showKey ? '隐藏密钥' : '显示密钥'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                        >
                          {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                          模型选择（自动识别接口可用模型）
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setCustomModelMode((v) => !v)}
                            className="text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                          >
                            {customModelMode ? '返回下拉选择' : '手动填写'}
                          </button>
                          <button
                            type="button"
                            disabled={fetchingModels}
                            onClick={() => void handleFetchModels()}
                            className="flex items-center gap-1 rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                          >
                            {fetchingModels ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : (
                              <RefreshCw size={11} />
                            )}
                            <span>{fetchingModels ? '识别中…' : '自动识别模型'}</span>
                          </button>
                        </div>
                      </div>

                      {!customModelMode && discoveredModels.length > 0 ? (
                        <select
                          value={
                            discoveredModels.some((m) => m.id === draft.aiModel)
                              ? draft.aiModel
                              : '__custom__'
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '__custom__') {
                              setCustomModelMode(true);
                              return;
                            }
                            const opt = discoveredModels.find((m) => m.id === val);
                            setDraft((d) =>
                              applyModelSelection(d, val, opt?.contextTokens, discoveredModels)
                            );
                            setTestResult(null);
                          }}
                          className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        >
                          {discoveredModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label || m.id}
                              {m.contextTokens
                                ? ` · ${
                                    m.contextTokens >= 1_000_000
                                      ? `${Math.round(m.contextTokens / 1_000_000)}M`
                                      : `${Math.round(m.contextTokens / 1000)}K`
                                  }`
                                : ''}
                            </option>
                          ))}
                          {!discoveredModels.some((m) => m.id === draft.aiModel) && (
                            <option value="__custom__">
                              当前自定义：{draft.aiModel || '（点击手动输入）'}
                            </option>
                          )}
                          <option value="__custom__">+ 手动输入其他模型名称…</option>
                        </select>
                      ) : (
                        <input
                          value={draft.aiModel}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((d) => applyModelSelection(d, val, undefined, discoveredModels));
                          }}
                          placeholder="输入模型 ID，或点击上方「自动识别模型」从接口读取"
                          className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      )}
                      {modelFetchNote && (
                        <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">
                          {modelFetchNote}
                        </p>
                      )}
                    </div>

                    {(() => {
                      const activeOpt = discoveredModels.find((m) => m.id === draft.aiModel);
                      const ctxSpec = inferModelContextSpec(draft.aiModel, activeOpt?.contextTokens);
                      return (
                        <div>
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                              单次上下文上限（已按模型自动识别为 {ctxSpec.contextLabel}，默认拉满最高档）
                            </label>
                            <span className="tabular text-[11px] text-[var(--accent)]">
                              当前：{Math.round((draft.contextBudgetChars || ctxSpec.maxRecommendedChars) / 10000)} 万字
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {ctxSpec.tiers.map((tier) => (
                              <button
                                key={tier.chars}
                                type="button"
                                onClick={() =>
                                  setDraft((d) => ({
                                    ...d,
                                    contextBudgetChars: tier.chars,
                                  }))
                                }
                                className={`rounded-[7px] border px-2 py-1.5 text-[11.5px] font-medium transition-colors ${
                                  (draft.contextBudgetChars || ctxSpec.maxRecommendedChars) ===
                                  tier.chars
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                    : 'border-[var(--hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {tier.label}
                              </button>
                            ))}
                          </div>
                          <p className="mt-1.5 text-[11px] text-[var(--text-tertiary)]">
                            切换模型时自动匹配该模型最高安全上下文上限，亦可按需下调以节省额度；超出时绝不静默截断，自动显式提示。
                          </p>
                        </div>
                      );
                    })()}
                  </div>
                </section>

                {/* System Prompt + Connection Test + Offline Toggle */}
                <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label className="block text-[13px] font-semibold text-[var(--text-primary)]">
                        律师办案提示词（System Prompt）
                      </label>
                      {draft.aiSystemPrompt.trim() !== DEFAULT_AI_SYSTEM_PROMPT && (
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((d) => ({ ...d, aiSystemPrompt: DEFAULT_AI_SYSTEM_PROMPT }))
                          }
                          className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                        >
                          恢复最新默认提示词
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={3}
                      value={draft.aiSystemPrompt}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, aiSystemPrompt: e.target.value }))
                      }
                      className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] p-3 text-[12.5px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>

                  <label className="flex cursor-pointer items-start justify-between gap-4 border-t border-[var(--hairline)] pt-3.5">
                    <div>
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        纯离线模式（不联网，仅做本机关键词检索）
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                        开启后绝不向任何在线模型发送案卷内容，适合高度涉密案件的纯本地核验。
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.aiEngine === 'offline'}
                      onChange={(e) => {
                        setDraft((d) => ({
                          ...d,
                          aiEngine: e.target.checked ? 'offline' : 'api',
                        }));
                        setTestResult(null);
                      }}
                      className="mt-1 h-4 w-4 accent-[var(--accent)]"
                    />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--hairline)] pt-3.5">
                    <div className="text-[12px] text-[var(--text-secondary)]">
                      填写完成后可立即测试模型是否能正常返回回复
                    </div>
                    <button
                      type="button"
                      disabled={testing}
                      onClick={handleTestConnection}
                      className="flex items-center gap-1.5 rounded-[7px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent)] hover:opacity-90 disabled:opacity-50"
                    >
                      {testing ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Sparkles size={13} strokeWidth={1.6} />
                      )}
                      <span>{testing ? '正在测试连通性…' : '测试连通性'}</span>
                    </button>
                  </div>

                  {testResult && (
                    <div
                      className={`flex items-start gap-2 rounded-[8px] px-3 py-2.5 text-[12px] leading-relaxed ${
                        testResult.ok
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                      }`}
                    >
                      {testResult.ok ? (
                        <CheckCircle2 size={15} className="mt-0.5 shrink-0" />
                      ) : (
                        <XCircle size={15} className="mt-0.5 shrink-0" />
                      )}
                      <div>
                        <div className="font-medium">{testResult.message}</div>
                        {testResult.latencyMs > 0 && (
                          <div className="mt-0.5 text-[11px] opacity-80">
                            响应耗时：{testResult.latencyMs} ms
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </section>

                {/* Quick link to dedicated MCP & Skills management tab */}
                <section className="flex items-center justify-between gap-4 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      MCP 外部工具与专业法律技能（Skills）
                    </div>
                    <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                      已自主配置 {mcpList.length} 个 MCP 服务、{skillsList.length} 项技能
                      {agentCaps && agentCaps.mcpServers.length > 0
                        ? `（另检测到本机 ${agentCaps.mcpServers.length} 个 MCP、${agentCaps.skills.length} 项系统技能）`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('extensions')}
                    className="shrink-0 rounded-[7px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:opacity-90"
                  >
                    管理 MCP 与技能 →
                  </button>
                </section>
              </>
            )}

            {/* ========== TAB 1B: DEDICATED MCP & SKILLS MANAGEMENT ========== */}
            {tab === 'extensions' && (
              <>
                <section className="rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <label className="flex cursor-pointer items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-primary)]">
                        <span>办案助手使用 Pi 隔离代理</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            agentCaps?.fullAgentAvailable
                              ? 'bg-[var(--success-soft)] text-[var(--success)]'
                              : 'bg-[var(--bg-subtle)] text-[var(--text-tertiary)]'
                          }`}
                        >
                          {agentCaps?.fullAgentAvailable ? '完整引擎就绪' : '内置技能模式'}
                        </span>
                      </div>
                      <div className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                        {draft.aiEngine === 'offline'
                          ? '纯离线模式下不可启用 Pi。'
                          : '开启后通过 Pi 发送案卷文本。未配置接口密钥时使用 Pi 的默认模型和登录信息。关闭后使用直连 API。'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      disabled={draft.aiEngine === 'offline'}
                      checked={draft.aiEngine === 'pi_cli'}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        setDraft(d => d.aiEngine === 'offline' ? d : { ...d, aiEngine: enabled ? 'pi_cli' : 'api' });
                      }}
                      className="mt-1 h-4 w-4 accent-[var(--accent)]"
                    />
                  </label>
                  {draft.aiEngine === 'pi_cli' && (
                    <label className="mt-3 flex items-center justify-between gap-4 text-[12px] text-[var(--text-secondary)]">
                      允许 Pi 调用元典与北大法宝检索工具
                      <input type="checkbox" checked={draft.enableFullAgent}
                        onChange={e => {
                          const enableFullAgent = e.target.checked;
                          setDraft(d => ({ ...d, enableFullAgent }));
                        }}
                        className="h-4 w-4 accent-[var(--accent)]" />
                    </label>
                  )}
                </section>

                {/* Local AI Agent Scanner & Deliberate Opt-In Migration */}
                <section className="space-y-3.5 rounded-[12px] border border-[var(--accent-border)] bg-[var(--bg-paper)] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        从本机已有 AI 工具扫描移植（只读扫描 · 勾选后才导入）
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                        自动只读检测本机 Claude / Cursor / Codex / Antigravity / Pi 的 MCP 与 Skill，默认全部不勾选，由你逐项慎重确认后移植到 Folion。
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={scanningAgents}
                      onClick={async () => {
                        setScanningAgents(true);
                        try {
                          const res = await backend.scanLocalAgentConfigs();
                          setScanResult(res);
                          setSelectedMcpKeys([]);
                          setSelectedSkillKeys([]);
                          onNotify(
                            `扫描完成：发现 ${res.discoveredSources.length} 个工具，${res.mcps.length} 个 MCP、${res.skills.length} 项技能`
                          );
                        } catch (e) {
                          onNotify(String(e));
                        } finally {
                          setScanningAgents(false);
                        }
                      }}
                      className="flex shrink-0 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                    >
                      {scanningAgents ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Sparkles size={13} />
                      )}
                      <span>{scanningAgents ? '正在扫描…' : '扫描本机 AI 工具'}</span>
                    </button>
                  </div>

                  {scanResult && (
                    <div className="space-y-4 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hairline)] pb-2.5 text-[12px]">
                        <span className="text-[var(--text-secondary)]">
                          已扫描到来源：
                          <strong className="ml-1 text-[var(--text-primary)]">
                            {scanResult.discoveredSources.length > 0
                              ? scanResult.discoveredSources.join(' · ')
                              : '未发现外部工具配置'}
                          </strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setScanResult(null)}
                          className="text-[11.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                        >
                          收起扫描结果
                        </button>
                      </div>

                      {scanResult.mcps.length > 0 && (
                        <div>
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                              可移植的 MCP 服务（{selectedMcpKeys.length}/{scanResult.mcps.length}）
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  const allKeys = scanResult.mcps.map((m) => m.key);
                                  setSelectedMcpKeys(
                                    selectedMcpKeys.length === allKeys.length ? [] : allKeys
                                  );
                                }}
                                className="rounded-[5px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                              >
                                {selectedMcpKeys.length === scanResult.mcps.length
                                  ? '取消全选 MCP'
                                  : '全选 MCP'}
                              </button>
                            </div>
                          </div>
                          <div className="max-h-[190px] space-y-1.5 overflow-y-auto pr-1">
                            {scanResult.mcps.map((item) => {
                              const checked = selectedMcpKeys.includes(item.key);
                              return (
                                <label
                                  key={item.key}
                                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[12px] hover:border-[var(--accent-border)]"
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) =>
                                        setSelectedMcpKeys((prev) =>
                                          e.target.checked
                                            ? [...prev, item.key]
                                            : prev.filter((k) => k !== item.key)
                                        )
                                      }
                                      className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                                    />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="truncate font-medium text-[var(--text-primary)]">
                                          {item.name}
                                        </span>
                                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-tertiary)]">
                                          {item.source}
                                        </span>
                                        <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[10px] uppercase text-[var(--text-tertiary)]">
                                          {item.transport}
                                        </span>
                                        {item.alreadyImported && (
                                          <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--success)]">
                                            已存在
                                          </span>
                                        )}
                                      </div>
                                      <div className="truncate font-mono text-[10.5px] text-[var(--text-tertiary)]">
                                        {item.endpointPreview}
                                      </div>
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {scanResult.skills.length > 0 && (
                        <div>
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                              可移植的专业技能 Skills（{selectedSkillKeys.length}/{scanResult.skills.length}）
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  const allKeys = scanResult.skills.map((s) => s.key);
                                  setSelectedSkillKeys(
                                    selectedSkillKeys.length === allKeys.length ? [] : allKeys
                                  );
                                }}
                                className="rounded-[5px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                              >
                                {selectedSkillKeys.length === scanResult.skills.length
                                  ? '取消全选技能'
                                  : '全选技能'}
                              </button>
                            </div>
                          </div>
                          <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-1">
                            {scanResult.skills.map((sk) => {
                              const checked = selectedSkillKeys.includes(sk.key);
                              return (
                                <label
                                  key={sk.key}
                                  className="flex cursor-pointer items-start gap-2 rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[12px] hover:border-[var(--accent-border)]"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) =>
                                      setSelectedSkillKeys((prev) =>
                                        e.target.checked
                                          ? [...prev, sk.key]
                                          : prev.filter((k) => k !== sk.key)
                                      )
                                    }
                                    className="mt-1 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate font-medium text-[var(--text-primary)]">
                                        {sk.name}
                                      </span>
                                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-tertiary)]">
                                        {sk.source}
                                      </span>
                                      {sk.alreadyImported && (
                                        <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--success)]">
                                          已存在
                                        </span>
                                      )}
                                    </div>
                                    {sk.description && (
                                      <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-tertiary)]">
                                        {sk.description}
                                      </div>
                                    )}
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hairline)] pt-3">
                        <div className="flex items-center gap-2">
                          <span className="text-[11.5px] text-[var(--text-secondary)]">
                            已勾选 {selectedMcpKeys.length} 个 MCP、{selectedSkillKeys.length} 项技能
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const allMcps = scanResult.mcps.map((m) => m.key);
                              const allSkills = scanResult.skills.map((s) => s.key);
                              const allSelected =
                                selectedMcpKeys.length === allMcps.length &&
                                selectedSkillKeys.length === allSkills.length;
                              setSelectedMcpKeys(allSelected ? [] : allMcps);
                              setSelectedSkillKeys(allSelected ? [] : allSkills);
                            }}
                            className="rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                          >
                            {selectedMcpKeys.length === scanResult.mcps.length &&
                            selectedSkillKeys.length === scanResult.skills.length
                              ? '全部取消'
                              : '全部全选'}
                          </button>
                        </div>
                        <button
                          type="button"
                          disabled={
                            migrating ||
                            (selectedMcpKeys.length === 0 && selectedSkillKeys.length === 0)
                          }
                          onClick={async () => {
                            setMigrating(true);
                            try {
                              const mcpsToImport = scanResult.mcps
                                .filter((m) => selectedMcpKeys.includes(m.key))
                                .map((m) => m.config);
                              const skillPathsToImport = scanResult.skills
                                .filter((s) => selectedSkillKeys.includes(s.key))
                                .map((s) => s.sourcePath);
                              const res = await backend.migrateSelectedAgentItems(
                                mcpsToImport,
                                skillPathsToImport
                              );
                              setMcpList(await backend.listMcpServers());
                              setSkillsList(await backend.listSkills());
                              setScanResult(null);
                              onNotify(
                                `移植完成：已导入 ${res.importedMcps} 个 MCP、${res.importedSkills} 项技能`
                              );
                            } catch (e) {
                              onNotify(String(e));
                            } finally {
                              setMigrating(false);
                            }
                          }}
                          className="flex items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45"
                        >
                          {migrating ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Check size={12} />
                          )}
                          <span>
                            确认移植所选（{selectedMcpKeys.length + selectedSkillKeys.length} 项）
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                {/* Section A: MCP Servers Visual CRUD */}
                <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        MCP 服务配置（{mcpList.length} 个）
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                        支持远程 HTTP/SSE（如北大法宝、元典等）与本地 Stdio 命令两类标准 MCP 协议
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {agentCaps && agentCaps.mcpServers.length > 0 && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const next = await backend.importSystemMcpServers();
                              setMcpList(next);
                              onNotify(`已导入本机 MCP 配置（共 ${next.length} 个）`);
                            } catch (e) {
                              onNotify(String(e));
                            }
                          }}
                          className="flex items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          <Download size={12} />
                          <span>导入本机已有 MCP</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setEditingMcp({
                            id: '',
                            name: '',
                            transport: 'http',
                            enabled: true,
                            url: '',
                            apiKey: '',
                            command: '',
                            args: [],
                            envText: '',
                            description: '',
                          })
                        }
                        className="flex items-center gap-1 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                      >
                        <Plus size={13} />
                        <span>添加 MCP 服务</span>
                      </button>
                    </div>
                  </div>

                  {/* Add / Edit MCP Form */}
                  {editingMcp && (
                    <div className="space-y-3 rounded-[10px] border border-[var(--accent-border)] bg-[var(--bg-canvas)] p-4">
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-[var(--accent)]">
                          {editingMcp.id ? '编辑 MCP 服务' : '新增 MCP 服务'}
                        </span>
                        <div className="flex gap-1.5">
                          {(['http', 'stdio'] as const).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() =>
                                setEditingMcp((m) => (m ? { ...m, transport: t } : m))
                              }
                              className={`rounded-[6px] px-2.5 py-0.5 text-[11.5px] font-medium ${
                                editingMcp.transport === t
                                  ? 'bg-[var(--accent-fill)] text-white'
                                  : 'bg-[var(--bg-paper)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {t === 'http' ? '远程 HTTP / SSE' : '本地命令 Stdio'}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                            服务名称
                          </label>
                          <input
                            value={editingMcp.name}
                            onChange={(e) =>
                              setEditingMcp((m) => (m ? { ...m, name: e.target.value } : m))
                            }
                            placeholder="例如：北大法宝检索 / 元典案例库"
                            className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[12px] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                            用途说明（可选）
                          </label>
                          <input
                            value={editingMcp.description}
                            onChange={(e) =>
                              setEditingMcp((m) =>
                                m ? { ...m, description: e.target.value } : m
                              )
                            }
                            placeholder="例如：法条与类案出处核验"
                            className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[12px] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </div>
                      </div>

                      {editingMcp.transport === 'http' ? (
                        <div className="grid grid-cols-1 gap-2.5">
                          <div>
                            <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                              服务地址（URL）
                            </label>
                            <input
                              value={editingMcp.url}
                              onChange={(e) =>
                                setEditingMcp((m) => (m ? { ...m, url: e.target.value } : m))
                              }
                              placeholder="https://mcp.example.com/sse"
                              className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 font-mono text-[12px] focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                              Bearer Token / API Key（可选，仅存本机）
                            </label>
                            <input
                              type="password"
                              value={editingMcp.apiKey}
                              onChange={(e) =>
                                setEditingMcp((m) => (m ? { ...m, apiKey: e.target.value } : m))
                              }
                              placeholder="留空表示无需鉴权"
                              className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 font-mono text-[12px] focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 gap-2.5">
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                执行命令（Command）
                              </label>
                              <input
                                value={editingMcp.command}
                                onChange={(e) =>
                                  setEditingMcp((m) =>
                                    m ? { ...m, command: e.target.value } : m
                                  )
                                }
                                placeholder="例如：npx / uvx / python3"
                                className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 font-mono text-[12px] focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                                启动参数（空格分隔）
                              </label>
                              <input
                                value={editingMcp.args.join(' ')}
                                onChange={(e) =>
                                  setEditingMcp((m) =>
                                    m
                                      ? {
                                          ...m,
                                          args: e.target.value.split(' '),
                                        }
                                      : m
                                  )
                                }
                                placeholder="-y @modelcontextprotocol/server-..."
                                className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 font-mono text-[12px] focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                              环境变量（可选，每行 KEY=VALUE）
                            </label>
                            <textarea
                              rows={2}
                              value={editingMcp.envText}
                              onChange={(e) =>
                                setEditingMcp((m) =>
                                  m ? { ...m, envText: e.target.value } : m
                                )
                              }
                              placeholder="API_KEY=..."
                              className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] p-2 font-mono text-[11.5px] focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                        </div>
                      )}

                      <div className="flex justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setEditingMcp(null)}
                          className="rounded-[7px] px-3 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const next = await backend.saveMcpServer({ ...editingMcp, args: editingMcp.args.filter(Boolean) });
                              setMcpList(next);
                              setEditingMcp(null);
                              onNotify(`已保存 MCP 服务「${editingMcp.name}」`);
                            } catch (e) {
                              onNotify(String(e));
                            }
                          }}
                          className="rounded-[7px] bg-[var(--accent-fill)] px-3.5 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                        >
                          保存服务
                        </button>
                      </div>
                    </div>
                  )}

                  {mcpList.length === 0 ? (
                    <div className="rounded-[9px] border border-dashed border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-4 py-5 text-center text-[12px] text-[var(--text-tertiary)]">
                      尚未在 Folion 中配置独立 MCP 服务，可点击右上角「添加 MCP 服务」或「导入本机已有 MCP」。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {mcpList.map((srv) => (
                        <div
                          key={srv.id}
                          className="flex items-center justify-between gap-3 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-2.5"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={srv.enabled}
                              onChange={async (e) => {
                                const next = await backend.saveMcpServer({
                                  ...srv,
                                  enabled: e.target.checked,
                                });
                                setMcpList(next);
                              }}
                              className="h-3.5 w-3.5 accent-[var(--accent)]"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                  {srv.name}
                                </span>
                                <span className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-tertiary)]">
                                  {srv.transport}
                                </span>
                              </div>
                              <div className="truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                                {srv.transport === 'http'
                                  ? srv.url || srv.description
                                  : `${srv.command} ${srv.args.join(' ')}`}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={testingMcpId === srv.id}
                              onClick={async () => {
                                setTestingMcpId(srv.id);
                                try {
                                  const res = await backend.testMcpServer(srv);
                                  onNotify(`${srv.name}：${res.message}`);
                                } finally {
                                  setTestingMcpId(null);
                                }
                              }}
                              className="rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)]"
                            >
                              {testingMcpId === srv.id ? '测试中…' : '测试'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingMcp(srv)}
                              className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const next = await backend.deleteMcpServer(srv.id);
                                setMcpList(next);
                                onNotify(`已删除 MCP 服务「${srv.name}」`);
                              }}
                              className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Section B: Skills Library Visual CRUD & Import */}
                <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        我的专业技能库（Skills · {skillsList.length} 项）
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                        启用的技能会自动指导 AI 按你的办案标准执行任务，在任何全新电脑上均可直接生效
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {isTauri() && (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              const p = await backend.pickSkillPath(true);
                              if (!p) return;
                              try {
                                const next = await backend.importSkillFromPath(p);
                                setSkillsList(next);
                                onNotify('已导入技能文件夹');
                              } catch (e) {
                                onNotify(String(e));
                              }
                            }}
                            className="flex items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            <FolderOpen size={12} />
                            <span>导入技能夹</span>
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const p = await backend.pickSkillPath(false);
                              if (!p) return;
                              try {
                                const next = await backend.importSkillFromPath(p);
                                setSkillsList(next);
                                onNotify('已导入 .md 技能');
                              } catch (e) {
                                onNotify(String(e));
                              }
                            }}
                            className="flex items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            <Download size={12} />
                            <span>导入 .md</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setEditingSkill({
                            name: '',
                            description: '',
                            content: '',
                            enabled: true,
                          })
                        }
                        className="flex items-center gap-1 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                      >
                        <Plus size={13} />
                        <span>新建技能</span>
                      </button>
                    </div>
                  </div>

                  {/* New / Edit Skill Form */}
                  {editingSkill && (
                    <div className="space-y-3 rounded-[10px] border border-[var(--accent-border)] bg-[var(--bg-canvas)] p-4">
                      <div className="text-[12.5px] font-semibold text-[var(--accent)]">
                        {editingSkill.id ? '编辑自定义技能' : '新建自定义专业技能'}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                            技能名称
                          </label>
                          <input
                            value={editingSkill.name}
                            onChange={(e) =>
                              setEditingSkill((s) => (s ? { ...s, name: e.target.value } : s))
                            }
                            placeholder="例如：建工纠纷起诉状规范 / 合同审查清单"
                            className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[12px] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                            适用场景简介
                          </label>
                          <input
                            value={editingSkill.description}
                            onChange={(e) =>
                              setEditingSkill((s) =>
                                s ? { ...s, description: e.target.value } : s
                              )
                            }
                            placeholder="例如：起草建工合同起诉状与工程款结算表时遵循"
                            className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[12px] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                          技能执行规则与方法（SKILL.md 正文）
                        </label>
                        <textarea
                          rows={5}
                          value={editingSkill.content}
                          onChange={(e) =>
                            setEditingSkill((s) =>
                              s ? { ...s, content: e.target.value } : s
                            )
                          }
                          placeholder="写明步骤、核查要点、禁止事项或输出结构要求…"
                          className="w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] p-2.5 text-[12px] leading-relaxed focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingSkill(null)}
                          className="rounded-[7px] px-3 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const next = await backend.saveCustomSkill(editingSkill);
                              setSkillsList(next);
                              setEditingSkill(null);
                              onNotify(`已保存技能「${editingSkill.name}」`);
                            } catch (e) {
                              onNotify(String(e));
                            }
                          }}
                          className="rounded-[7px] bg-[var(--accent-fill)] px-3.5 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                        >
                          保存技能
                        </button>
                      </div>
                    </div>
                  )}

                  {skillsList.length === 0 ? (
                    <div className="rounded-[9px] border border-dashed border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-4 py-5 text-center text-[12px] text-[var(--text-tertiary)]">
                      还没有添加自定义技能。点击「新建技能」写下你的办案规范，或点击「导入技能夹 / 导入 .md」一键导入。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {skillsList.map((sk) => (
                        <div
                          key={sk.id}
                          className="flex items-start justify-between gap-3 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-2.5"
                        >
                          <div className="flex min-w-0 items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={sk.enabled}
                              onChange={async (e) => {
                                const next = await backend.toggleSkillEnabled(
                                  sk.id,
                                  e.target.checked
                                );
                                setSkillsList(next);
                              }}
                              className="mt-1 h-3.5 w-3.5 accent-[var(--accent)]"
                            />
                            <div className="min-w-0">
                              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                {sk.name}
                              </div>
                              <div className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--text-tertiary)]">
                                {sk.description || sk.content.slice(0, 80)}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setEditingSkill({
                                  id: sk.id,
                                  name: sk.name,
                                  description: sk.description,
                                  content: sk.content,
                                  enabled: sk.enabled,
                                })
                              }
                              className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const next = await backend.deleteSkill(sk.id);
                                setSkillsList(next);
                                onNotify(`已删除技能「${sk.name}」`);
                              }}
                              className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {agentCaps && agentCaps.skills.length > 0 && (
                    <div className="flex items-center justify-between border-t border-[var(--hairline)] pt-3 text-[11.5px] text-[var(--text-tertiary)]">
                      <span>
                        检测到本机系统技能库（~/.agents/skills）共 {agentCaps.skills.length} 项技能，可在上方按需一键移植
                      </span>
                      {isTauri() && (
                        <button
                          type="button"
                          onClick={() =>
                            backend
                              .revealInFinder(agentCaps.skillsDir)
                              .catch((e) => onNotify(String(e)))
                          }
                          className="font-medium text-[var(--accent)] hover:underline"
                        >
                          查看目录 →
                        </button>
                      )}
                    </div>
                  )}
                </section>
              </>
            )}

            {/* ========== TAB 2: MARKDOWN & OCR ========== */}
            {tab === 'knowledge' && (
              <>
                <section className="space-y-4 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      Markdown 镜像存放位置
                    </div>
                    <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                      案件材料自动转换的 Markdown 文件及《_案件全貌索引.md》会存放在以下位置，右侧 AI 助手会自动读取它们以掌握全案。
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    {(
                      [
                        {
                          key: 'case_hidden',
                          title: '案件内隐藏文件夹（.clearfolio-md）',
                          sub: '随案件目录一起存放，默认隐藏不打扰左侧案卷树，迁移案件时自动带走。',
                        },
                        {
                          key: 'app_support',
                          title: '应用数据区（Application Support）',
                          sub: '不写入案件目录，适合放在 SynologyDrive / iCloud 同步盘且希望目录零额外文件的场景。',
                        },
                      ] as { key: MdStorageMode; title: string; sub: string }[]
                    ).map((opt) => {
                      const active = draft.mdStorageMode === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() =>
                            setDraft((d) => ({ ...d, mdStorageMode: opt.key }))
                          }
                          className={`rounded-[10px] border p-3.5 text-left transition-colors ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--hairline)] bg-[var(--bg-canvas)] hover:border-[var(--hairline-strong)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-[12.5px] font-semibold ${
                                active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {opt.title}
                            </span>
                            {active && <Check size={14} className="shrink-0 text-[var(--accent)]" />}
                          </div>
                          <div className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
                            {opt.sub}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-3 border-t border-[var(--hairline)] pt-4">
                    <label className="flex cursor-pointer items-start justify-between gap-4">
                      <div>
                        <div className="text-[13px] font-medium text-[var(--text-primary)]">
                          文件更新时自动增量同步 Markdown
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                          导入新文件、修订 Word 或切回软件窗口时，自动按修改时间检测变动并仅重转更新过的文件。
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.autoSyncMd}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, autoSyncMd: e.target.checked }))
                        }
                        className="mt-1 h-4 w-4 accent-[var(--accent)]"
                      />
                    </label>

                    <label className="flex cursor-pointer items-start justify-between gap-4">
                      <div>
                        <div className="text-[13px] font-medium text-[var(--text-primary)]">
                          扫描件 / 图片自动触发本机离线 OCR
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                          检测到无文本层 PDF 或证据图片时，自动调用本机 PaddleOCR（低优先级单进程，6GB 内存看门狗，绝不上传云端）。
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.autoOcr}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, autoOcr: e.target.checked }))
                        }
                        className="mt-1 h-4 w-4 accent-[var(--accent)]"
                      />
                    </label>
                    <label className="mt-3 flex cursor-pointer items-start justify-between gap-4 border-t border-[var(--hairline)] pt-3">
                      <div>
                        <div className="text-[13px] font-medium text-[var(--text-primary)]">
                          自动提炼案件基本信息
                        </div>
                        <div className="mt-0.5 text-[12px] text-[var(--text-tertiary)]">
                          索引同步后，若案号、案由或争议焦点不完整，可调用所选模型提炼案件信息。使用云端模型时，相关材料会发送给服务商。
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.autoAnalyzeCase === true}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, autoAnalyzeCase: e.target.checked }))
                        }
                        className="mt-1 h-4 w-4 accent-[var(--accent)]"
                      />
                    </label>
                  </div>
                </section>

                {/* Local PaddleOCR Runtime & Active Case Actions */}
                <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                      <Cpu size={15} strokeWidth={1.6} className="text-[var(--accent)]" />
                      <span>本机离线 PaddleOCR 环境</span>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        ocrStatus?.available
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      }`}
                    >
                      {ocrStatus?.available ? '已就绪（离线可用）' : '未检测到本地环境'}
                    </span>
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)]">
                    {ocrStatus?.available
                      ? `Python 运行时：${ocrStatus.pythonPath}`
                      : '未检测到 ~/.local/paddleocr-venv，文本型 PDF / Word / Markdown 仍可正常直接提取。'}
                  </div>

                  {activeCase && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[9px] bg-[var(--bg-canvas)] px-3.5 py-3">
                      <div className="tabular text-[12px] text-[var(--text-secondary)]">
                        当前案件「<span className="font-medium text-[var(--text-primary)]">{activeCase.name}</span>」：
                        已索引 <span className="font-semibold text-[var(--accent)]">{knowledgeSummary?.indexedCount ?? 0}</span> 份，
                        待 OCR <span className="font-semibold">{knowledgeSummary?.pendingOcrCount ?? 0}</span> 份
                        {(knowledgeSummary?.emptyOcrCount ?? 0) > 0 && (
                          <>
                            ，未识别待核{' '}
                            <span className="font-semibold text-[var(--warning)]">
                              {knowledgeSummary?.emptyOcrCount ?? 0}
                            </span>{' '}
                            份
                          </>
                        )}
                        {(knowledgeSummary?.failedOcrCount ?? 0) > 0 && (
                          <>
                            ，失败待核{' '}
                            <span className="font-semibold text-[var(--danger)]">
                              {knowledgeSummary?.failedOcrCount ?? 0}
                            </span>{' '}
                            份
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={onSyncNow}
                          className="flex items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                        >
                          <RefreshCw size={12} />
                          <span>立即同步 Markdown</span>
                        </button>
                        {ocrRunning && onCancelOcr ? (
                          <button
                            type="button"
                            onClick={onCancelOcr}
                            className="flex items-center gap-1 rounded-[7px] bg-[var(--danger-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--danger)] hover:opacity-90 active:scale-[0.97]"
                          >
                            <span>取消 OCR</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={ocrRunning || !ocrStatus?.available}
                            onClick={() => {
                              const pending = knowledgeSummary?.pendingOcrCount ?? 0;
                              const failed = knowledgeSummary?.failedOcrCount ?? 0;
                              const empty = knowledgeSummary?.emptyOcrCount ?? 0;
                              const mode: OcrQueueMode =
                                pending > 0
                                  ? 'pending'
                                  : failed > 0
                                  ? 'retry_failed'
                                  : empty > 0
                                  ? 'retry_empty'
                                  : 'pending';
                              void onRunOcrNow(mode);
                            }}
                            className="flex items-center gap-1 rounded-[7px] bg-[var(--accent-fill)] px-2.5 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] active:scale-[0.97] disabled:opacity-50"
                          >
                            <ScanText size={12} />
                            <span>
                              {ocrRunning
                                ? 'OCR 识别中…'
                                : (knowledgeSummary?.pendingOcrCount ?? 0) > 0
                                ? '立即本机 OCR'
                                : (knowledgeSummary?.failedOcrCount ?? 0) > 0
                                ? '重试 OCR 失败项'
                                : (knowledgeSummary?.emptyOcrCount ?? 0) > 0
                                ? '重试未识别项'
                                : '立即本机 OCR'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}

            {/* ========== TAB 3: GENERAL & APPEARANCE ========== */}
            {tab === 'general' && (
              <>
                {config.rootDir && (
                  <section className="space-y-4 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                    <div>
                      <label className="mb-1 block text-[13px] font-semibold text-[var(--text-primary)]">
                        本地案件根目录
                      </label>
                      <div className="flex gap-2">
                        <input
                          value={draft.rootDir}
                          onChange={(e) =>
                            setDraft((d) => ({ ...d, rootDir: e.target.value }))
                          }
                          className="flex-1 rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        {isTauri() && (
                          <button
                            type="button"
                            onClick={async () => {
                              const picked = await backend.pickFolder();
                              if (picked) setDraft((d) => ({ ...d, rootDir: picked }));
                            }}
                            className="flex items-center gap-1.5 rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <FolderOpen size={14} />
                            <span>选取…</span>
                          </button>
                        )}
                      </div>
                    </div>

                  </section>
                )}

                <CaseIdentityAuditSection
                  rootDir={draft.rootDir}
                  onNotify={onNotify}
                  onCasesChanged={onCasesChanged}
                  onAuditReport={onIdentityAuditReport}
                />

                {/* Runtime Environment Health Check */}
                <section className="space-y-3 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        本机运行环境健康体检
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                        核查当前 Mac 上本地 PDF 汇编/脱敏、OCR、MinerU、加密备份与语音引擎的就绪状态。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        backend
                          .getEnvironmentHealth()
                          .then(setEnvHealth)
                          .catch(() => {});
                      }}
                      className="rounded-[6px] border border-[var(--hairline-strong)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      重新体检
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[12px]">
                    {(
                      [
                        ['PDF 汇编 / 脱敏 / 批注导出 (PyMuPDF)', envHealth?.pymupdfReady],
                        ['本机离线 OCR (PaddleOCR)', envHealth?.paddleocrReady],
                        ['复杂表格精修 (本机 MinerU)', envHealth?.mineruReady],
                        ['AES-256 加密备份引擎 (OpenSSL)', envHealth?.opensslReady],
                        ['内置离线语音引擎 (Whisper + 3D-Speaker)', hearingStatus?.asrBinaryReady],
                        ['全量代理运行时 (Pi)', agentCaps?.fullAgentAvailable],
                      ] as const
                    ).map(([label, ok]) => (
                      <div
                        key={label}
                        className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                      >
                        <span className="truncate text-[var(--text-primary)]">{label}</span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            ok
                              ? 'bg-[var(--success-soft)] text-[var(--success)]'
                              : 'bg-[var(--bg-subtle)] text-[var(--text-tertiary)]'
                          }`}
                        >
                          {ok ? '已就绪' : '未安装'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="space-y-4 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="grid grid-cols-2 gap-5">
                    <div>
                      <div className="mb-2 text-[13px] font-semibold text-[var(--text-primary)]">
                        界面外观
                      </div>
                      <div className="flex gap-2">
                        {(
                          [
                            ['light', '浅色纸感'],
                            ['dark', '深色护眼'],
                          ] as [ThemeMode, string][]
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setDraft((d) => ({ ...d, theme: k }))}
                            className={`flex-1 rounded-[8px] border py-2 text-[12.5px] font-medium ${
                              draft.theme === k
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'border-[var(--hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <div className="mb-2 text-[13px] font-semibold text-[var(--text-primary)]">
                        主强调色
                      </div>
                      <div className="flex gap-2">
                        {(Object.keys(ACCENT_PRESETS) as AccentKey[]).map((k) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setDraft((d) => ({ ...d, accent: k }))}
                            className={`flex-1 rounded-[8px] border py-2 text-[12.5px] font-medium ${
                              draft.accent === k
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'border-[var(--hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {ACCENT_PRESETS[k].label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* ========== TAB 4: DOCUMENT RENDER & REDLINE ========== */}
            {tab === 'render' && (
              <>
                <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between">
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      Word / Office 1:1 原貌渲染引擎
                    </div>
                    <span className="rounded-full bg-[var(--success-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                      {renderStatus?.label || '检测中…'}
                    </span>
                  </div>
                  <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    {renderStatus?.detail ||
                      '自动探测本机 LibreOffice / Microsoft Word 与中文字体库，还原仿宋、楷体、公文排版与表格。'}
                  </p>
                  <div className="flex items-center justify-between border-t border-[var(--hairline)] pt-3">
                    <div className="text-[12px] text-[var(--text-tertiary)]">
                      如果修改字体后希望重新生成文档原貌预览，可清空本地渲染缓存。
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const count = await backend.clearRenderCache();
                        onNotify(`已清空 ${count} 份文档渲染缓存`);
                      }}
                      className="flex items-center gap-1.5 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Trash2 size={13} />
                      <span>清空渲染缓存</span>
                    </button>
                  </div>
                </section>

                <section className="space-y-3 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-[13.5px] font-semibold text-[var(--text-primary)]">
                      默认 Word 文书模板（.docx，预留案件模板设定）
                    </label>
                    {draft.defaultWordTemplate && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((d) => ({ ...d, defaultWordTemplate: '' }))
                        }
                        className="text-[11.5px] text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                      >
                        清除并恢复内置默认
                      </button>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={draft.defaultWordTemplate}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, defaultWordTemplate: e.target.value }))
                      }
                      placeholder="未设置（默认使用内置排版；也可在对话中直接指定参考本案某份 .docx 格式）"
                      className="flex-1 rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    {isTauri() && (
                      <button
                        type="button"
                        onClick={async () => {
                          const picked = await backend.pickDocxTemplate();
                          if (picked) {
                            setDraft((d) => ({ ...d, defaultWordTemplate: picked }));
                          }
                        }}
                        className="flex shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <FolderOpen size={13} />
                        <span>选取模板…</span>
                      </button>
                    )}
                  </div>

                  {/* Categorized Litigation Word Template Library */}
                  <div className="mt-4 border-t border-[var(--hairline)] pt-4 space-y-2">
                    <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      分类文书模板库（AI 生成 Word 时按文种自动套用对应格式）
                    </div>
                    <p className="text-[11.5px] text-[var(--text-tertiary)]">
                      可直接关联您本机 <code>3.知识管理/1.诉讼标准化/</code> 下的常用 Word 模板，未单独指定的文种将回退至上方默认模板。
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {['民事起诉状', '民事答辩状', '代理词', '上诉状', '律师函', '法律意见书'].map(
                        (kind) => {
                          const val = docTemplates[kind] || '';
                          return (
                            <div
                              key={kind}
                              className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px]"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="font-medium text-[var(--text-primary)]">{kind}</div>
                                <div
                                  className="truncate text-[11px] text-[var(--text-tertiary)]"
                                  title={val || '未指定（跟随默认模板）'}
                                >
                                  {val ? val.split('/').pop() : '未指定（跟随默认）'}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {val && (
                                  <button
                                    type="button"
                                    onClick={() => saveDocTemplate(kind, '')}
                                    className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                                  >
                                    清除
                                  </button>
                                )}
                                {isTauri() && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const picked = await backend.pickDocxTemplate();
                                      if (picked) saveDocTemplate(kind, picked);
                                    }}
                                    className="rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                  >
                                    选取
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        }
                      )}
                    </div>
                  </div>
                  <p className="text-[12px] leading-relaxed text-[var(--text-tertiary)]">
                    在 AI 对话中说「参考《XX申请书.docx》的格式写」或「按当前文档格式起草」时，会优先完整克隆参考文档的页边距、页眉页脚、字体与段落样式；未指定参考文档时，将自动按此处设定的默认模板生成。
                  </p>
                </section>

                <section className="space-y-3 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <label className="block text-[13.5px] font-semibold text-[var(--text-primary)]">
                    Word 真修订（Track Changes）默认作者
                  </label>
                  <input
                    value={draft.redlineAuthor}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, redlineAuthor: e.target.value }))
                    }
                    placeholder="例如：张律师（留空默认「律师」）"
                    className="w-[240px] rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <p className="text-[12px] text-[var(--text-tertiary)]">
                    在展示区使用「修订 Word」保存修改时，以标准 OOXML <code>w:ins / w:del</code> 写入修订记录，保留原文档字体与版式。
                  </p>
                </section>
              </>
            )}

            {/* ===== TAB: HEARING & OFFLINE VOICE ===== */}
            {tab === 'hearing' && (
              <>
                {/* Cloud vs Local Hearing ASR Engine Selector */}
                <section className="space-y-4 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      庭审实时转写与说话人区分引擎
                    </div>
                    <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                      建议下载 Whisper 和 CAM++。云端断线时，有可用模型会切回本机，否则停止采音。转写和拟答分别控制，切换转写引擎不会关闭已开启的联网拟答。
                      {liveStatus && <strong className="mt-1 block">当前任务：{liveStatus}。选择本机立即生效，选择云端在下次启动时生效。没有本机模型时，切回本机会停止采音。</strong>}
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    {(
                      [
                        {
                          id: 'local',
                          title: '本机纯离线（默认）',
                          desc: 'Whisper + 3D-Speaker · 音频不出本机 · 涉密首选',
                        },
                        {
                          id: 'tingwu',
                          title: '阿里云 · 通义听悟',
                          desc: '云端实时识别 · 费用以服务商为准',
                        },
                        {
                          id: 'xfyun',
                          title: '科大讯飞 · RTASR',
                          desc: '云端实时识别 · 需要 AppID 和 APIKey',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = (draft.hearingAsrEngine || 'local') === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            if (opt.id === 'local') void onSwitchLocal?.();
                            setDraft((prev) => ({ ...prev, hearingAsrEngine: opt.id }));
                            setCloudAsrTestRes(null);
                          }}
                          className={`rounded-[10px] border p-3 text-left transition-colors ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--hairline)] bg-[var(--bg-canvas)] hover:border-[var(--hairline-strong)]'
                          }`}
                        >
                          <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {opt.title}
                          </div>
                          <div className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {(draft.hearingAsrEngine === 'tingwu' || draft.hearingAsrEngine === 'xfyun') && (
                    <div className="space-y-3 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-4">
                      <div className="rounded-[7px] bg-[var(--warning-soft)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--warning)]">
                        隐私提示：开启云端引擎后，麦克风实时音频流将加密发往所选云厂商；涉密或高敏感案件请随时切回「本机纯离线」。下方凭据仅保存在本机 <code>Application Support</code>，绝不写入案卷或同步盘。
                      </div>

                      {draft.hearingAsrEngine === 'tingwu' ? (
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <label className="space-y-1">
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                              阿里云 AccessKey ID
                            </span>
                            <input
                              value={draft.tingwuAccessKeyId || ''}
                              onChange={(e) =>
                                setDraft((p) => ({ ...p, tingwuAccessKeyId: e.target.value }))
                              }
                              placeholder="LTAI5t..."
                              className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px] text-[var(--text-primary)]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                              阿里云 AccessKey Secret
                            </span>
                            <input
                              type="password"
                              value={draft.tingwuAccessKeySecret || ''}
                              onChange={(e) =>
                                setDraft((p) => ({ ...p, tingwuAccessKeySecret: e.target.value }))
                              }
                              placeholder="填写 AccessKey Secret"
                              className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px] text-[var(--text-primary)]"
                            />
                          </label>
                          <label className="space-y-1 sm:col-span-2">
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                              通义听悟项目 AppKey
                            </span>
                            <input
                              value={draft.tingwuAppKey || ''}
                              onChange={(e) =>
                                setDraft((p) => ({ ...p, tingwuAppKey: e.target.value }))
                              }
                              placeholder="在阿里云通义听悟控制台创建项目后获取 AppKey"
                              className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px] text-[var(--text-primary)]"
                            />
                          </label>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <label className="space-y-1">
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                              讯飞开放平台 AppID
                            </span>
                            <input
                              value={draft.xfyunAppId || ''}
                              onChange={(e) =>
                                setDraft((p) => ({ ...p, xfyunAppId: e.target.value }))
                              }
                              placeholder="如：5f8a2b1c"
                              className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px] text-[var(--text-primary)]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                              实时语音转写 APIKey
                            </span>
                            <input
                              type="password"
                              value={draft.xfyunApiKey || ''}
                              onChange={(e) =>
                                setDraft((p) => ({ ...p, xfyunApiKey: e.target.value }))
                              }
                              placeholder="填写 RTASR APIKey（自动启用 roleType=2 角色分离）"
                              className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px] text-[var(--text-primary)]"
                            />
                          </label>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[11.5px] text-[var(--text-tertiary)]">
                          {draft.hearingAsrEngine === 'tingwu' ? '测试会使用 AppKey 创建并结束一次实时任务，不上传音频，可能产生费用。' : '修改后自动保存，建议先测试鉴权与网络连通性'}
                        </span>
                        <button
                          type="button"
                          disabled={testingCloudAsr}
                          onClick={async () => {
                            const epoch = ++cloudTestEpoch.current;
                            setTestingCloudAsr(true);
                            setCloudAsrTestRes(null);
                            try {
                              const res = await backend.testCloudAsrConnection({
                                engine: draft.hearingAsrEngine === 'xfyun' ? 'xfyun' : 'tingwu',
                                xfyunAppId: draft.xfyunAppId || '',
                                xfyunApiKey: draft.xfyunApiKey || '',
                                tingwuAccessKeyId: draft.tingwuAccessKeyId || '',
                                tingwuAccessKeySecret: draft.tingwuAccessKeySecret || '',
                                tingwuAppKey: draft.tingwuAppKey || '',
                              });
                              if (epoch === cloudTestEpoch.current) setCloudAsrTestRes(res);
                            } catch (e) {
                              if (epoch === cloudTestEpoch.current) setCloudAsrTestRes({
                                ok: false,
                                message: String(e),
                                latencyMs: 0,
                              });
                            } finally {
                              setTestingCloudAsr(false);
                            }
                          }}
                          className="flex h-7 items-center gap-1.5 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                        >
                          {testingCloudAsr && <Loader2 size={12} className="animate-spin" />}
                          <span>{testingCloudAsr ? '测试中…' : draft.hearingAsrEngine === 'tingwu' ? '测试听悟项目' : '测试云端连通性'}</span>
                        </button>
                      </div>

                      {cloudAsrTestRes && (
                        <div
                          className={`rounded-[8px] px-3 py-2 text-[12px] ${
                            cloudAsrTestRes.ok
                              ? 'bg-[var(--success-soft)] text-[var(--success)]'
                              : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          }`}
                        >
                          {cloudAsrTestRes.message}
                          {cloudAsrTestRes.latencyMs > 0 && (
                            <span className="ml-2 text-[11px] opacity-80">
                              （{cloudAsrTestRes.latencyMs} ms）
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </section>

                <section className="space-y-3 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        本机离线语音转写
                      </div>
                      <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                        选择离线引擎时，录音与转写在本机完成。请先下载一款 Whisper 语音转写模型。CAM++ 可辅助区分说话人。
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        hearingStatus?.asrBinaryReady
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      }`}
                    >
                      {hearingStatus?.asrBinaryReady ? '引擎已内置就绪' : '待桌面端加载'}
                    </span>
                  </div>
                </section>

                <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        离线中文语音模型（按需下载）
                      </div>
                      <p className="mt-0.5 text-[12px] text-[var(--text-tertiary)]">
                        模型下载到本机 <code>Application Support/Folion Beta/models/asr</code>。加装「实时字幕与多人分段」后，本机转写可显示临时字幕。临时字幕不写入笔录。
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {(hearingStatus?.models || []).map((m) => {
                      const isDownloading = downloadingModelId === m.id;
                      const pct =
                        isDownloading && downloadProgress?.modelId === m.id
                          ? downloadProgress.percent
                          : 0;
                      return (
                        <div
                          key={m.id}
                          className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2 tabular-nums">
                                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                                  {m.label}
                                </span>
                                {m.downloaded ? (
                                  <span className="rounded-full bg-[var(--success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--success)]">
                                    已下载 · {m.fileSizeMb.toFixed(0)} MB
                                  </span>
                                ) : (
                                  <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                                    约 {m.sizeMb} MB
                                  </span>
                                )}
                                {hearingStatus?.activeModelId === m.id && (
                                  <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                                    当前生效
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 text-[12px] text-[var(--text-secondary)]">
                                {m.description}
                                {m.id === 'live-zh-v1' && !hearingStatus?.activeModelId && (
                                  <span className="block text-[var(--warning)]">请同时下载一款 Whisper 语音转写模型。</span>
                                )}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {!m.downloaded ? (
                                <button
                                  type="button"
                                  disabled={!!downloadingModelId}
                                  onClick={async () => {
                                    setDownloadingModelId(m.id);
                                    setDownloadProgress({
                                      modelId: m.id,
                                      downloadedBytes: 0,
                                      totalBytes: m.sizeMb * 1024 * 1024,
                                      percent: 1,
                                      done: false,
                                    });
                                    try {
                                      await backend.downloadAsrModel(m.id);
                                      onNotify(`已完成下载：${m.label}`);
                                      refreshHearingStatus();
                                    } catch (e) {
                                      onNotify(`模型下载失败：${String(e)}`);
                                    } finally {
                                      setDownloadingModelId(null);
                                    }
                                  }}
                                  className="flex items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                                >
                                  {isDownloading ? (
                                    <Loader2 size={13} className="animate-spin" />
                                  ) : (
                                    <Download size={13} />
                                  )}
                                  <span>{isDownloading ? `下载中 ${pct}%` : '一键下载'}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await backend.deleteAsrModel(m.id);
                                      onNotify(`已移除本地模型：${m.label}`);
                                      refreshHearingStatus();
                                    } catch (e) {
                                      onNotify(`删除失败：${String(e)}`);
                                    }
                                  }}
                                  className="flex items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--danger)]"
                                >
                                  <Trash2 size={12} />
                                  <span>移除</span>
                                </button>
                              )}
                            </div>
                          </div>

                          {isDownloading && (
                            <div className="mt-2.5 space-y-1">
                              <div className="h-[6px] w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                <div
                                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
                                  style={{ width: `${Math.max(3, pct)}%` }}
                                />
                              </div>
                              <div className="flex justify-between text-[11px] text-[var(--text-tertiary)]">
                                <span>正在从镜像高速下载离线模型…</span>
                                <span className="tabular">{pct}%</span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>

                <HearingAlertModelSection />

                <section className="space-y-3.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        我方律师声纹录入（可选）
                      </div>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                        按正常语速朗读 6 秒，帮助本机识别我方发言。新声纹由此 Mac 的钥匙串保存，不随备份转移。
                        {hearingStatus?.voiceprintLegacy && <strong className="block text-[var(--warning)]">当前为旧版未加密声纹。重新录入成功后，原记录将替换为钥匙串引用。</strong>}
                        {hearingStatus?.voiceprintError && <strong className="block text-[var(--warning)]">{hearingStatus.voiceprintError}</strong>}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        hearingStatus?.voiceprintRegistered
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-tertiary)]'
                      }`}
                    >
                      {hearingStatus?.voiceprintRegistered ? '已录入我方声纹' : '尚未录入'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex items-center gap-2">
                      <label className="text-[12px] text-[var(--text-secondary)]">
                        笔录显示称谓
                      </label>
                      <input
                        value={voiceLabel}
                        onChange={(e) => setVoiceLabel(e.target.value)}
                        placeholder="我方代理人"
                        className="w-[150px] rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={enrollingVoice || !!liveStatus}
                      onClick={async () => {
                        setVoiceError(null);
                        setEnrollingVoice(true);
                        setEnrollProgressSec(0);
                        setEnrollLevel(0);
                        try {
                          let msg = '';
                          if (isTauri()) {
                            msg = await backend.recordMyVoiceprintNative(
                              voiceLabel.trim() || '我方代理人',
                              6
                            );
                          } else {
                            const wavB64 = await recordFixedDurationWav(6, (sec, lvl) => {
                              setEnrollProgressSec(sec);
                              setEnrollLevel(lvl);
                            });
                            msg = await backend.registerMyVoiceprint(
                              wavB64,
                              voiceLabel.trim() || '我方代理人'
                            );
                          }
                          onNotify(msg);
                          refreshHearingStatus();
                        } catch (e) {
                          const errText = String(e);
                          setVoiceError(errText);
                          onNotify(`声纹录入失败：${errText}`);
                        } finally {
                          setEnrollingVoice(false);
                          setEnrollLevel(0);
                        }
                      }}
                      className="flex items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                    >
                      <Mic size={13} />
                      <span>
                        {enrollingVoice
                          ? `请正常朗读… 剩余 ${Math.max(0, Math.ceil(6 - enrollProgressSec))} 秒`
                          : hearingStatus?.voiceprintRegistered
                          ? '重新录制 6 秒声纹'
                          : '录制 6 秒我方声纹'}
                      </span>
                    </button>

                    {(hearingStatus?.voiceprintRegistered || hearingStatus?.voiceprintError) && !enrollingVoice && !liveStatus && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await backend.deleteMyVoiceprint();
                            setVoiceError(null);
                            onNotify('已删除本机我方声纹');
                            refreshHearingStatus();
                          } catch (err) { onNotify(String(err)); }
                        }}
                        className="flex items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--danger)]"
                      >
                        <Trash2 size={12} />
                        <span>删除声纹</span>
                      </button>
                    )}
                  </div>

                  {voiceError && !enrollingVoice && (
                    <div className="rounded-[8px] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--danger)]">
                      录入未完成：{voiceError}
                    </div>
                  )}

                  {enrollingVoice && (
                    <div className="space-y-1.5 rounded-[8px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3">
                      <div className="text-[12px] font-medium text-[var(--accent)]">
                        示例朗读句：「审判长，原告委托诉讼代理人到庭，我方坚持起诉状中的全部诉讼请求，下面由我方进行举证说明。」
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-[var(--text-secondary)]">实时音量</span>
                        <div className="h-[6px] flex-1 overflow-hidden rounded-full bg-white/70">
                          <div
                            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-75"
                            style={{ width: `${Math.min(100, Math.round(enrollLevel * 100))}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
