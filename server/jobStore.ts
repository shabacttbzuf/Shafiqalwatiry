import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface JobRecord<T = unknown> {
  id: string;
  type:
    | 'github-import'
    | 'bundle-import'
    | 'branch-analysis'
    | 'verify-suite'
    | 'copilot-dev-check'
    | 'merge-apply'
    | 'worktree-tests';
  status: JobStatus;
  progress: number;
  stage: string;
  logs: string[];
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  result?: T;
  error?: string;
}

export interface BranchInfo {
  name: string;
  sha: string;
  committerDate: string;
  subject: string;
}

export interface GitCompatibilityReport {
  gitVersion: string;
  major: number;
  minor: number;
  patch: number;
  mergeTreeMode: 'three-arg-2.34' | 'write-tree-2.38+';
  supportsMirrorClone: boolean;
  supportsBundleVerify: boolean;
  supportsWorktree: boolean;
  supportsFsck: boolean;
}

export interface FsckReport {
  ok: boolean;
  exitCode: number;
  checkedAt: string;
  summary: string;
  issueCount: number;
}

export interface BundleVerificationReport {
  sourcePath: string;
  sourceName: string;
  verified: boolean;
  requiresMissingPrerequisites: boolean;
  headCount: number;
  branchCount: number;
  tagCount: number;
  rawOutput: string;
}

export interface RefComparisonReport {
  githubBranchCount: number;
  bundleBranchCount: number;
  exactMatches: number;
  onlyInGitHub: string[];
  onlyInBundle: string[];
  hashMismatches: Array<{ branch: string; githubSha: string; bundleSha: string }>;
  identicalAllBranches: boolean;
}

export interface WorktreeTestReport {
  ok: boolean;
  refTested: string;
  worktreePath: string;
  checkedOutHead: string;
  topLevelEntriesCount: number;
  sampleEntries: string[];
  cleanedUp: boolean;
  error?: string;
}

export interface CopilotDevBranchStatus {
  resourceType: 'git-branch';
  supabaseBranchSeparateNote: string;
  branchName: 'copilot-dev';
  existsLocally: boolean;
  localSha: string | null;
  existsRemotely: boolean;
  remoteSha: string | null;
  mainSha: string | null;
  actionTaken: 'already-exists-preserved' | 'created-from-main-locally' | 'checked-only-not-created';
  mainModified: false;
  pushedToRemote: false;
}

export interface Phase1VerificationReport {
  reportId: string;
  generatedAt: string;
  officialRepo: string;
  workspaceDir: string;
  gitCompatibility: GitCompatibilityReport;
  githubImport: {
    success: boolean;
    branchCount: number;
    tagCount: number;
    totalRefsCount: number;
    totalCommitsCount: number;
    branches: BranchInfo[];
    fsck: FsckReport;
  } | null;
  bundleTest: {
    sourceType: 'uploaded-bundle' | 'generated-all-branches-bundle';
    verification: BundleVerificationReport;
    bundleRepoFsck: FsckReport;
    comparisonWithGitHub: RefComparisonReport | null;
  } | null;
  zipRejectionTest: {
    tested: boolean;
    rejectedIncompleteZip: boolean;
    reason: string;
  } | null;
  worktreeTest: WorktreeTestReport | null;
  copilotDevGitStatus: CopilotDevBranchStatus | null;
}

export interface DurableSnapshot {
  snapshotVersion: 1;
  exportedAt: string;
  latestReport: Phase1VerificationReport | null;
  jobs: JobRecord[];
}

const DATA_ROOT = path.resolve(process.cwd(), '.workbench-data');
const JOBS_FILE = path.join(DATA_ROOT, 'jobs.json');
const LATEST_REPORT_FILE = path.join(DATA_ROOT, 'latest-phase1-report.json');
const REPORTS_HISTORY_DIR = path.join(DATA_ROOT, 'reports');

const memoryJobs = new Map<string, JobRecord>();
let writeChain: Promise<void> = Promise.resolve();

