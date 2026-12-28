import { copyText } from '../lib/clipboard';
import { useScopedState } from '../hooks/useScopedState';
import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Eye,
  FilePlus2,
  FileText,
  Loader2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { TreeNode } from '../types';
import { backend, isTauri } from '../lib/backend';
import {
  DECISION_LABELS,
  buildPostHearingObjectionReport,
  computePostHearingStats,
  isSpeechMatchStale,
  parseOfficialTranscriptEntries,
  savePostHearingStore,
  postHearingReadable,
  postHearingChanged,
  loadPostHearingStore,
  replaceOfficialTranscript,
  type PostHearingCompareStore,
  type PostHearingDecision,
  type PostHearingSpeechMatch,
  type PostHearingUtteranceRef,
} from '../lib/postHearingCompare';

interface PostHearingCompareDrawerProps {
  open: boolean;
  casePath: string;
  caseName: string;
  proceedingStage: string;
  sessionTitle: string;
  utterances: PostHearingUtteranceRef[];
  caseFiles: TreeNode[];
  store: PostHearingCompareStore;
  onChangeStore: (next: PostHearingCompareStore) => void;
  onQuickLookFile: (node: TreeNode) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const DECISIONS: PostHearingDecision[] = [
  'consistent',
  'objection',
  'self_corrected',
  'suspected_omission',
];

export const PostHearingCompareDrawer: React.FC<PostHearingCompareDrawerProps> = ({
  open,
  casePath,
  caseName,
  proceedingStage,
  sessionTitle,
  utterances,
  caseFiles,
  store: saved,
  onChangeStore,
  onQuickLookFile,
  onClose,
  onToast,
}) => {
  const owner = JSON.stringify([saved.caseId, saved.proceedingId, saved.sessionId]);
  const [pending, setPending] = useScopedState<{
    draft: PostHearingCompareStore; base: PostHearingCompareStore;
  } | null>(owner, null);
  const store = pending?.draft ?? saved;
  const base = pending?.base ?? saved;
  const [subTab, setSubTab] = useState<'speeches' | 'official'>('speeches');
  const [loadingFile, setLoadingFile] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [showOfficialEditor, setShowOfficialEditor] = useState(!store.officialRawText.trim());
  const sourceKey = useMemo(() => JSON.stringify([owner, store.officialFilePath, store.officialRawText]),
    [owner, store.officialFilePath, store.officialRawText]);
  const [unrecordedDraftByIndex, setUnrecordedDraftByIndex] = useScopedState<Record<number, string>>(sourceKey, {});
  const request = React.useRef(0);
  React.useLayoutEffect(() => {
    setLoadingFile(false);
    return () => { request.current++; };
  }, [owner, open, sourceKey]);
  React.useLayoutEffect(() => {
    setShowOfficialEditor(!store.officialRawText.trim());
    setSubTab('speeches');
  }, [owner]);

  const officialEntries = useMemo(
    () => parseOfficialTranscriptEntries(store.officialRawText),
    [store.officialRawText]
  );

  const stats = useMemo(
    () => computePostHearingStats(utterances, store),
    [utterances, store]
  );

  const linkedOfficialFile = useMemo(
    () => caseFiles.find((f) => f.path === store.officialFilePath) || null,
    [caseFiles, store.officialFilePath]
  );

  // Suggest transcript-like files first
  const candidateFiles = useMemo(() => {
    const score = (n: TreeNode) => {
      const s = `${n.relPath}/${n.name}`.toLowerCase();
      let pts = 0;
      if (/笔录|庭审|开庭|谈话|质证/.test(s)) pts += 10;
      if (/0\.程序文书|6\.庭审/.test(s)) pts += 4;
      if (['txt', 'md', 'pdf', 'docx', 'doc'].includes(n.ext.toLowerCase())) pts += 2;
      return pts;
    };
    return [...caseFiles]
      .filter((f) => ['txt', 'md', 'pdf', 'docx', 'doc'].includes(f.ext.toLowerCase()))
      .sort((a, b) => score(b) - score(a));
  }, [caseFiles]);

  const readable = open && postHearingReadable(store.caseId, store.proceedingId, store.sessionId);
  const conflict = readable && postHearingChanged(base);
  const commitStore = (next: PostHearingCompareStore, keepDraft = false) => {
    if (!savePostHearingStore(next, base)) {
      if (keepDraft) setPending({ draft: next, base });
      if (!readable) onToast('原核对记录异常，未覆盖原记录');
      else if (!postHearingChanged(base)) onToast('庭后核对保存失败，请检查本机存储后重试');
      else if (!keepDraft) onToast('核对记录已更新，请重新打开核对');
      return false;
    }
    setPending(null);
    onChangeStore(next);
    return true;
  };
  const latest = React.useRef({ store, commitStore });
  React.useLayoutEffect(() => { latest.current = { store, commitStore }; });
  if (!open) return null;

  const reloadConflict = async () => {
    const ticket = ++request.current;
    setLoadingFile(false);
    if (pending) {
      try {
        await navigator.clipboard.writeText(JSON.stringify(store, null, 2));
      } catch {
        onToast('无法复制，已保留本地草稿');
        return;
      }
    }
    if (ticket !== request.current || latest.current.store !== store) return;
    const { caseId, proceedingId, sessionId } = store;
    if (!postHearingReadable(caseId, proceedingId, sessionId)) return;
    const current = loadPostHearingStore(caseId, proceedingId, sessionId, sessionTitle);
    setPending(null);
    onChangeStore(current);
    setShowOfficialEditor(!current.officialRawText.trim());
    onToast(pending ? '已将草稿复制到剪贴板，并载入最新记录' : '已载入最新记录');
  };

  const handleLoadCaseFile = async (filePath: string) => {
    const node = caseFiles.find((f) => f.path === filePath);
    if (!node) return;
    const ticket = ++request.current;
    setLoadingFile(true);
    try {
      const preview = await backend.readFileText(node.path);
      if (ticket !== request.current) return;
      const current = latest.current;
      const next = replaceOfficialTranscript(current.store, preview.content || '', node);
      if (!current.commitStore(next, true)) return;
      if (preview.content?.trim()) {
        setShowOfficialEditor(false);
        onToast(`已载入正式笔录《${node.name}》`);
      } else {
        setShowOfficialEditor(true);
        onToast(`已关联《${node.name}》（若为扫描件可点击“原件对照”并粘贴或等待 OCR 文本）`);
      }
    } catch (e) {
      if (ticket === request.current) onToast(`读取笔录文件失败：${String(e)}`);
    } finally {
      if (ticket === request.current) setLoadingFile(false);
    }
  };

  const upsertSpeechMatch = (
    u: PostHearingUtteranceRef,
    patch: Partial<PostHearingSpeechMatch>
  ) => {
    const prev = store.speechMatches[u.id];
    const nextMatch: PostHearingSpeechMatch = {
      utteranceId: u.id,
      utteranceTextSnapshot: u.text,
      officialIndex: 'officialIndex' in patch ? patch.officialIndex : prev?.officialIndex,
      officialPage: 'officialPage' in patch ? patch.officialPage : prev?.officialPage,
      officialChanged: patch.decision ? undefined : prev?.officialChanged,
      decision: patch.decision ?? (prev?.officialChanged ? prev.decision :
        isSpeechMatchStale(prev, u) ? 'pending' : prev?.decision) ?? 'pending',
      note: patch.note !== undefined ? patch.note : prev?.note ?? '',
      updatedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    };
    commitStore({
      ...store,
      speechMatches: {
        ...store.speechMatches,
        [u.id]: nextMatch,
      },
    }, true);
  };

  const clearSpeechMatch = (utteranceId: string) => {
    const nextMap = { ...store.speechMatches };
    delete nextMap[utteranceId];
    commitStore({ ...store, speechMatches: nextMap });
  };

  const handleAddUnrecorded = (entryIdx: number, entryPage: number | undefined, excerpt: string) => {
    const note = (unrecordedDraftByIndex[entryIdx] || '').trim();
    const item = {
      id: `unrec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      officialIndex: entryIdx,
      officialPage: entryPage,
      officialExcerpt: excerpt.slice(0, 180),
      note: note || '正式笔录有载而本场手记未记录，已补登留痕',
      updatedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    };
    if (!commitStore({
      ...store,
      unrecordedNotes: [...store.unrecordedNotes, item],
    })) return;
    setUnrecordedDraftByIndex((prev) => {
      const next = { ...prev };
      delete next[entryIdx];
      return next;
    });
    onToast(`已登记正式笔录第 ${entryIdx} 条为「本场未记录」`);
  };

  const handleRemoveUnrecorded = (id: string) => {
    commitStore({
      ...store,
      unrecordedNotes: store.unrecordedNotes.filter((n) => n.id !== id),
    });
  };

  const handleCopyReport = () => {
    const report = buildPostHearingObjectionReport(
      { caseName, proceedingStage, sessionTitle },
      utterances,
      store
    );
    void copyText(report, onToast, '已复制《庭审笔录核对与补正意见清单》');
  };

  const handleSaveReportDraft = async () => {
    if (!casePath) {
      handleCopyReport();
      return;
    }
    setSavingDraft(true);
    try {
      const report = buildPostHearingObjectionReport(
        { caseName, proceedingStage, sessionTitle },
        utterances,
        store
      );
      const safeTitle = sessionTitle.replace(/[\\/:*?"<>|]/g, '_');
      const savedPath = await backend.saveDraftToCase(
        casePath,
        `${safeTitle}_笔录核对与补正意见清单`,
        report
      );
      onToast(`已另存核对清单至工作稿：${savedPath.split('/').pop()}`);
    } catch (e) {
      onToast(`保存核对清单失败：${String(e)}`);
    } finally {
      setSavingDraft(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-label="庭后正式笔录逐条核对"
        className="flex h-full w-full max-w-[720px] flex-col border-l border-[var(--hairline-strong)] bg-[var(--bg-overlay)] shadow-[var(--shadow-modal)]"
      >
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ClipboardCheck size={16} strokeWidth={1.7} className="shrink-0 text-[var(--accent)]" />
              <h2 className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                庭后正式笔录逐条核对 · {sessionTitle}
              </h2>
            </div>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
              对照法院正式笔录逐条标记一致、异议、漏记或漏录；原件绝不修改，核对意见不自动对外提交。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭庭后笔录核对"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X size={15} strokeWidth={1.6} />
          </button>
        </header>

        {(!readable || pending || conflict) && (
          <div role="alert" className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] px-5 py-2 text-[12px] text-[var(--danger)]">
            <span>{!readable ? '原核对记录异常，已阻止覆盖。请先核对原记录。' : conflict
              ? '记录已变更，未覆盖新记录。'
              : '核对内容尚未保存，请在关闭应用前重试。'}</span>
            {conflict && (
              <button type="button" onClick={() => void reloadConflict()}
                className="shrink-0 rounded-[6px] bg-[var(--bg-subtle)] px-2 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                {pending ? '复制草稿并载入最新记录' : '载入最新记录'}
              </button>
            )}
            {pending && readable && !conflict && (
              <button type="button" onClick={() => commitStore(pending.draft, true)}
                className="shrink-0 rounded-[6px] bg-[var(--bg-subtle)] px-2 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                重试保存核对
              </button>
            )}
          </div>
        )}
        {store.unrecordedNotes.some(n => n.officialChanged) && (
          <div className="max-h-24 overflow-y-auto px-5 py-2 text-[12px] text-[var(--warning)]">
            {store.unrecordedNotes.filter(n => n.officialChanged).map((n, index) => (
              <div key={n.id} className="flex flex-wrap items-center gap-2 py-1 tabular-nums">
                <p className="min-w-0 flex-1 break-words">原笔录已变更，待复核「{n.officialExcerpt}」{n.note}</p>
                <select
                  aria-label={`重新关联补登意见 ${index + 1}`}
                  className="h-7 w-44 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[var(--text-primary)]"
                  value=""
                  disabled={!officialEntries.length || loadingFile || conflict || !readable}
                  onChange={e => {
                    const entry = officialEntries.find(item => item.index === Number(e.target.value));
                    if (!entry) return;
                    commitStore({
                      ...store,
                      unrecordedNotes: store.unrecordedNotes.map(note => note.id !== n.id ? note : {
                        ...note, officialIndex: entry.index, officialPage: entry.page,
                        officialExcerpt: entry.text.slice(0, 180), officialChanged: undefined,
                        updatedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
                      }),
                    });
                  }}
                >
                  <option value="">重新关联正式笔录…</option>
                  {officialEntries.map(entry => (
                    <option key={entry.index} value={entry.index}>
                      第 {entry.index} 条　{entry.text.slice(0, 60)}
                    </option>
                  ))}
                </select>
                <button type="button" aria-label={`移除待复核补登意见 ${index + 1}`}
                  disabled={loadingFile || conflict || !readable}
                  onClick={() => handleRemoveUnrecorded(n.id)}
                  className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] active:scale-[0.97]">
                  <Trash2 size={14} strokeWidth={1.5} />
                </button>
              </div>
            ))}
          </div>
        )}
        {/* Official Transcript Source Loader */}
        <div className="shrink-0 space-y-2.5 border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <FileText size={13} className="shrink-0 text-[var(--text-secondary)]" />
              <select
                value={store.officialFilePath || ''}
                disabled={loadingFile}
                onChange={(e) => {
                  if (e.target.value) void handleLoadCaseFile(e.target.value);
                }}
                className="h-7 min-w-0 flex-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="">从本案文件选取法院正式笔录（或下方直接粘贴文本）…</option>
                {candidateFiles.map((f) => (
                  <option key={f.path} value={f.path}>
                    {f.relPath}
                  </option>
                ))}
              </select>
              {loadingFile && <Loader2 size={13} className="animate-spin text-[var(--accent)]" />}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {linkedOfficialFile && (
                <button
                  type="button"
                  onClick={() => onQuickLookFile(linkedOfficialFile)}
                  className="flex h-7 items-center gap-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <Eye size={12} strokeWidth={1.6} />
                  <span>原件对照</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowOfficialEditor((v) => !v)}
                className="flex h-7 items-center rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {showOfficialEditor ? '收起文本区' : `编辑正式笔录文本（${officialEntries.length} 条）`}
              </button>
            </div>
          </div>

          {showOfficialEditor && (
            <textarea
              rows={4}
              value={store.officialRawText}
              onChange={(e) =>
                commitStore(replaceOfficialTranscript(store, e.target.value), true)
              }
              placeholder="在此粘贴法院正式笔录文本（支持「第 1 页」/「第 2 页」分页行，系统将自动拆分为带编号条目供逐条关联）…"
              className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] p-2.5 text-[12px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          )}

          {/* Stats strip */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-secondary)] tabular">
            <span>本场发言 {stats.totalSpeeches}</span>
            <span>待比对 {stats.pendingSpeeches}</span>
            <span className="text-[var(--success)]">一致 {stats.consistentCount}</span>
            <span className={stats.objectionCount > 0 ? 'font-semibold text-[var(--danger)]' : ''}>
              异议 {stats.objectionCount}
            </span>
            <span className={stats.omissionCount > 0 ? 'font-semibold text-[var(--warning)]' : ''}>
              疑似漏记 {stats.omissionCount}
            </span>
            {stats.staleSpeeches > 0 && (
              <span className="font-semibold text-[var(--warning)]">
                更正后待复核 {stats.staleSpeeches}
              </span>
            )}
            <span>本场未记录 {stats.unrecordedCount}</span>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--hairline)] px-5 py-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSubTab('speeches')}
              className={`rounded-[7px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
                subTab === 'speeches'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              本场发言逐条核对（{utterances.length}）
            </button>
            <button
              type="button"
              onClick={() => setSubTab('official')}
              className={`rounded-[7px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
                subTab === 'official'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              正式笔录条目 / 漏录补登（{officialEntries.length}）
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3.5">
          {subTab === 'speeches' ? (
            utterances.length === 0 ? (
              <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-6 text-center text-[12.5px] text-[var(--text-tertiary)]">
                当前场次暂无发言记录，请先在庭审工作台记录发言或导入录音转写。
              </div>
            ) : (
              <div className="space-y-3">
                {utterances.map((u, idx) => {
                  const match = store.speechMatches[u.id];
                  const stale = isSpeechMatchStale(match, u);
                  return (
                    <div
                      key={u.id}
                      className="space-y-2 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-tertiary)] tabular">
                            <span className="font-semibold text-[var(--text-primary)]">
                              第 {idx + 1} 条
                            </span>
                            <span>{u.time}</span>
                            {stale ? (
                              <span className="flex items-center gap-1 rounded-[4px] bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--warning)]">
                                <AlertTriangle size={10} />
                                更正后待复核
                              </span>
                            ) : match ? (
                              <span
                                className={`rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium ${
                                  match.decision === 'consistent'
                                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                                    : match.decision === 'objection'
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                                }`}
                              >
                                {DECISION_LABELS[match.decision]}
                              </span>
                            ) : (
                              <span className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px]">
                                待比对
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                            <strong className="font-semibold">{u.speaker}</strong>
                            {u.text}
                          </p>
                        </div>
                        {match && (
                          <button
                            type="button"
                            title="清除此条比对记录"
                            onClick={() => clearSpeechMatch(u.id)}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>

                      {/* Controls: decision buttons + official entry link */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {DECISIONS.map((d) => {
                          const active = match?.decision === d && !stale;
                          return (
                            <button
                              key={d}
                              type="button"
                              onClick={() => upsertSpeechMatch(u, { decision: d })}
                              className={`rounded-[6px] border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                                active
                                  ? d === 'objection'
                                    ? 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : d === 'consistent'
                                    ? 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]'
                                    : 'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'
                                  : 'border-[var(--hairline-strong)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                              }`}
                            >
                              {DECISION_LABELS[d]}
                            </button>
                          );
                        })}

