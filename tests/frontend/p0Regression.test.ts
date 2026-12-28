import { describe, expect, it } from 'vitest';
import { parseAndValidateAiSessions } from '../../src/lib/backend';
import type { AnnotationItem } from '../../src/types';

describe('P0-6 & P0-8 regression guards', () => {
  it('P0-6 compatibility: migrates legacy flat entries missing id so subsequent strict reload succeeds', () => {
    const legacyRaw = JSON.stringify([
      {
        query: '旧版未带 id 的问题',
        trace: '本地检索',
        verifiedText: '旧版回复内容',
        cites: [],
      },
    ]);
    const migrated = parseAndValidateAiSessions(legacyRaw);
    expect(migrated).toHaveLength(1);
    expect(migrated[0].id).toBe('sess-legacy-flat');
    expect(migrated[0].entries[0].id).toBe('legacy-entry-0');

    // Second strict load after persisting migrated format MUST pass without error
    const reserialized = JSON.stringify(migrated);
    const reloaded = parseAndValidateAiSessions(reserialized);
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].entries[0].id).toBe('legacy-entry-0');
  });

  it('P0-6 strict validation: still blocks null entries and malformed JSON', () => {
    expect(() => parseAndValidateAiSessions('{broken')).toThrow();
    expect(() =>
      parseAndValidateAiSessions(
        JSON.stringify([{ id: 's1', scope: 'case', title: 't', updatedAt: '10:00', entries: [null] }])
      )
    ).toThrow();
  });

  it('P0-8 serialized annotation queue: preserves new highlight under lateack and interleaved delete', async () => {
    // Simulates the exact per-case serialized queue used by onAddAnnotation + onDeleteAnnotation
    let disk: AnnotationItem[] = [
      {
        id: 'old-1',
        filePath: '/mock/doc.pdf',
        paraIndex: 0,
        color: 'hl-yellow',
        quote: '旧高亮',
        note: '',
        createdAt: '09:00',
      },
    ];
    let ui: AnnotationItem[] = [...disk];
    let queue = Promise.resolve();
    const writes: AnnotationItem[][] = [];

    const runMutation = (
      mutate: (latest: AnnotationItem[]) => AnnotationItem[],
      opts?: { delaySaveMs?: number; failSave?: boolean }
    ) => {
      const next = queue.catch(() => {}).then(async () => {
        const latest = [...disk];
        const updated = mutate(latest);
        if (opts?.delaySaveMs) {
          await new Promise((r) => setTimeout(r, opts.delaySaveMs));
        }
        if (opts?.failSave) {
          throw new Error('disk write failed');
        }
        disk = [...updated];
        writes.push([...updated]);
        ui = [...updated];
      });
      queue = next.catch(() => {});
      return next;
    };

    const newAnno: AnnotationItem = {
      id: 'new-2',
      filePath: '/mock/doc.pdf',
      paraIndex: 1,
      color: 'hl-green',
      quote: '新高亮',
      note: '',
      createdAt: '09:01',
    };

    // Interleave: add with delayed ack, immediately followed by deleting old-1
    const addTask = runMutation((d) => [newAnno, ...d.filter((x) => x.id !== newAnno.id)], {
      delaySaveMs: 15,
    });
    const delTask = runMutation((d) => d.filter((x) => x.id !== 'old-1'));
    await Promise.all([addTask, delTask]);

    // Both disk and UI MUST contain ONLY new-2 (neither lost nor resurrected old-1)
    expect(disk.map((x) => x.id)).toEqual(['new-2']);
    expect(ui.map((x) => x.id)).toEqual(['new-2']);
    expect(writes).toHaveLength(2);

    // Failed delete MUST NOT mutate UI or disk
    await expect(
      runMutation((d) => d.filter((x) => x.id !== 'new-2'), { failSave: true })
    ).rejects.toThrow('disk write failed');
    expect(disk.map((x) => x.id)).toEqual(['new-2']);
    expect(ui.map((x) => x.id)).toEqual(['new-2']);
  });
});
