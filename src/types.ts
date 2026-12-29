export type AccentKey = 'pine' | 'ink' | 'terra';
export type ThemeMode = 'light' | 'dark';
export type AppMode = 'reading' | 'hearing';
export type AiEngineMode = 'api' | 'pi_cli' | 'offline';
export type AiProviderKey = 'deepseek' | 'openai' | 'anthropic' | 'kimi' | 'ollama' | 'custom';
export type MdStorageMode = 'case_hidden' | 'app_support';
export type HearingAsrEngine = 'local' | 'tingwu' | 'xfyun';

export interface CloudAsrTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
}

export interface AiModelOption {
  id: string;
  label?: string;
  contextTokens?: number | null;
}

export interface AiProviderProfile {
  baseUrl: string;
  apiKey: string;
  model: string;
  cachedModels?: AiModelOption[];
}

export interface AiModelListResult {
  ok: boolean;
  source: 'live' | 'error' | string;
  models: AiModelOption[];
  message: string;
}

export interface WorkspaceConfig {
  rootDir: string;
  initialized: boolean;
  onboardingComplete?: boolean;
  templateFolders: string[];
  accent: AccentKey;
  theme: ThemeMode;
  aiEngine: AiEngineMode;
  aiProvider: AiProviderKey;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
  aiProviderProfiles?: Record<string, AiProviderProfile>;
  aiSystemPrompt: string;
  piProvider: string;
  piModel: string;
  mdStorageMode: MdStorageMode;
  autoSyncMd: boolean;
  autoOcr: boolean;
  autoAnalyzeCase?: boolean;
  redlineAuthor: string;
  defaultWordTemplate: string;
  enableFullAgent: boolean;
  contextBudgetChars: number;
  hearingAsrEngine?: HearingAsrEngine;
  xfyunAppId?: string;
  xfyunApiKey?: string;
  tingwuAccessKeyId?: string;
  tingwuAccessKeySecret?: string;
  tingwuAppKey?: string;
}

export interface AgentCapabilities {
  fullAgentAvailable: boolean;
  mcpServers: string[];
  mcpConfigPath: string;
  skills: string[];
  skillsDir: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  enabled: boolean;
  url: string;
  apiKey: string;
  command: string;
  args: string[];
  envText: string;
  description: string;
}

export interface SkillItem {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  path: string;
}

export interface DiscoveredMcpItem {
  key: string;
  source: string;
  name: string;
  transport: 'http' | 'stdio';
  endpointPreview: string;
  alreadyImported: boolean;
  config: McpServerConfig;
}

export interface DiscoveredSkillItem {
  key: string;
  source: string;
  name: string;
  description: string;
  sourcePath: string;
  alreadyImported: boolean;
}

export interface LocalAgentScanResult {
  discoveredSources: string[];
  mcps: DiscoveredMcpItem[];
  skills: DiscoveredSkillItem[];
}

export interface MigrationSummary {
  importedMcps: number;
  importedSkills: number;
}

export interface AiTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
}

export interface CaseSummary {
  id: string;
  name: string;
  path: string;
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
  fileCount: number;
}

export interface TreeNode {
  fileIdentity?: string;
  id: string;
  name: string;
  path: string;
  relPath: string;
  kind: 'folder' | 'file';
  readonly: boolean;
  ext: string;
  size: number;
  modifiedMs?: number;
  fileRevision?: string;
  children: TreeNode[];
}

export interface FilePreview {
  path: string;
  name: string;
  ext: string;
  size: number;
  isText: boolean;
  hasNativePreview?: boolean;
  content: string;
}

export interface BinaryPreviewData {
  previewDigest?: string;
  path: string;
  mime: string;
  dataUrl: string;
}

export interface PiRuntimeStatus {
  available: boolean;
  binaryPath: string;
  sandboxMode: string;
}

export interface OpenTab {
  path: string;
  name: string;
  relPath: string;
  readonly: boolean;
  pinned: boolean; // false = VS Code italic preview tab
}

export interface HighlightRect {
  x: number; // percentage 0..100 relative to page width
  y: number; // percentage 0..100 relative to page height
  w: number;
  h: number;
}

export type AnnotationTag = '有利事实' | '不利风险' | '待核疑点' | '程序节点';