                        {officialEntries.length > 0 && (
                          <select
                            value={match?.officialIndex ?? ''}
                            onChange={(e) => {
                              const idxNum = e.target.value ? Number(e.target.value) : undefined;
                              const entry = idxNum
                                ? officialEntries.find((o) => o.index === idxNum)
                                : undefined;
                              upsertSpeechMatch(u, {
                                officialIndex: idxNum,
                                officialPage: entry?.page,
                              });
                            }}
                            className="h-[25px] max-w-[230px] rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11px] text-[var(--text-primary)]"
                          >
                            <option value="">关联正式笔录条目…</option>
                            {officialEntries.map((o) => (
                              <option key={o.index} value={o.index}>
                                {o.page ? `P${o.page}·` : ''}#{o.index} {o.text.slice(0, 22)}
                              </option>
                            ))}
                          </select>
                        )}

                        <input
                          type="number"
                          min={1}
                          placeholder="页码"
                          value={match?.officialPage ?? ''}
                          onChange={(e) =>
                            upsertSpeechMatch(u, {
                              officialPage: e.target.value ? Number(e.target.value) : undefined,
                            })
                          }
                          className="h-[25px] w-[64px] rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11px] text-[var(--text-primary)] tabular"
                        />
                      </div>

                      <input
                        type="text"
                        value={match?.note ?? ''}
                        onChange={(e) => upsertSpeechMatch(u, { note: e.target.value })}
                        placeholder="填写核对意见或申请法庭补正的理由（选填）…"
                        className="h-7 w-full rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-2.5 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  );
                })}
              </div>
            )
          ) : officialEntries.length === 0 ? (
            <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-6 text-center text-[12.5px] text-[var(--text-tertiary)]">
              尚未载入正式笔录文本，请在上方选取本案笔录文件或粘贴文本。
            </div>
          ) : (
            <div className="space-y-2.5">
              {officialEntries.map((entry) => {
                const linkedSpeeches = utterances.filter(
                  (u) => store.speechMatches[u.id]?.officialIndex === entry.index
                );
                const unrecNotes = store.unrecordedNotes.filter(
                  (n) => !n.officialChanged && n.officialIndex === entry.index
                );
                return (
                  <div
                    key={entry.index}
                    className="space-y-2 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-tertiary)] tabular">
                          <span className="font-semibold text-[var(--text-primary)]">
                            条目 #{entry.index}
                          </span>
                          {entry.page && <span>第 {entry.page} 页</span>}
                          {linkedSpeeches.length > 0 && (
                            <span className="flex items-center gap-0.5 rounded-[4px] bg-[var(--success-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--success)]">
                              <CheckCircle2 size={10} />
                              已关联 {linkedSpeeches.length} 条本场发言
                            </span>
                          )}
                          {unrecNotes.length > 0 && (
                            <span className="rounded-[4px] bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--warning)]">
                              已标「本场未记录」
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-primary)]">
                          {entry.text}
                        </p>
                      </div>
                    </div>

                    {unrecNotes.map((n) => (
                      <div
                        key={n.id}
                        className="flex items-center justify-between gap-2 rounded-[6px] bg-[var(--warning-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--warning)]"
                      >
                        <span className="min-w-0 flex-1">{n.note}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveUnrecorded(n.id)}
                          className="shrink-0 rounded p-0.5 hover:bg-black/5"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))}

                    {linkedSpeeches.length === 0 && (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={unrecordedDraftByIndex[entry.index] || ''}
                          onChange={(e) =>
                            setUnrecordedDraftByIndex((prev) => ({
                              ...prev,
                              [entry.index]: e.target.value,
                            }))
                          }
                          placeholder="本场手记未录该条时，填写补登核对说明…"
                          className="h-7 flex-1 rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-2 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleAddUnrecorded(entry.index, entry.page, entry.text)}
                          className="flex h-7 shrink-0 items-center gap-1 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <Plus size={11} />
                          <span>记为本场未记录</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--hairline)] bg-[var(--bg-paper)] px-5 py-3">
          <span className="text-[11px] text-[var(--text-tertiary)]">
            自动按本案本场次持久化，不改动原卷
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyReport}
              className="flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Copy size={13} strokeWidth={1.6} />
              <span>复制核对清单</span>
            </button>
            {isTauri() && casePath && (
              <button
                type="button"
                disabled={savingDraft}
                onClick={() => void handleSaveReportDraft()}
                className="flex h-8 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {savingDraft ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <FilePlus2 size={13} strokeWidth={1.6} />
                )}
                <span>另存核对清单工作稿</span>
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
};
