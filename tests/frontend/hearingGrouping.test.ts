import {describe,expect,it} from 'vitest';
import type {Utterance} from '../../src/lib/hearingSessions';
import {compactInterjection,groupHearingLines, hearingTranscript, mergeOrAppendUtterance, sameHearingTurn} from '../../src/lib/hearingGrouping';

const first:Utterance={id:'a',speaker:'代理人：',role:'other',clusterId:'speaker-1',recordingId:'mic-1',
  text:'我向广',time:'11:30:00',updatedAtMs:12000};
const next:Utterance={...first,id:'b',time:'11:30:04',updatedAtMs:16000,text:'州示例公司支付了35',continuation:true};
const third:Utterance={...next,id:'c',time:'11:30:08',updatedAtMs:20000,text:'万元。'};

describe('hearing speaker turns',()=>{
  it('stitches forced cuts without inventing punctuation or moving the start',()=>{
    const joined=mergeOrAppendUtterance(mergeOrAppendUtterance([first],next,null),third,null);
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({id:'a',time:'11:30:00',text:'我向广州示例公司支付了35万元。'});
    expect(hearingTranscript([first,next,third],'copy')).toBe('- [11:30:00] **代理人：**我向广州示例公司支付了35万元。');
    expect(first.text).toBe('我向广');
  });
  it('keeps the original punctuation and natural phrase breaks',()=>{
    const other={...next,text:'第三笔',continuation:false};
    expect(hearingTranscript([{...first,text:'第一笔。'},other],'copy')).toContain('第一笔。第三笔');
    expect(hearingTranscript([{...first,text:'补充说明'},other],'copy')).toContain('补充说明 第三笔');
    expect(hearingTranscript([{...first,text:'共计12'},{...other,text:'万元'}],'copy')).toContain('共计12万元');
  });
  it('keeps each reviewable part independent inside a single visual turn',()=>{
    const disputed={...next,reviewReason:'金额不一致',alternativeText:'另一版本'};
    expect(mergeOrAppendUtterance([first],disputed,null)).toEqual([first,disputed]);
    expect(mergeOrAppendUtterance([disputed],third,null)).toEqual([disputed,third]);
    expect(groupHearingLines([first,disputed,third])).toEqual([[first,disputed,third]]);
    expect(hearingTranscript([first,disputed,third],'copy')).toContain('【待核 · 金额不一致】州示例公司支付了35');
    expect(hearingTranscript([first,disputed,third],'chat')).not.toMatch(/示例|35|另一版本/);
    expect(hearingTranscript([first,disputed,third],'chat')).toContain('原话待核，已省略');
    expect(hearingTranscript([disputed],'chat')).toBe('[11:30:04]（原话待核，已省略）');
  });
  it('never appends into a line under edit or into an already corrected line',()=>{
    expect(mergeOrAppendUtterance([first],next,first.id)).toHaveLength(2);
    expect(mergeOrAppendUtterance([{...first,updatedAtMs:undefined}],next,null)).toHaveLength(2);
    expect(mergeOrAppendUtterance([{...first,matchReason:'人工更正'}],{...next,matchReason:'人工更正'},null)).toHaveLength(2);
  });
  it('rejects ambiguous, mixed or mismatched identities regardless of a continuation flag',()=>{
    for(const change of [{clusterId:'speaker-2'},{speaker:'审判员：'},{role:'judge' as const},{recordingId:'mic-2'},
      {clusterId:'unbound-1'},{shortSpeechPending:true},{reviewReason:'多人同时发言'},
      {reviewReason:'请补录原话'},{matchReason:'人工更正'}]){
      const changed={...next,...change};
      expect(sameHearingTurn(first,changed)).toBe(false);
      expect(mergeOrAppendUtterance([first],changed,null)).toHaveLength(2);
    }
    for(const both of [{recordingId:undefined},{clusterId:undefined},{clusterId:'unbound-1'},{speaker:'身份待核：'},{speaker:'多人待核：'}]){
      expect(sameHearingTurn({...first,...both},{...next,...both})).toBe(false);
    }
    expect(groupHearingLines([first,{...next,clusterId:'speaker-2'},third])).toHaveLength(3);
  });
  it('rolls forward for 90 seconds of uninterrupted speech but breaks on a pause after that',()=>{
    let rows:Utterance[]=[first];
    for(let i=1;i<=9;i++){
      const time=new Date((11*3600+30*60+i*10)*1000).toISOString().slice(11,19);
      rows=mergeOrAppendUtterance(rows,{...first,id:'part'+i,time,text:'第'+i+'段。',updatedAtMs:12000+i*10000},null);
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id:'a',time:'11:30:00',lastSpeechTime:'11:31:30'});
    expect(rows[0].text).toContain('第9段。');
    const paused={...first,id:'later',time:'11:32:01',updatedAtMs:102001,text:'休庭后继续。'};
    expect(mergeOrAppendUtterance(rows,paused,null)).toHaveLength(2);
    expect(groupHearingLines([...rows,paused])).toHaveLength(2);
    const review={...paused,time:'11:31:32',reviewReason:'金额不一致'};
    expect(groupHearingLines([...rows,review])).toHaveLength(1);
    expect(hearingTranscript([...rows,review],'copy')).toMatch(/^- \[11:30:00\].*【待核 · 金额不一致】/);
  });
  it('uses capture times for pauses even when the queue drains in a burst',()=>{
    expect(sameHearingTurn(first,{...next,time:'11:31:05',continuation:false})).toBe(false);
    expect(sameHearingTurn({...first,time:'23:59:59'},{...next,time:'00:00:02',continuation:false})).toBe(true);
  });
});

