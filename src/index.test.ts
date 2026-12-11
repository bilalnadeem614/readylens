import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requestJira, requestTeamworkGraph } = vi.hoisted(() => ({ requestJira: vi.fn(), requestTeamworkGraph: vi.fn() }));
vi.mock('@forge/api', async (original) => ({
  ...(await original<typeof import('@forge/api')>()),
  default: { asUser: () => ({ requestJira, requestTeamworkGraph }) },
  getAppContext: () => ({ environmentType: 'PRODUCTION' }),
}));

import { clearDevCache } from './dev';
import { computeConfidence, getDevContext, getReleaseIssues } from './index';

const raw = (key: string, category = 'done', type = 'Story', priority = 'Medium', assignee: { displayName: string; accountId: string } | null = null) => ({
  id: key.split('-')[1],
  key,
  fields: { summary: key, status: { name: category, statusCategory: { key: category } }, issuetype: { name: type }, priority: { name: priority }, assignee, updated: '' },
});

let pages: Record<string, unknown>;
let relatedWork: { status: number; body: unknown };
let paths: string[];
let signals: Record<string, string[] | undefined>; // JQL fragment to matching keys; undefined = HTTP 400
let graph: Record<string, unknown[]>; // issue ID to linked artifacts

const input = { projectKey: 'READY', versionName: 'v2.4' };
const context = { principal: { accountId: 'user-1' }, installContext: 'ari:cloud:jira::site/cloud-1' };
const graphReply = (body: unknown, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
// A null item becomes a null edge, as in the live API.
const connection = (items: unknown[], endCursor: string | null = null) => ({ edges: items.map((node) => node && { node }), pageInfo: { hasNextPage: endCursor !== null, endCursor } });
const isPr = (n: unknown) => (n as { __typename?: string } | null)?.__typename === 'ExternalPullRequest';
const graphPage = (items: unknown[], endCursor: string | null = null) =>
  graphReply({ data: { prs: connection(items.filter(isPr)), artifacts: connection(items, endCursor) } });
const nullNode = (field: string, i: number) => ({ message: 'null node', path: [field, 'edges', i, 'node'], extensions: { classification: 'NullValueInNonNullableField' } });
const graphPr = (n: number, status: string, ...approvals: string[]) => ({
  __typename: 'ExternalPullRequest', displayId: `#${n}`, title: `PR ${n}`, url: `https://github.com/o/r/pull/${n}`, status,
  reviewers: approvals.map((approvalStatus) => ({ approvalStatus })),
});
const graphBuild = (buildNumber: number, state: string, pipelineId = 'ci') => ({ __typename: 'ExternalBuild', buildNumber, state, pipelineId, url: `https://ci/${buildNumber}` });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  paths = [];
  clearDevCache();
  signals = { 'development[pullrequests].all': [], 'development[pullrequests].open': [], '"failed"': [], '"successful"': [] };
  graph = {};
  requestTeamworkGraph.mockReset();
  requestTeamworkGraph.mockImplementation(async (_query: string, { id }: { id: string }) => graphPage(graph[id.split('/')[1]] ?? []));
  pages = { first: { issues: [raw('READY-1')] } };
  relatedWork = { status: 200, body: [{ category: 'Communication', title: 'Plan', url: 'https://x/wiki/1' }] };
  requestJira.mockImplementation(async ({ value }: { value: string }) => {
    paths.push(value);
    const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => '' });
    if (value.includes('/relatedwork')) return reply(relatedWork.status, relatedWork.body);
    if (value.endsWith('/serverInfo')) return reply(200, { baseUrl: 'https://x' });
    if (value.includes('/project/READY/versions')) return reply(200, [{ id: '10', name: 'v2.4', projectId: 7 }, { id: '9', name: 'v2.3', projectId: 7 }]);
    if (value.includes('/search/jql')) {
      const jql = new URLSearchParams(value.split('?')[1]).get('jql')!;
      const signal = Object.keys(signals).find((k) => jql.includes(k));
      if (signal) return signals[signal] ? reply(200, { issues: signals[signal].map((key) => ({ key })) }) : reply(400, {});
    }
    if (value.includes('/search/jql')) return reply(200, pages[new URLSearchParams(value.split('?')[1]).get('nextPageToken') ?? 'first']);
    return reply(404, {});
  });
});

it('follows nextPageToken and returns issues from every page', async () => {
  pages = { first: { issues: [raw('READY-1')], nextPageToken: 'a+b=' }, 'a+b=': { issues: [raw('READY-2', 'indeterminate')] } };
  expect(await getReleaseIssues({ projectKey: 'ready', versionName: 'V2.4' })).toMatchObject({
    projectKey: 'READY', issueCount: 2,
    issues: [{ key: 'READY-1', link: 'https://x/browse/READY-1' }, { key: 'READY-2', statusCategory: 'In Progress' }],
  });
  const search = paths.find((p) => p.includes('/search/jql'))!;
  expect(new URLSearchParams(search.split('?')[1]).get('jql')).toBe('project = 7 AND fixVersion = 10 ORDER BY key ASC');
});

