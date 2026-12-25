/**
 * Reading a system resource as an API key or a signed-in user, through
 * `canReadSystemResource`.
 *
 * The properties that separate the reader from a plausible broken one:
 *
 * - a key is judged on the permission rows it carries, by action and
 *   resource, whatever slug a row is stored under;
 * - each lookup of a user that fails counts as holding nothing of its kind and
 *   refuses only what it would have given: a failed role lookup keeps the
 *   grants that were read, a failed grant lookup keeps a super-admin's role,
 *   and the read is refused rather than failed;
 * - a `manage-` permission does not count as the read, as it never has here;
 * - the answer is the one decision's, asked about the resource;
 * - a visitor is judged by the Public role's grants for media and never reads
 *   a user, whatever Public holds.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  hasSpy,
  roleSlugsSpy,
  grantsSpy,
  publicGrantsSpy,
  decidePermissionSpy,
} = vi.hoisted(() => ({
  hasSpy: vi.fn(),
  roleSlugsSpy: vi.fn(),
  grantsSpy: vi.fn(),
  publicGrantsSpy: vi.fn(),
  decidePermissionSpy: vi.fn(),
}));

vi.mock("../../di/container", () => ({
  container: { has: hasSpy, get: () => ({}) },
}));

// The two lookups a signed-in user is resolved from, so each case names what
// each one answers, or that it fails, and the Public role's grants a visitor
// holds.
vi.mock("../../services/lib/permissions", async importOriginal => ({
  ...(await importOriginal<typeof import("../../services/lib/permissions")>()),
  listRoleSlugsForUser: roleSlugsSpy,
  listEffectiveGrants: grantsSpy,
  listPublicGrants: publicGrantsSpy,
}));

// The one decision, observed rather than replaced: every call is recorded and
// answered by the real decision.
vi.mock("../access/decide", async importOriginal => {
  const real = await importOriginal<typeof import("../access/decide")>();
  decidePermissionSpy.mockImplementation(real.decidePermission);
  return { ...real, decidePermission: decidePermissionSpy };
});

import { recordingDeviations } from "../access/deviations";
import { apiKeyScope, apiKeyScopeFrom } from "../authenticated-scope";
import { canReadSystemResource } from "../resource-readable";

/** A grant of `action` on `resource`, under its stored slug. */
const grant = (action: string, resource: string) => ({
  slug: `${action}-${resource}`,
  action,
  resource,
});

beforeEach(() => {
  vi.clearAllMocks();
  hasSpy.mockReturnValue(true);
  roleSlugsSpy.mockResolvedValue(["editor"]);
  grantsSpy.mockResolvedValue([]);
  publicGrantsSpy.mockResolvedValue([]);
});

describe("canReadSystemResource — API keys", () => {
  it("admits a key whose grant for the read is stored under a slug of its own", async () => {
    const scope = apiKeyScope([
      { slug: "view-users", action: "read", resource: "users" },
    ]);

    await expect(
      canReadSystemResource("users", "owner-1", scope)
    ).resolves.toBe(true);
  });

  it("refuses a key that holds another permission", async () => {
    const scope = apiKeyScope([
      { slug: "read-users", action: "export", resource: "reports" },
    ]);

    await expect(
      canReadSystemResource("users", "owner-1", scope)
    ).resolves.toBe(false);
  });

  it("admits a key holding the read", async () => {
    // The control: the same key with the slug the read is stored under.
    const scope = apiKeyScope([grant("read", "users")]);

    await expect(
      canReadSystemResource("users", "owner-1", scope)
    ).resolves.toBe(true);
  });

  it("counts a key's retired manage permission for nothing", async () => {
    const scope = apiKeyScope([grant("manage", "media")]);

    await expect(
      canReadSystemResource("media", "owner-1", scope)
    ).resolves.toBe(false);
    // The control: the plain permission is the read.
    await expect(
      canReadSystemResource(
        "media",
        "owner-1",
        apiKeyScope([grant("read", "media")])
      )
    ).resolves.toBe(true);
  });

  it("refuses a scope that names the read and carries no rows", async () => {
    await expect(
      canReadSystemResource(
        "media",
        "owner-1",
        apiKeyScopeFrom({ permissions: ["read-media"] })
      )
    ).resolves.toBe(false);
  });
});

