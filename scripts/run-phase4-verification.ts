import assert from 'node:assert/strict';
import { ensureOfficialRepoReady, execGit } from '../server/gitEngine.ts';
import {
  applySelectiveTransferToCopilotDev,
  ensureCopilotDevWorktree,
  listMergeCandidates,
  previewSelectiveTransfer,
  runWorktreeVerificationSuite,
} from '../server/mergeWorkbench.ts';

async function main() {
  console.log('=== Phase 4 Real Verification (copilot-dev Git Worktree & Selective Merge Workbench) ===');
  const repoDir = await ensureOfficialRepoReady();
  const mainBefore = (await execGit(['rev-parse', 'refs/heads/main'], { cwd: repoDir })).stdout.trim();

  // 1. Create isolated local Git branch copilot-dev & worktree
  const ws = await ensureCopilotDevWorktree(repoDir);
  console.log('1) copilot-dev worktree initialized:', {
    branchName: ws.branchName,
    resourceType: ws.resourceType,
    headSha: ws.headSha,
    mainSha: ws.mainSha,
    existsRemotely: ws.existsRemotely,
    isClean: ws.isClean,
    worktreePath: ws.worktreePath,
  });
  assert.equal(ws.branchName, 'copilot-dev');
  assert.equal(ws.resourceType, 'git-branch');
  assert.equal(ws.existsRemotely, false, 'Must NOT create remote copilot-dev branch');
  assert.equal(ws.isClean, true);

  // 2. List candidates (ready + needs-adjustment vs all ahead)
  const filteredCandidates = await listMergeCandidates(repoDir, { includeAllAhead: false });
  const allAheadCandidates = await listMergeCandidates(repoDir, { includeAllAhead: true });
  const alreadyAppliedCount = filteredCandidates.filter((c) => c.alreadyAppliedToCopilotDev).length;
  console.log('2) Candidates summary:', {
    readyAndNeedsAdjustmentCount: filteredCandidates.length,
    allAheadCount: allAheadCandidates.length,
    alreadyAppliedToCopilotDevCount: alreadyAppliedCount,
    sampleCandidates: filteredCandidates.slice(0, 6).map((c) => ({
      branch: c.branchName,
      classification: c.classification,
      aheadOfMain: c.aheadOfMain,
      aheadOfCopilotDev: c.aheadOfCopilotDev,
      alreadyApplied: c.alreadyAppliedToCopilotDev,
      conflict: c.hasConflictWithCopilotDev,
      sensitive: c.sensitiveDomains,
    })),
  });
  assert.ok(filteredCandidates.length > 0, 'Expected ready / needs-adjustment candidates');

  // 3. Dry-run preview tests (non-destructive)
  const netNewFiltered = filteredCandidates.filter((c) => c.hasNetDiffVsCopilotDev);
  const netNewAll = allAheadCandidates.filter((c) => c.hasNetDiffVsCopilotDev);
  console.log('   Net-new branches not yet in main/copilot-dev:', {
    inReadyAndNeedsAdjustment: netNewFiltered.length,
    acrossAllAheadBranches: netNewAll.length,
  });

  const cleanCandidate =
    netNewFiltered.find((c) => !c.hasConflictWithCopilotDev) ??
    netNewAll.find((c) => !c.hasConflictWithCopilotDev) ??
    netNewFiltered[0] ??
    filteredCandidates[0];

  const cleanReady = cleanCandidate;
  const mergePreview = await previewSelectiveTransfer(repoDir, {
    sourceBranch: cleanReady.branchName,
    mode: 'merge',
  });

  console.log('3a) Clean merge preview (unmerged branch):', {
    sourceBranch: mergePreview.sourceBranch,
    classification: cleanReady.classification,
    canApplyCleanly: mergePreview.canApplyCleanly,
    hasConflicts: mergePreview.hasConflicts,
    affectedFilesCount: mergePreview.affectedFiles.length,
    affectedFiles: mergePreview.affectedFiles.slice(0, 10).map((f) => `${f.status} ${f.path} (+${f.additions}/-${f.deletions})`),
    requiresSpecializedReview: mergePreview.sensitivity.requiresSpecializedReview,
    warnings: mergePreview.sensitivity.warnings,
  });
  assert.ok(mergePreview.affectedFiles.length > 0, 'Expected real unmerged branch with affected files in merge preview');

  if (cleanReady.uniqueCommits.length > 0 && mergePreview.affectedFiles.length > 0) {
    const commitShas = cleanReady.uniqueCommits.slice(0, 2).map((c) => c.sha);
    const cherryPreview = await previewSelectiveTransfer(repoDir, {
      sourceBranch: cleanReady.branchName,
      mode: 'cherry-pick',
      commitShas,
    });
    console.log('3b) Cherry-pick preview:', {
      sourceBranch: cherryPreview.sourceBranch,
      commits: commitShas.length,
      affectedFilesCount: cherryPreview.affectedFiles.length,
      hasConflicts: cherryPreview.hasConflicts,
    });

    const firstExistingFile = mergePreview.affectedFiles.find((f) => f.status !== 'D')?.path;
    if (firstExistingFile) {
      const filePreview = await previewSelectiveTransfer(repoDir, {
        sourceBranch: cleanReady.branchName,
        mode: 'selective-files',
        filePaths: [firstExistingFile],
      });
      console.log('3c) Selective-files preview:', {
        file: firstExistingFile,
        affectedFiles: filePreview.affectedFiles.map((f) => f.path),
        hasConflicts: filePreview.hasConflicts,
      });
      assert.ok(filePreview.affectedFiles.length >= 1);
    }
  }

  // Test conflict preview if any candidate has conflicts
  const conflictingCandidate =
    filteredCandidates.find((c) => c.hasConflictWithCopilotDev) ??
    allAheadCandidates.find((c) => c.hasConflictWithCopilotDev) ??
    null;
  if (conflictingCandidate) {
    const conflictPreview = await previewSelectiveTransfer(repoDir, {
      sourceBranch: conflictingCandidate.branchName,
      mode: 'merge',
    });
    console.log('3d) Conflicting branch preview:', {
      sourceBranch: conflictPreview.sourceBranch,
      hasConflicts: conflictPreview.hasConflicts,
      conflictingFiles: conflictPreview.conflictingFiles,
      conflictDetailsCaptured: conflictPreview.conflictDetails.length,
    });
    assert.equal(conflictPreview.hasConflicts, true, 'Expected conflict detected on conflicting branch');
  }

  // 4. Verify safety gates refuse unconfirmed or unreviewed-sensitive transfers (no side effects!)
  let blockedUnconfirmed = false;
  try {
    await applySelectiveTransferToCopilotDev(repoDir, {
      sourceBranch: cleanReady.branchName,
      mode: 'merge',
      confirmedByUser: false,
    });
  } catch (err: any) {
    blockedUnconfirmed = /confirmedByUser/i.test(String(err?.message));
  }
  assert.equal(blockedUnconfirmed, true, 'Must reject unconfirmed apply');

  const sensitiveBranch = filteredCandidates.find((c) => c.sensitiveDomains.length > 0);
  let blockedSensitive = false;
  if (sensitiveBranch) {
    try {
      await applySelectiveTransferToCopilotDev(repoDir, {
        sourceBranch: sensitiveBranch.branchName,
        mode: 'merge',
        confirmedByUser: true,
        reviewedSensitiveChanges: false,
      });
    } catch (err: any) {
      blockedSensitive = /Specialized review confirmation|Unresolved conflicts/i.test(
        String(err?.message)
      );
    }
    assert.equal(blockedSensitive, true, 'Must reject unreviewed sensitive/conflicting apply');
  }
  console.log('4) Safety gates verified:', { blockedUnconfirmed, blockedSensitive });

  // 5. Run actual verification suite inside isolated worktree-copilot-dev
  console.log('5) Running worktree verification suite (with bun install + tsc + vite build + node --test)...');
  const testReport = await runWorktreeVerificationSuite(repoDir, {
    installDepsIfNeeded: true,
    runFullNodeTests: true,
  });
  console.log('5) Verification report:', {
    runId: testReport.runId,
    headSha: testReport.headSha,
    totalChecks: testReport.totalChecks,
    passedChecks: testReport.passedChecks,
    failedChecks: testReport.failedChecks,
    skippedChecks: testReport.skippedChecks,
    allPassed: testReport.allPassed,
    results: testReport.results.map((r) => ({
      name: r.name,
      ok: r.ok,
      skipped: r.skipped ?? false,
      exitCode: r.exitCode,
      durationMs: r.durationMs,
      outputSnippet: r.output.slice(-300),
    })),
  });

  // 6. Final integrity check: main untouched, copilot-dev clean & still at main (since no user-approved transfer executed)
  const mainAfter = (await execGit(['rev-parse', 'refs/heads/main'], { cwd: repoDir })).stdout.trim();
  const wsAfter = await ensureCopilotDevWorktree(repoDir);
  assert.equal(mainAfter, mainBefore, 'main branch must remain completely unmodified');
  assert.equal(wsAfter.isClean, true, 'copilot-dev worktree must remain clean');
  assert.equal(wsAfter.existsRemotely, false, 'copilot-dev must NOT be pushed remotely');

  console.log('=== Phase 4 Verification Completed ===');
}

main().catch((err) => {
  console.error('Phase 4 verification failed:', err);
  process.exit(1);
});
