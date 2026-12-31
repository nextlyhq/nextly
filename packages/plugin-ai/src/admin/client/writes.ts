/**
 * How the AI settings pages write: to the route that owns the part, saying
 * what came of it. A refusal is handed back for the dialog that asked to show
 * beside its field; a success is followed by the reads it makes stale and
 * one toast.
 *
 * @module admin/client/writes
 */
import {
  apiErrorMessage,
  toastMutationResult,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

/** What a refused write says, from the admin's parsed error. */
export function refusalOf(error: unknown): string {
  return apiErrorMessage(error, "It couldn’t be saved. Try again.");
}

/** Sends a write: null when it was taken, after `after` and the `saved` toast; else why not. */
export async function sendWrite(
  write: Parameters<typeof writePluginRoute>[0],
  saved: string,
  after: () => void
): Promise<string | null> {
  try {
    await writePluginRoute(write);
    after();
    toastMutationResult(saved, undefined);
    return null;
  } catch (error) {
    return refusalOf(error);
  }
}
