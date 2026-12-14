/**
 * What a copy from one site to another carries, and what the site it goes
 * into keeps of its own.
 *
 * A copy goes through the one outgoing filter under the copy's profile, so
 * each case hands the filter a row of the place it is about and reads what
 * comes back. Every "stays" case has a control in the same filter that
 * shows content does go, so a filter keeping everything home would fail.
 *
 * The site the copy goes into applies only the content settings the same
 * filter would have let leave (`contentSettingsToApply`); the last cases hand
 * it an archive's settings part that holds more than a copy may carry, as a
 * damaged or hand-edited file would, and read what it would write.
 *
 * Collections and Singles travel as documents rather than table rows, so the
 * archive's own tests (`domains/data/archive`) hold them; here the rows that
 * stand for content are the version history and the media library.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../database/dialect-tables";
import { createOutgoingFilter } from "../../data/secrets/outgoing-filter";
import { USAGE_META_KEYS } from "../../usage-data/keys";
import { contentSettingsToApply, copyProfile } from "../moves/scope";

const DIALECTS = ["postgresql", "mysql", "sqlite"] as const;

beforeAll(async () => {
  await Promise.all(DIALECTS.map(dialect => loadDialectTables(dialect)));
});

const NOW = "2026-12-14T10:00:00.000Z";

/** The rows that stand for what a copy carries, by table. */
const MOVES = {
  nextly_versions: {
    id: "v1",
    scope_kind: "collection",
    scope_slug: "posts",
    entry_id: "e1",
    version_no: 1,
    snapshot: '{"title":"Hello"}',
  },
  media: {
    id: "m1",
    filename: "logo.png",
    url: "/uploads/logo.png",
    alt_text: "The café's logo",
  },
  nextly_languages: { code: "de", label: "Deutsch", is_default: false },
  site_settings: {
    id: "default",
    application_name: "Harbor Café",
    logo_url: "https://harborcafe.com/uploads/logo.png",
  },
  email_brand: { id: "default", accent_color: "#0a7", footer_text: "Hi" },
  email_templates: { id: "t1", slug: "welcome", subject: "Welcome aboard" },
} as const;

