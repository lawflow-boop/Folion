/** Serialize snapshots per case. A failed write rejects its caller, never the next write. */
export class CaseSaveQueue {
  private readonly pending = new Map<string, Promise<void>>();

  wait(caseId: string): Promise<void> {
    return this.pending.get(caseId) ?? Promise.resolve();
  }

  enqueue(caseId: string, write: () => Promise<void>): Promise<void> {
    const result = this.wait(caseId).then(write);
    const settle = () => {
      if (this.pending.get(caseId) === tail) this.pending.delete(caseId);
    };
    const tail = result.then(settle, settle);
    this.pending.set(caseId, tail);
    return result;
  }
}
