/**
 * The email to the site's owners when the config's AI providers change, on a
 * real start: the site is started again on the same database with other
 * providers, as a deploy does, and the start that notices the change asks
 * core's `ctx.notify` to email the owners. A provider that captures every
 * email receives what core sends.
 *
 * - On production, a provider added emails the owner once, and nobody else;
 *   a provider re-addressed emails again; the same change seen again (the
 *   provider taken out, then put back at the same address) is a duplicate,
 *   with no email.
 * - Where core could not queue the emails, a later start sends them, once.
 * - On a local or staging start, and on production while the site is held
 *   (a copy started under another project), or building, nothing is compared,
 *   recorded or sent, and production's own next start still tells the owner.
 *
 * What is watched is core's answer to each call, read by wrapping the
 * context's `notify` around core's own, and the emails the provider got.
 *
 * SQLite only: each start opens the same database file on its own
 * connection, and what decides who gets the email and when is core's, which
 * core tests on every dialect.
 */
import {
  defineEmailProvider,
  definePlugin,
  type PluginContext,
  type PluginDefinition,
  type PluginNotifyApi,
  type SuperAdminEmailResult,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type AIProviderOptions } from "../options";
import { aiPlugin } from "../plugin";

import { PROVIDER_CHANGE_AUDIT } from "./audit";
import { seenSetStore } from "./store";

const SLOW = 240_000;
const OWNER = "owner@ai-provider-email.test";
const EDITOR = "editor@ai-provider-email.test";

/** The live site's deploy, on its own Vercel project. */
const LIVE = { VERCEL_ENV: "production", VERCEL_PROJECT_ID: "prj_live" };
/** The variables a start's environment is read from, each set per start. */
const ENVIRONMENT = [
  "NEXTLY_ENV",
  "VERCEL_ENV",
  "VERCEL_TARGET_ENV",
  "VERCEL_PROJECT_ID",
  "NEXT_PHASE",
] as const;
type Environment = Partial<Record<(typeof ENVIRONMENT)[number], string>>;

const OPENAI: AIProviderOptions = { kind: "openai" };
const MISTRAL: AIProviderOptions = { kind: "mistral" };
const GOOGLE: AIProviderOptions = { kind: "google" };
const LOCAL: AIProviderOptions = {
  kind: "openai-compatible",
  id: "ollama",
  baseURL: "https://models.example.com/v1",
};
const MOVED: AIProviderOptions = {
  ...LOCAL,
  baseURL: "https://other.example.com/v1",
};

/** Every email the capturing provider was handed, in order. */
const sent: Array<{ to: string | string[]; subject: string; text?: string }> =
  [];

const mailer = definePlugin({
  name: "@test/ai-provider-email-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    emailProviders: [
      defineEmailProvider<Record<string, never>>({
        type: "ai-provider-email-mailer",
        label: "Capturing",
        configFields: [],
        parseConfig: () => ({}),
        createAdapter: () => ({
          acceptsIdempotencyKey: true,
          send: async (options: {
            to: string | string[];
            subject: string;
            text?: string;
          }) => {
            sent.push({
              to: options.to,
              subject: options.subject,
              text: options.text,
            });
            return { success: true, messageId: `captured-${sent.length}` };
          },
        }),
      }),
    ],
  },
} as never);

/** The last started AI package's context, as core made it. */
let started: PluginContext | undefined;

/**
 * The AI package, its context's `notify` wrapped so each answer core gives
 * is kept: every other part of the context is the one core made.
 */
function watched(
  providers: AIProviderOptions[],
  answers: SuperAdminEmailResult[]
): PluginDefinition {
  const plugin = aiPlugin({ providers });
  return {
    ...plugin,
    init: async (ctx: PluginContext) => {
      started = ctx;
      const core = ctx.notify;
      const notify: PluginNotifyApi | undefined =
        core === undefined
          ? undefined
          : {
              superAdmins: async input => {
                const answer = await core.superAdmins(input);
                answers.push(answer);
                return answer;
              },
            };
      await plugin.init?.(Object.create(ctx, { notify: { value: notify } }));
    },
  };
}

let dir: string | undefined;
let site: TestNextly | undefined;

afterEach(async () => {
  await site?.destroy();
  site = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  started = undefined;
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  sent.length = 0;
});

/** Rows of the provider-change kind in the activity log. */
async function changeRows(t: TestNextly): Promise<number> {
  const rows = await t.adapter.executeQuery<{ kind: string }>(
    "SELECT kind FROM audit_log"
  );
  return rows.filter(row => row.kind === PROVIDER_CHANGE_AUDIT.kind).length;
}

/**
 * Start the site on its database file with `providers` under `environment`,
 * and wait for the start's comparison to finish: until `answers` has
 * `expectAnswers` answers, or, where none is expected, until the change's
 * row is written. With "nothing", neither may come.
 */
