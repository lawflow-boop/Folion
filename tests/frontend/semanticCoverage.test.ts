import { expect, it } from 'vitest';
import { runSemanticReview } from '../../src/lib/opinionReview';

const context = { caseName: '示例', docName: '示例文书', text: '甲'.repeat(11994) + '𠮷' + '乙'.repeat(12500) + '\n收尾' };

it('covers a single oversized paragraph without losing characters or renumbering the next paragraph', async () => {
  const bodies: string[] = [];
  const results = await runSemanticReview(context, async query => {
    bodies.push(query.split('【待审阅文本】\n')[1]);
    return {engine:'api:mock', verifiedText:'[{"paraNumber":1,"reason":"示例风险"}]'};
  });
  expect(bodies.length).toBeGreaterThan(1);
  expect(bodies.every(body => body.length <= 12000 && !/[\uD800-\uDBFF]$/.test(body))).toBe(true);
  expect(bodies.join('').replaceAll('[第1段] ', '').replace('[第2段] ', '')).toBe(context.text);
  expect(new Set(results?.map(f => f.id)).size).toBe(bodies.length);
});

it('never reports a clean review after an invalid or offline later batch', async () => {
  for (const offline of [true, false]) {
    let calls = 0;
    const result = runSemanticReview(context, async () => {
      if (++calls === 1) return {engine:'api:mock', verifiedText:'[]'};
      return offline ? {needsConfig:true} : {engine:'api:mock', verifiedText:'invalid'};
    });
    if (offline) await expect(result).resolves.toBeNull();
    else await expect(result).rejects.toThrow();
    expect(calls).toBe(2);
  }
});
