import type { SpeakerRole } from './hearingSessions';

// Judge labels are evidence, not a prerequisite. For an unidentified speaker
// require both a direct address and an instruction specific to proceedings.
export function hearingQuestion(role: SpeakerRole, speaker: string, text: string,
  ourRole: string, ourParty: string, opposingParty: string): 'judge' | 'inferred' | 'opponent' | 'skip' {
  const s = text.replace(/\s+/g, '').replace(/^(?:下面|接下来|现在)[，,]?/, '');
  if (role === 'ours' || role === 'opposing') return 'skip';
  const judge = role === 'judge' || /^(?:审判长|审判员|法官|仲裁员|首席仲裁员)(?:[：:]|$)/.test(speaker);
  if (s.length < 3 || (!judge && (role !== 'other' || /^(?:证人|第三人|书记员|多人待核)/.test(speaker)))) return 'skip';
  // Normalize a pair only in the direct address, not a reference to the
  // opponent later in the question (e.g. 请被告就原告提交的证据发表意见).
  const addressed = s.replace(/^(请问|请)?([，,]?)(?:原告[、和与及]被告|被告[、和与及]原告|上诉人[、和与及]被上诉人|被上诉人[、和与及]上诉人|(?:再审)?申请人[、和与及](?:再审)?被申请人|(?:再审)?被申请人[、和与及](?:再审)?申请人|申请执行人[、和与及]被执行人|被执行人[、和与及]申请执行人)(?:双方)?/, '$1$2双方');
  const call = addressed.match(/^(?:请问|请)?[，,]?(原被告双方|双方|原告|被告|再审被申请人|再审申请人|被申请人|申请人|被上诉人|上诉人|被执行人|申请执行人)(?:方)?(?:委托诉讼代理人|诉讼代理人|代理人)?[，,、：:]?(.*)/);
  const pairs = [['再审申请人','再审被申请人'],['申请执行人','被执行人'],['上诉人','被上诉人'],['申请人','被申请人'],['原告','被告']];
  const head = ourRole.split(/[（(]/)[0];
  const pair = pairs.find(p => p.some(label => head.includes(label)));
  const us = pair && (head.includes(pair[1]) ? pair[1] : pair[0]);
  const them = pair?.find(label => label !== us);
  const target = call?.[1];
  const both = !!target && target.endsWith('双方');
  if (!both && target && them && target.replace(/^再审/,'') === them.replace(/^再审/,'')) return 'opponent';
  if (!both && opposingParty.trim().length >= 2 && s.includes(opposingParty.trim()) &&
      !(ourParty.trim() && s.includes(ourParty.trim())) && (!us || target !== us)) return 'opponent';
  if (judge) {
    const inquiry = /[？?]|请问|什么意见|有何意见|是否|有无|有没有|怎么计算|如何|有何依据|依据是什么|能否|为什么|吗[。！]?$/.test(s);
    const request = /^(?:请|由|原告|被告|双方|再审|申请人|被申请人|上诉人|被上诉人|被执行人|申请执行人|你|您|各方|继续|下面)/.test(s)
      && /核实|确认|说明|陈述|发表意见|回答|回应|答辩|举证|质证|出示证据|提交证据|异议|补充/.test(s);
    return inquiry || request ? 'judge' : 'skip';
  }
  if (!call || !target || (!both && (!us || target.replace(/^再审/,'') !== us.replace(/^再审/,'')))) return 'skip';
  const rest = call[2].replace(/^请[，,]?/, '');
  const command = /^(?:先|分别|继续)?(?:回答|说明|陈述|答辩|举证|质证|出示证据|核实|核对|发表(?:质证|辩论)?意见|就.{1,48}(?:发表意见|进行质证|作出说明))/.test(rest);
  const question = /^(?:对.{1,48})?(?:有无异议|有无补充|有何意见|有没有异议|是否认可|是否收到|是否申请回避|是否同意调解)/.test(rest);
  return (command && (s.startsWith('请') || call[2].startsWith('请'))) || question ? 'inferred' : 'skip';
}
