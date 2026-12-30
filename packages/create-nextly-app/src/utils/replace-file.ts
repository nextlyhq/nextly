/**
 * Puts a finished file in another's place.
 *
 * @module utils/replace-file
 */
import { rename } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

/** What Windows answers while another program holds either file. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

/** How long a file may be held before the rename is given up, in milliseconds. */
const HELD_FOR = 2_000;

/**
 * Renames `from` to `to`, replacing it. On Windows a file another program has
 * open for a moment (a virus scanner, the search index, a second run saving the
 * same one) can't be replaced, so the rename is tried again for a short time.
 * Anywhere else such an answer is about permissions and is thrown at once.
 */
export async function replaceFile(
  from: string,
  to: string,
  {
    platform = process.platform,
    move = rename,
  }: {
    platform?: NodeJS.Platform;
    move?: (from: string, to: string) => Promise<void>;
  } = {}
): Promise<void> {
  const until = Date.now() + HELD_FOR;
  for (let pause = 10; ; pause = Math.min(pause * 2, 100)) {
    try {
      await move(from, to);
      return;
    } catch (error) {
      const { code = "" } = error as NodeJS.ErrnoException;
      if (platform !== "win32" || !HELD.has(code) || Date.now() >= until) {
        throw error;
      }
      await wait(pause);
    }
  }
}
