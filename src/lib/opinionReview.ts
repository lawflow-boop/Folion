import type { DeliverableItem } from '../types';

export type RiskKind = 'case' | 'adverse' | 'law' | 'inference' | 'pending' | 'blank' | 'contradiction';
export type RiskSeverity = 'block' | 'warn' | 'info';

export interface ReviewFinding {
  id: string;
  kind: RiskKind;
  severity: RiskSeverity;
  label: string;
  reason: string;
  snippet: string;
  matched: string;
  paraIndex: number;
  lineNumber: number;
  suggestion?: string;
  source?: 'llm' | 'deterministic';
}

export interface OpinionReviewSummary {
  findings: ReviewFinding[];
  blockCount: number;
  warnCount: number;
  infoCount: number;
  canDeliverDirectly: boolean;
}

export interface OpinionReviewOptions {
  /** 本案及关联程序的案号。 */
  selfCaseNumbers?: string[];
  allowFormFields?: boolean;
  /** File labels require citation review, but are not editable form fields. */
  sourceNames?: string[];
}

// Check each field separately so the summary cannot hide an external
// citation in a table cell or in the source label printed by Word.
export function reviewDeliverable(
  item: Pick<DeliverableItem, 'key' | 'content' | 'timelineEvents' | 'graphData'>,
  selfCaseNumbers: string[],
) {
  const fields = new Set<string | undefined>([item.content]);
  const sources = new Set<string>();
  const addSource = (e: {sourceFile?: string; relPath?: string}) => {
    if (e.sourceFile) sources.add(e.sourceFile);
    if (e.relPath) sources.add(e.relPath.split('/').pop()!);
  };
  if (item.key === 'timeline') {
    for (const e of item.timelineEvents ?? []) {
      fields.add(e.date).add(e.title).add(e.detail).add(e.party);
      addSource(e);
    }
  } else if (item.key === 'legal_graph') {
    for (const n of item.graphData?.nodes ?? []) fields.add(n.label).add(n.role);
    for (const e of item.graphData?.edges ?? []) {
      fields.add(e.label).add(e.amount);
      addSource(e);
    }
  }
  return runOpinionReview([...fields], {
    selfCaseNumbers,
    sourceNames: [...sources],
    allowFormFields: item.key === 'client_interview' || item.key === 'missing_materials',
  });
}

export function requireExportReview(review: OpinionReviewSummary) {
  const blocker = review.findings.find(f => f.severity === 'block');
  if (blocker) {
    throw new Error(`已暂停导出（${review.blockCount} 项待处理）。${blocker.label}「${blocker.matched}」\n${blocker.reason}`);
  }
}

export interface SemanticReviewContext {
  caseName: string;
  caseNumber?: string;
  selfCaseNumbers?: string[];
  ourRole?: string;
  ourParty?: string;
  opposingParty?: string;
  docName: string;
  isDeliverable?: boolean;
  text: string;
}

// Inspect text as rendered by Word. Keep line boundaries for navigation,
// and keep distinct fields separate. Invisible format controls must not
// interrupt a case number or a placeholder.
function visibleField(text: string) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\p{Default_Ignorable_Code_Point}\ufffe\uffff]/gu, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}[ \t]+|^[ \t]*>[ \t]?/gm, '');
}

// Scan the whole field for numbers split across OCR lines. Keep the
// original paragraph boundaries for navigation and placeholder checks.
const CASE_NUMBER_RE =
  /[（(]\s*(?:[0-9０-９零〇一二三四五六七八九]\s*){4}[)）](?:\s*[\u3400-\u9fff0-9０-９〇A-Za-z·之\-]){1,42}?\s*号/g;

// Across lines a year heading may precede “编号”. Require a serial
// number after the year before treating those paragraphs as one docket.
function isDocketMatch(text: string) {
  if (!/[\r\n]/.test(text)) return true;
  const suffix = text.split(/[)）]/).pop()!.replace(/\s/g, '');
  return /[\u3400-\u9fffA-Za-z]/.test(suffix.slice(0, -1)) &&
    /[0-9０-９零〇一二三四五六七八九十百千万两]/.test(suffix) && !/^(?:年度报告|第?\d+号)/.test(suffix);
}

