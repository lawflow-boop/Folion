import { afterEach, expect, it, vi } from 'vitest';
import { readProceedings, mergeExtractedProfile } from '../../src/lib/proceedingProfile';
import { generatedNode } from '../../src/lib/tabPaths';
import { isImeKey } from '../../src/lib/keyboard';

afterEach(() => vi.unstubAllGlobals());

const first = { id: 'p1', stage: '一审', caseNumber: '一', court: '甲', role: '原告' };
const second = { id: 'p2', stage: '二审', caseNumber: '二', court: '', role: '上诉人' };
const summary = { ...first, id: 'demo', name: '示例', path: '/demo', ourParty: '', opposingParty: '', claimAmount: '', fileCount: 0 };

it('keeps delayed extraction tied to the original proceeding and preserves later edits', () => {
  const result = { summary, secondary: { role: '', caseNumber: '二改', court: '乙' } };
  const updated = mergeExtractedProfile([first, { ...second, court: '手动更新' }], second, result);
  expect(updated).toEqual([first, { ...second, caseNumber: '二改', court: '手动更新' }]);
  expect(mergeExtractedProfile([first], second, result)).toBeNull();
  expect(mergeExtractedProfile([second], second, result)).toBeNull();
});

it('handles broken background storage without writing to it or using a different case', () => {
  const getItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem });
  for (const raw of ['{', 'null', '[null]', '[{}]', JSON.stringify([first, first])]) {
    getItem.mockReturnValue(raw);
    expect(readProceedings('demo')).toEqual([]);
  }
  getItem.mockReturnValue(JSON.stringify([first, second]));
  expect(readProceedings('demo')).toEqual([first, second]);
  expect(getItem).toHaveBeenCalledWith('clearfolio_proceedings_demo');
});

it('uses the case alias and file type before the tree refreshes', () => {
  for (const ext of ['DOCX', 'pdf', 'md']) {
    const rel = '工作稿/证据清单.v2.' + ext;
    expect(generatedNode('/alias/', rel)).toMatchObject({
      path: '/alias/' + rel, relPath: rel, ext: ext.toLowerCase(), name: '证据清单.v2.' + ext,
    });
  }
});

it('guards both composition event variants and releases ordinary Enter', () => {
  expect(isImeKey({ isComposing: true, keyCode: 13 })).toBe(true);
  expect(isImeKey({ isComposing: false, keyCode: 229 })).toBe(true);
  expect(isImeKey({ isComposing: false, keyCode: 13 })).toBe(false);
});
