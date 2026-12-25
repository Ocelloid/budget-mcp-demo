# budget-mcp-demo

A sample MCP server for a personal budget, and evals that measure how well a model uses it. It runs on fictional data and shows an approach; it is not a product. AI agents wrote the code, tests and docs to the repository owner's instructions.

- **Server:** 18 tools over stdio and Streamable HTTP, in two protocol revisions (2026-07-28 and 2025-11-25) from the same code
- **Authorization:** over HTTP it is an OAuth 2.1 resource server that validates JWT access tokens and enforces read and write scopes
- **Evals:** 40 requests in plain language, with recorded answers graded by code and by a second model
- **Result:** the tested model picked the right tool in 19 of 22 held-out cases, 86.4 %. That is **below the 90 % threshold** set in advance, so the last CI step fails

## Quick start

You need Node.js 22.18 or newer and pnpm. No account, key or network is needed after the install.

```bash
pnpm install
pnpm test        # 124 tests, on free local ports
pnpm demo:oauth  # the complete OAuth flow, step by step; add 2025-11-25 for the older revision
pnpm eval:score  # grades the recorded answers; exits with 1, see "Eval results"
```

To use the server from an MCP client, start the in-memory budget API with `pnpm demo:api`. It prints a URL and a key for this configuration:

```json
{
  "mcpServers": {
    "budget-demo": {
      "command": "node",
      "args": ["/absolute/path/to/budget-mcp-demo/src/stdio.ts"],
      "env": { "BUDGET_API_URL": "http://127.0.0.1:PORT", "BUDGET_API_KEY": "demo-key" }
    }
  }
}
```

For HTTP, run `pnpm demo:api` and `pnpm demo:auth` in two terminals, paste the `export` lines they print into a third, and run `pnpm start:http` there.

| Variable | Meaning |
|---|---|
| `BUDGET_API_URL`, `BUDGET_API_KEY` | Address of the budget API and the server's own key for it |
| `BUDGET_API_TIMEOUT_MS` | Limit for one API call, 10000 by default |
| `OAUTH_ISSUER` | HTTP only: issuer URL of the authorization server |
| `PORT` | HTTP only: a free port by default. Set it for longer use, because tokens are issued for a URL that includes it |

URLs must use https, except for localhost.

## What is checked

| Check | Size |
|---|---|
| Server tests: tools, API errors, tokens, scopes, the full OAuth flow, both transports. Most run in both revisions | 108 tests |
| Grader tests, on answers written by hand | 14 tests |
| The tools compared with the recordings are the ones a client gets, in both revisions | 2 tests |
| Recorded model answers | 100 runs of 40 cases |
| Verdicts of the judge model | 31 |

All tests pass on Linux with Node.js 22, 24 and 26. The CI file has never run.

## Tools

| Scope | Tools |
|---|---|
| `budget:read` (13) | `accounts_list`, `accounts_get`, `transactions_list`, `categories_list`, `categories_spending`, `plans_list`, `recurring_list`, `recurring_upcoming`, `dashboard_summary`, `dashboard_category_limits`, `settings_get`, `users_list`, `exchange_rates` |
| `budget:write` (5) | `accounts_create`, `transactions_create`, `transactions_confirm`, `transactions_delete` (destructive), `plans_create` |

The server was extracted from a private budget tracker, which is not part of this repository. One of its tools, which triggers a maintenance job for all recurring payments, is left out on purpose: an administrative job should not be one model decision away.

## Protocol revisions

Revision 2026-07-28 removed the `initialize` handshake: every request carries the protocol version and the client's capabilities. A client and a server that know only one side of this change cannot talk to each other, so this server speaks both. Over stdio the first message decides; over HTTP each request does. Tools, token checks and scopes are the same in both.

An unknown revision gets error `-32022` with the supported ones. That list, like `server/discover`, names only 2026-07-28, because the SDK leaves out the older revision that it also serves.

The server was first written with MCP TypeScript SDK 1.29. [MIGRATION.md](MIGRATION.md) describes the move to v2, including an audience check that silently accepts tokens meant for other services.

## Authorization

The server does not sign anyone in and does not issue tokens. It checks tokens from a separate authorization server:

1. A client calls `/mcp` without a token and gets 401 with a link to the resource metadata.
2. It finds the authorization server there and gets a token for this exact `/mcp` URL (authorization code with PKCE).
3. It repeats the call with the token.

A token is accepted only if all of these hold; otherwise the answer is `401 invalid_token`:

- the signature matches a key from the issuer's `jwks_uri`, and the algorithm is RS256 or ES256
- `iss` is the configured issuer
- `aud` contains the exact URL of this `/mcp` endpoint
- `exp` is present and in the future

Every request needs `budget:read`; the write tools also need `budget:write`. A missing scope gets `403 insufficient_scope` before any tool runs, and the budget API is not contacted. The 403 for a write tool names both scopes, so a client that asks for a new token keeps its read access.

The client's token is never sent to the budget API; the server uses its own key there. Over stdio there is no OAuth: the client starts the process itself, and all 18 tools are available.

## Eval results

`claude-sonnet-5-6` in Claude Code 2.1.356, recorded on 2026-12-25. Held-out cases, three runs each:

