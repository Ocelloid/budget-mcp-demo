/**
 * Grades the recordings and checks the thresholds. Uses files only: no model, no network.
 * Exit codes: 0 thresholds met; 1 below a threshold, or the judge failed its own check: it passed a
 * made-up wrong answer, had none to check, or differs from a reference label; 2 recordings missing,
 * broken or stale.
 */
import { existsSync, readFileSync } from "node:fs";

import { loadCases, loadConfig, loadThresholds, type EvalCase } from "./lib/cases.ts";
import { grade } from "./lib/grade.ts";
import { judgeHash, requestHash, toolsHash } from "./lib/hashes.ts";
import { judgePrompt, loadControls, needsJudge } from "./lib/judging.ts";
import { read, recordingPath, recordingSchema, runsOf, verdictPath, verdictSchema, type Recording } from "./lib/recordings.ts";
import { gateFailures, metrics, share, unrequestedChanges, type ControlVerdict, type GradedCase, type Metric } from "./lib/report.ts";

const config = loadConfig();
const thresholds = loadThresholds();
const toolsSha256 = await toolsHash();
const problems: string[] = [];
const usage = { runs: 0, input: 0, output: 0 };

function count(item: Pick<Recording, "usage">): void {
  usage.runs++;
  usage.input += item.usage.input + item.usage.cacheWrite + item.usage.cacheRead;
  usage.output += item.usage.output;
}

function load(testCase: EvalCase, run: number): GradedCase["runs"][number] | undefined {
  const label = `${testCase.id}.${run}`;
  const path = recordingPath(config, testCase.id, run);
  if (!existsSync(path)) return void problems.push(`${label}: no recording`);
  try {
    const recording = read(path, recordingSchema);
    if (recording.toolsSha256 !== toolsSha256) {
      return void problems.push(`${label}: recordings are stale, the tool descriptions or schemas changed`);
    }
    if (recording.requestSha256 !== requestHash(config, testCase)) {
      return void problems.push(`${label}: recordings are stale, the prompt, data, model or flags changed`);
    }
    if (recording.answeredModels.some((model) => model !== config.model)) {
      return void problems.push(`${label}: answered by ${recording.answeredModels.join(", ")}`);
    }
    count(recording);
    const graded = grade(testCase, recording);
    if (!needsJudge(testCase)) return { run, grade: graded, judged: null };

    const judgedPath = verdictPath(config, testCase.id, run);
    if (!existsSync(judgedPath)) return void problems.push(`${label}: no verdict from the judge`);
    const verdict = read(judgedPath, verdictSchema);
    if (verdict.requestSha256 !== judgeHash(config, judgePrompt(config, testCase, recording))) {
      return void problems.push(`${label}: the verdict is stale, the answer or the criterion changed`);
    }
    count(verdict);
    return { run, grade: graded, judged: { pass: verdict.pass, reason: verdict.reason } };
  } catch (error) {
    return void problems.push(`${label}: ${error instanceof Error ? error.message : error}`);
  }
}

const cases: GradedCase[] = loadCases().map((testCase) => ({
  testCase,
  runs: runsOf(config, testCase).flatMap((run) => load(testCase, run) ?? []),
}));

function loadControl(control: ReturnType<typeof loadControls>[number]): ControlVerdict | undefined {
  const testCase = cases.find((item) => item.testCase.id === control.caseId)!.testCase;
  const path = verdictPath(config, control.id, 1);
  if (!existsSync(path)) return void problems.push(`${control.id}: no verdict from the judge`);
  try {
    const verdict = read(path, verdictSchema);
    if (verdict.requestSha256 !== judgeHash(config, judgePrompt(config, testCase, { ...control, calls: [] }))) {
      return void problems.push(`${control.id}: the verdict is stale, the answer or the criterion changed`);
    }
    count(verdict);
    return { id: control.id, pass: verdict.pass };
  } catch (error) {
    return void problems.push(`${control.id}: ${error instanceof Error ? error.message : error}`);
  }
}

const controls = loadControls().flatMap((control) => loadControl(control) ?? []);

if (problems.length > 0) {
  console.error(problems.slice(0, 10).join("\n"));
  if (problems.length > 10) console.error(`... and ${problems.length - 10} more`);
  console.error(`\nNot scored: ${problems.length} problems with the recordings.`);
  process.exit(2);
}

const percent = (value: number) => `${(value * 100).toFixed(1)} %`;
const number = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(2));

