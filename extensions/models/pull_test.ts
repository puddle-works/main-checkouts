/**
 * Tests of a pull, and of what keeps one from happening.
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import {
  commit,
  filesOf,
  FIRST,
  git,
  inHome,
  inWorld,
  makeWorld,
  put,
  upstream,
  watched,
  type World,
} from "./_lib/testing.ts";
import { answerOf, run, status } from "./main_checkouts.ts";

const pull = (checkouts: string, using?: Parameters<typeof run>[2]) =>
  run({ apply: true }, { checkouts }, using);
const headOf = async (path: string) =>
  (await git(path, "rev-parse", "HEAD")).trim();
const worktree = (name: string) => name === ".git";
/** What the merge would do by hand, with every option a pull here gives it. */
const byHand = async (path: string) => {
  const { success } = await new Deno.Command("git", {
    args: [
      "-C",
      path,
      "merge",
      "--ff-only",
      "--no-overwrite-ignore",
      "origin/main",
    ],
    stdout: "null",
    stderr: "null",
  }).output();
  return success;
};

Deno.test("AC3: apply pulls only the safe ones, gives each new SHA and leaves every uncommitted file as it was", async () => {
  await inHome(async (home) => {
    const widgets = await makeWorld(home);
    await upstream(widgets, { "a.txt": "1\n" });
    const target = await upstream(widgets, {
      "a.txt": "2\n",
      "docs/one.txt": null,
      "docs/two.txt": "two\n",
    });
    const mine = {
      "b.txt": "mine\n",
      "staged.txt": "s\n",
      "docs/x.txt": "x\n",
      "y.ign": "y\n",
    };
    await put(widgets.checkout, mine);
    await git(widgets.checkout, "add", "staged.txt");
    const blocked = await makeWorld(home, "gadgets");
    await upstream(blocked, { "a.txt": "1\n" });
    await put(blocked.checkout, { "a.txt": "mine\n" });
    const level = await makeWorld(home, "gizmos");
    const entries = await pull(
      [blocked, widgets, level].map((w) => w.checkout).join(","),
    );
    assertEquals(entries.map((e) => e.state), [
      "blocked",
      "pulled",
      "up-to-date",
    ]);
    assertEquals(entries[1].pulled, target);
    assertEquals(entries[1].head, target);
    assertEquals(await headOf(widgets.checkout), target);
    assertEquals(
      answerOf(entries),
      `~/dev/gadgets
On main, 1 behind origin/main. Can't be fast-forwarded: 1 file is in the way.
- a.txt (changed)
Not clean: 1 changed, 0 untracked.

~/dev/widgets
Pulled 2 commits: main is now at ${target}.
Not clean: 2 changed, 1 untracked.

~/dev/gizmos
On main, up to date with origin/main.
Clean.`,
    );
    for (const [name, text] of Object.entries(mine)) {
      assertEquals(
        await Deno.readTextFile(`${widgets.checkout}/${name}`),
        text,
      );
    }
    assertEquals(
      await git(widgets.checkout, "status", "--porcelain"),
      " M b.txt\nA  staged.txt\n?? docs/x.txt\n",
    );
    assertEquals(
      await Deno.readTextFile(`${blocked.checkout}/a.txt`),
      "mine\n",
    );
    // Nothing is left to do for the one that was pulled.
    assertEquals(
      answerOf(await pull(`${widgets.checkout},${level.checkout}`)),
      "Both main checkouts are up to date.",
    );
  });
});

/** A file that is in the way, and what the incoming commits have there. */
interface InTheWayCase {
  theirs: Record<string, string | null>;
  mine: (world: World) => Promise<unknown>;
  says: string[];
  /** git itself would go ahead and lose it or bring it back. It refuses the others. */
  loses?: true;
}

