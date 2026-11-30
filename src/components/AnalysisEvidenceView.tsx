import React, { useMemo, useState } from 'react';
import {
  Play,
  RotateCw,
  Download,
  Search,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  GitCompareArrows,
  ShieldAlert,
  CopyCheck,
  Clock,
  Wrench,
} from 'lucide-react';
import type {
  AnalyzedBranchRecord,
  BranchClassification,
  DomainImpactKey,
  FullAnalysisReport,
  JobRecord,
} from '../types/workbench';

interface AnalysisEvidenceViewProps {
  report: FullAnalysisReport | null;
  loading: boolean;
  activeJob: JobRecord | null;
  onStartAnalysis: (resumeFromCheckpoint: boolean) => Promise<void>;
  onDeepAnalyzeBranch: (branchName: string) => Promise<void>;
  deepAnalyzingBranch: string | null;
  onOpenDiffVsMain: (branchName: string) => void;
  error: string | null;
}

const CLASSIFICATION_META: Record<
  BranchClassification,
  { label: string; textCls: string }
> = {
  ready: {
    label: 'تحسينات جاهزة للاستفادة',
    textCls: 'text-emerald-700 dark:text-emerald-400',
  },
  'needs-adjustment': {
    label: 'تحسينات تحتاج تعديلاً',
    textCls: 'text-amber-700 dark:text-amber-400',
  },
  risky: {
    label: 'تغييرات خطيرة أو غير آمنة',
    textCls: 'text-red-700 dark:text-red-400',
  },
  duplicate: {
    label: 'تغييرات مكررة',
    textCls: 'text-slate-600 dark:text-slate-400',
  },
  incomplete: {
    label: 'تغييرات غير مكتملة',
    textCls: 'text-indigo-700 dark:text-indigo-400',
  },
};

const DOMAIN_LABELS: Record<DomainImpactKey, string> = {
  databaseRls: 'قاعدة البيانات وRLS',
  companyBranchIsolation: 'عزل الشركات والفروع',
  permissionsAuth: 'الصلاحيات والأمان',
  financialInventory: 'المالية والمخزون',
  offlineSync: 'المزامنة دون إنترنت',
};

