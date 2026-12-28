import { describe, expect, it } from 'vitest';
import type { CaseDeliverablesStore, DeliverableItem, TreeNode } from '../../src/types';
import { groupSelectionRectsByPage } from '../../src/lib/pdfSelection';
import {
  buildPostHearingObjectionReport,
  computePostHearingStats,
  createEmptyPostHearingStore,
  isSpeechMatchStale,
  parseOfficialTranscriptEntries,
} from '../../src/lib/postHearingCompare';
import {
  buildFileFingerprintMap,
  collectCasePendingItems,
  findStaleCitationsForDeliverable,
} from '../../src/lib/pendingReview';

function mkFile(relPath: string, size: number): TreeNode {
  const name = relPath.split('/').pop() || relPath;
  const ext = name.includes('.') ? name.split('.').pop() || '' : '';
  return {
    id: relPath,
    name,
    path: `/cases/demo/${relPath}`,
    relPath,
    kind: 'file',
    readonly: false,
    ext,
    size,
    children: [],
  };
}

describe('PDF split-pane selection isolation & cross-page grouping', () => {
  it('groups cross-page rects accurately and ignores rects outside current viewer pages', () => {
    const rightPanePages = [
      { page: 1, left: 600, top: 100, right: 1000, bottom: 600 },
      { page: 2, left: 600, top: 620, right: 1000, bottom: 1120 },
    ];
    const rects = [
      // Rect inside LEFT pane (must be ignored by right pane!)
      { left: 100, top: 200, right: 300, bottom: 220, width: 200, height: 20 },
      // Rect inside right pane page 1
      { left: 640, top: 150, right: 840, bottom: 175, width: 200, height: 25 },
      // Rect inside right pane page 2
      { left: 680, top: 720, right: 880, bottom: 770, width: 200, height: 50 },
    ];
    const grouped = groupSelectionRectsByPage(rects, rightPanePages);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].page).toBe(1);
    expect(grouped[0].rects[0].x).toBeCloseTo(10, 4);
    expect(grouped[0].rects[0].w).toBeCloseTo(50, 4);
    expect(grouped[1].page).toBe(2);
    expect(grouped[1].rects[0].y).toBeCloseTo(20, 4);
    expect(grouped[1].rects[0].h).toBeCloseTo(10, 4);
  });
});

describe('Post-hearing official transcript comparison & staleness invariant', () => {
  it('parses paged official transcript, flags edited speech as stale, and builds formal objection report', () => {
    const rawOfficial = [
      '--- 第 1 页 ---',
      '审判长：现在开庭，核对当事人身份。',
      '原告：坚持起诉状全部诉讼请求，欠付货款为 50 万元。',
      '=== 第 2 页 ===',
      '被告：对主体无异议，但认为仅欠付 30 万元。',
    ].join('\n');

    const entries = parseOfficialTranscriptEntries(rawOfficial);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ index: 1, page: 1 });
    expect(entries[2]).toMatchObject({ index: 3, page: 2 });

    const utterances = [
      { id: 'u1', speaker: '审判长：', text: '现在开庭，核对当事人身份。', time: '09:30:00' },
      { id: 'u2', speaker: '原告：', text: '坚持起诉状全部诉讼请求，欠付货款为 58 万元。', time: '09:32:10' },
    ];

    const store = createEmptyPostHearingStore('c1', 'proc-1', 's1', '第一次开庭');
    store.officialFileName = '261222_法院庭审笔录.pdf';
    store.officialRawText = rawOfficial;
    store.speechMatches = {
      // u1 was originally matched when text was different -> must detect stale!
      u1: {
        utteranceId: 'u1',
        utteranceTextSnapshot: '现在开庭。',
        officialIndex: 1,
        officialPage: 1,
        decision: 'consistent',
        note: '',
        updatedAt: '10:00:00',
      },
      // u2 has an explicit objection on amount (58万 vs 50万)
      u2: {
        utteranceId: 'u2',
        utteranceTextSnapshot: utterances[1].text,
        officialIndex: 2,
        officialPage: 1,
        decision: 'objection',
        note: '当庭明确陈述欠付货款为 58 万元，正式笔录误记为 50 万元，申请补正。',
        updatedAt: '10:01:00',
      },
    };
    store.unrecordedNotes = [
      {
        id: 'n1',
        officialIndex: 3,
        officialPage: 2,
        officialExcerpt: entries[2].text,
        note: '被告自认欠付 30 万元，本场手记遗漏，已补登留痕。',
        updatedAt: '10:02:00',
      },
    ];

    expect(isSpeechMatchStale(store.speechMatches.u1, utterances[0])).toBe(true);
    expect(isSpeechMatchStale(store.speechMatches.u2, utterances[1])).toBe(false);

    const stats = computePostHearingStats(utterances, store);
    expect(stats.staleSpeeches).toBe(1);
    expect(stats.objectionCount).toBe(1);
    expect(stats.unrecordedCount).toBe(1);
    expect(stats.attentionCount).toBe(3);

    const report = buildPostHearingObjectionReport(
      { caseName: '甲公司诉乙公司买卖合同纠纷', proceedingStage: '一审', sessionTitle: '第一次开庭' },
      utterances,
      store
    );
    expect(report).toContain('【笔录异议】');
    expect(report).toContain('正式笔录第 1 页第 2 条');
    expect(report).toContain('二、正式笔录有载而本场未记录条目');
    expect(report).toContain('三、发言更正后待重新复核事项');
    expect(report).toContain('未自动对外提交');
  });
});

