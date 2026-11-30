import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import {
  type BranchInfo,
  type BundleVerificationReport,
  type CopilotDevBranchStatus,
  type FsckReport,
  type GitCompatibilityReport,
  type Phase1VerificationReport,
  type RefComparisonReport,
  type WorktreeTestReport,
  redactSecrets,
} from './jobStore.ts';

const execFileAsync = promisify(execFile);

export const OFFICIAL_REPO_SLUG = 'shabacttbzuf/clean-code-cloud';
export const OFFICIAL_REPO_URL = `https://github.com/${OFFICIAL_REPO_SLUG}.git`;

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.workbench-workspaces');
const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export interface ExecGitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export function assertOfficialRepoInput(repoInput?: string): string {
  if (!repoInput || !repoInput.trim()) {
    return OFFICIAL_REPO_URL;
  }
  const normalized = repoInput
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');

  if (normalized.toLowerCase() !== OFFICIAL_REPO_SLUG.toLowerCase()) {
    throw new Error(
      `Repository access restricted exclusively to "${OFFICIAL_REPO_SLUG}". Received "${redactSecrets(repoInput)}".`
    );
  }
  return OFFICIAL_REPO_URL;
}

export function resolveSafePath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)
  ) {
    throw new Error('Security Error: Path traversal outside isolated workspace blocked.');
  }
  return resolvedTarget;
}

const FORBIDDEN_GIT_SUBCOMMANDS = new Set(['push', 'daemon', 'filter-branch']);

function assertSafeGitArgs(args: string[]): void {
  if (args.length === 0) {
    throw new Error('Git arguments cannot be empty.');
  }
  const subcommand = args.find((a) => !a.startsWith('-'));
  if (subcommand && FORBIDDEN_GIT_SUBCOMMANDS.has(subcommand)) {
    throw new Error(`Security Error: Forbidden Git subcommand "${subcommand}" blocked in Phase 1.`);
  }
  if (args.includes('--force') || args.includes('-f') && subcommand === 'branch') {
    throw new Error('Security Error: Destructive force flags on branches are blocked.');
  }
  if (subcommand === 'branch' && (args.includes('-D') || args.includes('-d') || args.includes('--delete'))) {
    throw new Error('Security Error: Deleting branches is strictly prohibited.');
  }
  if (subcommand === 'reset' && args.includes('--hard')) {
    throw new Error('Security Error: git reset --hard is prohibited.');
  }
}

export async function execGit(
  args: string[],
  options: {
    cwd?: string;
    timeoutMs?: number;
    readToken?: string;
    allowNonZeroExit?: boolean;
  } = {}
): Promise<ExecGitResult> {
  assertSafeGitArgs(args);

  const finalArgs: string[] = [];
  if (options.readToken && options.readToken.trim()) {
    // Ephemeral in-memory header for GitHub Read access only; never persisted to .git/config
    const basicCred = Buffer.from(`x-access-token:${options.readToken.trim()}`, 'utf8').toString(
      'base64'
    );
    finalArgs.push('-c', `http.extraHeader=AUTHORIZATION: Basic ${basicCred}`);
  }
  finalArgs.push(...args);

  try {
    const { stdout, stderr } = await execFileAsync('git', finalArgs, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER_BYTES,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C',
      },
    });
    return {
      stdout: stdout ?? '',
      stderr: stderr ?? '',
      exitCode: 0,
    };
  } catch (err: any) {
    const exitCode = typeof err?.code === 'number' ? err.code : 1;
    const stdout = typeof err?.stdout === 'string' ? err.stdout : '';
    const stderr = typeof err?.stderr === 'string' ? err.stderr : String(err?.message ?? err);
    if (options.allowNonZeroExit) {
      return { stdout, stderr, exitCode };
    }
    throw new Error(
      `Git command failed (exit ${exitCode}) for "git ${args[0]}": ${redactSecrets(stderr || stdout)}`
    );
  }
}

export async function checkGitCompatibility(): Promise<GitCompatibilityReport> {
  const versionRes = await execGit(['--version']);
  const raw = versionRes.stdout.trim();
  const match = raw.match(/git version (\d+)\.(\d+)\.(\d+)/i);
  const major = match ? Number(match[1]) : 0;
  const minor = match ? Number(match[2]) : 0;
  const patch = match ? Number(match[3]) : 0;

  const mergeTreeMode: GitCompatibilityReport['mergeTreeMode'] =
    major > 2 || (major === 2 && minor >= 38) ? 'write-tree-2.38+' : 'three-arg-2.34';

  const worktreeHelp = await execGit(['worktree', '-h'], { allowNonZeroExit: true });
  const bundleHelp = await execGit(['bundle', '-h'], { allowNonZeroExit: true });
  const fsckHelp = await execGit(['fsck', '-h'], { allowNonZeroExit: true });

  return {
    gitVersion: raw,
    major,
    minor,
    patch,
    mergeTreeMode,
    supportsMirrorClone: major >= 2,
    supportsBundleVerify: (bundleHelp.stdout + bundleHelp.stderr).includes('verify'),
    supportsWorktree: (worktreeHelp.stdout + worktreeHelp.stderr).includes('add'),
    supportsFsck: (fsckHelp.stdout + fsckHelp.stderr).includes('full'),
  };
}