export interface AnnotationItem {
  fileIdentity?: string;
  linkPending?: boolean;
  id: string;
  filePath: string;
  fileName?: string;
  relPath?: string;
  paraIndex: number;
  page?: number;
  rects?: HighlightRect[];
  kind?: 'text' | 'area';
  imageDataUrl?: string;
  tag?: AnnotationTag;
  color: 'hl-yellow' | 'hl-green' | 'hl-blue' | 'hl-rose';
  quote: string;
  note: string;
  createdAt: string;
}

export interface TabularColumn {
  id: string;
  name: string;
  prompt: string;
  type: 'text' | 'date' | 'amount' | 'boolean';
}

export interface TabularCell {
  value: string;
  quote: string;
  page: number;
  confidence: 'high' | 'medium' | 'low';
  reasoning: string;
  status: 'unverified' | 'verified' | 'flagged' | 'edited';
}

export type TabularExtractionMode = 'per_file' | 'multi_record';

export interface TabularRow {
  id: string;
  relPath: string;
  fileName: string;
  recordLabel?: string;
  cells: Record<string, TabularCell>;
}

export interface TabularSheet {
  id: string;
  name: string;
  templateName: string;
  extractionMode: TabularExtractionMode;
  columns: TabularColumn[];
  selectedRelPaths: string[];
  rows: TabularRow[];
  /** Whether verified/edited cells in this sheet are injected as high-confidence fact base for Deliverables & AI Assistant */
  feedToAi: boolean;
  updatedAt: string;
}

export interface TabularWorkspaceStore {
  version: 2;
  caseId: string;
  activeSheetId: string;
  sheets: TabularSheet[];
  updatedAt: string;
}

/** Legacy v1 single-sheet structure kept for lossless migration */
export interface TabularMatrixState {
  caseId?: string;
  templateName: string;
  columns: TabularColumn[];
  selectedRelPaths: string[];
  cells: Record<string, Record<string, TabularCell>>;
  updatedAt: string;
}

export interface InboxItem {
  id: string;
  sourcePath?: string;
  filename: string;
  sizeLabel: string;
  status: 'matched' | 'unknown';
  reason: string;
  suggestedCaseId?: string;
  suggestedCaseName?: string;
  suggestedFolderRel?: string;
}

export interface DroppedPathInfo {
  path: string;
  name: string;
  isDir: boolean;
  itemCount: number;
}

export interface TempFileEntry {
  id: string;
  filename: string;
  path?: string;
  addedAt: string;
}

export interface KnowledgeLink {
  id: string;
  title: string;
  detail: string;
  sourceRelPath: string;
  targetRelPath: string;
  paraIndex: number;
}

export type OcrQueueMode =
  | 'pending'
  | 'retry_failed'
  | 'retry_empty'
  | 'retry_attention';

export interface OcrIssueItem {
  relPath: string;
  fileName: string;
  status: 'ocr_empty' | 'ocr_failed' | 'ocr_ignored' | string;
  reason?: string;
}

export interface OcrRunReport {
  mode: OcrQueueMode | string;
  outcome: 'completed' | 'partial' | 'empty_only' | 'failed' | 'cancelled' | 'noop' | string;
  targetedCount: number;
  succeededCount: number;
  reusedCount?: number;
  emptyCount: number;
  failedCount: number;
  cancelledCount: number;
  skippedChangedCount?: number;
  remainingPendingCount: number;
  cancelled: boolean;
  reason?: string;
  finishedAt: string;
}

export interface KnowledgeSummary {
  caseId: string;
  indexedCount: number;
  pendingOcrCount: number;
  emptyOcrCount?: number;
  failedOcrCount?: number;
  ignoredOcrCount?: number;
  nonOcrCount?: number;
  ocrIssues?: OcrIssueItem[];
  ignoredOcrItems?: OcrIssueItem[];
  lastOcrRun?: OcrRunReport | null;
  linkCount: number;
  links: KnowledgeLink[];
  updatedAt: string;
  updatedCount?: number;
  mdDir?: string;
  storageMode?: string;
}

export interface KnowledgeSearchHit {
  relPath: string;
  fileName: string;
  paraIndex: number;
  page?: number;
  snippet: string;
}

export interface GeneratedDocFile {
  path: string;
  name: string;
  relPath: string;
  formatSource?: string;
}

export interface PiEntry {
  id: string;
  query: string;
  trace: string;
  verifiedText: string;
  cites: { label: string; relPath: string; paraIndex: number; page?: number }[];
  unverifiedHint?: string;
  engine?: string;
  needsConfig?: boolean;
  generatedFile?: GeneratedDocFile;
}

export interface AiSession {
  id: string;
  scope: 'case' | 'doc';
  docRelPath?: string;
  docName?: string;
  title: string;
  updatedAt: string;
  entries: PiEntry[];
}

