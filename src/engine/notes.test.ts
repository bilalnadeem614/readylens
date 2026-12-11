import { expect, it } from 'vitest';
import { draftReleaseNotes } from './notes';
import type { ReleaseIssue } from './types';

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
  expect(keys(notes.fixes)).toEqual(['R-2']);
  expect(keys(notes.improvements)).toEqual(['R-3', 'R-5']);
  expect(notes.notIncluded).toEqual([
    { key: 'R-6', summary: 'Bug R-6', link: 'https://x/browse/R-6', status: 'In Review' },
    { key: 'R-7', summary: 'Story R-7', link: 'https://x/browse/R-7', status: 'To Do' },
  ]);
});