export async function ensureWorkspacesRoot(): Promise<void> {
  await fs.mkdir(WORKSPACES_ROOT, { recursive: true });
}

export async function importOfficialRepoFromGitHub(options: {
  repoInput?: string;
  readToken?: string;
  onLog?: (msg: string) => void;
}): Promise<{
  repoDir: string;
  branches: BranchInfo[];
  tagCount: number;
  totalRefsCount: number;
  totalCommitsCount: number;
  fsck: FsckReport;
}> {
  const repoUrl = assertOfficialRepoInput(options.repoInput);
  await ensureWorkspacesRoot();

  const repoDir = resolveSafePath(WORKSPACES_ROOT, 'github-official-clean-code-cloud.git');
  let alreadyExists = false;
  try {
    await fs.access(path.join(repoDir, 'HEAD'));
    alreadyExists = true;
  } catch {
    alreadyExists = false;
  }

  if (!alreadyExists) {
    options.onLog?.(`Initializing isolated bare repository at ${repoDir}`);
    await fs.mkdir(repoDir, { recursive: true });
    await execGit(['init', '--bare', repoDir]);
  } else {
    options.onLog?.(`Refreshing existing isolated mirror at ${repoDir}`);
  }

  let localCopilotDevSha: string | null = null;
  if (alreadyExists) {
    const prevCopilot = await execGit(['rev-parse', '--verify', 'refs/heads/copilot-dev'], {
      cwd: repoDir,
      allowNonZeroExit: true,
    });
    if (prevCopilot.exitCode === 0) {
      localCopilotDevSha = prevCopilot.stdout.trim();
    }
  }

  options.onLog?.(`Fetching all branches and tags from ${OFFICIAL_REPO_SLUG} (non-destructive)`);
  await execGit(
    [
      'fetch',
      '--prune',
      repoUrl,
      '+refs/heads/*:refs/heads/*',
      '+refs/tags/*:refs/tags/*',
    ],
    {
      cwd: repoDir,
      readToken: options.readToken,
      timeoutMs: 300_000,
    }
  );

  // Restore local-only copilot-dev branch if mirror --prune removed it
  if (localCopilotDevSha) {
    const afterCopilot = await execGit(['show-ref', '--verify', '--quiet', 'refs/heads/copilot-dev'], {
      cwd: repoDir,
      allowNonZeroExit: true,
    });
    if (afterCopilot.exitCode !== 0) {
      await execGit(['branch', 'copilot-dev', localCopilotDevSha], { cwd: repoDir });
    }
  }

  // Set HEAD cleanly to main if refs/heads/main exists
  const mainCheck = await execGit(['show-ref', '--verify', '--quiet', 'refs/heads/main'], {
    cwd: repoDir,
    allowNonZeroExit: true,
  });
  if (mainCheck.exitCode === 0) {
    await execGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: repoDir });
  }

  const inspection = await inspectBareRepository(repoDir, options.onLog);
  return {
    repoDir,
    ...inspection,
  };
}

export async function inspectBareRepository(
  repoDir: string,
  onLog?: (msg: string) => void
): Promise<{
  branches: BranchInfo[];
  tagCount: number;
  totalRefsCount: number;
  totalCommitsCount: number;
  fsck: FsckReport;
}> {
  onLog?.('Enumerating all branches dynamically via git for-each-ref');
  const branchRes = await execGit(
    [
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname:short)\t%(objectname)\t%(committerdate:iso8601)\t%(subject)',
      'refs/heads',
    ],
    { cwd: repoDir }
  );

  const branches: BranchInfo[] = branchRes.stdout
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map((line) => {
      const [name = '', sha = '', committerDate = '', ...subjectParts] = line.split('\t');
      return {
        name,
        sha,
        committerDate,
        subject: subjectParts.join('\t'),
      };
    });

  const tagRes = await execGit(['for-each-ref', '--format=%(refname:short)', 'refs/tags'], {
    cwd: repoDir,
  });
  const tagCount = tagRes.stdout.split('\n').filter((l) => l.trim()).length;

  const allRefsRes = await execGit(['show-ref'], { cwd: repoDir, allowNonZeroExit: true });
  const totalRefsCount = allRefsRes.stdout.split('\n').filter((l) => l.trim()).length;

  const commitsRes = await execGit(['rev-list', '--all', '--count'], {
    cwd: repoDir,
    allowNonZeroExit: true,
  });
  const totalCommitsCount = Number.parseInt(commitsRes.stdout.trim() || '0', 10) || 0;

  onLog?.(`Running git fsck --full --no-dangling across ${branches.length} branches and ${totalCommitsCount} commits`);
  const fsck = await runGitFsck(repoDir);

  return {
    branches,
    tagCount,
    totalRefsCount,
    totalCommitsCount,
    fsck,
  };
}

