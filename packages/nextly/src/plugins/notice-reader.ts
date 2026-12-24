/**
 * The person a plugin's notice is about to be shown to, as the read path
 * judges them: what a plugin's notice kind reads as, when core asks its
 * `readable` or `visible` hook about someone by id.
 *
 * Core's own notices read as {@link noticeReader}'s answer: the account as
 * stored, with what a session's user carries, and nothing for an account that
 * is gone or deactivated. A plugin's kind is asked about a person by id alone,
 * and a caller it built from that id would carry nothing else, so a field rule
 * reading a claim of the user (`req.user.role !== "guest"`) would answer as
 * for nobody, and count a person for fields their own session may not read.
 * This hands the plugin core's own answer instead: the same function, so a
 * plugin's notice and core's are read as one person, and every read the
 * plugin makes with it goes through the gate that derives its access caller
 * from it (`readAccessCaller`). There is no second resolution of the person.
 *
 * @module plugins/notice-reader
 */
import { z } from "zod";

import { noticeReader } from "../services/lib/document-notices";

import type { PluginRouteIdentity } from "./routes/route-types";

/** A user id as core stores one: a non-empty string. */
const USER_ID = z.string().min(1).max(255);

/**
 * The person with this id as a plugin reads for them, or `null` for an
 * account that is gone or deactivated, or an id that names no account: told
 * nothing. Read as core's own notices read: the stored account, with what a
 * session's user carries, so a claim only a live session's sign-in adds is
 * not there, as it is not for core's notices either.
 */
export async function noticeReaderFor(
  userId: string
): Promise<PluginRouteIdentity | null> {
  const id = USER_ID.safeParse(userId);
  if (!id.success) return null;
  const user = await noticeReader(id.data);
  return user === null ? null : { user };
}
