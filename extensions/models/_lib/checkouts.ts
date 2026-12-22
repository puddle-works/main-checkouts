/**
 * The list of checkouts in the setting, and the folders it means.
 *
 * @module
 */
import { type Git, reasonOf, worked } from "./exec.ts";

/** The most checkouts a list may hold. */
export const MAX_CHECKOUTS = 20;

/** The home folder, or nothing when there is none. */
export function homeFolder(): string {
  return (Deno.env.get("HOME") ?? "").replace(/\/+$/, "");
}

/** A path as a person writes it, with the home folder as ~. */
export function withTilde(path: string): string {
  const home = homeFolder();
  return home && (path === home || path.startsWith(`${home}/`))
    ? `~${path.slice(home.length)}`
    : path;
}

/** The full paths in the setting, in its order, each folder once. */
export async function listed(setting: string): Promise<string[]> {
  const names = setting.split(/[,\r\n]/).map((n) => n.trim()).filter((n) =>
    n !== ""
  );
  if (names.length === 0) throw new Error("checkouts: no checkout is listed");
  if (names.length > MAX_CHECKOUTS) {
    throw new Error(
      `checkouts: ${names.length} are listed, and ${MAX_CHECKOUTS} is the most`,
    );
  }
  const paths = names.map((name) => {
    const path = name.startsWith("~/") ? homeFolder() + name.slice(1) : name;
    if (!path.startsWith("/")) {
      throw new Error(
        `checkouts: ${name} isn't a full path; start it with / or ~/`,
      );
    }
    return path.replace(/\/+$/, "") || "/";
  });
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const path of paths) {
    const real = await Deno.realPath(path).catch(() => path);
    if (seen.has(real)) continue;
    seen.add(real);
    kept.push(path);
  }
  return kept;
}

/** What is at a path, itself and not what a link leads to; null for nothing. */
export async function at(path: string): Promise<Deno.FileInfo | null> {
  try {
    return await Deno.lstat(path);
  } catch (error) {
    if (
      error instanceof Deno.errors.NotFound ||
      error instanceof Deno.errors.NotADirectory
    ) return null;
    throw error;
  }
}

/**
 * The repository's own folder, which its worktrees share; or why the path is
 * no checkout.
 */
export async function repositoryOf(
  path: string,
  git: Git,
): Promise<{ repository: string } | { problem: string }> {
  const notOne = { problem: "It isn't the top of a git checkout." };
  try {
    if (!(await Deno.stat(path)).isDirectory) return notOne;
  } catch (error) {
    return error instanceof Deno.errors.NotFound
      ? { problem: "It isn't there." }
      : { problem: "It can't be opened." };
  }
  const asked = await git(
    "rev-parse",
    "--is-inside-work-tree",
    "--show-prefix",
    "--git-common-dir",
  );
  const [inside, prefix, common] = asked.stdout.split("\n");
  if (worked(asked)) {
    if (inside !== "true") return notOne;
    if (prefix === "") {
      return {
        repository: common.startsWith("/") ? common : `${path}/${common}`,
      };
    }
  }
  if (asked.failure !== null) {
    return { problem: `Git can't read it: ${reasonOf(asked)}.` };
  }
  // git looks for a repository in the folders above too, so a damaged one of
  // the folder's own can go without a word.
  if (await at(`${path}/.git`) === null) return notOne;
  return {
    problem: `Git can't read it: ${
      worked(asked) || /not a git repository/.test(asked.stderr)
        ? "its .git is damaged"
        : reasonOf(asked).replace(/\.$/, "")
    }.`,
  };
}
