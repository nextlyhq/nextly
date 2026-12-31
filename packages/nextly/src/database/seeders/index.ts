import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { failureCode } from "../../domains/audit/failure-code";
import {
  finishSystemRun,
  openSystemRun,
  runInSystemRun,
  systemRunTargetFor,
} from "../../domains/audit/system-run";
import { loadDialectTables } from "../dialect-tables";

import { seedPermissions, type SeederResult } from "./permissions";
import { seederLog } from "./seeder-log";
import { seedSuperAdmin } from "./super-admin";

/**
 * Type for adapters that support getDrizzle() method
 */
type AdapterWithDrizzle = {
  getDrizzle(): unknown;
  dialect: string;
};

export type { SeederResult };
export { seedPermissions, seedSuperAdmin };

// Sample content, one load at a time for the whole site: a project's own
// sample-content route hands its load to these, which claim, load and record.
export {
  declineSampleContent,
  readSampleContent,
  recordSampleContent,
  SAMPLE_REFUSAL_MESSAGE,
  sampleContentPost,
  startSampleContent,
  type SampleContentState,
  type SampleContentStore,
  type SampleDecline,
  type SampleRecord,
  type SampleRefusal,
  type SampleStart,
} from "./sample-content";

/** What {@link seedAll} is told. */
export interface SeedAllOptions {
  silent?: boolean;
  /** Super admin email (required unless skipSuperAdmin is true; no default) */
  superAdminEmail?: string;
  /** Super admin password (required unless skipSuperAdmin is true; no default) */
  superAdminPassword?: string;
  /** Super admin name (default: Super Admin) */
  superAdminName?: string;
  /** Skip super admin seeding (default: false) */
  skipSuperAdmin?: boolean;
}

/**
 * Run the system bootstrap seeders: permissions and (optionally) the
 * discovers or runs a user-provided `nextly.seed.ts` — that path is
 * now Payload-style: the project ships its own seed function under
 * `src/endpoints/seed/index.ts` and an auth-gated POST route at
 * `src/app/admin/api/seed/route.ts` invokes it. End users trigger
 * the seed via the admin UI, not via boot-time magic. See
 * tasks/nextly-dev-tasks/24-payload-alignment-and-fixes.md phase 3.
 *
 * @param adapter - Database adapter instance
 * @param options - Optional configuration
 * @returns Combined SeederResult
 */
export async function seedAll(
  adapter: DrizzleAdapter | AdapterWithDrizzle,
  options?: SeedAllOptions
): Promise<SeederResult> {
  // One seed run: one row for the whole of it, with what it created, and
  // none when it created nothing, as on every start after the first. An
  // adapter that cannot hold a transaction cannot hold the row either, and
  // seeds unrecorded.
  const target = systemRunTargetFor(adapter);
  if (target === undefined) return seedAllUnrecorded(adapter, options);
  // Its dialect's tables loaded before the run opens: an adapter built
  // directly from an adapter package, rather than by createAdapter, has none
  // loaded yet, and the run's marker is written through them.
  await loadDialectTables(target.adapter.getCapabilities().dialect);
  const run = await openSystemRun(
    {
      // Its own kind, apart from sample content: it loads none, and its row
      // reads as the site's setup rather than as content loaded.
      kind: "site-setup",
      title: "Permissions and first account",
      actor: { kind: "system" },
    },
    target
  );
  let result: SeederResult;
  try {
    result = await runInSystemRun(run, () =>
      seedAllUnrecorded(adapter, options)
    );
  } catch (error) {
    await finishSystemRun(run, "failed", {
      facts: { failedReason: failureCode(error) },
    });
    throw error;
  }
  run.count("created", "permissions-and-roles", result.created);
  await finishSystemRun(run, result.success ? "finished" : "failed", {
    record: "if-changed",
    ...(result.success ? {} : { facts: { failedReason: "seed-errors" } }),
  });
  return result;
}

async function seedAllUnrecorded(
  adapter: DrizzleAdapter | AdapterWithDrizzle,
  options?: SeedAllOptions
): Promise<SeederResult> {
  const {
    silent = false,
    superAdminEmail,
    superAdminPassword,
    superAdminName,
    skipSuperAdmin = false,
  } = options || {};

  const { log, errorLog } = seederLog(silent);

  log("\nRunning system bootstrap seeders...\n");

  let totalCreated = 0;
  let totalSkipped = 0;
  let totalErrors = 0;
  const allErrorMessages: string[] = [];

  // Step 1: Seed permissions (always, idempotent).
  const permissionsResult = await seedPermissions(adapter, { silent });
  totalCreated += permissionsResult.created;
  totalSkipped += permissionsResult.skipped;
  totalErrors += permissionsResult.errors;
  if (permissionsResult.errorMessages) {
    allErrorMessages.push(...permissionsResult.errorMessages);
  }

  // Step 2: Seed super admin only when explicitly enabled. The setup
  // wizard creates the first admin via /admin/api/auth/setup; this
  // path is reserved for `migrate:fresh` and other resets.
  if (!skipSuperAdmin) {
    // No default credentials are shipped. When a caller opts into super-admin
    // seeding it must provide both an email and a password; otherwise we fail
    if (!superAdminEmail || !superAdminPassword) {
      const msg =
        "seedAll: superAdminEmail and superAdminPassword are required when " +
        "skipSuperAdmin is false. Pass both, set skipSuperAdmin: true, or " +
        "create the first admin via the /admin/setup wizard.";
      errorLog(`\n${msg}\n`);
      allErrorMessages.push(msg);
      totalErrors++;
    } else if (permissionsResult.success) {
      const superAdminResult = await seedSuperAdmin(adapter, {
        email: superAdminEmail,
        password: superAdminPassword,
        name: superAdminName,
        silent,
      });
      totalCreated += superAdminResult.created;
      totalSkipped += superAdminResult.skipped;
      totalErrors += superAdminResult.errors;
      if (superAdminResult.errorMessages) {
        allErrorMessages.push(...superAdminResult.errorMessages);
      }
    } else {
      errorLog(
        "\nSkipping super admin seeding due to permission seeding failures.\n"
      );
    }
  } else {
    log("\nSuper admin seeding skipped (skipSuperAdmin: true)\n");
  }

  // Combine results
  const combinedResult: SeederResult = {
    success: totalErrors === 0,
    created: totalCreated,
    skipped: totalSkipped,
    errors: totalErrors,
    total: totalCreated + totalSkipped + totalErrors,
    errorMessages: allErrorMessages.length > 0 ? allErrorMessages : undefined,
  };

  if (combinedResult.success) {
    log("\nSystem bootstrap seeders completed.\n");
  } else {
    errorLog("\nSome seeders failed. Please check the errors above.\n");
  }

  return combinedResult;
}
