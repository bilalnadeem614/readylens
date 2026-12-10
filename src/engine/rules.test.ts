import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, evaluateRelease, scoreFindings, verdictFor } from './rules';
import type { DevContext, EngineInput, Finding, PullRequest, ReleaseIssue, RuleId } from './types';

const issue = (over: Partial<ReleaseIssue> = {}): ReleaseIssue => ({
  id: '1', key: 'READY-1', summary: 'Sample', status: 'Done', statusCategory: 'Done', type: 'Story',
  priority: 'Medium', assignee: null, updated: '', link: 'https://x/browse/READY-1', ...over,
});
const open = (over: Partial<ReleaseIssue> = {}) => issue({ status: 'In Progress', statusCategory: 'In Progress', ...over });
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  number: '1', title: 'PR', url: 'https://x/pr/1', state: 'merged', approvals: 1, filesChanged: 5, ...over,
});
const dev = (over: Partial<DevContext> = {}): DevContext => ({
  source: 'teamwork-graph', hasCode: true, pullRequests: [pr()], prDetailsKnown: true, hasOpenPr: false,
  latestBuild: 'passed', buildUrl: null, ...over,
});
// Clean by default: one Done issue, merged and approved PR, passing build, docs linked.
const run = (over: Partial<EngineInput> = {}) =>
  evaluateRelease({
    version: { name: 'v2.4', releaseDate: '2026-12-31', released: false, link: 'https://x/v' },
    issues: [issue()], dev: { 'READY-1': dev() }, hasReleaseDocs: true,
    now: new Date('2026-12-10T12:00:00Z'), ...over,
  });
const ids = (over: Partial<EngineInput>) => run(over).findings.map((f) => f.id);
const withPrs = (...pullRequests: PullRequest[]) => ({ 'READY-1': dev({ pullRequests }) });
const releaseOn = (releaseDate: string | null) => ({ name: 'v2.4', releaseDate, released: false, link: '' });

afterEach(() => {
  CONFIG.disabledRules = ['large-pr'];
});

it('gives a clean release 100 / Go', () => {
  expect(run()).toEqual({ score: 100, verdict: 'Go', gates: [], findings: [], notEvaluated: [] });
});

describe('rules', () => {
  it('done-pr-unmerged', () => {
    expect(ids({ dev: withPrs(pr({ state: 'open' })) })).toEqual(['done-pr-unmerged']);
    expect(ids({ dev: withPrs(pr({ state: 'draft' })) })).toEqual(['done-pr-unmerged']);
    expect(ids({ dev: withPrs(pr({ state: 'declined' })) })).toEqual([]);
    expect(run({ dev: withPrs(pr({ state: 'open' })) }).findings[0]).toMatchObject({
      detail: 'READY-1 is Done but PR #1 is still open. Latest build: passed.',
      link: 'https://x/pr/1', pr: { number: '1', url: 'https://x/pr/1', state: 'open' }, build: 'passed',
    });
    // Jira only says that an open PR exists, not which one.
    expect(ids({ dev: { 'READY-1': dev({ pullRequests: [], prDetailsKnown: false, hasOpenPr: true }) } })).toEqual(['done-pr-unmerged']);
    expect(ids({ issues: [open()], dev: withPrs(pr({ state: 'open' })) })).toEqual([]);
  });

  it('failing-build, only when the latest build failed', () => {
    const r = run({ dev: { 'READY-1': dev({ latestBuild: 'failed' }) } });
    expect(r.findings).toMatchObject([{ id: 'failing-build', detail: 'READY-1 has a failing build on PR #1 (merged). Latest build: failed.', link: 'https://x/pr/1' }]);
    for (const latestBuild of ['pending', 'unknown'] as const) {
      const other = run({ dev: { 'READY-1': dev({ latestBuild }) } });
      expect(other.findings).toEqual([]);
      expect(other.notEvaluated.map((n) => n.id)).toEqual(['failing-build']);
    }
  });

  it('open-blocker-bug', () => {
    for (const priority of ['Blocker', 'Critical', 'Highest']) {
      expect(ids({ issues: [open({ type: 'Bug', priority })] })).toEqual(['open-blocker-bug']);
    }
    expect(ids({ issues: [open({ type: 'Bug', priority: 'High' })] })).toEqual([]);
    expect(ids({ issues: [open({ type: 'Bug', priority: null })] })).toEqual([]);
    expect(ids({ issues: [open({ type: 'Story', priority: 'Critical' })] })).toEqual([]);
    expect(ids({ issues: [issue({ type: 'Bug', priority: 'Critical' })] })).toEqual([]);
  });

  it('merged-no-approvals, once per PR even when two issues share it', () => {
    const shared = dev({ pullRequests: [pr({ approvals: 0 })] });
    expect(
      ids({ issues: [issue(), issue({ key: 'READY-2' })], dev: { 'READY-1': shared, 'READY-2': shared } }),
    ).toEqual(['merged-no-approvals']);
  });

  it('no-linked-code, only for story/bug/task', () => {
    const none = { 'READY-1': dev({ hasCode: false, pullRequests: [], latestBuild: 'unknown' }) };
    for (const type of ['Story', 'Bug', 'Task']) expect(ids({ issues: [issue({ type })], dev: none })).toEqual(['no-linked-code']);
    expect(ids({ issues: [issue({ type: 'Epic' })], dev: none })).toEqual([]);
  });

  it('not-started-near-release, within 3 days or overdue', () => {
    const on = (date: string) => ids({ issues: [open()], version: releaseOn(date) });
    expect(on('2026-12-14')).toEqual([]);
    expect(on('2026-12-13')).toEqual(['not-started-near-release']);
    expect(on('2026-12-01')).toEqual(['not-started-near-release']);
    expect(ids({ version: releaseOn('2026-12-11') })).toEqual([]); // Done issue
  });

  it('large-pr is off: no finding, no deduction, not listed as skipped', () => {
    expect(run({ dev: withPrs(pr({ filesChanged: 36 })) })).toMatchObject({ score: 100, findings: [], notEvaluated: [] });
    expect(run({ dev: withPrs(pr({ filesChanged: null })) }).notEvaluated).toEqual([]);
  });

  it('large-pr, above 30 files when switched on', () => {
    CONFIG.disabledRules = [];
    expect(ids({ dev: withPrs(pr({ filesChanged: 30 })) })).toEqual([]);
    expect(ids({ dev: withPrs(pr({ filesChanged: 31 })) })).toEqual(['large-pr']);
  });

  it('no-release-docs, at version level', () => {
    expect(run({ hasReleaseDocs: false }).findings).toMatchObject([{ id: 'no-release-docs', issueKey: null, deduction: 3 }]);
  });
});

