/**
 * A write that changes only an entry's status is a publish or an unpublish,
 * judged by that permission and rule alone; a write that also names a field
 * needs update for it, whatever the value.
 *
 * Each case is asked as a caller who may publish and not update, on every path
 * a status write takes: REST, the Direct API, a plugin's services, a batch, an
 * update by query and a Single. The status alone goes through; the same write
 * naming one field is refused and writes nothing, the status included.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { resetSessionStandingForTests } from "../../../auth/session/session-standing";
import { defineCollection, defineSingle, text } from "../../../config";
import type { ApiKeyService } from "../../auth/services/api-key-service";
import { Nextly } from "../../../direct-api/nextly";
import { NextlyError } from "../../../errors/nextly-error";
import { resetHookRegistry } from "../../../hooks/hook-registry";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionsHandler } from "../../../services/collections-handler";

type PluginServices = PluginContext["services"];

const POSTS = "posts";
/** No draft/published lifecycle; its `status` is an ordinary field. */
const NOTES = "notes";
const HOME = "home";
/** Its update rule answers a filter. */
const FILTERED = "filtered";
/** May read, publish and unpublish, and not update. */
const PUBLISHER = "publisher-1";
/** May read and update posts and notes, and not publish. */
const EDITOR = "editor-1";
/** May read, and not update, publish or unpublish. */
const READER = "reader-1";
/** May not even read posts. */
const STRANGER = "stranger-1";

/** A system column's value no hook should be handed from a status-only body. */
const SENT_SYSTEM_VALUE = "1999-01-01T00:00:00.000Z";

let current: TestNextly | undefined;
let services: PluginServices | undefined;
/** The data each update's hooks were handed, in order. */
let handedToHooks: unknown[] = [];
/** How often each counted rule was asked. */
let ruleAsks = { filteredUpdate: 0, filteredPublish: 0, homePublish: 0 };
/** Whether the filtered collection's publish rule refuses the first ask. */
let refuseFirstPublish = false;
/** How many transactions a case's wrapped adapter has open. */
let transactionDepth = 0;
/** For each ask of the filtered publish rule, whether a transaction was open. */
let publishAskedInside: boolean[] = [];
/**
 * How a `beforeChange` hook rewrites an update, if at all: it names a field,
 * keeping the status or dropping it.
 */
let hookEdits: "keeps-status" | "drops-status" | undefined;
/** The value the rewriting hook sets. */
const SET_BY_A_HOOK = "set by a hook";

/** Rewrites `data` as {@link hookEdits} says, naming `field`. */
function editByHook(data: Record<string, unknown>, field: string): void {
  if (hookEdits === undefined) return;
  data[field] = SET_BY_A_HOOK;
  if (hookEdits === "drops-status") delete data.status;
}

afterEach(async () => {
  resetSessionStandingForTests();
  await current?.destroy();
  current = undefined;
  services = undefined;
  vi.restoreAllMocks();
  handedToHooks = [];
  ruleAsks = { filteredUpdate: 0, filteredPublish: 0, homePublish: 0 };
  refuseFirstPublish = false;
  transactionDepth = 0;
  publishAskedInside = [];
  hookEdits = undefined;
  // Single hooks register into the global registry.
  resetHookRegistry();
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const probe = definePlugin({
    name: "@test/status-write-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    init: c => {
      services = c.services;
    },
  });
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        hooks: {
          beforeOperation: [
            ({ operation, args }) => {
              if (operation === "update") {
                handedToHooks.push((args as { data?: unknown }).data);
              }
              return args;
            },
          ],
          beforeChange: [
            context => {
              if (context.operation === "update") {
                editByHook(context.data as Record<string, unknown>, "title");
              }
              return context.data;
            },
          ],
        },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: NOTES,
        fields: [text({ name: "title" }), text({ name: "status" })],
      }),
      defineCollection({
        slug: FILTERED,
        status: true,
        // An update rule answering a filter, which no write applies: an edit
        // is refused, whoever asks.
        access: {
          update: (() => {
            ruleAsks.filteredUpdate += 1;
            return { title: { equals: "never" } };
          }) as never,
          publish: () => {
            ruleAsks.filteredPublish += 1;
            publishAskedInside.push(transactionDepth > 0);
            return !(refuseFirstPublish && ruleAsks.filteredPublish === 1);
          },
        },
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: HOME,
        status: true,
        // Allows, and counts how often it is asked.
        access: {
          publish: () => {
            ruleAsks.homePublish += 1;
            return true;
          },
        },
        hooks: {
          beforeChange: [
            context => {
              handedToHooks.push(context.data);
              editByHook(context.data as Record<string, unknown>, "headline");
              return context.data;
            },
          ],
        },
        fields: [text({ name: "headline" })],
      }),
    ],
    plugins: [probe],
  });
  // A code rule only narrows the permission; these callers hold exactly what
  // their names say, so the gates decide.
  await userWhoMay(current, PUBLISHER, "read", [POSTS, NOTES, HOME]);
  await grantTo(current, PUBLISHER, "publish", [POSTS, NOTES, HOME]);
  await grantTo(current, PUBLISHER, "unpublish", [POSTS, NOTES, HOME]);
  await userWhoMay(current, EDITOR, "read", [POSTS, NOTES]);
  await grantTo(current, EDITOR, "update", [POSTS, NOTES]);
  await userWhoMay(current, MAINTAINER, "read", [FILTERED]);
  for (const action of ["update", "publish"]) {
    await grantTo(current, MAINTAINER, action, [FILTERED]);
  }
  return current;
}