const EXTERNAL_CASE_PHRASE_RE =
  /(?:指\s*导\s*(?:性\s*)?|公\s*报\s*|典\s*型\s*)案\s*例\s*[:：]?\s*[(（]?\s*(?:第\s*)?[零〇一二三四五六七八九十百千万0-9０-９]+(?:\s+[零〇一二三四五六七八九十百千万0-9０-９]+)*(?:\s*号)?/g;

// Contract clause numbers alone are not statutory citations.
const STATUTE_RE = /(?:《[^《》]{1,120}?(?:法典|法|条例|解释|办法|规定|细则|规章|规则|决定)》|民法典|[\u3400-\u9fff]{1,24}法)第[零〇一二三四五六七八九十百千万两0-9０-９]+条/g;

const BLANK_RE = /〔?待补〕?|〔?待填〕?|XXX+|××+|_{3,}/gi;
const PENDING_RE = /待核(?:实|验)?|尚未核对|未经?核验/g;

export function collectSelfCaseNumbers(
  current: { caseNumber?: string; name: string },
  proceedings: { caseNumber?: string }[],
  files: { name: string; relPath: string }[]
) {
  // Research and precedent filenames must not silently authorize external citations.
  const procedural = files.filter(f =>
    !/另案|他案|别案|类案|检索|参考案例|典型案例|研究决策|指导案例|判决书|裁定书|调解书/.test(f.relPath + '/' + f.name) &&
    /传票|受理通知|应诉通知|立案通知|开庭通知/.test(f.name)
  );
  const sources = [current.caseNumber, current.name, ...proceedings.map(p => p.caseNumber),
    ...procedural.map(f => f.name)];
  return [...new Set(sources.flatMap(extractCaseNumbers))];
}

function normalizeCaseNo(raw: string): string {
  return raw
    .replace(/[（(]/g, '(')
    .replace(/[)）]/g, ')')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s　]+/g, '')
    .toLowerCase();
}

/** Extract case numbers embedded in a string (e.g. case metadata or filenames) */
export function extractCaseNumbers(raw?: string): string[] {
  if (!raw) return [];
  const found: string[] = [];
  CASE_NUMBER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CASE_NUMBER_RE.exec(raw)) !== null) {
    if (!isDocketMatch(m[0])) continue;
    const norm = normalizeCaseNo(m[0]);
    if (norm && !found.includes(norm)) found.push(norm);
  }
  return found;
}

/**
 * Strictly zero-noise deterministic precheck (REQ-008):
 * - NEVER mechanically guesses "不利自认" or "转述套语" via dumb keyword regex (those MUST be evaluated
 *   semantically by the LLM with full awareness of case stance and document authorship).
 * - Filters out self case numbers (`selfCaseNumbers` or a standalone 本案案号 label when no list is supplied)
 *   so the case's own case number is NEVER flagged as an unverified external precedent.
 */
