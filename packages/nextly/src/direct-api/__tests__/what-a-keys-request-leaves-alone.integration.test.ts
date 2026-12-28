/**
 * What a request an API key made decides, and what it leaves alone.
 *
 * It decides all a call for its owner reads and records beside the entry: the
 * related entries, and who made the change. It decides too what the hooks and
 * the field rules of a trusted call may ask. It leaves alone the trusted call
 * itself, which names whomever it acts for, by every road that gets that
 * person's roles ready before it writes; the jobs a pass runs; and the cache
 * visitors read.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { grantsNamed } from "../../auth/__tests__/helpers/grants-named";
import { apiKeyScopeFrom } from "../../auth/authenticated-scope";
import { requestAuthenticatedAs, runForRequest } from "../../auth/caller-scope";
import { clearRefusedBesideKeyNotices } from "../../auth/refused-beside-key-log";
import {
  defineCollection,
  defineSingle,
  relationship,
  text,
} from "../../config";
import { container } from "../../di/container";
import { defineJob, type JobRegistry } from "../../domains/jobs/job-registry";
import { runJobsPass } from "../../domains/jobs/jobs-runner";
import { seedLiveAuthor } from "../../domains/releases/__tests__/helpers/live-author";
import type { SingleEntryService } from "../../domains/singles/services/single-entry-service";
import { seedPermissionsAndRolePresets } from "../../init/seed-permissions";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin, type PluginContext } from "../../plugins/plugin-context";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import {
  applyCache,
  type UnstableCache,
} from "../../runtime/cache/cached-find";
import { ServiceContainer } from "../../services/index";
import { consoleLogger } from "../../shared/types";
import type { CollectionsHandler } from "../../services/collections-handler";
import type { AuthUserId } from "../../types/auth";

const POSTS = "posts";
const HOME = "home";
/** Relates to posts; its `secret` shows to whoever holds a permission. */
const NOTES = "notes";
/** Its hook reads the notes as the user it is told of. */
const TASKS = "tasks";
/** Its hook reads the notes as the user it is told of, and needs the answer. */
const ALERTS = "alerts";
const JOB = "keys-request:reads";

/** The plugin's context, and what its hook's and its job's reads came to. */
let ctx: PluginContext;
let hookRead = "";
let jobRead = "";
const readsNotes = (id: unknown) =>
  outcomeOf(
    t.nextly.find({
      collection: NOTES,
      user: { id: String(id) },
      overrideAccess: false,
    })
  );

const plugin = definePlugin({
  name: "@test/leaves-alone",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    jobs: [
      defineJob({
        slug: JOB,
        handler: async () => {
          jobRead = await readsNotes(other);
        },
      }),
    ],
  },
  init(context) {
    ctx = context;
  },
});

type Api = TestNextly["nextly"];

let t: TestNextly;
/** Says a write replaces whatever version is stored. */
const ANY_VERSION = { _overwrite: true } as const;
let posts = 0;
/** The key's owner, and the person trusted code names beside the key. */
let owner = "";
let other = "";

const MADE = new Request("http://localhost/");
/** `work` as the handling of a request a key holding `slugs` made. */
const byKey = <T>(slugs: string[], work: () => Promise<T>): Promise<T> =>
  runForRequest(MADE, () => {
    requestAuthenticatedAs(
      MADE,
      apiKeyScopeFrom({
        grants: grantsNamed(slugs),
        userId: owner,
        apiKeyId: slugs.join() || "bare",
      })
    );
    return work();
  });

