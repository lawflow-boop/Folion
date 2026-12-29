import {describe,expect,it} from 'vitest';
import {automaticChairLabel, detectHearingProfile, hearingProfiles, presetChoices, speakerPresets, typedSpeakerRole,
  type HearingContext, type HearingProfile} from '../../src/lib/hearingPresets';
import {correctIdentity} from '../../src/lib/hearingIdentity';
import type {Utterance} from '../../src/lib/hearingSessions';

const ctx = (fields: Partial<HearingContext>) =>
  detectHearingProfile({proceedingStage:'一审',ourRole:'我方为原告', ...fields});
const row: Utterance = {id:'sample',time:'12:00:00',speaker:'身份待核：',role:'other',
  reviewReason:'发言人待核',text:'模拟发言'};

describe('speaker recommendations by active proceeding', () => {
  it.each([
    [{proceedingStage:'重审一审'},'civil'],
    [{proceedingStage:'重审二审'},'appeal'],
    [{proceedingStage:'刑事二审'},'criminalAppeal'],
    [{proceedingStage:'再审审查',caseNumber:'（2026）测试刑申1号'},'criminalRetrial'],
    [{proceedingStage:'二审',ourRole:'上诉人（原审被告人）'},'criminalAppeal'],
    [{proceedingStage:'一审',caseNumber:'（2026）测试刑初2号'},'criminal'],
    [{proceedingStage:'一审',causeOfAction:'危险驾驶罪'},'criminal'],
    [{proceedingStage:'二审',caseName:'不服劳动仲裁',court:'示例中级人民法院'},'appeal'],
    [{proceedingStage:'一审',caseName:'不服劳动仲裁',ourRole:'我方为原告（原仲裁被申请人）'},'civil'],
    [{proceedingStage:'一审',caseName:'刑事案件相关的合同纠纷',caseNumber:'测试民初1号'},'civil'],
    [{proceedingStage:'仲裁',court:'示例劳动人事争议仲裁委员会'},'labor'],
    [{proceedingStage:'仲裁',causeOfAction:'劳动合同纠纷'},'labor'],
    [{proceedingStage:'仲裁',court:'示例仲裁委员会'},'commercial'],
    [{proceedingStage:'商事仲裁',caseName:'劳动服务采购合同'},'commercial'],
    [{proceedingStage:'劳动仲裁'},'labor'],
    [{proceedingStage:'撤销仲裁裁决'},'arbitrationReview'],
    [{proceedingStage:'不予执行仲裁审查'},'arbitrationReview'],
    [{proceedingStage:'强制执行',caseName:'商事仲裁'},'enforcement'],
    [{proceedingStage:'再审',caseName:'商事仲裁'},'retrial'],
    [{proceedingStage:'二审',caseNumber:'测试行终3号'},'administrativeAppeal'],
    [{ourRole:'我方为申请人'},'civil'],
    [{caseName:'劳动仲裁',ourRole:'我方为劳动者'},'labor'],
    [{caseName:'劳动仲裁后起诉',ourRole:'我方为被告'},'civil'],
    [{caseNumber:'测试刑终9号'},'criminalAppeal'],
    [{proceedingStage:'劳动仲裁后民事二审'},'appeal'],
    [{caseNumber:'测试民再7号'},'retrial'],
  ] as [Partial<HearingContext>,HearingProfile][])('uses %s', (fields,expected) => {
    expect(ctx(fields)).toBe(expected);
  });

  it('exposes both agents first in every dropdown without duplicate labels',()=>{
    for(const profile of Object.keys(hearingProfiles) as HearingProfile[]){
      const presets=speakerPresets(profile,'');
      expect(presets.slice(0,2)).toEqual([{label:'我方代理人',role:'ours'},{label:'对方代理人',role:'opposing'}]);
      expect(new Set(presets.map(p=>p.label)).size).toBe(presets.length);
      expect(presets.some(p=>p.role==='judge')).toBe(true);
    }
  });

  it.each([
    ['civil','被告（反诉原告）','反诉原告','ours'],
    ['civil','被告（反诉原告）','原告代理人','opposing'],
    ['civil','第三人','被告','other'],
    ['civil','我方（原告）','原告','ours'],
    ['appeal','我方为上诉人（原审被告）','被上诉人代理人','opposing'],
    ['appeal','我方为被上诉人（原审原告）','上诉人','opposing'],
    ['appeal','我方为被上诉人','被上诉人','ours'],
    ['appeal','我方为原告','上诉人','other'],
    ['enforcement','被执行人','申请执行人','opposing'],
    ['retrial','我方为被申请人','再审被申请人','ours'],
    ['commercial','我方为仲裁被申请人','申请人','opposing'],
    ['labor','我方为被申请人','劳动者','other'],
    ['labor','劳动者','申请人','other'],
    ['labor','申请人（用人单位）','用人单位','ours'],
    ['labor','申请人（用人单位）','劳动者','opposing'],
    ['criminal','刑事被告人','辩护人','ours'],
    ['criminal','被告人','公诉人','other'],
    ['criminal','被害人','辩护人','other'],
    ['criminalAppeal','上诉人（原审被告人）','辩护人','ours'],
    ['criminalAppeal','上诉人（原审自诉人）','原审被告人','other'],
  ] as [HearingProfile,string,string,string][])('%s / %s / %s', (profile,role,label,side) => {
    const opts=speakerPresets(profile,role);
    expect(opts.find(p=>p.label===label)?.role).toBe(side);
    expect(typedSpeakerRole(label+'：',opts)).toBe(side);
  });

  it('keeps custom titles, skips unknown labels, and does not label counsel as judges',()=>{
    const options=speakerPresets('commercial','我方为被申请人');
    expect(typedSpeakerRole('首席代理人',options)).not.toBe('judge');
    expect(typedSpeakerRole('我方代理人（甲）',options)).toBe('ours');
    const edited=correctIdentity(row,'模拟甲代理人：','opposing');
    const extra=presetChoices(options,[row,edited,edited]);
    expect(extra.slice(options.length)).toEqual([{label:'模拟甲代理人',role:'opposing'}]);
    expect(typedSpeakerRole('模拟甲代理人',extra)).toBe('opposing');
    expect(edited.reviewReason).toBeUndefined();
    expect(correctIdentity({...row,alternativeText:'备选'},'我方代理人：','ours').reviewReason).toBe('文字待核');
    expect(correctIdentity({...row,reviewReason:'多人同时发言'},'我方代理人：','ours').reviewReason).toBe('多人同时发言');
  });
});

describe('automatic presiding labels',()=>{
  it.each([
    ['civil','仲裁员','审判长'],
    ['criminalAppeal','审判长 / 法官','审判长'],
    ['arbitrationReview','仲裁员','审判长'],
    ['labor','审判长','仲裁员'],
    ['commercial','审判长 / 法官','仲裁员'],
    ['commercial','独任仲裁员','独任仲裁员'],
    ['enforcement','审判长','执行法官'],
  ] as const)('adjusts %s only for a generic automatic judge / %s',(profile,label,expected)=>{
    expect(automaticChairLabel(label,'judge',profile)).toBe(expected);
    expect(automaticChairLabel(label,'judge',profile,'人工更正')).toBe(label);
    expect(automaticChairLabel(label,'other',profile)).toBe(label);
    expect(automaticChairLabel('模拟主持人甲','judge',profile)).toBe('模拟主持人甲');
  });
});
