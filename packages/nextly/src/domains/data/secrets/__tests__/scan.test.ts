/**
 * The seeded-secret scan finds a value wherever an archive is likely to put
 * it, and reports nothing where it is absent.
 */

import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import { findSeededSecrets } from "../scan";

const SEED = {
  label: "webhook signing secret",
  value: "seeded-secret-0f3a9c2b7d",
};
const raw = Buffer.from(SEED.value, "utf8");

describe("findSeededSecrets", () => {
  it("finds a value as written, in text and in bytes", () => {
    expect(
      findSeededSecrets(
        [
          { where: "content/posts.json", content: `{"note":"${SEED.value}"}` },
          {
            where: "media/files/x",
            content: new Uint8Array(Buffer.concat([Buffer.from([0, 1]), raw])),
          },
        ],
        [SEED]
      )
    ).toEqual([
      { label: SEED.label, where: "content/posts.json", form: "as written" },
      { label: SEED.label, where: "media/files/x", form: "as written" },
    ]);
  });

  it.each([
    ["base64", raw.toString("base64")],
    ["base64url", raw.toString("base64url")],
    ["hex", raw.toString("hex")],
    ["hex", raw.toString("hex").toUpperCase()],
  ] as const)("finds a value encoded as %s", (form, encoded) => {
    expect(
      findSeededSecrets(
        [{ where: "settings/site.json", content: `x${encoded}x` }],
        [SEED]
      )
    ).toContainEqual({ label: SEED.label, where: "settings/site.json", form });
  });

  // A value encoded inside a longer value: the last, partial base64 group then
  // carries the next bytes too, so it differs from the value encoded alone.
  it.each([
    ["a 16-byte value", "abcdefghijklmnop"],
    ["a 17-byte value", "abcdefghijklmnopq"],
    ["an 18-byte value", "abcdefghijklmnopqr"],
  ])("finds %s encoded inside a longer base64 value", (_label, value) => {
    const seed = { label: "embedded", value };
    for (const encoding of ["base64", "base64url"] as const) {
      const encoded = Buffer.from(`${value}X?>more`).toString(encoding);
      expect(
        findSeededSecrets([{ where: "part", content: encoded }], [seed])
      ).toContainEqual({ label: "embedded", where: "part", form: encoding });
    }
  });

  it("does not report a base64 value that only shares the seed's full groups", () => {
    // Same first 15 bytes, different 16th: the full groups match, the rest must not.
    const seed = { label: "embedded", value: "abcdefghijklmnop" };
    const encoded = Buffer.from("abcdefghijklmnoZtail").toString("base64");
    expect(
      findSeededSecrets([{ where: "part", content: encoded }], [seed])
    ).toEqual([]);
  });

  it("reports nothing for output that does not hold the value", () => {
    // A near miss, so a scan that matched on a prefix would report it.
    const near = SEED.value.slice(0, -1);
    expect(
      findSeededSecrets(
        [{ where: "manifest.json", content: `{"a":"${near}"}` }],
        [SEED]
      )
    ).toEqual([]);
  });

  it("refuses a seed short enough to match by chance", () => {
    expect(() =>
      findSeededSecrets(
        [{ where: "a", content: "" }],
        [{ label: "short", value: "abc" }]
      )
    ).toThrow(NextlyError);
  });
});
