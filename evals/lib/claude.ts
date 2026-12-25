/** Runs one `claude -p` request, isolated from the settings of whoever runs it. */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** Part of the request hash: change a flag and the recordings are stale. */
export const MODEL_FLAGS = [
  "--output-format", "stream-json", "--verbose",
  "--tools", "",
  "--strict-mcp-config",
  "--permission-prompts", "none",
  // No user, project or local settings: that drops personal instructions, hooks and skills.
  // --safe-mode would do the same but also disables the server under test.
  "--setting-sources", "",
  "--disable-slash-commands",
  "--no-session-persistence",
  "--settings",
  JSON.stringify({
    env: {
      // Without this the real date contradicts the fixed date in the system prompt.
      CLAUDE_CODE_DISABLE_CURRENT_DATE: "1",
      CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: "1",
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
    },
  }),
];

const PASSED_ENV = ["HOME", "PATH", "LANG", "TERM", "USER"];
const TIMEOUT_MS = 180_000;

export interface ClaudeRequest {
  prompt: string;
  model: string;
  systemPrompt: string;
  mcpServers: Record<string, unknown>;
  extraFlags?: string[];
}

export type StreamEvent = Record<string, any>;

export async function runClaude(request: ClaudeRequest): Promise<StreamEvent[]> {
  if (process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is set: this run would be billed to it. Unset it first.");
  }
  const cwd = mkdtempSync(join(tmpdir(), "mcp-evals-"));
  const args = [
    "-p", request.prompt,
    "--model", request.model,
    "--system-prompt", request.systemPrompt,
    "--mcp-config", JSON.stringify({ mcpServers: request.mcpServers }),
    ...MODEL_FLAGS,
    ...(request.extraFlags ?? []),
  ];
  try {
    const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn("claude", args, {
          cwd,
          env: Object.fromEntries(PASSED_ENV.map((name) => [name, process.env[name]])),
          stdio: ["ignore", "pipe", "pipe"],
          timeout: TIMEOUT_MS,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
        child.once("error", reject);
        child.once("close", (code) => resolve({ code, stdout, stderr }));
      },
    );
    const events: StreamEvent[] = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const result = events.find((event) => event.type === "result");
    if (code !== 0 || !result || result.is_error) {
      throw new Error(`claude failed (exit ${code}): ${result?.result ?? stderr.slice(0, 500)}`);
    }
    return events;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function summarize(events: StreamEvent[]) {
  const init = events.find((event) => event.type === "system" && event.subtype === "init")!;
  const result = events.find((event) => event.type === "result")!;
  const messages = events.filter((event) => event.type === "assistant").map((event) => event.message);
  return {
    init,
    result,
    answeredModels: [...new Set(messages.map((message) => message.model as string))],
    cliVersion: init.claude_code_version as string,
    usage: {
      input: result.usage.input_tokens as number,
      cacheWrite: (result.usage.cache_creation_input_tokens ?? 0) as number,
      cacheRead: (result.usage.cache_read_input_tokens ?? 0) as number,
      output: result.usage.output_tokens as number,
    },
    durationMs: result.duration_ms as number,
  };
}

/** Recordings are meant to be shared: refuse to write anything that points at a person or machine. */
export function assertNothingPersonal(text: string): void {
  const user = process.env.USER ?? "";
  const checks: [string, boolean][] = [
    ["home directory", text.includes(homedir())],
    ["user name", user.length > 3 && text.toLowerCase().includes(user.toLowerCase())],
    ["email address", /[\w.+-]+@(?!example\.com)[\w-]+\.[a-z]{2,}/i.test(text)],
    ["session ID", /session_?id/i.test(text)],
  ];
  const found = checks.filter(([, hit]) => hit).map(([name]) => name);
  if (found.length > 0) throw new Error(`Recording not saved, it contains: ${found.join(", ")}`);
}