it('returns clear errors for an unknown version, unknown project and bad key', async () => {
  expect(await getReleaseIssues({ projectKey: 'READY', versionName: 'v9' })).toEqual({
    error: { code: 'VERSION_NOT_FOUND', message: 'Version "v9" does not exist in project READY. Available versions: v2.4, v2.3.' },
  });
  expect(await getReleaseIssues({ projectKey: 'NOPE', versionName: 'v1' })).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
  expect(await getReleaseIssues({ projectKey: '../x', versionName: 'v1' })).toMatchObject({ error: { code: 'INVALID_PROJECT_KEY' } });
});

it("links every assignee to their own account, not the caller's", async () => {
  pages = { first: { issues: [
    raw('READY-1', 'new', 'Bug', 'Critical', { displayName: 'Sam Lee', accountId: '712020:sam' }),
    raw('READY-2', 'new', 'Bug', 'Highest', { displayName: 'Alex Kim', accountId: '712020:alex' }),
  ] } };
  const r = await computeConfidence(input, context); // context.principal is user-1
  expect('chase' in r && r.chase).toEqual([
    { assignee: { name: 'Sam Lee', accountId: '712020:sam', link: 'https://x/jira/people/712020%3Asam' }, issueKeys: ['READY-1'], points: 20, line: 'Sam Lee: [READY-1](https://x/browse/READY-1)' },
    { assignee: { name: 'Alex Kim', accountId: '712020:alex', link: 'https://x/jira/people/712020%3Aalex' }, issueKeys: ['READY-2'], points: 20, line: 'Alex Kim: [READY-2](https://x/browse/READY-2)' },
  ]);
  expect(JSON.stringify(r)).not.toContain('user-1');
});

it('scores a release and lists skipped checks', async () => {
  pages = { first: { issues: [raw('READY-1'), raw('READY-2', 'new', 'Bug', 'Critical')] } };
  const r = await computeConfidence({ projectKey: 'READY', versionName: 'v2.4' });
  expect(r).toMatchObject({ score: 80, verdict: 'No-go', gates: [{ issueKeys: ['READY-2'] }], findings: [{ id: 'open-blocker-bug', issueKey: 'READY-2' }] });
  expect('notEvaluated' in r && r.notEvaluated).toHaveLength(5); // 4 dev rules + no release date
});

it('still scores when related work cannot be read', async () => {
  relatedWork = { status: 500, body: {} };
  const r = await computeConfidence({ projectKey: 'READY', versionName: 'v2.4' });
  expect('notEvaluated' in r && r.notEvaluated.map((n) => n.id)).toContain('no-release-docs');
});

it('refuses to score an empty release', async () => {
  pages = { first: { issues: [] } };
  expect(await computeConfidence({ projectKey: 'READY', versionName: 'v2.4' })).toMatchObject({ error: { code: 'EMPTY_RELEASE' } });
});

it('lets Forge auth errors through, so the consent prompt can appear', async () => {
  requestJira.mockRejectedValue(new Error('NEEDS_AUTHENTICATION_ERR'));
  await expect(computeConfidence({ projectKey: 'READY', versionName: 'v2.4' })).rejects.toThrow('NEEDS_AUTHENTICATION_ERR');
});

const devOf = async (...keys: string[]) => {
  pages = { first: { issues: keys.map((k) => raw(k)) } };
  const r = await getDevContext(input, context);
  if ('error' in r) throw new Error(r.error.message);
  return r.issues.map((i) => i.dev);
};

it('reads PRs, approvals and the latest build from Teamwork Graph', async () => {
  graph = {
    1: [graphPr(1, 'OPEN'), graphBuild(7, 'FAILED'), graphBuild(8, 'SUCCESSFUL')],
    2: [graphPr(2, 'MERGED', 'APPROVED', 'UNAPPROVED'), graphBuild(9, 'successful'), graphBuild(3, 'failed', 'lint')],
  };
  expect(await devOf('READY-1', 'READY-2', 'READY-3')).toMatchObject([
    { source: 'teamwork-graph', hasOpenPr: true, latestBuild: 'passed', pullRequests: [{ number: '1', state: 'open', approvals: 0 }] },
    { source: 'teamwork-graph', hasOpenPr: false, latestBuild: 'failed', pullRequests: [{ number: '2', state: 'merged', approvals: 1 }] },
    { source: 'teamwork-graph', hasCode: false },
  ]);
  expect(requestTeamworkGraph.mock.calls[0][1]).toEqual({ id: 'ari:cloud:jira:cloud-1:issue/1', after: null, firstPage: true });
  expect(requestTeamworkGraph.mock.calls[0][2]).toMatch(/^[a-z]{3,}_[a-zA-Z]{4,}$/);
});

