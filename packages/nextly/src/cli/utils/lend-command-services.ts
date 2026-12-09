/**
 * Lending a command's own connection to the services a grants change reaches.
 *
 * A CLI command starts no Nextly in its process, so its service container is
 * empty. A command that changes permissions or grants (`nextly migrate`'s role
 * conversion, `nextly migrate`'s permission phase) still owes what such a
 * change owes in a running app, and both halves go through the container:
 * - the cached permission answers: emptied, and the shared role version every
 *   running instance watches published, through the `adapter`;
 * - the cached content reads, which hold what each role could read when they
 *   ran: every collection's and Single's tags expired after the change
 *   (`expireContentAfterGrantsChange`). Outside a request that means the cache
 *   tag expiry ledger, which every instance's cache handlers read, reached
 *   through the hand-off revalidator; the scopes are read from the registry
 *   services; and the expiry is queued ahead of the change as a job, so one that
 *   cannot be recorded is still owed to the app's next jobs run.
 * The command's own logger is lent too, as the `logger` every service built
 * on the container logs through: without it they fall back to the console
 * logger, which prints every debug line on standard output, where a command's
 * result is read, whatever `--verbose` says.
 * Lent for the command's write, and taken back after.
 *
 * @module cli/utils/lend-command-services
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { Container, container } from "../../di/container";
import { JobsRepository } from "../../domains/jobs/jobs-repository";
import { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import { createDefaultRevalidator } from "../../revalidation/default-revalidator";
import {
  installTagExpiryLedger,
  withdrawTagExpiryLedger,
} from "../../runtime/cache/ledger-wiring";
import { tagExpiryLedgerPublished } from "../../runtime/cache/tag-expiry-view";
import { CollectionRegistryService } from "../../services/collections/collection-registry-service";
import { FieldGroupRegistryService } from "../../services/field-groups";
import type { Logger } from "../../services/shared";

/**
 * Runs `run` with `adapter` and `logger` lent to the service container, with the services
 * built on it that a grants change and the workflows' judgement read, and the
 * tag expiry ledger on it installed; takes all of it back after, whether `run`
 * resolved or threw. A process that already registered any of these (a server,
 * a test that booted an instance) keeps its own: `restore` lends only a name
 * not already registered, `withdraw` takes out only what it lent, and a ledger
 * already published is left as it is.
 *
 * With `queue: false` no jobs queue is lent, for a write whose content expiry
 * is recorded in the same transaction as the change itself (a first
 * `nextly migrate` run's one commit): there is no gap between the change and
 * its expiry for a job queued ahead to cover, and none is queued. A job queued
 * on that transaction would commit or roll back with the change it guards, so
 * it could owe nothing the transaction does not record already; the queue is
 * left out for that, not for how the transaction would store the job.
 */
export async function withCommandServicesLent<T>(
  adapter: DrizzleAdapter,
  logger: Logger,
  run: () => Promise<T>,
  options: { queue?: boolean } = {}
): Promise<T> {
  const lending = new Container();
  // Singletons, so each lookup during the write finds the one instance.
  if (options.queue !== false) {
    lending.registerSingleton(
      "jobsRepository",
      () => new JobsRepository(adapter)
    );
  }
  const lent = container.restore(
    lending
      .register("adapter", () => adapter)
      .register("logger", () => logger)
      .registerSingleton("cacheRevalidator", () => createDefaultRevalidator())
      .registerSingleton(
        "collectionRegistryService",
        () => new CollectionRegistryService(adapter, logger)
      )
      .registerSingleton(
        "singleRegistryService",
        () => new SingleRegistryService(adapter, logger)
      )
      .registerSingleton(
        "fieldGroupRegistryService",
        () => new FieldGroupRegistryService(adapter, logger)
      )
  );
  const ownLedger = !tagExpiryLedgerPublished();
  if (ownLedger) installTagExpiryLedger(adapter);
  try {
    return await run();
  } finally {
    if (ownLedger) withdrawTagExpiryLedger();
    container.withdraw(lent);
  }
}
