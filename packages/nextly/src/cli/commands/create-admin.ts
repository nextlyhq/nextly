/**
 * `nextly users:create-admin` — create the install's first administrator from
 * the command line, against the install's own database.
 *
 * It needs no setup token: whoever can run it already holds the database
 * credentials, which are worth more than the token. It refuses, creating
 * nothing, once the install has an administrator, and still bootstraps an
 * install whose only accounts are role-less self-registered ones, as web
 * setup does.
 *
 * ## The password is never an argument
 *
 * A command-line argument lands in shell history and in the process list, so
 * the password comes from `NEXTLY_ADMIN_PASSWORD` or from a prompt that does
 * not echo it, and nowhere else. It is held to the same strength rules as
 * setup's, and never printed.
 *
 * ## Without a password, a one-time sign-in link
 *
 * With no password to be had (no variable, and no answer at a prompt, or no
 * terminal to ask at, as for an agent or a CI job), the account is created
 * with none and a one-time sign-in link is printed on standard output: it
 * opens the admin's set-password screen, works once, and lasts an hour. Run
 * again with the same email while that account still has no password, the
 * command prints a new link and the earlier one stops working.
 *
 * ## Only on a database on this machine
 *
 * A live site's first administrator is made on its setup page with its setup
 * token, so on a database that is not on this machine the command refuses
 * before it connects, creating nothing.
 *
 * ## One first administrator
 *
 * The command takes the same one-setup-at-a-time claim web setup takes, asks
 * under it whether an administrator exists, creates the account, and spends
 * any stored setup token, as web setup does. All of that goes through
 * {@link FirstAdminSetup}, so the command's own logic is the same whatever
 * backs it.
 *
 * ## The site's usage data
 *
 * No screen shows the "Share anonymous usage data" switch here, so the
 * command stores where it starts (off where a person said no for the
 * installer run that made the project or for this machine, on otherwise)
 * under the same claim, before the account, and says in one line where the
 * site's usage data stands and how to change it.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @module cli/commands/create-admin
 * @example
 * ```bash
 * nextly users create --role admin --email admin@example.com
 * NEXTLY_ADMIN_PASSWORD=... nextly users create-admin --email admin@example.com --name "Ada Admin"
 * nextly users:create-admin --email admin@example.com
 * ```
 */

import * as p from "@clack/prompts";
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { normalizeAccountEmail } from "../../auth/credentials/account-email";
import { firstAdminAwaitingPassword } from "../../auth/first-admin-link/awaiting-password";
import {
  firstAdminLinkSecrets,
  firstAdminLinkUrl,
  issueFirstAdminLink,
  type FirstAdminLinkToken,
} from "../../auth/first-admin-link/first-admin-link";
import {
  DEFAULT_MIN_PASSWORD_LENGTH,
  setMinPasswordLength,
  validatePasswordStrength,
} from "../../auth/password";
import { claimFirstSetup } from "../../auth/setup-token/setup-gate";
import {
  spendSetupToken,
  type SetupTokenMeta,
} from "../../auth/setup-token/setup-token";
import { getDialectTables } from "../../database/index";
import { SchemaRegistry } from "../../database/schema-registry";
import {
  appPasswordRule,
  useLoadedPasswordHasher,
} from "../../di/password-digester";
import { getFieldGroupRegistryAliases } from "../../domains/field-groups/storage/registry-schemas";
import { MetaService } from "../../domains/meta/services/meta-service";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import { storeFirstAdminSwitch } from "../../domains/usage-data/switch";
import {
  isFirstAdministratorTaken,
  superAdminRoleHeld,
} from "../../domains/users/services/last-super-admin";
import { NextlyError } from "../../errors/nextly-error";
import { schemaDatabaseUrl } from "../../shared/lib/database-url";
import {
  consoleLogger,
  type Logger as ServiceLogger,
} from "../../shared/types";
// Types only: the program hands this module its context factory, so this
// module adds no runtime import of the program that registers it.
import type { CommandContext, GlobalOptions } from "../context";
import {
  databaseTarget,
  databaseText,
  type DatabaseTarget,
} from "../database-target";
import { reportDryRun, type DryRunPlan } from "../dry-run";
import { runDatabaseTarget, runSettingsRefusal } from "../environment";
import { failWithError, printCliError, type CliError } from "../errors";
import {
  adminEmailInUse,
  adminEmailInvalid,
  adminLiveDatabase,
  adminPasswordsDiffer,
  adminPasswordTooWeak,
  setupAlreadyComplete,
  setupInProgress,
  userRoleUnsupported,
} from "../errors/areas/commands";
import { heldOnThisMachine } from "../local-owner/choice-store";
import {
  createCliAdapter,
  openDryRunAdapter,
  type MissingDatabase,
} from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import { answered } from "../utils/prompt-cancelled";

