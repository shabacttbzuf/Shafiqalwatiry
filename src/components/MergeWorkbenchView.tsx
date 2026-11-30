import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FlaskConical,
  GitBranch,
  GitCommit,
  GitMerge,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  BranchClassification,
  CopilotDevWorkspaceInfo,
  DiffFileSummary,
  JobRecord,
  MergeCandidateItem,
  MergeLedgerEntry,
  MergePreviewResult,
  WorktreeTestRunReport,
} from '../types/workbench';

interface MergeWorkbenchViewProps {
  activeJob: JobRecord | null;
  onJobStarted: (job: JobRecord) => void;
  onOpenDiffVsMain: (branchName: string) => void;
}

const CLASS_LABEL: Record<BranchClassification | 'unclassified', { label: string; cls: string }> = {
  ready: { label: 'جاهز للاستفادة', cls: 'text-emerald-700 dark:text-emerald-400' },
  'needs-adjustment': { label: 'يحتاج تعديلاً', cls: 'text-amber-700 dark:text-amber-400' },
  risky: { label: 'حساس / خطير', cls: 'text-red-700 dark:text-red-400' },
  duplicate: { label: 'مكرر', cls: 'text-slate-500 dark:text-slate-400' },
  incomplete: { label: 'غير مكتمل', cls: 'text-indigo-700 dark:text-indigo-400' },
  unclassified: { label: 'غير مصنف', cls: 'text-slate-500 dark:text-slate-400' },
};