export interface CaseUiState {
  tabs: OpenTab[];
  activeTabPath: string | null;
  splitTabPath: string | null;
  expandedFolders: string[];
  piDraft: string;
  customOrder?: string[];
}

export interface AsrModelInfo {
  id: string;
  label: string;
  filename: string;
  sizeMb: number;
  description: string;
  downloaded: boolean;
  fileSizeMb: number;
}

export interface HearingAlertModelStatus {
  needsRepair?: boolean;
  runtimeReady: boolean;
  installed: boolean;
  downloading: boolean;
  downloadedBytes: number;
  totalBytes: number;
}

export interface HearingEngineStatus {
  inputDevices?: string[];
  defaultInputDevice?: string | null;
  asrBinaryReady: boolean;
  asrBinaryPath: string;
  models: AsrModelInfo[];
  activeModelId: string | null;
  voiceprintRegistered: boolean;
  voiceprintLegacy?: boolean;
  voiceprintError?: string | null;
  voiceprintLabel: string;
}

export interface AsrDownloadProgress {
  modelId: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  done: boolean;
  error?: string | null;
}

export interface HearingTask {
  taskId: string;
  caseId: string;
  proceedingId: string;
  sessionId: string;
}

export interface HearingProgress extends HearingTask {
  pending: number;
  finished: boolean;
}

export interface HearingUtteranceResult {
  continuation?: boolean;
  voiceContinuation?: boolean;
  backfillClusters?: string[];
  shortSpeech?: boolean;
  reviewReason?: string | null;
  alternativeText?: string | null;
  additionalText?: string | null;
  candidateSources?: string[];
  recognitionDelayMs?: number;
  replayId?: string | null;
  replayRemainingMs?: number | null;
  skipped: boolean;
  text: string;
  clusterId: string;
  speakerLabel: string;
  speakerRole: 'judge' | 'ours' | 'opposing' | 'other';
  matchReason: string;
  time: string;
  relabelCluster?: [string, string, string] | null;
  caseId?: string | null;
  proceedingId?: string | null;
  sessionId?: string | null;
  taskId?: string | null;
}

export interface CaseProceeding {
  id: string;
  stage: string; // '一审' | '二审' | '再审' | '执行' | '仲裁' | 自定义
  role: string;  // '我方为原告' | '我方为上诉人' | '我方为被上诉人' | '我方为申请执行人' ...
  caseNumber: string;
  court: string;
  coreIssues?: string;
  nextMilestone?: string;
  boundFolderRel?: string; // Optional subdirectory scope (empty = full case)
}

export interface DuplicateFileItem {
  name: string;
  relPath: string;
  path: string;
  readonly: boolean;
}

export interface DuplicateGroup {
  hash: string;
  sizeBytes: number;
  files: DuplicateFileItem[];
}

export interface MergedPageRange {
  fileName: string;
  relPath: string;
  startPage: number;
  endPage: number;
  pageCount: number;
}

export interface MergeBatesResult {
  sourceVersions?: {relPath: string; fileRevision: string}[];
  outputPath: string;
  outputRelPath: string;
  totalPages: number;
  pageRanges: MergedPageRange[];
}

export interface RedactPdfResult {
  outputPath: string;
  outputRelPath: string;
  redactedCount: number;
  affectedPages: number[];
  unverifiedPages?: number[];
  residualLocations?: string[];
  blocked?: boolean;
  warning?: string;
}

export interface MineruRefineResult {
  ok: boolean;
  message: string;
  charCount: number;
  engine: string;
  existingText: string;
  mineruText: string;
  reviewVersion?: string;
}

export interface GenerateEvidenceListResult {
  outputPath: string;
  outputRelPath: string;
  itemCount: number;
}

export interface VaultBackupResult {
  backupPath: string;
  sizeBytes: number;
  message: string;
}

export interface VaultRestoreResult {
  frontendStateJson?: string | null;
  message: string;
}

export interface CaseDeadlineItem {
  proceedingId?: string;
  id: string;
  title: string;
  dueDate: string; // YYYY-MM-DD
  note?: string;
}

export interface GlobalSearchHit {
  caseId: string;
  caseName: string;
  relPath: string;
  fileName: string;
  paraIndex: number;
  page?: number;
  snippet: string;
}

export interface ExportAnnotatedPdfResult {
  outputPath: string;
  outputRelPath: string;
  writtenCount: number;
}