import {
  ADMIN_PASSWORD_ENV,
  CREATE_ADMIN_COMMAND,
} from "./create-admin.command";

export {
  ADMIN_PASSWORD_ENV,
  CREATE_ADMIN_COMMAND,
  registerCreateAdminCommand,
} from "./create-admin.command";

/**
 * The first administrator's details, the password among them: `null` for an
 * account created with none, which sets its own from a one-time sign-in link.
 */
export interface FirstAdminDetails {
  email: string;
  name: string;
  password: string | null;
  /**
   * Where the site's "Share anonymous usage data" switch starts, stored as
   * the account is made: {@link CreateAdminIo.usageDataStart}'s answer.
   */
  shareUsageData: boolean;
}

/**
 * What creating the first administrator asks of the install: one setup at a
 * time, whether an administrator exists, creating one, and spending any
 * stored setup token.
 */
export interface FirstAdminSetup {
  /** Take the one-setup-at-a-time claim; `null` while another setup holds it. */
  claim(): Promise<{ release(): void | Promise<void> } | null>;
  /** Whether anyone holds the administrator role already. */
  administratorExists(): Promise<boolean>;
  /** Whether an account already has this email, spelled as sign-in spells it. */
  accountExists(email: string): Promise<boolean>;
  /**
   * Create the account as the first administrator, or create nothing: the
   * refusal says whether an administrator came first or the email was taken
   * meanwhile.
   */
  createAdministrator(details: FirstAdminDetails): Promise<CreationOutcome>;
  /**
   * Store the site's usage-data switch as the first administrator's account
   * is made, as on or off: a plain value Settings can change, never a lock.
   */
  storeUsageData(enabled: boolean): Promise<void>;
  /**
   * Record the first administrator, made, as the site's usage-data milestone
   * with the switch as stored: the site sends it later from its own server,
   * or never where the switch was stored off. Best effort: a failure here
   * never fails the command.
   */
  recordUsageMilestone?(enabled: boolean): Promise<void>;
  spendSetupToken(): Promise<void>;
  /**
   * The id of the account with this email while it is an administrator
   * created without a password and still to choose one; `null` otherwise.
   */
  pendingFirstAdmin(email: string): Promise<string | null>;
  /** Mints the account's one-time sign-in link, voiding any earlier one. */
  issueLink(userId: string): Promise<FirstAdminLinkToken>;
}

/** How creating the account itself ended. */
export type CreationOutcome =
  | "created"
  | "administrator-exists"
  | "email-in-use";

/** How a creation attempt ended. */
export type FirstAdminOutcome = CreationOutcome | "setup-in-progress";

/**
 * Create the first administrator, under the setup claim, unless one exists.
 * The claim is released however this ends.
 */
export async function createFirstAdministrator(
  setup: FirstAdminSetup,
  details: FirstAdminDetails
): Promise<FirstAdminOutcome> {
  const claim = await setup.claim();
  if (claim === null) return "setup-in-progress";
  try {
    if (await setup.administratorExists()) return "administrator-exists";
    // An existing account would be given the role and keep its own password,
    // so the password just typed would be ignored without a word.
    if (await setup.accountExists(details.email)) return "email-in-use";
    // The site's usage-data switch, stored after every refusal above, so a
    // refused run never changes a site's switch, and before the account, so
    // a switch that cannot be stored fails the run with no account made
    // rather than leaving an administrator whose "no" was lost. As web setup
    // stores the screen's choice.
    await setup.storeUsageData(details.shareUsageData);
    // The checks above answer the common case without writing; creation
    // still refuses for itself, since an administrator or an account can
    // appear between them and the insert.
    const created = await setup.createAdministrator(details);
    if (created !== "created") return created;
    try {
      await setup.recordUsageMilestone?.(details.shareUsageData);
    } catch {
      // The account is made; a milestone that could not be recorded is the
      // site's own record to start, never the command's failure.
    }
    await setup.spendSetupToken();
    return "created";
  } finally {
    await claim.release();
  }
}

