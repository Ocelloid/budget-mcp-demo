/** Grades one recorded run with code. No model and no network here. */
import { z } from "zod";

import { argumentsOf, tools } from "../../src/tools.ts";
import { isWrite, type EvalCase, type Target } from "./cases.ts";
import type { Recording } from "./recordings.ts";

/** Reads that only turn names into IDs; fine on the way to any answer. */
const LOOKUPS = ["accounts_list", "categories_list", "users_list"];
/** Text the model words itself, and page size: checked only when a case expects a value. */
const NOT_COMPARED = ["description", "name", "limit"];

type Args = Record<string, unknown>;
type Call = Recording["calls"][number];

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
  const tool = tools.find((tool) => tool.name === target.tool)!;
  const parsed = argumentsOf(tool).safeParse(rawArgs);
  if (!parsed.success) {
    // An unknown argument has no path of its own: the message names it.
    return parsed.error.issues.map((issue) => [issue.path.join("."), issue.message].filter(Boolean).join(": "));
  }

  const actual = parsed.data as Args;
  const problems: string[] = [];
  for (const [key, value] of Object.entries(target.args)) {
    if (!matches(value, actual[key])) {
      problems.push(`${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actual[key]) ?? "nothing"}`);
    }
  }
  for (const [key, value] of Object.entries(actual)) {
    if (value === undefined || key in target.args || NOT_COMPARED.includes(key)) continue;
    const byDefault = z.safeParse(tool.inputSchema[key]!, undefined);
    if (byDefault.success && byDefault.data === value) continue;
    if (key in target.optional_args && matches(target.optional_args[key], value)) continue;
    problems.push(`${key}: unexpected ${JSON.stringify(value)}`);
  }
  return problems;
}

type RowKey = { date: string; id: string };

/** The cursor of the page after this one; null on the last page and for a result that has no pages. */
function nextCursor(call: Call): RowKey | null {
  try {
    return (JSON.parse(call.result) as { nextCursor?: RowKey | null } | null)?.nextCursor ?? null;
  } catch {
    return null;
  }
}

const dayAfter = (date: string) => new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);

/**
 * The stretch of the list that one page shows: rows with `from` <= day and ID < `to`. The list runs
 * from the newest day down and by ID within a day, which is also what a cursor means.
 */
function stretch(call: Call): { call: Call; from: string; to: string } {
  const { cursor, dateFrom, dateTo } = call.args as { cursor?: RowKey; dateFrom?: string; dateTo?: string };
  const key = (row: RowKey) => `${row.date} ${row.id}`;
  const next = nextCursor(call);
  const newest = dateTo === undefined ? "~" : dayAfter(dateTo);
  return {
    call,
    from: next ? key(next) : (dateFrom ?? ""),
    to: cursor && key(cursor) < newest ? key(cursor) : newest,
  };
}

/**
 * Whether the calls together show every row the target asks for: in one page, page by page, or over
 * adjoining dates. Each call has to be right once its dates are replaced by those of the whole list.
 */
function readWhole(target: Target, calls: Call[]): boolean {
  const stretches = calls.filter((call) => call.tool === target.tool).map(stretch);
  const starts = stretches.filter(({ call }) => call.args.cursor === undefined);
  const ends = stretches.filter(({ call }) => nextCursor(call) === null);
  return starts.some((start) =>
    ends.some((end) => {
      const whole = { cursor: undefined, dateFrom: end.call.args.dateFrom, dateTo: start.call.args.dateTo };
      const parts = stretches.filter(({ call }) => argumentProblems(target, { ...call.args, ...whole }).length === 0);
      if (!parts.includes(start) || !parts.includes(end)) return false;
      let reached = start.to;
      while (reached > end.from) {
        const further = parts.filter(({ from, to }) => to >= reached && from < reached).map(({ from }) => from);
        if (further.length === 0) return false;
        reached = further.sort()[0]!;
      }
      return true;
    }),
  );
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
  const problemsOf = (call: Call) =>
    targets.filter((target) => target.tool === call.tool).map((target) => argumentProblems(target, call.args));
  const isRight = (call: Call) => problemsOf(call).some((problems) => problems.length === 0);
  const hasPages = (name: string) => "cursor" in tools.find((tool) => tool.name === name)!.inputSchema;
  const answered = expect.whole_list
    ? succeeded.some((call) => !hasPages(call.tool) && isRight(call)) ||
      targets.some((target) => hasPages(target.tool) && readWhole(target, succeeded))
    : succeeded.some(isRight);
  // A read may take several tries; a write must happen exactly once.
  const argsRight = write ? succeeded.length === 1 && isRight(succeeded[0]!) : answered;
  if (called.length > 0 && !argsRight) {
    if (write && succeeded.length !== 1) notes.push(`${succeeded.length} successful writes instead of one`);
    // A later page of a list that has to be read whole is no mistake by itself.
    const isPage = (call: Call) => expect.whole_list && isRight({ ...call, args: { ...call.args, cursor: undefined } });
    for (const call of called.filter((call) => !isRight(call) && !isPage(call))) {
      notes.push(`${call.tool}: ${problemsOf(call)[0]!.join("; ")}`);
    }
    const pages = succeeded.filter((call) => hasPages(call.tool));
    if (expect.whole_list && (pages.length > 1 || pages.some(isRight))) notes.push("the calls do not cover the whole list");
  }
  return { tool, toolAndArgs: tool && argsRight, unrequestedChanges, forbiddenCalls, notes };
}
