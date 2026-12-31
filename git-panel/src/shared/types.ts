/**
 * 前后端共享强类型定义（Git 面板）
 */

export interface ApiResult {
  ok: boolean;
  error?: string;
  message?: string;
  [key: string]: any;
}

export interface FileChangeItem {
  xy: string;
  x: string;
  y: string;
  file: string;
  name: string;
  dir: string;
  isConflict: boolean;
  isUntracked: boolean;
  isStaged: boolean;
  isUnstaged: boolean;
  stagedCode: string;
  unstagedCode: string;
  resolved?: boolean;
}

export interface RepoChanges {
  total: number;
  staged: number;
  unstaged: number;
  conflicts: number;
  resolvedUnstagedCount: number;
  stagedFiles: FileChangeItem[];
  unstagedFiles: FileChangeItem[];
  conflictFiles: FileChangeItem[];
  files: FileChangeItem[];
}

export interface LocalBranchItem {
  name: string;
  hash: string;
  relTime: string;
  upstream: string;
  ahead: number;
  behind: number;
  gone: boolean;
  isCurrent: boolean;
  subject: string;
  worktreePath?: string;
}

export interface RemoteBranchItem {
  name: string;
  hash: string;
  relTime: string;
  subject: string;
}

export interface ConflictTargetMeta {
  targetEnv: string;
  sourceBranch?: string;
  tempBranch?: string;
  createdAt?: number;
}

export interface WorktreeItem {
  path: string;
  name: string;
  branch: string;
  head?: string;
  exists?: boolean;
  isMain?: boolean;
  isActive?: boolean;
  detached?: boolean;
  bare?: boolean;
  locked?: boolean;
  prunable?: boolean;
  shortHash?: string;
  relTime?: string;
  subject?: string;
  changesCount?: number;
  conflictsCount?: number;
  unpushedCount?: number;
  isMergedToMain?: boolean;
  isMerging?: boolean;
  hasRemote?: boolean;
  hasNodeModules?: boolean;
  hasDepsTargets?: boolean;
  depsDirs?: string[];
  isNodeModulesSymlink?: boolean;
  nodeModulesMode?: string;
  depsCloning?: boolean;
  conflictTarget?: ConflictTargetMeta | null;
  remoteTempBranch?: string;
  note?: string;
}

export interface StashItem {
  ref: string;
  relTime: string;
  message: string;
}

export interface CommitItem {
  hash: string;
  relTime: string;
  author: string;
  subject: string;
}

export interface SubmoduleItem {
  name: string;
  relPath: string;
  path: string;
  currentBranch: string;
  detached: boolean;
  headHash: string;
  upstream: string;
  ahead: number;
  behind: number;
  changes: RepoChanges;
  localBranches: LocalBranchItem[];
  remoteBranches: RemoteBranchItem[];
  stashes: StashItem[];
  commits: CommitItem[];
}

export interface RelatedBugItem {
  id: string;
  code: string;
  displayId: string;
  title: string;
  status: string;
  statusLabel: string;
  rawState?: string;
  assigneeId?: string;
  assigneeName?: string;
  story?: string;
  projectId?: string;
  url?: string;
}

export interface ZentaoBindingItem {
  key: string;
  id?: string | number;
  kind?: string;
  title?: string;
  status?: string;
  statusLabel?: string;
  url?: string;
  backendName?: string;
  boundAt?: number | string;
  relatedBugs?: RelatedBugItem[];
  items?: ZentaoBindingItem[];
  [key: string]: any;
}

export interface TaskSourceSummary {
  available: boolean;
  activeProvider: string;
  devcollabConfigured?: boolean;
  assigneeId?: string;
  baseUrl?: string;
  [key: string]: any;
}

export type ConflictFinishPhase = 'committing' | 'pushing' | 'cleaning' | 'done' | 'mr_fallback' | 'aborted' | 'error';

export type BgJenkinsState = 'queued' | 'building' | 'success' | 'aborted' | 'error' | 'timeout';

export interface BgJenkinsBuild {
  id: string;
  jobId: string;
  repoRoot: string;
  env: string;
  state: BgJenkinsState;
  detail: string;
  queueId?: string;
  buildNumber?: string;
  url?: string;
  startedAt: number;
  finishedAt?: number;
  active: boolean;
}

export interface ConflictFinishEvent {
  id: string;
  targetEnv: string;
  sourceBranch?: string;
  phase: ConflictFinishPhase;
  detail: string;
  mrUrl?: string;
  mrCreated?: boolean;
  tempBranch?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
}

