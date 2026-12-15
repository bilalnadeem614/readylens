import api, { route, type Route } from '@forge/api';
import type { ReleaseIssue, ReleaseVersion } from './engine/types';

/** An expected failure with a message the agent can pass on to the user. */
export class UserFacingError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface Release {
  projectKey: string;
  version: ReleaseVersion;
  versionId: string;
  issues: ReleaseIssue[];
  /** The next unreleased version after this one, by release date. null = none. */
  laterVersion: string | null;
  /** Set when no version was named and the next one was picked, for example "No version given, so used v2.4…". */
  note: string | null;
}

interface JiraVersion {
  id: string;
  name: string;
  projectId: number;
  releaseDate?: string;
  released?: boolean;
  archived?: boolean;
}

interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary?: string;
    status?: { name: string; statusCategory?: { key: string } };
    issuetype?: { name: string };
    priority?: { name: string } | null;
    assignee?: { displayName: string; accountId: string } | null;
    updated?: string;
  };
}

interface SearchPage {
  issues?: JiraIssue[];
  nextPageToken?: string | null;
}

interface RelatedWork {
  category?: string;
  title?: string;
  url?: string | null;
}

const FIELDS = 'summary,status,issuetype,priority,assignee,updated';
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

// asUser, so people only ever see issues they can open in Jira themselves.
async function getJson<T>(path: Route): Promise<T> {
  const res = await api.asUser().requestJira(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    console.error(`Jira ${res.status} for ${path.value}: ${(await res.text()).slice(0, 500)}`);
    throw new UserFacingError('JIRA_REQUEST_FAILED', `Jira returned HTTP ${res.status}, so the release could not be read.`, res.status);
  }
  return (await res.json()) as T;
}

function projectKeyFrom(input?: string): string {
  const projectKey = input?.trim().toUpperCase() ?? '';
  if (!projectKey) throw new UserFacingError('MISSING_INPUT', 'Both a project key and a fix version name are needed.');
  if (!/^[A-Z0-9_]+$/.test(projectKey)) {
    throw new UserFacingError('INVALID_PROJECT_KEY', `"${projectKey}" is not a valid project key. Use the key, for example READY, not the project name.`);
  }
  return projectKey;
}

async function projectVersions(projectKey: string): Promise<JiraVersion[]> {
  try {
    return await getJson<JiraVersion[]>(route`/rest/api/3/project/${projectKey}/versions`);
  } catch (e) {
    if (e instanceof UserFacingError && e.status === 404) {
      throw new UserFacingError('PROJECT_NOT_FOUND', `Project ${projectKey} does not exist, or you don't have permission to view it.`);
    }
    throw e;
  }
}

/** Unreleased, unarchived versions: the next release date first, undated ones last. */
export async function listUnreleasedVersions(projectKeyInput?: string): Promise<{ name: string; releaseDate: string | null }[]> {
  const versions = await projectVersions(projectKeyFrom(projectKeyInput));
  return versions
    .filter((v) => !v.released && !v.archived)
    .map((v) => ({ name: v.name, releaseDate: v.releaseDate ?? null }))
    .sort((a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999'));
}

/** The next unreleased version by release date: the first one still ahead, else the first in the list. */
export function nextVersion<T extends { releaseDate: string | null }>(versions: T[], now = new Date()): T | undefined {
  const today = now.toISOString().slice(0, 10);
  return versions.find((v) => v.releaseDate && v.releaseDate >= today) ?? versions[0];
}

/** The first unreleased version dated after this one. */
export function laterVersionOf(current: JiraVersion, versions: JiraVersion[]): string | null {
  if (!current.releaseDate) return null;
  const after = versions
    .filter((v) => v.id !== current.id && !v.released && !v.archived && v.releaseDate && v.releaseDate > current.releaseDate!)
    .sort((a, b) => a.releaseDate!.localeCompare(b.releaseDate!));
  return after[0]?.name ?? null;
}

async function findVersion(projectKey: string, versionName: string): Promise<{ version: JiraVersion; versions: JiraVersion[] }> {
  const versions = await projectVersions(projectKey);
  const match =
    versions.find((v) => v.name === versionName) ??
    versions.find((v) => v.name.trim().toLowerCase() === versionName.toLowerCase());
  if (match) return { version: match, versions };

  const names = versions.filter((v) => !v.archived).map((v) => v.name);
  const available = names.length ? `Available versions: ${names.slice(-10).join(', ')}.` : 'The project has no active versions.';
  throw new UserFacingError('VERSION_NOT_FOUND', `Version "${versionName}" does not exist in project ${projectKey}. ${available}`);
}

async function search(jql: string, fields: string): Promise<JiraIssue[]> {
  const issues: JiraIssue[] = [];
  let token: string | null | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ jql, fields, maxResults: String(PAGE_SIZE) });
    if (token) query.set('nextPageToken', token);
    const body = await getJson<SearchPage>(route`/rest/api/3/search/jql?${query}`);
    issues.push(...(body.issues ?? []));
    token = body.nextPageToken;
    if (!token) return issues;
  }
  // Scoring part of a release would be misleading, so fail instead.
  throw new UserFacingError('RELEASE_TOO_LARGE', `This version has too many issues to review (limit is about ${MAX_PAGES * PAGE_SIZE}).`);
}

