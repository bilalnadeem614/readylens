import type {
  ConfidenceResult,
  DevContext,
  EngineInput,
  Finding,
  Gate,
  NotEvaluated,
  PullRequest,
  ReleaseIssue,
  RuleId,
  Severity,
  Verdict,
} from './types';

// All scoring weights and thresholds in one place.
export const CONFIG = {
  maxDeductionPerRule: 40,
  verdict: { go: 80, caution: 50 },
  nearReleaseDays: 3,
  largePrFiles: 30,
  // "highest" is the top priority in Jira's default scheme, which has no Blocker/Critical.
  criticalPriorities: ['blocker', 'critical', 'highest'],
  codeIssueTypes: ['story', 'bug', 'task'],
  // Off: no Atlassian source has file counts, and reading them from GitHub would need external egress.
  disabledRules: ['large-pr'] as RuleId[],
  rules: {
    'done-pr-unmerged': { severity: 'high', deduction: 15, title: 'Issue is Done but its PR is not merged' },
    'failing-build': { severity: 'high', deduction: 15, title: 'Latest build is failing' },
    'open-blocker-bug': { severity: 'high', deduction: 20, title: 'Open blocker or critical bug' },
    'merged-no-approvals': { severity: 'medium', deduction: 8, title: 'PR merged without approval' },
    'no-linked-code': { severity: 'medium', deduction: 5, title: 'No linked code' },
    'not-started-near-release': { severity: 'medium', deduction: 8, title: 'Unfinished issue close to the release date' },
    'large-pr': { severity: 'low', deduction: 3, title: 'Very large PR' },
    'no-release-docs': { severity: 'low', deduction: 3, title: 'No release notes or docs page linked' },
  } satisfies Record<RuleId, { severity: Severity; deduction: number; title: string }>,
};

const DEV_RULES: RuleId[] = [
  'done-pr-unmerged',
  'failing-build',
  'merged-no-approvals',
  'no-linked-code',
  'large-pr',
];

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const DAY_MS = 86_400_000;

export function verdictFor(score: number): Verdict {
  if (score >= CONFIG.verdict.go) return 'Go';
  if (score >= CONFIG.verdict.caution) return 'Caution';
  return 'No-go';
}

/** 100 minus deductions, with each rule type capped at maxDeductionPerRule. */
export function scoreFindings(findings: Finding[]): number {
  const perRule = new Map<RuleId, number>();
  for (const f of findings) perRule.set(f.id, (perRule.get(f.id) ?? 0) + f.deduction);
  let total = 0;
  for (const sum of perRule.values()) total += Math.min(sum, CONFIG.maxDeductionPerRule);
  return Math.max(0, 100 - total);
}

function finding(id: RuleId, issueKey: string | null, detail: string, link: string): Finding {
  return { id, ...CONFIG.rules[id], issueKey, detail, link };
}

function skipped(id: RuleId, reason: string): NotEvaluated {
  return { id, title: CONFIG.rules[id].title, reason };
}

/** Whole calendar days from now to the date. Negative when the date has passed. */
// ponytail: days are counted in UTC, so the window can be off by one near midnight. Use the site's timezone if that matters.
function daysUntil(date: string, now: Date): number {
  return Math.round((Date.parse(date) - Date.parse(now.toISOString().slice(0, 10))) / DAY_MS);
}

function checkIssue(issue: ReleaseIssue, daysLeft: number | null): Finding[] {
  if (issue.statusCategory === 'Done') return [];
  const found: Finding[] = [];
  if (isOpenCriticalBug(issue)) {
    found.push(
      finding('open-blocker-bug', issue.key, `"${issue.summary}" is a ${issue.priority} bug and is still ${issue.status}.`, issue.link),
    );
  }
  if (daysLeft !== null && daysLeft <= CONFIG.nearReleaseDays) {
    const when = daysLeft < 0 ? `was ${-daysLeft} day(s) ago` : daysLeft === 0 ? 'is today' : `is in ${daysLeft} day(s)`;
    found.push(
      finding('not-started-near-release', issue.key, `"${issue.summary}" is still ${issue.status} and the release date ${when}.`, issue.link),
    );
  }
  return found;
}

const prName = (pr: PullRequest) => (pr.number ? `PR #${pr.number}` : `PR "${pr.title}"`);

function prFinding(id: RuleId, issue: ReleaseIssue, pr: PullRequest, dev: DevContext, detail: string): Finding {
  return {
    ...finding(id, issue.key, `${detail} Latest build: ${dev.latestBuild}.`, pr.url || issue.link),
    pr: { number: pr.number, url: pr.url, state: pr.state },
    build: dev.latestBuild,
  };
}

function checkDev(issue: ReleaseIssue, dev: DevContext): Finding[] {
  if (!dev.hasCode) {
    return CONFIG.codeIssueTypes.includes(issue.type.toLowerCase())
      ? [finding('no-linked-code', issue.key, `"${issue.summary}" has no linked PRs or commits.`, issue.link)]
      : [];
  }

  const found: Finding[] = [];
  if (issue.statusCategory === 'Done') {
    const unmerged = dev.pullRequests.find((p) => p.state === 'open' || p.state === 'draft');
    if (unmerged) {
      const state = unmerged.state === 'draft' ? 'a draft' : 'open';
      found.push(prFinding('done-pr-unmerged', issue, unmerged, dev, `${issue.key} is ${issue.status} but ${prName(unmerged)} is still ${state}.`));
    } else if (dev.hasOpenPr) {
      found.push({
        ...finding('done-pr-unmerged', issue.key, `${issue.key} is ${issue.status} but still has an open PR. Latest build: ${dev.latestBuild}.`, issue.link),
        build: dev.latestBuild,
      });
    }
  }

  if (dev.latestBuild === 'failed') {
    // Builds are linked to the issue, so a PR is only named when there is no doubt which one it is.
    const pr = dev.pullRequests.length === 1 ? dev.pullRequests[0] : undefined;
    found.push(
      pr
        ? prFinding('failing-build', issue, pr, dev, `${issue.key} has a failing build on ${prName(pr)} (${pr.state}).`)
        : { ...finding('failing-build', issue.key, `The latest build for ${issue.key} failed.`, dev.buildUrl ?? issue.link), build: 'failed' },
    );
  }
  return found;
}

