# Blast Radius for Jira — working rules for agent sessions

Forge app for Jira: maps what a work item touches and says which sources could not be seen.

## How a session works

- Start with `/blast-start`, finish each task with `/blast-done`. Check with `/blast-verify`. Forge logs only through `/blast-logs`.
- State, briefs and workflow live in the private planning checkout at `../blast-radius-plan/` (`tools/state show`, `briefs/<id>.md`, `WORKFLOW.md`). Do not open its `PLAN.md`, and read the design document only through `../blast-radius-plan/tools/design`.
- Nothing from the planning checkout is copied into this repository, except sentences the app shows to users.
- Building is done by helper agents (`blast-builder`, `blast-mechanic`); the main session routes, checks and wires.

## Commands

| Command | What it does |
|---|---|
| `../blast-radius-plan/tools/check` | Lint and tests under Node 22, four-line report, logs in the planning checkout |
| `../blast-radius-plan/tools/state next` | Tasks that are ready |
| `npm run build:ui` | Rebuild `static/cy/bundle.js`; never edit the bundle by hand |

Forge CLI needs Node 22: `PATH="$HOME/.nvm/versions/node/v22.23.5/bin:$PATH"`.

## Code rules

- Teamwork Graph calls run in the browser through the bridge, never in a resolver. Every graph operation is named `Company_Operation`.
- The account id comes from the resolver context only, never from a payload.
- Tests sit beside the code as `*.test.js` using `node:test`.
- Fixtures and docs hold only the placeholders `ACCOUNT_ID`, `CLOUD_ID`, `ORG_ID`.
- No new npm package without asking.

## What a session may do without asking

| Action | Rule |
|---|---|
| Edit code, run checks, `forge lint`, `npm run build:ui` | Free |
| `forge deploy -e development` | Free once the check is green |
| `forge install`, `--upgrade`, production deploy | The owner runs them |
| `git commit` | One local commit per finished task, on the gate branch; subject starts with the task id |
| `git push`, creating or publishing a repository | Ask every time |

## Reporting

End of task: at most five lines. What changed, what was verified and how, what was not verified, and one line "Needs your eyes: yes/no, why". Say "yes" whenever the task touched who may read what (store, resolvers, agent, MCP tool).
