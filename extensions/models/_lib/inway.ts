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

/**
 * How the checkout's disk tells names apart. Where it takes a.txt and A.txt
 * for one file, both get one key, and so do two ways to write one letter.
 */
export async function keyFor(root: string): Promise<(path: string) => string> {
  const [git, upper] = [await at(`${root}/.git`), await at(`${root}/.GIT`)];
  const one = git !== null && upper !== null && git.ino === upper.ino &&
    git.dev === upper.dev;
  return one
    ? (path) => path.normalize("NFD").toUpperCase().normalize("NFD")
    : (path) => path;
}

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
  const key = await keyFor(root);
  const keysOf = (paths: string[]) => new Set(paths.map(key));
  const paths = (wanted: (one: Incoming) => boolean) =>
    incoming.filter(wanted).map((i) => i.path);
  /** Every incoming path. */
  const touched = keysOf(paths(() => true));
  /** Every folder an incoming path is in. */
  const above = keysOf(incoming.flatMap((i) => foldersOf(i.path)));
  /** Where a file comes, and where anything comes. */
  const filled = keysOf(paths((i) => i.to === "file"));
  const placed = keysOf(paths((i) => i.to !== "nothing"));
  const removed = keysOf(paths((i) => i.to === "nothing"));
  const inside = (path: string, folders: Set<string>) =>
    foldersOf(path).some((f) => folders.has(key(f)));

  // A submodule's folder is deleted when something else takes its place, or
  // that of a folder it is in. git leaves it alone when it is only moved to
  // another commit, or removed.
  const replaced = (path: string) =>
    filled.has(key(path)) || above.has(key(path)) || inside(path, placed);
  for (const { path, from } of incoming) {
    if (from !== "submodule" || !replaced(path)) continue;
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
    if (submodule && !staged && !replaced(path)) continue;
    if (
      touched.has(key(path)) || above.has(key(path)) || inside(path, touched)
    ) add(path, submodule ? "submodule" : kind);
  }

  // What is on the disk where something new comes: git's list of uncommitted
  // files doesn't have the ignored ones.
  const uncommitted = new Map(files.map((f) => [key(f.path), f.path]));
  /** Add what is on the disk at a path, under the name git has for it. */
  const addAt = (path: string) => {
    const name = uncommitted.get(key(path));
    add(name ?? path, name === undefined ? "ignored" : "untracked");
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
        // Unless it is a tracked file that these commits remove.
        if (what === "file" && !removed.has(key(folder))) addAt(folder);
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
      if (!removed.has(key(path))) addAt(path);
      continue;
    }
    // As the disk spells it, which git's own list goes by.
    const real = (await Deno.realPath(`${root}/${path}`))
      .slice((await Deno.realPath(root)).length + 1);
    const within = (name: string) =>
      key(name) === key(path) || inside(name, new Set([key(path)]));
    // What is tracked in it and stays, when origin has this name beside the
    // folder's in another letter case. git would delete the folder.
    const tracked = await git(
      "ls-files",
      "--stage",
      "-z",
      "--",
      `:(literal,icase)${real}`,
    );
    if (!worked(tracked)) return { problem: reasonOf(tracked) };
    for (const line of tracked.stdout.split("\0")) {
      const name = line.slice(line.indexOf("\t") + 1);
      if (!name || !within(name) || removed.has(key(name))) continue;
      add(name, line.startsWith("160000 ") ? "submodule" : "tracked");
    }
    const others = await git(
      "ls-files",
      "--others",
      "-z",
      "--",
      `:(literal,icase)${real}`,
    );
    if (!worked(others)) return { problem: reasonOf(others) };
    for (const other of others.stdout.split("\0")) {
      const name = other.replace(/\/$/, "");
      // On another disk, a folder that differs in letter case is another one.
      if (name && within(name)) addAt(name);
    }
  }
  return [...found].map(([path, kind]) => ({ path, kind }));
}