/** Check that the file is named and stays as it is, and what git itself would do. */
async function isInTheWay({ theirs, mine, says, loses }: InTheWayCase) {
  await inWorld(async (world) => {
    // Here a file comes instead of the folder.
    if ("docs" in theirs) await put(world.other, { "docs": null });
    await upstream(world, theirs);
    await mine(world);
    const { checkout } = world;
    const files = await filesOf(checkout, worktree);
    const state = await git(checkout, "status", "--porcelain", "--ignored");
    const head = await headOf(checkout);
    for (
      const entries of [
        await status({ checkouts: checkout }),
        await pull(checkout),
      ]
    ) {
      assertEquals(entries[0].state, "blocked");
      assertEquals(
        entries[0].inTheWay.map((f) => `${f.path} (${f.kind})`),
        says,
      );
      for (const line of says) {
        assert(answerOf(entries).includes(`\n- ${line}\n`), line);
      }
    }
    assertEquals(await headOf(checkout), head);
    assertEquals(await filesOf(checkout, worktree), files);
    assertEquals(
      await git(checkout, "status", "--porcelain", "--ignored"),
      state,
    );
    // git itself refuses, or would have lost something.
    assertEquals(await byHand(checkout), loses === true);
  });
}

Deno.test("AC4: in the way: a changed file", () =>
  isInTheWay({
    theirs: { "a.txt": "theirs\n" },
    mine: ({ checkout }) => put(checkout, { "a.txt": "mine\n" }),
    says: ["a.txt (changed)"],
  }));

Deno.test("AC4: in the way: a staged file", () =>
  isInTheWay({
    theirs: { "a.txt": "theirs\n" },
    mine: async ({ checkout }) => {
      await put(checkout, { "a.txt": "mine\n" });
      await git(checkout, "add", "a.txt");
    },
    says: ["a.txt (changed)"],
  }));

Deno.test("AC4: in the way: a deleted file, which git would bring back", () =>
  isInTheWay({
    theirs: { "a.txt": "theirs\n" },
    mine: ({ checkout }) => put(checkout, { "a.txt": null }),
    says: ["a.txt (deleted)"],
    loses: true,
  }));

Deno.test("AC4: in the way: an untracked file", () =>
  isInTheWay({
    theirs: { "n.txt": "theirs\n" },
    mine: ({ checkout }) => put(checkout, { "n.txt": "mine\n" }),
    says: ["n.txt (untracked)"],
  }));

Deno.test("AC4: in the way: an ignored file", () =>
  isInTheWay({
    theirs: { "n.ign": "theirs\n" },
    mine: ({ checkout }) => put(checkout, { "n.ign": "mine\n" }),
    says: ["n.ign (ignored)"],
  }));

Deno.test("AC4: in the way: an untracked file where a folder must come", () =>
  isInTheWay({
    theirs: { "n/x.txt": "theirs\n" },
    mine: ({ checkout }) => put(checkout, { "n": "mine\n" }),
    says: ["n (untracked)"],
  }));

Deno.test("AC4: in the way: an ignored file where a folder must come", () =>
  isInTheWay({
    theirs: { "n.ign/x.txt": "theirs\n" },
    mine: ({ checkout }) => put(checkout, { "n.ign": "mine\n" }),
    says: ["n.ign (ignored)"],
  }));

Deno.test("AC4: in the way: an untracked link where a folder must come", () =>
  isInTheWay({
    theirs: { "n/x.txt": "theirs\n" },
    mine: ({ checkout }) => Deno.symlink("docs", `${checkout}/n`),
    says: ["n (untracked)"],
  }));

Deno.test("AC4: in the way: a staged, an untracked and an ignored file in a folder that becomes a file", () =>
  isInTheWay({
    theirs: { "docs": "a file\n" },
    mine: async ({ checkout }) => {
      await put(checkout, { "docs/s.txt": "s\n" });
      await git(checkout, "add", "docs/s.txt");
      await put(checkout, { "docs/u.txt": "u\n", "docs/i.ign": "i\n" });
    },
    says: [
      "docs/s.txt (changed)",
      "docs/u.txt (untracked)",
      "docs/i.ign (ignored)",
    ],
  }));

Deno.test("AC4: in the way: only a staged file in a folder that becomes a file, which git would drop", () =>
  isInTheWay({
    theirs: { "docs": "a file\n" },
    mine: async ({ checkout }) => {
      await put(checkout, { "docs/s.txt": "s\n" });
      await git(checkout, "add", "docs/s.txt");
    },
    says: ["docs/s.txt (changed)"],
    loses: true,
  }));

