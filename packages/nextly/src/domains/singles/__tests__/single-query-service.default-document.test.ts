/**
 * `buildDefaultDocument` must route a localized single's translatable defaults to
 * `localizedDefaults` (for the default-locale companion) and keep them OFF the
 * main-table insert — otherwise a localized field's default is stranded as null
 * until first written, and inserting it would target a non-existent main column.
 */
import { describe, it, expect } from "vitest";

import { SingleQueryService } from "../services/single-query-service";

import {
  createMockAdapter,
  createSilentLogger,
  createMockSingleRegistry,
  createMockHookRegistry,
  siteSettingsMeta,
} from "./single-test-helpers";

type Ctor = ConstructorParameters<typeof SingleQueryService>;
type SingleMeta = Parameters<SingleQueryService["buildDefaultDocument"]>[0];

function createQueryService(): SingleQueryService {
  return new SingleQueryService(
    createMockAdapter() as unknown as Ctor[0],
    createSilentLogger() as unknown as Ctor[1],
    createMockSingleRegistry() as unknown as Ctor[2],
    createMockHookRegistry() as unknown as Ctor[3],
    undefined,
    undefined,
    // Localization on with a default locale — buildDefaultDocument itself does
    // not read it, but it mirrors how the service is wired for a localized single.
    { defaultLocale: "en", locales: [{ code: "en" }] } as unknown as Ctor[6]
  );
}

