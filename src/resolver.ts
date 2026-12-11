import Resolver from '@forge/resolver';
import { listSpaces, publishPage } from './confluence';
import { assess, callerFrom, relayErrors, type InvocationContext } from './index';
import { listUnreleasedVersions } from './jira';
import { buildReport, reportTitle } from './report';

export interface PageContext extends InvocationContext {
  extension?: { project?: { key?: string } };
}
type Payload = { versionName?: string; spaceId?: string } | undefined;

// The project comes from where the page is open, never from the page's payload.
const projectOf = (context: PageContext) => context.extension?.project?.key;

/** The project page's backend. Plain functions, so tests can call them without Forge. */
export const pageFunctions = {
  getVersions: (_: Payload, context: PageContext) =>
    relayErrors(async () => {
      const versions = await listUnreleasedVersions(projectOf(context));
      const today = new Date().toISOString().slice(0, 10);
      const next = versions.find((v) => v.releaseDate && v.releaseDate >= today) ?? versions[0];
      return { projectKey: projectOf(context), versions, defaultVersion: next?.name ?? null };
    }),

  getReadiness: (payload: Payload, context: PageContext) =>
    relayErrors(async () => {
      const { projectKey, version, issues, dev, result, notes } = await assess(projectOf(context), payload?.versionName, callerFrom(context));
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
    relayErrors(async () => {
      // Recomputed, so the page holds the data at the time of publishing.
      const report = await assess(projectOf(context), payload?.versionName, callerFrom(context));
      const now = new Date();
      const title = reportTitle(report.version, now);
      const page = await publishPage(String(payload?.spaceId ?? ''), title, buildReport({ ...report, now }));
      return { title, ...page };
    }),
};

const resolver = new Resolver();
for (const [name, fn] of Object.entries(pageFunctions)) {
  resolver.define(name, ({ payload, context }) => fn(payload as Payload, context as PageContext));
}
export const handler = resolver.getDefinitions();
