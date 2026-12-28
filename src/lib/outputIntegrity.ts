import type { CaseDeliverablesStore, DeliverableItem } from '../types';
import { CaseSaveQueue } from './caseSaveQueue';

// All panels in a window share the queue. A browser lock also covers
// other windows, but never a model request or a slow document render.
const writes = new CaseSaveQueue();
export function serializeRecord(key: string, commit: () => Promise<void>) {
  return writes.enqueue(key, async () => {
    if (typeof globalThis.navigator?.locks?.request === 'function') {
      await navigator.locks.request(key, commit);
    } else if (typeof window === 'undefined') {
      await commit();
    } else {
      throw new Error('缺少跨窗口锁，暂不能安全更新记录');
    }
  });
}

const str = (value: unknown): value is string => typeof value === 'string';
const optional = (value: unknown) => value == null || str(value);
function validItem(key: string, item: DeliverableItem | undefined) {
  if (!item || item.key !== key || !str(item.content) ||
      !['idle','queued','running','done','error'].includes(item.status) ||
      ![item.aiOriginalContent,item.updatedAt,item.editedAt,item.error,item.engine].every(optional)) return false;
  const {cites, timelineEvents, graphData, exportedFiles} = item;
  if (!Array.isArray(cites) || !cites.every(c => str(c?.label) && str(c.relPath) && Number.isInteger(c.paraIndex))) return false;
  if (timelineEvents != null && (!Array.isArray(timelineEvents) || !timelineEvents.every(e =>
      str(e?.date) && str(e.title) && [e.detail,e.party,e.sourceFile,e.relPath].every(optional)))) return false;
  if (graphData != null && (!Array.isArray(graphData.nodes) || !Array.isArray(graphData.edges) ||
      !graphData.nodes.every(n => str(n?.id) && str(n.label) && optional(n.role)) ||
      !graphData.edges.every(e => str(e?.from) && str(e.to) && str(e.label) &&
        [e.amount,e.sourceFile,e.relPath].every(optional)))) return false;
  return exportedFiles == null || (Array.isArray(exportedFiles) && exportedFiles.every(f =>
    str(f?.fileName) && str(f.relPath) && str(f.absPath) && str(f.exportedAt)));
}

export function validateResults(store: CaseDeliverablesStore) {
  if (!Object.entries(store.items).every(([key,item])=>validItem(key,item))) {
    throw new Error('自动成果正文、引文或附件记录异常，已保护原记录');
  }
}

// Export history alone must not invalidate an edit. Compare the source
// content too, since older records only have second-resolution timestamps.
export function sameResult(a?: DeliverableItem,b?: DeliverableItem) {
  if (!a || !b) return a === b;
  return a.content === b.content && a.updatedAt === b.updatedAt &&
    a.editedByUser === b.editedByUser && a.aiOriginalContent === b.aiOriginalContent &&
    JSON.stringify(a.cites) === JSON.stringify(b.cites) &&
    a.fileSignature === b.fileSignature &&
    JSON.stringify(a.sourceFingerprints) === JSON.stringify(b.sourceFingerprints) &&
    JSON.stringify(a.timelineEvents) === JSON.stringify(b.timelineEvents) &&
    JSON.stringify(a.graphData) === JSON.stringify(b.graphData);
}