async function start(
  url: string,
  providers: AIProviderOptions[],
  environment: Environment,
  expectAnswers: number | "nothing"
): Promise<SuperAdminEmailResult[]> {
  await site?.destroy();
  site = undefined;
  for (const name of ENVIRONMENT) vi.stubEnv(name, environment[name]);
  const answers: SuperAdminEmailResult[] = [];
  const adapter = createSqliteAdapter({ url });
  await adapter.connect();
  const rowsBefore = await adapter
    .executeQuery<{ kind: string }>("SELECT kind FROM audit_log")
    .then(
      rows => rows.filter(row => row.kind === PROVIDER_CHANGE_AUDIT.kind).length
    )
    .catch(() => 0);
  site = await createTestNextly({
    adapter: adapter as never,
    plugins: [mailer, watched(providers, answers)],
    seedPublic: true,
  });
  const t = site;
  if (expectAnswers === "nothing") {
    // Given time for a comparison that must not be made.
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect(await changeRows(t)).toBe(rowsBefore);
  } else if (expectAnswers > 0) {
    await vi.waitFor(() => expect(answers).toHaveLength(expectAnswers), {
      timeout: 20_000,
    });
  } else {
    await vi.waitFor(
      async () => expect(await changeRows(t)).toBeGreaterThan(rowsBefore),
      { timeout: 20_000 }
    );
  }
  return answers;
}

/** Runs `statements` on the site's database file, on a connection of its own. */
async function onDatabase(url: string, ...statements: string[]): Promise<void> {
  const adapter = createSqliteAdapter({ url });
  await adapter.connect();
  try {
    for (const statement of statements) await adapter.executeQuery(statement);
  } finally {
    await adapter.disconnect();
  }
}

/**
 * A new site on a database file of its own, started once on production with
 * OpenAI (the first start keeps what it saw, and sends nothing), with an
 * owner (the first account), an editor, and an email provider.
 */
async function newSite(): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "nextly-ai-provider-email-"));
  const url = `file:${join(dir, "site.db")}`;
  // A start handed its own adapter provisions nothing, so the environment
  // it validates names the database here, as a deployment's does.
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  // One secret for every start, as a deployment keeps its own: a start handed
  // none is given a random one of its own, and what an earlier start sealed
  // under its secret could not be read by the next.
  vi.stubEnv(
    "NEXTLY_SECRET",
    "ai-provider-email-test-secret-at-least-32-chars"
  );
  for (const name of ENVIRONMENT)
    vi.stubEnv(name, LIVE[name as keyof typeof LIVE]);
  const answers: SuperAdminEmailResult[] = [];
  const adapter = createSqliteAdapter({ url });
  await adapter.connect();
  site = await createTestNextly({
    adapter: adapter as never,
    plugins: [mailer, watched([OPENAI], answers)],
    seedPublic: true,
  });
  await site.nextly.users.create({
    email: OWNER,
    password: "Password123!",
    data: { name: "Owner", isActive: true },
  });
  await site.nextly.users.create({
    email: EDITOR,
    password: "Password123!",
    data: { name: "Editor", isActive: true },
  });
  await site.nextly.emailProviders.create({
    data: {
      name: "Capturing",
      type: "ai-provider-email-mailer",
      fromEmail: "site@ai-provider-email.test",
      configuration: {},
      isDefault: true,
    },
  } as never);
  // The first start's comparison keeps OpenAI as what it saw.
  const ctx = started;
  if (ctx === undefined) throw new Error("the AI package never started");
  await vi.waitFor(
    async () =>
      expect((await seenSetStore(ctx.db).latest())?.generation).toBe(1),
    { timeout: 20_000 }
  );
  expect(answers).toEqual([]);
  return url;
}

const recipients = () => sent.flatMap(email => [email.to].flat()).sort();

