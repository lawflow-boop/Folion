import type { Utterance } from './hearingSessions';

// A decoder loop or an echoed prompt is an option to inspect, not a
// reliable starting draft. Keep the original text in the review editor.
export function unreliableText(line:Utterance) {
  return /疑似重复或串词|混入转写提示词|混入无关字幕/.test(line.reviewReason || '');
}

export function reviewLabel(line: Utterance) {
  const reason = line.reviewReason;
  if (line.voiceContinuation && /^(发言人|身份)待核$/.test(reason || '')) {
    return line.shortSpeechPending ? '短句待核' : '文字待核';
  }
  if (!reason) return line.shortSpeechPending ? '短句待核' : '';
  return (line.shortSpeechPending ? '短句待核 · ' : '待核 · ') + reason;
}

function reliable(line: Utterance) {
  return !!line.recordingId && !!line.clusterId && !line.clusterId.startsWith('unbound-') &&
    !/^(身份待核|发言人待核|多人待核|未知)/.test(line.speaker) &&
    !/多人|重叠|交叠|请补录|人声不清/.test(line.reviewReason || '') &&
    (line.voiceContinuation === true || line.identityBackfilled || line.singleSpeaker || (!line.shortSpeechPending && !/身份待核|发言人待核/.test(line.reviewReason || '')));
}

function seconds(time: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) return null;
  const [hours, minutes, rest] = time.split(':').map(Number);
  return (hours * 60 + minutes) * 60 + rest;
}

function withinSpeechWindow(left: Utterance, right: Utterance) {
  // Recognition can finish in bursts, well after the actual speaker took a pause.
  const start = seconds(left.lastSpeechTime ?? left.time);
  const end = seconds(right.time);
  if (start !== null && end !== null) return (end - start + 86400) % 86400 <= 30;
  if (right.continuation) return true;
  return left.updatedAtMs != null && right.updatedAtMs != null &&
    right.updatedAtMs >= left.updatedAtMs && right.updatedAtMs - left.updatedAtMs <= 30_000;
}

// Styling only. These independent rows must never inherit a voice, role or timestamp.
export function compactInterjection(previous: Utterance[] | undefined, line: Utterance) {
  const last = previous?.at(-1);
  return !!last && !!line.recordingId && line.recordingId === last.recordingId &&
    !!line.shortSpeechPending && !line.voiceContinuation && line.role === 'other' &&
    line.speaker === '身份待核：' && !!line.clusterId?.startsWith('unbound-') &&
    !/多人|重叠|交叠|请补录/.test(line.reviewReason || '') &&
    /^[嗯呃啊唔][。！？!?，,…]*$/.test(line.text.trim()) &&
    (previous?.some(part => reliable(part) && !part.shortSpeechPending && part.text.trim().length >= 8) ||
      (last.shortSpeechPending === true && !!last.clusterId?.startsWith('unbound-') &&
        !/多人|重叠|交叠|请补录/.test(last.reviewReason || ''))) &&
    withinSpeechWindow(last, line);
}

// Neither matching display names nor a continuation flag alone identifies a speaker.
export function sameHearingTurn(left: Utterance, right: Utterance) {
  if (!reliable(left) || !reliable(right) || left.clusterId !== right.clusterId ||
      left.recordingId !== right.recordingId || left.role !== right.role || left.speaker !== right.speaker ||
      (left.matchReason === '人工更正') !== (right.matchReason === '人工更正')) return false;
  return (left.singleSpeaker && right.singleSpeaker) || withinSpeechWindow(left, right);
}

// Retain the source punctuation. A forced boundary is not a pause, and a
// presumed pause must never turn part of an amount into a separate number.
export function boundaryText(left: Utterance, right: Utterance) {
  if (right.continuation || /[\s。！？!?，,、；;：:…（(“「《]$/.test(left.text) ||
      /^[\s。！？!?，,、；;：:…）)”」》]/.test(right.text)) return '';
  if (/[0-9０-９零〇一二三四五六七八九十百千万亿两点.＋+-]$/.test(left.text) &&
      /^[0-9０-９零〇一二三四五六七八九十百千万亿两点.元年月日号时分秒%％]/.test(right.text)) return '';
  return ' ';
}

export function mergeOrAppendUtterance(prev: Utterance[], incoming: Utterance, editing: string | null): Utterance[] {
  const last = prev.at(-1);
  // An edited line loses its machine timestamp and remains independently editable.
  if (!last || last.identityBackfilled || last.singleSpeaker || incoming.singleSpeaker || last.id === editing || last.updatedAtMs == null || incoming.updatedAtMs == null ||
      last.matchReason === '人工更正' || reviewLabel(last) || reviewLabel(incoming) ||
      !sameHearingTurn(last, incoming)) return [...prev, incoming];
  return [...prev.slice(0, -1), {
    ...last,
    text: last.text + boundaryText(last, incoming) + incoming.text,
    lastSpeechTime: incoming.lastSpeechTime ?? incoming.time,
    updatedAtMs: incoming.updatedAtMs,
  }];
}

export function groupHearingLines(lines: Utterance[]): Utterance[][] {
  const turns: Utterance[][] = [];
  for (const line of lines) {
    const current = turns.at(-1);
    if (current && sameHearingTurn(current[current.length - 1], line)) current.push(line);
    else turns.push([line]);
  }
  return turns;
}

export function hearingTranscript(lines: Utterance[], target: 'copy' | 'chat') {
  return groupHearingLines(lines).map(turn => {
    const first = turn[0];
    if (target === 'chat' && turn.every(reviewLabel)) return `[${first.time}]（原话待核，已省略）`;
    const header = target === 'copy' ? `- [${first.time}] **${first.speaker}**` : `[${first.time}] ${first.speaker}`;
    return header + turn.map((line, index) => {
      const label = reviewLabel(line);
      if (label && target === 'chat') return '（原话待核，已省略）';
      const join = index && !(target === 'chat' && reviewLabel(turn[index - 1]))
        ? boundaryText(turn[index - 1], line) : '';
      return join + (label ? '【' + label + '】' : '') + (unreliableText(line)?'〔原话待核〕':line.text);
    }).join('');
  }).join('\n');
}