/**
 * What creating the first administrator would do, asked through the same
 * steps and written by none of them: no setup claim is taken, so a web setup
 * running at the same moment is not seen. Each refusal is the real run's, in
 * its words.
 */
export async function previewFirstAdministrator(
  setup: FirstAdminSetup,
  details: FirstAdminDetails
): Promise<DryRunPlan> {
  const administratorExists = await setup.administratorExists();
  // As the real run does: with no password, an administrator still without one gets a new link,
  // asked through the same lookup, rather than setup's refusal.
  if (
    administratorExists &&
    details.password === null &&
    (await setup.pendingFirstAdmin(details.email)) !== null
  ) {
    return {
      changes: [
        {
          action: "write",
          target: `a new one-time sign-in link for ${details.email}, valid for an hour, printed once, voiding the one printed before`,
        },
      ],
      notes: ["A dry run mints no link and prints none."],
    };
  }
  const refusal = administratorExists
    ? REFUSALS["administrator-exists"]()
    : (await setup.accountExists(details.email))
      ? REFUSALS["email-in-use"]()
      : undefined;
  if (refusal) return { changes: [], refusals: [refusal.what] };
  return {
    changes: [
      {
        action: "write",
        target:
          details.password === null
            ? `the first administrator, ${details.email}, with no password yet, the super-admin role and its permissions`
            : `the first administrator, ${details.email}, with the super-admin role and its permissions`,
      },
      {
        action: "write",
        target: `the site's usage data switch, ${onOff(details.shareUsageData)} (Settings › General › Usage data changes it)`,
      },
      { action: "remove", target: "the setup token, spent" },
      ...(details.password === null
        ? [
            {
              action: "write" as const,
              target:
                "a one-time sign-in link to set the password, valid for an hour, printed once",
            },
          ]
        : []),
    ],
    notes: [
      "A dry run takes no setup claim, so a web setup running at the same moment is not seen.",
      ...(details.password === null
        ? ["A dry run mints no link and prints none."]
        : []),
    ],
  };
}

/** A switch's state in the words the command prints it in. */
function onOff(enabled: boolean): "on" | "off" {
  return enabled ? "on" : "off";
}

/**
 * The one line saying where the site's usage data stands once its first
 * administrator is made, and how to change it.
 */
function usageDataLine(enabled: boolean): string {
  return enabled
    ? "Usage data is on for this site. Turn it off in Settings › General › Usage data, or set NEXTLY_TELEMETRY_DISABLED=1 on the server."
    : "Usage data is off for this site, as you chose. Turn it on in Settings › General › Usage data.";
}

/**
 * The `nextly_meta` row store the first-administrator steps go through: the
 * setup claim and token web setup keeps there, and the site's usage-data
 * switch.
 */
export type FirstAdminMeta = SetupTokenMeta & Pick<MetaService, "set">;

/** The narrow view of the query builder the email check reads through. */
interface AccountLookup {
  select(projection: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): Promise<
          Array<{
            id: unknown;
            passwordHash?: string | null;
            mustChangePassword?: boolean | null;
          }>
        >;
      };
    };
  };
}

/**
 * The first-administrator steps over the CLI's own connection. `meta` is the
 * install's `nextly_meta` row store, where web setup keeps its claim and its
 * token, so the command and a web setup arriving together share one claim,
 * and where the site keeps its usage-data switch.
 * `logger` is the command's own, which the services its writes go through log
 * with.
 */
