import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  OFFICIAL_REPO_SLUG,
  assertOfficialRepoInput,
  execGit,
  resolveSafePath,
  runFullPhase1Verification,
} from '../server/gitEngine.ts';
import {
  createJob,
  exportDurableSnapshot,
  loadLatestPhase1Report,
  restoreDurableSnapshot,
  savePhase1Report,
  updateJob,
} from '../server/jobStore.ts';

async function main() {
  const job = createJob('github-import', 'Phase 1 CLI Real Verification');
  updateJob(job.id, { status: 'running', progress: 1, stage: 'Starting verification' });

  // 1. Check if user already placed clean-code-cloud-all-branches.bundle anywhere in workspace
  const candidateBundlePath = path.resolve(process.cwd(), 'clean-code-cloud-all-branches.bundle');
  let uploadedBundlePath: string | undefined;
  let uploadedBundleName: string | undefined;
  try {
    await fs.access(candidateBundlePath);
    uploadedBundlePath = candidateBundlePath;
    uploadedBundleName = 'clean-code-cloud-all-branches.bundle';
  } catch {
    uploadedBundlePath = undefined;
  }

  // 2. Run full Phase 1 verification (imports official repo, verifies fsck, tests bundle, tests ZIP rejection, tests worktree, checks copilot-dev without modifying main)
  const report = await runFullPhase1Verification({
    uploadedBundlePath,
    uploadedBundleName,
    createCopilotDevIfMissing: false,
    onProgress: (progress, stage) => {
      updateJob(job.id, { progress, stage });
      console.log(`[PROGRESS ${progress}%] ${stage}`);
    },
    onLog: (msg) => {
      updateJob(job.id, { log: msg });
      console.log(`  [LOG] ${msg}`);
    },
  });

  // 3. Persist report & test export/restore round-trip
  await savePhase1Report(report);
  const loadedBack = await loadLatestPhase1Report();
  assert.ok(loadedBack, 'Expected saved Phase 1 report to load back from disk');
  assert.equal(loadedBack.reportId, report.reportId);

  const snapshot = await exportDurableSnapshot();
  const restoreRes = await restoreDurableSnapshot(snapshot);
  assert.equal(restoreRes.restoredReport, true);

  // 4. Verify security guardrails (official repo lock, destructive git blocklist, path traversal)
  let blockedForeignRepo = false;
  try {
    assertOfficialRepoInput('someone-else/other-repo');
  } catch {
    blockedForeignRepo = true;
  }
  assert.equal(blockedForeignRepo, true, 'Foreign repo must be blocked');

  let blockedForcePush = false;
  try {
    await execGit(['push', '--force', 'origin', 'main']);
  } catch {
    blockedForcePush = true;
  }
  assert.equal(blockedForcePush, true, 'git push --force must be blocked');

  let blockedBranchDelete = false;
  try {
    await execGit(['branch', '-D', 'main']);
  } catch {
    blockedBranchDelete = true;
  }
  assert.equal(blockedBranchDelete, true, 'git branch -D must be blocked');

  let blockedPathTraversal = false;
  try {
    resolveSafePath(path.resolve(process.cwd(), '.workbench-workspaces'), '../../etc/passwd');
  } catch {
    blockedPathTraversal = true;
  }
  assert.equal(blockedPathTraversal, true, 'Path traversal must be blocked');

  updateJob(job.id, {
    status: 'completed',
    progress: 100,
    stage: 'Completed',
    result: { reportId: report.reportId },
  });

  // Print concise structured summary for verification
  const summary = {
    officialRepo: OFFICIAL_REPO_SLUG,
    uploadedBundleFoundInWorkspace: Boolean(uploadedBundlePath),
    gitCompatibility: report.gitCompatibility,
    githubImport: report.githubImport
      ? {
          branchCount: report.githubImport.branchCount,
          tagCount: report.githubImport.tagCount,
          totalRefsCount: report.githubImport.totalRefsCount,
          totalCommitsCount: report.githubImport.totalCommitsCount,
          fsck: report.githubImport.fsck,
          sampleBranchesFirst5: report.githubImport.branches.slice(0, 5).map((b) => b.name),
          sampleBranchesLast5: report.githubImport.branches.slice(-5).map((b) => b.name),
        }
      : null,
    bundleTest: report.bundleTest,
    zipRejectionTest: report.zipRejectionTest,
    worktreeTest: report.worktreeTest,
    copilotDevGitStatus: report.copilotDevGitStatus,
    securityGuardrails: {
      blockedForeignRepo,
      blockedForcePush,
      blockedBranchDelete,
      blockedPathTraversal,
    },
    persistenceRoundTrip: restoreRes,
  };

  console.log('\n=== PHASE_1_VERIFICATION_SUMMARY_JSON ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error('Phase 1 verification failed:', err);
  process.exit(1);
});
