# ReadyLens

> Jira says Done. ReadyLens checks if it really is.

Forge app with a Rovo agent that scores whether a Jira release (fix version) is ready to ship.
Codegeist 2026 entry.

## Layout
```
manifest.yml                     Forge manifest: rovo:agent + actions
resources/prompts/agent-prompt.md  Agent prompt
src/index.ts                     Action handlers (Forge functions)
src/jira.ts                      Jira REST calls, made as the current user
src/dev.ts                       PRs, approvals and builds: Teamwork Graph, then Jira's development JQL
src/engine/                      Pure rule engine (no Forge imports), unit tested
```

## Scoring
- Each finding deducts points (weights in `CONFIG`, `src/engine/rules.ts`). One rule type deducts at most 40.
- Up to 50 points deducted, the score is `100 - deductions`. Beyond that it is `2500 / deductions`, rounded down, so bad releases
  stay comparable instead of all scoring 0. Both formulas give 50 at the switch, so verdicts are unaffected.
- Go is 80 or more, Caution 50 to 79, No-go below 50. An open Blocker, Critical or Highest bug forces No-go whatever the score.

## Project page

Each Jira project gets a **ReadyLens** tab (`jira:projectPage`, UI Kit). Pick an unreleased version to see the verdict, gates, risks, the path to Go, who to chase and the checks that were skipped. **Ask ReadyLens** opens the agent in Rovo. **Publish report** writes the readiness report and draft release notes to a Confluence space you choose, as `Release readiness: <version>: <YYYY-MM-DD>`. Publishing again on the same day adds a new version of that page. The page uses the same engine as the agent (`src/resolver.ts`).

## Prerequisites
- Node.js `^22.23.4`, `^24.22.1` or `>=26.12.1` (required by Forge CLI 16)
- Forge CLI: `npm install -g @forge/cli`
- An Atlassian cloud site with **Rovo enabled** (needed to chat with the agent)

## Setup
```sh
npm install
npm test          # vitest
npm run lint      # eslint + tsc
forge login       # Atlassian API token
forge register    # once: writes a real app.id into manifest.yml
forge lint
```

## Deploy and install
```sh
forge deploy
forge install --demo-site   # needs a demo site: forge site provision (includes Rovo)
# after changing scopes in manifest.yml:
forge install --upgrade --site <your-site>.atlassian.net --product jira
```

## Test in Rovo chat
1. Open your site, then open Rovo chat (top bar) and pick **ReadyLens** from the agent list.
2. Use a conversation starter, e.g. "Is release v2.4 in project READY ready to ship?"
3. Watch handler logs: `forge logs` (or `forge tunnel` for live local runs).
