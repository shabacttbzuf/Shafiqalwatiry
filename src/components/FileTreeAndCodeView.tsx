import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  Copy,
  Check,
  FileCode2,
  Folder,
  FolderOpen,
  Search,
} from 'lucide-react';
import type { BranchFileData, DetailedBranch, TreeEntry } from '../types/workbench';

interface FileTreeAndCodeViewProps {
  branches: DetailedBranch[];
  selectedBranch: string;
  onSelectBranch: (branchName: string) => void;
  treeEntries: TreeEntry[];
  treeLoading: boolean;
  treeError: string | null;
  selectedFile: BranchFileData | null;
  fileLoading: boolean;
  fileError: string | null;
  onOpenFile: (branchName: string, filePath: string) => Promise<void>;
}

interface TreeNode {
  name: string;
  fullPath: string;
  isDir: boolean;
  size: number;
  children: TreeNode[];
}

function buildDirectoryTree(entries: TreeEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  for (const entry of entries) {
    const parts = entry.path.split('/');
    let currentChildren = root;
    let accumPath = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      accumPath = accumPath ? `${accumPath}/${part}` : part;
      const isLast = i === parts.length - 1;

      if (isLast && entry.type === 'blob') {
        currentChildren.push({
          name: part,
          fullPath: entry.path,
          isDir: false,
          size: entry.size,
          children: [],
        });
      } else {
        let dirNode = dirMap.get(accumPath);
        if (!dirNode) {
          dirNode = {
            name: part,
            fullPath: accumPath,
            isDir: true,
            size: 0,
            children: [],
          };
          dirMap.set(accumPath, dirNode);
          currentChildren.push(dirNode);
        }
        currentChildren = dirNode.children;
      }
    }
  }

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.isDir) sortNodes(n.children);
    }
  };
  sortNodes(root);
  return root;
}