describe('not evaluated', () => {
  const skippedIds = (over: Partial<EngineInput>) => run(over).notEvaluated.map((n) => n.id);

  it('skips all dev rules without dev data, with no deduction', () => {
    const r = run({ dev: {} });
    expect(r.score).toBe(100);
    expect(r.notEvaluated.map((n) => n.id)).toEqual([
      'done-pr-unmerged', 'failing-build', 'merged-no-approvals', 'no-linked-code',
    ]);
  });

  it('names the issues when only some lack dev data', () => {
    const r = run({ issues: [issue(), issue({ key: 'READY-2' })] });
    expect(r.notEvaluated).toHaveLength(4);
    expect(r.notEvaluated[0].reason).toContain('READY-2');
    expect(r.notEvaluated[0].reason).not.toContain('READY-1');
  });

  it('reports only the PR facts that the source does not provide', () => {
    const r = run({ dev: withPrs(pr({ approvals: null, filesChanged: null })) });
    expect(r).toMatchObject({ score: 100, findings: [] });
    expect(r.notEvaluated.map((n) => n.id)).toEqual(['merged-no-approvals']);
  });

  it('skips the date rule without a release date, and docs when unreadable', () => {
    expect(skippedIds({ version: releaseOn(null) })).toEqual(['not-started-near-release']);
    expect(skippedIds({ hasReleaseDocs: null })).toEqual(['no-release-docs']);
  });
});

describe('scoring', () => {
  const f = (id: RuleId, deduction: number): Finding => ({
    id, severity: 'high', issueKey: null, title: '', detail: '', link: '', deduction,
  });

  it('uses the agreed weights', () => {
    expect(Object.fromEntries(Object.entries(CONFIG.rules).map(([id, r]) => [id, [r.severity, r.deduction]]))).toEqual({
      'done-pr-unmerged': ['high', 15], 'failing-build': ['high', 15], 'open-blocker-bug': ['high', 20],
      'merged-no-approvals': ['medium', 8], 'no-linked-code': ['medium', 5], 'not-started-near-release': ['medium', 8],
      'large-pr': ['low', 3], 'no-release-docs': ['low', 3],
    });
  });

  it('caps one rule type at 40 but adds up different types', () => {
    const bugs = Array.from({ length: 5 }, () => f('open-blocker-bug', 20));
    expect(scoreFindings(bugs)).toBe(60);
    expect(scoreFindings([...bugs, f('done-pr-unmerged', 15)])).toBe(45);
  });

  it('never goes below 0', () => {
    expect(scoreFindings([f('open-blocker-bug', 40), f('done-pr-unmerged', 40), f('large-pr', 40)])).toBe(0);
  });

  it('maps scores to verdicts at the boundaries', () => {
    expect([100, 80, 79, 50, 49, 0].map(verdictFor)).toEqual(['Go', 'Go', 'Caution', 'Caution', 'No-go', 'No-go']);
  });

  it('ranks findings by severity, then deduction', () => {
    const r = run({
      issues: [open(), open({ key: 'READY-2', type: 'Bug', priority: 'Critical' })],
      version: releaseOn('2026-12-11'), dev: {}, hasReleaseDocs: false,
    });
    expect(r.findings.map((x) => x.id)).toEqual([
      'open-blocker-bug', 'not-started-near-release', 'not-started-near-release', 'no-release-docs',
    ]);
    expect(r).toMatchObject({ score: 61, verdict: 'No-go' }); // 100 - 20 - 16 - 3, gated by the critical bug
  });
});