describe('Deliverable stale citations & unified CasePendingDrawer aggregator', () => {
  it('pinpoints modified and deleted cited source files and aggregates case pending items', () => {
    const initialFiles = [
      mkFile('3.我方证据/0.原始材料/购销合同.pdf', 10240),
      mkFile('3.我方证据/0.原始材料/对账单.pdf', 4096),
      mkFile('0.程序文书（收）/起诉状.docx', 8192),
    ];
    const fp = buildFileFingerprintMap(initialFiles);

    const opinionItem: DeliverableItem = {
      key: 'legal_opinion',
      status: 'done',
      content: '参考（2024）京01民终9999号判例，依据《购销合同.pdf》和《对账单.pdf》主张违约金。',
      cites: [
        { label: '购销合同.pdf', relPath: '3.我方证据/0.原始材料/购销合同.pdf', paraIndex: 2 },
        { label: '对账单.pdf', relPath: '3.我方证据/0.原始材料/对账单.pdf', paraIndex: 0 },
      ],
      sourceFingerprints: fp,
    };

    // Now simulate: 购销合同.pdf modified (new size), 对账单.pdf deleted/renamed
    const updatedFiles = [
      mkFile('3.我方证据/0.原始材料/购销合同.pdf', 12800),
      mkFile('0.程序文书（收）/起诉状.docx', 8192),
    ];

    const stale = findStaleCitationsForDeliverable(opinionItem, updatedFiles);
    expect(stale).toHaveLength(2);
    expect(stale.find((s) => s.relPath.includes('购销合同'))?.reason).toBe('modified');
    expect(stale.find((s) => s.relPath.includes('对账单'))?.reason).toBe('deleted');

    const store: CaseDeliverablesStore = {
      caseId: 'case-1',
      fileSignature: 'sig-old',
      items: { legal_opinion: opinionItem },
    };

    const pending = collectCasePendingItems({
      caseId: 'case-1',
      allFiles: updatedFiles,
      deliverablesStore: store,
      pendingOcrCount: 2,
      identityConflictCount: 1,
    });

    const categories = pending.map((p) => p.category);
    expect(categories).toContain('identity_conflict');
    expect(categories).not.toContain('compliance_risk');
    expect(categories).not.toContain('stale_citation');
    expect(categories).toContain('ocr_pending');
  });
});