export async function runGitFsck(repoDir: string): Promise<FsckReport> {
  const res = await execGit(['fsck', '--full', '--no-dangling'], {
    cwd: repoDir,
    allowNonZeroExit: true,
    timeoutMs: 180_000,
  });
  const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n');
  const issueLines = combined
    .split('\n')
    .filter((line) => /\b(error|broken|missing|corrupt|bad)\b/i.test(line));

  return {
    ok: res.exitCode === 0 && issueLines.length === 0,
    exitCode: res.exitCode,
    checkedAt: new Date().toISOString(),
    summary: combined || 'git fsck --full --no-dangling completed with 0 errors.',
    issueCount: issueLines.length,
  };
}

export async function validateZipIsFullRepo(zipPath: string): Promise<{
  isFullRepo: boolean;
  entryCount: number;
  hasGitDir: boolean;
  hasRefs: boolean;
  reason: string;
}> {
  const safeZipPath = path.resolve(zipPath);
  const { stdout } = await execFileAsync('/usr/bin/unzip', ['-Z1', safeZipPath], {
    timeout: 60_000,
    maxBuffer: MAX_BUFFER_BYTES,
  });
  const entries = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const hasGitHead = entries.some((e) => /(^|\/)\.git\/HEAD$/.test(e));
  const hasRefs = entries.some((e) =>
    /(^|\/)\.git\/(refs\/|packed-refs$)/.test(e)
  );

  if (!hasGitHead || !hasRefs) {
    return {
      isFullRepo: false,
      entryCount: entries.length,
      hasGitDir: hasGitHead,
      hasRefs,
      reason:
        'تم رفض أرشيف ZIP: هذا الملف يحتوي على ملفات شجرة العمل فقط (مثل لقطة فرع main) ولا يتضمن مجلد .git الكامل وسجل الفروع، لذا لا يُعتبر مستودع Git كاملاً.',
    };
  }

  return {
    isFullRepo: true,
    entryCount: entries.length,
    hasGitDir: true,
    hasRefs: true,
    reason: 'أرشيف ZIP يحتوي على مجلد .git ومراجع الفروع.',
  };
}

export async function importAndVerifyBundle(options: {
  bundlePath: string;
  sourceName: string;
  onLog?: (msg: string) => void;
}): Promise<{
  bundleRepoDir: string;
  verification: BundleVerificationReport;
  branches: BranchInfo[];
  tagCount: number;
  totalRefsCount: number;
  totalCommitsCount: number;
  fsck: FsckReport;
}> {
  await ensureWorkspacesRoot();
  const safeBundlePath = path.resolve(options.bundlePath);
  const bundleRepoDir = resolveSafePath(
    WORKSPACES_ROOT,
    `bundle-verify-${crypto.randomUUID().slice(0, 8)}.git`
  );

  await fs.mkdir(bundleRepoDir, { recursive: true });
  await execGit(['init', '--bare', bundleRepoDir]);

  options.onLog?.(`Listing heads in bundle: ${options.sourceName}`);
  const listHeadsRes = await execGit(['bundle', 'list-heads', safeBundlePath], {
    cwd: bundleRepoDir,
    allowNonZeroExit: true,
  });
  const headLines = listHeadsRes.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const branchHeadCount = headLines.filter((l) => /\srefs\/(heads|remotes\/origin)\//.test(l)).length;
  const tagHeadCount = headLines.filter((l) => /\srefs\/tags\//.test(l)).length;

  options.onLog?.(`Verifying bundle integrity via git bundle verify`);
  const verifyRes = await execGit(['bundle', 'verify', safeBundlePath], {
    cwd: bundleRepoDir,
    allowNonZeroExit: true,
  });
  const rawVerifyOutput = [verifyRes.stdout.trim(), verifyRes.stderr.trim()]
    .filter(Boolean)
    .join('\n');
  const requiresMissingPrerequisites = /requires these \d+ ref|missing prerequisite/i.test(
    rawVerifyOutput
  );
  const verified = verifyRes.exitCode === 0 && !requiresMissingPrerequisites;

  if (!verified) {
    throw new Error(
      `Bundle verification failed for "${options.sourceName}": ${redactSecrets(rawVerifyOutput)}`
    );
  }

  options.onLog?.(`Importing all refs from verified bundle into isolated bare repository`);
  // Support bundles created with refs/heads/* or refs/remotes/origin/*
  await execGit(
    [
      'fetch',
      safeBundlePath,
      '+refs/heads/*:refs/heads/*',
      '+refs/remotes/origin/*:refs/heads/*',
      '+refs/tags/*:refs/tags/*',
    ],
    {
      cwd: bundleRepoDir,
      timeoutMs: 300_000,
    }
  );

  const mainCheck = await execGit(['show-ref', '--verify', '--quiet', 'refs/heads/main'], {
    cwd: bundleRepoDir,
    allowNonZeroExit: true,
  });
  if (mainCheck.exitCode === 0) {
    await execGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: bundleRepoDir });
  }

  const inspection = await inspectBareRepository(bundleRepoDir, options.onLog);

  return {
    bundleRepoDir,
    verification: {
      sourcePath: safeBundlePath,
      sourceName: options.sourceName,
      verified,
      requiresMissingPrerequisites,
      headCount: headLines.length,
      branchCount: branchHeadCount,
      tagCount: tagHeadCount,
      rawOutput: rawVerifyOutput,
    },
    ...inspection,
  };
}

