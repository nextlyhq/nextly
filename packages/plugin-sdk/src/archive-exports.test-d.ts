/**
 * Type-level test of `contributes.archive`, as the SDK types it. Checked by
 * `tsc --noEmit` (check-types).
 *
 * @experimental The declaration under test is experimental; this pins its
 *   shape as it stands, so a change to it is a change here too.
 *
 * What these pin: a declaration with every part compiles inside
 * `definePlugin`, and each function is handed what core hands it (the
 * plugin's context, a page with a JSON cursor, a batch with the import's ids);
 * a label is one of the six and nothing else; `export` and `import` are both
 * required and `sameSiteOnly` is only ever `true`; a cursor is JSON, so a run
 * can store it; an import answers nothing or the ids its rows have here; a
 * field type's reference is an id in a collection or a file's address; and
 * `rebuild` is told the run that ended. Each is an assertion the checker
 * evaluates, so widening a type fails here rather than at a plugin's start.
 */
import { expectTypeOf } from "vitest";

import {
  definePlugin,
  type JsonValue,
  type PluginArchiveBatch,
  type PluginArchiveDeclaration,
  type PluginArchiveEntity,
  type PluginArchiveFieldReference,
  type PluginArchiveIds,
  type PluginArchiveImported,
  type PluginArchiveLabel,
  type PluginArchivePage,
  type PluginArchiveRowLabel,
  type PluginArchiveRowLabels,
  type PluginArchiveRows,
  type PluginArchiveTable,
  type PluginContext,
  type PluginContributions,
  type PluginDataImported,
  type PluginFieldReference,
  type PluginReferenceShape,
} from "@nextlyhq/plugin-sdk";

/** Whether `K` must be present on `T`. */
type IsRequired<T, K extends keyof T> =
  object extends Pick<T, K> ? false : true;

const table: PluginArchiveTable = {
  labels: { id: "content", title: "content", token: "secret" },
  async export(ctx, page) {
    expectTypeOf(ctx).toEqualTypeOf<PluginContext>();
    expectTypeOf(page).toEqualTypeOf<PluginArchivePage>();
    expectTypeOf(page.cursor).toEqualTypeOf<JsonValue | null>();
    expectTypeOf(page.limit).toEqualTypeOf<number>();
    return { rows: [{ id: "a", title: "A" }], cursor: "a" };
  },
  async import(ctx, batch) {
    expectTypeOf(ctx).toEqualTypeOf<PluginContext>();
    expectTypeOf(batch).toEqualTypeOf<PluginArchiveBatch>();
    expectTypeOf(batch.rows).toEqualTypeOf<
      readonly Readonly<Record<string, unknown>>[]
    >();
    expectTypeOf(batch.ids).toEqualTypeOf<PluginArchiveIds>();
    expectTypeOf(batch.ids.id("posts", "a")).toEqualTypeOf<string>();
    expectTypeOf(batch.ids.address("/a.png")).toEqualTypeOf<string>();
    expectTypeOf(batch.ids.row("counters", 1)).toEqualTypeOf<
      string | number | undefined
    >();
  },
};

const counters: PluginArchiveTable = {
  labels: { id: "content", slug: "content" },
  naturalKey: ["slug"],
  export: async () => ({ rows: [], cursor: null }),
  import: async () => ({ ids: [[1, 7]] }),
};

const shape: PluginReferenceShape = {
  visit(value, at) {
    expectTypeOf(at).parameter(0).toEqualTypeOf<PluginFieldReference>();
    expectTypeOf(at).returns.toEqualTypeOf<string | undefined>();
    return value;
  },
};

const plugin = definePlugin({
  name: "@test/archive-types",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    archive: {
      tables: { counters, notes: table },
      derived: { tables: ["usage"], collections: ["cache"], singles: [] },
      columns: { users: { loyaltyPoints: "personal" } },
      references: { "item-links": shape },
      rebuild(ctx, imported) {
        expectTypeOf(ctx).toEqualTypeOf<PluginContext>();
        expectTypeOf(imported).toEqualTypeOf<PluginDataImported>();
      },
    },
  },
});

// The declaration is the `archive` key of the contributions core reads.
expectTypeOf(plugin.contributes?.archive).toEqualTypeOf<
  PluginArchiveDeclaration | undefined
>();
expectTypeOf<PluginContributions>().toHaveProperty("archive");

// A label is one of the six, and nothing else.
expectTypeOf<PluginArchiveLabel>().toEqualTypeOf<
  "content" | "settings" | "personal" | "credential" | "secret" | "runtime"
>();
const unlabelled: PluginArchiveTable = {
  // @ts-expect-error "public" is not a label: the assertion above pins why.
  labels: { id: "public" },
  export: async () => ({ rows: [], cursor: null }),
  import: async () => {},
};
void unlabelled;

