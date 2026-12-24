/**
 * A command run in a test beside a booted instance, as the process of its own
 * it is outside one.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../../../di/container";
import {
  installTagExpiryLedger,
  withdrawTagExpiryLedger,
} from "../../../../runtime/cache/ledger-wiring";
import { tagExpiryLedgerPublished } from "../../../../runtime/cache/tag-expiry-view";

/**
 * `run`, a `nextly migrate:down`, as its own process runs it: with none of the booted instance's
 * services and no tag expiry ledger of its own published, all put back afterwards whatever `run`
 * did. `adapter` is the booted instance's.
 *
 * The command opens its own connection and lends its own services on it (`withCommandServicesLent`),
 * but a name the process registered already, and a ledger already published, stay the process's.
 * Here those are the booted instance's, on a second connection: on SQLite a grants write inside the
 * DOWN's transaction reached them and waited behind the transaction's own write lock. A real
 * `migrate:down` is a process of its own with nothing registered, and a development start's migrate
 * runs on the instance's one adapter, so neither has a second connection to wait on.
 */
export async function asItsOwnProcess<T>(
  adapter: DrizzleAdapter,
  run: () => Promise<T>
): Promise<T> {
  const booted = container.detach();
  const ledgerWasPublished = tagExpiryLedgerPublished();
  if (ledgerWasPublished) withdrawTagExpiryLedger();
  try {
    return await run();
  } finally {
    container.restore(booted);
    if (ledgerWasPublished) installTagExpiryLedger(adapter);
  }
}
