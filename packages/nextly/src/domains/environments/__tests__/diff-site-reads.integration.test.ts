/**
 * The two reads a site answers for a comparison, on every configured dialect,
 * run through the site door's run path as a person:
 * - `data summary` names every collection and Single, counts what the person
 *   may read, and sends a hash per field they may read and nothing of a field
 *   or collection they may not: the hash of a value they may not read is
 *   never in the answer, while the same read as someone who may read it
 *   carries it (the control);
 * - its Singles come from the schema: a Single with no document is listed,
 *   and is still without one after the read;
 * - `sites describe` names the setup facts and no secret: the catch-all
 *   address is told only as set, and the database's address appears nowhere;
 *   a person who may not read settings is refused, and one who may read
 *   settings but not roles gets the roles as not readable.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../../cli/__tests__/helpers/local-people";
import { CliError } from "../../../cli/errors/cli-error";
import type { ResolvedPerson } from "../../../cli/local-owner/person";
import { defineCollection, defineSingle, text } from "../../../config";
import { CORE_OPERATIONS } from "../../../operations/core";
import {
  assembleOperationList,
  type OperationList,
} from "../../../operations/list";
import type { ApprovalDecider } from "../../../operations/run/approval";
import { localCaller } from "../../../operations/run/local-door";
import { LOCAL_SITE } from "../../../operations/run/local-site";
import type { RunCaller } from "../../../operations/run/request";
import { NO_ROWS } from "../../../operations/__tests__/run-fixtures";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { giveRole, role } from "../../workflows/__tests__/helpers/step-harness";
import { setCatchAllAddress } from "../catch-all/store";
import { fieldHash } from "../diff/content";
import { readAccessCaller } from "../../../auth/entity-read-access";
import { siteFactsFor } from "../diff/site-facts";

const POSTS = "dsr_posts";
const SECRETS = "dsr_secrets";
const SETTINGS = "dsr_settings";
const UNSAVED = "dsr_unsaved";
/** A collection with a draft lifecycle, holding drafts only. */
const DRAFTS = "dsr_drafts";

/** A note only Ada may read. */
const NOTE = "Ada's private note on the spring menu";
const CATCH_ALL = "catch-all-inbox@example.test";

const onlyAda = ({ user }: { user?: { id?: unknown } | null }) =>
  user?.id === "ada";

const COLLECTIONS = [
  defineCollection({
    slug: DRAFTS,
    dbName: "dsr_drafts",
    status: true,
    versions: { drafts: true },
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: POSTS,
    dbName: "dsr_posts",
    admin: { useAsTitle: "title" },
    fields: [
      text({ name: "title" }),
      text({ name: "body" }),
      text({ name: "note", access: { read: onlyAda } }),
    ],
  }),
  defineCollection({
    slug: SECRETS,
    dbName: "dsr_secrets",
    access: { read: onlyAda },
    fields: [text({ name: "title" })],
  }),
];

const SINGLES = [
  defineSingle({
    slug: SETTINGS,
    access: { read: () => true, update: () => true },
    fields: [text({ name: "tagline" })],
  }),
  // Never saved: no document exists for it.
  defineSingle({
    slug: UNSAVED,
    access: { read: () => true, update: () => true },
    fields: [text({ name: "headline" })],
  }),
];

/** The site door's approval rules are another test's: every read here goes ahead. */
const RUNS: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

function personOf(id: string, name: string): ResolvedPerson {
  return {
    kind: "person",
    userId: id,
    email: `${id}@example.test`,
    name,
    role: "",
    chosen: false,
  };
}

/**
 * A site with Ada, a super-admin; Ed, an editor who reads the posts and the
 * settings Single; and Sam, who may read settings but not roles. Two posts,
 * one secret, the settings Single saved, the other Single never saved, and a
 * catch-all address set.
 */
async function install(dialect: TestDialect) {
  t = await createTestNextly({
    dialect,
    collections: COLLECTIONS,
    singles: SINGLES,
  });
  const n = t;
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(
    n,
    "ed",
    await role(n, "dsr-editor", [
      ["read", POSTS],
      ["read", DRAFTS],
    ])
  );
  await account(n, "sam", "Sam", minute(3));
  await giveRole(
    n,
    "sam",
    await role(n, "dsr-settings", [["read", "settings"]])
  );
  await n.nextly.create({
    collection: POSTS,
    data: { title: "Spring menu", body: "Asparagus", note: NOTE },
  });
  await n.nextly.create({
    collection: POSTS,
    data: { title: "Summer menu", body: "Tomatoes", note: "x" },
  });
  await n.nextly.create({ collection: SECRETS, data: { title: "Only Ada" } });
  // Two drafts, nothing published.
  await n.nextly.create({ collection: DRAFTS, data: { title: "Draft one" } });
  await n.nextly.create({ collection: DRAFTS, data: { title: "Draft two" } });
  await n.nextly.updateSingle({
    slug: SETTINGS,
    data: { tagline: "Fresh", _overwrite: true },
  });
  await setCatchAllAddress(n.getService("metaService"), CATCH_ALL);
  const list = await assembleOperationList({ core: CORE_OPERATIONS });
  const adapter = adapterOf(n);
  const caller = (id: string, name: string): RunCaller =>
    localCaller(
      adapter,
      { kind: "person", person: personOf(id, name) },
      {
        collections: COLLECTIONS,
      }
    );
  return {
    n,
    list,
    ada: caller("ada", "Ada"),
    ed: caller("ed", "Ed"),
    sam: caller("sam", "Sam"),
  };
}

