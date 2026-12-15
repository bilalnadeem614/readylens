export type Severity = 'high' | 'medium' | 'low';

export type RuleId =
  | 'done-pr-unmerged'
  | 'failing-build'
  | 'open-blocker-bug'
  | 'merged-no-approvals'
  | 'no-linked-code'
  | 'not-started-near-release'
  | 'large-pr'
  | 'no-release-docs';

export interface Finding {
  id: RuleId;
  severity: Severity;
  issueKey: string | null; // null for version-level findings (no-release-docs)
  title: string;
  detail: string;
  link: string;
  deduction: number;
  pr?: Pick<PullRequest, 'number' | 'title' | 'url' | 'repo' | 'state'>;
  build?: BuildStatus;
}

/** One line per check that couldn't run. issueKeys lists the issues it couldn't run for. */
export interface NotEvaluated {
  id: RuleId;
  title: string;
  reason: string;
  /** Ready to show, for example "PR approvals: not available from Teamwork Graph (10 issues with PRs)". */
  summary: string;
  issueKeys: string[];
}

export interface Person {
  name: string;
  accountId: string;
  /** Jira profile page. */
  link: string;
}

/** Someone to chase, with the issues in the findings that they're assigned. */
export interface Chase {
  assignee: Person | null; // null = these issues are unassigned
  issueKeys: string[];
  /** Points those issues cost the release. */
  points: number;
  /** Ready-made Markdown for chat, for example "Ryan Lee: [READY-18](link), [READY-19](link)". */
  line: string;
}

/** All findings for one issue, as one line. issueKey null = the version itself. */
export interface Risk {
  issueKey: string | null;
  link: string;
  severity: Severity;
  points: number;
  /** For example "Highest bug, still In Progress; build failing on PR #10". */
  text: string;
  /** PRs with a URL from the source. A PR without one is only named in the text. */
  prs: { number: string | null; url: string }[];
  assignee: Person | null;
  /** Ready-made Markdown, for example "[READY-19](link): text · [PR #10](url)". */
  line: string;
}

/** One fix on the way to Go, in the order that recovers the most. */
export interface Step {
  issueKeys: string[];
  fix: string;
  scoreAfter: number;
  verdictAfter: Verdict;
}

export type Verdict = 'Go' | 'Caution' | 'No-go';

/** A hard stop that forces No-go, whatever the score is. */
export interface Gate {
  id: 'open-critical-bug';
  reason: string;
  issueKeys: string[];
}

export interface ConfidenceResult {
  score: number;
  verdict: Verdict;
  gates: Gate[];
  findings: Finding[];
  notEvaluated: NotEvaluated[];
  chase: Chase[];
  risks: Risk[];
  /** Fixes that would recover the most, until Go. Only covers checks that ran. */
  pathToGo: Step[];
}

export interface ReleaseIssue {
  id: string;
  key: string;
  summary: string;
  status: string;
  statusCategory: 'To Do' | 'In Progress' | 'Done';
  type: string;
  priority: string | null;
  assignee: Person | null;
  updated: string;
  link: string;
}

export interface ReleaseVersion {
  name: string;
  releaseDate: string | null; // yyyy-mm-dd
  released: boolean;
  link: string;
}

export type BuildStatus = 'passed' | 'failed' | 'pending' | 'unknown';

export interface PullRequest {
  number: string | null;
  title: string;
  /** Exactly as the source gave it. null = the source gave none, so there is nothing to link. */
  url: string | null;
  /** owner/name, read from the URL. */
  repo: string | null;
  state: 'open' | 'draft' | 'merged' | 'declined' | 'unknown';
  approvals: number | null; // null = the source doesn't say
  filesChanged: number | null; // null = the source doesn't say
}

export interface DevContext {
  source: 'teamwork-graph' | 'jira-dev-jql';
  hasCode: boolean;
  pullRequests: PullRequest[];
  /** False when the issue may have PRs that the source can't describe. */
  prDetailsKnown: boolean;
  hasOpenPr: boolean | null; // null = the source doesn't say
  latestBuild: BuildStatus;
  buildUrl: string | null;
}

export interface EngineInput {
  version: ReleaseVersion;
  issues: ReleaseIssue[];
  /** Keyed by issue key. A missing key means "unknown", not "no code". */
  dev: Record<string, DevContext>;
  /** Is a release notes or docs page linked to the version? null = could not check. */
  hasReleaseDocs: boolean | null;
  now: Date;
  /** The next unreleased version after this one, to suggest moving unfinished work to. null = none. */
  laterVersion?: string | null;
}
