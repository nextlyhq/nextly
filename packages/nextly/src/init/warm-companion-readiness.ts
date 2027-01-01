/**
 * Every translated entity's translation table resolved once at boot, in the background.
 *
 * A write inside a caller's own transaction can only read a readiness verdict already resolved
 * (`cachedCompanionReadiness`): resolving queries, and inside the transaction that query could
 * abort it on PostgreSQL or wait for the connection it holds. After a restart nothing has resolved
 * one yet, so such a write treats the table as unusable — a rule's filter on a translated field
 * then matches nothing, and a write the filter allows is refused. Resolving each translated
 * entity's table here leaves a `ready` verdict for those writes, whichever way their transaction
 * was opened.
 *
 * Not awaited by the boot: a cold start should not wait for it. It costs one catalogue read where
 * the adapter lists its tables, else one probe per translated entity. Until it finishes, a write
 * inside a transaction refuses as it did before, failing closed; a failure is logged.
 *
 * Stopped by the teardown of the services that started it (`stopCompanionReadinessWarmUp`), which
 * waits for a read under way to finish before the connection can close: a command boots the app,
 * runs its work and closes the connection at once, and a read begun after that failed on the
 * closed pool, ending a successful command with a warning.
 *
 * @module init/warm-companion-readiness
 */
import { safeCode } from "../database/errors";
import type { CompanionIntrospectAdapter } from "../domains/i18n/runtime/companion-io";
import { resolveCompanionsReady } from "../domains/i18n/runtime/companion-readiness";
import {
  storedLocalizableEntities,
  type StoredRegistries,
} from "../domains/i18n/runtime/translated-unique-boot-check";
import { NextlyError } from "../errors/nextly-error";
import type { Logger } from "../services/shared";

import { awaitStartInFlight } from "./start-in-flight";

/** One warm-up: whether its teardown stopped it, and the promise that settles once it ends. */
interface WarmUp {
  stopped: boolean;
  stop: () => void;
  done: Promise<void>;
}

/** The warm-up the last boot started; an ended one before any boot. */
let current: WarmUp = {
  stopped: true,
  stop: () => {},
  done: Promise.resolve(),
};

/** What a logged code may hold: a name or a driver code, never a sentence. */
const CODE_TOKEN = /^[A-Za-z0-9_.$-]{1,64}$/;

/** `value` when it reads as a code, else undefined. */
const asToken = (value: unknown): string | undefined =>
  typeof value === "string" && CODE_TOKEN.test(value) ? value : undefined;

/**
 * The error's class: its constructor's name, or its `name` where the constructor is the plain
 * `Error`, as an adapter's `createDatabaseError` names one "DatabaseError".
 */
function errorClassOf(error: object): string | undefined {
  const constructorName = asToken(
    (error as { constructor?: { name?: unknown } }).constructor?.name
  );
  const name = asToken((error as { name?: unknown }).name);
  if (constructorName !== undefined && constructorName !== "Error") {
    return constructorName;
  }
  return name ?? constructorName;
}

/**
 * The driver's code: MySQL's SQLSTATE where it gives one beside its own `ER_` code, else the
 * code the database errors module reads (PostgreSQL's SQLSTATE, SQLite's `SQLITE_` code, a
 * socket's `ECONNREFUSED`), from the error or the driver error it wraps.
 */
function driverCodeOf(error: object): string | undefined {
  return (
    asToken((error as { sqlState?: unknown }).sqlState) ??
    asToken((error as { cause?: { sqlState?: unknown } }).cause?.sqlState) ??
    asToken(safeCode(error))
  );
}

/**
 * A failure as a code alone: a NextlyError's own, else the error's class and the driver's code
 * where it has one ("DatabaseError:42P01"). Never the message: a driver's names a table or a
 * credential.
 */
function readinessFailureCode(error: unknown): string {
  if (NextlyError.is(error)) return error.code;
  if (error === null || typeof error !== "object") return "UNKNOWN";
  const errorClass = errorClassOf(error) ?? "UNKNOWN";
  const driverCode = driverCodeOf(error);
  return driverCode === undefined ? errorClass : `${errorClass}:${driverCode}`;
}