describe('same-voice short turns',()=>{
  it('joins only the visual turn, retaining the short text review all the way through copying',()=>{
    const brief={...next,voiceContinuation:true,shortSpeechPending:true,reviewReason:'发言人待核',text:'待核短语'};
    const normal={...third,continuation:false,text:'完整后句。'};
    const lines=mergeOrAppendUtterance(mergeOrAppendUtterance([first],brief,null),normal,null);
    expect(lines).toHaveLength(3);
    expect(groupHearingLines(lines)).toEqual([[first,brief,normal]]);
    expect(hearingTranscript(lines,'copy')).toContain('【短句待核】待核短语');
    expect(hearingTranscript(lines,'chat')).not.toContain('待核短语');
    expect(hearingTranscript(lines,'chat')).toContain('完整后句。');
    expect(sameHearingTurn(first,{...brief,shortSpeechPending:false})).toBe(true);
  });
  it('never treats forced boundaries or conflicting voice metadata as confirmation',()=>{
    const brief={...next,shortSpeechPending:true,voiceContinuation:true};
    for (const change of [{voiceContinuation:false},{voiceContinuation:undefined},{clusterId:''},
      {clusterId:'unbound-1'},{clusterId:'new'},{speaker:'身份待核：'},{role:'ours' as const},
      {recordingId:'other'},{reviewReason:'多人重叠'},{reviewReason:'请补录原话'},{matchReason:'人工更正'}]) {
      const candidate={...brief,...change};
      expect(sameHearingTurn(first,candidate)).toBe(false);
      expect(sameHearingTurn(candidate,third)).toBe(false);
    }
  });
});


it('only isolated unassigned filler sounds adjacent to a long turn get compact styling',()=>{
  const long={...first,text:'我方将在休庭后提交原件。'};
  const brief={...next,text:'嗯。',clusterId:'unbound-4',speaker:'身份待核：',shortSpeechPending:true,continuation:false};
  for (const text of ['嗯。','呃','啊？','唔']) expect(compactInterjection([long],{...brief,text})).toBe(true);
  for (const text of ['好','是','无','嗯，不同意','嗯嗯','没有']) expect(compactInterjection([long],{...brief,text})).toBe(false);
  for (const change of [{time:'11:33:00'},{recordingId:'other'},{shortSpeechPending:false},{reviewReason:'多人重叠'}]){
    expect(compactInterjection([long],{...brief,...change})).toBe(false);
  }
  const tail={...brief,id:'tail',clusterId:'unbound-3',text:'随后，',time:'11:30:03'};
  expect(compactInterjection([tail],brief)).toBe(true);
  expect(groupHearingLines([long,tail,brief])).toHaveLength(3);
  expect(compactInterjection([first],brief)).toBe(false);
  expect(compactInterjection(undefined,brief)).toBe(false);
  expect(groupHearingLines([long,brief])).toEqual([[long],[brief]]);
});
