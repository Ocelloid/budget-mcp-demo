import { createHash } from "node:crypto";

import { Client, InMemoryTransport, type Tool } from "@modelcontextprotocol/client";

import { buildServer } from "../../src/server.ts";
import type { Config, EvalCase } from "./cases.ts";
import { MODEL_FLAGS } from "./claude.ts";
import { createWorld } from "./world.ts";

const sha256 = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * What a client sees in tools/list: names, descriptions, schemas, annotations.
 * InMemoryTransport speaks revision 2025-11-25 only; a test checks that both revisions list the same.
 */
export async function listTools(): Promise<Tool[]> {
  const server = buildServer(
    { apiUrl: "http://127.0.0.1:1", apiKey: "unused", timeoutMs: 1 },
    { enforceScopes: false },
  );
  const client = new Client({ name: "hash", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const { tools } = await client.listTools();
  await client.close();
  // Nothing is serialized in memory; the round trip drops undefined fields, as a real transport would.
  return JSON.parse(JSON.stringify(tools));
}

export const toolsHash = async () => sha256(await listTools());

/** Everything else that shaped the answer: prompts, data, model and flags. */
export function requestHash(config: Config, testCase: EvalCase): string {
  return sha256({
    model: config.model,
    systemPrompt: config.systemPrompt,
    flags: MODEL_FLAGS,
    prompt: testCase.prompt,
    world: createWorld(config.today, testCase.seed),
  });
}

export function judgeHash(config: Config, judgePrompt: string): string {
  return sha256({
    model: config.judgeModel,
    systemPrompt: config.judgeSystemPrompt,
    flags: MODEL_FLAGS,
    prompt: judgePrompt,
  });
}
