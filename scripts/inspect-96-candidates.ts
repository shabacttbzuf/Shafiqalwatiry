import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureOfficialRepoReady, execGit, listBranchesDetailed } from '../server/gitEngine.ts';
import { loadAnalysisReport } from '../server/analysisEngine.ts';
import { getCopilotDevWorktreePath } from '../server/mergeWorkbench.ts';

interface BranchDeepInfo {
  branchName: string;
  classification: string;
  aheadOfMain: number;
  behindMain: number;
  hasConflict: boolean;
  conflictingFiles: string[];
  netFilesCount: number;
  netFiles: Array<{ status: string; path: string; additions: number; deletions: number }>;
  commits: Array<{ shortSha: string; date: string; subject: string }>;
  domains: string[];
  migrationFiles: string[];
  testFiles: string[];
  routeOrComponentFiles: string[];
  libFiles: string[];
  patchSample: string;
  keySymbolsAdded: string[];
}

async function main() {
  const repoDir = await ensureOfficialRepoReady();
  const mainSha = (await execGit(['rev-parse', 'refs/heads/main'], { cwd: repoDir })).stdout.trim();
  const report = await loadAnalysisReport();
  const reportMap = new Map((report?.branches ?? []).map((b) => [b.branchName, b]));

  const branches = await listBranchesDetailed(repoDir, { baseBranch: 'main', includeDivergence: true });
  const aheadBranches = branches.filter((b) => b.name !== 'main' && b.name !== 'copilot-dev' && b.ahead > 0);

  const netNewBranches: BranchDeepInfo[] = [];

  for (const b of aheadBranches) {
    const mb = (await execGit(['merge-base', mainSha, `refs/heads/${b.name}`], { cwd: repoDir })).stdout.trim();
    if (!mb) continue;
    const mt = await execGit(['merge-tree', mb, mainSha, `refs/heads/${b.name}`], {
      cwd: repoDir,
      allowNonZeroExit: true,
      timeoutMs: 15_000,
    });
    if (mt.stdout.trim().length === 0) continue; // already superseded in main

    const hasConflict = mt.stdout.includes('<<<<<<<');
    // Extract conflicting paths from merge-tree output
    const conflictFileMatches = [...mt.stdout.matchAll(/(?:changed in both|added in both)\n\s+base\s+\S+\s+\S+\s+([^\n]+)|(?:our|their)\s+\S+\s+\S+\s+([^\n]+)/g)];
    const conflictSet = new Set<string>();
    const mtLines = mt.stdout.split('\n');
    let lastSawConflictHeader = false;
    for (let i = 0; i < mtLines.length; i++) {
      const l = mtLines[i];
      if (/^(changed in both|added in both|removed in local|removed in remote)/.test(l)) {
        lastSawConflictHeader = true;
      } else if (lastSawConflictHeader && /^\s+(base|our|their)\s+\d+\s+[0-9a-f]+\s+(.+)$/.test(l)) {
        const m = l.match(/^\s+(?:base|our|their)\s+\d+\s+[0-9a-f]+\s+(.+)$/);
        if (m) conflictSet.add(m[1].trim());
      } else if (l.startsWith('@@') || l.startsWith('+<<<<<<<')) {
        lastSawConflictHeader = false;
      }
    }

    // Also use actual diff of unique branch changes (mb..branch) vs main
    const [nameStatusRes, numstatRes, logRes, diffPatchRes] = await Promise.all([
      execGit(['diff', '--name-status', `${mb}..refs/heads/${b.name}`], { cwd: repoDir }),
      execGit(['diff', '--numstat', `${mb}..refs/heads/${b.name}`], { cwd: repoDir }),
      execGit(['log', '--format=%h|%cI|%s', '-n', '20', `${mainSha}..refs/heads/${b.name}`], { cwd: repoDir }),
      execGit(['diff', '--unified=1', `${mb}..refs/heads/${b.name}`], { cwd: repoDir, timeoutMs: 15_000 }),
    ]);

    const statMap = new Map<string, { additions: number; deletions: number }>();
    for (const line of numstatRes.stdout.split('\n').filter(Boolean)) {
      const [a = '0', d = '0', ...p] = line.split('\t');
      const fp = p[p.length - 1] || '';
      if (fp) {
        statMap.set(fp, {
          additions: a === '-' ? 0 : Number.parseInt(a, 10) || 0,
          deletions: d === '-' ? 0 : Number.parseInt(d, 10) || 0,
        });
      }
    }

    const netFiles: BranchDeepInfo['netFiles'] = [];
    for (const line of nameStatusRes.stdout.split('\n').filter(Boolean)) {
      const parts = line.split('\t');
      const status = (parts[0] || 'M').charAt(0);
      const fp = parts[parts.length - 1] || '';
      if (fp) {
        const st = statMap.get(fp) ?? { additions: 0, deletions: 0 };
        netFiles.push({ status, path: fp, ...st });
      }
    }

    const commits = logRes.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [shortSha = '', date = '', ...subj] = line.split('|');
        return { shortSha, date, subject: subj.join('|') };
      });

    // Extract added functions / policies / exports / routes
    const addedLines = diffPatchRes.stdout
      .split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'));
    const symbols = new Set<string>();
    for (const l of addedLines) {
      const mFn = l.match(/\+\s*(?:export\s+(?:async\s+)?function|export\s+const|CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION|CREATE\s+POLICY|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|CREATE\s+(?:UNIQUE\s+)?INDEX(?:\s+IF\s+NOT\s+EXISTS)?)\s+([A-Za-z0-9_."]+)/i);
      if (mFn) symbols.add(mFn[1]);
    }

    const analyzed = reportMap.get(b.name);
    const domains: string[] = [];
    if (analyzed?.domainImpacts.databaseRls.touched) domains.push('DB/RLS');
    if (analyzed?.domainImpacts.companyBranchIsolation.touched) domains.push('Isolation');
    if (analyzed?.domainImpacts.permissionsAuth.touched) domains.push('Permissions/Auth');
    if (analyzed?.domainImpacts.financialInventory.touched) domains.push('Financial/Inventory');
    if (analyzed?.domainImpacts.offlineSync.touched) domains.push('OfflineSync');

    netNewBranches.push({
      branchName: b.name,
      classification: analyzed?.classification ?? 'unclassified',
      aheadOfMain: b.ahead,
      behindMain: b.behind,
      hasConflict,
      conflictingFiles: Array.from(conflictSet),
      netFilesCount: netFiles.length,
      netFiles,
      commits,
      domains,
      migrationFiles: netFiles.filter((f) => f.path.startsWith('supabase/migrations/')).map((f) => f.path),
      testFiles: netFiles.filter((f) => f.path.startsWith('tests/') || f.path.startsWith('supabase/tests/')).map((f) => f.path),
      routeOrComponentFiles: netFiles.filter((f) => f.path.startsWith('src/routes/') || f.path.startsWith('src/components/')).map((f) => f.path),
      libFiles: netFiles.filter((f) => f.path.startsWith('src/lib/') || f.path.startsWith('supabase/functions/')).map((f) => f.path),
      patchSample: diffPatchRes.stdout.slice(0, 6000),
      keySymbolsAdded: Array.from(symbols).slice(0, 20),
    });
  }

  // Also check 5 conflict-free branches with full diffs
  const cleanFive = netNewBranches.filter((b) => !b.hasConflict);

  // Also diagnose migration-snapshot-consistency.test.mjs in worktree-copilot-dev
  const worktreeDir = getCopilotDevWorktreePath();
  const snapshotPath = path.join(worktreeDir, 'supabase', 'COMPLETE_DATABASE.sql');
  const migrationsDir = path.join(worktreeDir, 'supabase', 'migrations');
  const manifestPath = path.join(worktreeDir, 'supabase', 'MIGRATION_MANIFEST.md');

  const [snapshotStat, manifestRaw, migEntries] = await Promise.all([
    fs.stat(snapshotPath),
    fs.readFile(manifestPath, 'utf8'),
    fs.readdir(migrationsDir),
  ]);
  const snapshotRaw = await fs.readFile(snapshotPath, 'utf8');
  const migFiles = migEntries.filter((n) => n.endsWith('.sql')).sort();

  // O(N) equivalent of normalizeExecutableSql using array stack (no string reallocation + regex on millions of chars!)
  const t0 = Date.now();
  function fastNormalize(source: string): string {
    const lines = source.split(/\r?\n/);
    const filtered: string[] = [];
    for (const line of lines) {
      if (line.trimStart().startsWith('--')) continue;
      if (/^\s*(BEGIN|COMMIT)\s*;\s*$/i.test(line)) continue;
      filtered.push(line);
    }
    const text = filtered.join('\n');
    const out: string[] = [];
    let inSingle = false;
    let inDouble = false;
    let pendingSpace = false;

    const popTrailingSpaces = () => {
      while (out.length > 0 && /\s/.test(out[out.length - 1])) {
        out.pop();
      }
    };

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (inSingle) {
        out.push(ch);
        if (ch === '\\' && next) {
          out.push(next);
          i++;
        } else if (ch === "'" && next === "'") {
          out.push(next);
          i++;
        } else if (ch === "'") {
          inSingle = false;
        }
        continue;
      }
      if (inDouble) {
        out.push(ch);
        if (ch === '"' && next === '"') {
          out.push(next);
          i++;
        } else if (ch === '"') {
          inDouble = false;
        }
        continue;
      }
      if (ch === "'") {
        const last = out[out.length - 1] ?? '';
        if (pendingSpace && out.length > 0 && last !== '(' && last !== ',') out.push(' ');
        pendingSpace = false;
        out.push(ch);
        inSingle = true;
        continue;
      }
      if (ch === '"') {
        const last = out[out.length - 1] ?? '';
        if (pendingSpace && out.length > 0 && last !== '(' && last !== ',') out.push(' ');
        pendingSpace = false;
        out.push(ch);
        inDouble = true;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
        pendingSpace = true;
        continue;
      }
      if (ch === '(' || ch === ')' || ch === ',') {
        popTrailingSpaces();
        out.push(ch);
        pendingSpace = false;
        continue;
      }
      const last = out[out.length - 1] ?? '';
      if (pendingSpace && out.length > 0 && last !== '(' && last !== ',') out.push(' ');
      out.push(ch);
      pendingSpace = false;
    }
    return out.join('').trim();
  }

  const normSnapshot = fastNormalize(snapshotRaw);
  const missingInSnapshot: string[] = [];
  for (const mf of migFiles) {
    const src = await fs.readFile(path.join(migrationsDir, mf), 'utf8');
    const normSrc = fastNormalize(src);
    if (!normSnapshot.includes(normSrc)) {
      missingInSnapshot.push(mf);
    }
  }
  const manifestFiles = [...manifestRaw.matchAll(/supabase\/migrations\/([A-Za-z0-9_.-]+\.sql)/g)].map((m) => m[1]);
  const snapshotMarkerFiles = [...snapshotRaw.matchAll(/^-- SOURCE MIGRATION: ([^\r\n]+)$/gm)].map((m) => m[1].trim());
  const fastElapsedMs = Date.now() - t0;

  const diagnostic = {
    snapshotSizeBytes: snapshotStat.size,
    migrationsCount: migFiles.length,
    manifestFilesCount: manifestFiles.length,
    snapshotMarkersCount: snapshotMarkerFiles.length,
    missingInSnapshot,
    fastNormalizeDurationMs: fastElapsedMs,
    punctuationCountInSnapshot: (snapshotRaw.match(/[(),]/g) || []).length,
  };

  await fs.mkdir(path.resolve(process.cwd(), '.workbench-data'), { recursive: true });
  await fs.writeFile(
    path.resolve(process.cwd(), '.workbench-data', 'candidate-96-audit.json'),
    JSON.stringify({ totalNetNew: netNewBranches.length, cleanFiveCount: cleanFive.length, diagnostic, branches: netNewBranches }, null, 2),
    'utf8'
  );

  console.log('=== SUMMARY ===');
  console.log('totalNetNew:', netNewBranches.length, 'cleanFive:', cleanFive.map((b) => b.branchName));
  console.log('diagnostic:', diagnostic);
  console.log('\n=== CLEAN 5 DETAILS ===');
  for (const b of cleanFive) {
    console.log(`\n--- ${b.branchName} (${b.classification}, ahead=${b.aheadOfMain}, behind=${b.behindMain}) ---`);
    console.log('Commits:', b.commits.map((c) => `${c.shortSha} ${c.subject}`));
    console.log('Files:', b.netFiles.map((f) => `${f.status} ${f.path} (+${f.additions}/-${f.deletions})`));
    console.log('Symbols:', b.keySymbolsAdded);
  }
  console.log('\n=== ALL 96 BRANCHES INDEX ===');
  for (const b of netNewBranches) {
    console.log(
      `${b.branchName} | cls=${b.classification} | conflict=${b.hasConflict} | files=${b.netFilesCount} | ahead=${b.aheadOfMain} | domains=[${b.domains.join(',')}] | mig=${b.migrationFiles.length} | tests=${b.testFiles.length} | routes=${b.routeOrComponentFiles.length} | libs=${b.libFiles.length}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
