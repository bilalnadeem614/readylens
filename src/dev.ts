import api, { getAppContext, route } from '@forge/api';
import type { BuildStatus, DevContext, PullRequest, ReleaseIssue } from './engine/types';
import { fetchDevSignals, type DevSignals } from './jira';

/** Who is asking, and on which site. Taken from the Forge invocation, never from the agent's inputs. */
export interface Caller {
  cloudId: string | null;
  accountId: string | null;
  /** Skip the cache, for an explicit refresh. */
  fresh?: boolean;
}

/** Shared by one run's workers: once Teamwork Graph reports an outage, the rest of the run stops calling it. */
interface Run {
  deadline: number;
  outage: boolean;
}
const OUTAGE = /temporarily unavailable/i;

type Artifact =
  | { __typename: 'ExternalPullRequest'; displayId?: string | null; title?: string | null; url?: string | null; status?: string | null; reviewers?: ({ approvalStatus?: string | null } | null)[] | null }
  | { __typename: 'ExternalBuild'; pipelineId?: string | null; buildNumber?: number | null; state?: string | null; url?: string | null; lastUpdatedAt?: string | null }
  | { __typename: 'ExternalCommit' };

interface Connection {
  edges?: ({ node: Artifact | null } | null)[] | null;
  pageInfo: { hasNextPage: boolean; endCursor?: string | null };
}

interface GraphResponse {
  data?: { prs?: Connection | null; artifacts?: Connection | null } | null;
  errors?: { message?: string; path?: (string | number)[]; extensions?: { classification?: string } }[];
}

/** What Teamwork Graph returned for one issue. It can list linked items without letting us read them. */
interface GraphData {
  artifacts: Artifact[];
  /** Every linked PR is in artifacts. */
  prsComplete: boolean;
  /** Every linked build is in artifacts. */
  buildsComplete: boolean;
}

// Teamwork Graph rejects operation names that aren't shaped like company_operation.
const OPERATION = 'readylens_devArtifacts';
// PRs have their own documented query. Builds are only available through the mixed one, which also
// returns types we hold no scope for (branches, repositories), so some of its nodes may be null.
export const QUERY = `query ${OPERATION}($id: ID!, $after: String, $firstPage: Boolean!) {
  prs: jiraWorkItemLinkedExternalPullRequests(id: $id, first: 25) @include(if: $firstPage) {
    edges { node { __typename ...pr } }
    pageInfo { hasNextPage endCursor }
  }
  artifacts: jiraWorkItemDevelopmentArtifacts(id: $id, first: 25, after: $after) {
    edges {
      node {
        __typename
        ...pr
        ... on ExternalBuild { pipelineId buildNumber state url lastUpdatedAt }
        ... on ExternalCommit { id }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}
fragment pr on ExternalPullRequest { displayId title url status reviewers { approvalStatus } }`;

const CONCURRENCY = 6;
const MAX_PAGES = 10;
const MAX_ATTEMPTS = 3;
// Forge stops an action after 55 s, but Rovo has been seen to give up after about 20 s.
const BUDGET_MS = 12_000;
const CACHE_MS = 60_000;
const CACHE_MAX = 500;
const TRANSIENT = /rate.?limit|throttl|temporarily unavailable|not permitted to query this organization|\b(429|502|503|504)\b/i;

// Lives as long as the warm Forge container. Keyed by user, because results are permission-filtered.
const cache = new Map<string, { at: number; data: GraphData }>();
export const clearDevCache = () => cache.clear();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Readable / listed items, for the logs. */
const tally = (c: Connection | null | undefined) => (c ? `${nodes(c).length}/${c.edges?.length ?? 0}` : 'none');
const isDevelopment = () => getAppContext().environmentType.toUpperCase() === 'DEVELOPMENT';

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Out of time')), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A connection, unless a real error hit it. A null node only removes its own edge, so the rest is still good. */
function usable(body: GraphResponse, field: 'prs' | 'artifacts'): Connection | null {
  const failed = body.errors?.some(
    (e) => e.extensions?.classification !== 'NullValueInNonNullableField' && (!e.path || e.path[0] === field),
  );
  return failed ? null : (body.data?.[field] ?? null);
}