describe('critical bug gate', () => {
  it('forces No-go even with a Go score', () => {
    for (const priority of ['Critical', 'HIGHEST', 'blocker']) {
      const r = run({ issues: [open({ type: 'Bug', priority })] });
      expect(r).toMatchObject({ score: 80, verdict: 'No-go', gates: [{ id: 'open-critical-bug', issueKeys: ['READY-1'] }] });
      expect(r.gates[0].reason).toContain(`READY-1 (${priority}, In Progress)`);
    }
  });

  it('ignores closed bugs, lower priorities and other issue types', () => {
    for (const i of [issue({ type: 'Bug', priority: 'Critical' }), open({ type: 'Bug', priority: 'High' }), open({ priority: 'Critical' })]) {
      expect(run({ issues: [i] })).toMatchObject({ verdict: 'Go', gates: [] });
    }
  });
});

describe('whole releases', () => {
  // PR facts match the nimbus-checkout demo repo. Issue statuses and types are assumed.
  const demoPr = (n: number, over: Partial<PullRequest> = {}) => pr({ number: `${n}`, url: `https://x/pull/${n}`, ...over });
  const noCode = dev({ hasCode: false, pullRequests: [], latestBuild: 'unknown' });
  const demo: [number, DevContext, Partial<ReleaseIssue>?][] = [
    [5, dev({ pullRequests: [demoPr(1, { state: 'open', approvals: 0 })] })],
    [6, dev({ pullRequests: [demoPr(2)] })],
    [7, dev({ pullRequests: [demoPr(3)] })],
    [8, dev({ pullRequests: [demoPr(4, { approvals: 0 })] })],
    [9, noCode],
    [10, dev({ pullRequests: [demoPr(5, { approvals: 0 })], latestBuild: 'failed' })],
    [11, dev({ pullRequests: [demoPr(6, { filesChanged: 36 })] })],
    [12, dev({ pullRequests: [demoPr(7)] })],
    [13, dev({ pullRequests: [demoPr(8)] })],
    [14, noCode],
    [15, dev({ pullRequests: [demoPr(9, { state: 'draft', approvals: 0 })] }), open()],
    [19, dev({ pullRequests: [demoPr(10, { state: 'open', approvals: 0 })], latestBuild: 'failed' }), open({ type: 'Bug', priority: 'Critical' })],
  ];
  const release = (rows: typeof demo) => ({
    issues: rows.map(([n, , over]) => issue({ ...over, key: `READY-${n}` })),
    dev: Object.fromEntries(rows.map(([n, d]) => [`READY-${n}`, d])),
  });

  it('puts a release like READY v2.4 clearly in No-go', () => {
    const r = run({ ...release(demo), hasReleaseDocs: false });
    expect(r.findings.map((f) => `${f.id} ${f.issueKey}`)).toEqual([
      'open-blocker-bug READY-19', 'done-pr-unmerged READY-5', 'failing-build READY-10', 'failing-build READY-19',
      'merged-no-approvals READY-8', 'merged-no-approvals READY-10', 'no-linked-code READY-9', 'no-linked-code READY-14',
      'no-release-docs null',
    ]);
    expect(r).toMatchObject({ score: 6, verdict: 'No-go', gates: [{ issueKeys: ['READY-19'] }] });
  });

  it('is still No-go on score alone, without the gated bug', () => {
    const r = run({ ...release(demo.filter(([n]) => n !== 19)), hasReleaseDocs: false });
    expect(r).toMatchObject({ score: 41, verdict: 'No-go', gates: [] });
  });

  it('puts a clean release in Go, even with small blemishes', () => {
    const clean = demo.filter(([n]) => [6, 7, 12, 13].includes(n));
    expect(run(release(clean))).toMatchObject({ score: 100, verdict: 'Go' });
    expect(run({ ...release([...clean, demo[4], demo[6]]), hasReleaseDocs: false })).toMatchObject({ score: 92, verdict: 'Go' });
  });
});