/** Start resolving every translated entity's translation table; returns at once. */
export function startCompanionReadinessWarmUp(deps: {
  adapter: CompanionIntrospectAdapter;
  registries: StoredRegistries;
  logger: Pick<Logger, "warn">;
}): void {
  let stop: () => void = () => {};
  const stopped = new Promise<void>(resolve => {
    stop = resolve;
  });
  const run: WarmUp = {
    stopped: false,
    stop: () => {
      run.stopped = true;
      stop();
    },
    done: Promise.resolve(),
  };
  current = run;
  // Begun once the start in flight, if any, has handed its instance over, and
  // then after that turn, as the post-start tasks are. Registration calls this
  // part way through a start, and a turn alone ends at the start's next wait
  // on the database: begun then, the warm-up's registry listings ran among the
  // start's own statements and on its time, and whether one was still running
  // when the start resolved was a matter of timing. On SQLite, whose driver
  // blocks, reads begun before the turn would run on the start's time as well.
  // A stop ends the wait at once: a start that fails part way releases its
  // services, and that release waits for this, which would otherwise wait for
  // the start.
  run.done = Promise.race([
    awaitStartInFlight().then(
      () => new Promise<void>(resolve => setImmediate(resolve))
    ),
    stopped,
  ]).then(async () => {
    if (run.stopped) return;
    await resolveEveryCompanionReadiness({
      adapter: deps.adapter,
      registries: deps.registries,
      logger: deps.logger,
      when: "at boot",
      stopped: () => run.stopped,
    });
  });
}

/**
 * Every translated entity's translation table resolved, all at once, and awaited: the warm-up's
 * step at boot (`resolveCompanionsReady`, the default `resolve`), and the registry reload's once a
 * schema change may have made or dropped one (`replaceCompanionReadiness`, which puts every
 * verdict in place at once), so a write inside a caller's own transaction finds them remembered.
 * One catalogue read where the adapter lists its tables, so the statements do not grow with the
 * number of translated entities.
 *
 * Never throws: a failure is logged as a code, `when` saying at which step, and answered `false`.
 * What a failure leaves is the caller's to settle: after the warm-up's, a table not yet
 * remembered resolves on use; after the reload's, the verdicts from before it go on answering,
 * so the reload has to run again. Once `stopped` answers true it reads nothing more and logs
 * nothing.
 */
export async function resolveEveryCompanionReadiness(deps: {
  adapter: CompanionIntrospectAdapter;
  registries: StoredRegistries;
  logger: Pick<Logger, "warn">;
  when: string;
  stopped?: () => boolean;
  resolve?: (
    adapter: CompanionIntrospectAdapter,
    companionTableNames: readonly string[]
  ) => Promise<void>;
}): Promise<boolean> {
  const stopped = (): boolean => deps.stopped?.() === true;
  // A failure is logged only while the step is wanted: once its teardown stopped it, nothing
  // reads what it would have resolved, and a failure then is the teardown's, not the database's.
  const warn = (message: string, error: unknown): void => {
    if (stopped()) return;
    deps.logger.warn(`${message} ${deps.when}`, {
      code: readinessFailureCode(error),
    });
  };
  let entities: Awaited<ReturnType<typeof storedLocalizableEntities>>;
  try {
    entities = await storedLocalizableEntities(deps.registries);
  } catch (error) {
    warn(
      "The translated entities could not be listed to resolve their tables",
      error
    );
    return false;
  }
  if (stopped()) return false;
  try {
    await (deps.resolve ?? resolveCompanionsReady)(
      deps.adapter,
      entities.map(entity => entity.companionTable)
    );
    return true;
  } catch (error) {
    warn("The translation tables' readiness could not be resolved", error);
    return false;
  }
}

/**
 * Stop the warm-up the last boot started, for the teardown of its services, and settle once
 * none of it runs. One that has not begun reading never does; a read under way finishes, so a
 * teardown that awaits this before closing the connection leaves no read to land on a closed
 * one. Never rejects.
 */
export function stopCompanionReadinessWarmUp(): Promise<void> {
  current.stop();
  return current.done;
}

/**
 * The warm-up the last boot started, for a test that must not race it. Internal: not part of
 * any published entry point.
 */
export function companionReadinessWarmedForTests(): Promise<void> {
  return current.done;
}
