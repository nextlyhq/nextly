/**
 * `nextly data diff` and `nextly sites diff` end to end, on every configured
 * dialect: two saved sites with known differences, each answering through
 * its door what a real site answered.
 *
 * One real site is recorded twice, as a person who may not read every
 * field: first as staging, then, once changed, as production. Entries keep
 * their ids between the two, as a copy between sites keeps them, so the
 * differences are known exactly: on staging a post's title was edited, a
 * post was added and a post production removed is still there; production
 * has a post staging lacks; a Single's tagline and a private note differ.
 * Two loopback sites then serve those answers to the command line, which
 * reaches each as a saved site, signed in, exactly as a live one.
 *
 * Both recordings come from one site, so both name the same storage: the
 * shared-storage warning is the real one.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../../cli/__tests__/helpers/local-people";
import { withoutAgentMarkers } from "../../../cli/__tests__/helpers/agent-markers";
import {
  fixtureDocument,
  startFixtureSite,
  type FixtureSite,
} from "../../../cli/__tests__/helpers/fixture-site";
import { openSignInStore } from "../../../cli/keychain";
import { settingsFolder } from "../../../cli/local-settings";
import type { ResolvedPerson } from "../../../cli/local-owner/person";
import { defineCollection, defineSingle, text } from "../../../config";
import { CORE_OPERATIONS } from "../../../operations/core";
import { runProgram } from "../../../operations/core/__tests__/run-program";
import {
  assembleOperationList,
  type OperationList,
} from "../../../operations/list";
import type { ApprovalDecider } from "../../../operations/run/approval";
import { localCaller } from "../../../operations/run/local-door";
import { LOCAL_SITE } from "../../../operations/run/local-site";
import type { RunCaller } from "../../../operations/run/request";
import { NO_ROWS } from "../../../operations/__tests__/run-fixtures";
import { getCoreVersion } from "../../../plugins/core-version";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { giveRole, role } from "../../workflows/__tests__/helpers/step-harness";
import { setCatchAllAddress } from "../catch-all/store";
import { fieldHash } from "../diff/content";
import { readAccessCaller } from "../../../auth/entity-read-access";
import { siteFactsFor } from "../diff/site-facts";

// No system keychain here: every sign-in is kept in the file of the test's own settings folder.
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    getPassword(): Promise<string | null> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
    setPassword(): Promise<void> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
    deletePassword(): Promise<boolean> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
  },
}));

const POSTS = "dcm_posts";
/** A collection only Ada may read, holding different entries on each site. */
const HIDDEN = "dcm_hidden_plans";
const SETTINGS = "dcm_settings";
/** A note the person comparing may not read, which differs between the sites. */
const NOTE_STAGING = "Staging's private note";
const NOTE_PRODUCTION = "Production's private note";
const CATCH_ALL = "catch-all-inbox@example.test";
/** The access token each site's sign-in keeps: never to be printed. */
const TOKEN = "eyJfixture.diff-access-token.signature";

const onlyAda = ({ user }: { user?: { id?: unknown } | null }) =>
  user?.id === "ada";

