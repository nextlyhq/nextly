/**
 * Each value goes exactly where its label says, on a real database of each
 * dialect.
 *
 * A known value is seeded into every place labelled credential or secret, and
 * into places of every other label beside them. Each seed says, by hand, the
 * label its place carries. Then every core table's rows are read back, as a
 * writer would read them, and serialised three ways: unfiltered, where the
 * scan must find every seed (the control that shows the seeds reached the
 * database and the scan can see them); as an export with people, where it
 * must find exactly the content, settings and personal seeds; and as a
 * backup, where it must find exactly those plus the credentials and secrets
 * and the logs a backup carries. Exact sets, so a filter that drops too much
 * fails as surely as one that drops too little.
 *
 * Each run also checks, from the seeds it actually wrote, that every place
 * labelled credential or secret has one: a place labelled later without a
 * seeder here fails rather than going untested.
 */

import { randomBytes, randomUUID } from "node:crypto";

import { getColumns, getTableName, isTable, type Table } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  availableDialects,
  buildCurrentCoreSchema,
  type FreshDatabase,
  withFreshDatabase,
} from "../../../../__tests__/helpers/fresh-database";
import { loadDialectTables } from "../../../../database/dialect-tables";
import { getCoreSchema } from "../../../../schemas/core-schema";
import {
  CORE_LABELS,
  SECRET_META_KEY_PREFIXES,
  SECRET_META_KEYS,
} from "../core-labels";
import type { DataLabel } from "../labels";
import { createOutgoingFilter } from "../outgoing-filter";
import { findSeededSecrets, type OutputPart, type SeededSecret } from "../scan";

beforeAll(async () => {
  await Promise.all(availableDialects().map(d => loadDialectTables(d)));
});

/** The drizzle surface this file needs, whichever dialect built it. */
interface Db {
  insert: (table: Table) => {
    values: (row: Record<string, unknown>) => Promise<unknown>;
  };
  select: () => {
    from: (table: Table) => Promise<Array<Record<string, unknown>>>;
  };
}

/** A fresh value per seed: 16 characters, so it fits the narrowest column. */
function seed(): string {
  return randomBytes(8).toString("hex");
}

/** The dialect's table objects by their name in the database. */
function tablesByName(fresh: FreshDatabase): Map<string, Table> {
  const out = new Map<string, Table>();
  for (const value of Object.values(fresh.tables as Record<string, unknown>)) {
    if (isTable(value)) out.set(getTableName(value), value);
  }
  return out;
}

/** A row keyed by column name, rekeyed by the table object's property names. */
function byProperty(
  table: Table,
  row: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const columns = Object.entries(getColumns(table));
  for (const [name, value] of Object.entries(row)) {
    const match = columns.find(([, column]) => column.name === name);
    if (!match) throw new Error(`${getTableName(table)} has no column ${name}`);
    out[match[0]] = value;
  }
  return out;
}

/** A row read through drizzle, rekeyed by column name, as an archive carries it. */
function byColumnName(
  table: Table,
  row: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [property, column] of Object.entries(getColumns(table))) {
    out[column.name] = row[property];
  }
  return out;
}

/** One seeded value, the place it was written and that place's label. */
interface Seed extends SeededSecret {
  /**
   * What the place is labelled, written here by hand as the oracle: a label,
   * `log` for a log a backup carries, or `site` for a setting of this site
   * alone, which a backup carries and no export does.
   */
  readonly expect: DataLabel | "log" | "site";
}

type Insert = (table: string, row: Record<string, unknown>) => Promise<void>;

/** A seed for a place, with its hand-written label. */
function at(label: string, expect: Seed["expect"]): Seed {
  return { label, value: seed(), expect };
}

const later = (): Date => new Date(Date.now() + 60_000);

/**
 * One seeder per group of places. Each returns the seeds it wrote. A place is
 * `table.column`, or `table` when the whole row carries the label, or
 * `nextly_meta[key]` for a meta row.
 */
const SEEDERS: ReadonlyArray<
  (insert: Insert, userId: string) => Promise<Seed[]>
