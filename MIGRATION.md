# Moving an MCP server from SDK v1 to v2 and protocol 2026-07-28

Written from moving this server: 18 tools, stdio and Streamable HTTP, OAuth resource server. Versions: `@modelcontextprotocol/sdk` 1.29.0 to `@modelcontextprotocol/server` 2.6.0.

These are two separate changes:

1. **SDK v1 to v2**: new packages, renamed APIs, zod 4. A codemod does much of it.
2. **Revision 2026-07-28**: new entry points. Nothing does this for you.

Stopping after the first one is easy to miss. The server starts, old clients work, and a client pinned to 2026-07-28 still fails with `ERA_NEGOTIATION_FAILED`. That state was checked over stdio and HTTP.

## Steps

1. **Save a baseline.** Store the `tools/list` output and the test names. You will compare both at the end.
2. **Run the codemod** at the package root, so that tests are included:
   `pnpm dlx @modelcontextprotocol/codemod@2.6.0 v1-to-v2 .`
3. **Pin versions.** The codemod writes `^` ranges and does not touch zod, which must be 4.2 or newer. `express` becomes a peer dependency, so add it yourself.
4. **Wrap input schemas** in `z.object(...)`. Raw shapes are deprecated.
5. **Replace the transports with entry points.** Both take a function that builds a server.

   ```ts
   // stdio
   serveStdio(() => buildServer(config));

   // HTTP
   const handler = toNodeHandler(createMcpHandler(() => buildServer(config)));
   app.post("/mcp", (req, res) => void handler(req, res, req.body));
   ```

6. **Move OAuth to `@modelcontextprotocol/express`.** The codemod points it at `server-legacy`, a frozen copy. The verifier must throw `OAuthError` instead of `InvalidTokenError`.
7. **Set `expectedResource`** and report the token's own `aud` (see below).
8. **Replace hand-written scope checks** with `scopeChallenge: requireScopes(...)` on each tool.
9. **Run every test in both revisions**, then go through the checklist.

## What the codemod did, and what it did not

| Done by the codemod | Done by hand |
|---|---|
| Imports in 10 files, new packages in `package.json` | Exact versions, zod 4, `express`, runtime and development dependencies |
| `extra.authInfo` to `ctx.http?.authInfo` | `z.object(...)` around the schemas, `z.guid()` for IDs |
| `StreamableHTTPServerTransport` to `NodeStreamableHTTPServerTransport` | `createMcpHandler` and `serveStdio` |
| OAuth imports to `server-legacy` | OAuth on `@modelcontextprotocol/express`, `expectedResource`, `requireScopes` |
| Warnings and `@mcp-codemod-error` comments at 3 places | Removing those comments, formatting |

With only zod and `express` fixed after the codemod, 1 type error was left and 52 of 54 tests passed. Both failures were the `iss` check described below.

## Pitfalls

**An audience check that always passes.** `expectedResource` is compared with the `resource` your verifier returns. If you return the configured URL, you compare the setting with itself, and tokens for other services are accepted.

```ts
resource: new URL(config.resource)                                    // wrong: always equal
resource: [payload.aud].flat().includes(url) ? new URL(url) : undefined // right: only if the token says so
```

`expectedResource` also ignores one trailing slash. Match exactly in the verifier if that matters to you.

**`createMcpHandler` checks no `Host`, `Origin` or token.** Those checks must run before it. `createMcpExpressApp({ host: "127.0.0.1" })` adds the first two for localhost. For another host, pass `allowedHosts` and `allowedOrigins`.

**`requireScopes` must name the complete set.** The client asks for exactly the scopes in the 403 answer. With `requireScopes("write")`, it can come back with a token that has lost `read`.

```ts
scopeChallenge: requireScopes("budget:read", "budget:write")
```

It also lets a request without auth info through, because it expects a gate in front. This server keeps a second check inside the tool call.

**zod 4 is stricter about UUIDs.** `z.string().uuid()` now checks the version and variant digits. `z.guid()` keeps the zod 3 behavior.

**2025-11-25 answers are now event streams.** The compatibility path has no `enableJsonResponse`, so those clients get `text/event-stream`. Clients must accept both types anyway, but scripts that call `response.json()` break. 2026-07-28 answers are plain JSON unless the tool sends notifications.

**`iss` in the OAuth callback.** If the authorization server announces it, the v2 client requires it. Pass the whole query, not only the code:

```ts
await transport.finishAuth(new URL(callbackUrl).searchParams);
```

**Configuration errors.** `serveStdio` calls your function when the first message arrives. Read environment variables before that, or a missing one is reported only after a client connects.

**The published JSON Schemas change slightly.** Names, titles, descriptions and annotations stayed identical here. `$schema` is now 2020-12, `$ref` is expanded, IDs and dates gain a `pattern` (see the next item), and `additionalProperties: false` and `execution.taskSupport` are gone.

**zod 4 writes regular expressions into the JSON Schema.** Every ID and date gets one next to its `format`: 79 characters for an ID, 203 for a date. The input schemas of these 18 tools grew from 5,114 to 7,021 characters, and Claude Code, run as in these evals, sent all of them to the model with every request. The same one-turn request in Claude Code 2.1.356 went from 4,115 input tokens to 5,883.

To publish only the format and still check the value:

```ts
const published = (format: "uuid" | "date", schema: z.ZodType<string>, message: string) =>
  z.string().refine((value) => schema.safeParse(value).success, message).meta({ format });

const id = published("uuid", z.guid(), "Expected an ID in UUID format");
```

With this the schemas take 4,787 characters and the request 3,997 tokens. If you have evals, record them again after the move: the descriptions can stay identical while the model gets different definitions.

**Unknown arguments are dropped silently.** `z.object(...)` strips keys it does not know, in v1 and in v2. A call with `statuses: "planned"` created an actual transaction: the misspelled field was dropped, and `status` has a default. `z.strictObject(...)` makes such a call an error. It also puts `additionalProperties: false` into every published schema; this server leaves that out again, so the tool definitions stay the ones its evals were recorded with:

```ts
z.strictObject(shape).meta({ additionalProperties: undefined })
```

## Checklist

- [ ] A client pinned to 2026-07-28 and one limited to 2025-11-25 both list and call tools, over every transport you offer
- [ ] `getNegotiatedProtocolVersion()` returns the revision you meant to test
- [ ] `server/discover` answers; an unknown revision gets `-32022`
- [ ] No token, wrong issuer, wrong signature, expired, wrong `aud`: 401 in both revisions, and nothing reaches your backend
- [ ] A read-only token calling a write tool: 403 with the complete scope set, in both revisions
- [ ] Foreign `Host` and `Origin`: 403
- [ ] `tools/list` before and after: every difference is explained
- [ ] Remove `expectedResource`, `requireScopes` and the Host check one at a time: a test fails each time
- [ ] No `@mcp-codemod-error` comments and no `server-legacy` imports in server code

## Size of the change

| Part | Added | Removed |
|---|---|---|
| `src/`, 5 of 8 files (706 lines in total at that point) | 68 | 83 |
| `test/`, ignoring indentation | 237, plus a new helper file of 51 lines | 84 |

The server got shorter because `requireScopes` replaced a hand-written check of the request body. All 54 tests were carried over, two of them under a longer name; the move ended with 108, mostly because the same checks run in both revisions. The evals and their tests were added to this repository later and are not counted here.
