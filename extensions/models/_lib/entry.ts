/**
 * What is said of one checkout.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** A file that keeps a checkout from being pulled. */
export const InTheWaySchema = z.object({
  path: z.string().describe("Its path in the checkout"),
  kind: z.enum([
    "changed",
    "deleted",
    "untracked",
    "ignored",
    "submodule",
    "tracked",
  ]).describe("tracked: as committed, or git was told not to look at it"),
});
/** A file that keeps a checkout from being pulled. */
export type InTheWay = z.infer<typeof InTheWaySchema>;

/** One checkout in the list. */
export const EntrySchema = z.object({
  path: z.string(),
  state: z.enum([
    "up-to-date",
    "can-pull",
    "blocked",
    "pulled",
    "failed",
    "unreadable",
  ]).describe(
    "blocked: it can't be fast-forwarded. failed: git didn't finish the pull. unreadable: it, or its origin, can't be read",
  ),
  reason: z.string().nullable().describe(
    "Why it is blocked, failed or unreadable",
  ),
  branch: z.string().nullable().describe("Null when no branch is checked out"),
  head: z.string().nullable().describe(
    "The head's SHA, after a pull the new one",
  ),
  defaultBranch: z.string().nullable().describe("As origin itself names it"),
  ahead: z.number().int().nullable().describe("Commits origin doesn't have"),
  behind: z.number().int().nullable().describe(
    "Commits to pull; for a pulled checkout, how many were",
  ),
  changed: z.number().int().nullable(),
  untracked: z.number().int().nullable(),
  inTheWay: z.array(InTheWaySchema).describe(
    "The files the incoming commits would overwrite or lose",
  ),
  pulled: z.string().nullable().describe("The new head's SHA after a pull"),
  leftChanged: z.array(z.string()).describe(
    "The files a pull that stopped part-way left different",
  ),
});
/** One checkout in the list. */
export type Entry = z.infer<typeof EntrySchema>;