describe.skipIf(!getConfiguredTestDialects().includes("sqlite"))(
  "the owners' email when the config's AI providers change, on a real start",
  () => {
    it(
      "emails the owner at a later start, once, where a start ended before its email was queued",
      async () => {
        const url = await newSite();
        // Core counts the email and holds its key, then its transaction fails,
        // and neither the count nor the key can be given back: what a process
        // that ended there leaves behind. Holding a key writes a row of its
        // own and then its value, so only a row that has one is kept as it is.
        // The store's own counter ("capacity:") is left out: every hold
        // writes it, so refusing that would refuse the hold itself.
        await onDatabase(
          url,
          "CREATE TRIGGER no_rows BEFORE INSERT ON activity_log BEGIN SELECT RAISE(ABORT, 'down'); END",
          "CREATE TRIGGER no_change BEFORE UPDATE ON nextly_limit_store WHEN OLD.value IS NOT NULL AND OLD.id NOT LIKE 'capacity:%' BEGIN SELECT RAISE(ABORT, 'down'); END",
          "CREATE TRIGGER no_removal BEFORE DELETE ON nextly_limit_store BEGIN SELECT RAISE(ABORT, 'down'); END"
        );
        expect(await start(url, [OPENAI, MISTRAL], LIVE, 1)).toEqual([
          { status: "unavailable" },
        ]);
        await onDatabase(
          url,
          "DROP TRIGGER no_rows",
          "DROP TRIGGER no_change",
          "DROP TRIGGER no_removal"
        );

        // The key is still held, with nothing sent under it: owed, not told.
        const began = Date.now();
        vi.useFakeTimers({ toFake: ["Date"], now: began + 2 * 60_000 });
        expect(await start(url, [OPENAI, MISTRAL], LIVE, 1)).toEqual([
          { status: "unavailable" },
        ]);
        expect(sent).toEqual([]);

        // Fifteen minutes on, a later start with the same providers sends it.
        // The limits are timed by the database's own clock, so what they hold
        // is made that much older rather than removed: the key's 10 minutes
        // are over, and the day's count of the unfinished send still stands.
        await onDatabase(
          url,
          "UPDATE nextly_limit_store SET expires_at = expires_at - 900000 WHERE id NOT LIKE 'capacity:%'"
        );
        vi.setSystemTime(began + 15 * 60_000);
        expect(await start(url, [OPENAI, MISTRAL], LIVE, 1)).toEqual([
          { status: "queued", recipients: 1 },
        ]);
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        expect(recipients()).toEqual([OWNER]);
        expect(sent[0].text).toContain("Added: mistral (mistral)");

        // Settled: the next change is told on its own, once.
        expect(await start(url, [OPENAI, MISTRAL, GOOGLE], LIVE, 1)).toEqual([
          { status: "queued", recipients: 1 },
        ]);
        await vi.waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].text).toContain("Added: google (google)");
        expect(sent[1].text).not.toContain("mistral");
      },
      SLOW
    );

    it(
      "emails the owner once for a provider added or re-addressed on production, and a repeat of a change is a duplicate",
      async () => {
        const url = await newSite();

        // Mistral added: one email, to the owner alone.
        expect(await start(url, [OPENAI, MISTRAL], LIVE, 1)).toEqual([
          { status: "queued", recipients: 1 },
        ]);
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        expect(recipients()).toEqual([OWNER]);
        // Core's prefix: the plugin's label where it sets one, else its
        // package name, which the AI package's is.
        expect(sent[0].subject).toBe(
          "[@nextlyhq/plugin-ai] AI providers changed in the config"
        );
        expect(sent[0].text).toContain("Added: mistral (mistral)");

        // Mistral taken out: recorded, nobody told.
        expect(await start(url, [OPENAI], LIVE, 0)).toEqual([]);

        // Mistral back at the same address: the change the owner was told
        // of already, so a duplicate, with no email.
        expect(await start(url, [OPENAI, MISTRAL], LIVE, 1)).toEqual([
          { status: "skipped", reason: "duplicate" },
        ]);

        // A provider added at an address, then moved: each is told, and
        // neither email carries an address.
        expect(await start(url, [OPENAI, MISTRAL, LOCAL], LIVE, 1)).toEqual([
          { status: "queued", recipients: 1 },
        ]);
        expect(await start(url, [OPENAI, MISTRAL, MOVED], LIVE, 1)).toEqual([
          { status: "queued", recipients: 1 },
        ]);
        await vi.waitFor(() => expect(sent).toHaveLength(3));
        expect(sent[2].text).toContain(
          "Address changed: ollama (openai-compatible)"
        );
        const words = JSON.stringify(sent);
        expect(words).not.toContain("models.example.com");
        expect(words).not.toContain("other.example.com");
        expect(recipients()).not.toContain(EDITOR);
      },
      SLOW
    );

    it.each([
      ["a local start", { NEXTLY_ENV: "local" }],
      ["a staging start", { NEXTLY_ENV: "staging" }],
      [
        "a held start: a copy started as production under another project",
        { ...LIVE, VERCEL_PROJECT_ID: "prj_copy" },
      ],
      [
        "a production build, before what it builds is live",
        { ...LIVE, NEXT_PHASE: "phase-production-build" },
      ],
    ] as const)(
      "compares, records and sends nothing on %s, and production's next start tells the owner",
      async (_name, environment) => {
        const url = await newSite();
        // The control: the same site on the live deploy sends for a change,
        // so the skip below is the environment's.
        expect(await start(url, [OPENAI, MISTRAL], LIVE, 1)).toEqual([
          { status: "queued", recipients: 1 },
        ]);
        await vi.waitFor(() => expect(sent).toHaveLength(1));

        // Nothing asked of core, and no change recorded or taken as seen.
        expect(
          await start(url, [OPENAI, MISTRAL, GOOGLE], environment, "nothing")
        ).toEqual([]);
        expect(sent).toHaveLength(1);

        // So production's own start, with the same providers, still tells.
        expect(await start(url, [OPENAI, MISTRAL, GOOGLE], LIVE, 1)).toEqual([
          { status: "queued", recipients: 1 },
        ]);
        await vi.waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1].text).toContain("Added: google (google)");
      },
      SLOW
    );
  }
);
