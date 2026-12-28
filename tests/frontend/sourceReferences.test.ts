import { describe, expect, it } from 'vitest';
import {computeFileSignature} from '../../src/lib/fileSignature';
import {parseTimelineResponse,parseGraphResponse} from '../../src/lib/structuredDeliverables';
import type { TreeNode } from '../../src/types';

const MOCK_FILES: TreeNode[] = [
  {
    id: 'f1',
    name: '采购框架协议.pdf',
    path: '/mock/3.我方证据/0.原始材料/采购框架协议.pdf',
    relPath: '3.我方证据/0.原始材料/采购框架协议.pdf',
    kind: 'file',
    readonly: true,
    ext: 'pdf',
    size: 204800,
    children: [],
  },
  {
    id: 'f2',
    name: '采购框架协议.docx',
    path: '/mock/1.我方诉辩文件/采购框架协议.docx',
    relPath: '1.我方诉辩文件/采购框架协议.docx',
    kind: 'file',
    readonly: false,
    ext: 'docx',
    size: 40960,
    children: [],
  },
  {
    id: 'f3',
    name: '银行转账回执_20250412.png',
    path: '/mock/3.我方证据/0.原始材料/银行转账回执_20250412.png',
    relPath: '3.我方证据/0.原始材料/银行转账回执_20250412.png',
    kind: 'file',
    readonly: true,
    ext: 'png',
    size: 120000,
    children: [],
  },
];

describe('file signatures and source references', () => {
  it('changes signature when file size or version token changes', () => {
    const sig1 = computeFileSignature(MOCK_FILES, 'v1');
    const sig2 = computeFileSignature(MOCK_FILES, 'v2');
    const modified = [{ ...MOCK_FILES[0], size: MOCK_FILES[0].size + 1 }, ...MOCK_FILES.slice(1)];
    const sig3 = computeFileSignature(modified, 'v1');
    expect(sig1).not.toBe(sig2);
    expect(sig1).not.toBe(sig3);
  });

  it('parses timeline and legal graph JSON blocks and resolves source files', () => {
    const tlRaw = '```json\n[{"date":"2025-04-12","title":"支付首期款","detail":"转款50万元","sourceFile":"银行转账回执_20250412.png","page":1}]\n```\n阶段综述。';
    const tl = parseTimelineResponse(tlRaw, MOCK_FILES);
    expect(tl.events.length).toBe(1);
    expect(tl.events[0].relPath).toBe('3.我方证据/0.原始材料/银行转账回执_20250412.png');
    expect(tl.cleanText).toBe('阶段综述。');

    const gRaw = '```json\n{"nodes":[{"id":"n1","label":"甲公司","role":"原告","category":"our"},{"id":"n2","label":"乙公司","role":"被告","category":"opposing"}],"edges":[{"from":"n1","to":"n2","label":"买卖合同","category":"contract","sourceFile":"采购框架协议.pdf","page":2}]}\n```\n说明。';
    const g = parseGraphResponse(gRaw, MOCK_FILES);
    expect(g.graphData?.nodes.length).toBe(2);
    expect(g.graphData?.edges[0].relPath).toBe('3.我方证据/0.原始材料/采购框架协议.pdf');
    expect(g.cleanText).toBe('说明。');
  });

});
