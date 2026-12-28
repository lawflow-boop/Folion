import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { WorkspaceConfig } from '../types';

export type FlushSettings = () => Promise<boolean>;

export function useSettingsDraft(
  config: WorkspaceConfig,
  onSave: (next: WorkspaceConfig, silent: boolean) => Promise<void>,
  flushRef: Ref<FlushSettings>,
) {
  const [draft, setDraft] = useState(config);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [autoSavedAt, setAutoSavedAt] = useState('');
  const next = draft;
  const latest = useRef({ next, onSave });
  const saved = useRef(JSON.stringify(next));
  const inFlight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    latest.current = { next, onSave };
  }, [next, onSave]);

  // Accept a late bootstrap or a normalized native response only while the draft is clean.
  useEffect(() => {
    if (JSON.stringify(latest.current.next) !== saved.current) return;
    saved.current = JSON.stringify(config);
    setDraft(config);
  }, [config]);

  const flush = useCallback<FlushSettings>(() => {
    window.clearTimeout(timer.current);
    if (inFlight.current) return inFlight.current;
    if (JSON.stringify(latest.current.next) === saved.current) return Promise.resolve(true);

    const write = async () => {
      setSaving(true);
      setSaveFailed(false);
      try {
        // A close can join an autosave. Drain later edits before allowing navigation.
        while (JSON.stringify(latest.current.next) !== saved.current) {
          const snapshot = latest.current;
          await snapshot.onSave(snapshot.next, true);
          saved.current = JSON.stringify(snapshot.next);
        }
        setAutoSavedAt(new Date().toTimeString().slice(0, 8));
        return true;
      } catch {
        setSaveFailed(true);
        return false;
      } finally {
        setSaving(false);
      }
    };
    inFlight.current = write().finally(() => { inFlight.current = null; });
    return inFlight.current;
  }, []);

  useImperativeHandle(flushRef, () => flush, [flush]);
  useEffect(() => {
    if (JSON.stringify(next) === saved.current) {
      setSaveFailed(false);
      return;
    }
    if (inFlight.current) return;
    timer.current = window.setTimeout(() => void flush(), 400);
    return () => window.clearTimeout(timer.current);
  }, [next, flush]);

  return { draft, setDraft, next, saving, autoSavedAt, saveFailed, flush };
}
