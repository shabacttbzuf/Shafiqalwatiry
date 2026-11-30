import express from 'express';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  OFFICIAL_REPO_SLUG,
  assertOfficialRepoInput,
  checkAndOptionallyPrepareCopilotDevBranch,
  checkGitCompatibility,
  compareBranchesBetweenSources,
  diffBranches,
  ensureOfficialRepoReady,
  ensureWorkspacesRoot,
  getCommitDetails,
  importAndVerifyBundle,
  importOfficialRepoFromGitHub,
  isOfficialRepoAvailable,
  listBranchCommits,
  listBranchTree,
  listBranchesDetailed,
  readBranchFile,
  resolveSafePath,
  runFullPhase1Verification,
  validateZipIsFullRepo,
} from './server/gitEngine.ts';
import {
  createJob,
  exportDurableSnapshot,
  getJob,
  listJobs,
  loadLatestPhase1Report,
  loadPersistedJobs,
  redactSecrets,
  restoreDurableSnapshot,
  savePhase1Report,
  updateJob,
} from './server/jobStore.ts';
import {
  analyzeBranchDeepWithGemini,
  loadAnalysisReport,
  renderAnalysisReportMarkdown,
  runAllBranchesAnalysis,
} from './server/analysisEngine.ts';
import {
  applySelectiveTransferToCopilotDev,
  ensureCopilotDevWorktree,
  listMergeCandidates,
  loadMergeLedger,
  loadWorktreeTestRuns,
  previewSelectiveTransfer,
  runWorktreeVerificationSuite,
  suggestConflictResolutionWithGemini,
} from './server/mergeWorkbench.ts';
import {
  attachRestaurantUpgradeProxy,
  createRestaurantProxyMiddleware,
  ensureRestaurantRuntimeStarted,
  getRestaurantRuntimeStatus,
  isInternalWorkbenchApiPath,
  scheduleRestaurantRuntimeBackgroundBoot,
} from './server/restaurantRuntime.ts';

dotenv.config();

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.workbench-workspaces');

