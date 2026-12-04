/**
 * The values a person's write would change without a word, refused by name
 * for a restore, which stores what it is given.
 *
 * A person's write passes each value through two passes that may change it
 * in silence: field access drops a value its writer may not set, and a
 * password is stored as its hash. Each seam hands over its own two passes, so
 * a collection entry and a Single are judged by the passes their own writes
 * run, and this asks which paths each pass changed on a copy.
 *
 * @module domains/data/restore-write/silent-changes
 */
import { detachData } from "../../../shared/lib/detach";

import { changedPaths } from "./changed-paths";
import type { RestoreIssue } from "./types";

/** The two passes, each changing the copy it is handed in place. */
export interface SilentPasses {
  hashPasswords(data: Record<string, unknown>): Promise<void>;
  applyFieldAccess(data: Record<string, unknown>): Promise<void>;
}

/** Every path of `values` either pass would change, one refusal each. */
export async function silentChangeIssues(
  values: Record<string, unknown>,
  locale: string | null,
  passes: SilentPasses,
  /** What is restored, as the refusal names it. */
  noun: "entry" | "Single"
): Promise<RestoreIssue[]> {
  const hashed = detachData(values);
  await passes.hashPasswords(hashed);
  const allowed = detachData(values);
  await passes.applyFieldAccess(allowed);
  return [
    ...changedPaths(values, hashed).map(path => ({
      path,
      code: "PASSWORD_NOT_RESTORED",
      message: `A password is never restored. Leave it out, and set it again once the ${noun} is back.`,
      locale,
    })),
    ...changedPaths(values, allowed).map(path => ({
      path,
      code: "FIELD_NOT_WRITABLE",
      message: "The person this restore runs for may not set this field.",
      locale,
    })),
  ];
}
