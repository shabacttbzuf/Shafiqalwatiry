import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import {
  OFFICIAL_REPO_URL,
  assertBranchExists,
  checkAndOptionallyPrepareCopilotDevBranch,
  execGit,
  listBranchesDetailed,
  resolveSafePath,
} from './gitEngine.ts';
import { loadAnalysisReport, type BranchClassification } from './analysisEngine.ts';
import { redactSecrets } from './jobStore.ts';

const execFileAsync = promisify(execFile);

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.workbench-workspaces');
const DATA_ROOT = path.resolve(process.cwd(), '.workbench-data');
const LEDGER_FILE = path.join(DATA_ROOT, 'merge-ledger.json');
const TEST_RUNS_FILE = path.join(DATA_ROOT, 'worktree-test-runs.json');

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
  category: 'unit-security' | 'permissions-isolation' | 'financial-inventory' | 'offline-sync' | 'migrations' | 'typecheck' | 'build';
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

export function getCopilotDevWorktreePath(): string {
  return resolveSafePath(WORKSPACES_ROOT, 'worktree-copilot-dev');
}

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmp, filePath);
}

export async function loadMergeLedger(): Promise<MergeLedgerEntry[]> {
  return readJsonSafe<MergeLedgerEntry[]>(LEDGER_FILE, []);
}

export async function loadWorktreeTestRuns(): Promise<WorktreeTestRunReport[]> {
  return readJsonSafe<WorktreeTestRunReport[]>(TEST_RUNS_FILE, []);
}

let ensureWorktreeQueue: Promise<CopilotDevWorkspaceInfo> | null = null;

export async function ensureCopilotDevWorktree(
  repoDir: string,
  options: { readToken?: string } = {}
): Promise<CopilotDevWorkspaceInfo> {
  if (ensureWorktreeQueue) {
    return ensureWorktreeQueue;
  }
  const run = (async (): Promise<CopilotDevWorkspaceInfo> => {
    const status = await checkAndOptionallyPrepareCopilotDevBranch(repoDir, {
      createIfMissing: true,
      readToken: options.readToken,
    });

    const worktreePath = getCopilotDevWorktreePath();
    let worktreeValid = false;
    try {
      await fs.access(path.join(worktreePath, '.git'));
      const headBranch = await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: worktreePath,
        allowNonZeroExit: true,
      });
      if (headBranch.exitCode === 0 && headBranch.stdout.trim() === 'copilot-dev') {
        worktreeValid = true;
      }
    } catch {
      worktreeValid = false;
    }

    if (!worktreeValid) {
      // Remove folder FIRST so `git worktree prune` immediately clears stale registration without deleting any branch
      await fs.rm(worktreePath, { recursive: true, force: true });
      await execGit(['worktree', 'prune'], { cwd: repoDir, allowNonZeroExit: true });
      await execGit(['worktree', 'add', worktreePath, 'copilot-dev'], {
        cwd: repoDir,
      });
    }

    const [headRes, mainRes, divRes, gitStatusRes] = await Promise.all([
      execGit(['rev-parse', 'HEAD'], { cwd: worktreePath }),
      execGit(['rev-parse', 'refs/heads/main'], { cwd: repoDir }),
      execGit(['rev-list', '--left-right', '--count', 'refs/heads/main...refs/heads/copilot-dev'], {
        cwd: repoDir,
      }),
      execGit(['status', '--porcelain'], { cwd: worktreePath }),
    ]);

    const divParts = divRes.stdout.trim().split(/\s+/);
    const behindMain = Number.parseInt(divParts[0] || '0', 10) || 0;
    const aheadOfMain = Number.parseInt(divParts[1] || '0', 10) || 0;

    let hasNodeModules = false;
    try {
      await fs.access(path.join(worktreePath, 'node_modules', '.bin', 'tsc'));
      hasNodeModules = true;
    } catch {
      hasNodeModules = false;
    }

    return {
      branchName: 'copilot-dev',
      resourceType: 'git-branch',
      supabaseNote:
        'هذا فرع Git محلي مستقل باسم copilot-dev داخل مساحة العمل، وهو منفصل تماماً عن فرع قاعدة البيانات Supabase copilot-dev.',
      worktreePath,
      headSha: headRes.stdout.trim(),
      mainSha: mainRes.stdout.trim(),
      aheadOfMain,
      behindMain,
      existsRemotely: status.existsRemotely,
      isClean: gitStatusRes.stdout.trim().length === 0,
      hasNodeModules,
    };
  })();

  ensureWorktreeQueue = run.finally(() => {
    ensureWorktreeQueue = null;
  });
  return ensureWorktreeQueue;
}

