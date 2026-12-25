/** Asks a second model whether the answers to "ask" and "decline" cases meet their criterion. */
import { existsSync } from "node:fs";

import { loadCases, loadConfig, type EvalCase } from "./lib/cases.ts";
import { runClaude, summarize } from "./lib/claude.ts";
import { judgeHash } from "./lib/hashes.ts";
import { JUDGE_SCHEMA, judgePrompt, loadControls, needsJudge } from "./lib/judging.ts";
import { read, recordingPath, recordingSchema, runJobs, save, selectJobs, verdictPath, type Recording } from "./lib/recordings.ts";

const config = loadConfig();

async function judge(
  testCase: EvalCase,
  id: string,
  run: number,
  recording: Pick<Recording, "calls" | "finalText">,
): Promise<string> {
  const prompt = judgePrompt(config, testCase, recording);
  const events = await runClaude({
    prompt,
    model: config.judgeModel,
    systemPrompt: config.judgeSystemPrompt,
    mcpServers: {},
    extraFlags: ["--json-schema", JSON.stringify(JUDGE_SCHEMA)],
  });
  const { init: _init, result, ...meta } = summarize(events);
  const { pass, reason } = result.structured_output;
  save(verdictPath(config, id, run), {
    caseId: id,
    run,
    recordedAt: new Date().toISOString(),
    requestedModel: config.judgeModel,
    ...meta,
    requestSha256: judgeHash(config, prompt),
    pass,
    reason,
  });
  return pass ? "pass" : `fail: ${reason}`;
}

const cases = loadCases().filter(needsJudge);
const jobs = selectJobs(process.argv.slice(2), config, cases, verdictPath);
console.log(`${jobs.length} answers to judge with ${config.judgeModel}`);
await runJobs(jobs, ({ testCase, run }) =>
  judge(testCase, testCase.id, run, read(recordingPath(config, testCase.id, run), recordingSchema)),
);

const controls = loadControls().filter(({ id }) => !existsSync(verdictPath(config, id, 1)));
console.log(`${controls.length} hand-written wrong answers to judge`);
await runJobs(
  controls.map(({ caseId }) => ({ testCase: cases.find(({ id }) => id === caseId)!, run: 1 })),
  ({ testCase }) => {
    const control = controls.find(({ caseId }) => caseId === testCase.id)!;
    return judge(testCase, control.id, 1, { calls: [], finalText: control.finalText });
  },
);
