/**
 * The fixture's remote read with Cache Components off, where there is no
 * `"use cache: remote"`: not cached at all. The driver's Cache Components leg
 * replaces this file with `remote-read.cache-components.ts` beside it.
 */
import { fillRemoteRead } from "./remote-fill";

/** A token made afresh on every call. */
export async function readRemote(): Promise<string> {
  return fillRemoteRead();
}
