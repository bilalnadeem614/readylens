import { getAppContext } from '@forge/api';
import { fetchDevContext, type Caller } from './dev';
import { draftReleaseNotes } from './engine/notes';
import { evaluateRelease } from './engine/rules';
import { fetchRelease, hasReleaseDocs, UserFacingError } from './jira';

interface ReleasePayload {
  projectKey?: string;
  versionName?: string;
}

/** Rovo actions put the user in principal, UI Kit resolvers put it in accountId. */
export interface InvocationContext {
  principal?: { accountId?: string };
  accountId?: string;
  installContext?: string; // ari:cloud:jira::site/<cloudId>
}

export const callerFrom = (context?: InvocationContext): Caller => ({
  accountId: context?.principal?.accountId ?? context?.accountId ?? null,
  cloudId: /site\/([\w-]+)$/.exec(context?.installContext ?? '')?.[1] ?? null,
});

// Expected failures become data the agent or page can show. Anything else is rethrown, because
// Forge needs to see its own NeedsAuthenticationError to ask the user for consent.
export async function relayErrors<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (e) {
    if (e instanceof UserFacingError) return { error: { code: e.code, message: e.message } };
    throw e;
  }
}

/** The release, its dev data and the engine's verdict. Shared by the Rovo action, the project page and the report. */
export async function assess(projectKeyInput: string | undefined, versionName: string | undefined, caller: Caller) {
  const started = Date.now();
  const { projectKey, version, versionId, issues } = await fetchRelease(projectKeyInput, versionName);
  if (issues.length === 0) {
    // An empty release would otherwise score close to 100.
    throw new UserFacingError('EMPTY_RELEASE', `Version "${version.name}" has no issues that you can view, so there is nothing to score.`);
  }
  const [dev, docs] = await Promise.all([fetchDevContext(issues, versionId, caller), hasReleaseDocs(versionId)]);
  const result = evaluateRelease({ version, issues, dev, hasReleaseDocs: docs, now: new Date() });
  console.log(`compute-confidence total=${Date.now() - started}ms issues=${issues.length} score=${result.score} verdict=${result.verdict} findings=${result.findings.length}`);
  if (getAppContext().environmentType.toUpperCase() === 'DEVELOPMENT') console.log(`compute-confidence result ${JSON.stringify(result)}`);
  return { projectKey, version, issues, dev, result, notes: draftReleaseNotes(issues, dev) };
}

export const getReleaseIssues = (payload: ReleasePayload, context?: InvocationContext) =>
  relayErrors(async () => {
    const { projectKey, version, versionId, issues } = await fetchRelease(payload.projectKey, payload.versionName);
    // Dev data only adds warnings to the notes, so an empty release skips it.
    const dev = issues.length ? await fetchDevContext(issues, versionId, callerFrom(context)) : {};
    return { projectKey, version, issueCount: issues.length, issues, releaseNotesDraft: draftReleaseNotes(issues, dev) };
  });

export const getDevContext = (payload: ReleasePayload, context?: InvocationContext) =>
  relayErrors(async () => {
    const started = Date.now();
    const { projectKey, version, versionId, issues } = await fetchRelease(payload.projectKey, payload.versionName);
    const dev = await fetchDevContext(issues, versionId, callerFrom(context));
    console.log(`get-dev-context total=${Date.now() - started}ms issues=${issues.length}`);
    return {
      projectKey,
      version,
      issues: issues.map(({ key, summary, status, link }) => ({ key, summary, status, link, dev: dev[key] ?? null })),
    };
  });

export const computeConfidence = (payload: ReleasePayload, context?: InvocationContext) =>
  relayErrors(async () => {
    const { projectKey, version, issues, result } = await assess(payload.projectKey, payload.versionName, callerFrom(context));
    return { projectKey, version, issueCount: issues.length, ...result };
  });
