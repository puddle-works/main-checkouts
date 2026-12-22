/**
 * Tests of the report, which both methods give: what it says of a checkout in
 * each state, and that it leaves the checkout alone.
 *
 * @module
 */
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import type { Exec } from "./_lib/exec.ts";
import { exec } from "./_lib/exec.ts";
import {
  commit,
  done,
  filesOf,
  FIRST,
  git,
  inHome,
  inWorld,
  makeWorld,
  put,
  upstream,
  watched,
  withLogin,
  type World,
} from "./_lib/testing.ts";
import { answerOf, run, status } from "./main_checkouts.ts";

const HINT =
  "swamp workflow run @puddleworks/main-checkouts --input apply=true";

/** The answer of the status method for these paths. */
const ask = async (checkouts: string, using: Exec = exec) =>
  answerOf(await status({ checkouts }, using));
/** The part of the answer about the only checkout, without its path and the hint. */
const askOne = async (path: string, using: Exec = exec) =>
  (await ask(path, using)).split("\n\n")[0].split("\n").slice(1).join("\n");

Deno.test("AC1: each checkout with its branch, cleanliness, counts and whether it can be pulled", async () => {
  await inHome(async (home) => {
    const widgets = await makeWorld(home);
    await upstream(widgets, { "new.txt": "1\n" });
    await upstream(widgets, { "new.txt": "2\n" });
    await put(widgets.checkout, { "a.txt": "mine\n", "notes/x": "x\n" });
    const gadgets = await makeWorld(home, "gadgets", "master");
    await upstream(gadgets, { "a.txt": "theirs\n", "local.ign": "theirs\n" });
    await put(gadgets.checkout, { "a.txt": "mine\n", "local.ign": "mine\n" });
    const gizmos = await makeWorld(home, "gizmos");
    await upstream(gizmos, { "a.txt": "theirs\n" });
    await git(gizmos.checkout, "checkout", "-q", "-b", "fix/a");
    await put(gizmos.checkout, { "c.txt": "c\n" });
    await commit(gizmos.checkout, "Mine");
    assertEquals(
      await ask("~/dev/widgets, ~/dev/gadgets\n~/dev/gizmos"),
      `~/dev/widgets
On main, 2 behind origin/main. Can be fast-forwarded.
Not clean: 1 changed, 1 untracked. None is in the way.

~/dev/gadgets
On master, 1 behind origin/master. Can't be fast-forwarded: 2 files are in the way.
- a.txt (changed)
- local.ign (ignored)
Not clean: 1 changed, 0 untracked.

~/dev/gizmos
On fix/a, 1 ahead of and 1 behind origin/main. Can't be fast-forwarded: it isn't on main.
Clean.

To pull it: ${HINT}`,
    );
  });
});

Deno.test("AC1: neither status, nor run without apply, changes more than the record of origin", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    await upstream(world, { "new.txt": "1\n" });
    await put(checkout, { "b.txt": "mine\n", "x.txt": "x\n", "y.ign": "y\n" });
    await put(checkout, { "staged.txt": "s\n" });
    await git(checkout, "add", "staged.txt");
    // A plain git status would rewrite the index after this.
    await Deno.utime(`${checkout}/a.txt`, 1, 1);
    await git(checkout, "config", "fetch.prune", "true");
    await git(checkout, "update-ref", "refs/remotes/origin/gone", "HEAD");
    const skip = (name: string) =>
      name === ".git/refs/remotes/origin/main" ||
      name === ".git/logs/refs/remotes/origin/main" ||
      name.startsWith(".git/objects/");
    const before = await filesOf(checkout, skip);
    const settings = { checkouts: checkout };
    for (
      const read of [
        (e: Exec) => status(settings, e),
        (e: Exec) => run({ apply: false }, settings, e),
      ]
    ) {
      const { exec, commands } = watched();
      assertEquals((await read(exec))[0].state, "can-pull");
      assertEquals(await filesOf(checkout, skip), before);
      const names = new Set(commands.map((c) => c[0]));
      const reading = [
        "diff-tree",
        "fetch",
        "ls-files",
        "ls-remote",
        "remote",
        "rev-list",
        "rev-parse",
        "status",
      ];
      assertEquals([...names].filter((n) => !reading.includes(n)), []);
    }
  });
});

