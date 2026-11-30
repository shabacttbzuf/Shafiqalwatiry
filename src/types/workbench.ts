export type WorkbenchView =
  | 'import'
  | 'branches'
  | 'files'
  | 'commits-diff'
  | 'analysis'
  | 'merge-workbench';

export type BranchClassification =
  | 'ready'
  | 'needs-adjustment'
  | 'risky'
  | 'duplicate'
  | 'incomplete';

export type DomainImpactKey =
  | 'databaseRls'
  | 'companyBranchIsolation'
  | 'permissionsAuth'
  | 'financialInventory'
  | 'offlineSync';

export interface AnalyzedBranchRecord {
  branchName: string;
  category: string;
  headSha: string;
  baseBranch: string;
  mergeBaseSha: string | null;
  ahead: number;
  behind: number;
  readVerified: boolean;
  analyzedAt: string;
  classification: BranchClassification;
  classificationReason: string;
  recommendedAction: string;
  affectedFilesCount: number;
  totalAdditions: number;
  totalDeletions: number;
  affectedFiles: Array<{
    status: string;
    path: string;
    additions: number;
    deletions: number;
  }>;
  uniqueCommits: Array<{
    sha: string;
    shortSha: string;
    author: string;
    date: string;
    subject: string;
  }>;
  conflictsWithMain: {
    checked: boolean;
    hasConflict: boolean;
    conflictingFiles: string[];
  };
  relatedBranches: {
    identicalShaBranches: string[];
    highOverlapBranches: Array<{ branch: string; sharedFilesCount: number; overlapRatio: number }>;
  };
  domainImpacts: Record<
    DomainImpactKey,
    { touched: boolean; severity: 'none' | 'info' | 'warning' | 'critical'; notes: string[] }
  >;
  featureHighlights: string[];
  missingInMain: string[];
  evidence: Array<{
    commitSha: string;
    filePath: string;
    signal: string;
    rationale: string;
    excerpt: string;
  }>;
  aiSynthesis?: {
    status: 'completed' | 'skipped-no-key' | 'error';
    model?: string;
    summaryAr?: string;
    riskNotesAr?: string;
    error?: string;
    generatedAt: string;
  };
}

export interface FullAnalysisReport {
  reportId: string;
  officialRepo: string;
  baseBranch: string;
  mainSha: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  status: 'in-progress' | 'completed';
  totalDiscoveredBranches: number;
  analyzedBranchesCount: number;
  remainingBranchNames: string[];
  classificationCounts: Record<BranchClassification, number>;
  domainImpactCounts: Record<DomainImpactKey, number>;
  branches: AnalyzedBranchRecord[];
  crossBranchConflicts: Array<{
    filePath: string;
    branches: string[];
  }>;
  executiveSummaryAr: string;
}

export interface DetailedBranch {
  name: string;
  sha: string;
  committerDate: string;
  author: string;
  subject: string;
  category: string;
  ahead: number;
  behind: number;
}

export interface TreeEntry {
  path: string;
  name: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
  size: number;
}

export interface BranchFileData {
  branch: string;
  filePath: string;
  sha: string;
  size: number;
  isBinary: boolean;
  truncated: boolean;
  lineCount: number;
  content: string;
}

export interface CommitEntry {
  sha: string;
  shortSha: string;
  authorName: string;
  authorEmail: string;
  date: string;
  subject: string;
}

export interface CommitDetail extends CommitEntry {
  body: string;
  parents: string[];
  files: Array<{ status: string; path: string; additions: number; deletions: number }>;
  patch: string;
}

export interface DiffFileSummary {
  status: string;
  path: string;
  oldPath?: string;
  additions: number;
  deletions: number;
}

export interface BranchDiffData {
  baseBranch: string;
  targetBranch: string;
  mode: 'three-dot' | 'two-dot';
  mergeBaseSha: string | null;
  files: DiffFileSummary[];
  selectedFile: string | null;
  patch: string;
  patchTruncated: boolean;
}

export interface JobRecord {
  id: string;
  type: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: number;
  stage: string;
  logs: string[];
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  error?: string;
}

