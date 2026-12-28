import type { CaseProceeding, CaseSummary } from '../types';

export type ExtractedProfile = {
  summary: CaseSummary;
  secondary: Partial<Pick<CaseProceeding, 'role' | 'caseNumber' | 'court' | 'coreIssues' | 'nextMilestone'>> | null;
};

// A missing role is recoverable. Never replace an unreadable list with a default
// proceeding or promote a later record to primary during a background update.
function load(caseId: string): { list: CaseProceeding[]; damaged: boolean } {
  const list: CaseProceeding[] = [];
  try {
    const data = JSON.parse(localStorage.getItem(`clearfolio_proceedings_${caseId}`) ?? '[]');
    if (Array.isArray(data)) {
      const ids = new Set<string>();
      const conflicts = new Set<string>();
      for (const item of data) {
        if (!item || typeof item.id !== 'string' || !item.id || typeof item.stage !== 'string') continue;
        if (ids.has(item.id)) conflicts.add(item.id);
        ids.add(item.id);
        if (['role','caseNumber','court','coreIssues','nextMilestone','boundFolderRel'].some(
          key => item[key] != null && typeof item[key] !== 'string'
        )) continue;
        list.push({ ...item, role: item.role ?? '' });
      }
      const unique = list.filter(item => !conflicts.has(item.id));
      return { list: unique, damaged: unique.length !== data.length };
    }
  } catch {
    // A failed storage read also blocks writeback.
  }
  return { list: [], damaged: true };
}

export function readProceedings(caseId: string) {
  return load(caseId).list;
}

export function canSaveProceedings(caseId: string) {
  return !load(caseId).damaged;
}

