import { z } from "zod";

/**
 * The most characters a task's name has: Nextly refuses a longer one when
 * a plugin registers it, and the ledger keeps a task's name in a column of
 * this many characters. The one rule for a task's name in this package: the
 * ledger's columns, the budgets, and what an archive restores all read it.
 */
export const TASK_NAME_MAX = 100;

/**
 * A task's name: not empty, and at most {@link TASK_NAME_MAX} characters.
 * Zod measures a string's length in code points, as Nextly's registry and
 * the databases do, so a name of 100 emoji fits though JavaScript's
 * `length` reads 200.
 */
export const TASK_NAME: z.ZodType<string> = z
  .string()
  .min(1)
  .max(TASK_NAME_MAX);