Deno.test("the default branch is the one origin names, whatever that is, also after it was changed there", async () => {
  await inHome(async (home) => {
    const world = await makeWorld(home, "widgets", "release/1.0=a");
    await upstream(world, { "n.txt": "n\n" });
    assertEquals(
      await askOne(world.checkout),
      "On release/1.0=a, 1 behind origin/release/1.0=a. Can be fast-forwarded.\nClean.",
    );
    await git(world.origin, "branch", "-m", "trunk");
    assertEquals(
      await askOne(world.checkout),
      "On release/1.0=a, 1 behind origin/trunk. Can't be fast-forwarded: it isn't on trunk.\nClean.",
    );
  });
});

Deno.test("an origin that is an ordinary clone with an origin of its own", async () => {
  await inWorld(async (world) => {
    const mine = `${world.home}/dev/second`;
    await git(world.home, "clone", "-q", world.checkout, mine);
    await git(world.checkout, "checkout", "-q", "-b", "side");
    await put(world.checkout, { "s.txt": "s\n" });
    await commit(world.checkout, "On side");
    assertEquals(
      await askOne(mine),
      "On main, 1 behind origin/side. Can't be fast-forwarded: it isn't on side.\nClean.",
    );
  });
});

Deno.test("nothing is fetched when origin's branch is where it was", async () => {
  await inWorld(async ({ checkout }) => {
    const { exec, commands } = watched();
    await ask(checkout, exec);
    assertEquals(commands.filter((c) => c[0] === "fetch"), []);
  });
});

Deno.test("AC5: every one up to date, for two, one and three, whatever is uncommitted", async () => {
  await inHome(async (home) => {
    const { checkout } = await makeWorld(home);
    const second = await makeWorld(home, "gadgets", "master");
    await makeWorld(home, "gizmos");
    await put(checkout, { "a.txt": "mine\n", "x.txt": "x\n" });
    const two = "~/dev/widgets,~/dev/gadgets";
    assertEquals(await ask(two), "Both main checkouts are up to date.");
    assertEquals(
      await ask("~/dev/widgets"),
      "The main checkout is up to date.",
    );
    assertEquals(
      await ask(`${two},~/dev/gizmos`),
      "All 3 main checkouts are up to date.",
    );
    // One that can't be read is not up to date.
    await Deno.remove(second.origin, { recursive: true });
    const answer = await ask(two);
    assert(
      answer.startsWith(
        "~/dev/widgets\nOn main, up to date with origin/main.\nNot clean: 1 changed, 1 untracked.\n\n~/dev/gadgets\nOn master. Origin can't be read: ",
      ),
      answer,
    );
    assert(!answer.includes("To pull"));
  });
});

/** Check what is said of a checkout prepared so, and that apply doesn't change it. */
async function isRefused(
  prepare: (world: World) => Promise<unknown>,
  line: string,
) {
  await inWorld(async (world) => {
    await upstream(world, { "n.txt": "n\n" });
    await prepare(world);
    assertEquals((await askOne(world.checkout)).split("\n")[0], line);
    const head = await git(world.checkout, "rev-parse", "HEAD");
    const before = await filesOf(world.checkout, (n) => n === ".git");
    const [entry] = await run(
      { apply: true },
      { checkouts: world.checkout },
    );
    assertEquals([entry.state, entry.pulled], ["blocked", null]);
    assertEquals(await git(world.checkout, "rev-parse", "HEAD"), head);
    assertEquals(
      await filesOf(world.checkout, (n) => n === ".git"),
      before,
    );
  });
}

Deno.test("AC4: another branch, level with origin's: said why, and not changed with apply", () =>
  isRefused(
    async ({ checkout }) => {
      await git(checkout, "fetch", "-q");
      await git(checkout, "checkout", "-q", "-b", "fix", "origin/main");
    },
    "On fix, level with origin/main. Can't be fast-forwarded: it isn't on main.",
  ));

Deno.test("AC4: no branch: said why, and not changed with apply", () =>
  isRefused(
    ({ checkout }) => git(checkout, "checkout", "-q", "--detach"),
    "On no branch, 1 behind origin/main. Can't be fast-forwarded: no branch is checked out.",
  ));

Deno.test("AC4: diverged: said why, and not changed with apply", () =>
  isRefused(
    async ({ checkout }) => {
      await put(checkout, { "c.txt": "c\n" });
      await commit(checkout, "Mine");
    },
    "On main, 1 ahead of and 1 behind origin/main. Can't be fast-forwarded: it has diverged.",
  ));

Deno.test("AC4: ahead: said why, and not changed with apply", () =>
  isRefused(
    async ({ checkout }) => {
      await git(checkout, "pull", "-q", "--ff-only");
      await put(checkout, { "c.txt": "c\n" });
      await commit(checkout, "Mine");
    },
    "On main, 1 ahead of origin/main. Can't be fast-forwarded: it has 1 commit of its own.",
  ));

