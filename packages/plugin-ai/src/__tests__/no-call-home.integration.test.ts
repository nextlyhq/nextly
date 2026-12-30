/**
 * Nothing goes to Nextly. Setting AI up, Test my key and a task's run, on a
 * started site with `@nextlyhq/plugin-ai`, while a network guard lets the
 * process open a connection to the stub provider alone (and, on PostgreSQL
 * and MySQL, to the site's own database):
 *
 * - setup, as `nextly ai setup` runs it (the package's settings operations:
 *   a saved key, a role's model, a site budget) and as the admin does it (the
 *   AI settings' routes: a role's model, prices, the settings, the budgets
 *   and the usage page), with no Nextly account and no license key, neither
 *   of which exists, and nothing sent anywhere, not even to the provider;
 * - Test my key, through core (`nextly ai test`) and the AI settings' route,
 *   reaching the stub provider and no other address;
 * - a task's run on an entry, whose content goes to the stub provider and
 *   is in neither the run's usage event nor the usage page.
 *
 * The guard replaces `net.Socket#connect`, which every TCP connection the
 * process opens goes through, whatever made it: core's plugin transport
 * (`node:http` with a pinned lookup), the platform's `fetch`, a database
 * driver or a usage-data sender. Every HTTP request needs one. A connection
 * to any other address is refused before a name is looked up, and recorded.
 * (A name lookup on its own sends no content, and is not watched.) Two
 * controls show it cannot pass by seeing nothing: the stub provider's own
 * connections are recorded through it, and the last case sends to Nextly's
 * addresses, and through the package's own transport to a provider at an
 * address the guard does not allow, and each is refused, the provider
 * receiving nothing.
 */
import { get as httpsGet } from "node:https";
import { Socket } from "node:net";

import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { AIKeyTestReport, AIUsageEvent } from "nextly/ai-contract";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ai } from "../index";
import {
  startStubProvider,
  type StubProvider,
} from "../test-my-key/__tests__/stub-provider";
import {
  startStubModelServer,
  type StubModelServer,
} from "../test-support/stub-model-server";

const SLOW = 120_000;
const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];
const TASK_OWNER = "@test/no-call-home";

/** The key setup saves for the stub provider, which refuses any other. */
const SAVED_KEY = "sk-the-key-setup-saves-in-plain-words-wren";
/** The decoy provider's key, from the environment, so it is never tested unasked. */
const DECOY_KEY = "sk-the-decoy-key-in-plain-words-plover";
const SECRET = "a-site-secret-for-the-no-call-home-test-in-plain-words";

/** Text found only in the entry a run reads: where it turns up, content went. */
const CONTENT = "heron-on-one-leg-7f3a";

/** Every loopback spelling `localhost` may be connected as. */
const LOOPBACK = ["localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1"];

/** Each spelling of `host` at `port` a connection to it may name. */
function spellingsOf(host: string, port: number): string[] {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (LOOPBACK.includes(name) ? LOOPBACK : [name]).map(
    each => `${each}:${port}`
  );
}

/** The address `url` names, with its scheme's port when it names none. */
function addressOf(url: string, defaultPort: number): string[] {
  const parsed = new URL(url);
  return spellingsOf(
    parsed.hostname,
    parsed.port === "" ? defaultPort : Number(parsed.port)
  );
}

/**
 * Where a `Socket#connect` call is going, in any form Node accepts: the
 * options object, the `[options, listener]` pair `net.connect` hands on,
 * `(port, host)`, or a local socket's path.
 */
function destinationOf(args: readonly unknown[]): string {
  const first: unknown = Array.isArray(args[0])
    ? (args[0] as unknown[])[0]
    : args[0];
  if (typeof first === "object" && first !== null) {
    const options = first as {
      host?: unknown;
      port?: unknown;
      path?: unknown;
    };
    if (typeof options.path === "string") return `path:${options.path}`;
    const host = typeof options.host === "string" ? options.host : "localhost";
    return `${host.replace(/^\[|\]$/g, "").toLowerCase()}:${Number(options.port)}`;
  }
  if (typeof first === "number" || /^\d+$/.test(String(first))) {
    const host = typeof args[1] === "string" ? args[1] : "localhost";
    return `${host.toLowerCase()}:${Number(first)}`;
  }
  return `path:${String(first)}`;
}

