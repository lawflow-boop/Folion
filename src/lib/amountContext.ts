// Closed rule for the character 负 before an amount (ADR-005).
// "被告X负100元" can mean "X bears 100" or "X is -100". Surname and
// financial vocabularies cannot separate the two, so they are not used.
// Only syntax and source-backed party names decide; everything else is
// returned for human review.
const role = String.raw`(?:再审被申请人|再审申请人|被上诉人|上诉人|申请执行人|被执行人|被申请人|申请人|原告|被告|第三人)(?:第?[一二三四五六七八九十\d０-９]+人?)?`;
const label = String.raw`(?:[甲乙丙丁双各我对]方|[胜败]诉方|责任方|义务方)`;
// Anonymized names (周某, 李某某) and registered entity names are syntax,
// not vocabulary: no financial metric takes either form.
const entity = String.raw`(?:\p{Script=Han}{1,2}某{1,2}|[\p{Script=Han}A-Za-z0-9·]+(?:公司|银行|事务所|合伙企业))`;
const feeLabel = /^(?:本案)?(?:一审|二审)?(?:案件受理费|受理费|诉讼费用?|保全费|鉴定费|评估费|公告费|执行费|申请费)/;
// An agent 由 follows a fee or payment noun (诉讼费由于某负担 names 于某),
// or opens the clause. A clause-initial 由于 or 由正转负 is no agent.
const agent = /^(?:[^由]*?(?:费用?|款项?)由|由(?![于此正负盈亏]))/;
const roleNote = new RegExp(String.raw`[（(](?:反诉)?${role}[）)]`, 'g');
// Modal or distributive words before 负 make it a verb of bearing.
const allocationMarker = /(?:应|需|须|各|各自|分别|共同|连带|自行|自)$/;
const currencyMarker = /(?:人民币|RMB|CNY|[￥¥])$/i;

export type SignContext = 'allocation' | 'debit' | 'ambiguous';

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function signContext(left: string, names: readonly string[] = []): SignContext {
  const clause = left.replace(/\s/g, '');
  // A bare value, a "label：" heading or a currency word carries the sign.
  // 余额负100元, 利润为负100元 and 张有为负100元 share one syntax, so any
  // other text before 负 needs an explicit minus sign or 应负.
  if (!clause || /[:：]$/.test(clause) || currencyMarker.test(clause)) return 'debit';
  if (allocationMarker.test(clause)) return 'allocation';
  if (agent.test(clause)) return 'allocation';
  const stripRole = (n: string) => n.replace(new RegExp(`^${role}`), '').replace(/^[:：]/, '').replace(roleNote, '');
  const known = names.flatMap(n => n.replace(/\s*([：:])\s*/g, '$1').split(/[、,，;；\s]+/))
    .map(stripRole).flatMap(name => {
      // A conjunction in a name is not a list boundary unless both
      // sides are complete names. Always keep the literal registration.
      const parts = name.split(/[及和与]/).map(stripRole);
      return parts.length > 1 && parts.every(p => p.length >= 2) ? [name, ...parts] : [name];
    }).filter(n => n.length >= 2).sort((a, b) => b.length - a.length).map(escape);
  const named = known.length ? `(?:${known.join('|')}|${entity})` : entity;
  const party = new RegExp(`^(?:${role}${named}?|(?:${role})?${named}|${label})$`, 'u');
  const subject = clause.replace(roleNote, '').replace(feeLabel, '');
  if (party.test(subject) || subject.split(/[、及与和]/).every(item => party.test(item))) return 'allocation';
  return 'ambiguous';
}
