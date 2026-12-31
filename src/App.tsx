import { useCaseAnnotations } from './hooks/useCaseAnnotations';
import { movedPaths } from './lib/annotationLinks';
import { initialFolders, ReadingState, withHistoryLock } from './lib/readingState';
import { copyText } from './lib/clipboard';
import { PreviewActions } from './hooks/usePreviewActions';
import { isImeKey } from './lib/keyboard';
import { analysisConfigured } from './lib/aiModelCatalog';
import { useFilePreview } from './hooks/useFilePreview';
import { proceedingsForWrite, withProfileCommit, profileChangedElsewhere, sharedEdits, canSaveProceedings, mergeExtractedProfile, proceedingCase, readProceedings, applyProceedingEdit, beginProfileWrite, onlyBindingChanged, recoverProfile, writeProceedings } from './lib/proceedingProfile';
import { generatedNode, remapPath, remapTabs } from './lib/tabPaths';
import type { FlushSettings } from './hooks/useSettingsDraft';
import { Suspense, lazy, useLayoutEffect, useEffectEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiSession,
  AnnotationItem,
  AppMode,
  CaseProceeding,
  CaseSummary,
  DroppedPathInfo,
  InboxItem,
  KnowledgeSummary,
  OcrQueueMode,
  OcrRunReport,
  PiEntry,
  PiRuntimeStatus,
  TempFileEntry,
  TreeNode,
  WorkspaceConfig,
} from './types';
import {
  applyAccentCss,
  flattenFiles,
} from './lib/templates';
import { computeFileSignature } from './lib/fileSignature';
import { collectCasePendingItems } from './lib/pendingReview';
import { collectSelfCaseNumbers } from './lib/opinionReview';
import { backend, DEFAULT_WORKSPACE_CONFIG, isTauri } from './lib/backend';
import { useDualEditorGroups } from './hooks/useDualEditorGroups';
import { AppTitleBar } from './components/AppTitleBar';
import {
  formatMdSyncStatus,
  formatOcrRunFeedback,
  makeAutoOcrGuardKey,
} from './lib/ocrStatus';
import { AppStatusBar, type BgProgressState } from './components/AppStatusBar';
import { CasePendingDrawer } from './components/CasePendingDrawer';
import { OcrReviewModal } from './components/OcrReviewModal';
import { MineruDiffModal, type MineruDiffState } from './components/MineruDiffModal';
import { FileTree } from './components/FileTree';
import { DocumentPane } from './components/DocumentPane';
import { PiPanel, type AiPanelTab } from './components/PiPanel';
import { HearingCockpit } from './components/HearingCockpit';
import type { SettingsTabKey } from './components/SettingsView';