function statusCategory(key: string | undefined): ReleaseIssue['statusCategory'] {
  if (key === 'done') return 'Done';
  return key === 'indeterminate' ? 'In Progress' : 'To Do';
}

export async function fetchRelease(projectKeyInput?: string, versionNameInput?: string): Promise<Release> {
  const projectKey = projectKeyFrom(projectKeyInput);
  let versionName = versionNameInput?.trim() ?? '';
  let note: string | null = null;
  if (!versionName) {
    const next = nextVersion(await listUnreleasedVersions(projectKey));
    if (!next) throw new UserFacingError('NO_UNRELEASED_VERSION', `Project ${projectKey} has no unreleased versions. Name a version to check.`);
    versionName = next.name;
    note = `No version was given, so ReadyLens used the next unreleased version, ${next.name}${next.releaseDate ? ` (release date ${next.releaseDate})` : ''}.`;
  }

  const { version, versions } = await findVersion(projectKey, versionName);
  const [rawIssues, server] = await Promise.all([
    // Numeric IDs taken from Jira's own response, so no user text ends up in the JQL.
    search(`project = ${version.projectId} AND fixVersion = ${version.id} ORDER BY key ASC`, FIELDS),
    getJson<{ baseUrl: string }>(route`/rest/api/3/serverInfo`),
  ]);

  return {
    projectKey,
    note,
    laterVersion: laterVersionOf(version, versions),
    versionId: version.id,
    version: {
      name: version.name,
      releaseDate: version.releaseDate ?? null,
      released: version.released ?? false,
      link: `${server.baseUrl}/projects/${projectKey}/versions/${version.id}`,
    },
    issues: rawIssues.map(({ id, key, fields }) => ({
      id,
      key,
      summary: fields.summary ?? '',
      status: fields.status?.name ?? 'Unknown',
      statusCategory: statusCategory(fields.status?.statusCategory?.key),
      type: fields.issuetype?.name ?? 'Unknown',
      priority: fields.priority?.name ?? null,
      // Each issue's own assignee. The agent links these, never the account of the person asking.
      assignee: fields.assignee
        ? { name: fields.assignee.displayName, accountId: fields.assignee.accountId, link: `${server.baseUrl}/jira/people/${encodeURIComponent(fields.assignee.accountId)}` }
        : null,
      updated: fields.updated ?? '',
      link: `${server.baseUrl}/browse/${key}`,
    })),
  };
}

/** Issue keys matching each condition. null = the search failed, so nothing is known. */
export interface DevSignals {
  code: Set<string> | null;
  openPr: Set<string> | null;
  buildFailed: Set<string> | null;
  buildPassed: Set<string> | null;
}

/**
 * Jira's own development data, through documented JQL. The richer /rest/dev-status API is private:
 * no Forge scope covers it, so it returns 401 for both asUser and asApp.
 */
export async function fetchDevSignals(versionId: string): Promise<DevSignals> {
  const keys = async (clause: string) => {
    try {
      return new Set((await search(`fixVersion = ${versionId} AND (${clause})`, 'key')).map((i) => i.key));
    } catch (e) {
      if (e instanceof UserFacingError) return null;
      throw e;
    }
  };
  const [code, openPr, buildFailed, buildPassed] = await Promise.all([
    keys('development[pullrequests].all > 0 OR development[commits].all > 0'),
    keys('development[pullrequests].open > 0'),
    keys('buildState ~ "failed"'),
    keys('buildState ~ "successful"'),
  ]);
  return { code, openPr, buildFailed, buildPassed };
}

/** Looks for a docs link in the version's "Related work". Returns null if it can't be read. */
// ponytail: matches on Confluence URLs or docs-like words. Phase 3 can use Teamwork Graph links instead.
export async function hasReleaseDocs(versionId: string): Promise<boolean | null> {
  try {
    const items = await getJson<RelatedWork[]>(route`/rest/api/3/version/${versionId}/relatedwork`);
    // Jira's built-in release notes entry has no URL, so it doesn't prove that a page exists.
    return items.some(
      (w) => w.url && (w.url.includes('/wiki/') || /release.?notes?|changelog|\bdocs?\b|documentation/i.test(`${w.category} ${w.title}`)),
    );
  } catch (e) {
    if (e instanceof UserFacingError) return null;
    throw e;
  }
}
