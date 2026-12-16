/**
 * Where a provider's form is placed: the page builder answers a form
 * provider, through its cross-plugin `forms` service, which pages place one
 * of its forms, so the provider can say "Used on N pages" and list them
 * before its form is deleted or unpublished.
 *
 * What separates a correct answer from the plausible broken ones:
 * - only pages whose Form block names THIS provider's form `ref` are listed
 *   (a page placing another form, or the same ref from another provider, is
 *   not: an answer that matched on the ref alone would list it);
 * - each page is listed once, however many times it places the form;
 * - a page that stops placing the form stops being listed;
 * - a person who may not read the pages is told how many, never their names;
 * - a page is named as its collection names its entries (`useAsTitle`);
 * - a header & footer set placing the form through a component is listed as
 *   a set, apart from the pages, and the site's default is said to be it;
 * - a Single placing the form (a homepage, most often) is named by its label
 *   for someone who may read it, and counted for someone who may not.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import type {
  FormProvider,
  FormProviderService,
} from "@nextlyhq/plugin-sdk/blocks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, defineSingle, text } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { LAYOUTS_SLUG } from "../collections/layouts";
import { ensureDefaultLayout } from "../default-layout/ensure-default";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  writeLayoutSettings,
} from "../default-layout/store";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { formUsageIndex } from "../form-usage";
import { FORM_SERVICE } from "../forms/providers";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { USAGE_BACKFILL_JOB } from "../usage-backfill-job";
import {
  USAGE_HEALTH_SERVICE,
  type UsageHealthService,
} from "../usage-health-service";
import { indexIsWhole } from "../usage-index-health";

/** A provider with no forms of its own to read: only its id matters here. */
function provider(id: string): FormProvider {
  return {
    id,
    label: id,
    list: async () => [],
    describe: async () => ({ unavailable: "missing" }),
    accept: async () => ({ kind: "sent" }),
  };
}

/** The `forms` service the providers registered through, this boot. */
let service: FormProviderService | undefined;

const providers = definePlugin({
  name: "@test/form-placements-providers",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init: ctx => {
    service = ctx.services.plugins[PAGE_BUILDER_PLUGIN_NAME]?.[
      FORM_SERVICE
    ] as FormProviderService;
    service.register(provider("acme"));
    service.register(provider("other"));
  },
} as never);

/** A Form block placing `provider`'s form `ref`. */
function formBlock(id: string, provider: string, ref: string) {
  return {
    id,
    type: "core/form",
    version: 2,
    props: { form: { provider, ref } },
  };
}

/** A page whose content is `nodes`. */
function page(title: string, nodes: unknown[], status = "published") {
  return {
    title,
    slug: title.toLowerCase().replaceAll(" ", "-"),
    content: { formatVersion: 1, kind: "page", nodes },
    status,
  };
}

let current: TestNextly | undefined;

/** A collection naming its entries by `heading`, which no convention guesses. */
const ARTICLES = "fp_articles";
const articles = defineCollection({
  slug: ARTICLES,
  admin: { useAsTitle: "heading" },
  fields: [
    text({ name: "heading" }),
    { name: "content", type: BLOCKS_TYPE } as never,
  ],
});

/** A Single holding blocks, as a site's homepage often is. */
const HOME = "fp_home";
const home = defineSingle({
  slug: HOME,
  label: { singular: "Homepage" },
  fields: [{ name: "content", type: BLOCKS_TYPE } as never],
});

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

/** A person on the instance; the first made is its super-admin. */
async function person(t: TestNextly, name: string) {
  return {
    as: "user" as const,
    user: {
      id: String(
        (
          await t.nextly.users.create({
            email: `${name}@example.com`,
            password: "Password123!",
            data: { name, isActive: true },
          })
        ).item.id
      ),
    } as never,
  };
}

/**
 * The form index swept over every stored document by the plugin's own
 * backfill job, until it says it is whole: a site's pages from before the
 * index existed are recorded the same way.
 */
async function indexSettled(plugin: ReturnType<typeof pageBuilder>) {
  const job = plugin.contributes?.jobs?.find(
    entry => entry.slug === USAGE_BACKFILL_JOB
  );
  const health = plugin.contributes?.services?.[USAGE_HEALTH_SERVICE]?.() as
    | UsageHealthService
    | undefined;
  if (job === undefined || health === undefined) {
    throw new Error("the page builder contributed no backfill job");
  }
  for (let tick = 0; tick < 20; tick += 1) {
    if (indexIsWhole(await health.read(formUsageIndex))) return;
    await job.handler(
      null as never,
      {
        user: null,
        now: new Date(),
        deadline: new Date(Date.now() + 60_000),
        content: {},
      } as never
    );
  }
  throw new Error("the form usage index never became whole");
}

