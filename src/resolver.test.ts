import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requestJira, requestTeamworkGraph, requestConfluence } = vi.hoisted(() => ({
  requestJira: vi.fn(),
  requestTeamworkGraph: vi.fn(),
  requestConfluence: vi.fn(),
}));
vi.mock('@forge/api', async (original) => ({
  ...(await original<typeof import('@forge/api')>()),
  default: { asUser: () => ({ requestJira, requestTeamworkGraph, requestConfluence }) },
  getAppContext: () => ({ environmentType: 'PRODUCTION' }),
}));

import { clearDevCache } from './dev';
import { computeConfidence, publishReadinessReport } from './index';
import { pageFunctions } from './resolver';

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
const context = { accountId: 'user-1', installContext: 'ari:cloud:jira::site/cloud-1', extension: { project: { key: 'READY' } } };
const issue = (key: string, category: string, type: string, priority = 'Medium') => ({
  id: key.split('-')[1],
  key,
  fields: { summary: `Summary ${key}`, status: { name: category, statusCategory: { key: category } }, issuetype: { name: type }, priority: { name: priority }, assignee: null, updated: '' },
});

let versions: unknown[];
let existingPage: { id: string; version: { number: number } } | null;
let confluenceStatus: number;
let properties: Record<string, { id: string; value: string; version: { number: number } }>;
const pageCall = () => requestConfluence.mock.calls.filter(([p, i]) => i?.method !== 'GET' && !p.value.includes('/properties')).at(-1)!;
const propertyCalls = () => requestConfluence.mock.calls.filter(([p, i]) => i?.method !== 'GET' && p.value.includes('/properties')).map(([p, i]) => [i.method, p.value, JSON.parse(i.body)]);
let jiraPaths: string[];

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  clearDevCache();
  jiraPaths = [];
  versions = [
    { id: '1', name: 'v2.3', projectId: 7, released: true, releaseDate: '2026-11-01' },
    { id: '2', name: 'v3.0', projectId: 7, releaseDate: '2027-02-01' },
    { id: '3', name: 'v2.4', projectId: 7, releaseDate: '2026-12-15' },
    { id: '4', name: 'v2.2', projectId: 7, releaseDate: '2026-10-01' }, // overdue, still unreleased
    { id: '5', name: 'old', projectId: 7, archived: true },
    { id: '6', name: 'someday', projectId: 7 },
  ];
  existingPage = null;
  confluenceStatus = 200;
  properties = {};
  // Teamwork Graph down, as seen live: every call fails.
  requestTeamworkGraph.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ errors: [{ message: 'Permission checks are temporarily unavailable.' }] }) });
  requestJira.mockImplementation(async ({ value }: { value: string }) => {
    jiraPaths.push(value);
    if (value.endsWith('/serverInfo')) return reply(200, { baseUrl: 'https://x' });
    if (value.includes('/project/READY/versions')) return reply(200, versions);
    if (value.includes('/relatedwork')) return reply(200, []);
    if (value.includes('/search/jql')) {
      const jql = new URLSearchParams(value.split('?')[1]).get('jql')!;
      if (jql.includes('development') || jql.includes('buildState')) return reply(200, { issues: [] });
      return reply(200, { issues: [issue('READY-1', 'done', 'Story'), issue('READY-2', 'new', 'Bug', 'Critical')] });
    }
    return reply(404, {});
  });
  requestConfluence.mockImplementation(async ({ value }: { value: string }, init?: { method?: string; body?: string }) => {
    if (confluenceStatus !== 200) return reply(confluenceStatus, { message: 'nope' });
    if (value.startsWith('/wiki/api/v2/spaces')) return reply(200, { results: [{ id: '100', key: 'ENG', name: 'Engineering', type: 'global' }] });
    if (value.includes('/properties?')) {
      const key = new URLSearchParams(value.split('?')[1]).get('key')!;
      return reply(200, { results: properties[key] ? [properties[key]] : [] });
    }
    if (value.includes('/properties')) return reply(200, {});
    if (value.startsWith('/wiki/api/v2/pages?')) return reply(200, { results: existingPage ? [existingPage] : [], _links: { base: 'https://x/wiki' } });
    const body = JSON.parse(init?.body ?? '{}');
    return reply(200, { id: body.id ?? '900', version: { number: body.version?.number ?? 1 }, _links: { base: 'https://x/wiki', webui: `/spaces/ENG/pages/${body.id ?? '900'}` } });
  });
});