export async function listMergeCandidates(
  repoDir: string,
  options: { includeAllAhead?: boolean } = {}
): Promise<MergeCandidateItem[]> {
  const analysis = await loadAnalysisReport();
  const analysisMap = new Map(
    (analysis?.branches ?? []).map((b) => [b.branchName, b])
  );

  const allBranches = await listBranchesDetailed(repoDir, {
    baseBranch: 'main',
    includeDivergence: true,
  });

  const copilotExists =
    (await execGit(['show-ref', '--verify', '--quiet', 'refs/heads/copilot-dev'], {
      cwd: repoDir,
      allowNonZeroExit: true,
    })).exitCode === 0;

  const targetRef = copilotExists ? 'refs/heads/copilot-dev' : 'refs/heads/main';

  const candidates: MergeCandidateItem[] = [];
  const filteredBranches = allBranches.filter((b) => {
    if (b.name === 'main' || b.name === 'copilot-dev') return false;
    const analyzed = analysisMap.get(b.name);
    const classification: MergeCandidateItem['classification'] =
      analyzed?.classification ?? 'unclassified';
    return options.includeAllAhead
      ? b.ahead > 0
      : classification === 'ready' || classification === 'needs-adjustment';
  });

  const targetSha = (await execGit(['rev-parse', targetRef], { cwd: repoDir })).stdout.trim();

  const BATCH_SIZE = 10;
  for (let i = 0; i < filteredBranches.length; i += BATCH_SIZE) {
    const chunk = filteredBranches.slice(i, i + BATCH_SIZE);
    const chunkItems = await Promise.all(
      chunk.map(async (b): Promise<MergeCandidateItem> => {
        const analyzed = analysisMap.get(b.name);
        const classification: MergeCandidateItem['classification'] =
          analyzed?.classification ?? 'unclassified';

        const [aheadCopilotRes, cherryRes, mergeBaseRes] = await Promise.all([
          execGit(['rev-list', '--count', `${targetRef}..refs/heads/${b.name}`], {
            cwd: repoDir,
            allowNonZeroExit: true,
          }),
          execGit(['cherry', targetRef, `refs/heads/${b.name}`], {
            cwd: repoDir,
            allowNonZeroExit: true,
            timeoutMs: 15_000,
          }),
          execGit(['merge-base', targetSha, `refs/heads/${b.name}`], {
            cwd: repoDir,
            allowNonZeroExit: true,
          }),
        ]);

        const aheadOfCopilotDev = Number.parseInt(aheadCopilotRes.stdout.trim() || '0', 10) || 0;
        const unappliedCommits = cherryRes.stdout
          .split('\n')
          .filter((line) => line.startsWith('+ ')).length;

        let hasNetDiffVsCopilotDev = aheadOfCopilotDev > 0;
        let hasConflictWithCopilotDev = analyzed?.conflictsWithMain.hasConflict ?? false;
        const mb = mergeBaseRes.stdout.trim();
        if (mb) {
          const mt = await execGit(['merge-tree', mb, targetSha, `refs/heads/${b.name}`], {
            cwd: repoDir,
            allowNonZeroExit: true,
            timeoutMs: 12_000,
          });
          hasNetDiffVsCopilotDev = mt.stdout.trim().length > 0;
          hasConflictWithCopilotDev = mt.stdout.includes('<<<<<<<');
        }

        const alreadyAppliedToCopilotDev =
          (b.ahead > 0 && unappliedCommits === 0) || !hasNetDiffVsCopilotDev;

        const sensitiveDomains: string[] = [];
        if (analyzed?.domainImpacts.databaseRls.touched) sensitiveDomains.push('Database & RLS');
        if (analyzed?.domainImpacts.companyBranchIsolation.touched) sensitiveDomains.push('Company/Branch Isolation');
        if (analyzed?.domainImpacts.permissionsAuth.touched) sensitiveDomains.push('Permissions & Auth');
        if (analyzed?.domainImpacts.financialInventory.touched) sensitiveDomains.push('Financial & Inventory');
        if (analyzed?.domainImpacts.offlineSync.touched) sensitiveDomains.push('Offline Sync');

        return {
          branchName: b.name,
          classification,
          headSha: b.sha,
          aheadOfMain: b.ahead,
          behindMain: b.behind,
          aheadOfCopilotDev,
          alreadyAppliedToCopilotDev,
          hasNetDiffVsCopilotDev,
          affectedFilesCount: analyzed?.affectedFilesCount ?? 0,
          topFiles: (analyzed?.affectedFiles ?? []).slice(0, 6).map((f) => f.path),
          hasConflictWithCopilotDev,
          sensitiveDomains,
          classificationReason:
            analyzed?.classificationReason ?? `يتقدم عن main بـ ${b.ahead} التزاماً.`,
          recommendedAction: analyzed?.recommendedAction ?? 'معاينة التعديلات الفعلية قبل النقل.',
          uniqueCommits: analyzed?.uniqueCommits ?? [],
        };
      })
    );
    candidates.push(...chunkItems);
  }

  return candidates;
}