/** "done", or what a call that failed says. */
async function outcomeOf(call: Promise<unknown>): Promise<string> {
  try {
    const answer = (await call) as { success?: boolean; message?: string };
    return answer?.success === false ? String(answer.message) : "done";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

/** What the log says of calls refused beside a key while `work` runs. */
async function noticesDuring(work: () => Promise<void>): Promise<string[]> {
  clearRefusedBesideKeyNotices();
  const warn = vi.spyOn(consoleLogger, "warn").mockImplementation(() => {});
  try {
    await work();
    return warn.mock.calls
      .map(([line]) => String(line))
      .filter(line => line.includes("the owner of the API key"));
  } finally {
    warn.mockRestore();
  }
}

describeEachDialect("a key's request", dialect => {
  const collections = () =>
    t.getService("collectionsHandler") as unknown as CollectionsHandler;
  const singles = () =>
    t.getService("singleEntryService") as unknown as SingleEntryService;
  const named = () => ({ user: { id: other }, overrideAccess: true }) as const;

  /** A published post, by default with a change waiting beside it. */
  async function post({ waiting = true } = {}): Promise<string> {
    posts += 1;
    const { item } = (await t.nextly.create({
      collection: POSTS,
      data: { title: `Live ${posts}`, status: "published" },
      overrideAccess: true,
    })) as unknown as { item: { id: string } };
    const id = String(item.id);
    if (!waiting) return id;
    await t.nextly.update({
      collection: POSTS,
      id,
      data: { title: "Waiting", _overwrite: true },
      overrideAccess: true,
    });
    return id;
  }
  const versionOf = async (id: string) =>
    String(
      (
        (await t.nextly.findByID({
          collection: POSTS,
          id,
          overrideAccess: true,
        })) as unknown as Record<string, unknown>
      )[DOCUMENT_VERSION_KEY]
    );

  beforeAll(async () => {
    // Rules on a field, so each road has a reason to get the roles ready.
    const title = () =>
      text({
        name: "title",
        localized: true,
        access: { read: () => true, create: () => true, update: () => true },
      });
    const kept = {
      status: true,
      localized: true,
      versions: { drafts: true },
    } as const;
    t = await createTestNextly({
      dialect,
      plugins: [plugin],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [
        defineCollection({ slug: POSTS, ...kept, fields: [title()] }),
        defineCollection({
          slug: NOTES,
          access: { read: () => true },
          fields: [
            text({ name: "title" }),
            text({
              name: "secret",
              access: {
                read: ({ permissions }) =>
                  permissions?.includes("read-secrets") === true,
              },
            }),
            text({
              name: "personal",
              access: { read: ({ user }) => user?.id === other },
            }),
            relationship({ name: "about", relationTo: POSTS }),
          ],
        }),
        defineCollection({
          slug: TASKS,
          fields: [text({ name: "title" })],
          hooks: {
            beforeChange: [
              async ({ user }) => {
                hookRead = await readsNotes(user?.id);
              },
            ],
          },
        }),
        defineCollection({
          slug: ALERTS,
          fields: [text({ name: "title" })],
          hooks: {
            beforeChange: [
              async ({ user }) => {
                await t.nextly.find({
                  collection: NOTES,
                  user: { id: String(user?.id) },
                  overrideAccess: false,
                });
              },
            ],
          },
        }),
      ],
      singles: [defineSingle({ slug: HOME, ...kept, fields: [title()] })],
    });
    await seedPermissionsAndRolePresets();
    await seedLiveAuthor(t);
    owner = await seedLiveAuthor(t);
    other = await seedLiveAuthor(t);
    const services = new ServiceContainer(t.adapter);
    const rows = await t.adapter.select<{ id: string }>("permissions", {});
    const everything = await services.roles.createRole({
      name: "Everything",
      slug: "everything",
      permissionIds: rows.map(row => String(row.id)),
    });
    for (const id of [owner, other]) {
      await services.userRoles.assignRoleToUser(id, everything.id);
    }
  }, 120_000);

  afterAll(async () => {
    await t.destroy();
  });

  describe("decides", () => {
    const asOwner = () =>
      ({ user: { id: owner }, overrideAccess: false }) as const;
    const note = async () =>
      String(
        (
          (await t.nextly.create({
            collection: NOTES,
            data: { title: "A note", about: await post() },
            overrideAccess: true,
          })) as unknown as { item: { id: string } }
        ).item.id
      );

    it("which related entries a read shows", async () => {
      const id = await note();
      const about = async (slugs: string[]) => {
        const read = (await byKey(slugs, () =>
          t.nextly.findByID({ collection: NOTES, id, depth: 1, ...asOwner() })
        )) as unknown as { about?: { title?: string } | null };
        return read.about?.title ?? "withheld";
      };
      expect(await about(["read-notes"])).toBe("withheld");
      expect(await about(["read-notes", "read-posts"])).toMatch(/^Live/);
    });

    it("who an entry's and a Single's change is recorded as made by", async () => {
      const slugs = ["create-tasks", "read-tasks", "update-home", "read-home"];
      const made = await byKey(slugs, async () => {
        const { item } = (await t.nextly.create({
          collection: TASKS,
          data: { title: "By the key" },
          ...asOwner(),
        })) as unknown as { item: { id: string } };
        const served = await ctx.services.collections.createEntry(
          TASKS,
          { title: "By a service" },
          { as: "user", user: { id: owner as AuthUserId, email: "" } }
        );
        await t.nextly.updateSingle({
          slug: HOME,
          data: { title: "By the key", _overwrite: true },
          ...asOwner(),
        });
        return [
          String(item.id),
          String((served as { item: { id: string } }).item.id),
        ];
      });
      // What the history says of whoever made each change.
      const makers = async (
        subject: Parameters<Api["contentEvents"]["list"]>[0]["subject"]
      ) =>
        (
          await t.nextly.contentEvents.list({ subject, overrideAccess: true })
        ).items.map(event => JSON.stringify(event));
      const home = (await t.nextly.findSingle({
        slug: HOME,
        overrideAccess: true,
      })) as unknown as { id: string };
      for (const subject of [
        { kind: "collection", slug: TASKS, id: made[0] ?? "" },
        { kind: "collection", slug: TASKS, id: made[1] ?? "" },
        { kind: "single", slug: HOME, id: String(home.id) },
      ] as const) {
        const [latest] = await makers(subject);
        expect(latest).toContain(slugs.join());
        expect(latest).not.toContain(owner);
      }
    });

    it("whom a hook of a trusted call reads as", async () => {
      const readBeneath = async (slugs: string[], id: string) => {
        await byKey(slugs, () =>
          t.nextly.create({
            collection: TASKS,
            data: { title: "x" },
            user: { id },
            overrideAccess: true,
          })
        );
        return hookRead;
      };
      // Somebody else is refused, whatever the key and the person may read:
      // the request may have chosen what the hook asks for.
      expect(await readBeneath(["read-notes"], other)).toBe("FORBIDDEN");
      // The owner is the key, and may what the key may.
      expect(await readBeneath(["read-notes"], owner)).toBe("done");
      expect(await readBeneath(["read-users"], owner)).toBe("FORBIDDEN");
      // The control: no key made the request, and the person may.
      await t.nextly.create({
        collection: TASKS,
        data: { title: "x" },
        ...named(),
      });
      expect(hookRead).toBe("done");
    });

    it("whether a trusted write whose hook asks as somebody else is made", async () => {
      const alert = () =>
        t.nextly.create({
          collection: ALERTS,
          data: { title: "x" },
          ...named(),
        });
      const kept = async () =>
        (await t.nextly.count({ collection: ALERTS, overrideAccess: true }))
          .total;
      const said = await noticesDuring(async () => {
        for (let time = 0; time < 2; time += 1) {
          await expect(byKey(["read-notes"], alert)).rejects.toMatchObject({
            code: "FORBIDDEN",
            message: expect.stringContaining("overrideAccess: true"),
          });
        }
      });
      expect(await kept()).toBe(0);
      // Whoever maintains the hook is told which one it is, once.
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(`beforeChange hook of "${ALERTS}"`);
      // The control: no key made the request.
      await alert();
      expect(await kept()).toBe(1);
    });

    it("what a trusted read shows that keeps the field rules", async () => {
      const { item } = (await t.nextly.create({
        collection: NOTES,
        data: { title: "x", personal: "for them", secret: "hidden" },
        overrideAccess: true,
      })) as unknown as { item: { id: string } };
      const read = (args: object) =>
        t.nextly.findByID({
          collection: NOTES,
          id: String(item.id),
          ...args,
        }) as Promise<unknown> as Promise<Record<string, unknown>>;
      const keeps = { ...named(), enforceFieldAccess: true };
      // Fields with a rule are withheld where it is asked of somebody else.
      let shown: Record<string, unknown> = {};
      const said = await noticesDuring(async () => {
        await byKey(["read-notes", "read-secrets"], () => read(keeps));
        shown = await byKey(["read-notes", "read-secrets"], () => read(keeps));
      });
      expect(
        said.map(line => /field "(\w+)" of "(\w+)"/.exec(line)?.[0])
      ).toEqual([
        `field "secret" of "${NOTES}"`,
        `field "personal" of "${NOTES}"`,
      ]);
      expect(shown.title).toBe("x");
      expect(shown.personal).toBeUndefined();
      expect(shown.secret).toBeUndefined();
      // The control: no key made the request, and the rules are the person's.
      expect((await read(keeps)).personal).toBe("for them");
      // And nobody is a visitor, not the key.
      const visitors = await byKey(["read-notes", "read-secrets"], () =>
        read({ overrideAccess: false })
      );
      expect(visitors.secret).toBeUndefined();
    });
  });

  describe("leaves alone", () => {
    it("no call that hands a plugin's service a scope that is no key's", async () => {
      const listing = (id: string) =>
        byKey(["read-users"], () =>
          outcomeOf(
            ctx.services.collections.listEntries(
              POSTS,
              {},
              {
                as: "user",
                user: { id: id as AuthUserId, email: "" },
                authenticatedScope: { actorType: "user", permissions: [] },
              }
            )
          )
        );
      expect(await listing(other)).toBe("FORBIDDEN");
      expect(await listing(owner)).not.toBe("done");
    });

    it("the jobs a pass started in it runs", async () => {
      await t.nextly.jobs.queue({ task: JOB, input: null } as never);
      await byKey(["read-users"], () =>
        runJobsPass(
          t.adapter as never,
          container.get<JobRegistry>("jobRegistry")
        )
      );
      expect(jobRead).toBe("done");
    });
  });

  /** Every road that gets the named person's roles ready before it writes. */
  const ROADS: Record<string, () => Promise<unknown>> = {
    "publishes the change that waits": async () =>
      t.nextly.update({
        collection: POSTS,
        id: await post(),
        data: { status: "published", _overwrite: true },
        ...named(),
      }),
    "publishes every language": async () =>
      collections().publishAllLocales({
        collectionName: POSTS,
        entryId: await post(),
        data: ANY_VERSION,
        ...named(),
      }),
    "previews publishing every language": async () =>
      collections().previewPublishAllLocales({
        collectionName: POSTS,
        entryId: await post(),
        ...named(),
      }),
    "unpublishes every language": async () =>
      collections().unpublishAllLocales({
        collectionName: POSTS,
        entryId: await post(),
        data: ANY_VERSION,
        ...named(),
      }),
    "discards the change that waits": async () =>
      collections().discardWorkingDraftCounted({
        collectionName: POSTS,
        entryId: await post(),
        version: ANY_VERSION,
        ...named(),
      }),
    "rewrites a field": async () => {
      const id = await post();
      return t.nextly.rewriteField({
        collection: POSTS,
        id,
        field: "title",
        locale: "en",
        expectedVersion: await versionOf(id),
        set: { value: "Rewritten" },
        reason: "Asked by a test",
        ...named(),
      });
    },
    "restores a version": async () =>
      t.nextly.versions.restore({
        collection: POSTS,
        id: await post(),
        versionNo: 1,
        _overwrite: true,
        ...named(),
      }),
    "restores from the trash": async () => {
      // A published entry with a change waiting is not restored for anybody.
      const id = await post({ waiting: false });
      await t.nextly.delete({ collection: POSTS, id, overrideAccess: true });
      return t.nextly.trash.restore({ collection: POSTS, id, ...named() });
    },
    "copies an entry": async () =>
      t.nextly.duplicate({ collection: POSTS, id: await post(), ...named() }),
    "publishes a Single": () =>
      t.nextly.updateSingle({
        slug: HOME,
        data: { title: "Home", status: "published", _overwrite: true },
        ...named(),
      }),
    "publishes every language of a Single": () =>
      singles().publishAllLocales(HOME, { data: ANY_VERSION, ...named() }),
    "previews publishing every language of a Single": () =>
      singles().previewPublishAllLocales(HOME, named()),
    "discards the change that waits on a Single": async () => {
      await t.nextly.updateSingle({
        slug: HOME,
        data: { title: "Waiting", _overwrite: true },
        ...named(),
      });
      return singles().discardWorkingDraftCounted({
        slug: HOME,
        version: ANY_VERSION,
        ...named(),
      });
    },
  };

  it.each(Object.entries(ROADS))(
    "lets trusted code name somebody else: %s",
    async (_road, run) => {
      expect(await outcomeOf(byKey(["read-users"], run))).toBe("done");
      // The control: the road works where no key made the request.
      expect(await outcomeOf(run())).toBe("done");
    }
  );

  describe("and the cache visitors read", () => {
    /** A cache as Next keeps one: by key, for whoever asks, a miss filled. */
    function sharedCache() {
      const kept = new Map<string, unknown>();
      const cache: UnstableCache =
        <T>(read: () => Promise<T>, keyParts?: string[]) =>
        async (): Promise<T> => {
          const at = JSON.stringify(keyParts);
          if (!kept.has(at)) kept.set(at, await read());
          return kept.get(at) as T;
        };
      return { cache, kept };
    }
    /** The posts as the owner may read them, or, naming nobody, a visitor. */
    const cachedPosts = (cache: UnstableCache, userId?: string) =>
      outcomeOf(
        applyCache(
          cache,
          () =>
            t.nextly.find({
              collection: POSTS,
              overrideAccess: false,
              ...(userId === undefined ? {} : { user: { id: userId } }),
            }),
          { tags: ["nextly:posts"], keyParts: ["posts"] }
        )
      );

    it("neither keeps what a key saw nor answers a key what it kept", async () => {
      const { cache, kept } = sharedCache();
      const reads = () =>
        byKey(["read-posts"], () => cachedPosts(cache, owner));
      const bare = () => byKey([], () => cachedPosts(cache, owner));

      // The key first: a visitor, who may not read posts, is not handed them.
      expect(await reads()).toBe("done");
      expect(kept.size).toBe(0);
      expect(await cachedPosts(cache)).toBe("AUTH_REQUIRED");
      // The visitor's refusal is kept, and is no answer for the key.
      expect(kept.size).toBe(1);
      expect(await reads()).toBe("done");
      // Nor is one key's answer another's.
      expect(await bare()).toBe("FORBIDDEN");
      expect(kept.size).toBe(1);
    });

    it("reads as whom it names once the key's request has ended", async () => {
      const { cache, kept } = sharedCache();
      let later: (() => Promise<string>) | undefined;
      await byKey([], () => {
        later = () => cachedPosts(cache, owner);
        return Promise.resolve();
      });
      // The owner, who may read posts, and not the key, which may not.
      expect(await later?.()).toBe("done");
      expect(kept.size).toBe(1);
    });
  });
});
