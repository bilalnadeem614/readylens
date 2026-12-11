import type { ReleaseIssue } from './types';

export interface NoteItem {
  key: string;
  summary: string;
  link: string;
}

export interface ReleaseNotesDraft {
  features: NoteItem[];
  fixes: NoteItem[];
  improvements: NoteItem[];
  /** Unfinished work, left out of the notes. */
  notIncluded: (NoteItem & { status: string })[];
}

const FEATURE_TYPES = ['story', 'feature', 'new feature', 'epic'];

/** Done issues grouped by type: bugs are fixes, stories and features are features, everything else improvements. */
export function draftReleaseNotes(issues: ReleaseIssue[]): ReleaseNotesDraft {
  const notes: ReleaseNotesDraft = { features: [], fixes: [], improvements: [], notIncluded: [] };
  for (const { key, summary, link, type, status, statusCategory } of issues) {
    const item = { key, summary, link };
    const kind = type.trim().toLowerCase();
    if (statusCategory !== 'Done') notes.notIncluded.push({ ...item, status });
    else if (kind === 'bug') notes.fixes.push(item);
    else if (FEATURE_TYPES.includes(kind)) notes.features.push(item);
    else notes.improvements.push(item);
  }
  return notes;
}