function evaluateSensitivity(
  files: Array<{ status: string; path: string }>,
  patch: string
): TransferSensitivityFlags {
  const warnings: string[] = [];
  const touchesDatabaseMigrations = files.some((f) =>
    /supabase\/migrations|drizzle|\.sql$/i.test(f.path)
  );
  const touchesRlsOrAuth =
    files.some((f) => /auth|permission|role|security|rls|policy/i.test(f.path)) ||
    /CREATE POLICY|ALTER TABLE|SECURITY DEFINER|ROW LEVEL SECURITY/i.test(patch);
  const touchesFinancialOrInventory = files.some((f) =>
    /cash|payment|pos|order|receipt|inventory|stock|payroll|ledger|promotion/i.test(f.path)
  );
  const touchesCompanyBranchIsolation =
    files.some((f) => /company|branch|tenant|switcher|scope/i.test(f.path)) ||
    /company_id|branch_id/i.test(patch);
  const touchesDeletions = files.some((f) => f.status === 'D');

  if (touchesDatabaseMigrations) {
    warnings.push('يمس ملفات ترحيل قاعدة البيانات (يجب عدم تطبيقها على Supabase production).');
  }
  if (touchesRlsOrAuth) {
    warnings.push('يمس الصلاحيات أو سياسات RLS أو التحقق الأمني.');
  }
  if (touchesFinancialOrInventory) {
    warnings.push('يمس العمليات المالية أو المخزنية أو منع تكرار المعاملات.');
  }
  if (touchesCompanyBranchIsolation) {
    warnings.push('يمس عزل الشركات والفروع (company_id / branch_id).');
  }
  if (touchesDeletions) {
    warnings.push('يحتوي على حذف ملفات — يتطلب تأكيداً صريحاً بعد المعاينة.');
  }

  const requiresSpecializedReview =
    touchesDatabaseMigrations ||
    touchesRlsOrAuth ||
    touchesFinancialOrInventory ||
    touchesCompanyBranchIsolation ||
    touchesDeletions;

  return {
    touchesDatabaseMigrations,
    touchesRlsOrAuth,
    touchesFinancialOrInventory,
    touchesCompanyBranchIsolation,
    touchesDeletions,
    requiresSpecializedReview,
    warnings,
  };
}

async function createTempPreviewWorktree(repoDir: string): Promise<string> {
  const previewDir = resolveSafePath(
    WORKSPACES_ROOT,
    `preview-merge-${crypto.randomUUID().slice(0, 8)}`
  );
  await execGit(['worktree', 'add', '--detach', previewDir, 'refs/heads/copilot-dev'], {
    cwd: repoDir,
  });
  return previewDir;
}

async function cleanupTempPreviewWorktree(repoDir: string, previewDir: string): Promise<void> {
  await fs.rm(previewDir, { recursive: true, force: true });
  await execGit(['worktree', 'prune'], { cwd: repoDir, allowNonZeroExit: true });
}

