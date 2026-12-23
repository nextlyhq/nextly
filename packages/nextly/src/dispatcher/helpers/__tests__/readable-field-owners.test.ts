/**
 * Who a save's refused move into or out of a field group names (`fieldGroupUsersForMoves`): the
 * users the reader may read, by the same scoped read as the field group's own "used by" list, and
 * whether any were left out, so the refusal never names a collection or Single the reader's own
 * lists hide.
 *
 * And a field group's own move refused where a group or repeater holds its values
 * (`refuseHeldFieldGroupMoves`): decided by every field list, those hidden from the reader among
 * them, and named by the same scoped read.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

// The field lists, answered by each test.
const readFieldOwners = vi.hoisted(() => vi.fn());
vi.mock(
  "../../../domains/collections/services/collection-dependents",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../domains/collections/services/collection-dependents")
    >()),
    readFieldOwners,
  })
);

// Who is reading, and what their lists let them read. No reader unless a test sets one.
const readAuthenticatedUser = vi.hoisted(() => vi.fn());
vi.mock("../authenticated-user", async importOriginal => ({
  ...(await importOriginal<typeof import("../authenticated-user")>()),
  readAuthenticatedUser,
}));
const readableSlugsOfKind = vi.hoisted(() => vi.fn());
vi.mock(
  "../../../services/lib/readable-slug-allowlist",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../services/lib/readable-slug-allowlist")
    >()),
    readableSlugsOfKind,
  })
);

import { NextlyError } from "../../../errors";
import { fieldGroupUsersClause } from "../../../domains/field-groups/storage/field-group-users-clause";
import {
  fieldGroupUsersForMoves,
  refuseHeldFieldGroupMoves,
} from "../readable-field-owners";

const adapter = {} as DrizzleAdapter;
const SEO = { name: "seo", type: "component", component: "seo" };
const TITLE = { name: "title", type: "text" };
/** `title` moved into the field group `seo`, a move refused for the field group, naming its users. */
const INTO_SEO = {
  before: [TITLE, SEO],
  after: [SEO],
} as unknown as Parameters<typeof fieldGroupUsersForMoves>[2];
const MOVE = [{ from: ["title"], to: ["seo", "title"] }];

const placing = (slug: string) => [
  { name: "seo", type: "component", component: slug },
];
const OWNERS = [
  { entityType: "fieldGroup", entitySlug: "card", fields: placing("seo") },
  { entityType: "collection", entitySlug: "posts", fields: placing("seo") },
  { entityType: "collection", entitySlug: "pages", fields: placing("seo") },
  { entityType: "single", entitySlug: "home", fields: placing("seo") },
];

afterEach(() => {
  readFieldOwners.mockReset();
  readAuthenticatedUser.mockReset();
  readableSlugsOfKind.mockReset();
});

describe("fieldGroupUsersForMoves", () => {
  it("names only the users the reader may read, and says others were left out", async () => {
    readFieldOwners.mockResolvedValue(OWNERS);
    readAuthenticatedUser.mockReturnValue({ id: "u1", role: "editor" });
    // The reader may read no Single, and of the collections only "posts".
    readableSlugsOfKind.mockImplementation(
      async (_caller: unknown, kind: string) => ({
        slugs: kind === "collection" ? ["posts"] : [],
        reachable: true,
      })
    );

    const usersOf = await fieldGroupUsersForMoves(adapter, MOVE, INTO_SEO);
    const users = usersOf?.("seo");

    expect(users).toEqual({
      uses: [
        { entityType: "fieldGroup", entitySlug: "card", fieldPath: "seo" },
        { entityType: "collection", entitySlug: "posts", fieldPath: "seo" },
      ],
      complete: false,
    });
    expect(
      fieldGroupUsersClause(users?.uses ?? [], users?.complete ?? true)
    ).toBe(
      "It is used by the field group card, the collection posts, and others you may not read."
    );
  });

  it("names every user, with none left out, where nothing scopes the read", async () => {
    readFieldOwners.mockResolvedValue(OWNERS);

    const usersOf = await fieldGroupUsersForMoves(adapter, MOVE, INTO_SEO);

    expect(usersOf?.("seo")).toEqual({
      uses: [
        { entityType: "fieldGroup", entitySlug: "card", fieldPath: "seo" },
        { entityType: "collection", entitySlug: "posts", fieldPath: "seo" },
        { entityType: "collection", entitySlug: "pages", fieldPath: "seo" },
        { entityType: "single", entitySlug: "home", fieldPath: "seo" },
      ],
      complete: true,
    });
  });

  it("reads no field list for a save that moves nothing", async () => {
    readFieldOwners.mockResolvedValue(OWNERS);

    expect(
      await fieldGroupUsersForMoves(adapter, [], INTO_SEO)
    ).toBeUndefined();
    expect(readFieldOwners).not.toHaveBeenCalled();
  });

  // Only a move refused for a field group names its users, so a save whose moves are not depends
  // on no field list: one that cannot be read refuses nothing here.
  it("reads no field list for a move no field group takes part in", async () => {
    readFieldOwners.mockRejectedValue(new Error("registry unreadable"));
    const intoMeta = {
      before: [TITLE, { name: "meta", type: "group", fields: [] }],
      after: [{ name: "meta", type: "group", fields: [TITLE] }],
    } as unknown as Parameters<typeof fieldGroupUsersForMoves>[2];

    expect(
      await fieldGroupUsersForMoves(
        adapter,
        [{ from: ["title"], to: ["meta", "title"] }],
        intoMeta
      )
    ).toBeUndefined();
    expect(readFieldOwners).not.toHaveBeenCalled();
  });
});

