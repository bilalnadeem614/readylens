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
  version?: { number?: number };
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

/** A space's ID from its key, for example ENG or ~123abc for a personal space. */
export async function spaceIdForKey(keyInput?: string): Promise<string> {
  const key = keyInput?.trim() ?? '';
  if (!/^~?[A-Za-z0-9_-]+$/.test(key)) throw new UserFacingError('INVALID_SPACE', 'Give the key of a Confluence space, for example ENG.');
  const body = await call<{ results?: Space[] }>(route`/wiki/api/v2/spaces?${new URLSearchParams({ keys: key, limit: '1' })}`);
  const space = body.results?.[0];
  if (!space) throw new UserFacingError('SPACE_NOT_FOUND', `Confluence space ${key} does not exist, or you don't have permission to view it.`);
  return space.id;
}

export async function listSpaces(): Promise<Space[]> {
  const body = await call<{ results?: Space[] }>(route`/wiki/api/v2/spaces?status=current&sort=name&limit=250`);
  return (body.results ?? []).map(({ id, key, name }) => ({ id, key, name }));
}

/** Full width, so the risks table has room. Best effort: the page is already published if this fails. */
async function makeFullWidth(pageId: string): Promise<void> {
  for (const key of ['content-appearance-published', 'content-appearance-draft']) {
    try {
      const found = await call<{ results?: { id: string; value?: unknown; version?: { number?: number } }[] }>(
        route`/wiki/api/v2/pages/${pageId}/properties?key=${key}`,
      );
      const property = found.results?.[0];
      if (!property) await call(route`/wiki/api/v2/pages/${pageId}/properties`, 'POST', { key, value: 'full-width' });
      else if (property.value !== 'full-width') {
        await call(route`/wiki/api/v2/pages/${pageId}/properties/${property.id}`, 'PUT', {
          key,
          value: 'full-width',
          version: { number: (property.version?.number ?? 1) + 1 },
        });
      }
    } catch (e) {
      console.error(`Could not set ${key} on page ${pageId}: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** Creates the page, or adds a new version to the page with the same title in that space. */
export async function publishPage(
  spaceId: string,
  title: string,
  storage: string,
): Promise<{ url: string | null; created: boolean; version: number | null; previousVersion: number | null }> {
  if (!/^\d+$/.test(spaceId)) throw new UserFacingError('INVALID_SPACE', 'Choose a Confluence space first.');
  const query = new URLSearchParams({ 'space-id': spaceId, title, status: 'current', limit: '1' });
  const found = await call<PageList>(route`/wiki/api/v2/pages?${query}`);
  const existing = found.results?.[0];
  const body = { representation: 'storage', value: storage };
  const previousVersion = existing ? (existing.version?.number ?? 1) : null;
  const page = existing
    ? await call<PageResponse>(route`/wiki/api/v2/pages/${existing.id}`, 'PUT', {
        id: existing.id,
        status: 'current',
        title,
        body,
        version: { number: (previousVersion ?? 1) + 1, message: 'Updated by ReadyLens' },
      })
    : await call<PageResponse>(route`/wiki/api/v2/pages`, 'POST', { spaceId, status: 'current', title, body });
  await makeFullWidth(page.id);
  // Both parts come from Confluence's own response.
  const base = page._links?.base ?? found._links?.base;
  return {
    url: base && page._links?.webui ? `${base}${page._links.webui}` : null,
    created: !existing,
    // The version Confluence reports for the saved page.
    version: page.version?.number ?? null,
    previousVersion,
  };
}
