import { expect, it } from 'vitest';
import { calculateCourtFees, calculateInterest } from '../../src/lib/legalCalculators';
import { runOpinionReview } from '../../src/lib/opinionReview';

it('gate28 manual export flags unverified statutory references without blocking contract clauses',()=>{
  expect(runOpinionReview('《虚构示例法》第十条').blockCount).toBe(1);
  expect(runOpinionReview('依据《模拟采购合同》第十条。').blockCount).toBe(0);
});

it('gate28 fee rounding follows exact decimal half cents',()=>{
  expect(calculateCourtFees(10001.80).acceptanceFee).toBe(50.05);
  expect(calculateCourtFees(10001.79).acceptanceFee).toBe(50.04);
});

it('gate28 segmented interest does not round the agreed multiplier before applying it',()=>{
  const result=calculateInterest({principal:10_000_000,startDate:'2025-06-01',endDate:'2026-06-01',
    multiplier:1.12345,mode:'lpr1y',yearBasis:365,customRate:0});
  expect(result?.totalInterest).toBe(337035);
});

it('gate28 reports the correct paragraph when a law spans lines or occurs twice',()=>{
  const result=runOpinionReview('模拟标题\n《虚构示例法》 第\n十条\n《虚构示例法》第十条');
  expect(result.findings.map(f=>f.lineNumber)).toEqual([2,4]);
});

it('gate28 fee amounts match an independent fen calculation on both sides of each boundary', ()=>{
  const thresholds=[10000,100000,200000,500000,1000000,2000000,5000000,10000000,20000000];
  const rates=[25,20,15,10,9,8,7,6,5];
  for (const base of thresholds) for(const adjustment of [-20,0,1,20,50,100,180,300]) {
    const value=base*100+adjustment;
    let total=5000*1000;
    thresholds.forEach((lo,i)=>{
      total+=Math.max(0,Math.min(value,(thresholds[i+1]??Infinity)*100)-lo*100)*rates[i];
    });
    const fees=calculateCourtFees(value/100);
    const cents=Math.floor((total+500)/1000);
    expect(fees.acceptanceFee).toBe(cents/100);
    expect(fees.halfFee).toBe(Math.floor((cents+1)/2)/100);
  }
});

it('U016 checks wrapped Chinese year and serial numbers on manual export', () => {
  const ref = '（二〇九九）示民初一〇二号';
  expect(runOpinionReview(ref).blockCount).toBe(1);
  expect(runOpinionReview('模拟标题\n（2099）示民初\n一二三号').blockCount).toBe(1);
  expect(runOpinionReview(ref,{selfCaseNumbers:[ref]}).blockCount).toBe(0);
  expect(runOpinionReview('材料（2099）\n1号仓库').blockCount).toBe(0);
});
