/**
 * `nextly migrate`'s consent naming of a departed plugin's index fails closed: where the record of
 * other owners' elements cannot be read, the run is refused before the lock rather than asking
 * consent for the column alone, which a later reading under the lock would then take the index
 * with, unnamed. A file that removes nothing asks nothing.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import type { Deletion } from "../../migrate/data-loss-consent";
import { fileDeletionsNamingGoingIndexes } from "../going-index-consent";

/** A database every question to which fails, as one whose connection dropped does. */
const unreadable = new Proxy(
  {},
  {
    get() {
      throw new Error("connection lost");
    },
  }
);

const removesCode: Deletion[] = [
  { kind: "column", table: "dc_posts", column: "code", dropped: true },
];

describe("fileDeletionsNamingGoingIndexes", () => {
  it("refuses, as a record that could not be read, where the owner record cannot be read", async () => {
    const named = fileDeletionsNamingGoingIndexes({
      deletions: removesCode,
      label: "20261224_remove_code.sql",
      db: unreadable,
      dialect: "sqlite",
      extensionSchema: null,
      configuredPlugins: new Set(),
    });

    const error = await named.then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(NextlyError);
    expect((error as NextlyError).logContext).toMatchObject({
      reason: "field-change-removes-others-elements-unreadable",
    });
    expect((error as NextlyError).publicMessage).toContain(
      "Migration 20261224_remove_code.sql was not changed"
    );
  });

  it("asks nothing of a file that removes nothing", async () => {
    await expect(
      fileDeletionsNamingGoingIndexes({
        deletions: [],
        label: "20261224_add_code.sql",
        db: unreadable,
        dialect: "sqlite",
        extensionSchema: null,
        configuredPlugins: new Set(),
      })
    ).resolves.toEqual([]);
  });
});
