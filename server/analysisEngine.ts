import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import {
  OFFICIAL_REPO_SLUG,
  assertBranchExists,
  execGit,
  listBranchesDetailed,
  type DetailedBranchInfo,
} from './gitEngine.ts';
import { redactSecrets } from './jobStore.ts';

export type BranchClassification =
  | 'ready'
  | 'needs-adjustment'
  | 'risky'
  | 'duplicate'
  | 'incomplete';

export type DomainImpactKey =
  | 'databaseRls'
  | 'companyBranchIsolation'
  | 'permissionsAuth'
  | 'financialInventory'
  | 'offlineSync';

export interface BranchDomainImpacts {
  databaseRls: { touched: boolean; severity: 'none' | 'info' | 'warning' | 'critical'; notes: string[] };
  companyBranchIsolation: { touched: boolean; severity: 'none' | 'info' | 'warning' | 'critical'; notes: string[] };
  permissionsAuth: { touched: boolean; severity: 'none' | 'info' | 'warning' | 'critical'; notes: string[] };
  financialInventory: { touched: boolean; severity: 'none' | 'info' | 'warning' | 'critical'; notes: string[] };
  offlineSync: { touched: boolean; severity: 'none' | 'info' | 'warning' | 'critical'; notes: string[] };
}

export interface AnalysisEvidenceItem {
  commitSha: string;
  filePath: string;
  signal: string;
  rationale: string;
  excerpt: string;
}

export interface AnalyzedBranchRecord {
  branchName: string;
  category: string;
  headSha: string;
  baseBranch: string;
  mergeBaseSha: string | null;
  ahead: number;
  behind: number;
  readVerified: boolean;
  analyzedAt: string;
  classification: BranchClassification;
  classificationReason: string;
  recommendedAction: string;
  affectedFilesCount: number;
  totalAdditions: number;
  totalDeletions: number;
  affectedFiles: Array<{
    status: string;
    path: string;
    additions: number;
    deletions: number;
  }>;
  uniqueCommits: Array<{
    sha: string;
    shortSha: string;
    author: string;
    date: string;
    subject: string;
  }>;
  conflictsWithMain: {
    checked: boolean;
    hasConflict: boolean;
    conflictingFiles: string[];
  };
  relatedBranches: {
    identicalShaBranches: string[];
    highOverlapBranches: Array<{ branch: string; sharedFilesCount: number; overlapRatio: number }>;
  };
  domainImpacts: BranchDomainImpacts;
  featureHighlights: string[];
  missingInMain: string[];
  evidence: AnalysisEvidenceItem[];
  aiSynthesis?: {
    status: 'completed' | 'skipped-no-key' | 'error';
    model?: string;
    summaryAr?: string;
    riskNotesAr?: string;
    error?: string;
    generatedAt: string;
  };
}

export interface FullAnalysisReport {
  reportId: string;
  officialRepo: string;
  baseBranch: string;
  mainSha: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  status: 'in-progress' | 'completed';
  totalDiscoveredBranches: number;
  analyzedBranchesCount: number;
  remainingBranchNames: string[];
  classificationCounts: Record<BranchClassification, number>;
  domainImpactCounts: Record<DomainImpactKey, number>;
  branches: AnalyzedBranchRecord[];
  crossBranchConflicts: Array<{
    filePath: string;
    branches: string[];
  }>;
  executiveSummaryAr: string;
}

const ANALYSIS_DIR = path.resolve(process.cwd(), '.workbench-data', 'analysis');
const CHECKPOINT_FILE = path.join(ANALYSIS_DIR, 'latest-analysis-report.json');

let persistChain: Promise<void> = Promise.resolve();

