import { DuplicateScanPanel } from './DuplicateScanPanel';
import { deadlineCalendar } from '../lib/deadlineCalendar';
import { copyText } from '../lib/clipboard';
import { parseInterestInput, parsePrincipal } from '../lib/decimalInterest';
import { requireExportReview, runOpinionReview } from '../lib/opinionReview';
import { useScopedState } from '../hooks/useScopedState';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Banknote,
  Calculator,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  EyeOff,
  FilePlus2,
  FileStack,
  Fingerprint,
  GitCompareArrows,
  Loader2,
  Plus,
  Scale,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CaseDeadlineItem,
  CaseSummary,
  MergeBatesResult,
  RedactPdfResult,
  TreeNode,
} from '../types';
import { parseFeeAmount } from '../lib/amounts';
import { inspectAmount, sumInYuan } from '../lib/amounts';
import { flattenFiles } from '../lib/templates';
import { backend } from '../lib/backend';
import {
  resolveStableRedactSourcePath,
  shouldAcceptRedactResponse,
} from '../lib/redactSelection';
import {
  LPR_HISTORY,
  calendarOffset,
  parseIsoDate,
  fmtDate,
  amountToChineseUppercase,
  calculateCourtFees,
  calculateInterest,
  diffLegalText,
} from '../lib/legalCalculators';

export type ToolkitTab =
  | 'home'
  | 'interest'
  | 'court_fee'
  | 'uppercase'
  | 'deadlines'
  | 'bates'
  | 'redact'
  | 'dedup'
  | 'text_diff'
  | 'cross_exam'
  | 'vault';

// Older unassigned entries may use "date". Preserve them verbatim until the
// user chooses a proceeding, including when another deadline is being saved.
type StoredDeadline = CaseDeadlineItem | (Omit<CaseDeadlineItem, 'dueDate' | 'proceedingId'> & {
  date: string;
  dueDate?: undefined;
  proceedingId?: undefined;
});