export function redactSecrets(input: string): string {
  return input
    .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/github_pat_[A-Za-z0-9_]{10,}/g, '[REDACTED_GITHUB_PAT]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED_AUTH]@')
    .replace(/(AUTHORIZATION:\s*(?:Basic|Bearer)\s+)[^\s"']+/gi, '$1[REDACTED_HEADER]');
}

async function ensureDataDirs(): Promise<void> {
  await fs.mkdir(REPORTS_HISTORY_DIR, { recursive: true });
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await ensureDataDirs();
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  await fs.writeFile(tempPath, payload, 'utf8');
  await fs.rename(tempPath, filePath);
}

function enqueuePersist(task: () => Promise<void>): Promise<void> {
  writeChain = writeChain.then(task).catch((err) => {
    console.error('JobStore persistence error:', redactSecrets(String(err)));
  });
  return writeChain;
}

export async function loadPersistedJobs(): Promise<JobRecord[]> {
  try {
    const raw = await fs.readFile(JOBS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as JobRecord[];
    for (const job of parsed) {
      if (job.status === 'running' || job.status === 'queued') {
        job.status = 'failed';
        job.error = 'Interrupted by server restart before completion';
        job.updatedAt = new Date().toISOString();
      }
      memoryJobs.set(job.id, job);
    }
    return parsed;
  } catch {
    return [];
  }
}

async function persistAllJobs(): Promise<void> {
  const list = Array.from(memoryJobs.values()).sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt)
  );
  await atomicWriteJson(JOBS_FILE, list.slice(0, 50));
}

export function createJob<T = unknown>(type: JobRecord['type'], initialStage: string): JobRecord<T> {
  const now = new Date().toISOString();
  const job: JobRecord<T> = {
    id: crypto.randomUUID(),
    type,
    status: 'queued',
    progress: 0,
    stage: redactSecrets(initialStage),
    logs: [`[${now}] Queued: ${redactSecrets(initialStage)}`],
    startedAt: now,
    updatedAt: now,
  };
  memoryJobs.set(job.id, job);
  void enqueuePersist(persistAllJobs);
  return job;
}

export function updateJob<T = unknown>(
  jobId: string,
  patch: Partial<Pick<JobRecord<T>, 'status' | 'progress' | 'stage' | 'result' | 'error'>> & {
    log?: string;
  }
): JobRecord<T> | undefined {
  const existing = memoryJobs.get(jobId) as JobRecord<T> | undefined;
  if (!existing) return undefined;

  const now = new Date().toISOString();
  if (patch.status) existing.status = patch.status;
  if (typeof patch.progress === 'number') {
    existing.progress = Math.max(0, Math.min(100, patch.progress));
  }
  if (patch.stage) existing.stage = redactSecrets(patch.stage);
  if (patch.result !== undefined) existing.result = patch.result;
  if (patch.error !== undefined) existing.error = redactSecrets(patch.error);
  if (patch.log) {
    existing.logs.push(`[${now}] ${redactSecrets(patch.log)}`);
    if (existing.logs.length > 200) {
      existing.logs = existing.logs.slice(-200);
    }
  }
  existing.updatedAt = now;
  if (existing.status === 'completed' || existing.status === 'failed') {
    existing.completedAt = now;
  }

  void enqueuePersist(persistAllJobs);
  return existing;
}

export function getJob(jobId: string): JobRecord | undefined {
  return memoryJobs.get(jobId);
}

export function listJobs(): JobRecord[] {
  return Array.from(memoryJobs.values()).sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt)
  );
}

export async function savePhase1Report(report: Phase1VerificationReport): Promise<void> {
  await enqueuePersist(async () => {
    await atomicWriteJson(LATEST_REPORT_FILE, report);
    const historyFile = path.join(REPORTS_HISTORY_DIR, `${report.reportId}.json`);
    await atomicWriteJson(historyFile, report);
  });
}

export async function loadLatestPhase1Report(): Promise<Phase1VerificationReport | null> {
  try {
    const raw = await fs.readFile(LATEST_REPORT_FILE, 'utf8');
    return JSON.parse(raw) as Phase1VerificationReport;
  } catch {
    return null;
  }
}

export async function exportDurableSnapshot(): Promise<DurableSnapshot> {
  const latestReport = await loadLatestPhase1Report();
  const jobs = listJobs();
  return {
    snapshotVersion: 1,
    exportedAt: new Date().toISOString(),
    latestReport,
    jobs,
  };
}

export async function restoreDurableSnapshot(snapshot: DurableSnapshot): Promise<{
  restoredReport: boolean;
  restoredJobsCount: number;
}> {
  if (!snapshot || snapshot.snapshotVersion !== 1) {
    throw new Error('Invalid snapshot format or unsupported snapshotVersion');
  }

  let restoredReport = false;
  if (snapshot.latestReport) {
    await savePhase1Report(snapshot.latestReport);
    restoredReport = true;
  }

  let restoredJobsCount = 0;
  if (Array.isArray(snapshot.jobs)) {
    for (const job of snapshot.jobs) {
      if (job && typeof job.id === 'string') {
        memoryJobs.set(job.id, job);
        restoredJobsCount += 1;
      }
    }
    await enqueuePersist(persistAllJobs);
  }

  return { restoredReport, restoredJobsCount };
}