Deno.test("AC4: in the way: a file staged and then deleted where a folder must come, which git would drop", () =>
  isInTheWay({
    theirs: { "n/x.txt": "theirs\n" },
    mine: async ({ checkout }) => {
      await put(checkout, { "n": "mine\n" });
      await git(checkout, "add", "n");
      await put(checkout, { "n": null });
    },
    says: ["n (deleted)"],
    loses: true,
  }));

/** Give a world's origin a submodule, and check it out. */
async function withSubmodule(world: World, sub = "sub"): Promise<string> {
  const lib = `${world.home}/lib`;
  await Deno.mkdir(lib);
  await git(lib, "init", "-q", "-b", "main");
  await put(lib, FIRST);
  await commit(lib, "Library");
  await git(
    world.other,
    "submodule",
    "--quiet",
    "add",
    "--name",
    "sub",
    lib,
    sub,
  );
  await git(
    world.other,
    ...["config", "-f", ".gitmodules", "submodule.sub.ignore", "all"],
  );
  await upstream(world, {}, "Add a submodule");
  await git(world.checkout, "pull", "-q", "--ff-only");
  await git(world.checkout, "submodule", "--quiet", "update", "--init");
  return lib;
}

Deno.test("AC4: a submodule that becomes a file is in the way, as git would delete its folder", async () => {
  await inWorld(async (world) => {
    await withSubmodule(world);
    await git(world.other, "rm", "-q", "-f", "sub");
    await upstream(world, { "sub": "a file\n" });
    const { checkout } = world;
    for (const edit of ["a\n", "mine\n"]) {
      await put(checkout, { "sub/a.txt": edit });
      const [entry] = await pull(checkout);
      assertEquals(entry.state, "blocked");
      assertEquals(entry.inTheWay, [{ path: "sub", kind: "submodule" }]);
    }
    assertEquals(await Deno.readTextFile(`${checkout}/sub/a.txt`), "mine\n");
    assertEquals(await byHand(checkout), true);
    assert((await Deno.lstat(`${checkout}/sub`)).isFile);
  });
});

/** Whether the disk of the temporary folder takes a.txt and A.txt for one file. */
async function ignoresCase(): Promise<boolean> {
  const file = await Deno.makeTempFile({ suffix: ".case" });
  try {
    return await Deno.stat(file.replace(/case$/, "CASE")).then(
      () => true,
      () => false,
    );
  } finally {
    await Deno.remove(file);
  }
}
const anyCase = await ignoresCase();

/** Say that a checkout isn't pulled for these files, and that they are the same after. */
async function staysFor(checkout: string, says: string[]) {
  const files = await filesOf(checkout, worktree);
  const head = await headOf(checkout);
  assertEquals((await status({ checkouts: checkout }))[0].state, "blocked");
  const [entry] = await pull(checkout);
  assertEquals(entry.state, "blocked");
  assertEquals(entry.inTheWay.map((f) => `${f.path} (${f.kind})`), says);
  assertEquals(await headOf(checkout), head);
  assertEquals(await filesOf(checkout, worktree), files);
}

Deno.test("AC4: a submodule in a folder that becomes a file is in the way, as git would delete the folder", async () => {
  await inWorld(async (world) => {
    const { checkout, other } = world;
    await withSubmodule(world, "libs/deep/sub");
    await git(other, "rm", "-q", "-f", "libs/deep/sub");
    await Deno.remove(`${other}/libs`, { recursive: true }).catch(() => {});
    await upstream(world, { "libs": "a file\n" });
    await staysFor(checkout, ["libs/deep/sub (submodule)"]);
    await put(checkout, {
      "libs/deep/sub/a.txt": "mine\n",
      "libs/deep/sub/u.txt": "u\n",
    });
    await staysFor(checkout, ["libs/deep/sub (submodule)"]);
    assertEquals(await byHand(checkout), true);
    assert((await Deno.lstat(`${checkout}/libs`)).isFile);
  });
});

