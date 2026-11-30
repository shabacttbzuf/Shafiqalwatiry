import React, { useMemo, useState } from 'react';
import {
  GitCommitHorizontal,
  GitCompareArrows,
  Search,
  ArrowLeftRight,
  FileDiff,
} from 'lucide-react';
import type {
  BranchDiffData,
  CommitDetail,
  CommitEntry,
  DetailedBranch,
} from '../types/workbench';

interface CommitAndDiffViewProps {
  mode: 'commits' | 'diff';
  onModeChange: (mode: 'commits' | 'diff') => void;
  branches: DetailedBranch[];
  // Commit Explorer props
  commitBranch: string;
  onChangeCommitBranch: (branch: string) => void;
  commits: CommitEntry[];
  totalCommits: number;
  commitsLoading: boolean;
  commitsError: string | null;
  commitSearch: string;
  onCommitSearchChange: (q: string) => void;
  onRunCommitSearch: () => void;
  selectedCommit: CommitDetail | null;
  commitDetailLoading: boolean;
  onSelectCommit: (sha: string) => Promise<void>;
  // Diff Viewer props
  baseBranch: string;
  targetBranch: string;
  diffMode: 'three-dot' | 'two-dot';
  onChangeDiffParams: (base: string, target: string, mode: 'three-dot' | 'two-dot') => void;
  diffData: BranchDiffData | null;
  diffLoading: boolean;
  diffError: string | null;
  onSelectDiffFile: (filePath: string) => Promise<void>;
}

