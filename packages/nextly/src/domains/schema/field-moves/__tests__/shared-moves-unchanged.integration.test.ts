/**
 * The files the Schema Builder's dialog writes for moves of values every language shares, whole and
 * byte for byte: into a group that keeps text for each language, on to another group, and out
 * again, on a collection, a Single and a field group, on each configured dialect. What
 * `nextly migrate:create` writes for the same moves is held the same way beside its generator
 * (`generate.moves-unchanged.test.ts`).
 *
 * The expected files are committed (`__fixtures__/shared-moves-unchanged`). One that differs is a
 * changed migration, not a stale fixture: rewrite it only where the new text is meant.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import {
  closeProject,
  createInBuilder,
  FIELD_GROUP,
  group,
  migrationsDir,
  number,
  openDatabase,
  openProject,
  saveInBuilder,
  SINGLE,
  start,
  text,
  UNTRANSLATED,
  type Field,
} from "./translated-moves-support";

perLanguageStorageSuite();

/** One moment for every file, a minute apart, so each names and dates itself the same each run. */
const minute = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, n));

beforeEach(() => {
  openProject();
  vi.useFakeTimers({ toFake: ["Date"], now: minute(0) });
});
afterEach(async () => {
  vi.useRealTimers();
  await closeProject();
});

/** A field of each way a value is written into a group and read back out of one. */
const MOVED: Field[] = [
  number("views"),
  { name: "featured", type: "checkbox" },
  { name: "published", type: "date" },
  text("code", { localized: false }),
];

/** The entity with those fields on its row or in one of its groups. */
const fieldsAt = (place: "row" | "meta" | "stats"): Field[] => [
  ...(place === "row" ? MOVED : []),
  group("meta", [
    text("note"),
    number("rank"),
    ...(place === "meta" ? MOVED : []),
  ]),
  group("stats", [number("total"), ...(place === "stats" ? MOVED : [])]),
];

/** Every file in the migrations folder and its snapshots, by its path there. */
const filesIn = (): string[] =>
  readdirSync(migrationsDir(), { recursive: true, encoding: "utf-8" })
    .filter(path => path.endsWith(".sql") || path.endsWith(".snapshot.json"))
    .sort();

const STEPS = [
  { from: "row", to: "meta" },
  { from: "meta", to: "stats" },
  { from: "stats", to: "row" },
] as const;

describe.each(getConfiguredTestDialects())(
  "the files the Schema Builder writes where only shared values move (%s)",
  dialect => {
    it.each([
      { kind: "collection", subject: UNTRANSLATED },
      { kind: "single", subject: SINGLE },
      { kind: "field-group", subject: FIELD_GROUP },
    ])("a $kind's", async ({ kind, subject }) => {
      const t = await start(await openDatabase(dialect));
      await createInBuilder(t, subject, fieldsAt("row"));
      const made = new Set(filesIn());

      for (const [n, { from, to }] of STEPS.entries()) {
        vi.setSystemTime(minute(n + 1));
        const path = (place: string, name: unknown) =>
          place === "row" ? [String(name)] : [place, String(name)];
        const refused = await saveInBuilder(
          t,
          subject,
          fieldsAt(to),
          MOVED.map(({ name }) => ({
            from: path(from, name),
            to: path(to, name),
          }))
        );
        expect(refused, refused).toBeUndefined();
      }

      const whole = filesIn()
        .filter(path => !made.has(path))
        .map(
          path =>
            `===== ${path} =====\n${readFileSync(join(migrationsDir(), path), "utf-8")}`
        );
      expect(whole).toHaveLength(2 * STEPS.length);
      await expect(whole.join("\n")).toMatchFileSnapshot(
        `./__fixtures__/shared-moves-unchanged/${dialect}/${kind}.txt`
      );
    });
  }
);
