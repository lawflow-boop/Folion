import { serializeRecord } from './outputIntegrity';
import type { CaseUiState } from '../types';
import { backend, isTauri } from './backend';
import { commitVisible } from './storageVisibility';
import { CaseSaveQueue } from './caseSaveQueue';

export const initialFolders = [
  '0.程序文书（收）',
  '1.我方诉辩文件',
  '3.我方证据/0.原始材料',
  '6.庭审事宜/1.庭前准备',
];

// The last snapshot remains available in this window until its own write
// succeeds. An earlier acknowledgement must not clear a later draft.
export class ReadingState {
  private readonly draftBase = new Map<string, string>();
  private readonly writes = new CaseSaveQueue();
  private readonly pending = new Map<string, CaseUiState>();
  private readonly earlyDrafts = new Map<string, string>();

  editWhileLoading(id: string, text: string) {
    this.earlyDrafts.set(id, text);
  }

  restoredDraft(id: string, saved: CaseUiState | null) {
    const draft = this.earlyDrafts.get(id) ?? saved?.piDraft ?? '';
    this.earlyDrafts.delete(id);
    return draft;
  }

  async load(id: string) {
    await this.writes.wait(id);
    const pending = this.pending.get(id);
    if (pending) return pending;
    const disk = await backend.loadCaseUiState(id);
    this.draftBase.set(id, disk?.piDraft ?? '');
    return disk;
  }

  save(id: string, view: CaseUiState, notify: (msg: string) => void) {
    this.pending.set(id, view);
    return this.writes.enqueue(id, () => serializeRecord('folion-reading-' + id, async () => {
      const latest = (await backend.loadCaseUiState(id))?.piDraft ?? '';
      const base = this.draftBase.get(id) ?? '';
      if (latest !== base && view.piDraft !== latest && view.piDraft !== base) {
        throw new Error('另一个窗口已更改草稿');
      }
      // An unrelated tab change must not republish a stale draft.
      const piDraft = view.piDraft === base ? latest : view.piDraft;
      await backend.saveCaseUiState(id, {...view, piDraft});
      if (piDraft === view.piDraft) this.draftBase.set(id, piDraft);
      if (this.pending.get(id) === view) this.pending.delete(id);
    })).catch(err => {
      if (this.pending.get(id) === view) notify('阅卷现场保存失败，草稿暂留在当前窗口，请勿关闭（' + String(err).slice(0,48) + '）');
    });
  }
}

// The origin lock covers the entire read/append/write, never the model call.
export async function withHistoryLock(id: string, commit: () => Promise<void>) {
  if (!navigator.locks?.request) throw new Error('缺少窗口锁，无法安全更新历史会话');
  await navigator.locks.request('folion-pi-history-' + id, () =>
    isTauri() ? commit() : commitVisible('clearfolio_pi_' + id, commit)
  );
}
