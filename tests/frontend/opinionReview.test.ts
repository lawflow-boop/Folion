import { describe, expect, it } from 'vitest';
import {
  buildSemanticReviewPrompt,
  extractCaseNumbers,
  parseSemanticReviewResponse,
  runOpinionReview,
} from '../../src/lib/opinionReview';

describe('opinionReview (REQ-008 zero-noise deterministic + LLM semantic review)', () => {
  it('flags non-self external case numbers, placeholders, and pending markers without false-flagging normal pleadings', () => {
    const draft = [
      '一、根据最高人民法院（2023）最高法民终123号判决，本案违约金应予支持。',
      '二、请求判令被告支付违约金，金额为〔待补〕元（待核实）。',
      '三、本案受理通知书案号为（2026）沪0101民初0001号，原告起诉状称被告未按期交付。',
    ].join('\n');

    const res = runOpinionReview(draft, {
      selfCaseNumbers: ['（2026）沪0101民初0001号'],
    });
    expect(res.canDeliverDirectly).toBe(false);
    // External non-self case number IS flagged
    const caseFindings = res.findings.filter((f) => f.kind === 'case');
    expect(caseFindings.length).toBe(1);
    expect(caseFindings[0].matched).toContain('2023');
    // Self case number is NEVER flagged
    expect(res.findings.some((f) => f.matched.includes('2026'))).toBe(false);
    // Unfilled placeholder & pending marker ARE flagged
    expect(res.findings.some((f) => f.kind === 'blank' && f.severity === 'block')).toBe(true);
    expect(res.findings.some((f) => f.kind === 'pending' && f.severity === 'warn')).toBe(true);
    // No mechanical dumb adverse/inference false positives
    expect(res.findings.some((f) => f.kind === 'adverse')).toBe(false);
    expect(res.findings.some((f) => f.kind === 'inference')).toBe(false);
  });

  it('excludes procedural self-references even when selfCaseNumbers option is omitted', () => {
    const notice = '本院已于2026年5月立案，本案案号：（2026）粤0106民初8888号。受理通知书已送达。';
    const res = runOpinionReview(notice);
    expect(res.canDeliverDirectly).toBe(true);
    expect(res.blockCount).toBe(0);
    expect(extractCaseNumbers(notice)).toEqual(['(2026)粤0106民初8888号']);
  });

  it('builds stance-aware semantic review prompt and parses JSON findings cleanly', () => {
    const prompt = buildSemanticReviewPrompt({
      caseName: '甲公司 vs 乙公司 买卖合同纠纷',
      caseNumber: '（2026）沪0101民初0001号',
      ourRole: '我方为原告',
      ourParty: '甲公司',
      opposingParty: '乙公司',
      docName: '民事起诉状.docx',
      isDeliverable: true,
      text: '一、请求判令被告支付货款100万元。\n二、我方确认从未向被告催收过该笔款项。',
    });
    expect(prompt).toContain('我方为原告');
    expect(prompt).toContain('（2026）沪0101民初0001号');
    expect(prompt).toContain('正常诉讼请求');

    const rawLlm =
      '```json\n[{"kind":"adverse","severity":"block","label":"时效不利自认","paraNumber":2,"snippet":"从未向被告催收过","reason":"可能触发诉讼时效抗辩","suggestion":"核实催款记录后再表述"}]\n```';
    const parsed = parseSemanticReviewResponse(rawLlm);
    expect(parsed.length).toBe(1);
    expect(parsed[0].kind).toBe('adverse');
    expect(parsed[0].severity).toBe('block');
    expect(parsed[0].paraIndex).toBe(1);
    expect(parsed[0].source).toBe('llm');
    expect(parseSemanticReviewResponse('```json\n[]\n```')).toEqual([]);
  });
});
