import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Upload,
  Download,
  RotateCcw,
  ShieldCheck,
  GitBranch,
  Terminal,
} from 'lucide-react';
import type { JobRecord, Phase1Report, RepoStatusSummary } from '../types/workbench';

interface ImportVerificationViewProps {
  repoStatus: RepoStatusSummary | null;
  report: Phase1Report | null;
  jobs: JobRecord[];
  activeJob: JobRecord | null;
  onStartGitHubSync: () => Promise<void>;
  onRecoverWorkspace: () => Promise<void>;
  onUploadBundle: (file: File) => Promise<void>;
  onExportSnapshot: () => void;
  onRestoreSnapshot: (file: File) => Promise<void>;
  onNavigateToBranches: () => void;
  busyAction: string | null;
  feedbackMessage: { type: 'success' | 'error'; text: string } | null;
}

export const ImportVerificationView: React.FC<ImportVerificationViewProps> = ({
  repoStatus,
  report,
  jobs,
  activeJob,
  onStartGitHubSync,
  onRecoverWorkspace,
  onUploadBundle,
  onExportSnapshot,
  onRestoreSnapshot,
  onNavigateToBranches,
  busyAction,
  feedbackMessage,
}) => {
  const bundleInputRef = useRef<HTMLInputElement>(null);
  const snapshotInputRef = useRef<HTMLInputElement>(null);
  const [selectedBundleName, setSelectedBundleName] = useState<string>('');

  const handleBundleSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedBundleName(file.name);
    await onUploadBundle(file);
    e.target.value = '';
  };

  const handleSnapshotSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await onRestoreSnapshot(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-8">
      {/* Section Header */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-6 dark:border-slate-800 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            المستودع الرسمي المعتمد · مرحلة الاستيراد والتحقق والسلامة
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 font-mono" dir="ltr">
            {repoStatus?.officialRepo ?? 'shabacttbzuf/clean-code-cloud'}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {!repoStatus?.repoAvailableOnDisk && (
            <button
              type="button"
              onClick={onRecoverWorkspace}
              disabled={Boolean(busyAction)}
              className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-4 w-4" />
              استعادة مساحة العمل تلقائياً
            </button>
          )}
          <button
            type="button"
            onClick={onStartGitHubSync}
            disabled={Boolean(busyAction) || activeJob?.status === 'running'}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${activeJob?.status === 'running' ? 'animate-spin' : ''}`} />
            مزامنة كاملة من GitHub
          </button>
          <button
            type="button"
            onClick={onNavigateToBranches}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <GitBranch className="h-4 w-4" />
            فتح مستكشف الفروع
          </button>
        </div>
      </div>

      {feedbackMessage && (
        <div
          className={`flex items-start gap-3 rounded-lg border p-4 text-sm ${
            feedbackMessage.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200'
          }`}
        >
          {feedbackMessage.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          )}
          <span>{feedbackMessage.text}</span>
        </div>
      )}

      {/* Active Background Job Progress */}
      {activeJob && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                المهمة الخلفية: {activeJob.stage}
              </p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {activeJob.id} · الحالة: {activeJob.status} · التقدم: {activeJob.progress}%
              </p>
            </div>
            <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {activeJob.progress}%
            </span>
          </div>
          <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className="h-full bg-emerald-600 transition-all duration-200"
              style={{ width: `${activeJob.progress}%` }}
            />
          </div>
          {activeJob.logs.length > 0 && (
            <div
              dir="ltr"
              className="mt-3 max-h-36 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
            >
              {activeJob.logs.slice(-8).map((line, i) => (
                <div key={i} className="leading-5">
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* KPI Metrics Strip (4 Columns) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            الفروع المستوردة فعلياً
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
            {report?.githubImport?.branchCount ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            اكتشاف ديناميكي من refs/heads
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            إجمالي الالتزامات (Commits)
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
            {report?.githubImport?.totalCommitsCount ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {report?.githubImport?.totalRefsCount ?? 0} مرجع نشط
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            سلامة الكائنات (git fsck)
          </p>
          <p
            className={`mt-2 text-xl font-semibold ${
              report?.githubImport?.fsck.ok
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-amber-700 dark:text-amber-400'
            }`}
          >
            {report?.githubImport?.fsck.ok ? 'سليم (0 أخطاء)' : 'بانتظار الفحص'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
            {report?.gitCompatibility.gitVersion ?? 'git 2.34.1'}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            حالة النسخة المحلية على الخادم
          </p>
          <p
            className={`mt-2 text-xl font-semibold ${
              repoStatus?.repoAvailableOnDisk
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-amber-700 dark:text-amber-400'
            }`}
          >
            {repoStatus?.repoAvailableOnDisk ? 'متوفرة ومفعّلة' : 'تحتاج استعادة'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Worktree معزول · main محمي
          </p>
        </div>
      </div>

      {/* Two-Column Operational Panels: Bundle Upload & Recovery */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Bundle Upload (Never requires ZIP) */}
        <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                استيراد وفحص ملف Git Bundle الكامل
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                ارفع ملف <span className="font-mono text-xs">clean-code-cloud-all-branches.bundle</span> لمطابقة جميع الفروع مع GitHub. لا يُطلب أو يُقبل ملف ZIP الخاص بـ main فقط كمستودع كامل.
              </p>
            </div>
            <Upload className="h-5 w-5 shrink-0 text-slate-400" />
          </div>

          <div
            dir="ltr"
            className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
          >
            git bundle create clean-code-cloud-all-branches.bundle --all
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <input
              ref={bundleInputRef}
              type="file"
              accept=".bundle,.zip"
              onChange={handleBundleSelected}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => bundleInputRef.current?.click()}
              disabled={Boolean(busyAction)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
            >
              <Upload className="h-4 w-4" />
              اختيار ملف .bundle للتحقق
            </button>
            {selectedBundleName && (
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                {selectedBundleName}
              </span>
            )}
          </div>

          {report?.bundleTest && (
            <div className="mt-5 border-t border-slate-100 pt-4 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400 space-y-1.5">
              <div className="flex justify-between">
                <span>آخر حزمة تم فحصها:</span>
                <span className="font-mono text-slate-900 dark:text-slate-200">
                  {report.bundleTest.verification.sourceName}
                </span>
              </div>
              <div className="flex justify-between">
                <span>نوع الاختبار:</span>
                <span>
                  {report.bundleTest.sourceType === 'uploaded-bundle'
                    ? 'حزمة مرفوعة من المستخدم'
                    : 'حزمة اختبارية مولّدة من النسخة المستنسخة'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>مطابقة الفروع مع GitHub:</span>
                <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  {report.bundleTest.comparisonWithGitHub?.exactMatches ?? 0} /{' '}
                  {report.bundleTest.comparisonWithGitHub?.githubBranchCount ?? 0} متطابق تماماً
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Persistence, Recovery & copilot-dev Separation */}
        <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                الاستمرارية بعد إعادة التشغيل وحماية الفروع
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                تُحفظ تقارير التحليل وسجلات المهام في الخادم، ويمكنك تصدير لقطة الحالة كملف JSON واستعادتها في أي وقت، مع استعادة الاستنساخ تلقائياً من GitHub عند إعادة تشغيل الحاوية.
              </p>
            </div>
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onExportSnapshot}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4" />
              تصدير لقطة الحالة (JSON)
            </button>
            <input
              ref={snapshotInputRef}
              type="file"
              accept=".json"
              onChange={handleSnapshotSelected}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => snapshotInputRef.current?.click()}
              disabled={Boolean(busyAction)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-4 w-4" />
              استعادة من لقطة JSON
            </button>
          </div>

          {report?.copilotDevGitStatus && (
            <div className="mt-5 border-t border-slate-100 pt-4 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400 space-y-1.5">
              <div className="flex justify-between">
                <span>فرع Git (copilot-dev):</span>
                <span className="font-mono text-slate-900 dark:text-slate-200">
                  محلي: {report.copilotDevGitStatus.existsLocally ? 'موجود' : 'غير موجود'} · بعيد:{' '}
                  {report.copilotDevGitStatus.existsRemotely ? 'موجود' : 'غير موجود'}
                </span>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                {report.copilotDevGitStatus.supabaseBranchSeparateNote}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Recent Jobs Table */}
      {jobs.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-slate-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                سجل المهام الخلفية المحفوظ
              </h3>
            </div>
            <span className="text-xs text-slate-500 tabular-nums">{jobs.length} مهام</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="px-5 py-2.5 font-medium">النوع</th>
                  <th className="px-5 py-2.5 font-medium">المرحلة</th>
                  <th className="px-5 py-2.5 font-medium">الحالة</th>
                  <th className="px-5 py-2.5 font-medium">التقدم</th>
                  <th className="px-5 py-2.5 font-medium">الوقت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {jobs.slice(0, 6).map((j) => (
                  <tr key={j.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-5 py-2.5 font-mono text-slate-700 dark:text-slate-300">
                      {j.type}
                    </td>
                    <td className="px-5 py-2.5 text-slate-700 dark:text-slate-300">{j.stage}</td>
                    <td className="px-5 py-2.5">
                      <span
                        className={
                          j.status === 'completed'
                            ? 'font-medium text-emerald-700 dark:text-emerald-400'
                            : j.status === 'failed'
                              ? 'font-medium text-red-700 dark:text-red-400'
                              : 'font-medium text-amber-700 dark:text-amber-400'
                        }
                      >
                        {j.status === 'completed'
                          ? 'مكتملة'
                          : j.status === 'failed'
                            ? 'فشلت'
                            : j.status === 'running'
                              ? 'قيد التنفيذ'
                              : 'بالانتظار'}
                      </span>
                    </td>
                    <td className="px-5 py-2.5 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {j.progress}%
                    </td>
                    <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {new Date(j.startedAt).toLocaleString('ar-EG')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