export function writeProceedings(caseId: string, list: CaseProceeding[]) {
  if (!canSaveProceedings(caseId)) return false;
  try {
    localStorage.setItem(`clearfolio_proceedings_${caseId}`, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function proceedingCase(summary: CaseSummary, proc: CaseProceeding): CaseSummary {
  return { ...summary, stage: proc.stage, role: proc.role, caseNumber: proc.caseNumber ?? '',
    court: proc.court, coreIssues: proc.coreIssues, nextMilestone: proc.nextMilestone };
}

export function mergeExtractedProfile(list: CaseProceeding[], origin: CaseProceeding, result: ExtractedProfile) {
  const index = list.findIndex(p => p.id === origin.id);
  if (index < 0 || (index > 0) !== Boolean(result.secondary)) return null;
  const current = list[index];
  if (current.stage !== origin.stage || current.boundFolderRel !== origin.boundFolderRel) return null;
  const fields = result.secondary ?? result.summary;
  const next = { ...current };
  // A later manual edit wins over a slow model response.
  if (!result.secondary && result.summary.stage) next.stage = result.summary.stage;
  for (const key of ['role', 'caseNumber', 'court', 'coreIssues', 'nextMilestone'] as const) {
    if (current[key] === origin[key] && fields[key]) next[key] = fields[key];
  }
  return list.map((item, i) => i === index ? next : item);
}

// Explicit manual changes win over an AI response that landed during the write.
// Keep concurrent edits to untouched fields and siblings, including folder moves.
export function applyProceedingEdit(
  caseId: string, edited: CaseProceeding, original: CaseProceeding, committed?: CaseSummary,
) {
  const { list, damaged } = load(caseId);
  if (damaged || !list.some(p => p.id === original.id)) return null;
  return list.map(p => {
    if (p.id !== original.id) return p;
    const merged = { ...p };
    for (const key of ['stage', 'role', 'caseNumber', 'court', 'coreIssues', 'nextMilestone', 'boundFolderRel'] as const) {
      if (edited[key] !== original[key]) Object.assign(merged, { [key]: edited[key] });
    }
    // A primary save writes all six fields, including fields an AI response
    // could have changed while this request was waiting for the file lock.
    if (committed) {
      for (const field of profileFields) merged[field] = committed[field] ?? '';
    }
    return merged;
  });
}

const profileFields = ['stage', 'role', 'caseNumber', 'court', 'coreIssues', 'nextMilestone'] as const;
const sharedFields = ['ourParty', 'opposingParty', 'claimAmount', 'causeOfAction'] as const;
export type SharedMetadata = Pick<CaseSummary, typeof sharedFields[number]>;

// Compare with the form's opening snapshot, not an AI refresh that happened
// while it was open. An empty string is an intentional field clear.
export function sharedEdits(original: SharedMetadata, edited: SharedMetadata) {
  const patch: Partial<SharedMetadata> = {};
  for (const key of sharedFields) {
    if ((original[key] ?? '') !== (edited[key] ?? '')) patch[key] = edited[key] ?? '';
  }
  return patch;
}

export function onlyBindingChanged(
  summary: CaseSummary, original: CaseProceeding, next: CaseProceeding, meta: SharedMetadata,
) {
  return original.boundFolderRel !== next.boundFolderRel &&
    profileFields.every(key => (next[key] ?? '') === (original[key] ?? '')) &&
    sharedFields.every(key => (summary[key] ?? '') === (meta[key] ?? ''));
}

const activeWrites = new Set<string>();
const journalKey = (id: string, kind: string) => `clearfolio_pending_profile_${kind}_${id}`;

// The native file and localStorage cannot share a transaction. Keep the old
// primary visible until commit, and record the pre-write disk values so a
// restart can distinguish an interrupted call from a completed native write.
export function beginProfileWrite(
  summary: CaseSummary, list: CaseProceeding[], primary: boolean, kind: 'manual' | 'ai',
  edited?: CaseProceeding, shared?: SharedMetadata,
) {
  const key = journalKey(summary.id, kind);
  if (activeWrites.has(key) || !list.length || !canSaveProceedings(summary.id)) return null;
  if (kind === 'ai' && activeWrites.has(journalKey(summary.id, 'manual'))) return null;
  // Probe the actual storage key without replacing a newer sibling with the
  // form's snapshot. Seed a first proceeding only when no list exists yet.
  const cacheKey = `clearfolio_proceedings_${summary.id}`;
  try {
    const previous = localStorage.getItem(cacheKey);
    localStorage.setItem(cacheKey, previous && JSON.parse(previous).length ? previous : JSON.stringify(list));
  } catch { return null; }
  if (!primary) {
    activeWrites.add(key);
    return () => { activeWrites.delete(key); };
  }
  const before = Object.fromEntries(profileFields.map(k => [k, summary[k] ?? '']));
  try {
    const binding = edited && edited.boundFolderRel !== list[0].boundFolderRel ? {
      from: list[0].boundFolderRel ?? '',
      to: edited.boundFolderRel ?? '',
      expected: Object.fromEntries([...profileFields, ...sharedFields]
        .map(k => [k, (({ ...edited, ...shared })[k] ?? '').trim().replace(/[\r\n]/g, ' ')] as const)
        .filter(([k, value]) => value !== (summary[k] ?? ''))),
    } : undefined;
    localStorage.setItem(key, JSON.stringify({ id: list[0].id, before, binding }));
  } catch { return null; }
  activeWrites.add(key);
  return (recover: boolean) => {
    activeWrites.delete(key);
    if (!recover) {
      try { localStorage.removeItem(key); } catch { /* reconciled on next open */ }
    }
  };
}

export function recoverProfile(summary: CaseSummary) {
  const { list, damaged } = load(summary.id);
  if (damaged || !list.length) return;
  const first = { ...list[0] };
  const keys: string[] = [];
  for (const kind of ['manual', 'ai']) {
    const key = journalKey(summary.id, kind);
    if (activeWrites.has(key)) continue;
    try {
      const entry = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (entry?.id !== first.id || !profileFields.every(k => typeof entry.before?.[k] === 'string')) continue;
      for (const field of profileFields) {
        const value = summary[field] ?? '';
        if (value !== entry.before[field]) first[field] = value;
      }
      // A changed directory has no equivalent in the file. Replay it only
      // when the native metadata commit is visible and the binding hasn't moved.
      const binding = entry.binding;
      if (binding && typeof binding.to === 'string' && (first.boundFolderRel ?? '') === binding.from &&
          binding.expected && typeof binding.expected === 'object' &&
          [...profileFields, ...sharedFields].some(k => k in binding.expected) &&
          [...profileFields, ...sharedFields].every(k => !(k in binding.expected) ||
            (summary[k] ?? '').trim().replace(/[\r\n]/g, ' ') === binding.expected[k])) {
        first.boundFolderRel = binding.to || undefined;
      }
      keys.push(key);
    } catch { /* leave unreadable entries intact */ }
  }
  if (!keys.length) return;
  list[0] = first;
  const saved = writeProceedings(summary.id, list);
  if (saved) {
    for (const key of keys) {
      try { localStorage.removeItem(key); } catch { /* retry on next open */ }
    }
  }
  return { list, saved };
}

// Manual commits span the case file and the entire local proceeding list.
// Serialize writers across windows before comparing either snapshot.
export async function withProfileCommit<T>(caseId: string, save: () => Promise<T>, notify: (s:string)=>void): Promise<T | false> {
  if (!navigator.locks?.request) {
    notify('无法取得跨窗口保存锁，未写入案件资料，请保留当前输入');
    return false;
  }
  try {
    return await navigator.locks.request('clearfolio_profile_' + caseId, save);
  } catch (error) {
    notify('未能保存案件资料，请保留当前输入。' + String(error));
    return false;
  }
}

// Only the original in-memory seed may initialize an empty list. A persisted
// proceeding with the same id can disappear while another window is editing.
export function proceedingsForWrite(id: string, seed?: CaseProceeding) {
  const { list, damaged } = load(id);
  if (damaged) return null;
  return list.length ? list : seed ? [seed] : null;
}

export function profileChangedElsewhere(id: string, visible: CaseProceeding[], target: string, seed?: CaseProceeding) {
  const {list, damaged} = load(id);
  const prior = visible.findIndex(p => p.id === target);
  const now = list.findIndex(p => p.id === target);
  if (!damaged && !list.length && seed && visible.length === 1 && visible[0] === seed && prior === 0) return false;
  if (damaged || prior < 0 || now < 0 || (prior === 0) !== (now === 0)) return true;
  return visible[prior].boundFolderRel !== list[now].boundFolderRel ||
    profileFields.some(k => (visible[prior][k] ?? '') !== (list[now][k] ?? ''));
}
