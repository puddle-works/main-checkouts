/**
 * @puddleworks/main-checkouts — Recipe wanted: pull both main checkouts for me
 *
 * For a set list of local main checkouts, fetch each and report how far it is behind the default branch of its origin and whether it can be fast-forwarded without touching any uncommitted file, and fast-forward the safe ones only when a run is given apply=true, without calling a model.
 *
 * Output: One entry per configured checkout, in the order set: its path; its branch, or that no branch is checked out; clean, or the counts of changed and untracked files; the default branch as origin itself names it; the commits behind and ahead of it after a fetch; and whether it can be fast-forwarded. When it cannot, the reason: another branch or none, commits of its own, diverged, a merge or rebase under way, or the files that the incoming commits would overwrite. With apply true, each checkout that can be fast-forwarded is, with git merge --ff-only, and its new head SHA is given; every uncommitted file stays as it was. A checkout that is missing, is not the top of a git checkout, or whose origin cannot be read is reported with the reason, is never changed, and does not stop the others. When every checkout is already at the default branch of its origin the answer is "Both main checkouts are up to date.", or the same for the number in the list when it is not two.
 *
 * Out of scope:
 * - Merges, rebases, resets, stashing or discarding local changes
 * - Pulling a checkout that is not on the default branch, has diverged, has commits of its own, or has files the incoming commits would overwrite: these are reported and left alone
 * - Deployed checkouts that need relocating or validation after an update (request #142)
 * - Pushing anything
 *
 * `status` only fetches and reports, and is what the recipe calls. `run` does
 * the same, and pulls when it is given apply=true.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { answerOf } from "./_lib/answer.ts";
import { type Entry, EntrySchema } from "./_lib/entry.ts";
import { type Exec, exec } from "./_lib/exec.ts";
import { pull } from "./_lib/pull.ts";
import { readAll } from "./_lib/read.ts";

export { answerOf };

/**
 * How long `status` may take in all. The recipe has 10 seconds, with swamp's
 * own start in them.
 */
const STATUS_MS = 7_500;
/** How long `run` may read before it pulls, for each reading. */
const RUN_MS = 60_000;

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  checkouts: z.string().min(1).describe(
    "The main checkouts to look after: full paths, or paths starting with ~/, separated by commas or new lines.",
  ),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  apply: z.boolean().default(false).describe(
    "Fast-forward the checkouts that are safe to pull. False only fetches and reports what a pull would do.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/**
 * One run's result. One entry per configured checkout, in the order set: its path; its branch, or that no branch is checked out; clean, or the counts of changed and untracked files; the default branch as origin itself names it; the commits behind and ahead of it after a fetch; and whether it can be fast-forwarded. When it cannot, the reason: another branch or none, commits of its own, diverged, a merge or rebase under way, or the files that the incoming commits would overwrite. With apply true, each checkout that can be fast-forwarded is, with git merge --ff-only, and its new head SHA is given; every uncommitted file stays as it was. A checkout that is missing, is not the top of a git checkout, or whose origin cannot be read is reported with the reason, is never changed, and does not stop the others. When every checkout is already at the default branch of its origin the answer is "Both main checkouts are up to date.", or the same for the number in the list when it is not two.
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  checkouts: z.array(EntrySchema).describe("Every checkout, in the order set"),
  answer: z.string().describe("All of it in words"),
  items: z.array(z.object({ text: z.string() })).describe(
    "The answer for the recipe; none when both checkouts are up to date, which the recipe says itself",
  ),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** Fetch and report on every checkout. It has no way to pull one. */
export async function status(
  settings: GlobalArgs,
  using: Exec = exec,
): Promise<Entry[]> {
  return await readAll(settings.checkouts, STATUS_MS, using);
}

/** Fetch and report on every checkout, and with apply pull the ones that are safe to. */
export async function run(
  args: RunArgs,
  settings: GlobalArgs,
  using: Exec = exec,
): Promise<Entry[]> {
  const entries = await readAll(settings.checkouts, RUN_MS, using);
  if (!args.apply) return entries;
  const after: Entry[] = [];
  for (const entry of entries) {
    after.push(
      entry.state === "can-pull" ? await pull(entry, RUN_MS, using) : entry,
    );
  }
  return after;
}

/** What the methods call. Tests swap these to check the wiring without the real behaviour. */
export const behaviour = { run, status };

/** The result of one run, from its entries. */
export function resultOf(args: RunArgs, checkouts: Entry[]): Result {
  const answer = answerOf(checkouts);
  const both = checkouts.length === 2 &&
    checkouts.every((e) => e.state === "up-to-date");
  return {
    args,
    checkouts,
    answer,
    items: both || answer === "" ? [] : [{ text: answer }],
    ranAt: new Date().toISOString(),
  };
}

interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: { info: (text: string, values?: Record<string, unknown>) => void };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** Run one of the methods, log what it did, and store the result. */
async function answer(
  args: RunArgs,
  context: MethodContext,
  read: () => Promise<Entry[]>,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  context.logger?.info("Reading the main checkouts, pulling: {apply}", {
    apply: args.apply,
  });
  const result = resultOf(args, await read());
  const handle = await context.writeResource("result", "result", result);
  const states = result.checkouts.map((e) => e.state);
  context.logger?.info(
    "Stored the result: {count} checkouts, {pulled} pulled, {failed} failed",
    {
      count: states.length,
      pulled: states.filter((s) => s === "pulled").length,
      failed: states.filter((s) => s === "failed").length,
    },
  );
  return { dataHandles: [handle] };
}

/** The `@puddleworks/main-checkouts` model: `status` reports, `run` can also pull; both write one result. */
export const model = {
  type: "@puddleworks/main-checkouts",
  version: "2026.12.22.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        'One entry per configured checkout, in the order set: its path; its branch, or that no branch is checked out; clean, or the counts of changed and untracked files; the default branch as origin itself names it; the commits behind and ahead of it after a fetch; and whether it can be fast-forwarded. When it cannot, the reason: another branch or none, commits of its own, diverged, a merge or rebase under way, or the files that the incoming commits would overwrite. With apply true, each checkout that can be fast-forwarded is, with git merge --ff-only, and its new head SHA is given; every uncommitted file stays as it was. A checkout that is missing, is not the top of a git checkout, or whose origin cannot be read is reported with the reason, is never changed, and does not stop the others. When every checkout is already at the default branch of its origin the answer is "Both main checkouts are up to date.", or the same for the number in the list when it is not two.',
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "For a set list of local main checkouts, fetch each and report how far it is behind the default branch of its origin and whether it can be fast-forwarded without touching any uncommitted file, and fast-forward the safe ones only when a run is given apply=true, without calling a model.",
      arguments: RunArgsSchema,
      execute: (args: RunArgs, context: MethodContext) =>
        answer(
          args,
          context,
          () => behaviour.run(args, context.globalArgs),
        ),
    },
    status: {
      description:
        "Fetch each main checkout and report how far it is behind the default branch of its origin, whether it can be fast-forwarded and what is in the way. It never pulls: apart from git's own record of origin, nothing in a checkout changes. The recipe calls this.",
      arguments: z.object({}),
      execute: (_args: Record<string, never>, context: MethodContext) =>
        answer(
          { apply: false },
          context,
          () => behaviour.status(context.globalArgs),
        ),
    },
  },
};