describe("SingleQueryService.buildDefaultDocument", () => {
  it("routes a localized field's default to localizedDefaults, off the main insert", async () => {
    const service = createQueryService();
    const meta = siteSettingsMeta({
      localized: true,
      status: true,
      fields: [
        {
          name: "siteName",
          type: "text",
          localized: true,
          defaultValue: "My Site",
        },
        { name: "region", type: "text", localized: false, defaultValue: "us" },
      ],
    });

    const { document, insertValues, localizedDefaults } =
      await service.buildDefaultDocument(meta as unknown as SingleMeta);

    // The localized default is captured for the companion, not the main insert.
    expect(localizedDefaults).toMatchObject({ siteName: "My Site" });
    expect(insertValues).not.toHaveProperty("site_name");
    // ...but it is still resolved onto the in-memory default document.
    expect(document).toMatchObject({ siteName: "My Site" });

    // A non-localized field's default stays on the main insert.
    expect(insertValues).toMatchObject({ region: "us" });
    expect(localizedDefaults).not.toHaveProperty("region");
  });

  // A group with no name is layout only: its translated child is a row field like a top-level
  // one, so its default goes to the companion. Classified at the top level alone, the default
  // lands on the main insert, which names a column the main table does not have.
  it("routes a nameless group's translated child's default off the main insert", async () => {
    const service = createQueryService();
    const meta = siteSettingsMeta({
      localized: true,
      fields: [
        { name: "headline", type: "text", localized: true },
        {
          type: "group",
          fields: [
            {
              name: "notice",
              type: "text",
              localized: true,
              required: true,
              defaultValue: "Closed on Monday",
            },
          ],
        },
      ],
    } as never);

    const { document, insertValues, localizedDefaults } =
      await service.buildDefaultDocument(meta as unknown as SingleMeta);

    expect(localizedDefaults).toMatchObject({ notice: "Closed on Monday" });
    expect(insertValues).not.toHaveProperty("notice");
    expect(document).toMatchObject({ notice: "Closed on Monday" });
  });

  it("routes a localized title default to the companion", async () => {
    const service = createQueryService();
    const meta = siteSettingsMeta({
      localized: true,
      // A single may localize its auto-injected title; when it does the column
      // lives on the companion, so its default must ride localizedDefaults.
      fields: [{ name: "title", type: "text", localized: true }],
    });

    const { insertValues, localizedDefaults } =
      await service.buildDefaultDocument(meta as unknown as SingleMeta);

    expect(localizedDefaults).toHaveProperty("title");
    expect(insertValues).not.toHaveProperty("title");
  });

  it("preserves the seeded title/slug for the required system identity fields", async () => {
    const service = createQueryService();
    // Mirror defineSingle's auto-injected system fields: `title` and `slug` are
    // required text fields with no defaultValue. The required type-default ("")
    // must NOT overwrite the label/slug seeded onto the default document, or the
    // auto-created row persists an empty title/slug.
    const meta = siteSettingsMeta({
      fields: [
        { name: "title", type: "text", required: true },
        { name: "slug", type: "text", required: true },
      ],
    });

    const { document, insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(insertValues.title).toBe("Site Settings");
    expect(insertValues.slug).toBe("site-settings");
    expect(document.title).toBe("Site Settings");
    expect(document.slug).toBe("site-settings");
  });

  it("keeps the system title seed when a same-named field emits no column", async () => {
    const service = createQueryService();
    // A column-less field named `title` (a component) does not suppress the
    // system text title column, so the seeded label must still reach the insert
    // rather than being dropped as a no-column field.
    const meta = siteSettingsMeta({
      fields: [{ name: "title", type: "component", required: true }],
    });

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(insertValues.title).toBe("Site Settings");
  });

  it("keeps the seed when title is a long-text column (textarea)", async () => {
    const service = createQueryService();
    // A `textarea`/`code` identity field maps to a `longText` column — still
    // textual storage, so the label/slug seed is valid and must be kept.
    const meta = siteSettingsMeta({
      fields: [{ name: "title", type: "textarea", required: true }],
    });

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(insertValues.title).toBe("Site Settings");
  });

  it("uses the field's own type default when title is redefined as a non-text column", async () => {
    const service = createQueryService();
    // A user redefining `title` as a number column must get its numeric default,
    // not the label string — inserting a string into a number column would fail.
    const meta = siteSettingsMeta({
      fields: [{ name: "title", type: "number", required: true }],
    });

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(insertValues.title).toBe(0);
  });

  it("drops the identity seed when title is an optional non-text localized field", async () => {
    const service = createQueryService();
    // Redefining `title` as an OPTIONAL non-text localized field: the label
    // string seed must not survive into the (numeric) companion column just
    // because the field is not required and carries no explicit default.
    const meta = siteSettingsMeta({
      localized: true,
      fields: [{ name: "title", type: "number", localized: true }],
    });

    const { document, localizedDefaults, insertValues } =
      await service.buildDefaultDocument(meta as unknown as SingleMeta);

    expect(localizedDefaults).not.toHaveProperty("title");
    expect(insertValues).not.toHaveProperty("title");
    expect(document).not.toHaveProperty("title");
  });

  it("evaluates a function defaultValue before routing it to the companion", async () => {
    const service = createQueryService();
    // A localized field may carry a function default `(data) => value`. It must
    // be evaluated, not copied as a function object (which a companion upsert
    // cannot bind), now that localized defaults flow through this path.
    const meta = siteSettingsMeta({
      localized: true,
      fields: [
        {
          name: "siteName",
          type: "text",
          localized: true,
          defaultValue: () => "Computed",
        },
      ],
    });

    const { document, localizedDefaults } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(localizedDefaults.siteName).toBe("Computed");
    expect(document.siteName).toBe("Computed");
  });

  it("drops a localized field that emits no storage column from the defaults", async () => {
    const service = createQueryService();
    // A `component` field is localized here but emits no companion column
    // (its descriptor is "skip"). Its default must not be routed to a phantom
    // companion or main column, which would fail the auto-create upsert.
    const meta = siteSettingsMeta({
      localized: true,
      fields: [
        {
          name: "siteName",
          type: "text",
          localized: true,
          defaultValue: "My Site",
        },
        { name: "hero", type: "component", localized: true, required: true },
      ],
    });

    const { localizedDefaults, insertValues } =
      await service.buildDefaultDocument(meta as unknown as SingleMeta);

    expect(localizedDefaults).toHaveProperty("siteName");
    expect(localizedDefaults).not.toHaveProperty("hero");
    expect(insertValues).not.toHaveProperty("hero");
  });

  it("returns empty localizedDefaults for a non-localized single", async () => {
    const service = createQueryService();
    const meta = siteSettingsMeta({
      fields: [{ name: "region", type: "text", defaultValue: "us" }],
    });

    const { insertValues, localizedDefaults } =
      await service.buildDefaultDocument(meta as unknown as SingleMeta);

    expect(localizedDefaults).toEqual({});
    expect(insertValues).toMatchObject({ region: "us" });
  });

  // A `defaultValue` function does not survive serialization to
  // `dynamic_singles.fields`, so the resolution must read it from the live
  // code-first config the registry exposes via `getCodeFirstFields`.
  it("resolves a defaultValue from the code-first config when the serialized meta lacks it", async () => {
    const registry = createMockSingleRegistry();
    const service = new SingleQueryService(
      createMockAdapter() as unknown as Ctor[0],
      createSilentLogger() as unknown as Ctor[1],
      registry as unknown as Ctor[2],
      createMockHookRegistry() as unknown as Ctor[3]
    );

    // Serialized meta: the function/structured defaults are gone.
    const meta = siteSettingsMeta({
      status: true,
      fields: [
        { name: "siteName", type: "text" },
        {
          name: "settings",
          type: "group",
          fields: [{ name: "private", type: "checkbox" }],
        },
      ],
    });

    // Live code-first fields still carry them.
    registry.getCodeFirstFields.mockReturnValue([
      { name: "siteName", type: "text", defaultValue: () => "Acme" },
      {
        name: "settings",
        type: "group",
        fields: [{ name: "private", type: "checkbox" }],
        defaultValue: () => ({ private: true }),
      },
    ]);

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    // The function default is resolved to its value (insertValues is keyed by
    // DB column name, so `siteName` -> `site_name`)...
    expect(insertValues).toMatchObject({ site_name: "Acme" });
    // ...and a structured default is JSON-encoded for its json-backed column,
    // parsing back to the real object rather than a stringified function.
    expect(typeof insertValues.settings).toBe("string");
    expect(JSON.parse(insertValues.settings as string)).toEqual({
      private: true,
    });
  });

  it("leaves an author's own title to its own default, which never sees the label as its value", async () => {
    const registry = createMockSingleRegistry();
    const service = new SingleQueryService(
      createMockAdapter() as unknown as Ctor[0],
      createSilentLogger() as unknown as Ctor[1],
      registry as unknown as Ctor[2],
      createMockHookRegistry() as unknown as Ctor[3]
    );
    const meta = siteSettingsMeta({
      fields: [
        { name: "title", type: "text" },
        { name: "intro", type: "text" },
      ],
    });
    // The author's own title (no system field was added in its place), whose
    // default reads the document built so far; `intro`'s reads the title.
    const seen: unknown[] = [];
    registry.getCodeFirstFields.mockReturnValue([
      {
        name: "title",
        type: "text",
        defaultValue: (data: Record<string, unknown>) => {
          seen.push(data.title);
          return data.title ?? "Heading";
        },
      },
      {
        name: "intro",
        type: "text",
        defaultValue: (data: Record<string, unknown>) =>
          `Under ${String(data.title)}`,
      },
    ]);

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(seen).toEqual([undefined]);
    expect(insertValues).toMatchObject({
      title: "Heading",
      intro: "Under Heading",
    });
  });

  it("passes logical (not JSON-stringified) prior values to a dependent default function", async () => {
    const registry = createMockSingleRegistry();
    const service = new SingleQueryService(
      createMockAdapter() as unknown as Ctor[0],
      createSilentLogger() as unknown as Ctor[1],
      registry as unknown as Ctor[2],
      createMockHookRegistry() as unknown as Ctor[3]
    );

    const meta = siteSettingsMeta({
      status: true,
      fields: [
        {
          name: "settings",
          type: "group",
          fields: [{ name: "private", type: "checkbox" }],
        },
        { name: "tier", type: "text" },
      ],
    });

    // `tier`'s default reads the earlier group value: it must see the object,
    // not the JSON string stored for `settings`'s json-backed column.
    registry.getCodeFirstFields.mockReturnValue([
      {
        name: "settings",
        type: "group",
        fields: [{ name: "private", type: "checkbox" }],
        defaultValue: () => ({ private: true }),
      },
      {
        name: "tier",
        type: "text",
        defaultValue: (data: { settings?: { private?: boolean } }) =>
          data.settings?.private ? "pro" : "free",
      },
    ]);

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(insertValues).toMatchObject({ tier: "pro" });
  });

  it("JSON-encodes a primitive default for a json-backed column", async () => {
    // A json column stores text (SQLite especially), so a primitive default like
    // `() => true` must be encoded to "true"; a raw boolean cannot be bound.
    const registry = createMockSingleRegistry();
    const service = new SingleQueryService(
      createMockAdapter() as unknown as Ctor[0],
      createSilentLogger() as unknown as Ctor[1],
      registry as unknown as Ctor[2],
      createMockHookRegistry() as unknown as Ctor[3]
    );

    const meta = siteSettingsMeta({
      fields: [{ name: "flags", type: "json" }],
    });
    registry.getCodeFirstFields.mockReturnValue([
      { name: "flags", type: "json", defaultValue: () => true },
    ]);

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(insertValues.flags).toBe("true");
  });

  it("keeps the serialized-meta default for a UI-created single (no code-first fields)", async () => {
    // getCodeFirstFields returns undefined by default in the mock, mirroring a
    // UI-created single; the serialized primitive default still applies.
    const service = createQueryService();
    const meta = siteSettingsMeta({
      fields: [{ name: "region", type: "text", defaultValue: "us" }],
    });

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    expect(insertValues).toMatchObject({ region: "us" });
  });

  it("rejects a password field that declares a defaultValue", async () => {
    // This path inserts the resolved value directly, bypassing the write path's
    // password hashing, so a password default would persist in plaintext; it
    // must be refused rather than stored.
    const registry = createMockSingleRegistry();
    const service = new SingleQueryService(
      createMockAdapter() as unknown as Ctor[0],
      createSilentLogger() as unknown as Ctor[1],
      registry as unknown as Ctor[2],
      createMockHookRegistry() as unknown as Ctor[3]
    );
    const meta = siteSettingsMeta({
      fields: [{ name: "secret", type: "password" }],
    });
    registry.getCodeFirstFields.mockReturnValue([
      { name: "secret", type: "password", defaultValue: () => "hunter2" },
    ]);

    let caught: unknown;
    try {
      await service.buildDefaultDocument(meta as unknown as SingleMeta);
    } catch (error) {
      caught = error;
    }
    // A validation error naming the password field, not the plaintext value in
    // the row that would otherwise be inserted.
    const publicData = (
      caught as { publicData?: { errors?: Array<{ code?: string }> } }
    )?.publicData;
    expect(publicData?.errors?.[0]?.code).toBe("PASSWORD_DEFAULT_UNSUPPORTED");
  });

  it("coerces a string date default to a Date for the timestamp column", async () => {
    // A timestamp column needs a Date; the ordinary write path coerces, and the
    // direct insert must too, or SQLite stores the string in an integer column.
    const registry = createMockSingleRegistry();
    const service = new SingleQueryService(
      createMockAdapter() as unknown as Ctor[0],
      createSilentLogger() as unknown as Ctor[1],
      registry as unknown as Ctor[2],
      createMockHookRegistry() as unknown as Ctor[3]
    );
    const meta = siteSettingsMeta({
      fields: [{ name: "launchAt", type: "date" }],
    });
    registry.getCodeFirstFields.mockReturnValue([
      {
        name: "launchAt",
        type: "date",
        defaultValue: () => "2026-01-01T00:00:00.000Z",
      },
    ]);

    const { insertValues } = await service.buildDefaultDocument(
      meta as unknown as SingleMeta
    );

    // insertValues is keyed by DB column name (launchAt -> launch_at).
    expect(insertValues.launch_at).toBeInstanceOf(Date);
    expect((insertValues.launch_at as Date).toISOString()).toBe(
      "2026-01-01T00:00:00.000Z"
    );
  });
});
