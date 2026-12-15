// Which collation each MySQL-compatible server compares text exactly by.
//
// The fake server answers the probe's query the way each server does: a
// collation it has gives its name and whether `'a'` equals `'a '` under it; one
// it lacks is refused as unknown. What separates a correct choice from a
// plausible broken one: on MariaDB 11.4.5 MySQL's name exists but pads, so a
// probe that trusted the name (or the version) would choose a collation that
// holds `tail` and `tail ` as one value; on MySQL 8.0.16 nothing is NO PAD, and
// the padded one must be reported as padding rather than passed off as exact.

import { describe, expect, it } from "vitest";

import {
  exactCollationCandidates,
  probeExactCollation,
  type CollationQueryClient,
} from "../exact-collation";

/** A collation a fake server has: the name it reports for it, and whether it pads. */
interface Has {
  reports: string;
  pads: boolean;
}

/** A server answering the probe as `collations` describe; every other name is unknown. */
function server(collations: Record<string, Has>): CollationQueryClient & {
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    query(sql: string) {
      const name = /COLLATE (\w+)/.exec(sql)?.[1] ?? "";
      asked.push(name);
      const has = collations[name];
      if (has === undefined) {
        return Promise.reject(
          Object.assign(new Error(`Unknown collation: '${name}'`), {
            errno: 1273,
          })
        );
      }
      return Promise.resolve([
        [{ name: has.reports, padded: has.pads ? 1 : 0 }],
        [],
      ]);
    },
  };
}

const MYSQL_8_0_17_ON = {
  utf8mb4_bin: { reports: "utf8mb4_bin", pads: true },
  utf8mb4_0900_bin: { reports: "utf8mb4_0900_bin", pads: false },
};

describe("the collation a server compares text exactly by", () => {
  it.each([
    ["MySQL 8.0.17 and later", null, MYSQL_8_0_17_ON, "utf8mb4_0900_bin"],
    ["Aurora MySQL 3", "aurora", MYSQL_8_0_17_ON, "utf8mb4_0900_bin"],
    ["PlanetScale / Vitess", "vitess", MYSQL_8_0_17_ON, "utf8mb4_0900_bin"],
    [
      "MariaDB 10.2.2 to 11.4.4",
      "mariadb",
      {
        utf8mb4_bin: { reports: "utf8mb4_bin", pads: true },
        utf8mb4_nopad_bin: { reports: "utf8mb4_nopad_bin", pads: false },
      },
      "utf8mb4_nopad_bin",
    ],
    [
      // MySQL's name added as an alias of the PAD SPACE collation.
      "MariaDB 11.4.5",
      "mariadb",
      {
        utf8mb4_bin: { reports: "utf8mb4_bin", pads: true },
        utf8mb4_nopad_bin: { reports: "utf8mb4_nopad_bin", pads: false },
        utf8mb4_0900_bin: { reports: "utf8mb4_bin", pads: true },
      },
      "utf8mb4_nopad_bin",
    ],
    [
      "MariaDB 11.4.6 and later",
      "mariadb",
      {
        utf8mb4_bin: { reports: "utf8mb4_bin", pads: true },
        utf8mb4_nopad_bin: { reports: "utf8mb4_nopad_bin", pads: false },
        utf8mb4_0900_bin: { reports: "utf8mb4_nopad_bin", pads: false },
      },
      "utf8mb4_nopad_bin",
    ],
    [
      "TiDB 7.4 and later, new collations",
      "tidb",
      MYSQL_8_0_17_ON,
      "utf8mb4_0900_bin",
    ],
  ] as const)("%s: %s", async (_server, variant, collations, expected) => {
    const found = await probeExactCollation(server(collations), variant);
    expect(found).toEqual({ name: expected, padsTrailingSpaces: false });
  });

  it("passes over a name that pads: MariaDB 11.4.5 behind a version string that does not name it", async () => {
    const found = await probeExactCollation(
      server({
        utf8mb4_bin: { reports: "utf8mb4_bin", pads: true },
        utf8mb4_nopad_bin: { reports: "utf8mb4_nopad_bin", pads: false },
        utf8mb4_0900_bin: { reports: "utf8mb4_bin", pads: true },
      }),
      null
    );
    expect(found).toEqual({
      name: "utf8mb4_nopad_bin",
      padsTrailingSpaces: false,
    });
  });

  it("MySQL 8.0.0 to 8.0.16: only utf8mb4_bin, reported as padding", async () => {
    const found = await probeExactCollation(
      server({ utf8mb4_bin: { reports: "utf8mb4_bin", pads: true } }),
      null
    );
    expect(found).toEqual({ name: "utf8mb4_bin", padsTrailingSpaces: true });
  });

  it("TiDB before 7.4, new collations: utf8mb4_bin, reported as padding", async () => {
    const found = await probeExactCollation(
      server({ utf8mb4_bin: { reports: "utf8mb4_bin", pads: true } }),
      "tidb"
    );
    expect(found).toEqual({ name: "utf8mb4_bin", padsTrailingSpaces: true });
  });

  it("TiDB's old collation framework: utf8mb4_bin, which does not pad there", async () => {
    const found = await probeExactCollation(
      server({ utf8mb4_bin: { reports: "utf8mb4_bin", pads: false } }),
      "tidb"
    );
    expect(found).toEqual({ name: "utf8mb4_bin", padsTrailingSpaces: false });
  });

  it("is not known, rather than a later candidate, when a query fails for another reason", async () => {
    let asked = 0;
    const flaky: CollationQueryClient = {
      query: () => {
        asked += 1;
        return asked === 1
          ? Promise.reject(
              Object.assign(new Error("Connection lost"), { errno: 2013 })
            )
          : Promise.resolve([[{ name: "utf8mb4_bin", padded: 1 }], []]);
      },
    };
    await expect(probeExactCollation(flaky, null)).rejects.toThrow(
      "Connection lost"
    );
  });

  it("a server that answers none is not known", async () => {
    await expect(probeExactCollation(server({}), null)).resolves.toBe(
      undefined
    );
  });

  it("an answer without rows is not taken for a collation", async () => {
    const empty: CollationQueryClient = {
      query: () => Promise.resolve([[], []]),
    };
    await expect(probeExactCollation(empty, null)).resolves.toBe(undefined);
  });

  it("asks MySQL its own name first, and stops at the first exact one", async () => {
    const mysql = server(MYSQL_8_0_17_ON);
    await probeExactCollation(mysql, null);
    expect(mysql.asked).toEqual(["utf8mb4_0900_bin"]);
  });

  it("asks MariaDB its own name first, so an alias is never chosen", () => {
    expect(exactCollationCandidates("mariadb")[0]).toBe("utf8mb4_nopad_bin");
    expect(exactCollationCandidates(null)[0]).toBe("utf8mb4_0900_bin");
  });
});
