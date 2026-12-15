import { invoke, rovo } from '@forge/bridge';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Link,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  User,
  xcss,
} from '@forge/react';
import React, { useEffect, useRef, useState } from 'react';
import type { ReleaseNotesDraft } from '../engine/notes';
import type { ConfidenceResult, ReleaseVersion, Severity, Verdict } from '../engine/types';

type Failure = { error: { code: string; message: string } };
type Versions = { projectKey: string; versions: { name: string; releaseDate: string | null }[]; defaultVersion: string | null };
type Readiness = {
  projectKey: string;
  version: ReleaseVersion;
  issueCount: number;
  summaries: Record<string, string>;
  teamworkGraphIssues: number;
  result: ConfidenceResult;
  notes: ReleaseNotesDraft;
};
type Space = { id: string; key: string; name: string };
type Published = { title: string; url: string | null; created: boolean; version: number | null; previousVersion: number | null };
type Option = { label: string; value: string };

const AGENT = { type: 'forge', agentKey: 'readylens-agent', agentName: 'ReadyLens' } as const;
const EMOJI: Record<Verdict, string> = { Go: '🟢', Caution: '🟡', 'No-go': '🔴' };
const SEVERITY: Record<Severity, 'removed' | 'moved' | 'default'> = { high: 'removed', medium: 'moved', low: 'default' };
const VERDICT: Record<Verdict, 'removed' | 'moved' | 'success'> = { Go: 'success', Caution: 'moved', 'No-go': 'removed' };
// Teamwork Graph outages have lasted about a minute, so the page tries again on its own.
const RETRY_SECONDS = [5, 15, 30];
const card = xcss({ padding: 'space.200', borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius' });

/** Calls a resolver. Expected failures come back as { error }, anything else is thrown and shown the same way. */
async function call<T>(name: string, payload?: Record<string, string | boolean>): Promise<T | Failure> {
  try {
    return (await invoke(name, payload)) as T | Failure;
  } catch (e) {
    return { error: { code: 'UNEXPECTED', message: e instanceof Error ? e.message : 'Something went wrong.' } };
  }
}
const failed = (r: unknown): r is Failure => typeof r === 'object' && r !== null && 'error' in r;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading size="small">{title}</Heading>
        {children}
      </Stack>
    </Box>
  );
}

function Verdict({ data }: { data: Readiness }) {
  const { result, version, issueCount } = data;
  const provisional = result.notEvaluated.length > 0 && result.gates.length === 0;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Heading size="large">{`${EMOJI[result.verdict]} ${result.score}/100`}</Heading>
        <Lozenge appearance={VERDICT[result.verdict]} isBold>
          {result.verdict.toUpperCase()}
        </Lozenge>
        {provisional ? <Lozenge appearance="information">PROVISIONAL</Lozenge> : null}
      </Inline>
      <Text>
        <Link href={version.link} openNewTab>
          {version.name}
        </Link>
        {` · ${version.releaseDate ? `release date ${version.releaseDate}` : 'no release date'} · ${issueCount} issues`}
      </Text>
    </Stack>
  );
}

function Risks({ data }: { data: Readiness }) {
  const head = {
    cells: ['Issue', 'Summary', 'Findings', 'PR', 'Severity'].map((content) => ({ key: content, content })),
  };
  const gated = new Set(data.result.gates.flatMap((g) => g.issueKeys));
  const rows = data.result.risks.map((r) => ({
    key: r.issueKey ?? 'release',
    cells: [
      { key: 'issue', content: <Link href={r.link} openNewTab>{r.issueKey ?? data.version.name}</Link> },
      { key: 'summary', content: <Text>{r.issueKey ? (data.summaries[r.issueKey] ?? '') : 'Release notes / docs'}</Text> },
      { key: 'findings', content: <Text>{r.text}</Text> },
      {
        key: 'pr',
        content: (
          <Inline space="space.050">
            {r.prs.map((p) => (
              <Link key={p.url} href={p.url} openNewTab>
                {p.number ? `PR #${p.number}` : 'PR'}
              </Link>
            ))}
          </Inline>
        ),
      },
      {
        key: 'severity',
        content:
          r.issueKey && gated.has(r.issueKey) ? (
            <Lozenge appearance="removed" isBold>
              BLOCKER
            </Lozenge>
          ) : (
            <Lozenge appearance={SEVERITY[r.severity]}>{r.severity.toUpperCase()}</Lozenge>
          ),
      },
    ],
  }));
  return <DynamicTable head={head} rows={rows} rowsPerPage={10} emptyView={<Text>The checks that ran found no risks.</Text>} />;
}

