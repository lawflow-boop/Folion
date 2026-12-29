import type {Utterance} from './hearingSessions';
import {hearingQuestion} from './hearingQuestions';
import type {HearingProfile} from './hearingPresets';

export type AlertPlan = {title:string; advice:string; question:string; statement:string;
  previous?: {id:string; time:string; text:string}; comparedSource?:number};
const preceding = (line:Utterance) => ({id:line.id,time:line.lastSpeechTime || line.time,text:line.text.slice(-140)});
const hearsay = /[?？]|是否|请问|据说|听说|(?:对方|原告|被告|申请人|证人)(?:称|说|主张)|假如|如果|假设|即便|并非没有|不是没有|并非未/;

function datedPayment(text:string) {
  const days = [...text.normalize('NFKC').matchAll(/(?:^|[^0-9])((?:19|20)\d\d)(?:年|[-./])(\d{1,2})(?:月|[-./])(\d{1,2})(?:日|号)?(?!\d)/g)];
  if (days.length!==1 || hearsay.test(text) || denial.test(text) || !admission.test(text)) return null;
  const [,y,m,d]=days[0];
  const date=new Date(Date.UTC(+y,+m-1,+d));
  if (date.getUTCFullYear()!==+y || date.getUTCMonth()!==+m-1 || date.getUTCDate()!==+d) return null;
  return y+'年'+Number(m)+'月'+Number(d)+'日';
}

type Side = {ourRole:string;ourParty:string;opposingParty:string;profile?:HearingProfile};
// Match only complete, unambiguous RMB amounts. In particular, 30万元 must
// never match the suffix of 130万元, or the figures in a foreign currency.
const money = /[0-9零〇一二三四五六七八九十百千万亿两]+(?:[.点,][0-9零〇一二三四五六七八九十百千万亿两]+)*元/g;

