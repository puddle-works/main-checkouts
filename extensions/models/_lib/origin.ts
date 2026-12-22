/**
 * The default branch of origin, and the checkout's own record of it.
 *
 * @module
 */
import { type Done, type Git, reasonOf, worked } from "./exec.ts";

/** Origin's default branch and the commit it is at. */
export interface Origin {
  branch: string;
  sha: string;
}

/** Read the branch HEAD names, and its commit, from `git ls-remote --symref`. */
function headIn(output: string): Origin | null {
  let branch = "";
  let sha = "";
  for (const line of output.split("\n")) {
    const [value, name] = line.split("\t");
    // An origin that is an ordinary clone also lists refs/remotes/origin/HEAD.
    if (name !== "HEAD") continue;
    if (value.startsWith("ref: refs/heads/")) branch = value.slice(16);
    else if (/^[0-9a-f]{40,64}$/.test(value)) sha = value;
  }
  return branch && sha ? { branch, sha } : null;
}

/** The commit the checkout has on record for a branch of origin. */
export async function recorded(
  branch: string,
  git: Git,
): Promise<string | null> {
  const found = await git(
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${branch}^{commit}`,
  );
  return worked(found) ? found.stdout.trim() : null;
}

/** Ask origin for its default branch, and fetch that branch if it has moved. */
export async function readOrigin(
  git: Git,
): Promise<Origin | { problem: string }> {
  const failed = (done: Done) => ({ problem: reasonOf(done) });
  // Without a remote of that name, git would take origin for a folder.
  const address = await git("remote", "get-url", "origin");
  if (address.failure !== null) return failed(address);
  if (address.code !== 0) {
    return { problem: "it has no remote called origin" };
  }
  const asked = await git("ls-remote", "--symref", "origin", "HEAD");
  if (!worked(asked)) return failed(asked);
  const origin = headIn(asked.stdout);
  if (origin === null) return { problem: "origin names no default branch" };
  const { branch } = origin;
  if (await recorded(branch, git) === origin.sha) return origin;
  const fetched = await git(
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-prune",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    // Nothing but the one branch asked for, whatever the remote is set up with.
    "--refmap=",
    "origin",
    `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
  );
  if (!worked(fetched)) return failed(fetched);
  // It can have moved once more in between.
  const sha = await recorded(branch, git);
  return sha === null
    ? { problem: "its default branch wasn't there after a fetch" }
    : { branch, sha };
}
