import { useEffect, useState } from 'react';
import { canReadLegacyHearing, withHearingLock } from '../lib/hearingSessions';

type Kind = 'chat' | 'suggestions';
type Entry = { id: string; loading: boolean };

function decode<T extends Entry>(raw: string | null, kind: Kind) {
  const items: T[] = [];
  const ids = new Set<string>();
  let damaged = false;
  try {
    const list = JSON.parse(raw ?? '[]');
    if (!Array.isArray(list)) throw new Error('庭审历史格式错误');
    for (const item of list) {
      const fields = kind === 'chat' ? ['query','answer'] : ['question','answerText','speaker'];
      if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) ||
          fields.some(key => typeof item[key] !== 'string') ||
          (item.time != null && typeof item.time !== 'string') ||
          !Array.isArray(item.cites) || item.cites.some((cite: {label?: string} | null) =>
            !cite || typeof cite.label !== 'string')) {
        damaged = true;
        continue;
      }
      ids.add(item.id);
      items.push(item);
    }
  } catch {
    damaged = true;
  }
  return { items, damaged };
}

function openHistory<T extends Entry>(kind: Kind, caseId: string, proceedingId: string) {
  const prefix = 'clearfolio_hearing_' + kind + '_' + caseId;
  const key = prefix + '_' + proceedingId;
  let raw: string | null = null;
  let legacy = false;
  try {
    raw = localStorage.getItem(key);
    if (raw === null && canReadLegacyHearing(caseId, proceedingId)) {
      raw = localStorage.getItem(prefix);
      legacy = raw !== null;
    }
  } catch {
    // Reading alone must never publish an empty fallback.
  }
  const items = decode<T>(raw, kind).items.map(item => ({...item, loading:false}));
  return { key, items, cursor: { saved: items, initial: items, legacy } };
}

// Each window owns the entries it creates. Only apply edits made since
// this window's last successful write, preserving independent additions.
export function useHearingHistory<T extends Entry>(
  kind: Kind, caseId: string, proceedingId: string, notify: (message: string) => void
) {
  const [view, setView] = useState(() => openHistory<T>(kind, caseId, proceedingId));
  const key = 'clearfolio_hearing_' + kind + '_' + caseId + '_' + proceedingId;
  if (view.key !== key) setView(openHistory<T>(kind, caseId, proceedingId));
  const update = (edit: (items: T[]) => T[]) => {
    setView(previous => previous.key === key ? {...previous, items:edit(previous.items)} : previous);
  };
  useEffect(() => {
    const {items, cursor} = view;
    if (items === cursor.initial || view.key !== key) return;
    void withHearingLock(caseId, proceedingId, () => {
      if (items === cursor.saved) return;
      const raw = localStorage.getItem(key);
      const disk = decode<T>(raw, kind);
      const prior = new Map(cursor.saved.map(item => [item.id,item]));
      const local = new Map(items.map(item => [item.id,item]));
      const records = new Map((raw === null && cursor.legacy ? cursor.initial : disk.items).map(item => [item.id,item]));
      for (const id of prior.keys()) if (!local.has(id)) records.delete(id);
      const added: T[] = [];
      for (const item of items) {
        if (prior.get(item.id) === item) continue;
        if (records.has(item.id)) records.set(item.id, item);
        else if (!prior.has(item.id)) added.push(item);
      }
      const merged = kind === 'chat' ? [...records.values(), ...added] : [...added, ...records.values()].slice(0,8);
      if (disk.damaged && raw !== null) {
        localStorage.setItem('clearfolio_recovery_' + crypto.randomUUID() + '_' + key, raw);
      }
      localStorage.setItem(key, JSON.stringify(merged));
      cursor.legacy = false;
      cursor.saved = items;
    }, key).catch(() => notify((kind === 'chat' ? '庭审对话' : '庭审建议') + '未能保存，请检查本机存储空间和窗口锁'));
  }, [view, key, caseId, proceedingId, kind, notify]);
  return [view.items, update] as const;
}
