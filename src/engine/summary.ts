import type { ConfidenceResult, ReleaseVersion, Verdict } from './types';

const EMOJI: Record<Verdict, string> = { Go: '🟢', Caution: '🟡', 'No-go': '🔴' };
const MAX_RISKS = 7;
const MAX_STEPS = 3;

/** True when some checks were skipped and no gate already decided the verdict. */
export const isProvisional = (result: ConfidenceResult) => result.notEvaluated.length > 0 && result.gates.length === 0;

/**
 * The readiness answer as short Markdown, for clients with no ReadyLens prompt (MCP).
 * Built only from the result's own lines, so every link comes from the data.
 */
export function buildSummary(result: ConfidenceResult, version: ReleaseVersion): string {
  const head = [
    `${EMOJI[result.verdict]} ${result.verdict}`,
    `${result.score}/100`,
    `${version.name} (${version.releaseDate ? `release date ${version.releaseDate}` : 'no release date'})`,
    ...(isProvisional(result) ? ['provisional: some checks were skipped'] : []),
  ].join(' · ');
  const out = [head];
  const section = (title: string, lines: string[]) => {
    if (lines.length) out.push('', `**${title}**`, ...lines.map((l) => `- ${l}`));
  };

  section('Gates', result.gates.map((g) => g.reason));
  const risks = result.risks.slice(0, MAX_RISKS).map((r) => r.line);
  if (result.risks.length > MAX_RISKS) risks.push(`and ${result.risks.length - MAX_RISKS} more`);
  section('Top risks', risks.length ? risks : ['The checks that ran found no risks.']);
  section('Path to Go', result.pathToGo.slice(0, MAX_STEPS).map((s) => `${s.fix}: ${s.scoreAfter}/100 (${s.verdictAfter})`));
  section('Who to chase', result.chase.map((c) => c.line));
  section('Not checked', result.notEvaluated.map((n) => n.summary));
  return out.join('\n');
}