export function firstAdminSetupFor(
  adapter: DrizzleAdapter,
  meta: FirstAdminMeta,
  env: Readonly<Record<string, string | undefined>> = process.env,
  logger: ServiceLogger = consoleLogger
): FirstAdminSetup {
  const tables = getDialectTables(adapter.getCapabilities().dialect);
  // Core's one-purpose secrets over this connection, under the install's own
  // secret, which the site reads too, so the site spends what this mints.
  const linkSecrets = firstAdminLinkSecrets({ adapter: () => adapter, env });
  // The writes below go through the account and permission services, which
  // reach the service container for the adapter (to empty the retired stored
  // permission answers and publish the role version, as web setup does) and
  // for a logger. A CLI process has neither registered, so the connection and
  // the command's logger are lent to it for each write, and taken back after.
  const lent = async <T>(run: () => Promise<T>): Promise<T> => {
    // Loaded with the write, as the services are: every other CLI command
    // would pay for the registry services it reaches at start.
    const { withCommandServicesLent } = await import(
      "../utils/lend-command-services"
    );
    return withCommandServicesLent(adapter, logger, run);
  };
  return {
    // The claim web setup takes, so exactly one of them proceeds.
    claim: () => claimFirstSetup(meta),
    // The question web setup asks, through the same query.
    administratorExists: () => superAdminRoleHeld(adapter.getDrizzle(), tables),
    async accountExists(email) {
      const db = adapter.getDrizzle<AccountLookup>();
      const rows = await db
        .select({ id: tables.users.id })
        .from(tables.users)
        .where(eq(tables.users.email, normalizeAccountEmail(email)))
        .limit(1);
      return rows.length > 0;
    },
    createAdministrator: details =>
      lent(() => createAdministratorOn(adapter, details)),
    // Stored as made headless, the one way this command makes the account.
    storeUsageData: async enabled => {
      await storeFirstAdminSwitch(meta, {
        enabled,
        via: "first-admin-headless",
      });
    },
    // The milestone the site sends from its own server, as `not_asked`.
    recordUsageMilestone: async enabled => {
      const { recordHeadlessFirstAdmin } = await import(
        "../../domains/usage-data/headless"
      );
      await recordHeadlessFirstAdmin(meta, { enabled, env });
    },
    // Web setup spends the stored token once it has its administrator; so
    // does the command, so no token is left to open setup again.
    spendSetupToken: () => spendSetupToken(meta),
    // The route that redeems a link asks the same question, through the same function.
    pendingFirstAdmin: email => firstAdminAwaitingPassword(adapter, { email }),
    issueLink: userId =>
      lent(async () => {
        // An account made with no password is left unverified, since nobody
        // typed a credential for it; the operator chose this address as surely
        // as one who typed a password, so it is vouched for the same, as the
        // seeder vouches for its account, and signs in once the password is set
        // wherever the site requires a verified address. Here, before each
        // link, so a rerun mends a first run whose vouching failed after the
        // account was committed, and no link is ever for an account login would
        // then refuse.
        const { ServiceContainer } = await import("../../services/index");
        await new ServiceContainer(adapter).users.updateUser(userId, {
          emailVerified: new Date(),
        });
        return issueFirstAdminLink(linkSecrets, userId);
      }),
  };
}

/**
 * Creates the first administrator on `adapter`, as web setup does: the
 * permission rows, the account, then the role's grants.
 */
async function createAdministratorOn(
  adapter: DrizzleAdapter,
  details: FirstAdminDetails
): Promise<CreationOutcome> {
  // The path web setup creates its administrator through. The permission
  // rows first, which the role's grant needs. The seeders are loaded
  // here, with the services below: both reach the service graph, which
  // every other CLI command would pay for at start.
  const { seedPermissions } = await import(
    "../../database/seeders/permissions"
  );
  const { seedSuperAdmin } = await import("../../database/seeders/super-admin");
  await seedPermissions(adapter, { silent: true });
  // Then the account, as setup's: it becomes the first administrator
  // through the grant made under the role row's lock, inside the insert's
  // transaction, or is not created at all, so a command that loses to
  // another setup leaves no account and announces none.
  // Loaded here, as web setup loads it: the service graph is large, and
  // every other CLI command would pay for it at start.
  const { ServiceContainer } = await import("../../services/index");
  const users = new ServiceContainer(adapter).users;
  // Without a password the account is made with none, and must choose
  // one: the sign-in link's set-password step takes effect only then.
  const withoutPassword = details.password === null;
  try {
    await users.createLocalUser(
      {
        email: details.email,
        name: details.name,
        // Left out, not null, without one: the create schema takes a
        // string or nothing.
        ...(details.password === null ? {} : { password: details.password }),
        isActive: true,
        emailVerification: "admin-vouched",
        mustChangePassword: withoutPassword,
      },
      undefined,
      "setup"
    );
  } catch (error) {
    if (isFirstAdministratorTaken(error)) return "administrator-exists";
    if (NextlyError.is(error) && error.code === "DUPLICATE") {
      return "email-in-use";
    }
    throw error;
  }
  // An account made with no password is left unverified here; it is
  // vouched for where its link is issued (`issueLink`), the one step the
  // first run and a rerun after a lost link both take.
  // The role's permissions; the account already holds the role.
  const result = await seedSuperAdmin(adapter, {
    email: details.email,
    name: details.name,
    password: details.password,
    silent: true,
    assignRole: false,
  });
  if (!result.success) {
    throw NextlyError.internal({
      logContext: {
        reason: "first-admin-create-failed",
        detail: result.errorMessages?.[0],
      },
    });
  }
  return "created";
}

