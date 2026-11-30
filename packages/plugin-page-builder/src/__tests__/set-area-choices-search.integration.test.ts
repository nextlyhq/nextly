/**
 * A header or footer picker's search past the first components listed, end
 * to end through the route: what is typed is matched literally (a `%` or
 * `_` is a character to find, not a wildcard), and only as the caller, so a
 * search finds nothing the caller could not already list.
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import {
  SET_AREA_CHOICES_ROUTE_PATH,
  setAreaChoicesPath,
  type SetAreaChoicesResponse,
} from "../set-area-choices-contract";

const ORIGIN = "http://localhost";

describe.each(getConfiguredTestDialects())(
  "a picker's search of the components (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      return current;
    }

    async function person(t: TestNextly, name: string): Promise<string> {
      const created = await t.nextly.users.create({
        email: `${name}@example.com`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return created.item.id;
    }

    let roles = 0;
    async function grant(t: TestNextly, userId: string, slugs: string[]) {
      const permissions = await t.nextly.permissions.find({ limit: 500 });
      const ids = slugs.map(slug => {
        const found = permissions.items.find(item => item.slug === slug);
        if (found === undefined) throw new Error(`${slug} is not seeded`);
        return found.id;
      });
      roles += 1;
      const role = await t.nextly.roles.create({
        data: { name: `Role ${roles}`, slug: `r-${roles}`, permissionIds: ids },
      });
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(userId, role.item.id);
      expect(assigned.success).toBe(true);
    }

    async function sessionOf(t: TestNextly, userId: string): Promise<string> {
      const user = await t.nextly.users.findByID({ id: userId });
      if (user === null) throw new Error(`no user ${userId}`);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    async function search(
      cookie: string,
      typed: string
    ): Promise<{ status: number; body: SetAreaChoicesResponse }> {
      const handlers = createDynamicHandlers();
      const sub = SET_AREA_CHOICES_ROUTE_PATH.split("/").filter(Boolean);
      const path = setAreaChoicesPath("header", { search: typed });
      const url = `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}${path}`;
      const response = await handlers.GET(
        new Request(url, { headers: { cookie, origin: ORIGIN } }),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? {} : JSON.parse(text)) as SetAreaChoicesResponse,
      };
    }

    async function component(t: TestNextly, title: string, slug: string) {
      await t.nextly.create({
        collection: "components",
        data: {
          title,
          slug,
          content: { formatVersion: 1, kind: "component", nodes: [] },
          status: "published",
        },
        overrideAccess: true,
      });
    }

    it("matches a typed % and _ literally, not as wildcards", async () => {
      const t = await boot();
      await component(t, "100% header", "percent-header");
      await component(t, "Plain header", "plain-header");
      await component(t, "top_bar", "underscore-bar");
      await component(t, "topXbar", "x-bar");
      await person(t, "owner");
      const editor = await person(t, "editor");
      await grant(t, editor, ["read-components"]);
      const cookie = await sessionOf(t, editor);

      const percent = await search(cookie, "%");
      expect(percent.status, JSON.stringify(percent.body)).toBe(200);
      expect(percent.body.items.map(item => item.title)).toEqual([
        "100% header",
      ]);
      const underscore = await search(cookie, "top_bar");
      expect(underscore.body.items.map(item => item.title)).toEqual([
        "top_bar",
      ]);
    });

    it("finds nothing for a caller who may not list the components", async () => {
      const t = await boot();
      await component(t, "100% header", "percent-header");
      await person(t, "owner");
      const blind = await person(t, "blind");
      await grant(t, blind, ["read-layouts"]);

      const answer = await search(await sessionOf(t, blind), "header");

      expect(answer.status).toBe(403);
    });
  }
);