export const AnalysisEvidenceView: React.FC<AnalysisEvidenceViewProps> = ({
  report,
  loading,
  activeJob,
  onStartAnalysis,
  onDeepAnalyzeBranch,
  deepAnalyzingBranch,
  onOpenDiffVsMain,
  error,
}) => {
  const [classFilter, setClassFilter] = useState<'all' | BranchClassification>('all');
  const [domainFilter, setDomainFilter] = useState<'all' | DomainImpactKey>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBranchName, setSelectedBranchName] = useState<string | null>(null);

  const filteredBranches = useMemo(() => {
    const list = report?.branches ?? [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((b) => {
      if (classFilter !== 'all' && b.classification !== classFilter) return false;
      if (domainFilter !== 'all' && !b.domainImpacts[domainFilter]?.touched) return false;
      if (!q) return true;
      return (
        b.branchName.toLowerCase().includes(q) ||
        b.headSha.toLowerCase().includes(q) ||
        b.classificationReason.toLowerCase().includes(q) ||
        b.affectedFiles.some((f) => f.path.toLowerCase().includes(q))
      );
    });
  }, [report, classFilter, domainFilter, searchQuery]);

  const selectedRecord: AnalyzedBranchRecord | null = useMemo(() => {
    if (filteredBranches.length === 0) return null;
    if (selectedBranchName) {
      const match = filteredBranches.find((b) => b.branchName === selectedBranchName);
      if (match) return match;
    }
    return filteredBranches[0];
  }, [filteredBranches, selectedBranchName]);

  const isRunning = activeJob?.type === 'branch-analysis' && (activeJob.status === 'running' || activeJob.status === 'queued');
  const canResume = Boolean(report && report.status === 'in-progress' && report.remainingBranchNames.length > 0);

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            التحليل الفعلي لجميع الفروع وتوثيق الأدلة ومصفوفة التعارضات (بدون دمج أو تعديل main)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            التحليل الهندسي وسجل الأدلة
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canResume && (
            <button
              type="button"
              onClick={() => onStartAnalysis(true)}
              disabled={isRunning}
              className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200 whitespace-nowrap shrink-0"
            >
              <RotateCw className="h-3.5 w-3.5" />
              متابعة من نقطة التوقف ({report?.remainingBranchNames.length} متبقي)
            </button>
          )}
          <button
            type="button"
            onClick={() => onStartAnalysis(false)}
            disabled={isRunning}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
          >
            <Play className="h-3.5 w-3.5" />
            {isRunning ? 'جاري تحليل جميع الفروع...' : 'تحليل جميع الفروع الآن'}
          </button>
          {report && (
            <>
              <a
                href="/api/analysis/export?format=markdown"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                تصدير Markdown
              </a>
              <a
                href="/api/analysis/export?format=json"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                تصدير JSON
              </a>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      )}

      {/* Active Job Progress */}
      {isRunning && activeJob && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {activeJob.stage}
            </span>
            <span className="font-mono font-semibold tabular-nums">{activeJob.progress}%</span>
          </div>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className="h-full bg-emerald-600 transition-all duration-200"
              style={{ width: `${activeJob.progress}%` }}
            />
          </div>
        </div>
      )}

      {loading && !report ? (
        <div className="space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-16 animate-pulse rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : !report ? (
        <div className="rounded-lg border border-slate-200 bg-white p-12 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            لم يتم تشغيل التحليل الهندسي الشامل بعد
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            اضغط على «تحليل جميع الفروع الآن» لقراءة التزامات وفروقات وملفات كل الفروع المكتشفة وتصنيفها بالأدلة.
          </p>
          <button
            type="button"
            onClick={() => onStartAnalysis(false)}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
          >
            <Play className="h-3.5 w-3.5" />
            بدء التحليل الآن
          </button>
        </div>
      ) : (
        <>
          {/* Executive Summary + 5 Classifications Strip */}
          <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>
                التقرير: <span className="font-mono">{report.reportId}</span> · الفروع المحللة:{' '}
                <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {report.analyzedBranchesCount}
                </strong>{' '}
                من أصل {report.totalDiscoveredBranches} فرعاً
              </span>
              <span className="font-mono tabular-nums">{report.updatedAt.slice(0, 19)}</span>
            </div>
            <p className="mt-3 text-sm leading-6 text-slate-700 dark:text-slate-300">
              {report.executiveSummaryAr}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {(Object.keys(CLASSIFICATION_META) as BranchClassification[]).map((key) => {
              const meta = CLASSIFICATION_META[key];
              const count = report.classificationCounts[key] ?? 0;
              const active = classFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setClassFilter(active ? 'all' : key)}
                  className={`rounded-lg border p-4 text-right transition-colors ${
                    active
                      ? 'border-slate-900 bg-slate-100 dark:border-slate-100 dark:bg-slate-800'
                      : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`text-xs font-semibold ${meta.textCls}`}>{meta.label}</span>
                    {key === 'ready' ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : key === 'risky' ? (
                      <ShieldAlert className="h-4 w-4 text-red-600" />
                    ) : key === 'needs-adjustment' ? (
                      <Wrench className="h-4 w-4 text-amber-600" />
                    ) : key === 'duplicate' ? (
                      <CopyCheck className="h-4 w-4 text-slate-500" />
                    ) : (
                      <Clock className="h-4 w-4 text-indigo-600" />
                    )}
                  </div>
                  <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-50">
                    {count}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Domain Impact Filter + Search */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDomainFilter('all')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                  domainFilter === 'all'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'bg-slate-100 text-slate-600 hover:text-slate-900 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                كل المجالات ({report.analyzedBranchesCount})
              </button>
              {(Object.keys(DOMAIN_LABELS) as DomainImpactKey[]).map((dk) => (
                <button
                  key={dk}
                  type="button"
                  onClick={() => setDomainFilter(domainFilter === dk ? 'all' : dk)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 tabular-nums ${
                    domainFilter === dk
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'bg-slate-100 text-slate-600 hover:text-slate-900 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {DOMAIN_LABELS[dk]} ({report.domainImpactCounts[dk] ?? 0})
                </button>
              ))}
            </div>

            <div className="relative min-w-[240px]">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث باسم الفرع أو مسار ملف متأثر..."
                className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-8 pl-3 text-xs text-slate-900 focus:bg-white focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          {/* Two-Pane Branch Evidence Inspector */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Branch List */}
            <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
              <div className="border-b border-slate-200 px-4 py-3 text-xs font-medium text-slate-500 dark:border-slate-800 dark:text-slate-400 tabular-nums">
                عرض {filteredBranches.length} فرعاً
              </div>
              <div className="max-h-[680px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
                {filteredBranches.map((b) => {
                  const active = selectedRecord?.branchName === b.branchName;
                  const meta = CLASSIFICATION_META[b.classification];
                  return (
                    <button
                      key={b.branchName}
                      type="button"
                      onClick={() => setSelectedBranchName(b.branchName)}
                      className={`block w-full px-4 py-3 text-right transition-colors ${
                        active
                          ? 'bg-slate-100 dark:bg-slate-800/80'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          dir="ltr"
                          className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100"
                        >
                          {b.branchName}
                        </span>
                        <span className={`shrink-0 text-[11px] font-semibold ${meta.textCls}`}>
                          {meta.label}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        <span>
                          +{b.ahead} / -{b.behind} · {b.affectedFilesCount} ملف
                        </span>
                        <span>
                          {b.conflictsWithMain.hasConflict ? 'تعارض merge-tree' : b.headSha.slice(0, 8)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Branch Evidence Detail */}
            <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
              {!selectedRecord ? (
                <p className="py-12 text-center text-sm text-slate-500">
                  لا توجد نتائج مطابقة للتصفية الحالية.
                </p>
              ) : (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
                    <div>
                      <h2
                        dir="ltr"
                        className="font-mono text-base font-bold text-slate-900 dark:text-slate-50"
                      >
                        {selectedRecord.branchName}
                      </h2>
                      <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        HEAD: {selectedRecord.headSha.slice(0, 12)} · +{selectedRecord.ahead} / -
                        {selectedRecord.behind} · {selectedRecord.affectedFilesCount} ملف (+
                        {selectedRecord.totalAdditions}/-{selectedRecord.totalDeletions})
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenDiffVsMain(selectedRecord.branchName)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
                      >
                        <GitCompareArrows className="h-3.5 w-3.5" />
                        فحص Diff مع main
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeepAnalyzeBranch(selectedRecord.branchName)}
                        disabled={deepAnalyzingBranch === selectedRecord.branchName}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 whitespace-nowrap shrink-0"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {deepAnalyzingBranch === selectedRecord.branchName
                          ? 'جاري تحليل Gemini...'
                          : 'تحليل Gemini معمق'}
                      </button>
                    </div>
                  </div>

                  {/* Classification & Recommendation */}
                  <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                    <p
                      className={`text-sm font-semibold ${
                        CLASSIFICATION_META[selectedRecord.classification].textCls
                      }`}
                    >
                      {CLASSIFICATION_META[selectedRecord.classification].label}
                    </p>
                    <p className="text-xs leading-5 text-slate-700 dark:text-slate-300">
                      <strong>المبرر الفعلي:</strong> {selectedRecord.classificationReason}
                    </p>
                    <p className="text-xs leading-5 text-slate-700 dark:text-slate-300">
                      <strong>التوصية:</strong> {selectedRecord.recommendedAction}
                    </p>
                  </div>

                  {/* AI Synthesis Output if run */}
                  {selectedRecord.aiSynthesis?.summaryAr && (
                    <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/60 p-4 dark:border-indigo-900/60 dark:bg-indigo-950/30">
                      <p className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                        تقييم Gemini المعمق ({selectedRecord.aiSynthesis.model})
                      </p>
                      <p className="text-xs leading-5 text-slate-800 dark:text-slate-200">
                        {selectedRecord.aiSynthesis.summaryAr}
                      </p>
                      {selectedRecord.aiSynthesis.riskNotesAr && (
                        <p className="text-xs leading-5 text-amber-800 dark:text-amber-300">
                          <strong>ملاحظات المخاطر:</strong> {selectedRecord.aiSynthesis.riskNotesAr}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Conflicts & Related / Duplicate Branches */}
                  {(selectedRecord.conflictsWithMain.hasConflict ||
                    selectedRecord.relatedBranches.identicalShaBranches.length > 0 ||
                    selectedRecord.relatedBranches.highOverlapBranches.length > 0) && (
                    <div className="space-y-2 text-xs">
                      {selectedRecord.conflictsWithMain.hasConflict && (
                        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <span className="font-semibold">تعارض merge-tree مع main: </span>
                            <span className="font-mono" dir="ltr">
                              {selectedRecord.conflictsWithMain.conflictingFiles.join(', ') || 'تعارض محتمل'}
                            </span>
                          </div>
                        </div>
                      )}
                      {selectedRecord.relatedBranches.highOverlapBranches.length > 0 && (
                        <div className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            فروع متداخلة في نفس الملفات:{' '}
                          </span>
                          <span className="font-mono text-slate-600 dark:text-slate-400" dir="ltr">
                            {selectedRecord.relatedBranches.highOverlapBranches
                              .map((o) => `${o.branch} (${Math.round(o.overlapRatio * 100)}%)`)
                              .join(' · ')}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Domain Impact Matrix */}
                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                      فحص التأثير على المجالات الحساسة
                    </h3>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(Object.keys(DOMAIN_LABELS) as DomainImpactKey[]).map((dk) => {
                        const item = selectedRecord.domainImpacts[dk];
                        return (
                          <div
                            key={dk}
                            className="rounded-md border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-slate-800 dark:text-slate-200">
                                {DOMAIN_LABELS[dk]}
                              </span>
                              <span
                                className={
                                  item.severity === 'critical'
                                    ? 'font-semibold text-red-700 dark:text-red-400'
                                    : item.severity === 'warning'
                                      ? 'font-semibold text-amber-700 dark:text-amber-400'
                                      : item.touched
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : 'text-slate-400'
                                }
                              >
                                {item.touched ? 'متأثر' : 'غير متأثر'}
                              </span>
                            </div>
                            {item.notes.length > 0 && (
                              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                                {item.notes.join(' ')}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Evidence List */}
                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                      الأدلة الموثقة ({selectedRecord.evidence.length})
                    </h3>
                    <div className="space-y-2">
                      {selectedRecord.evidence.map((ev, idx) => (
                        <div
                          key={idx}
                          className="rounded-md border border-slate-200 p-3 text-xs dark:border-slate-800"
                        >
                          <div dir="ltr" className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {ev.filePath || '—'}
                            </span>
                            <span className="text-slate-500">
                              {ev.signal} · {ev.commitSha ? ev.commitSha.slice(0, 8) : 'HEAD'}
                            </span>
                          </div>
                          <p className="mt-1 text-slate-600 dark:text-slate-400">{ev.rationale}</p>
                          {ev.excerpt && (
                            <pre
                              dir="ltr"
                              className="mt-1.5 overflow-x-auto rounded bg-slate-50 p-2 font-mono text-[11px] text-slate-800 dark:bg-slate-950 dark:text-slate-300"
                            >
                              {ev.excerpt}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Affected Files Table */}
                  {selectedRecord.affectedFiles.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                        الملفات المتأثرة ({selectedRecord.affectedFilesCount})
                      </h3>
                      <div
                        dir="ltr"
                        className="max-h-48 overflow-y-auto rounded-md border border-slate-200 divide-y divide-slate-100 font-mono text-[11px] dark:border-slate-800 dark:divide-slate-800"
                      >
                        {selectedRecord.affectedFiles.slice(0, 50).map((f) => (
                          <div key={f.path} className="flex items-center justify-between px-3 py-1.5">
                            <span className="truncate text-slate-800 dark:text-slate-200">
                              [{f.status}] {f.path}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              <span className="text-emerald-700 dark:text-emerald-400">+{f.additions}</span>{' '}
                              <span className="text-red-700 dark:text-red-400">-{f.deletions}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Cross-branch Conflict Hotspots */}
          {report.crossBranchConflicts.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                نقاط التداخل الساخنة بين الفروع (ملفات معدلة في عدة فروع)
              </h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                      <th className="py-2 pl-4 font-medium">مسار الملف</th>
                      <th className="py-2 pl-4 font-medium">عدد الفروع</th>
                      <th className="py-2 font-medium">أبرز الفروع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {report.crossBranchConflicts.slice(0, 12).map((item) => (
                      <tr key={item.filePath}>
                        <td dir="ltr" className="py-2 pl-4 font-mono text-slate-800 dark:text-slate-200">
                          {item.filePath}
                        </td>
                        <td className="py-2 pl-4 font-mono tabular-nums text-amber-700 dark:text-amber-400">
                          {item.branches.length}
                        </td>
                        <td dir="ltr" className="py-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {item.branches.slice(0, 4).join(', ')}
                          {item.branches.length > 4 ? ` (+${item.branches.length - 4})` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