/** What the command reads from outside: its environment and its terminal. */
export interface CreateAdminIo {
  env: Record<string, string | undefined>;
  /**
   * The database the run uses, as its first line names it: read before
   * anything connects.
   */
  database(): Readonly<DatabaseTarget>;
  /** The URL the database is reached by, which the local owner rule reads too. */
  databaseUrl: string | undefined;
  /** Whether a person can be asked: `canPrompt`'s answer. */
  interactive: boolean;
  /**
   * Ask for a value that is not echoed; `null` for no answer. A cancel
   * (Ctrl+C) ends the run with exit 130 rather than returning.
   */
  askSecret(message: string): Promise<string | null>;
  /**
   * Ask for a value; `null` for no answer. A cancel (Ctrl+C) ends the run
   * with exit 130 rather than returning.
   */
  ask(message: string): Promise<string | null>;
  /**
   * Where the site's usage-data switch starts for the first administrator
   * made here: off where a person said no for the installer run that made
   * the project or for this machine, on otherwise.
   */
  usageDataStart(): Promise<boolean>;
  /**
   * Connect to the install's database: its steps, and how to let it go.
   * `readOnly` opens it as a dry run does, and a database that is not there
   * comes back as `missing` instead of being made.
   */
  connect(
    readOnly?: boolean
  ): Promise<
    { setup: FirstAdminSetup; close(): Promise<void> } | MissingDatabase
  >;
}

/** The flags the command takes. There is no password flag, by design. */
export interface CreateAdminOptions {
  email?: string;
  name?: string;
  /** `--dry-run`: run the checks and name what would be created, create nothing. */
  dryRun?: boolean;
  /**
   * `--role`, of `nextly users create`, which makes only an administrator.
   * @experimental
   */
  role?: string;
}

/** How a spelling of the command reads its flags. */
export interface CreateAdminSpelling {
  /** Whether `--role` is the spelling's to give: `nextly users create` requires `--role admin`. */
  takesRole: boolean;
}

/** The one role `nextly users create` makes. */
const ADMIN_ROLE = "admin";

const EmailSchema = z.string().trim().email();

/** A value from its flag, or from the person when one can be asked. */
async function valueOf(
  given: string | undefined,
  label: string,
  io: CreateAdminIo
): Promise<string | null> {
  if (given?.trim()) return given.trim();
  if (!io.interactive) return null;
  return (await io.ask(label))?.trim() || null;
}

/**
 * The password from the environment, or from two matching answers at a
 * prompt. `null` when neither can give one (no variable, and no terminal or
 * no answer at it): the account is then made with none, and a one-time
 * sign-in link is printed. `undefined` when the answers differ.
 */
export async function readAdminPassword(
  io: CreateAdminIo
): Promise<string | null | undefined> {
  const fromEnv = io.env[ADMIN_PASSWORD_ENV];
  if (fromEnv) return fromEnv;
  if (!io.interactive) return null;
  const first = await io.askSecret(
    "Password (leave empty for a one-time sign-in link)"
  );
  if (!first) return null;
  const again = await io.askSecret("Password again");
  return again === first ? first : undefined;
}

/** What each refused outcome ends the command with. */
const REFUSALS: Record<
  Exclude<FirstAdminOutcome, "created">,
  () => CliError