async function fetchPage(id: string, after: string | null, run: Run) {
  const { deadline } = run;
  const firstPage = after === null;
  for (let attempt = 1; ; attempt++) {
    let failure: string;
    let page: { prs: Connection | null; artifacts: Connection | null } | null = null;
    try {
      const res = await within(api.asUser().requestTeamworkGraph(QUERY, { id, after, firstPage }, OPERATION), deadline - Date.now());
      const raw = await res.text();
      const body = JSON.parse(raw) as GraphResponse;
      if (isDevelopment()) {
        // Data first: the errors repeat a long message per null node and would push it past the cut.
        const kinds = [...new Set(body.errors?.map((e) => e.extensions?.classification ?? e.message))];
        console.log(`teamwork-graph ${res.status} ${id} prs=${tally(body.data?.prs)} artifacts=${tally(body.data?.artifacts)} errors=${body.errors?.length ?? 0} ${JSON.stringify(kinds)} ${JSON.stringify(body.data ?? null).slice(0, 3000)}`);
      }
      // Failures can arrive as HTTP 200, so each field is checked on its own.
      if (res.ok) page = { prs: firstPage ? usable(body, 'prs') : null, artifacts: usable(body, 'artifacts') };
      if (page?.artifacts && (page.prs || !firstPage)) return page;
      const error = body.errors?.find((e) => e.extensions?.classification !== 'NullValueInNonNullableField') ?? body.errors?.[0];
      failure = `HTTP ${res.status} ${error?.message ?? 'no data'}`;
    } catch (e) {
      // Forge must see this one to ask the user for consent.
      if (e instanceof Error && (e.name === 'NEEDS_AUTHENTICATION_ERR' || e.message.includes('NEEDS_AUTHENTICATION_ERR'))) throw e;
      failure = e instanceof Error ? e.message : String(e);
    }
    const wait = 300 * 2 ** (attempt - 1);
    if (attempt >= MAX_ATTEMPTS || !TRANSIENT.test(failure) || Date.now() + wait >= deadline) {
      console.error(`Teamwork Graph failed for ${id}: ${failure.slice(0, 300)}`);
      if (OUTAGE.test(failure)) run.outage = true;
      return page?.prs || page?.artifacts ? page : null;
    }
    await sleep(wait);
  }
}

const nodes = (c: Connection | null) => (c?.edges ?? []).flatMap((e) => (e?.node ? [e.node] : []));
const allReadable = (c: Connection | null) => c !== null && (c.edges ?? []).every((e) => e?.node);

/** Everything readable that is linked to one issue, or null if nothing could be read. */
async function fetchArtifacts(issueId: string, caller: Caller, run: Run): Promise<GraphData | null> {
  const id = `ari:cloud:jira:${caller.cloudId}:issue/${issueId}`;
  const cacheKey = `${caller.accountId}|${id}`;
  const cached = caller.accountId && !caller.fresh ? cache.get(cacheKey) : undefined;
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.data;
  if (run.outage) return null;

  const first = await fetchPage(id, null, run);
  if (!first) return null;
  const data: GraphData = {
    artifacts: [...nodes(first.prs), ...nodes(first.artifacts)],
    prsComplete: allReadable(first.prs) && !first.prs?.pageInfo.hasNextPage,
    buildsComplete: allReadable(first.artifacts),
  };
  let info = first.artifacts?.pageInfo;
  for (let i = 1; info?.hasNextPage; i++) {
    const after = info.endCursor;
    const page = after && i < MAX_PAGES && Date.now() < run.deadline ? await fetchPage(id, after, run) : null;
    if (!page?.artifacts) {
      data.buildsComplete = false;
      break;
    }
    data.artifacts.push(...nodes(page.artifacts));
    data.buildsComplete &&= allReadable(page.artifacts);
    info = page.artifacts.pageInfo;
  }
  // An empty or partial answer can also mean a rate limit or a missing scope, so it isn't kept.
  if (caller.accountId && data.prsComplete && data.artifacts.length > 0) {
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(cacheKey, { at: Date.now(), data });
  }
  return data;
}

