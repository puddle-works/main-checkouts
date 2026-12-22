/**
 * Throwaway git repos for the tests. Nothing here is used by the extension.
 *
 * @module
 */
import { type Done, type Exec, exec } from "./exec.ts";

const CLEAN = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Tester",
  GIT_AUTHOR_EMAIL: "tester@example.invalid",
  GIT_COMMITTER_NAME: "Tester",
  GIT_COMMITTER_EMAIL: "tester@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-02T03:04:05Z",
  GIT_COMMITTER_DATE: "2026-01-02T03:04:05Z",
  // Submodules from a local folder, which git refuses by default.
  GIT_ALLOW_PROTOCOL: "file",
};
// The code under test runs git with the environment it was started in.
for (const [name, value] of Object.entries(CLEAN)) Deno.env.set(name, value);
for (const name of ["GIT_OPTIONAL_LOCKS", "GIT_NO_LAZY_FETCH"]) {
  Deno.env.delete(name);
}

/** Run git in a folder and give back what it printed; a failure throws. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await new Deno.Command("git", {
    args: ["-C", cwd, ...args],
    stdin: "null",
  }).output();
  const text = new TextDecoder();
  if (code !== 0) throw new Error(`git ${args}: ${text.decode(stderr)}`);
  return text.decode(stdout);
}

/** One test's folders: a checkout, its bare origin, and a second clone to commit from. */
export interface World {
  home: string;
  /** The folder the checkouts are in. */
  dev: string;
  origin: string;
  checkout: string;
  /** A clone someone else works in. */
  other: string;
}

/** Run a test in a new folder that is its home, and remove the folder after. */
export async function inHome(
  test: (home: string) => Promise<void>,
): Promise<void> {
  const home = await Deno.realPath(await Deno.makeTempDir());
  const before = Deno.env.get("HOME");
  Deno.env.set("HOME", home);
  try {
    await Deno.mkdir(`${home}/dev`);
    await test(home);
  } finally {
    if (before === undefined) Deno.env.delete("HOME");
    else Deno.env.set("HOME", before);
    await Deno.remove(home, { recursive: true });
  }
}

/** Write files, making their folders; null removes one. */
export async function put(
  root: string,
  files: Record<string, string | null>,
): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    const path = `${root}/${name}`;
    if (text === null) {
      await Deno.remove(path, { recursive: true });
      continue;
    }
    await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await Deno.writeTextFile(path, text);
  }
}

/** Commit everything in a checkout, ignored files too, and give the SHA. */
export async function commit(root: string, subject: string): Promise<string> {
  await git(root, "add", "-A", "-f");
  await git(root, "commit", "-q", "-m", subject);
  return (await git(root, "rev-parse", "HEAD")).trim();
}

/** What a new repository starts with. */
export const FIRST: Record<string, string> = {
  "a.txt": "a\n",
  "b.txt": "b\n",
  "docs/one.txt": "one\n",
  ".gitignore": "*.ign\n",
};

/** Make an origin with one commit, and `name` cloned from it. */
export async function makeWorld(
  home: string,
  name = "widgets",
  branch = "main",
  first: Record<string, string> = FIRST,
): Promise<World> {
  const seed = `${home}/${name}-seed`;
  await Deno.mkdir(seed);
  await git(seed, "init", "-q", "-b", branch);
  await put(seed, first);
  await commit(seed, "First commit");
  const origin = `${home}/${name}.git`;
  await git(home, "clone", "-q", "--bare", seed, origin);
  const checkout = `${home}/dev/${name}`;
  await git(home, "clone", "-q", origin, checkout);
  const other = `${home}/${name}-other`;
  await git(home, "clone", "-q", origin, other);
  return { home, dev: `${home}/dev`, origin, checkout, other };
}

/** Run a test with a checkout called widgets, cloned from an origin with one commit. */
export async function inWorld(
  test: (world: World) => Promise<void>,
  first: Record<string, string> = FIRST,
): Promise<void> {
  await inHome(async (home) =>
    await test(await makeWorld(home, "widgets", "main", first))
  );
}

/** Commit files on origin's branch from the second clone, and give the SHA. */
export async function upstream(
  { origin, other }: World,
  files: Record<string, string | null>,
  subject = "Change from elsewhere",
): Promise<string> {
  const branch = (await git(other, "branch", "--show-current")).trim();
  await put(other, files);
  const sha = await commit(other, subject);
  await git(origin, "fetch", "-q", other, `${branch}:${branch}`);
  return sha;
}

/** Every file under a folder with its content and time, links and folders too. */
export async function filesOf(
  root: string,
  skip: (name: string) => boolean = () => false,
): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const walk = async (folder: string) => {
    for await (const { name, isDirectory, isSymlink } of Deno.readDir(folder)) {
      const path = `${folder}/${name}`;
      const short = path.slice(root.length + 1);
      if (skip(short)) continue;
      if (isDirectory) {
        found[`${short}/`] = "";
        await walk(path);
      } else if (isSymlink) found[short] = `-> ${await Deno.readLink(path)}`;
      else {
        const { mtime } = await Deno.stat(path);
        const bytes = await Deno.readFile(path);
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
        found[short] = `${mtime?.getTime()} ${hash.toHex()}`;
      }
    }
  };
  await walk(root);
  return found;
}

/** An address with a made-up login in it, put together here so that no file holds one. */
export function withLogin(login: string, rest: string): string {
  return `https://${login}\u0040${rest}`;
}

/** A finished command. */
export function done(over: Partial<Done> = {}): Done {
  return { code: 0, stdout: "", stderr: "", failure: null, ...over };
}

/** The git command in its arguments, without the options before it. */
export function commandOf(args: string[]): string[] {
  let i = 0;
  while (args[i] === "-C" || args[i] === "-c") i += 2;
  return args.slice(i);
}

/** The real git, with a note of every command; `before` can answer or act first. */
export function watched(
  before: (
    command: string[],
  ) => Promise<Done | void> | Done | void = () => {},
): { exec: Exec; commands: string[][] } {
  const commands: string[][] = [];
  return {
    commands,
    exec: async (args, limitMs, config) => {
      const command = commandOf(args);
      commands.push(command);
      return await before(command) ?? await exec(args, limitMs, config);
    },
  };
}