> = {
  "administrator-exists": () => setupAlreadyComplete(CREATE_ADMIN_COMMAND),
  "email-in-use": adminEmailInUse,
  "setup-in-progress": () => setupInProgress(CREATE_ADMIN_COMMAND),
};

/** The details, or the reason they cannot be had, as the command's error. */
async function gatherDetails(
  options: CreateAdminOptions,
  io: CreateAdminIo
): Promise<FirstAdminDetails | { problem: CliError }> {
  const email = await valueOf(options.email, "Email", io);
  if (email === null || !EmailSchema.safeParse(email).success) {
    return { problem: adminEmailInvalid(email) };
  }
  // The part of the email before the `@` where no name is given: the
  // account needs one, and the admin's Users screen changes it.
  const name =
    (await valueOf(options.name, "Name (empty for the email's name)", io)) ??
    defaultNameFor(email);
  const password = await readAdminPassword(io);
  if (password === undefined) return { problem: adminPasswordsDiffer() };
  return { email, name, password, shareUsageData: await io.usageDataStart() };
}

/** The name an administrator is given when none is: the email's part before the `@`. */
function defaultNameFor(email: string): string {
  return email.trim().slice(0, email.trim().lastIndexOf("@"));
}

/**
 * Prints `error` in the error shape and answers the failing code, 1. The
 * command resolves to its exit code rather than exiting, so the shape is
 * printed here and the code is the caller's to set.
 */
function refuse(
  logger: CommandContext["logger"],
  error: CliError,
  code: 1 | 2 = 1
): number {
  printCliError(logger, error);
  return code;
}

/**
 * The refusal that stops the run before it asks or connects for anything:
 * `--role` other than `admin` where the spelling takes one, then settings
 * naming two different databases, then a database that is not on this
 * machine. Each ends the run with 2, something named to
 * fix. An address nobody set (`none`) is left to the connection's own error.
 */
function refusalBeforeConnecting(
  options: CreateAdminOptions,
  spelling: CreateAdminSpelling,
  io: CreateAdminIo
): CliError | undefined {
  if (spelling.takesRole && options.role?.trim().toLowerCase() !== ADMIN_ROLE) {
    return userRoleUnsupported(options.role);
  }
  // Settings naming two different databases are refused before anything is
  // asked: neither is the one the first administrator would be made on.
  const settings = runSettingsRefusal();
  if (settings !== undefined) return settings;
  const database = io.database();
  // On this machine exactly where the local owner rule holds a command to a
  // person (`heldOnThisMachine`): one rule, so a database the command makes a
  // first administrator on is one the rule then holds every command on. An
  // address nobody set is left to the connection's own error.
  if (
    database.kind !== "none" &&
    !heldOnThisMachine(database, io.databaseUrl)
  ) {
    return adminLiveDatabase(databaseText(database));
  }
  return undefined;
}

/**
 * Run the command; resolves to its exit code. Everything outside the
 * command comes through `io`, so it can be driven without a terminal.
 * `spelling` says which of the command's names ran: `nextly users create`
 * takes `--role`, its alias and `users:create-admin` imply it.
 */
export async function runCreateAdmin(
  options: CreateAdminOptions,
  context: CommandContext,
  io: CreateAdminIo,
  spelling: CreateAdminSpelling = { takesRole: false }
): Promise<number> {
  const { logger } = context;
  // First, before anything is asked or connected: what the command will not
  // do whatever the details, a dry run included, since nothing it previews
  // could ever happen.
  const before = refusalBeforeConnecting(options, spelling, io);
  if (before !== undefined) return refuse(logger, before, 2);
  const details = await gatherDetails(options, io);
  if ("problem" in details) {
    // A dry run names it as the real run's refusal, and exits 0.
    if (options.dryRun === true) {
      reportDryRun(logger, { changes: [], refusals: [details.problem.what] });
      return 0;
    }
    return refuse(logger, details.problem);
  }
  const dryRun = options.dryRun === true;
  const connection = await io.connect(dryRun);
  // A dry run whose database is not there names that as the refusal.
  if ("missing" in connection) {
    reportDryRun(logger, { changes: [], refusals: [connection.missing] });
    return 0;
  }
  try {
    return await createOnConnection(
      details,
      dryRun,
      connection.setup,
      logger,
      io.env
    );
  } finally {
    await connection.close();
  }
}