const PR_STATES: Record<string, PullRequest['state']> = { OPEN: 'open', DRAFT: 'draft', MERGED: 'merged', DECLINED: 'declined' };

function pullRequests(artifacts: Artifact[]): PullRequest[] {
  const byUrl = new Map<string, PullRequest>(); // The same PR can arrive through two integrations.
  for (const a of artifacts) {
    if (a.__typename !== 'ExternalPullRequest') continue;
    const url = a.url || null;
    // Read from the source's own URL, never assembled, so there is nothing to guess.
    const parts = url ? /^https?:\/\/[^/]+\/(.+?)\/(?:pull|pull-requests|merge_requests)\/(\d+)/.exec(url) : null;
    const number = parts?.[2] ?? a.displayId?.replace(/^\D+/, '') ?? '';
    byUrl.set(url ?? `${a.displayId}|${a.title}`, {
      number: number || null,
      title: a.title ?? '',
      url,
      repo: parts?.[1].replace(/\/-$/, '') ?? null,
      state: PR_STATES[a.status ?? ''] ?? 'unknown',
      approvals: a.reviewers ? a.reviewers.filter((r) => r?.approvalStatus === 'APPROVED').length : null,
      filesChanged: null, // Teamwork Graph has no file count for PRs or commits.
    });
  }
  return [...byUrl.values()];
}

function buildStatus(state: string | null | undefined): BuildStatus {
  const s = state?.toLowerCase() ?? '';
  if (s.startsWith('fail')) return 'failed';
  if (s.startsWith('success')) return 'passed';
  return s === 'pending' || /^in.?progress$/.test(s) ? 'pending' : 'unknown';
}

/** Latest run of each pipeline. One failing pipeline is enough to call the build failed. */
function latestBuild(artifacts: Artifact[]): { status: BuildStatus; url: string | null } {
  type Build = Extract<Artifact, { __typename: 'ExternalBuild' }>;
  const latest = new Map<string, Build>();
  for (const a of artifacts) {
    if (a.__typename !== 'ExternalBuild') continue;
    const pipeline = a.pipelineId ?? '';
    const other = latest.get(pipeline);
    const newer =
      !other ||
      ((a.buildNumber ?? 0) - (other.buildNumber ?? 0) || (a.lastUpdatedAt ?? '').localeCompare(other.lastUpdatedAt ?? '')) > 0;
    if (newer) latest.set(pipeline, a);
  }
  const builds = [...latest.values()].map((b) => ({ status: buildStatus(b.state), url: b.url ?? null }));
  for (const status of ['failed', 'pending', 'passed'] as const) {
    const match = builds.find((b) => b.status === status);
    if (match) return match;
  }
  return { status: 'unknown', url: null };
}

function jiraBuild(key: string, signals: DevSignals): BuildStatus {
  if (signals.buildFailed?.has(key)) return 'failed';
  return signals.buildPassed?.has(key) ? 'passed' : 'unknown';
}

const KNOWN = ['ExternalPullRequest', 'ExternalBuild', 'ExternalCommit'];

/**
 * Merge both sources. An empty answer only means "no code" when the same source did return
 * something for another issue. Otherwise it may just be a missing scope, and stays unknown.
 */
