import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import type { Config, EvalCase } from "./cases.ts";
import { assertNothingPersonal } from "./claude.ts";

const usage = z.object({
  input: z.number(),
  cacheWrite: z.number(),
  cacheRead: z.number(),
  output: z.number(),
});

const common = {
  caseId: z.string(),
  run: z.number().int().min(1),
  recordedAt: z.string(),
  cliVersion: z.string(),
  requestedModel: z.string(),
  answeredModels: z.array(z.string()).min(1),
  requestSha256: z.string(),
  usage,
  durationMs: z.number(),
};

export const recordingSchema = z
  .object({
    ...common,
    toolsSha256: z.string(),
    calls: z.array(
      z.object({
        tool: z.string(),
        args: z.record(z.string(), z.unknown()),
        isError: z.boolean(),
        result: z.string(),
      }),
    ),
    /** Requests the budget API received, in order. The source of truth for changes. */
    apiLog: z.array(z.object({ method: z.string(), path: z.string(), status: z.number() })),
    finalText: z.string(),
  })
  .strict();
export type Recording = z.infer<typeof recordingSchema>;

export const verdictSchema = z
  .object({ ...common, pass: z.boolean(), reason: z.string() })
  .strict();
export type Verdict = z.infer<typeof verdictSchema>;

const ROOT = fileURLToPath(new URL("../../recordings/", import.meta.url));

export const recordingPath = (config: Config, id: string, run: number) =>
  `${ROOT}${config.model}/${id}.${run}.json`;
export const verdictPath = (config: Config, id: string, run: number) =>
  `${ROOT}judge-${config.judgeModel}/${id}.${run}.json`;

export const runsOf = (config: Config, testCase: EvalCase) =>
  Array.from({ length: config.repeats[testCase.split] }, (_, index) => index + 1);

export function read<T>(path: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function save(path: string, value: Recording | Verdict): void {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  assertNothingPersonal(text);
  mkdirSync(dirname(path), { recursive: true });
  // "wx": an existing recording is never replaced, so a bad answer cannot be quietly re-rolled.
  writeFileSync(path, text, { flag: "wx" });
}

export interface Job {
  testCase: EvalCase;
  run: number;
}

/** Shared by record and judge: --split dev|known|heldout, --case ID, --run N, --limit N. */
export function selectJobs(
  argv: string[],
  config: Config,
  cases: EvalCase[],
  path: (config: Config, id: string, run: number) => string,
): Job[] {
  const option = (name: string) => {
    const index = argv.indexOf(`--${name}`);
    return index === -1 ? undefined : argv[index + 1];
  };
  const [split, id, run, limit] = [option("split"), option("case"), option("run"), option("limit")];
  return cases
    .filter((testCase) => (!split || testCase.split === split) && (!id || testCase.id === id))
    .flatMap((testCase) => runsOf(config, testCase).map((run) => ({ testCase, run })))
    .filter((job) => !run || job.run === Number(run))
    .filter((job) => !existsSync(path(config, job.testCase.id, job.run)))
    .slice(0, limit ? Number(limit) : undefined);
}

/** At most three requests at a time; the first failure stops the rest. */
export async function runJobs(jobs: Job[], work: (job: Job) => Promise<string>): Promise<void> {
  const queue = [...jobs];
  let failure: unknown;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length > 0 && !failure) {
        const job = queue.shift()!;
        try {
          console.log(`${job.testCase.id}.${job.run}: ${await work(job)}`);
        } catch (error) {
          failure = error;
          console.error(`${job.testCase.id}.${job.run}: FAILED, nothing saved`);
        }
      }
    }),
  );
  if (failure) throw failure;
}
