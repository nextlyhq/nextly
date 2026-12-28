/**
 * What an update removes of a field group is found before its transaction
 * opens, and the transaction never asks the pool.
 *
 * An update that clears a field-group field, or sends a list or a zone that
 * leaves stored instances out, removes them, and their translations are
 * judged inside the save's transaction, where a companion's readiness can only
 * be read. So the removals are found first, on the pool, with the companions
 * of everything they take resolved. Found inside the transaction instead, the
 * same reads wait for the one connection the transaction holds wherever the
 * pool has only one (PostgreSQL or MySQL sized to one), and the save stalls
 * until a timeout; on a larger pool it saves all the same. So the test watches
 * where each read is asked, not only whether the save completes.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { Nextly } from "../../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { FieldGroupMutationService } from "../services/field-group-mutation-service";
import { writeFieldGroupType } from "../storage/field-group-type-key";

type Doc = Record<string, unknown>;
type Method = (this: unknown, ...args: unknown[]) => Promise<unknown>;

const PAGES = "foundfirstpages";

/** One instance of the zone, typed as the zone stores it. */
function typed(data: Doc): Doc {
  const instance = { ...data };
  writeFieldGroupType(instance, "foundnote");
  return instance;
}

describe.each(getConfiguredTestDialects())(
  "a removal found before its transaction (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let trusted: Nextly;
    /** Each read of stored instances asked on the pool, and whether a transaction's save was running. */
    let poolReads: { method: string; inside: boolean }[] = [];

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "foundnote",
            localized: true,
            fields: [text({ name: "heading" })],
          }),
        ],
        collections: [
          defineCollection({
            slug: PAGES,
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "one", component: "foundnote" }),
              fieldGroup({
                name: "many",
                component: "foundnote",
                repeatable: true,
              }),
              fieldGroup({
                name: "zone",
                components: ["foundnote"],
                repeatable: true,
              }),
            ],
          }),
        ],
      } as never);
      trusted = new Nextly({ overrideAccess: true });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    afterEach(() => {
      vi.restoreAllMocks();
      poolReads = [];
    });

    /** Watches the pooled reads of stored instances, and the save run on a transaction. */
    function watch(): void {
      const proto = FieldGroupMutationService.prototype as unknown as Record<
        string,
        Method
      >;
      let inside = false;
      const record = (method: string, pooled: (args: unknown[]) => boolean) => {
        const original = proto[method];
        vi.spyOn(proto, method).mockImplementation(function (
          this: unknown,
          ...args: unknown[]
        ) {
          if (pooled(args)) poolReads.push({ method, inside });
          return original.apply(this, args);
        });
      };
      // A clear's discovery reads the field's instances with no transaction.
      record("instancesHeldBy", args => args[2] === undefined);
      // A list's or a zone's discovery reads its stored rows, always pooled.
      record("getExistingInstances", () => true);
      const save = proto.saveComponentDataInTransaction;
      vi.spyOn(proto, "saveComponentDataInTransaction").mockImplementation(
        async function (this: unknown, ...args: unknown[]) {
          inside = true;
          try {
            return await save.apply(this, args);
          } finally {
            inside = false;
          }
        }
      );
    }

    async function stored(): Promise<string> {
      const { item } = await trusted.create({
        collection: PAGES,
        data: {
          title: "Home",
          one: { heading: "one" },
          many: [{ heading: "a" }, { heading: "b" }],
          zone: [typed({ heading: "c" }), typed({ heading: "d" })],
        },
      } as never);
      return String((item as Doc).id);
    }

    const read = async (id: string) =>
      (await trusted.findByID({
        collection: PAGES,
        id,
        depth: 1,
      } as never)) as Doc;

    it("finds a cleared field's instances on the pool, before the transaction", async () => {
      const id = await stored();
      watch();
      await trusted.update({
        collection: PAGES,
        id,
        data: { one: null, _overwrite: true },
      } as never);

      expect(poolReads).toContainEqual({
        method: "instancesHeldBy",
        inside: false,
      });
      expect(poolReads.filter(r => r.inside)).toEqual([]);
      expect((await read(id)).one ?? null).toBeNull();
    });

    it("finds what a list and a zone leave out on the pool, before the transaction", async () => {
      const id = await stored();
      const before = await read(id);
      const keep = (field: string) => [(before[field] as Doc[])[0]];
      watch();
      await trusted.update({
        collection: PAGES,
        id,
        data: { many: keep("many"), zone: keep("zone"), _overwrite: true },
      } as never);

      expect(poolReads).toContainEqual({
        method: "getExistingInstances",
        inside: false,
      });
      expect(poolReads.filter(r => r.inside)).toEqual([]);
      const after = await read(id);
      expect((after.many as Doc[]).map(r => r.heading)).toEqual(["a"]);
      expect((after.zone as Doc[]).map(r => r.heading)).toEqual(["c"]);
    });
  }
);
