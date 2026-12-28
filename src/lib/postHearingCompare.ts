export type PostHearingDecision =
  | 'pending'
  | 'consistent'
  | 'objection'
  | 'self_corrected'
  | 'suspected_omission';

export interface PostHearingUtteranceRef {
  id: string;
  speaker: string;
  text: string;
  time: string;
}

export interface OfficialTranscriptEntry {
  index: number; // 1-based
  page?: number;
  text: string;
}

export interface PostHearingSpeechMatch {
  utteranceId: string;
  utteranceTextSnapshot: string;
  officialChanged?: boolean;
  officialIndex?: number;
  officialPage?: number;
  decision: PostHearingDecision;
  note: string;
  updatedAt: string;
}

export interface PostHearingUnrecordedNote {
  id: string;
  officialIndex: number;
  officialPage?: number;
  officialExcerpt: string;
  officialChanged?: boolean;
  note: string;
  updatedAt: string;
}

export interface PostHearingCompareStore {
  caseId: string;
  proceedingId: string;
  sessionId: string;
  sessionTitle: string;
  officialFilePath?: string;
  officialFileName?: string;
  officialRawText: string;
  speechMatches: Record<string, PostHearingSpeechMatch>;
  unrecordedNotes: PostHearingUnrecordedNote[];
  updatedAt: string;
}

export interface PostHearingStats {
  totalSpeeches: number;
  pendingSpeeches: number;
  staleSpeeches: number;
  consistentCount: number;
  objectionCount: number;
  selfCorrectedCount: number;
  omissionCount: number;
  unrecordedCount: number;
  attentionCount: number;
}

export const DECISION_LABELS: Record<PostHearingDecision, string> = {
  pending: '待复核',
  consistent: '一致',
  objection: '笔录异议',
  self_corrected: '本场更正',
  suspected_omission: '疑似漏记',
};

export function postHearingStorageKey(
  caseId: string,
  proceedingId: string,
  sessionId: string
): string {
  return `folion_post_hearing_v1_${caseId}_${proceedingId}_${sessionId}`;
}

export function createEmptyPostHearingStore(
  caseId: string,
  proceedingId: string,
  sessionId: string,
  sessionTitle: string
): PostHearingCompareStore {
  return {
    caseId,
    proceedingId,
    sessionId,
    sessionTitle,
    officialRawText: '',
    speechMatches: {},
    unrecordedNotes: [],
    updatedAt: '',
  };
}

// Invalid JSON, mismatched ownership and partially corrupt nested records
// must never be replaced by the empty editor shown after a failed read.
function validRecord(value: unknown, caseId: string, proceedingId: string, sessionId: string): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Partial<PostHearingCompareStore>;
  const matches = record.speechMatches;
  const notes = record.unrecordedNotes;
  return (record.caseId === undefined || record.caseId === caseId) &&
    (record.proceedingId === undefined || record.proceedingId === proceedingId) &&
    (record.sessionId === undefined || record.sessionId === sessionId) &&
    typeof record.officialRawText === 'string' &&
    (record.sessionTitle === undefined || typeof record.sessionTitle === 'string') &&
    (record.officialFilePath === undefined || typeof record.officialFilePath === 'string') &&
    (record.officialFileName === undefined || typeof record.officialFileName === 'string') &&
    !!matches && typeof matches === 'object' && !Array.isArray(matches) &&
    Object.entries(matches).every(([id, m]) => m && m.utteranceId === id &&
      typeof m.utteranceTextSnapshot === 'string' && typeof m.note === 'string' &&
      (m.officialPage === undefined || Number.isInteger(m.officialPage)) &&
      (m.officialIndex === undefined || Number.isInteger(m.officialIndex)) &&
      Object.prototype.hasOwnProperty.call(DECISION_LABELS, m.decision)) &&
    Array.isArray(notes) && notes.every(n => n && typeof n.id === 'string' &&
      Number.isInteger(n.officialIndex) && typeof n.officialExcerpt === 'string' && typeof n.note === 'string');
}

export function postHearingReadable(caseId: string, proceedingId: string, sessionId: string) {
  try {
    const raw = localStorage.getItem(postHearingStorageKey(caseId, proceedingId, sessionId));
    return raw === null || validRecord(JSON.parse(raw), caseId, proceedingId, sessionId);
  } catch {
    return false;
  }
}

// Remember the exact bytes from which the editor was opened. A retry must
// compare against that version, even if a different session was opened in between.
const revisions = new WeakMap<PostHearingCompareStore, string | null>();