function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function startServer() {
  await loadPersistedJobs();
  await ensureWorkspacesRoot();

  const app = express();
  app.use(createRestaurantProxyMiddleware());

  const jsonParser = express.json({ limit: '25mb' });
  app.use('/api', (req, res, next) => {
    if (req.path === '/git/import-bundle') {
      return next();
    }
    return jsonParser(req, res, next);
  });

  app.get('/api/runtime/status', async (_req, res) => {
    try {
      const status = await getRestaurantRuntimeStatus();
      res.json({ ok: true, ...status });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.post('/api/runtime/restart', async (_req, res) => {
    void ensureRestaurantRuntimeStarted({ forceRestart: true });
    res.status(202).json({ ok: true, restarting: true });
  });

  app.get('/api/health', async (_req, res) => {
    try {
      const gitCompatibility = await checkGitCompatibility();
      const latestReport = await loadLatestPhase1Report();
      res.json({
        ok: true,
        officialRepo: OFFICIAL_REPO_SLUG,
        gitCompatibility,
        hasLatestReport: Boolean(latestReport),
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.get('/api/jobs', (_req, res) => {
    res.json({ jobs: listJobs() });
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = getJob(req.params.id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }
    res.json({ job });
  });

  app.get('/api/git/report', async (_req, res) => {
    const report = await loadLatestPhase1Report();
    if (!report) {
      return res.status(404).json({ error: 'No Phase 1 verification report saved yet' });
    }
    res.json({ report });
  });

  app.get('/api/git/report/export', async (_req, res) => {
    const snapshot = await exportDurableSnapshot();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="clean-code-cloud-workbench-snapshot.json"`
    );
    res.send(JSON.stringify(snapshot, null, 2));
  });

  app.post('/api/git/report/restore', async (req, res) => {
    try {
      const result = await restoreDurableSnapshot(req.body);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 1: Start background full multi-branch import & verification for shabacttbzuf/clean-code-cloud
  app.post('/api/git/import-github', (req, res) => {
    try {
      const { repo, readToken, createCopilotDevIfMissing } = req.body ?? {};
      assertOfficialRepoInput(repo);

      const job = createJob('github-import', `Importing ${OFFICIAL_REPO_SLUG} (all branches)`);
      res.status(202).json({ jobId: job.id, status: job.status });

      void (async () => {
        try {
          updateJob(job.id, { status: 'running', progress: 5, stage: 'Starting Phase 1 verification' });
          const report = await runFullPhase1Verification({
            readToken: typeof readToken === 'string' ? readToken : undefined,
            createCopilotDevIfMissing: Boolean(createCopilotDevIfMissing),
            onProgress: (progress, stage) => updateJob(job.id, { progress, stage }),
            onLog: (log) => updateJob(job.id, { log }),
          });
          await savePhase1Report(report);
          updateJob(job.id, {
            status: 'completed',
            progress: 100,
            stage: 'Completed',
            result: {
              reportId: report.reportId,
              branchCount: report.githubImport?.branchCount ?? 0,
              totalCommitsCount: report.githubImport?.totalCommitsCount ?? 0,
              fsckOk: report.githubImport?.fsck.ok ?? false,
            },
            log: `Saved Phase 1 report ${report.reportId}`,
          });
        } catch (err: any) {
          updateJob(job.id, {
            status: 'failed',
            stage: 'Failed',
            error: redactSecrets(String(err?.message ?? err)),
            log: `Import failed: ${redactSecrets(String(err?.message ?? err))}`,
          });
        }
      })();
    } catch (err: any) {
      res.status(400).json({ error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 1: Upload and verify .bundle (or reject incomplete .zip without .git)
  app.post(
    '/api/git/import-bundle',
    express.raw({
      type: ['application/octet-stream', 'application/x-git-bundle', 'application/zip'],
      limit: '250mb',
    }),
    async (req, res) => {
      try {
        const rawName = String(req.headers['x-file-name'] || 'clean-code-cloud-all-branches.bundle');
        const safeName = path.basename(rawName).replace(/[^A-Za-z0-9._-]/g, '_');
        const payload = req.body;
        if (!Buffer.isBuffer(payload) || payload.length === 0) {
          return res.status(400).json({ error: 'Empty binary upload payload.' });
        }

        await ensureWorkspacesRoot();
        const uploadsDir = resolveSafePath(WORKSPACES_ROOT, 'uploads');
        await fs.mkdir(uploadsDir, { recursive: true });
        const uploadedPath = resolveSafePath(
          uploadsDir,
          `${Date.now()}-${crypto.randomUUID().slice(0, 6)}-${safeName}`
        );
        await fs.writeFile(uploadedPath, payload);

        if (safeName.toLowerCase().endsWith('.zip')) {
          const zipCheck = await validateZipIsFullRepo(uploadedPath);
          if (!zipCheck.isFullRepo) {
            await fs.rm(uploadedPath, { force: true });
            return res.status(422).json({
              ok: false,
              rejectedIncompleteZip: true,
              ...zipCheck,
            });
          }
          await fs.rm(uploadedPath, { force: true });
          return res.status(400).json({
            ok: false,
            error: 'Please export a .bundle file (git bundle create clean-code-cloud-all-branches.bundle --all) for guaranteed multi-branch verification.',
          });
        }

        const job = createJob('bundle-import', `Verifying and importing bundle ${safeName}`);
        res.status(202).json({ jobId: job.id, status: job.status, fileName: safeName });

        void (async () => {
          try {
            updateJob(job.id, { status: 'running', progress: 15, stage: 'Verifying git bundle' });
            const bundleRes = await importAndVerifyBundle({
              bundlePath: uploadedPath,
              sourceName: safeName,
              onLog: (log) => updateJob(job.id, { log }),
            });

            updateJob(job.id, { progress: 60, stage: 'Comparing bundle refs against GitHub' });
            const existingReport = await loadLatestPhase1Report();
            const githubRes = await importOfficialRepoFromGitHub({
              repoInput: OFFICIAL_REPO_SLUG,
              onLog: (log) => updateJob(job.id, { log }),
            });

            const comparison = compareBranchesBetweenSources(
              githubRes.branches,
              bundleRes.branches
            );

            const updatedReport = {
              reportId: `phase1-bundle-${Date.now()}`,
              generatedAt: new Date().toISOString(),
              officialRepo: OFFICIAL_REPO_SLUG,
              workspaceDir: githubRes.repoDir,
              gitCompatibility: existingReport?.gitCompatibility ?? (await checkGitCompatibility()),
              githubImport: {
                success: true,
                branchCount: githubRes.branches.length,
                tagCount: githubRes.tagCount,
                totalRefsCount: githubRes.totalRefsCount,
                totalCommitsCount: githubRes.totalCommitsCount,
                branches: githubRes.branches,
                fsck: githubRes.fsck,
              },
              bundleTest: {
                sourceType: 'uploaded-bundle' as const,
                verification: bundleRes.verification,
                bundleRepoFsck: bundleRes.fsck,
                comparisonWithGitHub: comparison,
              },
              zipRejectionTest: existingReport?.zipRejectionTest ?? null,
              worktreeTest: existingReport?.worktreeTest ?? null,
              copilotDevGitStatus: existingReport?.copilotDevGitStatus ?? null,
            };

            await savePhase1Report(updatedReport);
            updateJob(job.id, {
              status: 'completed',
              progress: 100,
              stage: 'Bundle verified and compared',
              result: {
                reportId: updatedReport.reportId,
                bundleBranchCount: bundleRes.branches.length,
                identicalAllBranches: comparison.identicalAllBranches,
              },
            });
          } catch (err: any) {
            updateJob(job.id, {
              status: 'failed',
              stage: 'Bundle verification failed',
              error: redactSecrets(String(err?.message ?? err)),
            });
          }
        })();
      } catch (err: any) {
        res.status(500).json({ error: redactSecrets(String(err?.message ?? err)) });
      }
    }
  );

  // Check and optionally create local Git branch copilot-dev from main (never overwrites existing)
  app.post('/api/git/copilot-dev/prepare', async (req, res) => {
    try {
      const { createIfMissing, readToken } = req.body ?? {};
      const repoDir = await ensureOfficialRepoReady(
        typeof readToken === 'string' ? readToken : undefined
      );
      const status = await checkAndOptionallyPrepareCopilotDevBranch(repoDir, {
        createIfMissing: Boolean(createIfMissing),
        readToken: typeof readToken === 'string' ? readToken : undefined,
      });
      res.json({ ok: true, status });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 2: Workspace availability & auto-recovery check
  app.get('/api/git/status', async (_req, res) => {
    try {
      const repoAvailableOnDisk = await isOfficialRepoAvailable();
      const latestReport = await loadLatestPhase1Report();
      res.json({
        ok: true,
        officialRepo: OFFICIAL_REPO_SLUG,
        repoAvailableOnDisk,
        hasPersistedReport: Boolean(latestReport),
        latestReportSummary: latestReport
          ? {
              reportId: latestReport.reportId,
              generatedAt: latestReport.generatedAt,
              branchCount: latestReport.githubImport?.branchCount ?? 0,
              totalCommitsCount: latestReport.githubImport?.totalCommitsCount ?? 0,
              fsckOk: latestReport.githubImport?.fsck.ok ?? false,
            }
          : null,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.post('/api/git/recover', async (req, res) => {
    try {
      const { readToken } = req.body ?? {};
      const repoDir = await ensureOfficialRepoReady(
        typeof readToken === 'string' ? readToken : undefined
      );
      res.json({ ok: true, recovered: true, repoDir });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 2: Read-only Branch Explorer
  app.get('/api/git/branches', async (req, res) => {
    try {
      const baseBranch = typeof req.query.base === 'string' && req.query.base ? req.query.base : 'main';
      const includeDivergence = req.query.divergence !== 'false';
      const repoDir = await ensureOfficialRepoReady();
      const branches = await listBranchesDetailed(repoDir, {
        baseBranch,
        includeDivergence,
      });
      res.json({
        ok: true,
        officialRepo: OFFICIAL_REPO_SLUG,
        baseBranch,
        totalBranches: branches.length,
        branches,
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 2: Read-only File Tree for a specific branch
  app.get('/api/git/tree', async (req, res) => {
    try {
      const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : 'main';
      const repoDir = await ensureOfficialRepoReady();
      const tree = await listBranchTree(repoDir, branch);
      res.json({ ok: true, ...tree });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 2: Read-only File Content Viewer for a specific branch + file path
  app.get('/api/git/file', async (req, res) => {
    try {
      const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : 'main';
      const filePath = typeof req.query.path === 'string' ? req.query.path : '';
      if (!filePath) {
        return res.status(400).json({ ok: false, error: 'Missing query parameter: path' });
      }
      const repoDir = await ensureOfficialRepoReady();
      const fileData = await readBranchFile(repoDir, branch, filePath);
      res.json({ ok: true, ...fileData });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 2: Read-only Commit Explorer
  app.get('/api/git/commits', async (req, res) => {
    try {
      const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : 'main';
      const limit = Number.parseInt(String(req.query.limit ?? '40'), 10) || 40;
      const skip = Number.parseInt(String(req.query.skip ?? '0'), 10) || 0;
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const repoDir = await ensureOfficialRepoReady();
      const data = await listBranchCommits(repoDir, branch, { limit, skip, search });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.get('/api/git/commit', async (req, res) => {
    try {
      const sha = typeof req.query.sha === 'string' ? req.query.sha : '';
      if (!sha) {
        return res.status(400).json({ ok: false, error: 'Missing query parameter: sha' });
      }
      const repoDir = await ensureOfficialRepoReady();
      const commit = await getCommitDetails(repoDir, sha);
      res.json({ ok: true, commit });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 2: Read-only Diff Viewer between any two branches
  app.get('/api/git/diff', async (req, res) => {
    try {
      const base = typeof req.query.base === 'string' && req.query.base ? req.query.base : 'main';
      const target = typeof req.query.target === 'string' ? req.query.target : '';
      const filePath = typeof req.query.file === 'string' && req.query.file ? req.query.file : undefined;
      const mode = req.query.mode === 'two-dot' ? 'two-dot' : 'three-dot';
      if (!target) {
        return res.status(400).json({ ok: false, error: 'Missing query parameter: target' });
      }
      const repoDir = await ensureOfficialRepoReady();
      const diff = await diffBranches(repoDir, base, target, { filePath, mode });
      res.json({ ok: true, ...diff });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Phase 3: Full dynamic multi-branch AI & engineering analysis + resumable checkpoint
  app.get('/api/analysis/report', async (_req, res) => {
    const report = await loadAnalysisReport();
    if (!report) {
      return res.status(404).json({ ok: false, error: 'No analysis report generated yet' });
    }
    res.json({ ok: true, report });
  });

  app.post('/api/analysis/start', async (req, res) => {
    try {
      const { resumeFromCheckpoint, runAiBatchSynthesis } = req.body ?? {};
      const job = createJob(
        'branch-analysis',
        resumeFromCheckpoint ? 'Resuming full branch analysis' : 'Starting full multi-branch analysis'
      );
      res.status(202).json({ ok: true, jobId: job.id, status: job.status });

      void (async () => {
        try {
          updateJob(job.id, { status: 'running', progress: 2, stage: 'Preparing repository mirror' });
          const repoDir = await ensureOfficialRepoReady();
          const report = await runAllBranchesAnalysis({
            repoDir,
            baseBranch: 'main',
            resumeFromCheckpoint: Boolean(resumeFromCheckpoint),
            runAiBatchSynthesis: runAiBatchSynthesis !== false,
            onProgress: (progress, stage) => updateJob(job.id, { progress, stage }),
            onLog: (log) => updateJob(job.id, { log }),
          });
          updateJob(job.id, {
            status: 'completed',
            progress: 100,
            stage: 'Analysis completed',
            result: {
              reportId: report.reportId,
              analyzedBranchesCount: report.analyzedBranchesCount,
              classificationCounts: report.classificationCounts,
            },
          });
        } catch (err: any) {
          updateJob(job.id, {
            status: 'failed',
            stage: 'Analysis interrupted',
            error: redactSecrets(String(err?.message ?? err)),
          });
        }
      })();
    } catch (err: any) {
      res.status(500).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.post('/api/analysis/branch-ai', async (req, res) => {
    try {
      const { branch } = req.body ?? {};
      if (!branch || typeof branch !== 'string') {
        return res.status(400).json({ ok: false, error: 'Missing branch parameter' });
      }
      const repoDir = await ensureOfficialRepoReady();
      const record = await analyzeBranchDeepWithGemini(repoDir, branch);
      res.json({ ok: true, record });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.get('/api/analysis/export', async (req, res) => {
    const report = await loadAnalysisReport();
    if (!report) {
      return res.status(404).json({ ok: false, error: 'No analysis report available to export' });
    }
    const format = req.query.format === 'markdown' ? 'markdown' : 'json';
    if (format === 'markdown') {
      const md = renderAnalysisReportMarkdown(report);
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="clean-code-cloud-branch-analysis.md"'
      );
      return res.send(md);
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="clean-code-cloud-branch-analysis.json"'
    );
    res.send(JSON.stringify(report, null, 2));
  });

  // Phase 4: Selective Merge & Development Workbench on local Git branch copilot-dev
  app.get('/api/merge/workspace', async (_req, res) => {
    try {
      const repoDir = await ensureOfficialRepoReady();
      const workspace = await ensureCopilotDevWorktree(repoDir);
      res.json({ ok: true, workspace });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.get('/api/merge/candidates', async (req, res) => {
    try {
      const includeAllAhead = req.query.includeAllAhead === 'true';
      const repoDir = await ensureOfficialRepoReady();
      const candidates = await listMergeCandidates(repoDir, { includeAllAhead });
      res.json({ ok: true, total: candidates.length, candidates });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.post('/api/merge/preview', async (req, res) => {
    try {
      const { sourceBranch, mode, commitShas, filePaths } = req.body ?? {};
      if (!sourceBranch || typeof sourceBranch !== 'string') {
        return res.status(400).json({ ok: false, error: 'Missing sourceBranch parameter' });
      }
      const transferMode =
        mode === 'cherry-pick' || mode === 'selective-files' ? mode : 'merge';
      const repoDir = await ensureOfficialRepoReady();
      const preview = await previewSelectiveTransfer(repoDir, {
        sourceBranch,
        mode: transferMode,
        commitShas: Array.isArray(commitShas) ? commitShas : undefined,
        filePaths: Array.isArray(filePaths) ? filePaths : undefined,
      });
      res.json({ ok: true, preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.post('/api/merge/resolve-ai', async (req, res) => {
    try {
      const { conflict, sourceBranch } = req.body ?? {};
      if (!conflict || !conflict.filePath || !sourceBranch) {
        return res.status(400).json({ ok: false, error: 'Missing conflict or sourceBranch payload' });
      }
      const suggestedContent = await suggestConflictResolutionWithGemini(conflict, String(sourceBranch));
      res.json({ ok: true, suggestedContent });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.post('/api/merge/apply', async (req, res) => {
    try {
      const {
        sourceBranch,
        mode,
        commitShas,
        filePaths,
        confirmedByUser,
        reviewedSensitiveChanges,
        resolvedFiles,
        note,
      } = req.body ?? {};

      if (!sourceBranch || typeof sourceBranch !== 'string') {
        return res.status(400).json({ ok: false, error: 'Missing sourceBranch parameter' });
      }
      const transferMode =
        mode === 'cherry-pick' || mode === 'selective-files' ? mode : 'merge';

      const repoDir = await ensureOfficialRepoReady();
      const entry = await applySelectiveTransferToCopilotDev(repoDir, {
        sourceBranch,
        mode: transferMode,
        commitShas: Array.isArray(commitShas) ? commitShas : undefined,
        filePaths: Array.isArray(filePaths) ? filePaths : undefined,
        confirmedByUser: Boolean(confirmedByUser),
        reviewedSensitiveChanges: Boolean(reviewedSensitiveChanges),
        resolvedFiles:
          resolvedFiles && typeof resolvedFiles === 'object' ? resolvedFiles : undefined,
        note: typeof note === 'string' ? note : undefined,
      });

      const workspace = await ensureCopilotDevWorktree(repoDir);
      res.json({ ok: true, entry, workspace });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  app.get('/api/merge/ledger', async (_req, res) => {
    const ledger = await loadMergeLedger();
    res.json({ ok: true, ledger });
  });

  app.get('/api/merge/tests/runs', async (_req, res) => {
    const runs = await loadWorktreeTestRuns();
    res.json({ ok: true, runs });
  });

  app.post('/api/merge/tests/run', async (req, res) => {
    try {
      const { installDepsIfNeeded, runFullNodeTests } = req.body ?? {};
      const job = createJob('worktree-tests', 'Running verification suite on copilot-dev worktree');
      res.status(202).json({ ok: true, jobId: job.id, status: job.status });

      void (async () => {
        try {
          updateJob(job.id, {
            status: 'running',
            progress: 15,
            stage: installDepsIfNeeded
              ? 'Installing dependencies & running TypeScript/Build/Tests in isolated worktree'
              : 'Running domain verification tests in isolated copilot-dev worktree',
          });
          const repoDir = await ensureOfficialRepoReady();
          const report = await runWorktreeVerificationSuite(repoDir, {
            installDepsIfNeeded: Boolean(installDepsIfNeeded),
            runFullNodeTests: Boolean(runFullNodeTests),
          });
          updateJob(job.id, {
            status: 'completed',
            progress: 100,
            stage: `Verification finished (${report.passedChecks}/${report.totalChecks} passed)`,
            result: report,
            log: `Run ${report.runId}: passed=${report.passedChecks}, failed=${report.failedChecks}, skipped=${report.skippedChecks}`,
          });
        } catch (err: any) {
          updateJob(job.id, {
            status: 'failed',
            stage: 'Verification suite failed',
            error: redactSecrets(String(err?.message ?? err)),
          });
        }
      })();
    } catch (err: any) {
      res.status(500).json({ ok: false, error: redactSecrets(String(err?.message ?? err)) });
    }
  });

  // Server-side Gemini endpoint (prepared for Phase 3 using gemini-4-hydrogen)
  app.post('/api/ai-analyze', async (req, res) => {
    try {
      const ai = createGeminiClient();
      if (!ai) {
        return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      }
      const { code, fileName, branch, taskDescription } = req.body ?? {};
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Analyze file "${String(fileName || '')}" on branch "${String(branch || '')}". Context: ${String(taskDescription || '')}\n\n\`\`\`\n${String(code || '')}\n\`\`\``,
      });
      res.json({ result: response.text });
    } catch (error: any) {
      res.status(500).json({ error: redactSecrets(error?.message || 'Failed to analyze code') });
    }
  });

  const PORT = Number(process.env.PORT) || 3000;
  const DIST_DIR = path.resolve(process.cwd(), 'dist');

  app.use(express.static(DIST_DIR, { index: false }));

  app.use((req, res, next) => {
    if (isInternalWorkbenchApiPath(req.path)) {
      return next();
    }
    res.sendFile(path.join(DIST_DIR, 'index.html'), (err) => {
      if (err) next(err);
    });
  });

  const server = http.createServer(app);
  attachRestaurantUpgradeProxy(server);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
    scheduleRestaurantRuntimeBackgroundBoot();
  });
}

startServer();
