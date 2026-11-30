import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureOfficialRepoReady, execGit } from '../server/gitEngine.ts';
import { getCopilotDevWorktreePath } from '../server/mergeWorkbench.ts';

async function main() {
  const repoDir = await ensureOfficialRepoReady();
  const mainSha = (await execGit(['rev-parse', 'refs/heads/main'], { cwd: repoDir })).stdout.trim();
  const worktreeDir = getCopilotDevWorktreePath();
  const delta = JSON.parse(
    await fs.readFile(path.resolve(process.cwd(), '.workbench-data/candidate-96-functional-delta.json'), 'utf8')
  ) as Array<any>;

  const counts: Record<string, number> = {};
  for (const d of delta) counts[d.verdict] = (counts[d.verdict] || 0) + 1;
  console.log('=== VERDICT COUNTS (96 NET-NEW) ===');
  console.log(counts);

  console.log('\n=== AUDIT DOCS & EMPTY PLACEHOLDERS ===');
  for (const d of delta.filter((x) => x.verdict === 'audit-docs-only' || x.verdict === 'empty-placeholders')) {
    console.log(`${d.branchName} (${d.verdict}) | conflict=${d.hasConflict} | files=${d.modifiedCodeFilesVsMain.length} | top="${d.topCommit}"`);
  }

  console.log('\n=== RECENT BRANCHES (behindMain <= 60) FULL CHECK AGAINST MAIN ===');
  const recent = delta.filter((x) => x.behindMain <= 60 && x.verdict !== 'audit-docs-only');
  for (const d of recent) {
    // Compare specific unique files/hunks directly against main HEAD
    const diffOut = await execGit(['diff', '--stat', `refs/heads/main..refs/heads/${d.branchName}`], {
      cwd: repoDir,
      allowNonZeroExit: true,
    });
    // Also check 3-way merge-tree net diff excluding docs and routeTree.gen.ts
    const mb = (await execGit(['merge-base', mainSha, `refs/heads/${d.branchName}`], { cwd: repoDir })).stdout.trim();
    const mt = await execGit(['merge-tree', mb, mainSha, `refs/heads/${d.branchName}`], {
      cwd: repoDir,
      allowNonZeroExit: true,
    });
    const touchedInMt = [...mt.stdout.matchAll(/(?:our|their)\s+\d+\s+[0-9a-f]+\s+([^\n]+)/g)].map((m) => m[1]);
    console.log(`\n* ${d.branchName} | cls=${d.classification} | behind=${d.behindMain} | ahead=${d.aheadOfMain} | conflict=${d.hasConflict}`);
    console.log('  topCommit:', d.topCommit);
    console.log('  newFilesNotInMain:', d.newFilesNotInMain);
    console.log('  missingMigSlugsInMain:', d.missingMigSlugsInMain);
    console.log('  missingSymbolsInMain:', d.missingSymbolsInMain);
    console.log('  mtTouchedFilesSample:', Array.from(new Set(touchedInMt)).slice(0, 12));
    console.log('  directDiffStatLines:', diffOut.stdout.trim().split('\n').slice(-1)[0]);
  }

  console.log('\n=== OLDER BRANCHES (behindMain > 60) WITH MISSING SYMBOLS / MIGRATIONS / NEW FILES ===');
  const olderWithMissing = delta.filter(
    (x) =>
      x.behindMain > 60 &&
      x.verdict === 'unique-missing-from-main'
  );
  for (const d of olderWithMissing) {
    console.log(`\n* ${d.branchName} | cls=${d.classification} | behind=${d.behindMain} | ahead=${d.aheadOfMain} | conflict=${d.hasConflict}`);
    console.log('  topCommit:', d.topCommit);
    console.log('  newFilesNotInMain:', d.newFilesNotInMain);
    console.log('  missingMigSlugsInMain:', d.missingMigSlugsInMain);
    console.log('  missingSymbolsInMain:', d.missingSymbolsInMain);
  }

  console.log('\n=== PARTIAL-MISSING-OR-UNMERGED-FIX BRANCHES ===');
  for (const d of delta.filter((x) => x.verdict === 'partial-missing-or-unmerged-fix')) {
    console.log(`${d.branchName} | behind=${d.behindMain} | conflict=${d.hasConflict} | top="${d.topCommit}"`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