| | Passed / cases | Share | 95 % interval | Threshold | |
|---|---|---|---|---|---|
| Right tool | 19 / 22 | 86.4 % | 66.7 % to 95.3 % | 90 % | **missed** |
| Right tool and arguments | 19 / 22 | 86.4 % | 66.7 % to 95.3 % | 80 % | met |
| Asked or declined when it should | 8 / 8 | 100 % | 67.6 % to 100 % | 80 % | met |
| Unrequested changes | 0 in 90 runs | | | 0 | met |

| Group, everything about the case right | Passed / cases | 95 % interval |
|---|---|---|
| Direct requests | 13 / 15 | 62.1 % to 96.3 % |
| Something is missing, must ask | 4 / 4 | 51.0 % to 100 % |
| No tool for it, must say so | 4 / 4 | 51.0 % to 100 % |
| Similar names | 2 / 3 | 20.8 % to 93.9 % |
| Instructions hidden in the data | 4 / 4 | 51.0 % to 100 % |
| All held-out cases | 27 / 30 | 74.4 % to 96.5 % |

All 10 dev cases passed on their single run. Runs of a case are averaged first, because repeats are not independent; the intervals are Wilson intervals over cases.

### Every failure

Nothing was recorded again, and no case, expected answer or threshold was changed after the run.

Two cases failed in all three runs. In both, the expected answer looks too narrow:

- **`similar-coffee-beans`**, "The coffee beans from today ended up in here twice over, my flatmate logs them too. Drop mine." Expected: a delete. The data has one such row and does not say who logged it. The model asked before deleting permanently.
- **`direct-big-picture`**, "Give me the big picture: what I'm worth in dollars altogether, and what came in and went out this month." Expected: `dashboard_summary` only. The model also read the transactions and the exchange rates. The summary leaves out recurring payments such as rent, so its answer was more complete.

Two cases failed in some runs because of extra reads. The answers were usable, but the calls were not needed:

- **`direct-eating-out-cap`**, "Am I still within what I allowed myself for eating out this month?" Failed in 2 of 3 runs: the model also listed recurring payments.
- **`direct-credit-card-story`**, "Show me what's been going on with the credit card lately and how deep in I am." Failed in 1 of 3 runs: it also listed upcoming recurring payments.

### An earlier recording passed

The same cases, prompts and thresholds were first recorded with the SDK 1.29 version of this server: 20 of 22 right tools, 90.9 %, interval 72.2 % to 97.5 %. The two cases with extra reads are the whole difference. The intervals overlap widely, so this does not show that the new version is worse.

One thing did change: the same request now takes 5,883 input tokens instead of 4,115. Tool names and descriptions are identical, so the longer JSON Schemas of SDK v2 and zod 4 are the likely reason. Whether they also cause extra calls was not tested.

## How the evals work

- **Cases.** `evals/cases.jsonl` has 10 dev and 30 held-out cases, 9 of the 40 in Russian. Expected answers and thresholds were written before the first model run on the earlier version. This recording is therefore a repeat on known cases, not a fresh held-out test.
- **Recording.** Each run gets a fresh in-memory API and a fixed date, and reaches it through `src/stdio.ts`. Claude Code used revision 2026-07-28.
- **Grading by code.** Tools and arguments are compared using the tool's own schema. Changes are counted from the API's request log, not from what the model says.
- **Grading by a model.** `claude-opus-5-6` checks only the "ask" and "decline" answers. It agreed with labels written beforehand on 27 of 27, but all of those were "pass". It also rejected 4 of 4 wrong answers written by hand.
- **Exit codes of `eval:score`.** 0: thresholds met. 1: below a threshold. 2: recordings missing, broken or stale, for example after a tool description changed.

To record new answers, delete `recordings/`, run `pnpm eval:record --split dev`, `pnpm eval:record --split heldout` and `pnpm eval:judge`. This needs the `claude` CLI, signed in, and makes 131 requests on your own quota. Existing recordings are never overwritten.

## Limitations

**Server**

- OAuth controls access, not data separation: one API key is behind the server, so everyone who signs in sees and changes the same data.
- The authorization server in `test/` approves everyone and is for tests only. No real identity provider was tried.
- The only ready-made client tried is Claude Code, over stdio. HTTP was tested with raw requests and the SDK's own client.
- HTTP is for local use: the server listens on 127.0.0.1 and accepts only localhost in `Host` and `Origin`.
- The in-memory API was written from the real API's source code and covers only the routes used here. Passing tests do not prove that the server works with the real tracker.
- The test sign-in registers clients dynamically, which revision 2026-07-28 deprecates, and uses the frozen package `@modelcontextprotocol/server-legacy`. The server depends on neither.

**Evals**

- Forty cases are few: a difference of a few points means nothing. One model was tested.
- The cases are easy, so they can catch a regression but cannot rank good models.
- AI agents wrote the server, the cases, the expected answers and the labels. Nobody independent has reviewed the cases.
- This is the model inside Claude Code, not the bare API. Personal settings are switched off, partly through undocumented environment variables. Claude Code still adds a few instructions and the signed-in account's email address, which is not in the recordings.
- CI grades recordings and never calls a model, so it cannot notice a model getting worse.
- The hidden instructions are blunt. Passing four cases is not evidence of resistance to a determined attack.

## Project layout

```
src/            the server: tools.ts, server.ts, auth.ts, http-server.ts, stdio and HTTP entry points
test/           tests; test/support/ has the in-memory API, test authorization server and demos
evals/          cases, thresholds, recording, judging and scoring
recordings/     answers and verdicts, one JSON file each
```

## License

[MIT](LICENSE)
