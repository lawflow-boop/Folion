import { flattenFiles } from './templates';
import { searchLimit, searchPreviews, type SearchCoverage } from './knowledgeSearch';
import { availableName, demoFolder, demoName, ensureFolders, sameName } from './demoTree';
import { checkedSessions, readAnnotations, readView } from './sessionIntegrity';
import { requireExportReview, runOpinionReview } from './opinionReview';
import { timelineExportRows } from './timelineDate';
import type { ExtractedProfile, SharedMetadata } from './proceedingProfile';
import { resolveFileConflict } from './fileConflict';
import type {
  AgentCapabilities,
  AiModelListResult,
  AiSession,
  AiTestResult,
  AnnotationItem,
  BinaryPreviewData,
  CaseIdentityActionResult,
  CaseIdentityAuditReport,
  CaseSummary,
  CaseUiState,
  CloudAsrTestResult,
  DeliverableTimelineItem,
  DroppedPathInfo,
  DuplicateGroup,
  EnvironmentHealthReport,
  ExportAnnotatedPdfResult,
  FilePreview,
  GenerateEvidenceListResult,
  GeneratedDocFile,
  GlobalSearchHit,
  HearingAlertModelStatus,
  HearingEngineStatus,
  HearingUtteranceResult,
  InboxItem,
  KnowledgeSearchHit,
  KnowledgeSummary,
  LocalAgentScanResult,
  McpServerConfig,
  MergeBatesResult,
  MigrationSummary,
  MineruRefineResult,
  PiEntry,
  PiRuntimeStatus,
  RedactPdfResult,
  SkillItem,
  TempFileEntry,
  TreeNode,
  VaultBackupResult,
  VaultRestoreResult,
  WorkspaceConfig,
} from '../types';

export const isTauri = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

// ========== Browser Demo Fallback (100% Fictional Data for Web Preview) ==========
const DEMO_CFG_KEY = 'clearfolio_demo_cfg_v1';
const DEMO_CASES_KEY = 'clearfolio_demo_cases_v1';

interface DemoStore {
  cases: CaseSummary[];
  trees: Record<string, TreeNode[]>;
  files: Record<string, FilePreview>;
}

function demoSearch(caseId: string, casePath: string, query: string, document?: string | null) {
  const store = getDemoStore();
  if (!store.cases.some(c => c.id === caseId && c.path === casePath)) {
    throw new Error('案件编号和目录不一致，请重新打开案件');
  }
  const files = flattenFiles(store.trees[casePath] ?? [])
    .filter(node => document === undefined || node.relPath === document)
    .map(node => store.files[node.path]).filter(Boolean);
  return searchPreviews(files, casePath, query);
}

function findDemoNode(nodes: TreeNode[], path: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.path === path) return node;
    const child = findDemoNode(node.children, path);
    if (child) return child;
  }
}

// Mirror the native tree refresh, including descendants of a renamed or moved folder.
function relocateDemoNode(store: DemoStore, node: TreeNode, root: string, path: string) {
  const old = node.path;
  node.path = path;
  node.relPath = path.slice(root.length + 1);
  node.id = node.relPath;
  if (old !== path && store.files[old]) {
    store.files[path] = { ...store.files[old], path, name: node.name };
    delete store.files[old];
  }
  for (const child of node.children) relocateDemoNode(store, child, root, path + '/' + child.name);
}

function buildInitialDemoStore(): DemoStore {
  const c1Path = '~/Documents/案件管理/261201 星辰科技 vs 远航供应链 买卖合同纠纷';
  const c2Path = '~/Documents/案件管理/261118 景和资本 vs 启明医疗 股权回购仲裁案';

  const makeFile = (
    casePath: string,
    relPath: string,
    name: string,
    content: string
  ): { node: TreeNode; preview: FilePreview } => {
    const path = `${casePath}/${relPath}`;
    const ext = name.split('.').pop()?.toLowerCase() || 'md';
    return {
      node: {
        id: relPath,
        name,
        path,
        relPath,
        kind: 'file',
        readonly: false,
        ext,
        size: content.length * 2,
        children: [],
      },
      preview: { path, name, ext, size: content.length * 2, isText: true, content },
    };
  };

  const fContract = makeFile(
    c1Path,
    '3.我方证据/0.原始材料/采购框架协议及补充条款.pdf',
    '采购框架协议及补充条款.pdf',
    [
      '【虚构示例文档 · 合同编号 XC-YH-20260512 · 签署日期 2026-05-12】',
      '第一条 交易主体与标的：甲方（供方）星辰科技有限公司向乙方（需方）远航供应链管理有限公司分两批供应工业智能传感模组，合同总价款人民币 1,280,000.00 元（含税）。',
      '第四条 交付与验收（4.1）：甲方应于 2026 年 8 月 15 日前将全部货物交付至乙方指定仓库并出具送货清单。',
      '第四条 质量异议期（4.3）：乙方应在收到货物之日起七（7）个自然日内完成数量清点与质量检验。如对规格或质量有异议，须在前述期限内以书面形式向甲方提出；逾期未提出书面异议的，视为该批次货物全部验收合格。',
      '第六条 付款与违约责任（6.2）：乙方应于货物验收合格后十（10）日内付清全部货款。如乙方逾期付款，每逾期一日，应按未付金额的万分之五向甲方支付逾期付款违约金，自应付未付之日起计至实际付清之日止。',
      '补充条款第二条：因一方违约导致守约方通过诉讼或仲裁主张权利的，违约方应承担守约方因此支出的合理律师费、保全保险费及差旅费用。',
    ].join('\n\n')
  );

  const fReceipt = makeFile(
    c1Path,
    '3.我方证据/0.原始材料/2026-08-15 货物签收确认单.pdf',
    '2026-08-15 货物签收确认单.pdf',
    [
      '【虚构示例 · 后台已完成本机 OCR 校对】',
      '收货单位：远航供应链管理有限公司；收货日期：2026 年 8 月 15 日。',
      '实收数量：第二批传感模组 400 套，外包装完好。收货经办人签字：周明（加盖仓储收货专用章）。',
    ].join('\n\n')
  );

  const fSummons = makeFile(
    c1Path,
    '0.程序文书（收）/(2026)沪0104民初18422号 开庭传票.pdf',
    '(2026)沪0104民初18422号 开庭传票.pdf',
    [
      '上海市徐汇区人民法院 传票（虚构示例）',
      '案号：（2026）沪0104民初18422号。被传唤人：星辰科技有限公司。',
      '传唤事由：开庭审理。应到时间：2026 年 12 月 13 日 09:30。应到处所：本院第三法庭。',
    ].join('\n\n')
  );

  const fComplaint = makeFile(
    c1Path,
    '1.我方诉辩文件/民事起诉状（定稿提交版）.docx',
    '民事起诉状（定稿提交版）.docx',
    [
      '民事起诉状（虚构示例 · 提交日期 2026-11-28）',
      '诉讼请求一：判令被告远航供应链管理有限公司立即向原告支付拖欠货款人民币 1,280,000 元。',
      '诉讼请求二：判令被告向原告支付逾期付款违约金（以 1,280,000 元为基数，自 2026 年 8 月 26 日起按每日万分之五计至实际清偿之日止，暂计至 2026 年 12 月 10 日为 67,840 元）。',
      '诉讼请求三：判令被告承担原告律师费 45,000 元及本案诉讼费用。',
    ].join('\n\n')
  );

  const fOutline = makeFile(
    c1Path,
    '6.庭审事宜/1.庭前准备/一审庭审提纲（工作稿）.md',
    '一审庭审提纲（工作稿）.md',
    [
      '# 一审庭审提纲（代理律师工作稿 · 虚构示例）',
      '1. 先出示《采购框架协议》与《2026-08-15 货物签收确认单》，锁定交付完成与 7 日质量异议期届满。',
      '2. 违约金起算日核对：8 月 15 日签收验收 + 10 日付款期 = 8 月 26 日起算逾期。',
    ].join('\n\n')
  );

  const fC2Sha = makeFile(
    c2Path,
    '3.我方证据/0.原始材料/增资及股东协议（回购条款节选）.pdf',
    '增资及股东协议（回购条款节选）.pdf',
    [
      '【虚构示例 · 股权回购仲裁案】',
      '第八条 股权回购触发条件：若目标公司未能在 2026 年 6 月 30 日前提交合格上市申请，投资方有权要求创始股东按年化 8% 单利回购全部股权。',
    ].join('\n\n')
  );

  return {
    cases: [
      {
        id: 'demo-case-1',
        name: '261201 星辰科技 vs 远航供应链 买卖合同纠纷',
        path: c1Path,
        stage: '一审',
        role: '我方为原告',
        caseNumber: '（2026）沪0104民初18422号',
        ourParty: '星辰科技有限公司',
        opposingParty: '远航供应链管理有限公司',
        claimAmount: '1,392,840 元',
        fileCount: 5,
      },
      {
        id: 'demo-case-2',
        name: '261118 景和资本 vs 启明医疗 股权回购仲裁案',
        path: c2Path,
        stage: '仲裁',
        role: '我方为申请人',
        caseNumber: '（2026）沪贸仲字第0418号',
        ourParty: '景和资本合伙企业',
        opposingParty: '启明医疗科技有限公司',
        claimAmount: '2,400 万元',
        fileCount: 1,
      },
    ],
    trees: {
      [c1Path]: [
        {
          id: '0.程序文书（收）',
          name: '0.程序文书（收）',
          path: `${c1Path}/0.程序文书（收）`,
          relPath: '0.程序文书（收）',
          kind: 'folder',
          readonly: false,
          ext: '',
          size: 0,
          children: [fSummons.node],
        },
        {
          id: '1.我方诉辩文件',
          name: '1.我方诉辩文件',
          path: `${c1Path}/1.我方诉辩文件`,
          relPath: '1.我方诉辩文件',
          kind: 'folder',
          readonly: false,
          ext: '',
          size: 0,
          children: [fComplaint.node],
        },
        {
          id: '3.我方证据',
          name: '3.我方证据',
          path: `${c1Path}/3.我方证据`,
          relPath: '3.我方证据',
          kind: 'folder',
          readonly: false,
          ext: '',
          size: 0,
          children: [
            {
              id: '3.我方证据/0.原始材料',
              name: '0.原始材料',
              path: `${c1Path}/3.我方证据/0.原始材料`,
              relPath: '3.我方证据/0.原始材料',
              kind: 'folder',
              readonly: false,
              ext: '',
              size: 0,
              children: [fContract.node, fReceipt.node],
            },
          ],
        },
        {
          id: '6.庭审事宜',
          name: '6.庭审事宜',
          path: `${c1Path}/6.庭审事宜`,
          relPath: '6.庭审事宜',
          kind: 'folder',
          readonly: false,
          ext: '',
          size: 0,
          children: [
            {
              id: '6.庭审事宜/1.庭前准备',
              name: '1.庭前准备',
              path: `${c1Path}/6.庭审事宜/1.庭前准备`,
              relPath: '6.庭审事宜/1.庭前准备',
              kind: 'folder',
              readonly: false,
              ext: '',
              size: 0,
              children: [fOutline.node],
            },
          ],
        },
      ],
      [c2Path]: [
        {
          id: '3.我方证据',
          name: '3.我方证据',
          path: `${c2Path}/3.我方证据`,
          relPath: '3.我方证据',
          kind: 'folder',
          readonly: false,
          ext: '',
          size: 0,
          children: [
            {
              id: '3.我方证据/0.原始材料',
              name: '0.原始材料',
              path: `${c2Path}/3.我方证据/0.原始材料`,
              relPath: '3.我方证据/0.原始材料',
              kind: 'folder',
              readonly: false,
              ext: '',
              size: 0,
              children: [fC2Sha.node],
            },
          ],
        },
      ],
    },
    files: {
      [fContract.preview.path]: fContract.preview,
      [fReceipt.preview.path]: fReceipt.preview,
      [fSummons.preview.path]: fSummons.preview,
      [fComplaint.preview.path]: fComplaint.preview,
      [fOutline.preview.path]: fOutline.preview,
      [fC2Sha.preview.path]: fC2Sha.preview,
    },
  };
}

