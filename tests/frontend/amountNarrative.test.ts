import {expect,it} from 'vitest';
import { inspectAmount } from '../../src/lib/amounts';
it.each(['100元+20元','本金100元 ＋ 20元','100元（含税）+人民币20元','100元+利息20元'])(
  'S01 preserve distinct amounts in narrative %s',value=>{
    expect(inspectAmount(value).yuan).toBeNull();
  });
it.each(['100元-（退款）','100元+','（100元）','100元- 说明'])('S01 ambiguous %s is not credited', value=>{
  expect(inspectAmount(value).yuan).toBeNull();
});
