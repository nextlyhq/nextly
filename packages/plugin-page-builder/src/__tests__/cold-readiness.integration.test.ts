// A removal judged with a formerly-placed child's translations, on a cold
// worker: one database file, two boots. The first boot declares a component
// holding a shared repeater whose rows place a second component with
// translated fields, and seeds its German text. The second boot drops the
// placement from the definition — the child's rows are stored still, found
// by their parent identity when the parent is removed — and its readiness
// verdict is cold: the payload's own slugs are warmed before the
// transaction, and a component no current definition places is not among
// them. The boot's own warm-up answers every stored field group, placed or
// not, so the child's verdict is forgotten after it, as a worker that never
// resolved it holds none. The removal is refused for the locked German block
// the child holds, never passed as a removal of nothing.
//
// Runs on SQLite alone: the fixture needs one database file across two
// boots.

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createTestNextly,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createAdapter } from "nextly/database";
import { defineFieldGroup, fieldGroup, text } from "nextly/config";
import {
  cachedCompanionReadiness,
  forgetCompanionReadiness,
} from "nextly/testing";
import { afterEach, describe, expect, it } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import { ROLE_RIGHTS, roleRightSlug } from "../fields/role-rights";
import { pageBuilder } from "../plugin";

import { grant, person } from "./transfer-harness";

const SLUG = "cold-readiness-stories";

type Values = Record<string, unknown>;

const page = (id: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id, type: "core/text", version: 1, props: { text: id } }],
});

/** A page holding one block locked in Layers, named `name`. */
const locked = (name: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "k",
      type: "core/text",
      version: 1,
      props: { text: "k" },
      name,
      locked: true,
    },
  ],
});

describe("a removal judged with a formerly-placed child's translations", () => {
  let current: TestNextly | undefined;
  const dbPath = join(
    mkdtempSync(join(tmpdir(), "cold-readiness-")),
    "nextly.db"
  );

  afterEach(async () => {
    await current?.destroy();
    current = undefined;
  });

  async function boot(withKidPlacement: boolean): Promise<TestNextly> {
    // The dialect a supplied adapter boots under is the caller's to name.
    process.env.DB_DIALECT = "sqlite";
    const adapter = await createAdapter({
      type: "sqlite",
      url: `file:${dbPath}`,
    });
    const decklFields: Values[] = [
      { name: "body", type: BLOCKS_TYPE, localized: true } as never,
      ...(withKidPlacement
        ? [fieldGroup({ name: "tile", component: "tile" })]
        : []),
    ];
    current = await createTestNextly({
      adapter,
      plugins: [pageBuilder()],
      seedPublic: true,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({
          slug: "tile",
          fields: [
            text({ name: "caption" }),
            { name: "body", type: BLOCKS_TYPE, localized: true } as never,
          ],
        }),
        defineFieldGroup({ slug: "deckl", fields: decklFields as never }),
      ],
      collections: [
        {
          slug: SLUG,
          fields: [
            { name: "title", type: "text" },
            fieldGroup({ name: "deck", component: "deckl" }),
          ],
        } as never,
      ],
    });
    // The file database carries the boot's owner already; both boots share it.
    try {
      await current.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
    } catch {
      // Already there.
    }
    return current;
  }

  const save = (
    t: TestNextly,
    who: string,
    id: string,
    data: Values,
    locale?: string
  ) =>
    t.nextly
      .update({
        collection: SLUG,
        id,
        data: { ...data, _overwrite: true },
        user: { id: who },
        overrideAccess: false,
        ...(locale === undefined ? {} : { locale }),
      } as never)
      .then(
        () => "saved",
        (error: unknown) => JSON.stringify(error)
      );

  it("refuses a removal whose stored descendant it cannot judge", async () => {
    // Boot one: the definition places the child, and German text is written
    // into it.
    const t = await boot(true);
    const writer = await person(t, "writer");
    await grant(t, writer, [
      `read-${SLUG}`,
      `update-${SLUG}`,
      ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[]).map(
        roleRightSlug
      ),
    ]);
    const id = (
      (await t.nextly.create({
        collection: SLUG,
        data: {
          title: "A story",
          deck: {
            body: page("en"),
            tile: { caption: "tile", body: page("en-k") },
          },
        },
        overrideAccess: true,
      })) as unknown as { item: { id: string } }
    ).item.id;
    await t.nextly.update({
      collection: SLUG,
      id,
      locale: "de",
      data: {
        deck: {
          body: page("de"),
          tile: { caption: "Kachel", body: locked("German lock") },
        },
        _overwrite: true,
      },
      overrideAccess: true,
    } as never);
    const deBefore = JSON.stringify(
      await t.nextly.findByID({
        collection: SLUG,
        id,
        overrideAccess: true,
        depth: 0,
        locale: "de",
      } as never)
    );
    expect(deBefore).toContain("German lock");
    await t.destroy();
    current = undefined;

    // Boot two, on the same database: the definition no longer places the
    // child. The child's rows, and its German text, are stored still.
    const t2 = await boot(false);
    const writer2 = await person(t2, "writer");
    await grant(t2, writer2, [
      `read-${SLUG}`,
      `update-${SLUG}`,
      ...(Object.keys(ROLE_RIGHTS) as (keyof typeof ROLE_RIGHTS)[]).map(
        roleRightSlug
      ),
    ]);
    // The boot's warm-up answered the child, placed or not: forgotten, as a
    // cold worker holds no verdict for it, so only the removal's own
    // discovery of what is stored beneath the parent can resolve it.
    forgetCompanionReadiness(t2.adapter, "fg_tile_locales");
    expect(
      cachedCompanionReadiness(t2.adapter, "fg_tile_locales")
    ).toBeUndefined();
    // Clearing the parent removes the stored child beneath it, whose
    // readiness this cold worker has not resolved.
    const said = await save(t2, writer2, id, { deck: null });
    expect(said).not.toBe("saved");
    expect(said).toContain("is locked in Layers");
    // Nothing was deleted: the formerly-placed child's row survives (its
    // content is unreachable through boot two's definition, which no longer
    // places it, so the row is the proof).
    const tileRows = await t2.adapter.select("fg_tile", {});
    expect(tileRows.length).toBe(1);
  }, 120_000);
});
