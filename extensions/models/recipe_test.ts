/**
 * Tests of the recipe and of what the two methods store: the phrases, the
 * method they reach, and the answer it shows.
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { stub } from "jsr:@std/testing@1.0.21/mock";
import { parse } from "jsr:@std/yaml@1.0.10";
import type { Entry } from "./_lib/entry.ts";
import { behaviour, model, resultOf, ResultSchema } from "./main_checkouts.ts";

const read = async (name: string) =>
  parse(await Deno.readTextFile(new URL(`../../${name}`, import.meta.url)));
type Workflow = {
  tags: { puddlerouterRecipe: string };
  jobs: Array<{ steps: Array<{ task: Record<string, unknown> }> }>;
};
const recipe = await read(
  "workflows/workflow-main-checkouts-recipe.yaml",
) as Workflow;
const tag = JSON.parse(recipe.tags.puddlerouterRecipe);
// As the recipe engine compiles it: the whole turn, in any letter case.
const pattern = new RegExp(`^(?:${tag.pattern})$`, "i");

const PHRASES = [
  "pull both main checkouts for me",
  "are both main checkouts up to date",
];

Deno.test("AC2: both agreed phrases, with and without closing punctuation, in any letter case", () => {
  for (const phrase of PHRASES) {
    for (const end of ["", ".", "...", "?", "!", " ?", "?!"]) {
      assert(pattern.test(phrase + end), phrase + end);
      assert(pattern.test(phrase.toUpperCase() + end), phrase + end);
    }
  }
});

Deno.test("other sentences are left alone", () => {
  for (
    const text of [
      "pull both main checkouts",
      "pull both main checkouts for me and push them",
      "don't pull both main checkouts for me",
      "are both main checkouts up to date with apply",
      "are the main checkouts up to date",
      "pull main for me",
      "",
    ]
  ) assert(!pattern.test(text), text);
});

Deno.test("AC2: the phrases reach only the method that can't pull", () => {
  const tasks = recipe.jobs.flatMap((j) => j.steps.map((s) => s.task));
  assertEquals(tasks, [{
    type: "model_method",
    modelIdOrName: "main-checkouts-model",
    methodName: "status",
    inputs: {},
  }]);
  assertEquals(tag.inputs, {});
  assertEquals(Object.keys(model.methods.status.arguments.shape), []);
});

Deno.test("the recipe shows the answer's text, and the agreed answer when there is none", () => {
  assertEquals(tag.id, "main-checkouts");
  assertEquals(tag.extension, "@puddleworks/main-checkouts");
  assertEquals(tag.dataName, "result");
  assertEquals(tag.each, { path: "items", line: "{text}" });
  assertEquals(tag.template, "{lines}");
  assertEquals(tag.empty, "Both main checkouts are up to date.");
  assertEquals(tag.source.version, 2);
});

Deno.test("the manifest offers the recipe, as one that writes", async () => {
  const manifest = await read("manifest.yaml") as Record<string, unknown>;
  assertEquals(manifest.labels, ["puddlerouter-recipe", "effects-write"]);
  assertEquals(manifest.workflows, [
    "workflow-main-checkouts.yaml",
    "workflow-main-checkouts-recipe.yaml",
  ]);
});

/** An entry that is up to date, or as told. */
const entry = (over: Partial<Entry> = {}): Entry => ({
  path: "/x/widgets",
  state: "up-to-date",
  reason: null,
  branch: "main",
  head: "a".repeat(40),
  defaultBranch: "main",
  ahead: 0,
  behind: 0,
  changed: 0,
  untracked: 0,
  inTheWay: [],
  pulled: null,
  leftChanged: [],
  ...over,
});

Deno.test("only two checkouts that are both up to date leave the words to the recipe", () => {
  const items = (...entries: Entry[]) =>
    resultOf({ apply: false }, entries).items;
  assertEquals(items(entry(), entry()), []);
  assertEquals(items(entry()), [{ text: "The main checkout is up to date." }]);
  assertEquals(items(entry(), entry(), entry()), [
    { text: "All 3 main checkouts are up to date." },
  ]);
  const mixed = items(entry(), entry({ state: "can-pull", behind: 1 }));
  assertEquals(mixed.length, 1);
  assertEquals(
    mixed[0].text,
    resultOf({ apply: false }, [
      entry(),
      entry({ state: "can-pull", behind: 1 }),
    ]).answer,
  );
});

Deno.test("status stores one result, as a run without apply, and never calls run", async () => {
  using runs = stub(behaviour, "run", () => Promise.resolve([]));
  using reads = stub(
    behaviour,
    "status",
    () => Promise.resolve([entry(), entry()]),
  );
  const globalArgs = { checkouts: "/x/widgets" };
  const writes: Array<[string, string, Record<string, unknown>]> = [];
  const out = await model.methods.status.execute({}, {
    globalArgs,
    writeResource: (specName, name, data) => {
      writes.push([specName, name, data]);
      return Promise.resolve({ name });
    },
  });
  assertEquals(out, { dataHandles: [{ name: "result" }] });
  assertEquals(runs.calls.length, 0);
  assertEquals(reads.calls.map((c) => c.args), [[globalArgs]]);
  assertEquals(writes.map((w) => w.slice(0, 2)), [["result", "result"]]);
  const stored = ResultSchema.parse(writes[0][2]);
  assertEquals(stored.args, { apply: false });
  assertEquals(stored.answer, "Both main checkouts are up to date.");
});
