import { describe, expect, it } from 'vitest';
import { CaseSaveQueue } from '../../src/lib/caseSaveQueue';

describe('case save queue', () => {
  it('reports each failed write and still saves the next snapshot in order', async () => {
    const queue = new CaseSaveQueue();
    const writes: string[] = [];
    const first = queue.enqueue('one', async () => {
      await Promise.resolve();
      writes.push('failed');
      throw new Error('disk full');
    });
    const retry = queue.enqueue('one', async () => { writes.push('saved'); });
    await expect(first).rejects.toThrow('disk full');
    await retry;
    await queue.wait('one');
    expect(writes).toEqual(['failed', 'saved']);
  });

  it('does not acknowledge a pending save or delay a different case', async () => {
    const queue = new CaseSaveQueue();
    let finish!: () => void;
    const first = new Promise<void>((resolve) => { finish = resolve; });
    const writes: string[] = [];
    const pending = queue.enqueue('one', () => first).then(() => writes.push('one'));
    await queue.enqueue('two', async () => { writes.push('two'); });
    expect(writes).toEqual(['two']);
    finish();
    await pending;
    expect(writes).toEqual(['two', 'one']);
  });
});