export function runOpinionReview(
  text: string | readonly (string | undefined)[],
  options?: OpinionReviewOptions
): OpinionReviewSummary {
  const findings: ReviewFinding[] = [];
  const sourceNames = options?.sourceNames ?? [];
  const fields = typeof text === 'string' ? [text] : text;
  const selfSet = new Set<string>(
    (options?.selfCaseNumbers || []).flatMap((s) => {
      const extracted = extractCaseNumbers(s);
      return extracted.length > 0 ? extracted : [normalizeCaseNo(s)];
    }).filter(Boolean)
  );

  let seq = 0;
  const pushFinding = (
    kind: RiskKind,
    severity: RiskSeverity,
    label: string,
    reason: string,
    line: string,
    index: number,
    matched: string,
    pIdx: number
  ) => {
    if (findings.length >= 120 && severity !== 'block') return;
    const start = Math.max(0, index - 22);
    const end = Math.min(line.length, index + matched.length + 34);
    const snippet =
      (start > 0 ? '…' : '') +
      line.slice(start, end) +
      (end < line.length ? '…' : '');
    findings.push({
      id: `rf-${kind}-${pIdx}-${seq++}`,
      kind,
      severity,
      label,
      reason,
      snippet,
      matched,
      paraIndex: pIdx,
      lineNumber: pIdx + 1,
      source: 'deterministic',
    });
  };

  // Newlines within a field may be OCR wrapping. Different fields are
  // independent, including file labels, even when their text looks adjacent.
  let startLine = 0;
  function scanField(field: string, isSource: boolean) {
    const paragraphs = visibleField(field).split(/[\r\n]+/).map(s => s.trim()).filter(Boolean);
    const body = paragraphs.join('\n');
    for (let i = 0; i < paragraphs.length; i++) {
      const line = paragraphs[i];
      if (!isSource) {
        for (const m of line.matchAll(BLANK_RE)) {
          if (options?.allowFormFields && /^(?:_{3,}|〔待补〕|〔待填〕)$/.test(m[0])) continue;
          pushFinding('blank', 'block', '未填占位残留', '文书中残留未填写占位符，出稿前请补齐',
            line, m.index!, m[0], startLine + i);
        }
      }
      for (const m of line.matchAll(PENDING_RE)) {
        pushFinding('pending', 'warn', '待核验标记', '文中含“待核实/未核验”标注，请核对原件后清除',
          line, m.index!, m[0], startLine + i);
      }
    }
    const compactLines = paragraphs.map(p => p.replace(/[\s*`_]/g, ''));
    const compact = compactLines.join('');
    let line = 0, lineStart = 0;
    for (const match of compact.matchAll(STATUTE_RE)) {
      while (line < compactLines.length - 1 && lineStart + compactLines[line].length <= match.index!) {
        lineStart += compactLines[line++].length;
      }
      pushFinding('law', 'block', '法条出处待核', '缺少原文核验记录，已暂停导出',
        compact, match.index!, match[0], startLine + line);
    }
    for (const pattern of [CASE_NUMBER_RE, EXTERNAL_CASE_PHRASE_RE]) {
      let offset = 0;
      let para = 0;
      for (const match of body.matchAll(pattern)) {
        const index = match.index!;
        while (offset + paragraphs[para].length < index) {
          offset += paragraphs[para++].length + 1;
        }
        const docket = pattern === CASE_NUMBER_RE;
        if (docket) {
          if (!isDocketMatch(match[0]) || selfSet.has(normalizeCaseNo(match[0]))) continue;
          const before = body.slice(Math.max(offset, index - 18), index).split(/[，。；！？]/).pop() || '';
          if (options?.selfCaseNumbers === undefined && /^本案(?:案号|编号)\s*[：:]?\s*$/.test(before.trim())) continue;
        }
        pushFinding('case', 'block', '疑似外部裁判',
          docket ? '检测到非本案案号，若系引用外部案例，须经元典＋北大法宝双源核验原文后方可写入正式文书'
            : '涉及外部指导/典型案例引用，须经元典＋北大法宝双源核验原文出处',
          body, index, match[0], startLine + para);
      }
    }
    startLine += paragraphs.length;
  }
  for (const field of fields) if (field) scanField(field, false);
  for (const name of sourceNames) if (name) scanField(name, true);

  const order: Record<RiskSeverity, number> = { block: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.paraIndex - b.paraIndex);

  const blockCount = findings.filter((f) => f.severity === 'block').length;
  const warnCount = findings.filter((f) => f.severity === 'warn').length;
  const infoCount = findings.filter((f) => f.severity === 'info').length;

  return {
    findings,
    blockCount,
    warnCount,
    infoCount,
    canDeliverDirectly: blockCount === 0,
  };
}

/**
 * Build a context-aware LLM semantic review prompt (#REQ-008):
 * passes exact document authorship, our litigation role, and本案案号 whitelist so the model ONLY
 * flags genuine substantive risks (never false-flagging本案案号, plaintiff's own claims, or quoted opposing pleadings).
 */
function reviewParagraphs(text: string) {
  return text.split(/[\r\n]+/).map(s => s.trim()).filter(Boolean);
}

function numberedParagraph(p: string, idx: number) {
  return `[第${idx + 1}段] ${p}`;
}

// Keep absolute paragraph numbers, even for a single oversized paragraph.
// Avoid splitting a UTF-16 surrogate pair at a request boundary.
function* reviewBatches(text: string, limit = 12000) {
  let batch = '';
  for (const [idx, paragraph] of reviewParagraphs(text).entries()) {
    const prefix = numberedParagraph('', idx);
    let offset = 0;
    while (offset < paragraph.length) {
      let end = Math.min(offset + limit - prefix.length, paragraph.length);
      if (end < paragraph.length && /[\uD800-\uDBFF]/.test(paragraph[end - 1])) end--;
      const line = prefix + paragraph.slice(offset, end);
      if (batch && batch.length + 1 + line.length > limit) {
        yield batch;
        batch = '';
      }
      batch += (batch ? '\n' : '') + line;
      offset = end;
    }
  }
  if (batch) yield batch;
}

export async function runSemanticReview(
  ctx: SemanticReviewContext,
  request: (query: string) => Promise<{ engine?: string; needsConfig?: boolean; verifiedText?: string }>
): Promise<ReviewFinding[] | null> {
  const findings: ReviewFinding[] = [];
  let part = 0;
  for (const body of reviewBatches(ctx.text)) {
    const result = await request(buildSemanticReviewPrompt(ctx, body));
    if (!hasModelReview(result)) return null;
    const parsed = parseSemanticReviewResponse(result.verifiedText || '');
    for (const item of parsed) findings.push({ ...item, id: `${part}-${item.id}` });
    part++;
  }
  if (!part) throw new Error('无可审阅正文');
  return findings;
}

export function buildSemanticReviewPrompt(ctx: SemanticReviewContext,
  numberedParas = reviewParagraphs(ctx.text).map(numberedParagraph).join('\n')): string {
  const numbers = [...new Set([ctx.caseNumber, ...(ctx.selfCaseNumbers || [])].filter(Boolean))].join('、');
  return [
    '你是一名资深中国争议解决审稿合伙人。请结合本案具体立场与文书性质，对下列文本进行精准的语义级法律风险复核。',
    '',
    '【案件与文书背景】',
    `- 案件名称：${ctx.caseName}`,
    `- 本案自身案号（白名单，绝非外部裁判）：${numbers || '未登记（请根据正文语境识别本案案号，如受理通知书/立案案号，严禁将其误判为外部判例）'}`,
    `- 我方诉讼地位：${ctx.ourRole || '我方代理人'}`,
    ctx.ourParty ? `- 我方当事人：${ctx.ourParty}` : '',
    ctx.opposingParty ? `- 对方当事人：${ctx.opposingParty}` : '',
    `- 当前审阅文书名称：《${ctx.docName}》${ctx.isDeliverable ? '（我方拟稿/成果）' : '（卷内文件，请核实作者及立场）'}`,
    '',
    '【严格复核准则（宁缺毋滥，严禁机械误报与牵强附会）】',
    '1. 本案自身案号、关联一审/二审/执行案号、本案受理通知书或卷内既有裁判文书，绝不标注为「疑似外部裁判」。',
    '2. 转述对方起诉状/答辩状/陈述的内容，绝不标注为「我方不利自认」。',
    '3. 我方起诉状/仲裁申请书中的正常诉讼请求、事实主张与金额计算，绝不牵强标注为「不利自认」。',
    '4. 仅在确实存在以下实质问题时才输出条目，若文本整体合规无实质漏洞，请直接返回空数组 `[]`：',
    '   - `case`（高危 block）：正文引用了【非本案】的外部具体判例/案号/裁判规则，却未附可核验出处；',
    '   - `adverse`（高危 block）：站在我方当前诉讼地位，我方自身表述中确实存在实质不利自认、无授权放弃权利或与己方核心主张冲突的表述；',
    '   - `contradiction`（警示 warn）：文本内部或与已知事实存在明显的金额、日期、主体或逻辑矛盾；',
    '   - `blank`（高危 block）：残留未填占位符（如 XXX、〔待补〕）；',
    '   - `law`（提示 info）：引用了疑似已废止/条文序号存疑的关键法条，需要核对现行有效原文。',
    '',
    '【输出格式】请严格只输出一个 JSON 代码块数组（不要输出多余解释）：',
    '```json',
    '[',
    '  {',
    '    "kind": "case | adverse | contradiction | blank | law",',
    '    "severity": "block | warn | info",',
    '    "label": "简短风险标题（6字以内）",',
    '    "paraNumber": 1,',
    '    "snippet": "原文对应关键短句（30字以内）",',
    '    "reason": "结合我方立场说明为何构成实质风险（直切要害，禁止套话）",',
    '    "suggestion": "具体可落笔的修改或核验建议"',
    '  }',
    ']',
    '```',
    '',
    '【待审阅文本】',
    numberedParas,
  ]
    .filter(Boolean)
    .join('\n');
}

export function hasModelReview(res: {engine?: string; needsConfig?: boolean}) {
  return !res.needsConfig && (res.engine === 'pi_cli' || res.engine === 'full_agent' || res.engine?.startsWith('api:'));
}

export function parseSemanticReviewResponse(rawText: string): ReviewFinding[] {
  const raw = rawText.trim();
  const fenced = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  try {
    const parsed = JSON.parse(fenced?.[1] ?? raw);
    if (!Array.isArray(parsed) || parsed.some(x =>
      !x || ![x.reason, x.snippet].some(v => typeof v === 'string' && v.trim())
    )) throw new Error();
    const allowedKinds: RiskKind[] = ['case', 'adverse', 'law', 'inference', 'pending', 'blank', 'contradiction'];
    const allowedSev: RiskSeverity[] = ['block', 'warn', 'info'];
    return parsed
      .map((x, idx) => {
        const kind: RiskKind = allowedKinds.includes(x.kind) ? x.kind : 'contradiction';
        const severity: RiskSeverity = allowedSev.includes(x.severity) ? x.severity : 'warn';
        const lineNumber = Math.max(1, Number(x.paraNumber || x.lineNumber || 1));
        return {
          id: `llm-rf-${kind}-${lineNumber}-${idx}`,
          kind,
          severity,
          label: String(x.label || (kind === 'case' ? '外部裁判待核' : kind === 'adverse' ? '实质自认风险' : '语义复核提示')),
          reason: String(x.reason || '').trim(),
          snippet: String(x.snippet || '').trim(),
          matched: String(x.snippet || '').trim(),
          paraIndex: Math.max(0, lineNumber - 1),
          lineNumber,
          suggestion: x.suggestion ? String(x.suggestion).trim() : undefined,
          source: 'llm' as const,
        };
      });
  } catch {
    throw new Error('模型未返回有效的审查结果，请重新检查');
  }
}
