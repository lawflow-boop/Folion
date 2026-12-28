import { expect, it } from 'vitest';
import { parseClaimLine, parseNormalizedAmountYuan } from '../../src/lib/amounts';

const ambiguous = [
  '1,23元，10元', '50元，1,23元', '1,,23元', '1 000元', '货款100元，违约金100',
  '币种：美元，金额：50万元', '美元金额为50万', '美元合计50万元', '币种：港币，金额：500',
];
it.each(ambiguous)('excludes the whole ambiguous or foreign amount %s', value => {
  expect(parseNormalizedAmountYuan(value)).toBeNull();
  expect(parseClaimLine(value)).toBeNull();
});

it.each([['负100元', -100], ['人民币负 1,200.50 元', -1200.5], ['负50万', -500000],
  ['货款 2025年 100元', 100], ['美元50万元，人民币10元', 10], ['1. 货款 1280000', 1280000]] as const)(
  'preserves the sign and scope of %s', (value, amount) => expect(parseClaimLine(value)).toBe(amount)
);


it.each(['10元，1, 23元','10元，1. 23元','1,,23元，5元','货款100元，违约金100，另行处理'])(
  'does not rescue a partial sum with a second malformed value %s', value => {
    expect(parseNormalizedAmountYuan(value)).toBeNull();
    expect(parseClaimLine(value)).toBeNull();
  }
);
it.each(['账期2025-01-31，实付50元', '2025年3月，货款50元'])(
  'keeps dates distinct from unlabeled amounts %s', value => {
    expect(parseNormalizedAmountYuan(value)).toBe(50);
  }
);
