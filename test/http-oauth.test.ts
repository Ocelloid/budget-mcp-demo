import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import { connect as connectTcp } from "node:net";
import { networkInterfaces } from "node:os";
import { after, before, beforeEach, describe, it } from "node:test";

import {
  IssuerMismatchError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { generateKeyPair } from "jose";

import { startHttpServer, type RunningServer } from "../src/http-server.ts";
import { startAuthServer, type TestAuthServer } from "./support/auth-server.ts";
import { ids } from "./support/demo-data.ts";
import { startInMemoryApi, type InMemoryApi } from "./support/in-memory-api.ts";
import { HeadlessOAuthProvider } from "./support/oauth-client.ts";
import {
  encodeRequest,
  pinnedClient,
  readMessage,
  REVISIONS,
  type RpcRequest,
} from "./support/protocol.ts";

let api: InMemoryApi;
let auth: TestAuthServer;
let mcp: RunningServer;

const startMcp = (issuer: string) =>
  startHttpServer({
    api: { apiUrl: api.url, apiKey: api.apiKey, timeoutMs: 5_000 },
    issuer: new URL(issuer),
    port: 0,
  });

before(async () => {
  api = await startInMemoryApi();
  auth = await startAuthServer();
  mcp = await startMcp(auth.issuer);
});
after(() => Promise.all([mcp.close(), auth.close(), api.close()]));
beforeEach(() => {
  api.log.length = 0;
  auth.log.length = 0;
});

const callTool = (name: string, args: object = {}): RpcRequest => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});

interface PostOptions {
  token?: string;
  url?: URL;
  headers?: Record<string, string>;
}

function postRaw(body: unknown, { token, url = mcp.url, headers }: PostOptions = {}) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function post(revision: string, message: RpcRequest, options: PostOptions = {}) {
  const { headers, body } = encodeRequest(message, revision);
  return postRaw(body, { ...options, headers: { ...headers, ...options.headers } });
}

const goodToken = (scope = "budget:read") => auth.issueToken({ audience: mcp.url.href, scope });

