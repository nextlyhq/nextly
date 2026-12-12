/**
 * Which databases the gate holds a command to a person on: a SQLite file is on this machine
 * whatever its path holds, `@` or a `?mode=` parameter included, unless its URL names a network
 * address. The run's line may call such a path live, to warn safely; the gate must not skip it.
 */
import { describe, expect, it } from "vitest";

import { databaseTarget } from "../../database-target";
import { heldOnThisMachine } from "../choice-store";

/** Whether the gate holds a run whose `DATABASE_URL` is `url`, read from `/srv/app`. */
const held = (url: string, dialect?: string) =>
  heldOnThisMachine(
    databaseTarget({ url, dialect, env: {}, folder: "/srv/app" }),
    url
  );

describe("the databases the gate holds", () => {
  it.each([
    "file:./data/nextly.db",
    "file:/Users/me/work@home/app/data.db",
    "file:./data.db?mode=rwc",
    "./data/nextly.db",
  ])("holds the SQLite file %s", url => {
    expect(held(url, "sqlite")).toBe(true);
  });

  it.each([
    "libsql://shop.example.turso.io",
    "http://db.example.com:8080",
    "https://db.example.com",
    "ws://db.example.com",
    "wss://db.example.com",
  ])("does not hold the SQLite database reached over a network at %s", url => {
    expect(held(url, "sqlite")).toBe(false);
  });

  it("holds a server on this machine and not one elsewhere", () => {
    expect(held("postgres://u:p@localhost:5432/shop")).toBe(true);
    expect(held("postgres://u:p@db.example.com:5432/shop")).toBe(false);
  });

  it("holds nothing where no database is named", () => {
    expect(heldOnThisMachine(undefined, undefined)).toBe(false);
    expect(held("")).toBe(false);
  });
});