/** What the guard let through and what it refused, and the way to take it down. */
interface SocketGuard {
  readonly connected: string[];
  readonly refused: string[];
  restore(): void;
}

/**
 * Replaces `net.Socket#connect` for the suite: a connection to an address in
 * `allowed` goes ahead and is recorded; any other is recorded, never
 * started (so no name is looked up), and fails as a refused connection would.
 */
function guardSockets(allowed: ReadonlySet<string>): SocketGuard {
  const original = Socket.prototype.connect;
  const connected: string[] = [];
  const refused: string[] = [];
  function guarded(this: Socket, ...args: unknown[]): Socket {
    const to = destinationOf(args);
    if (allowed.has(to)) {
      connected.push(to);
      return Reflect.apply(original, this, args) as Socket;
    }
    refused.push(to);
    const error = Object.assign(
      new Error(`the network guard refused a connection to ${to}`),
      { code: "ECONNREFUSED" }
    );
    // Failed once the caller has its socket and listens to it, as a
    // connection the far side refused fails.
    setImmediate(() => this.destroy(error));
    return this;
  }
  Socket.prototype.connect = guarded as typeof Socket.prototype.connect;
  return {
    connected,
    refused,
    restore: () => {
      Socket.prototype.connect = original;
    },
  };
}

/** The site's own database, which the guard allows beside the stub provider. */
function databaseAddresses(dialect: TestDialect): string[] {
  if (dialect === "postgresql") {
    return addressOf(process.env.TEST_POSTGRES_URL ?? "", 5432);
  }
  if (dialect === "mysql") {
    return addressOf(process.env.TEST_MYSQL_URL ?? "", 3306);
  }
  return [];
}

/** A plugin with one task, which reads an entry's title and body. */
function taskPlugin(): PluginDefinition {
  return definePlugin({
    name: TASK_OWNER,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      aiTasks: [
        {
          name: "check",
          version: 1,
          title: "Check",
          description: "Says whether the entry reads well.",
          input: z.object({ hint: z.string() }),
          output: z.object({ ok: z.boolean() }),
          role: "fast",
          instructions: "Say whether the entry reads well.",
          reads: ["title", "body"],
          resultGoesTo: "caller",
        },
      ],
    },
  });
}

