import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { it } from "node:test";

import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import { startInMemoryApi } from "./support/in-memory-api.ts";
import { encodeRequest, pinnedClient, REVISIONS } from "./support/protocol.ts";

const ENTRY = fileURLToPath(new URL("../src/stdio.ts", import.meta.url));

for (const revision of REVISIONS) {
  it(`serves all tools over stdio from a separate process, without OAuth (${revision})`, async (t) => {
    const api = await startInMemoryApi();
    t.after(() => api.close());
    const client = pinnedClient(revision);
    t.after(() => client.close());
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [ENTRY],
        env: { BUDGET_API_URL: api.url, BUDGET_API_KEY: api.apiKey },
      }),
    );

    assert.equal(client.getNegotiatedProtocolVersion(), revision);
    assert.equal((await client.listTools()).tools.length, 18);
    const result = await client.callTool({ name: "accounts_list", arguments: {} });
    assert.notEqual(result.isError, true);
    assert.match((result.content as { text: string }[])[0]!.text, /Everyday card/);
    assert.deepEqual(api.log, [
      { method: "GET", path: "/accounts", authorization: `Bearer ${api.apiKey}`, status: 200 },
    ]);
  });
}

/** Sends one message to a fresh process and returns the first answer. */
async function askStdio(message: object): Promise<any> {
  const child = spawn(process.execPath, [ENTRY], {
    env: { BUDGET_API_URL: "http://127.0.0.1:1", BUDGET_API_KEY: "demo-key" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  try {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    for await (const line of createInterface({ input: child.stdout })) return JSON.parse(line);
    throw new Error("The server exited without an answer");
  } finally {
    child.kill();
  }
}

it("answers server/discover over stdio", async () => {
  const { body } = encodeRequest({ jsonrpc: "2.0", id: 1, method: "server/discover" }, "2026-07-28");
  const { result } = await askStdio(body);
  assert.ok(result.supportedVersions.includes("2026-07-28"));
  assert.ok(result.capabilities.tools);
});

it("answers an unknown protocol revision over stdio with the revisions it supports", async () => {
  const { body } = encodeRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "2099-01-01");
  const { error } = await askStdio(body);
  assert.equal(error.code, -32022);
  assert.equal(error.data.requested, "2099-01-01");
  assert.ok(error.data.supported.includes("2026-07-28"));
});

it("exits with a clear message when a variable is missing", () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [ENTRY], {
    env: { BUDGET_API_URL: "http://127.0.0.1:1" },
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /BUDGET_API_KEY is required/);
});
