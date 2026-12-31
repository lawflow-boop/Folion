import { commitVisible } from './storageVisibility';
import { mergeHearingSessions } from './hearingMerge';

export type SpeakerRole = 'judge' | 'ours' | 'opposing' | 'other';

export interface Utterance {
  originalMixedText?:string;
  separatedTrack?:1|2;
  continuation?: boolean;
  voiceContinuation?: boolean;
  identityBackfilled?: boolean;
  singleSpeaker?: boolean;
  id: string;
  clusterId?: string;
  recordingId?: string; // Local merge boundary, independent of the native recording task.
  shortSpeechPending?: boolean;
  reviewReason?: string;
  alternativeText?: string;
  additionalText?: string | null;
  candidateSources?: string[];
  role: SpeakerRole;
  speaker: string;
  matchReason?: string;
  text: string;
  time: string;
  lastSpeechTime?: string; // Latest source segment, while time remains the start shown to the user.
  updatedAtMs?: number;
}

export interface HearingSession {
  id: string;
  title: string;
  createdAt: string;
  lines: Utterance[];
}

export function mapLegacyRole(role: string): SpeakerRole {
  if (role === 'us' || role === 'ours') return 'ours';
  if (role === 'them' || role === 'opposing') return 'opposing';
  if (role === 'judge') return 'judge';
  return 'other';
}

