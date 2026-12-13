/**
 * The catch-all address stays with the site it was set on: the row the store
 * writes is the site's own working state, which no export or copy to
 * another site carries, so a copy into a staging site keeps the address that
 * site set. A content setting beside it does leave, so the filter is not
 * simply keeping everything home.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";
import { createOutgoingFilter } from "../../../data/secrets/outgoing-filter";
import { setCatchAllAddress } from "../store";

beforeAll(async () => {
  await Promise.all(
    ["postgresql", "mysql", "sqlite"].map(d => loadDialectTables(d))
  );
});

/** The `nextly_meta` row the store writes, as the table holds it. */
async function storedRow(): Promise<{ key: string; value: string }> {
  let row: { key: string; value: string } | undefined;
  await setCatchAllAddress(
    {
      upsert: (key: string, value: unknown) => {
        row = { key, value: JSON.stringify(value) };
        return Promise.resolve();
      },
      delete: () => Promise.resolve(),
    },
    "qa@harborcafe.com"
  );
  if (row === undefined) throw new Error("the store wrote no row");
  return row;
}

describe.each(["postgresql", "mysql", "sqlite"] as const)(
  "the catch-all address's row on %s",
  dialect => {
    it("leaves in no export to another site, people included", async () => {
      const row = await storedRow();
      for (const includePersonal of [false, true]) {
        const filter = createOutgoingFilter({
          dialect,
          profile: { kind: "export", includePersonal },
        });
        expect(filter.row("nextly_meta", row)).toBeNull();
        // The control: a content setting goes in the same export.
        expect(
          filter.row("site_settings", { application_name: "Harbor Café" })
        ).toEqual({ application_name: "Harbor Café" });
      }
    });

    it("is not carried by a backup either, so a restore leaves the site's own in place", async () => {
      const filter = createOutgoingFilter({
        dialect,
        profile: { kind: "backup" },
      });
      expect(filter.row("nextly_meta", await storedRow())).toBeNull();
    });
  }
);