describe.each(getConfiguredTestDialects())(
  "AI on %s sends nothing to Nextly",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let plugin: PluginDefinition;
    let stub: StubProvider;
    let decoy: StubModelServer;
    let guard: SocketGuard;
    let stubAddresses: ReadonlySet<string> = new Set();
    let ownerId = "";
    let ownerKey = "";
    let postId = "";
    const events: AIUsageEvent[] = [];
    let stopListening = () => undefined as void;

    const route = async (
      method: "GET" | "PUT" | "POST" | "DELETE",
      path: string,
      body?: unknown
    ): Promise<{ status: number; text: string; json: unknown }> => {
      const [pathname, query = ""] = path.split("?");
      const params = [...PREFIX, ...pathname.split("/").filter(Boolean)];
      const response = await createDynamicHandlers()[method](
        new Request(
          `http://localhost/api/${params.join("/")}${query ? `?${query}` : ""}`,
          {
            method,
            headers: {
              authorization: `Bearer ${ownerKey}`,
              ...(body === undefined
                ? {}
                : { "content-type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }
        ),
        { params: Promise.resolve({ params }) }
      );
      const text = await response.text();
      return { status: response.status, text, json: JSON.parse(text) };
    };

    /** Runs the package's settings operation `id` as the owner, on this machine's door. */
    const runOperation = async (id: string, input: unknown) => {
      const op = (plugin.contributes?.operations ?? []).find(
        each => each.id === id
      );
      if (op === undefined) throw new Error(`no operation ${id}`);
      const parsed = await op.input["~standard"].validate(input);
      if (parsed.issues !== undefined) throw new Error(`bad input for ${id}`);
      return op.run(
        {
          door: "local",
          access: { kind: "person", person: { id: ownerId, name: "Owner" } },
          site: null,
          plan: null,
        },
        parsed.value
      );
    };

    /** The connections the guard let through to the stub provider. */
    const stubConnections = () =>
      guard.connected.filter(to => stubAddresses.has(to)).length;

    beforeAll(async () => {
      vi.stubEnv("NEXTLY_SECRET", SECRET);
      vi.stubEnv("AI_STUB_KEY", undefined);
      vi.stubEnv("AI_DECOY_KEY", DECOY_KEY);
      stub = await startStubProvider(() => SAVED_KEY);
      decoy = await startStubModelServer({ ok: true });
      const stubPort = Number(new URL(stub.baseURL).port);
      stubAddresses = new Set(spellingsOf("localhost", stubPort));
      // Up before the site starts, so the plugin's start is watched too.
      guard = guardSockets(
        new Set([...stubAddresses, ...databaseAddresses(dialect)])
      );
      plugin = ai({
        providers: [
          // Its key is the one setup saves: its variable is never set.
          {
            kind: "openai-compatible",
            id: "stub",
            baseURL: stub.baseURL,
            apiKeyEnv: "AI_STUB_KEY",
          },
          // An address the guard does not allow. No role uses it until the
          // last case, so nothing is sent to it before then.
          {
            kind: "openai-compatible",
            id: "decoy",
            baseURL: decoy.baseURL,
            apiKeyEnv: "AI_DECOY_KEY",
          },
        ],
      });
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [
          {
            slug: "posts",
            fields: [
              { name: "title", type: "text" },
              { name: "body", type: "text" },
            ],
          },
        ],
        seedPublic: true,
        plugins: [taskPlugin(), plugin],
      });
      stopListening = site.nextly.ai.onUsage(event => {
        events.push(event);
      });
      // The site's first account is its super admin.
      const owner = await site.nextly.users.create({
        email: "owner@no-call-home.test",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      ownerId = String((owner.item as { id: string | number }).id);
      ownerKey = (
        await site.nextly.apiKeys.create({
          userId: ownerId,
          name: "owner",
          tokenType: "full-access",
          expiresIn: "unlimited",
        })
      ).key;
      const post = await site.nextly.create({
        collection: "posts",
        data: {
          title: "Morning at the lake",
          body: `A ${CONTENT} stands in the shallow water.`,
        },
        overrideAccess: true,
      });
      postId = String((post.item as { id: string | number }).id);
    }, SLOW);

    afterAll(async () => {
      stopListening();
      guard?.restore();
      vi.unstubAllEnvs();
      await site?.destroy();
      await stub?.close();
      await decoy?.close();
    });

    it(
      "sets AI up from the command line and the admin, with nothing sent anywhere",
      async () => {
        // As `nextly ai setup` does: the key, a role's model and a site
        // budget, each through the package's own operation.
        await runOperation("ai.keys.save", {
          provider: "stub",
          key: SAVED_KEY,
        });
        await runOperation("ai.roles.set", {
          role: "fast",
          provider: "stub",
          model: "small",
        });
        await runOperation("ai.budgets.set", { siteUsd: "5" });
        // As the admin does: another role, each model's price (a budget
        // needs one), and every page's read.
        const writer = await route("PUT", "roles/writer", {
          provider: "stub",
          model: "words",
        });
        expect(writer.status, writer.text).toBe(200);
        const prices = await route("PUT", "prices", {
          overrides: [
            ...["small", "words"].map(model => ({ provider: "stub", model })),
            { provider: "decoy", model: "vectors" },
          ].map(target => ({
            ...target,
            inUsdPerMillion: 1,
            outUsdPerMillion: 2,
          })),
        });
        expect(prices.status, prices.text).toBe(200);
        for (const page of ["settings", "budgets", "prices", "usage"]) {
          const read = await route("GET", page);
          expect(read.status, `${page}: ${read.text}`).toBe(200);
        }
        const status = await site.nextly.ai.status({
          user: { id: ownerId },
          settings: true,
        });
        expect(status.configured).toBe(true);
        expect(status.settings?.providers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: "stub", key: "stored" }),
          ])
        );
        expect(status.settings?.budgets).toEqual([
          expect.objectContaining({ scope: "site", limitMicroUsd: 5_000_000 }),
        ]);
        // Setup sent nothing, to Nextly or to the provider.
        expect(guard.refused).toEqual([]);
        expect(stub.requests).toEqual([]);
        expect(decoy.requests).toEqual([]);
      },
      SLOW
    );

    it(
      "runs Test my key through core and the route, reaching the stub provider alone",
      async () => {
        const before = stubConnections();
        const roleLines = (report: AIKeyTestReport) =>
          report.checks
            .filter(check => check.kind === "role")
            .map(check => `${check.role}:${check.result}`)
            .sort();
        // What `nextly ai test` asks of core.
        const viaCore = await site.nextly.ai.test({ user: { id: ownerId } });
        expect(roleLines(viaCore)).toEqual(["fast:passed", "writer:passed"]);
        expect(viaCore.checks.filter(c => c.result === "failed")).toEqual([]);
        // What the AI settings' Test my key button sends.
        const viaRoute = await route("POST", "test");
        expect(viaRoute.status, viaRoute.text).toBe(200);
        const report = (viaRoute.json as { report: AIKeyTestReport }).report;
        expect(roleLines(report)).toEqual(["fast:passed", "writer:passed"]);
        // Each check reached the stub provider, through the guard, with the
        // key setup saved; nothing else was asked for.
        expect(stub.requests.map(request => request.model).sort()).toEqual([
          "small",
          "small",
          "words",
          "words",
        ]);
        expect(stubConnections()).toBeGreaterThan(before);
        expect(guard.refused).toEqual([]);
        expect(decoy.requests).toEqual([]);
      },
      SLOW
    );

    it(
      "runs a task on an entry, its content going to the stub provider and nowhere else",
      async () => {
        const sent = stub.requests.length;
        const from = events.length;
        const result = await site.nextly.ai.run({
          user: { id: ownerId },
          task: { owner: TASK_OWNER, name: "check" },
          input: { hint: "for the newsletter" },
          target: { collection: "posts", id: postId },
        });
        expect(result.output).toEqual({ ok: true });
        // The entry's content went to the provider the owner chose...
        const request = stub.requests.slice(sent);
        expect(request.map(each => each.model)).toEqual(["small"]);
        expect(request[0]?.body).toContain(CONTENT);
        // ...and into neither the run's usage event nor the usage page.
        const recorded = events.slice(from);
        expect(recorded).toHaveLength(1);
        expect(JSON.stringify(recorded)).not.toContain(CONTENT);
        const usage = await route("GET", "usage");
        expect(usage.status, usage.text).toBe(200);
        expect(usage.text).toContain(TASK_OWNER);
        expect(usage.text).not.toContain(CONTENT);
        expect(guard.refused).toEqual([]);
        expect(decoy.requests).toEqual([]);
      },
      SLOW
    );

    it(
      "refuses every other address: Nextly's, and a provider's the guard does not allow",
      async () => {
        // Nextly's usage-data address and its site, by the platform's fetch
        // and by `node:https`: refused before a name is looked up.
        await expect(
          fetch("https://telemetry.nextlyhq.com/batch/", {
            method: "POST",
            body: "{}",
          })
        ).rejects.toThrow();
        await expect(
          new Promise((resolve, reject) => {
            httpsGet("https://nextlyhq.com/", resolve).on("error", reject);
          })
        ).rejects.toThrow(/network guard refused/);
        expect(guard.refused).toEqual([
          "telemetry.nextlyhq.com:443",
          "nextlyhq.com:443",
        ]);
        // The package's own transport, to a provider the guard does not
        // allow: the check fails as unreachable, and the provider receives
        // nothing.
        const embedding = await route("PUT", "roles/embedding", {
          provider: "decoy",
          model: "vectors",
        });
        expect(embedding.status, embedding.text).toBe(200);
        try {
          const report = await site.nextly.ai.test({ user: { id: ownerId } });
          expect(
            report.checks
              .filter(check => check.role === "embedding")
              .map(check => [check.provider, check.result, check.code])
          ).toEqual([["decoy", "failed", "AI_PROVIDER_UNREACHABLE"]]);
        } finally {
          await route("DELETE", "roles/embedding");
        }
        const decoyPort = Number(new URL(decoy.baseURL).port);
        expect(
          guard.refused.slice(2).every(to => to.endsWith(`:${decoyPort}`))
        ).toBe(true);
        expect(guard.refused.length).toBeGreaterThan(2);
        expect(decoy.requests).toEqual([]);
      },
      SLOW
    );
  }
);