it('follows Teamwork Graph pages, even short ones', async () => {
  requestTeamworkGraph.mockImplementation(async (_q: string, { after }: { after: string | null }) =>
    after ? graphPage([graphPr(1, 'MERGED', 'APPROVED')]) : graphPage([], 'next'),
  );
  expect(await devOf('READY-1')).toMatchObject([{ pullRequests: [{ number: '1', approvals: 1 }] }]);
});

it('keeps readable PRs when other linked items come back as null', async () => {
  requestTeamworkGraph.mockResolvedValue(graphReply({
    errors: [nullNode('artifacts', 0), nullNode('artifacts', 1)],
    data: { prs: connection([graphPr(4, 'MERGED')]), artifacts: connection([null, null, graphBuild(1, 'successful')]) },
  }));
  // One build may be hidden, so Jira's newer "failed" wins over the readable "successful".
  signals['development[pullrequests].all'] = ['READY-1'];
  signals['"failed"'] = ['READY-1'];
  expect(await devOf('READY-1')).toMatchObject([
    { source: 'teamwork-graph', prDetailsKnown: true, hasOpenPr: false, latestBuild: 'failed', buildUrl: null, pullRequests: [{ number: '4', approvals: 0 }] },
  ]);
});

it('keeps PRs when only the mixed query fails', async () => {
  requestTeamworkGraph.mockResolvedValue(graphReply({
    errors: [{ message: 'DataFetchingException', path: ['artifacts'] }], data: { prs: connection([graphPr(1, 'OPEN')]), artifacts: null },
  }));
  expect(await devOf('READY-1')).toMatchObject([{ source: 'teamwork-graph', hasOpenPr: true, pullRequests: [{ number: '1' }] }]);
});

it('does not call PR data complete when a PR is hidden', async () => {
  requestTeamworkGraph.mockResolvedValue(graphReply({
    errors: [nullNode('prs', 0)], data: { prs: connection([null, graphPr(2, 'MERGED', 'APPROVED')]), artifacts: connection([null]) },
  }));
  signals['development[pullrequests].open'] = ['READY-1'];
  expect(await devOf('READY-1')).toMatchObject([{ prDetailsKnown: false, hasOpenPr: true }]);
});

it('falls back to Jira when every node is null', async () => {
  requestTeamworkGraph.mockResolvedValue(graphReply({
    errors: [nullNode('prs', 0), nullNode('artifacts', 0)], data: { prs: connection([null]), artifacts: connection([null]) },
  }));
  signals['development[pullrequests].all'] = ['READY-1'];
  expect(await devOf('READY-1')).toMatchObject([{ source: 'jira-dev-jql', hasCode: true, prDetailsKnown: false, pullRequests: [] }]);
});

it('falls back to Jira when Teamwork Graph fails with HTTP 200', async () => {
  requestTeamworkGraph.mockResolvedValue(graphReply({ data: null, errors: [{ message: 'DataFetchingException' }] }));
  signals = { 'development[pullrequests].all': ['READY-1'], 'development[pullrequests].open': ['READY-1'], '"failed"': ['READY-1'], '"successful"': [] };
  expect(await devOf('READY-1', 'READY-2')).toMatchObject([
    { source: 'jira-dev-jql', hasCode: true, prDetailsKnown: false, hasOpenPr: true, latestBuild: 'failed' },
    { source: 'jira-dev-jql', hasCode: false },
  ]);
});

it('does not read an empty Teamwork Graph answer as "no code" when Jira knows better', async () => {
  graph = { 1: [graphPr(1, 'MERGED', 'APPROVED')] };
  signals['development[pullrequests].all'] = ['READY-1', 'READY-2'];
  expect(await devOf('READY-1', 'READY-2')).toMatchObject([{ source: 'teamwork-graph' }, { source: 'jira-dev-jql', hasCode: true }]);
});

it('leaves issues unknown when no source returns anything', async () => {
  expect(await devOf('READY-1', 'READY-2')).toEqual([null, null]);
  signals = { 'development[pullrequests].all': undefined, 'development[pullrequests].open': undefined, '"failed"': undefined, '"successful"': undefined };
  expect(await devOf('READY-1')).toEqual([null]);
});

it('retries a rate limit', async () => {
  requestTeamworkGraph.mockResolvedValueOnce(graphReply({ errors: [{ message: 'RATE_LIMIT_EXCEEDED' }] }));
  graph = { 1: [graphPr(1, 'OPEN')] };
  expect(await devOf('READY-1')).toMatchObject([{ source: 'teamwork-graph', hasCode: true }]);
});