function checkPullRequest(issue: ReleaseIssue, pr: PullRequest, dev: DevContext): Finding[] {
  const found: Finding[] = [];
  if (pr.state === 'merged' && pr.approvals === 0) {
    found.push(prFinding('merged-no-approvals', issue, pr, dev, `${prName(pr)} for ${issue.key} was merged with 0 approvals.`));
  }
  if (pr.state !== 'declined' && pr.filesChanged !== null && pr.filesChanged > CONFIG.largePrFiles) {
    found.push(prFinding('large-pr', issue, pr, dev, `${prName(pr)} for ${issue.key} changes ${pr.filesChanged} files.`));
  }
  return found;
}

/** Dev rules that this issue's data can't answer, with the reason. */
function devGaps(issue: ReleaseIssue, dev: DevContext | undefined): [RuleId, string][] {
  if (!dev) return DEV_RULES.map((id) => [id, 'No pull request, commit or build data available']);
  if (!dev.hasCode) return [];
  const gaps: [RuleId, string][] = [];
  const prs = dev.pullRequests;
  if (issue.statusCategory === 'Done' && (prs.some((p) => p.state === 'unknown') || (!dev.prDetailsKnown && dev.hasOpenPr === null))) {
    gaps.push(['done-pr-unmerged', 'Pull request state not available']);
  }
  if (dev.latestBuild === 'pending') gaps.push(['failing-build', 'The latest build has not finished']);
  if (dev.latestBuild === 'unknown') gaps.push(['failing-build', 'No build result available']);
  if (!dev.prDetailsKnown || prs.some((p) => p.state === 'unknown' || (p.state === 'merged' && p.approvals === null))) {
    gaps.push(['merged-no-approvals', 'Pull request approvals not available']);
  }
  if (!dev.prDetailsKnown || prs.some((p) => p.state !== 'declined' && p.filesChanged === null)) {
    gaps.push(['large-pr', 'The number of changed files is not available']);
  }
  return gaps;
}

const isOpenCriticalBug = (issue: ReleaseIssue) =>
  issue.statusCategory !== 'Done' &&
  issue.type.toLowerCase() === 'bug' &&
  CONFIG.criticalPriorities.includes(issue.priority?.trim().toLowerCase() ?? '');

function checkGates(issues: ReleaseIssue[]): Gate[] {
  const bugs = issues.filter(isOpenCriticalBug);
  if (bugs.length === 0) return [];
  const list = bugs.map((b) => `${b.key} (${b.priority}, ${b.status})`).join(', ');
  return [{ id: 'open-critical-bug', reason: `No-go whatever the score, because critical bugs are still open: ${list}.`, issueKeys: bugs.map((b) => b.key) }];
}

export function evaluateRelease({ version, issues, dev, hasReleaseDocs, now }: EngineInput): ConfidenceResult {
  const all: Finding[] = [];
  const skips: NotEvaluated[] = [];
  const daysLeft = version.releaseDate ? daysUntil(version.releaseDate, now) : null;
  const seenPrs = new Set<string>(); // A PR linked to several issues is only penalised once.
  const gaps = new Map<string, { id: RuleId; reason: string; keys: string[] }>();

  for (const issue of issues) {
    all.push(...checkIssue(issue, daysLeft));
    const context = dev[issue.key];
    for (const [id, reason] of devGaps(issue, context)) {
      const gap = gaps.get(`${id}|${reason}`) ?? { id, reason, keys: [] };
      gap.keys.push(issue.key);
      gaps.set(`${id}|${reason}`, gap);
    }
    if (!context) continue;
    all.push(...checkDev(issue, context));
    for (const pr of context.pullRequests) {
      if (seenPrs.has(pr.url)) continue;
      seenPrs.add(pr.url);
      all.push(...checkPullRequest(issue, pr, context));
    }
  }

  for (const { id, reason, keys } of gaps.values()) {
    skips.push(skipped(id, `${reason} for ${keys.length === issues.length ? 'this release' : keys.join(', ')}.`));
  }
  if (daysLeft === null) {
    skips.push(skipped('not-started-near-release', 'The version has no release date.'));
  }
  if (hasReleaseDocs === null) {
    skips.push(skipped('no-release-docs', "The version's related work could not be read."));
  } else if (!hasReleaseDocs) {
    all.push(finding('no-release-docs', null, `Version ${version.name} has no release notes or docs page linked.`, version.link));
  }

  const enabled = ({ id }: { id: RuleId }) => !CONFIG.disabledRules.includes(id);
  const findings = all.filter(enabled);
  const notEvaluated = skips.filter(enabled);
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.deduction - a.deduction);
  const score = scoreFindings(findings);
  const gates = checkGates(issues);
  return { score, verdict: gates.length ? 'No-go' : verdictFor(score), gates, findings, notEvaluated };
}
