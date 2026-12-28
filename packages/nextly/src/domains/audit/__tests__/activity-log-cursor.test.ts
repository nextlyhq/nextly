/**
 * The Activity log's cursor says nothing to anyone holding it, opens only for
 * the reader and the filters it was made for, and survives a rotation of the
 * install's secret while the old secret is still listed.
 *
 * What separates a correct cursor from a plausible broken one: a cursor that
 * is merely encoded (base64 of the position, as a list's cursor often is)
 * opens anywhere and hands its instant to anyone who decodes it. So the
 * position's instant and id are asserted absent from the cursor's text in
 * every encoding a reader could try, and a cursor is opened under another
 * reader, other filters, a changed byte and a retired secret, each refused.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { _resetEnvCache } from "../../../shared/lib/env";
import {
  openActivityCursor,
  sealActivityCursor,
  type ActivityLogPosition,
} from "../activity-log-cursor";

const SECRET_A = "a".repeat(40);
const SECRET_B = "b".repeat(40);

function withSecrets(current: string, previous?: string): void {
  vi.stubEnv("NEXTLY_SECRET", current);
  vi.stubEnv("NEXTLY_SECRET_PREVIOUS", previous ?? "");
  _resetEnvCache();
}

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
});

const POSITION: ActivityLogPosition = {
  at: Date.UTC(2026, 10, 28, 9, 31, 8),
  record: "security",
  id: "5a1c7e0e-0b7a-4c55-9d3e-6f1e2a3b4c5d",
};
const BINDING = {
  viewer: "session:u-owner",
  filters: '{"types":["security"]}',
};

/** The refusal a cursor that does not open gets: a validation error. */
function refusal(open: () => unknown): NextlyError {
  try {
    open();
  } catch (error) {
    expect(NextlyError.is(error)).toBe(true);
    return error as NextlyError;
  }
  throw new Error("the cursor opened");
}

describe("the Activity log's cursor", () => {
  it("opens to the position it was sealed with, for its reader and filters", () => {
    withSecrets(SECRET_A);
    const cursor = sealActivityCursor(POSITION, BINDING);
    expect(openActivityCursor(cursor, BINDING)).toEqual(POSITION);
  });

  // A cursor sealed under SECRET_A by this module as it stood before its
  // sealing moved to `shared/lib/sealed-text`, kept as written: a page an
  // admin had open across that change must still continue, so the key, the
  // layout and the binding have to agree byte for byte.
  it("opens a cursor sealed before its sealing was shared, as it was written", () => {
    withSecrets(SECRET_A);
    const written =
      "c1.VcbPo2Ba7znb-R_y3h3175X0ctC1des9ay7c-qtdT4wiqtjv4JWtBlJOOaRhmgrrHU3pctcQIgrSvBjNGM8UTnm4-mPAFAnC_V2oNOtpVL9nW441z4fsep32YrS07ccX64hXlzhPR3uGPSNv7Z4xZ5Qbw-fD2GeuDg";
    expect(
      openActivityCursor(written, {
        viewer: "user-vector:session",
        filters: "filters-vector",
      })
    ).toEqual({ at: 1767225600000, record: "activity", id: "row-vector-1" });
  });

  it("says nothing of the position to someone who decodes it", () => {
    withSecrets(SECRET_A);
    const cursor = sealActivityCursor(POSITION, BINDING);
    const body = cursor.slice(cursor.indexOf(".") + 1);
    const readings = [
      cursor,
      Buffer.from(body, "base64url").toString("utf8"),
      Buffer.from(body, "base64url").toString("latin1"),
      Buffer.from(body, "base64url").toString("hex"),
    ];
    for (const text of readings) {
      expect(text).not.toContain(String(POSITION.at));
      expect(text).not.toContain(new Date(POSITION.at).toISOString());
      expect(text).not.toContain(POSITION.id);
      expect(text).not.toContain(POSITION.id.replaceAll("-", ""));
    }
    // Two seals of one position differ, so one cursor cannot be matched to
    // another to learn that two pages stopped at the same row.
    expect(sealActivityCursor(POSITION, BINDING)).not.toBe(cursor);
  });

  it("is refused for another reader and under other filters", () => {
    withSecrets(SECRET_A);
    const cursor = sealActivityCursor(POSITION, BINDING);
    for (const binding of [
      { ...BINDING, viewer: "session:u-admin" },
      { ...BINDING, viewer: "api-key:u-owner" },
      { ...BINDING, filters: '{"types":["content"]}' },
    ]) {
      const error = refusal(() => openActivityCursor(cursor, binding));
      expect(error.statusCode).toBe(400);
    }
  });

  it("is refused once a byte of it is changed, or when it is no cursor at all", () => {
    withSecrets(SECRET_A);
    const cursor = sealActivityCursor(POSITION, BINDING);
    const at = cursor.length - 5;
    const changed = `${cursor.slice(0, at)}${cursor[at] === "A" ? "B" : "A"}${cursor.slice(at + 1)}`;
    for (const bad of [
      changed,
      "c1.",
      "c1.AAAA",
      "nonsense",
      `c2${cursor.slice(2)}`,
    ]) {
      expect(refusal(() => openActivityCursor(bad, BINDING)).statusCode).toBe(
        400
      );
    }
  });

  it("still opens after the secret rotates while the old one is listed, and not after it is dropped", () => {
    withSecrets(SECRET_A);
    const cursor = sealActivityCursor(POSITION, BINDING);
    withSecrets(SECRET_B, SECRET_A);
    expect(openActivityCursor(cursor, BINDING)).toEqual(POSITION);
    withSecrets(SECRET_B);
    expect(refusal(() => openActivityCursor(cursor, BINDING)).statusCode).toBe(
      400
    );
  });
});