async function stageTransferInWorktree(
  worktreeDir: string,
  repoDir: string,
  options: {
    sourceBranch: string;
    mode: 'merge' | 'cherry-pick' | 'selective-files';
    commitShas?: string[];
    filePaths?: string[];
  }
): Promise<{
  startSha: string;
  hasConflicts: boolean;
  conflictingFiles: string[];
  conflictDetails: ConflictDetail[];
  sourceCommitShas: string[];
}> {
  const cleanSource = await assertBranchExists(repoDir, options.sourceBranch);
  const startSha = (await execGit(['rev-parse', 'HEAD'], { cwd: worktreeDir })).stdout.trim();

  // Ensure local git user identity inside worktree config only (for temporary cherry-pick commits before soft-reset)
  await execGit(['config', 'user.name', 'CleanCode Workbench'], { cwd: worktreeDir });
  await execGit(['config', 'user.email', 'workbench@cleancode.local'], { cwd: worktreeDir });

  // Determine source commits relative to copilot-dev
  const logRes = await execGit(
    ['rev-list', '--reverse', `HEAD..refs/heads/${cleanSource}`],
    { cwd: worktreeDir, allowNonZeroExit: true }
  );
  const availableCommits = logRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean);

  let sourceCommitShas = availableCommits;
  if (options.mode === 'cherry-pick' && options.commitShas && options.commitShas.length > 0) {
    sourceCommitShas = options.commitShas.map((s) => s.trim()).filter((s) => /^[0-9a-f]{7,40}$/i.test(s));
  }

  let hasConflicts = false;

  if (options.mode === 'merge') {
    const res = await execGit(['merge', '--no-commit', '--no-ff', `refs/heads/${cleanSource}`], {
      cwd: worktreeDir,
      allowNonZeroExit: true,
    });
    if (res.exitCode !== 0) {
      hasConflicts = true;
    }
  } else if (options.mode === 'cherry-pick') {
    if (sourceCommitShas.length === 0) {
      throw new Error(`No unique commits to cherry-pick from "${cleanSource}" onto copilot-dev.`);
    }
    if (sourceCommitShas.length === 1) {
      const res = await execGit(['cherry-pick', '--no-commit', sourceCommitShas[0]], {
        cwd: worktreeDir,
        allowNonZeroExit: true,
      });
      if (res.exitCode !== 0) {
        hasConflicts = true;
      }
    } else {
      // Apply sequentially cleanly, then soft-reset back to startSha if no conflicts so all edits stay staged
      for (const sha of sourceCommitShas) {
        const res = await execGit(['cherry-pick', sha], {
          cwd: worktreeDir,
          allowNonZeroExit: true,
        });
        if (res.exitCode !== 0) {
          hasConflicts = true;
          break;
        }
      }
      if (!hasConflicts) {
        await execGit(['reset', '--soft', startSha], { cwd: worktreeDir });
      }
    }
  } else if (options.mode === 'selective-files') {
    const requested = (options.filePaths ?? []).map((p) => p.replace(/^\/+/, '')).filter(Boolean);
    if (requested.length === 0) {
      throw new Error('Select at least one file for selective-files transfer.');
    }
    for (const fp of requested) {
      if (fp.includes('..') || fp.includes('\0')) {
        throw new Error(`Invalid file path: ${fp}`);
      }
      const lsRes = await execGit(
        ['ls-tree', '-r', '--name-only', `refs/heads/${cleanSource}`, '--', fp],
        { cwd: worktreeDir, allowNonZeroExit: true }
      );
      if (!lsRes.stdout.trim()) {
        throw new Error(`File "${fp}" does not exist on branch "${cleanSource}" (automatic deletion blocked).`);
      }
      await execGit(['checkout', `refs/heads/${cleanSource}`, '--', fp], {
        cwd: worktreeDir,
      });
    }
  }

  const unmergedRes = await execGit(['diff', '--name-only', '--diff-filter=U'], {
    cwd: worktreeDir,
    allowNonZeroExit: true,
  });
  const conflictingFiles = unmergedRes.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (conflictingFiles.length > 0) {
    hasConflicts = true;
  }

  const conflictDetails: ConflictDetail[] = [];
  for (const fp of conflictingFiles.slice(0, 12)) {
    const [oursRes, theirsRes, diskContent] = await Promise.all([
      execGit(['show', `:2:${fp}`], { cwd: worktreeDir, allowNonZeroExit: true }),
      execGit(['show', `:3:${fp}`], { cwd: worktreeDir, allowNonZeroExit: true }),
      fs.readFile(resolveSafePath(worktreeDir, fp), 'utf8').catch(() => ''),
    ]);
    conflictDetails.push({
      filePath: fp,
      oursContent: oursRes.stdout,
      theirsContent: theirsRes.stdout,
      mergedWithMarkers: diskContent,
    });
  }

  return {
    startSha,
    hasConflicts,
    conflictingFiles,
    conflictDetails,
    sourceCommitShas,
  };
}