export interface EnvironmentHealthReport {
  pymupdfReady: boolean;
  mineruReady: boolean;
  paddleocrReady: boolean;
  opensslReady: boolean;
}

export type DeliverableKey =
  | 'overview'
  | 'catalog'
  | 'evidence_list'
  | 'timeline'
  | 'legal_graph'
  | 'issues'
  | 'legal_research'
  | 'legal_opinion'
  | 'missing_materials'
  | 'client_interview'
  | 'strategy';

export type DeliverableStatus = 'idle' | 'queued' | 'running' | 'done' | 'error';

export interface DeliverableCitation {
  label: string;
  relPath: string;
  paraIndex: number;
}

export interface DeliverableTimelineItem {
  verifiedRowId?: string;
  date: string;
  title: string;
  detail: string;
  party?: string;
  sourceFile?: string;
  relPath?: string;
  page?: number;
}

export interface DeliverableGraphNode {
  id: string;
  label: string;
  role: string;
  category: 'our' | 'opposing' | 'third' | 'subject';
}

export interface DeliverableGraphEdge {
  from: string;
  to: string;
  label: string;
  category: 'contract' | 'payment' | 'entity' | 'guarantee' | 'other';
  amount?: string;
  sourceFile?: string;
  relPath?: string;
  page?: number;
}

export interface DeliverableGraphData {
  nodes: DeliverableGraphNode[];
  edges: DeliverableGraphEdge[];
}

export interface ExportedDeliverableFile {
  fileName: string;
  relPath: string;
  absPath: string;
  exportedAt: string;
  /** Snapshot of DeliverableItem.updatedAt at export time, used to detect whether the deliverable has been regenerated since last export */
  sourceUpdatedAt?: string;
}

export interface DeliverableItem {
  key: DeliverableKey;
  status: DeliverableStatus;
  content: string;
  /** Preserved AI-generated draft before the lawyer's first manual edit, enabling one-click restore */
  aiOriginalContent?: string;
  editedByUser?: boolean;
  editedAt?: string;
  cites: DeliverableCitation[];
  timelineEvents?: DeliverableTimelineItem[];
  graphData?: DeliverableGraphData;
  updatedAt?: string;
  fileSignature?: string;
  sourceFingerprints?: Record<string, string>;
  exportedFiles?: ExportedDeliverableFile[];
  engine?: string;
  error?: string;
}

export interface CaseDeliverablesStore {
  caseId: string;
  fileSignature: string;
  lastRunAt?: string;
  items: Partial<Record<DeliverableKey, DeliverableItem>>;
}

export interface CaseArtifactStats {
  hasAiHistory: boolean;
  hasAnnotations: boolean;
  hasIndex: boolean;
  hasDeliverables: boolean;
  hasTabular: boolean;
  earliestArtifactTime?: string | null;
}

export interface CaseIdentityCandidate {
  path: string;
  name: string;
  exists: boolean;
  inodeKey?: string | null;
  boundCaseId?: string | null;
  agentsCaseId?: string | null;
  dirBirthTime?: string | null;
  isCurrentHolder: boolean;
  causalWarning?: string | null;
}

export interface CaseIdentityIssue {
  issueKey: string;
  kind: 'conflict_logged' | 'agents_mismatch' | 'causal_anomaly' | string;
  severity: 'high' | 'medium' | string;
  targetCaseId: string;
  title: string;
  summary: string;
  currentHolderPath?: string | null;
  currentHolderInode?: string | null;
  artifacts: CaseArtifactStats;
  candidates: CaseIdentityCandidate[];
}

export interface CaseIdentityBindingRow {
  path: string;
  name: string;
  exists: boolean;
  inodeKey?: string | null;
  boundCaseId: string;
  agentsCaseId?: string | null;
  dirBirthTime?: string | null;
  artifacts: CaseArtifactStats;
  hasAnomaly: boolean;
}

export interface CaseIdentityAuditReport {
  scannedDirCount: number;
  boundInodeCount: number;
  conflictCount: number;
  issues: CaseIdentityIssue[];
  bindings: CaseIdentityBindingRow[];
  registryDir: string;
}

export interface CaseIdentityActionChange {
  path: string;
  inodeKey?: string | null;
  beforeCaseId?: string | null;
  afterCaseId: string;
  note: string;
}

export interface CaseIdentityActionResult {
  dryRun: boolean;
  applied: boolean;
  targetCaseId: string;
  summary: string;
  backupPath?: string | null;
  changes: CaseIdentityActionChange[];
}
