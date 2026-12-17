/**
 * How the repository reads a stored request back. The three drivers hand
 * the same row back in different forms: a time as a number, a bigint or a
 * string, a JSON column as a value or as text. Each form reads as the same
 * request. A row this version cannot trust (an unknown state, a required
 * value missing or of the wrong kind) reads as no request at all, so the
 * service never acts on it.
 */
import { describe, expect, it } from "vitest";

import {
  ApprovalRequestsRepository,
  type ApprovalRequestsDatabase,
} from "../requests-repository";

type Row = Record<string, unknown>;

/** A table that answers every read with the one stored row. */
function holding(row: Row): ApprovalRequestsDatabase {
  return {
    insert: () => Promise.resolve(undefined as never),
    select: () => Promise.resolve([row] as never),
    count: () => Promise.resolve(1),
    updateCount: () => Promise.resolve(0),
  };
}

const ITEMS = [{ operation: "posts.purge", fingerprint: "sha256:one" }];
const SUMMARY = { lines: [], total: 1 };

/** A row as the PostgreSQL and SQLite drivers hand it back. */
const STORED: Row = {
  id: "req-1",
  state: "waiting",
  personId: "ada",
  callerKind: "agent-pass",
  credentialId: "pass-1",
  credentialFamilyId: "sign-in-1",
  agentName: "Build agent",
  door: "site",
  machine: null,
  environment: "production",
  items: ITEMS,
  summary: SUMMARY,
  dedupeKey: "key-1",
  runId: null,
  createdAt: 1_000,
  endsAt: 3_601_000,
  decidedAt: null,
  result: null,
  updatedAt: null,
};

const read = (row: Row) =>
  new ApprovalRequestsRepository(holding(row)).get("req-1");

describe("reading a stored approval request", () => {
  it("reads a row as the PostgreSQL and SQLite drivers hand it back", async () => {
    const request = await read(STORED);
    expect(request).toMatchObject({
      id: "req-1",
      state: "waiting",
      credentialFamilyId: "sign-in-1",
      items: ITEMS,
      summary: SUMMARY,
      createdAt: 1_000,
      endsAt: 3_601_000,
      // A row never written to since it was recorded was last changed then.
      updatedAt: 1_000,
    });
  });

  it("reads times as strings or bigints, and JSON as text, as MySQL hands them back", async () => {
    const request = await read({
      ...STORED,
      createdAt: "1000",
      endsAt: 3_601_000n,
      decidedAt: "2000",
      items: JSON.stringify(ITEMS),
      summary: JSON.stringify(SUMMARY),
    });
    expect(request).toMatchObject({
      createdAt: 1_000,
      endsAt: 3_601_000,
      decidedAt: 2_000,
      items: ITEMS,
      summary: SUMMARY,
    });
  });

  it.each([
    ["a state this version does not know", { state: "paused" }],
    ["no id", { id: null }],
    ["no credential family", { credentialFamilyId: undefined }],
    ["a time that is not a number", { endsAt: "soon" }],
    ["items that are not a list", { items: { operation: "posts.purge" } }],
    ["items stored as text that is not JSON", { items: "[{" }],
    ["no summary", { summary: null }],
    ["a summary that is not an object", { summary: "Purge 40 posts" }],
  ])("reads a row with %s as no request", async (_label, change) => {
    expect(await read({ ...STORED, ...change })).toBeNull();
  });
});
