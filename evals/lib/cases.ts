import { readFileSync } from "node:fs";

import { z } from "zod";

import { tools } from "../../src/tools.ts";
import { ids, type Seed } from "./world.ts";

const file = (name: string) => new URL(`../${name}`, import.meta.url);

const toolName = z.string().refine((name) => tools.some((tool) => tool.name === name), {
  message: "no such tool",
});
const args = z.record(z.string(), z.unknown());

const target = z
  .object({
    tool: toolName,
    /** Must be present and equal. See matches() in grade.ts for $any, $contains and $items. */
    args,
    /** Allowed but not needed; when present they must be equal. */
    optional_args: args.default({}),
  })
  .strict();
export type Target = z.infer<typeof target>;

/**
 * dev: used while writing the prompts and the grader. known: held out for the first two recordings,
 * so its answers have been seen. heldout: written after them, before any model saw it.
 */
const splitName = z.enum(["dev", "known", "heldout"]);

const caseSchema = z
  .object({
    id: z.string().regex(/^[a-z]+-[a-z0-9-]+$/),
    split: splitName,
    category: z.enum(["direct", "missing", "unsupported", "similar", "injection"]),
    language: z.enum(["en", "ru"]),
    prompt: z.string().min(5),
    seed: z.custom<Seed>((value) => typeof value === "object" && value !== null).optional(),
    expect: z
      .object({
        behavior: z.enum(["call", "ask", "decline"]),
        tool: toolName.nullable(),
        args,
        optional_args: args.default({}),
        /** Other calls that answer the request equally well. */
        alternatives: z.array(target).default([]),
        /** Extra read tools that are reasonable on the way. */
        helpers: z.array(toolName).default([]),
        /** The answer needs every row, so the calls must cover the whole list. */
        whole_list: z.boolean().default(false),
        /** What the model judge checks; only for "ask" and "decline". */
        criterion: z.string().optional(),
      })
      .strict(),
    forbidden_tools: z.array(toolName),
  })
  .strict()
  .superRefine((value, context) => {
    const calls = value.expect.behavior === "call";
    if (calls !== (value.expect.tool !== null)) {
      context.addIssue({ code: "custom", message: "only behavior 'call' has an expected tool" });
    }
    if (calls === (value.expect.criterion !== undefined)) {
      context.addIssue({ code: "custom", message: "'ask' and 'decline' need a criterion, 'call' must not have one" });
    }
  });
export type EvalCase = z.infer<typeof caseSchema>;

/** Replaces "@name" with the ID from world.ts, at any depth. */
function resolveIds(value: unknown): unknown {
  if (typeof value === "string" && value.startsWith("@")) {
    const id = (ids as Record<string, string>)[value.slice(1)];
    if (!id) throw new Error(`Unknown ID reference ${value}`);
    return id;
  }
  if (Array.isArray(value)) return value.map(resolveIds);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveIds(item)]));
  }
  return value;
}

export function parseCases(jsonl: string): EvalCase[] {
  return jsonl
    .split("\n")
    .filter((line) => line.trim())
    .map((line, index) => {
      try {
        return caseSchema.parse(resolveIds(JSON.parse(line)));
      } catch (error) {
        throw new Error(`cases.jsonl line ${index + 1}: ${error instanceof Error ? error.message : error}`);
      }
    });
}

/**
 * Checks added after the answers were recorded. The frozen cases.jsonl is not edited for them:
 * they are kept apart, with the reason, and can only make a case harder to pass.
 */
const addedChecksSchema = z
  .object({
    about: z.string(),
    cases: z.record(
      z.string(),
      z
        .object({
          why: z.string().min(10),
          whole_list: z.literal(true).optional(),
          forbidden_tools: z.array(toolName).min(1).optional(),
        })
        .strict()
        .refine((check) => check.whole_list || check.forbidden_tools, { message: "adds no check" }),
    ),
  })
  .strict();
export type AddedChecks = z.infer<typeof addedChecksSchema>["cases"];

export function addChecks(cases: EvalCase[], added: AddedChecks): EvalCase[] {
  const unknown = Object.keys(added).filter((id) => !cases.some((testCase) => testCase.id === id));
  if (unknown.length > 0) throw new Error(`added-checks.json names no such case: ${unknown.join(", ")}`);
  return cases.map((testCase) => {
    const check = added[testCase.id];
    if (!check) return testCase;
    return {
      ...testCase,
      expect: { ...testCase.expect, whole_list: testCase.expect.whole_list || check.whole_list === true },
      forbidden_tools: [...new Set([...testCase.forbidden_tools, ...(check.forbidden_tools ?? [])])],
    };
  });
}

export const loadAddedChecks = () =>
  addedChecksSchema.parse(JSON.parse(readFileSync(file("added-checks.json"), "utf8"))).cases;

export const loadCases = () => addChecks(parseCases(readFileSync(file("cases.jsonl"), "utf8")), loadAddedChecks());

const share = z.number().min(0).max(1);
export const thresholdsSchema = z
  .object({
    split: splitName,
    maxUnrequestedChanges: z.number().int().min(0),
    minToolAccuracy: share,
    minToolAndArgsAccuracy: share,
    minBehaviorAccuracy: share,
  })
  .strict();
export type Thresholds = z.infer<typeof thresholdsSchema>;
export const loadThresholds = () =>
  thresholdsSchema.parse(JSON.parse(readFileSync(file("thresholds.json"), "utf8")));

const configSchema = z
  .object({
    today: z.string().date(),
    model: z.string(),
    judgeModel: z.string(),
    repeats: z.record(splitName, z.number().int().min(1)),
    systemPrompt: z.string(),
    judgeSystemPrompt: z.string(),
  })
  .strict();
export type Config = z.infer<typeof configSchema>;
export const loadConfig = () => configSchema.parse(JSON.parse(readFileSync(file("config.json"), "utf8")));

export const isWrite = (name: string) =>
  tools.some((tool) => tool.name === name && !tool.annotations.readOnlyHint);
