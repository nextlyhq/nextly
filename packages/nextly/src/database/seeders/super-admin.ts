import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { loadDialectTables } from "@nextly/database/dialect-tables";
import { NextlyError } from "@nextly/errors";
import { ServiceContainer } from "@nextly/services/index";

import type { SeederResult } from "./permissions";
import { seederLog } from "./seeder-log";

/**
 * Type for adapters that support getDrizzle() method
 */
type AdapterWithDrizzle = {
  getDrizzle(relations?: unknown): unknown;
  dialect: string;
};

/** What every call of {@link seedSuperAdmin} names. */
interface SeedSuperAdminCommon {
  email: string;
  name?: string;
  silent?: boolean;
}

/**
 * The seeder's options: with the Super Admin role given by the seeder itself
 * (the default), a password is required, since the seeder may create the
 * account; with `assignRole: false`, as setup and `nextly users create` call it
 * once the account exists and already holds the role, only the role's
 * permissions are ensured, and the account may have no password yet, as one
 * made to set its own from a one-time sign-in link has none.
 */
type SeedSuperAdminOptions =
  | (SeedSuperAdminCommon & {
      password: string;
      /**
       * Whether the seeder gives the account the Super Admin role itself. True
       * by default. False for setup, whose account already holds it through the
       * first-administrator grant its creation made, and which only needs the
       * role's permissions ensured here.
       */
      assignRole?: true;
    })
  | (SeedSuperAdminCommon & { password?: string | null; assignRole: false });

