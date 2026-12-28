import {expect,it} from 'vitest';
import {diffLegalText} from '../../src/lib/legalCalculators';

it.each([
  ['甲𠮷签字','甲𠮶签字','𠮷','𠮶'],
  ['金额10000.00元','金额10001.00元','0','1'],
  ['合同A001','合同A201','0','2'],
  ['姓名e\u0301','姓名e\u0300','e\u0301','e\u0300'],
  ['编号甲1️⃣','编号甲2️⃣','1️⃣','2️⃣'],
  ['文书🧑‍⚖️甲','文书👨‍⚖️甲','🧑‍⚖️','👨‍⚖️'],
  ['乙方承担责任','乙方不承担责任','','不'],
  ['第一行\n甲\n第三行','第一行\n乙\n第三行','甲','乙'],
])('R16 preserve complete characters and show only changed text in %s',(a,b,del,ins)=>{
  const result=diffLegalText(a,b);
  expect(result.filter(c=>c.kind!=='ins').map(c=>c.text).join('')).toBe(a);
  expect(result.filter(c=>c.kind!=='del').map(c=>c.text).join('')).toBe(b);
  expect(result.filter(c=>c.kind==='del').map(c=>c.text).join('')).toBe(del);
  expect(result.filter(c=>c.kind==='ins').map(c=>c.text).join('')).toBe(ins);
});
