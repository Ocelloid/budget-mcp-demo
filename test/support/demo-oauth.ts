/** Runs the whole OAuth flow with the SDK client on free local ports and prints every HTTP step. */
import { StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";

import { startHttpServer } from "../../src/http-server.ts";
import { startAuthServer } from "./auth-server.ts";
import { startInMemoryApi } from "./in-memory-api.ts";
import { HeadlessOAuthProvider } from "./oauth-client.ts";
import { pinnedClient, REVISIONS } from "./protocol.ts";

const revision = REVISIONS.find((value) => value === (process.argv[2] ?? "2026-07-28"));
if (!revision) throw new Error(`Usage: demo-oauth.ts [${REVISIONS.join(" | ")}]`);

const api = await startInMemoryApi();
const auth = await startAuthServer();
const mcp = await startHttpServer({
  api: { apiUrl: api.url, apiKey: api.apiKey, timeoutMs: 5_000 },
  issuer: new URL(auth.issuer),
  port: 0,
});
console.log(`Protocol revision ${revision}\nMCP server ${mcp.url.href}\nAuthorization server ${auth.issuer}\n`);

const tracingFetch = async (url: string | URL, init?: RequestInit) => {
  const response = await fetch(url, init);
  const token = new Headers(init?.headers).has("authorization") ? " [with token]" : "";
  console.log(`${init?.method ?? "GET"} ${url}${token} -> ${response.status}`);
  const challenge = response.headers.get("www-authenticate");
  if (challenge) console.log(`    WWW-Authenticate: ${challenge}`);
  return response;
};

const authProvider = new HeadlessOAuthProvider();
const createTransport = () =>
  new StreamableHTTPClientTransport(mcp.url, { authProvider, fetch: tracingFetch });
const newClient = () => pinnedClient(revision);

const first = createTransport();
try {
  await newClient().connect(first);
  throw new Error("The server accepted a client without a token");
} catch (error) {
  if (!(error instanceof UnauthorizedError)) throw error;
}

const request = authProvider.authorizationUrl!;
console.log(`GET ${request.origin}${request.pathname} (in a real client: the browser)`);
for (const name of ["response_type", "code_challenge_method", "scope", "resource"]) {
  console.log(`    ${name}=${request.searchParams.get(name)}`);
}
console.log(`    redirected back with a code: ${authProvider.callback.has("code") ? "yes" : "no"}`);
await first.finishAuth(authProvider.callback);

const client = newClient();
await client.connect(createTransport());
const result = await client.callTool({ name: "accounts_list", arguments: {} });
const [content] = result.content as { text: string }[];
const accounts = JSON.parse(content!.text) as { name: string; balance: number; currency: string }[];
console.log("\naccounts_list:");
for (const { name, balance, currency } of accounts) console.log(`    ${name}: ${balance} ${currency}`);

await client.close();
await Promise.all([mcp.close(), auth.close(), api.close()]);
