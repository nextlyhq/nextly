/**
 * The Forms admin reads where a form is placed from the page builder's
 * `forms` service, and works unchanged without the page builder.
 *
 * What separates a correct implementation from the plausible broken ones:
 * - the service is asked about THIS provider's form, by its entry id, as the
 *   person asking (a read made as the system would name pages the person may
 *   not open);
 * - without the page builder the routes answer "not available", rather than
 *   failing or claiming the form is on no page;
 * - a person who may not read forms is refused.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import type {
  FormAccess,
  FormPlacements,
  FormProvider,
} from "@nextlyhq/plugin-sdk/blocks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { formBuilder } from "../plugin";

const ORIGIN = "http://localhost";
const PLUGIN = "@nextlyhq/plugin-form-builder";

/** What the stand-in page builder was asked, this boot. */
const asked: Array<{ provider: string; ref: string; access: FormAccess }> = [];

const PLACED: FormPlacements = {
  pages: [
    { collection: "pages", id: "p1", title: "Contact", published: true },
    { collection: "pages", id: "p2", title: "Careers", published: false },
  ],
  layouts: [
    {
      collection: "layouts",
      id: "l1",
      title: "Main",
      published: true,
      siteDefault: true,
      editHref: "/admin/collections/layouts/l1/in-builder",
    },
  ],
  hidden: 1,
  hiddenLayouts: 0,
  complete: true,
};

/** A page builder offering its `forms` service, answering where forms are. */
const pageBuilderStandIn = definePlugin({
  name: "@nextlyhq/plugin-page-builder",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    services: {
      forms: () => ({
        register: (_provider: FormProvider) => undefined,
        placementsOf: async (
          provider: string,
          ref: string,
          options: { access: FormAccess }
        ) => {
          asked.push({ provider, ref, access: options.access });
          return PLACED;
        },
        countPlacements: async (provider: string, refs: readonly string[]) =>
          new Map(
            refs.map(ref => [
              ref,
              {
                count: provider === "forms" ? 3 : 0,
                layouts: 1,
                complete: ref !== "b",
              },
            ])
          ),
      }),
    },
  },
} as never);

let current: TestNextly | undefined;

afterEach(async () => {
  asked.length = 0;
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect, withPageBuilder: boolean) {
  const fb = formBuilder({});
  current = await createTestNextly({
    dialect,
    plugins: withPageBuilder ? [pageBuilderStandIn, fb.plugin] : [fb.plugin],
    seedPublic: true,
  });
  const t = current;
  /** A person, and the session cookie they are signed in with. */
  const person = async (name: string) => {
    const created = await t.nextly.users.create({
      email: `${name}@example.com`,
      password: "Password123!",
      data: { name, isActive: true },
    });
    const userId = String(created.item.id);
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: `${name}@example.com`,
        name,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET ?? ""
    );
    return { userId, cookie: `nextly_session=${token}` };
  };
  // The instance's first user is its super-admin; the second holds no role.
  const owner = await person("owner");
  const nobody = await person("nobody");
  const formId = String(
    (
      await t.nextly.create({
        collection: "forms",
        data: {
          name: "Contact",
          slug: "contact",
          status: "published",
          fields: [{ type: "text", name: "name", label: "Name" }],
        },
      })
    ).item.id
  );
  const call = async (path: string, cookie: string) => {
    const [pathname = "", query = ""] = path.split("?");
    const segments = ["plugins", PLUGIN, ...pathname.split("/")];
    const res = await createDynamicHandlers().GET(
      new Request(
        `${ORIGIN}/admin/api/${segments.join("/")}${query ? `?${query}` : ""}`,
        { headers: { origin: ORIGIN, cookie } }
      ),
      { params: Promise.resolve({ params: segments }) }
    );
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>,
    };
  };
  return { owner, nobody, formId, call };
}

describe.each(getConfiguredTestDialects())(
  "where a form is placed (%s)",
  dialect => {
    it("asks the page builder about this form, as the person asking", async () => {
      const { owner, nobody, formId, call } = await boot(dialect, true);

      const placed = await call(`forms/${formId}/placements`, owner.cookie);
      expect(placed.status).toBe(200);
      expect(placed.body).toMatchObject({ available: true, ...PLACED });
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({ provider: "forms", ref: formId });
      expect(asked[0]!.access).toMatchObject({
        as: "user",
        user: { id: owner.userId },
      });
      // The caller as the dispatcher resolves them, roles included, so a
      // title's read rule judges them as their own admin reads do.
      const asker = asked[0]!.access as { user: { roles?: unknown } };
      expect(Array.isArray(asker.user.roles)).toBe(true);

      const counts = await call("form-placements?ids=a,b", owner.cookie);
      expect(counts.body).toMatchObject({
        available: true,
        counts: {
          a: { count: 3, layouts: 1, complete: true },
          b: { count: 3, layouts: 1, complete: false },
        },
      });

      expect(
        (await call(`forms/${formId}/placements`, nobody.cookie)).status
      ).toBe(403);
    });

    it("says it cannot tell without the page builder, and nothing breaks", async () => {
      const { owner, formId, call } = await boot(dialect, false);
      const placed = await call(`forms/${formId}/placements`, owner.cookie);
      expect(placed).toEqual({ status: 200, body: { available: false } });
      const counts = await call("form-placements?ids=a", owner.cookie);
      expect(counts).toEqual({ status: 200, body: { available: false } });
    });
  }
);
