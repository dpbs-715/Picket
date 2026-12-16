import { appendFileSync } from 'node:fs';

interface CheckRun {
  id: number;
  run_number: number;
  run_attempt: number;
  path: string;
  event: string;
  head_branch: string;
  head_sha: string;
  head_repository: { full_name: string } | null;
  repository: { full_name: string };
  status: string;
  conclusion: string | null;
}

// Reuse a manual main checks run for the exact tagged commit when one exists.
export async function mainChecks(repository: string, sha: string, token: string) {
  const query = new URLSearchParams({ event: 'workflow_dispatch', branch: 'main', head_sha: sha });
  const url = `${process.env.GITHUB_API_URL}/repos/${repository}/actions/workflows/checks.yml/runs?${query}`;
  const start = Date.now();
  while (Date.now() - start < 45 * 60_000) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
    const { workflow_runs }: { workflow_runs: CheckRun[] } = await response.json();
    const [run] = workflow_runs.filter((item) =>
      item.path === '.github/workflows/checks.yml' && item.event === 'workflow_dispatch' &&
      item.repository.full_name === repository && item.head_repository?.full_name === repository &&
      item.head_branch === 'main' && item.head_sha === sha
    ).sort((a, b) => b.run_number - a.run_number);

    if (!run) {
      return;
    } else if (run.status === 'completed') {
      console.log(`Main checks ${run.id} finished with ${run.conclusion}.`);
      if (run.conclusion === 'success' && Number.isSafeInteger(run.id) && Number.isSafeInteger(run.run_attempt)) {
        return { id: run.id, attempt: run.run_attempt };
      }
      return;
    } else {
      console.log(`Waiting for main checks ${run.id} (${run.status}).`);
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
  }
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN, GITHUB_OUTPUT } = process.env;
  if (!GITHUB_REPOSITORY || !GITHUB_SHA || !GH_TOKEN || !GITHUB_OUTPUT) throw new Error('Missing Actions context');
  const run = await mainChecks(GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN).catch((error) => {
    console.warn(`::warning::Could not verify main checks (${error.message}).`);
  });
  if (run) {
    appendFileSync(GITHUB_OUTPUT, `run_id=${run.id}\nattempt=${run.attempt}\n`);
  } else {
    console.log('Running the full checks in the release workflow.');
  }
}
