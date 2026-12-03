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
 * - a page that stops placing the form stops being listed.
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
import { afterEach, describe, expect, it } from "vitest";

import { FORM_SERVICE } from "../forms/providers";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";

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
function page(title: string, nodes: unknown[]) {
  return {
    title,
    slug: title.toLowerCase().replaceAll(" ", "-"),
    content: { formatVersion: 1, kind: "page", nodes },
    status: "published",
  };
}

let current: TestNextly | undefined;

afterEach(async () => {
  service = undefined;
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "the pages a provider's form is placed on (%s)",
  (dialect: TestDialect) => {
    it("lists each page placing the form once, and no other", async () => {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder(), providers],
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
      // Controls: another form, and the same ref from another provider.
      await create(page("Newsletter", [formBlock("d", "acme", "form-2")]));
      await create(page("Elsewhere", [formBlock("e", "other", "form-1")]));

      const placements = (
        service as FormProviderService & {
          placementsOf?: (
            provider: string,
            ref: string
          ) => Promise<{ pages: Array<{ id: string; title: string }> }>;
        }
      ).placementsOf;
      expect(typeof placements).toBe("function");
      const placed = await placements!("acme", "form-1");
      expect(placed.pages.map(entry => entry.title).sort()).toEqual([
        "Careers",
        "Contact",
      ]);
      expect(placed.pages.map(entry => entry.id).sort()).toEqual(
        [careers, contact].sort()
      );

      // Careers stops placing it.
      await t.nextly.update({
        collection: "pages",
        id: careers,
        data: { content: { formatVersion: 1, kind: "page", nodes: [] } },
        overrideAccess: true,
      } as never);
      const after = await placements!("acme", "form-1");
      expect(after.pages.map(entry => entry.title)).toEqual(["Contact"]);
    });
  }
);
