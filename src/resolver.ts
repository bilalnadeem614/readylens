import Resolver from '@forge/resolver';
import { listSpaces } from './confluence';
import { assess, callerFrom, publishReadiness, relayErrors, type InvocationContext } from './index';
import { listUnreleasedVersions, nextVersion } from './jira';

export interface PageContext extends InvocationContext {
  extension?: { project?: { key?: string } };
}
type Payload = { versionName?: string; spaceId?: string; fresh?: boolean } | undefined;

// The project comes from where the page is open, never from the page's payload.
const projectOf = (context: PageContext) => context.extension?.project?.key;

/** The project page's backend. Plain functions, so tests can call them without Forge. */
export const pageFunctions = {
  getVersions: (_: Payload, context: PageContext) =>
    relayErrors(async () => {
      const versions = await listUnreleasedVersions(projectOf(context));
      return { projectKey: projectOf(context), versions, defaultVersion: nextVersion(versions)?.name ?? null };
    }),

  getReadiness: (payload: Payload, context: PageContext) =>
    relayErrors(async () => {
      const { projectKey, version, issues, dev, result, notes } = await assess(projectOf(context), payload?.versionName, {
        ...callerFrom(context),
        fresh: payload?.fresh === true,
      });
      return {
        projectKey,
        version,
        issueCount: issues.length,
        summaries: Object.fromEntries(issues.map((i) => [i.key, i.summary])),
        // 0 means Teamwork Graph gave nothing, so the page can say so.
        teamworkGraphIssues: Object.values(dev).filter((d) => d.source === 'teamwork-graph').length,
        result,
        notes,
      };
    }),

  getSpaces: () => relayErrors(async () => ({ spaces: await listSpaces() })),

  publishReport: (payload: Payload, context: PageContext) =>
    relayErrors(() => publishReadiness(projectOf(context), payload?.versionName, String(payload?.spaceId ?? ''), callerFrom(context))),
};

const resolver = new Resolver();
for (const [name, fn] of Object.entries(pageFunctions)) {
  resolver.define(name, ({ payload, context }) => fn(payload as Payload, context as PageContext));
}
export const handler = resolver.getDefinitions();