// Seed a super admin user with a role that has all permissions.
// No fallback credentials are shipped: the caller MUST supply an email and
// password. Every real caller already does (the /admin/setup wizard via
// deps-bridge, and the playground dev seed). These two parameters used to
// fall back to hardcoded values; requiring them instead means weak,
// well-known credentials can never be used by accident.
export async function seedSuperAdmin(
  adapter: DrizzleAdapter | AdapterWithDrizzle,
  // `options` is optional so that omitting it (the old JS `seedSuperAdmin(adapter)`
  // form) is handled at runtime with a proper VALIDATION_ERROR rather than a raw
  // TypeError. `email`/`password` stay required inside the object, so any caller
  // that does pass options is still compile-time forced to supply both.
  options?: SeedSuperAdminOptions
): Promise<SeederResult> {
  // `name` keeps a harmless display default; credentials never do.
  // `options || {}` guards the runtime case where a JS caller omits the
  // argument entirely (the old `seedSuperAdmin(adapter)` form): it routes
  // through the validation guard below so the caller gets the documented
  // VALIDATION_ERROR, not a raw "destructure undefined" TypeError.
  const {
    email,
    password,
    name = "Super Admin",
    silent = false,
    assignRole = true,
  } = options || {};

  // Fail closed: require real credentials rather than falling back to a
  // hardcoded default that would be a security hole if it ever shipped. A
  // password only where the seeder may create the account: an account the
  // caller already made, and gave the role, is never created here.
  if (!email || (assignRole && !password)) {
    throw new NextlyError({
      code: "VALIDATION_ERROR",
      statusCode: 400,
      publicMessage: "Cannot create the super admin account.",
      logMessage:
        "seedSuperAdmin() requires both `email` and `password`. There are " +
        "no default credentials. Pass them explicitly, or create the first " +
        "admin through the /admin/setup wizard.",
    });
  }

  const { log, errorLog } = seederLog(silent);

  log(" Starting super admin seeding...\n");

  // Verify adapter has getDrizzle() support
  if (typeof (adapter as AdapterWithDrizzle).getDrizzle !== "function") {
    throw new Error(
      `Seeding not supported for adapter. Adapter must have getDrizzle() method.`
    );
  }

  // A seeder can be handed an adapter built directly from an adapter package
  // rather than by createAdapter, which is where a dialect's tables are
  // otherwise loaded, so it loads the adapter's dialect before reading tables.
  const drizzleAdapter = adapter as DrizzleAdapter;
  await loadDialectTables(drizzleAdapter.getCapabilities().dialect);
  const container = new ServiceContainer(drizzleAdapter);

  const roleService = container.roles;
  const permissionService = container.permissions;
  const rolePermissionService = container.rolePermissions;
  const userRoleService = container.userRoles;
  const userService = container.users;

  let created = 0;
  let skipped = 0;
  let errors = 0;
  const errorMessages: string[] = [];

  try {
    // Step 1: Check if super admin user already exists
    log(" Checking for existing super admin user...");
    const existingUser = await userService.findByEmail(email);

    let userId: string;

    if (existingUser) {
      log(`  User already exists: ${email}`);
      userId = String(existingUser.id);
      skipped++;
    } else if (!password) {
      // Without a password the caller said the account exists already; a
      // missing one is not made here without the credential it would need.
      // The code's own status, from its one mapping.
      throw new NextlyError({
        code: "VALIDATION_ERROR",
        publicMessage: "Cannot create the super admin account.",
        logMessage:
          "seedSuperAdmin() was given no password for an account that does " +
          "not exist. Create the account first, or pass a password.",
      });
    } else {
      // Create super admin user using createLocalUser.
      // PR 4 (unified-error-system): createLocalUser returns the
      // created user directly and throws NextlyError on failure. Any
      // throw here is caught by the outer try/catch which converts it
      // into a SeederResult.
      log(`  Creating super admin user: ${email}`);

      // Pass plain password - createLocalUser will hash it correctly
      const newUser = await userService.createLocalUser({
        email,
        name,
        password: password, // Will be hashed by createLocalUser
        isActive: true,
        // The operator running the seeder chose this address and password, so
        // the account is vouched for in the same sense as an admin-created
        // one. The explicit verification below then makes it usable at once.
        emailVerification: "admin-vouched",
      });

      userId = String(newUser.id);
      created++;

      // Auto-verify the super admin's email so they can log in immediately
      await userService
        .updateUser(userId, { emailVerified: new Date() })
        .catch(() => {});
    }

    // Step 2: Get all permissions first (needed for role creation).
    // PR 4 (unified-error-system): listPermissions returns
    // `{ data, meta }` directly and throws on failure.
    log("\n Fetching all permissions...");
    const allPermissionsResult = await permissionService.listPermissions({
      limit: 1000,
    });

    const allPermissions = allPermissionsResult.data;
    log(`  Found ${allPermissions.length} permissions`);

    // Step 3: Check if "Super Admin" role exists
    log("\nChecking for Super Admin role...");
    const existingRole = await roleService.getRoleByName("Super Admin");

    let roleId: string;
    let roleAlreadyExists = false;

    if (existingRole) {
      log("   Super Admin role already exists");
      roleId = String(existingRole.id);
      roleAlreadyExists = true;
      skipped++;
    } else {
      // Create Super Admin role with all permissions
      log("  Creating Super Admin role with all permissions");
      const allPermissionIds = allPermissions.map((p: { id: unknown }) =>
        String(p.id)
      );

      // PR 4 (unified-error-system): createRole returns the role
      // directly and throws NextlyError on failure. Throws are caught
      // by the outer try/catch.
      const newRole = await roleService.createRole({
        name: "Super Admin",
        slug: "super-admin",
        description: "Has all permissions in the system",
        permissionIds: allPermissionIds,
        isSystem: true,
        level: 100, // Highest level
      });

      roleId = String(newRole.id);
      created++;
      created += allPermissionIds.length; // Count permission assignments
    }

    // Step 4: If role already existed, ensure it has all permissions
    if (roleAlreadyExists) {
      log("\n Ensuring Super Admin role has all permissions...");
      let assignedCount = 0;
      // Only the grants the role did not hold yet are created: a seed run
      // again over a role holding them all creates nothing.
      let addedCount = 0;

      for (const permission of allPermissions) {
        try {
          const added = await rolePermissionService.addPermissionToRole(
            roleId,
            {
              action: permission.action,
              resource: permission.resource,
              name: permission.name,
            }
          );
          assignedCount++;
          if (added) addedCount++;
        } catch (error) {
          // Permission might already be assigned, which is fine
          const errorMsg =
            error instanceof Error ? error.message : String(error);
          if (!errorMsg.includes("already") && !errorMsg.includes("exists")) {
            errorLog(
              `Failed to assign permission ${permission.action}:${permission.resource}: ${errorMsg}`
            );
          }
        }
      }

      log(`Ensured ${assignedCount} permissions are assigned`);
      created += addedCount;
    }

    // Step 5: Assign Super Admin role to user, unless the caller leaves that
    // to the first-administrator grant.
    if (!assignRole) {
      return {
        success: true,
        created,
        skipped,
        errors,
        total: created + skipped + errors,
        errorMessages,
      };
    }
    log("\n Assigning Super Admin role to user...");
    const userRoleResult = await userRoleService.assignRoleToUser(
      userId,
      roleId
    );

    if (userRoleResult.success) {
      if (userRoleResult.statusCode === 201) {
        log("Role assigned to user");
        created++;
      } else if (userRoleResult.statusCode === 409) {
        log("User already has this role");
        skipped++;
      }
    } else if (userRoleResult.statusCode === 409) {
      // Treat 409 as success (already exists)
      log("User already has this role");
      skipped++;
    } else {
      // Only treat as error if it's not a 409
      const errorMsg = `Failed to assign role to user: ${userRoleResult.message}`;
      errorLog(` ${errorMsg}`);
      errorMessages.push(errorMsg);
      errors++;
    }

    log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    log("Super Admin Seeding Summary:");
    log(`  Created: ${created}`);
    log(`   Skipped: ${skipped}`);
    log(` Errors: ${errors}`);
    log(` Total: ${created + skipped + errors}`);
    log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

    if (errors === 0) {
      log("Super admin seeding completed successfully!");
      log(`\nLogin credentials:`);
      log(`Email: ${email}`);
      log(`Password: ${password}`);
      log(`\n IMPORTANT: Change the password after first login!\n`);
    } else {
      errorLog("Some operations failed during super admin seeding.");
    }

    return {
      success: errors === 0,
      created,
      skipped,
      errors,
      total: created + skipped + errors,
      errorMessages: errorMessages.length > 0 ? errorMessages : undefined,
    };
  } catch (error) {
    const errorMsg = `Unexpected error during super admin seeding: ${error instanceof Error ? error.message : String(error)}`;
    errorLog(`\n${errorMsg}`);
    errorMessages.push(errorMsg);
    errors++;

    return {
      success: false,
      created,
      skipped,
      errors,
      total: created + skipped + errors,
      errorMessages,
    };
  }
}
