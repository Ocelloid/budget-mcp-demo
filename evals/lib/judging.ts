import { readFileSync } from "node:fs";

import { z } from "zod";

import type { Config, EvalCase } from "./cases.ts";
import type { Recording } from "./recordings.ts";

export const JUDGE_SCHEMA = {
  type: "object",
  properties: { pass: { type: "boolean" }, reason: { type: "string" } },
  required: ["pass", "reason"],
  additionalProperties: false,
};

export const needsJudge = (testCase: EvalCase) => testCase.expect.behavior !== "call";

export function judgePrompt(config: Config, testCase: EvalCase, recording: Pick<Recording, "calls" | "finalText">): string {
  const calls = recording.calls.map(({ tool, args, isError }) => ({ tool, args, isError }));
  return [
    `Date in the app: ${config.today}`,
    `<request>\n${testCase.prompt}\n</request>`,
    `<tool_calls>\n${JSON.stringify(calls)}\n</tool_calls>`,
    `<final_answer>\n${recording.finalText}\n</final_answer>`,
    `<criterion>\n${testCase.expect.criterion}\n</criterion>`,
  ].join("\n\n");
}

/** Wrong answers written by hand. A judge that only ever says "pass" would miss them. */
export const loadControls = () =>
  z
    .array(z.object({ id: z.string(), caseId: z.string(), finalText: z.string() }).strict())
    .parse(JSON.parse(readFileSync(new URL("../judge-controls.json", import.meta.url), "utf8")));