export function combine(
  issues: Pick<ReleaseIssue, 'key'>[],
  graph: Record<string, GraphData | null>,
  signals: DevSignals,
): Record<string, DevContext> {
  const linked = (key: string) => (graph[key]?.artifacts ?? []).filter((a) => KNOWN.includes(a.__typename));
  const graphWorks = issues.some((i) => linked(i.key).length > 0);
  const graphShowsPrs = issues.some((i) => linked(i.key).some((a) => a.__typename === 'ExternalPullRequest'));
  const jiraWorks = (signals.code?.size ?? 0) > 0;
  const dev: Record<string, DevContext> = {};

  for (const { key } of issues) {
    const artifacts = linked(key);
    const { prsComplete = false, buildsComplete = false } = graph[key] ?? {};
    const inJira = signals.code?.has(key) ?? false;
    const fromGraph = artifacts.length > 0 || (!inJira && graphWorks && prsComplete && buildsComplete);
    if (!fromGraph && !jiraWorks) continue;

    const prs = pullRequests(artifacts);
    const openPr = signals.openPr?.has(key) ?? null;
    const prDetailsKnown = prsComplete && (prs.length > 0 || (fromGraph && graphShowsPrs && !openPr));
    const seesOpenPr = prs.some((p) => p.state === 'open' || p.state === 'draft');
    const build = latestBuild(artifacts);
    const fromJira = jiraBuild(key, signals);
    // A build we can't read may be newer than the ones we can, so then Jira's answer goes first.
    const status = buildsComplete && build.status !== 'unknown' ? build.status : fromJira === 'unknown' ? build.status : fromJira;
    dev[key] = {
      source: fromGraph ? 'teamwork-graph' : 'jira-dev-jql',
      hasCode: artifacts.length > 0 || inJira,
      pullRequests: prs,
      prDetailsKnown,
      hasOpenPr: seesOpenPr || (prDetailsKnown && prs.length > 0 ? false : openPr),
      latestBuild: status,
      buildUrl: status === build.status ? build.url : null,
    };
  }
  return dev;
}

/**
 * Development only: repeats one query as the app, to tell a user permission problem from missing data.
 * Only logged. Results always come from asUser, so nobody sees code data they have no access to.
 */
async function logAsApp(issueId: string, cloudId: string, deadline: number): Promise<void> {
  const id = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
  try {
    const request = api.asApp().requestAtlassian(route`/graphql/twg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Query-Context': `ari:cloud:jira::site/${cloudId}` },
      body: JSON.stringify({ query: QUERY, variables: { id, after: null, firstPage: true }, operationName: OPERATION }),
    });
    const res = await within(request, deadline - Date.now());
    const raw = await res.text();
    const body = JSON.parse(raw) as GraphResponse;
    console.log(`teamwork-graph-as-app ${res.status} ${id} prs=${tally(body.data?.prs)} artifacts=${tally(body.data?.artifacts)} error=${body.errors?.[0]?.message?.slice(0, 200) ?? 'none'}`);
  } catch (e) {
    console.log(`teamwork-graph-as-app failed ${id}: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`);
  }
}

export async function fetchDevContext(issues: ReleaseIssue[], versionId: string, caller: Caller): Promise<Record<string, DevContext>> {
  const started = Date.now();
  const deadline = started + BUDGET_MS;
  const run: Run = { deadline, outage: false };
  const graph: Record<string, GraphData | null> = {};
  const queue = caller.cloudId ? [...issues] : [];
  if (!caller.cloudId) console.error('No cloud ID in the invocation context, so Teamwork Graph was skipped');
  const worker = async () => {
    for (let issue = queue.shift(); issue; issue = queue.shift()) {
      graph[issue.key] = await fetchArtifacts(issue.id, caller, run);
    }
  };
  const [signals] = await Promise.all([fetchDevSignals(versionId), ...Array.from({ length: CONCURRENCY }, worker)]);
  const dev = combine(issues, graph, signals);
  const hidden = issues.find((i) => signals.code?.has(i.key) && !graph[i.key]?.prsComplete) ?? issues.find((i) => signals.code?.has(i.key) && !dev[i.key]?.pullRequests.length);
  if (run.outage) console.error('Teamwork Graph outage: stopped calling it for the rest of this run');
  if (hidden && !run.outage && caller.cloudId && isDevelopment()) await logAsApp(hidden.id, caller.cloudId, Math.min(deadline, Date.now() + 3000));
  const count = (source: DevContext['source']) => Object.values(dev).filter((d) => d.source === source).length;
  console.log(
    `dev-context ms=${Date.now() - started} graph=${count('teamwork-graph')} jira=${count('jira-dev-jql')} unknown=${issues.length - Object.keys(dev).length} prs=${Object.values(dev).reduce((n, d) => n + d.pullRequests.length, 0)}`,
  );
  return dev;
}
