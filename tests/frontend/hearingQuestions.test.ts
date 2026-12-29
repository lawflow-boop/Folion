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

it.each(['公诉人','检察员','辩护人','仲裁秘书','鉴定人','翻译人员'])(
  'a manually identified %s does not trigger an inferred judge prompt', label => {
    expect(hearingQuestion('other',label+'：','请原告说明情况','原告','','')).toBe('skip');
  });

it.each([
  ['civil','我方为被告','请被告人说明情况？','skip'],
  ['civil','我方为被告人','请被告回答。','skip'],
  ['criminal','我方为被告人','请被告说明情况？','skip'],
  ['criminal','我方为被告人','请被告人说明情况。','judge'],
  ['criminal','我方为辩护人','请被告人作最后陈述。','judge'],
  ['criminal','我方为被告人','请辩护人发表辩护意见。','judge'],
  ['criminal','我方为被害人','请辩护人发表辩护意见。','skip'],
  ['criminal','我方为被告人','请公诉人举证。','skip'],
  ['criminalAppeal','上诉人（原审被告人）','请原审被告人作最后陈述。','judge'],
  ['criminalAppeal','上诉人（原审自诉人）','请原审被告人说明情况？','skip'],
  ['appeal','被上诉人（原审原告）','请上诉人回答。','opponent'],
  ['appeal','被上诉人（原审原告）','请原告说明情况。','skip'],
  ['appeal','被上诉人（原审原告）','请被上诉人代理人发表意见。','judge'],
  ['labor','劳动者','请用人单位说明考勤。','opponent'],
  ['labor','被申请人（用人单位）','请劳动者说明考勤。','opponent'],
  ['labor','劳动者','请申请人说明情况。','skip'],
  ['labor','劳动者','请劳动者和用人单位分别发表意见。','judge'],
  ['commercial','被申请人','请申请人代理人举证。','opponent'],
  ['commercial','被申请人','请被申请人就申请人的主张发表意见。','judge'],
  ['commercial','劳动者','请劳动者说明。','skip'],
  ['arbitrationReview','申请人','请被申请人答辩。','opponent'],
  ['enforcement','申请执行人','请被执行人陈述。','opponent'],
] as const)('routes %s / %s / %s with the current profile',(profile,side,question,expected)=>{
  expect(hearingQuestion('judge','主持人',question,side,'','',profile)).toBe(expected);
});

it.each([
  ['criminal','被告人','请辩护人发表辩护意见。','inferred'],
  ['criminal','我方为被告人','请被告人陈述。','inferred'],
  ['civil','我方为被告','请被告人陈述。','skip'],
  ['appeal','被上诉人（原审原告）','请被上诉人代理人说明。','inferred'],
  ['labor','劳动者','请劳动者说明情况。','inferred'],
  ['labor','用人单位','请劳动者说明情况。','opponent'],
  ['commercial','被申请人','请申请人出示证据。','opponent'],
  ['commercial','申请人','请被申请人说明。','opponent'],
] as const)('checks unassigned speaker requests in %s: %s %s',(profile,side,question,expected)=>{
  expect(hearingQuestion('other','身份待核：',question,side,'','',profile)).toBe(expected);
  expect(hearingQuestion('other','模拟证人：',question,side,'','',profile)).toBe('skip');
});

it('does not treat indirect parties or hearing title conflicts as an open invitation',()=>{
  expect(hearingQuestion('judge','仲裁员','请仲裁被申请人说明。','申请人','','','commercial')).toBe('opponent');
  expect(hearingQuestion('judge','仲裁员','请仲裁申请人说明。','被申请人','','','commercial')).toBe('opponent');
  expect(hearingQuestion('judge','审判长','请被上诉方说明。','上诉人','','','appeal')).toBe('opponent');
  expect(hearingQuestion('judge','审判长','请公诉机关说明。','被告人','','','criminal')).toBe('skip');
  expect(hearingQuestion('judge','审判长','双方有无异议？','第三人','','','civil')).toBe('skip');
  expect(hearingQuestion('judge','公诉人','请被告人回答。','被告人','','','criminal')).toBe('skip');
});
