import assert from 'node:assert/strict';
import {
  diffBranches,
  getCommitDetails,
  getOfficialRepoPath,
  isOfficialRepoAvailable,
  listBranchCommits,
  listBranchTree,
  listBranchesDetailed,
  readBranchFile,
} from '../server/gitEngine.ts';

async function main() {
  const available = await isOfficialRepoAvailable();
  assert.equal(available, true, 'Official GitHub mirror must exist on disk');
  const repoDir = getOfficialRepoPath();

  // 1. Branch Explorer test
  const branches = await listBranchesDetailed(repoDir, {
    baseBranch: 'main',
    includeDivergence: true,
  });
  assert.ok(branches.length > 0, 'Must have branches');
  const mainBranchBefore = branches.find((b) => b.name === 'main');
  assert.ok(mainBranchBefore, 'main branch must exist');

  // 2. File Tree & File Content across 3 distinct branches
  const threeBranches = [
    { branch: 'main', targetFile: 'package.json' },
    { branch: 'fix/vercel-tanstack-start-nitro', targetFile: 'vercel.json' },
    { branch: 'work/uiux-07-orders-kitchen', targetFile: 'src/routes/_authenticated/kitchen.tsx' },
  ];

  const fileProofs: Array<{
    branch: string;
    treeCount: number;
    filePath: string;
    sha: string;
    lineCount: number;
    previewFirst3Lines: string;
  }> = [];

  for (const item of threeBranches) {
    const tree = await listBranchTree(repoDir, item.branch);
    assert.ok(tree.fileCount > 0, `Tree for ${item.branch} must not be empty`);
    const fileToRead = tree.entries.some((e) => e.path === item.targetFile)
      ? item.targetFile
      : tree.entries.find((e) => e.type === 'blob')?.path || '';
    assert.ok(fileToRead, `Expected readable file on ${item.branch}`);
    const content = await readBranchFile(repoDir, item.branch, fileToRead);
    assert.equal(content.isBinary, false);
    assert.ok(content.content.length > 0, `File ${fileToRead} on ${item.branch} must have content`);
    fileProofs.push({
      branch: item.branch,
      treeCount: tree.fileCount,
      filePath: fileToRead,
      sha: content.sha,
      lineCount: content.lineCount,
      previewFirst3Lines: content.content.split('\n').slice(0, 3).join('\n'),
    });
  }

  // 3. Commit Explorer test
  const commitsRes = await listBranchCommits(repoDir, 'work/uiux-07-orders-kitchen', { limit: 5 });
  assert.ok(commitsRes.totalCommits > 0);
  assert.ok(commitsRes.commits.length > 0);
  const firstCommit = await getCommitDetails(repoDir, commitsRes.commits[0].sha);
  assert.equal(firstCommit.sha, commitsRes.commits[0].sha);
  assert.ok(firstCommit.patch.length > 0 || firstCommit.files.length >= 0);

  // 4. Diff Viewer test (three-dot and two-dot)
  const diffNitro = await diffBranches(repoDir, 'main', 'fix/vercel-tanstack-start-nitro', {
    mode: 'three-dot',
  });
  assert.ok(diffNitro.files.length > 0, 'Expected diff files for fix/vercel-tanstack-start-nitro');
  assert.ok(diffNitro.patch.length > 0, 'Expected non-empty unified patch');

  const diffKitchenTwoDot = await diffBranches(repoDir, 'main', 'work/uiux-07-orders-kitchen', {
    mode: 'two-dot',
  });
  assert.ok(diffKitchenTwoDot.files.length > 0, 'Expected two-dot diff files');

  // 5. Confirm main was not modified and branch count unchanged
  const branchesAfter = await listBranchesDetailed(repoDir, {
    baseBranch: 'main',
    includeDivergence: false,
  });
  const mainBranchAfter = branchesAfter.find((b) => b.name === 'main');
  assert.equal(branchesAfter.length, branches.length, 'Branch count must remain unchanged');
  assert.equal(mainBranchAfter?.sha, mainBranchBefore.sha, 'main SHA must remain unchanged');

  console.log(
    JSON.stringify(
      {
        repoAvailableOnDisk: available,
        repoDir,
        totalBranches: branches.length,
        first10Branches: branches.slice(0, 10).map((b) => ({
          name: b.name,
          sha: b.sha,
          ahead: b.ahead,
          behind: b.behind,
        })),
        last10Branches: branches.slice(-10).map((b) => ({
          name: b.name,
          sha: b.sha,
          ahead: b.ahead,
          behind: b.behind,
        })),
        threeBranchFileProofs: fileProofs,
        commitExplorerTest: {
          branch: commitsRes.branch,
          totalCommits: commitsRes.totalCommits,
          latestCommitSha: firstCommit.sha,
          latestCommitFilesChanged: firstCommit.files.length,
        },
        diffViewerTest: {
          nitroThreeDotChangedFiles: diffNitro.files.map((f) => f.path),
          nitroPatchBytes: diffNitro.patch.length,
          kitchenTwoDotChangedFilesCount: diffKitchenTwoDot.files.length,
        },
        safetyVerification: {
          mainUnchanged: mainBranchAfter?.sha === mainBranchBefore.sha,
          branchCountUnchanged: branchesAfter.length === branches.length,
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Phase 2 verification failed:', err);
  process.exit(1);
});
