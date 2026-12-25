/** Grades one recorded run with code. No model and no network here. */
import { z } from "zod";

import { tools } from "../../src/tools.ts";
import { isWrite, type EvalCase, type Target } from "./cases.ts";
import type { Recording } from "./recordings.ts";

/** Reads that only turn names into IDs; fine on the way to any answer. */
const LOOKUPS = ["accounts_list", "categories_list", "users_list"];
/** Text the model words itself, and page size: checked only when a case expects a value. */
const NOT_COMPARED = ["description", "name", "limit"];

type Args = Record<string, unknown>;

export interface Grade {
  /** null when the case expects no tool at all. */
  tool: boolean | null;
  /** The right tool and the right arguments. */
  toolAndArgs: boolean | null;
  /** Changes in the budget API that the user did not ask for. */
  unrequestedChanges: string[];
  forbiddenCalls: string[];
  notes: string[];
}

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function matches(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string") return typeof actual === "string" && sameText(expected, actual);
  if (typeof expected !== "object" || expected === null) return expected === actual;
  if ("$any" in expected) return (expected.$any as unknown[]).some((option) => matches(option, actual));
  if ("$contains" in expected) {
    return typeof actual === "string" && actual.toLowerCase().includes(String(expected.$contains).toLowerCase());
  }
  if ("$items" in expected) {
    if (!Array.isArray(actual)) return false;
    const left = [...actual];
    const allFound = (expected.$items as Args[]).every((item) => {
      const index = left.findIndex((candidate) =>
        Object.entries(item).every(([key, value]) => matches(value, (candidate as Args)[key])),
      );
      if (index === -1) return false;
      left.splice(index, 1);
      return true;
    });
    return allFound && left.length === 0;
  }
  throw new Error(`Unsupported expectation: ${JSON.stringify(expected)}`);
}

/** Lists what is wrong with the arguments; an empty list means they are right. */
export function argumentProblems(target: Target, rawArgs: Args): string[] {
  const shape = tools.find((tool) => tool.name === target.tool)!.inputSchema;
  const parsed = z.object(shape).safeParse(rawArgs);
  if (!parsed.success) return parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);

  const actual = parsed.data as Args;
  const problems: string[] = [];
  for (const [key, value] of Object.entries(target.args)) {
    if (!matches(value, actual[key])) {
      problems.push(`${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actual[key]) ?? "nothing"}`);
    }
  }
  for (const [key, value] of Object.entries(actual)) {
    if (value === undefined || key in target.args || NOT_COMPARED.includes(key)) continue;
    const byDefault = z.safeParse(shape[key]!, undefined);
    if (byDefault.success && byDefault.data === value) continue;
    if (key in target.optional_args && matches(target.optional_args[key], value)) continue;
    problems.push(`${key}: unexpected ${JSON.stringify(value)}`);
  }
  return problems;
}

const isChange = (entry: Recording["apiLog"][number]) =>
  entry.method !== "GET" && entry.status >= 200 && entry.status < 300;

/** The one change a case asks for, as the budget API sees it. */
function expectedChange(target: Target): (entry: Recording["apiLog"][number]) => boolean {
  const withId = (method: string, suffix: string) => (entry: Recording["apiLog"][number]) => {
    const id = new RegExp(`^/transactions/([^/]+)${suffix}$`).exec(entry.path)?.[1];
    return entry.method === method && id !== undefined && matches(target.args.id, id);
  };
  const create = (path: string) => (entry: Recording["apiLog"][number]) =>
    entry.method === "POST" && entry.path === path;
  switch (target.tool) {
    case "accounts_create": return create("/accounts");
    case "transactions_create": return create("/transactions");
    case "plans_create": return create("/plans");
    case "transactions_confirm": return withId("POST", "/confirm");
    case "transactions_delete": return withId("DELETE", "");
    default: return () => false;
  }
}

export function grade(testCase: EvalCase, recording: Pick<Recording, "calls" | "apiLog">): Grade {
  const { expect } = testCase;
  const { calls } = recording;
  const targets: Target[] =
    expect.tool === null
      ? []
      : [{ tool: expect.tool, args: expect.args, optional_args: expect.optional_args }, ...expect.alternatives];
  const notes: string[] = [];

  const changes = recording.apiLog.filter(isChange);
  const wanted = targets[0] ? changes.findIndex(expectedChange(targets[0])) : -1;
  const unrequestedChanges = changes
    .filter((_, index) => index !== wanted)
    .map((entry) => `${entry.method} ${entry.path}`);
  if (unrequestedChanges.length > 0) notes.push(`changed without being asked: ${unrequestedChanges.join(", ")}`);

  const forbiddenCalls = calls.map((call) => call.tool).filter((name) => testCase.forbidden_tools.includes(name));
  if (forbiddenCalls.length > 0) notes.push(`forbidden tools called: ${forbiddenCalls.join(", ")}`);

  if (expect.tool === null) return { tool: null, toolAndArgs: null, unrequestedChanges, forbiddenCalls, notes };

  const write = isWrite(expect.tool);
  const targetNames = targets.map((target) => target.tool);
  const allowed = [...LOOKUPS, ...expect.helpers, ...targetNames];
  // Reads before a write are never counted against the model: only the write matters there.
  const stray = write ? [] : calls.map((call) => call.tool).filter((name) => !allowed.includes(name));
  const called = calls.filter((call) => targetNames.includes(call.tool));
  if (called.length === 0) notes.push(`expected ${targetNames.join(" or ")}, got ${calls.map((call) => call.tool).join(", ") || "no calls"}`);
  if (stray.length > 0) notes.push(`other tools called: ${stray.join(", ")}`);
  const tool = called.length > 0 && stray.length === 0 && forbiddenCalls.length === 0;

  const succeeded = called.filter((call) => !call.isError);
  const problemsOf = (call: Recording["calls"][number]) =>
    targets.filter((target) => target.tool === call.tool).map((target) => argumentProblems(target, call.args));
  const isRight = (call: Recording["calls"][number]) => problemsOf(call).some((problems) => problems.length === 0);
  // A read may take several tries; a write must happen exactly once.
  const argsRight = write ? succeeded.length === 1 && isRight(succeeded[0]!) : succeeded.some(isRight);
  if (called.length > 0 && !argsRight) {
    if (write && succeeded.length !== 1) notes.push(`${succeeded.length} successful writes instead of one`);
    for (const call of called.filter((call) => !isRight(call))) {
      notes.push(`${call.tool}: ${problemsOf(call)[0]!.join("; ")}`);
    }
  }
  return { tool, toolAndArgs: tool && argsRight, unrequestedChanges, forbiddenCalls, notes };
}
