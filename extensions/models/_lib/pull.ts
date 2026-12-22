/**
 * The one place that changes a checkout: a fast-forward, and nothing else.
 *
 * @module
 */
import { at, withTilde } from "./checkouts.ts";
import type { Entry } from "./entry.ts";
import {
  type Done,
  type Exec,
  gitIn,
  gitUntil,
  reasonOf,
  worked,
} from "./exec.ts";
import { type Incoming, keyFor } from "./inway.ts";
import { type Local, readLocal } from "./local.ts";
import { recorded } from "./origin.ts";
import { judge, localFacts } from "./read.ts";

/** Why git didn't pull, with the files it names. */
function reasonFor(path: string, done: Done): string {
  const reason = reasonOf(done);
  const files = done.stderr.split("\n").filter((l) => l.startsWith("\t"))
    .map((l) => l.trim());
  return (reason.endsWith(":") ? `${reason} ${files.join(", ")}` : reason)
    .replaceAll(path, withTilde(path)).replace(/\.$/, "");
}

/** The files that aren't as they were before a pull that failed. */
async function changedSince(
  root: string,
  before: Local,
  after: Local,
  incoming: Incoming[],
): Promise<string[]> {
  const records = (local: Local) =>
    new Map(local.files.map((f) => [f.path, f.record]));
  const [was, is] = [records(before), records(after)];
  const changed = new Set(
    [...was.keys(), ...is.keys()].filter((p) => was.get(p) !== is.get(p)),
  );
  const key = await keyFor(root);
  const removed = new Set(
    incoming.filter((i) => i.to === "nothing").map((i) => key(i.path)),
  );
  // None of the added files was there just before, apart from one that only
  // gets another letter case. git status doesn't list the ones git ignores.
  for (const { path, from } of incoming) {
    if (
      from !== "nothing" || changed.has(path) || removed.has(key(path))
    ) continue;
    const there = await at(`${root}/${path}`);
    if (there !== null && !there.isDirectory) changed.add(path);
  }
  return [...changed].sort();
}

/**
 * Pull one checkout that the report said is safe to. It is looked at again
 * first, and left alone when that is no longer so.
 */
export async function pull(
  reported: Entry,
  readMs: number,
  exec: Exec,
): Promise<Entry> {
  const { path, defaultBranch } = reported;
  const git = gitUntil(path, performance.now() + readMs, exec);
  const unread = (problem: string): Entry => ({
    ...reported,
    state: "unreadable",
    reason: `Git can't read it just before the pull: ${problem}`,
  });
  const before = await readLocal(git);
  if ("problem" in before) return unread(before.problem);
  const target = await recorded(defaultBranch ?? "", git);
  if (target === null) return unread("its record of origin is gone");
  const { entry, incoming } = await judge(
    path,
    before,
    { branch: defaultBranch ?? "", sha: target },
    git,
  );
  if (entry.state !== "can-pull") return entry;

  const merged = await exec(
    gitIn(
      path,
      "merge",
      "--quiet",
      "--ff-only",
      "--no-squash",
      "--commit",
      "--no-autostash",
      // Without this git replaces an ignored file without a word.
      "--no-overwrite-ignore",
      target,
    ),
    // Stopping it could leave the checkout half-updated.
    null,
    {
      // With a merge strategy in either, git merges in spite of --ff-only.
      [`branch.${defaultBranch}.mergeOptions`]: "",
      "pull.twohead": "ort",
    },
  );

  const after = await readLocal(
    gitUntil(path, performance.now() + readMs, exec),
  );
  const failed = (reason: string, more: Partial<Entry> = {}): Entry => ({
    ...entry,
    state: "failed",
    reason,
    ...more,
  });
  const reason = worked(merged)
    ? "git ended without a reason"
    : reasonFor(path, merged);
  if ("problem" in after) {
    return failed(
      `The pull ended, but the checkout can't be read: ${after.problem}`,
    );
  }
  const now = localFacts(after);
  if (after.head === target && after.branch === entry.branch) {
    return { ...entry, ...now, state: "pulled", reason: null, pulled: target };
  }
  const left = await changedSince(path, before, after, incoming);
  if (after.head !== before.head || after.branch !== before.branch) {
    return failed(
      `The pull failed, and the checkout is now on ${
        after.branch ?? "no branch"
      } at ${after.head}: ${reason}`,
      { ...now, leftChanged: left },
    );
  }
  return left.length === 0
    ? failed(`The pull failed and changed nothing: ${reason}`)
    : failed(
      `The pull stopped part-way, with ${entry.branch} still at ${after.head}: ${reason}`,
      { ...now, leftChanged: left },
    );
}
