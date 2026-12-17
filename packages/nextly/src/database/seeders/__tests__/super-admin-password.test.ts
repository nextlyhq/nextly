/**
 * `seedSuperAdmin` still requires a password wherever it may create the account itself, which is
 * whenever it gives the role (the default), and refuses before it reads anything. With
 * `assignRole: false` it only ensures the role's permissions for an account the caller made, which
 * may have no password yet; that path is covered against a database in
 * `cli/commands/__tests__/users-create-headless.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { seedSuperAdmin } from "../super-admin";

describe("seedSuperAdmin's password", () => {
  it("is required where the seeder gives the role, before anything is read", async () => {
    const getDrizzle = vi.fn();
    const refused = seedSuperAdmin(
      { getDrizzle, dialect: "sqlite" },
      // The type requires it; a JavaScript caller can still leave it out.
      { email: "ada@example.com" } as Parameters<typeof seedSuperAdmin>[1]
    );
    await expect(refused).rejects.toSatisfy(
      error => NextlyError.is(error) && error.code === "VALIDATION_ERROR"
    );
    expect(getDrizzle).not.toHaveBeenCalled();
  });
});
