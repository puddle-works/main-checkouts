/**
 * The answer in words.
 *
 * @module
 */
import { withTilde } from "./checkouts.ts";
import type { Entry } from "./entry.ts";
import { oneLine } from "./exec.ts";

/** How many files the answer names for one checkout. */
const MAX_NAMES = 20;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A list of files, each already on one line, cut at a length. */
function names(files: string[]): string[] {
  const lines = files.slice(0, MAX_NAMES).map((f) => `- ${f}`);
  const more = files.length - lines.length;
  return more > 0 ? [...lines, `… and ${more} more`] : lines;
}

/** How the head stands against origin's default branch, with the branch it is on. */
function standing(entry: Entry): string {
  const on = `On ${
    entry.branch === null ? "no branch" : oneLine(entry.branch)
  }`;
  const { ahead, behind } = entry;
  if (ahead === null || behind === null) return `${on}.`;
  const theirs = `origin/${oneLine(entry.defaultBranch ?? "")}`;
  if (entry.state === "up-to-date") return `${on}, up to date with ${theirs}.`;
  if (ahead && behind) {
    return `${on}, ${ahead} ahead of and ${behind} behind ${theirs}.`;
  }
  if (ahead) return `${on}, ${ahead} ahead of ${theirs}.`;
  return behind
    ? `${on}, ${behind} behind ${theirs}.`
    : `${on}, level with ${theirs}.`;
}

/** The lines about one checkout. */
function lines(entry: Entry): string[] {
  const reason = oneLine(entry.reason ?? "", 400);
  const said = [oneLine(withTilde(entry.path))];
  if (entry.changed === null) return [...said, reason];
  switch (entry.state) {
    case "up-to-date":
      said.push(standing(entry));
      break;
    case "can-pull":
      said.push(`${standing(entry)} Can be fast-forwarded.`);
      break;
    case "blocked":
      said.push(
        `${standing(entry)} Can't be fast-forwarded: ${reason}.`,
        ...names(entry.inTheWay.map((f) => `${oneLine(f.path)} (${f.kind})`)),
      );
      break;
    case "pulled":
      said.push(
        `Pulled ${count(entry.behind ?? 0, "commit")}: ${
          oneLine(entry.branch ?? "")
        } is now at ${entry.pulled}.`,
      );
      break;
    case "failed":
      said.push(`${standing(entry)} ${reason}.`);
      if (entry.leftChanged.length) {
        said.push(
          "It left these files different:",
          ...names(entry.leftChanged.map((f) => oneLine(f))),
        );
      }
      break;
    case "unreadable":
      said.push(`${standing(entry)} ${reason}.`);
  }
  const clean = entry.changed === 0 && entry.untracked === 0;
  said.push(
    clean
      ? "Clean."
      : `Not clean: ${entry.changed} changed, ${entry.untracked} untracked.${
        entry.state === "can-pull" ? " None is in the way." : ""
      }`,
  );
  return said;
}

/** The whole answer for a list of checkouts. */
export function answerOf(entries: Entry[]): string {
  if (entries.length && entries.every((e) => e.state === "up-to-date")) {
    if (entries.length === 1) return "The main checkout is up to date.";
    return entries.length === 2
      ? "Both main checkouts are up to date."
      : `All ${entries.length} main checkouts are up to date.`;
  }
  const parts = entries.map((entry) => lines(entry).join("\n"));
  const can = entries.filter((e) => e.state === "can-pull").length;
  if (can) {
    parts.push(
      `To pull ${
        can === 1 ? "it" : "them"
      }: swamp workflow run @puddleworks/main-checkouts --input apply=true`,
    );
  }
  return parts.join("\n\n");
}