export function compareBranchesBetweenSources(
  githubBranches: BranchInfo[],
  bundleBranches: BranchInfo[]
): RefComparisonReport {
  const ghMap = new Map(githubBranches.map((b) => [b.name, b.sha]));
  const bundleMap = new Map(bundleBranches.map((b) => [b.name, b.sha]));

  const onlyInGitHub: string[] = [];
  const onlyInBundle: string[] = [];
  const hashMismatches: Array<{ branch: string; githubSha: string; bundleSha: string }> = [];
  let exactMatches = 0;

  for (const [name, ghSha] of ghMap.entries()) {
    const bSha = bundleMap.get(name);
    if (!bSha) {
      onlyInGitHub.push(name);
    } else if (bSha !== ghSha) {
      hashMismatches.push({ branch: name, githubSha: ghSha, bundleSha: bSha });
    } else {
      exactMatches += 1;
    }
  }

  for (const name of bundleMap.keys()) {
    if (!ghMap.has(name)) {
      onlyInBundle.push(name);
    }
  }

  return {
    githubBranchCount: githubBranches.length,
    bundleBranchCount: bundleBranches.length,
    exactMatches,
    onlyInGitHub,
    onlyInBundle,
    hashMismatches,
    identicalAllBranches:
      onlyInGitHub.length === 0 && onlyInBundle.length === 0 && hashMismatches.length === 0,
  };
}

export async function testIsolatedWorktree(
  repoDir: string,
  ref = 'main'
): Promise<WorktreeTestReport> {
  const worktreePath = resolveSafePath(
    WORKSPACES_ROOT,
    `worktree-test-${crypto.randomUUID().slice(0, 8)}`
  );

  let cleanedUp = false;
  try {
    await execGit(['worktree', 'add', '--detach', worktreePath, ref], { cwd: repoDir });
    const headRes = await execGit(['rev-parse', 'HEAD'], { cwd: worktreePath });
    const entries = await fs.readdir(worktreePath);

    await execGit(['worktree', 'remove', worktreePath], { cwd: repoDir });
    await execGit(['worktree', 'prune'], { cwd: repoDir });
    cleanedUp = true;

    return {
      ok: true,
      refTested: ref,
      worktreePath,
      checkedOutHead: headRes.stdout.trim(),
      topLevelEntriesCount: entries.length,
      sampleEntries: entries.slice(0, 15),
      cleanedUp,
    };
  } catch (err: any) {
    if (!cleanedUp) {
      await execGit(['worktree', 'remove', worktreePath], {
        cwd: repoDir,
        allowNonZeroExit: true,
      });
      await execGit(['worktree', 'prune'], { cwd: repoDir, allowNonZeroExit: true });
      cleanedUp = true;
    }
    return {
      ok: false,
      refTested: ref,
      worktreePath,
      checkedOutHead: '',
      topLevelEntriesCount: 0,
      sampleEntries: [],
      cleanedUp,
      error: redactSecrets(String(err?.message ?? err)),
    };
  }
}

export async function checkAndOptionallyPrepareCopilotDevBranch(
  repoDir: string,
  options: {
    createIfMissing?: boolean;
    readToken?: string;
  } = {}
): Promise<CopilotDevBranchStatus> {
  const localRefRes = await execGit(
    ['show-ref', '--verify', 'refs/heads/copilot-dev'],
    { cwd: repoDir, allowNonZeroExit: true }
  );
  const existsLocally = localRefRes.exitCode === 0;
  const localShaBefore = existsLocally ? localRefRes.stdout.trim().split(/\s+/)[0] : null;

  const mainRefRes = await execGit(['show-ref', '--verify', 'refs/heads/main'], {
    cwd: repoDir,
    allowNonZeroExit: true,
  });
  const mainSha = mainRefRes.exitCode === 0 ? mainRefRes.stdout.trim().split(/\s+/)[0] : null;

  const remoteRefRes = await execGit(
    ['ls-remote', '--heads', OFFICIAL_REPO_URL, 'copilot-dev'],
    {
      cwd: repoDir,
      readToken: options.readToken,
      allowNonZeroExit: true,
    }
  );
  const remoteLine = remoteRefRes.stdout.trim().split('\n').filter(Boolean)[0] ?? '';
  const existsRemotely = Boolean(remoteLine);
  const remoteSha = existsRemotely ? remoteLine.split(/\s+/)[0] : null;

  let actionTaken: CopilotDevBranchStatus['actionTaken'] = 'checked-only-not-created';
  let finalLocalSha = localShaBefore;
  let finalExistsLocally = existsLocally;

  if (existsLocally || existsRemotely) {
    // Strictly preserve any pre-existing local or remote copilot-dev branch without overwriting
    actionTaken = 'already-exists-preserved';
  } else if (options.createIfMissing && mainSha) {
    await execGit(['branch', 'copilot-dev', 'refs/heads/main'], { cwd: repoDir });
    const verifyCreated = await execGit(['show-ref', '--verify', 'refs/heads/copilot-dev'], {
      cwd: repoDir,
    });
    finalExistsLocally = true;
    finalLocalSha = verifyCreated.stdout.trim().split(/\s+/)[0];
    actionTaken = 'created-from-main-locally';
  }

  return {
    resourceType: 'git-branch',
    supabaseBranchSeparateNote:
      'فرع Git المسمى copilot-dev منفصل تماماً عن فرع قاعدة البيانات Supabase copilot-dev؛ لم يتم المساس بـ Supabase أو تعديل main أو تنفيذ أي Push.',
    branchName: 'copilot-dev',
    existsLocally: finalExistsLocally,
    localSha: finalLocalSha,
    existsRemotely,
    remoteSha,
    mainSha,
    actionTaken,
    mainModified: false,
    pushedToRemote: false,
  };
}