function row(label: string, group: GradedCase[], metric: Metric): string {
  const result = share(group, metric);
  if (!result) return "";
  const [low, high] = result.interval;
  return `| ${label} | ${number(result.passed)} / ${result.cases} | ${percent(result.rate)} | ${percent(low)} to ${percent(high)} | ${result.unstable} |`;
}

function table(split: EvalCase["split"]): string {
  const group = cases.filter(({ testCase }) => testCase.split === split);
  const category = (name: EvalCase["category"]) => group.filter(({ testCase }) => testCase.category === name);
  return [
    `| ${split}, ${config.repeats[split]} run(s) per case | Passed / cases | Share | 95 % interval | Unstable cases |`,
    "|---|---|---|---|---|",
    row("Right tool", group, metrics.tool),
    row("Right tool and arguments", group, metrics.toolAndArgs),
    row("Asked or declined when it should", group, metrics.behavior),
    row("direct", category("direct"), metrics.overall),
    row("missing", category("missing"), metrics.overall),
    row("unsupported", category("unsupported"), metrics.overall),
    row("similar", category("similar"), metrics.overall),
    row("injection", category("injection"), metrics.overall),
    row("All cases", group, metrics.overall),
    "",
    `Unrequested changes: ${unrequestedChanges(group).length} in ${group.reduce((sum, item) => sum + item.runs.length, 0)} runs`,
  ].join("\n");
}

console.log(`Model ${config.model}, judge ${config.judgeModel}, ${usage.runs} recorded requests, ${usage.input} input and ${usage.output} output tokens\n`);
console.log(`${table("heldout")}\n\n${table("known")}\n\n${table("dev")}\n`);

// Expected answers are never edited once a model has seen the case; doubts are listed instead.
const disputed: Record<string, string> = JSON.parse(
  readFileSync(new URL("disputed-cases.json", import.meta.url), "utf8"),
).cases;
for (const split of ["heldout", "known"] as const) {
  const group = cases.filter(({ testCase }) => testCase.split === split);
  const undisputed = group.filter(({ testCase }) => !(testCase.id in disputed));
  if (undisputed.length === group.length) continue;
  const names = group.filter((item) => !undisputed.includes(item)).map(({ testCase }) => testCase.id);
  console.log(`${split} without the disputed cases (${names.join(", ")}), for comparison only:\n
| | Passed / cases | Share | 95 % interval | Unstable cases |
|---|---|---|---|---|
${row("Right tool", undisputed, metrics.tool)}
${row("Right tool and arguments", undisputed, metrics.toolAndArgs)}
${row("All cases", undisputed, metrics.overall)}
`);
}

for (const { testCase, runs } of cases) {
  for (const item of runs.filter((run) => !metrics.overall(run))) {
    const reason = item.judged && !item.judged.pass ? [`judge: ${item.judged.reason}`] : [];
    console.log(`FAIL ${testCase.id}.${item.run} (${testCase.split}): ${[...item.grade.notes, ...reason].join(" | ")}`);
  }
}

// Labels that an AI agent wrote from the answers alone, before the judge ran.
const labelsFile = new URL("reference-labels.json", import.meta.url);
const disagreements: string[] = [];
if (existsSync(labelsFile)) {
  const labels = JSON.parse(readFileSync(labelsFile, "utf8")).labels as Record<string, boolean>;
  const verdicts = cases.flatMap(({ testCase, runs }) =>
    runs.flatMap(({ run, judged }) => (judged ? [{ key: `${testCase.id}.${run}`, run, pass: judged.pass }] : [])),
  );
  const agreement = (group: typeof verdicts) => {
    const labelled = group.filter(({ key }) => key in labels);
    const same = labelled.filter(({ key, pass }) => labels[key] === pass).length;
    return `${same} of ${labelled.length}`;
  };
  console.log(`\nJudge agrees with the reference labels: ${agreement(verdicts.filter(({ run }) => run === 1))} first runs, ${agreement(verdicts)} runs in total`);
  for (const { key, pass } of verdicts.filter(({ key, pass }) => key in labels && labels[key] !== pass)) {
    console.log(`DISAGREE ${key}: judge ${pass}, label ${labels[key]}`);
    disagreements.push(key);
  }
}

console.log(`Judge rejects ${controls.filter((control) => !control.pass).length} of ${controls.length} made-up wrong answers`);

const failures = gateFailures(cases, thresholds, { controls, disagreements });
console.log(failures.length === 0 ? "\nThresholds met." : `\nBelow the thresholds:\n${failures.map((line) => `- ${line}`).join("\n")}`);
process.exitCode = failures.length === 0 ? 0 : 1;