function Publish({ projectKey, versionName }: { projectKey: string; versionName: string }) {
  const [spaces, setSpaces] = useState<Option[] | null>(null);
  const [space, setSpace] = useState<Option | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Published | Failure | null>(null);

  useEffect(() => {
    call<{ spaces: Space[] }>('getSpaces').then((r) => {
      if (failed(r)) return setOutcome(r);
      setSpaces(r.spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id })));
    });
  }, []);
  useEffect(() => setOutcome(null), [versionName]);

  const publish = async () => {
    if (!space) return;
    setBusy(true);
    setOutcome(await call<Published>('publishReport', { versionName, spaceId: space.value }));
    setBusy(false);
  };

  return (
    <Section title="Publish report to Confluence">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Box xcss={xcss({ width: '320px' })}>
          <Select
            inputId="space"
            placeholder={spaces ? 'Choose a space' : 'Loading spaces…'}
            isLoading={!spaces}
            options={spaces ?? []}
            value={space}
            onChange={(o: Option | null) => setSpace(o)}
          />
        </Box>
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={!space} onClick={publish}>
          Publish report
        </LoadingButton>
      </Inline>
      {spaces && spaces.length === 0 ? <Text>No Confluence spaces you can see.</Text> : null}
      {outcome && failed(outcome) ? (
        <SectionMessage appearance="error" title="Couldn't publish">
          <Text>{outcome.error.message}</Text>
        </SectionMessage>
      ) : null}
      {outcome && !failed(outcome) ? (
        <SectionMessage appearance="success" title={
            outcome.created
              ? 'Report published'
              : `Report updated${outcome.version ? `: version ${outcome.previousVersion} → ${outcome.version}` : ' with a new version'}`
          }
        >
          <Text>
            {outcome.url ? (
              <Link href={outcome.url} openNewTab>
                {outcome.title}
              </Link>
            ) : (
              outcome.title
            )}
          </Text>
        </SectionMessage>
      ) : null}
      <Text>{`Project ${projectKey}. Pages are named "Release readiness: <version>: <date>"; publishing again on the same day adds a new version.`}</Text>
    </Section>
  );
}

function Report({ data, retryIn }: { data: Readiness; retryIn: number | null }) {
  const { result } = data;
  return (
    <Stack space="space.200">
      {result.gates.length ? (
        <SectionMessage appearance="error" title="Gate: No-go whatever the score">
          {result.gates.map((g) => (
            <Text key={g.id}>{g.reason}</Text>
          ))}
        </SectionMessage>
      ) : null}
      {data.teamworkGraphIssues === 0 ? (
        <SectionMessage appearance="warning" title="Teamwork Graph returned no development data">
          <Text>
            {`ReadyLens used Jira's development fields instead, so PR details and approvals aren't checked. ${
              retryIn !== null ? `Trying Teamwork Graph again in ${retryIn} s…` : 'Refresh in a minute to try again.'
            }`}
          </Text>
        </SectionMessage>
      ) : null}
      <Section title="Top risks">
        <Risks data={data} />
      </Section>
      {result.pathToGo.length ? (
        <Section title="Path to Go">
          <List type="ordered">
            {result.pathToGo.map((s) => (
              <ListItem key={s.fix}>
                <Text>{`${s.fix} → ${s.scoreAfter}/100 (${s.verdictAfter})`}</Text>
              </ListItem>
            ))}
          </List>
        </Section>
      ) : null}
      {result.chase.length ? (
        <Section title="Who to chase">
          <Stack space="space.100">
            {result.chase.map((c) => (
              <Inline key={c.assignee?.accountId ?? 'unassigned'} space="space.100" alignBlock="center">
                {c.assignee ? <User accountId={c.assignee.accountId} /> : <Text>Unassigned (needs an owner)</Text>}
                <Text>{c.issueKeys.join(', ')}</Text>
              </Inline>
            ))}
          </Stack>
        </Section>
      ) : null}
      {result.notEvaluated.length ? (
        <Section title="Not checked">
          <List type="unordered">
            {result.notEvaluated.map((n) => (
              <ListItem key={n.id}>
                <Text>{n.summary}</Text>
              </ListItem>
            ))}
          </List>
        </Section>
      ) : null}
    </Stack>
  );
}