async function atomicWriteAnalysis(report: FullAnalysisReport): Promise<void> {
  await fs.mkdir(ANALYSIS_DIR, { recursive: true });
  const tmp = `${CHECKPOINT_FILE}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(report, null, 2), 'utf8');
  await fs.rename(tmp, CHECKPOINT_FILE);
}

function enqueueSaveAnalysis(report: FullAnalysisReport): Promise<void> {
  persistChain = persistChain.then(() => atomicWriteAnalysis(report)).catch((err) => {
    console.error('Analysis save error:', redactSecrets(String(err)));
  });
  return persistChain;
}

export async function loadAnalysisReport(): Promise<FullAnalysisReport | null> {
  try {
    const raw = await fs.readFile(CHECKPOINT_FILE, 'utf8');
    return JSON.parse(raw) as FullAnalysisReport;
  } catch {
    return null;
  }
}

function createGeminiClient(): GoogleGenAI | null {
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

function inspectDomainSignals(
  branchName: string,
  files: AnalyzedBranchRecord['affectedFiles'],
  diffText: string,
  commits: AnalyzedBranchRecord['uniqueCommits']
): {
  domainImpacts: BranchDomainImpacts;
  evidence: AnalysisEvidenceItem[];
  hasRiskyPattern: boolean;
  hasIncompletePattern: boolean;
  featureHighlights: string[];
  missingInMain: string[];
} {
  const primarySha = commits[0]?.sha || '';
  const evidence: AnalysisEvidenceItem[] = [];
  const featureHighlights: string[] = [];
  const missingInMain: string[] = [];

  const impacts: BranchDomainImpacts = {
    databaseRls: { touched: false, severity: 'none', notes: [] },
    companyBranchIsolation: { touched: false, severity: 'none', notes: [] },
    permissionsAuth: { touched: false, severity: 'none', notes: [] },
    financialInventory: { touched: false, severity: 'none', notes: [] },
    offlineSync: { touched: false, severity: 'none', notes: [] },
  };

  let hasRiskyPattern = false;
  let hasIncompletePattern = false;

  const addedLines = diffText
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1));
  const removedLines = diffText
    .split('\n')
    .filter((l) => l.startsWith('-') && !l.startsWith('---'))
    .map((l) => l.slice(1));

  const addedJoined = addedLines.join('\n');
  const removedJoined = removedLines.join('\n');

  const findExcerpt = (pattern: RegExp, fallbackFile: string): { file: string; excerpt: string } => {
    const line = addedLines.find((l) => pattern.test(l)) || removedLines.find((l) => pattern.test(l)) || '';
    return {
      file: fallbackFile,
      excerpt: line.trim().slice(0, 200),
    };
  };

  // 1. Database & RLS inspection
  const dbFiles = files.filter((f) =>
    /supabase|migrations|\.sql$|drizzle|schema/i.test(f.path)
  );
  if (dbFiles.length > 0 || /CREATE POLICY|ALTER TABLE|SECURITY DEFINER|ROW LEVEL SECURITY/i.test(diffText)) {
    impacts.databaseRls.touched = true;
    impacts.databaseRls.severity = 'info';
    impacts.databaseRls.notes.push(`تعديل ${dbFiles.length || 1} ملف في طبقة قاعدة البيانات أو الترحيلات.`);

    if (/DISABLE ROW LEVEL SECURITY|DROP POLICY/i.test(addedJoined)) {
      hasRiskyPattern = true;
      impacts.databaseRls.severity = 'critical';
      impacts.databaseRls.notes.push('تحذير أمني: رصد تعطيل RLS أو حذف سياسة وصول في التغييرات المضافة.');
      const ex = findExcerpt(/DISABLE ROW LEVEL SECURITY|DROP POLICY/i, dbFiles[0]?.path || files[0]?.path || '');
      evidence.push({
        commitSha: primarySha,
        filePath: ex.file,
        signal: 'RLS_RELAXATION_RISK',
        rationale: 'إزالة سياسة RLS أو تعطيلها قد يكشف بيانات المستأجرين.',
        excerpt: ex.excerpt,
      });
    } else if (/SECURITY DEFINER/i.test(addedJoined) && !/SET search_path/i.test(addedJoined)) {
      hasRiskyPattern = true;
      impacts.databaseRls.severity = 'warning';
      impacts.databaseRls.notes.push('دالة SECURITY DEFINER مضافة دون ضبط search_path صريح.');
      const ex = findExcerpt(/SECURITY DEFINER/i, dbFiles[0]?.path || files[0]?.path || '');
      evidence.push({
        commitSha: primarySha,
        filePath: ex.file,
        signal: 'SECURITY_DEFINER_SEARCH_PATH',
        rationale: 'استخدام SECURITY DEFINER بدون SET search_path يتطلب مراجعة أمنية.',
        excerpt: ex.excerpt,
      });
    } else if (/DROP TABLE|TRUNCATE\s+/i.test(addedJoined)) {
      hasRiskyPattern = true;
      impacts.databaseRls.severity = 'critical';
      impacts.databaseRls.notes.push('تغيير ترحيل يحتوي على DROP TABLE أو TRUNCATE.');
    } else if (dbFiles[0]) {
      evidence.push({
        commitSha: primarySha,
        filePath: dbFiles[0].path,
        signal: 'DATABASE_MIGRATION_CHANGE',
        rationale: 'تحديث ترحيلات قاعدة البيانات أو سياسات الجداول.',
        excerpt: `${dbFiles[0].status} ${dbFiles[0].path} (+${dbFiles[0].additions}/-${dbFiles[0].deletions})`,
      });
    }
  }

  // 2. Company & Branch Isolation inspection
  const isolationFiles = files.filter((f) =>
    /company|branch|tenant|rls|scope|switcher/i.test(f.path)
  );
  if (isolationFiles.length > 0 || /company_id|branch_id|activeCompanyId|activeBranchId/i.test(diffText)) {
    impacts.companyBranchIsolation.touched = true;
    impacts.companyBranchIsolation.severity = 'info';
    impacts.companyBranchIsolation.notes.push('يمس منطق عزل الشركات والفروع أو سياق النطاق النشط.');

    if (/company_id|branch_id/i.test(removedJoined) && !/company_id|branch_id/i.test(addedJoined)) {
      hasRiskyPattern = true;
      impacts.companyBranchIsolation.severity = 'critical';
      impacts.companyBranchIsolation.notes.push('تحذير: حذف مرجع company_id/branch_id دون بديل مكافئ في الإضافات.');
    }
    const targetFile = isolationFiles[0]?.path || files[0]?.path || '';
    if (targetFile) {
      const ex = findExcerpt(/company_id|branch_id|activeCompany|activeBranch/i, targetFile);
      evidence.push({
        commitSha: primarySha,
        filePath: ex.file,
        signal: 'COMPANY_BRANCH_ISOLATION',
        rationale: 'تعديل مرتبط بعزل الشركات والفروع.',
        excerpt: ex.excerpt || `${isolationFiles[0]?.path ?? targetFile}`,
      });
    }
  }

  // 3. Permissions & Auth inspection
  const authFiles = files.filter((f) =>
    /auth|permission|role|security|passcode|xss|cors|superowner/i.test(f.path)
  );
  if (authFiles.length > 0 || /permission|role|authorize|dangerouslySetInnerHTML|eval\(/i.test(diffText)) {
    impacts.permissionsAuth.touched = true;
    impacts.permissionsAuth.severity = 'info';
    impacts.permissionsAuth.notes.push('يمس الصلاحيات أو التحقق من الهوية أو الحماية الأمنية.');

    if (/dangerouslySetInnerHTML|eval\(|new Function\(/i.test(addedJoined)) {
      hasRiskyPattern = true;
      impacts.permissionsAuth.severity = 'critical';
      impacts.permissionsAuth.notes.push('خطر حقن/XSS محتمل (dangerouslySetInnerHTML أو eval).');
      const ex = findExcerpt(/dangerouslySetInnerHTML|eval\(|new Function\(/i, authFiles[0]?.path || files[0]?.path || '');
      evidence.push({
        commitSha: primarySha,
        filePath: ex.file,
        signal: 'XSS_OR_DYNAMIC_EXEC_RISK',
        rationale: 'استخدام أنماط تنفيذ ديناميكي أو حقن HTML خام في الكود المضاف.',
        excerpt: ex.excerpt,
      });
    } else if (authFiles[0]) {
      evidence.push({
        commitSha: primarySha,
        filePath: authFiles[0].path,
        signal: 'AUTH_PERMISSION_CHANGE',
        rationale: 'تعديل صلاحيات أو قواعد التحقق من الهوية.',
        excerpt: `${authFiles[0].status} ${authFiles[0].path} (+${authFiles[0].additions}/-${authFiles[0].deletions})`,
      });
    }
  }

  // 4. Financial & Inventory inspection
  const finFiles = files.filter((f) =>
    /cash|payment|pos|order|receipt|inventory|stock|payroll|promotion|ledger|finance/i.test(f.path)
  );
  if (finFiles.length > 0 || /idempotency|cash_session|inventory|stock|ledger|amount|total/i.test(diffText)) {
    impacts.financialInventory.touched = true;
    impacts.financialInventory.severity = 'info';
    impacts.financialInventory.notes.push(
      `تعديل في العمليات المالية أو المخزون أو الطلبات (${finFiles.length || 1} ملف).`
    );
    if (finFiles[0]) {
      const ex = findExcerpt(/idempotency|cash_session|inventory|payment|order/i, finFiles[0].path);
      evidence.push({
        commitSha: primarySha,
        filePath: finFiles[0].path,
        signal: 'FINANCIAL_OR_INVENTORY_LOGIC',
        rationale: 'تعديل منطق مالي أو مخزني أو منع تكرار المعاملات.',
        excerpt: ex.excerpt || `${finFiles[0].status} ${finFiles[0].path}`,
      });
    }
  }

  // 5. Offline Sync inspection
  const offlineFiles = files.filter((f) =>
    /offline|sync|pwa|service-worker|sw\.|cache|indexeddb/i.test(f.path)
  );
  if (offlineFiles.length > 0 || /indexedDB|navigator\.onLine|offlineQueue|syncQueue/i.test(diffText)) {
    impacts.offlineSync.touched = true;
    impacts.offlineSync.severity = 'info';
    impacts.offlineSync.notes.push('تعديل في المزامنة دون إنترنت أو تخزين PWA المحلي.');
    if (offlineFiles[0]) {
      evidence.push({
        commitSha: primarySha,
        filePath: offlineFiles[0].path,
        signal: 'OFFLINE_SYNC_CHANGE',
        rationale: 'تعديل طابور المزامنة أو حدود الكاش دون إنترنت.',
        excerpt: `${offlineFiles[0].status} ${offlineFiles[0].path} (+${offlineFiles[0].additions}/-${offlineFiles[0].deletions})`,
      });
    }
  }

  // Incomplete signals in added lines
  if (/\b(TODO|FIXME|PLACEHOLDER|NOT_IMPLEMENTED)\b/i.test(addedJoined)) {
    hasIncompletePattern = true;
    const ex = findExcerpt(/\b(TODO|FIXME|PLACEHOLDER|NOT_IMPLEMENTED)\b/i, files[0]?.path || '');
    evidence.push({
      commitSha: primarySha,
      filePath: ex.file,
      signal: 'INCOMPLETE_MARKER_IN_DIFF',
      rationale: 'وجود علامات TODO/FIXME في الأسطر المضافة.',
      excerpt: ex.excerpt,
    });
  }

  // Feature highlights & added files missing in main
  const addedFiles = files.filter((f) => f.status === 'A');
  for (const af of addedFiles.slice(0, 6)) {
    missingInMain.push(`ملف جديد غير موجود في main: ${af.path} (+${af.additions})`);
  }
  for (const c of commits.slice(0, 4)) {
    featureHighlights.push(`${c.shortSha}: ${c.subject}`);
  }
  if (evidence.length === 0 && files[0]) {
    evidence.push({
      commitSha: primarySha,
      filePath: files[0].path,
      signal: 'DIRECT_DIFF_INSPECTION',
      rationale: `تمت قراءة الفروقات الفعلية لـ ${files.length} ملفاً على الفرع ${branchName}.`,
      excerpt: `${files[0].status} ${files[0].path} (+${files[0].additions}/-${files[0].deletions})`,
    });
  }

  return {
    domainImpacts: impacts,
    evidence,
    hasRiskyPattern,
    hasIncompletePattern,
    featureHighlights,
    missingInMain,
  };
}

async function checkThreeArgMergeConflict(
  repoDir: string,
  baseBranch: string,
  targetBranch: string,
  mergeBaseSha: string | null
): Promise<{ checked: boolean; hasConflict: boolean; conflictingFiles: string[] }> {
  if (!mergeBaseSha) {
    return { checked: false, hasConflict: false, conflictingFiles: [] };
  }
  const mtRes = await execGit(
    ['merge-tree', mergeBaseSha, `refs/heads/${baseBranch}`, `refs/heads/${targetBranch}`],
    { cwd: repoDir, allowNonZeroExit: true, timeoutMs: 30_000 }
  );
  const out = mtRes.stdout;
  const conflictingFiles: string[] = [];
  let currentFile = '';
  for (const line of out.split('\n')) {
    if (/^\s*(our|their|base)\s+\d+\s+[0-9a-f]+\s+(.+)$/.test(line)) {
      const m = line.match(/^\s*(?:our|their|base)\s+\d+\s+[0-9a-f]+\s+(.+)$/);
      if (m?.[1]) currentFile = m[1].trim();
    } else if (/^changed in both|^removed in |^added in both|^<<<<<<<|^\+<<<<<<</.test(line)) {
      if (currentFile && !conflictingFiles.includes(currentFile)) {
        conflictingFiles.push(currentFile);
      }
    }
  }
  const hasConflict =
    conflictingFiles.length > 0 || out.includes('<<<<<<< .our') || out.includes('changed in both');
  return {
    checked: true,
    hasConflict,
    conflictingFiles: conflictingFiles.slice(0, 25),
  };
}

function classifyBranchRecord(params: {
  branchName: string;
  ahead: number;
  behind: number;
  affectedFilesCount: number;
  hasConflict: boolean;
  hasRiskyPattern: boolean;
  hasIncompletePattern: boolean;
  identicalShaCount: number;
  maxOverlapRatio: number;
  highestOverlapBranch: string | null;
}): {
  classification: BranchClassification;
  classificationReason: string;
  recommendedAction: string;
} {
  if (params.ahead === 0 || params.affectedFilesCount === 0) {
    return {
      classification: 'duplicate',
      classificationReason:
        'الفرع لا يحتوي التزامات متقدمة عن main (ahead=0 أو لا توجد فروقات فعلية)؛ تغييراته مدمجة أو متطابقة مع الفرع الرئيسي.',
      recommendedAction: 'الأرشفة أو التجاهل عند الانتقاء (لا حاجة للدمج، مع عدم حذفه تلقائياً).',
    };
  }

  if (params.hasRiskyPattern) {
    return {
      classification: 'risky',
      classificationReason:
        'رُصدت أنماط خطرة أو حساسة في الفروقات الفعلية (مثل تعديل RLS/SECURITY DEFINER أو إزالة نطاق الشركة/الفرع أو أنماط XSS).',
      recommendedAction: 'عدم الدمج التلقائي؛ يتطلب تدقيقاً أمنياً يدوياً ومراجعة الكود سطراً بسطر.',
    };
  }

  if (params.identicalShaCount > 0 || params.maxOverlapRatio >= 0.9) {
    return {
      classification: 'duplicate',
      classificationReason:
        params.identicalShaCount > 0
          ? 'الفرع يطابق فرعاً آخر تماماً في تجزئة HEAD.'
          : `تداخل ملفات مرتفع (${Math.round(params.maxOverlapRatio * 100)}%) مع الفرع ${params.highestOverlapBranch}.`,
      recommendedAction: 'المقارنة مع الفرع الشقيق واختيار النسخة الأحدث أو الأكثر اكتمالاً فقط.',
    };
  }

  if (params.hasIncompletePattern || (params.behind > 350 && params.branchName.startsWith('work/'))) {
    return {
      classification: 'incomplete',
      classificationReason: params.hasIncompletePattern
        ? 'الفرع يحتوي مؤشرات عمل غير مكتمل (TODO/FIXME/Placeholder) في الفروقات الفعلية.'
        : `فرع تطوير متأخر بـ ${params.behind} التزاماً عن main ويحتاج استكمالاً وتوفيقاً.`,
      recommendedAction: 'استخلاص الأجزاء المفيدة فقط أو استكمال تطويره على فرع copilot-dev.',
    };
  }

  if (params.hasConflict || params.behind > 25) {
    return {
      classification: 'needs-adjustment',
      classificationReason: params.hasConflict
        ? 'الفرع يحتوي تطويرات فريدة مفيدة لكنه يتعارض مع main في ملف أو أكثر عبر merge-tree.'
        : `الفرع يضيف تطويرات مفيدة لكنه متأخر عن main بـ ${params.behind} التزاماً ويحتاج إعادة توفيق قبل الدمج.`,
      recommendedAction: 'نقل انتقائي (Cherry-pick / Patch) إلى copilot-dev مع حل التعارضات ومعاينة الفروقات.',
    };
  }

  return {
    classification: 'ready',
    classificationReason:
      'الفرع يقدم تحسينات فريدة متقدمة عن main دون تعارضات مرصودة عبر merge-tree ودون أنماط أمنية خطرة.',
    recommendedAction: 'مرشح جاهز للمعاينة والنقل الانتقائي نحو فرع التطوير copilot-dev.',
  };
}

async function analyzeSingleBranchCore(
  repoDir: string,
  branch: DetailedBranchInfo,
  baseBranch: string,
  allBranches: DetailedBranchInfo[]
): Promise<AnalyzedBranchRecord> {
  const rangeSpec = `refs/heads/${baseBranch}...refs/heads/${branch.name}`;

  const mbRes = await execGit(
    ['merge-base', `refs/heads/${baseBranch}`, `refs/heads/${branch.name}`],
    { cwd: repoDir, allowNonZeroExit: true }
  );
  const mergeBaseSha = mbRes.exitCode === 0 ? mbRes.stdout.trim() : null;

  // Unique commits on this branch not in baseBranch
  const commitsRes = await execGit(
    [
      'log',
      `refs/heads/${baseBranch}..refs/heads/${branch.name}`,
      '--max-count=15',
      '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e',
    ],
    { cwd: repoDir, allowNonZeroExit: true, timeoutMs: 30_000 }
  );
  const uniqueCommits = commitsRes.stdout
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = '', shortSha = '', author = '', date = '', ...subj] = r.split('\x1f');
      return { sha, shortSha, author, date, subject: subj.join('\x1f') };
    });

  let affectedFiles: AnalyzedBranchRecord['affectedFiles'] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  let diffExcerpt = '';

  if (branch.ahead > 0) {
    const [statusRes, numstatRes] = await Promise.all([
      execGit(['diff', '--name-status', rangeSpec], { cwd: repoDir, timeoutMs: 30_000 }),
      execGit(['diff', '--numstat', rangeSpec], { cwd: repoDir, timeoutMs: 30_000 }),
    ]);

    const statMap = new Map<string, { additions: number; deletions: number }>();
    for (const line of numstatRes.stdout.split('\n').filter(Boolean)) {
      const [addRaw = '0', delRaw = '0', ...p] = line.split('\t');
      const fp = p[p.length - 1] || '';
      const additions = addRaw === '-' ? 0 : Number.parseInt(addRaw, 10) || 0;
      const deletions = delRaw === '-' ? 0 : Number.parseInt(delRaw, 10) || 0;
      if (fp) {
        statMap.set(fp, { additions, deletions });
        totalAdditions += additions;
        totalDeletions += deletions;
      }
    }

    for (const line of statusRes.stdout.split('\n').filter(Boolean)) {
      const parts = line.split('\t');
      const status = (parts[0] || 'M').charAt(0);
      const fp = parts[parts.length - 1] || '';
      const counts = statMap.get(fp) ?? { additions: 0, deletions: 0 };
      if (fp) {
        affectedFiles.push({ status, path: fp, ...counts });
      }
    }

    // Read actual patch content (bounded to 80KB) for real code inspection
    if (affectedFiles.length > 0) {
      const targetSampleFiles = affectedFiles.slice(0, 12).map((f) => f.path);
      const patchRes = await execGit(
        ['diff', '--unified=2', rangeSpec, '--', ...targetSampleFiles],
        { cwd: repoDir, allowNonZeroExit: true, timeoutMs: 30_000 }
      );
      diffExcerpt = patchRes.stdout.slice(0, 80_000);
    }
  }

  const conflictsWithMain =
    branch.ahead > 0 && affectedFiles.length > 0
      ? await checkThreeArgMergeConflict(repoDir, baseBranch, branch.name, mergeBaseSha)
      : { checked: true, hasConflict: false, conflictingFiles: [] };

  const identicalShaBranches = allBranches
    .filter((b) => b.name !== branch.name && b.sha === branch.sha)
    .map((b) => b.name);

  const signalScan = inspectDomainSignals(branch.name, affectedFiles, diffExcerpt, uniqueCommits);

  const initialClass = classifyBranchRecord({
    branchName: branch.name,
    ahead: branch.ahead,
    behind: branch.behind,
    affectedFilesCount: affectedFiles.length,
    hasConflict: conflictsWithMain.hasConflict,
    hasRiskyPattern: signalScan.hasRiskyPattern,
    hasIncompletePattern: signalScan.hasIncompletePattern,
    identicalShaCount: identicalShaBranches.length,
    maxOverlapRatio: 0,
    highestOverlapBranch: null,
  });

  return {
    branchName: branch.name,
    category: branch.category,
    headSha: branch.sha,
    baseBranch,
    mergeBaseSha,
    ahead: branch.ahead,
    behind: branch.behind,
    readVerified: true,
    analyzedAt: new Date().toISOString(),
    classification: initialClass.classification,
    classificationReason: initialClass.classificationReason,
    recommendedAction: initialClass.recommendedAction,
    affectedFilesCount: affectedFiles.length,
    totalAdditions,
    totalDeletions,
    affectedFiles,
    uniqueCommits,
    conflictsWithMain,
    relatedBranches: {
      identicalShaBranches,
      highOverlapBranches: [],
    },
    domainImpacts: signalScan.domainImpacts,
    featureHighlights: signalScan.featureHighlights,
    missingInMain: signalScan.missingInMain,
    evidence: signalScan.evidence,
  };
}

function finalizeCrossBranchMatrix(records: AnalyzedBranchRecord[]): {
  branches: AnalyzedBranchRecord[];
  crossBranchConflicts: Array<{ filePath: string; branches: string[] }>;
} {
  const fileToBranches = new Map<string, string[]>();
  const branchFileSets = new Map<string, Set<string>>();

  for (const r of records) {
    if (r.ahead === 0 || r.affectedFiles.length === 0) continue;
    const set = new Set<string>();
    for (const f of r.affectedFiles) {
      set.add(f.path);
      const arr = fileToBranches.get(f.path) ?? [];
      arr.push(r.branchName);
      fileToBranches.set(f.path, arr);
    }
    branchFileSets.set(r.branchName, set);
  }

  for (const r of records) {
    const mySet = branchFileSets.get(r.branchName);
    if (!mySet || mySet.size === 0) continue;

    const overlaps: Array<{ branch: string; sharedFilesCount: number; overlapRatio: number }> = [];
    for (const [otherName, otherSet] of branchFileSets.entries()) {
      if (otherName === r.branchName) continue;
      let shared = 0;
      for (const fp of mySet) {
        if (otherSet.has(fp)) shared += 1;
      }
      if (shared > 0) {
        const ratio = shared / Math.min(mySet.size, otherSet.size);
        if (ratio >= 0.45 || shared >= 5) {
          overlaps.push({
            branch: otherName,
            sharedFilesCount: shared,
            overlapRatio: Number(ratio.toFixed(2)),
          });
        }
      }
    }

    overlaps.sort((a, b) => b.overlapRatio - a.overlapRatio || b.sharedFilesCount - a.sharedFilesCount);
    r.relatedBranches.highOverlapBranches = overlaps.slice(0, 6);

    // Re-evaluate duplicate classification if exact/high overlap with a non-duplicate branch
    if (
      r.classification !== 'risky' &&
      r.classification !== 'duplicate' &&
      overlaps[0] &&
      overlaps[0].overlapRatio >= 0.9 &&
      overlaps[0].branch.localeCompare(r.branchName) < 0
    ) {
      r.classification = 'duplicate';
      r.classificationReason = `تداخل ملفات بنسبة ${Math.round(overlaps[0].overlapRatio * 100)}% (${overlaps[0].sharedFilesCount} ملف مشترك) مع الفرع ${overlaps[0].branch}.`;
      r.recommendedAction = `مقارنة المحتوى مع ${overlaps[0].branch} لتجنب تكرار الدمج.`;
    }
  }

  const crossBranchConflicts = Array.from(fileToBranches.entries())
    .filter(([, brs]) => brs.length >= 2)
    .map(([filePath, brs]) => ({ filePath, branches: brs }))
    .sort((a, b) => b.branches.length - a.branches.length)
    .slice(0, 60);

  return { branches: records, crossBranchConflicts };
}

function computeSummaryCounts(branches: AnalyzedBranchRecord[]) {
  const classificationCounts: Record<BranchClassification, number> = {
    ready: 0,
    'needs-adjustment': 0,
    risky: 0,
    duplicate: 0,
    incomplete: 0,
  };
  const domainImpactCounts: Record<DomainImpactKey, number> = {
    databaseRls: 0,
    companyBranchIsolation: 0,
    permissionsAuth: 0,
    financialInventory: 0,
    offlineSync: 0,
  };

  for (const b of branches) {
    classificationCounts[b.classification] += 1;
    (Object.keys(domainImpactCounts) as DomainImpactKey[]).forEach((k) => {
      if (b.domainImpacts[k].touched) domainImpactCounts[k] += 1;
    });
  }

  return { classificationCounts, domainImpactCounts };
}

export async function runAllBranchesAnalysis(options: {
  repoDir: string;
  baseBranch?: string;
  resumeFromCheckpoint?: boolean;
  runAiBatchSynthesis?: boolean;
  onProgress?: (pct: number, stage: string) => void;
  onLog?: (msg: string) => void;
}): Promise<FullAnalysisReport> {
  const baseBranch = options.baseBranch ?? 'main';
  options.onProgress?.(2, 'Discovering all repository branches dynamically');
  const allBranches = await listBranchesDetailed(options.repoDir, {
    baseBranch,
    includeDivergence: true,
  });

  const mainBranch = allBranches.find((b) => b.name === baseBranch);
  const nonBaseBranches = allBranches.filter((b) => b.name !== baseBranch);

  let report: FullAnalysisReport | null = null;
  if (options.resumeFromCheckpoint) {
    const existing = await loadAnalysisReport();
    if (existing && existing.mainSha === (mainBranch?.sha ?? '') && existing.branches.length > 0) {
      report = existing;
      options.onLog?.(
        `Resuming from saved checkpoint (${existing.branches.length}/${nonBaseBranches.length} branches already analyzed)`
      );
    }
  }

  if (!report) {
    report = {
      reportId: `analysis-${Date.now()}`,
      officialRepo: OFFICIAL_REPO_SLUG,
      baseBranch,
      mainSha: mainBranch?.sha ?? '',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'in-progress',
      totalDiscoveredBranches: allBranches.length,
      analyzedBranchesCount: 0,
      remainingBranchNames: nonBaseBranches.map((b) => b.name),
      classificationCounts: {
        ready: 0,
        'needs-adjustment': 0,
        risky: 0,
        duplicate: 0,
        incomplete: 0,
      },
      domainImpactCounts: {
        databaseRls: 0,
        companyBranchIsolation: 0,
        permissionsAuth: 0,
        financialInventory: 0,
        offlineSync: 0,
      },
      branches: [],
      crossBranchConflicts: [],
      executiveSummaryAr: '',
    };
  }

  const alreadyDone = new Set(report.branches.map((b) => b.branchName));
  const pending = nonBaseBranches.filter((b) => !alreadyDone.has(b.name));

  options.onLog?.(
    `Analyzing ${pending.length} branches out of ${allBranches.length} total discovered branches (base=${baseBranch})`
  );

  for (let i = 0; i < pending.length; i++) {
    const branch = pending[i];
    const pct = Math.round(5 + ((alreadyDone.size + i + 1) / Math.max(nonBaseBranches.length, 1)) * 75);
    options.onProgress?.(pct, `Reading & analyzing branch ${branch.name} (${alreadyDone.size + i + 1}/${nonBaseBranches.length})`);

    const record = await analyzeSingleBranchCore(options.repoDir, branch, baseBranch, allBranches);
    report.branches.push(record);
    alreadyDone.add(branch.name);

    // Save durable checkpoint every 10 branches for resume resilience
    if ((i + 1) % 10 === 0 || i === pending.length - 1) {
      report.analyzedBranchesCount = report.branches.length;
      report.remainingBranchNames = nonBaseBranches
        .filter((b) => !alreadyDone.has(b.name))
        .map((b) => b.name);
      report.updatedAt = new Date().toISOString();
      const counts = computeSummaryCounts(report.branches);
      report.classificationCounts = counts.classificationCounts;
      report.domainImpactCounts = counts.domainImpactCounts;
      await enqueueSaveAnalysis(report);
      options.onLog?.(`Checkpoint saved: ${report.analyzedBranchesCount}/${nonBaseBranches.length} branches`);
    }
  }

  options.onProgress?.(85, 'Computing cross-branch overlap & conflict matrix');
  const finalized = finalizeCrossBranchMatrix(report.branches);
  report.branches = finalized.branches;
  report.crossBranchConflicts = finalized.crossBranchConflicts;

  const counts = computeSummaryCounts(report.branches);
  report.classificationCounts = counts.classificationCounts;
  report.domainImpactCounts = counts.domainImpactCounts;

  // AI Executive Synthesis via Gemini 4 Hydrogen (if requested & key configured)
  options.onProgress?.(92, 'Synthesizing engineering overview via Gemini');
  const ai = createGeminiClient();
  if (ai && options.runAiBatchSynthesis !== false) {
    try {
      const candidateBranches = report.branches
        .filter((b) => b.ahead > 0)
        .slice(0, 40)
        .map((b) => ({
          branch: b.branchName,
          sha: b.headSha.slice(0, 8),
          ahead: b.ahead,
          behind: b.behind,
          classification: b.classification,
          hasConflict: b.conflictsWithMain.hasConflict,
          filesCount: b.affectedFilesCount,
          topFiles: b.affectedFiles.slice(0, 4).map((f) => f.path),
          impacts: Object.entries(b.domainImpacts)
            .filter(([, v]) => v.touched)
            .map(([k]) => k),
        }));

      const prompt = `أنت كبير مهندسي برمجيات تراجع التحليل الفعلي لجميع فروع نظام إدارة المطاعم "${OFFICIAL_REPO_SLUG}".
البيانات التالية ناتجة عن قراءة فعلية لكل الفروع (${report.totalDiscoveredBranches} فرعاً، منها ${report.branches.length} فرعاً غير main):
توزيع التصنيفات: ${JSON.stringify(report.classificationCounts)}
تأثير المجالات الحساسة: ${JSON.stringify(report.domainImpactCounts)}
أبرز الفروع المتقدمة عن main: ${JSON.stringify(candidateBranches)}

اكتب ملخصاً تنفيذياً باللغة العربية (5-7 جمل مركزة) يوضح:
1. أبرز التحسينات الجاهزة للاستفادة في نظام المطاعم.
2. أهم المخاطر المرصودة على قاعدة البيانات وRLS والعزل المالي والمزامنة دون إنترنت.
3. التوصية العملية لترتيب العمل على فرع التطوير copilot-dev دون تعديل main.`;

      const aiRes = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
      });
      report.executiveSummaryAr =
        aiRes.text?.trim() ||
        buildDeterministicSummaryAr(report);
    } catch (err: any) {
      options.onLog?.(`Gemini synthesis skipped: ${redactSecrets(String(err?.message ?? err))}`);
      report.executiveSummaryAr = buildDeterministicSummaryAr(report);
    }
  } else {
    report.executiveSummaryAr = buildDeterministicSummaryAr(report);
  }

  report.status = 'completed';
  report.completedAt = new Date().toISOString();
  report.updatedAt = report.completedAt;
  report.analyzedBranchesCount = report.branches.length;
  report.remainingBranchNames = [];

  await enqueueSaveAnalysis(report);
  options.onProgress?.(100, 'All branches analyzed and report persisted');
  return report;
}

function buildDeterministicSummaryAr(report: FullAnalysisReport): string {
  const c = report.classificationCounts;
  const d = report.domainImpactCounts;
  return `تم تحليل ${report.analyzedBranchesCount} فرعاً فعلياً مقابل ${report.baseBranch} من إجمالي ${report.totalDiscoveredBranches} فرعاً مكتشفاً في المستودع. توزيع النتائج: ${c.ready} تحسينات جاهزة للاستفادة، ${c['needs-adjustment']} تحسينات تحتاج تعديلاً وتوفيقاً، ${c.risky} تغييرات خطرة أو حساسة تتطلب تدقيقاً أمنياً، ${c.duplicate} فروع مكررة أو منتهية الصلاحية أمام main، و${c.incomplete} تغييرات غير مكتملة. رُصد تأثير على قاعدة البيانات وRLS في ${d.databaseRls} فرعاً، وعزل الشركات والفروع في ${d.companyBranchIsolation} فرعاً، والعمليات المالية والمخزون في ${d.financialInventory} فرعاً، والمزامنة دون إنترنت في ${d.offlineSync} فرعاً.`;
}

export async function analyzeBranchDeepWithGemini(
  repoDir: string,
  branchName: string
): Promise<AnalyzedBranchRecord> {
  const cleanBranch = await assertBranchExists(repoDir, branchName);
  const report = await loadAnalysisReport();
  const existing = report?.branches.find((b) => b.branchName === cleanBranch);
  const allBranches = await listBranchesDetailed(repoDir, {
    baseBranch: 'main',
    includeDivergence: true,
  });
  const branchInfo = allBranches.find((b) => b.name === cleanBranch);
  if (!branchInfo) {
    throw new Error(`Branch not found: ${cleanBranch}`);
  }

  const record = existing ?? (await analyzeSingleBranchCore(repoDir, branchInfo, 'main', allBranches));
  const ai = createGeminiClient();
  if (!ai) {
    record.aiSynthesis = {
      status: 'skipped-no-key',
      error: 'GEMINI_API_KEY is not configured on the server.',
      generatedAt: new Date().toISOString(),
    };
    return record;
  }

  const targetFiles = record.affectedFiles.slice(0, 8).map((f) => f.path);
  let patchSample = '';
  if (targetFiles.length > 0) {
    const diffRes = await execGit(
      ['diff', '--unified=3', `refs/heads/main...refs/heads/${cleanBranch}`, '--', ...targetFiles],
      { cwd: repoDir, allowNonZeroExit: true, timeoutMs: 30_000 }
    );
    patchSample = diffRes.stdout.slice(0, 35_000);
  }

  const prompt = `أنت مراجع معماري خبير لنظام إدارة المطاعم "${OFFICIAL_REPO_SLUG}".
البيانات التالية مقروءة فعلياً من الفرع "${cleanBranch}" (SHA: ${record.headSha}):
- التقدم/التأخر عن main: +${record.ahead} / -${record.behind}
- تعارض merge-tree مع main: ${record.conflictsWithMain.hasConflict ? record.conflictsWithMain.conflictingFiles.join(', ') : 'لا يوجد'}
- الالتزامات الفريدة: ${JSON.stringify(record.uniqueCommits.slice(0, 8))}
- الملفات المتأثرة: ${JSON.stringify(record.affectedFiles.slice(0, 20))}
- مقتطف الفروقات الفعلية:
\`\`\`diff
${patchSample || '(No ahead diff vs main)'}
\`\`\`

قدّم تحليلاً هندسياً دقيقاً باللغة العربية بصيغة JSON فقط يوضح الميزات، وتأثيرها على RLS والعزل والمالية والمزامنة دون إنترنت، والتوصية الدقيقة.`;

  const aiResponse = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summaryAr: { type: Type.STRING },
          riskNotesAr: { type: Type.STRING },
          recommendedActionAr: { type: Type.STRING },
        },
        required: ['summaryAr', 'riskNotesAr', 'recommendedActionAr'],
      },
    },
  });

  const parsed = JSON.parse((aiResponse.text ?? '{}').trim()) as {
    summaryAr?: string;
    riskNotesAr?: string;
    recommendedActionAr?: string;
  };

  record.aiSynthesis = {
    status: 'completed',
    model: 'gemini-4-hydrogen',
    summaryAr: parsed.summaryAr || '',
    riskNotesAr: parsed.riskNotesAr || '',
    generatedAt: new Date().toISOString(),
  };
  if (parsed.recommendedActionAr) {
    record.recommendedAction = parsed.recommendedActionAr;
  }

  if (report) {
    const idx = report.branches.findIndex((b) => b.branchName === cleanBranch);
    if (idx >= 0) {
      report.branches[idx] = record;
    } else {
      report.branches.push(record);
    }
    report.updatedAt = new Date().toISOString();
    await enqueueSaveAnalysis(report);
  }

  return record;
}

