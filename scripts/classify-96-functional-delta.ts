import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureOfficialRepoReady, execGit } from '../server/gitEngine.ts';
import { getCopilotDevWorktreePath } from '../server/mergeWorkbench.ts';

interface NetFile {
  status: string;
  path: string;
  additions: number;
  deletions: number;
}

interface BranchAuditItem {
  branchName: string;
  classification: string;
  aheadOfMain: number;
  behindMain: number;
  hasConflict: boolean;
  conflictingFiles: string[];
  netFilesCount: number;
  netFiles: NetFile[];
  commits: Array<{ shortSha: string; date: string; subject: string }>;
  domains: string[];
  migrationFiles: string[];
  testFiles: string[];
  routeOrComponentFiles: string[];
  libFiles: string[];
  keySymbolsAdded: string[];
}

async function walkFiles(dir: string, relBase = ''): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist' || e.name === '.output') continue;
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (e.isDirectory()) {
      out.push(...(await walkFiles(path.join(dir, e.name), rel)));
    } else {
      out.push(rel);
    }
  }
  return out;
}

async function main() {
  const repoDir = await ensureOfficialRepoReady();
  const mainSha = (await execGit(['rev-parse', 'refs/heads/main'], { cwd: repoDir })).stdout.trim();
  const worktreeDir = getCopilotDevWorktreePath();
  const raw = await fs.readFile(path.resolve(process.cwd(), '.workbench-data/candidate-96-audit.json'), 'utf8');
  const audit = JSON.parse(raw) as { branches: BranchAuditItem[] };

  const mainFilesList = await walkFiles(worktreeDir);
  const mainFileSet = new Set(mainFilesList);
  const mainMigSlugs = new Set(
    mainFilesList
      .filter((f) => f.startsWith('supabase/migrations/') && f.endsWith('.sql'))
      .map((f) => path.basename(f).replace(/^\d+_/, ''))
  );

  // Build corpus string of main src/ and supabase/ for symbol existence check
  const mainCorpusParts: string[] = [];
  for (const rel of mainFilesList) {
    if (rel.startsWith('src/') || rel.startsWith('supabase/') || rel.startsWith('tests/')) {
      const txt = await fs.readFile(path.join(worktreeDir, rel), 'utf8').catch(() => '');
      mainCorpusParts.push(txt);
    }
  }
  const mainCorpus = mainCorpusParts.join('\n');

  const results: Array<{
    branchName: string;
    classification: string;
    aheadOfMain: number;
    behindMain: number;
    hasConflict: boolean;
    newestCommitDate: string;
    topCommit: string;
    domains: string[];
    newFilesNotInMain: string[];
    missingMigSlugsInMain: string[];
    alreadyHasMigSlugsCount: number;
    missingSymbolsInMain: string[];
    modifiedCodeFilesVsMain: string[];
    diffLinesVsMainDirect: number;
    verdict: 'unique-missing-from-main' | 'partial-missing-or-unmerged-fix' | 'superseded-old-stage' | 'audit-docs-only' | 'empty-placeholders';
  }> = [];

  for (const b of audit.branches) {
    const newFilesNotInMain = b.netFiles
      .filter((f) => f.status === 'A' && !mainFileSet.has(f.path))
      .map((f) => f.path);

    const migSlugs = b.migrationFiles.map((m) => path.basename(m).replace(/^\d+_/, ''));
    const missingMigSlugsInMain = migSlugs.filter((s) => !mainMigSlugs.has(s));
    const alreadyHasMigSlugsCount = migSlugs.length - missingMigSlugsInMain.length;

    const missingSymbolsInMain = b.keySymbolsAdded.filter((sym) => {
      const clean = sym.replace(/^public\.|^private\.|["']/g, '');
      return clean.length > 3 && !mainCorpus.includes(clean);
    });

    const zeroByteAdded = b.netFiles.filter((f) => f.status === 'A' && f.additions === 0 && f.deletions === 0).length;
    const onlyDocs = b.netFiles.every((f) => f.path.startsWith('docs/') || f.path.endsWith('.md'));

    // Measure actual diff between main HEAD and branch HEAD restricted ONLY to the branch's unique files (excluding src/routeTree.gen.ts & docs)
    const codePaths = b.netFiles
      .map((f) => f.path)
      .filter((p) => p !== 'src/routeTree.gen.ts' && !p.startsWith('docs/') && !p.endsWith('.md'));

    let diffLinesVsMainDirect = 0;
    const modifiedCodeFilesVsMain: string[] = [];
    if (codePaths.length > 0) {
      const mb = (await execGit(['merge-base', mainSha, `refs/heads/${b.branchName}`], { cwd: repoDir })).stdout.trim();
      // Check each code path via 3-way merge-tree or file diff where branch has newer changes not in main
      const mt = await execGit(['merge-tree', mb, mainSha, `refs/heads/${b.branchName}`, '--', ...codePaths.slice(0, 40)], {
        cwd: repoDir,
        allowNonZeroExit: true,
        timeoutMs: 10_000,
      });
      diffLinesVsMainDirect = mt.stdout.split('\n').length;
      for (const cp of codePaths) {
        if (!mainFileSet.has(cp)) {
          modifiedCodeFilesVsMain.push(`+NEW:${cp}`);
        } else {
          // Compare branch version vs main version on cp using git diff main branch -- cp (note: if behind is large, check if branch lines exist in main)
          modifiedCodeFilesVsMain.push(cp);
        }
      }
    }

    let verdict: (typeof results)[number]['verdict'] = 'partial-missing-or-unmerged-fix';
    if (zeroByteAdded > 0 && zeroByteAdded === b.migrationFiles.length && b.netFilesCount === zeroByteAdded + 1) {
      verdict = 'empty-placeholders';
    } else if (onlyDocs) {
      verdict = 'audit-docs-only';
    } else if (
      newFilesNotInMain.filter((p) => !p.startsWith('docs/')).length === 0 &&
      missingMigSlugsInMain.length === 0 &&
      missingSymbolsInMain.length === 0 &&
      b.behindMain > 100
    ) {
      verdict = 'superseded-old-stage';
    } else if (
      b.behindMain <= 30 ||
      missingSymbolsInMain.length > 0 ||
      missingMigSlugsInMain.length > 0 ||
      newFilesNotInMain.some((p) => !p.startsWith('docs/'))
    ) {
      verdict = 'unique-missing-from-main';
    }

    results.push({
      branchName: b.branchName,
      classification: b.classification,
      aheadOfMain: b.aheadOfMain,
      behindMain: b.behindMain,
      hasConflict: b.hasConflict,
      newestCommitDate: b.commits[0]?.date ?? '',
      topCommit: b.commits[0]?.subject ?? '',
      domains: b.domains,
      newFilesNotInMain,
      missingMigSlugsInMain,
      alreadyHasMigSlugsCount,
      missingSymbolsInMain,
      modifiedCodeFilesVsMain,
      diffLinesVsMainDirect,
      verdict,
    });
  }

  await fs.writeFile(
    path.resolve(process.cwd(), '.workbench-data/candidate-96-functional-delta.json'),
    JSON.stringify(results, null, 2),
    'utf8'
  );

  const byVerdict: Record<string, number> = {};
  for (const r of results) {
    byVerdict[r.verdict] = (byVerdict[r.verdict] ?? 0) + 1;
  }
  console.log('VERDICT COUNTS:', byVerdict);

  console.log('\n=== UNIQUE / MISSING OR RECENT BRANCHES (behind <= 60 OR new files/symbols/migrations missing in main) ===');
  for (const r of results.filter((x) => x.verdict === 'unique-missing-from-main' || x.verdict === 'audit-docs-only')) {
    console.log(
      `${r.branchName} | verdict=${r.verdict} | behind=${r.behindMain} | conflict=${r.hasConflict} | newFiles=${r.newFilesNotInMain.length} | missingMig=${r.missingMigSlugsInMain.length} | missingSym=${r.missingSymbolsInMain.length} | domains=[${r.domains.join(',')}] | top="${r.topCommit}"`
    );
    if (r.newFilesNotInMain.length > 0) console.log('   newFiles:', r.newFilesNotInMain.slice(0, 10));
    if (r.missingMigSlugsInMain.length > 0) console.log('   missingMig:', r.missingMigSlugsInMain);
    if (r.missingSymbolsInMain.length > 0) console.log('   missingSym:', r.missingSymbolsInMain);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
