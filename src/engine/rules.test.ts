import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, evaluateRelease, scoreFindings, verdictFor } from './rules';
import type { DevContext, EngineInput, Finding, PullRequest, ReleaseIssue, RuleId } from './types';

const issue = (over: Partial<ReleaseIssue> = {}): ReleaseIssue => ({
  id: '1', key: 'READY-1', summary: 'Sample', status: 'Done', statusCategory: 'Done', type: 'Story',
  priority: 'Medium', assignee: null, updated: '', link: 'https://x/browse/READY-1', ...over,
});
const open = (over: Partial<ReleaseIssue> = {}) => issue({ status: 'In Progress', statusCategory: 'In Progress', ...over });
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  number: '1', title: 'PR', url: 'https://x/pr/1', repo: 'o/r', state: 'merged', approvals: 1, filesChanged: 5, ...over,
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
  expect(run()).toEqual({ score: 100, verdict: 'Go', gates: [], findings: [], notEvaluated: [], chase: [], risks: [], pathToGo: [] });
});

describe('rules', () => {
  it('done-pr-unmerged', () => {
    expect(ids({ dev: withPrs(pr({ state: 'open' })) })).toEqual(['done-pr-unmerged']);
    expect(ids({ dev: withPrs(pr({ state: 'draft' })) })).toEqual(['done-pr-unmerged']);
    expect(ids({ dev: withPrs(pr({ state: 'declined' })) })).toEqual([]);
    expect(run({ dev: withPrs(pr({ state: 'open' })) }).findings[0]).toMatchObject({
      detail: 'Done, but PR #1 is still open (build passing)',
      link: 'https://x/pr/1', pr: { number: '1', title: 'PR', url: 'https://x/pr/1', repo: 'o/r', state: 'open' }, build: 'passed',
    });
    // Jira only says that an open PR exists, not which one.
    expect(ids({ dev: { 'READY-1': dev({ pullRequests: [], prDetailsKnown: false, hasOpenPr: true }) } })).toEqual(['done-pr-unmerged']);
    expect(ids({ issues: [open()], dev: withPrs(pr({ state: 'open' })) })).toEqual([]);
  });

  it('links to the issue, not a made-up PR URL, when the source gave none', () => {
    const f = run({ dev: withPrs(pr({ state: 'open', url: null, repo: null })) }).findings[0];
    expect(f).toMatchObject({ link: 'https://x/browse/READY-1', pr: { url: null, repo: null } });
  });

  it('failing-build, only when the latest build failed', () => {
    const r = run({ dev: { 'READY-1': dev({ latestBuild: 'failed' }) } });
    expect(r.findings).toMatchObject([{ id: 'failing-build', detail: 'build failing on PR #1', link: 'https://x/pr/1' }]);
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

  it('no-linked-code, only for Done stories, bugs and tasks', () => {
    const none = { 'READY-1': dev({ hasCode: false, pullRequests: [], latestBuild: 'unknown' }) };
    for (const type of ['Story', 'Bug', 'Task']) expect(ids({ issues: [issue({ type })], dev: none })).toEqual(['no-linked-code']);
    expect(ids({ issues: [issue({ type: 'Epic' })], dev: none })).toEqual([]);
    expect(ids({ issues: [open()], dev: none })).toEqual([]);
    expect(ids({ issues: [open({ status: 'To Do', statusCategory: 'To Do' })], dev: none })).toEqual([]);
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

  it('does not list Done-only rules as skipped for unfinished issues', () => {
    expect(skippedIds({ issues: [open()], dev: {} })).toEqual(['failing-build', 'merged-no-approvals']);
  });

  it('names the issues when only some lack dev data', () => {
    const r = run({ issues: [issue(), issue({ key: 'READY-2' })] });
    expect(r.notEvaluated).toHaveLength(4);
    expect(r.notEvaluated[0]).toMatchObject({ issueKeys: ['READY-2'], summary: 'Unmerged PRs on Done issues: no development data available (1 issue)' });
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

describe('one line per check that was not evaluated', () => {
  it('groups ten issues into a single approvals line', () => {
    const keys = Array.from({ length: 10 }, (_, i) => `READY-${i + 1}`);
    const r = run({
      issues: keys.map((key) => issue({ key })),
      dev: Object.fromEntries(keys.map((k) => [k, dev({ pullRequests: [], prDetailsKnown: false, hasOpenPr: false })])),
    });
    expect(r.notEvaluated).toEqual([{
      id: 'merged-no-approvals', title: 'PR merged without approval', reason: 'not available from Teamwork Graph',
      summary: 'PR approvals: not available from Teamwork Graph (10 issues with PRs)', issueKeys: keys,
    }]);
  });

  it('merges different reasons for the same check', () => {
    const r = run({
      issues: [issue(), issue({ key: 'READY-2' })],
      dev: { 'READY-1': dev({ latestBuild: 'pending' }), 'READY-2': dev({ latestBuild: 'unknown', pullRequests: [pr({ url: 'https://x/pr/2' })] }) },
    });
    expect(r.notEvaluated.map((n) => n.summary)).toEqual(['Build status: latest build still running; no build result in Jira or Teamwork Graph (2 issues)']);
  });

  it('writes version-level lines without a count', () => {
    expect(run({ version: releaseOn(null), hasReleaseDocs: null }).notEvaluated.map((n) => n.summary)).toEqual([
      'Unfinished work near the release date: the version has no release date',
      "Release notes: the version's related work could not be read",
    ]);
  });
});

describe('who to chase', () => {
  const person = (name: string, accountId: string) => ({ name, accountId, link: `https://x/jira/people/${accountId}` });
  const alex = person('Alex Kim', 'acc-alex');
  const sam = person('Sam Lee', 'acc-sam');

  it("links each person to their own account, grouped by account and ranked by points", () => {
    const r = run({
      issues: [
        open({ key: 'READY-1', type: 'Bug', priority: 'Critical', assignee: sam }),
        open({ key: 'READY-2', type: 'Bug', priority: 'Highest', assignee: alex }),
        open({ key: 'READY-3', type: 'Bug', priority: 'Blocker', assignee: sam }),
        open({ key: 'READY-4', type: 'Bug', priority: 'Critical', assignee: null }),
        open({ key: 'READY-5', assignee: person('Alex Kim', 'acc-other-alex') }), // same name, different person
      ],
      dev: {},
      hasReleaseDocs: false,
    });
    expect(r.chase).toEqual([
      { assignee: sam, issueKeys: ['READY-1', 'READY-3'], points: 40, line: 'Sam Lee: [READY-1](https://x/browse/READY-1), [READY-3](https://x/browse/READY-1)' },
      { assignee: alex, issueKeys: ['READY-2'], points: 20, line: 'Alex Kim: [READY-2](https://x/browse/READY-1)' },
      { assignee: null, issueKeys: ['READY-4'], points: 20, line: 'Unassigned: [READY-4](https://x/browse/READY-1) (needs an owner)' },
    ]);
    expect(new Set(r.chase.map((c) => c.assignee?.link)).size).toBe(3);
  });

  it('lists an issue once, however many findings it has', () => {
    const r = run({ issues: [open({ type: 'Bug', priority: 'Critical', assignee: sam })], version: releaseOn('2026-12-11') });
    expect(r.findings).toHaveLength(2);
    expect(r.chase).toMatchObject([{ assignee: sam, issueKeys: ['READY-1'], points: 28 }]);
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

  it('flattens out below 50 instead of hitting 0, without moving a verdict', () => {
    // Split over rule types, so the cap per rule doesn't interfere.
    const types = Object.keys(CONFIG.rules) as RuleId[];
    const scoreOf = (total: number) => scoreFindings(types.map((id, i) => f(id, Math.max(0, Math.min(40, total - i * 40)))));
    for (let total = 0; total <= 320; total++) {
      expect(verdictFor(scoreOf(total))).toBe(verdictFor(Math.max(0, 100 - total)));
      if (total > 0) expect(scoreOf(total)).toBeLessThanOrEqual(scoreOf(total - 1));
    }
    expect([50, 51, 75, 114, 154, 320].map(scoreOf)).toEqual([50, 49, 33, 21, 16, 7]);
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
    expect(r).toMatchObject({ score: 26, verdict: 'No-go', gates: [{ issueKeys: ['READY-19'] }] });
  });

  it('is still No-go on score alone, without the gated bug', () => {
    const r = run({ ...release(demo.filter(([n]) => n !== 19)), hasReleaseDocs: false });
    expect(r).toMatchObject({ score: 42, verdict: 'No-go', gates: [] });
  });

  it('gives one plain line per issue, most severe first, with PR links only from the source', () => {
    const r = run({ ...release(demo), hasReleaseDocs: false, version: releaseOn('2026-12-15'), now: new Date('2026-12-13T10:00:00Z') });
    expect(r.risks.map((x) => [x.issueKey, x.severity, x.points, x.text])).toEqual([
      ['READY-19', 'high', 43, 'Critical bug, still In Progress; build failing on PR #10; release date is in 2 days'],
      ['READY-10', 'high', 23, 'PR #5 merged without review; build failing'],
      ['READY-5', 'high', 15, 'Done, but PR #1 is still open (build passing)'],
      ['READY-8', 'medium', 8, 'PR #4 merged without review'],
      ['READY-15', 'medium', 8, 'Still In Progress, release date is in 2 days'],
      ['READY-9', 'medium', 5, 'Done, but no linked code'],
      ['READY-14', 'medium', 5, 'Done, but no linked code'],
      [null, 'low', 3, 'No release notes or docs page linked to v2.4'],
    ]);
    expect(r.risks[0]).toMatchObject({ link: 'https://x/browse/READY-1', prs: [{ number: '10', url: 'https://x/pull/10' }] });
    expect(r.risks[0].line).toBe('[READY-19](https://x/browse/READY-1): Critical bug, still In Progress; build failing on PR #10; release date is in 2 days · [PR #10](https://x/pull/10)');
    expect(r.risks.at(-1)?.line).toBe('Release: No release notes or docs page linked to v2.4'); // the fixture version has no link
    expect(r.risks.at(-1)).toMatchObject({ link: '', prs: [] }); // the version's own link
    for (const risk of r.risks) expect(risk.text).not.toMatch(/\b(\w+) \1\b|PR #(\d+).*PR #\2/i);
  });

  it('plans the path to Go: the gate first, then the fixes that recover the most', () => {
    const r = run({ ...release(demo), hasReleaseDocs: false });
    expect(r.pathToGo).toEqual([
      { issueKeys: ['READY-19'], fix: 'READY-19: fix and close the critical bug', scoreAfter: 42, verdictAfter: 'No-go' },
      { issueKeys: ['READY-10'], fix: 'READY-10: get the build passing; get PR #5 reviewed', scoreAfter: 64, verdictAfter: 'Caution' },
      { issueKeys: ['READY-5'], fix: 'READY-5: merge PR #1, or reopen the issue', scoreAfter: 79, verdictAfter: 'Caution' },
      { issueKeys: ['READY-8'], fix: 'READY-8: get PR #4 reviewed', scoreAfter: 87, verdictAfter: 'Go' },
    ]);
  });

  const late = (n: number, status: string, category: ReleaseIssue['statusCategory']) =>
    [n, dev({ hasCode: false, pullRequests: [], latestBuild: 'unknown' }), open({ status, statusCategory: category })] as (typeof demo)[number];
  const lateWork = [late(15, 'In Progress', 'In Progress'), late(16, 'To Do', 'To Do'), late(17, 'To Do', 'To Do'), late(20, 'To Do', 'To Do')];
  const steps = (r: ReturnType<typeof run>) => r.pathToGo.map((s) => `${s.fix} → ${s.scoreAfter} (${s.verdictAfter})`);

  it('moves unfinished work to the next version as one step, as soon as that is the biggest win', () => {
    const rows = [...demo.filter(([n]) => n !== 19 && n !== 15), ...lateWork];
    const input = { ...release(rows), hasReleaseDocs: false, version: releaseOn('2026-12-11') };
    expect(steps(run({ ...input, laterVersion: 'v2.5' }))).toEqual([
      'Move unfinished work to v2.5: READY-15, READY-16, READY-17, READY-20 → 42 (No-go)',
      'READY-10: get the build passing; get PR #5 reviewed → 64 (Caution)',
      'READY-5: merge PR #1, or reopen the issue → 79 (Caution)',
      'READY-8: get PR #4 reviewed → 87 (Go)',
    ]);
    // Without a later version, it still suggests moving the work out.
    expect(run(input).pathToGo[0].fix).toBe('Move unfinished work to a later release: READY-15, READY-16, READY-17, READY-20');
  });

  it('keeps the critical-bug step first, then the move step when it recovers the most', () => {
    const rows = [...demo.filter(([n]) => n !== 15), ...lateWork];
    const r = run({ ...release(rows), hasReleaseDocs: false, version: releaseOn('2026-12-11'), laterVersion: 'v2.5' });
    expect(r.pathToGo[0]).toMatchObject({ issueKeys: ['READY-19'], verdictAfter: 'No-go' });
    expect(r.pathToGo[1].fix).toBe('Move unfinished work to v2.5: READY-15, READY-16, READY-17, READY-20');
    expect(r.pathToGo[1].issueKeys).not.toContain('READY-19');
    expect(r.pathToGo.at(-1)!.verdictAfter).toBe('Go');
  });

  it('keeps unfinished critical bugs in the gate step, not the move step', () => {
    const r = run({ ...release(demo), hasReleaseDocs: false, version: releaseOn('2026-12-11'), laterVersion: 'v2.5' });
    expect(r.pathToGo[0].issueKeys).toEqual(['READY-19']);
    expect(r.pathToGo.at(-1)!.issueKeys).not.toContain('READY-19');
  });

  it('has no path when the release is already Go', () => {
    expect(run({ ...release(demo.filter(([n]) => [6, 7].includes(n))), hasReleaseDocs: false }).pathToGo).toEqual([]);
  });

  it('puts a clean release in Go, even with small blemishes', () => {
    const clean = demo.filter(([n]) => [6, 7, 12, 13].includes(n));
    expect(run(release(clean))).toMatchObject({ score: 100, verdict: 'Go' });
    expect(run({ ...release([...clean, demo[4], demo[6]]), hasReleaseDocs: false })).toMatchObject({ score: 92, verdict: 'Go' });
  });
});

describe('summary for MCP clients', async () => {
  const { buildSummary } = await import('./summary');
  const { nextVersion } = await import('../jira');

  it('caps risks at 7 and path at 3, and marks a partly checked release as provisional', () => {
    const issues = Array.from({ length: 9 }, (_, i) => issue({ key: `READY-${i + 1}`, link: `https://x/browse/READY-${i + 1}` }));
    const r = run({ issues, dev: Object.fromEntries(issues.map((i) => [i.key, dev({ hasCode: false, latestBuild: 'unknown' })])), hasReleaseDocs: null });
    const text = buildSummary(r, { name: 'v2.4', releaseDate: null, released: false, link: '' });
    expect(text.split('\n')[0]).toBe(`${r.verdict === 'Go' ? '🟢 Go' : r.verdict === 'Caution' ? '🟡 Caution' : '🔴 No-go'} · ${r.score}/100 · v2.4 (no release date) · provisional: some checks were skipped`);
    expect(text).toContain('- and 2 more');
    expect(text.match(/^- \[READY-/gm)).toHaveLength(7);
    expect(text).not.toContain('**Gates**');
  });

  it('says so when no risks were found', () => {
    expect(buildSummary(run(), { name: 'v2.4', releaseDate: '2026-12-31', released: false, link: '' })).toBe(
      '🟢 Go · 100/100 · v2.4 (release date 2026-12-31)\n\n**Top risks**\n- The checks that ran found no risks.',
    );
  });

  it('picks the next release date still ahead, else the first version', () => {
    const v = (name: string, releaseDate: string | null) => ({ name, releaseDate });
    const now = new Date('2026-12-11T12:00:00Z');
    expect(nextVersion([v('a', '2026-10-01'), v('b', '2026-12-11'), v('c', null)], now)?.name).toBe('b');
    expect(nextVersion([v('a', '2026-10-01'), v('c', null)], now)?.name).toBe('a');
    expect(nextVersion([], now)).toBeUndefined();
  });
});

describe('the version to move unfinished work to', async () => {
  const { laterVersionOf } = await import('../jira');
  const v = (id: string, name: string, releaseDate?: string, o: { released?: boolean; archived?: boolean } = {}) => ({ id, name, projectId: 1, releaseDate, ...o });
  it('is the first unreleased version dated after this one', () => {
    const current = v('1', 'v2.4', '2026-12-15');
    const all = [current, v('2', 'v3.0', '2027-02-01'), v('3', 'v2.5', '2026-12-30'), v('4', 'v2.3', '2026-11-01'), v('5', 'v2.4.1', '2026-12-20', { released: true }), v('6', 'later')];
    expect(laterVersionOf(current, all)).toBe('v2.5');
    expect(laterVersionOf(current, [current])).toBeNull();
    expect(laterVersionOf(v('1', 'x'), all)).toBeNull();
  });
});
