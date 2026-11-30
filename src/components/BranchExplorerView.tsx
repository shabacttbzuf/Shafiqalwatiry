import React, { useMemo, useState } from 'react';
import {
  Search,
  FolderTree,
  GitCommitHorizontal,
  GitCompareArrows,
  Copy,
  Check,
  RefreshCw,
} from 'lucide-react';
import type { DetailedBranch } from '../types/workbench';

interface BranchExplorerViewProps {
  branches: DetailedBranch[];
  loading: boolean;
  error: string | null;
  selectedBranch: string;
  onRefreshBranches: () => Promise<void>;
  onOpenFiles: (branchName: string) => void;
  onOpenCommits: (branchName: string) => void;
  onOpenDiffVsMain: (branchName: string) => void;
}

export const BranchExplorerView: React.FC<BranchExplorerViewProps> = ({
  branches,
  loading,
  error,
  selectedBranch,
  onRefreshBranches,
  onOpenFiles,
  onOpenCommits,
  onOpenDiffVsMain,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'name' | 'ahead' | 'date'>('name');
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of branches) {
      counts.set(b.category, (counts.get(b.category) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [branches]);

  const filteredBranches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = branches.filter((b) => {
      if (categoryFilter !== 'all' && b.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        b.name.toLowerCase().includes(q) ||
        b.sha.toLowerCase().includes(q) ||
        b.subject.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'ahead') return b.ahead - a.ahead || a.name.localeCompare(b.name);
      if (sortBy === 'date') return b.committerDate.localeCompare(a.committerDate);
      return a.name.localeCompare(b.name);
    });
  }, [branches, searchQuery, categoryFilter, sortBy]);

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedSha(sha);
      setTimeout(() => setCopiedSha(null), 1500);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            مستكشف الفروع الفعلي · قراءة فقط دون تعديل أو حذف
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            جميع فروع المستودع ({branches.length})
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث باسم الفرع أو SHA أو الرسالة..."
              className="w-64 rounded-lg border border-slate-200 bg-white py-2 pr-9 pl-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'name' | 'ahead' | 'date')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="name">ترتيب بالاسم</option>
            <option value="ahead">الأكثر تقدماً على main</option>
            <option value="date">الأحدث تعديلاً</option>
          </select>

          <button
            type="button"
            onClick={onRefreshBranches}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            تحديث القائمة
          </button>
        </div>
      </div>

      {/* Interactive Category Filter Bar */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-100 p-1.5 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setCategoryFilter('all')}
          className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
            categoryFilter === 'all'
              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          الكل ({branches.length})
        </button>
        {categories.map(([cat, count]) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategoryFilter(cat)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              categoryFilter === cat
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <span className="font-mono">{cat}</span> ({count})
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      )}

      {loading && branches.length === 0 ? (
        <div className="space-y-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-12 animate-pulse rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : filteredBranches.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            لا توجد فروع مطابقة لمعايير البحث الحالية.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setCategoryFilter('all');
            }}
            className="mt-3 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
          >
            إعادة ضبط التصفية
          </button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
                  <th className="px-4 py-3 font-medium">اسم الفرع</th>
                  <th className="px-4 py-3 font-medium">SHA</th>
                  <th className="px-4 py-3 font-medium">الاختلاف عن main</th>
                  <th className="px-4 py-3 font-medium">آخر رسالة التزام</th>
                  <th className="px-4 py-3 font-medium">تاريخ التعديل</th>
                  <th className="px-4 py-3 font-medium">أدوات الفحص</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredBranches.map((branch) => {
                  const isActive = branch.name === selectedBranch;
                  return (
                    <tr
                      key={branch.name}
                      className={`transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
                        isActive ? 'bg-slate-50/90 dark:bg-slate-800/40' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span
                            dir="ltr"
                            className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100"
                          >
                            {branch.name}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {branch.category} · {branch.author || 'غير محدد'}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => handleCopySha(branch.sha)}
                          title={branch.sha}
                          className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                        >
                          <span>{branch.sha.slice(0, 8)}</span>
                          {copiedSha === branch.sha ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3 opacity-60" />
                          )}
                        </button>
                      </td>

                      <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">
                        {branch.name === 'main' ? (
                          <span className="text-slate-500 dark:text-slate-400">الفرع المرجعي</span>
                        ) : (
                          <span className="inline-flex items-center gap-2">
                            <span className="text-emerald-700 dark:text-emerald-400">
                              +{branch.ahead} متقدم
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">/</span>
                            <span className="text-amber-700 dark:text-amber-400">
                              -{branch.behind} متأخر
                            </span>
                          </span>
                        )}
                      </td>

                      <td className="max-w-xs px-4 py-3">
                        <p className="truncate text-xs text-slate-700 dark:text-slate-300" title={branch.subject}>
                          {branch.subject || '—'}
                        </p>
                      </td>

                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {branch.committerDate ? branch.committerDate.slice(0, 10) : '—'}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenFiles(branch.name)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <FolderTree className="h-3.5 w-3.5" />
                            الملفات
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenCommits(branch.name)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <GitCommitHorizontal className="h-3.5 w-3.5" />
                            الالتزامات
                          </button>
                          {branch.name !== 'main' && (
                            <button
                              type="button"
                              onClick={() => onOpenDiffVsMain(branch.name)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-900 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
                            >
                              <GitCompareArrows className="h-3.5 w-3.5" />
                              مقارنة
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