/**
 * The run once connected: the password judged, then the preview, or the
 * creation and what it ends with.
 */
async function createOnConnection(
  details: FirstAdminDetails,
  dryRun: boolean,
  setup: FirstAdminSetup,
  logger: CommandContext["logger"],
  env: Readonly<Record<string, string | undefined>>
): Promise<number> {
  // The connect loads the install's config, which publishes the configured
  // minimum the password rule judges against — so the check runs after it,
  // not before, or an install that raised its minimum would be judged by
  // the default.
  // Judged by the configured hasher the connect published, which hashes
  // the account: its reach in place of bcrypt's 72 bytes. No password is
  // nothing to judge: the person sets one from the link, judged there.
  const strength =
    details.password === null
      ? { ok: true as const }
      : validatePasswordStrength(details.password, appPasswordRule());
  if (dryRun) {
    reportDryRun(
      logger,
      strength.ok
        ? await previewFirstAdministrator(setup, details)
        : {
            changes: [],
            refusals: [adminPasswordTooWeak(strength.errors).what],
          }
    );
    return 0;
  }
  if (!strength.ok) {
    return refuse(logger, adminPasswordTooWeak(strength.errors));
  }
  const outcome = await createFirstAdministrator(setup, details);
  if (outcome === "created" || outcome === "administrator-exists") {
    if (details.password === null) {
      return linkForPendingAdmin(setup, details, outcome, logger, env);
    }
    if (outcome === "created") {
      logger.success(
        `Created the first administrator. Sign in as ${details.email}.`
      );
      logger.info(usageDataLine(details.shareUsageData));
      return 0;
    }
  }
  return refuse(logger, REFUSALS[outcome]());
}

/**
 * The sign-in link of an administrator made without a password: just made,
 * or made so by an earlier run whose link was lost, which this voids. Asked
 * only where no password was given, so a run with one never signs anyone in.
 * Any other account once an administrator exists is setup already complete.
 */
async function linkForPendingAdmin(
  setup: FirstAdminSetup,
  details: FirstAdminDetails,
  outcome: "created" | "administrator-exists",
  logger: CommandContext["logger"],
  env: Readonly<Record<string, string | undefined>>
): Promise<number> {
  const pending = await setup.pendingFirstAdmin(details.email);
  if (pending !== null) {
    printSignInLink(
      logger,
      details,
      await setup.issueLink(pending),
      env,
      outcome === "created"
    );
    return 0;
  }
  if (outcome === "created") {
    // Just made with no password, yet not found as one still to choose it:
    // a link cannot be issued, and the operator needs to know.
    throw NextlyError.internal({
      logContext: { reason: "first-admin-created-without-pending-state" },
    });
  }
  return refuse(logger, REFUSALS[outcome]());
}

/**
 * Prints the link: what it is and how long it lasts through the logger, and
 * the link itself on standard output, once, as the command's result, whatever
 * `--quiet` says, so an agent or a script running the command can hand it on.
 * The usage-data line follows the line saying the account was made, only
 * when this run made it: a new link for an earlier run's account stored
 * nothing.
 */
function printSignInLink(
  logger: CommandContext["logger"],
  details: FirstAdminDetails,
  link: FirstAdminLinkToken,
  env: Readonly<Record<string, string | undefined>>,
  created: boolean
): void {
  const { email } = details;
  logger.success(
    created
      ? `Created the first administrator, ${email}, with no password yet.`
      : `${email} has no password yet: here is a new sign-in link. The one printed before no longer works.`
  );
  if (created) logger.info(usageDataLine(details.shareUsageData));
  const url = firstAdminLinkUrl(link.token, env);
  // With no address configured the link is a path: say where to open it
  // rather than guess the address the site is served on.
  const where = url.startsWith("/")
    ? "open this path on the address the site is served on, the one `next dev` or your host shows,"
    : "open this link";
  logger.info(
    `Start the site, then ${where} before ${link.expiresAt.toISOString()} to set the password, then sign in with it. It works once.`
  );
  console.log(url);
}

/**
 * Connect to the database the install's environment names, with the system
 * tables registered so the account services can resolve them.
 */