export async function previewSelectiveTransfer(
  repoDir: string,
  options: {
    sourceBranch: string;
    mode: 'merge' | 'cherry-pick' | 'selective-files';
    commitShas?: string[];
    filePaths?: string[];
  }
): Promise<MergePreviewResult> {
  await ensureCopilotDevWorktree(repoDir);
  const previewDir = await createTempPreviewWorktree(repoDir);

  try {
    const staged = await stageTransferInWorktree(previewDir, repoDir, options);

    const [statusRes, numstatRes, patchRes] = await Promise.all([
      execGit(['diff', '--cached', '--name-status'], { cwd: previewDir, allowNonZeroExit: true }),
      execGit(['diff', '--cached', '--numstat'], { cwd: previewDir, allowNonZeroExit: true }),
      execGit(['diff', '--cached', '--unified=3'], {
        cwd: previewDir,
        allowNonZeroExit: true,
        timeoutMs: 45_000,
      }),
    ]);

    const workStatusRes = await execGit(['status', '--porcelain'], {
      cwd: previewDir,
      allowNonZeroExit: true,
    });

    const statMap = new Map<string, { additions: number; deletions: number }>();
    for (const line of numstatRes.stdout.split('\n').filter(Boolean)) {
      const [addRaw = '0', delRaw = '0', ...p] = line.split('\t');
      const fp = p[p.length - 1] || '';
      if (fp) {
        statMap.set(fp, {
          additions: addRaw === '-' ? 0 : Number.parseInt(addRaw, 10) || 0,
          deletions: delRaw === '-' ? 0 : Number.parseInt(delRaw, 10) || 0,
        });
      }
    }

    const affectedMap = new Map<
      string,
      { status: string; path: string; additions: number; deletions: number }
    >();
    for (const line of statusRes.stdout.split('\n').filter(Boolean)) {
      const parts = line.split('\t');
      const status = (parts[0] || 'M').charAt(0);
      const fp = parts[parts.length - 1] || '';
      if (fp) {
        const counts = statMap.get(fp) ?? { additions: 0, deletions: 0 };
        affectedMap.set(fp, { status, path: fp, ...counts });
      }
    }
    for (const cf of staged.conflictingFiles) {
      if (!affectedMap.has(cf)) {
        affectedMap.set(cf, { status: 'U', path: cf, additions: 0, deletions: 0 });
      }
    }
    for (const line of workStatusRes.stdout.split('\n').filter(Boolean)) {
      const fp = line.slice(3).trim();
      if (fp && !affectedMap.has(fp)) {
        affectedMap.set(fp, { status: line.slice(0, 2).trim() || 'M', path: fp, additions: 0, deletions: 0 });
      }
    }

    const affectedFiles = Array.from(affectedMap.values());
    const MAX_PATCH = 200_000;
    const rawPatch =
      patchRes.stdout.trim().length > 0
        ? patchRes.stdout
        : staged.conflictDetails
            .map((c) => `--- conflict: ${c.filePath}\n${c.mergedWithMarkers.slice(0, 12000)}`)
            .join('\n\n');
    const patchTruncated = rawPatch.length > MAX_PATCH;
    const patchPreview = patchTruncated ? rawPatch.slice(0, MAX_PATCH) : rawPatch;
    const sensitivity = evaluateSensitivity(affectedFiles, patchPreview);

    return {
      previewId: `prev-${Date.now()}`,
      sourceBranch: options.sourceBranch,
      targetBranch: 'copilot-dev',
      mode: options.mode,
      requestedCommits: options.commitShas ?? [],
      requestedFiles: options.filePaths ?? [],
      canApplyCleanly: !staged.hasConflicts && affectedFiles.length > 0,
      hasConflicts: staged.hasConflicts,
      conflictingFiles: staged.conflictingFiles,
      conflictDetails: staged.conflictDetails,
      affectedFiles,
      patchPreview,
      patchTruncated,
      sensitivity,
      sourceCommitShas: staged.sourceCommitShas,
    };
  } finally {
    await cleanupTempPreviewWorktree(repoDir, previewDir);
  }
}