export const MergeWorkbenchView: React.FC<MergeWorkbenchViewProps> = ({
  activeJob,
  onJobStarted,
  onOpenDiffVsMain,
}) => {
  const [workspace, setWorkspace] = useState<CopilotDevWorkspaceInfo | null>(null);
  const [candidates, setCandidates] = useState<MergeCandidateItem[]>([]);
  const [ledger, setLedger] = useState<MergeLedgerEntry[]>([]);
  const [testRuns, setTestRuns] = useState<WorktreeTestRunReport[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [includeAllAhead, setIncludeAllAhead] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'applied'>('all');

  const [selectedBranch, setSelectedBranch] = useState<string | null>(null);
  const [transferMode, setTransferMode] = useState<'merge' | 'cherry-pick' | 'selective-files'>(
    'merge'
  );
  const [selectedCommits, setSelectedCommits] = useState<string[]>([]);
  const [branchDiffFiles, setBranchDiffFiles] = useState<DiffFileSummary[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);

  const [preview, setPreview] = useState<MergePreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [resolvedFiles, setResolvedFiles] = useState<Record<string, string>>({});
  const [aiResolvingFile, setAiResolvingFile] = useState<string | null>(null);

  const [reviewedSensitive, setReviewedSensitive] = useState(false);
  const [confirmedTransfer, setConfirmedTransfer] = useState(false);
  const [transferNote, setTransferNote] = useState('');
  const [applying, setApplying] = useState(false);

  const [installDepsIfNeeded, setInstallDepsIfNeeded] = useState(false);
  const [runFullNodeTests, setRunFullNodeTests] = useState(false);
  const [startingTests, setStartingTests] = useState(false);

  const loadAllData = useCallback(async (allAheadFlag: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const [wsRes, candRes, ledRes, runsRes] = await Promise.all([
        fetch('/api/merge/workspace'),
        fetch(`/api/merge/candidates?includeAllAhead=${allAheadFlag ? 'true' : 'false'}`),
        fetch('/api/merge/ledger'),
        fetch('/api/merge/tests/runs'),
      ]);
      const [wsData, candData, ledData, runsData] = await Promise.all([
        wsRes.json(),
        candRes.json(),
        ledRes.json(),
        runsRes.json(),
      ]);
      if (!wsRes.ok || !wsData.ok) {
        throw new Error(wsData.error || 'تعذر تجهيز بيئة copilot-dev');
      }
      if (!candRes.ok || !candData.ok) {
        throw new Error(candData.error || 'تعذر تحميل الفروع المرشحة للدمج');
      }
      setWorkspace(wsData.workspace);
      const list: MergeCandidateItem[] = candData.candidates ?? [];
      setCandidates(list);
      setLedger(ledData.ledger ?? []);
      setTestRuns(runsData.runs ?? []);

      setSelectedBranch((prev) => {
        if (prev && list.some((c) => c.branchName === prev)) return prev;
        return list[0]?.branchName ?? null;
      });
    } catch (err: any) {
      setError(err?.message || 'حدث خطأ أثناء تحميل ورشة الدمج');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllData(includeAllAhead);
  }, [loadAllData, includeAllAhead]);

  // Reload workspace & runs when background test job finishes
  useEffect(() => {
    if (activeJob?.type === 'worktree-tests' && activeJob.status === 'completed') {
      void loadAllData(includeAllAhead);
    }
  }, [activeJob, includeAllAhead, loadAllData]);

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return candidates.filter((c) => {
      if (statusFilter === 'pending' && c.alreadyAppliedToCopilotDev) return false;
      if (statusFilter === 'applied' && !c.alreadyAppliedToCopilotDev) return false;
      if (!q) return true;
      return (
        c.branchName.toLowerCase().includes(q) ||
        c.headSha.toLowerCase().includes(q) ||
        c.topFiles.some((f) => f.toLowerCase().includes(q)) ||
        c.classificationReason.toLowerCase().includes(q)
      );
    });
  }, [candidates, searchQuery, statusFilter]);

  const activeCandidate = useMemo(() => {
    if (!selectedBranch) return null;
    return candidates.find((c) => c.branchName === selectedBranch) ?? null;
  }, [candidates, selectedBranch]);

  // When switching candidate branch, reset preview & populate defaults
  useEffect(() => {
    setPreview(null);
    setResolvedFiles({});
    setReviewedSensitive(false);
    setConfirmedTransfer(false);
    setNotice(null);
    if (!activeCandidate) {
      setSelectedCommits([]);
      setSelectedFiles([]);
      setBranchDiffFiles([]);
      return;
    }
    setSelectedCommits(activeCandidate.uniqueCommits.map((c) => c.sha));
    setSelectedFiles(activeCandidate.topFiles);
    void (async () => {
      try {
        const res = await fetch(
          `/api/git/diff?base=main&target=${encodeURIComponent(activeCandidate.branchName)}&mode=three-dot`
        );
        const data = await res.json();
        if (res.ok && data.ok) {
          const files: DiffFileSummary[] = data.files ?? [];
          setBranchDiffFiles(files);
          setSelectedFiles(files.filter((f) => f.status !== 'D').map((f) => f.path));
        }
      } catch {
        // Fallback to topFiles
      }
    })();
  }, [activeCandidate]);

  const handleRunPreview = async () => {
    if (!activeCandidate) return;
    setPreviewLoading(true);
    setError(null);
    setNotice(null);
    setPreview(null);
    setResolvedFiles({});
    setReviewedSensitive(false);
    setConfirmedTransfer(false);

    try {
      const res = await fetch('/api/merge/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceBranch: activeCandidate.branchName,
          mode: transferMode,
          commitShas: transferMode === 'cherry-pick' ? selectedCommits : undefined,
          filePaths: transferMode === 'selective-files' ? selectedFiles : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'تعذر توليد معاينة النقل');
      }
      const nextPreview: MergePreviewResult = data.preview;
      setPreview(nextPreview);

      const initialResolved: Record<string, string> = {};
      for (const cd of nextPreview.conflictDetails) {
        initialResolved[cd.filePath] = cd.mergedWithMarkers;
      }
      setResolvedFiles(initialResolved);
    } catch (err: any) {
      setError(err?.message || 'فشل تشغيل معاينة النقل');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleAiResolveConflict = async (filePath: string) => {
    if (!preview) return;
    const conflict = preview.conflictDetails.find((c) => c.filePath === filePath);
    if (!conflict) return;
    setAiResolvingFile(filePath);
    setError(null);
    try {
      const res = await fetch('/api/merge/resolve-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conflict, sourceBranch: preview.sourceBranch }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'تعذر اقتراح حل بالذكاء الاصطناعي');
      }
      setResolvedFiles((prev) => ({ ...prev, [filePath]: data.suggestedContent }));
    } catch (err: any) {
      setError(err?.message || 'فشل اقتراح حل التعارض');
    } finally {
      setAiResolvingFile(null);
    }
  };

  const unresolvedConflictCount = useMemo(() => {
    if (!preview || !preview.hasConflicts) return 0;
    return preview.conflictingFiles.filter((fp) => {
      const content = resolvedFiles[fp] ?? '';
      return !content || (content.includes('<<<<<<<') && content.includes('>>>>>>>'));
    }).length;
  }, [preview, resolvedFiles]);

  const handleApplyTransfer = async () => {
    if (!preview || !confirmedTransfer) return;
    if (preview.sensitivity.requiresSpecializedReview && !reviewedSensitive) return;
    if (unresolvedConflictCount > 0) return;

    setApplying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/merge/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceBranch: preview.sourceBranch,
          mode: preview.mode,
          commitShas: preview.mode === 'cherry-pick' ? selectedCommits : undefined,
          filePaths: preview.mode === 'selective-files' ? selectedFiles : undefined,
          confirmedByUser: true,
          reviewedSensitiveChanges: reviewedSensitive,
          resolvedFiles: preview.hasConflicts ? resolvedFiles : undefined,
          note: transferNote,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'تعذر تطبيق التعديلات على copilot-dev');
      }
      setNotice(
        `تم نقل التعديلات من "${preview.sourceBranch}" إلى فرع copilot-dev بنجاح (${data.entry.appliedCommitSha.slice(0, 8)}).`
      );
      setPreview(null);
      setTransferNote('');
      await loadAllData(includeAllAhead);
    } catch (err: any) {
      setError(err?.message || 'فشل نقل التعديلات إلى copilot-dev');
    } finally {
      setApplying(false);
    }
  };

  const handleRunVerification = async () => {
    setStartingTests(true);
    setError(null);
    try {
      const res = await fetch('/api/merge/tests/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ installDepsIfNeeded, runFullNodeTests }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'تعذر بدء اختبارات copilot-dev');
      }
      const jobRes = await fetch(`/api/jobs/${encodeURIComponent(data.jobId)}`);
      if (jobRes.ok) {
        const jd = await jobRes.json();
        onJobStarted(jd.job);
      }
    } catch (err: any) {
      setError(err?.message || 'فشل تشغيل اختبارات التحقق');
    } finally {
      setStartingTests(false);
    }
  };

  const testsRunning =
    activeJob?.type === 'worktree-tests' &&
    (activeJob.status === 'running' || activeJob.status === 'queued');

  const latestTestRun = testRuns[0] ?? null;

  return (
    <div className="space-y-6">
      {/* Header & Workspace Banner */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            المرحلة الرابعة: التطوير والدمج الانتقائي داخل فرع Git محلي معزول (بدون Push أو تعديل main)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            ورشة الدمج الانتقائي — copilot-dev
          </h1>
        </div>
        <button
          type="button"
          onClick={() => void loadAllData(includeAllAhead)}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          تحديث حالة الورشة
        </button>
      </div>

      {/* Explicit Git vs Supabase separation & worktree telemetry */}
      {workspace && (
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">الفرع النشط المعزول</p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-50" dir="ltr">
              {workspace.branchName} ({workspace.headSha.slice(0, 8)})
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {workspace.supabaseNote}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">الوضع مقارنةً بـ main</p>
            <p className="mt-1 text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">
              +{workspace.aheadOfMain} التزام / -{workspace.behindMain} خلف main
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              الحالة البعيدة: {workspace.existsRemotely ? 'موجود عن بُعد' : 'محلي فقط — لم يُرفع'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">حالة مساحة العمل (Worktree)</p>
            <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
              {workspace.isClean ? 'نظيفة وجاهزة للنقل' : 'توجد تعديلات غير ملتزمة'}
            </p>
            <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate" dir="ltr">
              {workspace.worktreePath}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">تبعيات البناء والاختبار</p>
            <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
              {workspace.hasNodeModules ? 'node_modules مثبتة' : 'node_modules غير مثبتة بعد'}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              سجل النقل المسجل: {ledger.length} عملية
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Candidate Controls & Master-Detail Workbench */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left/Right List: Merge Candidates */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-50">
                الفروع المرشحة للدمج ({filteredCandidates.length})
              </h2>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={includeAllAhead}
                  onChange={(e) => setIncludeAllAhead(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>كل الفروع المتقدمة عن main</span>
              </label>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث باسم الفرع أو المسار..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-slate-400 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | 'pending' | 'applied')}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="all">جميع الحالات</option>
                <option value="pending">غير منقولة بعد</option>
                <option value="applied">مطبقة على copilot-dev</option>
              </select>
            </div>
          </div>

          <div className="max-h-[580px] space-y-2 overflow-y-auto pl-1">
            {filteredCandidates.map((cand) => {
              const isSelected = cand.branchName === selectedBranch;
              const clsMeta = CLASS_LABEL[cand.classification];
              return (
                <button
                  key={cand.branchName}
                  type="button"
                  onClick={() => setSelectedBranch(cand.branchName)}
                  className={`w-full rounded-lg border p-3 text-right transition-colors ${
                    isSelected
                      ? 'border-slate-900 bg-slate-50 dark:border-slate-200 dark:bg-slate-800/70'
                      : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-50 break-all" dir="ltr">
                      {cand.branchName}
                    </span>
                    <span className={`text-[11px] font-medium whitespace-nowrap shrink-0 ${clsMeta.cls}`}>
                      {clsMeta.label}
                    </span>
                  </div>

                  <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
                    {cand.classificationReason}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>
                      +{cand.aheadOfMain} التزام / {cand.affectedFilesCount} ملف
                    </span>
                    <span
                      className={
                        cand.alreadyAppliedToCopilotDev
                          ? 'font-medium text-emerald-700 dark:text-emerald-400'
                          : cand.hasConflictWithCopilotDev
                            ? 'font-medium text-amber-700 dark:text-amber-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {cand.alreadyAppliedToCopilotDev || !cand.hasNetDiffVsCopilotDev
                        ? 'محتواه موجود بالفعل في copilot-dev'
                        : cand.hasConflictWithCopilotDev
                          ? 'تغييرات جديدة مع تعارض محتمل'
                          : `+${cand.aheadOfCopilotDev} تغييرات جديدة صافية`}
                    </span>
                  </div>
                </button>
              );
            })}
            {!loading && filteredCandidates.length === 0 && (
              <p className="py-8 text-center text-xs text-slate-500">
                لا توجد فروع مطابقة للتصفية الحالية.
              </p>
            )}
          </div>
        </section>

        {/* Detail & Selective Transfer Studio */}
        <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          {!activeCandidate ? (
            <div className="py-16 text-center text-sm text-slate-500">
              اختر فرعاً من القائمة لمعاينة تعديلاته وتنفيذ النقل الانتقائي إلى copilot-dev.
            </div>
          ) : (
            <>
              {/* Candidate Summary */}
              <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 dark:border-slate-800 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <GitBranch className="h-4 w-4 text-slate-500" />
                    <h3 className="font-mono text-sm font-bold text-slate-900 dark:text-slate-50" dir="ltr">
                      {activeCandidate.branchName}
                    </h3>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {activeCandidate.recommendedAction}
                  </p>
                  {activeCandidate.sensitiveDomains.length > 0 && (
                    <p className="mt-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                      المجالات الحساسة الممسوسة: {activeCandidate.sensitiveDomains.join(' · ')}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onOpenDiffVsMain(activeCandidate.branchName)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Eye className="h-3.5 w-3.5" />
                  عرض الفروقات vs main
                </button>
              </div>

              {/* Transfer Mode Tabs */}
              <div className="space-y-3">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  أسلوب النقل الانتقائي إلى copilot-dev
                </p>
                <div className="flex flex-wrap gap-2">
                  {[
                    { id: 'merge', label: 'دمج الفرع كاملاً (merge --no-commit)' },
                    { id: 'cherry-pick', label: 'اختيار التزامات محددة (cherry-pick)' },
                    { id: 'selective-files', label: 'نقل ملفات محددة فقط' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setTransferMode(m.id as 'merge' | 'cherry-pick' | 'selective-files');
                        setPreview(null);
                      }}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        transferMode === m.id
                          ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* Commit selection when cherry-pick */}
                {transferMode === 'cherry-pick' && (
                  <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                    {activeCandidate.uniqueCommits.map((c) => {
                      const checked = selectedCommits.includes(c.sha);
                      return (
                        <label key={c.sha} className="flex cursor-pointer items-start gap-2.5 text-xs">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedCommits((prev) =>
                                e.target.checked ? [...prev, c.sha] : prev.filter((x) => x !== c.sha)
                              );
                            }}
                            className="mt-0.5 rounded border-slate-300"
                          />
                          <GitCommit className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span className="font-mono text-[11px] text-slate-500 shrink-0" dir="ltr">
                            {c.shortSha}
                          </span>
                          <span className="text-slate-800 dark:text-slate-200">{c.subject}</span>
                        </label>
                      );
                    })}
                    {activeCandidate.uniqueCommits.length === 0 && (
                      <p className="text-xs text-slate-500">لا توجد التزامات منفردة متاحة للاختيار.</p>
                    )}
                  </div>
                )}

                {/* File selection when selective-files */}
                {transferMode === 'selective-files' && (
                  <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                    {(branchDiffFiles.length > 0
                      ? branchDiffFiles.filter((f) => f.status !== 'D').map((f) => f.path)
                      : activeCandidate.topFiles
                    ).map((fp) => {
                      const checked = selectedFiles.includes(fp);
                      return (
                        <label key={fp} className="flex cursor-pointer items-center gap-2 text-xs">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedFiles((prev) =>
                                e.target.checked ? [...prev, fp] : prev.filter((x) => x !== fp)
                              );
                            }}
                            className="rounded border-slate-300"
                          />
                          <span className="font-mono text-[11px] text-slate-800 dark:text-slate-200" dir="ltr">
                            {fp}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleRunPreview()}
                    disabled={previewLoading}
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {previewLoading ? 'جاري محاكاة النقل وفحص التعارضات...' : 'معاينة التعديلات قبل التطبيق'}
                  </button>
                </div>
              </div>

              {/* Preview Output */}
              {preview && (
                <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-50">
                      نتيجة المعاينة الجافة (لم يُعدَّل copilot-dev بعد)
                    </h4>
                    <span
                      className={`text-xs font-semibold ${
                        preview.canApplyCleanly
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {preview.hasConflicts
                        ? `يوجد ${preview.conflictingFiles.length} ملف متعارض يتطلب حلاً`
                        : preview.affectedFiles.length === 0
                          ? 'لا توجد تغييرات صافية إضافية'
                          : 'قابل للنقل بنظافة'}
                    </span>
                  </div>

                  {/* Sensitivity Alerts */}
                  {preview.sensitivity.requiresSpecializedReview && (
                    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
                      <div className="flex items-center gap-2 font-semibold">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        <span>تحذيرات المجالات الحساسة (مراجعة متخصصة إلزامية)</span>
                      </div>
                      <ul className="list-disc space-y-1 pr-5">
                        {preview.sensitivity.warnings.map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                      <label className="flex cursor-pointer items-center gap-2 pt-1 font-medium">
                        <input
                          type="checkbox"
                          checked={reviewedSensitive}
                          onChange={(e) => setReviewedSensitive(e.target.checked)}
                          className="rounded border-amber-400"
                        />
                        <span>أقر بأنني راجعت جميع التغييرات الحساسة وتأكدت من أمانها</span>
                      </label>
                    </div>
                  )}

                  {/* Affected Files Table */}
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-right text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                        <tr>
                          <th className="px-3 py-2 font-medium">الحالة</th>
                          <th className="px-3 py-2 font-medium">المسار</th>
                          <th className="px-3 py-2 font-medium tabular-nums">الأسطر</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {preview.affectedFiles.map((f) => (
                          <tr key={f.path}>
                            <td className="px-3 py-1.5 font-mono text-[11px]">{f.status}</td>
                            <td className="px-3 py-1.5 font-mono text-[11px] text-slate-800 dark:text-slate-200" dir="ltr">
                              {f.path}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[11px] tabular-nums" dir="ltr">
                              +{f.additions} / -{f.deletions}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Conflict Resolution Studio */}
                  {preview.hasConflicts && preview.conflictDetails.length > 0 && (
                    <div className="space-y-3 rounded-lg border border-amber-300 bg-slate-50 p-3.5 dark:border-amber-800 dark:bg-slate-950">
                      <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        <span>حل التعارضات ({unresolvedConflictCount} متبقي بعلامات تعارض)</span>
                      </div>
                      {preview.conflictDetails.map((cd) => (
                        <div key={cd.filePath} className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100" dir="ltr">
                              {cd.filePath}
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setResolvedFiles((p) => ({ ...p, [cd.filePath]: cd.oursContent }))
                                }
                                className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 whitespace-nowrap shrink-0"
                              >
                                اعتماد copilot-dev
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setResolvedFiles((p) => ({ ...p, [cd.filePath]: cd.theirsContent }))
                                }
                                className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 whitespace-nowrap shrink-0"
                              >
                                اعتماد الفرع المصدر
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleAiResolveConflict(cd.filePath)}
                                disabled={aiResolvingFile === cd.filePath}
                                className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200 whitespace-nowrap shrink-0"
                              >
                                <Sparkles className="h-3 w-3" />
                                {aiResolvingFile === cd.filePath
                                  ? 'جاري الاقتراح...'
                                  : 'اقتراح حل بالذكاء الاصطناعي'}
                              </button>
                            </div>
                          </div>
                          <textarea
                            dir="ltr"
                            rows={10}
                            value={resolvedFiles[cd.filePath] ?? ''}
                            onChange={(e) =>
                              setResolvedFiles((p) => ({ ...p, [cd.filePath]: e.target.value }))
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-slate-100 outline-none dark:border-slate-800"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Patch Preview */}
                  {preview.patchPreview && (
                    <details className="rounded-lg border border-slate-200 dark:border-slate-800">
                      <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                        معاينة الشيفرة والـ Patch الكامل ({preview.patchPreview.length.toLocaleString()} حرف)
                      </summary>
                      <pre
                        dir="ltr"
                        className="max-h-72 overflow-auto border-t border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100 dark:border-slate-800"
                      >
                        {preview.patchPreview}
                      </pre>
                    </details>
                  )}

                  {/* Confirmation Gate & Apply CTA */}
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
                    <input
                      type="text"
                      value={transferNote}
                      onChange={(e) => setTransferNote(e.target.value)}
                      placeholder="ملاحظة هندسية تُوثَّق في سجل التعديلات (اختياري)..."
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
                    />
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={confirmedTransfer}
                        onChange={(e) => setConfirmedTransfer(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      <span>أوافق على تطبيق هذا النقل الانتقائي على فرع Git المحلي copilot-dev فقط</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleApplyTransfer()}
                      disabled={
                        applying ||
                        !confirmedTransfer ||
                        preview.affectedFiles.length === 0 ||
                        (preview.sensitivity.requiresSpecializedReview && !reviewedSensitive) ||
                        unresolvedConflictCount > 0
                      }
                      className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <GitMerge className="h-3.5 w-3.5" />
                      {applying ? 'جاري التنفيذ والتوثيق...' : 'تأكيد ونقل إلى copilot-dev'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Bottom Grid: Verification Runner + Provenance Ledger */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Worktree Verification Runner */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-50">
                فحص الجودة والاختبارات داخل copilot-dev
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                تشغيل فعلي لاختبارات الصلاحيات، عزل الشركات، المالية والمخزون، المزامنة، والبناء داخل worktree المعزول.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleRunVerification()}
              disabled={startingTests || testsRunning}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 whitespace-nowrap shrink-0"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              {testsRunning ? `جاري الفحص (${activeJob?.progress ?? 0}%)` : 'تشغيل اختبارات copilot-dev'}
            </button>
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-300">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={installDepsIfNeeded}
                onChange={(e) => setInstallDepsIfNeeded(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>تثبيت حزم worktree عند الحاجة (تفعيل tsc + vite build)</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={runFullNodeTests}
                onChange={(e) => setRunFullNodeTests(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>تشغيل كامل حزمة tests/*.test.mjs</span>
            </label>
          </div>

          {latestTestRun ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                <span className="font-mono text-slate-500" dir="ltr">
                  HEAD: {latestTestRun.headSha.slice(0, 8)} · {latestTestRun.runId}
                </span>
                <span className="font-semibold">
                  ناجح: {latestTestRun.passedChecks} · فاشل: {latestTestRun.failedChecks} · متخطى:{' '}
                  {latestTestRun.skippedChecks}
                </span>
              </div>
              <div className="space-y-2">
                {latestTestRun.results.map((item) => (
                  <div
                    key={item.name}
                    className="rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-900 dark:text-slate-100">
                        {item.name}
                      </span>
                      <span
                        className={`text-xs font-semibold tabular-nums ${
                          item.skipped
                            ? 'text-slate-500'
                            : item.ok
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {item.skipped
                          ? 'متخطى'
                          : item.ok
                            ? `ناجح (${item.durationMs}ms)`
                            : `فشل (exit ${item.exitCode})`}
                      </span>
                    </div>
                    {item.output && (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-[11px] text-slate-500">
                          عرض مخرجات التنفيذ
                        </summary>
                        <pre
                          dir="ltr"
                          className="mt-1.5 max-h-40 overflow-auto rounded bg-slate-950 p-2.5 font-mono text-[11px] text-slate-200"
                        >
                          {item.output}
                        </pre>
                      </details>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="py-6 text-center text-xs text-slate-500">
              لم يُنفذ أي تشغيل اختبارات على copilot-dev بعد.
            </p>
          )}
        </section>

        {/* Provenance Ledger */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
          <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-50">
              سجل النقل والمصدر (Provenance Ledger)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              توثيق كل عملية نقل انتقائية: الفرع المصدر، الالتزامات الأصلية، والالتزام الناتج في copilot-dev.
            </p>
          </div>

          <div className="max-h-96 space-y-2.5 overflow-y-auto">
            {ledger.map((entry) => (
              <div
                key={entry.id}
                className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100" dir="ltr">
                    {entry.sourceBranch}
                  </span>
                  <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400" dir="ltr">
                    {entry.appliedCommitSha.slice(0, 8)}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  النمط: {entry.mode} · الملفات: {entry.affectedFiles.length} · مراجعة الحساسة:{' '}
                  {entry.sensitiveReviewed ? 'نعم' : 'غير مطلوب'}
                </p>
                {entry.note && <p className="mt-1 text-slate-700 dark:text-slate-300">{entry.note}</p>}
              </div>
            ))}
            {ledger.length === 0 && (
              <p className="py-10 text-center text-xs text-slate-500">
                لم تُنقل أي تعديلات إلى copilot-dev بعد — جميع العمليات تبدأ بمعاينة وموافقة صريحة.
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