it('lists unreleased versions, next release date first, and defaults to the next one still ahead', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-11T12:00:00Z'), toFake: ['Date'] });
  const r = await pageFunctions.getVersions(undefined, context);
  vi.useRealTimers();
  expect(r).toEqual({
    projectKey: 'READY',
    versions: [
      { name: 'v2.2', releaseDate: '2026-10-01' },
      { name: 'v2.4', releaseDate: '2026-12-15' },
      { name: 'v3.0', releaseDate: '2027-02-01' },
      { name: 'someday', releaseDate: null },
    ],
    defaultVersion: 'v2.4',
  });
});

it('reports a project with no versions, or no permission, as data the page can show', async () => {
  versions = [];
  expect(await pageFunctions.getVersions(undefined, context)).toMatchObject({ versions: [], defaultVersion: null });
  requestJira.mockResolvedValue(reply(404, {}));
  expect(await pageFunctions.getVersions(undefined, context)).toEqual({
    error: { code: 'PROJECT_NOT_FOUND', message: "Project READY does not exist, or you don't have permission to view it." },
  });
  expect(await pageFunctions.getVersions(undefined, { ...context, extension: {} })).toMatchObject({ error: { code: 'MISSING_INPUT' } });
});

it('scores the release from the page, and says when Teamwork Graph gave nothing', async () => {
  const r = await pageFunctions.getReadiness({ versionName: 'v2.4' }, context);
  expect(r).toMatchObject({
    projectKey: 'READY',
    issueCount: 2,
    summaries: { 'READY-1': 'Summary READY-1' },
    teamworkGraphIssues: 0,
    result: { verdict: 'No-go', gates: [{ issueKeys: ['READY-2'] }] },
    notes: { features: [{ key: 'READY-1' }], notIncluded: [{ key: 'READY-2' }] },
  });
});

it('only uses the project the page is open in', async () => {
  await pageFunctions.getReadiness({ versionName: 'v2.4', projectKey: 'OTHER' } as never, context);
  expect(jiraPaths.some((p) => p.includes('OTHER'))).toBe(false);
});

it('creates the report page when none exists, and links to it from Confluence’s own response', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-11T12:00:00Z'), toFake: ['Date'] });
  const r = await pageFunctions.publishReport({ versionName: 'v2.4', spaceId: '100' }, context);
  vi.useRealTimers();
  expect(r).toEqual({ title: 'Release readiness: v2.4: 2026-12-11', url: 'https://x/wiki/spaces/ENG/pages/900', created: true, version: 1, previousVersion: null, note: null });
  const [path, init] = pageCall();
  expect([path.value, init.method]).toEqual(['/wiki/api/v2/pages', 'POST']);
  expect(propertyCalls()).toEqual([
    ['POST', '/wiki/api/v2/pages/900/properties', { key: 'content-appearance-published', value: 'full-width' }],
    ['POST', '/wiki/api/v2/pages/900/properties', { key: 'content-appearance-draft', value: 'full-width' }],
  ]);
  const body = JSON.parse(init.body);
  expect(body).toMatchObject({ spaceId: '100', status: 'current', title: 'Release readiness: v2.4: 2026-12-11', body: { representation: 'storage' } });
  expect(body.body.value).toContain('<strong>');
  const lookup = requestConfluence.mock.calls[0][0].value;
  expect(new URLSearchParams(lookup.split('?')[1]).get('title')).toBe('Release readiness: v2.4: 2026-12-11');
});

