/**
 * A read of something that may have been deleted since it was named.
 *
 * @module unless-gone
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

/** A read that answered not found: the thing it named is gone. */
export const GONE: unique symbol = Symbol("gone");

/**
 * What `read` answers, or {@link GONE} where it answers not found. Any other
 * failure is thrown: it says nothing about whether the thing is still there,
 * and treating it as gone would drop what is still kept for it.
 */
export async function unlessGone<T>(
  read: () => Promise<T>
): Promise<T | typeof GONE> {
  try {
    return await read();
  } catch (error) {
    if (NextlyError.isNotFound(error)) return GONE;
    throw error;
  }
}
