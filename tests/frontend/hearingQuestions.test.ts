import { it,expect } from 'vitest';
import { hearingQuestion } from '../../src/lib/hearingQuestions';

it.each([
  ['我方为原告','请原告说明货款是如何计算的？','inferred'],
  ['我方为原告','请被告说明货款是如何计算的？','opponent'],
  ['我方为被告','请原告就证据发表意见','opponent'],
  ['我方为被告','请被告就原告提交的证据发表意见','inferred'],
  ['我方为被申请人','请申请人出示证据','opponent'],
  ['我方为上诉人（原审被告）','请上诉人陈述上诉请求','inferred'],
  ['我方为被上诉人（原审原告）','请上诉人陈述上诉请求','opponent'],
  ['我方为再审被申请人','请再审被申请人陈述','inferred'],
  ['我方为申请执行人','请被执行人回答','opponent'],
  ['我方为被告','双方有无异议？','inferred'],
  ['我方为被告','我想请被告说明情况','skip'],
  ['我方为被告','请被告支付货款','skip'],
  ['我方为被告','今天气温是多少？','skip'],
  ['','请原告举证','skip'],
])('targets %s / %s', (side,text,expected) => {
  expect(hearingQuestion('other','身份待核',text,side,'','')).toBe(expected);
});
it('confirmed labels take precedence over quoted commands',()=>{
  expect(hearingQuestion('opposing','被告','请原告说明理由','原告','','')).toBe('skip');
  expect(hearingQuestion('judge','审判长','这是同一个人的补充。','原告','','')).toBe('skip');
  expect(hearingQuestion('judge','审判长','请原告出示证据','原告','','')).toBe('judge');
  expect(hearingQuestion('judge','审判长','这笔钱是怎么计算的？','原告','','')).toBe('judge');
  expect(hearingQuestion('judge','审判长','请被告说明原告的主张','原告','','')).toBe('opponent');
});

it.each(['请原告、被告分别发表意见','请原告和被告分别说明情况','请原告、被告双方质证'])(
  'audit4 preserves joint instructions: %s', text=>{
    for (const side of ['我方为原告','我方为被告']) {
      expect(hearingQuestion('judge','审判长',text,side,'','')).toBe('judge');
      expect(hearingQuestion('other','身份待核',text,side,'','')).toBe('inferred');
    }
  });
it('audit4 confirmed non-judicial role and named opponent suppress automatic disclosure',()=>{
  expect(hearingQuestion('opposing','首席代理人','请原告说明情况？','原告','','')).toBe('skip');
  expect(hearingQuestion('judge','审判长','请远航公司说明情况','', '', '远航公司')).toBe('opponent');
});