// The helper's control: it tells an optional member from a required one.
expectTypeOf<IsRequired<{ a?: 1; b: 1 }, "a">>().toEqualTypeOf<false>();
expectTypeOf<IsRequired<{ a?: 1; b: 1 }, "b">>().toEqualTypeOf<true>();
// Both calls are required; labels too. A table archives only through both.
expectTypeOf<IsRequired<PluginArchiveTable, "export">>().toEqualTypeOf<true>();
expectTypeOf<IsRequired<PluginArchiveTable, "import">>().toEqualTypeOf<true>();
expectTypeOf<IsRequired<PluginArchiveTable, "labels">>().toEqualTypeOf<true>();
// Everything else in the declaration may be left out.
const nothingYet: PluginArchiveDeclaration = {};
void nothingYet;

// The shapes core reads and hands over, pinned in one assertion that a
// change to any of them fails (its message may name another member):
// `sameSiteOnly` is only ever `true`; a natural key is a list of column keys;
// a page's rows are records and its cursor JSON a run can store; an import
// answers nothing or the ids its rows have on this site; a field type's
// reference is an id in a collection or a file's address; and `rebuild` is
// told which run ended, and its kind.
interface CoreSees {
  sameSiteOnly: PluginArchiveTable["sameSiteOnly"];
  naturalKey: PluginArchiveTable["naturalKey"];
  cursor: PluginArchiveRows["cursor"];
  rows: PluginArchiveRows["rows"];
  imported: PluginArchiveImported;
  reference: PluginFieldReference;
  rebuildIsTold: PluginDataImported;
}
expectTypeOf<CoreSees>().toEqualTypeOf<{
  sameSiteOnly: true | undefined;
  naturalKey: readonly string[] | undefined;
  cursor: JsonValue | null;
  rows: readonly Readonly<Record<string, unknown>>[];
  imported: {
    readonly ids?: readonly (readonly [string | number, string | number])[];
  };
  reference: { collection: string; id: string } | { url: string };
  rebuildIsTold: { readonly runId: string; readonly kind: string };
}>();

// What a plugin labels beside its tables' columns, pinned the same way:
// a page is told where its rows are going; a row rule and a settings key
// answer one of the six labels or runtime a backup keeps; a table, a
// collection or a Single may be carried in backups only; a collection's
// fields are labelled by name, may be named as describing this site, and
// may hold ids through `{ collection }` or a visit; a reference shape may
// read lookups once per run with the plugin's context, which each visit is
// handed.
interface LabelsSee {
  profile: PluginArchivePage["profile"];
  rowLabel: PluginArchiveRowLabel;
  decidedBy: PluginArchiveRowLabels["decidedBy"];
  tableKept: PluginArchiveTable["keptInBackups"];
  entity: PluginArchiveEntity;
  fieldReference: PluginArchiveFieldReference;
  settings: PluginArchiveDeclaration["settings"];
  prepareTakes: Parameters<NonNullable<PluginReferenceShape["prepare"]>>;
  visitIsHanded: Parameters<PluginReferenceShape["visit"]>[2];
}
expectTypeOf<LabelsSee>().toEqualTypeOf<{
  profile:
    | { readonly kind: "export"; readonly includePersonal: boolean }
    | { readonly kind: "backup" };
  rowLabel:
    | PluginArchiveLabel
    | { readonly label: "runtime"; readonly keptInBackups: true };
  decidedBy: string;
  tableKept: true | undefined;
  entity: {
    readonly label?: PluginArchiveLabel;
    readonly fields?: Readonly<Record<string, PluginArchiveLabel>>;
    readonly siteSpecific?: readonly string[];
    readonly keptInBackups?: true;
    readonly references?: Readonly<Record<string, PluginArchiveFieldReference>>;
  };
  fieldReference: { readonly collection: string } | PluginReferenceShape;
  settings: Readonly<Record<string, PluginArchiveRowLabel>> | undefined;
  prepareTakes: [PluginContext];
  visitIsHanded: unknown;
}>();

// Every new part together compiles inside `definePlugin`.
const labelled = definePlugin({
  name: "@test/archive-labels",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    archive: {
      tables: {
        options: {
          labels: {},
          rows: {
            decidedBy: "key",
            labelFor: key =>
              key === "starter"
                ? { label: "runtime", keptInBackups: true }
                : "settings",
          },
          export: async (_ctx, page) => {
            expectTypeOf(page.profile.kind).toEqualTypeOf<
              "export" | "backup"
            >();
            return { rows: [], cursor: null };
          },
          import: async () => {},
        },
        fragments: {
          labels: { id: "runtime" },
          keptInBackups: true,
          export: async () => ({ rows: [], cursor: null }),
          import: async () => {},
        },
      },
      collections: {
        submissions: { label: "personal" },
        items: {
          label: "content",
          fields: { ownerEmail: "personal" },
          siteSpecific: ["verification"],
          references: { formId: { collection: "forms" }, links: shape },
        },
      },
      singles: { site: { label: "settings", keptInBackups: true } },
      settings: {
        report: "runtime",
        starter: { label: "runtime", keptInBackups: true },
      },
    },
  },
});
void labelled;