export interface Phase1Report {
  reportId: string;
  generatedAt: string;
  officialRepo: string;
  workspaceDir: string;
  gitCompatibility: {
    gitVersion: string;
    mergeTreeMode: string;
    supportsMirrorClone: boolean;
    supportsBundleVerify: boolean;
    supportsWorktree: boolean;
    supportsFsck: boolean;
  };
  githubImport: {
    success: boolean;
    branchCount: number;
    tagCount: number;
    totalRefsCount: number;
    totalCommitsCount: number;
    fsck: {
      ok: boolean;
      exitCode: number;
      checkedAt: string;
      summary: string;
      issueCount: number;
    };
  } | null;
  bundleTest: {
    sourceType: string;
    verification: {
      sourceName: string;
      verified: boolean;
      headCount: number;
      branchCount: number;
    };
    comparisonWithGitHub: {
      githubBranchCount: number;
      bundleBranchCount: number;
      exactMatches: number;
      identicalAllBranches: boolean;
    } | null;
  } | null;
  zipRejectionTest: {
    tested: boolean;
    rejectedIncompleteZip: boolean;
    reason: string;
  } | null;
  worktreeTest: {
    ok: boolean;
    refTested: string;
    checkedOutHead: string;
    topLevelEntriesCount: number;
    cleanedUp: boolean;
  } | null;
  copilotDevGitStatus: {
    resourceType: string;
    supabaseBranchSeparateNote: string;
    branchName: string;
    existsLocally: boolean;
    existsRemotely: boolean;
    mainSha: string | null;
    actionTaken: string;
  } | null;
}

export interface RepoStatusSummary {
  officialRepo: string;
  repoAvailableOnDisk: boolean;
  hasPersistedReport: boolean;
  latestReportSummary: {
    reportId: string;
    generatedAt: string;
    branchCount: number;
    totalCommitsCount: number;
    fsckOk: boolean;
  } | null;
}

export interface CopilotDevWorkspaceInfo {
  branchName: 'copilot-dev';
  resourceType: 'git-branch';
  supabaseNote: string;
  worktreePath: string;
  headSha: string;
  mainSha: string;
  aheadOfMain: number;
  behindMain: number;
  existsRemotely: boolean;
  isClean: boolean;
  hasNodeModules: boolean;
}

export interface MergeCandidateItem {
  branchName: string;
  classification: BranchClassification | 'unclassified';
  headSha: string;
  aheadOfMain: number;
  behindMain: number;
  aheadOfCopilotDev: number;
  alreadyAppliedToCopilotDev: boolean;
  hasNetDiffVsCopilotDev: boolean;
  affectedFilesCount: number;
  topFiles: string[];
  hasConflictWithCopilotDev: boolean;
  sensitiveDomains: string[];
  classificationReason: string;
  recommendedAction: string;
  uniqueCommits: Array<{ sha: string; shortSha: string; author: string; date: string; subject: string }>;
}

export interface ConflictDetail {
  filePath: string;
  oursContent: string;
  theirsContent: string;
  mergedWithMarkers: string;
}

export interface TransferSensitivityFlags {
  touchesDatabaseMigrations: boolean;
  touchesRlsOrAuth: boolean;
  touchesFinancialOrInventory: boolean;
  touchesCompanyBranchIsolation: boolean;
  touchesDeletions: boolean;
  requiresSpecializedReview: boolean;
  warnings: string[];
}

export interface MergePreviewResult {
  previewId: string;
  sourceBranch: string;
  targetBranch: 'copilot-dev';
  mode: 'merge' | 'cherry-pick' | 'selective-files';
  requestedCommits: string[];
  requestedFiles: string[];
  canApplyCleanly: boolean;
  hasConflicts: boolean;
  conflictingFiles: string[];
  conflictDetails: ConflictDetail[];
  affectedFiles: Array<{ status: string; path: string; additions: number; deletions: number }>;
  patchPreview: string;
  patchTruncated: boolean;
  sensitivity: TransferSensitivityFlags;
  sourceCommitShas: string[];
}

export interface MergeLedgerEntry {
  id: string;
  timestamp: string;
  sourceBranch: string;
  sourceCommitShas: string[];
  targetBranch: 'copilot-dev';
  appliedCommitSha: string;
  mode: 'merge' | 'cherry-pick' | 'selective-files';
  affectedFiles: string[];
  sensitiveReviewed: boolean;
  conflictsResolvedCount: number;
  note: string;
}

export interface WorktreeSuiteItemResult {
  name: string;
  category:
    | 'unit-security'
    | 'permissions-isolation'
    | 'financial-inventory'
    | 'offline-sync'
    | 'migrations'
    | 'typecheck'
    | 'build';
  command: string;
  ok: boolean;
  skipped?: boolean;
  exitCode: number;
  durationMs: number;
  output: string;
}

export interface WorktreeTestRunReport {
  runId: string;
  timestamp: string;
  worktreeBranch: 'copilot-dev';
  headSha: string;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  skippedChecks: number;
  allPassed: boolean;
  results: WorktreeSuiteItemResult[];
}
