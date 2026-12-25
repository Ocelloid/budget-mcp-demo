/** Asks the model and saves its answers. Needs the `claude` CLI, signed in. */
import { fileURLToPath } from "node:url";

import { tools } from "../src/tools.ts";
import { startInMemoryApi } from "../test/support/in-memory-api.ts";
import { loadCases, loadConfig, type EvalCase } from "./lib/cases.ts";
import { runClaude, summarize, type StreamEvent } from "./lib/claude.ts";
import { requestHash, toolsHash } from "./lib/hashes.ts";
import { recordingPath, runJobs, save, selectJobs, type Recording } from "./lib/recordings.ts";
import { clock, createWorld } from "./lib/world.ts";

const PREFIX = "mcp__budget__";
const SERVER = fileURLToPath(new URL("../src/stdio.ts", import.meta.url));

const config = loadConfig();
const toolsSha256 = await toolsHash();

function toolCalls(events: StreamEvent[]): Recording["calls"] {
  const blocks = events
    .filter((event) => event.type === "assistant" || event.type === "user")
    .flatMap((event) => (Array.isArray(event.message.content) ? event.message.content : []));
  const text = (content: unknown) =>
    typeof content === "string"
      ? content
      : ((content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("");
  return blocks
    .filter((block) => block.type === "tool_use")
    .map((block) => {
      const result = blocks.find((other) => other.type === "tool_result" && other.tool_use_id === block.id);
      return {
        tool: String(block.name).replace(PREFIX, ""),
        args: block.input ?? {},
        isError: result?.is_error === true || result === undefined,
        result: text(result?.content),
      };
    });
}

async function record(testCase: EvalCase, run: number): Promise<string> {
  const api = await startInMemoryApi({
    now: clock(config.today),
    data: createWorld(config.today, testCase.seed),
  });
  try {
    const events = await runClaude({
      prompt: testCase.prompt,
      model: config.model,
      systemPrompt: config.systemPrompt,
      mcpServers: {
        budget: {
          command: process.execPath,
          args: [SERVER],
          env: { BUDGET_API_URL: api.url, BUDGET_API_KEY: api.apiKey },
        },
      },
      extraFlags: ["--allowedTools", "mcp__budget"],
    });
    const { init, result, durationMs, ...meta } = summarize(events);

    const offered = [...init.tools].sort();
    const expected = tools.map((tool) => PREFIX + tool.name).sort();
    if (JSON.stringify(offered) !== JSON.stringify(expected)) {
      throw new Error(`The model was offered other tools than the budget server's: ${offered.join(", ")}`);
    }
    const calls = toolCalls(events);
    save(recordingPath(config, testCase.id, run), {
      caseId: testCase.id,
      run,
      recordedAt: new Date().toISOString(),
      requestedModel: config.model,
      ...meta,
      requestSha256: requestHash(config, testCase),
      toolsSha256,
      durationMs,
      calls,
      apiLog: api.log.map(({ method, path, status }) => ({ method, path, status })),
      finalText: result.result,
    });
    return `${(durationMs / 1000).toFixed(1)} s, ${calls.map((call) => call.tool).join(" > ") || "no calls"}`;
  } finally {
    await api.close();
  }
}

const jobs = selectJobs(process.argv.slice(2), config, loadCases(), recordingPath);
console.log(`${jobs.length} recordings to make with ${config.model}`);
await runJobs(jobs, ({ testCase, run }) => record(testCase, run));
