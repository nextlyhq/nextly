/**
 * Cases for the person the command line acts as on a database on this machine. Each refusal is
 * raised through its helper in `cli/errors/areas/local-owner.ts`, with the values the gate, the
 * settings file reader, `nextly whoami --set` and `nextly workflow:move-stranded` pass it.
 *
 * @module cli/__tests__/error-cases/local-owner
 */
import {
  actingPersonNotPermitted,
  firstAdminMissing,
  localOwnerGone,
  localOwnerNotFound,
  localOwnerNotSuperAdmin,
  localOwnerSettingsUnreadable,
  moverNotLocalOwner,
} from "../../errors/areas/local-owner";

import type { ErrorCases } from "./types";

export const LOCAL_OWNER_CASES = {
  FIRST_ADMIN_MISSING: () => firstAdminMissing("media orphans"),
  LOCAL_OWNER_GONE: () => localOwnerGone("ed@example.com", "deactivated"),
  LOCAL_OWNER_SETTINGS_UNREADABLE: () =>
    localOwnerSettingsUnreadable(
      "/home/you/.config/nextly-nodejs/local-owners/5e1c0b9d2f4a6e8c1b3d5f7a9c0e2b4d.json",
      "It is not valid JSON."
    ),
  LOCAL_OWNER_NOT_FOUND: () => localOwnerNotFound("ed@example.com"),
  ACTING_PERSON_NOT_PERMITTED: () =>
    actingPersonNotPermitted("Ed Editor", "workflow:move-stranded", [
      "update-posts",
    ]),
  LOCAL_OWNER_NOT_SUPER_ADMIN: () =>
    localOwnerNotSuperAdmin("Ed Editor", "migrate:fresh"),
  MOVER_NOT_LOCAL_OWNER: () =>
    moverNotLocalOwner("ed@example.com", "ada@example.com"),
} satisfies ErrorCases;