describe("canReadSystemResource — the decision", () => {
  it("asks the one decision about the resource for a key's read", async () => {
    // A read no deviation keeps today's answer for, so its answer is the
    // decision's own: the decision must have been asked, about this resource.
    const scope = apiKeyScope([grant("read", "users")]);

    await expect(
      canReadSystemResource("users", "owner-1", scope)
    ).resolves.toBe(true);
    expect(decidePermissionSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "key" }),
      "read",
      "users"
    );
  });

  it("counts a retired manage permission on the resource for nothing, as the decision does", async () => {
    // The retired `manage-media` is no read of media, so the reader refuses
    // as the decision does, and nothing deviates.
    grantsSpy.mockResolvedValue([grant("manage", "media")]);

    const { result, deviations } = await recordingDeviations(() =>
      canReadSystemResource("media", "u1", undefined)
    );

    expect(result).toBe(false);
    expect(deviations).toEqual([]);
  });

  it("counts the plain read permission on the resource", async () => {
    // The control: the same caller holding `read-media` reads it.
    grantsSpy.mockResolvedValue([grant("read", "media")]);

    await expect(canReadSystemResource("media", "u1", undefined)).resolves.toBe(
      true
    );
  });
});

describe("canReadSystemResource — signed-in users", () => {
  it("admits a user whose grants hold the read", async () => {
    // The control: both lookups answer, and the grant decides.
    grantsSpy.mockResolvedValue([grant("read", "media")]);

    await expect(canReadSystemResource("media", "u1", undefined)).resolves.toBe(
      true
    );
  });

  it("keeps the grants that were read when the role lookup fails", async () => {
    roleSlugsSpy.mockRejectedValue(new Error("roles unreadable"));
    grantsSpy.mockResolvedValue([grant("read", "media")]);

    await expect(canReadSystemResource("media", "u1", undefined)).resolves.toBe(
      true
    );
  });

  it("admits a super-admin whose grants cannot be read, as no grant is needed", async () => {
    roleSlugsSpy.mockResolvedValue(["super-admin"]);
    grantsSpy.mockRejectedValue(new Error("grants unreadable"));

    await expect(canReadSystemResource("users", "u1", undefined)).resolves.toBe(
      true
    );
  });

  it("refuses a user who is no super-admin when their grants cannot be read", async () => {
    // The control: a failed grant lookup gives nothing but a super-admin pass.
    grantsSpy.mockRejectedValue(new Error("grants unreadable"));

    await expect(canReadSystemResource("users", "u1", undefined)).resolves.toBe(
      false
    );
  });

  it("refuses, rather than fails, when every lookup fails", async () => {
    roleSlugsSpy.mockRejectedValue(new Error("database busy"));
    grantsSpy.mockRejectedValue(new Error("database busy"));

    await expect(canReadSystemResource("media", "u1", undefined)).resolves.toBe(
      false
    );
  });

  it("refuses a user without the service, and looks nothing up to say so", async () => {
    // Without the access-control service a signed-in user is refused whatever
    // they hold, so resolving their roles and grants would only cost reads.
    hasSpy.mockReturnValue(false);

    await expect(canReadSystemResource("media", "u1", undefined)).resolves.toBe(
      false
    );
    expect(roleSlugsSpy).not.toHaveBeenCalled();
    expect(grantsSpy).not.toHaveBeenCalled();
  });
});

describe("canReadSystemResource — visitors", () => {
  // Public holds both reads, as a role screen could grant them.
  const publicHoldsBoth = () =>
    publicGrantsSpy.mockResolvedValue([
      grant("read", "media"),
      grant("read", "users"),
    ]);

  it("never reads a user, whatever the Public role holds", async () => {
    // A user row carries a person's address, so a visitor is refused it even
    // where Public was granted `read-users`; the decision, reading Public's
    // grants, would allow it, and the difference is named.
    publicHoldsBoth();

    const { result, deviations } = await recordingDeviations(() =>
      canReadSystemResource("users", undefined, undefined)
    );
    expect(result).toBe(false);
    expect(deviations).toEqual(["visitor-keeps-media"]);
  });

  it("reads media by the Public role's grant", async () => {
    // The control: the same Public role reads media, so the refusal above is
    // the resource's, not a Public role that went unread.
    publicHoldsBoth();
    await expect(
      canReadSystemResource("media", undefined, undefined)
    ).resolves.toBe(true);

    publicGrantsSpy.mockResolvedValue([]);
    await expect(
      canReadSystemResource("media", undefined, undefined)
    ).resolves.toBe(false);
  });
});
