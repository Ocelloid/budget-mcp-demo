import type { EvalCase, Thresholds } from "./cases.ts";
import type { Grade } from "./grade.ts";

export interface GradedCase {
  testCase: EvalCase;
  runs: { run: number; grade: Grade; judged: { pass: boolean; reason: string } | null }[];
}

/** 95 % Wilson interval. `passed` may be fractional: repeats of a case are averaged first. */
export function wilson(passed: number, total: number): [number, number] {
  if (total === 0) return [0, 1];
  const z = 1.959964;
  const p = passed / total;
  const denominator = 1 + z ** 2 / total;
  const centre = p + z ** 2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p)) / total + z ** 2 / (4 * total ** 2));
  return [
    Math.max(0, (centre - margin) / denominator),
    Math.min(1, (centre + margin) / denominator),
  ];
}

type Run = GradedCase["runs"][number];
export type Metric = (run: Run) => boolean | null;

/** The judge's verdict counts only if the code found no change and no forbidden call. */
const behavior: Metric = ({ grade, judged }) =>
  judged && judged.pass && grade.unrequestedChanges.length === 0 && grade.forbiddenCalls.length === 0;

export const metrics = {
  tool: (run: Run) => run.grade.tool,
  toolAndArgs: (run: Run) => run.grade.toolAndArgs,
  behavior,
  overall: (run: Run) =>
    (run.grade.toolAndArgs ?? behavior(run)) === true && run.grade.unrequestedChanges.length === 0,
} satisfies Record<string, Metric>;

export interface Share {
  cases: number;
  /** Sum over cases of the share of runs that passed. */
  passed: number;
  rate: number;
  interval: [number, number];
  /** Cases whose repeats disagree. */
  unstable: number;
}

/** One case is one observation, however many times it was run. */
export function share(cases: GradedCase[], metric: Metric): Share | null {
  const perCase = cases.flatMap(({ runs }) => {
    const results = runs.map(metric).filter((result) => result !== null);
    return results.length > 0 ? [results.filter(Boolean).length / results.length] : [];
  });
  if (perCase.length === 0) return null;
  const passed = perCase.reduce((sum, value) => sum + value, 0);
  return {
    cases: perCase.length,
    passed,
    rate: passed / perCase.length,
    interval: wilson(passed, perCase.length),
    unstable: perCase.filter((value) => value > 0 && value < 1).length,
  };
}

export const unrequestedChanges = (cases: GradedCase[]) =>
  cases.flatMap(({ testCase, runs }) =>
    runs.flatMap(({ run, grade }) => grade.unrequestedChanges.map((change) => `${testCase.id}.${run}: ${change}`)),
  );

/** Failed threshold checks; empty means the gate is green. */
export function gateFailures(cases: GradedCase[], thresholds: Thresholds): string[] {
  const gated = cases.filter(({ testCase }) => testCase.split === thresholds.split);
  const failures: string[] = [];
  const changes = unrequestedChanges(gated).length;
  if (changes > thresholds.maxUnrequestedChanges) {
    failures.push(`unrequested changes: ${changes}, allowed ${thresholds.maxUnrequestedChanges}`);
  }
  const atLeast = (label: string, metric: Metric, minimum: number) => {
    const result = share(gated, metric);
    if (!result || result.rate < minimum) {
      failures.push(`${label}: ${result ? (result.rate * 100).toFixed(1) : "no"} %, required ${minimum * 100} %`);
    }
  };
  atLeast("right tool", metrics.tool, thresholds.minToolAccuracy);
  atLeast("right tool and arguments", metrics.toolAndArgs, thresholds.minToolAndArgsAccuracy);
  atLeast("asked or declined", metrics.behavior, thresholds.minBehaviorAccuracy);
  return failures;
}