export async function connectToInstall(
  context: CommandContext,
  readOnly = false
): Promise<
  { setup: FirstAdminSetup; close(): Promise<void> } | MissingDatabase
> {
  const { logger } = context;
  // The config first, as every command that reads the database loads it: it
  // publishes the configured PostgreSQL schema the connection resolves in, so
  // an install in `cms` gets its administrator there, not in `public`.
  const loadConfigResult = await loadConfig({
    configPath: context.options.config,
    cwd: context.options.cwd,
  });
  // Publish the configured minimum before any password is judged: the rule
  // reads process state, and the CLI is the one place that judges a password
  // without the app's service registration having set it.
  setMinPasswordLength(
    loadConfigResult.config.auth?.minPasswordLength ??
      DEFAULT_MIN_PASSWORD_LENGTH
  );
  // And the configured hasher: the account services hash with the app's
  // digester, which without registered services would be core's bcrypt, and
  // an account the app's sign-in cannot verify.
  useLoadedPasswordHasher(loadConfigResult.config.auth?.passwordHasher);
  // The settings are the operator's own, so the error names the first one to fix, under the
  // code every command reports it with.
  const database = databaseEnvOrThrow();
  const dialectSetting = database.dialect;
  // A failure here already carries its code: `createCliAdapter` gives it one.
  // A dry run opens read-only, and a database that is not there is answered.
  const connection = {
    dialect: dialectSetting,
    databaseUrl: database.databaseUrl,
  };
  const opened = readOnly
    ? await openDryRunAdapter(connection)
    : await createCliAdapter(connection);
  if ("missing" in opened) return opened;
  const cli = opened;
  const adapter = cli as unknown as DrizzleAdapter;
  const { dialect } = adapter.getCapabilities();
  const registry = new SchemaRegistry(dialect);
  registry.registerStaticSchemas({
    ...getDialectTables(dialect),
    ...getFieldGroupRegistryAliases(dialect),
  });
  adapter.setTableResolver(registry);
  return {
    setup: firstAdminSetupFor(
      adapter,
      new MetaService(adapter, logger),
      process.env,
      logger
    ),
    close: () => cli.disconnect(),
  };
}

/** The terminal and environment the command runs with. */
function processIo(context: CommandContext): CreateAdminIo {
  return {
    env: process.env,
    // The CLI's one answer to whether anyone can be asked: `--non-interactive`
    // and `CI` say no even at a terminal.
    interactive: canPrompt(),
    // Ctrl+C at either prompt ends the run with exit 130 (`answered`).
    askSecret: async message => answered(await p.password({ message })),
    ask: async message => answered(await p.text({ message })),
    // Loaded when asked, with the usage-data package it reads this
    // machine's setting through.
    usageDataStart: async () =>
      (await import("../../domains/usage-data/headless")).headlessUsageStart({
        env: process.env,
      }),
    connect: readOnly => connectToInstall(context, readOnly),
    // The run's one answer, as its first line printed it. A command called
    // without the program's environment step (a test calling the action
    // directly) reads the same variables the same way, so no run goes unjudged.
    database: () =>
      runDatabaseTarget() ??
      databaseTarget({
        url: schemaDatabaseUrl(process.env)?.url,
        dialect: process.env.DB_DIALECT,
        env: process.env,
        folder: process.cwd(),
      }),
    // The URL the command connects with, as the run's line names it.
    databaseUrl: schemaDatabaseUrl(process.env)?.url,
  };
}

/**
 * The action of `nextly users:create-admin`, `nextly users create` and
 * `nextly users create-admin`, loaded when it runs, building its context with
 * the factory the program hands in. `spelling` says whether `--role` is the
 * spelling's to give.
 */
export function createAdminAction(
  createContext: (options: GlobalOptions) => CommandContext,
  spelling: CreateAdminSpelling = { takesRole: false }
): (options: CreateAdminOptions, cmd: Command) => Promise<void> {
  return async (options: CreateAdminOptions, cmd: Command) => {
    const context = createContext(cmd.optsWithGlobals());
    try {
      process.exitCode = await runCreateAdmin(
        options,
        context,
        processIo(context),
        spelling
      );
    } catch (error) {
      failWithError(context.logger, error);
    }
  };
}