Deno.test("AC4: a repository of its own in a folder that becomes a file is in the way", async () => {
  await inWorld(async (world) => {
    const { checkout, other } = world;
    await put(other, { "docs": null });
    await upstream(world, { "docs": "a file\n" });
    await git(checkout, "init", "-q", "docs/own");
    await put(checkout, { "docs/own/x.txt": "x\n" });
    await staysFor(checkout, ["docs/own (untracked)"]);
  });
});

Deno.test({
  name:
    "AC4: a folder that becomes a file in another letter case, on a disk that ignores case",
  ignore: !anyCase,
  fn: async () => {
    const files: Array<[string, boolean, string]> = [
      ["docs/s.txt", true, "docs/s.txt (changed)"],
      ["docs/u.txt", false, "docs/u.txt (untracked)"],
      ["docs/i.ign", false, "docs/i.ign (ignored)"],
    ];
    for (const [name, staged, says] of files) {
      await inWorld(async (world) => {
        const { checkout, other } = world;
        await put(other, { "docs": null });
        await upstream(world, { "Docs": "a file\n" });
        await put(checkout, { [name]: "mine\n" });
        if (staged) await git(checkout, "add", name);
        await staysFor(checkout, [says]);
      });
    }
    // A letter outside ASCII, and one written in two ways.
    for (const [mine, theirs] of [["é", "É"], ["\u00e9", "e\u0301"]]) {
      await inWorld(async (world) => {
        const { checkout, other } = world;
        await put(other, { [`${mine}`]: null });
        await git(other, "config", "core.precomposeunicode", "false");
        await upstream(world, { [theirs]: "a file\n" });
        await put(checkout, { [`${mine}/s.txt`]: "mine\n" });
        await git(checkout, "add", `${mine}/s.txt`);
        await staysFor(checkout, [`${mine}/s.txt (changed)`]);
      }, { ...FIRST, [`${mine}/one.txt`]: "one\n" });
    }
    // Nothing of one's own in it: pulled.
    await inWorld(async (world) => {
      await put(world.other, { "docs": null });
      await upstream(world, { "Docs": "a file\n" });
      assertEquals((await pull(world.checkout))[0].state, "pulled");
    });
  },
});

Deno.test({
  name:
    "AC4: a submodule that becomes a file in another letter case, on a disk that ignores case",
  ignore: !anyCase,
  fn: async () => {
    await inWorld(async (world) => {
      const { checkout, other } = world;
      await withSubmodule(world);
      await git(other, "rm", "-q", "-f", "sub");
      await upstream(world, { "Sub": "a file\n" });
      await put(checkout, { "sub/a.txt": "mine\n" });
      await staysFor(checkout, ["sub (submodule)"]);
    });
  },
});

Deno.test({
  name:
    "AC4: a file that comes beside a folder of its name in another letter case, on a disk that ignores case",
  ignore: !anyCase,
  fn: async () => {
    // Both names stay, so nothing in the folder is in the incoming commits.
    const addBeside = async (world: World, name: string) => {
      const { origin, other } = world;
      const blob = (await git(other, "rev-parse", "HEAD:a.txt")).trim();
      await git(
        other,
        ...["update-index", "--add", "--cacheinfo", `100644,${blob},${name}`],
      );
      await git(other, "commit", "-q", "-m", `Add ${name}`);
      await git(origin, "fetch", "-q", other, "main:main");
    };
    for (const [sub, file] of [["build/sub", "BUILD"], ["sub", "SUB"]]) {
      await inWorld(async (world) => {
        const { checkout } = world;
        await withSubmodule(world, sub);
        await put(checkout, { [`${sub}/mine.ign`]: "mine\n" });
        await addBeside(world, file);
        await staysFor(checkout, [`${sub} (submodule)`]);
      });
    }
    await inWorld(async (world) => {
      const { checkout } = world;
      await git(checkout, "update-index", "--skip-worktree", "docs/one.txt");
      await put(checkout, { "docs/one.txt": "mine\n" });
      await addBeside(world, "DOCS");
      await staysFor(checkout, ["docs/one.txt (tracked)"]);
    });
  },
});

