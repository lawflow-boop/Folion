import {describe,expect,it} from 'vitest';
import {backfillVoice,asSingleSpeaker} from '../../src/lib/hearingIdentity';
import {groupHearingLines,hearingTranscript,reviewLabel} from '../../src/lib/hearingGrouping';
import type {Utterance} from '../../src/lib/hearingSessions';

const pending:Utterance={id:'first',recordingId:'recording-1',clusterId:'unbound-original-1',
  speaker:'身份待核：',role:'other',text:'收到。',time:'11:10:00',reviewReason:'发言人待核'};
const anchor:Utterance={...pending,id:'anchor',clusterId:'ours-vp',speaker:'我方：',role:'ours',
  text:'收到三百元。',reviewReason:'金额不一致',time:'11:10:08'};

describe('backward speaker confirmation',()=>{
  it('changes only matching unbound identities and keeps text evidence intact',()=>{
    const disputed={...pending,id:'second',clusterId:'unbound-original-2',shortSpeechPending:true,
      text:'未付',reviewReason:'否定词不同',alternativeText:'付',additionalText:'付清'};
    const [a,b]=backfillVoice([pending,disputed],anchor,['unbound-original-1','unbound-original-2']);
    expect(a).toMatchObject({speaker:'我方：',clusterId:'ours-vp',role:'ours',identityBackfilled:true,time:'11:10:00'});
    expect(reviewLabel(a)).toBe('');
    expect(b).toMatchObject({speaker:'我方：',shortSpeechPending:true,reviewReason:'否定词不同',text:'未付',
      alternativeText:'付',additionalText:'付清'});
    expect(groupHearingLines([a,b,anchor])).toHaveLength(1);
    expect(hearingTranscript([a,b,anchor],'chat')).not.toMatch(/付|三百/);
    expect(pending.speaker).toBe('身份待核：');
  });
  it('requires an explicit and unambiguous same-recording match and honors manual corrections',()=>{
    const allow=['unbound-original-1'];
    for(const change of [{clusterId:'unbound-other'},{recordingId:'different'},{clusterId:'speaker-2'},
      {reviewReason:'多人重叠'},{reviewReason:'请补录原话'},{speaker:'证人乙：',matchReason:'人工更正'}]){
      const row={...pending,...change};
      expect(backfillVoice([row],anchor,allow)[0]).toBe(row);
    }
    expect(backfillVoice([pending],anchor,[])[0]).toBe(pending);
    expect(backfillVoice([pending],{...anchor,clusterId:'unbound-anchor'},allow)[0]).toBe(pending);
    expect(backfillVoice([pending,{...pending,id:'duplicate'}],anchor,allow)[0]).toBe(pending);
  });
  it('single speaker is neutral, respects manual group labels and keeps overlap and gaps separate',()=>{
    const a=asSingleSpeaker(anchor,'发言人：',[]);
    const b=asSingleSpeaker({...pending,shortSpeechPending:true},'发言人：',[a]);
    expect(a).toMatchObject({role:'other',speaker:'发言人：',reviewReason:'金额不一致'});
    expect(b).toMatchObject({role:'other',speaker:'发言人：',shortSpeechPending:true});
    expect(groupHearingLines([a,b])).toHaveLength(1);
    const renamed={...a,speaker:'模拟证人：',matchReason:'人工更正'};
    expect(asSingleSpeaker(pending,'发言人：',[renamed]).speaker).toBe('模拟证人：');
    for(const reason of ['多人同时发言','请补录原话']){
      const separate=asSingleSpeaker({...pending,reviewReason:reason},'发言人：',[a]);
      expect(separate.singleSpeaker).toBeFalsy();
      expect(groupHearingLines([a,separate,b])).toHaveLength(3);
    }
  });
});