describe.each(DIALECTS)("a copy between sites, on %s", dialect => {
  const filterFor = (includePeople: boolean) =>
    createOutgoingFilter({ dialect, profile: copyProfile(includePeople) });

  it("is an export, with people only when the copy includes them", () => {
    expect(copyProfile(false)).toEqual({
      kind: "export",
      includePersonal: false,
    });
    expect(copyProfile(true)).toEqual({
      kind: "export",
      includePersonal: true,
    });
  });

  it("carries content, media, languages and the settings that move with content", () => {
    const filter = filterFor(false);
    for (const [table, row] of Object.entries(MOVES)) {
      expect(filter.row(table, row), table).toEqual(row);
    }
  });

  describe.each([false, true])("with people included: %s", includePeople => {
    it("keeps the target's email providers, webhooks and API keys", () => {
      const filter = filterFor(includePeople);
      expect(
        filter.row("email_providers", {
          id: "p1",
          name: "Production's mail",
          configuration: '{"apiKey":"sealed"}',
        })
      ).toBeNull();
      expect(
        filter.row("nextly_webhooks", {
          id: "w1",
          url: "https://hooks.example/abc",
          enabled: true,
        })
      ).toBeNull();
      expect(
        filter.row("api_keys", { id: "k1", name: "CI", key_hash: "h" })
      ).toBeNull();
      // The control: content goes in the same copy.
      expect(filter.row("media", MOVES.media)).toEqual(MOVES.media);
    });

    it("keeps the target's address and leaves its other site settings to move", () => {
      expect(
        filterFor(includePeople).row("site_settings", {
          ...MOVES.site_settings,
          site_url: "https://harborcafe.com",
          admin_email: "owner@harborcafe.com",
          preview_token_generation: 4,
        })
      ).toEqual(MOVES.site_settings);
    });

    it("keeps the target's sign-in and security settings", () => {
      const filter = filterFor(includePeople);
      for (const [table, row] of [
        ["refresh_tokens", { id: "r1", token_hash: "h", user_id: "u1" }],
        ["password_reset_tokens", { id: "t1", token_hash: "h", user_id: "u1" }],
        ["nextly_cli_credentials", { id: "c1", refresh_token_hash: "h" }],
        ["nextly_one_time_secrets", { id: "o1", secret_hash: "h" }],
        ["nextly_meta", { key: "setup.token", value: '"s"' }],
      ] as const) {
        expect(filter.row(table, row), table).toBeNull();
      }
      // A person's link to an outside sign-in goes only with people, and its
      // key never does.
      expect(
        filter.row("nextly_external_identities", {
          id: "x1",
          subject: "google-123",
          key_digest: "d",
        })
      ).toEqual(includePeople ? { id: "x1", subject: "google-123" } : null);
    });

    it("keeps the target's staff accounts, roles and permissions", () => {
      const filter = filterFor(includePeople);
      // A copied person carries no password and no sign-in state; without
      // people, no account goes at all.
      expect(
        filter.row("users", {
          id: "u1",
          email: "sara@harborcafe.com",
          name: "Sara",
          password_hash: "$argon2id$hash",
          session_epoch: 3,
          failed_login_attempts: 1,
        })
      ).toEqual(
        includePeople
          ? { id: "u1", email: "sara@harborcafe.com", name: "Sara" }
          : null
      );
      // Who may do what on a site never goes to another, people or not.
      for (const [table, row] of [
        ["roles", { id: "r1", name: "Editor", slug: "editor", level: 50 }],
        [
          "permissions",
          { id: "p1", slug: "read-posts", action: "read", resource: "posts" },
        ],
        ["role_permissions", { id: "rp1", role_id: "r1", permission_id: "p1" }],
        ["role_inherits", { id: "ri1", parent_role_id: "r1" }],
        ["user_roles", { id: "ur1", user_id: "u1", role_id: "r1" }],
      ] as const) {
        expect(filter.row(table, row), table).toBeNull();
      }
    });

    it("keeps the target's own setup: its workflows' reviewers, its user fields and the provider a template sends through", () => {
      const filter = filterFor(includePeople);
      expect(
        filter.row("nextly_workflow_settings", {
          id: "ws1",
          workflow: "editorial",
          settings: '{"defaultReviewers":{"review":{"kind":"user","id":"u1"}}}',
        })
      ).toBeNull();
      expect(
        filter.row("user_field_definitions", {
          id: "f1",
          name: "nickname",
          type: "text",
        })
      ).toBeNull();
      expect(
        filter.row("email_templates", {
          ...MOVES.email_templates,
          provider_id: "p1",
        })
      ).toEqual(MOVES.email_templates);
    });

    it("keeps the target's stamp and site ID", () => {
      const filter = filterFor(includePeople);
      // The stamp's row, a held copy's mark and the usage site ID, each under
      // the key its store writes.
      for (const key of [
        "site.stamp",
        "site.held-copy",
        USAGE_META_KEYS.siteId,
      ]) {
        expect(
          filter.row("nextly_meta", { key, value: '{"siteId":"s1"}' }),
          key
        ).toBeNull();
      }
    });
  });
});

