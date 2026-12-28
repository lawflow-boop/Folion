import type { HearingSession, Utterance } from './hearingSessions';

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const byId = <T extends {id:string}>(items:T[]) => new Map(items.map(item=>[item.id,item]));

// Keep the disk order. Independent edits and newly appended lines can be
// combined. Never guess which wording wins when the same line was changed.
function mergeLines(base: Utterance[], local: Utterance[], disk: Utterance[]) {
  const before = byId(base), mine = byId(local), fresh = byId(disk);
  if ([base, local, disk].some(lines => lines.some(l => !l.id)) ||
      before.size !== base.length || mine.size !== local.length || fresh.size !== disk.length) return null;
  for (const [id, original] of before) {
    const a = mine.get(id), b = fresh.get(id);
    if (same(a, original) || same(a, b)) continue;
    if (!same(b, original)) return null;
    if (a) fresh.set(id, a);
    else fresh.delete(id);
  }
  for (const [id, line] of mine) {
    if (before.has(id)) continue;
    if (fresh.has(id) && !same(fresh.get(id), line)) return null;
    fresh.set(id, line);
  }
  return [...fresh.values()];
}

export function mergeHearingSessions(base: HearingSession[], local: HearingSession[], disk: HearingSession[]) {
  const before = byId(base), mine = byId(local), fresh = byId(disk);
  for (const [id, old] of before) {
    // Apply an explicit deletion only if nobody else edited the record.
    if (!mine.has(id) && same(old, fresh.get(id))) fresh.delete(id);
  }
  for (const item of local) {
    const old = before.get(item.id), remote = fresh.get(item.id);
    if (same(item, old) || same(item, remote)) continue;
    if (same(old, remote)) {
      fresh.set(item.id, item);
      continue;
    }
    if (old && remote) {
      const lines = mergeLines(old.lines, item.lines, remote.lines);
      const renamed = old.title !== item.title;
      if (lines && (!renamed || remote.title === old.title || remote.title === item.title)) {
        fresh.set(item.id, {...remote, title: renamed ? item.title : remote.title, lines});
        continue;
      }
    }
    // Conflicting edits, including edits to a remotely deleted session,
    // remain recoverable without silently replacing the other version.
    // A lost acknowledgement may replay the same conflicting edit against
    // its old snapshot. Compare the complete recovery copy except its new ID.
    const draft = {...item, title:item.title + '（恢复草稿）'};
    if ([...fresh.values()].some(saved => saved.id !== item.id &&
        !before.has(saved.id) && same({...saved, id:item.id}, draft))) continue;
    const id = crypto.randomUUID();
    fresh.set(id, {...draft, id});
  }
  return [...fresh.values()];
}
