import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mainChecks } from '../release-checks';

const repository = 'example/Picket';
const sha = 'a'.repeat(40);
const passed = {
  id: 123, run_number: 4, run_attempt: 2,
  path: '.github/workflows/checks.yml', event: 'workflow_dispatch',
  repository: { full_name: repository }, head_repository: { full_name: repository },
  head_branch: 'main', head_sha: sha, status: 'completed', conclusion: 'success',
};
const runs = (...items: unknown[]) => Response.json({ workflow_runs: items });

describe('release checks', () => {
  const fetchRuns = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('GITHUB_API_URL', 'https://api.example.test');
    vi.stubGlobal('fetch', fetchRuns.mockReset());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('waits for an in-progress manual main check and uses the latest successful attempt', async () => {
    fetchRuns
      .mockResolvedValueOnce(runs({ ...passed, status: 'in_progress', conclusion: null }))
      .mockResolvedValueOnce(runs(passed));
    const result = mainChecks(repository, sha, 'test');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await result).toEqual({ id: 123, attempt: 2 });
    expect(fetchRuns.mock.calls[0][0]).toBe(
      `https://api.example.test/repos/${repository}/actions/workflows/checks.yml/runs?event=workflow_dispatch&branch=main&head_sha=${sha}`,
    );
  });

  it('returns immediately when no manual main check exists for the tagged commit', async () => {
    fetchRuns.mockResolvedValueOnce(runs());
    expect(await mainChecks(repository, sha, 'test')).toBeUndefined();
    expect(fetchRuns).toHaveBeenCalledTimes(1);
  });

  it('never accepts a different commit, branch, repository, workflow or non-dispatch event', async () => {
    fetchRuns.mockImplementation(async () => runs(
      { ...passed, head_sha: 'b'.repeat(40) }, { ...passed, head_branch: 'other' },
      { ...passed, event: 'pull_request' }, { ...passed, event: 'push' },
      { ...passed, path: '.github/workflows/release.yml' },
      { ...passed, repository: { full_name: 'other/Picket' } },
      { ...passed, head_repository: { full_name: 'fork/Picket' } },
    ));
    expect(await mainChecks(repository, sha, 'test')).toBeUndefined();
  });

  it.each(['failure', 'cancelled', 'skipped', 'timed_out'])('requires fresh checks after %s', async (conclusion) => {
    fetchRuns.mockResolvedValueOnce(runs(passed, { ...passed, id: 456, run_number: 5, conclusion }));
    expect(await mainChecks(repository, sha, 'test')).toBeUndefined();
  });

  it('bounds the wait for a queued check', async () => {
    fetchRuns.mockImplementation(async () => runs({ ...passed, status: 'queued', conclusion: null }));
    const result = mainChecks(repository, sha, 'test');
    await vi.advanceTimersByTimeAsync(45 * 60_000);
    expect(await result).toBeUndefined();
  });

  it('cannot report a successful run on an API error', async () => {
    fetchRuns.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(mainChecks(repository, sha, 'test')).rejects.toThrow('HTTP 403');
  });
});
