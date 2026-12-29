import {describe, it, expect} from 'vitest';
import {hearingReviewEntries} from '../../src/components/HearingReviewList';
import type {Utterance} from '../../src/lib/hearingSessions';

const row:Utterance={id:'a',speaker:'证人：',text:'模拟内容',time:'12:00:00',role:'other'};
const unresolved:Utterance={...row,clusterId:'unbound-a',speaker:'身份待核：'};
const classify=(props:Partial<Utterance>)=>hearingReviewEntries([{...row,...props}])[0];

describe('pending hearing navigation',()=>{
  it('counts overlapping categories once and keeps the original line number',()=>{
    const disputed={...unresolved,reviewReason:'否定表述不一致',shortSpeechPending:true,alternativeText:'无异议'};
    const entries=hearingReviewEntries([{...row,id:'other'},disputed]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({number:2,target:'text',categories:['identity','short','wording']});
    expect(entries[0].line).toBe(disputed);
  });
  it('distinguishes speaker uncertainty from speech, missing and split tracks',()=>{
    expect(classify(unresolved).target).toBe('identity');
    expect(classify({speaker:'说话人 1：',clusterId:'a'}).target).toBe('identity');
    expect(classify({...unresolved,reviewReason:'多人同时发言'}).categories).toEqual(['identity','overlap']);
    expect(classify({...unresolved,reviewReason:'请补录原话'}).categories).toEqual(['identity','gap']);
    expect(classify({...unresolved,speaker:'多人待核：',matchReason:'可能多人发言，缺少可靠词时间'})).toMatchObject({
      categories:['identity','overlap'],target:'identity',
    });
    expect(classify({...unresolved,reviewReason:'发言人待核',matchReason:'重叠发言分离后人工核对',separatedTrack:1}).categories).toEqual(['identity']);
    expect(classify({voiceContinuation:true,reviewReason:'发言人待核'}).target).toBe('text');
    expect(classify({reviewReason:'未启用多人分段'}).categories).toEqual(['other']);
    expect(classify({reviewReason:'仅实时转写'}).categories).toEqual(['other']);
    expect(classify({speaker:'发言人：',singleSpeaker:true})).toBeUndefined();
    expect(classify({identityBackfilled:true})).toBeUndefined();
  });
});