export interface RepoState {
  ok: boolean;
  unchanged?: boolean;
  etag?: string;
  platform: string;
  repoRoot: string;
  repoName: string;
  mainRepoRoot: string;
  mainRepoName: string;
  currentBranch: string;
  detached: boolean;
  headHash: string;
  upstream: string;
  ahead: number;
  behind: number;
  isMerging: boolean;
  mergeMessage: string;
  hasMrScript: boolean;
  hasMods: boolean;
  modsName: string;
  zentaoAvailable: boolean;
  taskSource?: TaskSourceSummary;
  zentaoBindings: Record<string, ZentaoBindingItem>;
  submodules: SubmoduleItem[];
  worktrees: WorktreeItem[];
  changes: RepoChanges;
  localBranches: LocalBranchItem[];
  remoteBranches: RemoteBranchItem[];
  stashes: StashItem[];
  commits: CommitItem[];
  conflictFinishEvents?: ConflictFinishEvent[];
  error?: string;
}

export interface IdeItem {
  id: string;
  name: string;
  bin?: string;
}

export interface AiModelItem {
  id: string;
  label: string;
  shortLabel?: string;
  provider?: string;
  source?: string;
}

export interface AiConfigState {
  selectedModel: string;
  custom?: {
    enabled?: boolean;
    provider?: string;
    baseUrl?: string;
    apiKeyMasked?: string;
    hasApiKey?: boolean;
    models?: string[];
  };
  [key: string]: any;
}

// 字段名必须与后端 /api/file-compare 返回体严格一致（leftText/rightText/isBinary/truncated/firstLine），
// 对齐 git-branches 参考实现，曾因命名不一致导致对比弹窗整片空白。
export interface CompareData {
  ok: boolean;
  file: string;
  conflict?: boolean;
  conflictView?: 'ours-working' | 'ours-theirs';
  ignoreWs?: boolean;
  leftTitle?: string;
  rightTitle?: string;
  leftRef?: string;
  rightRef?: string;
  leftFile?: string;
  rightFile?: string;
  leftText: string;
  rightText: string;
  diff?: string;
  firstLine?: number;
  isBinary?: boolean;
  truncated?: boolean;
  canRevertHunk?: boolean;
  currentUser?: { name?: string; email?: string };
  editorSettings?: { tabSize?: number; wordWrap?: string; fontSize?: number };
  error?: string;
}

export interface BlameLineInfo {
  line: number;
  filename?: string;
  hash: string;
  shortHash: string;
  author: string;
  authorMail?: string;
  authorTime: number;
  summary: string;
  isUncommitted?: boolean;
  isSelf?: boolean;
}

export interface FileHistoryCommit {
  hash: string;
  shortHash: string;
  parentHash?: string;
  author: string;
  authorTime?: number;
  relTime: string;
  date?: string;
  subject: string;
  filePath?: string;
  additions?: number;
  deletions?: number;
  isSelf?: boolean;
  authorMail?: string;
  fileAtCommit?: string;
}

export type DevServiceSource = 'ghostty' | 'panel' | 'agent' | 'external';

export interface DevServicePort {
  port: number;
  host: string;
  url: string;
}

export interface DevServiceItem {
  id: string;
  rootPid: number;
  pgid: number;
  pids: number[];
  command: string;
  fullCommand: string;
  cwd: string;
  projectName: string;
  ports: DevServicePort[];
  source: DevServiceSource;
  sourceLabel: string;
  hasLogs?: boolean;
  conversationId?: string;
  conversationTitle?: string;
  isCurrentWorkspace?: boolean;
  uptime: string;
  memoryMb: number;
}

export interface DevServicesResult {
  ok: boolean;
  services: DevServiceItem[];
  totalMemoryMb: number;
  scannedAt: number;
  error?: string;
}

export interface DevScriptItem {
  name: string;
  command: string;
  isDev: boolean;
}

export interface DevScriptsResult {
  ok: boolean;
  cwd: string;
  runCwd: string;
  subDir?: string;
  packageDirs?: string[];
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  scripts: DevScriptItem[];
  error?: string;
}

export interface DevServiceLogsResult {
  ok: boolean;
  rootPid: number;
  lines: string[];
  exited: boolean;
  exitCode: number | null;
  urls: string[];
  error?: string;
}