interface CaseToolkitModalProps {
  open: boolean;
  initialTab?: ToolkitTab;
  activeCase: CaseSummary | null;
  proceedingId: string;
  proceedingIds: string[];
  selfCaseNumbers: string[];
  caseFiles: TreeNode[];
  onClose: () => void;
  onDuplicateRemoved: (path: string) => Promise<unknown>;
  onRefreshTree: () => Promise<void>;
  onOpenFileRel: (relPath: string) => void;
  onToast: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtMoney(n: number): string {
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const STATUTORY_RULES: {
  id: string;
  label: string;
  title: string;
  days?: number;
  months?: number;
  years?: number;
  immutable: boolean;
  basis: string;
}[] = [
  { id: 'civil_defense', label: '收到起诉状副本 → 15日答辩期', title: '一审答辩期届满', days: 15, immutable: false, basis: '《民事诉讼法》第128条' },
  { id: 'civil_appeal_judgment', label: '收到一审判决书 → 15日上诉期', title: '一审判决上诉期届满（法定不可变）', days: 15, immutable: true, basis: '《民事诉讼法》第171条' },
  { id: 'civil_appeal_ruling', label: '收到一审裁定书 → 10日上诉期', title: '一审裁定上诉期届满（法定不可变）', days: 10, immutable: true, basis: '《民事诉讼法》第171条' },
  { id: 'arb_defense', label: '收到仲裁通知书 → 15日答辩期', title: '仲裁答辩期届满', days: 15, immutable: false, basis: '常见仲裁规则（请核对适用规则）' },
  { id: 'retrial', label: '裁判文书生效 → 6个月申请再审期', title: '申请再审期届满（法定不可变）', months: 6, immutable: true, basis: '《民事诉讼法》第216条' },
  { id: 'enforcement', label: '履行期限届满 → 2年申请执行期', title: '申请强制执行时效届满', years: 2, immutable: false, basis: '《民事诉讼法》第250条' },
  { id: 'admin_reconsider', label: '收到行政决定 → 60日行政复议期', title: '申请行政复议期届满', days: 60, immutable: true, basis: '《行政复议法》第20条' },
];

const TOOL_CATALOG: {
  section: string;
  items: {
    id: Exclude<ToolkitTab, 'home'>;
    title: string;
    desc: string;
    icon: React.FC<{ size?: number; strokeWidth?: number; className?: string }>;
    badge?: string;
    needsCase?: boolean;
  }[];
}[] = [
  {
    section: '金额与期限测算',
    items: [
      {
        id: 'interest',
        title: '利息 / 违约金计算器',
        desc: 'LPR 历年自动分段、日万分之五、迟延履行加倍利息',
        icon: Calculator,
        badge: '高频',
      },
      {
        id: 'court_fee',
        title: '诉讼费 / 保全费 / 执行费',
        desc: '《诉讼费用交纳办法》精确阶梯与减半测算',
        icon: Scale,
        badge: '高频',
      },
      {
        id: 'uppercase',
        title: '金额大写与标的汇总',
        desc: '多笔本息费用自动求和，一键转财务规范中文大写',
        icon: Banknote,
      },
      {
        id: 'deadlines',
        title: '法定期限与 LawLink',
        desc: '民诉/仲裁/执行期限一键推算，导出 JSON 与日历',
        icon: CalendarClock,
        needsCase: true,
      },
    ],
  },
  {
    section: '证据与文书加工',
    items: [
      {
        id: 'bates',
        title: '证据汇编与四列 Word 清单',
        desc: '分组编排、连续编页、AI 起草证明目的、直出四列清单',
        icon: FileStack,
        badge: '核心',
        needsCase: true,
      },
      {
        id: 'redact',
        title: 'PDF 不可逆涂黑脱敏',
        desc: '底层物理清除身份证号、银行卡号、手机号与自定义词',
        icon: EyeOff,
        needsCase: true,
      },
      {
        id: 'dedup',
        title: '案卷 SHA-256 指纹查重',
        desc: '基于文件内容指纹秒查跨目录重复副本，移除前核对保留文件',
        icon: Fingerprint,
        needsCase: true,
      },
      {
        id: 'text_diff',
        title: '法律文本差异比对',
        desc: '粘贴两版合同条款或修订前后文本，逐字标红标绿对照',
        icon: GitCompareArrows,
      },
    ],
  },
  {
    section: '庭审与案务安全',
    items: [
      {
        id: 'cross_exam',
        title: '质证三性口径速查器',
        desc: '勾选证据瑕疵项，一键生成规范法庭质证意见话术',
        icon: ClipboardCheck,
      },
      {
        id: 'vault',
        title: 'AES-256 加密备份与恢复',
        desc: '加密打包本机数据，支持换机恢复',
        icon: ShieldCheck,
        needsCase: true,
      },
    ],
  },
];

export const CaseToolkitModal: React.FC<CaseToolkitModalProps> = ({
  open,
  initialTab = 'home',
  activeCase,
  proceedingId,
  proceedingIds,
  selfCaseNumbers,
  caseFiles,
  onClose,
  onDuplicateRemoved,
  onRefreshTree,
  onOpenFileRel,
  onToast,
}) => {
  // ===== ALL HOOKS UNCONDITIONALLY AT TOP (ZERO CONDITIONAL HOOKS) =====
  const [tab, setTab] = useState<ToolkitTab>(initialTab);

  // Reset before paint so a fast click cannot land on the last tool’s heading.
  React.useLayoutEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  // Tool 1: Interest Calculator state
  const [intPrincipal, setIntPrincipal] = useState('1280000');
  const [intStart, setIntStart] = useState('2024-08-26');
  const [intEnd, setIntEnd] = useState(() => fmtDate(new Date()));
  const [intMode, setIntMode] = useState<'lpr1y' | 'lpr5y' | 'custom_annual' | 'custom_daily' | 'delay_double'>('lpr1y');
  const [intMult, setIntMult] = useState('1');
  const [intCustomRate, setIntCustomRate] = useState('5'); // % or 万分之几
  const [intYearBasis, setIntYearBasis] = useState<360 | 365>(365);

  const principal = parsePrincipal(intPrincipal);
  const multiplier = parseInterestInput(intMult);
  const customRate = parseInterestInput(intCustomRate);
  const badPrincipal = !Number.isFinite(principal) || principal <= 0;
  const badMultiplier = intMode.startsWith('lpr') && (!Number.isFinite(multiplier) || multiplier <= 0);
  const badRate = intMode.startsWith('custom_') && !Number.isFinite(customRate);
  const interestRes = useMemo(
    () =>
      calculateInterest({
        principal,
        startDate: intStart,
        endDate: intEnd,
        mode: intMode,
        multiplier,
        customRate,
        yearBasis: intYearBasis,
      }),
    [principal, intStart, intEnd, intMode, multiplier, customRate, intYearBasis]
  );

  // Tool 2: Court Fees Calculator state
  const [feeAmountStr, setFeeAmountStr] = useState('1280000');
  const feeAmount = parseFeeAmount(feeAmountStr);
  const feeRes = feeAmount === null ? null : calculateCourtFees(feeAmount);

  // Tool 3: Uppercase & Multi-line Sum state
  const [sumLines, setSumLines] = useState('货款本金 1280000\n逾期违约金 67840\n律师费 45000');
  const sumResult = useMemo(() => {
    const items: number[] = [];
    const excluded: string[] = [];
    const parties = [activeCase?.ourParty, activeCase?.opposingParty].filter((v): v is string => !!v);
    for (const [index, line] of sumLines.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      const result = inspectAmount(line, 'claim', parties);
      if (result.status === 'accepted') items.push(result.yuan);
      else excluded.push(`第 ${index + 1} 行「${line.trim()}」 ${result.reason}`);
    }
    const total = sumInYuan(items);
    return { items, excluded, total, upper: total === null ? '合计超出精确范围' : amountToChineseUppercase(total) };
  }, [sumLines, activeCase?.ourParty, activeCase?.opposingParty]);

  // Tool 4: Deadlines & LawLink state
  const [deadlineReadError, setDeadlineReadError] = useState(false);
  const [allDeadlines, setDeadlines] = useState<StoredDeadline[]>([]);
  const deadlines = allDeadlines.filter((item): item is CaseDeadlineItem => item.proceedingId === proceedingId && !!item.dueDate && !!parseIsoDate(item.dueDate));
  const invalidDates = allDeadlines.filter(item =>
    (!item.proceedingId || item.proceedingId === proceedingId || !proceedingIds.includes(item.proceedingId)) &&
    !parseIsoDate(item.dueDate ?? item.date));
  const unassigned = allDeadlines.filter(item => !invalidDates.includes(item) &&
    (!item.proceedingId || !proceedingIds.includes(item.proceedingId)));
  const deadlineKey = `clearfolio_deadlines_v1_${activeCase?.id}`;
  const [dlTitle, setDlTitle] = useScopedState(proceedingId, '');
  const [dlDate, setDlDate] = useScopedState(proceedingId, '');
  const [dlNote, setDlNote] = useScopedState(proceedingId, '');
  const [calcRule, setCalcRule] = useScopedState<string>(proceedingId, 'civil_appeal_judgment');
  const [calcStartDate, setCalcStartDate] = useScopedState<string>(proceedingId, () =>
    fmtDate(new Date())
  );

  const calcPreview = useMemo(() => {
    const rule = STATUTORY_RULES.find((r) => r.id === calcRule) || STATUTORY_RULES[0];
    const start = parseIsoDate(calcStartDate);
    if (!start) return null;
    const d = calendarOffset(start, (rule.months || 0) + 12 * (rule.years || 0));
    if (Number.isNaN(d.getTime())) return null;
    if (rule.days) d.setDate(d.getDate() + rule.days);
    const rawStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
    const dow = d.getDay();
    let adjustedStr = rawStr;
    let weekendShift = false;
    if (dow === 6) {
      d.setDate(d.getDate() + 2);
      weekendShift = true;
    } else if (dow === 0) {
      d.setDate(d.getDate() + 1);
      weekendShift = true;
    }
    if (weekendShift) {
      adjustedStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
    }
    return { rule, rawStr, adjustedStr, weekendShift };
  }, [calcRule, calcStartDate]);

  useEffect(() => {
    if (!activeCase) {
      setDeadlines([]);
      return;
    }
    try {
      const raw = localStorage.getItem(deadlineKey);
      const entries = JSON.parse(raw ?? '[]');
      if (!Array.isArray(entries) || entries.some(d => !d || typeof d.id !== 'string' ||
          typeof d.title !== 'string' ||
          (typeof d.dueDate !== 'string' && (d.proceedingId || typeof d.date !== 'string')) ||
          (d.note != null && typeof d.note !== 'string'))) throw new Error();
      setDeadlineReadError(false);
      setDeadlines(entries);
    } catch {
      setDeadlineReadError(true);
      setDeadlines([]);
    }
  }, [activeCase?.id, open]);

  // Tool 5: Bates Merge & 4-Col Evidence List
  const pdfFiles = useMemo(
    () => caseFiles.filter((f) => f.ext.toLowerCase() === 'pdf'),
    [caseFiles]
  );
  const [selectedOrder, setSelectedOrder] = useScopedState<string[]>(proceedingId, []);
  const [evidenceGroups, setEvidenceGroups] = useScopedState<{ id: string; title: string }[]>(proceedingId, [
    { id: 'grp-1', title: '合同订立与主体资格' },
    { id: 'grp-2', title: '履约交付与往来凭证' },
  ]);
  const [newGroupName, setNewGroupName] = useScopedState(proceedingId, '');
  const [itemMeta, setItemMeta] = useScopedState<
    Record<string, { groupId: string; customName: string; content: string; purpose: string }>
  >(proceedingId, {});
  const [outputName, setOutputName] = useScopedState(proceedingId, '证据汇编_连续编页.pdf');
  const [batesPrefix, setBatesPrefix] = useScopedState(proceedingId, '');
  const [startNum, setStartNum] = useScopedState(proceedingId, 1);
  const [stampPos, setStampPos] = useScopedState<'bottom-right' | 'bottom-center'>(proceedingId, 'bottom-right');
  const [stampEnabled, setStampEnabled] = useScopedState(proceedingId, true);
  const [merging, setMerging] = useScopedState(proceedingId, false);
  const [genEvidenceLoading, setGenEvidenceLoading] = useScopedState(proceedingId, false);
  // null means manual export. In AI mode every final input must have a
  // successful draft for this exact version, including late selections.
  const batches = React.useRef(new Map<string, number>());
  const [draftVersions, setDraftVersions] = useScopedState<Record<string,string> | null>(proceedingId, null);
  const [aiDraftingEvidence, setAiDraftingEvidence] = useScopedState(proceedingId, false);
  const [merged, setMerged] = useScopedState<{key: string; result: MergeBatesResult} | null>(proceedingId, null);

  const groupedOrderedRels = useMemo(() => {
    const out: string[] = [];
    for (const g of evidenceGroups) {
      for (const rel of selectedOrder) {
        const gid = itemMeta[rel]?.groupId || evidenceGroups[0]?.id || 'grp-1';
        if (gid === g.id) out.push(rel);
      }
    }
    for (const rel of selectedOrder) {
      if (!out.includes(rel)) out.push(rel);
    }
    return out;
  }, [selectedOrder, evidenceGroups, itemMeta]);

  // Bind page ranges to the exact input order and numbering, including when a
  // merge finishes after its inputs were edited.
  const mergeInputs = useMemo(() => {
    const byPath = new Map(pdfFiles.map(f => [f.relPath, f]));
    return groupedOrderedRels.map(rel => byPath.get(rel)).filter((f): f is TreeNode => !!f);
  }, [pdfFiles, groupedOrderedRels]);
  const evidenceVersion = (file: TreeNode) => JSON.stringify([file.path, file.modifiedMs, file.size, file.fileRevision]);
  const unfinished = draftVersions === null ? 0 : mergeInputs.filter(file =>
    draftVersions[file.relPath] !== evidenceVersion(file) ||
    !itemMeta[file.relPath]?.content.trim() || !itemMeta[file.relPath]?.purpose.trim()
  ).length;
  const blockEvidenceExport = aiDraftingEvidence || unfinished > 0;
  const mergeKey = JSON.stringify([
    mergeInputs.map(f => [f.relPath, evidenceVersion(f)]), startNum, stampEnabled, stampPos, batesPrefix, outputName,
  ]);
  const matchesReceipt = (result: MergeBatesResult, files: TreeNode[]) => {
    if (!result.sourceVersions) return true;
    const revisions = new Map(files.map(f => [f.relPath, f.fileRevision]));
    return result.sourceVersions.every(v => revisions.get(v.relPath) === v.fileRevision);
  };
  const mergeResult = merged?.key === mergeKey && groupedOrderedRels.length > 0 &&
    mergeInputs.length === groupedOrderedRels.length && matchesReceipt(merged.result, caseFiles) ? merged.result : null;

  // Tool 6: Redaction
  const [redactSrcPath, setRedactSrcPath] = useState('');
  const [redactIdCard, setRedactIdCard] = useState(true);
  const [redactBankCard, setRedactBankCard] = useState(true);
  const [redactPhone, setRedactPhone] = useState(true);
  const [customTermsText, setCustomTermsText] = useState('');
  const [redacting, setRedacting] = useState(false);
  const redactOptionsRevision = React.useRef(0);
  const [redactResult, setRedactResult] = useState<RedactPdfResult | null>(null);
  const [redactResultSourceRelPath, setRedactResultSourceRelPath] = useState('');
  const redactReqSeqRef = React.useRef(0);
  const activeCaseIdRef = React.useRef<string | null>(activeCase?.id ?? null);
  activeCaseIdRef.current = activeCase?.id ?? null;

  // Reset redaction selection/result and invalidate any in-flight redaction response when switching cases
  useEffect(() => {
    redactReqSeqRef.current += 1;
    setRedactSrcPath('');
    setRedactResult(null);
    setRedactResultSourceRelPath('');
    setRedacting(false);
  }, [activeCase?.id]);

  // Stabilize redaction source selection so refreshing the file tree after generating `_脱敏版.pdf`
  // never drifts the selected input to the newly created output file.
  useEffect(() => {
    if (!open) return;
    const stable = resolveStableRedactSourcePath(redactSrcPath, pdfFiles);
    if (stable !== redactSrcPath) {
      setRedactSrcPath(stable);
    }
  }, [open, pdfFiles, redactSrcPath]);

  // Tool 8: Legal Text Diff
  const [diffLeft, setDiffLeft] = useState('');
  const [diffRight, setDiffRight] = useState('');
  const diffChunks = useMemo(
    () => (diffLeft || diffRight ? diffLegalText(diffLeft, diffRight) : []),
    [diffLeft, diffRight]
  );

  // Tool 9: Cross-Examination (质证三性速查器)
  const [cxEvidenceName, setCxEvidenceName] = useState('对方证据1《补充协议》');
  const [cxStance, setCxStance] = useState<'all_ok' | 'truth_only' | 'deny_all'>('truth_only');
  const [cxDefects, setCxDefects] = useState<string[]>(['无原件核对']);

  const cxOutput = useMemo(() => {
    const name = cxEvidenceName.trim() || '该份证据';
    const defectReason =
      cxDefects.length > 0 ? `具体理由：${cxDefects.join('；')}。` : '';
    if (cxStance === 'all_ok') {
      return `对${name}的真实性、合法性、关联性均予以认可，但对其超出载体客观记载的推断性证明目的不予认可。${defectReason}`;
    }
    if (cxStance === 'truth_only') {
      return `对${name}的真实性、合法性予以认可，但对其关联性及证明目的不予认可。该证据不足以证明对方主张的待证事实。${defectReason}`;
    }
    return `对${name}的真实性、合法性、关联性及证明目的均不予认可。${defectReason}恳请法庭对该份证据不予采信。`;
  }, [cxEvidenceName, cxStance, cxDefects]);

  // Tool 10: Vault Backup
  const [backupPass, setBackupPass] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  // ===== SAFE EARLY RETURN AFTER ALL HOOKS =====
  if (!open) return null;

  const activeToolMeta = TOOL_CATALOG.flatMap((s) => s.items).find((t) => t.id === tab) || null;

  const deadlinesCurrent = () => {
    if (!activeCase || deadlineReadError) return false;
    try {
      const current = JSON.parse(localStorage.getItem(deadlineKey) ?? '[]');
      if (JSON.stringify(current) === JSON.stringify(allDeadlines)) return true;
    } catch {
      // Unreadable data and external changes both invalidate this view.
    }
    onToast('期限记录异常或已变更，请重新打开工具箱核对');
    return false;
  };

  const saveDeadlines = (next: StoredDeadline[]) => {
    if (!deadlinesCurrent()) return false;
    try {
      localStorage.setItem(deadlineKey, JSON.stringify(next));
      setDeadlines(next);
      return true;
    } catch {
      onToast('期限保存失败，请检查本机存储后重试');
      return false;
    }
  };

  const addDeadline = (item: CaseDeadlineItem) => saveDeadlines(
    [...allDeadlines, { ...item, proceedingId }].sort((a,b) => (a.dueDate || '').localeCompare(b.dueDate || ''))
  );

  const togglePdfInOrder = (relPath: string) => {
    setSelectedOrder((prev) => {
      if (prev.includes(relPath)) return prev.filter((x) => x !== relPath);
      const f = pdfFiles.find((x) => x.relPath === relPath);
      setItemMeta((m) =>
        m[relPath]
          ? m
          : {
              ...m,
              [relPath]: {
                groupId: evidenceGroups[0]?.id || 'grp-1',
                customName: (f?.name || relPath).replace(/\.pdf$/i, ''),
                content: '',
                purpose: '',
              },
            }
      );
      return [...prev, relPath];
    });
  };

  const moveOrder = (idx: number, delta: -1 | 1) => {
    setSelectedOrder((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  // Each proceeding owns a batch. Clearing invalidates late AI and merge
  // results without discarding the user's grouping and custom file names.
  const batch = () => batches.current.get(proceedingId) ?? 0;
  const clearEvidenceBatch = () => {
    batches.current.set(proceedingId, batch() + 1);
    setSelectedOrder([]);
    setDraftVersions(null);
    setAiDraftingEvidence(false);
    setMerged(null);
    setItemMeta(previous => Object.fromEntries(Object.entries(previous).map(([path, meta]) =>
      [path, { ...meta, content: '', purpose: '' }])));
  };

  const handleAiDraftEvidenceMeta = async () => {
    if (!activeCase || selectedOrder.length === 0) {
      onToast('请先勾选至少 1 份证据 PDF');
      return;
    }
    const started = batch();
    setAiDraftingEvidence(true);
    const completed: Record<string, string> = {};
    for (const rel of selectedOrder) {
      if (started !== batch()) return;
      const f = pdfFiles.find((x) => x.relPath === rel);
      if (!f) continue;
      try {
        const res = await backend.runPiQuery({
          selfCaseNumbers,
          caseId: activeCase.id,
          casePath: activeCase.path,
          scope: 'doc',
          activeRelPath: rel,
          allowPiCli: false,
          readOnlyAnalysis: true,
          query: `请严格依据当前证据《${f.name}》原件内容，直接以我方代理立场输出严格 JSON：{"content":"载体直接记载的客观事实（不写推测或责任结论，≤70字）","purpose":"拟由法院认定的具体待证事实（不用据原告陈述/原告主张套语，≤60字）"}。仅输出 JSON。`,
        });
        if (started !== batch()) return;
        const raw = (res.verifiedText || '').trim();
        const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
        const parsed = JSON.parse(fenced?.[1] ?? raw);
        if (typeof parsed?.content !== 'string' || typeof parsed?.purpose !== 'string' ||
            !parsed.content.trim() || !parsed.purpose.trim()) continue;
        setItemMeta((prev) => ({
          ...prev,
          [rel]: {
            groupId: prev[rel]?.groupId || evidenceGroups[0]?.id || 'grp-1',
            customName: prev[rel]?.customName || f.name.replace(/\.pdf$/i, ''),
            content: parsed.content.trim(),
            purpose: parsed.purpose.trim(),
          },
        }));
        completed[rel] = evidenceVersion(f);
      } catch {
        // Keep this item pending. Do not publish a fallback as an AI draft.
      }
    }
    if (started !== batch()) return;
    setDraftVersions(previous => {
      const versions = { ...previous };
      for (const rel of selectedOrder) delete versions[rel];
      return { ...versions, ...completed };
    });
    setAiDraftingEvidence(false);
    onToast(`已完成 ${Object.keys(completed).length}/${selectedOrder.length} 份证据的证明内容与证明目的起草`);
  };

  const handleRunMerge = async () => {
    if (!activeCase || groupedOrderedRels.length === 0) {
      onToast('请先选择至少 1 份 PDF 证据');
      return;
    }
    if (mergeInputs.length !== groupedOrderedRels.length) {
      onToast('所选证据已变更，请重新选择后汇编');
      return;
    }
    const items = mergeInputs.map(f => ({ path: f.path, fileName: f.name, relPath: f.relPath, fileRevision: f.fileRevision }));
    const started = batch();
    setMerging(true);
    setMerged(null);
    try {
      const res = await backend.mergeAndBatesPdfs({
        casePath: activeCase.path,
        files: items,
        outputName,
        prefix: batesPrefix,
        startNumber: Math.max(1, startNum),
        position: stampPos,
        stampEnabled,
      });
      if (started === batch()) setMerged({ key: mergeKey, result: res });
      try { await onRefreshTree(); } catch {
        onToast(`已生成证据汇编，目录刷新失败，请手动刷新查看：${res.outputRelPath}`);
        return;
      }
      onToast(`已生成证据汇编（共 ${res.totalPages} 页）`);
    } catch (e) {
      onToast(`合并编页失败：${String(e)}`);
    } finally {
      setMerging(false);
    }
  };

  const invalidateRedaction = () => {
    redactOptionsRevision.current++;
    setRedactResult(null);
    setRedactResultSourceRelPath('');
  };

  const handleRunRedact = async () => {
    if (!activeCase || redacting) return;
    const src = resolveStableRedactSourcePath(redactSrcPath, pdfFiles);
    if (!src) {
      onToast('请选择需要脱敏的 PDF 文件');
      return;
    }
    const srcNode = pdfFiles.find((f) => f.path === src);
    const srcRelPath = srcNode?.relPath || src;
    const reqSeq = ++redactReqSeqRef.current;
    const settings = redactOptionsRevision.current;
    const reqCaseId = activeCase.id;
    // Pin explicit source path BEFORE refreshing tree so the dropdown never drifts to the new output
    setRedactSrcPath(src);
    const customTerms = customTermsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    setRedacting(true);
    setRedactResult(null);
    setRedactResultSourceRelPath('');
    try {
      const res = await backend.redactPdfFile({
        casePath: activeCase.path,
        sourcePath: src,
        redactIdCard,
        redactBankCard,
        redactPhone,
        customTerms,
      });
      // Drop stale response if user switched source file or active case while request was in flight
      if (!shouldAcceptRedactResponse(reqSeq, redactReqSeqRef.current, reqCaseId, activeCaseIdRef.current)) {
        if (activeCaseIdRef.current === reqCaseId) {
          await onRefreshTree();
        }
        return;
      }
      if (!res.blocked) await onRefreshTree();
      if (!shouldAcceptRedactResponse(reqSeq, redactReqSeqRef.current, reqCaseId, activeCaseIdRef.current)) return;
      if (settings !== redactOptionsRevision.current) {
        onToast(res.blocked ? '旧设置的脱敏输出已被拦截，请按新设置重新生成'
          : '已按旧设置生成副本，请勿外发，请按新设置重新生成');
        return;
      }
      setRedactResult(res);
      setRedactResultSourceRelPath(srcRelPath);
      const isBlocked = Boolean(res.blocked);
      const hasResiduals = Boolean(res.residualLocations && res.residualLocations.length > 0);
      const hasWarning =
        Boolean(res.warning) ||
        Boolean(res.unverifiedPages && res.unverifiedPages.length > 0) ||
        hasResiduals;
      onToast(
        isBlocked
          ? '已拦截输出：检测到风险或无法自动核查的内嵌附件，未生成脱敏成品'
          : hasResiduals
          ? `已输出副本（处理 ${res.redactedCount} 处），但检测到未清除残留，禁止直接外发`
          : hasWarning
          ? `脱敏完成（处理 ${res.redactedCount} 处），存在待人工复核提示`
          : `不可逆涂黑完成：共处理 ${res.redactedCount} 处敏感信息`
      );
    } catch (e) {
      if (redactReqSeqRef.current === reqSeq && activeCaseIdRef.current === reqCaseId) {
        onToast(`脱敏失败：${String(e)}`);
      }
    } finally {
      if (redactReqSeqRef.current === reqSeq) {
        setRedacting(false);
      }
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[86vh] w-[880px] max-w-[95vw] flex-col overflow-hidden rounded-[14px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] shadow-2xl">
        {/* Header with Back-to-Launcher Breadcrumb */}
        <div className="flex items-center justify-between border-b border-[var(--hairline)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            {tab !== 'home' && (
              <button
                type="button"
                onClick={() => setTab('home')}
                className="flex h-7 items-center gap-1 rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft size={13} />
                <span>全部工具</span>
              </button>
            )}
            <div className="flex items-center gap-2">
              {activeToolMeta && (
                <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--accent-fill)] text-white">
                  <activeToolMeta.icon size={13} strokeWidth={1.7} />
                </span>
              )}
              <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                {activeToolMeta ? activeToolMeta.title : '律师实务工具箱'}
              </span>
            </div>
            {tab === 'home' && (
              <span className="text-[11.5px] text-[var(--text-tertiary)]">
                共 10 项离线办案工具 · 点击图标直接使用
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 text-[12.5px]">
          {/* ===== LAUNCHER HOME GRID ===== */}
          {tab === 'home' && (
            <div className="space-y-5">
              {TOOL_CATALOG.map((group) => (
                <div key={group.section} className="space-y-2.5">
                  <div className="text-[11.5px] font-semibold tracking-wide text-[var(--text-tertiary)]">
                    {group.section}
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const disabled = Boolean(item.needsCase && !activeCase);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={disabled}
                          onClick={() => setTab(item.id)}
                          className="group flex flex-col items-start rounded-[11px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/55 p-3.5 text-left transition-colors hover:border-[var(--accent-border)] hover:bg-[var(--bg-paper)] hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <div className="mb-2.5 flex w-full items-center justify-between">
                            <span className="flex h-9 w-9 items-center justify-center rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-paper)] text-[var(--text-primary)] transition-colors group-hover:border-[var(--accent)] group-hover:bg-[var(--accent-fill)] group-hover:text-white">
                              <Icon size={18} strokeWidth={1.6} />
                            </span>
                            {item.badge && (
                              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                                {item.badge}
                              </span>
                            )}
                          </div>
                          <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {item.title}
                          </div>
                          <div className="mt-1 line-clamp-2 text-[11px] leading-snug text-[var(--text-tertiary)]">
                            {item.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* ===== TOOL 1: INTEREST / LIQUIDATED DAMAGES CALCULATOR ===== */}
          {tab === 'interest' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[var(--text-secondary)]">本金基数（元）</span>
                  <input
                    aria-invalid={badPrincipal}
                    aria-describedby={badPrincipal ? 'interest-errors' : undefined}
                    value={intPrincipal}
                    onChange={(e) => setIntPrincipal(e.target.value)}
                    className="aria-invalid:border-[var(--danger)] tabular h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 text-[12.5px]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[var(--text-secondary)]">起算日期</span>
                  <input
                    type="date"
                    value={intStart}
                    onChange={(e) => setIntStart(e.target.value)}
                    className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2 text-[12px]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[var(--text-secondary)]">截止日期</span>
                  <input
                    type="date"
                    value={intEnd}
                    onChange={(e) => setIntEnd(e.target.value)}
                    className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2 text-[12px]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[var(--text-secondary)]">计息方式</span>
                  <select
                    value={intMode}
                    onChange={(e) => setIntMode(e.target.value as typeof intMode)}
                    className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2 text-[12px]"
                  >
                    <option value="lpr1y">1年期 LPR 分段计息</option>
                    <option value="lpr5y">5年期以上 LPR 分段</option>
                    <option value="custom_annual">自定义年利率（%）</option>
                    <option value="custom_daily">自定义日利率（万分之几）</option>
                    <option value="delay_double">迟延履行加倍利息（日万1.75）</option>
                  </select>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-3 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/50 p-3">
                {(intMode === 'lpr1y' || intMode === 'lpr5y') && (
                  <label className="flex items-center gap-1.5">
                    <span className="text-[12px] text-[var(--text-secondary)]">LPR 倍数：</span>
                    <input
                      aria-invalid={badMultiplier}
                      aria-describedby={badMultiplier ? 'interest-errors' : undefined}
                      value={intMult}
                      onChange={(e) => setIntMult(e.target.value)}
                      className="aria-invalid:border-[var(--danger)] tabular h-7 w-[72px] rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px]"
                    />
                    <div className="flex gap-1">
                      {['1', '1.3', '1.5', '4'].map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => setIntMult(v)}
                          className={`rounded px-1.5 py-0.5 text-[11px] ${
                            intMult === v
                              ? 'bg-[var(--accent-fill)] text-white'
                              : 'bg-[var(--bg-paper)] text-[var(--text-secondary)] border border-[var(--hairline)]'
                          }`}
                        >
                          {v}倍
                        </button>
                      ))}
                    </div>
                  </label>
                )}
                {(intMode === 'custom_annual' || intMode === 'custom_daily') && (
                  <label className="flex items-center gap-1.5">
                    <span className="text-[12px] text-[var(--text-secondary)]">
                      {intMode === 'custom_annual' ? '年利率（%）：' : '日利率（万分之）：'}
                    </span>
                    <input
                      aria-invalid={badRate}
                      aria-describedby={badRate ? 'interest-errors' : undefined}
                      value={intCustomRate}
                      onChange={(e) => setIntCustomRate(e.target.value)}
                      className="aria-invalid:border-[var(--danger)] tabular h-7 w-[90px] rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px]"
                    />
                  </label>
                )}
                <label className="flex items-center gap-1.5">
                  <span className="text-[12px] text-[var(--text-secondary)]">年计息天数：</span>
                  <select
                    value={intYearBasis}
                    onChange={(e) => setIntYearBasis(Number(e.target.value) as 360 | 365)}
                    className="h-7 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
                  >
                    <option value={365}>365 天（司法常见）</option>
                    <option value={360}>360 天（银行常见）</option>
                  </select>
                </label>
              </div>

              {(badPrincipal || badMultiplier || badRate) && (
                <div role="alert" id="interest-errors" className="text-[11.5px] text-[var(--danger)]">
                  {badPrincipal && '请输入大于零、精确到分且未超出计算范围的本金。'}
                  {badMultiplier && '请输入大于零的 LPR 倍数。'}
                  {badRate && '请输入非负数字作为利率，无需填写单位。'}
                </div>
              )}
              {intMode.startsWith('lpr') && intStart && intStart < LPR_HISTORY[0][0] && (
                <div role="alert" className="tabular text-[11.5px] text-[var(--danger)]">
                  内置 LPR 数据始于 {LPR_HISTORY[0][0]}，请调整起算日或选用自定义利率。
                </div>
              )}
              {!interestRes && !badPrincipal && !badRate && !badMultiplier &&
                !(intMode.startsWith('lpr') && intStart && intStart < LPR_HISTORY[0][0]) && (
                <div role="alert" className="text-[11.5px] text-[var(--danger)]">
                  {!parseIsoDate(intStart) || !parseIsoDate(intEnd) || intEnd <= intStart
                    ? '请填写有效的起止日期，截止日期应晚于起算日期。'
                    : '计算结果超出精确到分的范围，请检查本金和利率。'}
                </div>
              )}
              {interestRes && (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3">
                      <div className="text-[11px] text-[var(--text-tertiary)]">计息总天数</div>
                      <div className="tabular mt-1 text-[18px] font-bold text-[var(--text-primary)]">
                        {interestRes.totalDays} 天
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)]/50 p-3">
                      <div className="text-[11px] text-[var(--text-secondary)]">应付利息 / 违约金</div>
                      <div className="tabular mt-1 text-[18px] font-bold text-[var(--accent)]">
                        ¥ {fmtMoney(interestRes.totalInterest)}
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3">
                      <div className="text-[11px] text-[var(--text-tertiary)]">本息合计</div>
                      <div className="tabular mt-1 text-[18px] font-bold text-[var(--text-primary)]">
                        ¥ {fmtMoney(interestRes.principalPlusInterest)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
                    <span>
                      {interestRes.formulaNote}（大写：{amountToChineseUppercase(interestRes.totalInterest)}）
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const lines = [
                          `【利息/违约金测算明细】`,
                          `基数：人民币 ${fmtMoney(principal)} 元；期间：${intStart} 至 ${intEnd}（共 ${interestRes.totalDays} 天）`,
                          `标准：${interestRes.formulaNote}`,
                          ...interestRes.segments.map(
                            (s, i) =>
                              `第${i + 1}段：${s.start} 至 ${s.end}（${s.days}天，折合年化 ${s.annualRatePct}%）= ${fmtMoney(s.interest)} 元`
                          ),
                          `合计利息/违约金：${fmtMoney(interestRes.totalInterest)} 元（${amountToChineseUppercase(interestRes.totalInterest)}）`,
                          `本息合计：${fmtMoney(interestRes.principalPlusInterest)} 元`,
                        ].join('\n');
                        void copyText(lines, onToast, '已复制完整分段计算明细（可直接贴入起诉状/代理词）');
                      }}
                      className="flex items-center gap-1 rounded-[6px] bg-[var(--accent-fill)] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
                    >
                      <Copy size={11} />
                      <span>复制分段明细</span>
                    </button>
                  </div>

                  <div className="max-h-[190px] overflow-y-auto rounded-[9px] border border-[var(--hairline)]">
                    <table className="w-full text-left text-[11.5px]">
                      <thead className="sticky top-0 bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-3 py-1.5">分段区间</th>
                          <th className="px-3 py-1.5">天数</th>
                          <th className="px-3 py-1.5">执行年化利率</th>
                          <th className="px-3 py-1.5 text-right">本段利息（元）</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--hairline)]">
                        {interestRes.segments.map((seg, i) => (
                          <tr key={i}>
                            <td className="tabular px-3 py-1.5">
                              {seg.start} ~ {seg.end}
                            </td>
                            <td className="tabular px-3 py-1.5">{seg.days} 天</td>
                            <td className="tabular px-3 py-1.5">{seg.annualRatePct}%</td>
                            <td className="tabular px-3 py-1.5 text-right font-medium">
                              {fmtMoney(seg.interest)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ===== TOOL 2: COURT / PRESERVATION / ENFORCEMENT FEE CALCULATOR ===== */}
          {tab === 'court_fee' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex-1 min-w-[240px] space-y-1">
                  <span className="text-[12px] font-medium text-[var(--text-primary)]">
                    诉讼 / 保全 / 执行标的额（人民币 · 元）
                  </span>
                  <input
                    value={feeAmountStr}
                    aria-invalid={feeAmount === null}
                    aria-describedby={feeAmount === null ? 'court-fee-error' : undefined}
                    onChange={(e) => setFeeAmountStr(e.target.value)}
                    placeholder="输入标的金额，如 1280000"
                    className="tabular h-9 w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-3 text-[14px] font-semibold"
                  />
                </label>
                <div className="flex gap-1.5 pb-0.5">
                  {['100000', '500000', '1000000', '5000000', '10000000'].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setFeeAmountStr(v)}
                      className="rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)]"
                    >
                      {Number(v) / 10000}万
                    </button>
                  ))}
                </div>
              </div>

              {feeAmount === null || !feeRes ? (
                <p id="court-fee-error" role="alert" className="text-[12px] text-[var(--danger)]">
                  请输入大于零的人民币金额，精确到分。可填写元、万元或亿元，请检查千位分隔符。
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)]/50 p-3.5">
                      <div className="text-[11px] text-[var(--text-secondary)]">财产案件受理费（全额）</div>
                      <div className="tabular mt-1 text-[18px] font-bold text-[var(--accent)]">
                        ¥ {fmtMoney(feeRes.acceptanceFee)}
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5">
                      <div className="text-[11px] text-[var(--text-tertiary)]">简易 / 调解 / 撤诉减半</div>
                      <div className="tabular mt-1 text-[18px] font-bold text-[var(--text-primary)]">
                        ¥ {fmtMoney(feeRes.halfFee)}
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5">
                      <div className="text-[11px] text-[var(--text-tertiary)]">财产保全费（5000封顶）</div>
                      <div className="tabular mt-1 text-[18px] font-bold text-[var(--text-primary)]">
                        ¥ {fmtMoney(feeRes.preservationFee)}
                      </div>
                    </div>
                    <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5">
                      <div className="text-[11px] text-[var(--text-tertiary)]">申请强制执行费</div>
                      <div className="tabular mt-1 text-[18px] font-bold text-[var(--text-primary)]">
                        ¥ {fmtMoney(feeRes.enforcementFee)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/50 px-3.5 py-2.5 text-[12px]">
                    <span className="text-[var(--text-secondary)]">
                      {feeRes.formulaDetail}；另：劳动争议 10 元/件，行政案件 50 元/件。
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const txt = [
                          `【诉讼费用测算（标的额 ${fmtMoney(feeAmount)} 元）】`,
                          `1. 一审案件受理费：${fmtMoney(feeRes.acceptanceFee)} 元（简易程序/调解/撤诉减半为 ${fmtMoney(feeRes.halfFee)} 元）`,
                          `2. 财产保全申请费：${fmtMoney(feeRes.preservationFee)} 元`,
                          `3. 申请强制执行费：${fmtMoney(feeRes.enforcementFee)} 元`,
                          `依据：国务院《诉讼费用交纳办法》第13条、第14条。`,
                        ].join('\n');
                        void copyText(txt, onToast, '已复制诉讼费测算明细');
                      }}
                      className="flex shrink-0 items-center gap-1 rounded-[6px] bg-[var(--accent-fill)] px-3 py-1 text-[11.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
                    >
                      <Copy size={11} />
                      <span>复制明细</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ===== TOOL 3: RMB UPPERCASE & MULTI-ITEM SUM ===== */}
          {tab === 'uppercase' && (
            <div className="space-y-4">
              <label className="block space-y-1">
                <span className="font-medium text-[var(--text-primary)]">
                  输入单个金额，或粘贴多行诉请金额清单（自动提取每行数字并求和）
                </span>
                <textarea
                  rows={5}
                  value={sumLines}
                  onChange={(e) => setSumLines(e.target.value)}
                  placeholder={'例如：\n货款本金 1280000\n违约金 67840\n律师费 45000'}
                  className="w-full rounded-[9px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] p-3 font-mono text-[12.5px]"
                />
              </label>

              <div className="rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)]/45 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] text-[var(--text-secondary)]">
                    共识别 {sumResult.items.length} 笔金额，合计小写：
                  </span>
                  <button
                    type="button"
                    disabled={sumResult.total === null || !sumResult.items.length}
                    onClick={async () => {
                      if (sumResult.total === null) return;
                      const txt = `人民币 ${fmtMoney(sumResult.total)} 元（大写：${sumResult.upper}）`;
                      try {
                        await navigator.clipboard.writeText(txt);
                        onToast('已复制大小写标准金额');
                      } catch { onToast('未能复制，请手动复制金额'); }
                    }}
                    className="flex items-center gap-1 rounded-[6px] bg-[var(--accent-fill)] px-2.5 py-1 text-[11.5px] font-medium text-white"
                  >
                    <Copy size={11} />
                    <span>复制大小写</span>
                  </button>
                </div>
                {sumResult.excluded.length > 0 && (
                  <div role="status" className="tabular text-[11.5px] text-[var(--warning)]">
                    {sumResult.excluded.length} 行未计入，以下合计仅包含已识别金额。
                    <ul className="max-h-32 overflow-auto break-all">
                      {sumResult.excluded.map(line => <li key={line}>{line}</li>)}
                    </ul>
                  </div>
                )}
                <div className="tabular text-[22px] font-bold text-[var(--text-primary)]">
                  {sumResult.total === null ? '—' : '¥ ' + fmtMoney(sumResult.total)}
                </div>
                <div className="text-[15px] font-semibold text-[var(--accent)]">
                  {sumResult.upper}
                </div>
              </div>
            </div>
          )}

          {/* ===== TOOL 8: LEGAL TEXT DIFF ===== */}
          {tab === 'text_diff' && (
            <div className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    原版文本（如：我方初稿 / 一审认定）
                  </span>
                  <textarea
                    rows={6}
                    value={diffLeft}
                    onChange={(e) => setDiffLeft(e.target.value)}
                    placeholder="粘贴原版合同条款或文书段落…"
                    className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] p-2.5 text-[12px] leading-relaxed"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    对比文本（如：对方改回版 / 二审认定）
                  </span>
                  <textarea
                    rows={6}
                    value={diffRight}
                    onChange={(e) => setDiffRight(e.target.value)}
                    placeholder="粘贴对比版本文本，下方实时逐字标出删改差异…"
                    className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] p-2.5 text-[12px] leading-relaxed"
                  />
                </label>
              </div>
              <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5">
                <div className="mb-2 flex items-center justify-between text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  <span>逐字差异结果（红线删除 / 绿底新增）</span>
                  <button
                    type="button"
                    onClick={() => {
                      setDiffLeft('');
                      setDiffRight('');
                    }}
                    className="text-[11px] font-normal text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                  >
                    清空重比
                  </button>
                </div>
                <div className="min-h-[100px] whitespace-pre-wrap break-words text-[13px] leading-[1.8] select-text">
                  {diffChunks.length === 0 ? (
                    <span className="text-[12px] text-[var(--text-tertiary)]">
                      在上方两侧粘贴需要比对的条文或段落即可实时呈现差异。
                    </span>
                  ) : (
                    diffChunks.map((c, idx) =>
                      c.kind === 'del' ? (
                        <del
                          key={idx}
                          className="rounded-[2px] bg-[var(--danger-soft)] px-0.5 text-[var(--danger)] line-through"
                        >
                          {c.text}
                        </del>
                      ) : c.kind === 'ins' ? (
                        <ins
                          key={idx}
                          className="rounded-[2px] bg-[var(--success-soft)] px-0.5 text-[var(--success)] no-underline font-medium"
                        >
                          {c.text}
                        </ins>
                      ) : (
                        <span key={idx}>{c.text}</span>
                      )
                    )
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ===== TOOL 9: CROSS-EXAMINATION (质证三性速查器) ===== */}
          {tab === 'cross_exam' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    对方证据名称与编号
                  </span>
                  <input
                    value={cxEvidenceName}
                    onChange={(e) => setCxEvidenceName(e.target.value)}
                    className="h-8 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 text-[12.5px]"
                  />
                </label>
                <div className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    质证基本立场
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['all_ok', '三性认可'],
                        ['truth_only', '认真实不认目的'],
                        ['deny_all', '三性均不认'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setCxStance(k)}
                        className={`h-8 rounded-[7px] border text-[11.5px] font-medium ${
                          cxStance === k
                            ? 'border-[var(--accent)] bg-[var(--accent-fill)] text-white'
                            : 'border-[var(--hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                  勾选常见瑕疵理由（可多选）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    '无原件核对',
                    '系单方自行制作，未经我方签字或盖章确认',
                    '电子数据未出示原始载体，无法核实完整性',
                    '超过举证期限提交且无正当理由',
                    '形成时间与案件争议事实不符，缺乏关联性',
                    '证人与对方存在利害关系，证言证明力明显不足',
                    '仅为网页/聊天片段截图，存在断章取义风险',
                  ].map((d) => {
                    const active = cxDefects.includes(d);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() =>
                          setCxDefects((prev) =>
                            prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]
                          )
                        }
                        className={`rounded-full border px-2.5 py-1 text-[11.5px] transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                            : 'border-[var(--hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--hairline-strong)]'
                        }`}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                    规范法庭质证意见（可直接复制）
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void copyText(cxOutput, onToast, '已复制质证意见');
                    }}
                    className="flex items-center gap-1 rounded-[6px] bg-[var(--accent-fill)] px-2.5 py-1 text-[11.5px] font-medium text-white"
                  >
                    <Copy size={11} />
                    <span>复制质证意见</span>
                  </button>
                </div>
                <div className="select-text text-[13px] leading-[1.75] text-[var(--text-primary)]">
                  {cxOutput}
                </div>
              </div>
            </div>
          )}

          {/* ===== TOOL 5: BATES MERGE + 4-COLUMN WORD EVIDENCE LIST ===== */}
          {tab === 'bates' && activeCase && (
            <div className="space-y-4">
              <div className="rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3 text-[12px] text-[var(--text-secondary)]">
                将多份 PDF 证据按分组顺序合并为一份连续编页的证据汇编，并一键直出页码 100% 对齐的标准四列 Word 证据清单，原件永不修改。
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex h-[240px] flex-col rounded-[9px] border border-[var(--hairline)]">
                  <div className="flex items-center justify-between border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11.5px] font-medium">
                    <span>案卷内 PDF（{pdfFiles.length} 份）</span>
                    <button
                      type="button"
                      onClick={() => setSelectedOrder(pdfFiles.map((f) => f.relPath))}
                      className="text-[var(--accent)] hover:underline"
                    >
                      全选
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-1">
                    {pdfFiles.map((f) => {
                      const checked = selectedOrder.includes(f.relPath);
                      return (
                        <label
                          key={f.relPath}
                          className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1 text-[12px] hover:bg-[var(--bg-hover)]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePdfInOrder(f.relPath)}
                            className="accent-[var(--accent)]"
                          />
                          <span className="truncate" title={f.relPath}>
                            {f.name}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="flex h-[240px] flex-col rounded-[9px] border border-[var(--hairline)]">
                  <div className="flex items-center justify-between border-b border-[var(--hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11.5px] font-medium">
                    <span>分组编排（已选 {selectedOrder.length} 份）</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={aiDraftingEvidence || selectedOrder.length === 0}
                        onClick={() => void handleAiDraftEvidenceMeta()}
                        className="flex items-center gap-1 text-[var(--accent)] hover:underline disabled:opacity-40"
                      >
                        {aiDraftingEvidence ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <Sparkles size={11} />
                        )}
                        <span>{aiDraftingEvidence ? '起草中…' : 'AI 起草证明目的'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={clearEvidenceBatch}
                        className="text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                      >
                        清空
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 border-b border-[var(--hairline)] bg-[var(--bg-canvas)]/40 px-2 py-1">
                    <input
                      value={newGroupName}
                      onChange={(e) => setNewGroupName(e.target.value)}
                      placeholder="新增证据组名…"
                      className="h-6 flex-1 rounded border border-[var(--hairline)] bg-[var(--bg-paper)] px-2 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newGroupName.trim()) return;
                        setEvidenceGroups((g) => [
                          ...g,
                          { id: `grp-${Date.now()}`, title: newGroupName.trim() },
                        ]);
                        setNewGroupName('');
                      }}
                      className="h-6 rounded bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-fill)] hover:text-white"
                    >
                      + 分组
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
                    {selectedOrder.length === 0 ? (
                      <div className="py-10 text-center text-[11.5px] text-[var(--text-tertiary)]">
                        从左侧勾选需要合册的证据 PDF
                      </div>
                    ) : (
                      selectedOrder.map((rel, idx) => {
                        const f = pdfFiles.find((x) => x.relPath === rel);
                        const meta = itemMeta[rel] || {
                          groupId: evidenceGroups[0]?.id || 'grp-1',
                          customName: (f?.name || rel).replace(/\.pdf$/i, ''),
                          content: '',
                          purpose: '',
                        };
                        return (
                          <div
                            key={rel}
                            className="space-y-1 rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-1.5 text-[11.5px]"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="tabular w-4 text-[10.5px] font-semibold text-[var(--accent)]">
                                {idx + 1}.
                              </span>
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {meta.customName}
                              </span>
                              <select
                                value={meta.groupId}
                                onChange={(e) =>
                                  setItemMeta((p) => ({
                                    ...p,
                                    [rel]: { ...meta, groupId: e.target.value },
                                  }))
                                }
                                className="max-w-[105px] rounded border border-[var(--hairline)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10.5px]"
                              >
                                {evidenceGroups.map((g, gi) => (
                                  <option key={g.id} value={g.id}>
                                    第{gi + 1}组：{g.title}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => moveOrder(idx, -1)}
                                disabled={idx === 0}
                                className="rounded p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] disabled:opacity-30"
                              >
                                <ArrowUp size={11} />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveOrder(idx, 1)}
                                disabled={idx === selectedOrder.length - 1}
                                className="rounded p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] disabled:opacity-30"
                              >
                                <ArrowDown size={11} />
                              </button>
                            </div>
                            {(meta.content || meta.purpose) && (
                              <div className="truncate pl-5 text-[10.5px] text-[var(--text-tertiary)]">
                                目的：{meta.purpose || meta.content}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2.5 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/50 p-3">
                <label className="col-span-2 space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">输出文件名</span>
                  <input
                    value={outputName}
                    onChange={(e) => setOutputName(e.target.value)}
                    className="h-8 w-full rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">编页前缀（可选）</span>
                  <input
                    value={batesPrefix}
                    onChange={(e) => setBatesPrefix(e.target.value)}
                    placeholder="如：原告证据"
                    className="h-8 w-full rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">起始页码</span>
                  <input
                    type="number"
                    min={1}
                    value={startNum}
                    onChange={(e) => setStartNum(Math.max(1, Number(e.target.value) || 1))}
                    className="h-8 w-full rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px]"
                  />
                </label>
                <div className="col-span-4 flex items-center justify-between pt-1">
                  <div className="flex items-center gap-4 text-[12px]">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={stampEnabled}
                        onChange={(e) => setStampEnabled(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>自动加盖页脚连续页码</span>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span className="text-[var(--text-secondary)]">位置：</span>
                      <select
                        value={stampPos}
                        onChange={(e) =>
                          setStampPos(e.target.value as 'bottom-right' | 'bottom-center')
                        }
                        className="rounded border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 py-0.5 text-[11.5px]"
                      >
                        <option value="bottom-right">右下角（标准证据册）</option>
                        <option value="bottom-center">底部居中</option>
                      </select>
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={merging || selectedOrder.length === 0}
                    onClick={() => void handleRunMerge()}
                    className="flex h-8 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    {merging ? <Loader2 size={13} className="animate-spin" /> : <FileStack size={13} />}
                    <span>{merging ? '合并编页中…' : '生成汇编 PDF'}</span>
                  </button>
                </div>
              </div>

              {mergeResult && blockEvidenceExport && (
                <p role="status" className="text-[12px] text-[var(--warning)] tabular-nums">
                  {aiDraftingEvidence ? '正在起草证明内容与证明目的，请等待完成后导出。'
                    : `${unfinished} 份证据的 AI 起草未完成，请重新起草或取消勾选后再汇编。`}
                </p>
              )}
              {mergeResult && (
                <div className="rounded-[10px] border border-[var(--success)]/30 bg-[var(--success-soft)] p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--success)]">
                      <CheckCircle2 size={14} />
                      <span>
                        已生成：{mergeResult.outputRelPath}（共 {mergeResult.totalPages} 页）
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={genEvidenceLoading || blockEvidenceExport}
                        onClick={async () => {
                          setGenEvidenceLoading(true);
                          try {
                            const stamp = fmtDate(new Date()).replace(/-/g, '');
                            const fields: string[] = [];
                            const groupedPayload = evidenceGroups
                              .map((g) => ({
                                title: g.title,
                                items: mergeResult.pageRanges
                                  .filter(
                                    (r) =>
                                      (itemMeta[r.relPath]?.groupId ||
                                        evidenceGroups[0]?.id ||
                                        'grp-1') === g.id
                                  )
                                  .map((r) => {
                                    const meta = itemMeta[r.relPath];
                                    if (meta?.content) fields.push(meta.content);
                                    if (meta?.purpose) fields.push(meta.purpose);
                                    const nm = meta?.customName || r.fileName.replace(/\.pdf$/i, '');
                                    return {
                                      name: nm,
                                      content:
                                        meta?.content ||
                                        `载明《${nm}》记载的客观事实（请结合原件核对补充）。`,
                                      purpose:
                                        meta?.purpose || '证明本组对应待证事实及我方主张。',
                                      pageRange:
                                        r.startPage === r.endPage
                                          ? `${r.startPage}`
                                          : `${r.startPage}–${r.endPage}`,
                                    };
                                  }),
                              }))
                              .filter((g) => g.items.length > 0);
                            const request = {
                              casePath: activeCase.path,
                              sourceVersions: mergeResult.sourceVersions,
                              title: '证据清单',
                              subtitle: `案件：${activeCase.name}　案号：${activeCase.caseNumber || '（待补）'}`,
                              outputName: `${stamp} 证据清单.docx`,
                              groups:
                                groupedPayload.length > 0
                                  ? groupedPayload
                                  : [
                                      {
                                        title: '本次汇编证据材料',
                                        items: mergeResult.pageRanges.map((r) => ({
                                          name: r.fileName.replace(/\.pdf$/i, ''),
                                          content: `载明《${r.fileName.replace(/\.pdf$/i, '')}》记载的客观事实。`,
                                          purpose: '证明我方对应事实主张。',
                                          pageRange:
                                            r.startPage === r.endPage
                                              ? `${r.startPage}`
                                              : `${r.startPage}–${r.endPage}`,
                                        })),
                                      },
                                    ],
                            };
                            fields.push(...request.groups.map(group => group.title));
                            const sourceNames = request.groups.flatMap(group => group.items.map(item => item.name));
                            requireExportReview(runOpinionReview(fields, { selfCaseNumbers, sourceNames }));
                            const latest = flattenFiles(await backend.readCaseTree(activeCase.path));
                            const current = new Map(latest.map(f => [f.relPath, evidenceVersion(f)]));
                            if (!matchesReceipt(mergeResult, latest) ||
                                mergeInputs.some(f => current.get(f.relPath) !== evidenceVersion(f))) {
                              setMerged(null);
                              throw new Error('原件或汇编已变化，请重新汇编');
                            }
                            const res = await backend.generateEvidenceListDocx(request);
                            try { await onRefreshTree(); } catch {
                              onToast(`已生成证据清单，目录刷新失败，请手动刷新查看：${res.outputRelPath}`);
                              return;
                            }
                            onToast(`已生成标准四列 Word 证据清单：${res.outputRelPath}`);
                            onOpenFileRel(res.outputRelPath);
                            onClose();
                          } catch (e) {
                            onToast(`生成证据清单失败：${String(e)}`);
                          } finally {
                            setGenEvidenceLoading(false);
                          }
                        }}
                        className="flex items-center gap-1 rounded-[6px] bg-[var(--accent-fill)] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                      >
                        {genEvidenceLoading ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <FilePlus2 size={11} />
                        )}
                        <span>生成四列 Word 清单</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenFileRel(mergeResult.outputRelPath);
                          onClose();
                        }}
                        className="rounded-[6px] bg-[var(--success)] px-2.5 py-1 text-[11.5px] font-medium text-white hover:opacity-90"
                      >
                        打开汇编核验
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ===== TOOL 6: IRREVERSIBLE REDACTION ===== */}
          {tab === 'redact' && activeCase && (
            <div className="space-y-4">
              <div className="rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3 text-[12px] text-[var(--text-secondary)]">
                底层不可逆涂黑（物理清除被遮盖区域的文本字符与像素，无法复制还原），自动另存为「_脱敏版.pdf」，保留原文件。
              </div>
              <label className="block space-y-1">
                <span className="font-medium text-[var(--text-primary)]">选择要脱敏的 PDF 文件</span>
                <select
                  disabled={redacting}
                  value={resolveStableRedactSourcePath(redactSrcPath, pdfFiles)}
                  onChange={(e) => {
                    redactReqSeqRef.current += 1;
                    setRedacting(false);
                    setRedactSrcPath(e.target.value);
                    setRedactResult(null);
                    setRedactResultSourceRelPath('');
                  }}
                  className="h-9 w-full rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12.5px] disabled:opacity-60"
                >
                  {pdfFiles.map((f) => (
                    <option key={f.path} value={f.path}>
                      {f.relPath}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-wrap items-center gap-4 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/50 p-3">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={redactIdCard}
                    onChange={(e) => { invalidateRedaction(); setRedactIdCard(e.target.checked); }}
                    className="accent-[var(--accent)]"
                  />
                  <span>自动涂黑 18 位身份证号</span>
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={redactBankCard}
                    onChange={(e) => { invalidateRedaction(); setRedactBankCard(e.target.checked); }}
                    className="accent-[var(--accent)]"
                  />
                  <span>自动涂黑 16–19 位银行卡号</span>
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={redactPhone}
                    onChange={(e) => { invalidateRedaction(); setRedactPhone(e.target.checked); }}
                    className="accent-[var(--accent)]"
                  />
                  <span>自动涂黑 11 位手机号</span>
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-medium text-[var(--text-primary)]">
                  自定义涂黑关键词（每行一个）
                </span>
                <textarea
                  rows={4}
                  value={customTermsText}
                  onChange={(e) => { invalidateRedaction(); setCustomTermsText(e.target.value); }}
                  placeholder={'例如：\n张三\n上海市浦东新区XX路88号'}
                  className="w-full rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] p-2.5 text-[12.5px]"
                />
              </label>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={redacting || pdfFiles.length === 0}
                  onClick={() => void handleRunRedact()}
                  className="flex h-8 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {redacting ? <Loader2 size={13} className="animate-spin" /> : <EyeOff size={13} />}
                  <span>{redacting ? '脱敏处理中…' : '生成不可逆脱敏版 PDF'}</span>
                </button>
              </div>
              {redactResult && (() => {
                const isBlocked = Boolean(redactResult.blocked);
                const hasResiduals =
                  isBlocked ||
                  Boolean(redactResult.residualLocations && redactResult.residualLocations.length > 0);
                const hasWarning =
                  hasResiduals ||
                  Boolean(redactResult.unverifiedPages && redactResult.unverifiedPages.length > 0) ||
                  Boolean(redactResult.warning);
                return (
                <div className="space-y-2">
                  <div
                    className={`flex items-center justify-between rounded-[10px] border p-3 ${
                      hasResiduals
                        ? 'border-[var(--danger)]/35 bg-[var(--danger-soft)] text-[var(--danger)]'
                        : 'border-[var(--success)]/30 bg-[var(--success-soft)] text-[var(--success)]'
                    }`}
                  >
                    <div className="min-w-0 pr-3">
                      <div className="font-semibold">
                        {isBlocked
                          ? '已拦截输出，未生成脱敏成品（含风险或未核内嵌附件）'
                          : hasResiduals
                          ? `已输出副本（存在未清除残留，禁止直接外发）：${redactResult.outputRelPath}`
                          : `已生成：${redactResult.outputRelPath}`}
                      </div>
                      {redactResultSourceRelPath && (
                        <div className="truncate text-[11px] opacity-85">
                          源文件：{redactResultSourceRelPath}
                        </div>
                      )}
                      <div className="text-[11.5px] tabular">
                        {isBlocked
                          ? '为避免敏感附件随脱敏副本外发，未写入输出文件，原件及既有文件均未改动。'
                          : `不可逆脱敏处理 ${redactResult.redactedCount} 处${
                              redactResult.affectedPages.length > 0
                                ? `（涉及第 ${redactResult.affectedPages.join('、')} 页）`
                                : redactResult.redactedCount > 0
                                ? '（涉及文档属性/书签等非正文载体）'
                                : '（未命中匹配规则）'
                            }`}
                      </div>
                    </div>
                    {!isBlocked && redactResult.outputRelPath && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenFileRel(redactResult.outputRelPath);
                          onClose();
                        }}
                        className={`shrink-0 rounded-[6px] px-3 py-1.5 text-[11.5px] font-medium text-white hover:opacity-90 ${
                          hasResiduals ? 'bg-[var(--danger)]' : 'bg-[var(--success)]'
                        }`}
                      >
                        打开核验
                      </button>
                    )}
                  </div>
                  {hasWarning && (
                    <div className="rounded-[10px] border border-[var(--warning)]/35 bg-[var(--warning-soft)] p-3 text-[12px] text-[var(--warning)]">
                      <div className="font-semibold tabular">
                        {isBlocked
                          ? '拦截原因：内嵌附件无法可靠自动脱敏，请先人工处理附件原件'
                          : hasResiduals
                          ? '检测到未自动清除的敏感残留或未核附件，禁止直接外发'
                          : redactResult.unverifiedPages && redactResult.unverifiedPages.length > 0
                          ? `尚未完成全卷自动核查：第 ${redactResult.unverifiedPages.join('、')} 页需人工复核`
                          : '存在未自动核清项，请人工复核后再外发'}
                      </div>
                      <div className="mt-0.5 text-[11.5px] leading-relaxed">
                        {redactResult.warning ||
                          '存在扫描/含图片页、元数据/内嵌附件或金额与号码冲突项，请逐项人工复核后再对外发送。'}
                      </div>
                    </div>
                  )}
                </div>
                );
              })()}
            </div>
          )}

          {/* ===== TOOL 7: SHA-256 DEDUP ===== */}
          {tab === 'dedup' && activeCase && (
            <DuplicateScanPanel
              key={activeCase.path}
              casePath={activeCase.path}
              onRemoved={onDuplicateRemoved}
              onRefresh={onRefreshTree}
              onOpen={rel => { onOpenFileRel(rel); onClose(); }}
              onToast={onToast}
              formatBytes={formatBytes}
            />
          )}

          {/* ===== TOOL 4: STATUTORY DEADLINES + LAWLINK ===== */}
          {tab === 'deadlines' && activeCase && (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-3">
                <span className="text-[12px] text-[var(--text-secondary)]">
                  当前程序 · {activeCase.stage} {activeCase.caseNumber}（仅导出本程序期限）
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={deadlines.length === 0}
                    onClick={() => {
                      if (!deadlinesCurrent()) return;
                      const payload = {
                        schema: 'folion-lawlink-deadlines-v1',
                        caseId: activeCase.id,
                        caseName: activeCase.name,
                        caseNumber: activeCase.caseNumber,
                        exportedAt: new Date().toISOString(),
                        deadlines,
                      };
                      const blob = new Blob([JSON.stringify(payload, null, 2)], {
                        type: 'application/json;charset=utf-8;',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${activeCase.name}-LawLink期限交换.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                      onToast('已导出 LawLink 期限交换 JSON');
                    }}
                    className="flex h-7 items-center gap-1 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[11.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <Download size={12} />
                    <span>导出 LawLink JSON</span>
                  </button>
                  <button
                    type="button"
                    disabled={deadlines.length === 0}
                    onClick={() => {
                      if (!deadlinesCurrent()) return;
                      const lines = deadlineCalendar(activeCase.name, deadlines);
                      const blob = new Blob([lines], { type: 'text/calendar;charset=utf-8;' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${activeCase.name}-关键期限.ics`;
                      a.click();
                      URL.revokeObjectURL(url);
                      onToast('已导出日历 .ics 文件');
                    }}
                    className="flex h-7 items-center gap-1 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[11.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <CalendarClock size={12} />
                    <span>导出日历 .ics</span>
                  </button>
                </div>
              </div>

              <div className="rounded-[9px] border border-[var(--accent-border)] bg-[var(--accent-soft)]/35 p-3 space-y-2">
                <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--text-primary)]">
                  <span>中国民诉 / 仲裁 / 执行法定期限一键推算</span>
                  {calcPreview?.rule.immutable && (
                    <span className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--danger)]">
                      法定不可变期限
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={calcRule}
                    onChange={(e) => setCalcRule(e.target.value)}
                    className="h-8 flex-1 min-w-[240px] rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px]"
                  >
                    {STATUTORY_RULES.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={calcStartDate}
                    onChange={(e) => setCalcStartDate(e.target.value)}
                    className="h-8 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[12px]"
                  />
                  <button
                    type="button"
                    disabled={!calcPreview}
                    onClick={() => {
                      if (!calcPreview) return;
                      if (!addDeadline({
                        id: `dl-${Date.now()}`,
                        title: calcPreview.rule.title,
                        dueDate: calcPreview.adjustedStr,
                        note: `起算日 ${calcStartDate} · 依据：${calcPreview.rule.basis}`,
                      })) return;
                      onToast(`已加入台账：${calcPreview.rule.title}（${calcPreview.adjustedStr}）`);
                    }}
                    className="h-8 rounded-[7px] bg-[var(--accent-fill)] px-3 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                  >
                    推算并入账
                  </button>
                </div>
                {calcPreview && (
                  <div className="text-[11.5px] text-[var(--text-secondary)]">
                    推算届满日：
                    <strong className="tabular text-[var(--accent)]">
                      {calcPreview.adjustedStr}
                    </strong>
                    {calcPreview.weekendShift && (
                      <span className="ml-1.5 text-[var(--warning)]">
                        （原 {calcPreview.rawStr} 为周末，已顺延至周一；法定节假日请复核）
                      </span>
                    )}
                    <span className="ml-2 text-[var(--text-tertiary)]">
                      依据：{calcPreview.rule.basis}
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-12 gap-2">
                <input
                  value={dlTitle}
                  onChange={(e) => setDlTitle(e.target.value)}
                  placeholder="手工登记期限名称…"
                  className="col-span-5 h-8 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 text-[12px]"
                />
                <input
                  type="date"
                  value={dlDate}
                  onChange={(e) => setDlDate(e.target.value)}
                  className="col-span-3 h-8 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2 text-[12px]"
                />
                <input
                  value={dlNote}
                  onChange={(e) => setDlNote(e.target.value)}
                  placeholder="备注（可选）"
                  className="col-span-3 h-8 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-canvas)] px-2.5 text-[12px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!dlTitle.trim() || !parseIsoDate(dlDate)) {
                      onToast('请填写期限名称与到期日期');
                      return;
                    }
                    if (!addDeadline({
                      id: `dl-${Date.now()}`, title: dlTitle.trim(), dueDate: dlDate, note: dlNote.trim(),
                    })) return;
                    setDlTitle('');
                    setDlDate('');
                    setDlNote('');
                  }}
                  className="col-span-1 flex h-8 items-center justify-center rounded-[7px] bg-[var(--accent-fill)] text-white"
                >
                  <Plus size={14} />
                </button>
              </div>

              <div className="space-y-2">
                {deadlineReadError && (
                  <p role="alert" className="text-[11.5px] text-[var(--danger)]">
                    期限记录读取失败，已保留原记录。请核对本机存储后重新打开工具箱。
                  </p>
                )}
                {invalidDates.map((d,index) => (
                  <p key={index} role="alert" className="text-[11.5px] text-[var(--danger)]">
                    期限日期无效，未计入或导出，原记录已保留。{d.title} {d.dueDate ?? d.date}
                  </p>
                ))}
                {unassigned.map(d => (
                  <div key={d.id} className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                    <span className="min-w-0 flex-1 break-words tabular">待确认程序 · {d.title} {d.dueDate ?? d.date}</span>
                    <button type="button" className="shrink-0 rounded-[6px] bg-[var(--bg-subtle)] px-2 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      onClick={() => saveDeadlines(allDeadlines.map(x =>
                        x === d ? { ...x, dueDate: d.dueDate ?? d.date, proceedingId } : x
                      ))}>
                      归入当前程序
                    </button>
                  </div>
                ))}
                {deadlines.map((d) => {
                  const today = new Date();
                  today.setHours(0, 0, 0, 0);
                  const diffDays = Math.round(
                    (new Date(`${d.dueDate}T00:00:00`).getTime() - today.getTime()) / 86400000
                  );
                  const badgeText =
                    diffDays < 0
                      ? `已过 ${Math.abs(diffDays)} 天`
                      : diffDays === 0
                      ? '今日届满'
                      : `剩 ${diffDays} 天`;
                  const badgeCls =
                    diffDays <= 3
                      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                      : diffDays <= 10
                      ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      : 'bg-[var(--accent-soft)] text-[var(--accent)]';
                  return (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-3 rounded-[9px] border border-[var(--hairline)] bg-[var(--bg-canvas)]/50 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[var(--text-primary)]">{d.title}</span>
                          <span className="tabular text-[11.5px] text-[var(--text-secondary)]">
                            {d.dueDate}
                          </span>
                          <span className={`tabular rounded-full px-2 py-0.5 text-[10.5px] font-medium ${badgeCls}`}>
                            {badgeText}
                          </span>
                        </div>
                        {d.note && (
                          <div className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                            {d.note}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => saveDeadlines(allDeadlines.filter(x => x !== d))}
                        className="rounded p-1 text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* AES-256 encrypted backup */}
          {tab === 'vault' && activeCase && (
            <div className="space-y-4">
              <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-4 space-y-3">
                <div>
                  <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                    本机数据区 AES-256 加密备份与换机恢复
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                    一键加密打包本机批注截图、AI 历史对话、庭审笔录及多程序记录（PBKDF2 10万次 + AES-256-CBC），不入同步盘，换新 Mac 输入密码即可恢复。声纹不随备份转移，请在新设备重新录入。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={backupPass}
                    onChange={(e) => setBackupPass(e.target.value)}
                    placeholder="输入备份加密 / 解密密码（至少 4 位）"
                    className="h-8 flex-1 min-w-[220px] rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2.5 text-[12px]"
                  />
                  <button
                    type="button"
                    disabled={backupBusy || backupPass.trim().length < 4}
                    onClick={async () => {
                      setBackupBusy(true);
                      setBackupMsg(null);
                      try {
                        const snap: Record<string, string> = {};
                        for (let i = 0; i < localStorage.length; i++) {
                          const k = localStorage.key(i);
                          if (k && (k.startsWith('clearfolio_') || k.startsWith('folion_post_hearing_v1_'))) {
                            const v = localStorage.getItem(k);
                            if (v !== null) snap[k] = v;
                          }
                        }
                        const res = await backend.exportEncryptedVaultBackup(
                          backupPass.trim(),
                          JSON.stringify(snap)
                        );
                        setBackupMsg(`${res.message}（${formatBytes(res.sizeBytes)}）`);
                        onToast('已完成 AES-256 加密备份至桌面');
                      } catch (e) {
                        setBackupMsg(`备份失败：${String(e)}`);
                      } finally {
                        setBackupBusy(false);
                      }
                    }}
                    className="flex h-8 items-center gap-1.5 rounded-[7px] bg-[var(--accent-fill)] px-3.5 text-[12px] font-medium text-white disabled:opacity-50"
                  >
                    {backupBusy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                    <span>加密备份至桌面</span>
                  </button>
                  <button
                    type="button"
                    disabled={backupBusy || backupPass.trim().length < 4}
                    onClick={async () => {
                      const picked = await backend.pickVaultBackupFile();
                      if (!picked) return;
                      setBackupBusy(true);
                      setBackupMsg(null);
                      try {
                        const res = await backend.restoreEncryptedVaultBackup(
                          backupPass.trim(),
                          picked
                        );
                        if (res.frontendStateJson) {
                          const parsed = JSON.parse(res.frontendStateJson) as Record<string, string>;
                          const before = new Map<string, string | null>();
                          try {
                            for (const [k, v] of Object.entries(parsed)) {
                              if (!k.startsWith('clearfolio_') && !k.startsWith('folion_post_hearing_v1_')) continue;
                              const old = localStorage.getItem(k);
                              localStorage.setItem(k, v);
                              before.set(k, old);
                            }
                          } catch (error) {
                            for (const [k, old] of [...before].reverse()) {
                              if (old === null) localStorage.removeItem(k);
                              else localStorage.setItem(k, old);
                            }
                            throw new Error('本机文件已恢复，界面状态写入失败，已回退界面状态。' + String(error));
                          }
                        }
                        setBackupMsg(res.message);
                        onToast('加密备份已成功恢复，建议重启应用生效');
                      } catch (e) {
                        setBackupMsg(`恢复失败：${String(e)}`);
                      } finally {
                        setBackupBusy(false);
                      }
                    }}
                    className="flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-3 text-[12px] font-medium text-[var(--text-primary)] disabled:opacity-50"
                  >
                    <Upload size={12} />
                    <span>选择 .cfvault 恢复</span>
                  </button>
                </div>
                {backupMsg && (
                  <div className="rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-3 py-2 text-[12px]">
                    {backupMsg}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
