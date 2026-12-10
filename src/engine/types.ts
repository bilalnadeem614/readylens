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
  pr?: Pick<PullRequest, 'number' | 'url' | 'state'>;
  build?: BuildStatus;
}

export interface NotEvaluated {
  id: RuleId;
  title: string;
  reason: string;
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
}

export interface ReleaseIssue {
  id: string;
  key: string;
  summary: string;
  status: string;
  statusCategory: 'To Do' | 'In Progress' | 'Done';
  type: string;
  priority: string | null;
  assignee: string | null;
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
  url: string;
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
}