const COLLECTIONS = [
  defineCollection({
    slug: POSTS,
    dbName: "dcm_posts",
    // Ids that sort by when they were made, so the entries the comparison lists by id come in a
    // steady order for the snapshots.
    db: { idType: "uuidv7" },
    admin: { useAsTitle: "title" },
    fields: [
      text({ name: "title" }),
      text({ name: "body" }),
      text({ name: "note", access: { read: onlyAda } }),
    ],
  }),
  defineCollection({
    slug: HIDDEN,
    dbName: "dcm_hidden_plans",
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
];

const RUNS: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

/** What one site answered, by operation and input, as the door's run answer's `result`. */
type Recording = Map<string, unknown>;

const keyOf = (operation: string, input: unknown): string =>
  `${operation} ${JSON.stringify(input ?? {})}`;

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

/** The site's facts as the command door makes them for `caller`. */
function factsFor(caller: RunCaller) {
  if (caller.kind !== "person") throw new Error("a person runs these reads");
  return siteFactsFor(
    readAccessCaller({ user: { id: caller.person.id } }),
    caller
  );
}

/** Every answer the two comparisons ask a site for, as `ed` reads content and `ada` reads setup. */
async function record(
  list: OperationList,
  ed: RunCaller,
  ada: RunCaller
): Promise<Recording> {
  const answers: Recording = new Map();
  const ask = async (operation: string, input: object, caller: RunCaller) => {
    const outcome = await list.run(
      { operation, input, door: "site", caller },
      {
        activity: NO_ROWS,
        approval: RUNS,
        site: LOCAL_SITE,
        // The facts as the command door makes them for this caller.
        siteFacts: factsFor(caller),
      }
    );
    if (outcome.status !== "done")
      throw new Error(`${operation} ended ${outcome.status}`);
    answers.set(keyOf(operation, input), outcome.result);
    return outcome.result as {
      scopes: {
        kind: string;
        slug: string;
        readable: boolean;
        count: number | null;
      }[];
      next: number | null;
    };
  };
  const whole = await ask("data.summary", {}, ed);
  for (const scope of whole.scopes) {
    if (scope.kind !== "collection" || !scope.readable || scope.count === 0)
      continue;
    for (let page: number | null = 1; page !== null; ) {
      page = (
        await ask(
          "data.summary",
          { collection: scope.slug, page, limit: 500 },
          ed
        )
      ).next;
    }
  }
  await ask("sites.describe", {}, ada);
  return answers;
}

interface Recorded {
  staging: Recording;
  production: Recording;
  schemaVersion: string | null;
}

/** A loopback site that answers as `recording`, saved as `name`, offering the two reads. */
async function siteAnswering(
  recording: Recording,
  about: Record<string, unknown>
): Promise<FixtureSite> {
  const site = await startFixtureSite();
  site.answer = {
    kind: "document",
    document: {
      ...fixtureDocument(site.url),
      operations: [
        {
          id: "data.summary",
          version: 1,
          command: ["data", "summary"],
          level: "read",
          long: false,
        },
        {
          id: "sites.describe",
          version: 1,
          command: ["sites", "describe"],
          level: "read",
          long: false,
        },
      ],
    },
  };
  site.routes.set("GET /command/caller", () => ({
    status: 200,
    body: {
      person: { id: "ed", name: "Ed" },
      credential: "cli-sign-in",
      agent: null,
      ...about,
    },
  }));
  site.routes.set("POST /command", request => {
    const body = request.body as { operation: string; input?: unknown };
    const result = recording.get(keyOf(body.operation, body.input));
    if (result === undefined) {
      return {
        status: 404,
        body: { error: { code: "NOT_FOUND", message: "Not recorded." } },
      };
    }
    return {
      status: 200,
      body: {
        message: "Ran.",
        operation: body.operation,
        status: "done",
        exitCode: 0,
        result,
      },
    };
  });
  return site;
}

describe.each(getConfiguredTestDialects())(
  "data diff and sites diff (%s)",
  dialect => {
    let recorded: Recorded;
    let t: TestNextly | undefined;

    beforeAll(async () => {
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
        await role(n, "dcm-editor", [
          ["read", POSTS],
          ["read", SETTINGS],
        ])
      );
      const adapter = adapterOf(n);
      const config = { collections: COLLECTIONS };
      const ed = localCaller(
        adapter,
        { kind: "person", person: personOf("ed", "Ed") },
        config
      );
      const ada = localCaller(
        adapter,
        { kind: "person", person: personOf("ada", "Ada") },
        config
      );
      const list = await assembleOperationList({ core: CORE_OPERATIONS });
      // Each post in a millisecond of its own: ids sort by when they were made only across
      // milliseconds, and the comparison lists entries by id.
      const create = async (title: string, note = "") => {
        await new Promise(resolve => setTimeout(resolve, 3));
        return String(
          (
            (
              await n.nextly.create({
                collection: POSTS,
                data: { title, body: title, note },
              })
            ).item as { id: unknown }
          ).id
        );
      };

      // Staging: four posts, one edited, a tagline, a role of its own and a catch-all address.
      const p1 = await create("Spring menu", NOTE_STAGING);
      const p2 = await create("Summer menu");
      const p3 = await create("Autumn menu");
      const p4 = await create("Winter menu, new on staging");
      await n.nextly.update({
        collection: POSTS,
        id: p2,
        data: { title: "Summer menu, edited", _overwrite: true },
      });
      await n.nextly.updateSingle({
        slug: SETTINGS,
        data: { tagline: "Fresh on staging", _overwrite: true },
      });
      const translator = await role(n, "dcm-translator", [["read", POSTS]]);
      // Staging alone holds a hidden plan: a difference the person comparing may not learn of.
      const plan = String(
        (
          (
            await n.nextly.create({
              collection: HIDDEN,
              data: { title: "Secret launch" },
            })
          ).item as { id: unknown }
        ).id
      );
      await setCatchAllAddress(n.getService("metaService"), CATCH_ALL);
      const staging = await record(list, ed, ada);

      // Production: the edit undone, the two staging-only posts gone, a post of its own, and the
      // other values production holds.
      await n.nextly.update({
        collection: POSTS,
        id: p2,
        data: { title: "Summer menu", _overwrite: true },
      });
      await n.nextly.update({
        collection: POSTS,
        id: p1,
        data: { note: NOTE_PRODUCTION, _overwrite: true },
      });
      await n.nextly.delete({ collection: POSTS, id: p3 });
      await n.nextly.delete({ collection: POSTS, id: p4 });
      await create("Production's own post");
      await n.nextly.updateSingle({
        slug: SETTINGS,
        data: { tagline: "Fresh", _overwrite: true },
      });
      await n.nextly.roles.delete({ id: translator });
      await n.nextly.delete({ collection: HIDDEN, id: plan });
      await setCatchAllAddress(n.getService("metaService"), null);
      const production = await record(list, ed, ada);
      const describe = production.get(keyOf("sites.describe", {})) as {
        schemaVersion: string | null;
      };
      recorded = { staging, production, schemaVersion: describe.schemaVersion };
    });

    afterAll(async () => {
      await t?.destroy();
      t = undefined;
    });

    let project: string;
    let home: string;
    let startedIn: string;
    let sites: FixtureSite[] = [];
    /** Whether standard input was a terminal before the test set it. */
    let stdinWasTerminal: boolean | undefined;

    beforeEach(async () => {
      // A person at a terminal: no variable marking an agent, and standard input a terminal. The
      // agent's test sets a marker.
      withoutAgentMarkers();
      stdinWasTerminal = process.stdin.isTTY;
      Object.defineProperty(process.stdin, "isTTY", {
        value: true,
        configurable: true,
      });
      project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-diff-")));
      home = realpathSync(mkdtempSync(join(tmpdir(), "nextly-diff-home-")));
      for (const [name, value] of Object.entries({
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        APPDATA: join(home, "AppData", "Roaming"),
        NEXTLY_SITE: undefined,
        NEXTLY_OUTPUT: undefined,
        DATABASE_URL: undefined,
        DB_DIALECT: undefined,
      })) {
        vi.stubEnv(name, value);
      }
      const about = {
        environment: "staging",
        held: false,
        schemaVersion: recorded.schemaVersion,
      };
      const production = await siteAnswering(recorded.production, {
        ...about,
        environment: "production",
      });
      const staging = await siteAnswering(recorded.staging, about);
      sites = [production, staging];
      writeFileSync(
        join(project, "nextly.sites.json"),
        JSON.stringify({
          sites: {
            production: { url: production.url, issuer: production.url },
            staging: { url: staging.url, issuer: staging.url },
          },
        })
      );
      startedIn = process.cwd();
      process.chdir(project);
      const { store } = await openSignInStore({
        settingsFolder: settingsFolder(),
        projectFolder: project,
      });
      for (const site of sites) {
        await store.replace({
          site: site.url,
          issuer: site.url,
          credentialId: "ncc_fixture",
          accessToken: TOKEN,
          accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          refreshToken: "refresh-fixture-token",
          signInEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
        });
      }
    });

    afterEach(async () => {
      Object.defineProperty(process.stdin, "isTTY", {
        value: stdinWasTerminal,
        configurable: true,
      });
      process.chdir(startedIn);
      for (const site of sites) await site.close();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      rmSync(project, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    });

    const nextly = (...args: string[]) => runProgram(args);

    /** The one JSON document a `--json` run wrote. */
    function documentOf(stdout: string): Record<string, unknown> {
      const lines = stdout.split("\n").filter(line => line !== "");
      expect(lines).toHaveLength(1);
      return JSON.parse(lines[0] ?? "") as Record<string, unknown>;
    }

    /** `text` with what changes from run to run or release to release written as placeholders. */
    function steady(text: string): string {
      return (
        text
          .split(getCoreVersion())
          .join("<version>")
          .split(recorded.schemaVersion ?? "\u0000")
          .join("<schema>")
          .replace(
            /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
            "<id>"
          )
          // Where the test's media folder is, which differs from machine to machine.
          .replace(/sha256:[0-9a-f]{32}/g, "<fingerprint>")
      );
    }

    it("shows the posts added, changed and missing, both counts and both schema versions", async () => {
      const run = await nextly(
        "data",
        "diff",
        "--from",
        "production",
        "--to",
        "staging",
        "--json"
      );
      expect(run.code, run.stderr).toBe(0);
      const result = documentOf(run.stdout).result as {
        scopes: {
          slug: string;
          state: string;
          from: unknown;
          to: unknown;
          added: { title: string }[];
          changed: { title: string; fields: string[] }[];
          missing: { title: string }[];
        }[];
        from: { schemaVersion: string | null };
      };
      const posts = result.scopes.find(scope => scope.slug === POSTS);
      expect(posts).toMatchObject({
        state: "differs",
        from: { readable: true, count: 3 },
        to: { readable: true, count: 4 },
      });
      expect(posts?.added.map(entry => entry.title).sort()).toEqual([
        "Autumn menu",
        "Winter menu, new on staging",
      ]);
      // The private note differs too, but the person may not read it: never named as changed.
      expect(posts?.changed).toEqual([
        expect.objectContaining({
          title: "Summer menu, edited",
          fields: ["title"],
        }),
      ]);
      expect(posts?.missing.map(entry => entry.title)).toEqual([
        "Production's own post",
      ]);
      expect(
        result.scopes.find(scope => scope.slug === SETTINGS)
      ).toMatchObject({
        state: "differs",
        changed: [expect.objectContaining({ fields: ["tagline"] })],
      });
      expect(result.from.schemaVersion).toBe(recorded.schemaVersion);
    });

    it("gives the same comparison as text, as JSON and as Markdown", async () => {
      const text = await nextly(
        "data",
        "diff",
        "--from",
        "production",
        "--to",
        "staging"
      );
      const markdown = await nextly(
        "data",
        "diff",
        "--from",
        "production",
        "--to",
        "staging",
        "--format",
        "markdown"
      );
      const json = await nextly(
        "data",
        "diff",
        "--from",
        "production",
        "--to",
        "staging",
        "--json"
      );
      for (const run of [text, markdown, json])
        expect(run.code, run.stderr).toBe(0);
      expect(steady(text.stdout)).toMatchSnapshot("text");
      expect(steady(markdown.stdout)).toMatchSnapshot("markdown");
      expect(
        steady(JSON.stringify(documentOf(json.stdout).result, null, 2))
      ).toMatchSnapshot("json");
    });

    it("lines the two setups up, warns of the shared storage, as text and JSON", async () => {
      const text = await nextly("sites", "diff", "production", "staging");
      const json = await nextly(
        "sites",
        "diff",
        "production",
        "staging",
        "--json"
      );
      for (const run of [text, json]) expect(run.code, run.stderr).toBe(0);
      const result = documentOf(json.stdout).result as {
        rows: { fact: string; from: string; to: string; differs: boolean }[];
        sharedStorage: boolean | null;
        warnings: string[];
        roles: { onlyFrom: string[]; onlyTo: string[] };
      };
      expect(result.rows.find(row => row.fact === "Catch-all address")).toEqual(
        {
          fact: "Catch-all address",
          from: "not set",
          to: "set",
          compared: true,
          differs: true,
        }
      );
      expect(result.roles).toEqual({
        onlyFrom: [],
        onlyTo: ["dcm-translator"],
      });
      expect(result.sharedStorage).toBe(true);
      expect(result.warnings).toHaveLength(1);
      expect(text.stdout).toContain(
        "Warning: production and staging keep their media in the same storage and folder"
      );
      expect(steady(text.stdout)).toMatchSnapshot("text");
      expect(steady(JSON.stringify(result, null, 2))).toMatchSnapshot("json");
    });

    it("shows no secret, connection string, token or unreadable value in any form", async () => {
      // What each site sent through its door names nothing of the hidden collection either.
      for (const recording of [recorded.staging, recorded.production]) {
        expect(JSON.stringify([...recording.entries()])).not.toContain(HIDDEN);
      }
      // One at a time: each run records the process's own output streams.
      const outputs = [];
      for (const args of [
        ["data", "diff", "--from", "production", "--to", "staging"],
        ["data", "diff", "--from", "production", "--to", "staging", "--json"],
        [
          "data",
          "diff",
          "--from",
          "production",
          "--to",
          "staging",
          "--format",
          "markdown",
        ],
        ["sites", "diff", "production", "staging"],
        ["sites", "diff", "production", "staging", "--json"],
      ]) {
        outputs.push(await nextly(...args));
      }
      const url =
        dialect === "postgresql"
          ? process.env.TEST_POSTGRES_URL
          : dialect === "mysql"
            ? process.env.TEST_MYSQL_URL
            : undefined;
      for (const run of outputs) {
        const all = `${run.stdout}${run.stderr}`;
        expect(run.code, run.stderr).toBe(0);
        for (const secret of [
          HIDDEN,
          "Secret launch",
          CATCH_ALL,
          TOKEN,
          NOTE_STAGING,
          NOTE_PRODUCTION,
          fieldHash(NOTE_STAGING),
          fieldHash(NOTE_PRODUCTION),
        ]) {
          expect(all).not.toContain(secret);
        }
        if (url !== undefined && url !== "") expect(all).not.toContain(url);
      }
    });

    it("runs for an agent on its own pass, with no approval asked", async () => {
      vi.stubEnv("CLAUDECODE", "1");
      for (const site of sites) {
        site.routes.set("POST /cli-sign-in/agent-pass", () => ({
          status: 201,
          body: {
            message: "Agent pass issued.",
            item: {
              kind: "agent-pass",
              credentialId: "ncc_pass",
              accessToken: "ncc_pass.agent-pass-token",
              expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              agentName: "Claude Code",
              machine: "laptop",
            },
          },
        }));
      }
      for (const args of [
        ["data", "diff", "--from", "production", "--to", "staging", "--json"],
        ["sites", "diff", "production", "staging", "--json"],
      ]) {
        const run = await nextly(...args);
        expect(run.code, run.stderr).toBe(0);
        expect(documentOf(run.stdout)).toMatchObject({ ok: true });
      }
      for (const site of sites) {
        const runs = site.requests.filter(request =>
          request.path.endsWith("/command")
        );
        expect(runs.length).toBeGreaterThan(0);
        expect(
          runs.every(
            request =>
              request.headers.authorization ===
              "Bearer ncc_pass.agent-pass-token"
          )
        ).toBe(true);
      }
    });
  }
);