function renderUnifiedPatchLines(patch: string) {
  if (!patch) {
    return (
      <p className="p-6 text-center text-xs text-slate-500">
        لا توجد تغييرات نصية معروضة لهذا الملف.
      </p>
    );
  }
  const lines = patch.split('\n');
  return (
    <div dir="ltr" className="max-h-[560px] overflow-auto bg-slate-50/50 font-mono text-xs dark:bg-slate-950/60">
      {lines.map((line, i) => {
        let rowCls = 'text-slate-800 dark:text-slate-200';
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
          rowCls = 'bg-slate-100 text-slate-600 font-semibold dark:bg-slate-900 dark:text-slate-400';
        } else if (line.startsWith('@@')) {
          rowCls = 'bg-indigo-50/80 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300';
        } else if (line.startsWith('+')) {
          rowCls = 'bg-emerald-50/90 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300';
        } else if (line.startsWith('-')) {
          rowCls = 'bg-red-50/90 text-red-900 dark:bg-red-950/40 dark:text-red-300';
        }
        return (
          <div key={i} className={`whitespace-pre px-4 py-0.5 leading-5 ${rowCls}`}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}

export const CommitAndDiffView: React.FC<CommitAndDiffViewProps> = ({
  mode,
  onModeChange,
  branches,
  commitBranch,
  onChangeCommitBranch,
  commits,
  totalCommits,
  commitsLoading,
  commitsError,
  commitSearch,
  onCommitSearchChange,
  onRunCommitSearch,
  selectedCommit,
  commitDetailLoading,
  onSelectCommit,
  baseBranch,
  targetBranch,
  diffMode,
  onChangeDiffParams,
  diffData,
  diffLoading,
  diffError,
  onSelectDiffFile,
}) => {
  const [diffFileFilter, setDiffFileFilter] = useState('');

  const filteredDiffFiles = useMemo(() => {
    const files = diffData?.files ?? [];
    const q = diffFileFilter.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [diffData, diffFileFilter]);

  return (
    <div className="space-y-6">
      {/* Header + Mode Segmented Control */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            قراءة التاريخ البرمجي والفروقات الفعلية دون دمج أو تعديل
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            {mode === 'commits' ? 'مستكشف الالتزامات (Commits)' : 'عارض الفروقات بين الفروع (Diff)'}
          </h1>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => onModeChange('commits')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              mode === 'commits'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
            }`}
          >
            <GitCommitHorizontal className="h-3.5 w-3.5" />
            سجل الالتزامات
          </button>
          <button
            type="button"
            onClick={() => onModeChange('diff')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              mode === 'diff'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
            }`}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            مقارنة الفروع (Diff)
          </button>
        </div>
      </div>

      {mode === 'commits' ? (
        <div className="space-y-4">
          {/* Commit Filter Controls */}
          <div className="flex flex-wrap items-center gap-3">
            <select
              dir="ltr"
              value={commitBranch}
              onChange={(e) => onChangeCommitBranch(e.target.value)}
              className="max-w-xs rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
            >
              {branches.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </select>

            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={commitSearch}
                onChange={(e) => onCommitSearchChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onRunCommitSearch();
                }}
                placeholder="بحث في رسائل الالتزام..."
                className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-9 pl-3 text-xs text-slate-900 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>

            <button
              type="button"
              onClick={onRunCommitSearch}
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 whitespace-nowrap shrink-0"
            >
              بحث
            </button>

            <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {totalCommits} التزاماً
            </span>
          </div>

          {commitsError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
              {commitsError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Commits List */}
            <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
              <div className="max-h-[620px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
                {commitsLoading ? (
                  <div className="p-4 space-y-2">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div key={i} className="h-12 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
                    ))}
                  </div>
                ) : commits.length === 0 ? (
                  <p className="p-8 text-center text-xs text-slate-500">لا توجد التزامات مطابقة.</p>
                ) : (
                  commits.map((c) => {
                    const active = selectedCommit?.sha === c.sha;
                    return (
                      <button
                        key={c.sha}
                        type="button"
                        onClick={() => onSelectCommit(c.sha)}
                        className={`block w-full px-4 py-3 text-right transition-colors ${
                          active
                            ? 'bg-slate-100 dark:bg-slate-800/80'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                          {c.subject}
                        </p>
                        <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                          <span>{c.authorName}</span>
                          <span className="font-mono tabular-nums">
                            {c.shortSha} · {c.date.slice(0, 10)}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Commit Details & Patch */}
            <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
              {commitDetailLoading ? (
                <div className="p-6 space-y-3">
                  {Array.from({ length: 10 }).map((_, i) => (
                    <div key={i} className="h-4 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
                  ))}
                </div>
              ) : !selectedCommit ? (
                <div className="flex h-80 flex-col items-center justify-center p-8 text-center">
                  <GitCommitHorizontal className="h-8 w-8 text-slate-300 dark:text-slate-700" />
                  <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
                    اختر أي التزام لعرض تفاصيله والملفات المتأثرة
                  </p>
                </div>
              ) : (
                <div>
                  <div className="border-b border-slate-200 p-4 dark:border-slate-800">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {selectedCommit.subject}
                    </h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>{selectedCommit.authorName}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums">{selectedCommit.sha}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums">{selectedCommit.date.slice(0, 19)}</span>
                    </div>
                    {selectedCommit.files.length > 0 && (
                      <div className="mt-3 max-h-32 overflow-y-auto rounded border border-slate-200 bg-slate-50 p-2 dark:border-slate-800 dark:bg-slate-950">
                        {selectedCommit.files.map((f) => (
                          <div
                            key={f.path}
                            dir="ltr"
                            className="flex items-center justify-between gap-2 py-0.5 font-mono text-[11px]"
                          >
                            <span className="truncate text-slate-700 dark:text-slate-300">
                              [{f.status}] {f.path}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              <span className="text-emerald-700 dark:text-emerald-400">+{f.additions}</span>{' '}
                              <span className="text-red-700 dark:text-red-400">-{f.deletions}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {renderUnifiedPatchLines(selectedCommit.patch)}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Diff Branch Selectors */}
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">الفرع الأساسي:</span>
              <select
                dir="ltr"
                value={baseBranch}
                onChange={(e) => onChangeDiffParams(e.target.value, targetBranch, diffMode)}
                className="max-w-xs rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
              >
                {branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => onChangeDiffParams(targetBranch, baseBranch, diffMode)}
              title="عكس اتجاه المقارنة"
              className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <ArrowLeftRight className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">الفرع المقارَن:</span>
              <select
                dir="ltr"
                value={targetBranch}
                onChange={(e) => onChangeDiffParams(baseBranch, e.target.value, diffMode)}
                className="max-w-xs rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
              >
                {branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="inline-flex items-center gap-1 rounded-md bg-slate-100 p-1 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => onChangeDiffParams(baseBranch, targetBranch, 'three-dot')}
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                  diffMode === 'three-dot'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-500'
                }`}
              >
                تطويرات الفرع (A...B)
              </button>
              <button
                type="button"
                onClick={() => onChangeDiffParams(baseBranch, targetBranch, 'two-dot')}
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                  diffMode === 'two-dot'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-500'
                }`}
              >
                فرق مباشر (A..B)
              </button>
            </div>

            {diffData?.mergeBaseSha && (
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                merge-base: {diffData.mergeBaseSha.slice(0, 8)}
              </span>
            )}
          </div>

          {diffError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
              {diffError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Changed Files List */}
            <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
              <div className="border-b border-slate-200 p-3 dark:border-slate-800">
                <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 mb-2">
                  <span>الملفات المتغيرة</span>
                  <span className="font-mono tabular-nums">{diffData?.files.length ?? 0}</span>
                </div>
                <input
                  type="text"
                  value={diffFileFilter}
                  onChange={(e) => setDiffFileFilter(e.target.value)}
                  placeholder="تصفية الملفات المتغيرة..."
                  className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div dir="ltr" className="max-h-[560px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
                {diffLoading && !diffData ? (
                  <div className="p-4 space-y-2">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div key={i} className="h-8 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
                    ))}
                  </div>
                ) : filteredDiffFiles.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-500">
                    لا توجد فروقات ملفات بين الفرعين.
                  </p>
                ) : (
                  filteredDiffFiles.map((f) => {
                    const active = diffData?.selectedFile === f.path;
                    return (
                      <button
                        key={f.path}
                        type="button"
                        onClick={() => onSelectDiffFile(f.path)}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left font-mono text-xs transition-colors ${
                          active
                            ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                            : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <span className="truncate">
                          <span className="mr-1.5 opacity-70">[{f.status}]</span>
                          {f.path}
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums">
                          <span className={active ? 'text-emerald-300 dark:text-emerald-700' : 'text-emerald-700 dark:text-emerald-400'}>
                            +{f.additions}
                          </span>{' '}
                          <span className={active ? 'text-red-300 dark:text-red-700' : 'text-red-700 dark:text-red-400'}>
                            -{f.deletions}
                          </span>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* File Unified Diff Viewer */}
            <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-8">
              {!diffData?.selectedFile ? (
                <div className="flex h-80 flex-col items-center justify-center p-8 text-center">
                  <FileDiff className="h-8 w-8 text-slate-300 dark:text-slate-700" />
                  <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
                    اختر ملفاً من القائمة لعرض الفروقات سطراً بسطر
                  </p>
                </div>
              ) : (
                <div>
                  <div dir="ltr" className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                    <span className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {diffData.selectedFile}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {diffData.baseBranch} {diffData.mode === 'three-dot' ? '...' : '..'} {diffData.targetBranch}
                    </span>
                  </div>
                  {renderUnifiedPatchLines(diffData.patch)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