export async function createVerificationBundleFromRepo(
  repoDir: string,
  bundleFileName = 'verification-all-branches.bundle'
): Promise<string> {
  await ensureWorkspacesRoot();
  const outPath = resolveSafePath(WORKSPACES_ROOT, bundleFileName);
  await execGit(['bundle', 'create', outPath, '--all'], {
    cwd: repoDir,
    timeoutMs: 300_000,
  });
  return outPath;
}

export async function createIncompleteMainOnlyZipFixture(
  repoDir: string,
  zipFileName = 'main-only-no-git-test.zip'
): Promise<string> {
  await ensureWorkspacesRoot();
  const outZip = resolveSafePath(WORKSPACES_ROOT, zipFileName);
  await fs.rm(outZip, { force: true });
  await execGit(['archive', '--format=zip', '--output', outZip, 'refs/heads/main'], {
    cwd: repoDir,
    timeoutMs: 120_000,
  });
  return outZip;
}

export async function runFullPhase1Verification(options: {
  readToken?: string;
  uploadedBundlePath?: string;
  uploadedBundleName?: string;
  createCopilotDevIfMissing?: boolean;
  onLog?: (msg: string) => void;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<Phase1VerificationReport> {
  options.onProgress?.(5, 'Checking Git CLI version compatibility');
  const gitCompatibility = await checkGitCompatibility();
  options.onLog?.(`Verified ${gitCompatibility.gitVersion} (mergeTreeMode=${gitCompatibility.mergeTreeMode})`);

  options.onProgress?.(20, `Cloning ${OFFICIAL_REPO_SLUG} with all branches`);
  const githubImport = await importOfficialRepoFromGitHub({
    repoInput: OFFICIAL_REPO_URL,
    readToken: options.readToken,
    onLog: options.onLog,
  });

  options.onProgress?.(50, 'Testing bundle verification and ref parity');
  let bundlePathToTest = options.uploadedBundlePath;
  let bundleNameToTest = options.uploadedBundleName ?? 'clean-code-cloud-all-branches.bundle';
  let sourceType: 'uploaded-bundle' | 'generated-all-branches-bundle' = 'uploaded-bundle';

  if (!bundlePathToTest) {
    sourceType = 'generated-all-branches-bundle';
    bundleNameToTest = 'clean-code-cloud-all-branches-self-test.bundle';
    options.onLog?.(
      'Uploaded clean-code-cloud-all-branches.bundle not provided yet; generating full --all bundle from cloned repository to verify bundle pipeline'
    );
    bundlePathToTest = await createVerificationBundleFromRepo(
      githubImport.repoDir,
      bundleNameToTest
    );
  }

  const bundleResult = await importAndVerifyBundle({
    bundlePath: bundlePathToTest,
    sourceName: bundleNameToTest,
    onLog: options.onLog,
  });

  const comparisonWithGitHub = compareBranchesBetweenSources(
    githubImport.branches,
    bundleResult.branches
  );

  options.onProgress?.(70, 'Testing rejection of main-only ZIP without .git');
  const sampleZipPath = await createIncompleteMainOnlyZipFixture(githubImport.repoDir);
  const zipValidation = await validateZipIsFullRepo(sampleZipPath);
  await fs.rm(sampleZipPath, { force: true });

  options.onProgress?.(82, 'Testing isolated Git Worktree lifecycle');
  const worktreeTest = await testIsolatedWorktree(githubImport.repoDir, 'refs/heads/main');

  options.onProgress?.(92, 'Inspecting copilot-dev Git branch locally and on remote');
  const copilotDevGitStatus = await checkAndOptionallyPrepareCopilotDevBranch(
    githubImport.repoDir,
    {
      createIfMissing: options.createCopilotDevIfMissing ?? false,
      readToken: options.readToken,
    }
  );

  options.onProgress?.(100, 'Phase 1 verification complete');

  return {
    reportId: `phase1-${Date.now()}`,
    generatedAt: new Date().toISOString(),
    officialRepo: OFFICIAL_REPO_SLUG,
    workspaceDir: githubImport.repoDir,
    gitCompatibility,
    githubImport: {
      success: true,
      branchCount: githubImport.branches.length,
      tagCount: githubImport.tagCount,
      totalRefsCount: githubImport.totalRefsCount,
      totalCommitsCount: githubImport.totalCommitsCount,
      branches: githubImport.branches,
      fsck: githubImport.fsck,
    },
    bundleTest: {
      sourceType,
      verification: bundleResult.verification,
      bundleRepoFsck: bundleResult.fsck,
      comparisonWithGitHub,
    },
    zipRejectionTest: {
      tested: true,
      rejectedIncompleteZip: !zipValidation.isFullRepo,
      reason: zipValidation.reason,
    },
    worktreeTest,
    copilotDevGitStatus,
  };
}

// ============================================================================
// Phase 2: Read-Only Branch Explorer, File Tree, Commit Explorer & Diff Viewer
// ============================================================================

export interface DetailedBranchInfo extends BranchInfo {
  author: string;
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

export interface BranchFileContent {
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

export interface BranchDiffResult {
  baseBranch: string;
  targetBranch: string;
  mode: 'three-dot' | 'two-dot';
  mergeBaseSha: string | null;
  files: DiffFileSummary[];
  selectedFile: string | null;
  patch: string;
  patchTruncated: boolean;
}

const divergenceCache = new Map<string, { ahead: number; behind: number }>();

export function getOfficialRepoPath(): string {
  return resolveSafePath(WORKSPACES_ROOT, 'github-official-clean-code-cloud.git');
}

export async function isOfficialRepoAvailable(): Promise<boolean> {
  try {
    const repoDir = getOfficialRepoPath();
    await fs.access(path.join(repoDir, 'HEAD'));
    const res = await execGit(['rev-parse', '--is-bare-repository'], {
      cwd: repoDir,
      allowNonZeroExit: true,
    });
    return res.exitCode === 0 && res.stdout.trim() === 'true';
  } catch {
    return false;
  }
}

export async function ensureOfficialRepoReady(readToken?: string): Promise<string> {
  const repoDir = getOfficialRepoPath();
  if (await isOfficialRepoAvailable()) {
    return repoDir;
  }
  await importOfficialRepoFromGitHub({
    repoInput: OFFICIAL_REPO_URL,
    readToken,
  });
  return repoDir;
}

export async function assertBranchExists(repoDir: string, branchName: string): Promise<string> {
  const cleanName = branchName.trim().replace(/^refs\/heads\//, '');
  if (!cleanName || cleanName.includes('..') || cleanName.startsWith('-')) {
    throw new Error(`Invalid branch name: "${branchName}"`);
  }
  const ref = `refs/heads/${cleanName}`;
  const res = await execGit(['show-ref', '--verify', ref], {
    cwd: repoDir,
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    throw new Error(`Branch not found in repository: "${cleanName}"`);
  }
  return cleanName;
}

function classifyBranch(name: string): string {
  if (name === 'main' || name === 'master') return 'main';
  if (name === 'copilot-dev') return 'copilot-dev';
  const slashIdx = name.indexOf('/');
  if (slashIdx > 0) {
    return name.slice(0, slashIdx);
  }
  return 'other';
}

export async function listBranchesDetailed(
  repoDir: string,
  options: { baseBranch?: string; includeDivergence?: boolean } = {}
): Promise<DetailedBranchInfo[]> {
  const baseBranch = await assertBranchExists(repoDir, options.baseBranch ?? 'main');
  const branchRes = await execGit(
    [
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname:short)\t%(objectname)\t%(committerdate:iso8601)\t%(authorname)\t%(subject)',
      'refs/heads',
    ],
    { cwd: repoDir }
  );

  const rawBranches = branchRes.stdout
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .map((line) => {
      const [name = '', sha = '', committerDate = '', author = '', ...subjectParts] =
        line.split('\t');
      return {
        name,
        sha,
        committerDate,
        author,
        subject: subjectParts.join('\t'),
        category: classifyBranch(name),
      };
    });

  const baseObj = rawBranches.find((b) => b.name === baseBranch);
  const baseSha = baseObj?.sha ?? '';
  const computeDiv = options.includeDivergence !== false && Boolean(baseSha);

  const detailed: DetailedBranchInfo[] = [];
  for (const b of rawBranches) {
    let ahead = 0;
    let behind = 0;
    if (computeDiv && b.name !== baseBranch) {
      const cacheKey = `${baseSha}:${b.sha}`;
      const cached = divergenceCache.get(cacheKey);
      if (cached) {
        ahead = cached.ahead;
        behind = cached.behind;
      } else {
        const divRes = await execGit(
          ['rev-list', '--left-right', '--count', `refs/heads/${baseBranch}...refs/heads/${b.name}`],
          { cwd: repoDir, allowNonZeroExit: true }
        );
        const parts = divRes.stdout.trim().split(/\s+/);
        if (parts.length === 2) {
          behind = Number.parseInt(parts[0], 10) || 0;
          ahead = Number.parseInt(parts[1], 10) || 0;
          divergenceCache.set(cacheKey, { ahead, behind });
        }
      }
    }
    detailed.push({
      ...b,
      ahead,
      behind,
    });
  }

  return detailed;
}

export async function listBranchTree(
  repoDir: string,
  branchName: string
): Promise<{ branch: string; fileCount: number; entries: TreeEntry[] }> {
  const cleanBranch = await assertBranchExists(repoDir, branchName);
  const res = await execGit(['ls-tree', '-r', '-l', `refs/heads/${cleanBranch}`], {
    cwd: repoDir,
    timeoutMs: 60_000,
  });

  const entries: TreeEntry[] = res.stdout
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .map((line) => {
      const tabIdx = line.indexOf('\t');
      const meta = tabIdx >= 0 ? line.slice(0, tabIdx) : line;
      const entryPath = tabIdx >= 0 ? line.slice(tabIdx + 1) : '';
      const [mode = '100644', type = 'blob', sha = '', sizeRaw = '0'] = meta.trim().split(/\s+/);
      const size = sizeRaw === '-' ? 0 : Number.parseInt(sizeRaw, 10) || 0;
      const name = entryPath.split('/').pop() || entryPath;
      return {
        path: entryPath,
        name,
        mode,
        type: type === 'tree' ? 'tree' : 'blob',
        sha,
        size,
      };
    });

  return {
    branch: cleanBranch,
    fileCount: entries.length,
    entries,
  };
}

export async function readBranchFile(
  repoDir: string,
  branchName: string,
  filePath: string
): Promise<BranchFileContent> {
  const cleanBranch = await assertBranchExists(repoDir, branchName);
  const cleanFilePath = filePath.replace(/^\/+/, '');
  if (!cleanFilePath || cleanFilePath.includes('\0') || cleanFilePath.includes('..')) {
    throw new Error('Invalid file path.');
  }

  const lsRes = await execGit(
    ['ls-tree', '-l', `refs/heads/${cleanBranch}`, '--', cleanFilePath],
    { cwd: repoDir }
  );
  const line = lsRes.stdout.trim().split('\n').filter(Boolean)[0];
  if (!line) {
    throw new Error(`File "${cleanFilePath}" not found on branch "${cleanBranch}".`);
  }

  const meta = line.split('\t')[0].trim().split(/\s+/);
  const sha = meta[2] || '';
  const size = Number.parseInt(meta[3] || '0', 10) || 0;

  const MAX_READ_BYTES = 1_500_000;
  const spec = `refs/heads/${cleanBranch}:${cleanFilePath}`;

  // Check raw buffer via execFile to handle binary detection accurately
  const { stdout } = await execFileAsync('git', ['cat-file', 'blob', spec], {
    cwd: repoDir,
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'buffer',
  });

  const sample = stdout.subarray(0, Math.min(stdout.length, 8192));
  const isBinary = sample.includes(0);

  if (isBinary) {
    return {
      branch: cleanBranch,
      filePath: cleanFilePath,
      sha,
      size,
      isBinary: true,
      truncated: false,
      lineCount: 0,
      content: '',
    };
  }

  const truncated = stdout.length > MAX_READ_BYTES;
  const textSlice = truncated ? stdout.subarray(0, MAX_READ_BYTES) : stdout;
  const content = textSlice.toString('utf8');
  const lineCount = content ? content.split('\n').length : 0;

  return {
    branch: cleanBranch,
    filePath: cleanFilePath,
    sha,
    size,
    isBinary: false,
    truncated,
    lineCount,
    content,
  };
}

export async function listBranchCommits(
  repoDir: string,
  branchName: string,
  options: { limit?: number; skip?: number; search?: string } = {}
): Promise<{
  branch: string;
  totalCommits: number;
  commits: CommitEntry[];
}> {
  const cleanBranch = await assertBranchExists(repoDir, branchName);
  const limit = Math.min(Math.max(options.limit ?? 40, 1), 200);
  const skip = Math.max(options.skip ?? 0, 0);

  const countRes = await execGit(['rev-list', '--count', `refs/heads/${cleanBranch}`], {
    cwd: repoDir,
  });
  const totalCommits = Number.parseInt(countRes.stdout.trim() || '0', 10) || 0;

  const logArgs = [
    'log',
    `refs/heads/${cleanBranch}`,
    `--max-count=${limit}`,
    `--skip=${skip}`,
    '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1e',
  ];

  if (options.search && options.search.trim()) {
    logArgs.push(`--grep=${options.search.trim()}`, '-i');
  }

  const logRes = await execGit(logArgs, { cwd: repoDir, timeoutMs: 60_000 });
  const commits: CommitEntry[] = logRes.stdout
    .split('\x1e')
    .map((rec) => rec.trim())
    .filter(Boolean)
    .map((rec) => {
      const [sha = '', shortSha = '', authorName = '', authorEmail = '', date = '', ...subj] =
        rec.split('\x1f');
      return {
        sha,
        shortSha,
        authorName,
        authorEmail,
        date,
        subject: subj.join('\x1f'),
      };
    });

  return {
    branch: cleanBranch,
    totalCommits,
    commits,
  };
}

export async function getCommitDetails(
  repoDir: string,
  commitSha: string
): Promise<CommitDetail> {
  const cleanSha = commitSha.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(cleanSha)) {
    throw new Error(`Invalid commit SHA: "${commitSha}"`);
  }

  const metaRes = await execGit(
    ['show', '-s', '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%P%x1f%s%x1f%b', cleanSha],
    { cwd: repoDir }
  );
  const [
    sha = cleanSha,
    shortSha = cleanSha.slice(0, 7),
    authorName = '',
    authorEmail = '',
    date = '',
    parentsRaw = '',
    subject = '',
    ...bodyParts
  ] = metaRes.stdout.split('\x1f');

  const numstatRes = await execGit(
    ['show', '--numstat', '--format=', cleanSha],
    { cwd: repoDir }
  );
  const statusRes = await execGit(
    ['show', '--name-status', '--format=', cleanSha],
    { cwd: repoDir }
  );

  const statusMap = new Map<string, string>();
  for (const line of statusRes.stdout.split('\n').filter(Boolean)) {
    const [status = 'M', ...p] = line.split('\t');
    const filePath = p[p.length - 1] || '';
    if (filePath) statusMap.set(filePath, status.charAt(0));
  }

  const files: CommitDetail['files'] = [];
  for (const line of numstatRes.stdout.split('\n').filter(Boolean)) {
    const [addRaw = '0', delRaw = '0', ...p] = line.split('\t');
    const filePath = p.join('\t');
    files.push({
      status: statusMap.get(filePath) ?? 'M',
      path: filePath,
      additions: addRaw === '-' ? 0 : Number.parseInt(addRaw, 10) || 0,
      deletions: delRaw === '-' ? 0 : Number.parseInt(delRaw, 10) || 0,
    });
  }

  const patchRes = await execGit(
    ['show', '--format=', '--unified=3', cleanSha],
    { cwd: repoDir, timeoutMs: 60_000 }
  );
  const MAX_PATCH_CHARS = 250_000;
  const patch =
    patchRes.stdout.length > MAX_PATCH_CHARS
      ? `${patchRes.stdout.slice(0, MAX_PATCH_CHARS)}\n\n... [Patch truncated at 250KB for browser display]`
      : patchRes.stdout;

  return {
    sha,
    shortSha,
    authorName,
    authorEmail,
    date,
    parents: parentsRaw.trim() ? parentsRaw.trim().split(/\s+/) : [],
    subject,
    body: bodyParts.join('\x1f').trim(),
    files,
    patch,
  };
}

export async function diffBranches(
  repoDir: string,
  baseBranchInput: string,
  targetBranchInput: string,
  options: { filePath?: string; mode?: 'three-dot' | 'two-dot' } = {}
): Promise<BranchDiffResult> {
  const baseBranch = await assertBranchExists(repoDir, baseBranchInput);
  const targetBranch = await assertBranchExists(repoDir, targetBranchInput);
  const mode = options.mode === 'two-dot' ? 'two-dot' : 'three-dot';
  const rangeSpec =
    mode === 'three-dot'
      ? `refs/heads/${baseBranch}...refs/heads/${targetBranch}`
      : `refs/heads/${baseBranch}..refs/heads/${targetBranch}`;

  const mbRes = await execGit(
    ['merge-base', `refs/heads/${baseBranch}`, `refs/heads/${targetBranch}`],
    { cwd: repoDir, allowNonZeroExit: true }
  );
  const mergeBaseSha = mbRes.exitCode === 0 ? mbRes.stdout.trim() : null;

  const statusRes = await execGit(['diff', '--name-status', rangeSpec], {
    cwd: repoDir,
    timeoutMs: 60_000,
  });
  const numstatRes = await execGit(['diff', '--numstat', rangeSpec], {
    cwd: repoDir,
    timeoutMs: 60_000,
  });

  const statMap = new Map<string, { additions: number; deletions: number }>();
  for (const line of numstatRes.stdout.split('\n').filter(Boolean)) {
    const [addRaw = '0', delRaw = '0', ...p] = line.split('\t');
    const filePath = p[p.length - 1] || '';
    if (filePath) {
      statMap.set(filePath, {
        additions: addRaw === '-' ? 0 : Number.parseInt(addRaw, 10) || 0,
        deletions: delRaw === '-' ? 0 : Number.parseInt(delRaw, 10) || 0,
      });
    }
  }

  const files: DiffFileSummary[] = [];
  for (const line of statusRes.stdout.split('\n').filter(Boolean)) {
    const parts = line.split('\t');
    const status = parts[0] || 'M';
    if (status.startsWith('R') && parts.length >= 3) {
      const oldPath = parts[1];
      const newPath = parts[2];
      const counts = statMap.get(newPath) ?? { additions: 0, deletions: 0 };
      files.push({ status: 'R', oldPath, path: newPath, ...counts });
    } else {
      const filePath = parts[1] || '';
      const counts = statMap.get(filePath) ?? { additions: 0, deletions: 0 };
      files.push({ status: status.charAt(0), path: filePath, ...counts });
    }
  }

  const selectedFile =
    options.filePath && files.some((f) => f.path === options.filePath)
      ? options.filePath
      : files[0]?.path ?? null;

  let patch = '';
  let patchTruncated = false;
  if (selectedFile) {
    const patchRes = await execGit(
      ['diff', '--unified=4', rangeSpec, '--', selectedFile],
      { cwd: repoDir, timeoutMs: 60_000 }
    );
    const MAX_PATCH_CHARS = 250_000;
    if (patchRes.stdout.length > MAX_PATCH_CHARS) {
      patch = patchRes.stdout.slice(0, MAX_PATCH_CHARS);
      patchTruncated = true;
    } else {
      patch = patchRes.stdout;
    }
  }

  return {
    baseBranch,
    targetBranch,
    mode,
    mergeBaseSha,
    files,
    selectedFile,
    patch,
    patchTruncated,
  };
}