/** A run of `operation` through the site door, as the person `caller`. */
function onSite(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller
) {
  return list.run(
    { operation, input, door: "site", caller },
    {
      activity: NO_ROWS,
      approval: RUNS,
      site: LOCAL_SITE,
      siteFacts: factsFor(caller),
    }
  );
}

/** The site's facts as `caller` may be told them, as the command door makes them for a caller. */
function factsFor(caller: RunCaller) {
  if (caller.kind !== "person") throw new Error("a person runs these reads");
  return siteFactsFor(
    readAccessCaller({ user: { id: caller.person.id } }),
    caller
  );
}

interface Scope {
  kind: string;
  slug: string;
  readable: boolean;
  fields: string[];
  count: number | null;
  entries: {
    id: string;
    title: string | null;
    fields: Record<string, string>;
  }[];
}

const scopesOf = (result: unknown): Scope[] =>
  (result as { scopes: Scope[] }).scopes;

describe.each(getConfiguredTestDialects())(
  "site reads for a comparison (%s)",
  dialect => {
    it("summarises only what the person may read, and never a value", async () => {
      const { list, ed, ada } = await install(dialect);

      const whole = await onSite(list, "data.summary", {}, ed);
      expect(whole.status).toBe("done");
      const bySlug = Object.fromEntries(
        scopesOf(whole.result).map(scope => [scope.slug, scope])
      );
      expect(bySlug[POSTS]).toMatchObject({ readable: true, count: 2 });
      // A collection the person may not read isn't named at all: its slug, and any count of it,
      // would tell them it exists.
      expect(Object.keys(bySlug)).not.toContain(SECRETS);
      expect(JSON.stringify(whole.result)).not.toContain(SECRETS);
      // The control: Ada may read it, so her summary names and counts it.
      const adasWhole = await onSite(list, "data.summary", {}, ada);
      expect(
        scopesOf(adasWhole.result).find(scope => scope.slug === SECRETS)
      ).toMatchObject({ readable: true, count: 1 });
      // Asked for by name, it is not one the person's lists show, so it is not found.
      const asked = await onSite(
        list,
        "data.summary",
        { collection: SECRETS },
        ed
      );
      expect(asked.status).not.toBe("done");

      const page = await onSite(
        list,
        "data.summary",
        { collection: POSTS },
        ed
      );
      expect(page.status).toBe("done");
      const [posts] = scopesOf(page.result);
      // `slug` is the collection's own system field, readable by anyone who reads the posts.
      expect(posts?.fields).toEqual(["body", "slug", "title"]);
      expect(posts?.entries.map(entry => entry.title).sort()).toEqual([
        "Spring menu",
        "Summer menu",
      ]);
      const answer = JSON.stringify(page.result);
      expect(answer).not.toContain(NOTE);
      expect(answer).not.toContain(fieldHash(NOTE));
      expect(answer).not.toContain("Asparagus");
      expect(answer).toContain(fieldHash("Asparagus"));

      // The control: Ada may read the note, so its hash is in her answer.
      const adas = await onSite(
        list,
        "data.summary",
        { collection: POSTS },
        ada
      );
      expect(scopesOf(adas.result)[0]?.fields).toEqual([
        "body",
        "note",
        "slug",
        "title",
      ]);
      expect(JSON.stringify(adas.result)).toContain(fieldHash(NOTE));
      expect(JSON.stringify(adas.result)).not.toContain(NOTE);
    });

    it("lists every Single from the schema, and creates none it reads", async () => {
      const { n, list, ada } = await install(dialect);
      const whole = await onSite(list, "data.summary", {}, ada);
      const singles = scopesOf(whole.result).filter(
        scope => scope.kind === "single"
      );
      expect(singles.map(scope => scope.slug).sort()).toEqual([
        SETTINGS,
        UNSAVED,
      ]);
      expect(singles.find(scope => scope.slug === UNSAVED)).toMatchObject({
        readable: true,
        count: 0,
        entries: [],
      });
      expect(
        singles.find(scope => scope.slug === SETTINGS)?.entries[0]?.fields
          .tagline
      ).toBe(fieldHash("Fresh"));
      // Still no document for the Single nobody saved.
      expect(
        await n.nextly.findSingle({
          slug: UNSAVED,
          createIfMissing: false,
          overrideAccess: true,
        })
      ).toBeNull();
    });

    it("describes the setup with no secret in it, to settings readers only", async () => {
      const { list, ada, ed, sam } = await install(dialect);

      const described = await onSite(list, "sites.describe", {}, ada);
      expect(described.status).toBe("done");
      const setup = described.result as Record<string, unknown>;
      expect(Object.keys(setup).sort()).toEqual([
        "changedDefaults",
        "email",
        "environment",
        "nextly",
        "plugins",
        "roles",
        "schemaVersion",
        "storage",
        "webhooks",
      ]);
      expect(setup.email).toMatchObject({ catchAllSet: true });
      expect(setup.roles).toEqual(
        expect.arrayContaining(["dsr-editor", "dsr-settings"])
      );
      const text = JSON.stringify(setup);
      expect(text).not.toContain(CATCH_ALL);
      const url =
        process.env[
          `TEST_${dialect === "postgresql" ? "POSTGRES" : dialect.toUpperCase()}_URL`
        ];
      if (url !== undefined && url !== "") expect(text).not.toContain(url);

      // Ed holds no settings permission: refused, naming it.
      const refused = await onSite(list, "sites.describe", {}, ed);
      expect(refused.status).toBe("refused");
      expect(
        refused.error instanceof CliError ? refused.error.code : null
      ).toBe("ACTING_PERSON_NOT_PERMITTED");

      // Ada is a super admin: told the plugins, the provider and the storage kind.
      expect(setup.plugins).toEqual(expect.any(Array));
      expect(setup.email).toMatchObject({ provider: { kind: null } });
      expect(setup.storage).toMatchObject({ kind: expect.any(String) });

      // Sam reads settings, and neither roles, email providers nor System health: each of
      // those facts comes back as not readable, never as none. The storage fingerprint
      // still comes, for the shared-storage warning.
      const sams = await onSite(list, "sites.describe", {}, sam);
      expect(sams.status).toBe("done");
      expect(sams.result).toMatchObject({
        roles: null,
        plugins: null,
        email: { provider: null, catchAllSet: true },
        storage: {
          kind: null,
          fingerprint: (setup.storage as { fingerprint: unknown }).fingerprint,
        },
      });
    });

    it("tells the setup only to a settings reader, asked before anything is read", async () => {
      const { ed } = await install(dialect);
      if (ed.kind !== "person") throw new Error("a person");
      // The facts as the door makes them for Ed, who may not read settings: refused by the
      // facts themselves, whichever operation is handed them.
      await expect(factsFor(ed).setup()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("counts and reads drafts, so a collection holding drafts only is compared", async () => {
      const { list, ed } = await install(dialect);
      const whole = await onSite(list, "data.summary", {}, ed);
      expect(
        scopesOf(whole.result).find(scope => scope.slug === DRAFTS)
      ).toMatchObject({ readable: true, count: 2 });
      const page = await onSite(
        list,
        "data.summary",
        { collection: DRAFTS },
        ed
      );
      expect(scopesOf(page.result)[0]?.entries).toHaveLength(2);
    });
  }
);

const MENUS = "dsr_menus";

describe.each(getConfiguredTestDialects())(
  "a translated entry in the site summary (%s)",
  dialect => {
    // A difference in one translation is a difference: the summary hashes every language's
    // value, not only the default language's.
    it("changes an entry's hash when only its French text changes", async () => {
      t = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: MENUS,
            dbName: "dsr_menus",
            localized: true,
            fields: [text({ name: "title", localized: true })],
          }),
        ],
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
      });
      const n = t;
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      const ada = localCaller(
        adapterOf(n),
        { kind: "person", person: personOf("ada", "Ada") },
        { collections: [] }
      );
      const list = await assembleOperationList({ core: CORE_OPERATIONS });
      const id = String(
        (
          await n.nextly.create({
            collection: MENUS,
            locale: "en",
            data: { title: "Menu" },
          })
        ).item.id
      );
      const frenchTitle = async (title: string) =>
        n.nextly.update({
          collection: MENUS,
          id,
          locale: "fr",
          data: { title, _overwrite: true },
        });
      const hashOfEntry = async () => {
        const page = await onSite(
          list,
          "data.summary",
          { collection: MENUS },
          ada
        );
        expect(page.status).toBe("done");
        return JSON.stringify(scopesOf(page.result)[0]?.entries[0]?.fields);
      };
      await frenchTitle("Carte");
      const before = await hashOfEntry();
      await frenchTitle("Carte du jour");
      expect(await hashOfEntry()).not.toBe(before);
    });
  }
);
