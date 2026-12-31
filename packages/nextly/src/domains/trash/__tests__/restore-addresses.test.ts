import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";

const access = vi.hoisted(() => ({
  read: (): Promise<{ allowed: boolean; filter?: unknown }> =>
    Promise.resolve({ allowed: true }),
}));

// The holding page is in a collection of the site, whose read the caller is
// asked for: the answer is each test's.
vi.mock("../collections-now", () => ({
  collectionOf: (slug: string) => Promise.resolve({ slug, fields: [] }),
}));
vi.mock("../../../auth/entity-read-access", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../auth/entity-read-access")
  >()),
  entityReadFor: () => access.read(),
}));

import {
  restoreAddressDeps,
  restoreRefusalFor,
  type Reclaim,
} from "../restore-addresses";

const tx = {} as TransactionContext;
const reader = () => Promise.resolve({ document: { title: "Kept" } });
const root = { collection: "links", id: "1", member: false, nameable: true };
const member = { collection: "links", id: "2", member: true, nameable: true };
const person = { user: { id: "u1" } } as Parameters<
  typeof restoreRefusalFor
>[1];

/** The refusal a restore's re-claim throws over `heldBy`, as thrown. */
async function refusalOver(heldBy: { collection: string; id: string }) {
  const reclaim: Reclaim = () =>
    Promise.resolve({
      entry: { collection: root.collection, id: root.id },
      document: { title: "Kept" },
      address: { locale: "en", path: "/go/x" },
      heldBy,
    });
  const { reclaimAddresses } = await restoreAddressDeps(reclaim, {
    trashId: "t1",
    slug: "links",
    reader,
    deletedWith: [],
    readerOf: () => Promise.resolve(reader),
  });
  return reclaimAddresses?.(tx, [root, member]).then(
    () => undefined,
    (error: unknown) => error
  );
}

function publicMessageOf(error: unknown): string | undefined {
  return NextlyError.is(error) ? error.publicMessage : undefined;
}

afterEach(() => {
  access.read = () => Promise.resolve({ allowed: true });
});

describe("a restore refused over a public address", () => {
  it("says two entries of the restore clash, naming neither, where the holder is one of them", async () => {
    const thrown = await refusalOver({ collection: "links", id: "2" });
    const told = await restoreRefusalFor(thrown, person, "t1");

    expect(publicMessageOf(told)).toBe(
      "Two entries restored together would both have /go/x (en), so this entry cannot be restored. Change how their collections build that address so they differ, then restore this entry again."
    );
  });

  it("names the holding page to a caller who may read every entry of its collection", async () => {
    const thrown = await refusalOver({ collection: "pages", id: "9" });
    const told = await restoreRefusalFor(thrown, person, "t1");

    expect(publicMessageOf(told)).toContain(
      'the address of an entry of "pages"'
    );
  });

  it("names no page to a caller whose read of its collection is limited by a filter", async () => {
    // A read rule's filter lets the caller read only the entries it matches,
    // and whether the holder is one of them is not judged here, so a
    // filtered read counts as not allowed.
    access.read = () =>
      Promise.resolve({ allowed: false, filter: { owner: { equals: "u1" } } });
    const thrown = await refusalOver({ collection: "pages", id: "9" });

    const told = await restoreRefusalFor(thrown, person, "t1");

    expect(publicMessageOf(told)).toContain("the address of another page");
    expect(publicMessageOf(told)).not.toContain("pages");
  });

  it("answers the refusal naming nothing where working out the names fails", async () => {
    access.read = () =>
      Promise.reject(new Error("the roles could not be read"));
    const thrown = await refusalOver({ collection: "pages", id: "9" });

    const told = await restoreRefusalFor(thrown, person, "t1");

    expect(NextlyError.is(told) && told.code).toBe("DUPLICATE");
    expect(publicMessageOf(told)).toContain("the address of another page");
    expect(NextlyError.is(told) && told.logContext?.namingFailed).toBe(
      "the roles could not be read"
    );
  });
});
