/**
 * What an AI run's draft writer writes, on a booted site, one dialect per
 * file: a save into the run's target as the run's caller, held as a draft,
 * through the ordinary save path, and never a save that would change what is
 * live.
 *
 * Every caller is real (a session cookie or an API key, authenticated as a
 * REST request is), and the run goes through core's AI service to a stub
 * provider that writes through the writer it is handed. Pinned:
 *
 * - a published entry's save is held as its draft, the live copy unchanged;
 * - a save is refused where it would go live (no draft lifecycle, or a
 *   published entry of a collection that keeps no draft beside it);
 * - a save of a field the caller may not update is refused;
 * - a caller whose rights were taken away between the run and the write is
 *   refused;
 * - a draft holds nothing its caller couldn't have saved by hand: a key
 *   narrower than its owner writes as the key, and no lifecycle or system
 *   field is ever written;
 * - the API key a run names is attribution only: a provider that changes it
 *   changes nothing a save is judged by.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { apiKeyScopeFrom } from "../../../auth/authenticated-scope";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  type AuthContext,
  requireAuthentication,
} from "../../../auth/middleware/index";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  json,
  number,
  relationship,
  repeater,
  text,
} from "../../../config";
import * as diHelpers from "../../../dispatcher/helpers/di";
import { NextlyError } from "../../../errors/nextly-error";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { wrapCollectionsForPlugin } from "../../../plugins/service-opts";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";
import { seedBuilderCollection } from "../../../plugins/__tests__/seed-builder-entity";
import { withDraftOnlyWrite } from "../../versions/draft-only-write";
import { resolveVersionsConfig } from "../../versions/resolve-config";
import { VersionConflictError } from "../../versions/version-conflict";
import type { AIProvider, AIProviderRunRequest } from "../ai-contract";
import { aiService } from "../ai-wiring";

const ORIGIN = "http://localhost";
const OWNER = "@test/aid";

const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

/** How many updates of `aid_split` its `beforeChange` hook was run for. */
const splitUpdates = { count: 0 };

/** Drafts beside a published copy: a published entry's save is held. */
const SPLIT = defineCollection({
  slug: "aid_split",
  status: true,
  versions: { drafts: true },
  hooks: {
    beforeChange: [
      ({
        data,
        operation,
      }: {
        data?: Record<string, unknown>;
        operation?: string;
      }) => {
        if (operation === "update") splitUpdates.count += 1;
        // Publishes any save whose alt text says so: a hook a draft-only
        // save must not let publish it.
        if (data?.["alt"] === "go live")
          return { ...data, status: "published" };
        // Unpublishes any save whose alt text says so: a draft-only save must
        // not let it take a published entry out of published either.
        if (data?.["alt"] === "go dark") return { ...data, status: "draft" };
        return data;
      },
    ],
  },
  fields: [
    text({ name: "title" }),
    text({ name: "alt" }),
    // A field no one may write: its rule answers no to every update.
    text({ name: "locked", access: { update: () => false } }),
    // A group anyone may write, but whose `secret` child no one may.
    group({
      name: "seo",
      fields: [
        text({ name: "caption" }),
        text({ name: "secret", access: { update: () => false } }),
      ],
    }),
    // A repeater anyone may write, whose rows' `secret` no one may.
    repeater({
      name: "credits",
      fields: [
        text({ name: "name" }),
        text({ name: "secret", access: { update: () => false } }),
      ],
    }),
  ],
});

/** The draft lifecycle with no draft beside a published copy. */
const HISTORY = defineCollection({
  slug: "aid_history",
  status: true,
  fields: [text({ name: "title" }), text({ name: "alt" })],
});

/**
 * Translated, with drafts beside a published copy, and an `alt` field whose
 * update rule lets a write in French alone change it.
 */
/** What a translated entry's shared relationship points at. */
const TAGS = defineCollection({
  slug: "aid_tags",
  fields: [text({ name: "title" })],
});

/** A field group holding no text: every language shares its values. */
const BADGE = defineFieldGroup({
  slug: "aid_badge",
  fields: [number({ name: "rank" })],
});

/** A field group one of whose fields no one may update. */
const RULED = defineFieldGroup({
  slug: "aid_ruled",
  fields: [
    text({ name: "label" }),
    text({ name: "code", access: { update: () => false } }),
  ],
});

/** A field group holding a group, one of whose fields no one may update. */
const NESTED = defineFieldGroup({
  slug: "aid_nested",
  fields: [
    group({
      name: "details",
      fields: [
        text({ name: "label" }),
        text({ name: "code", access: { update: () => false } }),
      ],
    }),
  ],
});

/** A field group one of whose fields no one may create, only change. */
const CREATE_RULED = defineFieldGroup({
  slug: "aid_create_ruled",
  fields: [
    text({ name: "label" }),
    text({ name: "code", access: { create: false } }),
  ],
});

/** A field group whose field's rule lets everyone change it. */
const OPEN_RULE = defineFieldGroup({
  slug: "aid_open_rule",
  fields: [text({ name: "label", access: { update: true } })],
});

/** A field group holding another, whose field no one may update. */
const OUTER = defineFieldGroup({
  slug: "aid_outer",
  fields: [fieldGroup({ name: "core", component: "aid_ruled" } as never)],
});

/** A field group a plugin contributes, not the site, one of whose fields no one may update. */
const PLUGIN_RULED = defineFieldGroup({
  slug: "aid_plugin_ruled",
  fields: [
    text({ name: "label" }),
    text({ name: "code", access: { update: () => false } }),
  ],
});

/**
 * While armed, the next save of `aid_parts` closes its `guarded` field's
 * update rule as a `beforeUpdate` hook runs, before the save's own field
 * rules are applied.
 */
const guardFlip = { armed: false, closed: false };

/**
 * While armed, the next save of `aid_parts` has a `beforeUpdate` hook write
 * its `screened` field as "blocked", a value that field's rule refuses.
 */
const screenRewrite = { armed: false };

/**
 * While armed, the next save of `aid_parts` has a `beforeUpdate` hook add
 * `blocked: true` to its `settings`, a value that field's rule refuses.
 */
const settingsRewrite = { armed: false };

/** Drafts, and field groups whose parts have edit rules, and ones whose parts don't. */
const PARTS = defineCollection({
  slug: "aid_parts",
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    text({ name: "alt" }),
    // Refused only for the value "blocked", which a hook may write mid-save.
    text({
      name: "screened",
      access: {
        update: ({ data }: { data?: Record<string, unknown> }) =>
          data?.["screened"] !== "blocked",
      },
    }),
    // JSON, refused only for a value holding `blocked: true`.
    json({
      name: "settings",
      access: {
        update: ({ data }: { data?: Record<string, unknown> }) =>
          (data?.["settings"] as { blocked?: unknown } | undefined)?.blocked !==
          true,
      },
    }),
    // A group with no rules of its own, and a list whose rows hold one.
    group({
      name: "box",
      fields: [text({ name: "heading" }), text({ name: "note" })],
    }),
    repeater({
      name: "boxRows",
      fields: [
        group({
          name: "part",
          fields: [text({ name: "heading" }), text({ name: "note" })],
        }),
      ],
    }),
    // Open until the stub plugin's `beforeUpdate` hook closes it, mid-save.
    text({ name: "guarded", access: { update: () => !guardFlip.closed } }),
    fieldGroup({ name: "ruled", component: "aid_ruled" } as never),
    fieldGroup({ name: "nested", component: "aid_nested" } as never),
    fieldGroup({ name: "createRuled", component: "aid_create_ruled" } as never),
    fieldGroup({ name: "wrapper", component: "aid_outer" } as never),
    fieldGroup({ name: "pluginRuled", component: "aid_plugin_ruled" } as never),
    // A list whose rows hold a field group whose parts have edit rules.
    repeater({
      name: "kitRows",
      fields: [fieldGroup({ name: "part", component: "aid_ruled" } as never)],
    }),
    fieldGroup({ name: "badge", component: "aid_badge" } as never),
    fieldGroup({ name: "openRule", component: "aid_open_rule" } as never),
  ],
});