Deno.test("AC4: a merge: said why, and not changed with apply", () =>
  isRefused(
    async ({ checkout }) => {
      await git(checkout, "checkout", "-q", "-b", "side");
      await put(checkout, { "c.txt": "c\n" });
      await commit(checkout, "Side");
      await git(checkout, "checkout", "-q", "main");
      await git(checkout, "merge", "-q", "--no-ff", "--no-commit", "side");
    },
    "On main, 1 behind origin/main. Can't be fast-forwarded: a merge is under way.",
  ));

Deno.test("AC4: a rebase, which has no branch checked out: said why, and not changed with apply", () =>
  isRefused(
    async ({ checkout }) => {
      await put(checkout, { "a.txt": "mine\n" });
      await commit(checkout, "Mine");
      await git(checkout, "checkout", "-q", "-b", "side", "HEAD~1");
      await put(checkout, { "a.txt": "side\n" });
      await commit(checkout, "Side");
      await git(checkout, "rebase", "-q", "main").catch(() => {});
    },
    "On no branch, 1 ahead of and 1 behind origin/main. Can't be fast-forwarded: a rebase is under way.",
  ));

Deno.test("AC4: an am, during which git itself would fast-forward: said why, and not changed with apply", () =>
  isRefused(
    ({ checkout }) => put(checkout, { ".git/rebase-apply/applying": "" }),
    "On main, 1 behind origin/main. Can't be fast-forwarded: a rebase or am is under way.",
  ));

Deno.test("AC4: a cherry-pick: said why, and not changed with apply", () =>
  isRefused(
    async ({ checkout }) =>
      await put(checkout, {
        ".git/CHERRY_PICK_HEAD": await git(checkout, "rev-parse", "HEAD"),
      }),
    "On main, 1 behind origin/main. Can't be fast-forwarded: a cherry-pick is under way.",
  ));

Deno.test("AC4: a revert: said why, and not changed with apply", () =>
  isRefused(
    async ({ checkout }) =>
      await put(checkout, {
        ".git/REVERT_HEAD": await git(checkout, "rev-parse", "HEAD"),
      }),
    "On main, 1 behind origin/main. Can't be fast-forwarded: a revert is under way.",
  ));

Deno.test("AC4: a checkout with no commits yet", async () => {
  await inWorld(async ({ checkout }) => {
    await git(checkout, "update-ref", "-d", "HEAD");
    assertEquals(
      (await askOne(checkout)).split("\n")[0],
      "On main. Can't be fast-forwarded: it has no commits yet.",
    );
  });
});

Deno.test("origin: none, gone, naming no branch, and empty", async () => {
  await inWorld(async ({ home, checkout }) => {
    // A folder called origin is not a remote called origin.
    await git(checkout, "remote", "rename", "origin", "other");
    await git(home, "clone", "-q", checkout, `${checkout}/origin`);
    assertEquals(
      (await askOne(checkout)).split("\n")[0],
      "On main. Origin can't be read: it has no remote called origin.",
    );
  });
  await inWorld(async ({ checkout, origin }) => {
    const sha = (await git(origin, "rev-parse", "HEAD")).trim();
    await Deno.writeTextFile(`${origin}/HEAD`, `${sha}\n`);
    assertEquals(
      (await askOne(checkout)).split("\n")[0],
      "On main. Origin can't be read: origin names no default branch.",
    );
    await git(origin, "symbolic-ref", "HEAD", "refs/heads/nothing");
    assertEquals(
      (await askOne(checkout)).split("\n")[0],
      "On main. Origin can't be read: origin names no default branch.",
    );
  });
});

Deno.test("git's reason is given without a login, in the answer and in the entry", async () => {
  await inWorld(async ({ checkout }) => {
    const { exec } = watched((command) =>
      command[0] === "ls-remote"
        ? done({
          code: 128,
          stderr: `fatal: unable to access '${
            withLogin("user:secret", "host.example/a/")
          }': no route`,
        })
        : undefined
    );
    const entries = await status({ checkouts: checkout }, exec);
    assert(!JSON.stringify(entries).includes("secret"));
    assertEquals(
      answerOf(entries).split("\n")[1],
      "On main. Origin can't be read: unable to access 'https://host.example/a/': no route.",
    );
  });
});

