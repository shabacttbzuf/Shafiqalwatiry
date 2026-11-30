import assert from 'node:assert/strict';
import {
  getOfficialRepoPath,
  isOfficialRepoAvailable,
  listBranchesDetailed,
} from '../server/gitEngine.ts';
import {
  loadAnalysisReport,
  renderAnalysisReportMarkdown,
  runAllBranchesAnalysis,
} from '../server/analysisEngine.ts';

async function main() {
  const available = await isOfficialRepoAvailable();
  assert.equal(available, true, 'Official GitHub mirror must exist on disk');
  const repoDir = getOfficialRepoPath();

  const branchesBefore = await listBranchesDetailed(repoDir, {
    baseBranch: 'main',
    includeDivergence: false,
  });
  const mainShaBefore = branchesBefore.find((b) => b.name === 'main')?.sha;
  assert.ok(mainShaBefore, 'main branch must exist');

  const report = await runAllBranchesAnalysis({
    repoDir,
    baseBranch: 'main',
    resumeFromCheckpoint: false,
    runAiBatchSynthesis: true,
    onProgress: (pct, stage) => {
      if (pct % 20 === 0 || pct >= 90) {
        console.log(`[PHASE3 ${pct}%] ${stage}`);
      }
    },
    onLog: (msg) => {
      if (msg.includes('Checkpoint') || msg.includes('Analyzing')) {
        console.log(`  [LOG] ${msg}`);
      }
    },
  });

  // Verify ALL non-main branches were analyzed dynamically
  assert.equal(report.totalDiscoveredBranches, branchesBefore.length);
  assert.equal(report.analyzedBranchesCount, branchesBefore.length - 1);
  assert.equal(report.remainingBranchNames.length, 0);
  assert.equal(report.status, 'completed');
  assert.ok(report.branches.every((b) => b.readVerified === true));

  // Verify checkpoint persistence and Markdown export
  const reloaded = await loadAnalysisReport();
  assert.ok(reloaded, 'Checkpoint report must persist on disk');
  assert.equal(reloaded.reportId, report.reportId);

  const md = renderAnalysisReportMarkdown(report);
  assert.ok(md.includes('التقرير الهندسي الشامل') && md.length > 2000);

  // Verify main & branch count completely untouched
  const branchesAfter = await listBranchesDetailed(repoDir, {
    baseBranch: 'main',
    includeDivergence: false,
  });
  const mainShaAfter = branchesAfter.find((b) => b.name === 'main')?.sha;
  assert.equal(branchesAfter.length, branchesBefore.length);
  assert.equal(mainShaAfter, mainShaBefore);

  const sampleByClass: Record<string, string[]> = {
    ready: [],
    'needs-adjustment': [],
    risky: [],
    duplicate: [],
    incomplete: [],
  };
  for (const b of report.branches) {
    if (sampleByClass[b.classification].length < 4) {
      sampleByClass[b.classification].push(`${b.branchName} (+${b.ahead}/-${b.behind}, files:${b.affectedFilesCount})`);
    }
  }

  console.log('\n=== PHASE_3_ANALYSIS_SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        reportId: report.reportId,
        totalDiscoveredBranches: report.totalDiscoveredBranches,
        analyzedBranchesCount: report.analyzedBranchesCount,
        classificationCounts: report.classificationCounts,
        domainImpactCounts: report.domainImpactCounts,
        crossBranchHotspotsCount: report.crossBranchConflicts.length,
        topHotspotFiles: report.crossBranchConflicts.slice(0, 5),
        sampleByClassification: sampleByClass,
        markdownBytes: md.length,
        executiveSummaryAr: report.executiveSummaryAr,
        safetyCheck: {
          mainUnchanged: mainShaAfter === mainShaBefore,
          branchCountUnchanged: branchesAfter.length === branchesBefore.length,
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Phase 3 verification failed:', err);
  process.exit(1);
});
