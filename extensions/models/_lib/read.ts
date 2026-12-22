/**
 * Fetching and reporting. Nothing here changes a checkout, apart from git's
 * own record of origin.
 *
 * @module
 */
import { listed, repositoryOf } from "./checkouts.ts";
import type { Entry } from "./entry.ts";
import { type Exec, type Git, gitUntil, reasonOf } from "./exec.ts";
import { type Incoming, readIncoming, readInTheWay } from "./inway.ts";
import { countApart, type Local, readLocal, underWay } from "./local.ts";
import { type Origin, readOrigin } from "./origin.ts";

/** An entry with nothing known yet. */
const blank = (path: string): Entry => ({
  path,
  state: "unreadable",
  reason: null,
  branch: null,
  head: null,
  defaultBranch: null,
  ahead: null,
  behind: null,
  changed: null,
  untracked: null,
  inTheWay: [],
  pulled: null,
  leftChanged: [],
});

/** What a checkout's own state adds to its entry. */
export const localFacts = ({ branch, head, files }: Local) => {
  const untracked = files.filter((f) => f.kind === "untracked").length;
  return { branch, head, changed: files.length - untracked, untracked };
};

/** An entry, with the incoming commits' paths when they were looked at. */
export interface Judged {
  entry: Entry;
  incoming: Incoming[];
}

/** Say of a checkout whether it can be fast-forwarded to origin's branch. */
export async function judge(
  path: string,
  local: Local,
  origin: Origin,
  git: Git,
): Promise<Judged> {
  const { branch, head } = local;
  const entry: Entry = {
    ...blank(path),
    ...localFacts(local),
    defaultBranch: origin.branch,
  };
  const as = (
    state: Entry["state"],
    reason: string | null,
    incoming: Incoming[] = [],
  ) => ({ entry: { ...entry, state, reason }, incoming });
  const unread = (problem: string) =>
    as("unreadable", `Git can't compare it: ${problem}`);

  if (head === null) return as("blocked", "it has no commits yet");
  const apart = await countApart(head, origin.sha, git);
  if ("problem" in apart) return unread(apart.problem);
  Object.assign(entry, apart);
  const { ahead, behind } = apart;
  if (branch === origin.branch && !ahead && !behind) {
    return as("up-to-date", null);
  }
  // First, as a rebase also has no branch checked out.
  const busy = await underWay(path, git);
  if ("problem" in busy) return unread(busy.problem);
  if (busy.what) return as("blocked", `${busy.what} is under way`);
  if (branch === null) return as("blocked", "no branch is checked out");
  if (branch !== origin.branch) {
    return as("blocked", `it isn't on ${origin.branch}`);
  }
  if (ahead) {
    return as(
      "blocked",
      behind
        ? "it has diverged"
        : `it has ${ahead} commit${ahead === 1 ? "" : "s"} of its own`,
    );
  }
  // git refuses every pull then, whatever it is of.
  if (local.files.some((f) => f.unmerged)) {
    return as("blocked", "it has unresolved conflicts");
  }
  const incoming = await readIncoming(head, origin.sha, git);
  if ("problem" in incoming) return unread(incoming.problem);
  const inTheWay = await readInTheWay(path, incoming, local.files, git);
  if ("problem" in inTheWay) return unread(inTheWay.problem);
  if (inTheWay.length === 0) return as("can-pull", null, incoming);
  entry.inTheWay = inTheWay;
  return as(
    "blocked",
    inTheWay.length === 1
      ? "1 file is in the way"
      : `${inTheWay.length} files are in the way`,
  );
}

/** Fetch and report on every checkout in the setting, all within a time. */
export async function readAll(
  setting: string,
  limitMs: number,
  exec: Exec,
): Promise<Entry[]> {
  const deadline = performance.now() + limitMs;
  const paths = await listed(setting);
  /** The last fetch in each repository, which its next worktree waits for. */
  const turns = new Map<string, Promise<unknown>>();
  const readOne = async (path: string): Promise<Entry> => {
    const git = gitUntil(path, deadline, exec);
    const found = await repositoryOf(path, git);
    if ("problem" in found) return { ...blank(path), reason: found.problem };
    const repository = await Deno.realPath(found.repository);
    const asked = (turns.get(repository) ?? Promise.resolve()).then(() =>
      readOrigin(git)
    );
    turns.set(repository, asked);
    const [local, origin] = await Promise.all([readLocal(git), asked]);
    if ("problem" in local) {
      return { ...blank(path), reason: `Git can't read it: ${local.problem}.` };
    }
    if ("problem" in origin) {
      return {
        ...blank(path),
        ...localFacts(local),
        reason: `Origin can't be read: ${origin.problem}`,
      };
    }
    return (await judge(path, local, origin, git)).entry;
  };
  return await Promise.all(
    paths.map((path) =>
      readOne(path).catch((error): Entry => ({
        ...blank(path),
        // One checkout that can't be looked into doesn't stop the others.
        reason: `It can't be read: ${
          reasonOf({ code: 1, stdout: "", stderr: `${error}`, failure: null })
        }.`,
      }))
    ),
  );
}