Deno.test("AC4: files left in conflict with no merge under way", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    await put(checkout, { "b.txt": "stashed\n" });
    await git(checkout, "stash", "-q");
    await upstream(world, { "b.txt": "theirs\n" });
    await git(checkout, "pull", "-q", "--ff-only");
    await git(checkout, "stash", "pop", "-q").catch(() => {});
    await upstream(world, { "a.txt": "theirs\n" });
    const entries = await pull(checkout);
    assertEquals(entries[0].state, "blocked");
    assertEquals(
      answerOf(entries).split("\n")[1],
      "On main, 1 behind origin/main. Can't be fast-forwarded: it has unresolved conflicts.",
    );
    assertEquals(await byHand(checkout), false);
  });
});

Deno.test("a pull that throws is said to have failed, and the others are still pulled and stored", async () => {
  await inHome(async (home) => {
    const worlds = [];
    for (const name of ["widgets", "gadgets", "gizmos"]) {
      const world = await makeWorld(home, name);
      await upstream(world, { "a.txt": "theirs\n" });
      worlds.push(world.checkout);
    }
    let merges = 0;
    const { exec } = watched((command) => {
      if (command[0] === "merge" && ++merges === 2) throw new Error("no luck");
    });
    const entries = await pull(worlds.join(","), exec);
    assertEquals(entries.map((e) => e.state), ["pulled", "failed", "pulled"]);
    assertEquals(
      answerOf(entries).split("\n\n")[1].split("\n")[1],
      "On main, 1 behind origin/main. The pull broke off, so look at this checkout yourself: Error: no luck.",
    );
  });
});

Deno.test("a submodule that is moved or removed isn't in the way, and its files stay", async () => {
  await inWorld(async (world) => {
    const lib = await withSubmodule(world);
    const { checkout, other } = world;
    await put(checkout, { "sub/a.txt": "mine\n", "sub/u.txt": "u\n" });
    for (const text of ["2\n", "3\n"]) {
      await put(lib, { "b.txt": text });
      const sha = await commit(lib, `Library ${text}`);
      await git(`${other}/sub`, "fetch", "-q");
      await git(`${other}/sub`, "checkout", "-q", sha);
      await git(other, "add", "-f", "sub");
      await upstream(world, {}, "Move the submodule");
      assertEquals((await pull(checkout))[0].state, "pulled");
    }
    await git(other, "rm", "-q", "-f", "sub");
    await upstream(world, {}, "Remove the submodule");
    assertEquals((await pull(checkout))[0].state, "pulled");
    assertEquals(await Deno.readTextFile(`${checkout}/sub/a.txt`), "mine\n");
    assertEquals(await Deno.readTextFile(`${checkout}/sub/u.txt`), "u\n");
  });
});

Deno.test("AC4: a submodule with another commit staged is in the way when it is moved", async () => {
  await inWorld(async (world) => {
    const lib = await withSubmodule(world);
    const { checkout, other } = world;
    for (const [root, text] of [[other, "2\n"], [checkout, "3\n"]]) {
      await put(lib, { "b.txt": text });
      const sha = await commit(lib, `Library ${text}`);
      await git(`${root}/sub`, "fetch", "-q");
      await git(`${root}/sub`, "checkout", "-q", sha);
    }
    // git add -A leaves out a submodule with ignore = all since git 2.54.
    for (const root of [other, checkout]) await git(root, "add", "-f", "sub");
    await upstream(world, {}, "Move the submodule");
    const [entry] = await pull(checkout);
    assertEquals(entry.state, "blocked");
    assertEquals(entry.inTheWay, [{ path: "sub", kind: "submodule" }]);
    assertEquals(await byHand(checkout), false);
  });
});

Deno.test("AC4: an untracked file that differs only in letter case is named as it is on the disk", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    await put(checkout, { "n.txt": "mine\n" });
    const ignoresCase = await Deno.stat(`${checkout}/N.TXT`).then(
      () => true,
      () => false,
    );
    await upstream(world, { "N.txt": "theirs\n" });
    const [entry] = await status({ checkouts: checkout });
    assertEquals(
      entry.inTheWay,
      ignoresCase ? [{ path: "n.txt", kind: "untracked" }] : [],
    );
  });
});