function App() {
  const [versions, setVersions] = useState<Versions | Failure | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<Readiness | Failure | null>(null);
  const [rovoEnabled, setRovoEnabled] = useState(false);

  useEffect(() => {
    call<Versions>('getVersions').then((r) => {
      setVersions(r);
      if (!failed(r)) setSelected(r.defaultVersion);
    });
    rovo.isEnabled().then(setRovoEnabled, () => setRovoEnabled(false));
  }, []);

  const [retryIn, setRetryIn] = useState<number | null>(null);
  const run = useRef(0); // Ignores answers and retries from an earlier load.

  /** fresh skips the server's cache. A retry keeps the current result on screen until the new one arrives. */
  const load = (versionName: string, fresh: boolean, attempt = 0) => {
    const id = attempt ? run.current : ++run.current;
    if (!attempt) setReadiness(null);
    setRetryIn(null);
    call<Readiness>('getReadiness', { versionName, fresh }).then((r) => {
      if (id !== run.current) return;
      setReadiness(r);
      if (failed(r) || r.teamworkGraphIssues > 0 || attempt >= RETRY_SECONDS.length) return;
      let left = RETRY_SECONDS[attempt];
      setRetryIn(left);
      const tick = setInterval(() => {
        if (id !== run.current) return clearInterval(tick);
        left -= 1;
        setRetryIn(left);
        if (left > 0) return;
        clearInterval(tick);
        load(versionName, true, attempt + 1);
      }, 1000);
    });
  };
  useEffect(() => {
    if (selected) load(selected, false);
  }, [selected]);

  if (!versions) return <Spinner label="Loading versions" />;
  if (failed(versions)) {
    return (
      <SectionMessage appearance="error" title="Couldn't read this project's versions">
        <Text>{versions.error.message}</Text>
      </SectionMessage>
    );
  }
  if (!versions.versions.length) {
    return <EmptyState header="No unreleased versions" description="Create a fix version in this project's Releases, add issues to it, then come back." />;
  }

  const options = versions.versions.map((v) => ({ label: v.releaseDate ? `${v.name} (${v.releaseDate})` : v.name, value: v.name }));
  const ask = () =>
    selected &&
    rovo.open({ ...AGENT, prompt: `Is release ${selected} in project ${versions.projectKey} ready to ship?` }).catch(() => setRovoEnabled(false));

  return (
    <Stack space="space.300">
      <Inline space="space.100" alignBlock="center" shouldWrap spread="space-between">
        <Box xcss={xcss({ width: '320px' })}>
          <Select
            inputId="version"
            options={options}
            value={options.find((o) => o.value === selected) ?? null}
            onChange={(o: Option | null) => o && setSelected(o.value)}
          />
        </Box>
        <Inline space="space.100">
          <Button onClick={() => selected && load(selected, true)} isDisabled={!readiness}>
            Refresh
          </Button>
          {rovoEnabled ? (
            <Button appearance="discovery" onClick={ask}>
              Ask ReadyLens
            </Button>
          ) : null}
        </Inline>
      </Inline>
      {!readiness ? <Spinner label="Checking the release" /> : null}
      {readiness && failed(readiness) ? (
        <SectionMessage appearance="error" title="Couldn't check this release">
          <Text>{readiness.error.message}</Text>
        </SectionMessage>
      ) : null}
      {readiness && !failed(readiness) ? (
        <Stack space="space.300">
          <Verdict data={readiness} />
          <Report data={readiness} retryIn={retryIn} />
          <Publish projectKey={readiness.projectKey} versionName={readiness.version.name} />
        </Stack>
      ) : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