function amounts(text:string): string[] {
  if (/美元|港元|日元|欧元|英镑|美金|USD|HKD|[负−-]\s*\d/i.test(text)) return [];
  const found = text.normalize('NFKC').replace(/萬/g,'万').replace(/億/g,'亿').match(money) || [];
  return found.map(value => {
    const raw = value.slice(0,-1).replace('点','.');
    const simple = raw.match(/^((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(万|亿)?$/);
    if (simple) {
      const cents = Math.round(Number(simple[1].replace(/,/g,''))*100) *
        (simple[2]==='亿'?100000000:simple[2]==='万'?10000:1);
      if (Number.isSafeInteger(cents)) return String(cents);
    }
    const tens = raw.match(/^([一二两三四五六七八九]?)(十?)([一二三四五六七八九]?)(万|亿)?$/);
    if (tens && (tens[2] || !tens[3])) {
      const digit = (v:string) => '零一二三四五六七八九'.indexOf(v.replace('两','二'));
      const n = tens[2] ? (tens[1]?digit(tens[1]):1)*10 + digit(tens[3]) : digit(tens[1]);
      if (n>0) return String(n*(tens[4]==='亿'?1e8:tens[4]==='万'?1e4:1)*100);
    }
    return value;
  });
}

const denial = /(?:没(?:有)?|不曾|从未|未曾|并未|未)(?:实际|曾经)?(?:收到|收取|收款|签收|签署|签字|交付|支付|付款)/;
const admission = /收到|收取|收款|签收|签署|签字|交付|支付|付款/;
const topic = (s:string) => /签收|交付|收货/.test(s) ? '交付' :
  /签署|签字|盖章/.test(s) ? '签署' : /收款|收到|收取/.test(s) ? '收款' :
  /支付|付款|转账|汇款/.test(s) ? '付款' : '';

export function planHearingAlert(line:Utterance, prior:Utterance[], side:Side): AlertPlan|null {
  const s = line.text.trim().slice(-600);
  if (!s || line.reviewReason || line.shortSpeechPending || s.length < 3) return null;
  const ask = hearingQuestion(line.role,line.speaker,s,side.ourRole,side.ourParty,side.opposingParty,side.profile);
  if (ask === 'opponent') return null;
  if (line.role==='judge' && /(?:有无|还有|是否有).{0,6}补充|最后陈述|结束法庭调查/.test(s)) {
    const last = [...prior].reverse().find(p=>!p.shortSpeechPending && !p.reviewReason &&
      (p.role==='ours' || hearingQuestion(p.role,p.speaker,p.text,side.ourRole,side.ourParty,side.opposingParty,side.profile)==='judge'));
    if (last && last.role!=='ours') return {
      title:'核对有无遗漏答复', previous:preceding(last),
      advice:'本场近期笔录中，'+last.time+' 提问后未见明确标为我方的答复。请先核对分人和记录是否完整。',
      question:'', statement:'就此前询问的事项，我方申请补充说明。',
    };
  }
  if (ask === 'judge' || ask === 'inferred') {
    return {
      title: ask==='judge'?'庭上提问':'请确认提问对象',
      advice:'先核对提问指向和相关证据。未确认的金额、期间或签收情况请留待核实。',
      question:'',statement:'请允许我方核对相关材料后，就这个问题作具体说明。',
    };
  }
  if (line.role!=='opposing' || hearsay.test(s)) return null;
  const subject = topic(s);
  if (subject && admission.test(s)) {
    const values = amounts(s);
    const candidates = values.length===1 && line.clusterId && !line.clusterId.startsWith('unbound-')
      ? [...prior].reverse().filter(p => p.role==='opposing' && !p.shortSpeechPending && !p.reviewReason &&
          p.clusterId===line.clusterId && !hearsay.test(p.text) && admission.test(p.text) &&
          subject===topic(p.text) && amounts(p.text).length===1 && values[0]===amounts(p.text)[0])
      : [];
    const other = candidates.find(p=>denial.test(s)!==denial.test(p.text));
    if (other) return {
      title:'同一发言人的表述可能有变化',previous:preceding(other),
      advice:'两次发言提到相同金额，收付或履行的表述不同。请先确认是否涉及同一笔交易。',
      question:'两次陈述所指的交易是否相同？请具体说明时间、金额和凭证。',
      statement:'请对方明确两次陈述涉及的交易，并说明表述不同的原因。',
    };
    const date = datedPayment(s);
    const earlier = date && (subject==='付款' || subject==='收款') &&
      candidates.find(p=>datedPayment(p.text) && datedPayment(p.text)!==date);
    if (earlier) return {
      title:'同金额的日期需要核对', previous:preceding(earlier),
      advice:'前文提到'+datedPayment(earlier.text)+'，本次提到'+date+'。可能涉及不同交易或不同时间节点。',
      question:'这两次发言所指的是同一笔款项吗？所说日期是付款日还是到账日？',
      statement:'请对方分别说明两处日期的含义，并指出对应的银行凭证。',
    };
    const disputed = denial.test(s) || /不认可|否认|不是|并非/.test(s);
    if (subject==='收款' || subject==='付款') return {
      title:disputed?'核对款项争议':'核对款项性质',
      advice:'请分开核对资金到账、款项用途及对应合同，注意对方是否附加条件。',
      question:'请明确付款人、收款账户、到账日期，以及这笔款项对应的交易。',
      statement:'请法庭将对方关于款项往来及其用途的完整陈述记入笔录。',
    };
    return {
      title:'核对'+subject+'情况', advice:'请区分经办人、实际发生时间和凭证记载，核对是否存在代办或补签。',
      question:'具体由谁经办、何时完成，有无原始凭证？',statement:'请对方明确经办人的身份，并出示相应原始凭证。',
    };
  }
  if (/认可|承认|确认|撤回|放弃|无异议|没有异议|有异议|否认/.test(s)) return {
    title:'核对陈述范围',advice:'请核对对方说的是证据真实性、事实经过还是责任承担，留意限定条件。',
    question:'请明确该意见具体针对哪项证据或事实，范围到哪里？',statement:'请将对方陈述的具体范围和所附条件一并记入笔录。',
  };
  if (/利息|违约金|到期日|起算日|逾期/.test(s)) return {
    title:'核对计算口径', advice:'请对照合同与付款记录，核对计算基数、起止时间及中途付款。',
    question:'计算的基数、利率和起止日期分别是什么？期间的付款如何扣减？',statement:'',
  };
  return null;
}

// These are search leads, not findings about a party or a transaction.
export function compareExcerpt(plan:AlertPlan, line:Utterance, snippets:string[]): AlertPlan {
  const text = line.text.slice(-600);
  const values = amounts(text);
  if (line.role!=='opposing' || values.length!==1 || !topic(text) || !admission.test(text) ||
      plan.previous) return plan;
  const match = snippets.findIndex(s => {
    const nums = amounts(s);
    return !hearsay.test(s) && nums.length===1 && nums[0]===values[0] &&
      topic(s)===topic(text) && admission.test(s) && denial.test(s)!==denial.test(text);
  });
  return match >= 0 ? {
    title:'案卷与发言中的表述不同', comparedSource:match,
    advice:'本案材料中有同金额的相反表述，请先核对交易、发言人和陈述时间，确认是否指向同一事实。',
    question:'这两处表述指向同一笔交易吗？请说明有关时间及凭证。',
    statement:'请允许我方核对相关材料后，就两处表述的差异进一步询问。',
  } : plan;
}