export function postHearingChanged(base: PostHearingCompareStore) {
  try {
    const key = postHearingStorageKey(base.caseId, base.proceedingId, base.sessionId);
    return (revisions.get(base) ?? null) !== localStorage.getItem(key);
  } catch { return true; }
}

export function loadPostHearingStore(
  caseId: string,
  proceedingId: string,
  sessionId: string,
  sessionTitle: string
): PostHearingCompareStore {
  try {
    const raw = localStorage.getItem(postHearingStorageKey(caseId, proceedingId, sessionId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PostHearingCompareStore>;
      if (!validRecord(parsed, caseId, proceedingId, sessionId)) {
        return createEmptyPostHearingStore(caseId, proceedingId, sessionId, sessionTitle);
      }
      const loaded = {
        caseId,
        proceedingId,
        sessionId,
        sessionTitle: parsed.sessionTitle || sessionTitle,
        officialFilePath: parsed.officialFilePath,
        officialFileName: parsed.officialFileName,
        officialRawText: typeof parsed.officialRawText === 'string' ? parsed.officialRawText : '',
        speechMatches:
          parsed.speechMatches && typeof parsed.speechMatches === 'object'
            ? parsed.speechMatches
            : {},
        unrecordedNotes: Array.isArray(parsed.unrecordedNotes) ? parsed.unrecordedNotes : [],
        updatedAt: parsed.updatedAt || '',
      };
      revisions.set(loaded, raw);
      return loaded;
    }
  } catch {
    // ignore corrupted local storage entry
  }
  return createEmptyPostHearingStore(caseId, proceedingId, sessionId, sessionTitle);
}

export function savePostHearingStore(store: PostHearingCompareStore, base?: PostHearingCompareStore): boolean {
  if (!postHearingReadable(store.caseId, store.proceedingId, store.sessionId)) return false;
  if (base && postHearingChanged(base)) return false;
  try {
    const raw = JSON.stringify({ ...store, updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }) });
    localStorage.setItem(postHearingStorageKey(store.caseId, store.proceedingId, store.sessionId), raw);
    revisions.set(store, raw);
    return true;
  } catch {
    return false;
  }
}

export function replaceOfficialTranscript(
  store: PostHearingCompareStore, text: string,
  file?: {path: string; name: string},
): PostHearingCompareStore {
  const path = file?.path ?? store.officialFilePath;
  if (path === store.officialFilePath && text === store.officialRawText) return store;
  // An index in a different version of a transcript is not a stable link.
  // Retain the user's opinion, but never print it beside the new entry.
  const speechMatches = Object.fromEntries(Object.entries(store.speechMatches).map(([id, match]) => [
    id, match.officialIndex || match.officialPage || match.decision !== 'pending'
      ? { ...match, officialChanged: true, officialIndex: undefined, officialPage: undefined }
      : match,
  ]));
  return {
    ...store, officialRawText: text, officialFilePath: path,
    officialFileName: file?.name ?? store.officialFileName, speechMatches,
    unrecordedNotes: store.unrecordedNotes.map(note => ({ ...note, officialChanged: true })),
  };
}

/**
 * Parse court official transcript text into 1-based numbered entries, preserving page markers
 * such as `第 2 页`, `--- 第2页 ---`, `=== Page 2 ===`, `[P2]`.
 */
