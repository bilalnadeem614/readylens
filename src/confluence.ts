import api, { route, type Route } from '@forge/api';
import { UserFacingError } from './jira';

export interface Space {
  id: string;
  key: string;
  name: string;
}

interface PageList {
  results?: { id: string; version?: { number?: number } }[];
  _links?: { base?: string };
}

interface PageResponse {
  id: string;
  _links?: { base?: string; webui?: string };
}

// asUser, so people only see spaces and publish to spaces where Confluence lets them.
async function call<T>(path: Route, method = 'GET', body?: unknown): Promise<T> {
  const res = await api.asUser().requestConfluence(path, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    console.error(`Confluence ${res.status} for ${method} ${path.value}: ${(await res.text()).slice(0, 500)}`);
    const message =
      res.status === 401 || res.status === 403
        ? "You don't have permission to do this in Confluence."
        : res.status === 404
          ? 'Confluence is not available on this site, or the space was not found.'
          : `Confluence returned HTTP ${res.status}.`;
    throw new UserFacingError('CONFLUENCE_FAILED', message, res.status);
  }
  return (await res.json()) as T;
}

export async function listSpaces(): Promise<Space[]> {
  const body = await call<{ results?: Space[] }>(route`/wiki/api/v2/spaces?status=current&sort=name&limit=250`);
  return (body.results ?? []).map(({ id, key, name }) => ({ id, key, name }));
}

/** Creates the page, or adds a new version to the page with the same title in that space. */
export async function publishPage(spaceId: string, title: string, storage: string): Promise<{ url: string | null; created: boolean }> {
  if (!/^\d+$/.test(spaceId)) throw new UserFacingError('INVALID_SPACE', 'Choose a Confluence space first.');
  const query = new URLSearchParams({ 'space-id': spaceId, title, status: 'current', limit: '1' });
  const found = await call<PageList>(route`/wiki/api/v2/pages?${query}`);
  const existing = found.results?.[0];
  const body = { representation: 'storage', value: storage };
  const page = existing
    ? await call<PageResponse>(route`/wiki/api/v2/pages/${existing.id}`, 'PUT', {
        id: existing.id,
        status: 'current',
        title,
        body,
        version: { number: (existing.version?.number ?? 1) + 1, message: 'Updated by ReadyLens' },
      })
    : await call<PageResponse>(route`/wiki/api/v2/pages`, 'POST', { spaceId, status: 'current', title, body });
  // Both parts come from Confluence's own response.
  const base = page._links?.base ?? found._links?.base;
  return { url: base && page._links?.webui ? `${base}${page._links.webui}` : null, created: !existing };
}