/** While set, a save of the UI-built `aid_ui` has a hook add this tag to its `topics`. */
const uiTopic: { add?: string } = {};

/** While set, a save of `aid_local` has its hook write `meta` back as this. */
const metaEcho: { value?: unknown } = {};

const LOCAL = defineCollection({
  slug: "aid_local",
  localized: true,
  status: true,
  versions: { drafts: true },
  hooks: {
    beforeChange: [
      ({ data }: { data?: Record<string, unknown> }) =>
        metaEcho.value === undefined ? data : { ...data, meta: metaEcho.value },
    ],
  },
  fields: [
    text({ name: "title", localized: true }),
    text({
      name: "alt",
      localized: true,
      access: { update: ({ locale }: { locale?: string }) => locale === "fr" },
    }),
    // Shared: one value for every language, kept on the main row.
    text({ name: "credit", localized: false }),
    // Shared too: a many-to-many, a field group with no text, and JSON.
    relationship({ name: "tags", relationTo: "aid_tags", hasMany: true }),
    fieldGroup({ name: "badge", component: "aid_badge" } as never),
    json({ name: "meta" }),
    // One structure for every language, its text each language's own.
    repeater({ name: "steps", fields: [text({ name: "label" })] }),
  ],
});

/** Translated, with drafts, and read and changed in French alone. */
const FRENCH_ONLY = defineCollection({
  slug: "aid_fr",
  localized: true,
  status: true,
  versions: { drafts: true },
  access: {
    read: ({ locale }: { locale?: string }) => locale === "fr",
    update: ({ locale }: { locale?: string }) => locale === "fr",
  },
  fields: [
    text({ name: "title", localized: true }),
    text({ name: "alt", localized: true }),
  ],
});

/**
 * While set, the next write of `aid_retry` loses its version-number race once,
 * after its version is inserted, and its transaction is tried again whole.
 */
const retryOnce = { armed: false };

/** Drafts, and an in-transaction handler that can make a write try again. */
const RETRY = defineCollection({
  slug: "aid_retry",
  status: true,
  versions: { drafts: true },
  fields: [text({ name: "title" }), text({ name: "alt" })],
});

/**
 * Drafts, read through a rule that answers a row filter: core shows such a
 * reader the live row, never a working draft held beside it.
 */
const FILTERED = defineCollection({
  slug: "aid_filtered",
  status: true,
  versions: { drafts: true },
  access: {
    read: () => ({ title: { equals: "t" } }) as unknown as boolean,
  },
  fields: [text({ name: "title" }), text({ name: "alt" })],
});

/** No lifecycle: every save is live. */
const PLAIN = defineCollection({
  slug: "aid_plain",
  fields: [text({ name: "title" }), text({ name: "alt" })],
});

/** The provider, and the task whose result is a draft, which it declares. */
function stubAI() {
  const state: {
    acting: (request: AIProviderRunRequest) => Promise<void>;
  } = { acting: async () => undefined };
  const provider: AIProvider = {
    permissions: DECLARED,
    status: () => ({ roles: { fast: true } }),
    run: async request => {
      await state.acting(request);
      return {
        output: "ok",
        usage: {
          model: "stub",
          tokensIn: 1,
          tokensOut: 1,
          estimatedCostMicroUsd: 1,
        },
      };
    },
    stream: () => Promise.reject(new Error("not used here")),
    embed: () => Promise.reject(new Error("not used here")),
  };
  const plugin = definePlugin({
    name: OWNER,
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides: ["ai"],
    contributes: {
      services: { ai: () => provider },
      // Contributed by the plugin alone, never in the site's own config.
      fieldGroups: [PLUGIN_RULED],
      permissions: Object.values(DECLARED).map(p => ({ ...p })),
      aiTasks: [
        {
          name: "draft",
          version: 1,
          title: "Draft",
          description: "Writes a draft.",
          input: z.object({}),
          output: z.string(),
          role: "fast" as const,
          instructions: "Write it.",
          resultGoesTo: "draft" as const,
        },
      ],
    },
    init(ctx) {
      // Runs inside each write's transaction, after its version is inserted:
      // armed, it throws the conflict a lost version-number race throws, and
      // the write's transaction is rolled back and tried again whole.
      ctx.hooks.onInTransaction("aid_retry", () => {
        if (!retryOnce.armed) return;
        retryOnce.armed = false;
        throw new VersionConflictError();
      });
      // Closes `aid_parts`' guarded field to updates, once armed, as a save
      // of it runs its `beforeUpdate` hooks: before its field rules.
      ctx.hooks.on("beforeUpdate", "aid_parts", hook => {
        if (guardFlip.armed) {
          guardFlip.armed = false;
          guardFlip.closed = true;
        }
        const data = (hook as { data?: Record<string, unknown> }).data;
        if (screenRewrite.armed) {
          screenRewrite.armed = false;
          return { ...data, screened: "blocked" };
        }
        if (settingsRewrite.armed) {
          settingsRewrite.armed = false;
          const settings = data?.["settings"];
          return {
            ...data,
            settings: {
              ...(typeof settings === "object" ? settings : {}),
              blocked: true,
            },
          };
        }
        return data;
      });
      // A site's hook on a collection built in the admin, which adds a value
      // to its many-to-many (kept in a table of its own) as a save is made.
      ctx.hooks.on("beforeChange", "aid_ui", hook => {
        const data = (hook as { data?: Record<string, unknown> }).data;
        return uiTopic.add === undefined
          ? data
          : { ...data, topics: [uiTopic.add] };
      });
    },
  });
  return { state, plugin };
}

/** Authenticate `headers` exactly as a REST request would. */
async function authenticated(
  headers: Record<string, string>
): Promise<AuthContext> {
  const auth = await requireAuthentication(
    new Request(`${ORIGIN}/api/me`, { headers })
  );
  if (auth instanceof Response || !("userId" in auth)) {
    throw new Error(`the caller did not authenticate: ${JSON.stringify(auth)}`);
  }
  return auth;
}

async function permissionIds(t: TestNextly, slugs: readonly string[]) {
  const all = (await t.nextly.permissions.find({ limit: 1000 })).items;
  return slugs.map(slug => {
    const found = all.find(p => p.slug === slug);
    if (found === undefined) throw new Error(`no permission ${slug}`);
    return String(found.id);
  });
}

async function roleWith(t: TestNextly, slug: string, perms: string[]) {
  const role = await t.nextly.roles.create({
    data: { name: slug, slug, permissionIds: await permissionIds(t, perms) },
  });
  return String(role.item.id);
}