export function createDefaultSession(index = 1): HearingSession {
  return {
    id: `hearing-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: `第 ${index} 次庭审`,
    createdAt: new Date().toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }),
    lines: [],
  };
}

// A recovered view must never be written back by the mount effect.
const recovered = new WeakSet<HearingSession[]>();

function decode(raw: string) {
  const sessions: HearingSession[] = [];
  let damaged = false;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error();
    for (const item of parsed) {
      if (!item || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' ||
          !Array.isArray(item.lines) || sessions.some(s => s.id === item.id)) {
        damaged = true;
        continue;
      }
      // Older recorders could reuse IDs. Keep the first reference stable
      // and reserve even later IDs before repairing a collision. Two windows
      // reading the same snapshot must assign the same per-row keys.
      const reserved = new Set(item.lines.map((row: Utterance | null) => row?.id));
      const used = new Set<string>();
      let serial = 0;
      const lines: Utterance[] = [];
      for (const line of item.lines) {
        if (!line || typeof line.text !== 'string' || typeof line.speaker !== 'string') {
          damaged = true;
          continue;
        }
        let id = line.id;
        if (typeof id !== 'string' || !id.trim() || used.has(id)) {
          damaged = true;
          do { id = 'recovered-line-' + ++serial; } while (reserved.has(id));
        }
        used.add(id);
        lines.push({ ...line, id, role: mapLegacyRole(line.role) });
      }
      sessions.push({ ...item, lines });
    }
  } catch {
    damaged = true;
  }
  if (!sessions.length) sessions.push(createDefaultSession());
  if (damaged) recovered.add(sessions);
  return sessions;
}

// The base follows the particular immutable view that was edited. A late
// callback or another window cannot advance the base of an older edit.
type Sessions = HearingSession[];
type Snapshot = {key: string; raw: string | null; original: Sessions};
const snapshots = new WeakMap<Sessions, Snapshot>();
const pendingEdits = new Map<string, Sessions>();
// Edits can queue while a different window holds the lock. Follow the
// immediate predecessor until its write resolves, then release that history.
const predecessors = new WeakMap<Sessions, Sessions>();

function track(sessions: Sessions, snapshot: Snapshot) {
  snapshots.set(sessions, snapshot);
  return sessions;
}

export function editSessionView(previous: Sessions, next: Sessions) {
  const snapshot = snapshots.get(previous);
  if (!snapshot || next === previous) return next;
  predecessors.set(next, previous);
  return track(next, snapshot);
}

function rebase(sessions: Sessions, key: string, raw: string | null, target?: string) {
  const base = snapshots.get(sessions);
  if (!base || base.key !== key) return sessions;
  if (base.raw === raw) return sessions;
  const fresh = raw === null ? [] : decode(raw);
  if (recovered.has(fresh)) return null;
  // Do not revive an explicitly removed import target. An unsaved new
  // session, however, has no counterpart in the persisted base.
  if (target && base.original.some(s=>s.id === target) && !fresh.some(s=>s.id === target)) return null;
  const merged = mergeHearingSessions(base.original, sessions, fresh);
  return merged.length ? track(merged, {key,raw,original:fresh}) : null;
}

// The old, case-only key for "A_proc-1" is also the current key for
// proceeding "proc-1" of case "A". Never guess the owner of that fallback.
export function canReadLegacyHearing(caseId: string, proceedingId: string) {
  return proceedingId === 'proc-1' && !/_proc-[^_]+$/.test(caseId);
}

export function loadCaseSessions(caseId: string, proceedingId = 'proc-1'): Sessions {
  const prefix = `clearfolio_hearing_sessions_${caseId}`;
  const key = `${prefix}_${proceedingId}`;
  try {
    const raw = localStorage.getItem(key);
    const draft = pendingEdits.get(key);
    if (draft) {
      const merged = rebase(draft, key, raw) ?? draft;
      pendingEdits.set(key, merged);
      return merged;
    }
    let source = raw;
    if (source === null && canReadLegacyHearing(caseId, proceedingId)) {
      source = localStorage.getItem(prefix);
      if (source === null && !/^(?:sessions|chat|suggestions)_/.test(caseId)) {
        const legacy = localStorage.getItem(`clearfolio_hearing_${caseId}`);
        if (legacy !== null) source = JSON.stringify([{...createDefaultSession(),lines:JSON.parse(legacy)}]);
      }
    }
    const sessions = source === null ? [createDefaultSession()] : decode(source);
    return track(sessions, {key,raw,original:raw === null ? [] : sessions});
  } catch {
    return pendingEdits.get(key) ?? decode('');
  }
}

export type TranscriptUpdate = {
  caseId: string;
  proceedingId?: string;
  sessionId: string;
  apply: (lines: Utterance[]) => Utterance[];
};

export function persistTranscript(update: TranscriptUpdate, current?: Sessions) {
  const {caseId, proceedingId, sessionId, apply} = update;
  const sessions = current ?? loadCaseSessions(caseId, proceedingId);
  if (!sessions.some(s => s.id === sessionId)) return null;
  // Stable utterance IDs survive retries, including a lost acknowledgement.
  // An already persisted manual edit with that ID always wins.
  const next = sessions.map(s => {
    if (s.id !== sessionId) return s;
    const applied = apply(s.lines);
    // A legacy recorder could reuse IDs. Never compact the existing prefix.
    // Relabel-only and merged utterance updates retain their original shape.
    if (applied.length <= s.lines.length || s.lines.some((old,i) => old.id !== applied[i].id)) {
      return { ...s, lines: applied };
    }
    const lines = applied.slice(0, s.lines.length);
    const seen = new Set(s.lines.map(line => line.id));
    for (const line of applied.slice(s.lines.length)) {
      if (line.id && seen.has(line.id)) continue;
      lines.push(line);
      seen.add(line.id);
    }
    return { ...s, lines };
  });
  return writeSessionView(caseId, editSessionView(sessions, next), proceedingId, sessionId);
}

export function saveCaseSessions(caseId: string, sessions: Sessions, proceedingId = 'proc-1') {
  return writeSessionView(caseId, sessions, proceedingId) !== null;
}

// All UI writers, including background live recognition and imports, share
// one origin-wide lock per proceeding. The storage transaction is synchronous.
export async function withHearingLock<T>(caseId: string, proceedingId: string | undefined, commit: () => T, storageKey?: string) {
  const name = `clearfolio_hearing_sessions_${caseId}_${proceedingId ?? 'proc-1'}`;
  if (!navigator.locks?.request) throw new Error('缺少跨窗口锁，暂不能安全保存庭审记录');
  return await navigator.locks.request(name, () => commitVisible(storageKey ?? name, commit));
}

export function writeSessionView(caseId: string, sessions: Sessions, proceedingId = 'proc-1', target?: string) {
  if (recovered.has(sessions)) return null;
  const key = `clearfolio_hearing_sessions_${caseId}_${proceedingId}`;
  const previous = predecessors.get(sessions);
  if (previous) {
    predecessors.delete(sessions);
    const latest = snapshots.get(previous);
    if (latest) track(sessions, latest);
  }
  const base = snapshots.get(sessions);
  if (base && base.key !== key) return null;
  let view = sessions;
  try {
    const raw = localStorage.getItem(key);
    if (!base) track(sessions, {key, raw, original:raw === null ? [] : decode(raw)});
    const next = rebase(sessions, key, raw, target);
    if (!next) {
      if (!target) pendingEdits.set(key, sessions);
      return null;
    }
    view = next;
    const original = snapshots.get(view)!.original;
    const serialized = JSON.stringify(view);
    if (raw !== serialized) {
      // The recovered list itself cannot be published on mount. Only an
      // explicit change can replace it, and only after a successful backup.
      if (raw !== null && recovered.has(original)) {
        localStorage.setItem(`clearfolio_recovery_${crypto.randomUUID()}_${key}`, raw);
      }
      localStorage.setItem(key, serialized);
    }
    pendingEdits.delete(key);
    // A queued successor was derived from the local version. It must still
    // merge remote-only changes, even if this write has already seen them.
    if (view !== sessions) track(sessions, {key,raw:JSON.stringify(sessions),original:sessions});
    return track(view, {key,raw:serialized,original:view});
  } catch {
    // A failed import has its own retry action. Retaining it here too
    // would apply the imported text twice.
    if (!target) pendingEdits.set(key, view);
    return null;
  }
}