export const FileTreeAndCodeView: React.FC<FileTreeAndCodeViewProps> = ({
  branches,
  selectedBranch,
  onSelectBranch,
  treeEntries,
  treeLoading,
  treeError,
  selectedFile,
  fileLoading,
  fileError,
  onOpenFile,
}) => {
  const [fileFilter, setFileFilter] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(['src', 'supabase', 'tests', 'docs']));
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    setExpandedDirs(new Set(['src', 'supabase', 'tests', 'docs']));
  }, [selectedBranch]);

  const filteredEntries = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return treeEntries;
    return treeEntries.filter((e) => e.path.toLowerCase().includes(q));
  }, [treeEntries, fileFilter]);

  const treeNodes = useMemo(() => buildDirectoryTree(filteredEntries), [filteredEntries]);

  const toggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const handleCopyContent = async () => {
    if (!selectedFile?.content) return;
    try {
      await navigator.clipboard.writeText(selectedFile.content);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1500);
    } catch {
      // Ignore if clipboard API restricted
    }
  };

  const renderTreeNodes = (nodes: TreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      if (node.isDir) {
        const isExpanded = fileFilter.trim() !== '' || expandedDirs.has(node.fullPath);
        return (
          <div key={node.fullPath}>
            <button
              type="button"
              onClick={() => toggleDir(node.fullPath)}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
              className="flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left font-mono text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              ) : (
                <ChevronLeft className="h-3.5 w-3.5 shrink-0 rotate-180 text-slate-400" />
              )}
              {isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
            {isExpanded && <div>{renderTreeNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const isSelected = selectedFile?.filePath === node.fullPath;
      return (
        <button
          key={node.fullPath}
          type="button"
          onClick={() => onOpenFile(selectedBranch, node.fullPath)}
          style={{ paddingLeft: `${depth * 14 + 24}px` }}
          className={`flex w-full items-center justify-between gap-2 rounded py-1 pr-2 text-left font-mono text-xs transition-colors ${
            isSelected
              ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
              : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-70" />
            <span className="truncate">{node.name}</span>
          </span>
          <span className="shrink-0 text-[11px] opacity-60 tabular-nums">
            {node.size > 1024 ? `${(node.size / 1024).toFixed(1)}K` : `${node.size}B`}
          </span>
        </button>
      );
    });
  };

  const lines = useMemo(() => {
    if (!selectedFile?.content) return [];
    return selectedFile.content.split('\n');
  }, [selectedFile]);

  return (
    <div className="space-y-5">
      {/* Header & Branch Selector */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            شجرة الملفات وقارئ الشيفرة الفعلي (git ls-tree · git cat-file)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            استعراض ملفات الفرع
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
            الفرع النشط:
          </label>
          <select
            dir="ltr"
            value={selectedBranch}
            onChange={(e) => onSelectBranch(e.target.value)}
            className="max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          >
            {branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {treeEntries.length} ملفاً
          </span>
        </div>
      </div>

      {/* Split Workspace: File Tree + Code Viewer */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Tree Panel */}
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
          <div className="border-b border-slate-200 p-3 dark:border-slate-800">
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
                placeholder="تصفية مسارات الملفات..."
                className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-8 pl-3 text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          <div dir="ltr" className="max-h-[640px] overflow-y-auto p-2">
            {treeLoading ? (
              <div className="space-y-2 p-2">
                {Array.from({ length: 10 }).map((_, i) => (
                  <div key={i} className="h-5 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
                ))}
              </div>
            ) : treeError ? (
              <p className="p-3 text-right text-xs text-red-600 dark:text-red-400">{treeError}</p>
            ) : treeNodes.length === 0 ? (
              <p className="p-4 text-center text-xs text-slate-500">لا توجد ملفات مطابقة.</p>
            ) : (
              renderTreeNodes(treeNodes)
            )}
          </div>
        </div>

        {/* Code Viewer Panel */}
        <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-8">
          {fileLoading ? (
            <div className="p-6 space-y-2">
              {Array.from({ length: 14 }).map((_, i) => (
                <div key={i} className="h-4 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
              ))}
            </div>
          ) : fileError ? (
            <div className="p-6 text-sm text-red-600 dark:text-red-400">{fileError}</div>
          ) : !selectedFile ? (
            <div className="flex h-96 flex-col items-center justify-center p-8 text-center">
              <FileCode2 className="h-8 w-8 text-slate-300 dark:text-slate-700" />
              <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
                اختر أي ملف من الشجرة لعرض محتواه الفعلي من الفرع المحدد
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono" dir="ltr">
                refs/heads/{selectedBranch}
              </p>
            </div>
          ) : (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <div dir="ltr" className="min-w-0">
                  <p className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {selectedFile.filePath}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {selectedFile.branch} · {selectedFile.lineCount} lines · {selectedFile.size} bytes · blob{' '}
                    {selectedFile.sha.slice(0, 8)}
                  </p>
                </div>

                {!selectedFile.isBinary && (
                  <button
                    type="button"
                    onClick={handleCopyContent}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    {copiedCode ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedCode ? 'تم النسخ' : 'نسخ المحتوى'}
                  </button>
                )}
              </div>

              {selectedFile.isBinary ? (
                <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  هذا ملف ثنائي (Binary File) بحجم {selectedFile.size} بايت ولا يمكن عرضه كنص برمجي.
                </div>
              ) : (
                <div dir="ltr" className="max-h-[600px] overflow-auto bg-slate-50/50 dark:bg-slate-950/60">
                  <table className="w-full border-collapse font-mono text-xs">
                    <tbody>
                      {lines.map((line, idx) => (
                        <tr key={idx} className="hover:bg-slate-100/70 dark:hover:bg-slate-800/40">
                          <td className="w-12 select-none border-r border-slate-200 px-3 py-0.5 text-right text-slate-400 tabular-nums dark:border-slate-800">
                            {idx + 1}
                          </td>
                          <td className="whitespace-pre px-4 py-0.5 text-slate-800 dark:text-slate-200">
                            {line}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
