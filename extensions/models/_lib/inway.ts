/**
 * Which files keep a checkout from being fast-forwarded: the ones git would
 * refuse to overwrite, and the ones it would lose without a word.
 *
 * @module
 */
import { at } from "./checkouts.ts";
import type { InTheWay } from "./entry.ts";
import { type Git, reasonOf, worked } from "./exec.ts";
import type { Uncommitted } from "./local.ts";

/** One path the incoming commits add, change or remove. */
export interface Incoming {
  path: string;
  /** What it is now, and what it becomes. */
  from: Kind;
  to: Kind;
}
type Kind = "nothing" | "file" | "submodule";

const kindOf = (mode: string): Kind =>
  mode === "000000" ? "nothing" : mode === "160000" ? "submodule" : "file";

/** Every path that differs between two commits. */
export async function readIncoming(
  head: string,
  target: string,
  git: Git,
): Promise<Incoming[] | { problem: string }> {
  const diff = await git(
    "diff-tree",
    "-r",
    "--raw",
    "--no-renames",
    "--ignore-submodules=none",
    "-z",
    head,
    target,
    "--",
  );
  if (!worked(diff)) return { problem: reasonOf(diff) };
  const fields = diff.stdout.split("\0");
  const incoming: Incoming[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [from, to] = fields[i].slice(1).split(" ");
    incoming.push({
      path: fields[i + 1],
      from: kindOf(from),
      to: kindOf(to),
    });
  }
  return incoming;
}

/** The folders a path is in, the outermost first. */
function foldersOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Whether two looks at the disk found the same file, whatever it was called. */
const same = (a: Deno.FileInfo, b: Deno.FileInfo | null) =>
  b !== null && a.ino !== null && a.ino === b.ino && a.dev === b.dev;

/** The files in the way of the incoming commits, in the checkout at `root`. */
export async function readInTheWay(
  root: string,
  incoming: Incoming[],
  files: Uncommitted[],
  git: Git,
): Promise<InTheWay[] | { problem: string }> {
  const found = new Map<string, InTheWay["kind"]>();
  const add = (path: string, kind: InTheWay["kind"]) => {
    if (!found.has(path)) found.set(path, kind);
  };
  const byPath = new Map(incoming.map((i) => [i.path, i]));
  /** Every folder an incoming path is in. */
  const above = new Set(incoming.flatMap((i) => foldersOf(i.path)));

  // A submodule's folder is deleted when something else takes its place. git
  // leaves it alone when it is only moved to another commit, or removed.
  for (const { path, from, to } of incoming) {
    if (from !== "submodule" || (to !== "file" && !above.has(path))) continue;
    const folder = await at(`${root}/${path}`);
    if (!folder?.isDirectory) continue;
    for await (const _ of Deno.readDir(`${root}/${path}`)) {
      add(path, "submodule");
      break;
    }
  }

  // Not only the same path: git drops a new staged file when its folder
  // becomes a file.
  for (const { path, kind, staged, submodule } of files) {
    const own = byPath.get(path);
    if (submodule && !staged && own?.from === "submodule") continue;
    if (
      own || above.has(path) || foldersOf(path).some((f) => byPath.has(f))
    ) add(path, submodule ? "submodule" : kind);
  }

  // What is on the disk where something new comes: git's list of uncommitted
  // files doesn't have the ignored ones.
  const removed = new Set(
    incoming.filter((i) => i.to === "nothing").map((i) => i.path),
  );
  const uncommitted = new Set(files.map((f) => f.path));
  /** Add what is on the disk at a path, under the name git has for it. */
  const addAt = async (path: string, there: Deno.FileInfo) => {
    if (uncommitted.has(path)) return add(path, "untracked");
    const lower = path.toLowerCase();
    for (const name of uncommitted) {
      if (
        name.toLowerCase() === lower && same(there, await at(`${root}/${name}`))
      ) return add(name, "untracked");
    }
    add(path, "ignored");
  };
  /** Whether what is there is a tracked file that these commits remove. */
  const goes = async (path: string, there: Deno.FileInfo) => {
    if (removed.has(path)) return true;
    // On a disk that ignores letter case, a file under its old name.
    const lower = path.toLowerCase();
    for (const old of removed) {
      if (
        old.toLowerCase() === lower && same(there, await at(`${root}/${old}`))
      ) return true;
    }
    return false;
  };
  const folders = new Map<string, "folder" | "nothing" | "file">();
  for (const { path, from } of incoming) {
    if (from !== "nothing") continue;
    let open = true;
    for (const folder of foldersOf(path)) {
      let what = folders.get(folder);
      if (what === undefined) {
        const there = await at(`${root}/${folder}`);
        what = there === null
          ? "nothing"
          : there.isDirectory
          ? "folder"
          : "file";
        if (what === "file" && !await goes(folder, there!)) {
          await addAt(folder, there!);
        }
        folders.set(folder, what);
      }
      if (what !== "folder") {
        open = false;
        break;
      }
    }
    if (!open) continue;
    const there = await at(`${root}/${path}`);
    if (there === null) continue;
    if (!there.isDirectory) {
      if (!await goes(path, there)) await addAt(path, there);
      continue;
    }
    const others = await git(
      "ls-files",
      "--others",
      "-z",
      "--",
      `:(literal)${path}`,
    );
    if (!worked(others)) return { problem: reasonOf(others) };
    for (const other of others.stdout.split("\0")) {
      const name = other.replace(/\/$/, "");
      if (name) add(name, uncommitted.has(name) ? "untracked" : "ignored");
    }
  }
  return [...found].map(([path, kind]) => ({ path, kind }));
}