export function parseOfficialTranscriptEntries(rawText: string): OfficialTranscriptEntry[] {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const out: OfficialTranscriptEntry[] = [];
  let currentPage: number | undefined = 1;
  let hasExplicitPage = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const pageMatch =
      trimmed.match(/^[=\-*#\s]*第\s*(\d{1,4})\s*页(?:\s*\/\s*共\s*\d+\s*页)?[=\-*#\s]*$/) ||
      trimmed.match(/^[=\-*#\s]*Page\s+(\d{1,4})[=\-*#\s]*$/i) ||
      trimmed.match(/^\[P(\d{1,4})\]$/i);
    if (pageMatch) {
      currentPage = Number(pageMatch[1]);
      hasExplicitPage = true;
      continue;
    }

    // Skip pure horizontal rules
    if (/^[-=_—]{3,}$/.test(trimmed)) continue;

    out.push({
      index: out.length + 1,
      page: hasExplicitPage ? currentPage : undefined,
      text: trimmed,
    });
  }
  return out;
}

/**
 * Stale-comparison invariant: if the underlying local hearing utterance was edited after
 * comparison was recorded, mark the comparison stale ("更正后待复核") until re-confirmed.
 */
export function isSpeechMatchStale(
  match: PostHearingSpeechMatch | undefined,
  utterance: PostHearingUtteranceRef
): boolean {
  if (!match) return false;
  return !!match.officialChanged || match.utteranceTextSnapshot.trim() !== utterance.text.trim();
}

export function computePostHearingStats(
  utterances: PostHearingUtteranceRef[],
  store: PostHearingCompareStore
): PostHearingStats {
  let pendingSpeeches = 0;
  let staleSpeeches = 0;
  let consistentCount = 0;
  let objectionCount = 0;
  let selfCorrectedCount = 0;
  let omissionCount = 0;

  for (const u of utterances) {
    const m = store.speechMatches[u.id];
    if (!m || m.decision === 'pending') {
      pendingSpeeches += 1;
      continue;
    }
    if (isSpeechMatchStale(m, u)) {
      staleSpeeches += 1;
      continue;
    }
    if (m.decision === 'consistent') consistentCount += 1;
    else if (m.decision === 'objection') objectionCount += 1;
    else if (m.decision === 'self_corrected') selfCorrectedCount += 1;
    else if (m.decision === 'suspected_omission') omissionCount += 1;
  }

  const unrecordedCount = store.unrecordedNotes.length;
  const attentionCount = staleSpeeches + objectionCount + omissionCount + unrecordedCount;

  return {
    totalSpeeches: utterances.length,
    pendingSpeeches,
    staleSpeeches,
    consistentCount,
    objectionCount,
    selfCorrectedCount,
    omissionCount,
    unrecordedCount,
    attentionCount,
  };
}

export interface CasePostHearingAttentionItem {
  proceedingId: string;
  sessionId: string;
  sessionTitle: string;
  objectionCount: number;
  omissionCount: number;
  staleCount: number;
  unrecordedCount: number;
  officialFileName?: string;
}

/**
 * Scan all persisted post-hearing comparison stores for a case so the unified CasePendingDrawer
 * can surface pending objections, suspected omissions, and stale post-hearing checks.
 */
export function scanCasePostHearingAttention(caseId: string): CasePostHearingAttentionItem[] {
  const prefix = `folion_post_hearing_v1_${caseId}_`;
  const out: CasePostHearingAttentionItem[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      let store: PostHearingCompareStore;
      try { store = JSON.parse(raw); } catch { continue; }
      if (store?.caseId !== caseId || !Array.isArray(store.unrecordedNotes) || !store.speechMatches ||
          k !== postHearingStorageKey(caseId, store.proceedingId, store.sessionId)) continue;
      // Load corresponding session utterances if available to detect stale edits
      let utterances: PostHearingUtteranceRef[] = [];
      try {
        const sessRaw = localStorage.getItem(
          `clearfolio_hearing_sessions_${store.caseId}_${store.proceedingId}`
        );
        if (sessRaw) {
          const sessions = JSON.parse(sessRaw) as {
            id: string;
            title: string;
            lines?: PostHearingUtteranceRef[];
          }[];
          const found = sessions.find((s) => s.id === store.sessionId);
          if (found?.lines) utterances = found.lines;
        }
      } catch {
        // ignore
      }

      // Isolate malformed records so one bad session cannot hide later ones.
      if (typeof store.proceedingId !== 'string' || typeof store.sessionId !== 'string' ||
          !Array.isArray(utterances) || !utterances.every(u => u && typeof u.text === 'string') ||
          (store.sessionTitle != null && typeof store.sessionTitle !== 'string') ||
          (store.officialFileName != null && typeof store.officialFileName !== 'string')) continue;
      if (Object.keys(store.speechMatches).length &&
          !validRecord(store, caseId, store.proceedingId, store.sessionId)) continue;
      const stats = computePostHearingStats(utterances, store);
      if (stats.attentionCount > 0) {
        out.push({
          proceedingId: store.proceedingId,
          sessionId: store.sessionId,
          sessionTitle: store.sessionTitle || '庭审场次',
          objectionCount: stats.objectionCount,
          omissionCount: stats.omissionCount,
          staleCount: stats.staleSpeeches,
          unrecordedCount: stats.unrecordedCount,
          officialFileName: store.officialFileName,
        });
      }
    }
  } catch {
    // ignore
  }
  return out;
}

/**
 * Generate a clean, formal Chinese legal checklist for court transcript review & correction requests.
 */
export function buildPostHearingObjectionReport(
  meta: {
    caseName: string;
    proceedingStage: string;
    sessionTitle: string;
  },
  utterances: PostHearingUtteranceRef[],
  store: PostHearingCompareStore
): string {
  const entries = parseOfficialTranscriptEntries(store.officialRawText);
  const entryMap = new Map(entries.map((e) => [e.index, e]));
  const stats = computePostHearingStats(utterances, store);

  const lines: string[] = [];
  lines.push(`庭审笔录核对与补正意见清单`);
  lines.push('');
  lines.push(`案件名称：${meta.caseName}`);
  lines.push(`程序与场次：${meta.proceedingStage} · ${meta.sessionTitle}`);
  lines.push(
    `对照正式笔录：${store.officialFileName || (store.officialRawText.trim() ? '粘贴的正式笔录文本' : '尚未载入')}`
  );
  lines.push(
    `核对统计：本场发言共 ${stats.totalSpeeches} 条；一致 ${stats.consistentCount} 条、笔录异议 ${stats.objectionCount} 条、疑似漏记 ${stats.omissionCount} 条、本场更正 ${stats.selfCorrectedCount} 条、更正后待复核 ${stats.staleSpeeches} 条、本场未记录（正式笔录另载）${stats.unrecordedCount} 条。`
  );
  lines.push('说明：本清单仅供我方律师内部复核及依法向法庭申请补正使用，未自动对外提交。');
  lines.push('');

  const objectionsAndOmissions = utterances
    .map((u, idx) => ({ u, seq: idx + 1, match: store.speechMatches[u.id] }))
    .filter(
      ({ u, match }) =>
        match &&
        !isSpeechMatchStale(match, u) &&
        (match.decision === 'objection' || match.decision === 'suspected_omission')
    );

  lines.push('一、拟申请补正事项（笔录异议与疑似漏记）');
  if (objectionsAndOmissions.length === 0) {
    lines.push('暂无已登记的笔录异议或疑似漏记事项。');
  } else {
    objectionsAndOmissions.forEach(({ u, seq, match }, idx) => {
      if (!match) return;
      const official = match.officialIndex ? entryMap.get(match.officialIndex) : undefined;
      const loc = match.officialPage
        ? `正式笔录第 ${match.officialPage} 页${match.officialIndex ? `第 ${match.officialIndex} 条` : ''}`
        : match.officialIndex
        ? `正式笔录第 ${match.officialIndex} 条`
        : '未指定正式笔录条目';
      lines.push(
        `${idx + 1}. 【${DECISION_LABELS[match.decision]}】原场次发言第 ${seq} 条（${u.time}）｜${loc}`
      );
      lines.push(`   我方记录：${u.speaker}${u.text}`);
      if (official) {
        lines.push(`   正式笔录：${official.text}`);
      }
      if (match.note.trim()) {
        lines.push(`   核对及补正意见：${match.note.trim()}`);
      }
    });
  }
  lines.push('');

  lines.push('二、正式笔录有载而本场未记录条目');
  if (store.unrecordedNotes.length === 0) {
    lines.push('暂无。');
  } else {
    store.unrecordedNotes.forEach((n, idx) => {
      const loc = n.officialChanged ? '原笔录条目（来源已变更，待复核）' : n.officialPage
        ? `正式笔录第 ${n.officialPage} 页第 ${n.officialIndex} 条`
        : `正式笔录第 ${n.officialIndex} 条`;
      lines.push(`${idx + 1}. ${loc}：${n.officialExcerpt}`);
      if (n.note.trim()) {
        lines.push(`   核对意见：${n.note.trim()}`);
      }
    });
  }
  lines.push('');

  const staleItems = utterances
    .map((u, idx) => ({ u, seq: idx + 1, match: store.speechMatches[u.id] }))
    .filter(({ u, match }) => isSpeechMatchStale(match, u));
  if (staleItems.length > 0) {
    lines.push('三、发言更正后待重新复核事项');
    staleItems.forEach(({ u, seq, match }, idx) => {
      if (match?.officialChanged) {
        lines.push(`${idx + 1}. 正式笔录已更改，第 ${seq} 条发言须重新关联并复核。原意见：${match.note || '无'}`);
        return;
      }
      lines.push(
        `${idx + 1}. 原场次发言第 ${seq} 条（${u.time}）在比对后已发生修改，原判定为「${
          match ? DECISION_LABELS[match.decision] : ''
        }」，现行记录为：${u.speaker}${u.text}`
      );
    });
    lines.push('');
  }

  return lines.join('\n');
}