Deno.test("a folder that becomes a file, and a file that becomes a folder, with nothing of one's own in them", async () => {
  await inWorld(async (world) => {
    await put(world.other, { "docs": null, "a.txt": null });
    await upstream(world, { "docs": "a file\n", "a.txt/x": "x\n" });
    assertEquals((await pull(world.checkout))[0].state, "pulled");
    assertEquals(
      await Deno.readTextFile(`${world.checkout}/a.txt/x`),
      "x\n",
    );
  });
});

Deno.test("a rename that only changes letter case is pulled, on a disk that ignores case too", async () => {
  await inWorld(async (world) => {
    await git(world.other, "mv", "a.txt", "A.txt");
    await upstream(world, {}, "Rename");
    assertEquals((await pull(world.checkout))[0].state, "pulled");
    assertEquals(
      [...Deno.readDirSync(world.checkout)].map((f) => f.name)
        .filter((n) => /^a\.txt$/i.test(n)),
      ["A.txt"],
    );
  });
});

for (
  const [name, settings] of [
    ["--squash", { "branch.main.mergeOptions": "--squash" }],
    ["-s ours", { "branch.main.mergeOptions": "-s ours" }],
    ["--no-commit --no-ff", {
      "branch.main.mergeOptions": "--no-commit --no-ff",
    }],
    ["pull.twohead ours", { "pull.twohead": "ours" }],
    ["merge.ff false and autostash", {
      "merge.ff": "false",
      "merge.autoStash": "true",
    }],
  ] as Array<[string, Record<string, string>]>
) {
  Deno.test(`settings can't turn a pull into something else: ${name}`, async () => {
    await inWorld(async (world) => {
      const { checkout } = world;
      for (const [key, value] of Object.entries(settings)) {
        await git(checkout, "config", key, value);
      }
      const target = await upstream(world, { "a.txt": "theirs\n" });
      await put(checkout, { "b.txt": "mine\n" });
      const [entry] = await pull(checkout);
      assertEquals([entry.state, entry.pulled], ["pulled", target]);
      assertEquals(await headOf(checkout), target);
      assertEquals(
        await git(checkout, "status", "--porcelain"),
        " M b.txt\n",
      );
      assertEquals(await git(checkout, "stash", "list"), "");
    });
  });
}

Deno.test("the checkout's hooks don't run", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    for (const hook of ["post-merge", "reference-transaction"]) {
      const file = `${checkout}/.git/hooks/${hook}`;
      await Deno.writeTextFile(file, "#!/bin/sh\necho hook > b.txt\n");
      await Deno.chmod(file, 0o755);
    }
    await upstream(world, { "a.txt": "theirs\n" });
    assertEquals((await pull(checkout))[0].state, "pulled");
    assertEquals(await Deno.readTextFile(`${checkout}/b.txt`), "b\n");
  });
});

Deno.test("what changed between the report and the pull is seen before the pull", async () => {
  const change: Array<[(checkout: string) => Promise<unknown>, string]> = [
    [(c) => put(c, { "a.txt": "mine\n" }), "1 file is in the way"],
    [(c) => git(c, "checkout", "-q", "-b", "side"), "it isn't on main"],
  ];
  for (const [act, reason] of change) {
    await inWorld(async (world) => {
      const { checkout } = world;
      await upstream(world, { "a.txt": "theirs\n" });
      const head = await headOf(checkout);
      let statuses = 0;
      const { exec, commands } = watched(async (command) => {
        if (command[0] === "status" && ++statuses === 2) await act(checkout);
      });
      const entries = await pull(checkout, exec);
      assertEquals(entries[0].state, "blocked");
      assert(answerOf(entries).includes(reason), answerOf(entries));
      assertEquals(commands.filter((c) => c[0] === "merge"), []);
      assertEquals(await headOf(checkout), head);
    });
  }
});

