import type { DevContext, ReleaseIssue } from './types';

export interface NoteItem {
  key: string;
  summary: string;
  link: string;
  /** For Done work whose code isn't shipped yet, for example "⚠️ PR #4 not merged". */
  warnings: string[];
  /** Ready-made Markdown for chat, for example "[READY-5](link) ⚠️ PR not merged". Rovo's smart card shows the title. */
  line: string;
}

export interface ReleaseNotesDraft {
  features: NoteItem[];
  fixes: NoteItem[];
  improvements: NoteItem[];
  /** Unfinished work, left out of the notes. */
  notIncluded: (Omit<NoteItem, 'warnings'> & { status: string })[];
}

const FEATURE_TYPES = ['story', 'feature', 'new feature', 'epic'];

function warningsFor(dev: DevContext | undefined): string[] {
  if (!dev) return [];
  const open = dev.pullRequests.filter((p) => p.state === 'open' || p.state === 'draft');
  const warnings = open.map((p) => (p.number ? `⚠️ PR #${p.number} not merged` : '⚠️ PR not merged'));
  if (!open.length && dev.hasOpenPr) warnings.push('⚠️ PR not merged');
  if (dev.latestBuild === 'failed') warnings.push('⚠️ build failing');
  return warnings;
}

/**
 * Done issues grouped by type: bugs are fixes, stories and features are features, everything else improvements.
 * Done work whose PR is still open or whose build fails gets a warning.
 */
export function draftReleaseNotes(issues: ReleaseIssue[], dev: Record<string, DevContext> = {}): ReleaseNotesDraft {
  const notes: ReleaseNotesDraft = { features: [], fixes: [], improvements: [], notIncluded: [] };
  for (const { key, summary, link, type, status, statusCategory } of issues) {
    if (statusCategory !== 'Done') {
      notes.notIncluded.push({ key, summary, link, status, line: `[${key}](${link}) (${status})` });
      continue;
    }
    const warnings = warningsFor(dev[key]);
    const item = { key, summary, link, warnings, line: [`[${key}](${link})`, ...warnings].join(' ') };
    const kind = type.trim().toLowerCase();
    if (kind === 'bug') notes.fixes.push(item);
    else if (FEATURE_TYPES.includes(kind)) notes.features.push(item);
    else notes.improvements.push(item);
  }
  return notes;
}