it('caches per user, never across users', async () => {
  graph = { 1: [graphPr(1, 'OPEN')] };
  await getDevContext(input, context);
  await getDevContext(input, context);
  expect(requestTeamworkGraph).toHaveBeenCalledTimes(1);
  await getDevContext(input, { ...context, principal: { accountId: 'user-2' } });
  expect(requestTeamworkGraph).toHaveBeenCalledTimes(2);
});

it('skips the cache when asked for fresh data', async () => {
  graph = { 1: [graphPr(1, 'OPEN')] };
  const { assess } = await import('./index');
  await assess('READY', 'v2.4', { accountId: 'user-1', cloudId: 'cloud-1' });
  await assess('READY', 'v2.4', { accountId: 'user-1', cloudId: 'cloud-1', fresh: true });
  expect(requestTeamworkGraph).toHaveBeenCalledTimes(2);
});

it('stops calling Teamwork Graph for the rest of the run once it reports an outage', async () => {
  pages = { first: { issues: Array.from({ length: 18 }, (_, i) => raw(`READY-${i + 1}`)) } };
  requestTeamworkGraph.mockImplementation(async () => graphReply({ errors: [{ message: 'Permission checks are temporarily unavailable. Please retry after a short delay.' }] }));
  const r = await getDevContext(input, context);
  // 6 workers, 3 attempts each, then the rest fall back to Jira without calling.
  expect(requestTeamworkGraph.mock.calls.length).toBeLessThanOrEqual(18);
  expect('issues' in r && r.issues.some((i) => i.dev?.source === 'teamwork-graph')).toBe(false);
}, 15_000);

it('cites the PR in compute-confidence findings', async () => {
  graph = { 1: [graphPr(1, 'OPEN'), graphBuild(1, 'SUCCESSFUL')] };
  expect(await computeConfidence(input, context)).toMatchObject({
    findings: [{ id: 'done-pr-unmerged', link: 'https://github.com/o/r/pull/1', pr: { number: '1', title: 'PR 1', repo: 'o/r', url: 'https://github.com/o/r/pull/1' }, build: 'passed' }],
    notEvaluated: [{ id: 'not-started-near-release' }],
  });
});

it('lets a Teamwork Graph consent error through', async () => {
  requestTeamworkGraph.mockRejectedValue(Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' }));
  await expect(computeConfidence(input, context)).rejects.toThrow('Authentication Required');
});

describe('every URL in the output comes from the sources', () => {
  // Real-looking data: two repos, a PR with no URL, and people.
  const sources = () => {
    pages = { first: { issues: [
      raw('READY-5', 'done', 'Story', 'Medium', { displayName: 'Sam Lee', accountId: '712020:sam' }),
      raw('READY-8', 'done', 'Story', 'Medium', { displayName: 'Alex Kim', accountId: '712020:alex' }),
      raw('READY-9', 'done', 'Story', 'Medium', null),
      raw('READY-19', 'indeterminate', 'Bug', 'Critical', null),
    ] } };
    graph = {
      5: [{ ...graphPr(1, 'OPEN'), url: 'https://github.com/bilalnadeem614/nimbus-checkout/pull/1' }, graphBuild(1, 'SUCCESSFUL')],
      8: [{ ...graphPr(4, 'MERGED'), url: 'https://github.com/bilalnadeem614/nimbus-checkout/pull/4' }, graphBuild(2, 'SUCCESSFUL')],
      19: [{ ...graphPr(10, 'OPEN'), url: null }, graphBuild(3, 'FAILED')],
    };
    signals['development[pullrequests].all'] = ['READY-5', 'READY-8', 'READY-19'];
    relatedWork = { status: 200, body: [] };
  };
  // Jira links are built from Jira's own base URL. Everything else must appear verbatim in a Teamwork Graph reply.
  const fromSources = (url: string) =>
    url.startsWith('https://x/') || JSON.stringify(Object.values(graph)).includes(`"${url}"`);
  const urls = (value: unknown): string[] => JSON.stringify(value).match(/https?:\/\/[^"\s)]+/g) ?? [];

  it.each([
    ['compute-confidence', () => computeConfidence(input, context)],
    ['get-dev-context', () => getDevContext(input, context)],
  ])('%s', async (_name, call) => {
    sources();
    const out = await call();
    expect(urls(out).length).toBeGreaterThan(5);
    expect(urls(out).filter((u) => !fromSources(u))).toEqual([]);
    expect(JSON.stringify(out)).toContain('bilalnadeem614/nimbus-checkout');
    expect(JSON.stringify(out)).not.toContain('/pull/10'); // The PR whose URL Teamwork Graph didn't give.
  });
});