/** Localized, with a publish rule refusing anything that involves French. */
const FRENCH_INVOLVED = "frenchinvolved";
const FRENCH_INVOLVED_HOME = "frenchinvolvedhome";
/** May read, update, publish and unpublish. */
const MAINTAINER = "maintainer-1";

/**
 * A site in three languages whose publish rule refuses any publish told it
 * involves French, so a publish of every language with no French going live
 * is allowed and one with French is refused.
 */
async function bootLocalized(dialect: TestDialect): Promise<TestNextly> {
  const frenchRefused = ({ locales }: { locales: readonly string[] }) =>
    !locales.includes("fr");
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
    collections: [
      defineCollection({
        slug: FRENCH_INVOLVED,
        localized: true,
        status: true,
        access: { publish: frenchRefused },
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: FRENCH_INVOLVED_HOME,
        localized: true,
        status: true,
        access: { publish: frenchRefused },
        fields: [text({ name: "headline" })],
      }),
    ],
  });
  const both = [FRENCH_INVOLVED, FRENCH_INVOLVED_HOME];
  await userWhoMay(current, PUBLISHER, "read", both);
  await grantTo(current, PUBLISHER, "publish", both);
  await userWhoMay(current, MAINTAINER, "read", both);
  for (const action of ["update", "publish", "unpublish"]) {
    await grantTo(current, MAINTAINER, action, both);
  }
  return current;
}

const trusted = () => new Nextly({ overrideAccess: true });
const as = (id: string) =>
  new Nextly({ overrideAccess: false, user: { id } as never });
const asPlugin = (id: string) =>
  ({ as: "user", user: { id } }) as unknown as Record<string, never>;

function pluginServices(): PluginServices {
  if (!services) {
    throw NextlyError.internal({
      logContext: { reason: "test-plugin-init-did-not-run" },
    });
  }
  return services;
}

async function draft(collection: string, title: string): Promise<string> {
  const { item } = await trusted().create({
    collection,
    data: { title, status: "draft" },
  } as never);
  return String((item as { id: unknown }).id);
}

async function stored(
  collection: string,
  id: string
): Promise<{ title?: unknown; status?: unknown }> {
  return (await trusted().findByID({ collection, id } as never)) as {
    title?: unknown;
    status?: unknown;
  };
}

/** A REST write as `userId`, answered with its response. */
async function restResponse(
  userId: string,
  method: "PATCH" | "POST",
  path: string[],
  body: unknown,
  query = ""
): Promise<Response> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.test`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const handlers = createDynamicHandlers() as unknown as Record<
    string,
    (request: Request, context: unknown) => Promise<Response>
  >;
  const res = await handlers[method]!(
    new Request(`http://localhost/api/${path.join("/")}${query}`, {
      method,
      headers: {
        cookie: `nextly_session=${token}`,
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  return res;
}

/** A REST write as `userId`, answered with its status. */
async function rest(
  userId: string,
  method: "PATCH" | "POST",
  path: string[],
  body: unknown,
  query = ""
): Promise<number> {
  return (await restResponse(userId, method, path, body, query)).status;
}

/** A REST write as `userId`, answered with its status and error message. */
async function restRefusal(
  userId: string,
  path: string[],
  body: unknown
): Promise<{ status: number; message: unknown }> {
  const res = await restResponse(userId, "PATCH", path, body);
  const json = (await res.json()) as { error?: { message?: unknown } };
  return { status: res.status, message: json.error?.message };
}