> = [
  async (insert, userId) => {
    const hash = at("users.password_hash", "credential");
    const email = at("users.email", "personal");
    await insert("users", {
      id: userId,
      email: `${email.value}@example.test`,
      password_hash: hash.value,
    });
    return [hash, email];
  },
  async (insert, userId) => {
    const token = at("password_reset_tokens", "credential");
    // Its id is the database's own counter.
    await insert("password_reset_tokens", {
      identifier: "a@example.test",
      user_id: userId,
      token_hash: token.value,
      expires: later(),
    });
    return [token];
  },
  async (insert, userId) => {
    const token = at("user_invite_tokens", "credential");
    await insert("user_invite_tokens", {
      user_id: userId,
      token_hash: token.value,
      expires: later(),
    });
    return [token];
  },
  async (insert, userId) => {
    const token = at("email_verification_tokens", "credential");
    await insert("email_verification_tokens", {
      identifier: "a@example.test",
      user_id: userId,
      token_hash: token.value,
      expires: later(),
    });
    return [token];
  },
  async (insert, userId) => {
    const token = at("refresh_tokens", "credential");
    await insert("refresh_tokens", {
      id: randomUUID(),
      user_id: userId,
      token_hash: token.value,
      expires_at: later(),
    });
    return [token];
  },
  async (insert, userId) => {
    const key = at("api_keys", "credential");
    await insert("api_keys", {
      id: randomUUID(),
      name: "Seeded key",
      key_hash: key.value,
      key_prefix: seed(),
      token_type: "read-only",
      user_id: userId,
    });
    return [key];
  },
  async (insert, userId) => {
    const token = at("nextly_cli_credentials", "credential");
    await insert("nextly_cli_credentials", {
      id: randomUUID(),
      purpose: "session",
      user_id: userId,
      family_id: randomUUID(),
      door: "cli",
      refresh_token_hash: token.value,
      created_at: Date.now(),
      ends_at: Date.now() + 60_000,
    });
    return [token];
  },
  async insert => {
    // A sign-in still waiting to be approved: the whole row is a credential.
    const poll = at("nextly_cli_sign_in_requests", "credential");
    await insert("nextly_cli_sign_in_requests", {
      id: randomUUID(),
      flow: "phone",
      poll_token_hash: poll.value,
      created_at: Date.now(),
      expires_at: Date.now() + 60_000,
    });
    return [poll];
  },
  async insert => {
    const secret = at("nextly_one_time_secrets", "credential");
    await insert("nextly_one_time_secrets", {
      id: randomUUID(),
      owner: "fixture",
      purpose: "magic-link",
      subject: "a@example.test",
      subject_key: "a",
      kind: "link",
      secret_hash: secret.value,
      expires_at: later(),
      created_at: new Date(),
    });
    return [secret];
  },
  async (insert, userId) => {
    const digest = at("nextly_external_identities.key_digest", "secret");
    const subject = at("nextly_external_identities.subject", "personal");
    await insert("nextly_external_identities", {
      id: randomUUID(),
      provider_key: "google",
      issuer: "https://issuer.example.test",
      subject: subject.value,
      key_digest: digest.value,
      user_id: userId,
      created_at: new Date(),
    });
    return [digest, subject];
  },
  async insert => {
    const secret = at("nextly_plugin_settings", "secret");
    const setting = at("nextly_plugin_settings.value", "settings");
    await insert("nextly_plugin_settings", {
      owner: "fixture",
      key: "apiKey",
      value: JSON.stringify({ apiKey: secret.value }),
      is_secret: true,
      updated_at: new Date(),
    });
    await insert("nextly_plugin_settings", {
      owner: "fixture",
      key: "theme",
      value: JSON.stringify({ theme: setting.value }),
      is_secret: false,
      updated_at: new Date(),
    });
    return [secret, setting];
  },
  async insert => {
    const config = at("email_providers", "secret");
    await insert("email_providers", {
      id: randomUUID(),
      name: "Seeded provider",
      type: "resend",
      from_email: "noreply@example.test",
      configuration: { apiKey: config.value },
    });
    return [config];
  },
  async insert => {
    // A webhook: its address, headers and signing secrets are all secret.
    const address = at("nextly_webhooks", "secret");
    const header = at("nextly_webhooks.headers", "secret");
    const signing = at("nextly_webhooks.secret_hash", "secret");
    const snippet = at("nextly_webhook_deliveries", "runtime");
    const webhookId = randomUUID();
    const eventId = randomUUID();
    await insert("nextly_webhooks", {
      id: webhookId,
      name: "Seeded hook",
      url: `https://receiver.example.test/hook/${address.value}`,
      event_types: ["entry.published"],
      headers: { authorization: `Bearer ${header.value}` },
      secret_hash: [
        {
          ciphertext: signing.value,
          prefix: "whsec",
          createdAt: new Date().toISOString(),
          expiresAt: null,
        },
      ],
      secret_prefix: "whsec",
    });
    await insert("nextly_events", {
      id: eventId,
      type: "entry.published",
      resource_kind: "collection",
      payload: {},
    });
    await insert("nextly_webhook_deliveries", {
      id: randomUUID(),
      webhook_id: webhookId,
      event_id: eventId,
      last_response_snippet: `{"access_token":"${snippet.value}"}`,
    });
    return [address, header, signing, snippet];
  },
  async insert => {
    const input = at("nextly_jobs", "runtime");
    await insert("nextly_jobs", {
      id: randomUUID(),
      slug: "send",
      state: "pending",
      input: { link: `https://example.test/reset?token=${input.value}` },
    });
    return [input];
  },
  async insert => {
    const payload = at("nextly_plugin_events", "runtime");
    await insert("nextly_plugin_events", {
      id: randomUUID(),
      owner: "fixture",
      name: "fixture.sent",
      payload: JSON.stringify({
        resetLink: `https://example.test/r/${payload.value}`,
      }),
      created_at: new Date(),
    });
    return [payload];
  },
  async insert => {
    const error = at("email_deliveries", "runtime");
    await insert("email_deliveries", {
      id: randomUUID(),
      provider_type: "resend",
      template_slug: "welcome",
      recipient_hash: randomBytes(32).toString("hex"),
      recipient_kind: "to",
      status: "failed",
      retention_class: "transactional",
      error: `provider rejected: ${error.value}`,
      created_at: new Date(),
    });
    return [error];
  },
  async insert => {
    const message = at("email_queue", "runtime");
    await insert("email_queue", {
      id: randomUUID(),
      scope: "site",
      state: "pending",
      message: message.value,
      template_slug: "welcome",
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    return [message];
  },
  async (insert, userId) => {
    const lock = at("nextly_document_lock", "runtime");
    await insert("nextly_document_lock", {
      id: randomUUID(),
      scope_kind: "collection",
      slug: "posts",
      entry_id: "e1",
      owner_id: userId,
      claim_token: lock.value,
      acquired_at: new Date(),
      expires_at: later(),
    });
    return [lock];
  },
  async (insert, userId) => {
    const agent = at("audit_log", "log");
    await insert("audit_log", {
      id: randomUUID(),
      kind: "sign-in",
      actor_user_id: userId,
      user_agent: `client/${agent.value}`,
      created_at: new Date(),
    });
    return [agent];
  },
  async insert => {
    // Who may do what on this site is a setting of this site alone.
    const name = at("roles.name", "site");
    await insert("roles", {
      id: randomUUID(),
      name: name.value,
      slug: name.value,
    });
    return [name];
  },
  async insert => {
    const alt = at("media.alt_text", "content");
    await insert("media", {
      id: randomUUID(),
      filename: "a.jpg",
      original_filename: "a.jpg",
      mime_type: "image/jpeg",
      size: 1,
      url: "/media/a.jpg",
      alt_text: alt.value,
    });
    return [alt];
  },
];

/**
 * Each meta key that is secret, and one key under each secret prefix. A meta
 * row is labelled by its key, so each key is a place of its own: one seeded
 * key would leave the others untested.
 */
const META_KEYS: readonly string[] = [
  ...SECRET_META_KEYS,
  ...SECRET_META_KEY_PREFIXES.map(prefix => `${prefix}fixture`),
];

async function seedMeta(insert: Insert): Promise<Seed[]> {
  const seeds: Seed[] = [];
  for (const key of META_KEYS) {
    const secret = at(`nextly_meta[${key}]`, "secret");
    // Written as JSON text: the column is JSON on PostgreSQL and MySQL and
    // plain text on SQLite, and a JSON string is stored by all three.
    await insert("nextly_meta", {
      key,
      value: JSON.stringify(`sealed:${secret.value}`),
    });
    seeds.push(secret);
  }
  const marker = at("nextly_meta[seed.marker]", "runtime");
  await insert("nextly_meta", {
    key: "seed.marker",
    value: JSON.stringify(marker.value),
  });
  return [...seeds, marker];
}

/**
 * Every place labelled credential or secret: each such column, each table
 * whose whole row is, each plugin setting marked secret, and each secret
 * meta key.
 */
function homePlaces(): string[] {
  const places: string[] = [];
  for (const [table, labels] of Object.entries(CORE_LABELS)) {
    if (labels.rest === "credential" || labels.rest === "secret") {
      places.push(table);
    }
    for (const [column, label] of Object.entries(labels.columns ?? {})) {
      if (label === "credential" || label === "secret") {
        places.push(`${table}.${column}`);
      }
    }
  }
  places.push(
    "nextly_plugin_settings",
    ...META_KEYS.map(key => `nextly_meta[${key}]`)
  );
  return places;
}

/** Seed every group, and return what was written. */
async function seedEverything(fresh: FreshDatabase): Promise<Seed[]> {
  const tables = tablesByName(fresh);
  const db = fresh.db as Db;
  const insert: Insert = async (name, row) => {
    const table = tables.get(name);
    if (!table) throw new Error(`no table object for ${name}`);
    await db.insert(table).values(byProperty(table, row));
  };
  const userId = randomUUID();
  // The user first: the token, key, identity and lock rows point at it.
  const all: Seed[] = [];
  for (const seeder of SEEDERS) all.push(...(await seeder(insert, userId)));
  all.push(...(await seedMeta(insert)));
  return all;
}

/** Every core table's rows, keyed by column name, one output part per table. */
async function dumpCoreTables(
  fresh: FreshDatabase,
  transform: (table: string, rows: Array<Record<string, unknown>>) => unknown[]
): Promise<OutputPart[]> {
  const tables = tablesByName(fresh);
  const db = fresh.db as Db;
  const parts: OutputPart[] = [];
  for (const { name } of getCoreSchema(fresh.dialect).tables) {
    const table = tables.get(name);
    if (!table) throw new Error(`no table object for core table ${name}`);
    const rows = (await db.select().from(table)).map(row =>
      byColumnName(table, row)
    );
    parts.push({
      where: `${name}.json`,
      content: JSON.stringify(transform(name, rows)),
    });
  }
  return parts;
}

/** The places of the seeds a scan found, once each, sorted. */
function placesFound(parts: OutputPart[], seeds: Seed[]): string[] {
  return [...new Set(findSeededSecrets(parts, seeds).map(s => s.label))].sort();
}

/** The places whose label is one of these, sorted. */
function placesLabelled(seeds: Seed[], labels: Seed["expect"][]): string[] {
  return seeds
    .filter(each => labels.includes(each.expect))
    .map(each => each.label)
    .sort();
}

describe("the outgoing filter over every core table", () => {
  it.each(availableDialects())(
    "%s: an export and a backup each carry exactly what their labels allow",
    async dialect => {
      await withFreshDatabase(
        dialect,
        "nextly_outgoing_filter",
        async fresh => {
          await buildCurrentCoreSchema(fresh);
          const seeds = await seedEverything(fresh);
          const every = [...new Set(seeds.map(s => s.label))].sort();

          // Coverage from the seeds actually written: every place labelled
          // credential or secret has one, labelled so by hand. With the
          // control below, each of them was stored and found.
          const written = new Map(seeds.map(each => [each.label, each.expect]));
          expect(homePlaces().filter(place => !written.has(place))).toEqual([]);
          for (const place of homePlaces()) {
            expect(["credential", "secret"], place).toContain(
              written.get(place)
            );
          }

          // The control: unfiltered, every seed is there to be found.
          const raw = await dumpCoreTables(fresh, (_table, rows) => rows);
          expect(placesFound(raw, seeds)).toEqual(every);

          // The seeded plugin labels its one setting that is not secret,
          // `theme`, as settings: a plugin's setting it labels nothing would
          // stay home, with a warning, whatever the profile.
          const pluginSettings = { fixture: { theme: "settings" as const } };
          const exported = createOutgoingFilter({
            dialect,
            profile: { kind: "export", includePersonal: true },
            pluginSettings,
          });
          const exportParts = await dumpCoreTables(fresh, (table, rows) =>
            exported.rows(table, rows)
          );
          expect(placesFound(exportParts, seeds)).toEqual(
            placesLabelled(seeds, ["content", "settings", "personal"])
          );

          const withoutPeople = createOutgoingFilter({
            dialect,
            profile: { kind: "export", includePersonal: false },
            pluginSettings,
          });
          const contentParts = await dumpCoreTables(fresh, (table, rows) =>
            withoutPeople.rows(table, rows)
          );
          expect(placesFound(contentParts, seeds)).toEqual(
            placesLabelled(seeds, ["content", "settings"])
          );

          const backup = createOutgoingFilter({
            dialect,
            profile: { kind: "backup" },
            pluginSettings,
          });
          const backupParts = await dumpCoreTables(fresh, (table, rows) =>
            backup.rows(table, rows)
          );
          expect(placesFound(backupParts, seeds)).toEqual(
            placesLabelled(seeds, [
              "content",
              "settings",
              "personal",
              "credential",
              "secret",
              "log",
              "site",
            ])
          );
          // Core's own tables are all labelled, so nothing is kept home for
          // want of a label.
          expect(backup.warnings()).toEqual([]);
        }
      );
    },
    60_000
  );
});
