import type {Utterance} from './hearingSessions';

export const identityOnly = (reason?: string) => /^(发言人|身份)待核$/.test(reason || '');

function separate(line: Utterance) {
  return line.speaker === '多人待核：' || line.text === '〔未识别出文字〕' ||
    /多人待核|多人同时|多人发言|重叠|交叠|混合人声|请补录|缺口|人声不清/.test(
      [line.reviewReason, line.matchReason].join(' ')
    );
}

function textReview(line: Utterance) {
  if (!identityOnly(line.reviewReason)) return line.reviewReason;
  return line.alternativeText || line.additionalText ? '文字待核' : undefined;
}

export function correctIdentity(line: Utterance, speaker: string, role: Utterance['role']): Utterance {
  const confirmed = !/^(身份待核|发言人待核|多人待核|未知|说话人[：:])/.test(speaker);
  return {...line, speaker, role, matchReason: '人工更正',
    reviewReason: confirmed ? textReview(line) : line.reviewReason};
}

// A later voice match corrects identity only. Never use chronology or a
// shared display name as a substitute for an explicit unbound cluster ID.
export function backfillVoice(lines: Utterance[], current: Utterance, ids?: string[]) {
  if (!ids?.length || !current.recordingId || !current.clusterId || current.clusterId.startsWith('unbound-') ||
      current.singleSpeaker || separate(current) || /^(身份待核|发言人待核|未知|说话人：)/.test(current.speaker)) return lines;
  const allowed = new Set(ids.filter(id => /^unbound-\S+$/.test(id)));
  if (!allowed.size) return lines;
  const found = new Set<string>();
  for (const line of lines) {
    const id = line.clusterId;
    if (!id || line.recordingId !== current.recordingId || !allowed.has(id)) continue;
    if (found.has(id)) allowed.delete(id);
    found.add(id);
  }
  return lines.map(line => {
    if (!line.clusterId || !allowed.has(line.clusterId) || line.recordingId !== current.recordingId ||
        line.matchReason === '人工更正' || line.speaker !== '身份待核：' || separate(line)) return line;
    return {
      ...line, clusterId: current.clusterId, speaker: current.speaker, role: current.role,
      matchReason: '后续声纹确认', identityBackfilled: true, reviewReason: textReview(line),
    };
  });
}

// Single-speaker mode is an explicit presentation choice. It provides no
// biometric verification and must never inherit an inferred litigation role.
export function asSingleSpeaker(line: Utterance, name: string, lines: Utterance[]): Utterance {
  if (!line.recordingId || !name || separate(line)) return line;
  const clusterId = 'solo-' + line.recordingId;
  const manual = lines.find(entry => entry.recordingId === line.recordingId &&
    entry.clusterId === clusterId && entry.matchReason === '人工更正');
  return {
    ...line, clusterId, singleSpeaker: true, voiceContinuation: undefined,
    speaker: manual?.speaker ?? name, role: manual?.role ?? 'other',
    matchReason: manual ? '人工更正' : '单人连续发言 · 本次手动指定',
    reviewReason: identityOnly(line.reviewReason) && !line.shortSpeechPending ? '文字待核' : textReview(line),
  };
}