describe.each(getConfiguredTestDialects())(
  "a status-only write is judged by its own permission (%s)",
  dialect => {
    it("publishes over REST, and refuses the same PATCH naming a field", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      const entry = ["collections", POSTS, "entries", id];

      expect(
        await rest(PUBLISHER, "PATCH", entry, {
          status: "draft",
          title: "edited",
          _overwrite: true,
        })
      ).toBe(403);
      expect(await stored(POSTS, id)).toMatchObject({
        title: "t",
        status: "draft",
      });

      expect(
        await rest(PUBLISHER, "PATCH", entry, {
          status: "published",
          _overwrite: true,
        })
      ).toBe(200);
      expect((await stored(POSTS, id)).status).toBe("published");
    });

    it("publishes through the Direct API, and refuses a write naming a field", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");

      await expect(
        as(PUBLISHER).update({
          collection: POSTS,
          id,
          data: { status: "published", title: "edited", _overwrite: true },
        } as never)
      ).rejects.toThrow();
      expect(await stored(POSTS, id)).toMatchObject({
        title: "t",
        status: "draft",
      });

      await as(PUBLISHER).update({
        collection: POSTS,
        id,
        data: { status: "published", _overwrite: true },
      } as never);
      expect((await stored(POSTS, id)).status).toBe("published");
    });

    it("publishes through a plugin's services, and refuses a write naming a field", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      const collections = pluginServices().collections;

      await expect(
        collections.updateEntry(
          POSTS,
          id,
          { status: "published", title: "edited", _overwrite: true },
          asPlugin(PUBLISHER)
        )
      ).rejects.toThrow();
      expect(await stored(POSTS, id)).toMatchObject({
        title: "t",
        status: "draft",
      });

      await collections.updateEntry(
        POSTS,
        id,
        { status: "published", _overwrite: true },
        asPlugin(PUBLISHER)
      );
      expect((await stored(POSTS, id)).status).toBe("published");
    });

    it("judges each row of a batch: the status-only row goes, the edited row writes nothing", async () => {
      await boot(dialect);
      const plain = await draft(POSTS, "plain");
      const edited = await draft(POSTS, "edited-row");

      const result = await pluginServices().collections.updateMany(
        POSTS,
        [
          { id: plain, data: { status: "published", _overwrite: true } },
          {
            id: edited,
            data: { status: "published", title: "changed", _overwrite: true },
          },
        ],
        asPlugin(PUBLISHER)
      );

      expect(result.successful).toBe(1);
      expect(result.failed).toBe(1);
      expect((await stored(POSTS, plain)).status).toBe("published");
      expect(await stored(POSTS, edited)).toMatchObject({
        title: "edited-row",
        status: "draft",
      });
    });

    it("publishes by query, and refuses an update by query naming a field", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      const where = { id: { equals: id } };

      // Refused for the field it names, not for want of a version.
      await expect(
        as(PUBLISHER).update({
          collection: POSTS,
          where,
          data: { status: "published", title: "edited", _overwrite: true },
        } as never)
      ).rejects.toThrow();
      expect(await stored(POSTS, id)).toMatchObject({
        title: "t",
        status: "draft",
      });

      // A status set on every match whatever each holds: still a publish.
      await as(PUBLISHER).update({
        collection: POSTS,
        where,
        data: { status: "published", _overwrite: true },
      } as never);
      expect((await stored(POSTS, id)).status).toBe("published");
    });

    it("publishes a Single over REST, and refuses the same PATCH naming a field", async () => {
      await boot(dialect);
      await trusted().updateSingle({
        slug: HOME,
        data: { headline: "h", status: "draft", _overwrite: true },
      } as never);
      const single = ["singles", HOME];
      const home = async () =>
        (await trusted().findSingle({ slug: HOME } as never)) as {
          headline?: unknown;
          status?: unknown;
        };

      expect(
        await rest(PUBLISHER, "PATCH", single, {
          status: "published",
          headline: "edited",
          _overwrite: true,
        })
      ).toBe(403);
      expect(await home()).toMatchObject({ headline: "h", status: "draft" });

      expect(
        await rest(PUBLISHER, "PATCH", single, {
          status: "published",
          _overwrite: true,
        })
      ).toBe(200);
      expect((await home()).status).toBe("published");
    });

    it("keeps update on a collection with no lifecycle, whose status is a field", async () => {
      await boot(dialect);
      const { item } = await trusted().create({
        collection: NOTES,
        data: { title: "n", status: "open" },
      } as never);
      const id = String((item as { id: unknown }).id);

      expect(
        await rest(PUBLISHER, "PATCH", ["collections", NOTES, "entries", id], {
          status: "published",
          _overwrite: true,
        })
      ).toBe(403);
      expect((await stored(NOTES, id)).status).toBe("open");
    });

    it("asks publish of a status-only write even where the status does not move", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      await trusted().update({
        collection: POSTS,
        id,
        data: { status: "published", _overwrite: true },
      } as never);

      // An editor who may update and not publish names only the status the
      // entry already has: a publish, refused, though nothing would move.
      expect(
        await rest(EDITOR, "PATCH", ["collections", POSTS, "entries", id], {
          status: "published",
          _overwrite: true,
        })
      ).toBe(403);
      // The control: the same editor's write naming a field is an update.
      expect(
        await rest(EDITOR, "PATCH", ["collections", POSTS, "entries", id], {
          title: "edited",
          _overwrite: true,
        })
      ).toBe(200);
    });

    it("refuses a status-only write over REST in the words of the action it asks", async () => {
      const t = await boot(dialect);
      await userWhoMay(t, READER, "read", [POSTS, NOTES, HOME]);
      const id = await draft(POSTS, "t");
      const entry = ["collections", POSTS, "entries", id];

      // Every gate refuses this caller, so each write is refused; the
      // refusal names the action the body asks, not update.
      expect
        .soft(
          await restRefusal(READER, entry, {
            status: "published",
            _overwrite: true,
          })
        )
        .toEqual({ status: 403, message: "You can't publish this posts." });
      expect
        .soft(
          await restRefusal(READER, ["singles", HOME], {
            status: "published",
            _overwrite: true,
          })
        )
        .toEqual({ status: 403, message: "You can't publish Home." });
      expect
        .soft(
          await restRefusal(READER, ["collections", POSTS, "entries"], {
            where: { id: { equals: id } },
            data: { status: "published", _overwrite: true },
          })
        )
        .toEqual({ status: 403, message: "You can't publish posts." });
      expect((await stored(POSTS, id)).status).toBe("draft");

      await trusted().update({
        collection: POSTS,
        id,
        data: { status: "published", _overwrite: true },
      } as never);
      expect
        .soft(
          await restRefusal(READER, entry, {
            status: "draft",
            _overwrite: true,
          })
        )
        .toEqual({
          status: 403,
          message: "You can't unpublish this posts.",
        });
      expect((await stored(POSTS, id)).status).toBe("published");

      // A write naming a field is an edit, refused as one.
      expect
        .soft(
          await restRefusal(READER, entry, {
            status: "draft",
            title: "edited",
            _overwrite: true,
          })
        )
        .toEqual({ status: 403, message: "You can't edit this posts." });
      // Where a collection has no lifecycle its status is a field, so a write
      // naming only it is an edit too.
      const { item } = await trusted().create({
        collection: NOTES,
        data: { title: "n", status: "open" },
      } as never);
      expect
        .soft(
          await restRefusal(
            READER,
            [
              "collections",
              NOTES,
              "entries",
              String((item as { id: unknown }).id),
            ],
            { status: "published", _overwrite: true }
          )
        )
        .toEqual({ status: 403, message: "You can't edit this notes." });
    });

    it("answers a status-only write by a caller who may not read the entry as a missing entry", async () => {
      const t = await boot(dialect);
      await userWhoMay(t, STRANGER, "read", [NOTES]);
      const id = await draft(POSTS, "t");
      const entry = ["collections", POSTS, "entries", id];

      // A caller who may not read the entry is told it is missing, whatever
      // the write asks: naming the action would confirm the entry exists.
      const missing = { status: 404, message: "Not found." };
      expect(
        await restRefusal(STRANGER, entry, {
          status: "published",
          _overwrite: true,
        })
      ).toEqual(missing);
      // The control: an ordinary update by the same caller is answered alike.
      expect(
        await restRefusal(STRANGER, entry, {
          title: "edited",
          _overwrite: true,
        })
      ).toEqual(missing);
      expect((await stored(POSTS, id)).status).toBe("draft");
    });

    it("asks publish of a status-only row in a batch, for a caller who may update", async () => {
      await boot(dialect);
      const live = await draft(POSTS, "live");
      await trusted().update({
        collection: POSTS,
        id: live,
        data: { status: "published", _overwrite: true },
      } as never);
      const other = await draft(POSTS, "other");

      // The editor may update and not publish. A row naming only the status
      // the entry already has is a publish, refused though nothing would
      // move; a row naming a field is an update, allowed.
      const result = await pluginServices().collections.updateMany(
        POSTS,
        [
          { id: live, data: { status: "published", _overwrite: true } },
          { id: other, data: { title: "edited", _overwrite: true } },
        ],
        asPlugin(EDITOR)
      );

      expect(result.successful).toBe(1);
      expect(result.failed).toBe(1);
      expect((await stored(POSTS, other)).title).toBe("edited");
    });

    it("hands an entry's hooks a status-only write as the status alone", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      handedToHooks = [];

      // System columns are never stored from a body, so naming them leaves
      // the write a publish; nor is any hook handed what a caller judged
      // without update sent for them.
      await as(PUBLISHER).update({
        collection: POSTS,
        id,
        data: {
          status: "published",
          id,
          createdAt: SENT_SYSTEM_VALUE,
          _overwrite: true,
        },
      } as never);

      expect((await stored(POSTS, id)).status).toBe("published");
      expect(handedToHooks).toEqual([{ status: "published" }]);
    });

    it("hands a Single's hooks a status-only write as the status alone", async () => {
      await boot(dialect);
      await trusted().updateSingle({
        slug: HOME,
        data: { headline: "h", status: "draft", _overwrite: true },
      } as never);
      handedToHooks = [];

      expect(
        await rest(PUBLISHER, "PATCH", ["singles", HOME], {
          status: "published",
          updatedAt: SENT_SYSTEM_VALUE,
          _overwrite: true,
        })
      ).toBe(200);

      expect(handedToHooks.length).toBeGreaterThan(0);
      for (const data of handedToHooks) {
        expect(JSON.stringify(data)).not.toContain(SENT_SYSTEM_VALUE);
      }
    });

    it("judges a publish that also names a field by update's rule too, its filter included", async () => {
      await boot(dialect);
      const id = await draft(FILTERED, "t");

      // The caller may update and publish. The write names a field, so it is
      // an edit, judged by the update rule, whose filter no write applies.
      await expect(
        as(MAINTAINER).update({
          collection: FILTERED,
          id,
          data: { status: "published", title: "edited", _overwrite: true },
        } as never)
      ).rejects.toThrow();
      expect(await stored(FILTERED, id)).toMatchObject({
        title: "t",
        status: "draft",
      });

      // The control: the status alone is a publish, judged by its own rule.
      await as(MAINTAINER).update({
        collection: FILTERED,
        id,
        data: { status: "published", _overwrite: true },
      } as never);
      expect((await stored(FILTERED, id)).status).toBe("published");
    });

    it("admits a publish of every language over REST on the grant, asking the rule in each language", async () => {
      await bootLocalized(dialect);
      // English and German drafts, and no French: French does not go live.
      const entryIn = async (title: string) => {
        const id = await draft(FRENCH_INVOLVED, title);
        await trusted().update({
          collection: FRENCH_INVOLVED,
          id,
          locale: "de",
          data: { title: "de", _overwrite: true },
        } as never);
        return id;
      };
      const viaRoute = await entryIn("route");
      const viaPatch = await entryIn("patch");
      for (const locale of ["en", "de"]) {
        await trusted().updateSingle({
          slug: FRENCH_INVOLVED_HOME,
          locale,
          data: { headline: locale, _overwrite: true },
        } as never);
      }
      const entry = (id: string) => [
        "collections",
        FRENCH_INVOLVED,
        "entries",
        id,
      ];

      // Publishing every language, as a caller who may also update.
      expect(
        await rest(MAINTAINER, "POST", [...entry(viaRoute), "publish-all"], {
          _overwrite: true,
        })
      ).toBe(200);
      expect((await stored(FRENCH_INVOLVED, viaRoute)).status).toBe(
        "published"
      );
      expect(
        await rest(
          MAINTAINER,
          "POST",
          ["singles", FRENCH_INVOLVED_HOME, "publish-all"],
          { _overwrite: true }
        )
      ).toBe(200);
      // A status-only write to every language, as a caller who may only
      // publish.
      expect(
        await rest(
          PUBLISHER,
          "PATCH",
          entry(viaPatch),
          { status: "published", _overwrite: true },
          "?locale=*"
        )
      ).toBe(200);
      expect((await stored(FRENCH_INVOLVED, viaPatch)).status).toBe(
        "published"
      );

      // The control: with a French draft, French goes live and the service
      // refuses it.
      await trusted().update({
        collection: FRENCH_INVOLVED,
        id: viaRoute,
        locale: "fr",
        data: { title: "fr", _overwrite: true },
      } as never);
      expect(
        await rest(MAINTAINER, "POST", [...entry(viaRoute), "publish-all"], {
          _overwrite: true,
        })
      ).toBe(403);
    });

    it("admits publishing every language of a collection with no lifecycle over REST on update", async () => {
      await boot(dialect);
      const { item } = await trusted().create({
        collection: NOTES,
        data: { title: "n", status: "open" },
      } as never);
      const id = String((item as { id: unknown }).id);

      // Nothing to publish, which a caller who may update is told, as before.
      expect(
        await rest(
          EDITOR,
          "POST",
          ["collections", NOTES, "entries", id, "publish-all"],
          { _overwrite: true }
        )
      ).toBe(200);
      expect((await stored(NOTES, id)).status).toBe("open");
    });

    it("tells only a caller who may update that a collection with no lifecycle has nothing to publish", async () => {
      await boot(dialect);
      const { item } = await trusted().create({
        collection: NOTES,
        data: { title: "n", status: "open" },
      } as never);
      const id = String((item as { id: unknown }).id);
      const publishAll = (userId: string) =>
        (
          current!.getService("collectionsHandler") as CollectionsHandler
        ).publishAllLocales({
          collectionName: NOTES,
          entryId: id,
          overrideAccess: false,
          user: { id: userId } as never,
          data: { _overwrite: true },
        });

      // A caller who may not update learns nothing, the publisher included.
      expect((await publishAll(PUBLISHER)).success).toBe(false);
      // The control: one who may update is told nothing moves.
      expect((await publishAll(EDITOR)).success).toBe(true);
      expect((await stored(NOTES, id)).status).toBe("open");
    });

    it("asks no update rule of a batch whose rows change only the status", async () => {
      await boot(dialect);
      const a = await draft(FILTERED, "a");
      const b = await draft(FILTERED, "b");

      // Each row is judged by the gate its status names; the update rule,
      // which judges none of them, is not asked.
      const result = await pluginServices().collections.updateMany(
        FILTERED,
        [
          { id: a, data: { status: "published", _overwrite: true } },
          { id: b, data: { status: "published", _overwrite: true } },
        ],
        asPlugin(MAINTAINER)
      );

      expect(result.successful).toBe(2);
      expect(ruleAsks.filteredUpdate).toBe(0);
    });

    it("asks an entry's publish rule once of a status-only write, its hooks run between", async () => {
      await boot(dialect);
      const id = await draft(FILTERED, "t");

      await as(MAINTAINER).update({
        collection: FILTERED,
        id,
        data: { status: "published", _overwrite: true },
      } as never);

      expect((await stored(FILTERED, id)).status).toBe("published");
      expect(ruleAsks.filteredPublish).toBe(1);
    });

    it("asks a Single's publish rule once of a status-only write, its hooks run between", async () => {
      await boot(dialect);
      await trusted().updateSingle({
        slug: HOME,
        data: { headline: "h", status: "draft", _overwrite: true },
      } as never);
      ruleAsks.homePublish = 0;
      const singles = current!.getService("singleEntryService") as unknown as {
        update: (
          slug: string,
          data: Record<string, unknown>,
          options: Record<string, unknown>
        ) => Promise<{ success: boolean }>;
      };

      const published = await singles.update(
        HOME,
        { status: "published", _overwrite: true },
        { user: { id: PUBLISHER }, overrideAccess: false }
      );

      expect(published.success).toBe(true);
      expect(ruleAsks.homePublish).toBe(1);
    });

    it("reads a status-only body once, so its gate and its write agree", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      // A body whose status is computed on each read: published twice, then
      // a draft. Read more than once, the gate would judge one status and
      // the write store another.
      let reads = 0;
      const body = {
        get status() {
          reads += 1;
          return reads <= 2 ? "published" : "draft";
        },
        _overwrite: true,
      };

      await as(PUBLISHER).update({
        collection: POSTS,
        id,
        data: body,
      } as never);

      expect(reads).toBe(1);
      expect((await stored(POSTS, id)).status).toBe("published");
    });

    it("locks no row of a batch the caller's gate refuses", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      // Every row read under a lock inside a transaction, by table.
      const locked: string[] = [];
      const adapter = current!.adapter as unknown as {
        transaction: (
          work: (tx: Record<string, unknown>) => Promise<unknown>,
          ...rest: unknown[]
        ) => Promise<unknown>;
      };
      const open = adapter.transaction.bind(adapter);
      vi.spyOn(adapter, "transaction").mockImplementation((work, ...rest) =>
        open(
          async tx => {
            const select = (tx.selectOne as (...a: unknown[]) => unknown).bind(
              tx
            );
            tx.selectOne = (
              table: string,
              options?: { forUpdate?: boolean }
            ) => {
              if (options?.forUpdate) locked.push(table);
              return select(table, options);
            };
            return work(tx);
          },
          ...rest
        )
      );

      // The editor may update and not publish: the status-only row is refused
      // by the publish gate, before its row is locked.
      const result = await pluginServices().collections.updateMany(
        POSTS,
        [{ id, data: { status: "published", _overwrite: true } }],
        asPlugin(EDITOR)
      );

      expect(result.failed).toBe(1);
      expect(locked).toEqual([]);
      expect((await stored(POSTS, id)).status).toBe("draft");
    });

    it("reads each batch row's body once, so its strategy and its write agree", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      let reads = 0;
      const body = {
        get status() {
          reads += 1;
          return "published";
        },
        _overwrite: true,
      };

      const result = await pluginServices().collections.updateMany(
        POSTS,
        [{ id, data: body }],
        asPlugin(PUBLISHER)
      );

      expect(result.successful).toBe(1);
      expect(reads).toBe(1);
    });

    it("lets a batch row's own lifecycle answer stand at its transition", async () => {
      await boot(dialect);
      const id = await draft(FILTERED, "t");
      // A rule that refuses its first ask and allows after: asked once for the
      // batch and again for the row, the row would pass its gate, run its
      // hooks, and be refused at its transition by the first answer.
      refuseFirstPublish = true;

      const result = await pluginServices().collections.updateMany(
        FILTERED,
        [{ id, data: { status: "published", _overwrite: true } }],
        asPlugin(MAINTAINER)
      );

      expect(result.successful).toBe(1);
      expect((await stored(FILTERED, id)).status).toBe("published");
    });

    it("asks a batch row's own lifecycle rule before the batch's transaction opens", async () => {
      await boot(dialect);
      const id = await draft(FILTERED, "t");
      // A rule is the app's own code and may read the database: asked inside
      // the batch's transaction, it would wait on the connection that
      // transaction holds.
      const adapter = current!.adapter as unknown as {
        transaction: (...args: unknown[]) => Promise<unknown>;
      };
      const open = adapter.transaction.bind(adapter);
      vi.spyOn(adapter, "transaction").mockImplementation(async (...args) => {
        transactionDepth += 1;
        try {
          return await open(...args);
        } finally {
          transactionDepth -= 1;
        }
      });

      const result = await pluginServices().collections.updateMany(
        FILTERED,
        [{ id, data: { status: "published", _overwrite: true } }],
        asPlugin(MAINTAINER)
      );

      expect(result.successful).toBe(1);
      expect(publishAskedInside.length).toBeGreaterThan(0);
      expect(publishAskedInside).not.toContain(true);
    });

    describe.each(["keeps-status", "drops-status"] as const)(
      "a hook that names a field, and %s",
      edits => {
        it("asks update of an entry's status-only write, and writes nothing", async () => {
          await boot(dialect);
          const id = await draft(POSTS, "t");
          hookEdits = edits;

          await expect(
            as(PUBLISHER).update({
              collection: POSTS,
              id,
              data: { status: "published", _overwrite: true },
            } as never)
          ).rejects.toThrow();
          expect(await stored(POSTS, id)).toMatchObject({
            title: "t",
            status: "draft",
          });

          // POPULATION CONTROL: the hook does name the field on this write.
          await trusted().update({
            collection: POSTS,
            id,
            data: { status: "published", _overwrite: true },
          } as never);
          expect((await stored(POSTS, id)).title).toBe(SET_BY_A_HOOK);
        });

        it("asks update of a batch row's status-only write, and writes nothing", async () => {
          await boot(dialect);
          const id = await draft(POSTS, "t");
          hookEdits = edits;

          const result = await pluginServices().collections.updateMany(
            POSTS,
            [{ id, data: { status: "published", _overwrite: true } }],
            asPlugin(PUBLISHER)
          );

          expect(result.failed).toBe(1);
          expect(await stored(POSTS, id)).toMatchObject({
            title: "t",
            status: "draft",
          });

          // POPULATION CONTROL: without the hook's edit the row publishes.
          hookEdits = undefined;
          const plain = await pluginServices().collections.updateMany(
            POSTS,
            [{ id, data: { status: "published", _overwrite: true } }],
            asPlugin(PUBLISHER)
          );
          expect(plain.successful).toBe(1);
        });

        it("asks update of a Single's status-only write, and writes nothing", async () => {
          await boot(dialect);
          await trusted().updateSingle({
            slug: HOME,
            data: { headline: "h", status: "draft", _overwrite: true },
          } as never);
          const home = async () =>
            (await trusted().findSingle({ slug: HOME } as never)) as {
              headline?: unknown;
              status?: unknown;
            };
          hookEdits = edits;

          expect(
            await rest(PUBLISHER, "PATCH", ["singles", HOME], {
              status: "published",
              _overwrite: true,
            })
          ).toBe(403);
          expect(await home()).toMatchObject({
            headline: "h",
            status: "draft",
          });

          // POPULATION CONTROL: without the hook's edit the Single publishes.
          hookEdits = undefined;
          expect(
            await rest(PUBLISHER, "PATCH", ["singles", HOME], {
              status: "published",
              _overwrite: true,
            })
          ).toBe(200);
        });
      }
    );
  }
);

