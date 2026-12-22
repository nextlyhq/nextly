/**
 * `registerServices()`: the async entry that runs a registration attempt,
 * shares one in flight, and releases a failed one.
 */

import {
  outsideTransactionBounds,
  transactionBoundsFrom,
} from "../../database/transaction-bounds";
import { assertBootMigrationsNotRefused } from "../../init/boot-migrations-gate";
import { ensureSupportedFrameworkVersions } from "../../runtime/framework-versions";
import { container } from "../container";
import { endStartReads } from "../start-reads";

import { registerServicesOnce } from "./register-services-once";
import { globalForReg } from "./registry-state";
import type {
  NextlyServiceConfig,
  RegisterServicesOptions,
} from "./service-config";
import { destroyRegisteredPlugins, releaseServices } from "./teardown";

export async function registerServices(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions = {}
): Promise<void> {
  // One registration at a time per process. Both boot paths — the
  // instrumentation/Direct API boot and the request path — can arrive while
  // the other is still inside this function, which waits on the migrate lock
  // before it marks itself registered; running twice would connect two
  // adapters and initialise every plugin twice. A caller arriving mid-flight
  // waits for that registration and returns if it succeeded. If it failed,
  // the caller reads the latch AGAIN rather than starting at once: several
  // callers wake from the same failed attempt, the first to resume starts the
  // next one, and every other caller then finds that attempt in flight and
  // waits on it. The retry meets any refusal the failed attempt recorded.
  for (
    let inFlight = globalForReg.__nextly_registrationInFlight;
    inFlight !== undefined;
    inFlight = globalForReg.__nextly_registrationInFlight
  ) {
    await inFlight.catch(() => undefined);
    if (globalForReg.__nextly_isRegistered) return;
  }

  if (globalForReg.__nextly_isRegistered) {
    throw new Error(
      "Services are already registered. Call clearServices() first if you need to re-register."
    );
  }

  // A process that refused to serve after boot migrations keeps refusing, and
  // checking it here — before an adapter is connected — means a refused
  // process does not open a connection on every request only to reach the
  // same refusal at the migration phase.
  assertBootMigrationsNotRefused();

  // Nothing awaits between the loop above finding no attempt in flight and
  // this line publishing one, so no other caller can start an attempt in
  // between. Run outside the transaction bounds of whoever's call started
  // it (a request, a script inside `withTransactionBounds`): the start, and
  // the work its plugins schedule from it, belong to no one caller, and a
  // first caller's opt-out must not reach a plugin's timer for good.
  await outsideTransactionBounds(() =>
    startRegistrationAttempt(config, options)
  );
}

/**
 * Start one registration attempt and publish it as the latch.
 *
 * The latch covers the whole attempt, release included. A failed attempt
 * releases the adapter and the container it populated, and a waiter that
 * resumed as soon as the registration itself rejected would start the next
 * attempt while that release still ran — and the release would clear the new
 * attempt's container. The latch is cleared before the attempt settles, so a
 * waiter resuming from it finds either the next attempt or none.
 */
function startRegistrationAttempt(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): Promise<void> {
  const attempt: Promise<void> = runRegistrationAttempt(
    config,
    options
  ).finally(() => {
    if (globalForReg.__nextly_registrationInFlight === attempt) {
      globalForReg.__nextly_registrationInFlight = undefined;
    }
  });
  globalForReg.__nextly_registrationInFlight = attempt;
  return attempt;
}

/** One registration, releasing what it acquired when it fails. */
async function runRegistrationAttempt(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): Promise<void> {
  // Plugins an earlier registration started and nobody tore down: the one
  // `clearServices()` ended, which empties the container but cannot await a
  // plugin's `destroy`. Their timers and connections are still live, and the
  // registration below starts a second copy of each plugin beside them. Torn
  // down here, in reverse, before any plugin initialises again. After a
  // shutdown or a failed attempt the list is already empty and this runs
  // nothing. Inside the latch, so a caller waiting on this attempt cannot
  // start plugins while the old ones are still being destroyed.
  //
  // With the services they were started with back in the container for the
  // length of it: `clearServices()` emptied the container, and some of what
  // a context offers reads the container itself rather than the context's
  // own resolvers, the jobs behind `ctx.services.jobs` and the audit writer.
  // Recorded as in use while the teardown runs, so a clear arriving while a
  // `destroy` awaits leaves them for the rest of it. Only those are taken out
  // again before this registration fills the container: a service someone
  // registered after the clear is theirs, for this registration to find.
  const cleared = globalForReg.__nextly_clearedServices;
  globalForReg.__nextly_clearedServices = undefined;
  if (cleared !== undefined) {
    globalForReg.__nextly_servicesInTeardown = {
      cleared,
      restored: container.restore(cleared),
    };
  }
  try {
    await destroyRegisteredPlugins();
  } finally {
    const inTeardown = globalForReg.__nextly_servicesInTeardown;
    globalForReg.__nextly_servicesInTeardown = undefined;
    if (inTeardown !== undefined) container.withdraw(inTeardown.restored);
  }
  // A site's transaction bounds that are not usable fail the start, saying
  // which, rather than every transaction as it opens. After the teardown
  // above, so an earlier registration's plugins are never left running
  // beside a start that fails here.
  transactionBoundsFrom(config.db?.transactionBounds);
  // Next.js / React version gate, here because every way of starting nextly
  // registers services through `registerServices()`, whose every attempt runs
  // this: `getNextly()`, a route handler's request-path boot and the CLI. nextly imports the supported
  // releases' APIs directly and carries no code for older ones, so an app
  // outside the ranges is refused before an adapter connects, naming each
  // installed version, rather than failing later at whichever API it lacks.
  // After the teardown above, so a refused app never leaves the previous
  // registration's plugins running.
  ensureSupportedFrameworkVersions(config.appRoot ?? process.cwd());
  try {
    await registerServicesOnce(config, options);
  } catch (error) {
    endStartReads();
    // Anything that fails before registration completes leaves a connected
    // adapter and a partly populated container that no `shutdownServices`
    // call will release, because that function acts only on a registered
    // container. Released here so each retry starts from nothing rather than
    // leaking one pool per attempt. An adapter the caller supplied is the
    // caller's to close, so it is left connected.
    await releaseServices({ disconnectAdapter: config.adapter === undefined });
    throw error;
  }
}
