import type { SpeakerRole } from './hearingSessions';
import { detectHearingProfile, hearingProfiles, speakerPresets, type HearingProfile } from './hearingPresets';

// Recognize even titles from other proceedings, so an explicit address to
// "被告人" cannot fall through to either "被告" or an undirected question.
const aliases = new Map([
  ['仲裁申请人', '申请人'], ['仲裁被申请人', '被申请人'],
  ['被申请方', '被申请人'], ['申请方', '申请人'],
  ['上诉方', '上诉人'], ['被上诉方', '被上诉人'],
  ['公诉机关', '公诉人'], ['辩护律师', '辩护人'],
]);
const titles = [...new Set([
  ...aliases.keys(), '原被告双方', '双方', '法官', '原告人', '控方', '辩方', '公诉方',
  ...Object.keys(hearingProfiles).flatMap(key =>
    speakerPresets(key as HearingProfile, '').map(p => p.label)),
])].sort((a,b) => b.length - a.length);

function address(text: string) {
  const title = titles.find(label => text.startsWith(label));
  if (!title) return null;
  const rest = text.slice(title.length).replace(/^(?:方)?(?:委托诉讼代理人|诉讼代理人|委托代理人|代理人)?[，,：:]?/, '');
  return {title, rest};
}

// Older callers may only supply a party description. Explicit session
// profiles always take precedence over this compatibility fallback.
function defaultProfile(role: string): HearingProfile {
  const head = role.split(/[（(]/)[0];
  const proceedingStage = /再审/.test(head) ? '再审' : /执行/.test(head) ? '执行' :
    /上诉人/.test(head) ? '二审' : /劳动者|用人单位/.test(role) ? '劳动仲裁' :
    /申请人/.test(head) ? '仲裁' : '一审';
  return detectHearingProfile({proceedingStage, ourRole: role});
}

type Decision = 'judge' | 'inferred' | 'opponent' | 'skip';

export function hearingQuestion(role: SpeakerRole, speaker: string, text: string,
  ourRole: string, ourParty: string, opposingParty: string, profile = defaultProfile(ourRole)): Decision {
  const s = text.replace(/\s+/g, '').replace(/^(?:下面|接下来|现在)[，,]?/, '');
  if (s.length < 3 || role === 'ours' || role === 'opposing') return 'skip';
  const label = speaker.trim().replace(/[：:]+$/, '');
  const presiding = /^(?:审判长|审判员|执行法官|法官|仲裁员|首席仲裁员|独任仲裁员)$/.test(label);
  if (!presiding && (titles.includes(label) || label === '多人待核')) return 'skip';
  const judge = role === 'judge' || presiding;
  // Only explicitly unassigned speakers can be inferred from courtroom
  // wording. Named witnesses, parties and counsel may be quoting the bench.
  if (!judge && !/^(?:身份待核|发言人待核|未知|(?:说话人|发言人)\s*\d*)$/.test(label)) return 'skip';

  const presets = speakerPresets(profile, ourRole);
  const sideOf = (title: string) => {
    if (/^(我方|对方)/.test(title)) return 'other';
    if (title.startsWith('仲裁') && !['commercial','labor','arbitrationReview'].includes(profile)) return 'other';
    title = aliases.get(title) ?? title;
    if (title === '被告人' && (profile === 'criminalAppeal' || profile === 'criminalRetrial')) title = '原审被告人';
    if (profile === 'retrial' && /^被?申请人$/.test(title)) title = '再审' + title;
    return presets.find(p => p.label === title)?.role ?? 'other';
  };
  const prefix = s.match(/^(请问|请|由)?[，,]?/)?.[0] || '';
  const direct = s.slice(prefix.length);
  const call = address(direct);
  let rest = call?.rest ?? direct;
  let joint = false;
  if (call) {
    if (call.title === '双方' || call.title === '原被告双方') {
      if (call.title === '原被告双方' && profile !== 'civil' && profile !== 'administrative') return 'skip';
      if (profile.startsWith('criminal') || !presets.some(p => p.role === 'opposing' && !p.label.startsWith('对方'))) return 'skip';
      joint = true;
      rest = rest.replace(/^当事人[，,：:]?/, '');
    } else {
      const side = sideOf(call.title);
      const second = /^[、和与及]/.test(rest) ? address(rest.slice(1)) : null;
      if (second) {
        const other = sideOf(second.title);
        if (!((side === 'ours' && other === 'opposing') || (side === 'opposing' && other === 'ours'))) return 'skip';
        joint = true;
        rest = second.rest.replace(/^双方[，,：:]?/, '');
      } else if (side === 'opposing') return 'opponent';
      else if (side !== 'ours') return 'skip';
    }
  }

  const opponent = opposingParty.replace(/\s+/g, '');
  const ours = ourParty.replace(/\s+/g, '');
  if (!joint && opponent.length >= 2 && s.includes(opponent) &&
      !(ours && s.includes(ours)) && (!call || rest.startsWith(opponent))) return 'opponent';

  const instruction = rest.replace(/^请[，,]?/, '');
  const command = /^(?:先|分别|继续)?(?:回答|说明|陈述|答辩|举证|质证|出示证据|核实|核对|发表(?:质证|辩论|辩护|答辩)?意见|(?:作|做)最后陈述|就.{1,48}(?:发表意见|进行质证|作出说明))/.test(instruction);
  const question = /^(?:对.{1,48})?(?:有无异议|有无补充|有何意见|有没有异议|是否认可|是否收到|是否申请回避|是否同意调解)/.test(instruction);
  if (!judge) {
    if (!call) return 'skip';
    return (command && (s.startsWith('请') || rest.startsWith('请'))) || question ? 'inferred' : 'skip';
  }
  const inquiry = /[？?]|请问|什么意见|有何意见|是否|有无|有没有|怎么计算|如何|有何依据|依据是什么|能否|为什么|吗[。！]?$/.test(s);
  const request = (call || /^(?:请|由|你|您|各方|继续)/.test(s)) &&
    (command || /核实|确认|说明|陈述|发表意见|回答|回应|答辩|举证|质证|出示证据|提交证据|异议|补充/.test(instruction));
  return inquiry || request ? 'judge' : 'skip';
}
