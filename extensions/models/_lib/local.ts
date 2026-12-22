/**
 * What a checkout says about itself: branch, head, uncommitted files, and
 * whether something is under way in it.
 *
 * @module
 */
import { at } from "./checkouts.ts";
import { type Git, reasonOf, worked } from "./exec.ts";

/** One file that isn't as committed. */
export interface Uncommitted {
  path: string;
  kind: "changed" | "deleted" | "untracked";
  /** It is in the index already. */
  staged: boolean;
  submodule: boolean;
  /** It has conflicts nobody resolved, with or without a merge under way. */
  unmerged: boolean;
  /** git's whole line about it. */
  record: string;
}

/** The state of a checkout. */
export interface Local {
  /** Null when no branch is checked out. */
  branch: string | null;
  /** The head's SHA; null when there are no commits yet. */
  head: string | null;
  files: Uncommitted[];
}

/** Read the output of `git status --porcelain=v2 -z --branch --no-renames`. */
function parseStatus(output: string): Local {
  const local: Local = { branch: null, head: null, files: [] };
  for (const record of output.split("\0")) {
    const fields = record.split(" ");
    // Each kind of line has its own number of fields before the path.
    const from = (n: number) => fields.slice(n).join(" ");
    if (record.startsWith("# branch.oid ")) {
      local.head = fields[2] === "(initial)" ? null : fields[2];
    } else if (record.startsWith("# branch.head ")) {
      local.branch = from(2) === "(detached)" ? null : from(2);
    } else if (fields[0] === "1" || fields[0] === "u") {
      const [, state, submodule] = fields;
      local.files.push({
        path: from(fields[0] === "1" ? 8 : 10),
        kind: state.includes("D") ? "deleted" : "changed",
        staged: state[0] !== ".",
        submodule: submodule.startsWith("S"),
        unmerged: fields[0] === "u",
        record,
      });
    } else if (fields[0] === "?") {
      local.files.push({
        // A repository inside the checkout is listed as a folder.
        path: from(1).replace(/\/$/, ""),
        kind: "untracked",
        staged: false,
        submodule: false,
        unmerged: false,
        record,
      });
    }
  }
  return local;
}

/** The checkout's state, or why git can't give it. */
export async function readLocal(
  git: Git,
): Promise<Local | { problem: string }> {
  const status = await git(
    "status",
    "--porcelain=v2",
    "-z",
    "--branch",
    "--no-ahead-behind",
    "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=none",
  );
  return worked(status)
    ? parseStatus(status.stdout)
    : { problem: reasonOf(status) };
}

/** What git keeps while something is under way, and what that is. */
const UNDER_WAY = [
  ["MERGE_HEAD", "a merge"],
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase or am"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
  ["sequencer", "a cherry-pick or revert"],
];

/** What is under way in the checkout; null for nothing. */
export async function underWay(
  path: string,
  git: Git,
): Promise<{ what: string | null } | { problem: string }> {
  const asked = await git(
    "rev-parse",
    ...UNDER_WAY.flatMap(([file]) => ["--git-path", file]),
  );
  if (!worked(asked)) return { problem: reasonOf(asked) };
  const files = asked.stdout.split("\n");
  for (const [i, [, what]] of UNDER_WAY.entries()) {
    const file = files[i].startsWith("/") ? files[i] : `${path}/${files[i]}`;
    if (await at(file) !== null) return { what };
  }
  return { what: null };
}

/** How many commits the head has that a commit doesn't, and the other way round. */
export async function countApart(
  head: string,
  target: string,
  git: Git,
): Promise<{ ahead: number; behind: number } | { problem: string }> {
  const counted = await git(
    "rev-list",
    "--left-right",
    "--count",
    `${head}...${target}`,
    "--",
  );
  if (!worked(counted)) return { problem: reasonOf(counted) };
  const [ahead, behind] = counted.stdout.trim().split("\t").map(Number);
  return { ahead, behind };
}
