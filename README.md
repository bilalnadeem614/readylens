# ReadyLens

> Jira says Done. ReadyLens checks if it really is.

## Links

- Demo video: https://youtu.be/pH80F4v1l_k
- [Install ReadyLens](https://developer.atlassian.com/console/install/ef48e616-a8d1-4cf2-83b6-c42f0cfd1be2?signature=AYABeF5VUEpRm4m9wBydHcs%2FZCUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBVqEIVraB%2BPAUzb0i5D3x0wAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNkEAfABQeSTQZqR3QIBEIA7Sg75AA6fNQDR0K8jpNDrGGwkFWc0EYEK%2Ft1vnLy1R7JIZprao9On0W7SVfbYoZRx8Sxj7GBayceC1icAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGPluEMs%2FN%2F8xsjnGQannc0AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMDN8kmII6iEHs%2F55AAgEQgDsGnS6Ie5g4dGIMmOo5WmG43ApAtP1GZOwWuNPfx3M34afXhYEzrI%2FXBSb3bL3yNeU4sKPSkGPth5u%2BVgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWc86Remlh7yjcKMAaTZPbkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxjMbiofCbZkuwHMnQCARCAO3WoOF7cDDQlrYUJaHjXgaCwGio%2Fs82FuXGuYr8YZbhDFYvT1MPPhKFAqKxVGxhWeMAa6rJdn5ubfr1%2FAgAAAAAMAAAQAAAAAAAAAAAAAAAAAHmCdjT6oy9Y9uIZiMPkD3r%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIhZk7VGd0kYI8vkfU5KQen7DtdIq5Ma9WiPCcGbBdXtBUbp57BGa8fWrVdCu636d9GNMqqSx4gIggSfTrtze3lrhU%3D&product=jira&product=confluence) (Jira + Confluence, for judges)
- Source code: https://github.com/bilalnadeem614/readylens
- Demo data repo: https://github.com/bilalnadeem614/nimbus-checkout
- Codegeist 2026 entry: Apps for Software Teams, bonus prize Best app with Atlassian MCP

Production runs v2.4.0. The install link installs ReadyLens for Jira and Confluence as one installation.

ReadyLens answers one question before you ship: **is this Jira release (fix version) really ready?**
It reads the release's issues and the code behind them (pull requests, reviews and builds from GitHub or Bitbucket, via Teamwork Graph), runs fixed risk checks, and gives you:

- a **score from 0 to 100** and a verdict: 🟢 Go (80+), 🟡 Caution (50–79) or 🔴 No-go (below 50)
- **gates**: an open Blocker, Critical or Highest bug forces No-go whatever the score
- **ranked risks**, one line per issue, e.g. "READY-5: Done, but PR #1 is still open (build passing)"
- the **path to Go**: the fixes that recover the most points, with the score after each
- **who to chase**, and which checks could not run
- **draft release notes**, with warnings on Done work whose code isn't shipped

The score is computed by deterministic code, not by an LLM, and every link in the output comes from Jira, Confluence or the Git provider. Nothing is generated or guessed.

Codegeist 2026 entry. Built on Forge, runs on Atlassian (no external egress).

## Where you use it

| Surface | What it does |
|---|---|
| **Rovo agent "ReadyLens"** | Chat: "Is release v2.4 in project READY ready to ship?", "What would it take to get v2.4 to Go?", "Draft release notes for v2.4 in project READY", "Who should I chase first?" |
| **Jira project page "ReadyLens"** | A tab in every project: version picker, verdict, gates, risks table, path to Go, who to chase. **Ask ReadyLens** opens the agent, **Publish report** writes a Confluence page. |
| **Confluence report** | `Release readiness: <version>: <YYYY-MM-DD>`, full width. Publishing again on the same day adds a new version of that page instead of a duplicate. |
| **MCP server** | The same tools for Claude, Cursor and other MCP clients: `compute-confidence`, `get-release-issues`, `get-dev-context`, `publish-readiness-report`. |

## Requirements

- An Atlassian Cloud site with **Jira** and **Rovo** enabled.
- For development data (PRs, approvals, builds): **GitHub for Atlassian** or **Bitbucket** connected to Jira, with the repository linked to issues (branch names, commit messages or PR titles containing the issue key). Without it, ReadyLens still scores the release and lists the dev checks as "not checked".
- **Confluence** on the same site, only for publishing reports.
- To install from source: Node.js 22.23.4+ / 24.22.1+ / 26.12.1+ and the Forge CLI (`npm install -g @forge/cli`).

## Install

Judges need a Rovo-enabled Atlassian Cloud site (a forge site provision site works) and site admin rights.

**From the installation link** (judges): open [Install ReadyLens](#links) above, choose your site and install in **Jira**. To publish reports, also connect **Confluence** (Atlassian Administration → Connected apps → ReadyLens). It shares the same installation.

**From source:**
```sh
npm install
forge login
forge register        # only for your own copy: writes a new app.id into manifest.yml
forge deploy -e production
forge install -e production --site <your-site>.atlassian.net --product jira
forge install -e production --site <your-site>.atlassian.net --product confluence   # optional, for publishing: joins the same installation
```

## 5-minute test script

**Sample data (about 3 minutes, once).** In a Jira project, here called `READY`:
1. Create a fix version `v2.4` with a release date 2–3 days from today.
2. Add issues to it:
   - a **Bug** with priority **Highest**, status **In Progress** (this triggers the gate)
   - two **Stories** in **Done**, each with a linked PR: one PR still open, one merged without review
   - a **Story** in **Done** with no linked code
   - a **Story** in **In Progress**
   - a few more **Done** stories with merged, reviewed PRs and passing builds
3. Assign the issues to two or three different people.

**Test (about 2 minutes):**
1. **Project page:** open the project → **ReadyLens** tab. `v2.4` is preselected. Expect 🔴 No-go with a red gate for the Highest bug (BLOCKER), the open-PR story, the unreviewed merge and the no-code story in the risks table, a path to Go, and who to chase with avatars.
2. **Publish:** pick a Confluence space → **Publish report** → open the link. Publish again: the message says "Report updated: version 1 → 2", and the space still has one page.
3. **Rovo:** click **Ask ReadyLens**, or open Rovo chat and pick ReadyLens. Try the three conversation starters, then "Who should I chase first?".
4. **MCP (optional):** see below.

## MCP

Endpoint: `https://mcp.atlassian.com/forge/ef48e616-a8d1-4cf2-83b6-c42f0cfd1be2`

1. A site admin enables the tools: admin.atlassian.com → Apps → Sites → your site → Connected apps → ReadyLens → Tools → **Enable tools**.
2. Claude Code: `claude mcp add --transport http readylens https://mcp.atlassian.com/forge/ef48e616-a8d1-4cf2-83b6-c42f0cfd1be2`, then `/mcp` to log in and pick your site.
3. Ask: "Is release v2.4 in project READY ready to ship?" `compute-confidence` returns a ready-to-show Markdown `summary` next to the structured data. If no version is given, it uses the next unreleased version and says so.

**Jira and Confluence in one installation.** ReadyLens declares Jira as required and Confluence as optional (`app.compatibility` in `manifest.yml`), so both share one installation. This avoids a known gateway bug where an app with *separate* Jira and Confluence installations can't list its MCP tools (`... is not allowed to expose its tools over the external MCP endpoint on this site`), see [the developer community thread](https://community.developer.atlassian.com/t/rovo-mcp-external-endpoint-returns-not-allowed-to-expose-its-tools-when-enable-tools-is-turned-on-while-the-app-is-connected-to-jira-confluence/103670). Install in Jira first, then connect Confluence to the same installation (`forge install -p Confluence -s <site> -e production`). If tools still don't list, click **Disable tools** then **Enable tools** in admin.

## Scopes

| Scope | Why |
|---|---|
| `read:jira-work` | Read the project's versions, the issues in a fix version, the version's related work (docs links) and Jira's development fields (open PRs, build state) as a fallback. |
| `read:graph:issue:jira` | Read Jira issues in Teamwork Graph, to start from an issue and find its linked code. |
| `read:graph:pull-request:external` | Read the pull requests linked to each issue: number, title, URL, state and reviewer approvals. |
| `read:graph:commit:external` | Read commits linked to issues, to tell "no linked code" from "code exists". |
| `read:graph:build:external` | Read build results linked to issues, for the failing-build check. |
| `read:space:confluence` | List the spaces you can publish to (space picker), and find a space by key (MCP). |
| `read:page:confluence` | Find an existing report page with the same title and its version number, so publishing updates it instead of duplicating it. |
| `write:page:confluence` | Create or update the report page, and set it to full width. |

All calls run **as the user** (`asUser`), so ReadyLens only sees what that person can see. All actions available in Rovo chat are read-only. No external egress.

## Checks and scoring

| Check | Severity | Points |
|---|---|---|
| Open Blocker / Critical / Highest bug (also a **gate**: forces No-go) | high | 20 |
| Issue is Done but its PR is not merged | high | 15 |
| Latest build is failing | high | 15 |
| PR merged without approval | medium | 8 |
| Unfinished issue within 3 days of the release date | medium | 8 |
| Issue is Done but has no linked code (stories, bugs, tasks) | medium | 5 |
| No release notes or docs page linked to the version | low | 3 |

- One check type deducts at most 40 points.
- Up to 50 points deducted, the score is `100 - deductions`. Beyond that it is `2500 / deductions`, rounded down, so bad releases stay comparable instead of all scoring 0. Both give 50 at the switch, so verdicts are unaffected.
- A check that can't run, because data is missing or the user can't see it, is listed as **not checked**, never as passed. The verdict is then marked **provisional** unless a gate already decided it.
- Teamwork Graph is used first. If it fails or hides data, ReadyLens falls back to Jira's development fields, and on the project page it retries Teamwork Graph automatically.

## Development

```sh
npm test            # vitest, 82 tests: engine, actions, resolver, report
npm run lint        # eslint + tsc
forge lint
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
forge logs -e development
```

```
manifest.yml                         rovo:agent, rovo:skill, rovo:mcp, jira:projectPage, actions
resources/prompts/agent-prompt.md    Agent prompt
skills/release-review/SKILL.md       Rovo skill: answer format and follow-ups
src/index.ts                         Actions (Rovo + MCP) and the shared assess/publish functions
src/resolver.ts                      Project page backend
src/frontend/index.tsx               Project page (UI Kit)
src/jira.ts                          Jira REST, as the user
src/dev.ts                           Teamwork Graph, with Jira's development JQL as fallback
src/confluence.ts                    Confluence REST v2: spaces, create/update page
src/report.ts                        Confluence report (storage format)
src/engine/                          Pure rule engine (rules, types), release notes and summary, unit tested
```
