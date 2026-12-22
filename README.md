# Pull main checkouts

For a set list of local main checkouts, fetch each and report how far it is behind the default branch of its origin and whether it can be fast-forwarded without touching any uncommitted file, and fast-forward the safe ones only when a run is given apply=true, without calling a model.

## What you get

Ask puddlerouter "are both main checkouts up to date" or "pull both main checkouts for me", or run it yourself, and you get:

```text
~/dev/widgets
On main, 3 behind origin/main. Can be fast-forwarded.
Not clean: 2 changed, 1 untracked. None is in the way.

~/dev/gadgets
On master, 1 behind origin/master. Can't be fast-forwarded: 2 files are in the way.
- src/a.ts (changed)
- settings.yaml (ignored)
Not clean: 1 changed, 0 untracked.

To pull it: swamp workflow run @puddleworks/main-checkouts --input apply=true
```

Both phrases only report. Nothing is pulled until you run that last line yourself. It looks at each checkout again, pulls the safe ones, and gives the new head of each:

```text
~/dev/widgets
Pulled 3 commits: main is now at 0d1b5c1f0c5e4c0b8a3a2f7e6d9c8b7a6f5e4d3c.
Not clean: 2 changed, 1 untracked.
```

When there is nothing to pull anywhere, the answer is "Both main checkouts are up to date."

| A checkout isn't pulled when | Because |
|---|---|
| It isn't on origin's default branch, or on no branch | The pull would be of another branch. |
| It has commits of its own, or has diverged | That takes a merge or a rebase, which is yours to do. |
| A merge, rebase, am, cherry-pick or revert is under way, or files have unresolved conflicts | You are in the middle of something. |
| The incoming commits touch a file you changed, deleted, staged or never committed, ignored files too | The file would be overwritten or lost. Up to 20 are named. |
| It isn't there, isn't the top of a git checkout, or its origin can't be read | There is nothing sure to say of it. The others are still answered. |

## What it leaves alone

A report updates one thing: the checkout's own record of origin's default branch, as `git fetch` does. Not a file, your branch, git's index, another branch or a tag.

A pull is `git merge --ff-only`. It never merges, rebases, resets, stashes, discards or pushes, whatever git is set up to do, and your uncommitted files stay as they were.

## For the builder

Built by puddleworks-factory from the app spec `main-checkouts`.
See [CLAUDE.md](CLAUDE.md) for the bounded purpose and what is out of scope.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/e6b0bb8d-9898-4cd6-89ec-6c888b906655), version 2, hash `4442da57d982a892191140d9e0636651e5666bbfae0de62708cf185e49a5b2bc`.

- Extension: `@puddleworks/main-checkouts` in `extensions/models/main_checkouts.ts`
- Entry point: workflow `@puddleworks/main-checkouts` in
  `workflows/workflow-main-checkouts.yaml`
- Delivery method: `packaged_script`

### Set it up

You need `git` 2.47 or later, and to be signed in to each origin in a way that asks nothing.

```bash
swamp extension pull @puddleworks/main-checkouts
swamp model create @puddleworks/main-checkouts main-checkouts-model \
  --global-arg 'checkouts=~/dev/widgets,~/dev/gadgets'
```

`checkouts` lists up to 20 folders, separated by commas or new lines. Write each as a full path or starting with `~/`.

### Run it

```bash
swamp workflow run @puddleworks/main-checkouts
swamp workflow run @puddleworks/main-checkouts --input apply=true
```

The model has two methods. `status` only reports, and has no way to pull: the recipe calls it. `run` does the same, and pulls when it is given `apply=true`.

Each run is stored as a new version of the data named `result`, with every fact as a field beside the text. The last 20 are kept:

```bash
swamp data query 'behavior("main-checkouts-model") && name == "result"' --select content --json
```

### Known limits

- By phrase, all origins together get 7.5 seconds to answer. A checkout whose origin is slower says so; run it yourself, where they get a minute.
- A pull has no time limit, because stopping one could leave the checkout half-updated. In a partial clone it fetches files from origin, and waits for that too.
- A pull that fails part-way, as when git-lfs can't reach its server, leaves the checkout half-updated. The answer says so and names the files. Nothing is put back.
- git's hooks don't run on a pull made here, because one could change your files.
- `git status` and a pull run the filters the checkout is set up with, such as git-lfs, as they do by hand.
- Submodules aren't updated. After a pull, one can show as changed until you run `git submodule update`.
- A file marked assume-unchanged or skip-worktree isn't seen in the report. The pull then stops with git's reason.
- A change another program makes in the moment between the last look and the pull is left to git's own checks.
- In a shallow clone the counts may be wrong, and a pull may be refused.
- On a disk that ignores letter case, as on a Mac, git doesn't see É and é as one name. When a file or folder comes back under its name in the other case, a checkout can be reported as safe and git then refuses the pull. Nothing is changed.
- A path with a comma in it can't be listed.
- A wrong `checkouts` setting fails the run. By phrase, puddlerouter then hands the question to Claude.
- Results hold file names and paths. They stay in swamp's data, which goes wherever you keep that.

### Test it

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/main_checkouts.ts
$DENO test --allow-read --allow-write --allow-run --allow-env extensions/models/
```

The tests use the real `git` on throwaway repos in temporary folders. They set `HOME`, so don't add `--parallel`.

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both.
