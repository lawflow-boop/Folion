import { afterEach, expect, it, vi } from 'vitest';
import { backend } from '../../src/lib/backend';
import { parseClaimLine, parseNormalizedAmountYuan } from '../../src/lib/amounts';
import { scanCasePostHearingAttention } from '../../src/lib/postHearingCompare';
import { analysisConfigured } from '../../src/lib/aiModelCatalog';
import { collectSelfCaseNumbers, runOpinionReview } from '../../src/lib/opinionReview';

afterEach(() => vi.unstubAllGlobals());

it('excludes prefix currencies from RMB totals and bare claim tails', () => {
  for (const text of ['美元 50 万元', '港币 100万元', 'USD 50万', '$500万', '港币：30元', 'EUR 12']) {
    expect(parseClaimLine(text)).toBeNull();
    expect(parseNormalizedAmountYuan(text)).toBeNull();
  }
  expect(parseNormalizedAmountYuan('USD 50万，人民币20元')).toBe(20);
});


it('separates reminders of cases with a common prefix', () => {
  const store = {caseId:'case_1_b', proceedingId:'p', sessionId:'s', speechMatches:{}, unrecordedNotes:[{}]};
  vi.stubGlobal('localStorage', {length:1, key:()=> 'folion_post_hearing_v1_case_1_b_p_s', getItem:()=> JSON.stringify(store)});
  expect(scanCasePostHearingAttention('case_1')).toHaveLength(0);
  expect(scanCasePostHearingAttention('case_1_b')).toHaveLength(1);
});


it('ignores stale lock storage for manual file operations', async () => {
  const invoke = vi.fn().mockResolvedValue('/demo/one/新名称.txt');
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
  vi.stubGlobal('localStorage', { getItem: () => '{corrupt' });
  const root = '/demo/one';
  const file = root + '/3.我方证据/0.原始材料/文件.txt';
  await backend.renameFile(root, file, '新名称.txt');
  await backend.moveFile(root, file, root + '/2.对方诉辩材料');
  await backend.trashCaseItem(root, file);
  expect(invoke.mock.calls.map(c => c[0])).toEqual(['rename_case_file','move_case_file','trash_case_item']);
});

it('supports isolated Pi without API credentials and keeps offline mode offline', () => {
  const config = {aiApiKey:'', aiBaseUrl:''};
  expect(analysisConfigured({...config,aiEngine:'pi_cli'}, true)).toBe(true);
  expect(analysisConfigured({...config,aiEngine:'pi_cli'})).toBe(false);
  expect(analysisConfigured({...config,aiEngine:'pi_cli', aiApiKey:'fixture'}, false)).toBe(false);
  expect(analysisConfigured({...config,aiEngine:'api'}, true)).toBe(false);
  expect(analysisConfigured({...config,aiEngine:'offline'})).toBe(false);
  expect(analysisConfigured({...config,aiEngine:'api'})).toBe(false);
});


it('permits form blanks and own proceedings without admitting research citations or unfinished opinions', () => {
  const selfCaseNumbers = collectSelfCaseNumbers({name:'虚构案'}, [{caseNumber:'（2026）示终2号'}], [
    {name:'（2025）示初1号传票.pdf',relPath:'传票.pdf'},
    {name:'（2025）示初3号判决书.pdf',relPath:'10.研究决策/类案/判决书.pdf'},
  ]);
  const opts = {selfCaseNumbers, allowFormFields:true};
  expect(runOpinionReview('（2025）示初1号， （2026）示终2号\n姓名 ________ 〔待补〕', opts).blockCount).toBe(0);
  expect(runOpinionReview('（2025）示初3号', opts).blockCount).toBe(1);
  expect(runOpinionReview('XXX',opts).blockCount).toBe(1);
  expect(runOpinionReview('〔待补〕',{selfCaseNumbers}).blockCount).toBe(1);
});


it('ignores old closure records and respects explicit analysis-only requests', async () => {
  const invoke = vi.fn().mockResolvedValue({});
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
  vi.stubGlobal('localStorage', { getItem: () => '["closed"]' });
  const casePath = '/demo/closed';
  await backend.exportWordDraftToCase(casePath, 'title', 'content');
  await backend.syncCaseMarkdownIndex('closed', casePath);
  for (const readOnlyAnalysis of [false, true]) {
    await backend.runPiQuery({ caseId: 'closed', casePath, query: '生成文书', scope: 'case',
      activeRelPath: null, allowPiCli: true, readOnlyAnalysis });
    expect(invoke.mock.calls.at(-1)?.[1].req.readOnlyAnalysis).toBe(readOnlyAnalysis);
  }
});

it('requires an explicit replacement decision and returns the exact conflict token', async () => {
  const { resolveFileConflict } = await import('../../src/lib/fileConflict');
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  vi.doMock('@tauri-apps/plugin-dialog', () => ({ confirm }));
  try {
    const run = vi.fn(async (token: string | null) => {
      if (!token) throw 'FOLION_CONFLICT:12.34:56.78';
      return '新路径';
    });
    await expect(resolveFileConflict('同名文件', run)).rejects.toThrow('已取消替换');
    expect(run.mock.calls).toEqual([[null]]);
    await expect(resolveFileConflict('同名文件', run)).resolves.toBe('新路径');
    expect(run.mock.calls).toEqual([[null], [null], ['12.34:56.78']]);
    await expect(resolveFileConflict('其他错误', async () => { throw new Error('系统拒绝'); })).rejects.toThrow('系统拒绝');
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    vi.doUnmock('@tauri-apps/plugin-dialog');
  }
});