it('adds a new version to an existing page instead of making a duplicate', async () => {
  existingPage = { id: '555', version: { number: 3 } };
  properties = {
    'content-appearance-published': { id: 'p1', value: 'fixed-width', version: { number: 2 } },
    'content-appearance-draft': { id: 'p2', value: 'full-width', version: { number: 1 } },
  };
  const r = await pageFunctions.publishReport({ versionName: 'v2.4', spaceId: '100' }, context);
  expect(r).toMatchObject({ url: 'https://x/wiki/spaces/ENG/pages/555', created: false, previousVersion: 3, version: 4 });
  const [path, init] = pageCall();
  expect([path.value, init.method]).toEqual(['/wiki/api/v2/pages/555', 'PUT']);
  expect(JSON.parse(init.body)).toMatchObject({ id: '555', status: 'current', version: { number: 4 } });
  expect(requestConfluence.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(0);
  // Only the property that isn't full width yet changes.
  expect(propertyCalls()).toEqual([['PUT', '/wiki/api/v2/pages/555/properties/p1', { key: 'content-appearance-published', value: 'full-width', version: { number: 3 } }]]);
});

it('refuses a missing space, and relays Confluence permission errors', async () => {
  expect(await pageFunctions.publishReport({ versionName: 'v2.4' }, context)).toMatchObject({ error: { code: 'INVALID_SPACE' } });
  expect(requestConfluence).not.toHaveBeenCalled();
  confluenceStatus = 403;
  expect(await pageFunctions.publishReport({ versionName: 'v2.4', spaceId: '100' }, context)).toEqual({
    error: { code: 'CONFLUENCE_FAILED', message: "You don't have permission to do this in Confluence." },
  });
  expect(await pageFunctions.getSpaces()).toMatchObject({ error: { code: 'CONFLUENCE_FAILED' } });
});

it('lists spaces', async () => {
  expect(await pageFunctions.getSpaces()).toEqual({ spaces: [{ id: '100', key: 'ENG', name: 'Engineering' }] });
});

describe('MCP tools', () => {
  const mcp = { principal: { accountId: 'user-1' }, installContext: 'ari:cloud:jira::site/cloud-1' };

  it('defaults to the next unreleased version and says so', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-11T12:00:00Z'), toFake: ['Date'] });
    const r = await computeConfidence({ projectKey: 'READY' }, mcp);
    vi.useRealTimers();
    expect(r).toMatchObject({
      note: 'No version was given, so ReadyLens used the next unreleased version, v2.4 (release date 2026-12-15).',
      version: { name: 'v2.4' },
    });
    versions = [{ id: '1', name: 'v2.3', projectId: 7, released: true }];
    expect(await computeConfidence({ projectKey: 'READY' }, mcp)).toMatchObject({ error: { code: 'NO_UNRELEASED_VERSION' } });
  });

  it('returns a ready-to-show Markdown summary built from the result', async () => {
    const r = await computeConfidence({ projectKey: 'READY', versionName: 'v2.4' }, mcp);
    if (!('summary' in r)) throw new Error('no summary');
    expect(r.note).toBeNull();
    expect(r.summary.split('\n')[0]).toBe(`🔴 No-go · ${r.score}/100 · v2.4 (release date 2026-12-15)`);
    expect(r.summary).toContain(`**Gates**\n- ${r.gates[0].reason}`);
    expect(r.summary).toContain(`- ${r.risks[0].line}`);
    expect(r.summary).toContain('- Unassigned: [READY-2](https://x/browse/READY-2) (needs an owner)');
    for (const url of r.summary.match(/https?:[^)\s]+/g) ?? []) expect(url.startsWith('https://x/')).toBe(true);
  });

  it('publishes the report to a space named by key, reusing the page publish', async () => {
    const r = await publishReadinessReport({ projectKey: 'READY', versionName: 'v2.4', spaceKey: 'ENG' }, mcp);
    expect(r).toMatchObject({ url: 'https://x/wiki/spaces/ENG/pages/900', created: true });
    expect(requestConfluence.mock.calls[0][0].value).toBe('/wiki/api/v2/spaces?keys=ENG&limit=1');
    expect(JSON.parse(pageCall()[1].body)).toMatchObject({ spaceId: '100' });
    expect(await publishReadinessReport({ projectKey: 'READY', versionName: 'v2.4', spaceKey: 'bad key' }, mcp)).toMatchObject({ error: { code: 'INVALID_SPACE' } });
  });
});