let demoStoreCache: DemoStore | null = null;
function getDemoStore(): DemoStore {
  if (!demoStoreCache) {
    try {
      const saved = localStorage.getItem(DEMO_CASES_KEY);
      demoStoreCache = saved ? JSON.parse(saved) : buildInitialDemoStore();
    } catch {
      demoStoreCache = buildInitialDemoStore();
    }
  }
  return demoStoreCache!;
}
function persistDemoStore() {
  if (demoStoreCache) {
    try {
      localStorage.setItem(DEMO_CASES_KEY, JSON.stringify(demoStoreCache));
    } catch (err) {
      // Invalidate an uncommitted mutation; the next read reloads the saved snapshot.
      demoStoreCache = null;
      throw err;
    }
  }
}

export const DEFAULT_WORKSPACE_CONFIG: WorkspaceConfig = {
  rootDir: isTauri() ? '' : '~/Documents/案件管理',
  initialized: !isTauri(),
  templateFolders: [],
  accent: 'ink',
  theme: 'light',
  aiEngine: 'api',
  aiProvider: 'deepseek',
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-reasoner',
  aiProviderProfiles: {},
  aiSystemPrompt:
    '你是服务于我方律师的争议解决办案助手。请严格依据本案现有案卷材料回答问题或起草工作稿；严禁编造案卷中不存在的事实、金额、日期或法律、判例；法言法语、条理清晰。',
  piProvider: '',
  piModel: '',
  mdStorageMode: 'app_support',
  autoSyncMd: true,
  autoOcr: true,
  autoAnalyzeCase: false,
  redlineAuthor: '律师',
  defaultWordTemplate: '',
  enableFullAgent: true,
  contextBudgetChars: 120000,
};

export function parseAndValidateAiSessions(raw: string): AiSession[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // P0-6: NEVER silently treat a corrupted history JSON as empty [] (which would overwrite it on next send!)
    throw new Error('历史会话文件 JSON 格式损坏，为防止覆盖既有记录已中止自动读取');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('历史会话数据结构异常，为防止覆盖既有记录已中止自动读取');
  }
  if (parsed.length === 0) return [];
  // Backward compatibility: migrate legacy flat PiEntry[] into one AiSession
  // Normalize missing entry.id deterministically so migrated records ALWAYS pass subsequent strict validation!
  if (
    parsed[0] &&
    typeof parsed[0] === 'object' &&
    'query' in parsed[0] &&
    !('entries' in parsed[0])
  ) {
    const legacyEntries: PiEntry[] = [];
    for (let idx = 0; idx < parsed.length; idx++) {
      const e = parsed[idx];
      if (!e || typeof e !== 'object' || typeof (e as Record<string, unknown>).query !== 'string') {
        throw new Error('历史会话旧格式记录含无效条目，已阻止自动覆盖');
      }
      const rec = e as Record<string, unknown>;
      const validId =
        typeof rec.id === 'string' && rec.id.trim().length > 0
          ? rec.id
          : `legacy-entry-${idx}`;
      legacyEntries.push({
        ...(rec as unknown as PiEntry),
        id: validId,
        verifiedText: typeof rec.verifiedText === 'string' ? rec.verifiedText : '',
        trace: typeof rec.trace === 'string' ? rec.trace : '',
        cites: Array.isArray(rec.cites) ? (rec.cites as PiEntry['cites']) : [],
      });
    }
    return checkedSessions([
      {
        // Deterministic stable ID so deleting a migrated legacy session matches on re-read (#P0-6)
        id: 'sess-legacy-flat',
        scope: 'case',
        title: legacyEntries[0]?.query?.slice(0, 28) || '全案历史对话',
        updatedAt: '历史记录',
        entries: legacyEntries,
      },
    ]);
  }
  return checkedSessions(parsed as AiSession[]);
}