Deno.test("status answers within its time when origin is silent, for two worktrees of one repository too", async () => {
  await inWorld(async (world) => {
    const { checkout, dev } = world;
    await git(checkout, "worktree", "add", "-q", "-b", "side", `${dev}/side`);
    const slow = `${world.home}/slow.sh`;
    await Deno.writeTextFile(slow, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
    await git(checkout, "config", "remote.origin.uploadpack", slow);
    const good = await makeWorld(world.home, "gadgets");
    const started = performance.now();
    const answer = await ask(
      [checkout, `${dev}/side`, good.checkout].join(","),
    );
    const took = performance.now() - started;
    assert(took < 8800, `${took} ms`);
    assertEquals(answer.match(/no answer in time/g)?.length, 2);
    assert(answer.includes("up to date with origin/main"));
  });
});

Deno.test("two worktrees of one repository are fetched one after the other", async () => {
  await inWorld(async (world) => {
    const { checkout, dev } = world;
    await git(checkout, "worktree", "add", "-q", "-b", "side", `${dev}/side`);
    await upstream(world, { "n.txt": "n\n" });
    let fetching = 0;
    const { exec: real } = watched();
    const entries = await status(
      { checkouts: `${checkout},${dev}/side` },
      async (args, limit, config) => {
        const isFetch = args.includes("fetch");
        if (isFetch) assertEquals(fetching++, 0);
        const result = await real(args, limit, config);
        if (isFetch) fetching--;
        return result;
      },
    );
    assertEquals(entries.map((e) => [e.state, e.behind]), [
      ["can-pull", 1],
      ["blocked", 1],
    ]);
  });
});

Deno.test("the list: commas, new lines, ~/ and spaces, and one folder named twice", async () => {
  await inHome(async (home) => {
    await makeWorld(home, "my widgets");
    await makeWorld(home, "gadgets");
    await Deno.symlink(`${home}/dev/gadgets`, `${home}/dev/link`);
    const entries = await status({
      checkouts:
        ` ~/dev/my widgets/ ,,\n${home}/dev/gadgets\r\n~/dev/link, ~/dev/gadgets,`,
    });
    assertEquals(entries.map((e) => e.path), [
      `${home}/dev/my widgets`,
      `${home}/dev/gadgets`,
    ]);
  });
});

Deno.test("the list: a wrong setting fails the run and is named", async () => {
  const many = Array.from({ length: 21 }, (_, i) => `/x/${i}`).join(",");
  for (
    const [checkouts, reason] of [
      ["dev/widgets", "checkouts: dev/widgets isn't a full path"],
      ["~other/widgets", "checkouts: ~other/widgets isn't a full path"],
      [" ,\n", "checkouts: no checkout is listed"],
      [many, "checkouts: 21 are listed, and 20 is the most"],
    ]
  ) {
    await assertRejects(() => status({ checkouts }), Error, reason);
    await assertRejects(
      () => run({ apply: true }, { checkouts }),
      Error,
      reason,
    );
  }
});

Deno.test("a folder that isn't there, or isn't the top of a checkout, doesn't stop the others", async () => {
  await inWorld(async ({ checkout, home, origin }) => {
    await Deno.mkdir(`${home}/plain`);
    const answer = await ask(
      ["~/gone", "~/plain", `${checkout}/docs`, origin, checkout].join(","),
    );
    assertEquals(
      answer,
      `~/gone
It isn't there.

~/plain
It isn't the top of a git checkout.

~/dev/widgets/docs
It isn't the top of a git checkout.

~/widgets.git
It isn't the top of a git checkout.

~/dev/widgets
On main, up to date with origin/main.
Clean.`,
    );
    await put(checkout, { ".git/HEAD": "nonsense" });
    assertEquals(
      await askOne(checkout),
      "Git can't read it: its .git is damaged.",
    );
  });
});

Deno.test("names are shown on one line, and at most 20 of them", async () => {
  const files = Object.fromEntries(
    Array.from({ length: 22 }, (_, i) => [
      `f${String(i).padStart(2, "0")}\n\u202e`,
      "a\n",
    ]),
  );
  await inWorld(async (world) => {
    const theirs = Object.keys(files).map((n) => [n, "theirs\n"]);
    await upstream(world, Object.fromEntries(theirs));
    await put(
      world.checkout,
      Object.fromEntries(theirs.map(([n]) => [n, "mine\n"])),
    );
    const lines = (await askOne(world.checkout)).split("\n");
    assertEquals(lines[1], "- f00 (changed)");
    assertEquals(lines[21], "… and 2 more");
    assertEquals(lines.length, 23);
  }, { ...FIRST, ...files });
});
