import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureOfficialRepoReady, execGit } from '../server/gitEngine.ts';
import { getCopilotDevWorktreePath } from '../server/mergeWorkbench.ts';

async function main() {
  const repoDir = await ensureOfficialRepoReady();
  const worktreeDir = getCopilotDevWorktreePath();
  const audit = JSON.parse(
    await fs.readFile(path.resolve(process.cwd(), '.workbench-data/candidate-96-audit.json'), 'utf8')
  ) as { branches: Array<any> };

  const findings: Array<any> = [];

  for (const b of audit.branches) {
    const codeFiles = b.netFiles
      .map((f: any) => f.path as string)
      .filter((p: string) => p !== 'src/routeTree.gen.ts');

    if (codeFiles.length === 0) continue;

    // For each file touched by this branch, check if its branch content is DIFFERENT from main HEAD
    // Specifically, check lines ADDED by this branch (relative to merge-base) that do NOT appear in main HEAD's version of that file!
    const mb = (
      await execGit(['merge-base', 'refs/heads/main', `refs/heads/${b.branchName}`], {
        cwd: repoDir,
      })
    ).stdout.trim();

    const patchFromMb = (
      await execGit(['diff', '--unified=0', `${mb}..refs/heads/${b.branchName}`, '--', ...codeFiles], {
        cwd: repoDir,
        allowNonZeroExit: true,
        timeoutMs: 15_000,
      })
    ).stdout;

    // Parse per-file added lines from mb..branch, and check if each non-trivial added line exists in main HEAD's file
    let currentFile = '';
    const fileAddedLines = new Map<string, string[]>();
    for (const line of patchFromMb.split('\n')) {
      if (line.startsWith('+++ b/')) {
        currentFile = line.slice(6).trim();
      } else if (line.startsWith('+') && !line.startsWith('+++') && currentFile) {
        const trimmed = line.slice(1).trim();
        if (trimmed.length >= 6 && !trimmed.startsWith('//') && !trimmed.startsWith('--')) {
          const arr = fileAddedLines.get(currentFile) ?? [];
          arr.push(trimmed);
          fileAddedLines.set(currentFile, arr);
        }
      }
    }

    const filesWithUnmergedLines: Array<{ file: string; totalAdded: number; unmergedCount: number; sampleLines: string[] }> = [];
    for (const [fp, lines] of fileAddedLines.entries()) {
      if (fp === 'supabase/COMPLETE_DATABASE.sql' || fp === 'supabase/MIGRATION_MANIFEST.md') continue;
      let mainContent = '';
      try {
        mainContent = await fs.readFile(path.join(worktreeDir, fp), 'utf8');
      } catch {
        mainContent = '';
      }
      // If file doesn't exist in main and is a migration, also check if another migration with same slug exists
      let altMigContent = '';
      if (!mainContent && fp.startsWith('supabase/migrations/')) {
        const slug = path.basename(fp).replace(/^\d+_/, '');
        const migDir = path.join(worktreeDir, 'supabase/migrations');
        const entries = await fs.readdir(migDir).catch(() => []);
        const match = entries.find((e) => e.endsWith(`_${slug}`));
        if (match) {
          altMigContent = await fs.readFile(path.join(migDir, match), 'utf8').catch(() => '');
        }
      }
      const haystack = mainContent || altMigContent;
      const unmerged = lines.filter((l) => !haystack.includes(l));
      if (unmerged.length > 0) {
        filesWithUnmergedLines.push({
          file: fp,
          totalAdded: lines.length,
          unmergedCount: unmerged.length,
          sampleLines: unmerged.slice(0, 5),
        });
      }
    }

    const totalUnmergedLines = filesWithUnmergedLines.reduce((acc, f) => acc + f.unmergedCount, 0);
    findings.push({
      branchName: b.branchName,
      classification: b.classification,
      behindMain: b.behindMain,
      aheadOfMain: b.aheadOfMain,
      hasConflict: b.hasConflict,
      topCommit: b.commits[0]?.subject ?? '',
      domains: b.domains,
      unmergedFilesCount: filesWithUnmergedLines.length,
      totalUnmergedLines,
      filesWithUnmergedLines,
    });
  }

  findings.sort((a, b) => b.totalUnmergedLines - a.totalUnmergedLines);
  await fs.writeFile(
    path.resolve(process.cwd(), '.workbench-data/candidate-96-unmerged-lines.json'),
    JSON.stringify(findings, null, 2),
    'utf8'
  );

  const zeroUnmerged = findings.filter((f) => f.totalUnmergedLines === 0);
  const nonZeroUnmerged = findings.filter((f) => f.totalUnmergedLines > 0);
  console.log({ totalChecked: findings.length, zeroUnmergedInMainCode: zeroUnmerged.length, hasRealUnmergedCodeLines: nonZeroUnmerged.length });

  console.log('\n=== TOP BRANCHES WITH REAL UNMERGED LINES NOT FOUND IN MAIN ===');
  for (const f of nonZeroUnmerged) {
    console.log(
      `${f.branchName} | behind=${f.behindMain} | conflict=${f.hasConflict} | files=${f.unmergedFilesCount} | unmergedLines=${f.totalUnmergedLines} | domains=[${f.domains.join(',')}] | top="${f.topCommit}"`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