/** A full-access API key of `userId`, which acts with that person's grants. */
async function keyOf(userId: string): Promise<string> {
  const keys = current!.getService("apiKeyService") as unknown as ApiKeyService;
  const { key } = await keys.createApiKey(userId, {
    name: `${userId} key`,
    tokenType: "full-access",
    expiresIn: "unlimited",
  });
  return key;
}

/** A REST write with an API key, answered with its status and JSON. */
async function restWithKey(
  key: string,
  method: "PATCH" | "POST",
  path: string[],
  body: unknown
): Promise<{ status: number; json: Record<string, unknown> }> {
  const handlers = createDynamicHandlers() as unknown as Record<
    string,
    (request: Request, context: unknown) => Promise<Response>
  >;
  const res = await handlers[method]!(
    new Request(`http://localhost/api/${path.join("/")}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

/** The refusal message a REST answer carries, whole or for its first item. */
function refusalMessage(json: Record<string, unknown>): unknown {
  const whole = (json.error as { message?: unknown } | undefined)?.message;
  if (whole !== undefined) return whole;
  return (json.errors as { message?: unknown }[] | undefined)?.[0]?.message;
}

// The overwrite choice is no field: it says how the version is judged, and the
// write never stores it. So a body naming only the status beside it is still a
// status-only write, judged by publish or unpublish, on every path that judges
// the body before the version keys leave it.
describe.each(getConfiguredTestDialects())(
  "a status-only write that chooses to overwrite is judged by its own permission (%s)",
  dialect => {
    const OVERWRITE = { _overwrite: true } as const;

    it("publishes and unpublishes over REST", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      const entry = ["collections", POSTS, "entries", id];

      expect(
        await rest(PUBLISHER, "PATCH", entry, {
          status: "published",
          ...OVERWRITE,
        })
      ).toBe(200);
      expect((await stored(POSTS, id)).status).toBe("published");

      expect(
        await rest(PUBLISHER, "PATCH", entry, { status: "draft", ...OVERWRITE })
      ).toBe(200);
      expect(await stored(POSTS, id)).toMatchObject({
        title: "t",
        status: "draft",
      });
    });

    it("publishes and unpublishes by query", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      const where = { id: { equals: id } };

      await as(PUBLISHER).update({
        collection: POSTS,
        where,
        data: { status: "published", ...OVERWRITE },
      } as never);
      expect((await stored(POSTS, id)).status).toBe("published");

      // The unpublish is let through and applies. The Direct API then reads
      // the entry back as the caller, and a draft is not this caller's to
      // read, which answers "not found" with or without the overwrite choice;
      // what matters here is that the gate did not refuse it as an edit.
      const unpublished = await as(PUBLISHER)
        .update({
          collection: POSTS,
          where,
          data: { status: "draft", ...OVERWRITE },
        } as never)
        .then(
          () => "applied",
          (error: unknown) => String((error as { code?: unknown }).code)
        );
      expect(["applied", "NOT_FOUND"]).toContain(unpublished);
      expect((await stored(POSTS, id)).status).toBe("draft");
    });

    it("publishes and unpublishes by ids over REST", async () => {
      await boot(dialect);
      const a = await draft(POSTS, "a");
      const b = await draft(POSTS, "b");
      const bulk = ["collections", POSTS, "entries", "bulk-update"];

      const published = await restResponse(PUBLISHER, "POST", bulk, {
        ids: [a, b],
        data: { status: "published", ...OVERWRITE },
      });
      expect(published.status).toBe(200);
      expect(
        ((await published.json()) as { errors?: unknown[] }).errors
      ).toEqual([]);
      expect((await stored(POSTS, a)).status).toBe("published");
      expect((await stored(POSTS, b)).status).toBe("published");

      const unpublished = await restResponse(PUBLISHER, "POST", bulk, {
        ids: [a, b],
        data: { status: "draft", ...OVERWRITE },
      });
      expect(
        ((await unpublished.json()) as { errors?: unknown[] }).errors
      ).toEqual([]);
      expect((await stored(POSTS, a)).status).toBe("draft");
      expect((await stored(POSTS, b)).status).toBe("draft");
    });

    it("publishes and unpublishes each row of a batch", async () => {
      await boot(dialect);
      const a = await draft(POSTS, "a");
      const b = await draft(POSTS, "b");
      const collections = pluginServices().collections;

      const published = await collections.updateMany(
        POSTS,
        [
          { id: a, data: { status: "published", ...OVERWRITE } },
          { id: b, data: { status: "published", ...OVERWRITE } },
        ],
        asPlugin(PUBLISHER)
      );
      expect(published).toMatchObject({ successful: 2, failed: 0 });
      // Each row took its publish, not only the count of them.
      expect((await stored(POSTS, a)).status).toBe("published");
      expect((await stored(POSTS, b)).status).toBe("published");

      const unpublished = await collections.updateMany(
        POSTS,
        [{ id: a, data: { status: "draft", ...OVERWRITE } }],
        asPlugin(PUBLISHER)
      );
      expect(unpublished).toMatchObject({ successful: 1, failed: 0 });
      expect((await stored(POSTS, a)).status).toBe("draft");
      expect((await stored(POSTS, b)).status).toBe("published");
    });

    it("publishes and unpublishes over REST with an API key, by id and by ids", async () => {
      await boot(dialect);
      const key = await keyOf(PUBLISHER);
      const id = await draft(POSTS, "t");
      const other = await draft(POSTS, "u");
      const entry = ["collections", POSTS, "entries", id];
      const bulk = ["collections", POSTS, "entries", "bulk-update"];

      const byId = await restWithKey(key, "PATCH", entry, {
        status: "published",
        ...OVERWRITE,
      });
      expect(byId.status, JSON.stringify(byId.json)).toBe(200);
      expect((await stored(POSTS, id)).status).toBe("published");
      const undone = await restWithKey(key, "PATCH", entry, {
        status: "draft",
        ...OVERWRITE,
      });
      expect(undone.status, JSON.stringify(undone.json)).toBe(200);
      expect((await stored(POSTS, id)).status).toBe("draft");

      const byIds = await restWithKey(key, "POST", bulk, {
        ids: [id, other],
        data: { status: "published", ...OVERWRITE },
      });
      expect(byIds.json.errors, JSON.stringify(byIds.json)).toEqual([]);
      // Both rows took the publish before it is undone, so a route that
      // answered without writing cannot pass.
      expect((await stored(POSTS, id)).status).toBe("published");
      expect((await stored(POSTS, other)).status).toBe("published");
      const unpublished = await restWithKey(key, "POST", bulk, {
        ids: [id, other],
        data: { status: "draft", ...OVERWRITE },
      });
      expect(unpublished.json.errors).toEqual([]);
      expect((await stored(POSTS, id)).status).toBe("draft");
      expect((await stored(POSTS, other)).status).toBe("draft");
    });

    it("refuses one who may neither publish nor edit in the words of publish, not edit", async () => {
      const t = await boot(dialect);
      await userWhoMay(t, READER, "read", [POSTS, NOTES, HOME]);
      const key = await keyOf(READER);
      const id = await draft(POSTS, "t");
      const entry = ["collections", POSTS, "entries", id];
      const publish = { status: "published", ...OVERWRITE };

      // The refusal names the action the body asks: a status beside the
      // overwrite choice asks publish, so being told "edit" would be wrong.
      expect
        .soft(await restRefusal(READER, entry, publish))
        .toEqual({ status: 403, message: "You can't publish this posts." });
      expect
        .soft(
          await restRefusal(READER, ["collections", POSTS, "entries"], {
            where: { id: { equals: id } },
            data: publish,
          })
        )
        .toEqual({ status: 403, message: "You can't publish posts." });
      const byKey = await restWithKey(key, "PATCH", entry, publish);
      expect
        .soft({ status: byKey.status, message: refusalMessage(byKey.json) })
        .toEqual({ status: 403, message: "You can't publish this posts." });
      expect
        .soft(
          refusalMessage(
            (
              await restWithKey(
                key,
                "POST",
                ["collections", POSTS, "entries", "bulk-update"],
                { ids: [id], data: publish }
              )
            ).json
          )
        )
        .toMatch(/^You can't publish/);
      // And the same body naming a field is an edit, refused as one.
      expect
        .soft(await restRefusal(READER, entry, { ...publish, title: "edited" }))
        .toEqual({ status: 403, message: "You can't edit this posts." });
      expect((await stored(POSTS, id)).status).toBe("draft");
    });

    it("publishes a Single over REST", async () => {
      await boot(dialect);
      await trusted().updateSingle({
        slug: HOME,
        data: { headline: "h", status: "draft", _overwrite: true },
      } as never);

      expect(
        await rest(PUBLISHER, "PATCH", ["singles", HOME], {
          status: "published",
          ...OVERWRITE,
        })
      ).toBe(200);
      expect(
        (await trusted().findSingle({ slug: HOME } as never)) as {
          status?: unknown;
        }
      ).toMatchObject({ headline: "h", status: "published" });
    });

    it("still asks update of a write naming a field beside the choice, on every path, writing nothing", async () => {
      await boot(dialect);
      const id = await draft(POSTS, "t");
      const edit = { status: "published", title: "edited", ...OVERWRITE };

      expect(
        await rest(
          PUBLISHER,
          "PATCH",
          ["collections", POSTS, "entries", id],
          edit
        )
      ).toBe(403);
      await expect(
        as(PUBLISHER).update({
          collection: POSTS,
          where: { id: { equals: id } },
          data: edit,
        } as never)
      ).rejects.toThrow();
      const byIds = await restResponse(
        PUBLISHER,
        "POST",
        ["collections", POSTS, "entries", "bulk-update"],
        { ids: [id], data: edit }
      );
      const byIdsBody = (await byIds.json()) as {
        items?: unknown[];
        error?: { code?: unknown; message?: unknown };
        errors?: { code?: unknown; message?: unknown }[];
      };
      // Refused as an edit, whole or for the one row: a route that dropped
      // the row and answered nothing would not say so.
      const byIdsRefusal =
        byIds.status === 403 ? byIdsBody.error : byIdsBody.errors?.[0];
      expect(byIdsRefusal, JSON.stringify(byIdsBody)).toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/^You can't edit/),
      });
      const batch = await pluginServices().collections.updateMany(
        POSTS,
        [{ id, data: edit }],
        asPlugin(PUBLISHER)
      );
      expect(batch).toMatchObject({ successful: 0, failed: 1 });
      await expect(
        pluginServices().collections.updateEntry(
          POSTS,
          id,
          edit,
          asPlugin(PUBLISHER)
        )
      ).rejects.toThrow();

      expect(await stored(POSTS, id)).toMatchObject({
        title: "t",
        status: "draft",
      });
    });
  }
);