/** What a run's writer did: nothing yet, its answer, or its refusal's code. */
type Outcome = { saved: unknown } | { refused: string } | null;

export function describeAIRunDrafts(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  (configured ? describe : describe.skip)(
    `what an AI run's draft writer writes (${dialect})`,
    () => {
      let t: TestNextly;
      let ai: ReturnType<typeof stubAI>;
      const ids: Record<string, string> = {};
      const headers: Record<string, Record<string, string>> = {};
      const editing = [
        "use-ai",
        "read-aid_split",
        "update-aid_split",
        "read-aid_history",
        "update-aid_history",
        "publish-aid_split",
        "unpublish-aid_split",
        "read-aid_plain",
        "update-aid_plain",
        "read-aid_local",
        "update-aid_local",
        "read-aid_tags",
        "read-aid_parts",
        "update-aid_parts",
        "read-aid_filtered",
        "update-aid_filtered",
      ];

      beforeAll(async () => {
        ai = stubAI();
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          collections: [
            SPLIT,
            HISTORY,
            PLAIN,
            LOCAL,
            TAGS,
            FRENCH_ONLY,
            RETRY,
            PARTS,
            FILTERED,
          ],
          fieldGroups: [BADGE, RULED, NESTED, CREATE_RULED, OPEN_RULE, OUTER],
          localization: { locales: ["en", "fr"], defaultLocale: "en" },
          seedPublic: true,
          plugins: [ai.plugin],
        });
        // Built in the admin: translated, with drafts, and a many-to-many
        // kept in a junction table, shared by every language.
        await seedBuilderCollection(t.adapter, {
          slug: "aid_ui",
          localized: true,
          status: true,
          versions: resolveVersionsConfig({ drafts: true }, true),
          fields: [
            { name: "summary", type: "text", localized: true },
            {
              name: "topics",
              type: "relationship",
              options: { relationType: "manyToMany", target: "aid_tags" },
            },
          ],
        });
        const root = await t.nextly.users.create({
          email: "root@aid.test",
          password: "Password123!",
          data: { name: "root", isActive: true },
        });
        ids.root = String((root.item as { id: string | number }).id);
        ids.editorRole = await roleWith(t, "aid_editor", editing);
        // What the editor's narrow key holds: reads, and no update.
        const narrowRole = await roleWith(t, "aid_narrow", [
          "use-ai",
          "read-aid_split",
        ]);
        const editor = await t.nextly.users.create({
          email: "editor@aid.test",
          password: "Password123!",
          data: { name: "editor", isActive: true },
        });
        ids.editor = String((editor.item as { id: string | number }).id);
        await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(
          ids.editor,
          ids.editorRole
        );
        const keys = t.getService("apiKeyService");
        const narrow = await keys.createApiKey(ids.editor, {
          name: "narrow key",
          tokenType: "role-based",
          roleId: narrowRole,
          expiresIn: "unlimited",
        });
        headers.narrow = { authorization: `Bearer ${narrow.key}` };
        const full = await keys.createApiKey(ids.editor, {
          name: "editor key",
          tokenType: "role-based",
          roleId: ids.editorRole,
          expiresIn: "unlimited",
        });
        headers.full = { authorization: `Bearer ${full.key}` };
        ids.fullKey = String(full.meta.id);
        const token = await signAccessToken(
          buildClaims({
            userId: ids.editor,
            email: "editor@aid.test",
            name: "editor",
            image: null,
            roleIds: [ids.editorRole],
            sessionEpoch: 0,
          }),
          process.env.NEXTLY_SECRET ?? ""
        );
        headers.editor = { cookie: `nextly_session=${token}` };
        // A translator: AI and the French-only collection, whose rules let
        // them read and change it in French alone.
        ids.translatorRole = await roleWith(t, "aid_translator", [
          "use-ai",
          "read-aid_fr",
          "update-aid_fr",
        ]);
        const translator = await t.nextly.users.create({
          email: "translator@aid.test",
          password: "Password123!",
          data: { name: "translator", isActive: true },
        });
        ids.translator = String(
          (translator.item as { id: string | number }).id
        );
        await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(
          ids.translator,
          ids.translatorRole
        );
        headers.translator = {
          cookie: `nextly_session=${await signAccessToken(
            buildClaims({
              userId: ids.translator,
              email: "translator@aid.test",
              name: "translator",
              image: null,
              roleIds: [ids.translatorRole],
              sessionEpoch: 0,
            }),
            process.env.NEXTLY_SECRET ?? ""
          )}`,
        };
      }, 180_000);

      afterAll(async () => {
        await t?.destroy();
      });

      /** A new entry of `collection`, made by the system. */
      async function entry(
        collection: string,
        status?: "published" | "draft"
      ): Promise<string> {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection,
          data: {
            title: "t",
            alt: "before",
            ...(status === undefined ? {} : { status }),
          },
        } as never)) as unknown as { item: { id: string | number } };
        return String(made.item.id);
      }

      /** An entry as the system reads it: its live copy, or its working draft. */
      async function read(collection: string, id: string, draft = false) {
        return (await t.nextly.findByID({
          collection,
          id,
          overrideAccess: true,
          status: "all",
          ...(draft ? { draft: true } : {}),
        } as never)) as unknown as Record<string, unknown>;
      }

      /**
       * Runs the draft task on `collection`'s entry `id` as `who`, the
       * provider doing `act` with the run's request; answers what the
       * writer did.
       */
      async function runAs(
        who: string,
        collection: string,
        id: string,
        act: (request: AIProviderRunRequest) => Promise<unknown>,
        locale?: string,
        field = "alt"
      ): Promise<Outcome> {
        let outcome: Outcome = null;
        ai.state.acting = async request => {
          try {
            outcome = { saved: await act(request) };
          } catch (error) {
            if (!NextlyError.is(error)) throw error;
            outcome = { refused: String(error.code) };
          }
        };
        await aiService().run(await authenticated(headers[who] ?? {}), {
          task: { owner: OWNER, name: "draft" },
          input: {},
          target: {
            collection,
            id,
            field,
            ...(locale === undefined ? {} : { locale }),
          },
        });
        return outcome;
      }

      /** The writer a run was handed, or a failure naming its absence. */
      function writerOf(request: AIProviderRunRequest) {
        if (request.drafts === undefined) throw new Error("no draft writer");
        return request.drafts;
      }

      it("holds a published entry's save as its draft, as the caller, its live copy unchanged", async () => {
        const id = await entry("aid_split", "published");
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ alt: "after" })
        );
        expect(outcome).toMatchObject({ saved: { id } });
        expect((await read("aid_split", id))["alt"]).toBe("before");
        expect((await read("aid_split", id))["status"]).toBe("published");
        expect((await read("aid_split", id, true))["alt"]).toBe("after");
        const versions = (await t.nextly.versions.list({
          collection: "aid_split",
          id,
          overrideAccess: true,
        } as never)) as unknown as {
          items: { createdBy: string | null; versionNo: number | null }[];
        };
        expect(versions.items[0]?.createdBy).toBe(ids.editor);
        // The save names the version it recorded, exactly.
        const saved = (outcome as { saved: { versions: unknown } } | null)
          ?.saved.versions;
        expect(saved).toEqual([
          {
            versionNo: versions.items[0]?.versionNo,
            locale: null,
          },
        ]);
      });

      it("refuses a run into a field holding a field group whose parts have edit rules of their own before the provider is asked, and a draft save of one before anything is written; one whose parts have none, or only open rules, saves", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_parts",
          data: { title: "t", alt: "before", status: "published" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const ruled: [string, Record<string, unknown> | unknown[]][] = [
          // A rule on the group's own field.
          ["ruled", { label: "new label", code: "new code" }],
          // On a field of a group inside the field group.
          ["nested", { details: { label: "new label", code: "new code" } }],
          // A create rule, judged where the save adds the instance.
          ["createRuled", { label: "new label", code: "new code" }],
          // On a field group inside the field group.
          ["wrapper", { core: { label: "new label", code: "new code" } }],
          // On a field group a plugin contributes, not the site's config.
          ["pluginRuled", { label: "new label", code: "new code" }],
          // On a field group in a list's rows.
          ["kitRows", [{ part: { label: "new label", code: "new code" } }]],
        ];
        for (const [field, value] of ruled) {
          // The run naming the field is refused as it is admitted: the
          // provider is never asked.
          let asked = false;
          const refusal = await runAs(
            "editor",
            "aid_parts",
            id,
            async () => {
              asked = true;
              return undefined;
            },
            undefined,
            field
          ).then(
            () => null,
            (error: unknown) => (NextlyError.is(error) ? error : null)
          );
          expect(refusal?.code, field).toBe("FORBIDDEN");
          expect(refusal?.publicMessage).toContain(
            "AI can't fill this field yet, because some of its parts have their own edit rules."
          );
          expect(asked, field).toBe(false);
          // A draft of a run admitted for another field may not save it
          // either: refused before anything is written.
          const outcome = await runAs("editor", "aid_parts", id, request =>
            writerOf(request).save({ [field]: value })
          );
          expect(outcome, field).toEqual({ refused: "FORBIDDEN" });
          expect(
            JSON.stringify((await read("aid_parts", id, true))[field] ?? null),
            field
          ).not.toContain("new label");
        }
        // The controls: a field group whose parts have no rules of their own,
        // and one whose field's rule is written as open.
        const opened: [string, Record<string, unknown>, string][] = [
          ["badge", { rank: 2 }, "rank"],
          ["openRule", { label: "an open label" }, "label"],
        ];
        for (const [field, value, key] of opened) {
          const saved = await runAs(
            "editor",
            "aid_parts",
            id,
            request => writerOf(request).save({ [field]: value }),
            undefined,
            field
          );
          expect(saved, field).toHaveProperty("saved");
          expect(
            (
              (await read("aid_parts", id, true))[field] as Record<
                string,
                unknown
              >
            )?.[key]
          ).toBe(value[key]);
        }
      });

      it("undoes a draft save whose field the rules closed during the save, the values it did write with it", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_parts",
          data: {
            title: "t",
            alt: "before",
            guarded: "old guard",
            status: "published",
          },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        guardFlip.armed = true;
        let outcome: Outcome;
        try {
          outcome = await runAs("editor", "aid_parts", id, request =>
            writerOf(request).save({ guarded: "new guard", alt: "new alt" })
          );
        } finally {
          guardFlip.armed = false;
          guardFlip.closed = false;
        }
        // The control: the rule did close during the save.
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        // Nothing of the save stands, not even the field the rules let by.
        const draft = await read("aid_parts", id, true);
        expect(draft["alt"]).toBe("before");
        expect(draft["guarded"]).toBe("old guard");
      });

      it("undoes a draft save a hook rewrote into a value its field's rule refuses, the values it did write with it", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_parts",
          data: {
            title: "t",
            alt: "before",
            screened: "old screen",
            status: "published",
          },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        screenRewrite.armed = true;
        let outcome: Outcome;
        try {
          // "allowed" passes the rule before the save; the hook makes it
          // "blocked", which the save's own field rules refuse.
          outcome = await runAs("editor", "aid_parts", id, request =>
            writerOf(request).save({ screened: "allowed", alt: "new alt" })
          );
        } finally {
          screenRewrite.armed = false;
        }
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        const draft = await read("aid_parts", id, true);
        expect(draft["screened"]).toBe("old screen");
        expect(draft["alt"]).toBe("before");
        // The control: the same field, with no hook rewriting it, saves.
        const saved = await runAs("editor", "aid_parts", id, request =>
          writerOf(request).save({ screened: "allowed" })
        );
        expect(saved).toHaveProperty("saved");
        expect((await read("aid_parts", id, true))["screened"]).toBe("allowed");
      });

      it("undoes a draft save clearing a JSON value a hook made refusable, the whole of it kept as it was", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_parts",
          data: {
            title: "t",
            alt: "before",
            settings: { keep: "me" },
            status: "published",
          },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        settingsRewrite.armed = true;
        let outcome: Outcome;
        try {
          // `{}` passes the rule before the save; the hook adds
          // `blocked: true`, which the save's own field rules refuse.
          outcome = await runAs("editor", "aid_parts", id, request =>
            writerOf(request).save({ settings: {}, alt: "new alt" })
          );
        } finally {
          settingsRewrite.armed = false;
        }
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        const draft = await read("aid_parts", id, true);
        expect(draft["settings"]).toEqual({ keep: "me" });
        expect(draft["alt"]).toBe("before");
        // The control: the same clearing, with no hook adding to it, saves.
        const saved = await runAs("editor", "aid_parts", id, request =>
          writerOf(request).save({ settings: {} })
        );
        expect(saved).toHaveProperty("saved");
        expect((await read("aid_parts", id, true))["settings"]).toEqual({});
      });

      it("stores a group, and a list row's group, as sent: a child the save is sent without is cleared", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_parts",
          data: {
            title: "t",
            alt: "before",
            box: { heading: "old", note: "x" },
            boxRows: [{ part: { heading: "old", note: "x" } }],
            status: "published",
          },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const rowsBefore = (await read("aid_parts", id, true))["boxRows"] as {
          id?: unknown;
        }[];
        // Through the save every AI draft and accept is made with.
        const outcome = await runAs("editor", "aid_parts", id, request =>
          writerOf(request).save({
            box: { heading: "new" },
            boxRows: [{ id: rowsBefore[0]?.id, part: { heading: "new" } }],
          })
        );
        expect(outcome).toHaveProperty("saved");
        const draft = await read("aid_parts", id, true);
        expect(draft["box"]).toEqual({ heading: "new" });
        expect(
          (draft["boxRows"] as { part?: unknown }[]).map(row => row.part)
        ).toEqual([{ heading: "new" }]);
      });

      it("undoes a draft save whose group left out a child the rules keep, beside a sibling it did change", async () => {
        // Published with the group, no draft beside it: the save puts a
        // refused value back from this copy.
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_split",
          data: {
            title: "t",
            alt: "before",
            seo: { caption: "old", secret: "keep" },
            status: "published",
          },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        // The secret is left out, a removal its rule refuses; the caption is
        // changed, as the editor may.
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ seo: { caption: "new" } })
        );
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        expect((await read("aid_split", id, true))["seo"]).toMatchObject({
          caption: "old",
          secret: "keep",
        });
      });

      it("undoes a draft save that drops a list row the rules keep, beside a row it did change", async () => {
        // Published with two credits, no draft beside it: the save puts a
        // row whose removal it refuses back from this copy.
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_split",
          data: {
            title: "t",
            alt: "before",
            credits: [{ name: "a", secret: "keep" }, { name: "b" }],
            status: "published",
          },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const rows = (await read("aid_split", id, true))["credits"] as {
          id?: unknown;
        }[];
        // The first row, holding a secret no one may change, is dropped; the
        // second is renamed, as the editor may.
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ credits: [{ id: rows[1]?.id, name: "b2" }] })
        );
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        expect(
          ((await read("aid_split", id, true))["credits"] as unknown[]).map(
            row => (row as { name?: unknown }).name
          )
        ).toEqual(["a", "b"]);
      });

      it("saves a draft against the version its check read, so a save made in between is refused, not written over", async () => {
        const id = await entry("aid_split", "published");
        // Another save lands between the run's check (before a model is
        // asked) and its draft save.
        const outcome = await runAs(
          "editor",
          "aid_split",
          id,
          async request => {
            const writer = writerOf(request);
            await writer.check();
            await t.nextly.update({
              collection: "aid_split",
              id,
              overrideAccess: true,
              data: { alt: "edited meanwhile", _overwrite: true },
            } as never);
            return writer.save({ alt: "from the run" });
          }
        );
        expect(outcome).toEqual({ refused: "STALE_VERSION" });
        expect((await read("aid_split", id, true))["alt"]).toBe(
          "edited meanwhile"
        );
        // The control: with nothing in between, the draft is saved.
        const quiet = await entry("aid_split", "published");
        const saved = await runAs(
          "editor",
          "aid_split",
          quiet,
          async request => {
            const writer = writerOf(request);
            await writer.check();
            return writer.save({ alt: "from the run" });
          }
        );
        expect(saved).toHaveProperty("saved");
        expect((await read("aid_split", quiet, true))["alt"]).toBe(
          "from the run"
        );
      });

      it("refuses a run's later save where its last save answered no version, as an update naming none", async () => {
        const id = await entry("aid_split", "published");
        const service = t.getService("collectionService") as unknown as {
          updateEntry: (...args: unknown[]) => Promise<unknown>;
        };
        const callThrough = service.updateEntry.bind(service);
        // The first save's answer publishes no version, as a response may.
        const answered = vi
          .spyOn(service, "updateEntry")
          .mockImplementationOnce(async (...args: unknown[]) => {
            const result = (await callThrough(...args)) as Record<
              string,
              unknown
            >;
            delete result["_rev"];
            return result;
          });
        let outcome: Outcome;
        let first: unknown;
        try {
          outcome = await runAs("editor", "aid_split", id, async request => {
            const writer = writerOf(request);
            await writer.check();
            first = await writer.save({ alt: "first save" });
            return writer.save({ alt: "second save" });
          });
        } finally {
          answered.mockRestore();
        }
        expect(first).toMatchObject({ rev: null });
        // It names no version, which core refuses.
        expect(outcome).toEqual({ refused: "VERSION_REQUIRED" });
        expect((await read("aid_split", id, true))["alt"]).toBe("first save");
      });

      it("refuses an AI run, before any draft writer, to an editor whose view wouldn't show a pending edit", async () => {
        // Published, with a pending edit held as its draft, which an editor
        // whose read rule answers a row filter isn't shown: the run is
        // refused at admission, as the entry would be to their read, so no
        // draft is ever written over that edit.
        const id = await entry("aid_filtered", "published");
        await t.nextly.update({
          collection: "aid_filtered",
          id,
          overrideAccess: true,
          data: { alt: "a pending edit", _overwrite: true },
        } as never);
        let wrote = false;
        const refused = await runAs(
          "editor",
          "aid_filtered",
          id,
          async request => {
            wrote = true;
            return writerOf(request).save({ alt: "from the run" });
          }
        ).then(
          () => "admitted",
          (error: unknown) => (NextlyError.is(error) ? error.code : error)
        );
        expect(refused).toBe("NOT_FOUND");
        expect(wrote).toBe(false);
        expect((await read("aid_filtered", id, true))["alt"]).toBe(
          "a pending edit"
        );
        // The control: an editor whose view shows the pending edit is let in.
        const shown = await entry("aid_split", "published");
        const allowed = await runAs("editor", "aid_split", shown, request =>
          writerOf(request).save({ alt: "from the run" })
        );
        expect(allowed).toHaveProperty("saved");
      });

      it("refuses a draft save when there is no transaction to hold it, and writes nothing", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_parts",
          data: { title: "t", alt: "before", status: "published" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const missing = vi
          .spyOn(diHelpers, "getAdapterFromDI")
          .mockReturnValue(undefined);
        let outcome: Outcome;
        let looked = 0;
        try {
          outcome = await runAs("editor", "aid_parts", id, request =>
            writerOf(request).save({ alt: "unheld alt" })
          );
        } finally {
          looked = missing.mock.calls.length;
          missing.mockRestore();
        }
        // The control: the writer did look for the adapter, and found none.
        expect(looked).toBeGreaterThan(0);
        expect(outcome).toEqual({ refused: "SERVICE_UNAVAILABLE" });
        expect((await read("aid_parts", id, true))["alt"]).toBe("before");
      });

      it("names the versions an update recorded on the plugin facade alone, never in a REST or Direct API answer", async () => {
        const id = await entry("aid_split", "published");
        const collections = wrapCollectionsForPlugin(
          t.getService("collectionService")
        );
        const facade = await collections.updateEntry(
          "aid_split",
          id,
          { alt: "by the facade", _overwrite: true },
          {
            as: "user",
            user: { id: ids.editor, email: "editor@aid.test", name: "editor" },
          } as never
        );
        expect(facade.versions?.length).toBe(1);

        const direct = (await t.nextly.update({
          collection: "aid_split",
          id,
          overrideAccess: true,
          data: { alt: "by the direct api", _overwrite: true },
        } as never)) as unknown as Record<string, unknown>;
        expect(direct).not.toHaveProperty("versions");
        expect(direct["item"]).not.toHaveProperty("versions");

        const segments = ["collections", "aid_split", "entries", id];
        const rest = await createDynamicHandlers().PATCH(
          new Request(`${ORIGIN}/api/${segments.join("/")}`, {
            method: "PATCH",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              ...headers.editor,
            },
            body: JSON.stringify({ alt: "by rest", _overwrite: true }),
          }),
          { params: Promise.resolve({ params: segments }) }
        );
        expect(rest.status).toBe(200);
        const body = (await rest.json()) as Record<string, unknown>;
        expect(body).toHaveProperty("item");
        expect(body).not.toHaveProperty("versions");
        expect(body["item"]).not.toHaveProperty("versions");
      });

      it("names only the versions of the attempt that committed, when a save's transaction is tried again", async () => {
        const collections = wrapCollectionsForPlugin(
          t.getService("collectionService")
        );
        // An entry not yet published, and one published, whose saves take
        // different paths through the update.
        for (const status of ["draft", "published"] as const) {
          const id = await entry("aid_retry", status);
          retryOnce.armed = true;
          const facade = await collections.updateEntry(
            "aid_retry",
            id,
            { alt: `tried twice (${status})`, _overwrite: true },
            { as: "system" }
          );
          // The control: the first attempt did lose its race, so the save's
          // transaction was tried again.
          expect(retryOnce.armed).toBe(false);
          const versions = (await t.nextly.versions.list({
            collection: "aid_retry",
            id,
            overrideAccess: true,
          } as never)) as unknown as {
            items: { versionNo: number | null }[];
          };
          // Exactly the version the committed attempt recorded: the one the
          // rolled-back attempt inserted is gone with it.
          expect(facade.versions).toEqual([
            { versionNo: versions.items[0]?.versionNo, locale: null },
          ]);
        }
      });

      it("reads an editor's view of an entry: the working draft for one who may update it, the live row for one who may read but not update", async () => {
        const id = await entry("aid_split", "published");
        await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ alt: "pending" })
        );
        const collections = wrapCollectionsForPlugin(
          t.getService("collectionService")
        );
        const editor = await collections.findEntryById("aid_split", id, {
          as: "user",
          user: { id: ids.editor, email: "editor@aid.test", name: "editor" },
          withWorkingDraft: true,
        } as never);
        expect((editor as Record<string, unknown>)["alt"]).toBe("pending");
        const narrow = await authenticated(headers.narrow ?? {});
        const reader = await collections.findEntryById("aid_split", id, {
          as: "user",
          user: { id: ids.editor, email: "editor@aid.test", name: "editor" },
          authenticatedScope: apiKeyScopeFrom(narrow),
          withWorkingDraft: true,
        } as never);
        expect((reader as Record<string, unknown>)["alt"]).toBe("before");
        // And no other method takes it.
        await expect(
          collections.listEntries("aid_split", {}, {
            as: "user",
            user: { id: ids.editor, email: "editor@aid.test", name: "editor" },
            withWorkingDraft: true,
          } as never)
        ).rejects.toThrow("withWorkingDraft applies to findEntryById only.");
      });

      it("judges a draft's fields in the language it writes, as the save does", async () => {
        const id = await entry("aid_local", "published");
        // Published in French too, so a read in French finds it.
        await t.nextly.update({
          collection: "aid_local",
          id,
          locale: "fr",
          overrideAccess: true,
          data: {
            title: "t",
            alt: "avant",
            status: "published",
            _overwrite: true,
          },
        } as never);
        const french = await runAs(
          "editor",
          "aid_local",
          id,
          request => writerOf(request).save({ alt: "en français" }),
          "fr"
        );
        expect(french).toMatchObject({ saved: { id } });
        const english = await runAs(
          "editor",
          "aid_local",
          id,
          request => writerOf(request).save({ alt: "in English" }),
          "en"
        );
        expect(english).toEqual({ refused: "FORBIDDEN" });
      });

      /** An entry of `aid_local` published in English and in French. */
      async function publishedInBoth(): Promise<string> {
        const id = await entry("aid_local", "published");
        await t.nextly.update({
          collection: "aid_local",
          id,
          locale: "fr",
          overrideAccess: true,
          data: {
            title: "t",
            alt: "avant",
            status: "published",
            _overwrite: true,
          },
        } as never);
        return id;
      }

      /** `aid_local`'s entry `id` as the system reads it in `locale`. */
      async function readIn(id: string, locale: string, draft = false) {
        return (await t.nextly.findByID({
          collection: "aid_local",
          id,
          locale,
          overrideAccess: true,
          ...(draft ? { draft: true } : {}),
        } as never)) as unknown as Record<string, unknown>;
      }

      it("admits a run for a translator in the language their rules allow, and refuses one in another", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_fr",
          data: { title: "t", alt: "before", status: "published" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        await t.nextly.update({
          collection: "aid_fr",
          id,
          locale: "fr",
          overrideAccess: true,
          data: {
            title: "t",
            alt: "avant",
            status: "published",
            _overwrite: true,
          },
        } as never);
        // In French: admitted, and the provider is asked.
        const french = await runAs(
          "translator",
          "aid_fr",
          id,
          async () => "asked",
          "fr"
        );
        expect(french).toEqual({ saved: "asked" });
        // In English, which their rules don't allow: refused at admission,
        // as missing, as their own read in English answers it.
        let asked = false;
        ai.state.acting = async () => {
          asked = true;
        };
        await expect(
          aiService().run(await authenticated(headers.translator ?? {}), {
            task: { owner: OWNER, name: "draft" },
            input: {},
            target: { collection: "aid_fr", id, field: "alt", locale: "en" },
          })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(asked).toBe(false);
      });

      it("refuses a run in another language whose target field every language shares, before the provider is asked", async () => {
        const id = await publishedInBoth();
        let asked = false;
        ai.state.acting = async () => {
          asked = true;
        };
        await expect(
          aiService().run(await authenticated(headers.editor ?? {}), {
            task: { owner: OWNER, name: "draft" },
            input: {},
            target: {
              collection: "aid_local",
              id,
              field: "credit",
              locale: "fr",
            },
          })
        ).rejects.toMatchObject({ code: "INVALID_INPUT" });
        expect(asked).toBe(false);
        for (const locale of ["en", "fr"]) {
          expect((await readIn(id, locale, true))["credit"] ?? null).toBe(null);
        }
      });

      it("refuses a draft in another language that saves a value every language shares, and saves none of it", async () => {
        const id = await publishedInBoth();
        const outcome = await runAs(
          "editor",
          "aid_local",
          id,
          request =>
            writerOf(request).save({ alt: "en français", credit: "partagé" }),
          "fr"
        );
        expect(outcome).toEqual({ refused: "INVALID_INPUT" });
        expect((await readIn(id, "fr", true))["alt"]).toBe("avant");
        for (const locale of ["en", "fr"]) {
          expect((await readIn(id, locale, true))["credit"] ?? null).toBe(null);
        }
        // The control: French's own value alone is held as French's draft,
        // and nothing live changes.
        const own = await runAs(
          "editor",
          "aid_local",
          id,
          request => writerOf(request).save({ alt: "en français" }),
          "fr"
        );
        expect(own).toMatchObject({ saved: { id } });
        expect((await readIn(id, "fr", true))["alt"]).toBe("en français");
        expect((await readIn(id, "fr"))["alt"]).toBe("avant");
        expect((await readIn(id, "en"))["alt"]).toBe("before");
      });

      /** An editor's save of `aid_local`'s entry `id` in `locale`, held to a draft. */
      function draftOnlySave(
        id: string,
        locale: string,
        data: Record<string, unknown>
      ): Promise<Response> {
        const segments = ["collections", "aid_local", "entries", id];
        return withDraftOnlyWrite(
          { collection: "aid_local", entryId: id },
          () =>
            createDynamicHandlers().PATCH(
              new Request(
                `${ORIGIN}/api/${segments.join("/")}?locale=${locale}`,
                {
                  method: "PATCH",
                  headers: {
                    origin: ORIGIN,
                    "content-type": "application/json",
                    ...headers.editor,
                  },
                  body: JSON.stringify({ ...data, _overwrite: true }),
                }
              ),
              { params: Promise.resolve({ params: segments }) }
            )
        );
      }

      /** An `aid_local` entry kept as a draft in English and published in French. */
      async function liveInFrenchAlone(
        data: Record<string, unknown> = {}
      ): Promise<string> {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_local",
          data: { title: "t", alt: "before", status: "draft", ...data },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        await t.nextly.update({
          collection: "aid_local",
          id,
          locale: "fr",
          overrideAccess: true,
          data: {
            title: "t",
            alt: "avant",
            status: "published",
            _overwrite: true,
          },
        } as never);
        return id;
      }

      it("refuses a draft-only save in the default language that would rewrite a shared many-to-many another language shows live", async () => {
        const id = await liveInFrenchAlone();
        const tag = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_tags",
          data: { title: "a tag" },
        } as never)) as unknown as { item: { id: string | number } };
        const saved = await draftOnlySave(id, "en", {
          tags: [String(tag.item.id)],
        });
        expect(saved.status, await saved.clone().text()).toBe(409);
        const french = await readIn(id, "fr");
        expect((french["tags"] as unknown[] | null | undefined) ?? []).toEqual(
          []
        );
      });

      it("refuses a draft-only save whose hook adds to a shared many-to-many kept in its own table, which another language shows live", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_ui",
          data: { title: "t", summary: "english", status: "draft" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        await t.nextly.update({
          collection: "aid_ui",
          id,
          locale: "fr",
          overrideAccess: true,
          data: { summary: "français", status: "published", _overwrite: true },
        } as never);
        const english = (await t.nextly.findByID({
          collection: "aid_ui",
          id,
          locale: "en",
          overrideAccess: true,
          status: "all",
        } as never)) as unknown as Record<string, unknown>;
        // The case: English still a draft, French published.
        expect(english["status"]).toBe("draft");
        const tag = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_tags",
          data: { title: "a junction tag" },
        } as never)) as unknown as { item: { id: string | number } };
        uiTopic.add = String(tag.item.id);
        try {
          await expect(
            withDraftOnlyWrite({ collection: "aid_ui", entryId: id }, () =>
              t.nextly.update({
                collection: "aid_ui",
                id,
                locale: "en",
                overrideAccess: true,
                data: { summary: "english, again", _overwrite: true },
              } as never)
            )
          ).rejects.toMatchObject({ code: "CONFLICT" });
        } finally {
          uiTopic.add = undefined;
        }
        const french = (await t.nextly.findByID({
          collection: "aid_ui",
          id,
          locale: "fr",
          overrideAccess: true,
          depth: 0,
        } as never)) as unknown as Record<string, unknown>;
        expect(
          (french["topics"] as unknown[] | null | undefined) ?? []
        ).toEqual([]);
      });

      it("refuses a draft-only save in the default language that would rewrite a shared field group another language shows live", async () => {
        const id = await liveInFrenchAlone();
        const saved = await draftOnlySave(id, "en", { badge: { rank: 2 } });
        expect(saved.status).toBe(409);
        const french = await readIn(id, "fr");
        expect(
          (french["badge"] as { rank?: unknown } | null | undefined)?.rank ??
            null
        ).toBe(null);
      });

      it("saves a draft-only write whose hook sets a shared JSON value to what it already holds", async () => {
        const id = await entry("aid_local", "published");
        await t.nextly.update({
          collection: "aid_local",
          id,
          locale: "fr",
          overrideAccess: true,
          data: {
            title: "t",
            alt: "avant",
            status: "draft",
            meta: { kept: [1, 2] },
            _overwrite: true,
          },
        } as never);
        metaEcho.value = { kept: [1, 2] };
        try {
          const saved = await draftOnlySave(id, "fr", { title: "le titre" });
          expect(saved.status).toBe(200);
        } finally {
          metaEcho.value = undefined;
        }
      });

      it("saves a draft-only change to the text inside a list in a language still in draft", async () => {
        const made = (await t.nextly.create({
          overrideAccess: true,
          collection: "aid_local",
          data: {
            title: "t",
            alt: "before",
            status: "published",
            steps: [{ label: "first" }],
          },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        await t.nextly.update({
          collection: "aid_local",
          id,
          locale: "fr",
          overrideAccess: true,
          data: { title: "t", alt: "avant", status: "draft", _overwrite: true },
        } as never);
        const steps = (await readIn(id, "fr", true))["steps"] as {
          id: string;
        }[];
        expect(steps).toHaveLength(1);
        const saved = await draftOnlySave(id, "fr", {
          steps: [{ id: steps[0]?.id, label: "premier" }],
        });
        expect(saved.status, await saved.clone().text()).toBe(200);
        // The French working draft holds the new label in that same row...
        expect(
          (await readIn(id, "fr", true))["steps"] as {
            id?: unknown;
            label?: unknown;
          }[]
        ).toEqual([
          expect.objectContaining({ id: steps[0]?.id, label: "premier" }),
        ]);
        // ...and the live English row is as it was.
        expect(
          ((await readIn(id, "en"))["steps"] as { label?: unknown }[])[0]?.label
        ).toBe("first");
      });

      it("refuses a draft-only save in a language still in draft that would change a shared value every published language shows", async () => {
        // English published, French still a draft.
        const id = await entry("aid_local", "published");
        await t.nextly.update({
          collection: "aid_local",
          id,
          locale: "fr",
          overrideAccess: true,
          data: { title: "t", alt: "avant", status: "draft", _overwrite: true },
        } as never);
        const shared = await draftOnlySave(id, "fr", { credit: "by AI" });
        expect(shared.status).toBe(409);
        // The refusal names the shared field, never its value.
        const refusal = await shared.text();
        expect(refusal).toContain("credit");
        expect(refusal).not.toContain("by AI");
        const english = (await t.nextly.findByID({
          collection: "aid_local",
          id,
          locale: "en",
          overrideAccess: true,
        } as never)) as unknown as Record<string, unknown>;
        expect(english["credit"] ?? null).toBe(null);
        expect(english["status"]).toBe("published");
        // The control: French's own text, which no published language shows,
        // saves in place.
        const own = await draftOnlySave(id, "fr", { title: "le titre" });
        expect(own.status).toBe(200);
      });

      it("leaves an ordinary save in a language still in draft to the ordinary rules, unrefused by the draft-only guard", async () => {
        // These assertions pin current behaviour that a pending fix changes; update them when it lands.
        const id = await entry("aid_local", "published");
        await t.nextly.update({
          collection: "aid_local",
          id,
          locale: "fr",
          overrideAccess: true,
          data: { title: "t", alt: "avant", status: "draft", _overwrite: true },
        } as never);
        const segments = ["collections", "aid_local", "entries", id];
        const saved = await createDynamicHandlers().PATCH(
          new Request(`${ORIGIN}/api/${segments.join("/")}?locale=fr`, {
            method: "PATCH",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              ...headers.editor,
            },
            body: JSON.stringify({ credit: "by an editor", _overwrite: true }),
          }),
          { params: Promise.resolve({ params: segments }) }
        );
        expect(saved.status).toBe(200);
        const english = await readIn(id, "en");
        expect(english["credit"]).toBe("by an editor");
        expect(english["status"]).toBe("published");
      });

      it("refuses a draft save a hook would publish, and publishes nothing", async () => {
        const id = await entry("aid_split", "published");
        // The control: the editor may publish here, so only the draft-only
        // hold refuses it.
        let message: string | undefined;
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request)
            .save({ alt: "go live" })
            .catch((error: unknown) => {
              if (NextlyError.is(error)) message = error.publicMessage;
              throw error;
            })
        );
        expect(outcome).toEqual({ refused: "CONFLICT" });
        // The canonical conflict, its own words carried to the caller.
        expect(message).toContain("may only hold a draft");
        expect(message).toContain("change what is live");
        expect((await read("aid_split", id))["alt"]).toBe("before");
        expect((await read("aid_split", id, true))["alt"]).toBe("before");
      });

      it("holds a draft save under any spelling of its entry's id the database matches", async () => {
        // An entry not yet published, which a hook would publish, and an
        // editor who may publish: only the draft-only hold refuses it.
        const id = await entry("aid_split", "draft");
        const spelled = id.toUpperCase();
        expect(spelled).not.toBe(id);
        const outcome = await runAs("editor", "aid_split", spelled, request =>
          writerOf(request).save({ alt: "go live" })
        ).catch((error: unknown) => {
          if (!NextlyError.is(error)) throw error;
          return { refused: String(error.code) };
        });
        // Nothing goes live and nothing is saved under the other spelling,
        // on any dialect: where the database compares ids without case
        // (MySQL) the run is admitted and its save refused as missing;
        // elsewhere the spelling names no entry at all.
        expect((await read("aid_split", id))["status"]).not.toBe("published");
        expect((await read("aid_split", id, true))["alt"]).toBe("before");
        expect(outcome).not.toHaveProperty("saved");
        if (dialect === "mysql")
          expect(outcome).toEqual({ refused: "NOT_FOUND" });
      });

      it("refuses a draft save a hook would unpublish, and leaves the live entry as it was", async () => {
        const id = await entry("aid_split", "published");
        // The control: the editor may unpublish here, so only the draft-only
        // hold refuses it.
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ alt: "go dark" })
        );
        expect(outcome).toEqual({ refused: "CONFLICT" });
        const live = await read("aid_split", id);
        expect(live["status"]).toBe("published");
        expect(live["alt"]).toBe("before");
      });

      it("runs the save's hooks once per draft write", async () => {
        const id = await entry("aid_split", "published");
        const before = splitUpdates.count;
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ alt: "after" })
        );
        expect(outcome).toMatchObject({ saved: { id } });
        expect(splitUpdates.count - before).toBe(1);
      });

      it.each([
        ["a collection with no draft lifecycle", "aid_plain", undefined],
        [
          "a published entry of a collection that keeps no draft beside it",
          "aid_history",
          "published",
        ],
      ] as const)(
        "refuses a save to %s, which would go live, and its check refuses first",
        async (_what, collection, status) => {
          const id = await entry(collection, status);
          const checked = await runAs("editor", collection, id, request =>
            writerOf(request).check()
          );
          expect(checked).toEqual({ refused: "CONFLICT" });
          const saved = await runAs("editor", collection, id, request =>
            writerOf(request).save({ alt: "after" })
          );
          expect(saved).toEqual({ refused: "CONFLICT" });
          expect((await read(collection, id))["alt"]).toBe("before");
        }
      );

      it("refuses a save of a field the caller may not update", async () => {
        const id = await entry("aid_split", "published");
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ locked: "after" })
        );
        expect(outcome).not.toBeNull();
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        expect((await read("aid_split", id, true))["locked"] ?? null).toBe(
          null
        );
      });

      it("refuses a save whose group or repeater holds a child the caller may not update, and saves none of it", async () => {
        const id = await entry("aid_split", "published");
        const outcome = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({
            seo: { caption: "after", secret: "after" },
          })
        );
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        expect((await read("aid_split", id, true))["seo"] ?? null).toBe(null);
        // So does a repeater with the child in any one row.
        const rows = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({
            credits: [{ name: "a" }, { name: "b", secret: "after" }],
          })
        );
        expect(rows).toEqual({ refused: "FORBIDDEN" });
        expect(
          (await read("aid_split", id, true))["credits"] ?? []
        ).toHaveLength(0);
        // The group itself is writable: without the refused child it saves.
        const allowed = await runAs("editor", "aid_split", id, request =>
          writerOf(request).save({ seo: { caption: "after" } })
        );
        expect(allowed !== null && "saved" in allowed).toBe(true);
        expect(
          ((await read("aid_split", id, true))["seo"] as { caption?: unknown })
            ?.caption
        ).toBe("after");
      });

      it("refuses a save once the caller's rights were taken away between the run and the write", async () => {
        const id = await entry("aid_split", "published");
        const outcome = await runAs(
          "editor",
          "aid_split",
          id,
          async request => {
            const writer = writerOf(request);
            await writer.check();
            // The editor's role keeps reading, and no longer edits.
            await t.nextly.roles.setPermissions({
              roleId: ids.editorRole,
              permissionIds: await permissionIds(t, [
                "use-ai",
                "read-aid_split",
              ]),
            });
            try {
              return await writer.save({ alt: "after" });
            } finally {
              await t.nextly.roles.setPermissions({
                roleId: ids.editorRole,
                permissionIds: await permissionIds(t, editing),
              });
            }
          }
        );
        expect(outcome).toEqual({ refused: "FORBIDDEN" });
        expect((await read("aid_split", id, true))["alt"]).toBe("before");
      });

      it("writes nothing its caller couldn't have saved by hand: a narrow key as the key, never a lifecycle or system field", async () => {
        const id = await entry("aid_split", "published");
        // The key's owner may edit; the key may only read, and a run on it
        // is admitted only for reading, so it is handed no writer at all.
        let handed: boolean | undefined;
        await aiService()
          .run(await authenticated(headers.narrow ?? {}), {
            task: { owner: OWNER, name: "draft" },
            input: {},
            target: { collection: "aid_split", id, field: "alt" },
          })
          .catch((error: unknown) => {
            if (!NextlyError.is(error)) throw error;
            handed = false;
          });
        expect(handed).toBe(false);

        for (const values of [
          { status: "published" },
          { _rev: "1" },
          { id: "other" },
          { alt: "after", status: "published" },
        ]) {
          const outcome = await runAs("editor", "aid_split", id, request =>
            writerOf(request).save(values)
          );
          expect(outcome).toEqual({ refused: "VALIDATION_ERROR" });
        }
        expect((await read("aid_split", id))["status"]).toBe("published");
        expect((await read("aid_split", id, true))["alt"]).toBe("before");
      });

      it("names the run's API key for attribution only: a provider that changes it changes nothing a save is judged by", async () => {
        const id = await entry("aid_split", "published");
        // Edits through the full key: its id is the one the run names.
        let named: unknown;
        const saved = await runAs("full", "aid_split", id, request => {
          named = request.apiKeyId;
          return writerOf(request).save({ alt: "by the key" });
        });
        expect(named).toBe(ids.fullKey);
        expect(saved).toMatchObject({ saved: { id } });

        // A provider that names another key, or none, is judged the same:
        // by the caller core captured, here the editor's session.
        const other = await entry("aid_split", "published");
        const outcome = await runAs("editor", "aid_split", other, request => {
          expect(request.apiKeyId).toBeNull();
          (request as { apiKeyId?: string | null }).apiKeyId = ids.fullKey;
          return writerOf(request).save({ alt: "after" });
        });
        expect(outcome).toMatchObject({ saved: { id: other } });
        const versions = (await t.nextly.versions.list({
          collection: "aid_split",
          id: other,
          overrideAccess: true,
        } as never)) as unknown as { items: { createdBy: string | null }[] };
        expect(versions.items[0]?.createdBy).toBe(ids.editor);
      });
    }
  );
}
