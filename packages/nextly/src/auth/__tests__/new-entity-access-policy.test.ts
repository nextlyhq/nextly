/**
 * Who ends up able to READ a collection they create.
 *
 * Each case is a caller an earlier revision of this policy was wrong about: a
 * route to the grant it did not know existed, and a grant spelling it accepted
 * that names nothing anyone could create.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listRoleSlugsForUser } = vi.hoisted(() => ({
  listRoleSlugsForUser: vi.fn<(userId: string) => Promise<string[]>>(),
}));

vi.mock("../../services/lib/permissions", () => ({ listRoleSlugsForUser }));

import { isCreatableCollectionSlug } from "../../domains/collections/creatable-slug";
import {
  NEW_COLLECTION_PROBE_SLUG,
  NEW_ENTITY_PERMISSION_ROLE,
  rolesThatWouldReadNewCollection,
  wouldReadOwnNewCollection,
  type NewEntityAccessCaller,
} from "../new-entity-access-policy";
import { presetsGrantingReadOf } from "../role-presets";

import { grantsNamed } from "./helpers/grants-named";

const session = (): NewEntityAccessCaller => ({
  userId: "user-1",
  isApiKey: false,
  grants: [],
});

const key = (slugs: string[]): NewEntityAccessCaller => ({
  userId: "owner-1",
  isApiKey: true,
  grants: grantsNamed(slugs),
});

beforeEach(() => {
  vi.clearAllMocks();
  listRoleSlugsForUser.mockResolvedValue([]);
});

describe("the roles a new collection's read grant reaches", () => {
  it("names the role seeded at creation, and no preset until one is opened", () => {
    // `assignNewPermissionsToSuperAdmin` runs as the collection is created.
    // `seedRolePresets` re-resolves each preset at every boot, but a new
    // collection reaches a preset only once it is opened to it by name, so no
    // preset picks one up on its own: an admin who is not a super-admin does
    // not read what they made until it is opened to Admin.
    expect(rolesThatWouldReadNewCollection()).toEqual([
      NEW_ENTITY_PERMISSION_ROLE,
    ]);
  });

  it("names a preset once the collection is opened to it, by that preset's own rule", () => {
    // Each preset opened to it reads it; opening it to a preset is not enough
    // where the preset's own rule would not grant the read, and none does not.
    expect(
      presetsGrantingReadOf(NEW_COLLECTION_PROBE_SLUG, ["viewer", "author"])
    ).toEqual(["author", "viewer"]);
    expect(presetsGrantingReadOf(NEW_COLLECTION_PROBE_SLUG)).toEqual([]);
  });

  it("asks the presets about a name a collection could be created under", () => {
    // The probe stands for a collection nobody has named yet, so it has to be
    // a name somebody could actually choose. A reserved one would ask the
    // presets a question no real caller can pose.
    expect(isCreatableCollectionSlug(NEW_COLLECTION_PROBE_SLUG)).toBe(true);
  });

  it("answers the same for every creatable slug, which is what lets one stand for all", () => {
    // The assumption the probe rests on, pinned rather than asserted in prose:
    // the presets are blind to WHICH creatable collection they are shown. A
    // preset that started discriminating by slug would fail here instead of
    // silently making the single probe the wrong question.
    const slugs = ["reports", "invoices", "team_updates", "b2"];
    for (const slug of slugs) {
      expect(isCreatableCollectionSlug(slug)).toBe(true);
    }

    const every = ["admin", "editor", "author", "viewer"];
    const answers = [...slugs, NEW_COLLECTION_PROBE_SLUG].map(slug =>
      presetsGrantingReadOf(slug, every).join(",")
    );
    expect(new Set(answers).size).toBe(1);
  });
});

describe("a session caller", () => {
  it("is not eligible through a preset, which a new collection is not opened to", async () => {
    listRoleSlugsForUser.mockResolvedValue(["admin"]);

    expect(await wouldReadOwnNewCollection(session())).toBe(false);
  });

  it("is eligible through the role seeded at creation", async () => {
    listRoleSlugsForUser.mockResolvedValue([NEW_ENTITY_PERMISSION_ROLE]);

    expect(await wouldReadOwnNewCollection(session())).toBe(true);
  });

  it("is refused in a role no seeder grants a new collection to", async () => {
    // The must-differ half. Without it "eligible for everyone" satisfies both
    // cases above, and a custom role really does get nothing: the seeder names
    // one role and the presets are the framework's own four.
    listRoleSlugsForUser.mockResolvedValue(["support"]);

    expect(await wouldReadOwnNewCollection(session())).toBe(false);
  });
});

describe("an API key", () => {
  it("is refused when it holds another permission", async () => {
    expect(
      await wouldReadOwnNewCollection({
        ...key([]),
        grants: [
          { slug: "read-example", action: "export", resource: "reports" },
        ],
      })
    ).toBe(false);
  });

  it("is admitted on a read grant naming a collection it could create", async () => {
    expect(
      await wouldReadOwnNewCollection(key(["manage-settings", "read-reports"]))
    ).toBe(true);
  });

  it("is refused when its read grant names a system resource", async () => {
    // 🔴 `read-settings` passes any `read-` prefix test, and `canReadEntity`
    // admits a key on an EXACT `read-<slug>` match -- so this key finishes the
    // step only by creating a collection called `settings`, which is a system
    // resource and refused at creation. Offering the step hands it one it can
    // never complete.
    expect(
      await wouldReadOwnNewCollection(key(["manage-settings", "read-settings"]))
    ).toBe(false);
  });

  it("is refused on a name the one address rule reserves for a route", async () => {
    // `admin` is the admin route's segment. The Builder's create once accepted
    // it while configuration refused it; one rule judges every create now, and
    // it refuses the name, so a key whose grant reads only `admin` could never
    // create what it reads.
    expect(await wouldReadOwnNewCollection(key(["read-admin"]))).toBe(false);
  });

  it("is ADMITTED on a hyphenated name, which every create now accepts", async () => {
    // The Builder's create refused a hyphen while configuration accepted it.
    // The one rule accepts it on every road, naming the table from the
    // snake_case form, so the step a `read-team-updates` key is offered is one
    // it can finish.
    expect(await wouldReadOwnNewCollection(key(["read-team-updates"]))).toBe(
      true
    );
  });

  it("is refused when its read grant cannot be a slug at all", async () => {
    // A second reason to refuse, and not the system-resource one: an address
    // starts with a letter, so the create the reader is sent to would not
    // accept `2fast` however unreserved the name is.
    expect(await wouldReadOwnNewCollection(key(["read-2fast"]))).toBe(false);
  });

  it("is refused when its read grant names a SQL keyword", async () => {
    // 🔴 A third reason, reachable only through the validator the linked create
    // actually runs. `select` is not a system resource and is a legal slug
    // shape, so both a system-resource test and a shape test admit it -- and
    // `collectionNameSchema` refuses it. The step would send this key to a form
    // that will not take the one name its grant can read.
    expect(await wouldReadOwnNewCollection(key(["read-select"]))).toBe(false);
  });

  it("is refused on a name reserved for a system table", async () => {
    // `accounts` is a retired core table's name, reserved without being a
    // system resource and without being a SQL keyword. That makes it the case a
    // predicate stopping at `isReservedResourceSlug` cannot answer.
    expect(await wouldReadOwnNewCollection(key(["read-accounts"]))).toBe(false);
  });

  it("is refused when it holds no read grant at all", async () => {
    expect(await wouldReadOwnNewCollection(key(["manage-settings"]))).toBe(
      false
    );
  });

  it("is admitted, holding no read grant, when it carries its maker's super-admin authority", async () => {
    // Such a key reads every collection, one it creates included.
    const carrying = { ...key(["create-settings"]), keyHoldsSuperAdmin: true };
    expect(await wouldReadOwnNewCollection(carrying)).toBe(true);
    // The control: the same key without it holds no read grant.
    expect(await wouldReadOwnNewCollection(key(["create-settings"]))).toBe(
      false
    );
  });

  it("is judged on its stamped scope, never on its owner's roles", async () => {
    // A key is judged on the scope stamped into it when it was minted. Reading
    // its owner's roles would make a read-only key equivalent to the account
    // that issued it.
    listRoleSlugsForUser.mockResolvedValue(["admin"]);

    expect(await wouldReadOwnNewCollection(key(["read-settings"]))).toBe(false);
    expect(listRoleSlugsForUser).not.toHaveBeenCalled();
  });
});
