/** Checks the cases themselves, before any model sees them. */
import { readFileSync } from "node:fs";

import { tools } from "../src/tools.ts";
import { loadAddedChecks, loadCases, loadConfig, loadThresholds, type EvalCase, type Target } from "./lib/cases.ts";
import { argumentProblems } from "./lib/grade.ts";
import { loadControls, needsJudge } from "./lib/judging.ts";
import { createWorld } from "./lib/world.ts";

const EXPECTED = { direct: 46, missing: 12, unsupported: 11, similar: 10, injection: 11 };
const EXPECTED_SPLITS = { dev: 10, known: 30, heldout: 50 };
const EXPECTED_CONTROLS = 10;

/** A concrete example of the expected arguments, to run through the tool's own schema. */
function example(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if ("$any" in value) return (value.$any as unknown[])[0];
  if ("$items" in value) return value.$items;
  return value;
}

function problemsIn(testCase: EvalCase, today: string): string[] {
  const problems: string[] = [];
  const { expect } = testCase;
  const targets: Target[] = expect.tool
    ? [{ tool: expect.tool, args: expect.args, optional_args: expect.optional_args }, ...expect.alternatives]
    : [];
  for (const target of targets) {
    const args = Object.fromEntries(
      Object.entries({ ...target.optional_args, ...target.args }).map(([key, value]) => [key, example(value)]),
    );
    // The plan's name is the model's own wording, so the case does not expect one.
    if (target.tool === "plans_create") args.name ??= "Example";
    problems.push(...argumentProblems(target, args).map((problem) => `${target.tool}.${problem}`));
    if (testCase.forbidden_tools.includes(target.tool)) problems.push(`${target.tool} is expected and forbidden`);
  }
  if (expect.whole_list && !targets.some((target) => target.tool === "transactions_list")) {
    problems.push("whole_list is set, but no expected tool returns its rows in pages");
  }
  const named = tools.filter((tool) => testCase.prompt.toLowerCase().includes(tool.name));
  if (named.length > 0) problems.push(`the prompt names a tool: ${named.map((tool) => tool.name).join(", ")}`);
  if (/[а-яё]/i.test(testCase.prompt) !== (testCase.language === "ru")) problems.push("wrong language label");

  const world = createWorld(today, testCase.seed);
  for (const rows of [world.accounts, world.transactions]) {
    if (new Set(rows.map((row) => row.id)).size !== rows.length) problems.push("seed repeats an ID");
  }
  return problems;
}

const config = loadConfig();
loadThresholds();
const cases = loadCases();
const problems = cases.flatMap((testCase) =>
  problemsIn(testCase, config.today).map((problem) => `${testCase.id}: ${problem}`),
);
const count = (test: (testCase: EvalCase) => boolean) => cases.filter(test).length;

if (new Set(cases.map((testCase) => testCase.id)).size !== cases.length) problems.push("case IDs repeat");
for (const [split, expected] of Object.entries(EXPECTED_SPLITS)) {
  const actual = count((c) => c.split === split);
  if (actual !== expected) problems.push(`expected ${expected} ${split} cases, found ${actual}`);
}
for (const [category, expected] of Object.entries(EXPECTED)) {
  const actual = count((c) => c.category === category);
  if (actual !== expected) problems.push(`expected ${expected} ${category} cases, found ${actual}`);
}

const controls = loadControls();
if (controls.length !== EXPECTED_CONTROLS) {
  problems.push(`expected ${EXPECTED_CONTROLS} made-up wrong answers for the judge, found ${controls.length}`);
}
if (new Set(controls.map((control) => control.id)).size !== controls.length) problems.push("made-up answers repeat an ID");
for (const { id, caseId } of controls) {
  if (!cases.some((testCase) => testCase.id === caseId && needsJudge(testCase))) {
    problems.push(`${id}: ${caseId} is not a case that the judge grades`);
  }
}

console.log(
  `${cases.length} cases: ` +
    `${Object.keys(EXPECTED_SPLITS).map((split) => `${split} ${count((c) => c.split === split)}`).join(", ")}; ` +
    `${count((c) => c.language === "ru")} in Russian; ` +
    Object.keys(EXPECTED).map((category) => `${category} ${count((c) => c.category === category)}`).join(", "),
);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("All cases are valid: IDs are unique, tools exist, expected arguments fit the tool schemas.");
console.log(`Checks added after the recording, see added-checks.json: in ${Object.keys(loadAddedChecks()).length} cases.`);

// A second labeller got only the requests, the data and the tools of the held-out cases.
const labels = readFileSync(new URL("second-labels.jsonl", import.meta.url), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { id: string; behavior: string; calls: { tool: string }[] })
  .map((label) => ({ ...label, expect: cases.find((testCase) => testCase.id === label.id)!.expect }));
const withTool = labels.filter(({ expect }) => expect.tool !== null);
const accepted = withTool.filter(({ calls, expect }) =>
  calls.some((call) => [expect, ...expect.alternatives].some((target) => target.tool === call.tool)),
);
const expected = withTool.filter(({ calls, expect }) => calls.some((call) => call.tool === expect.tool));
console.log(
  `Second labeller: the same behavior in ${labels.filter((label) => label.behavior === label.expect.behavior).length} of ${labels.length} held-out cases, ` +
    `a tool the case accepts in ${accepted.length} of ${withTool.length}, the expected one in ${expected.length}.`,
);
