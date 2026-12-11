import { expect, it } from 'vitest';
import { draftReleaseNotes } from './notes';
import type { DevContext, ReleaseIssue } from './types';

const issue = (key: string, type: string, statusCategory: ReleaseIssue['statusCategory'] = 'Done', status = 'Done'): ReleaseIssue => ({
  id: key, key, summary: `${type} ${key}`, status, statusCategory, type, priority: null, assignee: null, updated: '', link: `https://x/browse/${key}`,
});

it('groups Done work by type and leaves unfinished work out', () => {
  const notes = draftReleaseNotes([
    issue('R-1', 'Story'), issue('R-2', 'Bug'), issue('R-3', 'Task'), issue('R-4', 'New Feature'), issue('R-5', 'Sub-task'),
    issue('R-6', 'Bug', 'In Progress', 'In Review'), issue('R-7', 'Story', 'To Do', 'To Do'),
  ]);
  const keys = (items: { key: string }[]) => items.map((i) => i.key);
  expect(keys(notes.features)).toEqual(['R-1', 'R-4']);
  expect(notes.features[0].warnings).toEqual([]); // no dev data, no warning
  expect(keys(notes.fixes)).toEqual(['R-2']);
  expect(keys(notes.improvements)).toEqual(['R-3', 'R-5']);
  expect(notes.notIncluded).toEqual([
    { key: 'R-6', summary: 'Bug R-6', link: 'https://x/browse/R-6', status: 'In Review', line: '[R-6](https://x/browse/R-6) (In Review)' },
    { key: 'R-7', summary: 'Story R-7', link: 'https://x/browse/R-7', status: 'To Do', line: '[R-7](https://x/browse/R-7) (To Do)' },
  ]);
});

it("warns when Done work's code isn't shipped", () => {
  const dev = (o: Partial<DevContext>): DevContext => ({
    source: 'teamwork-graph', hasCode: true, pullRequests: [], prDetailsKnown: true, hasOpenPr: false, latestBuild: 'passed', buildUrl: null, ...o,
  });
  const pr = (number: string | null, state: 'open' | 'draft' | 'merged') => ({ number, title: 'PR', url: null, repo: null, state, approvals: null, filesChanged: null });
  const notes = draftReleaseNotes([issue('R-1', 'Story'), issue('R-2', 'Bug'), issue('R-3', 'Task'), issue('R-4', 'Task'), issue('R-5', 'Bug', 'To Do', 'To Do')], {
    'R-1': dev({ pullRequests: [pr('4', 'open'), pr(null, 'draft'), pr('5', 'merged')], latestBuild: 'failed' }),
    'R-2': dev({ pullRequests: [], prDetailsKnown: false, hasOpenPr: true }), // Jira only knows an open PR exists
    'R-3': dev({ pullRequests: [pr('6', 'merged')] }),
    'R-5': dev({ latestBuild: 'failed' }),
  });
  expect(notes.features[0].warnings).toEqual(['⚠️ PR #4 not merged', '⚠️ PR not merged', '⚠️ build failing']);
  expect(notes.fixes[0].line).toBe('[R-2](https://x/browse/R-2) ⚠️ PR not merged');
  expect(notes.fixes[0].warnings).toEqual(['⚠️ PR not merged']);
  expect(notes.improvements.map((i) => i.warnings)).toEqual([[], []]);
  expect(notes.notIncluded[0]).not.toHaveProperty('warnings');
});
