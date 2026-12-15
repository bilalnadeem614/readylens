import type {
  Chase,
  Risk,
  Step,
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
    'no-linked-code': { severity: 'medium', deduction: 5, title: 'Issue is Done but has no linked code' },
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

const DONE_ONLY_RULES: RuleId[] = ['done-pr-unmerged', 'no-linked-code'];

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const DAY_MS = 86_400_000;
const VERDICT_RANK: Record<Verdict, number> = { 'No-go': 0, Caution: 1, Go: 2 };
const MAX_STEPS = 6;

export function verdictFor(score: number): Verdict {
  if (score >= CONFIG.verdict.go) return 'Go';
  if (score >= CONFIG.verdict.caution) return 'Caution';
  return 'No-go';
}

/**
 * 100 minus deductions, with each rule type capped at maxDeductionPerRule. Below the Caution line the
 * score falls more and more slowly instead of hitting 0, so two bad releases can still be compared.
 * The curve meets the straight line exactly at the Caution line, so it never changes a verdict.
 */
export function scoreFindings(findings: Finding[]): number {
  const perRule = new Map<RuleId, number>();
  for (const f of findings) perRule.set(f.id, (perRule.get(f.id) ?? 0) + f.deduction);
  let total = 0;
  for (const sum of perRule.values()) total += Math.min(sum, CONFIG.maxDeductionPerRule);
  const line = CONFIG.verdict.caution;
  return total <= 100 - line ? 100 - total : Math.floor((line * (100 - line)) / total);
}

function finding(id: RuleId, issueKey: string | null, detail: string, link: string): Finding {
  return { id, ...CONFIG.rules[id], issueKey, detail, link };
}

// Short names for the "not checked" lines.
const LABELS: Record<RuleId, string> = {
  'done-pr-unmerged': 'Unmerged PRs on Done issues',
  'failing-build': 'Build status',
  'open-blocker-bug': 'Critical bugs',
  'merged-no-approvals': 'PR approvals',
  'no-linked-code': 'Linked code',
  'not-started-near-release': 'Unfinished work near the release date',
  'large-pr': 'PR size',
  'no-release-docs': 'Release notes',
};

const count = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;

function skipped(id: RuleId, reasons: string[], issueKeys: string[] = [], unit: [string, string] = ['issue', 'issues']): NotEvaluated {
  const reason = reasons.join('; ');
  const scope = issueKeys.length ? ` (${count(issueKeys.length, unit)})` : '';
  return { id, title: CONFIG.rules[id].title, reason, summary: `${LABELS[id]}: ${reason}${scope}`, issueKeys };
}

/** Whole calendar days from now to the date. Negative when the date has passed. */
// ponytail: days are counted in UTC, so the window can be off by one near midnight. Use the site's timezone if that matters.
function daysUntil(date: string, now: Date): number {
  return Math.round((Date.parse(date) - Date.parse(now.toISOString().slice(0, 10))) / DAY_MS);
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
const BUILD_WORDS: Record<DevContext['latestBuild'], string | null> = {
  passed: 'build passing',
  failed: 'build failing',
  pending: 'build running',
  unknown: null,
};

// Each detail is a short phrase that reads after "READY-5: ". Several phrases for one issue are joined with "; ".
function checkIssue(issue: ReleaseIssue, daysLeft: number | null): Finding[] {
  if (issue.statusCategory === 'Done') return [];
  const found: Finding[] = [];
  const bug = isOpenCriticalBug(issue);
  if (bug) found.push(finding('open-blocker-bug', issue.key, `${issue.priority} bug, still ${issue.status}`, issue.link));
  if (daysLeft !== null && daysLeft <= CONFIG.nearReleaseDays) {
    const when = daysLeft < 0 ? `was ${days(-daysLeft)} ago` : daysLeft === 0 ? 'is today' : `is in ${days(daysLeft)}`;
    // The bug phrase already gives the status.
    found.push(finding('not-started-near-release', issue.key, `${bug ? '' : `still ${issue.status}, `}release date ${when}`, issue.link));
  }
  return found;
}

const prName = (pr: Pick<PullRequest, 'number' | 'title'>) => (pr.number ? `PR #${pr.number}` : pr.title ? `PR "${pr.title}"` : 'its PR');

function prFinding(id: RuleId, issue: ReleaseIssue, pr: PullRequest, dev: DevContext, detail: string): Finding {
  return {
    ...finding(id, issue.key, detail, pr.url ?? issue.link),
    pr: { number: pr.number, title: pr.title, url: pr.url, repo: pr.repo, state: pr.state },
    build: dev.latestBuild,
  };
}

function checkDev(issue: ReleaseIssue, dev: DevContext): Finding[] {
  if (!dev.hasCode) {
    // Work that isn't finished may simply not have any code yet.
    return issue.statusCategory === 'Done' && CONFIG.codeIssueTypes.includes(issue.type.toLowerCase())
      ? [finding('no-linked-code', issue.key, 'Done, but no linked code', issue.link)]
      : [];
  }

  const found: Finding[] = [];
  // A failing build gets its own phrase, so it isn't repeated here.
  const build = dev.latestBuild === 'failed' ? null : BUILD_WORDS[dev.latestBuild];
  const buildNote = build ? ` (${build})` : '';
  if (issue.statusCategory === 'Done') {
    const unmerged = dev.pullRequests.find((p) => p.state === 'open' || p.state === 'draft');
    if (unmerged) {
      const state = unmerged.state === 'draft' ? 'a draft' : 'open';
      found.push(prFinding('done-pr-unmerged', issue, unmerged, dev, `Done, but ${prName(unmerged)} is still ${state}${buildNote}`));
    } else if (dev.hasOpenPr) {
      found.push({ ...finding('done-pr-unmerged', issue.key, `Done, but its PR is still open${buildNote}`, issue.link), build: dev.latestBuild });
    }
  }

  if (dev.latestBuild === 'failed') {
    // Builds are linked to the issue, so a PR is only named when there is no doubt which one it is.
    const pr = dev.pullRequests.length === 1 ? dev.pullRequests[0] : undefined;
    found.push(
      pr
        ? prFinding('failing-build', issue, pr, dev, `build failing on ${prName(pr)}`)
        : { ...finding('failing-build', issue.key, 'latest build failing', dev.buildUrl ?? issue.link), build: 'failed' },
    );
  }
  return found;
}

function checkPullRequest(issue: ReleaseIssue, pr: PullRequest, dev: DevContext): Finding[] {
  const found: Finding[] = [];
  if (pr.state === 'merged' && pr.approvals === 0) {
    found.push(prFinding('merged-no-approvals', issue, pr, dev, `${prName(pr)} merged without review`));
  }
  if (pr.state !== 'declined' && pr.filesChanged !== null && pr.filesChanged > CONFIG.largePrFiles) {
    found.push(prFinding('large-pr', issue, pr, dev, `${prName(pr)} changes ${pr.filesChanged} files`));
  }
  return found;
}

/** Dev rules that this issue's data can't answer, with the reason. */
function devGaps(issue: ReleaseIssue, dev: DevContext | undefined): [RuleId, string][] {
  if (!dev) {
    const relevant = DEV_RULES.filter((id) => issue.statusCategory === 'Done' || !DONE_ONLY_RULES.includes(id));
    return relevant.map((id) => [id, 'no development data available']);
  }
  if (!dev.hasCode) return [];
  const gaps: [RuleId, string][] = [];
  const prs = dev.pullRequests;
  if (issue.statusCategory === 'Done' && (prs.some((p) => p.state === 'unknown') || (!dev.prDetailsKnown && dev.hasOpenPr === null))) {
    gaps.push(['done-pr-unmerged', 'PR state not available']);
  }
  if (dev.latestBuild === 'pending') gaps.push(['failing-build', 'latest build still running']);
  if (dev.latestBuild === 'unknown') gaps.push(['failing-build', 'no build result in Jira or Teamwork Graph']);
  if (!dev.prDetailsKnown || prs.some((p) => p.state === 'unknown' || (p.state === 'merged' && p.approvals === null))) {
    gaps.push(['merged-no-approvals', 'not available from Teamwork Graph']);
  }
  if (!dev.prDetailsKnown || prs.some((p) => p.state !== 'declined' && p.filesChanged === null)) {
    gaps.push(['large-pr', 'file counts not available']);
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

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A Markdown link. Brackets in the text would end it early, so they are dropped. Links come only from the data. */
export const mdLink = (text: string, url: string) => (url ? `[${text.replace(/[[\]]/g, '')}](${url})` : text);
const VERSION = 'version'; // Group key for findings about the version itself.
const groupKey = (f: Finding) => f.issueKey ?? VERSION;
const points = (findings: Finding[]) => findings.reduce((n, f) => n + f.deduction, 0);

function byGroup(findings: Finding[]): Map<string, Finding[]> {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) groups.set(groupKey(f), [...(groups.get(groupKey(f)) ?? []), f]);
  return groups;
}

/** Joins an issue's phrases. A failing build on a PR that another phrase already names just says "build failing", last. */
function riskText(group: Finding[]): string {
  const named = (f: Finding) => f.id === 'failing-build' && f.pr && group.some((o) => o !== f && o.pr?.url === f.pr?.url && o.pr?.number === f.pr?.number);
  return [...group.filter((f) => !named(f)).map((f) => f.detail), ...group.filter(named).map(() => 'build failing')].join('; ');
}

/** One line per issue, most severe first, then the most points. */
function toRisks(findings: Finding[], issues: ReleaseIssue[]): Risk[] {
  const byKey = new Map(issues.map((i) => [i.key, i]));
  const risks = [...byGroup(findings)].map(([key, group]): Risk => {
    const issue = byKey.get(key);
    const text = capitalize(riskText(group));
    const link = issue?.link ?? group[0].link;
    const severity = group.reduce((s, f) => (SEVERITY_ORDER[f.severity] < SEVERITY_ORDER[s] ? f.severity : s), group[0].severity);
    const prs = new Map<string, { number: string | null; url: string }>();
    for (const f of group) if (f.pr?.url) prs.set(f.pr.url, { number: f.pr.number, url: f.pr.url });
    return {
      issueKey: issue?.key ?? null,
      link,
      severity,
      points: points(group),
      text,
      prs: [...prs.values()],
      assignee: issue?.assignee ?? null,
      line: [`${mdLink(issue?.key ?? 'Release', link)}: ${text}`, ...[...prs.values()].map((p) => mdLink(p.number ? `PR #${p.number}` : 'PR', p.url))].join(' · '),
    };
  });
  return risks.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.points - a.points);
}

const prRef = (f: Finding) => (f.pr ? prName(f.pr) : 'its PR');
const FIXES: Record<RuleId, (f: Finding) => string> = {
  'open-blocker-bug': () => 'fix and close the bug',
  'done-pr-unmerged': (f) => `merge ${prRef(f)}, or reopen the issue`,
  'failing-build': () => 'get the build passing',
  'merged-no-approvals': (f) => `get ${prRef(f)} reviewed`,
  'no-linked-code': () => 'link its code, or confirm it needed none',
  'not-started-near-release': () => 'finish it, or move it out of the release',
  'large-pr': (f) => `split ${prRef(f)}`,
  'no-release-docs': () => 'link release notes or a docs page to the version',
};

function describeFix(keys: string[], group: Finding[], gate: boolean): string {
  if (gate) return `${keys.join(', ')}: fix and close the critical bug${keys.length > 1 ? 's' : ''}`;
  const fixes = [...new Set(group.map((f) => FIXES[f.id](f)))].join('; ');
  return keys.length ? `${keys[0]}: ${fixes}` : capitalize(fixes);
}

/**
 * Greedy: each step takes the fix that leaves the best verdict, then the best score. Fixing an issue removes all
 * of its findings. The critical bugs are one step, because the gate only clears when all of them are fixed.
 */
function toPathToGo(findings: Finding[], gates: Gate[], issues: ReleaseIssue[], laterVersion: string | null): Step[] {
  const gated = new Set(gates.flatMap((g) => g.issueKeys));
  const groups = byGroup(findings);
  // Unfinished work can't be "fixed" before the release, only finished or moved, so it is one step for all of it.
  const unfinished = new Set(issues.filter((i) => i.statusCategory !== 'Done' && !gated.has(i.key) && groups.has(i.key)).map((i) => i.key));
  const candidates: { keys: string[]; group: Finding[]; gate: boolean; fix?: string }[] = [];
  if (gated.size) {
    candidates.push({ keys: [...gated], group: [...gated].flatMap((k) => groups.get(k) ?? []), gate: true });
  }
  for (const [key, group] of groups) {
    if (!gated.has(key) && !unfinished.has(key)) candidates.push({ keys: key === VERSION ? [] : [key], group, gate: false });
  }
  const toMove = issues.map((i) => i.key).filter((k) => unfinished.has(k));
  if (toMove.length) {
    // A suggestion only: ReadyLens never changes Jira.
    const fix = `Move unfinished work to ${laterVersion ?? 'a later release'}: ${toMove.join(', ')}`;
    candidates.push({ keys: toMove, group: toMove.flatMap((k) => groups.get(k) ?? []), gate: false, fix });
  }

  const steps: Step[] = [];
  let remaining = findings;
  let gateOpen = gated.size > 0;
  while (candidates.length && steps.length < MAX_STEPS && (gateOpen || verdictFor(scoreFindings(remaining)) !== 'Go')) {
    const outcomes = candidates.map((c) => {
      const left = remaining.filter((f) => !c.group.includes(f));
      const scoreAfter = scoreFindings(left);
      const verdictAfter: Verdict = gateOpen && !c.gate ? 'No-go' : verdictFor(scoreAfter);
      return { c, left, scoreAfter, verdictAfter };
    });
    // The gate step always comes first: nothing else matters while it is open.
    const gateStep = gateOpen ? outcomes.find((o) => o.c.gate) : undefined;
    const best = gateStep ?? outcomes.reduce((a, b) =>
      (VERDICT_RANK[b.verdictAfter] - VERDICT_RANK[a.verdictAfter] || b.scoreAfter - a.scoreAfter || points(b.c.group) - points(a.c.group)) > 0 ? b : a,
    );
    steps.push({ issueKeys: best.c.keys, fix: best.c.fix ?? describeFix(best.c.keys, best.c.group, best.c.gate), scoreAfter: best.scoreAfter, verdictAfter: best.verdictAfter });
    remaining = best.left;
    if (best.c.gate) gateOpen = false;
    candidates.splice(candidates.indexOf(best.c), 1);
  }

  return steps;
}

/** The assignees of the issues in the findings, most points at stake first. Grouped by account, never by name. */
function whoToChase(risks: Risk[]): Chase[] {
  const groups = new Map<string, Chase>();
  const links = new Map(risks.map((r) => [r.issueKey, r.link]));
  for (const risk of risks) {
    if (!risk.issueKey) continue;
    const id = risk.assignee?.accountId ?? '';
    const group = groups.get(id) ?? { assignee: risk.assignee, issueKeys: [], points: 0, line: '' };
    group.issueKeys.push(risk.issueKey);
    group.points += risk.points;
    groups.set(id, group);
  }
  for (const c of groups.values()) {
    // Rovo turns links into smart links, and profile links don't resolve, so the name stays plain text.
    const keys = c.issueKeys.map((k) => mdLink(k, links.get(k) ?? '')).join(', ');
    c.line = c.assignee ? `${c.assignee.name.replace(/[[\]]/g, '')}: ${keys}` : `Unassigned: ${keys} (needs an owner)`;
  }
  return [...groups.values()].sort((a, b) => b.points - a.points || b.issueKeys.length - a.issueKeys.length);
}

export function evaluateRelease({ version, issues, dev, hasReleaseDocs, now, laterVersion = null }: EngineInput): ConfidenceResult {
  const all: Finding[] = [];
  const skips: NotEvaluated[] = [];
  const daysLeft = version.releaseDate ? daysUntil(version.releaseDate, now) : null;
  const seenPrs = new Set<string>(); // A PR linked to several issues is only penalised once.
  // One line per rule, however many issues it couldn't run for.
  const gaps = new Map<RuleId, { reasons: Set<string>; keys: string[] }>();

  for (const issue of issues) {
    all.push(...checkIssue(issue, daysLeft));
    const context = dev[issue.key];
    for (const [id, reason] of devGaps(issue, context)) {
      const gap = gaps.get(id) ?? { reasons: new Set(), keys: [] };
      gap.reasons.add(reason);
      if (!gap.keys.includes(issue.key)) gap.keys.push(issue.key);
      gaps.set(id, gap);
    }
    if (!context) continue;
    all.push(...checkDev(issue, context));
    for (const pr of context.pullRequests) {
      const id = pr.url ?? `${pr.repo}#${pr.number}|${pr.title}`;
      if (seenPrs.has(id)) continue;
      seenPrs.add(id);
      all.push(...checkPullRequest(issue, pr, context));
    }
  }

  for (const [id, { reasons, keys }] of gaps) {
    skips.push(skipped(id, [...reasons], keys, id === 'merged-no-approvals' ? ['issue with PRs', 'issues with PRs'] : undefined));
  }
  if (daysLeft === null) {
    skips.push(skipped('not-started-near-release', ['the version has no release date']));
  }
  if (hasReleaseDocs === null) {
    skips.push(skipped('no-release-docs', ["the version's related work could not be read"]));
  } else if (!hasReleaseDocs) {
    all.push(finding('no-release-docs', null, `no release notes or docs page linked to ${version.name}`, version.link));
  }

  const enabled = ({ id }: { id: RuleId }) => !CONFIG.disabledRules.includes(id);
  const findings = all.filter(enabled);
  const notEvaluated = skips.filter(enabled);
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.deduction - a.deduction);
  const score = scoreFindings(findings);
  const gates = checkGates(issues);
  const verdict = gates.length ? 'No-go' : verdictFor(score);
  const risks = toRisks(findings, issues);
  return { score, verdict, gates, findings, notEvaluated, chase: whoToChase(risks), risks, pathToGo: toPathToGo(findings, gates, issues, laterVersion) };
}
