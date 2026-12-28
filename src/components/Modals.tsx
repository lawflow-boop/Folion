import { isImeKey } from '../lib/keyboard';
import React, { useMemo, useState } from 'react';
import {
  Archive,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Inbox,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AccentKey,
  CaseSummary,
  DroppedPathInfo,
  InboxItem,
  KnowledgeSearchHit,
  KnowledgeSummary,
  OcrQueueMode,
  TempFileEntry,
  ThemeMode,
  TreeNode,
  WorkspaceConfig,
} from '../types';
import { formatOcrRunFeedback, getOcrCounts } from '../lib/ocrStatus';
import { ACCENT_PRESETS } from '../lib/templates';
import { backend, isTauri } from '../lib/backend';
import { FileTypeIcon } from './FileTypeIcon';

/* ---------- Modal Wrapper ---------- */
const SheetModal: React.FC<{
  open: boolean;
  title: string;
  wide?: boolean;
  onClose?: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}> = ({ open, title, wide, onClose, children, footer }) => {
  if (!open) return null;
  return (
    <div
      onClick={() => onClose?.()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-5 backdrop-blur-[4px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className={`w-full overflow-hidden rounded-[14px] bg-[var(--bg-overlay)] ${
          wide ? 'max-w-[700px]' : 'max-w-[520px]'
        }`}
      >
        <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-3.5">
          <h3 className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {title}
          </h3>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X size={15} strokeWidth={1.6} />
            </button>
          )}
        </div>
        <div className="max-h-[72vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] bg-[var(--bg-sidebar-solid)] px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

/* ---------- 2. Associate a local case folder ---------- */
export const NewCaseModal: React.FC<{
  rootDir: string;
  sourceCount: number;
  onSkip?: () => Promise<void>;
  onClose: () => void;
  onCreate: (folder: string) => Promise<void>;
}> = ({ rootDir, sourceCount, onSkip, onClose, onCreate }) => {
  const [folder, setFolder] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = React.useRef(false);
  const modal = React.useRef<HTMLDialogElement>(null);

  React.useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const close = () => { if (!pending.current) onClose(); };
  const perform = async (action: 'choose' | 'open' | 'skip') => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      if (action === 'skip') {
        await onSkip?.();
        onClose();
      } else if (action === 'open' && folder) {
        await onCreate(folder);
      } else {
        const path = await backend.pickFolder(folder || rootDir || undefined, '选择案件文件夹');
        if (path) setFolder(path);
        else if (!isTauri()) setError('请使用桌面版选择本机案件文件夹。');
      }
    } catch (e) {
      setError(String(e));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={modal}
      aria-labelledby="new-case-title"
      onCancel={e => { e.preventDefault(); close(); }}
      onClick={e => { if (!onSkip && e.target === e.currentTarget) close(); }}
      className="m-auto w-[min(514px,calc(100vw-40px))] rounded-[18px] border border-[var(--hairline)] bg-[var(--bg-overlay)] text-[var(--text-primary)] shadow-[var(--shadow-modal)] backdrop:bg-[var(--bg-hover)]"
    >
      <div className="p-[18px]">
        <div className="flex items-center justify-between">
          <h3 id="new-case-title" className="text-[16px] font-semibold">新建案件</h3>
          <button type="button" aria-label="关闭" disabled={busy} onClick={close}
            className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>
        <p className="mb-2 mt-5 text-[13px] text-[var(--text-secondary)]">选择本地文件夹</p>
        {folder && (
          <div className="mb-2 flex items-center gap-2.5 rounded-[10px] border border-[var(--hairline)] px-3 py-2">
            <FolderOpen size={20} className="shrink-0 text-[var(--folder-ink)]" />
            <div className="min-w-0 break-all">
              <div className="text-[13px] font-medium">{folder.split('/').filter(Boolean).at(-1)}</div>
              <div className="text-[12px] text-[var(--text-secondary)]">{folder}</div>
            </div>
          </div>
        )}
        <button type="button" autoFocus disabled={busy} onClick={() => void perform('choose')}
          className="flex h-[38px] w-full items-center justify-center gap-1.5 rounded-[10px] bg-[var(--bg-subtle)] text-[14px] font-medium hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] disabled:opacity-50">
          {folder ? <FolderOpen size={16} /> : <Plus size={16} />}
          {folder ? '更换文件夹' : '添加文件夹'}
        </button>
        {sourceCount > 0 && <p className="mt-2 text-[12px] text-[var(--text-secondary)]">确认后将 {sourceCount} 项材料复制到所选文件夹。</p>}
        {error && <p role="alert" className="mt-2 break-all text-[12px] text-[var(--danger)]">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => folder ? close() : void perform('skip')}
            className="h-8 rounded-full bg-[var(--bg-subtle)] px-3 text-[13px] font-medium hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]">
            {folder ? '取消' : '跳过'}
          </button>
          {folder && <button type="button" disabled={busy} onClick={() => void perform('open')}
            className="h-8 rounded-full bg-[var(--accent-fill)] px-4 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
            {busy ? '处理中…' : sourceCount ? '关联并归入' : '打开案件'}
          </button>}
        </div>
      </div>
    </dialog>
  );
};

function flattenFolderOptions(
  nodes: TreeNode[],
  depth = 0
): { relPath: string; label: string }[] {
  const out: { relPath: string; label: string }[] = [];
  for (const n of nodes) {
    if (n.kind === 'folder') {
      const prefix = depth > 0 ? `${'　'.repeat(depth)}└ ` : '';
      out.push({ relPath: n.relPath, label: `${prefix}${n.name}` });
      if (n.children && n.children.length > 0) {
        out.push(...flattenFolderOptions(n.children, depth + 1));
      }
    }
  }
  return out;
}

/* ---------- 2b. Universal 3-Way Drop Decision Modal (File OR Folder) ---------- */
export const DropDecisionModal: React.FC<{
  open: boolean;
  items: DroppedPathInfo[];
  cases: CaseSummary[];
  activeCaseId: string | null;
  onClose: () => void;
  onAsNewCase: (folder: string) => Promise<void>;
  onIntoExistingCase: (caseId: string, subFolder: string) => Promise<void>;
  onIntoTempArea: () => Promise<void>;
}> = ({
  open,
  items,
  cases,
  activeCaseId,
  onClose,
  onAsNewCase,
  onIntoExistingCase,
  onIntoTempArea,
}) => {
  const [targetCaseId, setTargetCaseId] = useState(
    activeCaseId || cases[0]?.id || ''
  );
  const [targetSubFolder, setTargetSubFolder] = useState('');
  const [customSubFolder, setCustomSubFolder] = useState('');
  const [folderOptions, setFolderOptions] = useState<
    { relPath: string; label: string }[]
  >([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [dropError, setDropError] = useState('');
  const [busy, setBusy] = useState(false);

  React.useEffect(() => {
    if (open) {
      setTargetCaseId(activeCaseId || cases[0]?.id || '');
      setTargetSubFolder('');
      setCustomSubFolder('');
      setDropError('');
      setBusy(false);
    }
  }, [open, activeCaseId, cases]);

  // Dynamically load existing subdirectories of the selected target case
  React.useEffect(() => {
    if (!open || !targetCaseId) {
      setFolderOptions([]);
      return;
    }
    const chosen = cases.find((c) => c.id === targetCaseId);
    if (!chosen) {
      setFolderOptions([]);
      return;
    }
    let cancelled = false;
    setLoadingFolders(true);
    backend
      .readCaseTree(chosen.path)
      .then((tree) => {
        if (!cancelled) {
          setFolderOptions(flattenFolderOptions(tree));
        }
      })
      .catch(() => {
        if (!cancelled) setFolderOptions([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingFolders(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, targetCaseId, cases]);

  const totalFiles = items.reduce((s, it) => s + it.itemCount, 0);
  const isSingleFolder = items.length === 1 && items[0].isDir;

  return (
    <SheetModal
      open={open}
      wide
      title="请选择如何处理拖入的文件 / 文件夹"
      onClose={onClose}
    >
      {/* Dropped items summary */}
      <div className="mb-4 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-sidebar-solid)] px-3.5 py-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-semibold text-[var(--text-secondary)]">
          <span>本次拖入（共 {items.length} 项 · {totalFiles} 份文件）</span>
          <span className="font-normal text-[var(--accent)]">
            {isSingleFolder
              ? '原地直接关联 · 绝不复制第二份副本'
              : '选择材料的保存位置'}
          </span>
        </div>
        <div className="max-h-[96px] space-y-1 overflow-y-auto">
          {items.map((it) => (
            <div
              key={it.path}
              className="flex items-center justify-between text-[12.5px]"
            >
              <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
                {it.isDir ? (
                  <Folder size={14} strokeWidth={1.5} style={{ color: 'var(--folder-ink)' }} />
                ) : (
                  <FileTypeIcon name={it.name} size={14} />
                )}
                <span className="truncate">{it.name}</span>
              </span>
              <span className="tabular ml-2 shrink-0 text-[11px] text-[var(--text-tertiary)]">
                {it.isDir ? `文件夹 · ${it.itemCount} 份文件` : '文件'}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Three Clear Choices */}
      <div className="space-y-3">
        {/* Option 1: Set as New Case */}
        <div className="rounded-[11px] border border-[var(--accent-border)] bg-[var(--bg-paper)] p-3.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--accent-fill)] text-[12px] font-semibold text-white">
              1
            </span>
            <div>
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                {isSingleFolder ? '原地关联为新案件（推荐 · 不复制）' : '设为新案件'}
              </div>
              <div className="text-[11.5px] text-[var(--text-secondary)]">
                {isSingleFolder
                  ? `直接就地管理原文件夹（${items[0].path}），绝不复制副本，外部增删文件自动同步`
                  : '选择一个本地文件夹作为案件，并将材料复制到其中'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 pl-8">
            {isSingleFolder && <div className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">{items[0].name}</div>}
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  setDropError('');
                  const path = isSingleFolder ? items[0].path : await backend.pickFolder(undefined, '选择案件文件夹');
                  if (path) await onAsNewCase(path);
                  else if (!isTauri()) setDropError('请使用桌面版选择本机案件文件夹。');
                } catch (e) {
                  setDropError(String(e));
                } finally {
                  setBusy(false);
                }
              }}
              className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3.5 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              <FolderPlus size={13} strokeWidth={1.6} />
              <span>{isSingleFolder ? '原地关联此案件' : '选择文件夹并归入…'}</span>
            </button>
          </div>
        </div>

        {/* Option 2: Import into Existing Case */}
        <div className="rounded-[11px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] p-3.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--bg-subtle)] text-[12px] font-semibold text-[var(--text-primary)]">
              2
            </span>
            <div>
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                归入已有案件
              </div>
              <div className="text-[11.5px] text-[var(--text-secondary)]">
                选择已有案件及其现有子目录（也可直接放入案件根目录或新建子目录）
              </div>
            </div>
          </div>
          <div className="space-y-2 pl-8">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={targetCaseId}
                onChange={(e) => {
                  setTargetCaseId(e.target.value);
                  setTargetSubFolder('');
                  setCustomSubFolder('');
                  setDropError('');
                }}
                disabled={cases.length === 0}
                className="h-[30px] min-w-[180px] flex-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12.5px]"
              >
                {cases.length === 0 ? (
                  <option value="">暂无已有案件</option>
                ) : (
                  cases.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))
                )}
              </select>
              <select
                value={targetSubFolder}
                onChange={(e) => {
                  setTargetSubFolder(e.target.value);
                  setDropError('');
                }}
                disabled={cases.length === 0 || loadingFolders}
                className="h-[30px] min-w-[190px] flex-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px]"
              >
                <option value="">
                  {loadingFolders ? '正在读取已有子目录…' : '案件根目录（直接放入）'}
                </option>
                {folderOptions.map((opt) => (
                  <option key={opt.relPath} value={opt.relPath}>
                    {opt.label}
                  </option>
                ))}
                <option value="__new__">+ 手动新建子目录…</option>
              </select>
              <button
                type="button"
                disabled={
                  busy ||
                  !targetCaseId ||
                  (targetSubFolder === '__new__' && !customSubFolder.trim())
                }
                onClick={async () => {
                  setBusy(true);
                  setDropError('');
                  try {
                    const finalSub =
                      targetSubFolder === '__new__'
                        ? customSubFolder.trim()
                        : targetSubFolder;
                    await onIntoExistingCase(targetCaseId, finalSub);
                  } catch (e) {
                    setDropError(String(e));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45"
              >
                <FolderInput size={13} strokeWidth={1.6} />
                <span>{busy ? '归入中…' : '归入此案'}</span>
              </button>
            </div>
            {targetSubFolder === '__new__' && (
              <input
                value={customSubFolder}
                onChange={(e) => setCustomSubFolder(e.target.value)}
                placeholder="输入新子目录名称（例如：补充证据/2026年12月）"
                className="h-[30px] w-full rounded-[7px] border border-[var(--accent)] bg-[var(--bg-paper)] px-2.5 text-[12px] focus:outline-none"
              />
            )}
            {dropError && (
              <div className="rounded-[7px] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--danger)]">
                归入失败：{dropError}
              </div>
            )}
          </div>
        </div>

        {/* Option 3: Store in Temporary Area */}
        <div className="flex items-center justify-between rounded-[11px] border border-[var(--hairline)] bg-[var(--bg-sidebar-solid)] p-3.5">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--bg-paper)] text-[12px] font-semibold text-[var(--text-secondary)]">
              3
            </span>
            <div>
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                暂存临时区
              </div>
              <div className="text-[11.5px] text-[var(--text-secondary)]">
                先存放到临时文件（夹）区，待日后再决定建案或归档
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onIntoTempArea();
              } finally {
                setBusy(false);
              }
            }}
            className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-[7px] bg-[var(--bg-paper)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-control)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            <Archive size={13} strokeWidth={1.6} />
            <span>放入临时区</span>
          </button>
        </div>
      </div>
    </SheetModal>
  );
};

/* ---------- 3. Smart Inbox Modal ---------- */
export const SmartInboxModal: React.FC<{
  open: boolean;
  items: InboxItem[];
  tempFiles: TempFileEntry[];
  cases: CaseSummary[];
  onClose: () => void;
  onPickNativeFiles: () => void;
  onSimulateDrop: (kind: 'matched' | 'unknown') => void;
  onDropFiles: (files: File[]) => void;
  onConfirmMatched: (item: InboxItem) => void;
  onAssignManual: (item: InboxItem, caseId: string, subFolder?: string) => void;
  onCreateCaseFromItem: (item: InboxItem) => void;
  onMoveToTemp: (item: InboxItem) => void;
}> = ({
  open,
  items,
  tempFiles,
  cases,
  onClose,
  onPickNativeFiles,
  onSimulateDrop,
  onDropFiles,
  onConfirmMatched,
  onAssignManual,
  onCreateCaseFromItem,
  onMoveToTemp,
}) => {
  const [dragOver, setDragOver] = useState(false);
  const [manualSel, setManualSel] = useState<Record<string, string>>({});
  const [manualSubSel, setManualSubSel] = useState<Record<string, string>>({});
  const [caseFoldersMap, setCaseFoldersMap] = useState<
    Record<string, { relPath: string; label: string }[]>
  >({});

  React.useEffect(() => {
    if (!open) return;
    const neededCaseIds = new Set<string>();
    for (const it of items) {
      const cid = manualSel[it.id] || cases[0]?.id;
      if (cid && !caseFoldersMap[cid]) neededCaseIds.add(cid);
    }
    neededCaseIds.forEach((cid) => {
      const c = cases.find((x) => x.id === cid);
      if (!c) return;
      backend
        .readCaseTree(c.path)
        .then((tree) => {
          setCaseFoldersMap((prev) => ({
            ...prev,
            [cid]: flattenFolderOptions(tree),
          }));
        })
        .catch(() => {});
    });
  }, [open, items, manualSel, cases, caseFoldersMap]);

  return (
    <SheetModal open={open} wide title="智能收件箱" onClose={onClose}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const dropped = Array.from(e.dataTransfer.files || []);
          if (dropped.length) onDropFiles(dropped);
        }}
        className={`mb-4 rounded-[12px] border-[1.5px] border-dashed p-5 text-center transition-colors ${
          dragOver
            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
            : 'border-[var(--accent-border)] bg-[var(--bg-subtle)]'
        }`}
      >
        <Upload
          size={20}
          strokeWidth={1.5}
          className="mx-auto mb-1.5 text-[var(--accent)]"
        />
        <div className="text-[13.5px] font-semibold">将案件材料拖放到此处</div>
        <div className="mt-1 text-[12px] text-[var(--text-secondary)]">
          自动识别归属案件与具体子目录；落盘后后台静默 Markdown 化并建立知识库关联
        </div>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {isTauri() && (
            <button
              type="button"
              onClick={onPickNativeFiles}
              className="h-[26px] rounded-[6px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              选择本机文件…
            </button>
          )}
          {!onPickNativeFiles && (
            <>
              <button
                type="button"
                onClick={() => onSimulateDrop('matched')}
                className="h-[26px] rounded-[6px] bg-[var(--bg-paper)] px-2.5 text-[12px] font-medium shadow-[var(--shadow-control)] hover:bg-[var(--bg-hover)]"
              >
                + 模拟拖入客户证据
              </button>
              <button
                type="button"
                onClick={() => onSimulateDrop('unknown')}
                className="h-[26px] rounded-[6px] bg-[var(--bg-paper)] px-2.5 text-[12px] font-medium shadow-[var(--shadow-control)] hover:bg-[var(--bg-hover)]"
              >
                + 模拟拖入无法识别文件
              </button>
            </>
          )}
        </div>
      </div>

      <div className="mb-2 text-[12px] font-semibold text-[var(--text-secondary)]">
        待确认分拣（{items.length}）
      </div>
      {items.length === 0 ? (
        <div className="rounded-[10px] border border-[var(--hairline)] py-6 text-center text-[12px] text-[var(--text-tertiary)]">
          当前收件队列已清空
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((item) => {
            const matchedCase = cases.find((c) => c.id === item.suggestedCaseId);
            const chosenCaseId = manualSel[item.id] || cases[0]?.id || '';
            return (
              <div
                key={item.id}
                className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-3.5"
              >
                <div className="mb-1.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                      <FileTypeIcon name={item.filename} size={15} />
                      <span className="truncate">{item.filename}</span>
                      <span className="shrink-0 font-normal text-[var(--text-tertiary)]">
                        ({item.sizeLabel})
                      </span>
                    </div>
                    <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                      {item.reason}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-[5px] px-2 py-0.5 text-[11px] font-medium ${
                      item.status === 'matched'
                        ? 'bg-[var(--success-soft)] text-[var(--success)]'
                        : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                    }`}
                  >
                    {item.status === 'matched' ? '已自动识别' : '未识别归属'}
                  </span>
                </div>

                {item.status === 'matched' ? (
                  <>
                    <div className="mb-2.5 rounded-[7px] bg-[var(--bg-sidebar-solid)] px-3 py-2 text-[12px]">
                      归属案件：<strong>{matchedCase?.name}</strong>
                      <br />
                      落位目录：
                      <code className="font-mono-ui">
                        {item.suggestedFolderRel}
                      </code>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onConfirmMatched(item)}
                        className="h-[28px] rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                      >
                        确认归档并后台 Markdown 化
                      </button>
                      <button
                        type="button"
                        onClick={() => onMoveToTemp(item)}
                        className="h-[28px] rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium hover:bg-[var(--bg-active)]"
                      >
                        暂存临时文件区
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="mt-2.5 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={chosenCaseId}
                        onChange={(e) => {
                          setManualSel((m) => ({ ...m, [item.id]: e.target.value }));
                          setManualSubSel((m) => ({ ...m, [item.id]: '' }));
                        }}
                        className="h-[28px] min-w-[160px] flex-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px]"
                      >
                        {cases.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={manualSubSel[item.id] ?? ''}
                        onChange={(e) =>
                          setManualSubSel((m) => ({ ...m, [item.id]: e.target.value }))
                        }
                        className="h-[28px] min-w-[160px] flex-1 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px]"
                      >
                        <option value="">案件根目录（直接放入）</option>
                        {(caseFoldersMap[chosenCaseId] || []).map((opt) => (
                          <option key={opt.relPath} value={opt.relPath}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          chosenCaseId &&
                          onAssignManual(item, chosenCaseId, manualSubSel[item.id] || '')
                        }
                        className="h-[28px] shrink-0 rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium hover:bg-[var(--bg-active)]"
                      >
                        ② 归入此已有案件
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onCreateCaseFromItem(item)}
                        className="h-[28px] rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                      >
                        ① 以此文件新建案件
                      </button>
                      <button
                        type="button"
                        onClick={() => onMoveToTemp(item)}
                        className="h-[28px] rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium hover:bg-[var(--bg-active)]"
                      >
                        ③ 放入临时文件区待日后处理
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-4 border-t border-[var(--hairline)] pt-3">
        <div className="mb-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
          临时文件区（{tempFiles.length} 份 · 待日后处理）
        </div>
        {tempFiles.length === 0 ? (
          <div className="text-[12px] text-[var(--text-tertiary)]">暂无暂存文件</div>
        ) : (
          <div className="space-y-1 text-[12px] text-[var(--text-secondary)]">
            {tempFiles.map((t) => (
              <div key={t.id} className="flex justify-between">
                <span>{t.filename}</span>
                <span className="tabular text-[var(--text-tertiary)]">
                  {t.addedAt}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </SheetModal>
  );
};

/* ---------- 4. Settings Modal ---------- */
export const SettingsModal: React.FC<{
  open: boolean;
  config: WorkspaceConfig;
  onClose: () => void;
  onSave: (next: WorkspaceConfig) => void;
}> = ({ open, config, onClose, onSave }) => {
  const [draft, setDraft] = useState<WorkspaceConfig>(config);
  const [engineInfo, setEngineInfo] = useState<{
    label: string;
    detail: string;
  } | null>(null);

  React.useEffect(() => {
    if (open) {
      setDraft(config);
      backend.getOfficeRenderEngineStatus().then(setEngineInfo).catch(() => {});
    }
  }, [open, config]);

  return (
    <SheetModal
      open={open}
      title="设置"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="h-[30px] rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12.5px] font-medium"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
            className="h-[30px] rounded-[7px] bg-[var(--accent-fill)] px-3.5 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            保存设置
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              主强调色
            </label>
            <div className="flex gap-1.5">
              {(Object.keys(ACCENT_PRESETS) as AccentKey[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setDraft((d) => ({ ...d, accent: k }))}
                  style={{
                    borderColor:
                      draft.accent === k ? `var(--accent-${k})` : 'transparent',
                  }}
                  className="flex h-[28px] flex-1 items-center justify-center gap-1.5 rounded-[7px] border-[1.5px] bg-[var(--bg-subtle)] text-[12px] font-medium"
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ background: `var(--accent-${k})` }}
                  />
                  <span>{ACCENT_PRESETS[k].label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              外观主题
            </label>
            <div className="flex gap-1.5">
              {(
                [
                  ['light', '浅色'],
                  ['dark', '深色'],
                ] as [ThemeMode, string][]
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDraft((d) => ({ ...d, theme: m }))}
                  className={`h-[28px] flex-1 rounded-[7px] text-[12px] font-medium ${
                    draft.theme === m
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {engineInfo && (
          <div className="rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-sidebar-solid)] px-3 py-2.5 text-[12px]">
            <div className="flex items-center justify-between font-medium text-[var(--text-primary)]">
              <span>Word / Office 原貌渲染引擎</span>
              <span className="rounded-[4px] bg-[var(--success-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--success)]">
                {engineInfo.label}
              </span>
            </div>
            <div className="mt-1 text-[11.5px] text-[var(--text-secondary)]">
              {engineInfo.detail}
            </div>
          </div>
        )}
      </div>
    </SheetModal>
  );
};

/* ---------- 5. Unified ⌘K Command Palette (0ms Instant Open, VS Code + Raycast) ---------- */
export const CommandPalette: React.FC<{
  open: boolean;
  cases: CaseSummary[];
  activeCaseId: string | null;
  files: TreeNode[];
  onClose: () => void;
  onSelectCase: (id: string) => void;
  onTrashCase: (c: CaseSummary) => void;
  onOpenFile: (file: TreeNode) => void;
  onNewCase: () => void;
  onOpenInbox: () => void;
}> = ({
  open,
  cases,
  activeCaseId,
  files,
  onClose,
  onSelectCase,
  onTrashCase,
  onOpenFile,
  onNewCase,
  onOpenInbox,
}) => {
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();
  const matchedCases = useMemo(
    () => cases.filter((c) => !q || c.name.toLowerCase().includes(q)),
    [cases, q]
  );
  const matchedFiles = useMemo(
    () => files.filter((f) => !q || f.name.toLowerCase().includes(q)).slice(0, 8),
    [files, q]
  );

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/20 pt-[12vh]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ boxShadow: 'var(--shadow-modal)' }}
        className="w-full max-w-[540px] overflow-hidden rounded-[12px] bg-[var(--bg-overlay)]"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--hairline)] px-3.5 py-2.5">
          <Search
            size={15}
            strokeWidth={1.6}
            className="text-[var(--text-tertiary)]"
          />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索案件、本案文件，或执行命令…"
            className="search-input-frameless flex-1 border-none bg-transparent text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
          <span className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
            Esc
          </span>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2">
          <div className="px-2 py-1 text-[11px] font-semibold text-[var(--text-tertiary)]">
            切换案件
          </div>
          {matchedCases.map((c) => (
            <div
              key={c.id}
              onClick={() => {
                onSelectCase(c.id);
                onClose();
              }}
              className={`group flex w-full cursor-pointer items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12.5px] ${
                c.id === activeCaseId
                  ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <div className="ml-2 flex shrink-0 items-center gap-2">
                <span className="tabular text-[11px] text-[var(--text-tertiary)]">
                  {c.stage} · {c.fileCount} 份
                </span>
                <button
                  type="button"
                  title="将此案件移入废纸篓"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTrashCase(c);
                  }}
                  className="hidden h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] group-hover:flex"
                >
                  <Trash2 size={12} strokeWidth={1.5} />
                </button>
              </div>
            </div>
          ))}

          {matchedFiles.length > 0 && (
            <>
              <div className="mt-2 px-2 py-1 text-[11px] font-semibold text-[var(--text-tertiary)]">
                本案文件直达
              </div>
              {matchedFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => {
                    onOpenFile(f);
                    onClose();
                  }}
                  className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FileTypeIcon name={f.name} size={14} />
                    <span className="truncate">{f.name}</span>
                  </span>
                  <span className="ml-2 shrink-0 text-[11px] text-[var(--text-tertiary)]">
                    {f.relPath.split('/').slice(0, -1).join('/')}
                  </span>
                </button>
              ))}
            </>
          )}

          <div className="mt-2 px-2 py-1 text-[11px] font-semibold text-[var(--text-tertiary)]">
            快捷操作
          </div>
          <button
            type="button"
            onClick={() => {
              onClose();
              onNewCase();
            }}
            className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus size={13} strokeWidth={1.6} />
            <span>新建案件</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenInbox();
            }}
            className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Inbox size={13} strokeWidth={1.6} />
            <span>打开智能收件箱</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/* ---------- 6. Background Markdown Knowledge Base & Full-Text Search Modal ---------- */
export const KnowledgeModal: React.FC<{
  open: boolean;
  summary: KnowledgeSummary | null;
  ocrRunning?: boolean;
  onClose: () => void;
  onResync: () => void;
  onRunLocalOcr: (mode?: OcrQueueMode) => void;
  onCancelLocalOcr?: () => void;
  onOpenOcrReview?: (initialRelPath?: string) => void;
  onSearch: (query: string) => Promise<KnowledgeSearchHit[]>;
  onJump: (relPath: string, paraIndex: number, page?: number, snippet?: string) => void;
}> = ({
  open,
  summary,
  ocrRunning = false,
  onClose,
  onResync,
  onRunLocalOcr,
  onCancelLocalOcr,
  onOpenOcrReview,
  onSearch,
  onJump,
}) => {
  const [query, setQuery] = useState('');
  const [searchState, setSearchState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const [hits, setHits] = useState<KnowledgeSearchHit[]>([]);
  const counts = getOcrCounts(summary);
  const issues = summary?.ocrIssues ?? [];
  const lastFeedback =
    summary?.lastOcrRun && summary ? formatOcrRunFeedback(summary) : null;

  const search = React.useEffectEvent(onSearch);
  const handleQuery = setQuery;
  React.useEffect(() => {
    setHits([]);
    setSearchState('idle');
    if (!open || !query.trim()) return;
    setSearchState('loading');
    let live = true;
    const timer = window.setTimeout(() => {
      search(query).then(res => {
        if (live) { setHits(res); setSearchState('done'); }
      }).catch(() => { if (live) setSearchState('failed'); });
    }, 180);
    return () => { live = false; window.clearTimeout(timer); };
  }, [query, open]);

  return (
    <SheetModal
      open={open}
      wide
      title="后台 Markdown 知识库与全案检索"
      onClose={onClose}
      footer={
        <>
          {ocrRunning && onCancelLocalOcr ? (
            <button
              type="button"
              onClick={onCancelLocalOcr}
              className="h-[28px] rounded-[7px] bg-[var(--danger-soft)] px-3 text-[12px] font-medium text-[var(--danger)] hover:opacity-90 active:scale-[0.97]"
            >
              取消本机 OCR
            </button>
          ) : (
            <>
              {counts.pending > 0 && (
                <button
                  type="button"
                  disabled={ocrRunning}
                  onClick={() => onRunLocalOcr('pending')}
                  className="tabular h-[28px] rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] active:scale-[0.97] disabled:opacity-50"
                >
                  {ocrRunning
                    ? '正在本机离线 OCR…'
                    : `运行待处理 OCR（${counts.pending} 份）`}
                </button>
              )}
              {counts.failed > 0 && (
                <button
                  type="button"
                  disabled={ocrRunning}
                  onClick={() => onRunLocalOcr('retry_failed')}
                  className="tabular h-[28px] rounded-[7px] bg-[var(--danger-soft)] px-3 text-[12px] font-medium text-[var(--danger)] hover:opacity-90 active:scale-[0.97] disabled:opacity-50"
                >
                  重试失败项（{counts.failed} 份）
                </button>
              )}
              {counts.empty > 0 && (
                <button
                  type="button"
                  disabled={ocrRunning}
                  onClick={() => onRunLocalOcr('retry_empty')}
                  className="tabular h-[28px] rounded-[7px] bg-[var(--warning-soft)] px-3 text-[12px] font-medium text-[var(--warning)] hover:opacity-90 active:scale-[0.97] disabled:opacity-50"
                >
                  重试未识别项（{counts.empty} 份）
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={onResync}
            className="h-[28px] rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12px] font-medium hover:bg-[var(--bg-active)] active:scale-[0.97]"
          >
            重新扫描同步本案 Markdown
          </button>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[9px] bg-[var(--bg-sidebar-solid)] px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)]">
        <span className="tabular flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            已索引：
            <strong className="text-[var(--text-primary)]">{counts.indexed} 份</strong>
          </span>
          {counts.pending > 0 && (
            <span className="text-[var(--warning)]">
              · 待本机 OCR：{counts.pending} 份
            </span>
          )}
          {counts.empty > 0 && (
            <span className="text-[var(--warning)]">
              · 未识别到文字待核：{counts.empty} 份
            </span>
          )}
          {counts.failed > 0 && (
            <span className="text-[var(--danger)]">
              · OCR 失败待核：{counts.failed} 份
            </span>
          )}
          {counts.ignored > 0 && (
            <button
              type="button"
              onClick={() => {
                if (onOpenOcrReview) {
                  onClose();
                  onOpenOcrReview(summary?.ignoredOcrItems?.[0]?.relPath);
                }
              }}
              className="text-[var(--text-tertiary)] underline-offset-2 hover:text-[var(--accent)] hover:underline"
            >
              · 已忽略：{counts.ignored} 份
            </button>
          )}
          {counts.nonOcr > 0 && (
            <span className="text-[var(--text-tertiary)]">
              · 非文本附件：{counts.nonOcr} 份
            </span>
          )}
        </span>
        <span className="tabular text-[11px] text-[var(--text-tertiary)]">
          镜像存本机应用数据区 · 不污染原件目录
        </span>
      </div>

      {lastFeedback && (
        <div
          className={`tabular mb-3 rounded-[9px] border px-3.5 py-2 text-[11.5px] leading-relaxed ${
            lastFeedback.tone === 'danger'
              ? 'border-[var(--danger)]/25 bg-[var(--danger-soft)] text-[var(--danger)]'
              : lastFeedback.tone === 'warning'
              ? 'border-[var(--warning)]/25 bg-[var(--warning-soft)] text-[var(--warning)]'
              : lastFeedback.tone === 'success'
              ? 'border-[var(--success)]/25 bg-[var(--success-soft)] text-[var(--success)]'
              : 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
          }`}
        >
          <div className="font-medium">{lastFeedback.headline}</div>
          {lastFeedback.detail && (
            <div className="mt-0.5 text-[11px] opacity-90">原因：{lastFeedback.detail}</div>
          )}
        </div>
      )}

      {issues.length > 0 && (
        <div className="mb-3 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-3">
          <div className="mb-2 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--text-primary)]">
            <span className="tabular">需人工核验或重试的扫描件（{issues.length} 份）</span>
            {onOpenOcrReview ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenOcrReview(issues[0]?.relPath);
                }}
                className="rounded-[6px] bg-[var(--accent-fill)] px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] active:scale-[0.97]"
              >
                弹窗逐份核查 / 忽略
              </button>
            ) : (
              <span className="text-[10.5px] font-normal text-[var(--text-tertiary)]">
                点击条目直接查看原件
              </span>
            )}
          </div>
          <div className="max-h-[150px] space-y-1.5 overflow-y-auto pr-1">
            {issues.slice(0, 30).map((item) => (
              <button
                key={item.relPath}
                type="button"
                onClick={() => {
                  onClose();
                  if (onOpenOcrReview) {
                    onOpenOcrReview(item.relPath);
                  } else {
                    onJump(item.relPath, 0);
                  }
                }}
                className="flex w-full items-start justify-between gap-2 rounded-[7px] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                    {item.fileName}
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                    {item.reason ||
                      (item.status === 'ocr_empty'
                        ? '未识别到文字，请核验原件或重试'
                        : '本机 OCR 执行失败，请重试或检查原件')}
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-[5px] px-1.5 py-0.5 text-[10px] font-medium ${
                    item.status === 'ocr_failed'
                      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                      : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                  }`}
                >
                  {item.status === 'ocr_failed' ? '失败待核' : '无文字待核'}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Full-text search across Markdown mirrors */}
      <div className="relative mb-4 flex items-center">
        <Search
          size={14}
          strokeWidth={1.5}
          className="pointer-events-none absolute left-3 text-[var(--text-tertiary)]"
        />
        <input
          value={query}
          onChange={(e) => handleQuery(e.target.value)}
          placeholder="在全案 Markdown 镜像中全文检索（例如：违约金、签收、1,280,000）…"
          className="h-[34px] w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] pl-8 pr-3 text-[13px] focus:border-[var(--accent)] focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:outline-none"
        />
      </div>

      {query.trim() ? (
        <div className="space-y-2">
          <div className="text-[11.5px] font-semibold text-[var(--text-tertiary)]">
            {searchState === 'done' ? `全文检索命中（${hits.length} 条）${hits.length >= 500 ? '，已达显示上限' : ''}` : '全文检索'}
          </div>
          {searchState === 'failed' ? (
            <p role="alert" className="text-[12px] text-[var(--danger)]">检索失败，请检查索引状态后重试。</p>
          ) : searchState !== 'done' ? (
            <p className="text-[12px] text-[var(--text-secondary)]">正在检索…</p>
          ) : hits.length === 0 ? (
            <div className="py-6 text-center text-[12px] text-[var(--text-tertiary)]">
              未检索到匹配段落
            </div>
          ) : (
            hits.map((h, i) => (
              <button
                key={i}
                type="button"
                onClick={() => {
                  onClose();
                  onJump(h.relPath, h.paraIndex, h.page, h.snippet);
                }}
                className="w-full rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-3 text-left hover:border-[var(--accent-border)]"
              >
                <div className="mb-1 flex items-center justify-between text-[12px] font-semibold text-[var(--text-primary)]">
                  <span className="flex items-center gap-1.5">
                    <FileTypeIcon name={h.fileName} size={14} />
                    <span>{h.fileName}</span>
                  </span>
                  <span className="font-mono-ui text-[11px] text-[var(--accent)]">
                    定位{h.page ? '第' + h.page + '页' : '第' + (h.paraIndex + 1) + '段'} →
                  </span>
                </div>
                <div className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {h.snippet}…
                </div>
              </button>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="text-[11.5px] font-semibold text-[var(--text-tertiary)]">
            自动建立的跨文档知识库关联（{summary?.linkCount ?? 0} 处）
          </div>
          {!summary || summary.links.length === 0 ? (
            <div className="py-6 text-center text-[12px] text-[var(--text-tertiary)]">
              暂无跨文档关联，归档更多案件材料后将自动建立
            </div>
          ) : (
            summary.links.map((lk) => (
              <button
                key={lk.id}
                type="button"
                onClick={() => {
                  onClose();
                  onJump(lk.sourceRelPath, lk.paraIndex);
                }}
                className="w-full rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-3 text-left hover:border-[var(--accent-border)]"
              >
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  {lk.title}
                </div>
                <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  {lk.detail}
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </SheetModal>
  );
};


/* ---------- 7. Delete / Remove Case Confirmation Modal ---------- */
export const DeleteCaseModal: React.FC<{
  target: CaseSummary | null;
  onClose: () => void;
  onConfirm: (deleteLocal: boolean) => Promise<void>;
}> = ({ target, onClose, onConfirm }) => {
  const [deleteLocal, setDeleteLocal] = useState(false);
  const [busy, setBusy] = useState(false);

  React.useEffect(() => {
    if (target) {
      setDeleteLocal(false);
      setBusy(false);
    }
  }, [target]);

  if (!target) return null;

  return (
    <SheetModal
      open={Boolean(target)}
      title="删除 / 移除案件"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="h-[30px] rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12.5px] font-medium hover:bg-[var(--bg-active)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(deleteLocal);
              } finally {
                setBusy(false);
              }
            }}
            className={`h-[30px] rounded-[7px] px-3.5 text-[12.5px] font-medium text-white disabled:opacity-50 ${
              deleteLocal
                ? 'bg-[var(--danger)] hover:opacity-90'
                : 'bg-[var(--accent-fill)] hover:bg-[var(--accent-hover)]'
            }`}
          >
            {busy
              ? '处理中…'
              : deleteLocal
              ? '确认移除并删除本地文件夹'
              : '仅从 Folion 列表中移除'}
          </button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div className="rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-sidebar-solid)] px-3.5 py-2.5">
          <div className="text-[13px] font-semibold text-[var(--text-primary)]">
            {target.name}
          </div>
          <div className="font-mono-ui mt-1 break-all text-[11px] text-[var(--text-tertiary)]">
            {target.path}
          </div>
        </div>

        <div className="space-y-2">
          <label
            className={`flex cursor-pointer items-start gap-2.5 rounded-[9px] border p-3 transition-colors ${
              !deleteLocal
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--hairline)] bg-[var(--bg-paper)]'
            }`}
          >
            <input
              type="radio"
              name="delMode"
              checked={!deleteLocal}
              onChange={() => setDeleteLocal(false)}
              className="mt-0.5"
            />
            <div>
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                仅从 Folion 移除（保留本地文件及文件夹）
              </div>
              <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                仅从软件案件列表中移除，您电脑原文件夹内的全部材料完好无损。
              </div>
            </div>
          </label>

          <label
            className={`flex cursor-pointer items-start gap-2.5 rounded-[9px] border p-3 transition-colors ${
              deleteLocal
                ? 'border-[var(--danger)] bg-[var(--danger-soft)]'
                : 'border-[var(--hairline)] bg-[var(--bg-paper)]'
            }`}
          >
            <input
              type="radio"
              name="delMode"
              checked={deleteLocal}
              onChange={() => setDeleteLocal(true)}
              className="mt-0.5"
            />
            <div>
              <div className="text-[12.5px] font-semibold text-[var(--danger)]">
                同步删除本地文件及文件夹
              </div>
              <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                优先移入废纸篓；若位于 iCloud/同步盘受限目录则直接删除本地文件夹，请确认不再需要这些文件。
              </div>
            </div>
          </label>
        </div>
      </div>
    </SheetModal>
  );
};


/* ---------- 8. Clean React Text Input Modal (replaces WKWebView-broken window.prompt) ---------- */
export const TextInputModal: React.FC<{
  open: boolean;
  title: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: (value: string) => void | Promise<void>;
}> = ({
  open,
  title,
  label,
  initialValue = '',
  placeholder = '',
  confirmLabel = '确定',
  onClose,
  onConfirm,
}) => {
  const [val, setVal] = useState(initialValue);
  const [busy, setBusy] = useState(false);

  React.useEffect(() => {
    if (open) {
      setVal(initialValue);
      setBusy(false);
    }
  }, [open, initialValue]);

  const submit = async () => {
    const trimmed = val.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onConfirm(trimmed);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <SheetModal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="h-[30px] rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12.5px] font-medium hover:bg-[var(--bg-active)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy || !val.trim()}
            onClick={submit}
            className="h-[30px] rounded-[7px] bg-[var(--accent-fill)] px-3.5 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <div>
        <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
          {label}
        </label>
        <input
          autoFocus
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => {
            if (isImeKey(e.nativeEvent)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={placeholder}
          className="h-[34px] w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3 text-[13px] focus:border-[var(--accent)] focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:outline-none"
        />
      </div>
    </SheetModal>
  );
};

/* ---------- 9. Clean React Confirm Modal (replaces WKWebView-broken window.confirm) ---------- */
export const ConfirmModal: React.FC<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}> = ({
  open,
  title,
  message,
  confirmLabel = '确认',
  danger = false,
  onClose,
  onConfirm,
}) => {
  const [busy, setBusy] = useState(false);

  React.useEffect(() => {
    if (open) setBusy(false);
  }, [open]);

  return (
    <SheetModal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="h-[30px] rounded-[7px] bg-[var(--bg-subtle)] px-3 text-[12.5px] font-medium hover:bg-[var(--bg-active)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } finally {
                setBusy(false);
              }
            }}
            className={`h-[30px] rounded-[7px] px-3.5 text-[12.5px] font-medium text-white disabled:opacity-50 ${
              danger
                ? 'bg-[var(--danger)] hover:opacity-90'
                : 'bg-[var(--accent-fill)] hover:bg-[var(--accent-hover)]'
            }`}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <p className="m-0 whitespace-pre-line text-[13px] leading-relaxed text-[var(--text-secondary)]">
        {message}
      </p>
    </SheetModal>
  );
};
