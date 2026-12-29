import type {SpeakerRole, Utterance} from './hearingSessions';

export const hearingProfiles = {
  civil: '民事一审', appeal: '民事二审', retrial: '再审', enforcement: '执行',
  criminal: '刑事一审', criminalAppeal: '刑事二审', criminalRetrial: '刑事再审',
  commercial: '商事仲裁', labor: '劳动仲裁', arbitrationReview: '仲裁司法审查',
  administrative: '行政一审', administrativeAppeal: '行政二审',
} as const;
export type HearingProfile = keyof typeof hearingProfiles;
export type SpeakerPreset = {label: string; role: SpeakerRole};
export type HearingContext = {
  proceedingStage: string; ourRole: string; caseName?: string; court?: string;
  caseNumber?: string; causeOfAction?: string;
};

export function detectHearingProfile(ctx: HearingContext): HearingProfile {
  const stage = ctx.proceedingStage.replace(/\s/g, '');
  const number = ctx.caseNumber?.replace(/\s/g, '') || '';
  const court = ctx.court || '';
  const description = [ctx.causeOfAction, ctx.caseName].join(' ');
  const role = ctx.ourRole;
  const labor = /劳动|人事争议|劳仲|劳人仲/.test([stage, court, number, description].join(' '));
  const review = /撤销.{0,8}仲裁裁决|不予执行.{0,6}仲裁|撤裁|仲裁司法审查|仲裁协议效力/;
  if (review.test(stage)) return 'arbitrationReview';
  if (/执行/.test(stage) && !/刑罚/.test(stage)) return 'enforcement';
  const trial = /二审|第二审|上诉|再审|一审|第一审|重审/.test(stage);
  if (!trial && /劳动仲裁|劳动人事争议仲裁/.test(stage)) return 'labor';
  if (!trial && /商事仲裁/.test(stage)) return 'commercial';
  if (!trial && /仲裁/.test(stage)) return labor ? 'labor' : 'commercial';

  const courtCase = /[民刑行](?:初|终|再|申)|民特/.test(number) || /人民法院/.test(court);
  const generic = !trial || stage === '一审';
  if (!courtCase && generic &&
      (/仲裁院|仲裁委/.test(court) || /劳人仲|劳仲|仲案字/.test(number))) {
    return labor ? 'labor' : 'commercial';
  }
  if (generic && (review.test(description) || (/民特/.test(number) && review.test(role)))) return 'arbitrationReview';
  if (generic && !courtCase && !/不服|诉讼|起诉|仲裁后|裁后/.test(description) &&
      (/劳动仲裁|劳动人事争议仲裁|商事仲裁/.test(description) ||
       (/仲裁/.test(description) && /申请人/.test(role))))
    return labor ? 'labor' : 'commercial';

  // The active proceeding takes precedence over the shared case title.
  const category = (s: string) => /刑事|刑初|刑终|刑再|刑申|刑附民/.test(s) ? 'criminal'
    : /行政|行初|行终|行再|行申/.test(s) ? 'administrative'
    : /民事|民初|民终|民再|民申/.test(s) ? 'civil' : undefined;
  const kind = category(stage) ?? category(number) ??
    (/辩护人|被告人|公诉人|自诉人|犯罪嫌疑人|被害人|附带民事/.test(role) ? 'criminal' : undefined) ??
    category(role) ?? category(ctx.causeOfAction || '') ??
    (/(?:罪|罪案|罪一审|罪二审|罪再审)(?:$|[\s，、（(])|涉嫌.{1,18}罪/.test(description) ? 'criminal' : undefined) ??
    category(ctx.caseName || '');
  const retrial = /再审|检察监督/.test(stage) || (generic && /[民刑行](再|申)/.test(number));
  const second = /二审|第二审|上诉/.test(stage) || (generic && /[民刑行]终/.test(number));
  if (retrial) return kind === 'criminal' ? 'criminalRetrial' : 'retrial';
  if (kind === 'criminal') return second ? 'criminalAppeal' : 'criminal';
  if (kind === 'administrative') return second ? 'administrativeAppeal' : 'administrative';
  return second ? 'appeal' : 'civil';
}

const reps = ['我方代理人','对方代理人','我方当事人','对方当事人'];
const court = ['审判长','审判员'];
const common = ['书记员','证人','鉴定人','翻译人员'];
const extras = ['第三人','第三人代理人'];
const criminalParties = ['我方辩护人','被害人','自诉人','诉讼代理人','附带民事诉讼原告人','附带民事诉讼被告人'];
const arbitration = ['申请人','被申请人','申请人代理人','被申请人代理人'];
const appeal = ['上诉人','被上诉人','上诉人代理人','被上诉人代理人',...extras,'原审原告','原审被告'];
const labels: Record<HearingProfile,string[]> = {
  civil: [...court,'原告','被告','原告代理人','被告代理人',...extras,'反诉原告','反诉被告','人民陪审员',...common],
  appeal: [...court,...appeal,...common],
  retrial: [...court,'再审申请人','再审被申请人','再审申请人代理人','再审被申请人代理人',...extras,'原审原告','原审被告',...common],
  enforcement: ['执行法官','申请执行人','被执行人','申请执行人代理人','被执行人代理人','案外人','异议人',...common],
  criminal: [...court,'公诉人','被告人','辩护人',...criminalParties,'人民陪审员',...common],
  criminalAppeal: [...court,'检察员','上诉人（原审被告人）','原审被告人','辩护人','上诉人','公诉人',...criminalParties,...common],
  criminalRetrial: [...court,'检察员','原审被告人','辩护人','申诉人',...criminalParties,...common],
  commercial: ['首席仲裁员','仲裁员','独任仲裁员',...arbitration,'仲裁秘书','反请求申请人','反请求被申请人','证人','鉴定人','翻译人员'],
  labor: ['仲裁员','首席仲裁员',...arbitration,'劳动者','用人单位','第三人',...common],
  arbitrationReview: [...court,...arbitration,...common],
  administrative: [...court,'原告','被告','原告代理人','被告代理人','行政机关负责人',...extras,...common],
  administrativeAppeal: [...court,...appeal,'行政机关负责人',...common],
};

function partySide(label: string, role: string, profile: HearingProfile): SpeakerRole {
  if (label.startsWith('我方')) return 'ours';
  if (label.startsWith('对方')) return 'opposing';
  if (/^(审判长|审判员|执行法官|法官|(?:首席|独任)?仲裁员)$/.test(label)) return 'judge';
  const clean = role.replace(/\s+/g,'');
  // An earlier party status in parentheses cannot reverse the current one.
  const head = clean.split(/[（(]/)[0];
  const current = /^(?:我方)?(?:为|是|代理)?$/.test(head) ? clean : head;
  const party = label.replace(/(?:委托诉讼代理人|诉讼代理人|代理人)$/, '');
  if (/^criminal/.test(profile)) {
    const defense = /被告人|辩护人|犯罪嫌疑人/.test(current) || /上诉人[（(]原审被告人/.test(clean);
    if (party === '上诉人') return /^(?:我方(?:为|是|代理)?)?上诉人/.test(current) ? 'ours' : 'other';
    if (['被告人','原审被告人','辩护人','上诉人（原审被告人）'].includes(party)) {
      if (party.startsWith('上诉人') && !current.includes('上诉人')) return 'other';
      return defense && !/附带民事/.test(current) ? 'ours' : 'other';
    }
    if (party && ['自诉人','被害人','附带民事诉讼原告人','附带民事诉讼被告人','申诉人'].includes(party)
      && current.includes(party)) return 'ours';
    return 'other';
  }
  if (party === '第三人') return current.includes('第三人') ? 'ours' : 'other';
  if (party === '案外人' || party === '异议人') return current.includes(party) ? 'ours' : 'other';
  const pairs: [string,string][] = [];
  if (profile === 'appeal' || profile === 'administrativeAppeal') pairs.push(['上诉人','被上诉人']);
  if (profile === 'civil' || profile === 'administrative') pairs.push(['原告','被告']);
  if (profile === 'civil' && /反诉/.test(clean)) pairs.push(['反诉原告','反诉被告']);
  if (profile === 'retrial') pairs.push(['再审申请人','再审被申请人']);
  if (profile === 'enforcement') pairs.push(['申请执行人','被执行人']);
  if (['commercial','labor','arbitrationReview'].includes(profile)) pairs.push(['申请人','被申请人']);
  if (profile === 'labor') pairs.push(['劳动者','用人单位']);
  if (profile === 'commercial' && /反请求/.test(clean)) pairs.push(['反请求申请人','反请求被申请人']);
  for (const [a,b] of pairs) {
    if (party !== a && party !== b) continue;
    let source = /^(反诉|反请求)/.test(a) ? clean : current.replace(/(?:原审|反诉|反请求)(?:原告|被告|被?申请人)/g,'');
    if (a === '原告') source = source.replace(/(?:原告|被告)人/g, '');
    if (profile === 'retrial' && !source.includes('再审')) source = source.replace(/被?申请人/, '再审$&');
    if (profile === 'labor' && a === '劳动者') source = clean;
    const mine = source.includes(b) ? b : source.includes(a) ? a : undefined;
    return !mine ? 'other' : party === mine ? 'ours' : 'opposing';
  }
  return 'other';
}

export function speakerPresets(profile: HearingProfile, ourRole: string) {
  return [...reps, ...labels[profile]].map(label => ({label,role:partySide(label,ourRole,profile)}));
}

export function typedSpeakerRole(value: string, presets: SpeakerPreset[]): SpeakerRole | undefined {
  const name = value.trim().replace(/[：:]+$/, '');
  if (name.startsWith('我方')) return 'ours';
  if (name.startsWith('对方')) return 'opposing';
  if (name === '法官') return 'judge';
  const exact = presets.find(p => name === p.label);
  if (exact) return exact.role;
  const simplified = name.replace(/方?(?:委托诉讼|诉讼)?代理人$/, '代理人');
  return presets.find(p => simplified === p.label || simplified === p.label + '代理人')?.role;
}

export function presetChoices(presets: SpeakerPreset[], lines: Utterance[]) {
  const choices = new Map(presets.map(p => [p.label,p]));
  for (const line of lines) {
    const label = line.speaker.trim().replace(/[：:]+$/, '');
    if (line.matchReason !== '人工更正' || !label || choices.has(label) ||
        /待核|^说话人\s*\d+$/.test(label)) continue;
    choices.set(label,{label,role:line.role});
  }
  return [...choices.values()];
}


// Only translate the recognizer's generic presiding labels. A manually
// assigned title, named person or non-judicial speaker is left intact.
export function automaticChairLabel(label: string, role: SpeakerRole, profile?: HearingProfile, reason?: string) {
  const title = label.trim().replace(/[：:]+$/, '');
  if (!profile || role !== 'judge' || reason === '人工更正' ||
      !/^(?:审判长(?:\s*\/\s*法官)?|审判员|法官|执行法官|(?:独任|首席)?仲裁员)$/.test(title)) return label;
  if (profile === 'commercial' || profile === 'labor') {
    return title.endsWith('仲裁员') ? title : '仲裁员';
  }
  if (profile === 'enforcement') return '执行法官';
  return title === '审判员' ? title : '审判长';
}
