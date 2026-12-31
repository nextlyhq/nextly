/**
 * The transactional writes carry field groups like the ordinary ones.
 *
 * `createEntryWrite` and `updateEntryWrite` are the bodies behind
 * `createMany`, `updateEntries`, and every `*InTransaction` method. Each is a
 * separate implementation of its ordinary sibling, and the two had drifted at
 * the same seam: the ordinary create and update lift a field group's value out
 * of the payload and write it to the component's own table after the row; the
 * transactional ones left it on the payload. Measured before the fix: a bulk
 * create of a collection with a `fieldGroup` field failed every row with
 * `table dc_pages has no column named seo`, and a transactional update of the
 * same field reported success while the component table kept its old value.
 * Declared defaults are NOT carried across the same seam, on purpose:
 * `field-defaults-tx.integration.test.ts` holds that boundary and says why.
 *
 * Asserted end to end through a booted instance and read back through
 * `getEntry`, because the failure was in what reached the tables, not in what
 * any service was handed.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { resetHookRegistry } from "../../../hooks/hook-registry";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  resetHookRegistry();
});

/** The two service surfaces these cases drive, narrowed to the calls involved. */
interface Handler {
  createEntry: (
    ctx: Record<string, unknown>,
    data: Record<string, unknown>
  ) => Promise<{ success: boolean; data: Record<string, unknown> | null }>;
  getEntry: (
    ctx: Record<string, unknown>
  ) => Promise<{ success: boolean; data: Record<string, unknown> | null }>;
  listEntries: (
    ctx: Record<string, unknown>
  ) => Promise<{ data?: { docs?: Record<string, unknown>[] } }>;
}
interface Service {
  createMany: (
    slug: string,
    rows: Record<string, unknown>[],
    ctx: Record<string, unknown>
  ) => Promise<{
    successful: number;
    failed: number;
    ids: string[];
    errors: { index: number; error: string }[];
  }>;
  withTransaction: <T>(fn: (tx: unknown) => Promise<T>) => Promise<T>;
  // Returns the written document, not a result envelope; a refused write throws.
  updateEntryInTransaction: (
    tx: unknown,
    slug: string,
    id: string,
    data: Record<string, unknown>,
    ctx: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
}

async function boot(options: { drafts?: boolean } = {}) {
  const fired: string[] = [];
  const record =
    (name: string) =>
    ({ value }: { value: unknown }) => {
      fired.push(name);
      return value;
    };
  const instance = await createTestNextly({
    fieldGroups: [
      defineFieldGroup({
        slug: "seo",
        fields: [
          text({ name: "metaTitle", required: true }),
          text({ name: "note" }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: "pages",
        ...(options.drafts ? { status: true, versions: { drafts: true } } : {}),
        fields: [
          text({ name: "title" }),
          fieldGroup({
            name: "seo",
            component: "seo",
            hooks: { beforeChange: [record("seo:beforeChange")] },
          }),
        ],
      }),
    ],
  });
  return {
    instance,
    fired,
    handler: instance.getService("collectionsHandler") as unknown as Handler,
    service: instance.getService("collectionService") as unknown as Service,
  };
}

const seo = (doc: Record<string, unknown> | null) =>
  (doc?.seo as { metaTitle?: string } | undefined)?.metaTitle;

describe("transactional writes carry field groups (integration)", () => {
  it("createMany writes a field group to its own table", async () => {
    const booted = await boot();
    current = booted.instance;

    const result = await booted.service.createMany(
      "pages",
      [{ title: "Home", seo: { metaTitle: "home meta" } }],
      { overrideAccess: true }
    );

    // The failure was per row and loud: `no column named seo`. A partial
    // result with one error is what it produced, so the count is asserted
    // rather than only the absence of an error message.
    expect(result.errors).toEqual([]);
    expect(result.successful).toBe(1);
    const read = await booted.handler.getEntry({
      collectionName: "pages",
      entryId: result.ids[0],
      overrideAccess: true,
    });
    expect(seo(read.data)).toBe("home meta");
    // The field group's own pre-write hook ran on the way, as it does on the
    // ordinary create.
    expect(booted.fired).toContain("seo:beforeChange");
  });

  // The row refused after a good one, and before it.
  it.each([
    ["last", ["Good", "Bad"]],
    ["first", ["Bad", "Good"]],
  ])(
    "rolls the whole batch back when a row's component fails validation, that row %s",
    async (_place, titles) => {
      // A component instance is validated by the field-group service's own
      // pass, which runs AFTER the parent row is inserted. Under the batch's
      // default `stopOnError: false`, a soft per-item failure would leave that
      // parent committed without the component it promised. The failure is
      // marked write-integrity instead, which the batch loop aborts on.
      const booted = await boot();
      current = booted.instance;

      const result = await booted.service.createMany(
        "pages",
        titles.map(title => ({
          title,
          // Filled in, and without the one field it requires.
          seo: title === "Bad" ? { note: "only this" } : { metaTitle: "m" },
        })),
        { overrideAccess: true }
      );

      // Nothing committed: not the bad row, and not the good one beside it.
      const list = await booted.handler.listEntries({
        collectionName: "pages",
        overrideAccess: true,
      });
      expect(list.data?.docs).toEqual([]);
      expect(result).toMatchObject({ successful: 0, failed: 2, ids: [] });
    }
  );

  it("stores a row whose optional component nobody filled in, without one", async () => {
    // An empty component counts as none, so what it requires is not asked for.
    const booted = await boot();
    current = booted.instance;

    const result = await booted.service.createMany(
      "pages",
      [
        { title: "Filled", seo: { metaTitle: "present" } },
        { title: "Empty", seo: {} },
      ],
      { overrideAccess: true }
    );

    expect(result).toMatchObject({ successful: 2, failed: 0, errors: [] });
    const read = await booted.handler.getEntry({
      collectionName: "pages",
      entryId: result.ids[1],
      overrideAccess: true,
    });
    expect(read.data?.title).toBe("Empty");
    expect(read.data?.seo ?? null).toBeNull();
  });

  it("updateEntryInTransaction persists a field-group value", async () => {
    const booted = await boot();
    current = booted.instance;
    const created = await booted.handler.createEntry(
      { collectionName: "pages", overrideAccess: true },
      { title: "Home", seo: { metaTitle: "before" } }
    );
    const id = created.data?.id as string;

    const updated = await booted.service.withTransaction(tx =>
      booted.service.updateEntryInTransaction(
        tx,
        "pages",
        id,
        { title: "Home 2", seo: { metaTitle: "after" }, _overwrite: true },
        { overrideAccess: true }
      )
    );
    expect(updated.title).toBe("Home 2");

    // Read back rather than trusting the response: the failure reported
    // success and returned a row while the component table kept `before`.
    const read = await booted.handler.getEntry({
      collectionName: "pages",
      entryId: id,
      overrideAccess: true,
    });
    expect(read.data?.title).toBe("Home 2");
    expect(seo(read.data)).toBe("after");
  });

  it("a transactional update held as a working draft keeps the field group in the draft", async () => {
    const booted = await boot({ drafts: true });
    current = booted.instance;
    const created = await booted.handler.createEntry(
      { collectionName: "pages", overrideAccess: true },
      { title: "Home", status: "published", seo: { metaTitle: "live" } }
    );
    const id = created.data?.id as string;

    // A status-less update to a published entry is held, not applied.
    const held = await booted.service.withTransaction(tx =>
      booted.service.updateEntryInTransaction(
        tx,
        "pages",
        id,
        { title: "Draft title", seo: { metaTitle: "draft" }, _overwrite: true },
        { overrideAccess: true }
      )
    );
    // The pending document, not the live row, marked `_isWorkingDraft` as the
    // ordinary update marks it. The draft carries the component, where before
    // it carried `{}` for it.
    expect(held.title).toBe("Draft title");
    expect(held._isWorkingDraft).toBe(true);
    expect(seo(held)).toBe("draft");

    // Live content is untouched: the row and the component table both.
    const live = await booted.handler.getEntry({
      collectionName: "pages",
      entryId: id,
      overrideAccess: true,
    });
    expect(live.data?.title).toBe("Home");
    expect(seo(live.data)).toBe("live");
  });

  // The recording of where a component's text came from runs after the row is
  // written, like every other post-write capture. A failure there must roll
  // the batch back, not soften into a per-item failure that commits rows
  // whose recording never landed: the batch aborts on a marked write-integrity
  // failure alone, so the recording site has to mark it.
  it("rolls the whole update batch back when a component's recording fails", async () => {
    const booted = await bootLocalized();
    current = booted.instance;

    const created = await booted.service.createMany(
      "pages",
      [
        { title: "First", seo: { metaTitle: "first meta" } },
        { title: "Second", seo: { metaTitle: "second meta" } },
      ],
      { overrideAccess: true }
    );
    expect(created.errors).toEqual([]);
    expect(created.successful).toBe(2);

    const entryService = booted.instance.getService(
      "collectionService"
    ) as unknown as {
      entryService: {
        mutationService: { recordComponentProvenance: () => Promise<void> };
      };
    };
    // Each patch carries a version claim (`_overwrite`), so the batch's items
    // are written for real and reach their recording, rather than being
    // refused for no version before anything is written. The first item
    // records as it would, so the batch is proven to roll a written, recorded
    // row back together with the failed one.
    const recorder = entryService.entryService.mutationService;
    // The original, bound before the spy replaces the property: bound after,
    // the reference would be the spy itself, and its once-mocked rejection
    // would land on the first item's nested self-call instead of the second.
    const real = recorder.recordComponentProvenance.bind(recorder);
    const spy = vi.spyOn(recorder, "recordComponentProvenance");
    spy.mockImplementationOnce(real);
    spy.mockRejectedValueOnce(new Error("recording failed"));

    const result = await booted.service.updateMany(
      "pages",
      created.ids.map(id => ({
        id,
        data: {
          seo: { metaTitle: `changed ${id.slice(0, 4)}` },
          _overwrite: true,
        },
      })),
      { overrideAccess: true }
    );

    expect(result.successful).toBe(0);
    expect(result.failed).toBe(2);
    // The batch answered the integrity abort with its generic accounting: the
    // operational detail of the recording failure stays out of the result.
    expect(
      result.errors.every(e => !e.error.includes("recording failed"))
    ).toBe(true);
    // Both writes reached their recording: the first recorded for real, and
    // the second was the failure the batch answered.
    expect(spy).toHaveBeenCalledTimes(2);

    // Every write rolled back with the batch: nothing changed.
    const list = await booted.handler.listEntries({
      collectionName: "pages",
      overrideAccess: true,
    });
    expect((list.data?.docs ?? []).map(doc => seo(doc))).toEqual([
      "first meta",
      "second meta",
    ]);
  });
});

/** A boot of a localized site, whose component writes record where text came from. */
async function bootLocalized() {
  const instance = await createTestNextly({
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: "seo",
        fields: [text({ name: "metaTitle", required: true })],
      }),
    ],
    collections: [
      defineCollection({
        slug: "pages",
        localized: true,
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "seo", component: "seo" }),
        ],
      }),
    ],
  });
  return {
    instance,
    handler: instance.getService("collectionsHandler") as unknown as Handler,
    service: instance.getService("collectionService") as unknown as Service & {
      updateMany: (
        slug: string,
        entries: { id: string; data: Record<string, unknown> }[],
        context: Record<string, unknown>
      ) => Promise<{
        successful: number;
        failed: number;
        ids: string[];
        errors: { index: number; error: string }[];
      }>;
    },
  };
}