export async function applySelectiveTransferToCopilotDev(
  repoDir: string,
  options: {
    sourceBranch: string;
    mode: 'merge' | 'cherry-pick' | 'selective-files';
    commitShas?: string[];
    filePaths?: string[];
    confirmedByUser: boolean;
    reviewedSensitiveChanges?: boolean;
    resolvedFiles?: Record<string, string>;
    note?: string;
  }
): Promise<MergeLedgerEntry> {
  if (!options.confirmedByUser) {
    throw new Error('Explicit user confirmation (confirmedByUser=true) is required before modifying copilot-dev.');
  }

  const preview = await previewSelectiveTransfer(repoDir, {
    sourceBranch: options.sourceBranch,
    mode: options.mode,
    commitShas: options.commitShas,
    filePaths: options.filePaths,
  });

  if (preview.affectedFiles.length === 0 && !preview.hasConflicts) {
    throw new Error('No net changes to transfer onto copilot-dev.');
  }

  if (preview.sensitivity.requiresSpecializedReview && !options.reviewedSensitiveChanges) {
    throw new Error(
      `Specialized review confirmation required before transferring sensitive changes: ${preview.sensitivity.warnings.join(' | ')}`
    );
  }

  if (preview.hasConflicts) {
    const resolvedKeys = new Set(Object.keys(options.resolvedFiles ?? {}));
    const unresolved = preview.conflictingFiles.filter((f) => !resolvedKeys.has(f));
    if (unresolved.length > 0) {
      throw new Error(
        `Unresolved conflicts remain in: ${unresolved.join(', ')}. Provide conflict resolutions before applying.`
      );
    }
  }

  const wsInfo = await ensureCopilotDevWorktree(repoDir);
  if (!wsInfo.isClean) {
    throw new Error('copilot-dev worktree has uncommitted changes. Clean or commit them before applying a new transfer.');
  }

  const worktreeDir = wsInfo.worktreePath;
  let rollbackSha = wsInfo.headSha;
  try {
    const staged = await stageTransferInWorktree(worktreeDir, repoDir, options);
    rollbackSha = staged.startSha;

    let conflictsResolvedCount = 0;
    if (staged.hasConflicts && options.resolvedFiles) {
      for (const [fp, content] of Object.entries(options.resolvedFiles)) {
        if (content.includes('<<<<<<<') && content.includes('>>>>>>>')) {
          throw new Error(`Conflict markers still present in resolution for "${fp}".`);
        }
        const absTarget = resolveSafePath(worktreeDir, fp);
        await fs.mkdir(path.dirname(absTarget), { recursive: true });
        await fs.writeFile(absTarget, content, 'utf8');
        await execGit(['add', '--', fp], { cwd: worktreeDir });
        conflictsResolvedCount += 1;
      }
    }

    const commitMsg = [
      `chore(copilot-dev): selective ${options.mode} from ${options.sourceBranch}`,
      '',
      `Source-Branch: ${options.sourceBranch}`,
      `Source-Commits: ${preview.sourceCommitShas.slice(0, 10).join(', ') || 'head'}`,
      `Sensitive-Reviewed: ${Boolean(options.reviewedSensitiveChanges)}`,
      options.note ? `Note: ${options.note}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    await execGit(['commit', '-m', commitMsg], { cwd: worktreeDir });
    const newHead = (await execGit(['rev-parse', 'HEAD'], { cwd: worktreeDir })).stdout.trim();

    const entry: MergeLedgerEntry = {
      id: `merge-${Date.now()}`,
      timestamp: new Date().toISOString(),
      sourceBranch: options.sourceBranch,
      sourceCommitShas: preview.sourceCommitShas,
      targetBranch: 'copilot-dev',
      appliedCommitSha: newHead,
      mode: options.mode,
      affectedFiles: preview.affectedFiles.map((f) => f.path),
      sensitiveReviewed: Boolean(options.reviewedSensitiveChanges),
      conflictsResolvedCount,
      note: options.note || '',
    };

    const ledger = await loadMergeLedger();
    ledger.unshift(entry);
    await writeJsonAtomic(LEDGER_FILE, ledger);

    return entry;
  } catch (err) {
    await execGit(['merge', '--abort'], { cwd: worktreeDir, allowNonZeroExit: true });
    await execGit(['cherry-pick', '--abort'], { cwd: worktreeDir, allowNonZeroExit: true });
    await execGit(['reset', '--mixed', rollbackSha], { cwd: worktreeDir, allowNonZeroExit: true });
    await execGit(['checkout', '--', '.'], { cwd: worktreeDir, allowNonZeroExit: true });
    await execGit(['clean', '-fd'], { cwd: worktreeDir, allowNonZeroExit: true });
    throw err;
  }
}

export async function suggestConflictResolutionWithGemini(
  conflict: ConflictDetail,
  sourceBranch: string
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const prompt = `You are a senior TypeScript & PostgreSQL/Supabase engineer merging branch "${sourceBranch}" into "copilot-dev" for a Restaurant Management System.
Resolve the conflict in file "${conflict.filePath}" carefully, preserving ALL security checks (RLS, company_id/branch_id isolation, idempotency, permission gates) and ALL existing features from both sides without dropping functionality.
Return ONLY the resolved file content with NO markdown fences and NO conflict markers.

=== OURS (copilot-dev) ===
${conflict.oursContent.slice(0, 20_000)}

=== THEIRS (${sourceBranch}) ===
${conflict.theirsContent.slice(0, 20_000)}
`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
  });

  return (response.text ?? '').replace(/^```[a-z]*\n/i, '').replace(/\n```$/i, '');
}

async function runCmdInWorktree(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000
): Promise<{ ok: boolean; exitCode: number; durationMs: number; output: string }> {
  const start = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, CI: 'true', LC_ALL: 'C' },
    });
    return {
      ok: true,
      exitCode: 0,
      durationMs: Date.now() - start,
      output: redactSecrets([stdout, stderr].filter(Boolean).join('\n')).slice(-6000),
    };
  } catch (err: any) {
    const stdout = typeof err?.stdout === 'string' ? err.stdout : '';
    const stderr = typeof err?.stderr === 'string' ? err.stderr : String(err?.message ?? err);
    return {
      ok: false,
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      durationMs: Date.now() - start,
      output: redactSecrets([stdout, stderr].filter(Boolean).join('\n')).slice(-6000),
    };
  }
}

export async function runWorktreeVerificationSuite(
  repoDir: string,
  options: { installDepsIfNeeded?: boolean; runFullNodeTests?: boolean } = {}
): Promise<WorktreeTestRunReport> {
  const ws = await ensureCopilotDevWorktree(repoDir);
  const cwd = ws.worktreePath;
  const results: WorktreeSuiteItemResult[] = [];

  // Optional dependency install inside isolated worktree via bun
  if (options.installDepsIfNeeded && !ws.hasNodeModules) {
    const installRes = await runCmdInWorktree('bun', ['install', '--frozen-lockfile'], cwd, 240_000);
    results.push({
      name: 'تثبيت الحزم المعزول داخل Worktree (bun install)',
      category: 'build',
      command: 'bun install --frozen-lockfile',
      ok: installRes.ok,
      exitCode: installRes.exitCode,
      durationMs: installRes.durationMs,
      output: installRes.output,
    });
  }

  let hasDeps = false;
  try {
    await fs.access(path.join(cwd, 'node_modules', '.bin', 'tsc'));
    hasDeps = true;
  } catch {
    hasDeps = false;
  }

  // 1. TypeScript check
  if (hasDeps) {
    const tscRes = await runCmdInWorktree(path.join(cwd, 'node_modules', '.bin', 'tsc'), ['--noEmit'], cwd);
    results.push({
      name: 'فحص الأنواع TypeScript (tsc --noEmit)',
      category: 'typecheck',
      command: 'tsc --noEmit',
      ...tscRes,
    });
  } else {
    results.push({
      name: 'فحص الأنواع TypeScript (tsc --noEmit)',
      category: 'typecheck',
      command: 'tsc --noEmit',
      ok: false,
      skipped: true,
      exitCode: -1,
      durationMs: 0,
      output: 'node_modules غير مثبتة بعد في worktree-copilot-dev؛ شغّل مع خيار تثبيت الحزم لتفعيل tsc وbuild.',
    });
  }

  // 2. Vite Build
  if (hasDeps) {
    const buildRes = await runCmdInWorktree(
      path.join(cwd, 'node_modules', '.bin', 'vite'),
      ['build'],
      cwd,
      180_000
    );
    // TanStack Router plugin rewrites tracked src/routeTree.gen.ts during vite build; restore it so worktree stays clean
    if (ws.isClean) {
      await execGit(['checkout', '--', 'src/routeTree.gen.ts'], {
        cwd,
        allowNonZeroExit: true,
      });
    }
    results.push({
      name: 'اختبار البناء الإنتاجي (vite build)',
      category: 'build',
      command: 'vite build',
      ...buildRes,
    });
  } else {
    results.push({
      name: 'اختبار البناء الإنتاجي (vite build)',
      category: 'build',
      command: 'vite build',
      ok: false,
      skipped: true,
      exitCode: -1,
      durationMs: 0,
      output: 'node_modules غير مثبتة بعد في worktree-copilot-dev.',
    });
  }

  // 3. Domain-targeted real node --test suites (run directly with Node 22!)
  const domainGroups: Array<{
    name: string;
    category: WorktreeSuiteItemResult['category'];
    files: string[];
  }> = [
    {
      name: 'اختبارات الصلاحيات وعزل الشركات والفروع',
      category: 'permissions-isolation',
      files: [
        'tests/company-branch-isolation.test.mjs',
        'tests/company-branch-scope.test.mjs',
        'tests/user-company-scope.test.mjs',
        'tests/permission-enforcement.test.mjs',
        'tests/action-permission-gates.test.mjs',
        'tests/route-permission-guard.test.mjs',
      ],
    },
    {
      name: 'اختبارات العمليات المالية والمخزون ومنع التكرار',
      category: 'financial-inventory',
      files: [
        'tests/cash-session-company-scope.test.mjs',
        'tests/customer-payment-idempotency.test.mjs',
        'tests/inventory-balance-rpc-only.test.mjs',
        'tests/inventory-permission-guard.test.mjs',
        'tests/expense-deletion-protection.test.mjs',
        'tests/product-deletion-protection.test.mjs',
      ],
    },
    {
      name: 'اختبارات المزامنة دون إنترنت',
      category: 'offline-sync',
      files: [
        'tests/offline-sync.test.mjs',
        'tests/offline-pos-cache.test.mjs',
        'tests/offline-pwa.test.mjs',
      ],
    },
    {
      name: 'اختبارات أمان الترحيلات (security-phase-1-migration)',
      category: 'migrations',
      files: ['tests/security-phase-1-migration.test.mjs'],
    },
    {
      name: 'اختبار تطابق COMPLETE_DATABASE.sql مع الترحيلات',
      category: 'migrations',
      files: ['tests/migration-snapshot-consistency.test.mjs'],
    },
  ];

  for (const grp of domainGroups) {
    const existingFiles: string[] = [];
    for (const rel of grp.files) {
      try {
        await fs.access(resolveSafePath(cwd, rel));
        existingFiles.push(rel);
      } catch {
        // File might not exist on this branch snapshot
      }
    }
    if (existingFiles.length === 0) {
      results.push({
        name: grp.name,
        category: grp.category,
        command: `node --test ${grp.files.join(' ')}`,
        ok: false,
        skipped: true,
        exitCode: -1,
        durationMs: 0,
        output: 'لم يُعثر على ملفات الاختبار المستهدفة.',
      });
      continue;
    }

    const testRes = await runCmdInWorktree(
      'node',
      ['--test', '--test-timeout=30000', ...existingFiles],
      cwd,
      90_000
    );
    results.push({
      name: grp.name,
      category: grp.category,
      command: `node --test --test-timeout=30000 ${existingFiles.join(' ')}`,
      ...testRes,
    });
  }

  if (options.runFullNodeTests) {
    const testDir = resolveSafePath(cwd, 'tests');
    const entries = await fs.readdir(testDir).catch(() => []);
    const allMjs = entries.filter((f) => f.endsWith('.test.mjs')).map((f) => `tests/${f}`);
    if (allMjs.length > 0) {
      const fullRes = await runCmdInWorktree(
        'node',
        ['--test', '--test-timeout=30000', ...allMjs],
        cwd,
        120_000
      );
      results.push({
        name: `مجموعة الاختبارات الكاملة (${allMjs.length} ملفاً)`,
        category: 'unit-security',
        command: `node --test --test-timeout=30000 tests/*.test.mjs`,
        ...fullRes,
      });
    }
  }

  const passedChecks = results.filter((r) => r.ok && !r.skipped).length;
  const failedChecks = results.filter((r) => !r.ok && !r.skipped).length;
  const skippedChecks = results.filter((r) => Boolean(r.skipped)).length;

  const report: WorktreeTestRunReport = {
    runId: `test-${Date.now()}`,
    timestamp: new Date().toISOString(),
    worktreeBranch: 'copilot-dev',
    headSha: ws.headSha,
    totalChecks: results.length,
    passedChecks,
    failedChecks,
    skippedChecks,
    allPassed: failedChecks === 0 && passedChecks > 0 && skippedChecks === 0,
    results,
  };

  const runs = await loadWorktreeTestRuns();
  runs.unshift(report);
  await writeJsonAtomic(TEST_RUNS_FILE, runs.slice(0, 20));

  return report;
}
