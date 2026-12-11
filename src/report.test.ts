import { expect, it } from 'vitest';
import { draftReleaseNotes } from './engine/notes';
import { evaluateRelease } from './engine/rules';
import type { DevContext, ReleaseIssue } from './engine/types';
import { buildReport, reportTitle } from './report';

const version = { name: 'v2.4', releaseDate: '2026-12-15', released: false, link: 'https://x/projects/READY/versions/10' };
const now = new Date('2026-12-11T09:30:00Z');
const issue = (o: Partial<ReleaseIssue>): ReleaseIssue => ({
  id: '1', key: 'READY-1', summary: 'Checkout', status: 'Done', statusCategory: 'Done', type: 'Story', priority: 'Medium', assignee: null, updated: '', link: 'https://x/browse/READY-1', ...o,
});
const dev = (o: Partial<DevContext> = {}): DevContext => ({
  source: 'teamwork-graph', hasCode: true, pullRequests: [], prDetailsKnown: true, hasOpenPr: false, latestBuild: 'passed', buildUrl: null, ...o,
});
const kevin = { name: 'Kevin <Campbell>', accountId: 'k1', link: 'https://x/jira/people/k1' };

function report(issues: ReleaseIssue[], devs: Record<string, DevContext>, hasReleaseDocs: boolean | null = true) {
  const result = evaluateRelease({ version, issues, dev: devs, hasReleaseDocs, now });
  return { result, html: buildReport({ projectKey: 'READY', version, issues, result, notes: draftReleaseNotes(issues, devs), now }) };
}

it('names the page by version and date', () => {
  expect(reportTitle(version, now)).toBe('Release readiness: v2.4: 2026-12-11');
});

it('holds the verdict, gate, risks, path to Go, chase list, skipped checks and release notes', () => {
  const issues = [
    issue({ key: 'READY-5', summary: 'Pay with <cards> & wallets', link: 'https://x/browse/READY-5' }),
    issue({ key: 'READY-19', type: 'Bug', priority: 'Highest', status: 'In Progress', statusCategory: 'In Progress', link: 'https://x/browse/READY-19', assignee: kevin }),
  ];
  const { html } = report(issues, {
    'READY-5': dev({ pullRequests: [{ number: '1', title: 'PR', url: 'https://github.com/o/r/pull/1', repo: 'o/r', state: 'open', approvals: null, filesChanged: null }] }),
    'READY-19': dev({ hasCode: false, latestBuild: 'unknown' }),
  });
  expect(html).toContain('<ac:parameter ac:name="colour">Red</ac:parameter><ac:parameter ac:name="title">No-go</ac:parameter>');
  expect(html).toContain('<ac:structured-macro ac:name="warning">');
  expect(html).toContain('<td><ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Red</ac:parameter><ac:parameter ac:name="title">Blocker</ac:parameter>');
  expect(html).toContain('<a href="https://x/browse/READY-5">READY-5</a></td><td>Pay with &lt;cards&gt; &amp; wallets</td><td>Done, but PR #1 is still open (build passing)</td><td><a href="https://github.com/o/r/pull/1">PR #1</a></td>');
  expect(html).toContain('<h2>Path to Go</h2><ol><li>READY-19: fix and close the critical bug');
  expect(html).toContain('<a href="https://x/jira/people/k1">Kevin &lt;Campbell&gt;</a>: READY-19');
  expect(html).toContain('<h3>Features</h3><ul><li>Pay with &lt;cards&gt; &amp; wallets (<a href="https://x/browse/READY-5">READY-5</a>) <strong>⚠️ PR #1 not merged</strong></li></ul>');
  expect(html).toContain('<h3>Not included (unfinished)</h3>');
  expect(html).not.toContain('Provisional'); // a gate already decided the verdict
  expect(html).not.toMatch(/<(?!\/?(p|a|strong|em|h2|h3|ul|ol|li|table|tbody|tr|th|td|ac:structured-macro|ac:parameter|ac:rich-text-body)[ >])/);
});

it('only links to URLs from the data', () => {
  const { html } = report(
    [issue({}), issue({ key: 'READY-2', link: 'https://x/browse/READY-2' })],
    { 'READY-1': dev({ pullRequests: [{ number: '7', title: 'PR', url: null, repo: null, state: 'open', approvals: null, filesChanged: null }] }), 'READY-2': dev() },
    false,
  );
  expect(html).toContain('<a href="https://x/projects/READY/versions/10">v2.4</a></td><td>Release notes / docs</td>');
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  expect(new Set(hrefs)).toEqual(new Set(['https://x/projects/READY/versions/10', 'https://x/browse/READY-1', 'https://x/browse/READY-2']));
});

it('marks a clean but partly checked release as provisional', () => {
  const { result, html } = report([issue({})], { 'READY-1': dev({ pullRequests: [], prDetailsKnown: false, hasOpenPr: false }) });
  expect(result.verdict).toBe('Go');
  expect(html).toContain('Provisional');
  expect(html).toContain('<h2>Not checked</h2><ul><li>PR approvals: not available from Teamwork Graph (1 issue with PRs)');
  expect(html).toContain('The checks that ran found no risks.');
});