async function assertRejected(revision: string, token: string, reason: RegExp) {
  const response = await post(revision, callTool("accounts_list"), { token });
  assert.equal(response.status, 401);
  const challenge = response.headers.get("www-authenticate") ?? "";
  assert.match(challenge, /error="invalid_token"/);
  assert.match(challenge, /resource_metadata="/);
  assert.match(challenge, reason);
  assert.deepEqual(api.log, [], "a rejected request must not reach the budget API");
}

for (const revision of REVISIONS) {
  describe(`protocol revision ${revision}`, () => {
    describe("token checks", () => {
      it("answers 401 without a token and points to readable resource metadata", async () => {
        const response = await post(revision, callTool("accounts_list"));
        assert.equal(response.status, 401);
        const challenge = response.headers.get("www-authenticate") ?? "";
        const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
        assert.equal(metadataUrl, `${mcp.url.origin}/.well-known/oauth-protected-resource/mcp`);

        const metadata = await (await fetch(metadataUrl)).json();
        assert.equal(metadata.resource, mcp.url.href);
        assert.deepEqual(metadata.authorization_servers, [auth.issuer]);
        assert.deepEqual(metadata.scopes_supported, ["budget:read", "budget:write"]);
        assert.deepEqual(api.log, []);
      });

      it("accepts a valid token", async () => {
        const response = await post(revision, callTool("accounts_list"), { token: await goodToken() });
        assert.equal(response.status, 200);
        assert.match(await response.text(), /Everyday card/);
      });

      it("rejects a token from another issuer", async () => {
        const audience = mcp.url.href;
        const token = await auth.issueToken({ audience, scope: "budget:read", issuer: "https://other.example/" });
        await assertRejected(revision, token, /claim iss/);
      });

      it("rejects a token signed with another key", async () => {
        const { privateKey: key } = await generateKeyPair("ES256");
        const token = await auth.issueToken({ audience: mcp.url.href, scope: "budget:read", key });
        await assertRejected(revision, token, /signature/);
      });

      it("rejects an expired token", async () => {
        const token = await auth.issueToken({ audience: mcp.url.href, scope: "budget:read", expiresIn: -60 });
        await assertRejected(revision, token, /expired/);
      });

      it("rejects a token that never expires", async () => {
        const token = await auth.issueToken({ audience: mcp.url.href, scope: "budget:read", expiresIn: null });
        await assertRejected(revision, token, /claim exp/);
      });

      it("rejects a token issued for another resource", async () => {
        for (const audience of ["https://other.example/mcp", mcp.url.origin, `${mcp.url.href}/`]) {
          const token = await auth.issueToken({ audience, scope: "budget:read" });
          await assertRejected(revision, token, /not issued for this resource/);
        }
      });

      it("accepts a token for several resources only when this one is among them", async () => {
        const others = ["https://other.example/mcp", "https://third.example/mcp"];
        const listed = await auth.issueToken({ audience: [...others, mcp.url.href], scope: "budget:read" });
        assert.equal((await post(revision, callTool("accounts_list"), { token: listed })).status, 200);
        api.log.length = 0;
        const token = await auth.issueToken({ audience: others, scope: "budget:read" });
        await assertRejected(revision, token, /not issued for this resource/);
      });

      it("rejects unsigned and HMAC-signed tokens", async () => {
        const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const [, payload] = (await goodToken()).split(".");

        await assertRejected(revision, `${encode({ alg: "none" })}.${payload}.`, /not accepted|malformed/);

        // The classic confusion attack: the public key, which anyone can read, used as an HMAC secret.
        const { keys } = await (await fetch(new URL("/jwks", auth.issuer))).json();
        const signed = `${encode({ alg: "HS256", kid: keys[0].kid })}.${payload}`;
        const signature = createHmac("sha256", JSON.stringify(keys[0])).update(signed).digest("base64url");
        await assertRejected(revision, `${signed}.${signature}`, /algorithm is not accepted/);
      });

      it("rejects a token that is not a JWT", async () => {
        await assertRejected(revision, "garbage", /malformed/);
      });

      it("answers 500, not 401, when the signing keys cannot be fetched", async (t) => {
        t.mock.method(console, "error", () => {});
        const otherAuth = await startAuthServer();
        const otherMcp = await startMcp(otherAuth.issuer);
        t.after(() => otherMcp.close());
        const token = await otherAuth.issueToken({ audience: otherMcp.url.href, scope: "budget:read" });
        await otherAuth.close();

        const response = await post(revision, callTool("accounts_list"), { token, url: otherMcp.url });
        assert.equal(response.status, 500);
        assert.deepEqual(api.log, []);
      });
    });

    describe("scopes", () => {
      it("answers 403 insufficient_scope when a read-only token calls any write tool", async () => {
        const token = await goodToken("budget:read");
        for (const name of [
          "accounts_create",
          "transactions_create",
          "transactions_confirm",
          "transactions_delete",
          "plans_create",
        ]) {
          const response = await post(revision, callTool(name, { id: ids.planned }), { token });
          assert.equal(response.status, 403, name);
          const challenge = response.headers.get("www-authenticate") ?? "";
          assert.match(challenge, /error="insufficient_scope"/);
          assert.match(challenge, /scope="budget:read budget:write"/);
          assert.match(challenge, /resource_metadata="/);
        }
        assert.deepEqual(api.log, [], "no write may reach the budget API");
      });

      it("answers 403 to a token without budget:read", async () => {
        for (const scope of ["", "profile", "budget:readonly", "budget:write"]) {
          const response = await post(revision, callTool("accounts_list"), { token: await goodToken(scope) });
          assert.equal(response.status, 403, scope);
        }
        assert.deepEqual(api.log, []);
      });

      it("runs a write tool with budget:write, sending only the server's own API key", async () => {
        const created = {
          type: "expense",
          fromAccountId: ids.cash,
          amount: 1,
          currency: "USD",
          date: "2026-05-15",
        };
        const response = await post(revision, callTool("transactions_create", created), {
          token: await goodToken("budget:read budget:write"),
        });
        assert.equal(response.status, 200);
        assert.notEqual((await readMessage(response)).result.isError, true);
        assert.deepEqual(api.log, [
          { method: "POST", path: "/transactions", authorization: `Bearer ${api.apiKey}`, status: 201 },
        ]);
      });
    });

    describe("full OAuth flow with the SDK client", () => {
      it("goes from 401 to a tool result, then steps up to budget:write", async (t) => {
        const authProvider = new HeadlessOAuthProvider();
        const connect = async () => {
          const client = pinnedClient(revision);
          const transport = new StreamableHTTPClientTransport(mcp.url, { authProvider });
          t.after(() => client.close());
          return { client, transport, connected: client.connect(transport) };
        };

        const first = await connect();
        await assert.rejects(first.connected, UnauthorizedError);

        const request = authProvider.authorizationUrl!.searchParams;
        assert.equal(request.get("response_type"), "code");
        assert.equal(request.get("code_challenge_method"), "S256");
        assert.ok(request.get("code_challenge"));
        assert.equal(request.get("resource"), mcp.url.href);
        assert.equal(request.get("scope"), "budget:read");
        await first.transport.finishAuth(authProvider.callback);

        assert.deepEqual(
          auth.log.filter((line) => line !== "GET /jwks"),
          [
            "GET /.well-known/oauth-authorization-server",
            "POST /register",
            "GET /authorize",
            "POST /token",
          ],
        );

        const second = await connect();
        await second.connected;
        assert.equal(second.client.getNegotiatedProtocolVersion(), revision);
        assert.equal((await second.client.listTools()).tools.length, 18);
        const accounts = await second.client.callTool({ name: "accounts_list", arguments: {} });
        assert.match((accounts.content as { text: string }[])[0]!.text, /Everyday card/);

        // The token only has budget:read, so a write triggers a new authorization request.
        const deletion = { name: "transactions_delete", arguments: { id: ids.planned } };
        await assert.rejects(second.client.callTool(deletion), UnauthorizedError);
        assert.equal(
          authProvider.authorizationUrl!.searchParams.get("scope"),
          "budget:read budget:write",
        );
        assert.ok(api.log.every((entry) => entry.method === "GET"));
        await second.transport.finishAuth(authProvider.callback);

        const third = await connect();
        await third.connected;
        const result = await third.client.callTool(deletion);
        assert.notEqual(result.isError, true);
        assert.equal(api.log.at(-1)?.method, "DELETE");
        assert.ok(api.log.every((entry) => entry.authorization === `Bearer ${api.apiKey}`));
      });

      it("refuses a code exchange with the wrong PKCE verifier", async () => {
        const authProvider = new HeadlessOAuthProvider();
        const client = pinnedClient(revision);
        const transport = new StreamableHTTPClientTransport(mcp.url, { authProvider });
        await assert.rejects(client.connect(transport), UnauthorizedError);

        authProvider.saveCodeVerifier("not-the-verifier-that-started-this-flow-0000000");
        await assert.rejects(transport.finishAuth(authProvider.callback), /code_verifier/);
        assert.equal(authProvider.tokens(), undefined);
      });

      it("refuses a callback that names another issuer, before the code is exchanged", async () => {
        const authProvider = new HeadlessOAuthProvider();
        const transport = new StreamableHTTPClientTransport(mcp.url, { authProvider });
        await assert.rejects(pinnedClient(revision).connect(transport), UnauthorizedError);
        assert.equal(authProvider.callback.get("iss"), auth.issuer);

        authProvider.callback.set("iss", "https://other.example/");
        await assert.rejects(transport.finishAuth(authProvider.callback), IssuerMismatchError);
        assert.ok(!auth.log.includes("POST /token"));
      });
    });
  });
}

describe("protocol revisions", () => {
  const listTools: RpcRequest = { jsonrpc: "2.0", id: 1, method: "tools/list" };

  it("answers server/discover, but only with a token", async () => {
    const discover: RpcRequest = { jsonrpc: "2.0", id: 1, method: "server/discover" };
    assert.equal((await post("2026-07-28", discover)).status, 401);

    const response = await post("2026-07-28", discover, { token: await goodToken() });
    assert.equal(response.status, 200);
    const { result } = await readMessage(response);
    assert.ok(result.supportedVersions.includes("2026-07-28"));
    assert.ok(result.capabilities.tools);
    assert.equal(result._meta["io.modelcontextprotocol/serverInfo"].name, "budget");
  });

  it("answers an unknown revision with the ones it supports", async () => {
    const response = await post("2099-01-01", listTools, { token: await goodToken() });
    assert.equal(response.status, 400);
    const { error } = await readMessage(response);
    assert.equal(error.code, -32022);
    assert.equal(error.data.requested, "2099-01-01");
    assert.ok(error.data.supported.includes("2026-07-28"));
  });

  it("rejects a request whose headers do not match its body", async () => {
    const headers = { "Mcp-Name": "accounts_list" };
    const deletion = callTool("transactions_delete", { id: ids.planned });
    const token = await goodToken("budget:read budget:write");
    const response = await post("2026-07-28", deletion, { token, headers });
    assert.equal(response.status, 400);
    assert.equal((await readMessage(response)).error.code, -32020);
    assert.deepEqual(api.log, []);
  });

  // Batches ended with 2025-03-26. The SDK still accepts them from old clients.
  it("does not let a write call hide in a batch", async () => {
    const batch = [callTool("accounts_list"), { ...callTool("transactions_delete", { id: ids.planned }), id: 2 }];
    const token = await goodToken();
    assert.equal((await postRaw(batch, { token })).status, 403);

    const modern = batch.map((message) => encodeRequest(message, "2026-07-28").body);
    const headers = { "MCP-Protocol-Version": "2026-07-28" };
    assert.equal((await postRaw(modern, { token, headers })).status, 400);
    assert.deepEqual(api.log, []);
  });
});

describe("HTTP endpoint", () => {
  it("listens on 127.0.0.1 only", async () => {
    const others = Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter((address) => address.family === "IPv4" && !address.internal)
      .map((address) => address.address);
    // Linux routes all of 127.0.0.0/8 to loopback, so there is something to try even offline.
    if (process.platform === "linux") others.push("127.0.0.2");
    for (const host of others) {
      const error = await new Promise<unknown>((resolve) => {
        const socket = connectTcp(Number(mcp.url.port), host);
        socket.on("connect", () => (socket.destroy(), resolve(undefined)));
        socket.on("error", resolve);
      });
      assert.ok(error, `the server also answers on ${host}`);
    }
  });

  it("rejects a foreign Host header in both revisions", async () => {
    for (const revision of REVISIONS) {
      const { headers, body } = encodeRequest(callTool("accounts_list"), revision);
      const authorization = `Bearer ${await goodToken()}`;
      // fetch() does not allow setting Host, so this uses node:http.
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const request = httpRequest(
          mcp.url,
          { method: "POST", headers: { ...headers, Host: "attacker.example", authorization } },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        );
        request.on("error", reject);
        request.end(JSON.stringify(body));
      });
      assert.equal(status, 403, revision);
    }
    assert.deepEqual(api.log, []);
  });

  it("rejects a foreign Origin header in both revisions", async () => {
    for (const revision of REVISIONS) {
      const token = await goodToken();
      const from = (Origin: string) =>
        post(revision, callTool("accounts_list"), { token, headers: { Origin } });
      assert.equal((await from("https://attacker.example")).status, 403, revision);
      assert.deepEqual(api.log, []);
      assert.equal((await from("http://localhost:3000")).status, 200, revision);
      api.log.length = 0;
    }
  });

  it("answers 405 to GET and DELETE, because there are no sessions", async () => {
    for (const method of ["GET", "DELETE"]) {
      const headers = { Authorization: `Bearer ${await goodToken()}` };
      const response = await fetch(mcp.url, { method, headers });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("allow"), "POST");
    }
  });

  it("answers malformed JSON with a JSON error and no stack trace", async () => {
    const response = await postRaw("{not json", { token: await goodToken() });
    assert.equal(response.status, 400);
    const text = await response.text();
    assert.equal(JSON.parse(text).error.code, -32700);
    assert.doesNotMatch(text, /node_modules|at /);
  });

  it("refuses to start when the issuer publishes no metadata", async () => {
    await assert.rejects(startMcp(`${api.url}/`), /does not publish authorization server metadata/);
  });
});