export const backend = {
  async getConfig(): Promise<WorkspaceConfig> {
    if (isTauri()) {
      const cfg = await invokeTauri<WorkspaceConfig>('get_workspace_config');
      return { ...DEFAULT_WORKSPACE_CONFIG, ...cfg };
    }
    try {
      const saved = localStorage.getItem(DEMO_CFG_KEY);
      if (saved) return { ...DEFAULT_WORKSPACE_CONFIG, ...JSON.parse(saved) };
    } catch {
      // ignore
    }
    return { ...DEFAULT_WORKSPACE_CONFIG };
  },

  async saveConfig(config: WorkspaceConfig): Promise<WorkspaceConfig> {
    if (isTauri()) return invokeTauri<WorkspaceConfig>('save_workspace_config', { config });
    localStorage.setItem(DEMO_CFG_KEY, JSON.stringify(config));
    return config;
  },

  async pickFolder(defaultPath?: string, title = '选择本地案件根目录'): Promise<string | null> {
    if (!isTauri()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath,
      title,
    });
    return typeof selected === 'string' ? selected : null;
  },

  async listCases(rootDir: string, onSkipped?: (count: number) => void): Promise<CaseSummary[]> {
    if (isTauri()) {
      const { cases, skipped } = await invokeTauri<{ cases: CaseSummary[]; skipped: number }>('list_cases', { rootDir });
      if (skipped) onSkipped?.(skipped);
      return cases;
    }
    return [...getDemoStore().cases];
  },

  async createCase(req: {
    rootDir: string;
    name: string;
    stage: string;
    role: string;
    folders: string[];
    templateLabel?: string;
  }): Promise<CaseSummary> {
    if (isTauri()) throw new Error('请通过本地文件夹打开案件');
    const store = getDemoStore();
    const name = demoName(req.name);
    const casePath = req.rootDir.replace(/\/+$/, '') + '/' + name;
    if (store.cases.some(c => sameName(c.path, casePath))) throw new Error('同名案件目录已存在');
    const tree: TreeNode[] = [];
    for (const folder of req.folders) ensureFolders(tree, casePath, folder);
    if (tree.some(n => sameName(n.name, 'AGENTS.md'))) throw new Error('目录与案件说明文件重名');
    const newCase: CaseSummary = {
      id: 'demo-case-' + crypto.randomUUID(),
      name,
      path: casePath,
      stage: req.stage,
      role: req.role,
      caseNumber: '',
      ourParty: '',
      opposingParty: '',
      claimAmount: '',
      fileCount: 1,
    };
    const agentsPath = `${casePath}/AGENTS.md`;
    const agentsText = `# ${req.name}\n\n- 程序阶段：${req.stage}\n- 我方地位：${req.role}`;
    store.cases.unshift(newCase);
    store.trees[casePath] = [
      ...tree,
      {
        id: 'AGENTS.md',
        name: 'AGENTS.md',
        path: agentsPath,
        relPath: 'AGENTS.md',
        kind: 'file',
        readonly: false,
        ext: 'md',
        size: agentsText.length,
        children: [],
      },
    ];
    store.files[agentsPath] = {
      path: agentsPath,
      name: 'AGENTS.md',
      ext: 'md',
      size: agentsText.length,
      isText: true,
      content: agentsText,
    };
    persistDemoStore();
    return newCase;
  },

  async readCaseTree(casePath: string): Promise<TreeNode[]> {
    if (isTauri()) return invokeTauri<TreeNode[]>('read_case_tree', { casePath });
    return JSON.parse(JSON.stringify(getDemoStore().trees[casePath] || []), (k, v) => k === 'readonly' ? false : v);
  },

  async readFileText(filePath: string): Promise<FilePreview> {
    if (isTauri()) return invokeTauri<FilePreview>('read_file_text', { filePath });
    const f = getDemoStore().files[filePath];
    if (f) return f;
    return {
      path: filePath,
      name: filePath.split('/').pop() || '未命名文件',
      ext: 'md',
      size: 128,
      isText: true,
      content: '已归档至本案目录，后台已完成 Markdown 镜像索引。',
    };
  },

  async renameFile(casePath: string, filePath: string, newName: string): Promise<string> {
    if (isTauri()) {
      return resolveFileConflict(newName, replace => invokeTauri<string>('rename_case_file', { casePath, filePath, newName, replace }));
    }
    const store = getDemoStore();
    const tree = store.trees[casePath] || [];
    const node = findDemoNode(tree, filePath);
    if (!node) throw new Error('未找到文件');
    newName = demoName(newName);
    const dir = filePath.slice(0, filePath.lastIndexOf('/'));
    const nextPath = `${dir}/${newName}`;
    if (nextPath !== filePath && findDemoNode(tree, nextPath)) throw new Error('同名文件已存在');
    node.name = newName;
    relocateDemoNode(store, node, casePath, nextPath);
    persistDemoStore();
    return nextPath;
  },

  async moveFile(
    casePath: string,
    filePath: string,
    targetDir: string
  ): Promise<string> {
    if (isTauri()) {
      const name = filePath.slice(filePath.lastIndexOf('/') + 1);
      return resolveFileConflict(name, replace => invokeTauri<string>('move_case_file', {
        casePath, filePath, targetDir, replace,
      }));
    }
    const store = getDemoStore();
    const tree = store.trees[casePath] || [];
    const moving = findDemoNode(tree, filePath);
    if (!moving) throw new Error('未找到源文件');
    if (targetDir === filePath || targetDir.startsWith(filePath + '/')) throw new Error('不能移入自身目录');
    const folder = findDemoNode(tree, targetDir);
    const target = targetDir === casePath ? tree : folder?.kind === 'folder' ? folder.children : null;
    if (!target) throw new Error('未找到目标文件夹');
    const nextPath = targetDir + '/' + moving.name;
    if (nextPath === filePath) return nextPath;
    if (findDemoNode(tree, nextPath)) throw new Error('目标目录中已存在同名文件');
    const parent = filePath.slice(0, filePath.lastIndexOf('/'));
    const siblings = parent === casePath ? tree : findDemoNode(tree, parent)?.children;
    if (!siblings?.includes(moving)) throw new Error('未找到原目录');
    siblings.splice(siblings.indexOf(moving), 1);
    relocateDemoNode(store, moving, casePath, nextPath);
    target.push(moving);
    persistDemoStore();
    return nextPath;
  },

  async createCaseFolder(
    casePath: string,
    parentRelPath: string | null,
    folderName: string
  ): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('create_case_folder', {
        casePath,
        parentRelPath,
        folderName,
      });
    }
    const store = getDemoStore();
    const tree = store.trees[casePath];
    if (!tree) throw new Error('未找到案件');
    const parent = parentRelPath ? findDemoNode(tree, casePath + '/' + parentRelPath) : null;
    if (parentRelPath && parent?.kind !== 'folder') throw new Error('未找到目标文件夹');
    const name = demoName(folderName);
    const rel = parentRelPath ? parentRelPath + '/' + name : name;
    const siblings = parent?.children ?? tree;
    if (siblings.some(n => sameName(n.name, name))) throw new Error('同名文件或文件夹已存在');
    const folder = demoFolder(casePath,rel,name);
    siblings.push(folder);
    persistDemoStore();
    return folder.path;
  },

  async trashCase(
    rootDir: string,
    casePath: string,
    deleteLocal: boolean
  ): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('trash_case', {
        rootDir,
        casePath,
        deleteLocal,
      });
    }
    const store = getDemoStore();
    store.cases = store.cases.filter((c) => c.path !== casePath);
    delete store.trees[casePath];
    persistDemoStore();
    return deleteLocal ? 'trash' : 'hidden';
  },

  async trashCaseItem(casePath: string, itemPath: string): Promise<void> {
    if (isTauri()) {
      return invokeTauri<void>('trash_case_item', { casePath, itemPath });
    }
    const store = getDemoStore();
    const existing = findDemoNode(store.trees[casePath] ?? [], itemPath);
    if (!existing) throw new Error('未找到文件');
    const remove = (list: TreeNode[]): TreeNode[] =>
      list.filter((n) => {
        if (n.path === itemPath) {
          return false;
        }
        n.children = remove(n.children);
        return true;
      });
    store.trees[casePath] = remove(store.trees[casePath] || []);
    delete store.files[itemPath];
    persistDemoStore();
  },

  async updateCaseMetadata(req: {
    sharedPatch?: Partial<SharedMetadata>;
    casePath: string;
    stage: string;
    role: string;
    caseNumber: string;
    ourParty: string;
    opposingParty: string;
    claimAmount: string;
    causeOfAction?: string;
    court?: string;
    coreIssues?: string;
    nextMilestone?: string;
  }): Promise<CaseSummary> {
    if (isTauri()) {
      return invokeTauri<CaseSummary>('update_case_metadata', {
        req: {
          ...req,
          causeOfAction: req.causeOfAction || '',
          court: req.court || '',
          coreIssues: req.coreIssues || '',
          nextMilestone: req.nextMilestone || '',
        },
      });
    }
    const store = getDemoStore();
    const found = store.cases.find((c) => c.path === req.casePath);
    if (!found) throw new Error('未找到案件');
    if (req.sharedPatch) {
      if (Object.keys(req.sharedPatch).length) {
        Object.assign(found, req.sharedPatch);
        persistDemoStore();
      }
      return { ...found };
    }
    found.stage = req.stage;
    found.role = req.role;
    found.caseNumber = req.caseNumber;
    found.ourParty = req.ourParty;
    found.opposingParty = req.opposingParty;
    found.claimAmount = req.claimAmount;
    found.causeOfAction = req.causeOfAction || '';
    found.court = req.court || '';
    found.coreIssues = req.coreIssues || '';
    found.nextMilestone = req.nextMilestone || '';
    persistDemoStore();
    return { ...found };
  },

  async extractCaseProfileAi(
    caseId: string,
    casePath: string,
    scope?: { secondary: boolean; stage: string; boundFolderRel?: string }
  ): Promise<ExtractedProfile> {
    if (isTauri()) {
      return invokeTauri<ExtractedProfile>('extract_case_profile_ai', {
        caseId, casePath, scope,
      });
    }
    const c = getDemoStore().cases.find(x => x.path === casePath && x.id === caseId);
    if (!c) throw new Error('未找到案件');
    const fields = {
      court: scope?.secondary ? '示例' + scope.stage + '法院' : c.court || '上海市徐汇区人民法院',
      coreIssues: '货物验收是否合格、逾期违约金日万分之五是否过高',
      nextMilestone: scope?.secondary ? '' : c.nextMilestone || '2026-12-13 09:30 一审开庭',
    };
    return {
      summary: scope?.secondary ? c : { ...c, ...fields, causeOfAction: c.causeOfAction || '买卖合同纠纷' },
      secondary: scope?.secondary ? fields : null,
    };
  },

  async openWithSystemApp(path: string): Promise<void> {
    if (isTauri()) return invokeTauri<void>('open_with_system_app', { path });
  },

  async openDocumentPopoutWindow(req: {
    caseId: string;
    filePath: string;
    fileName: string;
    relPath: string;
    readonly: boolean;
  }): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('open_document_popout_window', req);
    }
    const qs = new URLSearchParams({
      popout: '1',
      caseId: req.caseId,
      filePath: req.filePath,
      fileName: req.fileName,
      relPath: req.relPath,
      readonly: req.readonly ? '1' : '0',
    });
    window.open(`/?${qs.toString()}`, '_blank', 'width=840,height=900');
    return 'browser-popout';
  },

  async setWindowAlwaysOnTop(onTop: boolean): Promise<void> {
    if (isTauri()) {
      return invokeTauri<void>('set_window_always_on_top', { onTop });
    }
  },

  async revealInFinder(path: string): Promise<void> {
    if (isTauri()) return invokeTauri<void>('reveal_in_finder', { path });
  },

  async saveCaseUiState(caseId: string, state: CaseUiState): Promise<void> {
    const json = JSON.stringify(state);
    if (isTauri()) {
      return invokeTauri<void>('save_case_ui_state', { caseId, stateJson: json });
    }
    localStorage.setItem(`clearfolio_state_${caseId}`, json);
  },

  async loadCaseUiState(caseId: string): Promise<CaseUiState | null> {
    if (isTauri()) {
      const raw = await invokeTauri<string | null>('load_case_ui_state', { caseId });
      return readView(raw);
    }
    return readView(localStorage.getItem(`clearfolio_state_${caseId}`));
  },

  /** Demo helper to add an ingested file into a case folder in browser preview */
  addDemoFile(casePath: string, folderRel: string, filename: string, content: string): TreeNode {
    const store = getDemoStore();
    const tree = store.trees[casePath];
    if (!tree) throw new Error('未找到案件');
    const { siblings, prefix } = ensureFolders(tree, casePath, folderRel);
    filename = availableName(siblings, demoName(filename));
    const relPath = prefix + filename;
    const fullPath = `${casePath}/${relPath}`;
    const node: TreeNode = {
      id: relPath,
      name: filename,
      path: fullPath,
      relPath,
      kind: 'file',
      readonly: false,
      ext: filename.split('.').pop()?.toLowerCase() || 'pdf',
      size: content.length * 2,
      children: [],
    };
    siblings.push(node);
    store.files[fullPath] = {
      path: fullPath,
      name: filename,
      ext: node.ext,
      size: node.size,
      isText: true,
      content,
    };
    const c = store.cases.find((x) => x.path === casePath);
    if (c) c.fileCount += 1;
    persistDemoStore();
    return node;
  },

  async pickIncomingFiles(): Promise<string[]> {
    if (!isTauri()) return [];
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: false,
      multiple: true,
      title: '选择要收取的案件材料',
    });
    if (Array.isArray(selected)) return selected;
    if (typeof selected === 'string') return [selected];
    return [];
  },

  async pickIncomingFolder(): Promise<string | null> {
    if (!isTauri()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: true,
      multiple: false,
      title: '选择要导入的本地案件文件夹',
    });
    return typeof selected === 'string' ? selected : null;
  },

  async inspectDroppedPaths(paths: string[]): Promise<DroppedPathInfo[]> {
    if (isTauri()) {
      return invokeTauri<DroppedPathInfo[]>('inspect_dropped_paths', { paths });
    }
    return paths.map((p) => {
      const name = p.split('/').pop() || p;
      const isDir = !name.includes('.');
      return { path: p, name, isDir, itemCount: isDir ? 6 : 1 };
    });
  },

  async linkCaseFolder(rootDir: string, folder: string, sourcePaths: string[]): Promise<CaseSummary> {
    if (isTauri()) return invokeTauri<CaseSummary>('link_case_folder', { rootDir, folder, sourcePaths });
    // Browser previews use only the fictional in-memory case store.
    const store = getDemoStore();
    const path = folder.replace(/\/+$/, '');
    if (!path || path === rootDir) throw new Error('请选择单个案件文件夹');
    let linked = store.cases.find(c => c.path === path);
    if (!linked) {
      linked = {
        id: 'demo-case-' + crypto.randomUUID(), path, name: path.split('/').at(-1)!,
        stage: '一审', role: '我方为原告', caseNumber: '', ourParty: '',
        opposingParty: '', claimAmount: '', fileCount: 0,
      };
      store.cases.unshift(linked);
      store.trees[path] = [];
      persistDemoStore();
    }
    if (sourcePaths.length) await backend.importIntoExistingCase(sourcePaths, path, null);
    return linked;
  },

  async importIntoExistingCase(
    sourcePaths: string[],
    targetCasePath: string,
    targetSubRel: string | null
  ): Promise<number> {
    if (isTauri()) {
      return invokeTauri<number>('import_into_existing_case', {
        sourcePaths,
        targetCasePath,
        targetSubRel,
      });
    }
    for (const sp of sourcePaths) {
      const name = sp.split('/').pop() || '导入文件.pdf';
      backend.addDemoFile(
        targetCasePath,
        targetSubRel || '',
        name,
        `【已导入至当前案件】\n\n来源：${sp}`
      );
    }
    return sourcePaths.length;
  },

  async importIntoTempArea(
    rootDir: string,
    sourcePaths: string[]
  ): Promise<TempFileEntry[]> {
    if (isTauri()) {
      return invokeTauri<TempFileEntry[]>('import_into_temp_area', {
        rootDir,
        sourcePaths,
      });
    }
    return sourcePaths.map((p, i) => ({
      id: `tmp-${Date.now()}-${i}`,
      filename: p.split('/').pop() || '暂存项',
      path: p,
      addedAt: '刚刚',
    }));
  },

  async analyzeIncomingFiles(
    rootDir: string,
    filePaths: string[]
  ): Promise<InboxItem[]> {
    if (isTauri()) {
      const res = await invokeTauri<
        {
          sourcePath: string;
          filename: string;
          sizeLabel: string;
          status: 'matched' | 'unknown';
          reason: string;
          suggestedCaseId?: string;
          suggestedCaseName?: string;
          suggestedFolderRel?: string;
        }[]
      >('analyze_incoming_files', { rootDir, filePaths });
      return res.map((r, i) => ({
        id: `in-${Date.now()}-${i}`,
        ...r,
      }));
    }
    return [];
  },

  async ingestFileToCase(
    sourcePath: string,
    targetCasePath: string,
    targetFolderRel: string
  ): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('ingest_file_to_case', {
        sourcePath,
        targetCasePath,
        targetFolderRel,
      });
    }
    return `${targetCasePath}/${targetFolderRel}/${sourcePath.split('/').pop()}`;
  },

  async ingestFileToTemp(
    rootDir: string,
    sourcePath: string
  ): Promise<TempFileEntry> {
    if (isTauri()) {
      return invokeTauri<TempFileEntry>('ingest_file_to_temp', {
        rootDir,
        sourcePath,
      });
    }
    return {
      id: `tmp-${Date.now()}`,
      filename: sourcePath.split('/').pop() || '未命名文件',
      addedAt: '刚刚',
    };
  },

  async listTempFiles(rootDir: string): Promise<TempFileEntry[]> {
    if (isTauri()) {
      return invokeTauri<TempFileEntry[]>('list_temp_files', { rootDir });
    }
    return [
      {
        id: 'tmp-1',
        filename: '客户口头背景说明录音转文字.txt',
        addedAt: '昨天 17:40',
      },
    ];
  },

  async cachedCaseSummary(caseId: string) {
    return isTauri() ? invokeTauri<KnowledgeSummary | null>('get_case_knowledge_summary', { caseId }) : null;
  },

  async syncCaseMarkdownIndex(
    caseId: string,
    casePath: string
  ): Promise<KnowledgeSummary> {
    if (isTauri()) {
      return invokeTauri<KnowledgeSummary>('sync_case_markdown_index', {
        caseId,
        casePath,
      });
    }
    const store = getDemoStore();
    const caseFiles = Object.values(store.files).filter((f) =>
      f.path.startsWith(casePath)
    );
    return {
      caseId,
      indexedCount: caseFiles.length,
      pendingOcrCount: 0,
      linkCount: 2,
      links: [
        {
          id: 'demo-lk-1',
          title: '「违约金」跨文档关联',
          detail: '采购框架协议及补充条款.pdf ↔ 民事起诉状（定稿提交版）.docx',
          sourceRelPath: '3.我方证据/0.原始材料/采购框架协议及补充条款.pdf',
          targetRelPath: '1.我方诉辩文件/民事起诉状（定稿提交版）.docx',
          paraIndex: 4,
        },
        {
          id: 'demo-lk-2',
          title: '「质量异议 / 签收」跨文档关联',
          detail: '采购框架协议及补充条款.pdf ↔ 2026-08-15 货物签收确认单.pdf',
          sourceRelPath: '3.我方证据/0.原始材料/采购框架协议及补充条款.pdf',
          targetRelPath: '3.我方证据/0.原始材料/2026-08-15 货物签收确认单.pdf',
          paraIndex: 3,
        },
      ],
      updatedAt: new Date().toTimeString().slice(0, 8),
    };
  },

  async runLocalOcrQueue(
    caseId: string,
    casePath: string,
    mode: 'pending' | 'retry_failed' | 'retry_empty' | 'retry_attention' = 'pending',
    targetRelPaths?: string[]
  ): Promise<KnowledgeSummary> {
    if (isTauri()) {
      return invokeTauri<KnowledgeSummary>('run_local_ocr_queue', {
        caseId,
        casePath,
        mode,
        targetRelPaths: targetRelPaths && targetRelPaths.length > 0 ? targetRelPaths : null,
      });
    }
    const base = await backend.syncCaseMarkdownIndex(caseId, casePath);
    return {
      ...base,
      lastOcrRun: {
        mode,
        outcome: 'noop',
        targetedCount: 0,
        succeededCount: 0,
        reusedCount: 0,
        emptyCount: 0,
        failedCount: 0,
        cancelledCount: 0,
        skippedChangedCount: 0,
        remainingPendingCount: base.pendingOcrCount,
        cancelled: false,
        reason: '当前没有需要本次处理的待识别项',
        finishedAt: new Date().toTimeString().slice(0, 8),
      },
    };
  },

  async setOcrIssueIgnored(
    caseId: string,
    casePath: string,
    relPath: string,
    ignored: boolean,
    note?: string
  ): Promise<KnowledgeSummary> {
    if (isTauri()) {
      return invokeTauri<KnowledgeSummary>('set_ocr_issue_ignored', {
        caseId,
        casePath,
        relPath,
        ignored,
        note: note ?? null,
      });
    }
    return backend.syncCaseMarkdownIndex(caseId, casePath);
  },

  async cancelLocalOcrQueue(): Promise<boolean> {
    if (isTauri()) {
      return invokeTauri<boolean>('cancel_local_ocr_queue');
    }
    return true;
  },

  async searchCaseKnowledge(
    caseId: string,
    casePath: string,
    query: string
  ): Promise<KnowledgeSearchHit[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    if (isTauri()) {
      return invokeTauri<KnowledgeSearchHit[]>('search_case_knowledge', {
        caseId,
        query,
      });
    }
    return demoSearch(caseId, casePath, query);
  },

  async getOfficeRenderEngineStatus(): Promise<{
    activeEngine: string;
    label: string;
    detail: string;
  }> {
    if (isTauri()) {
      return invokeTauri('get_office_render_engine_status');
    }
    return {
      activeEngine: 'libreoffice',
      label: 'LibreOffice 本机无头 1:1 引擎',
      detail: '自适应渲染链：LibreOffice → Microsoft Word → 内置预览',
    };
  },

  async readFileBinaryDataUrl(filePath: string): Promise<BinaryPreviewData | null> {
    if (!isTauri()) return null;
    return invokeTauri<BinaryPreviewData>('read_file_binary_data_url', {
      filePath,
    });
  },

  async annotationSnapshot(caseId: string) {
    return isTauri()
      ? invokeTauri<string | null>('load_case_annotations', { caseId })
      : localStorage.getItem(`clearfolio_annos_${caseId}`);
  },

  async loadCaseAnnotations(caseId: string): Promise<AnnotationItem[]> {
    return readAnnotations(await backend.annotationSnapshot(caseId));
  },

  async updateAnnotations(caseId: string, change: (items: AnnotationItem[]) => AnnotationItem[]) {
    const commit = async () => {
      for (let attempt = 0; attempt < 8; attempt++) {
        const previousJson = await backend.annotationSnapshot(caseId);
        const current = readAnnotations(previousJson);
        const next = change(current);
        if (next === current) return next;
        const annotationsJson = JSON.stringify(next);
        if (annotationsJson === previousJson) return next;
        if (isTauri()) {
          if (!await invokeTauri<boolean>('save_case_annotations', { caseId, previousJson, annotationsJson })) continue;
        } else {
          const key = `clearfolio_annos_${caseId}`;
          if (localStorage.getItem(key) !== previousJson) continue;
          localStorage.setItem(key, annotationsJson);
        }
        return next;
      }
      throw new Error('其他窗口正在连续更新批注，请重试');
    };
    return navigator.locks ? navigator.locks.request('folion-annotations-' + caseId, commit) : commit();
  },

  async getOcrRuntimeStatus(): Promise<{
    available: boolean;
    pythonPath: string;
    scriptPath: string;
  }> {
    if (isTauri()) {
      return invokeTauri<{
        available: boolean;
        pythonPath: string;
        scriptPath: string;
      }>('get_ocr_runtime_status');
    }
    return {
      available: true,
      pythonPath: '~/.local/paddleocr-venv/bin/python',
      scriptPath: 'local_ocr.py',
    };
  },

  async getAgentCapabilities(): Promise<AgentCapabilities> {
    if (isTauri()) {
      return invokeTauri<AgentCapabilities>('get_agent_capabilities');
    }
    return {
      fullAgentAvailable: true,
      mcpServers: ['yuandian-law', 'yuandian-case', 'pkulaw-search', 'magpie-memory'],
      mcpConfigPath: '~/.pi/agent/mcp.json',
      skills: ['contract-review', 'case-retrieval', 'document-revision-redline', 'hearing-prep'],
      skillsDir: '~/.agents/skills',
    };
  },

  async listMcpServers(): Promise<McpServerConfig[]> {
    if (isTauri()) return invokeTauri<McpServerConfig[]>('list_mcp_servers');
    return [];
  },

  async saveMcpServer(server: McpServerConfig): Promise<McpServerConfig[]> {
    if (isTauri()) return invokeTauri<McpServerConfig[]>('save_mcp_server', { server });
    return [server];
  },

  async deleteMcpServer(id: string): Promise<McpServerConfig[]> {
    if (isTauri()) return invokeTauri<McpServerConfig[]>('delete_mcp_server', { id });
    return [];
  },

  async importSystemMcpServers(): Promise<McpServerConfig[]> {
    if (isTauri()) return invokeTauri<McpServerConfig[]>('import_system_mcp_servers');
    return [];
  },

  async testMcpServer(server: McpServerConfig): Promise<AiTestResult> {
    if (isTauri()) return invokeTauri<AiTestResult>('test_mcp_server', { server });
    return { ok: true, message: '演示环境连通正常', latencyMs: 42 };
  },

  async listSkills(): Promise<SkillItem[]> {
    if (isTauri()) return invokeTauri<SkillItem[]>('list_skills');
    return [];
  },

  async saveCustomSkill(req: {
    id?: string;
    name: string;
    description: string;
    content: string;
    enabled: boolean;
  }): Promise<SkillItem[]> {
    if (isTauri()) return invokeTauri<SkillItem[]>('save_custom_skill', { req });
    return [];
  },

  async importSkillFromPath(sourcePath: string): Promise<SkillItem[]> {
    if (isTauri()) return invokeTauri<SkillItem[]>('import_skill_from_path', { sourcePath });
    return [];
  },

  async toggleSkillEnabled(id: string, enabled: boolean): Promise<SkillItem[]> {
    if (isTauri()) return invokeTauri<SkillItem[]>('toggle_skill_enabled', { id, enabled });
    return [];
  },

  async deleteSkill(id: string): Promise<SkillItem[]> {
    if (isTauri()) return invokeTauri<SkillItem[]>('delete_skill', { id });
    return [];
  },

  async scanLocalAgentConfigs(): Promise<LocalAgentScanResult> {
    if (isTauri()) {
      return invokeTauri<LocalAgentScanResult>('scan_local_agent_configs');
    }
    return { discoveredSources: [], mcps: [], skills: [] };
  },

  async migrateSelectedAgentItems(
    mcps: McpServerConfig[],
    skillPaths: string[]
  ): Promise<MigrationSummary> {
    if (isTauri()) {
      return invokeTauri<MigrationSummary>('migrate_selected_agent_items', {
        mcps,
        skillPaths,
      });
    }
    return { importedMcps: mcps.length, importedSkills: skillPaths.length };
  },

  async pickSkillPath(directory: boolean): Promise<string | null> {
    if (!isTauri()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory,
      multiple: false,
      title: directory ? '选择包含 SKILL.md 的技能文件夹' : '选择 .md 技能文件',
      filters: directory ? undefined : [{ name: 'Markdown 技能', extensions: ['md'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async getPiRuntimeStatus(): Promise<PiRuntimeStatus> {
    if (isTauri()) {
      return invokeTauri<PiRuntimeStatus>('get_pi_runtime_status');
    }
    return {
      available: true,
      binaryPath: '~/.pi/agent/bin/pi',
      sandboxMode: '独立临时工作目录 · 禁止直访案卷原件',
    };
  },

  async testAiConnection(config: WorkspaceConfig): Promise<AiTestResult> {
    if (isTauri()) {
      return invokeTauri<AiTestResult>('test_ai_connection', { config });
    }
    return {
      ok: true,
      message: `演示环境连通正常（${config.aiEngine === 'api' ? config.aiModel : config.aiEngine}）`,
      latencyMs: 120,
    };
  },

  async listAiModels(config: WorkspaceConfig): Promise<AiModelListResult> {
    if (isTauri()) {
      return invokeTauri<AiModelListResult>('list_ai_models', { config });
    }
    return {
      ok: false,
      source: 'error',
      models: [],
      message: '浏览器预览模式暂不联网拉取模型列表',
    };
  },

  async clearRenderCache(): Promise<number> {
    if (isTauri()) {
      return invokeTauri<number>('clear_render_cache');
    }
    return 0;
  },

  async runPiQuery(req: {
    selfCaseNumbers?: string[];
    caseId: string;
    casePath: string;
    query: string;
    contextPrefix?: string;
    scope: 'doc' | 'case' | 'hearing_fast';
    activeRelPath: string | null;
    mentionedRelPaths?: string[];
    allowPiCli: boolean;
    readOnlyAnalysis?: boolean;
    priorTurns?: string[];
    streamId?: string;
    onDelta?: (text: string) => void;
  }): Promise<Omit<PiEntry, 'id' | 'query'>> {
    if (isTauri()) {
      const readOnly = req.readOnlyAnalysis ?? false;
      // Each IPC channel is owned by exactly one invocation and webview.
      const channel = req.onDelta && req.streamId
        ? new (await import('@tauri-apps/api/core')).Channel<string>(req.onDelta)
        : null;
      const query = () => invokeTauri<{
        trace: string;
        verifiedText: string;
        cites: { label: string; relPath: string; paraIndex: number; page?: number }[];
        unverifiedHint?: string;
        engine?: string;
        needsConfig?: boolean;
        generatedFile?: GeneratedDocFile;
      }>('run_pi_query', {
        onDelta: channel,
        req: {
          caseId: req.caseId,
          casePath: req.casePath,
          query: req.query,
          contextPrefix: req.contextPrefix ?? '',
          scope: req.scope,
          activeRelPath: req.activeRelPath,
          mentionedRelPaths: req.mentionedRelPaths || [],
          allowPiCli: req.allowPiCli,
          readOnlyAnalysis: readOnly,
          selfCaseNumbers: req.selfCaseNumbers ?? [],
          priorTurns: req.priorTurns || [],
          streamId: req.streamId,
        },
      });
      try {
        return await query();
      } finally {
        if (channel) channel.onmessage = () => {};
      }
    }
    // The preview has no model. Never substitute a different case's
    // canned answer or invent an original when no source was found.
    const query = req.query.split('\n').at(-1)?.trim() || '';
    const hits = demoSearch(req.caseId, req.casePath, query.includes('时间线') ? '2026' : query,
      req.scope === 'doc' ? req.activeRelPath : undefined);
    const cites = hits.slice(0, 3).map(h => ({
      label: h.fileName + ' · ' + (h.page ? '第' + h.page + '页' : '第' + (h.paraIndex + 1) + '段'),
      relPath: h.relPath, paraIndex: h.paraIndex, page: h.page,
    }));
    return {
      trace: '本地演示检索 · 命中 ' + hits.length + ' 处原文',
      verifiedText: hits.length ? cites.map((c,i) => '《' + c.label + '》' + hits[i].snippet).join('；')
        : '未找到匹配的原文，请调整关键词或核对文件范围。',
      cites,
      unverifiedHint: '仅展示演示材料的检索结果，未调用模型。',
    };
  },

  async saveAiSessions(caseId: string, sessions: AiSession[]): Promise<void> {
    const json = JSON.stringify(sessions);
    if (isTauri()) {
      return invokeTauri<void>('save_pi_history', { caseId, historyJson: json });
    }
    localStorage.setItem(`clearfolio_pi_${caseId}`, json);
  },

  async loadAiSessions(caseId: string): Promise<AiSession[]> {
    const raw = isTauri()
      ? await invokeTauri<string | null>('load_pi_history', { caseId })
      : localStorage.getItem(`clearfolio_pi_${caseId}`);
    if (!raw || !raw.trim()) return [];
    return parseAndValidateAiSessions(raw);
  },

  async readDocxForRedline(
    filePath: string
  ): Promise<{ index: number; text: string; sourceVersion?: string }[]> {
    if (isTauri()) {
      return invokeTauri<{ index: number; text: string; sourceVersion: string }[]>(
        'read_docx_for_redline',
        { filePath }
      );
    }
    const f = await backend.readFileText(filePath);
    return f.content
      .split(/\n{2,}/)
      .filter(Boolean)
      .map((text, index) => ({ index, text }));
  },

  async applyDocxRedlineEdits(
    filePath: string,
    edits: { index: number; newText: string }[],
    _caseId?: string,
    sourceVersion?: string
  ) {
    if (isTauri()) {
      if (!sourceVersion) throw new Error('缺少 Word 版本信息，请重新打开文件后修订');
      return invokeTauri<{ changedCount: number; savedPath: string; fileIdentity?: string; author: string }>('apply_docx_redline_edits', {
        filePath,
        edits,
        sourceVersion,
      });
    }
    throw new Error('请在桌面端保存 Word 真修订');
  },

  async pickDocxTemplate(): Promise<string | null> {
    if (!isTauri()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: false,
      multiple: false,
      title: '选择默认 Word 文书模板 (.docx)',
      filters: [{ name: 'Word 文档', extensions: ['docx'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async exportWordDraftToCase(
    casePath: string,
    title: string,
    content: string,
    opts?: {
      selfCaseNumbers?: string[];
      allowFormFields?: boolean;
      referenceDocx?: string;
      docStyle?: 'standard' | 'client_interview' | 'timeline';
      targetRelDir?: string;
      embeddedImages?: {
        caption?: string;
        pngBase64: string;
        widthPx?: number;
        heightPx?: number;
      }[];
      timelineEvents?: DeliverableTimelineItem[];
    }
  ): Promise<GeneratedDocFile> {
    // Review the actual payload for every caller, including AI cards.
    // Snapshot arrays before the asynchronous dispatch, preserving field boundaries.
    opts = opts && { ...opts, timelineEvents: opts.timelineEvents?.map(e=>({...e})),
      embeddedImages: opts.embeddedImages?.map(i=>({...i})) };
    // The Word table must show the dates the interface checked (ADR-005).
    // Python renders rows marked dateChecked without parsing them again.
    if (opts?.docStyle === 'timeline') opts = { ...opts, timelineEvents: timelineExportRows(opts.timelineEvents, content) };
    const events = opts?.timelineEvents ?? [];
    requireExportReview(runOpinionReview([
      title, content, ...(opts?.embeddedImages ?? []).map(i => i.caption),
      ...events.flatMap(e => [e.date, e.title, e.detail, e.party]),
    ], {
      selfCaseNumbers: opts?.selfCaseNumbers ?? [],
      allowFormFields: opts?.allowFormFields,
      sourceNames: events.flatMap(e => [e.sourceFile, e.relPath?.split('/').pop()])
        .filter((v): v is string => !!v),
    }));
    if (isTauri()) {
      return invokeTauri<GeneratedDocFile>('export_word_draft_to_case', {
        casePath,
        title,
        content,
        referenceDocx: opts?.referenceDocx ?? null,
        docStyle: opts?.docStyle ?? null,
        embeddedImages: opts?.embeddedImages ?? null,
        targetRelDir: opts?.targetRelDir ?? null,
        timelineEvents: opts?.timelineEvents ?? null,
        selfCaseNumbers: opts?.selfCaseNumbers ?? [],
      });
    }
    const targetDir = opts?.targetRelDir?.trim() || '1.我方诉辩文件';
    const filename = title.replace(/[\\/:*?"<>|]/g, '') + '_工作稿.docx';
    const added = backend.addDemoFile(casePath, targetDir, filename, content);
    return { path: added.path, name: added.name, relPath: added.relPath };
  },

  async saveDraftToCase(
    casePath: string,
    title: string,
    content: string
  ): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('save_draft_to_case', {
        casePath,
        title,
        content,
      });
    }
    const filename = `${title.slice(0, 24)}_工作稿.md`;
    const added = backend.addDemoFile(casePath, '1.我方诉辩文件', filename, content);
    return added.path;
  },

  // ========== Self-Contained Offline Courtroom ASR & Voiceprint ==========
  async getHearingAlertModelStatus(): Promise<HearingAlertModelStatus> {
    if (!isTauri()) throw new Error('请在桌面端查看本机提醒模型状态');
    return invokeTauri<HearingAlertModelStatus>('hearing_alert_model_status');
  },

  async downloadHearingAlertModel(): Promise<void> {
    if (!isTauri()) throw new Error('请在桌面端下载本机提醒模型');
    return invokeTauri<void>('download_hearing_alert_model');
  },

  async getHearingEngineStatus(): Promise<HearingEngineStatus> {
    if (isTauri()) {
      return invokeTauri<HearingEngineStatus>('get_hearing_engine_status');
    }
    return {
      asrBinaryReady: false,
      asrBinaryPath: '',
      models: [
        {
          id: 'small-q5_1',
          label: '标准中文版（推荐）',
          filename: 'ggml-small-q5_1.bin',
          sizeMb: 190,
          description: '速度极快、准确率均衡，适合模拟庭审与实时谈话转写（约 190 MB）',
          downloaded: false,
          fileSizeMb: 0,
        },
        {
          id: 'medium-q5_0',
          label: '高精度中文版',
          filename: 'ggml-medium-q5_0.bin',
          sizeMb: 539,
          description: '专业法律术语与多口音识别率更高，适合复杂庭审与长录音（约 539 MB）',
          downloaded: false,
          fileSizeMb: 0,
        },
      ],
      activeModelId: null,
      voiceprintRegistered: false,
      voiceprintLabel: '我方代理人',
    };
  },

  async downloadAsrModel(modelId: string): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('download_asr_model', { modelId });
    }
    throw new Error('请在 macOS 桌面端应用中下载离线中文语音模型');
  },

  async deleteAsrModel(modelId: string): Promise<void> {
    if (isTauri()) {
      return invokeTauri<void>('delete_asr_model', { modelId });
    }
  },

  async registerMyVoiceprint(wavBase64: string, speakerLabel: string): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('register_my_voiceprint', { wavBase64, speakerLabel });
    }
    return '已在演示模式模拟录入我方声纹';
  },

  async recordMyVoiceprintNative(
    speakerLabel: string,
    durationSecs = 6
  ): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('record_my_voiceprint_native', {
        speakerLabel,
        durationSecs,
      });
    }
    return '已在演示模式模拟录入我方声纹';
  },

  async testHearingReadback(inputDevice:string|undefined, farField:boolean): Promise<string> {
    if (!isTauri()) throw new Error('请在桌面端试读');
    return invokeTauri<string>('test_hearing_readback',{inputDevice,farField});
  },

  async testHearingMic(inputDevice?: string): Promise<string> {
    if (!isTauri()) throw new Error('请在桌面端试音');
    return invokeTauri<string>('test_hearing_mic', { inputDevice });
  },

  async cancelHearingMicTest(): Promise<void> {
    if (isTauri()) return invokeTauri<void>('cancel_hearing_mic_test');
  },

  async separateHearingClip(taskId: string, caseId: string, proceedingId: string, sessionId: string, replayId: string): Promise<{text: string; audio: string}[]> {
    if (!isTauri()) throw new Error('仅本机支持重叠语音分离');
    return invokeTauri('separate_hearing_clip', {taskId, caseId, proceedingId, sessionId, replayId});
  },

  async retryHearingClip(taskId: string, caseId: string, proceedingId: string, sessionId: string, replayId: string): Promise<string> {
    if (!isTauri()) throw new Error('仅本机录音中的待核片段可以重新识别');
    return invokeTauri<string>('retry_hearing_clip', {taskId, caseId, proceedingId, sessionId, replayId});
  },

  async replayHearingClip(
    taskId: string, caseId: string, proceedingId: string, sessionId: string, replayId: string
  ): Promise<string> {
    if (!isTauri()) throw new Error('请在桌面端回听');
    return invokeTauri<string>('replay_hearing_clip', { taskId, caseId, proceedingId, sessionId, replayId });
  },

  async prepareHearingMic(): Promise<void> {
    if (isTauri()) return invokeTauri<void>('prepare_hearing_mic');
  },

  async switchHearingToLocal(taskId: string): Promise<void> {
    if (isTauri()) return invokeTauri<void>('switch_hearing_to_local', {taskId});
  },

  async startHearingMicNative(
    sessionId: string,
    opposingParty: string,
    caseName?: string,
    ourParty?: string,
    caseId?: string,
    proceedingId?: string,
    taskId?: string,
    ourRole?: string,
    expectedEngine?: string,
    inputDevice?: string,
    farField?: boolean
  ): Promise<void> {
    if (isTauri()) {
      return invokeTauri<void>('start_hearing_mic_native', {
        expectedEngine,
        inputDevice,
        farField,
        ourRole,
        sessionId,
        opposingParty,
        caseName,
        ourParty,
        caseId,
        proceedingId,
        taskId,
      });
    }
  },

  async stopHearingMicNative(taskId: string): Promise<void> {
    if (isTauri()) {
      return invokeTauri<void>('stop_hearing_mic_native', {taskId});
    }
  },

  async deleteMyVoiceprint(): Promise<void> {
    if (isTauri()) {
      return invokeTauri<void>('delete_my_voiceprint');
    }
  },

  async transcribeHearingChunk(req: {
    sessionId: string;
    wavBase64: string;
    prevSpeakerRole?: string;
    prevText?: string;
    opposingParty?: string;
    ourRole?: string;
  }): Promise<HearingUtteranceResult> {
    if (isTauri()) {
      return invokeTauri<HearingUtteranceResult>('transcribe_hearing_chunk', { req });
    }
    return {
      skipped: true,
      text: '',
      clusterId: '',
      speakerLabel: '',
      speakerRole: 'other',
      matchReason: '',
      time: new Date().toTimeString().slice(0, 8),
      relabelCluster: null,
    };
  },

  async relabelHearingCluster(
    sessionId: string,
    clusterId: string,
    newLabel: string,
    newRole: string
  ): Promise<void> {
    if (isTauri()) {
      return invokeTauri<void>('relabel_hearing_cluster', {
        sessionId,
        clusterId,
        newLabel,
        newRole,
      });
    }
  },

  async pickAudioFile(): Promise<string | null> {
    if (!isTauri()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: false,
      multiple: false,
      title: '选择庭审录音文件进行本机离线转写',
      filters: [{ name: '音频文件', extensions: ['m4a', 'mp3', 'wav', 'aac', 'caf'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async transcribeImportedAudio(
    sessionId: string,
    audioPath: string,
    opposingParty: string,
    ourRole?: string
  ): Promise<HearingUtteranceResult[]> {
    if (isTauri()) {
      return invokeTauri<HearingUtteranceResult[]>('transcribe_imported_audio', {
        sessionId,
        audioPath,
        opposingParty,
        ourRole,
      });
    }
    return [];
  },

  async scanCaseDuplicates(casePath: string): Promise<DuplicateGroup[]> {
    if (isTauri()) {
      return invokeTauri<DuplicateGroup[]>('scan_case_duplicates', { casePath });
    }
    throw new Error('文件指纹查重仅在桌面端可用');
  },

  async trashDuplicate(casePath: string, selected: string, retained: string, hash: string, sizeBytes: number) {
    if (!isTauri()) throw new Error('请在桌面端查重并核对文件');
    return invokeTauri<void>('trash_duplicate', {
      casePath, selected, retained, hash, sizeBytes,
    });
  },

  async mergeAndBatesPdfs(req: {
    casePath: string;
    files: { path: string; fileName: string; relPath: string; fileRevision?: string }[];
    outputName: string;
    prefix: string;
    startNumber: number;
    position: 'bottom-right' | 'bottom-center';
    stampEnabled: boolean;
  }): Promise<MergeBatesResult> {
    if (isTauri()) {
      return invokeTauri<MergeBatesResult>('merge_and_bates_pdfs', { req });
    }
    throw new Error('合并编页仅在桌面端支持');
  },

  async redactPdfFile(req: {
    casePath: string;
    sourcePath: string;
    redactIdCard: boolean;
    redactBankCard: boolean;
    redactPhone: boolean;
    customTerms: string[];
  }): Promise<RedactPdfResult> {
    if (isTauri()) {
      return invokeTauri<RedactPdfResult>('redact_pdf_file', { req });
    }
    throw new Error('不可逆脱敏仅在桌面端支持');
  },

  async runMineruRefineFile(
    casePath: string,
    relPath: string
  ): Promise<MineruRefineResult> {
    if (isTauri()) {
      return invokeTauri<MineruRefineResult>('run_mineru_refine_file', {
        casePath,
        relPath,
      });
    }
    return {
      ok: false,
      message: '仅桌面端支持本机 MinerU 精修',
      charCount: 0,
      engine: 'demo',
      existingText: '',
      mineruText: '',
    };
  },

  async adoptMineruDraft(casePath: string, relPath: string, reviewVersion: string): Promise<string> {
    if (isTauri()) {
      return invokeTauri<string>('adopt_mineru_draft', { casePath, relPath, reviewVersion });
    }
    return '演示模式';
  },

  async generateEvidenceListDocx(req: {
    sourceVersions?: MergeBatesResult['sourceVersions'];
    casePath: string;
    title: string;
    subtitle: string;
    outputName: string;
    groups: {
      title: string;
      items: { name: string; content: string; purpose: string; pageRange: string }[];
    }[];
  }): Promise<GenerateEvidenceListResult> {
    if (isTauri()) {
      return invokeTauri<GenerateEvidenceListResult>('generate_evidence_list_docx', { req });
    }
    throw new Error('生成标准四列 Word 证据清单仅在桌面端支持');
  },

  async exportEncryptedVaultBackup(
    password: string,
    frontendStateJson: string,
    outputPath?: string
  ): Promise<VaultBackupResult> {
    if (isTauri()) {
      return invokeTauri<VaultBackupResult>('export_encrypted_vault_backup', {
        password,
        frontendStateJson,
        outputPath: outputPath || null,
      });
    }
    throw new Error('加密备份仅在桌面端支持');
  },

  async pickVaultBackupFile(): Promise<string | null> {
    if (!isTauri()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: false,
      multiple: false,
      title: '选择 Folion 加密备份文件 (.cfvault)',
      filters: [{ name: 'Folion 加密备份', extensions: ['cfvault'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async restoreEncryptedVaultBackup(
    password: string,
    backupPath: string
  ): Promise<VaultRestoreResult> {
    if (isTauri()) {
      return invokeTauri<VaultRestoreResult>('restore_encrypted_vault_backup', {
        password,
        backupPath,
      });
    }
    throw new Error('加密恢复仅在桌面端支持');
  },

  async testCloudAsrConnection(req: {
    engine: 'tingwu' | 'xfyun';
    xfyunAppId: string;
    xfyunApiKey: string;
    tingwuAccessKeyId: string;
    tingwuAccessKeySecret: string;
    tingwuAppKey: string;
  }): Promise<CloudAsrTestResult> {
    if (isTauri()) {
      return invokeTauri<CloudAsrTestResult>('test_cloud_asr_connection', { req });
    }
    return { ok: false, message: '仅桌面端支持测试云端转写连通性', latencyMs: 0 };
  },

  async searchAllCasesKnowledge(
    cases: { id: string; name: string }[],
    query: string,
    onCoverage?: (coverage: SearchCoverage) => void
  ): Promise<GlobalSearchHit[]> {
    if (isTauri()) {
      const report = await invokeTauri<SearchCoverage & {hits: GlobalSearchHit[]}>(
        'search_all_cases_report', {cases,query});
      onCoverage?.({missing:report.missing,unreadable:report.unreadable});
      return report.hits;
    }
    const hits: GlobalSearchHit[] = [];
    let missing = 0;
    for (const ref of cases) {
      const owner = getDemoStore().cases.find(c => c.id === ref.id);
      if (!owner) { missing++; continue; }
      const matches = await backend.searchCaseKnowledge(owner.id, owner.path, query);
      for (const hit of matches) {
        hits.push({...hit,caseId:owner.id,caseName:owner.name});
        if (hits.length >= searchLimit) break;
      }
      if (hits.length >= searchLimit) break;
    }
    onCoverage?.({missing,unreadable:0});
    return hits;
  },

  async exportAnnotatedPdf(req: {
    previewDigest?: string;
    casePath: string;
    sourcePath: string;
    annotations: AnnotationItem[];
  }): Promise<ExportAnnotatedPdfResult> {
    if (isTauri()) {
      return invokeTauri<ExportAnnotatedPdfResult>('export_annotated_pdf', { req });
    }
    throw new Error('导出批注版 PDF 仅在桌面端支持');
  },

  async getEnvironmentHealth(): Promise<EnvironmentHealthReport> {
    if (isTauri()) {
      return invokeTauri<EnvironmentHealthReport>('get_environment_health');
    }
    return {
      pymupdfReady: false,
      mineruReady: false,
      paddleocrReady: false,
      opensslReady: false,
    };
  },

  async inspectCaseIdentityAudit(rootDir: string): Promise<CaseIdentityAuditReport> {
    if (isTauri()) {
      return invokeTauri<CaseIdentityAuditReport>('inspect_case_identity_audit', { rootDir });
    }
    return {
      scannedDirCount: 0,
      boundInodeCount: 0,
      conflictCount: 0,
      issues: [],
      bindings: [],
      registryDir: '(仅桌面端可用)',
    };
  },

  async rebindCaseIdentity(
    targetCaseId: string,
    winnerPath: string,
    dryRun: boolean
  ): Promise<CaseIdentityActionResult> {
    if (isTauri()) {
      return invokeTauri<CaseIdentityActionResult>('rebind_case_identity', {
        targetCaseId,
        winnerPath,
        dryRun,
      });
    }
    throw new Error('案件身份映射修复仅在桌面端支持');
  },

  async isolateCaseFolderIdentity(
    folderPath: string,
    dryRun: boolean
  ): Promise<CaseIdentityActionResult> {
    if (isTauri()) {
      return invokeTauri<CaseIdentityActionResult>('isolate_case_folder_identity', {
        folderPath,
        dryRun,
      });
    }
    throw new Error('案件身份解绑仅在桌面端支持');
  },

  async dismissCaseIdentityConflict(targetCaseId: string): Promise<boolean> {
    if (isTauri()) {
      return invokeTauri<boolean>('dismiss_case_identity_conflict', { targetCaseId });
    }
    return false;
  },
};