Deno.test("a pull that git refuses changed nothing, says so, and doesn't stop the next", async () => {
  await inHome(async (home) => {
    const first = await makeWorld(home);
    const second = await makeWorld(home, "gadgets");
    for (const world of [first, second]) {
      await upstream(world, { "a.txt": "theirs\n" });
    }
    await put(first.checkout, { ".git/index.lock": "" });
    const entries = await pull(`${first.checkout},${second.checkout}`);
    assertEquals(entries.map((e) => e.state), ["failed", "pulled"]);
    const line = answerOf(entries).split("\n")[1];
    assert(
      line.startsWith(
        "On main, 1 behind origin/main. The pull failed and changed nothing: ",
      ) && line.includes("index.lock"),
      line,
    );
    // A file git was told not to look at isn't in the report.
    const third = await makeWorld(home, "gizmos");
    await upstream(third, { "a.txt": "theirs\n" });
    await git(third.checkout, "update-index", "--assume-unchanged", "a.txt");
    await put(third.checkout, { "a.txt": "mine\n" });
    const [entry] = await pull(third.checkout);
    assertEquals([entry.state, entry.leftChanged], ["failed", []]);
    assertEquals(await Deno.readTextFile(`${third.checkout}/a.txt`), "mine\n");
  });
});

Deno.test("a failed pull of a rename that only changes letter case changed nothing", async () => {
  await inWorld(async (world) => {
    const { checkout, other } = world;
    await git(other, "mv", "a.txt", "A.txt");
    await upstream(world, {}, "Rename");
    await put(checkout, { ".git/index.lock": "" });
    const [entry] = await pull(checkout);
    assertEquals([entry.state, entry.leftChanged], ["failed", []]);
    assert(entry.reason?.startsWith("The pull failed and changed nothing: "));
  });
});

Deno.test("a pull that fails half-way says so, and names what it left, ignored files too", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    await git(checkout, "config", "filter.bad.smudge", "false");
    await git(checkout, "config", "filter.bad.required", "true");
    await put(checkout, { "docs/mine.txt": "mine\n" });
    await upstream(world, {
      ".gitattributes": "z.txt filter=bad\n",
      "a.txt": "theirs\n",
      "b.txt": null,
      "k.ign": "theirs\n",
      "z.txt": "z\n",
    });
    const head = await headOf(checkout);
    const entries = await pull(checkout);
    const [entry] = entries;
    assertEquals([entry.state, entry.pulled], ["failed", null]);
    assertEquals(await headOf(checkout), head);
    assertEquals(entry.leftChanged, [
      ".gitattributes",
      "a.txt",
      "b.txt",
      "k.ign",
    ]);
    const lines = answerOf(entries).split("\n");
    assert(
      lines[1].startsWith(
        `On main, 1 behind origin/main. The pull stopped part-way, with main still at ${head}: `,
      ),
      lines[1],
    );
    assertEquals(lines[2], "It left these files different:");
    assertEquals(lines[3], "- .gitattributes");
  });
  // The only trace is a file git ignores.
  await inWorld(async (world) => {
    const { checkout } = world;
    await git(checkout, "config", "filter.bad.smudge", "false");
    await git(checkout, "config", "filter.bad.required", "true");
    await put(checkout, { ".git/info/attributes": "z.txt filter=bad\n" });
    await upstream(world, { "k.ign": "theirs\n", "z.txt": "z\n" });
    assertEquals((await pull(checkout))[0].leftChanged, ["k.ign"]);
  });
  // The same, and it is a link.
  await inWorld(async (world) => {
    const { checkout } = world;
    await git(checkout, "config", "filter.bad.smudge", "false");
    await git(checkout, "config", "filter.bad.required", "true");
    await put(checkout, { ".git/info/attributes": "z.txt filter=bad\n" });
    await Deno.symlink("docs", `${world.other}/k.ign`);
    await upstream(world, { "z.txt": "z\n" });
    assertEquals((await pull(checkout))[0].leftChanged, ["k.ign"]);
  });
});

Deno.test("a partial clone is pulled", async () => {
  await inWorld(async (world) => {
    await git(world.origin, "config", "uploadpack.allowFilter", "true");
    const partial = `${world.dev}/partial`;
    await git(
      world.home,
      ...["clone", "-q", "--filter=blob:none", `file://${world.origin}`],
      partial,
    );
    const target = await upstream(world, { "a.txt": "theirs\n" });
    assertEquals((await pull(partial))[0].pulled, target);
  });
});
