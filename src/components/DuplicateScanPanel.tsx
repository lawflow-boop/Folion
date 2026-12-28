import {useLayoutEffect, useRef, useState} from 'react';
import {CheckCircle2, Fingerprint, Loader2, Trash2} from 'lucide-react';
import type {DuplicateFileItem, DuplicateGroup} from '../types';
import {backend} from '../lib/backend';

type Choice = {group: DuplicateGroup; selected: DuplicateFileItem; retained: DuplicateFileItem};
interface Props {
  casePath: string;
  onOpen: (relPath: string) => void;
  onRemoved: (path: string) => Promise<unknown>;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
  formatBytes: (bytes: number) => string;
}

export function DuplicateScanPanel({casePath, onOpen, onRemoved, onRefresh, onToast, formatBytes}: Props) {
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState<'scan' | 'remove' | null>(null);
  const generation = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => () => { generation.current++; }, []);
  useLayoutEffect(() => {
    if (choice && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      cancel.current?.focus();
    }
  }, [choice]);

  const scan = async () => {
    const id = ++generation.current;
    setGroups(null);
    setError('');
    setBusy('scan');
    try {
      const result = await backend.scanCaseDuplicates(casePath);
      if (generation.current === id) setGroups(result);
    } catch (err) {
      if (generation.current === id) setError('查重未完成。' + String(err));
    } finally {
      if (generation.current === id) setBusy(null);
    }
  };

  const confirm = async () => {
    if (!choice || busy) return;
    const {selected, retained, group} = choice;
    const id = ++generation.current;
    setBusy('remove');
    setChoice(null);
    setGroups(null);
    let moved = false;
    try {
      await backend.trashDuplicate(casePath, selected.relPath, retained.relPath, group.hash, group.sizeBytes);
      moved = true;
      await onRemoved(selected.path);
      await onRefresh();
      if (id !== generation.current) return;
      onToast('已移入废纸篓：' + selected.name);
      await scan();
    } catch (err) {
      if (id !== generation.current) return;
      setError((moved ? '已移入废纸篓，但目录刷新失败。' : '移除未完成。') + String(err));
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3">
        <span className="text-[12px] text-[var(--text-secondary)]">
          按文件内容核对，包含空文件。跳过隐藏项、临时锁文件和符号链接。移除前请核对保留的文件。
        </span>
        <button type="button" disabled={!!busy} onClick={() => void scan()}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Fingerprint size={13} />}
          {busy === 'scan' ? '计算指纹中…' : busy === 'remove' ? '正在核对副本…' : '开始全案查重'}
        </button>
      </div>
      {error ? (
        <p role="alert" className="break-words text-[12px] text-[var(--danger)]">{error}</p>
      ) : groups === null ? (
        !busy && <p className="py-10 text-center text-[12px] text-[var(--text-secondary)]">开始扫描后会在这里列出内容相同的文件</p>
      ) : groups.length === 0 ? (
        <div role="status" className="flex items-center justify-center gap-2 py-10 text-[var(--success)]">
          <CheckCircle2 size={16} />已扫描的材料中未发现完全重复的文件
        </div>
      ) : groups.map((group, i) => (
        <div key={group.hash} className="overflow-hidden rounded-[9px] border border-[var(--hairline)]">
          <div className="tabular flex justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11.5px]">
            <span className="font-semibold text-[var(--text-primary)]">重复组 #{i + 1} · {group.files.length} 份完全相同</span>
            <span className="text-[var(--text-secondary)]">单份 {formatBytes(group.sizeBytes)} · SHA-256 {group.hash.slice(0, 12)}…</span>
          </div>
          <div className="divide-y divide-[var(--hairline)]">
            {group.files.map(file => {
              const other = (item: DuplicateFileItem) => item.path !== file.path;
              const retained = group.files.find(other);
              return (
                <div key={file.path} className="flex items-center justify-between gap-2 px-3 py-2">
                  <button type="button" title={file.relPath} onClick={() => onOpen(file.relPath)}
                    className="min-w-0 flex-1 truncate text-left text-[12px] text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline">
                    {file.relPath}
                  </button>
                  {retained && (
                    <button type="button" onClick={() => setChoice({group, selected:file, retained})}
                      className="flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--danger)]/30 px-2 py-1 text-[11px] text-[var(--danger)] hover:bg-[var(--danger-soft)]">
                      <Trash2 size={12} />移入废纸篓
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
      {choice && (
        <dialog ref={dialog} role="alertdialog" aria-label="核对重复文件" aria-describedby="duplicate-paths"
          onCancel={() => setChoice(null)}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Escape') { e.preventDefault(); setChoice(null); }
          }}
          className="fixed inset-0 m-auto w-[460px] max-w-[90vw] space-y-3 rounded-[14px] bg-[var(--bg-overlay)] p-5 text-[var(--text-primary)] shadow-[var(--shadow-modal)] backdrop:bg-[var(--bg-active)]">
          <h2 className="text-[15px] font-semibold">核对重复文件</h2>
          <div id="duplicate-paths" className="space-y-2 break-all text-[13px]">
            <p>移入废纸篓　{choice.selected.relPath}</p>
            <p>保留文件　{choice.retained.relPath}</p>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" ref={cancel} onClick={() => setChoice(null)}
              className="h-7 rounded-[7px] bg-[var(--bg-subtle)] px-3">取消</button>
            <button type="button" disabled={!!busy} onClick={() => void confirm()}
              className="h-7 rounded-[7px] bg-[var(--danger)] px-3 text-white disabled:opacity-45">确认移入废纸篓</button>
          </div>
        </dialog>
      )}
    </div>
  );
}