describe("refuseHeldFieldGroupMoves", () => {
  const VIEWS = { name: "views", type: "number" };
  const boxed = (slug: string) => ({
    entityType: "collection",
    entitySlug: slug,
    fields: [{ name: "box", type: "group", fields: placing("seo") }],
  });
  const change = (moves: { from: string[]; to: string[] }[]) =>
    ({
      slug: "seo",
      before: [VIEWS, { name: "meta", type: "group", fields: [] }],
      after: [{ name: "meta", type: "group", fields: [VIEWS] }],
      moves,
    }) as unknown as Parameters<typeof refuseHeldFieldGroupMoves>[1];
  const INTO_META = change([{ from: ["views"], to: ["meta", "views"] }]);
  const unreadable = (cause: unknown) =>
    NextlyError.serviceUnavailable({
      publicMessage: "unreadable",
      ...(cause instanceof Error ? { cause } : {}),
    });
  /** What the move is refused with, or nothing where it goes ahead. */
  const refusal = async (
    asked: typeof INTO_META
  ): Promise<string | undefined> => {
    try {
      await refuseHeldFieldGroupMoves(adapter, asked, unreadable);
      return undefined;
    } catch (error) {
      if (!NextlyError.is(error)) throw error;
      const errors = (
        error.publicData as { errors?: { message: string }[] } | undefined
      )?.errors;
      return errors?.[0]?.message ?? error.publicMessage;
    }
  };

  it("refuses a move for a holder the reader may not read, without naming it", async () => {
    readFieldOwners.mockResolvedValue([boxed("secret")]);
    readAuthenticatedUser.mockReturnValue({ id: "u1", role: "editor" });
    readableSlugsOfKind.mockResolvedValue({ slugs: [], reachable: true });

    const said = await refusal(INTO_META);

    expect(said).toContain("in places you may not read, whose stored values");
    expect(said).not.toContain("secret");
  });

  it("names each holder the reader may read", async () => {
    readFieldOwners.mockResolvedValue([boxed("posts"), boxed("pages")]);

    expect(await refusal(INTO_META)).toContain(
      "in the collection posts, the collection pages, whose stored values"
    );
  });

  it("lets the move go ahead where every placement is rows of its own table", async () => {
    readFieldOwners.mockResolvedValue(OWNERS);

    expect(await refusal(INTO_META)).toBeUndefined();
    expect(readFieldOwners).toHaveBeenCalled();
  });

  it("refuses the move where the field lists cannot be read", async () => {
    readFieldOwners.mockRejectedValue(new Error("registry unreadable"));

    expect(await refusal(INTO_META)).toBe("unreadable");
  });

  it("reads no field list for a save that moves nothing, or keeps each field's path", async () => {
    readFieldOwners.mockRejectedValue(new Error("registry unreadable"));

    expect(await refusal(change([]))).toBeUndefined();
    expect(
      await refusal(change([{ from: ["views"], to: ["views"] }]))
    ).toBeUndefined();
    expect(readFieldOwners).not.toHaveBeenCalled();
  });
});