afterEach(async () => {
  service = undefined;
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "the pages a provider's form is placed on (%s)",
  (dialect: TestDialect) => {
    it("lists each page placing the form once, and no other", async () => {
      const plugin = pageBuilder();
      current = await createTestNextly({
        dialect,
        plugins: [plugin, providers],
        seedPublic: true,
      });
      const t = current;
      const create = async (data: Record<string, unknown>) =>
        String(
          (
            (await t.nextly.create({
              collection: "pages",
              data,
              overrideAccess: true,
            })) as { item: { id: string | number } }
          ).item.id
        );
      const contact = await create(
        page("Contact", [
          formBlock("a", "acme", "form-1"),
          // Twice on one page: still one page.
          formBlock("b", "acme", "form-1"),
        ])
      );
      const careers = await create(
        page("Careers", [formBlock("c", "acme", "form-1")])
      );
      // Only in draft: placed all the same, and named as a draft.
      const drafted = await create(
        page("Drafted", [formBlock("f", "acme", "form-1")], "draft")
      );
      // Controls: another form, and the same ref from another provider.
      await create(page("Newsletter", [formBlock("d", "acme", "form-2")]));
      await create(page("Elsewhere", [formBlock("e", "other", "form-1")]));

      const owner = await person(t, "owner");
      const nobody = await person(t, "nobody");
      const placements = (provider: string, ref: string, access = owner) =>
        service!.placementsOf(provider, ref, { access });

      // Before the site's pages are all recorded, the answer is a floor.
      expect((await placements("acme", "form-1")).complete).toBe(false);
      await indexSettled(plugin);

      const placed = await placements("acme", "form-1");
      expect(placed.pages.map(entry => entry.title).sort()).toEqual([
        "Careers",
        "Contact",
        "Drafted",
      ]);
      expect(placed.pages.map(entry => entry.id).sort()).toEqual(
        [careers, contact, drafted].sort()
      );
      expect(
        placed.pages.find(entry => entry.title === "Drafted")?.published
      ).toBe(false);
      expect(
        placed.pages.find(entry => entry.title === "Contact")?.published
      ).toBe(true);
      expect(placed).toMatchObject({ hidden: 0, complete: true });
      expect(
        (
          await service!.countPlacements("acme", ["form-1", "form-2", "none"])
        ).get("form-1")
      ).toEqual({ count: 3, layouts: 0, complete: true });

      // Someone who may not read the pages: counted, not named.
      const unseen = await placements("acme", "form-1", nobody);
      expect(unseen).toMatchObject({ pages: [], hidden: 3 });

      // Careers stops placing it.
      await t.nextly.update({
        collection: "pages",
        id: careers,
        data: {
          content: { formatVersion: 1, kind: "page", nodes: [] },
          status: "published",
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      const after = await placements("acme", "form-1");
      expect(after.pages.map(entry => entry.title).sort()).toEqual([
        "Contact",
        "Drafted",
      ]);
    });

    it("names a page as its collection does, and lists the sets placing the form", async () => {
      const plugin = pageBuilder();
      current = await createTestNextly({
        dialect,
        plugins: [plugin, providers],
        collections: [articles],
        seedPublic: true,
      });
      const t = current;
      // The boot waited for its own seed, so the default is settled here
      // and the case begins from it rather than racing it.
      await ensureDefaultLayout({
        nextly: t.nextly,
        slugs: SLUGS,
        warn: () => {},
      });
      const owner = await person(t, "owner");
      const nobody = await person(t, "nobody");
      const create = async (
        collection: string,
        data: Record<string, unknown>
      ) =>
        idOf(await t.nextly.create({ collection, data, overrideAccess: true }));

      await create(ARTICLES, {
        heading: "Launch notes",
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [formBlock("a", "acme", "form-9")],
        },
      });
      const signup = await create("components", {
        title: "Signup strip",
        slug: "signup-strip",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [formBlock("c", "acme", "form-9")],
        },
        status: "published",
      });
      // Unrelated: a set whose header places no form.
      const plain = await create("components", {
        title: "Plain",
        slug: "plain",
        content: { formatVersion: 1, kind: "component", nodes: [] },
        status: "published",
      });
      const set = (slug: string, component: string, status: string) =>
        create(LAYOUTS_SLUG, {
          title: slug,
          slug,
          areas: [{ area: "footer", component }],
          status,
        });
      const everywhere = await set("Everywhere", signup, "published");
      await set("Unfinished", signup, "draft");
      await set("Quiet", plain, "published");
      await writeLayoutSettings(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        { defaultLayout: everywhere }
      );
      await indexSettled(plugin);

      const placed = await service!.placementsOf("acme", "form-9", {
        access: owner,
      });
      expect(placed.pages.map(entry => entry.title)).toEqual(["Launch notes"]);
      expect(
        placed.layouts.map(({ title, published, siteDefault }) => ({
          title,
          published,
          siteDefault: siteDefault === true,
        }))
      ).toEqual([
        { title: "Everywhere", published: true, siteDefault: true },
        { title: "Unfinished", published: false, siteDefault: false },
      ]);
      expect(placed.layouts[0]?.editHref).toContain(everywhere);
      expect(placed).toMatchObject({
        hidden: 0,
        hiddenLayouts: 0,
        complete: true,
      });
      expect(
        (await service!.countPlacements("acme", ["form-9"])).get("form-9")
      ).toEqual({ count: 1, layouts: 2, complete: true });

      // Someone who may open neither: counted, not named.
      const unseen = await service!.placementsOf("acme", "form-9", {
        access: nobody,
      });
      expect(unseen).toMatchObject({
        pages: [],
        layouts: [],
        hidden: 1,
        hiddenLayouts: 2,
      });
    });

    it("names a Single placing the form for a reader, and counts it for anyone else", async () => {
      const plugin = pageBuilder();
      current = await createTestNextly({
        dialect,
        plugins: [plugin, providers],
        singles: [home],
        seedPublic: true,
      });
      const t = current;
      const owner = await person(t, "owner");
      const nobody = await person(t, "nobody");
      await t.nextly.updateSingle({
        slug: HOME,
        data: {
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [formBlock("h", "acme", "form-7")],
          },
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      await indexSettled(plugin);

      const placed = await service!.placementsOf("acme", "form-7", {
        access: owner,
      });
      expect(placed.pages).toEqual([
        {
          collection: HOME,
          id: null,
          title: "Homepage",
          published: true,
          single: true,
        },
      ]);
      expect(placed).toMatchObject({ hidden: 0, complete: true });

      const unseen = await service!.placementsOf("acme", "form-7", {
        access: nobody,
      });
      expect(unseen).toMatchObject({ pages: [], hidden: 1 });
    });
  }
);