const CaseSearchModal = lazy(() =>
  import('./components/CaseSearchModal').then((m) => ({ default: m.CaseSearchModal }))
);
const CaseToolkitModal = lazy(() =>
  import('./components/CaseToolkitModal').then((m) => ({ default: m.CaseToolkitModal }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
import {
  CommandPalette,
  ConfirmModal,
  DeleteCaseModal,
  DropDecisionModal,
  KnowledgeModal,
  NewCaseModal,
  SmartInboxModal,
  TextInputModal,
} from './components/Modals';

export default function App() {
  const [config, publishConfig] = useState<WorkspaceConfig>(DEFAULT_WORKSPACE_CONFIG);
  const committedConfig = useRef(config);
  const setConfig = useCallback((saved: WorkspaceConfig) => {
    committedConfig.current = saved;
    publishConfig(saved);
  }, []);
  const localSwitch = useRef<(() => Promise<void>) | null>(null);
  const [liveStatus, setLiveStatus] = useState('');
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [tree, setTree] = useState<{ caseId: string | null; nodes: TreeNode[] }>({ caseId: null, nodes: [] });
  const [readingState] = useState(() => new ReadingState());
  const [expandedFolders, setExpandedFolders] = useState<string[]>(initialFolders);
  const [customOrder, setCustomOrder] = useState<string[]>([]);

  // Track internal FileTree dragging so Tauri's OS drag-drop listener never mistakes internal drag for external drop!
  const internalDragRef = useRef(false);
  const internalDragTimer = useRef<number | null>(null);
  const setInternalDragActive = useCallback((active: boolean) => {
    if (internalDragTimer.current) {
      window.clearTimeout(internalDragTimer.current);
      internalDragTimer.current = null;
    }
    if (active) {
      internalDragRef.current = true;
      setWindowDragOver(false);
    } else {
      internalDragTimer.current = window.setTimeout(() => {
        internalDragRef.current = false;
      }, 280);
    }
  }, []);

  // Native React prompt/confirm dialogs (WKWebView does not support window.prompt/confirm!)
  const [inputDialog, setInputDialog] = useState<{
    title: string;
    label: string;
    initialValue: string;
    placeholder: string;
    confirmLabel: string;
    onConfirm: (val: string) => Promise<void>;
  } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const [mode, setMode] = useState<AppMode>('reading');
  const [showPendingDrawer, setShowPendingDrawer] = useState(false);
  const [identityConflictCount, setIdentityConflictCount] = useState(0);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [locatedPara, setLocatedPara] = useState<{
    page?: number;
    snippet?: string;
    path: string;
    index: number;
    token: number;
  } | null>(null);

  // Annotations & AI Multi-Session Research Stream (Full Case | Current Doc | History)
  const [piDraft, setPiDraft] = useState('');
  const [piLoading, setPiLoading] = useState(false);
  const [aiStreamContext, setAiStreamContext] = useState('');
  const [conversationEpoch, setConversationEpoch] = useState(0);
  const [hearingRecording, setHearingRecording] = useState(false);
  const [hearingTarget, setHearingTarget] = useState<{
    caseId: string; proceedingId: string; sessionId: string;
  } | null>(null);
  const [pendingAiQuery, setPendingAiQuery] = useState<string | null>(null);
  const [streamingAiText, setStreamingAiText] = useState('');
  const activeAiStreamIdRef = useRef<string | null>(null);
  const [streamFailure, setStreamFailure] = useState<string | null>(null);
  const caseSwitchSeqRef = useRef(0);
  const treeRequestSeqRef = useRef(0);
  const committedTree = useRef<TreeNode[] | null>(null);
  const waitingForTree = useRef<((nodes: TreeNode[]) => void) | null>(null);
  const pendingScan = useRef<number | null>(null);
  const failedScan = useRef(false);
  const allFilesOwnerCaseIdRef = useRef<string | null>(null);
  const aiEntrySeqRef = useRef(0);
  // Keyed by `${caseId}::${sessionId}` so deleting a session in Case B NEVER affects same-ID session in Case A!
  const deletedSessionKeysRef = useRef<Set<string>>(new Set());
  const deletingSessionKeysRef = useRef<Set<string>>(new Set());
  const [deletingSessionKeys, setDeletingSessionKeys] = useState<string[]>([]);

  // Per-case serialized write queue + unsaved-entry buffer so concurrent replies or a transient save failure NEVER lose Q&A (#P0-6)
  const aiSaveQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const unsavedEntriesByCaseRef = useRef<
    Map<
      string,
      {
        sessionId?: string;
        scope: 'case' | 'doc';
        docRelPath?: string;
        docName?: string;
        title: string;
        updatedAt: string;
        entry: PiEntry;
      }[]
    >
  >(new Map());

  // Single invariant choke point for ALL file-tree updates (#P0-3):
  // NEVER commits a file tree unless `activeCaseIdRef.current === targetCaseId`!
  const commitTreeForCase = useCallback((targetCaseId: string, nodes: TreeNode[], fromMutation = true) => {
    if (activeCaseIdRef.current !== targetCaseId) return false;
    // Direct file mutations supersede any earlier background scan too.
    if (fromMutation) treeRequestSeqRef.current++;
    committedTree.current = nodes;
    waitingForTree.current?.(nodes);
    waitingForTree.current = null;
    setTree({ caseId: targetCaseId, nodes });
    return true;
  }, []);
  const [piRuntime, setPiRuntime] = useState<PiRuntimeStatus | null>(null);
  const [aiTab, setAiTab] = useState<AiPanelTab>('case');
  const [aiSessions, setAiSessions] = useState<AiSession[]>([]);
  const [activeCaseSessionId, setActiveCaseSessionId] = useState<string | null>(null);
  const [activeDocSessionIds, setActiveDocSessionIds] = useState<Record<string, string>>({});
  const [aiAttachedFiles, setAiAttachedFiles] = useState<TreeNode[]>([]);

  // Smart Inbox (#19: desktop production starts empty; demo items only in browser preview)
  const [inboxItems, setInboxItems] = useState<InboxItem[]>(() =>
    isTauri()
      ? []
      : [
          {
            id: 'in-1',
            filename: '货款对账单及微信催款截图.pdf',
            sizeLabel: '2.4 MB',
            status: 'matched',
            reason: '识别到主体「远航供应链」与金额 128 万元，属客户事实证据材料',
            suggestedCaseId: 'demo-case-1',
            suggestedFolderRel: '3.我方证据/0.原始材料',
          },
          {
            id: 'in-2',
            filename: '补充协议扫描件_202611.pdf',
            sizeLabel: '1.1 MB',
            status: 'unknown',
            reason: '扫描件无案号且当事人名称模糊，无法自动确认归属案件',
          },
        ]
  );
  const [tempFiles, setTempFiles] = useState<TempFileEntry[]>(() =>
    isTauri()
      ? []
      : [
          {
            id: 'tmp-1',
            filename: '客户口头背景说明录音转文字.txt',
            addedAt: '昨天 17:40',
          },
        ]
  );
  const [mdSyncStatus, setMdSyncStatus] = useState('后台 Markdown 已同步');
  const [ocrRunning, setOcrRunning] = useState(false);
  const [bgProgress, setBgProgress] = useState<BgProgressState | null>(null);
  const [loadedKnowledge, setKnowledgeSummary] =
    useState<KnowledgeSummary | null>(null);

  // Modals
  const [newCase, setNewCase] = useState<{ item?: InboxItem; firstLaunch?: boolean } | null>(null);
  const [showInbox, setShowInbox] = useState(false);
  const flushSettings = useRef<FlushSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>('ai');
  const openSettings = useCallback((tab: SettingsTabKey = 'ai') => {
    setSettingsTab(tab);
    setShowSettings(true);
  }, []);
  const [showCmdPalette, setShowCmdPalette] = useState(false);
  const [showKnowledge, setShowKnowledge] = useState(false);
  const [ocrReviewModal, setOcrReviewModal] = useState<{
    open: boolean;
    initialRelPath?: string | null;
  }>({ open: false, initialRelPath: null });
  const [showCaseSearch, setShowCaseSearch] = useState(false);
  const [showToolkit, setShowToolkit] = useState(false);
  const refinementSeq = useRef(0);
  const adoptingRef = useRef<MineruDiffState | null>(null);
  const [adopting, setAdopting] = useState<MineruDiffState | null>(null);
  const [mineruDiff, setMineruDiff] = useState<(MineruDiffState & { caseId: string }) | null>(null);

  // Universal 3-way drop state (file or folder dropped anywhere on window)
  const [windowDragOver, setWindowDragOver] = useState(false);
  const [droppedItems, setDroppedItems] = useState<DroppedPathInfo[]>([]);
  const [showDropDecision, setShowDropDecision] = useState(false);
  const [deleteCaseTarget, setDeleteCaseTarget] = useState<CaseSummary | null>(
    null
  );

  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  const handleAttachFileToAi = useCallback(
    (node: TreeNode) => {
      if (node.kind !== 'file') return;
      setRightOpen(true);
      setAiAttachedFiles((prev) =>
        prev.some((x) => x.relPath === node.relPath) ? prev : [...prev, node]
      );
      showToast(`已将「${node.name}」加入 AI 讨论`);
    },
    [showToast]
  );

  const activeCase = useMemo(
    () => cases.find((c) => c.id === activeCaseId) || cases[0] || null,
    [cases, activeCaseId]
  );

  const knowledgeSummary = loadedKnowledge?.caseId === activeCase?.id ? loadedKnowledge : null;

  // Per-case multi-proceeding state (一审 / 二审 / 再审 / 执行 / 仲裁)
  const [procedureOwner, setProcedureOwner] = useState<string | null>(null);
  const [proceedings, setProceedings] = useState<CaseProceeding[]>([]);
  const [activeProceedingId, setActiveProceedingId] = useState<string>('');

  const [initialSeed, setInitialSeed] = useState<CaseProceeding>();
  const unsavedSeed = proceedings[0] === initialSeed ? initialSeed : undefined;

  // Reset synchronously so children never commit a new case with the previous proceeding.
  if (procedureOwner !== (activeCase?.id ?? null)) {
    setProcedureOwner(activeCase?.id ?? null);
    const loadProceedings = () => {
      if (!activeCase) {
        setProceedings([]);
        setActiveProceedingId('');
        return;
      }
      const parsed = readProceedings(activeCase.id);
      if (parsed.length) {
        let saved: string | null = null;
        try { saved = localStorage.getItem(`clearfolio_active_proc_${activeCase.id}`); } catch { /* use first */ }
        setProceedings(parsed);
        setActiveProceedingId(parsed.find(p => p.id === saved)?.id ?? parsed[0].id);
        return;
      }
      const seed: CaseProceeding = {
        id: 'proc-1',
        stage: activeCase.stage || '一审',
        role: activeCase.role || '我方为原告',
        caseNumber: activeCase.caseNumber || '',
        court: activeCase.court || '',
        coreIssues: activeCase.coreIssues || '',
        nextMilestone: activeCase.nextMilestone || '',
      };
      setInitialSeed(seed);
      setProceedings([seed]);
      setActiveProceedingId(seed.id);
    };
    loadProceedings();
  }

  useLayoutEffect(() => {
    if (!activeCase) return;
    const recovered = recoverProfile(activeCase);
    if (!recovered) return;
    setProceedings(recovered.list);
    if (!recovered.saved) showToast('已按案件文件恢复概况，本机空间不足，请清理后重试');
  }, [activeCase?.id, showToast]);

  const activeProceeding = useMemo(
    () => proceedings.find((p) => p.id === activeProceedingId) || proceedings[0] || null,
    [proceedings, activeProceedingId]
  );

  const selectedCase = useMemo(() => activeCase && activeProceeding
    ? proceedingCase(activeCase, activeProceeding) : activeCase, [activeCase, activeProceeding]);

  const persistProceedings = useCallback(
    (caseId: string, list: CaseProceeding[], nextActiveId?: string) => {
      if (!writeProceedings(caseId, list)) return false;
      if (activeCaseIdRef.current !== caseId) return true;
      setProceedings(list);
      if (nextActiveId) {
        setActiveProceedingId(nextActiveId);
        try {
          localStorage.setItem(`clearfolio_active_proc_${caseId}`, nextActiveId);
        } catch {
          // ignore
        }
      }
      return true;
    },
    []
  );

  const treeNodes = useMemo(() => tree.caseId === activeCase?.id ? tree.nodes : [], [tree, activeCase?.id]);
  const allFiles = useMemo(() => flattenFiles(treeNodes), [treeNodes]);
  const { annotations, updateAnnotations, moveAnnotations, wordSaved } = useCaseAnnotations(
    tree.caseId === activeCase?.id ? tree.caseId : null, allFiles, showToast
  );
  const selfCaseNumbers = useMemo(
    () => activeCase ? collectSelfCaseNumbers(activeCase, proceedings, allFiles) : [],
    [activeCase, proceedings, allFiles]
  );

  const {
    leftOpen,
    setLeftOpen,
    rightOpen,
    setRightOpen,
    leftWidth,
    rightWidth,
    tabs,
    setTabs,
    activeTabPath,
    setActiveTabPath,
    rightTabs,
    setRightTabs,
    activeRightTabPath,
    setActiveRightTabPath,
    focusedTab,
    focusedGroup,
    setFocusedGroup,
    focusCompareMode,
    openTabInRightGroup,
    handleOpenFileInRight,
    handleOpenFile,
    handleCloseTab,
    handleCloseRightTab,
    handleToggleSplit,
    handleToggleFocusCompare,
    handlePopoutTab,
    startDragSplitter,
  } = useDualEditorGroups({ activeCase, allFiles, showToast });

  const lastTreeSigRef = useRef<string | null>(null);
  const syncMdFnRef = useRef<((target: CaseSummary) => void) | null>(null);

  const treeSignature = (nodes: TreeNode[]): string => {
    const parts: string[] = [];
    const walk = (list: TreeNode[]) => {
      for (const n of list) {
        parts.push(JSON.stringify([n.relPath,n.kind,n.size,n.modifiedMs ?? 0,n.fileRevision,n.fileIdentity]));
        if (n.children?.length) walk(n.children);
      }
    };
    walk(nodes);
    return parts.join('|');
  };

  const refreshActiveCaseTree = useCallback(
    async (notify = false, background = false) => {
      if (!activeCase || (background && pendingScan.current !== null)) return;
      const reqCaseId = activeCase.id;
      const reqCasePath = activeCase.path;
      const capturedSwitchSeq = caseSwitchSeqRef.current;
      const reqSeq = ++treeRequestSeqRef.current;
      pendingScan.current = reqSeq;
      try {
        const nodes = await backend.readCaseTree(reqCasePath);
        // Drop stale/out-of-order tree responses after case switch or newer refresh!
        if (
          activeCaseIdRef.current !== reqCaseId ||
          caseSwitchSeqRef.current !== capturedSwitchSeq ||
          treeRequestSeqRef.current !== reqSeq
        ) {
          return;
        }
        const sig = treeSignature(nodes);
        failedScan.current = false;
        if (sig !== lastTreeSigRef.current || waitingForTree.current) {
          const moves = movedPaths(flattenFiles(committedTree.current ?? []), flattenFiles(nodes));
          if (moves.size) {
            const follow = (list: typeof tabs) => {
              const destinations = new Set(list.map(tab => moves.get(tab.path)?.path));
              return list.flatMap(tab => {
                const target = moves.get(tab.path);
                if (!target) return destinations.has(tab.path) ? [] : [tab];
                return [{...tab, path:target.path, name:target.name, relPath:target.relPath}];
              });
            };
            const followPath = (p:string | null) => p ? moves.get(p)?.path ?? p : p;
            setTabs(follow);
            setRightTabs(follow);
            setActiveTabPath(followPath);
            setActiveRightTabPath(followPath);
          }
          const hadPrev = lastTreeSigRef.current !== null;
          lastTreeSigRef.current = sig;
          if (!commitTreeForCase(reqCaseId, nodes, false)) return;
          if (hadPrev && config.autoSyncMd) {
            syncMdFnRef.current?.(activeCase);
          }
        }
        if (notify) showToast('已刷新本案目录文件');
      } catch (err) {
        if (activeCaseIdRef.current !== reqCaseId || caseSwitchSeqRef.current !== capturedSwitchSeq ||
            treeRequestSeqRef.current !== reqSeq) return;
        if (notify || !failedScan.current) {
          showToast(`刷新案卷目录失败（${String(err).slice(0, 60)}）`);
        }
        failedScan.current = true;
      } finally {
        if (pendingScan.current === reqSeq) pendingScan.current = null;
      }
    },
    [activeCase, config.autoSyncMd, showToast]
  );

  // Auto-watch case folder every 2.5s + on window focus so external Finder/WeChat/Sync files appear automatically!
  useEffect(() => {
    if (!config.initialized || !activeCase) return;
    const onFocus = () => {
      void refreshActiveCaseTree(false, true);
    };
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void refreshActiveCaseTree(false, true);
      }
    }, 2500);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [config.initialized, activeCase, refreshActiveCaseTree]);

  useEffect(() => {
    if (config.initialized && mode === 'hearing' && activeCase) {
      void refreshActiveCaseTree(false, true);
    }
  }, [config.initialized, mode, activeCase, refreshActiveCaseTree]);

  // Apply accent & theme
  useEffect(() => {
    applyAccentCss(config.accent);
    document.documentElement.dataset.theme =
      config.theme === 'dark' ? 'dark' : '';
  }, [config.accent, config.theme]);

  const handleIdentityAuditReport = useCallback(
    (rep: { conflictCount: number }) => {
      setIdentityConflictCount(rep.conflictCount);
    },
    []
  );

  const refreshIdentityConflictCount = useCallback((rootDir: string) => {
    if (!isTauri()) return;
    backend
      .inspectCaseIdentityAudit(rootDir)
      .then((rep) => setIdentityConflictCount(rep.conflictCount))
      .catch(() => {});
  }, []);

  const refreshPiRuntime = useCallback(async () => {
    const status = await backend.getPiRuntimeStatus().catch(() => null);
    setPiRuntime(status);
    return status?.available ?? false;
  }, []);

  const wasInSettings = useRef(false);
  useEffect(() => {
    if (wasInSettings.current && !showSettings && config.initialized) {
      refreshIdentityConflictCount(config.rootDir);
    }
    wasInSettings.current = showSettings;
  }, [showSettings, config.initialized, config.rootDir, refreshIdentityConflictCount]);

  // Fresh installations open individual folders. Only existing installations
  // retain an explicitly configured parent directory.
  useEffect(() => {
    let disposed = false;
    (async () => {
      const stored = await backend.getConfig();
      if (disposed) return;
      // Workspace readiness is not an acknowledgement of the folder prompt.
      // Older betas persisted initialized before rendering that prompt.
      const cfg = stored.initialized ? stored : { ...stored, rootDir: '', initialized: true };
      const needsGuide = !cfg.rootDir && !cfg.onboardingComplete;
      setConfig(cfg);
      void refreshPiRuntime();
      refreshIdentityConflictCount(cfg.rootDir);
      void backend.listTempFiles(cfg.rootDir).then(items => {
        if (!disposed) setTempFiles(items);
      }).catch(() => showToast('读取暂存文件失败'));
      try {
        const list = await backend.listCases(cfg.rootDir, count =>
          showToast(`有 ${count} 个目录未能加载，请检查访问权限或案件身份`)
        );
        if (disposed) return;
        setCases(list);
        if (list.length > 0) setActiveCaseId(list[0].id);
        else if (needsGuide) setNewCase({ firstLaunch: true });
      } catch (err) {
        if (disposed) return;
        if (needsGuide) setNewCase({ firstLaunch: true });
        throw err;
      }
    })().catch(err => showToast(`读取工作区失败（${String(err).slice(0, 72)}）`));
    return () => { disposed = true; };
  }, [refreshIdentityConflictCount, refreshPiRuntime, showToast]);

  // Listen to live background Markdown & OCR progress events (non-blocking)
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen<{
          kind: 'md' | 'ocr';
          caseId: string;
          current: number;
          total: number;
          fileName: string;
          done: boolean;
        }>('clearfolio://bg-progress', (ev) => {
          const p = ev.payload;
          if (p.done) {
            setBgProgress(prev => prev?.caseId === p.caseId ? null : prev);
          } else {
            setBgProgress({
              kind: p.kind,
              caseId: p.caseId,
              current: p.current,
              total: p.total,
              fileName: p.fileName,
            });
          }
        });
      } catch {
        // ignore
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Listen to native Tauri OS file/folder drag-and-drop anywhere on the window -> 3-way modal!
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        unlisten = await getCurrentWebview().onDragDropEvent(async (event) => {
          if (internalDragRef.current) {
            setWindowDragOver(false);
            return;
          }
          const payload = event.payload;
          if (payload.type === 'enter' || payload.type === 'over') {
            setWindowDragOver(true);
          } else if (payload.type === 'leave') {
            setWindowDragOver(false);
          } else if (payload.type === 'drop') {
            setWindowDragOver(false);
            if (payload.paths.length > 0) {
              const info = await backend.inspectDroppedPaths(payload.paths).catch(error => {
                showToast('未导入材料。' + String(error));
                return [];
              });
              if (info.length > 0) {
                setDroppedItems(info);
                setShowDropDecision(true);
              }
            }
          }
        });
      } catch {
        // ignore if not supported
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const ocrRunningRef = useRef<string | null>(null);
  const autoOcrPausedKeyRef = useRef<Map<string, string>>(new Map());
  const lastOcrRunByCaseRef = useRef<Map<string, OcrRunReport>>(new Map());
  const lastFocusSyncRef = useRef(0);
  const [aiExtractingMeta, setAiExtractingMeta] = useState(false);
  const autoExtractedCasesRef = useRef<Set<string>>(new Set());

  const allFilesRef = useRef<TreeNode[]>([]);
  allFilesOwnerCaseIdRef.current = tree.caseId;
  allFilesRef.current = allFiles;
  const activeCaseIdRef = useRef<string | null>(null);
  activeCaseIdRef.current = activeCase?.id ?? null;
  const pendingHit = useRef<{ caseId: string; relPath: string; paraIndex: number; page?: number; snippet?: string } | null>(null);
  const loadedUiCaseIdRef = useRef<string | null>(null);

  // Summary metadata belongs to the case, while an extracted secondary
  // profile belongs only to its originating proceeding.
  const manualCommits = useRef(new Map<string, Map<string, number>>());
  const profileTarget = useRef({ proceedings, activeProceeding, unsavedSeed });
  profileTarget.current = { proceedings, activeProceeding, unsavedSeed };
  const runAiCaseProfileExtraction = useCallback(
    async (target: CaseSummary, silent = false) => {
      const { proceedings: list, activeProceeding: origin, unsavedSeed: seed } = profileTarget.current;
      if (activeCaseIdRef.current !== target.id || !origin) return;
      if (!canSaveProceedings(target.id)) {
        if (!silent) showToast('程序记录读取异常，已保留原记录，暂停提炼');
        return;
      }
      const primary = origin.id === list[0].id;
      const revision = manualCommits.current.get(target.id);
      const originRevision = revision?.get(origin.id);
      // Serialize storage operations only. A slow model must not block edits.
      const finish = await withProfileCommit(target.id, async () => {
        if (activeCaseIdRef.current !== target.id ||
            profileChangedElsewhere(target.id, list, origin.id, seed)) {
          if (!silent) showToast('其他窗口已更改案件概况或当前案件已切换，已暂停提炼，请重新打开核对');
          return false;
        }
        const complete = beginProfileWrite(target, list, primary, 'ai');
        if (!complete && !silent) showToast('本机程序概况无法保存，已暂停提炼，请重试');
        return complete;
      }, showToast);
      if (!finish) return;
      let recover = false;
      setAiExtractingMeta(true);
      try {
        const result = await backend.extractCaseProfileAi(target.id, target.path, {
          secondary: !primary,
          stage: list.length > 1 ? origin.stage : '',
          boundFolderRel: origin.boundFolderRel,
        });
        const whenReceived = manualCommits.current.get(target.id);
        const applied = await withProfileCommit(target.id, async () => {
          const latest = manualCommits.current.get(target.id);
          // Do not replace a newer manual save receipt with an older result.
          const announce = !silent && latest === whenReceived && activeCaseIdRef.current === target.id;
          const summaryChanged = latest !== revision;
          if (latest?.get(origin.id) !== originRevision) {
            if (announce) showToast('已保留手工保存的概况，未应用较早的提炼结果');
            return true;
          }
          const updated = result.summary;
          if (updated.id !== target.id) throw new Error('案件标识已变化，未写入程序概况');
          if (!summaryChanged || primary) {
            setCases(prev => prev.map(c => {
              if (c.id !== updated.id) return c;
              return summaryChanged ? { ...updated, ...sharedEdits(target, c) } : updated;
            }));
          }
          const current = readProceedings(target.id);
          const next = mergeExtractedProfile(current, origin, result);
          if (!next) {
            if (announce) showToast('案件基础信息已更新，原程序已变更或不可读取，未更新程序概况');
          } else if (!persistProceedings(target.id, next)) {
            recover = primary;
            if (primary && activeCaseIdRef.current === target.id) setProceedings(next);
            showToast(primary ? '案件文件已更新，本机概况保存失败，下次打开时将重新同步' : '程序概况保存失败，请重试');
          } else if (announce) {
            showToast('已由 AI 自动提炼并更新案件概况');
          }
          return true;
        }, showToast);
        if (!applied) recover = primary;
      } catch (e) {
        if (!silent) showToast(String(e));
      } finally {
        finish(recover);
        setAiExtractingMeta(false);
      }
    },
    [showToast, persistProceedings]
  );

  const cancelLocalOcr = useCallback(async () => {
    if (!ocrRunningRef.current || ocrRunningRef.current !== activeCaseIdRef.current) return;
    try {
      await backend.cancelLocalOcrQueue();
      showToast('正在取消本机 OCR…');
    } catch (e) {
      showToast(String(e));
    }
  }, [showToast]);

  const runLocalOcrForCase = useCallback(
    async (
      target: CaseSummary,
      silent = false,
      mode: OcrQueueMode = 'pending'
    ) => {
      if (ocrRunningRef.current) {
        if (!silent) showToast('已有本机识别任务正在运行，请稍后再试');
        return;
      }
      const ocrRt = await backend.getOcrRuntimeStatus().catch(() => null);
      if (ocrRunningRef.current) return;
      if (!ocrRt?.available) {
        if (!silent) showToast('未检测到本机 PaddleOCR 环境（~/.local/paddleocr-venv）');
        return;
      }
      if (!silent) {
        autoOcrPausedKeyRef.current.delete(target.id);
      }
      ocrRunningRef.current = target.id;
      setOcrRunning(true);
      if (activeCaseIdRef.current === target.id) {
        setMdSyncStatus('本机离线 PaddleOCR 识别中…');
      }
      try {
        const sum = await backend.runLocalOcrQueue(target.id, target.path, mode);
        if (sum.lastOcrRun) {
          lastOcrRunByCaseRef.current.set(target.id, sum.lastOcrRun);
        }
        if (activeCaseIdRef.current === target.id) {
          setKnowledgeSummary(sum);
          setMdSyncStatus(formatMdSyncStatus(sum));
        }

        const report = sum.lastOcrRun;
        const fileSig = computeFileSignature(allFilesRef.current);
        if (
          sum.pendingOcrCount > 0 &&
          (!report ||
            report.cancelled ||
            report.outcome === 'failed' ||
            report.outcome === 'noop' ||
            report.succeededCount + (report.reusedCount ?? 0) === 0)
        ) {
          autoOcrPausedKeyRef.current.set(
            target.id,
            makeAutoOcrGuardKey(sum, fileSig)
          );
        } else if (sum.pendingOcrCount === 0) {
          autoOcrPausedKeyRef.current.delete(target.id);
        }

        if (!silent) {
          const fb = formatOcrRunFeedback(sum);
          showToast(fb.detail ? `${fb.headline}（${fb.detail}）` : fb.headline);
        }
      } catch (e) {
        const errMsg = String(e);
        const failReport: OcrRunReport = {
          mode,
          outcome: 'failed',
          targetedCount: 0,
          succeededCount: 0,
          reusedCount: 0,
          emptyCount: 0,
          failedCount: 1,
          cancelledCount: 0,
          skippedChangedCount: 0,
          remainingPendingCount: knowledgeSummary?.pendingOcrCount ?? 0,
          cancelled: false,
          reason: errMsg,
          finishedAt: new Date().toTimeString().slice(0, 8),
        };
        lastOcrRunByCaseRef.current.set(target.id, failReport);
        if (activeCaseIdRef.current === target.id) {
          setKnowledgeSummary((prev) =>
            prev && prev.caseId === target.id
              ? { ...prev, lastOcrRun: failReport }
              : prev
          );
          setMdSyncStatus('本机 OCR 执行异常（请查看明细）');
        }
        if (knowledgeSummary && knowledgeSummary.caseId === target.id) {
          autoOcrPausedKeyRef.current.set(
            target.id,
            makeAutoOcrGuardKey(
              knowledgeSummary,
              computeFileSignature(allFilesRef.current)
            )
          );
        }
        if (!silent) showToast(`本机 OCR 异常：${errMsg}`);
      } finally {
        ocrRunningRef.current = null;
        setOcrRunning(false);
      }
    },
    [
      knowledgeSummary,
      showToast,
    ]
  );

  const syncCaseMdIncremental = useCallback(
    async (target: CaseSummary, opts?: { notifyUpdated?: boolean; manual?: boolean }) => {
      if (activeCaseIdRef.current === target.id && !ocrRunningRef.current) {
        setMdSyncStatus('后台 Markdown 增量同步中…');
      }
      try {
        const rawSum = await backend.syncCaseMarkdownIndex(target.id, target.path);
        if (activeCaseIdRef.current !== target.id) {
          return;
        }
        const prevReport = lastOcrRunByCaseRef.current.get(target.id) ?? null;
        const stillNeedsNote =
          rawSum.pendingOcrCount > 0 ||
          (rawSum.emptyOcrCount ?? 0) > 0 ||
          (rawSum.failedOcrCount ?? 0) > 0;
        const sum: KnowledgeSummary =
          prevReport && stillNeedsNote
            ? { ...rawSum, lastOcrRun: prevReport }
            : rawSum;
        if (!stillNeedsNote) {
          lastOcrRunByCaseRef.current.delete(target.id);
          autoOcrPausedKeyRef.current.delete(target.id);
        }
        setKnowledgeSummary(sum);
        setMdSyncStatus(formatMdSyncStatus(sum));
        if (opts?.manual) showToast('已完成本案 Markdown 增量同步');
        if (opts?.notifyUpdated && (sum.updatedCount ?? 0) > 0) {
          showToast(`检测到文件更新，已自动增量同步 ${sum.updatedCount} 份 Markdown`);
        }
        // Automatically extract rich case overview via AI once per case when fields are still sparse
        const aiConfigured = analysisConfigured(config, config.aiEngine === 'pi_cli' && await refreshPiRuntime());
        if (activeCaseIdRef.current !== target.id) return;
        const profileIncomplete =
          !target.causeOfAction || !target.coreIssues || !target.caseNumber;
        if (
          config.autoAnalyzeCase === true &&
          sum.indexedCount > 0 &&
          aiConfigured &&
          profileIncomplete &&
          !autoExtractedCasesRef.current.has(target.id)
        ) {
          autoExtractedCasesRef.current.add(target.id);
          void runAiCaseProfileExtraction(target, true);
        }
        // Automatically trigger local offline PaddleOCR in background when enabled,
        // guarded against infinite retry loops when the exact same pending set failed or was cancelled.
        const guardKey = makeAutoOcrGuardKey(
          sum,
          computeFileSignature(allFilesRef.current)
        );
        const autoOcrPaused = autoOcrPausedKeyRef.current.get(target.id) === guardKey;
        if (
          isTauri() &&
          config.autoOcr &&
          sum.pendingOcrCount > 0 &&
          !ocrRunningRef.current &&
          !autoOcrPaused
        ) {
          void runLocalOcrForCase(target, true, 'pending');
        }
      } catch (err) {
        if (activeCaseIdRef.current === target.id) {
          setMdSyncStatus(`Markdown 同步异常（${String(err).slice(0, 64)}）`);
        }
        if (opts?.manual && activeCaseIdRef.current === target.id) {
          showToast(`Markdown 同步失败：${String(err).slice(0, 80)}`);
        } else if (opts?.notifyUpdated) {
          showToast(`后台 Markdown 同步失败：${String(err)}`);
        }
      }
    },
    [
      config.aiApiKey,
      config.aiBaseUrl,
      config.aiEngine,
      refreshPiRuntime,
      config.autoAnalyzeCase,
      config.autoOcr,
      runAiCaseProfileExtraction,
      runLocalOcrForCase,
      showToast,
    ]
  );

  // Updating the OCR summary changes the sync callback. Only case or storage
  // changes should start a sync here, never the result of the previous sync.
  syncMdFnRef.current = (target) => void syncCaseMdIncremental(target);
  useEffect(() => {
    if (!config.initialized || !activeCase || !config.autoSyncMd) return;
    syncMdFnRef.current?.(activeCase);
  }, [config.initialized, activeCase?.id, activeCase?.path, config.autoSyncMd, config.mdStorageMode]);

  // Auto-detect external file edits (e.g. modified in Microsoft Word / Finder) when window regains focus
  useEffect(() => {
    if (!config.initialized || !activeCase) return;
    const onFocus = () => {
      // The file watcher above owns directory reads on focus.
      if (config.aiEngine === 'pi_cli') void refreshPiRuntime();
      if (!config.autoSyncMd) return;
      const now = Date.now();
      if (now - lastFocusSyncRef.current < 5000) return;
      lastFocusSyncRef.current = now;
      void syncCaseMdIncremental(activeCase, { notifyUpdated: true });
      refreshIdentityConflictCount(config.rootDir);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [
    config.initialized,
    config.rootDir,
    activeCase,
    config.autoSyncMd,
    refreshActiveCaseTree,
    refreshIdentityConflictCount,
    syncCaseMdIncremental,
  ]);

  // Load case tree & restore Hot Exit state when activeCase changes
  useEffect(() => {
    // Immediately lock UI persistence, bump dedicated caseSwitchSeqRef (DECOUPLED from periodic refresh!), and clear old view
    loadedUiCaseIdRef.current = null;
    allFilesOwnerCaseIdRef.current = null;
    const mySwitchSeq = ++caseSwitchSeqRef.current;
    const myTreeSeq = ++treeRequestSeqRef.current;
    committedTree.current = null;
    pendingScan.current = null;
    failedScan.current = false;
    lastTreeSigRef.current = null;
    setTree({ caseId: null, nodes: [] });
    setOcrReviewModal({ open: false, initialRelPath: null });
    setTabs([]);
    setActiveTabPath(null);
    setRightTabs([]);
    setActiveRightTabPath(null);
    setFocusedGroup('left');
    setPiDraft('');
    setExpandedFolders(initialFolders);
    setCustomOrder([]);
    activeAiStreamIdRef.current = null;
    setStreamFailure(null);
    setStreamingAiText('');
    setPendingAiQuery(null);
    setPiLoading(false);
    setMineruDiff(null);
    if (pendingHit.current?.caseId !== activeCase?.id) pendingHit.current = null;
    setAiSessions([]);
    setActiveCaseSessionId(null);
    setActiveDocSessionIds({});
    setAiAttachedFiles([]);

    if (!activeCase) {
      return;
    }
    const targetCaseId = activeCase.id;
    const targetCasePath = activeCase.path;
    let cancelled = false;
    (async () => {
      const [nodes, savedSessions] = await Promise.all([
        backend.readCaseTree(targetCasePath).catch(err => {
          if (cancelled || caseSwitchSeqRef.current !== mySwitchSeq) return [];
          if (committedTree.current) return committedTree.current;
          // Keep restoration pending. Never save a blank workspace on a
          // temporarily unavailable volume. A successful refresh resumes it.
          failedScan.current = true;
          showToast(`本案目录读取失败，恢复后将重新加载（${String(err).slice(0, 48)}）`);
          return new Promise<TreeNode[]>(resolve => { waitingForTree.current = resolve; });
        }),
        backend.loadAiSessions(targetCaseId).catch((err) => {
          showToast(`读取历史会话异常：${String(err).slice(0, 60)}`);
          return [] as AiSession[];
        }),
      ]);
      // ONLY abort if the user actually switched to a different case (NEVER abort just because a 2.5s refresh ran!)
      if (cancelled || caseSwitchSeqRef.current !== mySwitchSeq || activeCaseIdRef.current !== targetCaseId) {
        return;
      }
      if (treeRequestSeqRef.current === myTreeSeq || committedTree.current === null) {
        lastTreeSigRef.current = treeSignature(nodes);
        commitTreeForCase(targetCaseId, nodes, false);
      }
      // Merge loaded sessions with any message sent on this case during slow initial load (#P0-6)
      setAiSessions((prev) => {
        if (prev.length === 0) return savedSessions;
        const merged = [...prev];
        for (const s of savedSessions) {
          if (!merged.some((m) => m.id === s.id)) {
            merged.push(s);
          }
        }
        return merged;
      });
      const latestCaseSess = savedSessions.find((s) => s.scope === 'case');
      setActiveCaseSessionId((cur) => cur || latestCaseSess?.id || null);
      const docMap: Record<string, string> = {};
      for (const s of savedSessions) {
        if (s.scope === 'doc' && s.docRelPath && !docMap[s.docRelPath]) {
          docMap[s.docRelPath] = s.id;
        }
      }
      setActiveDocSessionIds(docMap);

      const saved = await readingState.load(targetCaseId);
      if (cancelled || caseSwitchSeqRef.current !== mySwitchSeq || activeCaseIdRef.current !== targetCaseId) {
        return;
      }
      const allF = flattenFiles(committedTree.current ?? nodes);
      const fileByPath = new Map(allF.map((f) => [f.path, f]));
      setExpandedFolders(saved?.expandedFolders ?? initialFolders);
      setCustomOrder(saved?.customOrder ?? []);
      setPiDraft(readingState.restoredDraft(targetCaseId, saved));
      if (saved && (saved.tabs.length > 0 || saved.splitTabPath)) {
        // Only restore tabs that genuinely exist in this case's file tree, refreshing readonly from tree!
        const validTabs = saved.tabs
          .filter((t) => fileByPath.has(t.path))
          .map((t) => {
            const real = fileByPath.get(t.path)!;
            return { ...t, name: real.name, relPath: real.relPath, readonly: real.readonly };
          });
        if (validTabs.length > 0) {
          setTabs(validTabs);
          setActiveTabPath(
            validTabs.some((t) => t.path === saved.activeTabPath)
              ? saved.activeTabPath
              : validTabs[0].path
          );
        } else if (!saved.tabs.length && saved.splitTabPath && fileByPath.has(saved.splitTabPath)) {
          setFocusedGroup('right');
        } else if (allF[0]) {
          const first = allF[0];
          setTabs([
            {
              path: first.path,
              name: first.name,
              relPath: first.relPath,
              readonly: first.readonly,
              pinned: true,
            },
          ]);
          setActiveTabPath(first.path);
        }
        if (saved.splitTabPath && fileByPath.has(saved.splitTabPath)) {
          const sp = fileByPath.get(saved.splitTabPath)!;
          setRightTabs([
            {
              path: sp.path,
              name: sp.name,
              relPath: sp.relPath,
              readonly: sp.readonly,
              pinned: true,
            },
          ]);
          setActiveRightTabPath(sp.path);
        } else {
          setRightTabs([]);
          setActiveRightTabPath(null);
        }
      } else {
        const first = allF.find((f) => f.name.includes('采购框架协议')) || allF[0];
        if (first) {
          setTabs([
            {
              path: first.path,
              name: first.name,
              relPath: first.relPath,
              readonly: first.readonly,
              pinned: true,
            },
          ]);
          setActiveTabPath(first.path);
        } else {
          setTabs([]);
          setActiveTabPath(null);
        }
        setRightTabs([]);
        setActiveRightTabPath(null);
      }
      // Only unlock UI state persistence AFTER this case is completely loaded!
      if (!cancelled) {
        loadedUiCaseIdRef.current = targetCaseId;
        const hit = pendingHit.current;
        if (hit?.caseId === targetCaseId) {
          pendingHit.current = null;
          const found = allF.find(f => f.relPath === hit.relPath);
          if (found) {
            setTabs(prev => prev.some(t => t.path === found.path) ? prev : [...prev, {
              path: found.path, name: found.name, relPath: found.relPath, readonly: found.readonly, pinned: true
            }]);
            setActiveTabPath(found.path);
            setLocatedPara({path: found.path, index: hit.paraIndex, page: hit.page, snippet: hit.snippet, token: Date.now()});
          } else showToast('原文件已移动或不在本案目录中');
        }
      }
    })().catch(err => {
      if (!cancelled && activeCaseIdRef.current === targetCaseId) {
        showToast(`本案目录或阅卷状态读取失败（${String(err).slice(0, 56)}）`);
      }
    });
    return () => {
      cancelled = true;
      waitingForTree.current?.([]);
      waitingForTree.current = null;
      loadedUiCaseIdRef.current = null;
    };
  }, [activeCase?.id, activeCase?.path]);

  // Persist Hot Exit state per case (strictly locked until case load completes)
  useEffect(() => {
    if (!activeCase || loadedUiCaseIdRef.current !== activeCase.id) return;
    const caseIdToSave = activeCase.id;
    let pending = true;
    const flush = () => {
      if (!pending) return;
      pending = false;
      void readingState.save(caseIdToSave, {
        tabs, activeTabPath, splitTabPath:activeRightTabPath, expandedFolders, piDraft, customOrder,
      }, showToast);
    };
    const timer = window.setTimeout(flush, 300);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.clearTimeout(timer);
      // Flush the departing case only. Ordinary keystrokes stay debounced.
      if (activeCaseIdRef.current !== caseIdToSave || loadedUiCaseIdRef.current !== caseIdToSave) flush();
    };
  }, [activeCase, tabs, activeTabPath, activeRightTabPath, expandedFolders, piDraft, customOrder, readingState, showToast]);

  const leftPreview = useFilePreview(activeTabPath, allFiles, previewRevision, showToast);
  const rightPreview = useFilePreview(activeRightTabPath, allFiles, previewRevision, showToast);
  const remapOpenFiles = async (from: string, to: string | null, after?:TreeNode[]) => {
    if (!activeCase) return;
    const notesSaved = to && after
      ? await moveAnnotations(activeCase.id, from, to, flattenFiles(after))
      : true;
    let bindingsSaved = true;
    if (to) {
      bindingsSaved = await withProfileCommit(activeCase.id, async () => {
        const list = proceedingsForWrite(activeCase.id, unsavedSeed);
        if (!list) return false;
        const offset = activeCase.path.replace(/\/+$/, '').length + 1;
        const next = list.map(p => {
          if (!p.boundFolderRel) return p;
          const mapped = remapPath(p.boundFolderRel, from.slice(offset), to.slice(offset));
          return mapped && mapped !== p.boundFolderRel ? { ...p, boundFolderRel: mapped } : p;
        });
        return !next.some((p, i) => p !== list[i]) || persistProceedings(activeCase.id, next);
      }, showToast);
    }
    if (activeCaseIdRef.current !== activeCase.id) return bindingsSaved;
    const mapTabs = (list: typeof tabs) => remapTabs(list, activeCase.path, from, to);
    const mapPath = (path: string | null) => remapPath(path, from, to);
    const offset = activeCase.path.replace(/\/+$/, '').length + 1;
    const remapList = (paths: string[]) => Array.from(new Set(paths.flatMap(rel => {
      const next = remapPath(rel, from.slice(offset), to?.slice(offset) ?? null);
      return next ? [next] : [];
    })));
    setExpandedFolders(remapList);
    setCustomOrder(remapList);
    setTabs(mapTabs);
    setRightTabs(mapTabs);
    setActiveTabPath(path => mapPath(path) ?? (path ? mapTabs(tabs).at(-1)?.path ?? null : null));
    setActiveRightTabPath(path => mapPath(path) ?? (path ? mapTabs(rightTabs).at(-1)?.path ?? null : null));
    setLocatedPara(null);
    setAiAttachedFiles(prev => prev.filter(f => mapPath(f.path) === f.path));
    return notesSaved && bindingsSaved;
  };

  const closeSettings = async () => {
    if (!showSettings) return true;
    if (flushSettings.current && !(await flushSettings.current())) return false;
    setShowSettings(false);
    return true;
  };

  const completeOnboarding = async () => {
    const current = committedConfig.current;
    if (current.rootDir || current.onboardingComplete) return;
    const saved = await backend.saveConfig({ ...current, initialized: true, onboardingComplete: true });
    setConfig(saved);
  };

  const openLocalCase = async (folder: string, sources: string[] = []) => {
    if (!(await closeSettings())) throw new Error('请先保存设置，再打开案件');
    const linked = await backend.linkCaseFolder(committedConfig.current.rootDir, folder, sources);
    setCases(prev => [linked, ...prev.filter(c => c.id !== linked.id && c.path !== linked.path)]);
    setActiveCaseId(linked.id);
    setMode('reading');
    if (activeCase?.id === linked.id) void refreshActiveCaseTree();
    refreshIdentityConflictCount(config.rootDir);
    try {
      await completeOnboarding();
    } catch (err) {
      showToast('案件已打开，首次引导状态未能保存：' + String(err));
      return;
    }
    showToast(sources.length ? `已将材料归入「${linked.name}」` : `已打开案件「${linked.name}」`);
  };

  // Global macOS Keyboard Shortcuts
  const stillInConversation = useEffectEvent((origin: string) => {
    const rel = aiTab === 'doc' ? focusedTab?.relPath ?? null : null;
    const id = aiTab === 'doc' ? (rel ? activeDocSessionIds[rel] : null) : activeCaseSessionId;
    return JSON.stringify([activeCase?.id, aiTab, rel, id, conversationEpoch]) === origin;
  });
  const dispatchShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (newCase || e.defaultPrevented || isImeKey(e)) return;
    const splitShortcut = (e.metaKey || e.ctrlKey) && !e.altKey && mode === 'reading' &&
      !showSettings && !showToolkit && !showCmdPalette && !showCaseSearch &&
      (e.key === '\\' || e.key === '|' || e.code === 'Backslash');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      setShowCmdPalette((v) => !v);
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      setShowCaseSearch((v) => !v);
    } else if ((e.metaKey || e.ctrlKey) && e.key === '1') {
      e.preventDefault();
      setLeftOpen((v) => !v);
    } else if ((e.metaKey || e.ctrlKey) && e.key === '3') {
      e.preventDefault();
      setRightOpen((v) => !v);
    } else if (splitShortcut && e.shiftKey) {
      e.preventDefault();
      handleToggleFocusCompare();
    } else if (splitShortcut) {
      e.preventDefault();
      handleToggleSplit();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      setNewCase({});
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      setShowInbox(true);
    } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
      e.preventDefault();
      setShowSettings(true);
    } else if (e.key === 'Escape') {
      if (showCmdPalette) setShowCmdPalette(false);
      else if (mineruDiff && adoptingRef.current !== mineruDiff) setMineruDiff(null);
      else if (ocrReviewModal.open) return;
      else if (confirmDialog) setConfirmDialog(null);
      else if (inputDialog) setInputDialog(null);
      else if (deleteCaseTarget) setDeleteCaseTarget(null);
      else if (showCaseSearch) setShowCaseSearch(false);
      else if (showToolkit) setShowToolkit(false);
      else if (showKnowledge) setShowKnowledge(false);
      else if (showDropDecision) setShowDropDecision(false);
      else if (showInbox) setShowInbox(false);
      else if (showSettings) void closeSettings();
      else if (showPendingDrawer) setShowPendingDrawer(false);
      else return;
      e.preventDefault();
    }
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => dispatchShortcut(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const triggerSilentMd = (filename: string) => {
    setMdSyncStatus(`后台正在 Markdown 化：${filename}…`);
    window.setTimeout(() => setMdSyncStatus('后台 Markdown 已同步'), 1400);
  };

  const handleTrashCase = (target: CaseSummary) => {
    setShowCmdPalette(false);
    setDeleteCaseTarget(target);
  };

  const confirmDeleteCase = async (deleteLocal: boolean) => {
    if (!deleteCaseTarget) return;
    const target = deleteCaseTarget;
    try {
      const mode = await backend.trashCase(
        config.rootDir,
        target.path,
        deleteLocal
      );
      setCases((prev) => {
        const next = prev.filter((c) => c.id !== target.id);
        if (activeCaseId === target.id) {
          setActiveCaseId(next[0]?.id || null);
        }
        return next;
      });
      setDeleteCaseTarget(null);
      showToast(
        mode === 'hidden'
          ? `已从 Folion 移除「${target.name}」（本地文件夹已保留）`
          : mode === 'trash'
          ? `已将「${target.name}」移入废纸篓`
          : `已移除并删除本地文件夹「${target.name}」`
      );
    } catch (e) {
      showToast(String(e));
    }
  };

  const changeDraft = (text: string) => {
    if (activeCase && loadedUiCaseIdRef.current !== activeCase.id) readingState.editWhileLoading(activeCase.id, text);
    setPiDraft(text);
  };
  const appendQuote = (quote: string, source: string) => {
    changeDraft([piDraft, `请分析 ${source} 这段原文的证明作用与风险：「${quote}」`].filter(Boolean).join('\n'));
    setRightOpen(true);
  };
  const ownsPreview = (path: string) => activeCase && activeCaseIdRef.current === activeCase.id &&
    allFilesOwnerCaseIdRef.current === activeCase.id && allFilesRef.current.some(f => f.path === path);
  const previewActions = {
    caseId: activeCase?.id,
    annotations,
    save: (item: Omit<AnnotationItem, 'id' | 'createdAt'>) => {
      if (!activeCase || !ownsPreview(item.filePath)) {
        showToast('预览来源已变化，请重新打开原件');
        return;
      }
      const entry = {...item, id:crypto.randomUUID(), createdAt:new Date().toTimeString().slice(0,5)};
      updateAnnotations(activeCase.id, rows => [entry, ...rows], '已保存高亮标注');
    },
    ask: (path: string, quote: string, source: string) => {
      if (!ownsPreview(path)) return showToast('预览来源已变化，请重新打开原件');
      appendQuote(quote, source);
      showToast('已加入阅卷区助手草稿，尚未发送');
    },
  };

  return (
    <div
      className="relative flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-viewport)]"
      onDragOver={(e) => {
        if (isTauri() || internalDragRef.current) return;
        if (
          e.dataTransfer.types.includes('Files') &&
          !e.dataTransfer.types.includes('application/x-clearfolio-internal')
        ) {
          e.preventDefault();
          setWindowDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (isTauri() || internalDragRef.current) return;
        if (e.currentTarget === e.target) setWindowDragOver(false);
      }}
      onDrop={(e) => {
        if (isTauri() || internalDragRef.current) return;
        setWindowDragOver(false);
        if (e.dataTransfer.types.includes('application/x-clearfolio-internal')) return;
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length > 0) {
          e.preventDefault();
          setDroppedItems(
            files.map((f) => ({
              path: f.name,
              name: f.name,
              isDir: false,
              itemCount: 1,
            }))
          );
          setShowDropDecision(true);
        }
      }}
    >
      <PreviewActions.Provider value={previewActions}>
      {/* Global Drag-Over Translucent Drop Indicator */}
      {windowDragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--accent)]/12 backdrop-blur-[3px]">
          <div
            style={{ boxShadow: 'var(--shadow-modal)' }}
            className="rounded-[16px] border-2 border-dashed border-[var(--accent)] bg-[var(--bg-overlay)] px-10 py-7 text-center"
          >
            <div className="text-[16px] font-semibold text-[var(--accent)]">
              松手以导入文件或文件夹
            </div>
            <div className="mt-1.5 text-[12.5px] text-[var(--text-secondary)]">
              将弹出三选一：设为新案件 · 归入已有案件 · 暂存临时区
            </div>
          </div>
        </div>
      )}
      {/* Unified 46px macOS Toolbar */}
      <AppTitleBar
        theme={config.theme}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        mode={mode}
        showSettings={showSettings}
        activeCase={activeCase}
        proceedings={proceedings}
        activeProceeding={activeProceeding}
        hearingRecording={hearingRecording}
        inboxCount={inboxItems.length}
        onToggleLeft={() => setLeftOpen((v) => !v)}
        onToggleRight={() => setRightOpen((v) => !v)}
        onOpenCmdPalette={() => setShowCmdPalette(true)}
        onSelectProceeding={(proceedingId) => {
          setActiveProceedingId(proceedingId);
          if (activeCase) {
            try {
              localStorage.setItem(`clearfolio_active_proc_${activeCase.id}`, proceedingId);
            } catch {
              // ignore
            }
          }
        }}
        onSwitchMode={async (nextMode) => {
          if (!(await closeSettings())) return;
          setMode(nextMode);
        }}
        onOpenCaseSearch={() => setShowCaseSearch(true)}
        onOpenToolkit={() => setShowToolkit(true)}
        onOpenInbox={() => setShowInbox(true)}
        onOpenNewCase={() => setNewCase({})}
        onToggleSettings={() => {
          if (showSettings) {
            void closeSettings();
          } else {
            openSettings('ai');
          }
        }}
      />

      {/* Main Content: Dedicated Settings View OR Reading Workspace OR Hearing Cockpit */}
      {showSettings ? (
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center text-[12.5px] text-[var(--text-tertiary)]">
              正在加载设置…
            </div>
          }
        >
        <SettingsView
          liveStatus={liveStatus}
          onSwitchLocal={() => localSwitch.current?.()}
          flushRef={flushSettings}
          config={config}
          initialTab={settingsTab}
          activeCase={activeCase}
          knowledgeSummary={knowledgeSummary}
          piRuntime={piRuntime}
          ocrRunning={ocrRunning && ocrRunningRef.current === activeCase?.id}
          onClose={() => void closeSettings()}
          onSave={async (next, silent) => {
            const storageChanged = next.mdStorageMode !== config.mdStorageMode;
            const rootChanged = next.rootDir !== config.rootDir;
            const saved = await backend.saveConfig(next);
            setConfig(saved);
            if (!silent) showToast('设置已保存并立即生效');
            if (rootChanged && saved.initialized) {
              refreshIdentityConflictCount(saved.rootDir);
            }
            if (storageChanged && activeCase) {
              void syncCaseMdIncremental(activeCase);
            }
          }}
          onSyncNow={async () => {
            if (!activeCase) return;
            await syncCaseMdIncremental(activeCase, { manual: true });
          }}
          onRunOcrNow={async (mode) => {
            if (!activeCase) return;
            await runLocalOcrForCase(activeCase, false, mode ?? 'pending');
          }}
          onCancelOcr={() => void cancelLocalOcr()}
          onCasesChanged={async () => {
            const list = await backend.listCases(config.rootDir);
            setCases(list);
            if (list.length > 0 && !list.some((c) => c.id === activeCaseId)) {
              setActiveCaseId(list[0].id);
            }
            refreshIdentityConflictCount(config.rootDir);
          }}
          onIdentityAuditReport={handleIdentityAuditReport}
          onNotify={showToast}
        />
        </Suspense>
      ) : mode === 'reading' ? (
        <main className="flex min-h-0 flex-1 overflow-hidden bg-[var(--shell-frame)]">
          {leftOpen && (
            <>
              <aside
                style={{ width: `${leftWidth}px` }}
                className="shrink-0 overflow-hidden border-r border-[var(--hairline)] bg-[var(--bg-sidebar)] backdrop-blur-xl"
              >
                <FileTree
                  activeCase={activeCase}
                  proceedings={proceedings}
                  activeProceeding={activeProceeding}
                  onSelectProceeding={(id) => {
                    setActiveProceedingId(id);
                    if (activeCase) {
                      try {
                        localStorage.setItem(`clearfolio_active_proc_${activeCase.id}`, id);
                      } catch {
                        // ignore
                      }
                    }
                  }}
                  onAddProceeding={async (proc) => {
                    if (!activeCase) return false;
                    return withProfileCommit(activeCase.id, async () => {
                      if (activeCaseIdRef.current !== activeCase.id) return false;
                      const list = proceedingsForWrite(activeCase.id, unsavedSeed);
                      const created = { ...proc, id: 'proc-' + crypto.randomUUID() };
                      if (!list || !persistProceedings(activeCase.id, [...list, created], created.id)) {
                        showToast('新增程序未能保存，请检查本机存储后重试');
                        return false;
                      }
                      showToast(`已新增「${created.stage}」程序（${created.role}）`);
                      return true;
                    }, showToast);
                  }}
                  onDeleteProceeding={(id) => {
                    if (!activeCase || proceedings.length <= 1) return;
                    void withProfileCommit(activeCase.id, async () => {
                      if (activeCaseIdRef.current !== activeCase.id) return false;
                      const list = proceedingsForWrite(activeCase.id);
                      if (!list || list.length <= 1 || profileChangedElsewhere(activeCase.id, proceedings, id)) {
                        showToast('其他窗口已更改程序或记录不可用，未移除，请重新打开核对');
                        return false;
                      }
                      const next = list.filter(p => p.id !== id);
                      if (!persistProceedings(activeCase.id, next, next[0].id)) {
                        showToast('移除程序未能保存，已保留原记录');
                        return false;
                      }
                      showToast(`已移除「${list.find(p => p.id === id)?.stage || '该'}」程序`);
                      return true;
                    }, showToast);
                  }}
                  nodes={treeNodes}
                  activePath={focusedTab?.path ?? null}
                  expandedFolders={expandedFolders}
                  customOrder={customOrder}
                  onToggleFolder={(rel) =>
                    setExpandedFolders((prev) =>
                      prev.includes(rel)
                        ? prev.filter((x) => x !== rel)
                        : [...prev, rel]
                    )
                  }
                  onOpenFile={handleOpenFile}
                  onSplitFile={handleOpenFileInRight}
                  onPopoutFile={(node) =>
                    void handlePopoutTab({
                      path: node.path,
                      name: node.name,
                      relPath: node.relPath,
                      readonly: node.readonly,
                      pinned: true,
                    })
                  }
                  onDropFileToAi={handleAttachFileToAi}
                  onInternalDragChange={setInternalDragActive}
                  onReorderItem={(dragRel, targetRel, pos) => {
                    setCustomOrder((prev) => {
                      const collectRels = (list: TreeNode[]): string[] =>
                        list.flatMap((n) =>
                          n.kind === 'folder'
                            ? [n.relPath, ...collectRels(n.children)]
                            : [n.relPath]
                        );
                      const base = Array.from(
                        new Set([...prev, ...collectRels(treeNodes)])
                      );
                      const without = base.filter((x) => x !== dragRel);
                      const idx = without.indexOf(targetRel);
                      if (idx === -1) return without;
                      without.splice(pos === 'before' ? idx : idx + 1, 0, dragRel);
                      return without;
                    });
                    showToast('已调整排序');
                  }}
                  onCreateFolder={(parentRelPath) => {
                    if (!activeCase) return;
                    setInputDialog({
                      title: '新建文件夹',
                      label: parentRelPath
                        ? `在「${parentRelPath}」下新建子文件夹：`
                        : '在案件根目录新建文件夹：',
                      initialValue: '',
                      placeholder: '例如：补充证据 / 庭审材料',
                      confirmLabel: '新建文件夹',
                      onConfirm: async (folderName) => {
                        try {
                          await backend.createCaseFolder(
                            activeCase.path,
                            parentRelPath,
                            folderName
                          );
                          commitTreeForCase(activeCase.id, await backend.readCaseTree(activeCase.path));
                          if (parentRelPath) {
                            setExpandedFolders((prev) =>
                              prev.includes(parentRelPath)
                                ? prev
                                : [...prev, parentRelPath]
                            );
                          }
                          showToast(`已新建文件夹「${folderName}」`);
                        } catch (e) {
                          showToast(String(e));
                        }
                      },
                    });
                  }}
                  onRenameItem={(node) => {
                    if (!activeCase) return;
                    setInputDialog({
                      title: node.kind === 'folder' ? '重命名文件夹' : '重命名文件',
                      label: '输入新名称：',
                      initialValue: node.name,
                      placeholder: node.name,
                      confirmLabel: '保存新名称',
                      onConfirm: async (nextName) => {
                        try {
                          const from = node.path;
                          const newPath = await backend.renameFile(
                            activeCase.path,
                            node.path,
                            nextName
                          );
                          const nodes = await backend.readCaseTree(activeCase.path);
                          const saved = await remapOpenFiles(from, from.slice(0, from.lastIndexOf('/')) + newPath.slice(newPath.lastIndexOf('/')), nodes);
                          commitTreeForCase(activeCase.id, nodes);
                          if (config.autoSyncMd) void syncCaseMdIncremental(activeCase);
                          showToast(saved ? `已重命名为「${nextName}」` : '重命名成功，批注或程序目录关联未保存，请刷新核对');
                        } catch (e) {
                          showToast(String(e));
                        }
                      },
                    });
                  }}
                  onMoveFile={async (node, targetFolderPath, targetFolderName) => {
                    if (!activeCase) return;
                    try {
                      const from = node.path;
                      const newPath = await backend.moveFile(
                        activeCase.path,
                        node.path,
                        targetFolderPath
                      );
                      const nodes = await backend.readCaseTree(activeCase.path);
                      const saved = await remapOpenFiles(from, targetFolderPath + newPath.slice(newPath.lastIndexOf('/')), nodes);
                      commitTreeForCase(activeCase.id, nodes);
                      if (config.autoSyncMd) void syncCaseMdIncremental(activeCase);
                      showToast(saved ? `已移动「${node.name}」至「${targetFolderName}」` : '移动成功，批注或程序目录关联未保存，请刷新核对');
                    } catch (e) {
                      showToast(String(e));
                    }
                  }}
                  onTrashItem={(node) => {
                    if (!activeCase) return;
                    setConfirmDialog({
                      title: `移入废纸篓`,
                      message: `确定将${node.kind === 'folder' ? '文件夹' : '文件'}「${node.name}」移入废纸篓吗？`,
                      confirmLabel: '移入废纸篓',
                      danger: true,
                      onConfirm: async () => {
                        try {
                          await backend.trashCaseItem(activeCase.path, node.path);
                          await remapOpenFiles(node.path, null);
                          commitTreeForCase(activeCase.id, await backend.readCaseTree(activeCase.path));
                          if (config.autoSyncMd) void syncCaseMdIncremental(activeCase);
                          showToast(`已移除：「${node.name}」`);
                        } catch (e) {
                          showToast(String(e));
                        }
                      },
                    });
                  }}
                  onTrashCase={() => {
                    if (activeCase) handleTrashCase(activeCase);
                  }}
                  onOpenSystem={async node => {
                    try { await backend.openWithSystemApp(node.path); }
                    catch (e) { showToast(String(e)); }
                  }}
                  onRevealFinder={async (node) => {
                    try {
                      await backend.revealInFinder(node.path);
                      showToast(
                        isTauri()
                          ? '已在 Finder 中定位'
                          : `本地路径：${node.path}`
                      );
                    } catch (e) {
                      showToast(String(e));
                    }
                  }}
                  onCopyCitation={(node) => {
                    const text = `《${node.name}》`;
                    void copyText(text, showToast, `已复制出处：${text}`);
                  }}
                  onRefineWithMineru={async (node) => {
                    if (!activeCase) return;
                    const sequence = ++refinementSeq.current;
                    const visit = caseSwitchSeqRef.current;
                    const current = () => sequence === refinementSeq.current &&
                      visit === caseSwitchSeqRef.current && activeCaseIdRef.current === activeCase.id;
                    showToast(`正在调用本机 MinerU 精修《${node.name}》（后台离线执行）…`);
                    try {
                      const res = await backend.runMineruRefineFile(
                        activeCase.path,
                        node.relPath
                      );
                      if (!current()) return;
                      if (res.ok) {
                        if (!res.reviewVersion || !res.mineruText.trim()) {
                          showToast('分稿内容或版本缺失，请重新精修');
                          return;
                        }
                        setMineruDiff({
                          reviewVersion: res.reviewVersion,
                          caseId: activeCase.id,
                          relPath: node.relPath,
                          fileName: node.name,
                          existingText: res.existingText || '（原底稿为空或尚未识别）',
                          mineruText: res.mineruText || '',
                          charCount: res.charCount,
                        });
                      } else {
                        showToast(res.message);
                      }
                    } catch (e) {
                      if (current()) showToast(String(e));
                    }
                  }}
                  aiExtractingMeta={aiExtractingMeta}
                  onAiRefreshCaseMeta={() => {
                    if (activeCase) void runAiCaseProfileExtraction(activeCase, false);
                  }}
                  onUpdateCaseMeta={async (meta, original) => {
                    if (!activeCase || !activeProceeding) return false;
                    return withProfileCommit(activeCase.id, async () => {
                      if (!canSaveProceedings(activeCase.id)) {
                        showToast('程序记录读取异常，已保留原记录，未保存更改');
                        return false;
                      }
                      // A native write may already have succeeded while the local
                      // write failed. Settle its journal before comparing edits or
                      // replacing it, including a retry that changes no fields.
                      const recovered = recoverProfile(activeCase);
                      if (recovered && !recovered.saved) {
                        showToast('本机程序概况保存失败，已保留上次更改，请重试');
                        return false;
                      }
                      const current = recovered?.list ?? profileTarget.current.proceedings;
                      if (activeCaseIdRef.current !== activeCase.id ||
                        profileChangedElsewhere(activeCase.id, current, activeProceeding.id, unsavedSeed)) {
                        showToast('其他窗口已更改案件概况或当前案件已切换，未覆盖，请保留输入并重新打开核对');
                        return false;
                      }
                      const index = current.findIndex(p => p.id === activeProceeding.id);
                      if (index < 0) {
                        showToast('程序已移除，未更新案件信息');
                        return false;
                      }
                      const primary = index === 0;
                      const next = current.map(p => p.id !== activeProceeding.id ? p : {
                        ...p,
                        stage: meta.stage || p.stage,
                        role: meta.role || p.role,
                        caseNumber: meta.caseNumber,
                        court: meta.court,
                        coreIssues: meta.coreIssues,
                        nextMilestone: meta.nextMilestone,
                        boundFolderRel: meta.boundFolderRel || undefined,
                      });
                      if (onlyBindingChanged(activeCase, current[index], next[index], meta)) {
                        const stored = readProceedings(activeCase.id);
                        const local = stored.length ? applyProceedingEdit(activeCase.id, next[index], current[index]) : next;
                        const saved = !!local && persistProceedings(activeCase.id, local);
                        showToast(saved ? '已更新程序目录' : '程序目录保存失败，请重试');
                        return saved;
                      }
                      const finish = beginProfileWrite(activeCase, current, primary, 'manual', next[index], meta);
                      if (!finish) {
                        showToast('程序概况保存失败，未修改案件文件，请重试');
                        return false;
                      }
                      let recover = false;
                      try {
                        const sharedPatch = primary ? undefined : sharedEdits(original, meta);
                        const updated = await backend.updateCaseMetadata({
                          casePath: activeCase.path, ...meta, sharedPatch,
                        });
                        setCases(prev => prev.map(c => {
                          if (c.id !== activeCase.id) return c;
                          if (!sharedPatch) return updated;
                          return { ...c, ...sharedPatch };
                        }));
                        const commits = new Map(manualCommits.current.get(activeCase.id));
                        commits.set(activeProceeding.id, (commits.get(activeProceeding.id) ?? 0) + 1);
                        manualCommits.current.set(activeCase.id, commits);
                        const merged = applyProceedingEdit(activeCase.id, next[index], current[index], primary ? updated : undefined);
                        if (!merged || !persistProceedings(activeCase.id, merged)) {
                          recover = primary;
                          if (primary && merged && activeCaseIdRef.current === activeCase.id) setProceedings(merged);
                          showToast('案件文件已更新，本机程序概况保存失败，请重试');
                          return false;
                        }
                        showToast(`已更新「${meta.stage || activeProceeding?.stage || '当前'}」程序概况`);
                        return true;
                      } catch (e) {
                        showToast(String(e));
                        return false;
                      } finally {
                        finish(recover);
                      }
                    }, showToast);
                  }}
                />
              </aside>
              <div
                onPointerDown={(e) => startDragSplitter(e, 'left')}
                className="z-20 -mx-[2px] w-[5px] shrink-0 cursor-col-resize hover:bg-[var(--accent)]/40"
              />
            </>
          )}

          <section className="min-w-[400px] flex-1 overflow-hidden p-1.5">
            <DocumentPane
              redlineAuthor={config.redlineAuthor?.trim() || '律师'}
              caseId={activeCase?.id || null}
              caseName={activeCase?.name || ''}
              casePath={activeCase?.path || ''}
              caseNumber={selectedCase?.caseNumber || ''}
              selfCaseNumbers={selfCaseNumbers}
              ourRole={activeProceeding?.role || activeCase?.role || ''}
              ourParty={activeCase?.ourParty || ''}
              opposingParty={activeCase?.opposingParty || ''}
              tabs={tabs}
              activeTabPath={activeTabPath}
              rightTabs={rightTabs}
              activeRightTabPath={activeRightTabPath}
              focusedGroup={focusedGroup}
              focusCompareMode={focusCompareMode}
              activePreview={leftPreview}
              splitPreview={rightPreview}
              onRedlineSaved={async (path, identity) => {
                if (!activeCase) return;
                await wordSaved(path, identity);
                if (activeCaseIdRef.current !== activeCase.id) return;
                setPreviewRevision(n => n + 1);
                void refreshActiveCaseTree();
                if (config.autoSyncMd) void syncCaseMdIncremental(activeCase);
              }}
              annotations={annotations}
              locatedPara={locatedPara}
              onFocusGroup={setFocusedGroup}
              onSelectTab={(p) => {
                setFocusedGroup('left');
                setActiveTabPath(p);
              }}
              onPinTab={(p) =>
                setTabs((prev) =>
                  prev.map((t) => (t.path === p ? { ...t, pinned: true } : t))
                )
              }
              onCloseTab={handleCloseTab}
              onSelectRightTab={(p) => {
                setFocusedGroup('right');
                setActiveRightTabPath(p);
              }}
              onCloseRightTab={handleCloseRightTab}
              onMoveTabToRight={(tab) => {
                openTabInRightGroup(tab);
                showToast(`已将「${tab.name}」送入右侧对照区`);
              }}
              onMoveTabToLeft={(tab) => {
                setTabs((prev) =>
                  prev.some((t) => t.path === tab.path)
                    ? prev
                    : [...prev, { ...tab, pinned: true }]
                );
                handleCloseRightTab(tab.path);
                setActiveTabPath(tab.path);
                setFocusedGroup('left');
                showToast(`已将「${tab.name}」移至左侧主区`);
              }}
              onToggleSplit={handleToggleSplit}
              onToggleFocusCompare={handleToggleFocusCompare}
              onCloseSplit={() => {
                setRightTabs([]);
                setActiveRightTabPath(null);
                setFocusedGroup('left');
              }}
              onPopoutTab={(tab) => void handlePopoutTab(tab)}
              onAddAnnotation={(a) => {
                if (!activeCase) return;
                const originCaseId = activeCase.id;
                const newAnno: AnnotationItem = {
                  ...a,
                  id: `anno-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  createdAt: new Date().toTimeString().slice(0, 5),
                };
                if (a.filePath === activeTabPath) {
                  setTabs((prev) =>
                    prev.map((t) =>
                      t.path === activeTabPath ? { ...t, pinned: true } : t
                    )
                  );
                }
                updateAnnotations(originCaseId, rows => [newAnno, ...rows], '已保存高亮标注');
              }}
              onExportAnnotatedPdf={async (filePath, docAnnos, previewDigest) => {
                if (!activeCase) return;
                try {
                  const res = await backend.exportAnnotatedPdf({
                    casePath: activeCase.path,
                    sourcePath: filePath,
                    annotations: docAnnos,
                    previewDigest,
                  });
                  commitTreeForCase(activeCase.id, await backend.readCaseTree(activeCase.path));
                  showToast(
                    `已导出带批注 PDF（写入 ${res.writtenCount} 处）：${res.outputRelPath}`
                  );
                } catch (e) {
                  showToast(`导出批注版失败：${String(e)}`);
                }
              }}
              onDeleteAnnotation={(id) => {
                if (!activeCase) return;
                const originCaseId = activeCase.id;
                updateAnnotations(originCaseId, rows => rows.filter(row => row.id !== id), '已删除该条阅卷摘录');
              }}
              onAskPiWithQuote={(quote, sourceLabel) => {
                setAiTab('doc');
                appendQuote(quote, sourceLabel);
              }}
              onCopyWithCitation={(text, sourceLabel) => {
                const full = `“${text}”（${sourceLabel}）`;
                void copyText(full, showToast, `已带出处复制：${sourceLabel}`);
              }}
              onClearLocation={() => setLocatedPara(null)}
              onLocatePara={(path, index, page) => {
                const target = allFiles.find((f) => f.path === path);
                if (target) {
                  handleOpenFile(target, true);
                } else {
                  setActiveTabPath(path);
                }
                setLocatedPara({ path, index, page, token: Date.now() });
              }}
              onToast={showToast}
            />
          </section>

          {rightOpen && (
            <>
              <div
                onPointerDown={(e) => startDragSplitter(e, 'right')}
                className="z-20 -mx-[2px] w-[5px] shrink-0 cursor-col-resize hover:bg-[var(--accent)]/40"
              />
              <aside
                style={{ width: `${rightWidth}px` }}
                className="shrink-0 overflow-hidden border-l border-[var(--hairline)]"
              >
                {(() => {
                  const activeTabObj = focusedTab;
                  const activeDocRel = activeTabObj?.relPath || null;
                  const activeDocName = activeTabObj?.name || null;
                  const currentSession =
                    aiTab === 'doc'
                      ? activeDocRel && activeDocSessionIds[activeDocRel]
                        ? aiSessions.find((s) => s.id === activeDocSessionIds[activeDocRel]) || null
                        : null
                      : activeCaseSessionId
                      ? aiSessions.find((s) => s.id === activeCaseSessionId) || null
                      : null;

                  const conversation = JSON.stringify([activeCase?.id, aiTab, aiTab === 'doc' ? activeDocRel : null, currentSession?.id, conversationEpoch]);
                  const ownsStream = conversation === aiStreamContext;
                  return (
                    <PiPanel
                      activeTab={aiTab}
                      onTabChange={setAiTab}
                      sessions={aiSessions}
                      activeSession={currentSession}
                      deletingSessionIds={
                        activeCase
                          ? deletingSessionKeys
                              .filter((k) => k.startsWith(`${activeCase.id}::`))
                              .map((k) => k.slice(activeCase.id.length + 2))
                          : []
                      }
                      activeDocName={activeDocName}
                      activeDocRelPath={activeDocRel}
                      caseFiles={allFiles}
                      attachedFiles={aiAttachedFiles}
                      onAttachFile={handleAttachFileToAi}
                      onRemoveAttachedFile={(rel) =>
                        setAiAttachedFiles((prev) => prev.filter((x) => x.relPath !== rel))
                      }
                      draft={piDraft}
                      pendingQuery={ownsStream ? pendingAiQuery : null}
                      loading={piLoading}
                      streamingText={ownsStream ? streamingAiText : ''}
                      streamFailure={ownsStream ? streamFailure : null}
                      config={config}
                      runtimeStatus={piRuntime}
                      knowledgeSummary={knowledgeSummary}
                      ocrRunning={ocrRunning && ocrRunningRef.current === activeCase?.id}
                      bgProgress={bgProgress?.caseId === activeCase?.id ? bgProgress : null}
                      onOpenAiSettings={() => openSettings('ai')}
                      onQuickUpdateConfig={async (nextCfg) => {
                        const saved = await backend.saveConfig(nextCfg);
                        setConfig(saved);
                        showToast(
                          saved.aiEngine === 'offline'
                            ? '已切换为纯离线模式'
                            : `已切换模型：${saved.aiModel}（上下文 ${Math.round(
                                (saved.contextBudgetChars || 120000) / 10000
                              )} 万字）`
                        );
                      }}
                      onRunOcrNow={(mode) => {
                        if (activeCase) void runLocalOcrForCase(activeCase, false, mode ?? 'pending');
                      }}
                      onCancelOcr={() => void cancelLocalOcr()}
                      onOpenKnowledge={() => setShowKnowledge(true)}
                      onOpenOcrReview={() =>
                        setOcrReviewModal({ open: true, initialRelPath: null })
                      }
                      onNewChat={(scope) => {
                        setConversationEpoch(n => n + 1);
                        if (scope === 'doc') {
                          setAiTab('doc');
                          if (activeDocRel) {
                            setActiveDocSessionIds((prev) => {
                              const next = { ...prev };
                              delete next[activeDocRel];
                              return next;
                            });
                          }
                          showToast('已开启新的单文档对话');
                        } else {
                          setAiTab('case');
                          setActiveCaseSessionId(null);
                          showToast('已开启新的全案对话');
                        }
                      }}
                      onSelectSession={(sess) => {
                        if (
                          activeCase &&
                          deletingSessionKeysRef.current.has(`${activeCase.id}::${sess.id}`)
                        ) {
                          return;
                        }
                        if (sess.scope === 'doc') {
                          if (sess.docRelPath) {
                            const target = allFiles.find((f) => f.relPath === sess.docRelPath);
                            if (target) handleOpenFile(target, true);
                            setActiveDocSessionIds((prev) => ({
                              ...prev,
                              [sess.docRelPath!]: sess.id,
                            }));
                          }
                          setAiTab('doc');
                        } else {
                          setActiveCaseSessionId(sess.id);
                          setAiTab('case');
                        }
                      }}
                      onDeleteSession={(sessionId) => {
                        if (!activeCase) return;
                        const targetCaseId = activeCase.id;
                        const delKey = `${targetCaseId}::${sessionId}`;
                        if (deletingSessionKeysRef.current.has(delKey)) return;
                        // Immediately lock this session against reopening or sending while delete is in-flight (#P0-6)
                        deletingSessionKeysRef.current.add(delKey);
                        setDeletingSessionKeys((prev) =>
                          prev.includes(delKey) ? prev : [...prev, delKey]
                        );
                        // Route deletion through the SAME per-case serialized queue; only confirm deletion & keep tombstone AFTER disk write succeeds!
                        const prevQ = aiSaveQueueRef.current.get(targetCaseId) || Promise.resolve();
                        const delTask = prevQ
                          .catch(() => {})
                          .then(() => withHistoryLock(targetCaseId, async () => {
                            const latestDisk = await backend.loadAiSessions(targetCaseId);
                            const nextDisk = latestDisk.filter((s) => s.id !== sessionId);
                            await backend.saveAiSessions(targetCaseId, nextDisk);
                            deletedSessionKeysRef.current.add(delKey);
                            deletingSessionKeysRef.current.delete(delKey);
                            setDeletingSessionKeys((prev) => prev.filter((k) => k !== delKey));
                            if (activeCaseIdRef.current === targetCaseId) {
                              setAiSessions(nextDisk);
                              // Functional update so switching to another session before delete finishes is NEVER clobbered!
                              setActiveCaseSessionId((cur) => (cur === sessionId ? null : cur));
                              setActiveDocSessionIds((prev) => {
                                const next = { ...prev };
                                for (const k of Object.keys(next)) {
                                  if (next[k] === sessionId) delete next[k];
                                }
                                return next;
                              });
                            }
                            showToast('已删除该历史对话');
                          })).catch(err => {
                            // Rollback: restore entry & do NOT mark deleted if save failed!
                            deletingSessionKeysRef.current.delete(delKey);
                            setDeletingSessionKeys((prev) => prev.filter((k) => k !== delKey));
                            deletedSessionKeysRef.current.delete(delKey);
                            showToast(`删除历史对话失败，原记录已保留：${String(err).slice(0, 48)}`);
                          });
                        aiSaveQueueRef.current.set(targetCaseId, delTask);
                      }}
                      onDraftChange={changeDraft}
                      onSend={async (query, scope, typedDraft) => {
                        if (!activeCase) return;
                        const originCaseId = activeCase.id;
                        const originCasePath = activeCase.path;
                        const originSessionId = currentSession?.id;
                        // Hard guard (#P0-6): refuse sending to a session whose deletion is in-flight or completed!
                        if (
                          originSessionId &&
                          (deletingSessionKeysRef.current.has(`${originCaseId}::${originSessionId}`) ||
                            deletedSessionKeysRef.current.has(`${originCaseId}::${originSessionId}`))
                        ) {
                          showToast('当前会话正在删除中，请新建对话或切换至其他会话后再提问');
                          return;
                        }
                        if (typedDraft !== undefined) changeDraft('');
                        setAiStreamContext(conversation);
                        setPiLoading(true);
                        setStreamingAiText('');
                        setStreamFailure(null);
                        const streamId = crypto.randomUUID();
                        activeAiStreamIdRef.current = streamId;
                        let receiving = true;
                        try {
                          const priorEntries = currentSession?.entries ?? [];
                          const mentionedRels = aiAttachedFiles.map((f) => f.relPath);
                          const displayQuery =
                            aiAttachedFiles.length > 0
                              ? `${aiAttachedFiles.map((f) => `@${f.name}`).join(' ')} ${query}`
                              : query;
                          setPendingAiQuery(displayQuery);
                          setAiAttachedFiles([]);
                          const procContextPrefix = activeProceeding
                            ? `【当前办理程序：${activeProceeding.stage}｜我方地位：${activeProceeding.role}${
                                activeProceeding.caseNumber
                                  ? `｜本程序案号：${activeProceeding.caseNumber}`
                                  : ''
                              }${activeProceeding.court ? `｜审理机构：${activeProceeding.court}` : ''}】\n`
                            : '';
                          const res = await backend.runPiQuery({
                            selfCaseNumbers,
                            caseId: originCaseId,
                            casePath: originCasePath,
                            query,
                            contextPrefix: procContextPrefix,
                            scope,
                            activeRelPath: activeDocRel,
                            mentionedRelPaths: mentionedRels,
                            allowPiCli: config.aiEngine === 'pi_cli',
                            streamId,
                            onDelta: delta => {
                              if (receiving && activeAiStreamIdRef.current === streamId &&
                                  activeCaseIdRef.current === originCaseId) {
                                setStreamingAiText(prev => prev + delta);
                              }
                            },
                            priorTurns: priorEntries
                              .filter((e) => !e.needsConfig)
                              .slice(-6)
                              .map((e) => `律师：${e.query}\n助手：${e.verifiedText.slice(0, 300)}`),
                          });
                          receiving = false;
                          const reqEntryId = `ai-${Date.now()}-${++aiEntrySeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
                          const newEntry: PiEntry = {
                            id: reqEntryId,
                            query: displayQuery,
                            ...res,
                          };
                          if (res.generatedFile) {
                            backend
                              .readCaseTree(originCasePath)
                              .then((nodes) => commitTreeForCase(originCaseId, nodes))
                              .catch(() => {});
                            if (activeCaseIdRef.current === originCaseId) {
                              showToast(`已自动生成 Word 文书：${res.generatedFile.name}`);
                            }
                          }
                          const nowStr = new Date().toTimeString().slice(0, 5);

                          // P0-2 & P0-6 Invariant:
                          // Serialize all read-append-write operations PER CASE through aiSaveQueueRef!
                          // Any entry whose save fails stays in unsavedEntriesByCaseRef and is retried on the next save!
                          const pendingItem = {
                            sessionId: originSessionId,
                            scope,
                            docRelPath: scope === 'doc' ? activeDocRel || undefined : undefined,
                            docName: scope === 'doc' ? activeDocName || undefined : undefined,
                            title: query.slice(0, 36),
                            updatedAt: nowStr,
                            entry: newEntry,
                          };
                          const prevQueue =
                            aiSaveQueueRef.current.get(originCaseId) || Promise.resolve();
                          const nextTask = prevQueue
                            .catch(() => {})
                            .then(() => withHistoryLock(originCaseId, async () => {
                              const queuedItems = [
                                ...(unsavedEntriesByCaseRef.current.get(originCaseId) || []),
                                pendingItem,
                              ];
                              let diskOrigin: AiSession[];
                              try {
                                diskOrigin = await backend.loadAiSessions(originCaseId);
                              } catch (readErr) {
                                unsavedEntriesByCaseRef.current.set(originCaseId, queuedItems);
                                showToast(
                                  `读取原案历史会话失败（${String(readErr).slice(0, 48)}），已暂存本轮回复且未覆盖原文件`
                                );
                                return;
                              }

                              let merged = [...diskOrigin];
                              let lastCreatedId: string | undefined;
                              for (const item of queuedItems) {
                                const targetId = item.sessionId;
                                // Only skip if THIS case's session was actually deleted on disk!
                                if (
                                  targetId &&
                                  deletedSessionKeysRef.current.has(`${originCaseId}::${targetId}`)
                                ) {
                                  continue;
                                }
                                if (targetId && merged.some((s) => s.id === targetId)) {
                                  merged = merged.map((s) =>
                                    s.id === targetId
                                      ? {
                                          ...s,
                                          updatedAt: item.updatedAt,
                                          entries: s.entries.some((e) => e.id === item.entry.id)
                                            ? s.entries
                                            : [...s.entries, item.entry],
                                        }
                                      : s
                                  );
                                  const updated = merged.find((s) => s.id === targetId)!;
                                  merged = [updated, ...merged.filter((s) => s.id !== targetId)];
                                } else {
                                  const newSid = `sess-${item.entry.id}`;
                                  lastCreatedId = newSid;
                                  if (!merged.some((s) => s.entries.some((e) => e.id === item.entry.id))) {
                                    merged = [
                                      {
                                        id: newSid,
                                        scope: item.scope,
                                        docRelPath: item.docRelPath,
                                        docName: item.docName,
                                        title: item.title,
                                        updatedAt: item.updatedAt,
                                        entries: [item.entry],
                                      },
                                      ...merged,
                                    ];
                                  }
                                }
                              }

                              try {
                                await backend.saveAiSessions(originCaseId, merged);
                                unsavedEntriesByCaseRef.current.delete(originCaseId);
                              } catch (saveErr) {
                                unsavedEntriesByCaseRef.current.set(originCaseId, queuedItems);
                                showToast(
                                  `保存本轮对话失败（${String(saveErr).slice(0, 48)}），已暂存并在下次保存时自动补写`
                                );
                              }

                              // Re-check activeCaseIdRef AFTER all awaits finish!
                              if (activeCaseIdRef.current === originCaseId) {
                                setAiSessions(merged);
                                if (lastCreatedId && stillInConversation(conversation)) {
                                  if (scope === 'doc' && activeDocRel) {
                                    setActiveDocSessionIds((m) => ({
                                      ...m,
                                      [activeDocRel]: lastCreatedId!,
                                    }));
                                  } else {
                                    setActiveCaseSessionId(lastCreatedId);
                                  }
                                }
                              }
                            }));
                          aiSaveQueueRef.current.set(originCaseId, nextTask);
                          await nextTask;
                        } catch (e) {
                          if (activeAiStreamIdRef.current === streamId && activeCaseIdRef.current === originCaseId) {
                            setStreamFailure(String(e).replace(/^Error: /, ''));
                          }
                          if (activeAiStreamIdRef.current === streamId && activeCaseIdRef.current === originCaseId && stillInConversation(conversation)) {
                            if (typedDraft !== undefined) setPiDraft(next => next || typedDraft);
                            setAiAttachedFiles(next => next.length ? next : aiAttachedFiles);
                          }
                          if (activeCaseIdRef.current === originCaseId && !stillInConversation(conversation)) showToast('原对话生成未完成，请返回查看');
                        } finally {
                          if (activeAiStreamIdRef.current === streamId) {
                            activeAiStreamIdRef.current = null;
                            // Always release loading state for this request so switching away & back NEVER jams sending!
                            setStreamingAiText('');
                            setPiLoading(false);
                            setPendingAiQuery(null);
                          }
                        }
                      }}
                      onLocateCite={(relPath, paraIndex, page) => {
                        const target = allFiles.find((f) => f.relPath === relPath);
                        if (target) {
                          handleOpenFile(target, true);
                          setLocatedPara({
                            path: target.path,
                            index: paraIndex, page,
                            token: Date.now(),
                          });
                        } else {
                          showToast(`当前案件未找到 ${relPath}`);
                        }
                      }}
                      onCopyEntry={(entry) => {
                        const citesStr = entry.cites.map((c) => c.label).join('；');
                        void copyText(
                          citesStr ? `${entry.verifiedText}（出处：${citesStr}）` : entry.verifiedText,
                          showToast, '已复制回复内容'
                        );
                      }}
                      onOpenGeneratedFile={(file) => {
                        if (!activeCase) return;
                        const node = allFiles.find(f => f.relPath === file.relPath);
                        handleOpenFile(node ?? generatedNode(activeCase.path, file.relPath), true);
                      }}
                      onOpenExternalFile={(path) => {
                        backend.openWithSystemApp(path).catch((e) => showToast(String(e)));
                      }}
                      onSaveAsDraft={async (entry) => {
                        if (!activeCase) return;
                        try {
                          // Auto-match lawyer's categorized Word template if configured
                          let matchedTpl = '';
                          try {
                            const rawTpl = localStorage.getItem('clearfolio_doc_templates_v1');
                            if (rawTpl) {
                              const tpls = JSON.parse(rawTpl) as Record<string, string>;
                              const hay = `${entry.query} ${entry.verifiedText.slice(0, 120)}`;
                              for (const [k, v] of Object.entries(tpls)) {
                                if (v && hay.includes(k)) {
                                  matchedTpl = v;
                                  break;
                                }
                              }
                            }
                          } catch {
                            // ignore
                          }
                          const gen = await backend.exportWordDraftToCase(
                            activeCase.path, entry.query, entry.verifiedText,
                            { referenceDocx: matchedTpl || undefined, selfCaseNumbers }
                          );
                          const refreshed = await backend.readCaseTree(activeCase.path);
                          if (!commitTreeForCase(activeCase.id, refreshed)) return;
                          const node = flattenFiles(refreshed).find(f => f.relPath === gen.relPath);
                          handleOpenFile(node ?? generatedNode(activeCase.path, gen.relPath), true);
                          showToast(`已生成标准排版 Word：${gen.relPath}`);
                        } catch (e) {
                          showToast(`生成 Word 失败：${String(e)}`);
                        }
                      }}
                    />
                  );
                })()}
              </aside>
            </>
          )}
        </main>
      ) : null}

      {/* Keep HearingCockpit mounted (CSS hidden when inactive) so switching tabs/settings NEVER interrupts live recording & transcription! */}
      <div
        className={
          showSettings || mode !== 'hearing'
            ? 'hidden'
            : 'flex min-h-0 flex-1 overflow-hidden'
        }
      >
        <HearingCockpit
          caseId={activeCase?.id || 'default'}
          caseName={activeCase?.name || '当前案件'}
          casePath={activeCase?.path || ''}
          proceedingId={activeProceeding?.id || 'proc-1'}
          proceedingStage={activeProceeding?.stage || activeCase?.stage || '一审'}
          caseNumber={selectedCase?.caseNumber}
          selfCaseNumbers={selfCaseNumbers}
          court={selectedCase?.court}
          causeOfAction={selectedCase?.causeOfAction}
          ourRole={selectedCase?.role || ''}
          ourParty={activeCase?.ourParty || ''}
          opposingParty={activeCase?.opposingParty || ''}
          answerReady={analysisConfigured(config, !!piRuntime?.available)}
          answerModel={config.aiEngine === 'offline' ? '未启用 AI' : config.aiEngine === 'pi_cli' ? 'Pi' : config.aiModel}
          answerEndpoint={config.aiBaseUrl}
          answerLocal={config.aiEngine === 'api' && /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(config.aiBaseUrl.trim())}
          onAnswerSettings={() => openSettings('ai')}
          hearingAsrEngine={config.hearingAsrEngine || 'local'}
          cloudAsrConfigured={
            config.hearingAsrEngine === 'xfyun'
              ? Boolean(config.xfyunAppId?.trim() && config.xfyunApiKey?.trim())
              : config.hearingAsrEngine === 'tingwu'
              ? Boolean(
                  config.tingwuAccessKeyId?.trim() &&
                    config.tingwuAccessKeySecret?.trim() &&
                    config.tingwuAppKey?.trim()
                )
              : false
          }
          treeNodes={treeNodes}
          caseFiles={allFiles}
          onRefreshFiles={() => void refreshActiveCaseTree(true)}
          reviewTarget={hearingTarget}
          onReviewHandled={() => setHearingTarget(null)}
          localSwitchRef={localSwitch}
          onLiveStatus={setLiveStatus}
          onRecordingChange={setHearingRecording}
          onOpenHearingSettings={() => openSettings('hearing')}
          onToast={showToast}
        />
      </div>

      {/* Quiet 24px Status Bar + Non-blocking Background Progress */}
      {(() => {
        const pendingItems = activeCase
          ? collectCasePendingItems({
              caseId: activeCase.id,
              pendingOcrCount: knowledgeSummary?.pendingOcrCount || 0,
              emptyOcrCount: knowledgeSummary?.emptyOcrCount || 0,
              failedOcrCount: knowledgeSummary?.failedOcrCount || 0,
              identityConflictCount,
            })
          : [];
        const pendingHighCount = pendingItems.filter((i) => i.severity === 'high').length;
        return (
          <>
            <AppStatusBar
              casePath={activeCase?.path}
              onChooseCase={() => activeCase ? setShowCmdPalette(true) : setNewCase({})}
              contextBudgetChars={config.contextBudgetChars || 300000}
              fileCount={allFiles.length}
              mdSyncStatus={mdSyncStatus}
              knowledgeSummary={knowledgeSummary}
              bgProgress={bgProgress?.caseId === activeCase?.id ? bgProgress : null}
              pendingReviewCount={pendingItems.length}
              pendingHighCount={pendingHighCount}
              onOpenPendingDrawer={() => {
                if (config.initialized) {
                  refreshIdentityConflictCount(config.rootDir);
                }
                setShowPendingDrawer(true);
              }}
              onOpenSettings={openSettings}
              onOpenKnowledge={() => setShowKnowledge(true)}
            />
            <CasePendingDrawer
              open={showPendingDrawer}
              caseName={activeCase?.name || '当前案件'}
              items={pendingItems}
              onClose={() => setShowPendingDrawer(false)}
              onOpenHearing={async (target) => {
                if (!activeCase || !proceedings.some(p => p.id === target.proceedingId)) {
                  showToast('原程序已移除，无法定位该场庭审');
                  return;
                }
                if (!(await closeSettings())) return;
                setActiveProceedingId(target.proceedingId);
                try {
                  localStorage.setItem(`clearfolio_active_proc_${activeCase.id}`, target.proceedingId);
                } catch { showToast('已切换程序，本机未能保存当前选择'); }
                setHearingTarget({ ...target, caseId: activeCase.id });
                setMode('hearing');
              }}
              onOpenKnowledge={() => setShowKnowledge(true)}
              onOpenOcrReview={() =>
                setOcrReviewModal({ open: true, initialRelPath: null })
              }
              onOpenIdentitySettings={() => openSettings('general')}
            />
          </>
        );
      })()}

      {/* Modals & Command Palette */}
      {newCase && (
        <NewCaseModal
          rootDir={config.rootDir}
          sourceCount={newCase.item ? 1 : 0}
          onSkip={newCase.firstLaunch ? completeOnboarding : undefined}
          onClose={() => {
            if (newCase.item) setShowInbox(true);
            setNewCase(null);
          }}
          onCreate={async folder => {
            const item = newCase.item;
            if (item && !item.sourcePath && isTauri()) throw new Error('找不到原文件，请重新选择材料');
            await openLocalCase(folder, item ? [item.sourcePath || item.filename] : []);
            if (item) setInboxItems(prev => prev.filter(x => x.id !== item.id));
            setNewCase(null);
          }}
        />
      )}

      <SmartInboxModal
        open={showInbox}
        items={inboxItems}
        tempFiles={tempFiles}
        cases={cases}
        onClose={() => setShowInbox(false)}
        onPickNativeFiles={async () => {
          const paths = await backend.pickIncomingFiles();
          if (paths.length === 0) return;
          const info = await backend.inspectDroppedPaths(paths).catch(error => {
            showToast('未导入材料。' + String(error));
            return [];
          });
          if (info.length > 0) {
            setShowInbox(false);
            setDroppedItems(info);
            setShowDropDecision(true);
          }
        }}
        onSimulateDrop={(kind) => {
          setInboxItems((prev) => [
            kind === 'matched'
              ? {
                  id: `in-${Date.now()}`,
                  filename: '银行回单_货款核对_202612.pdf',
                  sizeLabel: '840 KB',
                  status: 'matched',
                  reason: '识别到「星辰科技」账户与合同号，归为客户证据材料',
                  suggestedCaseId: cases[0]?.id,
                  suggestedFolderRel: '3.我方证据/0.原始材料',
                }
              : {
                  id: `in-${Date.now()}`,
                  filename: '微信转发图片_未命名扫描件.jpg',
                  sizeLabel: '1.6 MB',
                  status: 'unknown',
                  reason: '未识别到明确案号或已有当事人，请选择三选一处理',
                },
            ...prev,
          ]);
        }}
        onDropFiles={(dropped) => {
          setInboxItems((prev) => [
            ...dropped.map((f) => ({
              id: `in-${Date.now()}-${f.name}`,
              filename: f.name,
              sizeLabel: `${Math.max(1, Math.round(f.size / 1024))} KB`,
              status: (f.name.includes('星辰') || f.name.includes('合同')
                ? 'matched'
                : 'unknown') as 'matched' | 'unknown',
              reason:
                f.name.includes('星辰') || f.name.includes('合同')
                  ? '已匹配当前案件关键词，推荐归入原始材料区'
                  : '未识别到已有案件归属，请三选一处理',
              suggestedCaseId: cases[0]?.id,
              suggestedFolderRel: '3.我方证据/0.原始材料',
            })),
            ...prev,
          ]);
        }}
        onConfirmMatched={async (item) => {
          const target =
            cases.find((c) => c.id === item.suggestedCaseId) || activeCase;
          if (!target) return showToast('请先选择目标案件');
          if (target) {
            if (isTauri() && item.sourcePath) {
              try {
                await backend.ingestFileToCase(
                  item.sourcePath,
                  target.path,
                  item.suggestedFolderRel || '3.我方证据/0.原始材料'
                );
                setInboxItems((prev) => prev.filter((x) => x.id !== item.id));
                setActiveCaseId(target.id);
                commitTreeForCase(target.id, await backend.readCaseTree(target.path));
                const sum = await backend.syncCaseMarkdownIndex(
                  target.id,
                  target.path
                );
                if (activeCaseIdRef.current !== target.id) return;
                setKnowledgeSummary(sum);
                setMdSyncStatus(formatMdSyncStatus(sum));
              } catch (e) {
                showToast(String(e));
                return;
              }
            } else {
              const added = backend.addDemoFile(
                target.path,
                item.suggestedFolderRel || '3.我方证据/0.原始材料',
                item.filename,
                `【刚刚通过智能收件箱归档 · 后台已完成 Markdown 化】\n\n文件名：${item.filename}\n归属目录：${item.suggestedFolderRel}\n\n已提取文本供全文检索与右侧 AI 助手精准引用。`
              );
              setInboxItems((prev) => prev.filter((x) => x.id !== item.id));
              setActiveCaseId(target.id);
              commitTreeForCase(target.id, await backend.readCaseTree(target.path));
              handleOpenFile(added, true);
              triggerSilentMd(item.filename);
            }
          }
          setShowInbox(false);
          showToast(`已归档「${item.filename}」并完成后台 Markdown 化`);
        }}
        onAssignManual={async (item, caseId, subFolder) => {
          const target = cases.find((c) => c.id === caseId);
          if (!target) return showToast('请先选择目标案件');
          if (target) {
            const targetRel = (subFolder ?? '').trim();
            if (isTauri() && item.sourcePath) {
              try {
                await backend.ingestFileToCase(
                  item.sourcePath,
                  target.path,
                  targetRel
                );
                setInboxItems((prev) => prev.filter((x) => x.id !== item.id));
                setActiveCaseId(target.id);
                commitTreeForCase(target.id, await backend.readCaseTree(target.path));
                const sum = await backend.syncCaseMarkdownIndex(
                  target.id,
                  target.path
                );
                if (activeCaseIdRef.current !== target.id) return;
                setKnowledgeSummary(sum);
              } catch (e) {
                showToast(`归入已有案件失败：${String(e)}`);
                return;
              }
            } else {
              const added = backend.addDemoFile(
                target.path,
                targetRel,
                item.filename,
                `【手动指定归档】\n\n文件 ${item.filename} 已归入「${target.name}」。`
              );
              setInboxItems((prev) => prev.filter((x) => x.id !== item.id));
              setActiveCaseId(target.id);
              commitTreeForCase(target.id, await backend.readCaseTree(target.path));
              handleOpenFile(added, true);
              triggerSilentMd(item.filename);
            }
          }
          setShowInbox(false);
          showToast(
            `已归入「${target?.name || '目标案件'}」${subFolder ? ` / ${subFolder}` : ''}`
          );
        }}
        onCreateCaseFromItem={(item) => {
          setShowInbox(false);
          setNewCase({ item });
        }}
        onMoveToTemp={async (item) => {
          if (isTauri() && item.sourcePath) {
            const saved = await backend.ingestFileToTemp(
              config.rootDir,
              item.sourcePath
            );
            setTempFiles((prev) => [saved, ...prev]);
          } else {
            setTempFiles((prev) => [
              { id: `tmp-${Date.now()}`, filename: item.filename, addedAt: '刚刚' },
              ...prev,
            ]);
          }
          setInboxItems((prev) => prev.filter((x) => x.id !== item.id));
          showToast('已移入临时文件区待日后处理');
        }}
      />

      <DropDecisionModal
        open={showDropDecision}
        items={droppedItems}
        cases={cases}
        activeCaseId={activeCase?.id || null}
        onClose={() => setShowDropDecision(false)}
        onAsNewCase={async folder => {
          const single = droppedItems.length === 1 && droppedItems[0].isDir;
          await openLocalCase(folder, single ? [] : droppedItems.map(item => item.path));
          setShowDropDecision(false);
        }}
        onIntoExistingCase={async (caseId, subFolder) => {
          const target = cases.find((c) => c.id === caseId);
          if (!target) throw new Error('未找到选中的目标案件');
          const count = await backend.importIntoExistingCase(
            droppedItems.map((d) => d.path),
            target.path,
            subFolder || null
          );
          setActiveCaseId(target.id);
          setShowDropDecision(false);
          showToast(
            `已归入「${target.name}」${subFolder ? ` / ${subFolder}` : ''}（${count} 项），正在同步索引…`
          );
          // Refresh file tree & Markdown index asynchronously so import never fails due to slow sync
          backend
            .readCaseTree(target.path)
            .then((nodes) => commitTreeForCase(target.id, nodes))
            .catch(() => {});
          void syncCaseMdIncremental(target);
        }}
        onIntoTempArea={async () => {
          try {
            const updatedTemps = await backend.importIntoTempArea(
              config.rootDir,
              droppedItems.map((d) => d.path)
            );
            setTempFiles(updatedTemps);
            setShowDropDecision(false);
            showToast('已存放至「临时文件（夹）区」待日后处理');
          } catch (e) {
            showToast(`暂存失败：${String(e)}`);
          }
        }}
      />

      <TextInputModal
        open={Boolean(inputDialog)}
        title={inputDialog?.title || ''}
        label={inputDialog?.label || ''}
        initialValue={inputDialog?.initialValue || ''}
        placeholder={inputDialog?.placeholder || ''}
        confirmLabel={inputDialog?.confirmLabel || '确定'}
        onClose={() => setInputDialog(null)}
        onConfirm={async (val) => {
          if (inputDialog) await inputDialog.onConfirm(val);
        }}
      />

      <ConfirmModal
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title || ''}
        message={confirmDialog?.message || ''}
        confirmLabel={confirmDialog?.confirmLabel || '确认'}
        danger={confirmDialog?.danger}
        onClose={() => setConfirmDialog(null)}
        onConfirm={async () => {
          if (confirmDialog) await confirmDialog.onConfirm();
        }}
      />

      <DeleteCaseModal
        target={deleteCaseTarget}
        onClose={() => setDeleteCaseTarget(null)}
        onConfirm={confirmDeleteCase}
      />

      <KnowledgeModal
        key={'KnowledgeModal-' + activeCase?.id}
        open={showKnowledge}
        summary={knowledgeSummary}
        ocrRunning={ocrRunning && ocrRunningRef.current === activeCase?.id}
        onClose={() => setShowKnowledge(false)}
        onRunLocalOcr={(mode) => {
          if (!activeCase) return;
          void runLocalOcrForCase(activeCase, false, mode ?? 'pending');
        }}
        onCancelLocalOcr={() => void cancelLocalOcr()}
        onOpenOcrReview={(initialRelPath) =>
          setOcrReviewModal({ open: true, initialRelPath: initialRelPath ?? null })
        }
        onResync={async () => {
          if (!activeCase) return;
          setMdSyncStatus('后台 Markdown 同步中…');
          try {
            const sum = await backend.syncCaseMarkdownIndex(activeCase.id, activeCase.path);
            if (activeCaseIdRef.current !== activeCase.id) return;
            setKnowledgeSummary(sum);
            setMdSyncStatus(formatMdSyncStatus(sum));
            showToast(`已同步 ${sum.indexedCount} 份 Markdown 镜像`);
          } catch (err) {
            if (activeCaseIdRef.current !== activeCase.id) return;
            const message = `Markdown 同步异常（${String(err).slice(0, 64)}）`;
            setMdSyncStatus(message);
            showToast(message);
          }
        }}
        onSearch={async (q) => {
          if (!activeCase) return [];
          return backend.searchCaseKnowledge(activeCase.id, activeCase.path, q);
        }}
        onJump={(relPath, paraIndex, page, snippet) => {
          const target = allFiles.find((f) => f.relPath === relPath);
          if (target) {
            setMode('reading');
            handleOpenFile(target, true);
            setLocatedPara({
              path: target.path,
              index: paraIndex, page, snippet,
              token: Date.now(),
            });
          } else showToast('原文件已移动或不在本案目录中');
        }}
      />

      <OcrReviewModal
        key={`ocr-${activeCase?.id}`}
        open={ocrReviewModal.open}
        caseId={activeCase?.id || ''}
        caseName={activeCase?.name || '当前案件'}
        summary={knowledgeSummary}
        allFiles={allFiles}
        initialRelPath={ocrReviewModal.initialRelPath}
        ocrRunning={ocrRunning && ocrRunningRef.current === activeCase?.id}
        onClose={() => setOcrReviewModal({ open: false, initialRelPath: null })}
        onSetIgnored={async (relPath, ignored, note) => {
          if (!activeCase || ocrRunningRef.current) return false;
          try {
            const sum = await backend.setOcrIssueIgnored(
              activeCase.id,
              activeCase.path,
              relPath,
              ignored,
              note
            );
            if (activeCaseIdRef.current !== activeCase.id) return false;
            setKnowledgeSummary(sum);
            setMdSyncStatus(formatMdSyncStatus(sum));
            showToast(
              ignored
                ? '已标记为无文字并忽略'
                : '已恢复至待核列表'
            );
            return true;
          } catch (err) {
            showToast(`更新状态失败：${String(err)}`);
            return false;
          }
        }}
        onRetrySingleOcr={async (relPath) => {
          if (!activeCase || ocrRunningRef.current) return;
          ocrRunningRef.current = activeCase.id;
          setOcrRunning(true);
          try {
            const sum = await backend.runLocalOcrQueue(
              activeCase.id,
              activeCase.path,
              'retry_attention',
              [relPath]
            );
            if (activeCaseIdRef.current !== activeCase.id) return;
            setKnowledgeSummary(sum);
            setMdSyncStatus(formatMdSyncStatus(sum));
            const fb = formatOcrRunFeedback(sum);
            showToast(fb.headline);
          } catch (err) {
            showToast(`单份重试 OCR 失败：${String(err)}`);
          } finally {
            ocrRunningRef.current = null;
            setOcrRunning(false);
          }
        }}
        onOpenInReading={async (relPath) => {
          const target = allFiles.find((f) => f.relPath === relPath);
          if (target) {
            if (!(await closeSettings())) return;
            setMode('reading');
            handleOpenFile(target, true);
          } else {
            showToast(`未在当前案卷树中找到：${relPath}`);
          }
        }}
        onToast={showToast}
      />

      <Suspense fallback={null}>
      <CaseToolkitModal
        onDuplicateRemoved={path => remapOpenFiles(path, null)}
        selfCaseNumbers={selfCaseNumbers}
        key={activeCase?.id}
        proceedingId={activeProceeding?.id || 'proc-1'}
        proceedingIds={proceedings.map(p => p.id)}
        open={showToolkit}
        activeCase={selectedCase}
        caseFiles={allFiles}
        onClose={() => setShowToolkit(false)}
        onRefreshTree={async () => {
          if (!activeCase) return;
          commitTreeForCase(activeCase.id, await backend.readCaseTree(activeCase.path));
          if (config.autoSyncMd) void syncCaseMdIncremental(activeCase);
        }}
        onOpenFileRel={async (relPath) => {
          if (!activeCase) return;
          if (!(await closeSettings())) return;
          const target = allFiles.find(f => f.relPath === relPath);
          setMode('reading');
          handleOpenFile(target ?? generatedNode(activeCase.path, relPath), true);
        }}
        onToast={showToast}
      />

      {/* MinerU vs Existing OCR Side-by-Side Confirmation Modal */}
      {activeCase && (
        <MineruDiffModal
          saving={adopting !== null && adopting === mineruDiff}
          diff={mineruDiff?.caseId === activeCase.id ? mineruDiff : null}
          onClose={() => setMineruDiff(null)}
          onKeepOriginal={() => {
            setMineruDiff(null);
            showToast('已保留原底稿，MinerU 分稿仍暂存于 .mineru.md 备查');
          }}
          onAdoptMineru={async () => {
            if (!mineruDiff || activeCase.id !== mineruDiff.caseId || adoptingRef.current === mineruDiff) return;
            const visit = caseSwitchSeqRef.current;
            const current = () => visit === caseSwitchSeqRef.current && activeCaseIdRef.current === activeCase.id;
            adoptingRef.current = mineruDiff;
            setAdopting(mineruDiff);
            try {
              const msg = await backend.adoptMineruDraft(
                activeCase.path, mineruDiff.relPath, mineruDiff.reviewVersion
              );
              if (!current()) return;
              setMineruDiff(previous => previous === mineruDiff ? null : previous);
              showToast(msg);
              void syncCaseMdIncremental(activeCase);
            } catch (e) {
              if (current()) showToast(`选录入卷失败：${String(e)}`);
            } finally {
              if (adoptingRef.current === mineruDiff) {
                adoptingRef.current = null;
                setAdopting(null);
              }
            }
          }}
        />
      )}

      <CaseSearchModal
        key={'CaseSearchModal-' + activeCase?.id}
        open={showCaseSearch}
        caseName={activeCase?.name || '当前案件'}
        onClose={() => setShowCaseSearch(false)}
        onSearch={async (q) => {
          if (!activeCase) return [];
          return backend.searchCaseKnowledge(activeCase.id, activeCase.path, q);
        }}
        onSearchAllCases={async (q, onCoverage) => {
          return backend.searchAllCasesKnowledge(
            cases.map((c) => ({ id: c.id, name: c.name })),
            q, onCoverage
          );
        }}
        onOpenHit={async (hit) => {
          const target = allFiles.find((f) => f.relPath === hit.relPath);
          if (target) {
            if (!(await closeSettings())) return;
            setMode('reading');
            handleOpenFile(target, true);
            setLocatedPara({
              path: target.path,
              index: hit.paraIndex, page: hit.page, snippet: hit.snippet,
              token: Date.now(),
            });
          } else showToast('原文件已移动或不在本案目录中');
        }}
        onOpenGlobalHit={async (gh) => {
          const targetCase = cases.find((c) => c.id === gh.caseId);
          if (!targetCase) return showToast('目标案件已移除，请重新检索');
          if (!(await closeSettings())) return;
          setMode('reading');
          if (loadedUiCaseIdRef.current !== targetCase.id || activeCase?.id !== targetCase.id) {
            pendingHit.current = gh;
            setActiveCaseId(targetCase.id);
            return;
          }
          const found = allFiles.find(f => f.relPath === gh.relPath);
          if (!found) return showToast('原文件已移动或不在本案目录中');
          handleOpenFile(found, true);
          setLocatedPara({ path: found.path, index: gh.paraIndex, page: gh.page, snippet: gh.snippet, token: Date.now() });
        }}
      />
      </Suspense>

      <CommandPalette
        open={showCmdPalette}
        cases={cases}
        activeCaseId={activeCase?.id || null}
        files={allFiles}
        onClose={() => setShowCmdPalette(false)}
        onSelectCase={(id) => setActiveCaseId(id)}
        onTrashCase={(c) => handleTrashCase(c)}
        onOpenFile={(f) => handleOpenFile(f, true)}
        onNewCase={() => setNewCase({})}
        onOpenInbox={() => setShowInbox(true)}
      />

      </PreviewActions.Provider>

      {/* Global Toast */}
      {toast && (
        <div
          style={{ boxShadow: 'var(--shadow-popover)' }}
          className="pointer-events-none fixed bottom-8 left-1/2 z-[120] -translate-x-1/2 rounded-[9px] bg-[var(--bg-toast)] px-3.5 py-2 text-[12.5px] text-white backdrop-blur-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