export function renderAnalysisReportMarkdown(report: FullAnalysisReport): string {
  const lines: string[] = [];
  lines.push(`# التقرير الهندسي الشامل لتحليل فروع ${report.officialRepo}`);
  lines.push('');
  lines.push(`- **معرف التقرير**: \`${report.reportId}\``);
  lines.push(`- **الفرع المرجعي**: \`${report.baseBranch}\` (\`${report.mainSha}\`)`);
  lines.push(`- **إجمالي الفروع المكتشفة**: ${report.totalDiscoveredBranches}`);
  lines.push(`- **الفروع المحللة فعلياً**: ${report.analyzedBranchesCount}`);
  lines.push(`- **تاريخ التحديث**: ${report.updatedAt}`);
  lines.push('');
  lines.push('## الملخص التنفيذي');
  lines.push(report.executiveSummaryAr);
  lines.push('');
  lines.push('## توزيع التصنيفات');
  lines.push(`- تحسينات جاهزة للاستفادة (\`ready\`): **${report.classificationCounts.ready}**`);
  lines.push(`- تحسينات تحتاج تعديلاً (\`needs-adjustment\`): **${report.classificationCounts['needs-adjustment']}**`);
  lines.push(`- تغييرات خطيرة أو غير آمنة (\`risky\`): **${report.classificationCounts.risky}**`);
  lines.push(`- تغييرات مكررة (\`duplicate\`): **${report.classificationCounts.duplicate}**`);
  lines.push(`- تغييرات غير مكتملة (\`incomplete\`): **${report.classificationCounts.incomplete}**`);
  lines.push('');
  lines.push('## تفاصيل الأدلة لكل فرع');

  for (const b of report.branches) {
    lines.push(`### \`${b.branchName}\` [${b.classification}]`);
    lines.push(`- **SHA**: \`${b.headSha}\` | **تقدم/تأخر**: +${b.ahead} / -${b.behind} | **ملفات متأثرة**: ${b.affectedFilesCount}`);
    lines.push(`- **سبب التصنيف**: ${b.classificationReason}`);
    lines.push(`- **التوصية**: ${b.recommendedAction}`);
    if (b.conflictsWithMain.hasConflict) {
      lines.push(`- **تعارض merge-tree مع main**: ${b.conflictsWithMain.conflictingFiles.join(', ')}`);
    }
    if (b.affectedFiles.length > 0) {
      lines.push(`- **أبرز الملفات**: ${b.affectedFiles.slice(0, 10).map((f) => `\`${f.path}\` (+${f.additions}/-${f.deletions})`).join('، ')}`);
    }
    if (b.evidence.length > 0) {
      lines.push('- **الأدلة**:');
      for (const ev of b.evidence.slice(0, 5)) {
        lines.push(`  - [${ev.signal}] \`${ev.filePath}\` (${ev.commitSha.slice(0, 8)}): ${ev.rationale}`);
      }
    }
    if (b.aiSynthesis?.summaryAr) {
      lines.push(`- **تحليل Gemini**: ${b.aiSynthesis.summaryAr}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