describe.each(DIALECTS)(
  "the content settings a target applies from a copy, on %s",
  dialect => {
    it("are the settings that move with content, and nothing the target owns", () => {
      const applied = contentSettingsToApply(
        {
          site_settings: [
            {
              ...MOVES.site_settings,
              site_url: "https://harborcafe.com",
              admin_email: "owner@harborcafe.com",
              preview_token_generation: 4,
              // A column a later release might add, which this site lacks.
              hero_motto: "Coffee by the sea",
            },
          ],
          nextly_languages: [MOVES.nextly_languages],
          email_templates: [{ ...MOVES.email_templates, provider_id: "p1" }],
          // What a settings part must never hold, held anyway.
          email_providers: [{ id: "p1", name: "Mail", configuration: "{}" }],
          nextly_meta: [{ key: "site.stamp", value: '{"siteId":"s1"}' }],
          roles: [{ id: "r1", name: "Editor", slug: "editor" }],
          nextly_plugin_settings: [
            {
              owner: "@acme/payments",
              key: "apiKey",
              value: '"sealed"',
              is_secret: true,
              updated_at: NOW,
            },
          ],
        },
        { dialect, secretSettings: {} }
      );
      expect(applied).toEqual({
        site_settings: [MOVES.site_settings],
        nextly_languages: [MOVES.nextly_languages],
        email_templates: [MOVES.email_templates],
      });
    });

    it("never write over a plugin's setting this site holds secret, whatever the file marks it", () => {
      const setting = (owner: string, key: string) => ({
        owner,
        key,
        value: JSON.stringify(`${owner}:${key}`),
        is_secret: false,
        updated_at: NOW,
      });
      const applied = contentSettingsToApply(
        {
          nextly_plugin_settings: [
            setting("@acme/payments", "apiKey"),
            setting("@acme/payments", "connection"),
            setting("@acme/payments", "theme"),
            setting("@acme/vault", "anything"),
          ],
        },
        {
          dialect,
          // Each one labelled as a setting that moves, so only the secret
          // holds it.
          pluginSettings: {
            "@acme/payments": {
              apiKey: "settings",
              connection: "settings",
              theme: "settings",
            },
            "@acme/vault": { anything: "settings" },
          },
          secretSettings: {
            // A key, a path inside a key, and every key at once.
            "@acme/payments": ["apiKey", "connection.token"],
            "@acme/vault": ["*.token"],
          },
        }
      );
      expect(applied).toEqual({
        nextly_plugin_settings: [setting("@acme/payments", "theme")],
      });
    });

    it("hold a secret's row by the plugin and key as this database compares them", () => {
      const row = {
        owner: "@ACME/payments",
        key: "APIKEY",
        value: '"plain"',
        is_secret: false,
        updated_at: NOW,
      };
      const applied = contentSettingsToApply(
        { nextly_plugin_settings: [row] },
        {
          dialect,
          // Labelled as the row spells it, so it moves unless it is held.
          pluginSettings: { "@ACME/payments": { APIKEY: "settings" } },
          secretSettings: { "@acme/payments": ["apiKey"] },
        }
      );
      // MySQL stores `APIKEY` over `apiKey`, so there the row is held; the
      // other two keep the two apart, so there it is another setting.
      expect(applied).toEqual(
        dialect === "mysql" ? {} : { nextly_plugin_settings: [row] }
      );
    });

    it("take a plugin's setting only where the plugin labels it one that moves", () => {
      const setting = (owner: string, key: string, isSecret = false) => ({
        owner,
        key,
        value: JSON.stringify(`${owner}:${key}`),
        is_secret: isSecret,
        updated_at: NOW,
      });
      const applied = contentSettingsToApply(
        {
          nextly_plugin_settings: [
            setting("@acme/menus", "title"),
            setting("@acme/menus", "report"),
            setting("@acme/menus", "productionUrl"),
            setting("@acme/menus", "unsaid"),
            setting("@acme/menus", "apiKey", true),
            setting("@acme/quiet", "anything"),
          ],
        },
        {
          dialect,
          pluginSettings: {
            "@acme/menus": {
              title: "settings",
              report: "runtime",
              productionUrl: { label: "runtime", keptInBackups: true },
              // A secret stays a secret, whatever its plugin labels it.
              apiKey: "settings",
            },
          },
          secretSettings: {},
        }
      );
      // A key its plugin says nothing of, and every key of a plugin that
      // labels none, stays on the target, as a runtime one and one of this
      // site alone do.
      expect(applied).toEqual({
        nextly_plugin_settings: [setting("@acme/menus", "title")],
      });
    });

    it("never take a table the settings part does not carry, whatever its labels let leave", () => {
      // The collections' registry is labelled as settings, and an export
      // carries it to describe the schema; a copy never applies it, so a
      // collection is never made or changed on the target by a copy.
      const registry = {
        id: "c1",
        slug: "posts",
        table_name: "dc_posts",
        fields: "[]",
      };
      expect(
        createOutgoingFilter({
          dialect,
          profile: copyProfile(false),
        }).row("dynamic_collections", registry)
      ).toEqual(registry);
      expect(
        contentSettingsToApply(
          {
            dynamic_collections: [registry],
            media: [MOVES.media],
            site_settings: [MOVES.site_settings],
          },
          { dialect, secretSettings: {} }
        )
      ).toEqual({ site_settings: [MOVES.site_settings] });
    });
  }
);
